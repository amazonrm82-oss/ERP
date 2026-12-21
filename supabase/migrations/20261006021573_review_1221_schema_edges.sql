-- =============================================================================
-- RVW-217 (weekly review 2026-12-21): small schema edges of the week's tables
-- =============================================================================
-- (a) public.ad_event_mappings: an owner or admin removes a mapping only in a writable business, like its insert and update
--     (021522 left the delete policy at app.is_admin alone).
-- (b) app.ad_report_links.created_by / revoked_by name a person: foreign keys to auth.users, on delete set null, like the
--     other link tables. Added not valid here and validated by the next file (_ad_report_links_people_validate.sql), so this
--     file never scans under the add's lock. Indexes for the set null on a person's delete.
-- (c) app.recurring_card_update_messages kept outcome `queued` for ever when its job ended without sending (the composer's
--     refusal, e.g. customer_changed after a merge or a binned contact, or a job that died): such a row is now ended as
--     `failed` by app.recurring_card_update_messages_settle (definer, no grants; rows skip locked, at most p_limit a run),
--     run by app.run_recurring_charge_upkeep (021572's body plus that call; the existing hourly job). A row whose job was
--     sent (done) stays `queued` (the outcome says a job was queued; the message row says what happened to it). The rep's
--     collection task, made with the decline, stays the action.
-- (d) public.email_reply_token_issue (021515, 021548) had no caller left (the email composer mints the token itself): it is
--     retired the usual way (renamed email_reply_token_issue_021573_retired, moved into schema app, every grant revoked,
--     service_role included), so the service key reaches one function fewer.
-- No statement starts with drop; nothing is deleted; safe to run twice.

-- (a)
alter policy ad_event_mappings_delete on public.ad_event_mappings
  using (app.is_admin(organization_id) and app.org_writable(organization_id));

-- (b)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ad_report_links_created_by_fkey'
                   and conrelid = 'app.ad_report_links'::regclass) then
    alter table app.ad_report_links add constraint ad_report_links_created_by_fkey
      foreign key (created_by) references auth.users (id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ad_report_links_revoked_by_fkey'
                   and conrelid = 'app.ad_report_links'::regclass) then
    alter table app.ad_report_links add constraint ad_report_links_revoked_by_fkey
      foreign key (revoked_by) references auth.users (id) on delete set null not valid;
  end if;
end;
$$;
create index if not exists ad_report_links_created_by_idx on app.ad_report_links (created_by) where created_by is not null;
create index if not exists ad_report_links_revoked_by_idx on app.ad_report_links (revoked_by) where revoked_by is not null;

-- (c)
create or replace function app.recurring_card_update_messages_settle(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with ended as (
    select r.organization_id, r.cycle_id from app.recurring_card_update_messages r
      join app.jobs j on j.id = r.job_id
     where r.outcome = 'queued' and j.status in ('refused', 'dead')
     order by r.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of r skip locked
  )
  update app.recurring_card_update_messages r set outcome = 'failed', updated_at = now()
    from ended e where r.organization_id = e.organization_id and r.cycle_id = e.cycle_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.recurring_card_update_messages_settle(integer) from public, anon, authenticated, service_role;

create or replace function app.run_recurring_charge_upkeep() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('recurring_charge_upkeep', 0)) then
    return 0;
  end if;
  v_count := app.recurring_charges_mark_stale();
  v_count := v_count + app.send_recurring_billing_notices();
  -- RVW-216: pages whose card the webhook would no longer keep
  v_count := v_count + app.recurring_charge_setups_expire();
  -- RVW-217 (c): card-update notices whose job ended without sending
  v_count := v_count + app.recurring_card_update_messages_settle();
  return v_count;
end;
$$;
revoke all on function app.run_recurring_charge_upkeep() from public, anon, authenticated, service_role;

-- (d)
do $$
begin
  if to_regprocedure('public.email_reply_token_issue(uuid, uuid)') is not null then
    alter function public.email_reply_token_issue(uuid, uuid) rename to email_reply_token_issue_021573_retired;
    alter function public.email_reply_token_issue_021573_retired(uuid, uuid) set schema app;
  end if;
  if to_regprocedure('app.email_reply_token_issue_021573_retired(uuid, uuid)') is not null then
    revoke all on function app.email_reply_token_issue_021573_retired(uuid, uuid) from public, anon, authenticated, service_role;
  end if;
end;
$$;

notify pgrst, 'reload schema';
