-- =============================================================================
-- 021370 BIL-10 (owner, 24 November 2026, answer (494) ב): the owner cancels a paid subscription.
-- =============================================================================
-- Monthly and annual alike: the subscription ends at the end of the period already paid, with NO refund of any kind (no
-- pro-rata, nothing returned; nothing here charges or refunds). From the end the business is read-only for 30 days, then it is
-- closed: status 'cancelled' (the lead's note on (489): "ביטול המנוי, 494 ב, יעביר אותו לבוטל אחרי 30 יום קריאה בלבד").
-- 'cancelled' and not 'suspended' because the owner asked for the end: it is BIL-08/BIL-09's closed state that cannot be
-- reopened by paying (app.billing_org_open refuses it; the owner keeps the role to read the plan screen and take the full
-- export, as app.membership_role gives the owner in every closed business), BIL-09's cancel-after-suspension run never
-- reads it (suspended businesses only), and BIL-11 can cover it (below). Customer-facing wording is a DRAFT until the
-- lawyer approves it.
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
--   The read-only step sets app.billing_accounts.payment_closed_at, so app.billing_reopenable / billing_status_ok (pinned,
--   unchanged) let the owner pay, app.billing_plan_change answers a 'purchase' (the subscription is no longer active), and the
--   paid purchase opens the business through app.billing_reopen's own rules (never after a staff status change, never once
--   the business is 'cancelled', which billing never charges).
-- * pg_cron 'crm-billing-cancellations' (hourly at :29) runs app.run_billing_cancellations(now, 200, null): due rows in
--   turns (oldest last_turn_at first), at most 200 a run, each in its own exception block (a failure counts on the row and is
--   logged 'billing.cancel_failed' with the SQLSTATE only; a clean turn resets the count; 3 in a row = given up, logged once
--   'billing.cancel_gave_up', never acted on again). Lock order, every path: the subscription row, the business row, the
--   cancellation row (the owner functions and app.billing_apply_paid -> app.billing_reopen -> the status trigger take the same).
--     Stops first: a staff hand assignment (app.platform_assignments) or an 'organization.status' platform-log entry at or after
--     scheduled_at ends the row 'staff' (BIL-08's rule; staff never set the status in this flow); a cleared flag ends it
--     'changed'. A business with an ADM-03 deletion pending is only skipped.
--     Reminder: 7 days before the end, once, only when the cancel was made earlier than that.
--     Read-only (at the end): the business 'active'/'past_due' -> 'read_only', the subscription 'cancelled', payment_closed_at,
--     read_only_at = now() and the platform-log mark 'billing.cancel_read_only' at the same now(); closes_at = the start of the
--     business's local day 30 days after greatest(the end's day, today); one notice.
--     Closed (at closes_at): 'read_only' -> 'cancelled', closed_at = now() and the mark 'billing.cancel_closed' at the same
--     now(); one notice. The row stays open (ended_at null) as the record of the closure.
-- * Trigger organizations_billing_cancel_status (after update of status; app.billing_cancel_status, definer): any status change
--   the run did not make itself (transaction setting app.billing_cancel_step = the business) ends the business's open row:
--   'reopened' (read-only -> active, a payment) else 'status_changed'. So an open row with closed_at set means the business has
--   stayed in the status the run gave it.
-- * BIL-11: app.subscription_end_since (redefined from 021369, its body unchanged after the new branch) also counts a
--   'cancelled' business whose open BIL-10 row has closed_at and a 'billing.cancel_closed' mark at that very time; the end is
--   closed_at; the same staff-touch exclusion (an assignment or an 'organization.status' entry at or after it) and ADM-03's
--   pending deletion leave it out. A hand change never counts: it carries no mark and ends the row.
-- * public.billing_summary (redefined from 021347, one key added): 'cancellation' {state scheduled|read_only|closed,
--   automatic, period_end, closes_on, can_withdraw} and 'can_cancel'.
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
           ended_reason = case when old.status = 'read_only' and new.status = 'active' then 'reopened' else 'status_changed' end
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
begin
  perform app.billing_owner_check(p_org);
  select * into v_sub from public.subscriptions s where s.organization_id = p_org for update;
  if v_sub.organization_id is null or v_sub.status <> 'active' or v_sub.provider is null or v_sub.current_period_end is null
     or app.billing_day_of(p_org, v_sub.current_period_end) <= app.billing_today(p_org) then
    raise exception 'there is no paid period to cancel' using errcode = 'P0001', hint = 'billing:cancel_unpaid';
  end if;
  v_end := app.billing_day_of(p_org, v_sub.current_period_end);
  if v_sub.cancel_at_period_end then
    return jsonb_build_object('status', 'scheduled', 'already', true, 'period_end', v_end);
  end if;
  update public.subscriptions s set cancel_at_period_end = true, updated_at = now() where s.organization_id = p_org;
  -- an open row left by an earlier cancel that staff took over is closed first (one open row per business)
  update app.billing_cancellations c set ended_at = now(), ended_reason = 'changed'
   where c.organization_id = p_org and c.ended_at is null;
  insert into app.billing_cancellations (organization_id, scheduled_by, period_end, reminder_due)
  values (p_org, auth.uid(), v_sub.current_period_end, v_sub.current_period_end - interval '7 days' > now());
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_cancel', 'subscriptions', p_org, jsonb_build_object('period_end', v_end));
  -- DRAFT wording
  perform app.billing_notice(p_org, 'המנוי יבוטל ב-' || app.billing_cancel_day(v_end),
    'המנוי בוטל לבקשתכם. העסק ימשיך לפעול כרגיל עד ' || app.billing_cancel_day(v_end - 1) || ' (כולל), סוף התקופה ששולמה. '
    || 'אין החזר כספי על התקופה ששולמה. מ-' || app.billing_cancel_day(v_end) || ' העסק יעבור למצב קריאה בלבד ל-30 יום, '
    || 'ואחר כך הגישה אליו תיסגר. עד ' || app.billing_cancel_day(v_end - 1) || ' אפשר לחזור בכם במסך החבילה.');
  return jsonb_build_object('status', 'scheduled', 'period_end', v_end);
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
  perform app.billing_notice(p_org, 'ביטול המנוי בוטל',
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
     where c.ended_at is null and c.closed_at is null and c.gave_up_at is null
       and (p_org is null or c.organization_id = p_org)
       and ((c.read_only_at is null and p_now >= c.period_end - interval '7 days'
             and (p_now >= c.period_end or (c.reminder_due and c.reminder_at is null)))
            or (c.read_only_at is not null and p_now >= c.closes_at))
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
      if app.org_deletion_pending(t.organization_id) then
        -- ADM-03's deletion is on its way; nothing moves meanwhile
        update app.billing_cancellations c set last_turn_at = p_now where c.id = t.id;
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
          perform app.billing_notice(t.organization_id, 'המנוי הסתיים: העסק במצב קריאה בלבד',
            'המנוי בוטל והתקופה ששולמה הסתיימה. עד ' || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes) - 1)
            || ' (30 יום) אפשר לצפות בנתונים ולהוריד אותם, אבל לא לשנות. ב-'
            || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_closes))
            || ' הגישה לעסק תיסגר. כדי להמשיך לעבוד, רכשו חבילה במסך החבילה לפני כן.');
          v_read_only := v_read_only + 1;
        elsif v_row.reminder_due and v_row.reminder_at is null then
          update app.billing_cancellations c set reminder_at = now() where c.id = t.id;
          -- DRAFT wording
          perform app.billing_notice(t.organization_id, 'תזכורת: המנוי יסתיים ב-' || app.billing_cancel_day(v_end),
            'ביקשתם לבטל את המנוי. העסק פועל כרגיל עד ' || app.billing_cancel_day(v_end - 1)
            || ' (כולל), ואחר כך יעבור למצב קריאה בלבד ל-30 יום. אין החזר כספי. עד אז אפשר לחזור בכם במסך החבילה.');
          v_reminders := v_reminders + 1;
        end if;
      elsif p_now >= v_row.closes_at then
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
        perform app.billing_notice(t.organization_id, 'הגישה לעסק נסגרה',
          'המנוי בוטל ו-30 ימי הקריאה בלבד הסתיימו, ולכן הגישה לעסק נסגרה. הבעלים עדיין יכולים להוריד את כל הנתונים. '
          || 'כדי לפתוח את העסק מחדש, פנו לתמיכה.');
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
  -- BIL-10: closed by the cancel run itself: its open row (any later status change ends it) and its mark at the same time
  if v_status = 'cancelled' then
    select c.closed_at into v_closed from app.billing_cancellations c
     where c.organization_id = p_org and c.ended_at is null and c.closed_at is not null;
    if v_closed is not null
       and exists (select 1 from app.platform_log l
                    where l.organization_id = p_org and l.action = 'billing.cancel_closed' and l.created_at = v_closed) then
      if app.suspension_by_staff(p_org, v_closed)
         or exists (select 1 from app.platform_log l
                     where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= v_closed)
         or app.org_deletion_pending(p_org) then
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

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-cancellations', '29 * * * *', 'select app.run_billing_cancellations();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
