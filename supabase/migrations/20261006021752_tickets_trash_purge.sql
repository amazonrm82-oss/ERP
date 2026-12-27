-- =============================================================================
-- Support tickets: the recycle bin's nightly removal (owner (942) ב) -- PASTE BY HAND
-- =============================================================================
-- The connector stops on a migration that holds a delete statement, so this file is pasted by the owner in the SQL Editor.
-- Belongs to 20261006021751_tickets_owner_answers.sql (apply that one first); until this file runs, its wrapper
-- app.run_tickets_trash_purge (pg_cron crm-tickets-purge) is a no-op.
--
-- * app.tickets_trash_purge_rows(p_limit): removes the tickets that have been in the recycle bin for 30 days, oldest in the
--   bin first, at most p_limit (1..50,000) a run, each row locked with skip locked; their bell notices (entity_type
--   'ticket') go with them. The reply log and the escalation failure rows cascade with the ticket; the audit log keeps the
--   ticket's delete entry. Returns how many tickets were removed.
-- Security definer (it runs from pg_cron), search_path pinned, no client may call it. Safe to run twice.

create or replace function app.tickets_trash_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_count integer;
begin
  select coalesce(array_agg(x.id), '{}') into v_ids
    from (select t.id from public.tickets t
           where t.deleted_at < now() - interval '30 days'
           order by t.deleted_at
           limit greatest(1, least(coalesce(p_limit, 5000), 50000))
             for update skip locked) x;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  delete from public.notifications n where n.entity_type = 'ticket' and n.entity_id = any (v_ids);
  delete from public.tickets t where t.id = any (v_ids) and t.deleted_at is not null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.tickets_trash_purge_rows(integer) from public, anon, authenticated, service_role;
