-- =============================================================================
-- 021370 BIL-10 (owner, 24 November 2026, answer (494) ב): the owner cancels a paid subscription.
-- =============================================================================
-- Monthly and annual alike: the subscription ends at the end of the period already paid, with NO refund of any kind (no
-- pro-rata, nothing returned; nothing here charges or refunds). From the end the business is read-only for 30 days, then it is
-- closed: status 'cancelled' (the lead's note on (489): "ביטול המנוי, 494 ב, יעביר אותו לבוטל אחרי 30 יום קריאה בלבד").
-- 'cancelled' and not 'suspended' because the owner asked for the end: it is BIL-08/BIL-09's closed state (the owner keeps
-- the role to read the plan screen and take the full export, as app.membership_role gives the owner in every closed
-- business), BIL-09's cancel-after-suspension run never reads it (suspended businesses only), and BIL-11 can cover it
-- (below). Only a business THIS run closed may still pay to reopen ((505) ב, below); one staff cancelled by hand cannot.
-- Customer-facing wording is a DRAFT until the lawyer approves it.
-- Correction of 021369's header (applied, not edited): "Not ended: billing's read-only ... billing never suspends it
-- (follow-up: BIL-10)" is now: BIL-10's read-only is still not ended, but BIL-10's closure ('cancelled') is, as below.
--
-- Built on what exists: public.subscriptions.cancel_at_period_end (foundation) is THE flag; BIL-04's renewal scan
-- (app.queue_billing_renewals) already skips such a subscription and public.billing_claim answers 'changed' for a renewal
-- of one, so a cancelled period is never renewed or charged. public.billing_scheduled_cancel stays what it is (it drops a
-- scheduled plan/seat/cycle CHANGE, not the subscription); the cancel has its own two owner functions.
--
-- * app.billing_cancellations (RLS on, no grants; cascades with the business): one row per cancel; at most one open
--   (ended_at null). scheduled_at/by, period_end (the subscription's current_period_end then: the first instant without
--   service), reminder_due (the cancel was made more than 7 days before the end), reminder_at, read_only_at, closes_at,
--   closed_at, ended_at/ended_reason (withdrawn | staff | changed | status_changed | reopened), failures, gave_up_at,
--   last_failure_at, last_turn_at.
-- * public.billing_cancel_schedule(org) (definer, authenticated; app.billing_owner_check: an active OWNER by
--   app.membership_role, never a support session, a business billing may act on): only while a paid period runs (subscription
--   active with a provider, its period's end after the business's today), else P0001 hint billing:cancel_unpaid. Sets
--   cancel_at_period_end, opens the row, audit 'billing_cancel', one bell notice to the active owners with the end date.
--   Twice = the same answer ({already:true}).
-- * public.billing_cancel_withdraw(org) (same rights): while the period has not ended (else billing:cancel_ended) the flag is
--   cleared and the open row ended 'withdrawn' (the renewal then runs as usual), audit 'billing_cancel_withdraw', a notice.
--   After the end there is nothing to withdraw: during the 30 read-only days the owner buys a plan again on the plan screen.
--   The read-only step sets app.billing_accounts.payment_closed_at, so app.billing_reopenable / billing_status_ok let the owner
--   pay, app.billing_plan_change answers a 'purchase' (the subscription is no longer active), and the paid purchase opens the
--   business through app.billing_reopen's own rules (never after a staff status change; once 'cancelled', only per (505) ב).
-- * pg_cron 'crm-billing-cancellations' (hourly at :29) runs app.run_billing_cancellations(now, 200, null): due rows in
--   turns (oldest last_turn_at first), at most 200 a run, each in its own exception block (a failure counts on the row and is
--   logged 'billing.cancel_failed' with the SQLSTATE only; a clean turn resets the count; 3 in a row = given up, logged once
--   'billing.cancel_gave_up', never acted on again). Lock order, every path: the subscription row, the business row, the
--   cancellation row (the owner functions and app.billing_apply_paid -> app.billing_reopen -> the status trigger take the same).
--     Stops first: a staff hand assignment (app.platform_assignments) or an 'organization.status' platform-log entry at or after
--     scheduled_at ends the row 'staff' (BIL-08's rule; staff never set the status in this flow); a cleared flag ends it
--     'changed'. A business with an ADM-03 deletion pending, or deleted, is left out of the selection before any lock and
--     judged again once the locks are held (nothing moves meanwhile).
--     Reminder: 7 days before the end, once, only when the cancel was made earlier than that.
--     Read-only (at the end): the business 'active'/'past_due' -> 'read_only', the subscription 'cancelled', payment_closed_at,
--     read_only_at = now() and the platform-log mark 'billing.cancel_read_only' at the same now(); closes_at = the start of the
--     business's local day 30 days after greatest(the end's day, today); one notice.
--     Closed (at closes_at): 'read_only' -> 'cancelled', closed_at = now() and the mark 'billing.cancel_closed' at the same
--     now(); one notice. The row stays open (ended_at null) as the record of the closure.
-- * Trigger organizations_billing_cancel_status (after update of status; app.billing_cancel_status, definer): any status change
--   the run did not make itself (transaction setting app.billing_cancel_step = the business) ends the business's open row:
--   'reopened' only when app.billing_reopen made it (its transaction setting app.billing_reopening = the business; it also
--   ends the row itself first), else 'status_changed'. So an open row with closed_at set means the business has stayed in the
--   status the run gave it.
-- * BIL-11: app.subscription_end_since (redefined from 021369, its body unchanged after the new branch) also counts a
--   'cancelled' business whose open BIL-10 row has closed_at and a 'billing.cancel_closed' mark at that very time; the end is
--   closed_at; a staff touch (an assignment or an 'organization.status' entry) at or after scheduled_at (M1, below) and ADM-03's
--   pending deletion leave it out. A hand change never counts: it carries no mark and ends the row.
-- * public.billing_summary (redefined from 021347, one key added): 'cancellation' {state scheduled|read_only|closed,
--   automatic, period_end, closes_on, can_withdraw} and 'can_cancel'.
--
-- Owner's answers on the edge cases (DECISIONS.md "ביטול מנוי: מקרי קצה"), and the review's findings:
-- * (503) ב: scheduling a cancel clears a scheduled plan/seat/cycle change, and the notice says so.
-- * (504) ב: while a cancel is scheduled no change is quoted or made (added seats, an upgrade, a next-cycle change):
--   app.billing_plan_change answers billing:cancel_scheduled, raised by public.billing_change_begin (pinned, redefined from
--   021347 with that one case); the message sends the owner to withdraw the cancel first. A cancel is refused while a charge
--   is still open (billing:busy), so no charge already queued can land after it.
-- * (505) ב: the owner may pay and reopen a business BIL-10's run closed (never one staff cancelled by hand, never a deleted
--   one or one whose ADM-03 deletion is pending). One rule, app.billing_cancel_closed_since: an open row with closed_at, the
--   run's 'billing.cancel_closed' mark at that very time, and no staff touch since scheduled_at. app.billing_org_open lets
--   such a business be billed, app.billing_reopenable (pinned, redefined from 021346) answers true for it, and
--   app.billing_reopen (pinned, redefined from 021346) also opens 'cancelled', ends the cancel row 'reopened' and clears the
--   flag. A waiting BIL-11 row is NOT touched here (lock order: BIL-11 takes its row, then the business): BIL-11's own run
--   closes it 'reopened' on its next pass, and its deletion branch judges the business again under the business's lock.
--   Accepted: a charge claimed before a BIL-11/ADM-03 purge may be charged on a business then deleted (as for suspended).
--   app.subscription_end_notify (redefined from 021369): a business that may still pay is told to choose a plan and pay on
--   the plan screen, not to contact support.
-- * (506) ב: one notice a week before the closure (close_notice_at; due from 8 days before, the start of the local day
--   that leaves 7 full days), linking to the plan screen, where the read-only section
--   links to the full export and to choosing a plan. The closure waits for that notice: a run that is late sends it first
--   and moves the closure to the start of the local day today + 8 (7 full days, as BIL-11), so the date it shows is the real
--   one. The notice counts only when it reached an active owner; otherwise the next run tries again, and a business with no
--   active owner at all is closed on its schedule (there is nobody to tell, and keeping it open would keep it free).
-- * M1: BIL-11's staff checks on a BIL-10 closure count from scheduled_at, not closed_at.
-- * M2 (lead's choice): a staff touch BEFORE the owner scheduled the cancel does not exclude the business: the cancel and
--   everything after it are the owner's own; only a touch at or after scheduled_at hands the business to staff.
-- * M3: a cancel that stopped (staff, status_changed, changed) or was given up keeps cancel_at_period_end, so the business is
--   never charged again by itself; public.platform_billing_businesses (redefined from 021366) shows it as "ביטול נעצר – דורש
--   טיפול" (cancel_stopped, state 'cancel_stopped', part of 'attention').
-- * L1 / L2: the run's selection leaves out deleted businesses and businesses with an ADM-03 deletion pending, before any
--   lock is taken; a pending deletion is judged again after the locks.
-- No line drops anything, no row is deleted, nothing is granted to anon. Safe to run twice.

create table if not exists app.billing_cancellations (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  scheduled_at    timestamptz not null default now(),
  scheduled_by    uuid,
  period_end      timestamptz not null,
  reminder_due    boolean not null default false,
  reminder_at     timestamptz,
  read_only_at    timestamptz,
  closes_at       timestamptz,
  close_notice_at timestamptz,
  closed_at       timestamptz,
  ended_at        timestamptz,
  ended_reason    text,
  failures        integer not null default 0,
  gave_up_at      timestamptz,
  last_failure_at timestamptz,
  last_turn_at    timestamptz,
  constraint billing_cancellations_reason check (
    (ended_at is null) = (ended_reason is null)
    and (ended_reason is null or ended_reason in ('withdrawn', 'staff', 'changed', 'status_changed', 'reopened'))),
  constraint billing_cancellations_steps check (
    (read_only_at is null or closes_at is not null) and (closed_at is null or read_only_at is not null)),
  constraint billing_cancellations_failures check (failures >= 0)
);
alter table app.billing_cancellations enable row level security;
revoke all on app.billing_cancellations from public, anon, authenticated, service_role;
alter table app.billing_cancellations add column if not exists close_notice_at timestamptz;
create index if not exists billing_cancellations_org_idx on app.billing_cancellations (organization_id, scheduled_at);
create unique index if not exists billing_cancellations_open_idx
  on app.billing_cancellations (organization_id) where ended_at is null;
create index if not exists billing_cancellations_turn_idx
  on app.billing_cancellations (last_turn_at nulls first, id) where ended_at is null and closed_at is null and gave_up_at is null;

-- "DD/MM/YYYY" of a business date
create or replace function app.billing_cancel_day(p_day date) returns text
language sql immutable
set search_path = ''
as $$ select to_char(p_day, 'DD/MM/YYYY') $$;
revoke all on function app.billing_cancel_day(date) from public, anon, authenticated, service_role;

-- one 'system' notice to the active owners, opening the plan screen (entity 'subscription'); DRAFT wording by the callers
create or replace function app.billing_cancel_notice(p_org uuid, p_title text, p_body text) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select m.organization_id, m.user_id, 'system', p_title, p_body, 'subscription', m.organization_id
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.billing_cancel_notice(uuid, text, text) from public, anon, authenticated, service_role;

-- The one rule of a business BIL-10's run closed: its closure time, or null. The open row (any later status change ends
-- it, app.billing_cancel_status) carries closed_at, the run's own mark is at that very time, the business is 'cancelled'
-- and not deleted, and staff touched nothing since the owner scheduled the cancel (M1; M2: a touch before scheduled_at
-- does not count, the cancel was the owner's own).
create or replace function app.billing_cancel_closed_since(p_org uuid) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.billing_cancellations%rowtype;
begin
  if not exists (select 1 from public.organizations o where o.id = p_org and o.deleted_at is null and o.status = 'cancelled') then
    return null;
  end if;
  select * into v_row from app.billing_cancellations c
   where c.organization_id = p_org and c.ended_at is null and c.closed_at is not null;
  if v_row.id is null
     or not exists (select 1 from app.platform_log l
                     where l.organization_id = p_org and l.action = 'billing.cancel_closed' and l.created_at = v_row.closed_at)
     or exists (select 1 from app.platform_assignments pa
                 where pa.organization_id = p_org and pa.assigned_at >= v_row.scheduled_at)
     or exists (select 1 from app.platform_log l
                 where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= v_row.scheduled_at) then
    return null;
  end if;
  return v_row.closed_at;
end;
$$;
revoke all on function app.billing_cancel_closed_since(uuid) from public, anon, authenticated, service_role;

-- (505) ב: the owner may pay to reopen it, unless ADM-03's deletion is on its way
create or replace function app.billing_cancel_reopenable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.billing_cancel_closed_since(p_org) is not null and not app.org_deletion_pending(p_org)
$$;
revoke all on function app.billing_cancel_reopenable(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The status trigger: a change the run did not make ends the open cancel
-- ----------------------------------------------------------------------------
create or replace function app.billing_cancel_status() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and coalesce(current_setting('app.billing_cancel_step', true), '') is distinct from new.id::text then
    update app.billing_cancellations c
       set ended_at = now(),
           ended_reason = case when coalesce(current_setting('app.billing_reopening', true), '') = new.id::text
                               then 'reopened' else 'status_changed' end
     where c.organization_id = new.id and c.ended_at is null;
  end if;
  return null;
end;
$$;
revoke all on function app.billing_cancel_status() from public, anon, authenticated, service_role;

create or replace trigger organizations_billing_cancel_status after update of status on public.organizations
  for each row execute function app.billing_cancel_status();

-- ----------------------------------------------------------------------------
-- The owner's two functions
-- ----------------------------------------------------------------------------
create or replace function public.billing_cancel_schedule(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_end date;
  v_had_change boolean := false;
begin
  perform app.billing_owner_check(p_org);
  select * into v_sub from public.subscriptions s where s.organization_id = p_org for update;
  -- (504): a charge still open could land after the cancel
  if exists (select 1 from app.billing_requests r
              where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end if;
  if v_sub.organization_id is null or v_sub.status <> 'active' or v_sub.provider is null or v_sub.current_period_end is null
     or app.billing_day_of(p_org, v_sub.current_period_end) <= app.billing_today(p_org) then
    raise exception 'there is no paid period to cancel' using errcode = 'P0001', hint = 'billing:cancel_unpaid';
  end if;
  v_end := app.billing_day_of(p_org, v_sub.current_period_end);
  if v_sub.cancel_at_period_end then
    return jsonb_build_object('status', 'scheduled', 'already', true, 'period_end', v_end);
  end if;
  update public.subscriptions s set cancel_at_period_end = true, updated_at = now() where s.organization_id = p_org;
  -- (503) ב: a scheduled plan/seat/cycle change is dropped
  update app.billing_accounts a
     set next_plan_key = null, next_seats = null, next_cycle = null, next_set_at = null, next_set_by = null, updated_at = now()
   where a.organization_id = p_org
     and (a.next_plan_key is not null or a.next_seats is not null or a.next_cycle is not null);
  v_had_change := found;
  -- an open row left by an earlier cancel that staff took over is closed first (one open row per business)
  update app.billing_cancellations c set ended_at = now(), ended_reason = 'changed'
   where c.organization_id = p_org and c.ended_at is null;
  insert into app.billing_cancellations (organization_id, scheduled_by, period_end, reminder_due)
  values (p_org, auth.uid(), v_sub.current_period_end, v_sub.current_period_end - interval '7 days' > now());
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_cancel', 'subscriptions', p_org,
          jsonb_build_object('period_end', v_end, 'change_dropped', v_had_change));
  -- DRAFT wording
  perform app.billing_cancel_notice(p_org, 'המנוי יבוטל ב-' || app.billing_cancel_day(v_end),
    'המנוי בוטל לבקשתכם. העסק ימשיך לפעול כרגיל עד ' || app.billing_cancel_day(v_end - 1) || ' (כולל), סוף התקופה ששולמה. '
    || 'אין החזר כספי על התקופה ששולמה. מ-' || app.billing_cancel_day(v_end) || ' העסק יעבור למצב קריאה בלבד ל-30 יום, '
    || 'ואחר כך הגישה אליו תיסגר. עד ' || app.billing_cancel_day(v_end - 1) || ' אפשר לחזור בכם במסך החבילה.'
    || case when v_had_change then ' השינוי שתוכנן בחבילה למחזור הבא בוטל.' else '' end);
  return jsonb_build_object('status', 'scheduled', 'period_end', v_end, 'change_dropped', v_had_change);
end;
$$;
revoke all on function public.billing_cancel_schedule(uuid) from public, anon;
grant execute on function public.billing_cancel_schedule(uuid) to authenticated;

create or replace function public.billing_cancel_withdraw(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  perform app.billing_owner_check(p_org);
  select * into v_sub from public.subscriptions s where s.organization_id = p_org for update;
  if v_sub.organization_id is null or not v_sub.cancel_at_period_end then
    return jsonb_build_object('status', 'none');
  end if;
  if v_sub.status <> 'active' or v_sub.current_period_end is null
     or app.billing_day_of(p_org, v_sub.current_period_end) <= app.billing_today(p_org) then
    raise exception 'the paid period has ended' using errcode = 'P0001', hint = 'billing:cancel_ended';
  end if;
  update public.subscriptions s set cancel_at_period_end = false, updated_at = now() where s.organization_id = p_org;
  update app.billing_cancellations c set ended_at = now(), ended_reason = 'withdrawn'
   where c.organization_id = p_org and c.ended_at is null;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_cancel_withdraw', 'subscriptions', p_org, '{}'::jsonb);
  -- DRAFT wording
  perform app.billing_cancel_notice(p_org, 'ביטול המנוי בוטל',
    'המנוי ממשיך כרגיל ויתחדש בסוף התקופה, ב-' || app.billing_cancel_day(app.billing_day_of(p_org, v_sub.current_period_end)) || '.');
  return jsonb_build_object('status', 'withdrawn');
end;
$$;
revoke all on function public.billing_cancel_withdraw(uuid) from public, anon;
grant execute on function public.billing_cancel_withdraw(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The run. p_now and p_org exist for the tests; the cron passes neither.
-- ----------------------------------------------------------------------------
create or replace function app.run_billing_cancellations(
  p_now timestamptz default now(),
  p_limit integer default 200,
  p_org uuid default null
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  t record;
  v_row app.billing_cancellations%rowtype;
  v_sub public.subscriptions;
  v_status public.org_status;
  v_end date;
  v_closes timestamptz;
  v_reminders integer := 0;
  v_read_only integer := 0;
  v_closed integer := 0;
  v_stopped integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_gave_up integer := 0;
begin
  for t in
    select c.id, c.organization_id, c.failures
      from app.billing_cancellations c
      join public.organizations o on o.id = c.organization_id and o.deleted_at is null
     where c.ended_at is null and c.closed_at is null and c.gave_up_at is null
       and (p_org is null or c.organization_id = p_org)
       and ((c.read_only_at is null and p_now >= c.period_end - interval '7 days'
             and (p_now >= c.period_end or (c.reminder_due and c.reminder_at is null)))
            or (c.read_only_at is not null
                and (p_now >= c.closes_at or (c.close_notice_at is null and p_now >= c.closes_at - interval '8 days'))))
       -- L2: ADM-03's deletion is on its way: nothing moves, and no lock is taken
       and not app.org_deletion_pending(c.organization_id)
     order by c.last_turn_at nulls first, c.id
     limit greatest(coalesce(p_limit, 0), 0)
  loop
    begin
      -- lock order: the subscription, the business, the cancellation row
      select * into v_sub from public.subscriptions s where s.organization_id = t.organization_id for update skip locked;
      if v_sub.organization_id is null then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      select o.status into v_status from public.organizations o
       where o.id = t.organization_id and o.deleted_at is null for update;
      select * into v_row from app.billing_cancellations c where c.id = t.id for update;
      if v_status is null or v_row.ended_at is not null or v_row.closed_at is not null or v_row.gave_up_at is not null then
        continue;
      end if;
      -- L4: judged again under the locks
      if app.org_deletion_pending(t.organization_id) then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      -- staff took the business by hand (BIL-08's rule)
      if exists (select 1 from app.platform_assignments pa
                  where pa.organization_id = t.organization_id and pa.assigned_at >= v_row.scheduled_at)
         or exists (select 1 from app.platform_log l
                     where l.organization_id = t.organization_id and l.action = 'organization.status'
                       and l.created_at >= v_row.scheduled_at) then
        update app.billing_cancellations c set ended_at = now(), ended_reason = 'staff' where c.id = t.id;
        perform app.log_platform('billing.cancel_stopped', t.organization_id, jsonb_build_object('reason', 'staff'));
        v_stopped := v_stopped + 1;
        continue;
      end if;

      if v_row.read_only_at is null then
        if not v_sub.cancel_at_period_end then
          update app.billing_cancellations c set ended_at = now(), ended_reason = 'changed' where c.id = t.id;
          v_stopped := v_stopped + 1;
          continue;
        end if;
        v_end := app.billing_day_of(t.organization_id, v_row.period_end);
        if p_now >= v_row.period_end then
          -- the paid period ended: read-only for 30 days (the run's own status change)
          perform set_config('app.billing_cancel_step', t.organization_id::text, true);
          update public.organizations o set status = 'read_only'
           where o.id = t.organization_id and o.status in ('active', 'past_due');
          if not found then
            perform set_config('app.billing_cancel_step', '', true);
            update app.billing_cancellations c set ended_at = now(), ended_reason = 'status_changed' where c.id = t.id;
            v_stopped := v_stopped + 1;
            continue;
          end if;
          perform set_config('app.billing_cancel_step', '', true);
          update public.subscriptions s set status = 'cancelled', updated_at = now() where s.organization_id = t.organization_id;
          insert into app.billing_accounts (organization_id) values (t.organization_id) on conflict (organization_id) do nothing;
          update app.billing_accounts a set payment_closed_at = now(), updated_at = now()
           where a.organization_id = t.organization_id;
          v_closes := app.billing_day_start(t.organization_id,
                        greatest(v_end, app.billing_day_of(t.organization_id, p_now)) + 30);
          update app.billing_cancellations c set read_only_at = now(), closes_at = v_closes where c.id = t.id;
          perform app.log_platform('billing.cancel_read_only', t.organization_id,
            jsonb_build_object('period_end', v_end, 'closes_on', app.billing_day_of(t.organization_id, v_closes)));
          -- DRAFT wording
          perform app.billing_cancel_notice(t.organization_id, 'המנוי הסתיים: העסק במצב קריאה בלבד',
            'המנוי בוטל והתקופה ששולמה הסתיימה. עד ' || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes) - 1)
            || ' (30 יום) אפשר לצפות בנתונים ולהוריד אותם, אבל לא לשנות. ב-'
            || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes))
            || ' הגישה לעסק תיסגר. כדי להמשיך לעבוד, רכשו חבילה במסך החבילה לפני כן.');
          v_read_only := v_read_only + 1;
        elsif v_row.reminder_due and v_row.reminder_at is null then
          update app.billing_cancellations c set reminder_at = now() where c.id = t.id;
          -- DRAFT wording
          perform app.billing_cancel_notice(t.organization_id, 'תזכורת: המנוי יסתיים ב-' || app.billing_cancel_day(v_end),
            'ביקשתם לבטל את המנוי. העסק פועל כרגיל עד ' || app.billing_cancel_day(v_end - 1)
            || ' (כולל), ואחר כך יעבור למצב קריאה בלבד ל-30 יום. אין החזר כספי. עד אז אפשר לחזור בכם במסך החבילה.');
          v_reminders := v_reminders + 1;
        end if;
      elsif v_row.close_notice_at is null
            and exists (select 1 from public.memberships m
                         where m.organization_id = t.organization_id and m.status = 'active' and m.role = 'owner') then
        -- (506) ב: 7 days before the closure, once; a late run moves the closure to the start of the local day today + 8
        -- (7 full days after the notice's day, as BIL-11)
        v_closes := greatest(v_row.closes_at,
                             app.billing_day_start(t.organization_id, app.billing_day_of(t.organization_id, p_now) + 8));
        -- DRAFT wording
        if app.billing_cancel_notice(t.organization_id,
             'בעוד שבוע הגישה לעסק תיסגר: ' || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes)),
             'המנוי בוטל, והעסק במצב קריאה בלבד. ב-' || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes))
             || ' הגישה לעסק תיסגר. עד אז אפשר להוריד את כל הנתונים (הגדרות, ייבוא וייצוא, ייצוא מלא), '
             || 'או לחדש את המנוי: בחרו חבילה ושלמו עליה במסך החבילה.') > 0 then
          -- counted only when it reached an active owner; otherwise the next run tries again
          update app.billing_cancellations c set close_notice_at = now(), closes_at = v_closes where c.id = t.id;
          v_reminders := v_reminders + 1;
        end if;
      elsif p_now >= v_row.closes_at then
        -- (with no active owner at all there is nobody to tell: closed on its schedule)
        -- 30 read-only days are over: closed
        perform set_config('app.billing_cancel_step', t.organization_id::text, true);
        update public.organizations o set status = 'cancelled' where o.id = t.organization_id and o.status = 'read_only';
        if not found then
          perform set_config('app.billing_cancel_step', '', true);
          update app.billing_cancellations c set ended_at = now(), ended_reason = 'status_changed' where c.id = t.id;
          v_stopped := v_stopped + 1;
          continue;
        end if;
        perform set_config('app.billing_cancel_step', '', true);
        update app.billing_cancellations c set closed_at = now() where c.id = t.id;
        perform app.log_platform('billing.cancel_closed', t.organization_id, '{}'::jsonb);
        -- DRAFT wording
        perform app.billing_cancel_notice(t.organization_id, 'הגישה לעסק נסגרה',
          'המנוי בוטל ו-30 ימי הקריאה בלבד הסתיימו, ולכן הגישה לעסק נסגרה. הבעלים עדיין יכולים להוריד את כל הנתונים. '
          || 'כדי לפתוח את העסק מחדש, בחרו חבילה ושלמו עליה במסך החבילה.');
        v_closed := v_closed + 1;
      end if;
      update app.billing_cancellations c set failures = 0, last_turn_at = p_now where c.id = t.id;
    exception when others then
      update app.billing_cancellations c
         set failures = c.failures + 1, last_failure_at = p_now, last_turn_at = p_now,
             gave_up_at = case when c.failures + 1 >= 3 then p_now end
       where c.id = t.id;
      insert into app.platform_log (actor_id, action, organization_id, details)
      values (null, 'billing.cancel_failed', t.organization_id, jsonb_build_object('code', sqlstate));
      if t.failures + 1 >= 3 then
        insert into app.platform_log (actor_id, action, organization_id, details)
        values (null, 'billing.cancel_gave_up', t.organization_id, jsonb_build_object('failures', t.failures + 1));
        v_gave_up := v_gave_up + 1;
      end if;
      raise warning 'run_billing_cancellations: business % (%)', t.organization_id, sqlstate;
      v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('reminders', v_reminders, 'read_only', v_read_only, 'closed', v_closed, 'stopped', v_stopped,
    'skipped', v_skipped, 'failed', v_failed, 'gave_up', v_gave_up);
end;
$$;
revoke all on function app.run_billing_cancellations(timestamptz, integer, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- BIL-11: a business BIL-10 closed counts as ended (redefined from 021369; the rest of the body unchanged)
-- ----------------------------------------------------------------------------
create or replace function app.subscription_end_since(p_org uuid) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
  v_s app.org_suspensions%rowtype;
  v_closed timestamptz;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null;
  if v_status is null or not app.org_status_closed(v_status) then
    return null;
  end if;
  -- BIL-10: closed by the cancel run itself (app.billing_cancel_closed_since: its open row, its mark at the same time, and
  -- M1 / M2: no staff touch since the owner scheduled the cancel)
  if v_status = 'cancelled' then
    v_closed := app.billing_cancel_closed_since(p_org);
    if v_closed is not null then
      if app.org_deletion_pending(p_org) then
        return null;
      end if;
      return v_closed;
    end if;
  end if;
  if v_status = 'suspended' then
    select * into v_s from app.org_suspensions s where s.organization_id = p_org and s.ended_at is null;
  else
    select * into v_s from app.org_suspensions s
     where s.organization_id = p_org and s.ended_at is not null
     order by s.ended_at desc, s.id desc limit 1;
    -- cancelled by BIL-09's own run, nothing else
    if v_s.id is null or v_s.ended_reason is distinct from 'cancelled' or v_s.cancelled_at is null
       or v_s.cancelled_at <> v_s.ended_at
       or not exists (select 1 from app.platform_log l
                       where l.organization_id = p_org and l.action = 'suspension.cancelled'
                         and l.created_at = v_s.ended_at) then
      return null;
    end if;
  end if;
  -- the suspension itself was the trial end's automatic closure
  if v_s.id is null or not app.subscription_end_trial_closed(p_org, v_s.suspended_at) then
    return null;
  end if;
  -- a closure staff touched by hand stays with staff (RVW-24's rule)
  if app.suspension_by_staff(p_org, v_s.suspended_at)
     or exists (select 1 from app.platform_log l
                 where l.organization_id = p_org and l.action = 'organization.status'
                   and l.created_at >= v_s.suspended_at) then
    return null;
  end if;
  -- the owner's own deletion (ADM-03) is already on its way
  if app.org_deletion_pending(p_org) then
    return null;
  end if;
  return v_s.suspended_at;
end;
$$;
revoke all on function app.subscription_end_since(uuid) from public, anon, authenticated, service_role;

-- BIL-11's notice (redefined from 021369; DRAFT wording): a business BIL-10 closed is told to pay on the plan screen
create or replace function app.subscription_end_notify(p_org uuid, p_days integer, p_at timestamptz) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_day text := app.org_deletion_day(p_org, p_at);
  v_status public.org_status;
  v_title text;
  v_body text;
  v_n integer;
begin
  select o.status into v_status from public.organizations o where o.id = p_org;
  v_title := case when p_days = 30 then 'העסק יימחק ב-' else 'תזכורת: העסק יימחק ב-' end || v_day;
  v_body := 'המנוי של העסק הסתיים. ב-' || v_day || ' יימחקו כל נתוני העסק וקבציו, ואי אפשר יהיה לשחזר אותם. '
    || case when v_status = 'cancelled' and not app.billing_cancel_reopenable(p_org)
            then 'כדי שהעסק לא יימחק, פנו לתמיכה לפני כן. '
            -- BIL-10 (505) ב: a business the cancel run closed may still pay to reopen
            when v_status = 'cancelled'
            then 'כדי שהעסק לא יימחק, בחרו חבילה ושלמו עליה במסך החבילה. '
            else 'כדי שהעסק לא יימחק, חדשו את המנוי במסך החבילה. ' end
    || 'עד אז אפשר להוריד את כל הנתונים.';
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select m.organization_id, m.user_id, 'system', v_title, v_body, 'subscription', m.organization_id
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.subscription_end_notify(uuid, integer, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The billing screen's read (redefined from 021347; adds 'cancellation' and 'can_cancel')
-- ----------------------------------------------------------------------------
create or replace function public.billing_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_can app.billing_cancellations;
  v_today date;
  v_end date;
  v_state text;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  select * into v_can from app.billing_cancellations c where c.organization_id = p_org and c.ended_at is null;
  v_today := app.billing_today(p_org);
  v_end := case when v_sub.current_period_end is not null then app.billing_day_of(p_org, v_sub.current_period_end) end;
  v_state := case when v_can.closed_at is not null then 'closed'
                  when v_can.read_only_at is not null then 'read_only'
                  when v_can.id is not null or v_sub.cancel_at_period_end then 'scheduled' end;
  return jsonb_build_object(
    'allowed', true,
    'owner', app.membership_role(p_org) = 'owner',
    'open', app.billing_org_open(p_org),
    'today', v_today,
    'seats_in_use', app.billing_seats_in_use(p_org),
    'subscription', jsonb_build_object(
      'plan_key', v_sub.plan_key, 'status', v_sub.status, 'billing_cycle', v_sub.billing_cycle, 'seats', v_sub.seats,
      'paid', v_sub.provider is not null,
      'period_start', case when v_sub.current_period_start is not null then app.billing_day_of(p_org, v_sub.current_period_start) end,
      'period_end', v_end),
    -- BIL-10: the scheduled cancel, the end date and the read-only period
    'can_cancel', app.membership_role(p_org) = 'owner' and v_state is null and v_sub.status = 'active'
                  and v_sub.provider is not null and v_end is not null and v_end > v_today
                  and app.billing_org_open(p_org) and app.billing_status_ok(p_org),
    'cancellation', case when v_state is not null then jsonb_build_object(
      'state', v_state,
      'automatic', v_can.id is not null,
      'period_end', case when v_can.id is not null then app.billing_day_of(p_org, v_can.period_end) else v_end end,
      'closes_on', case when v_can.closes_at is not null then app.billing_day_of(p_org, v_can.closes_at) end,
      'can_withdraw', app.membership_role(p_org) = 'owner' and v_state = 'scheduled' and v_sub.cancel_at_period_end
                      and v_sub.status = 'active' and v_end is not null and v_end > v_today) end,
    'method', case when v_acc.token_ciphertext is not null then
      jsonb_build_object('last4', v_acc.card_last4, 'exp_month', v_acc.card_exp_month, 'exp_year', v_acc.card_exp_year,
                         'set_at', v_acc.token_set_at) end,
    'next', case when v_acc.next_plan_key is not null or v_acc.next_seats is not null or v_acc.next_cycle is not null then
      jsonb_build_object('plan_key', v_acc.next_plan_key, 'seats', v_acc.next_seats, 'billing_cycle', v_acc.next_cycle) end,
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'purpose', r.purpose, 'status', r.status, 'total_agorot', r.total_agorot,
        'period_start', r.period_start, 'period_end', r.period_end, 'plan_key', r.plan_key, 'seats', r.seats,
        'hosted_url', case when r.status = 'page_ready' then r.hosted_url end, 'error_code', r.error_code,
        'created_at', r.created_at) order by r.created_at desc)
      from (select * from app.billing_requests q where q.organization_id = p_org order by q.created_at desc limit 20) r), '[]'::jsonb),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object(
        'number', i.number, 'issued_on', i.issued_on, 'description', i.description, 'net_agorot', i.net_agorot,
        'vat_rate_bp', i.vat_rate_bp, 'vat_agorot', i.vat_agorot, 'total_agorot', i.total_agorot, 'status', i.status,
        'emailed', i.emailed_at is not null) order by i.number desc)
      from (select * from app.billing_invoices v where v.organization_id = p_org order by v.number desc limit 50) i), '[]'::jsonb));
