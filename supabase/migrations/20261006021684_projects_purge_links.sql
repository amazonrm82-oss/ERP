-- =============================================================================
-- PRJ-01 review M1: purging a deal (or contact, company) keeps its project's tasks
-- =============================================================================
-- app.purge_links (0027's body, the latest) deletes the tasks linked to the purged record alone. A project's tasks name
-- the project's deal too, so purging the deal deleted them and, by cascade, their time entries (PRJ-04). One change:
-- the tasks delete skips a task that belongs to a project (`and project_id is null`); such a task keeps its project, its
-- deal link set to null by the foreign key. Every other line is 0027's.
-- TO BE PASTED BY HAND: the function holds a `delete from` (the connector stops on it, CLAUDE.md "Migrations").
-- No statement starts with drop; safe to run twice.

create or replace function app.purge_links() returns trigger
language plpgsql security definer
set search_path = ''
as $$
-- 0027's body; review M1 (PRJ-01): a project's task is kept (and its time entries with it) when its deal, contact or
-- company is purged; only the tasks line changed.
declare
  v_col text := case tg_table_name
                  when 'leads' then 'lead_id'
                  when 'contacts' then 'contact_id'
                  when 'companies' then 'company_id'
                  when 'deals' then 'deal_id'
                end;
begin
  execute format(
    'delete from public.activities where organization_id = $1 and %I = $2
       and num_nonnulls(lead_id, contact_id, company_id, deal_id) = 1', v_col)
    using old.organization_id, old.id;
  execute format(
    'delete from public.tasks where organization_id = $1 and %I = $2
       and num_nonnulls(lead_id, contact_id, company_id, deal_id) = 1 and project_id is null', v_col)
    using old.organization_id, old.id;
  delete from public.notifications n
   where n.organization_id = old.organization_id and n.entity_id = old.id;
  -- what the person typed into a lead form goes with the lead
  if tg_table_name = 'leads' then
    update public.form_submissions s set payload = '{}'::jsonb, user_agent = null
     where s.organization_id = old.organization_id and s.lead_id = old.id;
  end if;
  return old;
end;
$$;
revoke all on function app.purge_links() from public, anon, authenticated;
