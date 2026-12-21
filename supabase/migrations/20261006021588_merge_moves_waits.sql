-- =============================================================================
-- RVW-154 (ב) (review of 1 December 2026): a merge carries the duplicate's waiting automation runs (AUT-10..12)
-- =============================================================================
-- A run waiting in an AUT-11 wait keeps its record in app.automation_waits.entity_id. public.merge_records deletes the
-- duplicate, so its waiting runs stopped later at their resume with 'record_gone' ("the record no longer exists"), although
-- the person is still a record of the business: the kept one.
--
-- From the `merged` timeline entry (the pattern of app.merge_ai_step_tags, 021550, and app.merge_external_id, 021458),
-- app.merge_automation_waits takes each LIVE wait (ended_at null) of the business whose record is the duplicate, of the
-- merged record's own type (lead, contact or company; deals are never merged), and:
--   * moves it to the kept record (the wait's entity_id, and the run's entity_id so its log follows it to the kept record's
--     runs), when no live wait of the same rule is already on the kept record. Its resume then judges the kept record as
--     every resume does (live, not closed, the rule's conditions; 021425, 021432, 021463), so a kept lead that is converted
--     or disqualified stops the run there with its own reason;
--   * ends it 'record_merged' (app.automation_wait_end, the run 'stopped' with the text "the record was merged into a
--     record already waiting in this automation") when the kept record already has a live wait of the same rule, so one
--     merge never makes the same rule run twice on one record. Of two waits of one rule on the duplicate, the first (by
--     creation, then id) moves and the second ends.
-- A wait for an AI step's result (AUT-14, ai_step_key) moves like any wait: the step was asked about the duplicate, and its
-- result is recorded as today (the duplicate is gone: the step ends 'record_gone' and makes the wait due); the rest of the
-- run goes on on the kept record. The run_key is not changed (it names the event, not the record).
-- Only waits of the merge's own business and type are read (organization_id, entity_type, entity_id); a wait cannot belong
-- to another business than its rule (composite FK), and the business is read from the entry, never from the payload.
-- Locks: merge_records holds both records; the waits are taken `for update skip locked`, so a wait the waits job is
-- resuming at that moment (it holds the wait's row and may write the record) is left alone, never a deadlock: that resume
-- runs on the duplicate as before, and a wait it records next on the gone duplicate stops 'record_gone' (accepted, rare).
-- The wait's run row is taken with it (`for update of w, r skip locked`): a run whose rule is being deleted at that moment
-- (the delete holds the run and cascades to the wait) is skipped instead of meeting that delete in 40P01; the delete removes
-- the wait anyway (review).
-- A moved run keeps its run_key, which may hold the duplicate's id (a scheduled rule's key such as dormant:<id>:… or a date
-- trigger's key): such a rule may later start a fresh run on the kept record for the same event, beside the moved one.
-- Accepted (review): the key names the event as it was, and the scheduled rules' once-per-record keys were never shared
-- between two records.
-- The end reason constraint gains 'record_merged' (added not valid here, validated in _merge_moves_waits_validate.sql,
-- RVW-136). app.automation_wait_end: 021425's body plus the marked line. No pinned function is redefined. No statement
-- starts with drop; no row is removed. Safe to run twice.
-- =============================================================================

alter table app.automation_waits drop constraint if exists automation_waits_end_reason_check;
alter table app.automation_waits add constraint automation_waits_end_reason_check
  check (end_reason is null or end_reason in ('resumed', 'rule_off', 'record_gone', 'org_closed', 'feature_off', 'error',
                                              'conditions', 'record_closed', 'record_merged'))
  not valid;

-- the live waits of one record, read by the merge
create index if not exists automation_waits_entity_open_idx on app.automation_waits (organization_id, entity_type, entity_id)
  where ended_at is null;

create or replace function app.automation_wait_end(p_wait app.automation_waits, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  update app.automation_waits set ended_at = now(), end_reason = p_reason where id = p_wait.id and ended_at is null;
  update public.automation_runs r
     set steps = r.steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'error', 'error',
           case p_reason
             when 'rule_off' then 'the automation was switched off while waiting'
             when 'record_gone' then 'the record no longer exists'
             -- owner (596) ב: after a wait the rule's own conditions no longer hold, or the lead was closed
             when 'conditions' then 'the conditions of the automation no longer hold'
             when 'record_closed' then 'the lead was converted or marked not relevant'
             -- RVW-154 (ב): the record was merged into one already waiting in the same rule
             when 'record_merged' then 'the record was merged into a record already waiting in this automation'
             when 'org_closed' then 'the business is closed'
             when 'feature_off' then 'advanced automations are not in the plan'
             else 'the run stopped with an error'
           end)),
         status = 'stopped'
   where r.organization_id = p_wait.organization_id and r.id = p_wait.run_id and r.status = 'waiting';
end;
$$;
revoke all on function app.automation_wait_end(app.automation_waits, text) from public, anon, authenticated, service_role;

create or replace function app.merge_automation_waits() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_keep   uuid;
  v_type   text;
  v_wait   app.automation_waits%rowtype;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  -- a merge entry names exactly the kept record
  if num_nonnulls(new.lead_id, new.contact_id, new.company_id) <> 1 then
    return null;
  end if;
  if new.lead_id is not null then
    v_type := 'lead';
    v_keep := new.lead_id;
  elsif new.contact_id is not null then
    v_type := 'contact';
    v_keep := new.contact_id;
  else
    v_type := 'company';
    v_keep := new.company_id;
  end if;
  if v_merged = v_keep then
    return null;
  end if;

  for v_wait in
    select w.* from app.automation_waits w
      join public.automation_runs r on r.organization_id = w.organization_id and r.id = w.run_id
     where w.organization_id = new.organization_id and w.entity_type = v_type and w.entity_id = v_merged
       and w.ended_at is null
     order by w.created_at, w.id
     for update of w, r skip locked
  loop
    if exists (select 1 from app.automation_waits k
                where k.organization_id = new.organization_id and k.entity_type = v_type and k.entity_id = v_keep
                  and k.automation_id = v_wait.automation_id and k.ended_at is null) then
      perform app.automation_wait_end(v_wait, 'record_merged');
    else
      update app.automation_waits set entity_id = v_keep where id = v_wait.id;
      update public.automation_runs r
         set entity_id = v_keep
       where r.organization_id = new.organization_id and r.id = v_wait.run_id and r.entity_id = v_merged;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function app.merge_automation_waits() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_automation_waits after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null or new.company_id is not null)
        and new.metadata ? 'merged_id')
  execute function app.merge_automation_waits();