end;
$$;
revoke all on function public.billing_summary(uuid) from public, anon;
grant execute on function public.billing_summary(uuid) to authenticated;


-- ----------------------------------------------------------------------------
-- Billing's rules (redefined from their latest bodies; app.billing_reopenable, app.billing_reopen and
-- public.billing_change_begin are pinned by md5 in test 396 and need a fresh review)
-- ----------------------------------------------------------------------------
create or replace function app.billing_org_open(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (exists (select 1 from public.organizations o
                   where o.id = p_org and o.deleted_at is null and o.status <> 'cancelled')
          -- BIL-10 (505) ב: a business the cancel run closed may pay to reopen
          or app.billing_cancel_reopenable(p_org))
         and not app.org_deletion_pending(p_org)
$$;
revoke all on function app.billing_org_open(uuid) from public, anon, authenticated, service_role;

create or replace function app.billing_reopenable(p_org uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
  v_since timestamptz;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null;
  -- BIL-10 (505) ב: closed by the cancel run (never by staff's hand), and no ADM-03 deletion on its way
  if v_status = 'cancelled' then
    return app.billing_cancel_reopenable(p_org);
  end if;
  if v_status is null or v_status not in ('read_only', 'suspended') then
    return false;
  end if;
  select greatest((select a.payment_closed_at from app.billing_accounts a where a.organization_id = p_org),
                  (select max(tr.read_only_done_at) from app.trial_end_transitions tr where tr.organization_id = p_org))
    into v_since;
  return v_since is not null
     and not exists (select 1 from app.platform_log l
                      where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= v_since)
     and not exists (select 1 from app.platform_assignments pa
                      where pa.organization_id = p_org and pa.kind = 'status' and pa.assigned_at >= v_since);
end;
$$;
revoke all on function app.billing_reopenable(uuid) from public, anon, authenticated, service_role;

create or replace function app.billing_reopen(p_org uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null for update;
  if v_status is null or not app.billing_reopenable(p_org) then
    return false;
  end if;
  -- BIL-10: a payment ends an open cancel ('reopened', before the status change) and clears its flag. A waiting BIL-11 row
  -- is left to BIL-11's own run (lock order), which closes it 'reopened'.
  update app.billing_cancellations c set ended_at = now(), ended_reason = 'reopened'
   where c.organization_id = p_org and c.ended_at is null;
  if found then
    update public.subscriptions s set cancel_at_period_end = false, updated_at = now()
     where s.organization_id = p_org and s.cancel_at_period_end;
  end if;
  -- the status trigger labels a change it sees here 'reopened' (L5)
  perform set_config('app.billing_reopening', p_org::text, true);
  update public.organizations o set status = 'active'
   where o.id = p_org and o.status in ('read_only', 'suspended', 'cancelled');
  perform set_config('app.billing_reopening', '', true);
  update app.billing_accounts a set payment_closed_at = null, updated_at = now() where a.organization_id = p_org;
  update app.trial_end_transitions tr set ended_at = now(), ended_reason = 'manual'
   where tr.organization_id = p_org and tr.ended_at is null;
  perform app.log_platform('billing.reopened', p_org, jsonb_build_object('from', v_status::text));
  return true;
end;
$$;
revoke all on function app.billing_reopen(uuid) from public, anon, authenticated, service_role;

create or replace function app.billing_plan_change(p_org uuid, p_plan text, p_cycle text, p_seats integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_cur public.plans;
  v_new public.plans;
  v_acc app.billing_accounts;
  v_today date := app.billing_today(p_org);
  v_in_use integer := app.billing_seats_in_use(p_org);
  v_rate integer;
  v_start date;
  v_end date;
  v_paid boolean;
  v_total_days integer;
  v_days_left integer;
  v_old_full bigint;
  v_new_full bigint;
  v_net bigint;
  v_action text;
  v_out jsonb;
  v_max integer;
begin
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  if v_sub.organization_id is null then
    return jsonb_build_object('refused', 'billing:closed');
  end if;
  select * into v_new from public.plans p where p.key = p_plan;
  if v_new.key is null or (v_new.availability <> 'available' and v_new.key is distinct from v_sub.plan_key) then
    return jsonb_build_object('refused', 'billing:plan');
  end if;
  if p_cycle is null or p_cycle not in ('monthly', 'annual') then
    return jsonb_build_object('refused', 'billing:cycle');
  end if;
  v_max := case when jsonb_typeof(v_new.limits -> 'max_users') = 'number' then (v_new.limits ->> 'max_users')::integer end;
  if v_new.price_unit = 'org' then
    p_seats := coalesce(v_max, greatest(v_in_use, 1));
  elsif v_max is not null and p_seats > v_max then
    return jsonb_build_object('refused', 'billing:seats_max', 'seats_max', v_max);
  end if;
  if p_seats is null or p_seats not between 1 and 10000 or p_seats < v_in_use then
    return jsonb_build_object('refused', 'billing:seats', 'seats_in_use', v_in_use);
  end if;
  select * into v_cur from public.plans p where p.key = v_sub.plan_key;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  begin
    v_rate := app.vat_rate_at(v_today);
  exception when others then
    v_rate := null;
  end;
  if v_rate is null then
    return jsonb_build_object('refused', 'billing:vat');
  end if;

  -- a paid period runs now: the subscription is active with a provider and its period has not ended
  v_paid := v_sub.status = 'active' and v_sub.provider is not null and v_sub.current_period_start is not null
            and v_sub.current_period_end is not null and app.billing_day_of(p_org, v_sub.current_period_end) > v_today;
  v_out := jsonb_build_object('plan_key', v_new.key, 'billing_cycle', p_cycle, 'seats', p_seats, 'vat_rate_bp', v_rate,
                              'from_plan_key', v_sub.plan_key, 'from_seats', v_sub.seats, 'seats_in_use', v_in_use,
                              'next_period_net', app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot,
                                                                   v_new.price_unit, p_cycle, p_seats));

  if not v_paid then
    v_start := v_today;
    v_end := app.billing_period_end(v_start, p_cycle, extract(day from v_start)::integer);
    v_net := app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot, v_new.price_unit, p_cycle, p_seats);
    return v_out || jsonb_build_object('action', 'purchase', 'period_start', v_start, 'period_end', v_end,
      'net_agorot', v_net, 'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate),
      'from_period_end', null);
  end if;

  -- BIL-10 (504) ב: while a cancel is scheduled nothing is changed; the owner withdraws the cancel first
  if v_sub.cancel_at_period_end then
    return jsonb_build_object('refused', 'billing:cancel_scheduled');
  end if;
  v_start := app.billing_day_of(p_org, v_sub.current_period_start);
  v_end := app.billing_day_of(p_org, v_sub.current_period_end);
  v_out := v_out || jsonb_build_object('from_period_end', v_end, 'current_cycle', v_sub.billing_cycle::text);
  if p_cycle <> v_sub.billing_cycle::text then
    if p_plan is distinct from v_sub.plan_key and v_new.position > v_cur.position then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    if p_seats > coalesce(v_sub.seats, v_in_use) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    return v_out || jsonb_build_object('action', 'schedule', 'period_start', v_start, 'period_end', v_end, 'starts_on', v_end,
      'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0);
  end if;

  v_total_days := v_end - v_start;
  v_days_left := v_end - v_today;
  v_old_full := app.billing_price(v_cur.price_monthly_agorot, v_cur.price_annual_agorot, v_cur.price_unit, p_cycle,
                                  coalesce(v_sub.seats, v_in_use, 1));
  v_new_full := app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot, v_new.price_unit, p_cycle, p_seats);

  if p_plan = v_sub.plan_key then
    if p_seats > coalesce(v_sub.seats, 0) then
      v_action := 'seats';
    elsif p_seats < coalesce(v_sub.seats, 0) then
      v_action := 'schedule';
    else
      v_action := 'none';
    end if;
  elsif v_new.position > v_cur.position then
    if p_seats < coalesce(v_sub.seats, p_seats) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    v_action := 'upgrade';
  else
    if p_seats > coalesce(v_sub.seats, p_seats) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    v_action := 'schedule';
  end if;

  if v_action in ('seats', 'upgrade') then
    v_net := app.billing_prorate(greatest(v_new_full - v_old_full, 0), v_total_days, v_days_left);
    return v_out || jsonb_build_object('action', v_action, 'period_start', v_start, 'period_end', v_end,
      'total_days', v_total_days, 'days_left', v_days_left,
      'net_agorot', v_net, 'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate));
  end if;
  return v_out || jsonb_build_object('action', v_action, 'period_start', v_start, 'period_end', v_end,
    'starts_on', case when v_action = 'schedule' then v_end end, 'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0);
end;
$$;
revoke all on function app.billing_plan_change(uuid, text, text, integer) from public, anon, authenticated, service_role;

create or replace function public.billing_change_begin(p_org uuid, p_key uuid, p_plan text, p_cycle text, p_seats integer,
                                                        p_shown_total bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.billing_requests;
  v_change jsonb;
  v_acc app.billing_accounts;
  v_req app.billing_requests;
  v_job uuid;
begin
  perform app.billing_owner_check(p_org);
  if p_key is null then
    raise exception 'a request key is required' using errcode = '22023';
  end if;
  -- delta review NEW-3: one lock order everywhere, an open charge request first, then the subscription (as the worker's
  -- record and staff's close take them); the subscription's row lock serializes every change of the business's billing
  begin
    perform 1 from app.billing_requests r
     where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')
     order by r.id for update;
    perform 1 from public.subscriptions s where s.organization_id = p_org for update;
  exception when deadlock_detected then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;
  select * into v_old from app.billing_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if v_old.id is not null then
    return jsonb_build_object('status', v_old.status, 'request_id', v_old.id);
  end if;

  v_change := app.billing_plan_change(p_org, p_plan, p_cycle, p_seats);
  -- each refusal raises its own fixed hint (never a hint read from data)
  case v_change ->> 'refused'
    when 'billing:closed' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:closed';
    when 'billing:plan' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:plan';
    when 'billing:cycle' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:cycle';
    when 'billing:seats' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:seats';
    when 'billing:seats_max' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:seats_max';
    when 'billing:one_change' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:one_change';
    when 'billing:vat' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:vat';
    when 'billing:cancel_scheduled' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:cancel_scheduled';
    else
      if v_change ? 'refused' then
        raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:closed';
      end if;
  end case;
  if p_shown_total is null or (v_change ->> 'total_agorot')::bigint <> p_shown_total then
    raise exception 'the amount changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
  end if;

  if v_change ->> 'action' = 'none' then
    return jsonb_build_object('status', 'unchanged');
  end if;
  -- review 6: the seat count the change uses (a plan priced per business takes none)
  p_seats := (v_change ->> 'seats')::integer;

  insert into app.billing_accounts (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org for update;

  if v_change ->> 'action' = 'schedule' then
    update app.billing_accounts a
       set next_plan_key = case when p_plan is distinct from (v_change ->> 'from_plan_key') then p_plan end,
           next_seats = case when p_seats is distinct from (v_change ->> 'from_seats')::integer then p_seats end,
           next_cycle = case when p_cycle is distinct from (v_change ->> 'current_cycle') then p_cycle end,
           next_set_at = now(), next_set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'billing_schedule', 'subscriptions', p_org,
            jsonb_build_object('plan_key', p_plan, 'seats', p_seats, 'billing_cycle', p_cycle, 'starts_on', v_change ->> 'starts_on'));
    return jsonb_build_object('status', 'scheduled', 'starts_on', v_change ->> 'starts_on');
  end if;

  if (v_change ->> 'total_agorot')::bigint > 0 then
    if v_acc.token_ciphertext is null or not app.billing_provider_usable(v_acc.provider) then
      raise exception 'add a payment method first' using errcode = 'P0001', hint = 'billing:no_method';
    end if;
    if exists (select 1 from app.billing_requests r
                where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
      raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
    end if;
  end if;

  -- a zero charge is paid at once (never 'pending', so it does not meet the one-open-charge index); review 9: a charge
  -- opened at the same moment by another session meets that index, answered as busy
  begin
  insert into app.billing_requests
    (organization_id, kind, purpose, idempotency_key, status, plan_key, billing_cycle, seats, period_start, period_end,
     from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by,
     finished_at)
  values
    (p_org, 'charge', v_change ->> 'action', p_key,
     case when (v_change ->> 'total_agorot')::bigint = 0 then 'paid' else 'pending' end, p_plan, p_cycle, p_seats,
     (v_change ->> 'period_start')::date, (v_change ->> 'period_end')::date,
     v_change ->> 'from_plan_key', (v_change ->> 'from_seats')::integer, (v_change ->> 'from_period_end')::date,
     (v_change ->> 'net_agorot')::bigint, (v_change ->> 'vat_rate_bp')::integer, (v_change ->> 'vat_agorot')::bigint,
     (v_change ->> 'total_agorot')::bigint, v_acc.provider, auth.uid(),
     case when (v_change ->> 'total_agorot')::bigint = 0 then now() end)
  returning * into v_req;
  exception when unique_violation then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_change', 'subscriptions', p_org,
          jsonb_build_object('request_id', v_req.id, 'purpose', v_req.purpose, 'plan_key', p_plan, 'seats', p_seats,
                             'billing_cycle', p_cycle, 'total_agorot', v_req.total_agorot));

  if v_req.total_agorot = 0 then
    -- nothing to charge (a free plan, or an upgrade that costs nothing more): it takes effect now, no invoice
    perform app.billing_apply_paid(v_req);
    return jsonb_build_object('status', 'applied', 'request_id', v_req.id);
  end if;
  v_job := app.enqueue_job(p_org, 'billing.charge', jsonb_build_object('request_id', v_req.id));
  update app.billing_requests r set job_id = v_job where r.id = v_req.id;
  return jsonb_build_object('status', 'pending', 'request_id', v_req.id);
end;
$$;
revoke all on function public.billing_change_begin(uuid, uuid, text, text, integer, bigint) from public, anon;
grant execute on function public.billing_change_begin(uuid, uuid, text, text, integer, bigint) to authenticated;

-- ----------------------------------------------------------------------------
-- M3: the platform billing screen shows a stopped cancel (redefined from 021366)
-- ----------------------------------------------------------------------------
create or replace function public.platform_billing_businesses(
  p_state text default null,
  p_limit integer default 200
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_rows jsonb;
begin
  perform app.require_platform(array['finance']);
  if p_state is not null and p_state not in
     ('attention', 'unrecorded', 'failing', 'our_stop', 'payment_closed', 'no_method', 'invoices_pending', 'cancel_stopped') then
    raise exception 'unknown state' using errcode = '22023';
  end if;
  perform app.log_platform('billing.businesses_read', null, jsonb_strip_nulls(jsonb_build_object('state', p_state)));

  with orgs as (
    select a.organization_id from app.billing_accounts a
    union
    select distinct r.organization_id from app.billing_requests r
  ), facts as (
    select o.id, o.name, o.status::text as org_status, o.deleted_at,
           s.plan_key, s.status::text as sub_status, s.billing_cycle::text as billing_cycle, s.seats,
           s.current_period_end, s.cancel_at_period_end,
           a.token_ciphertext is not null as has_method,
           a.token_ciphertext is not null and make_date(a.card_exp_year, a.card_exp_month, 1) + interval '1 month'
             <= app.billing_today(o.id) as method_expired,
           a.next_plan_key, a.next_seats, a.next_cycle,
           a.payment_closed_at, a.our_failures_resumed_at,
           (select r.status from app.billing_requests r
             where r.organization_id = o.id and r.kind = 'charge' and r.status in ('pending', 'unrecorded')
             order by r.created_at desc limit 1) as open_charge,
           case when s.current_period_end is not null then
             (select count(*) from app.billing_requests r
               where r.organization_id = o.id and r.purpose = 'renewal'
                 and r.period_start = app.billing_day_of(o.id, s.current_period_end)
                 and app.billing_try_counts(r.status, r.error_code)) else 0 end as failed_tries,
           case when s.current_period_end is not null then
             app.billing_our_failure_days(o.id, app.billing_day_of(o.id, s.current_period_end)) >= 3 else false end as our_stop,
           (select count(*) from app.billing_invoices i where i.organization_id = o.id and i.status = 'pending') as invoices_pending,
           -- BIL-10 M3: the owner cancelled, but the automatic steps stopped (staff, a status change, given up) or never
           -- started: the flag keeps the business from being charged, and staff decide what happens next
           coalesce(s.cancel_at_period_end, false)
             and not exists (select 1 from app.billing_cancellations c
                              where c.organization_id = o.id and c.ended_at is null and c.gave_up_at is null) as cancel_stopped,
           (select max(coalesce(r.closed_at, r.finished_at)) from app.billing_requests r
             where r.organization_id = o.id and r.kind = 'charge' and r.status = 'paid') as last_paid_at
      from orgs g
      join public.organizations o on o.id = g.organization_id
      left join public.subscriptions s on s.organization_id = o.id
      left join app.billing_accounts a on a.organization_id = o.id
  ), picked as (
    select f.*, row_number() over (order by (f.open_charge = 'unrecorded') desc nulls last, f.our_stop desc,
                                            (f.payment_closed_at is not null) desc, f.failed_tries desc, f.name, f.id) as n
      from facts f
     where p_state is null
        or (p_state = 'unrecorded' and f.open_charge = 'unrecorded')
        or (p_state = 'failing' and f.failed_tries > 0)
        or (p_state = 'our_stop' and f.our_stop)
        or (p_state = 'payment_closed' and f.payment_closed_at is not null)
        or (p_state = 'no_method' and not f.has_method)
        or (p_state = 'invoices_pending' and f.invoices_pending > 0)
        or (p_state = 'cancel_stopped' and f.cancel_stopped)
        or (p_state = 'attention' and (f.open_charge = 'unrecorded' or f.failed_tries > 0 or f.our_stop
                                       or f.payment_closed_at is not null or f.invoices_pending > 0 or f.method_expired
                                       or f.cancel_stopped))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'organization_id', p.id, 'business', p.name, 'org_status', p.org_status, 'deleted', p.deleted_at is not null,
           'plan_key', p.plan_key, 'subscription_status', p.sub_status, 'billing_cycle', p.billing_cycle, 'seats', p.seats,
           'period_end', p.current_period_end, 'cancel_at_period_end', coalesce(p.cancel_at_period_end, false),
           'has_method', p.has_method, 'method_expired', coalesce(p.method_expired, false),
           'next', case when p.next_plan_key is not null or p.next_seats is not null or p.next_cycle is not null then
             jsonb_build_object('plan_key', p.next_plan_key, 'seats', p.next_seats, 'billing_cycle', p.next_cycle) end,
           'open_charge', p.open_charge, 'failed_tries', p.failed_tries, 'our_stop', p.our_stop,
           'payment_closed_at', p.payment_closed_at, 'invoices_pending', p.invoices_pending,
           'cancel_stopped', p.cancel_stopped,
           'last_paid_at', p.last_paid_at) order by p.n), '[]'::jsonb)
    into v_rows
    from picked p
   where p.n <= v_limit + 1;

  return jsonb_build_object(
    'items', (select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
                from jsonb_array_elements(v_rows) with ordinality x(e, n) where n <= v_limit),
    'more', jsonb_array_length(v_rows) > v_limit);
end;
$$;
revoke all on function public.platform_billing_businesses(text, integer) from public, anon;
grant execute on function public.platform_billing_businesses(text, integer) to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-cancellations', '29 * * * *', 'select app.run_billing_cancellations();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
