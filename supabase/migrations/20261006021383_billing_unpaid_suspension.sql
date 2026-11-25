-- =============================================================================
-- 021383 BIL-09 (owner, 25 November 2026, answer (511) א): a business billing made read-only is suspended after 30 days
-- =============================================================================
-- Owner (458) ב: the third failed renewal try makes the business read-only (app.billing_close_for_payment: the status, then
-- app.billing_accounts.payment_closed_at and the platform-log mark 'billing.read_only' at the same now()). Owner (511) א: when
-- it is still unpaid 30 days later, the business is suspended ("closed until payment"), and BIL-11's deletion rule (owner (489)
-- א) then covers it like a trial that ended unpaid. Paying at any time before the deletion reopens it, through
-- app.billing_reopen's own rules: app.billing_reopenable already answers true for a 'suspended' business whose
-- payment_closed_at is set and no staff status change came after it (021346 / 021371, unchanged here), and this run keeps
-- payment_closed_at, writes no 'organization.status' entry and no assignment.
--
-- * app.billing_unpaid_suspensions (RLS on, no grants; cascades with the business): one row per read-only closure billing
--   made (organization_id, read_only_at = that payment_closed_at, unique), at most one open (ended_at null). suspend_at = the
--   start of the business's local day 30 days after the read-only day; notice_at (the week's notice); suspend_done_at (= the
--   status change, the platform-log mark and the org_suspensions row, one now()); failures / gave_up_at / last_failure_at /
--   last_turn_at; ended_at / ended_reason (paid | staff | status_changed | changed | cancel_open: a BIL-10 cancel opened).
--   suspend_at is never sooner than the start of the local day 8 days after the run first saw the closure, so even a
--   closure older than 30 days at the first run (or one with no owner to tell) keeps 7 full days after the notice try.
--   cancel_open is unreachable in practice (public.billing_cancel_schedule needs an active paid period, which a business
--   billing made read-only has not); kept as a guard. A closure ended that way stays unsuspended even when the cancel
--   ends later (accepted: a new closure gets its own row).
-- * The one rule of such a closure: app.billing_unpaid_read_only_since(org) = payment_closed_at while the business is
--   'read_only', not deleted, the mark 'billing.read_only' is at exactly that time, no staff touch at or after it (any
--   app.platform_assignments row or an 'organization.status' entry: BIL-11's rule) and no BIL-10 cancel is open (a cancel's
--   read-only has its own run, 021371).
-- * pg_cron 'crm-billing-unpaid-suspensions' (hourly at :37) runs app.run_billing_unpaid_suspensions(now, 200, null):
--     1. rows whose closure is over are ended (paid: the business is active again; staff; status_changed; changed);
--     2. new closures get their row (at most the run's limit);
--     (one run at a time: a transaction advisory lock, else {busy:true})
--     3. due rows in turns (oldest last_turn_at first), at most 200 a run, each in its own exception block (a failure counts
--        on the row, logged 'billing.unpaid_suspension_failed' with the SQLSTATE only; a clean turn resets it; 3 in a row =
--        given up, logged once 'billing.unpaid_suspension_gave_up', never acted on again). Lock order: the subscription, the
--        business, the row (as BIL-10 and app.billing_apply_paid -> app.billing_reopen). A business with an ADM-03 deletion
--        pending, or deleted, is left out before any lock and judged again under the locks. Everything is judged again
--        under the locks (the rule above).
--        A week before (from 8 days before suspend_at): one bell notice to the active owners; counted only when it reached
--        one (else tried again on every run; if it still reached nobody 7 days after suspend_at, suspended on schedule); a late notice moves the suspension to the start of the local day today + 8, so the
--        date it names holds (7 full days). With no active owner at all the business is suspended on its schedule.
--        At suspend_at: 'read_only' -> 'suspended', suspend_done_at = now() and the mark 'billing.unpaid_suspended' at the same
--        now() (organizations_track_suspension opens the org_suspensions row with the same now()); one notice.
--   The read-only notice itself already exists (app.billing_renewal_failed, unchanged).
-- * BIL-11: app.subscription_end_since (redefined from 021371, its latest body; one new branch) also counts a suspension this
--   run made (app.billing_unpaid_suspended_from: a row whose suspend_done_at is that time and the mark at that very time), and a
--   cancellation BIL-09's run made of such a suspension; its staff-touch exclusion counts from the moment billing made the
--   business read-only (read_only_at), not only from the suspension.
-- Customer-facing wording is a DRAFT until the lawyer approves it. No line drops anything, no row is deleted, nothing is
-- granted to anon. Safe to run twice.

create table if not exists app.billing_unpaid_suspensions (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  read_only_at    timestamptz not null,
  suspend_at      timestamptz not null,
  notice_at       timestamptz,
  suspend_done_at timestamptz,
  ended_at        timestamptz,
  ended_reason    text,
  failures        integer not null default 0,
  gave_up_at      timestamptz,
  last_failure_at timestamptz,
  last_turn_at    timestamptz,
  created_at      timestamptz not null default now(),
  constraint billing_unpaid_suspensions_reason check (
    (ended_at is null) = (ended_reason is null)
    and (ended_reason is null or ended_reason in ('paid', 'staff', 'status_changed', 'changed', 'cancel_open'))),
  constraint billing_unpaid_suspensions_failures check (failures >= 0),
  constraint billing_unpaid_suspensions_one unique (organization_id, read_only_at)
);
alter table app.billing_unpaid_suspensions enable row level security;
revoke all on app.billing_unpaid_suspensions from public, anon, authenticated, service_role;
create unique index if not exists billing_unpaid_suspensions_open_idx
  on app.billing_unpaid_suspensions (organization_id) where ended_at is null;
create index if not exists billing_unpaid_suspensions_turn_idx
  on app.billing_unpaid_suspensions (last_turn_at nulls first, id)
  where ended_at is null and suspend_done_at is null and gave_up_at is null;
create index if not exists billing_unpaid_suspensions_suspended_idx
  on app.billing_unpaid_suspensions (organization_id, suspend_done_at) where suspend_done_at is not null;

-- ----------------------------------------------------------------------------
-- The rule: a read-only closure billing made after the third failed try, still standing
-- ----------------------------------------------------------------------------
create or replace function app.billing_unpaid_read_only_since(p_org uuid) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_at timestamptz;
begin
  if not exists (select 1 from public.organizations o where o.id = p_org and o.deleted_at is null and o.status = 'read_only') then
    return null;
  end if;
  select a.payment_closed_at into v_at from app.billing_accounts a where a.organization_id = p_org;
  if v_at is null
     -- billing's own mark at that very time (BIL-10's read-only carries 'billing.cancel_read_only' instead)
     or not exists (select 1 from app.platform_log l
                     where l.organization_id = p_org and l.action = 'billing.read_only' and l.created_at = v_at)
     or exists (select 1 from app.billing_cancellations c where c.organization_id = p_org and c.ended_at is null)
     -- staff took the business by hand (BIL-11's rule)
     or app.suspension_by_staff(p_org, v_at)
     or exists (select 1 from app.platform_log l
                 where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= v_at) then
    return null;
  end if;
  return v_at;
end;
$$;
revoke all on function app.billing_unpaid_read_only_since(uuid) from public, anon, authenticated, service_role;

-- The suspension this run made at p_at (its row and its mark at that very time): the moment billing made the business
-- read-only, or null
create or replace function app.billing_unpaid_suspended_from(p_org uuid, p_at timestamptz) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select r.read_only_at from app.billing_unpaid_suspensions r
   where r.organization_id = p_org and r.suspend_done_at = p_at
     and exists (select 1 from app.platform_log l
                  where l.organization_id = p_org and l.action = 'billing.unpaid_suspended' and l.created_at = p_at)
   order by r.id desc limit 1
$$;
revoke all on function app.billing_unpaid_suspended_from(uuid, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The run
-- ----------------------------------------------------------------------------
create or replace function app.run_billing_unpaid_suspensions(
  p_now timestamptz default now(),
  p_limit integer default 200,
  p_org uuid default null
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  t record;
  v_row app.billing_unpaid_suspensions%rowtype;
  v_status public.org_status;
  v_since timestamptz;
  v_at timestamptz;
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
  v_ended integer := 0;
  v_opened integer := 0;
  v_notices integer := 0;
  v_suspended integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_gave_up integer := 0;
begin
  -- review 7: one run at a time
  if not pg_try_advisory_xact_lock(hashtextextended('billing_unpaid_suspensions', 0)) then
    return jsonb_build_object('busy', true);
  end if;
  -- 1. closures that are over: paid (active again), taken by staff, another status, or a new closure
  with over as (
    select r.id,
           case when o.id is null or o.deleted_at is not null then 'status_changed'
                when o.status in ('trial', 'active', 'past_due') and a.payment_closed_at is null then 'paid'
                when exists (select 1 from app.billing_cancellations c
                              where c.organization_id = r.organization_id and c.ended_at is null) then 'cancel_open'
                when app.suspension_by_staff(r.organization_id, r.read_only_at)
                     or exists (select 1 from app.platform_log l
                                 where l.organization_id = r.organization_id and l.action = 'organization.status'
                                   and l.created_at >= r.read_only_at) then 'staff'
                when a.payment_closed_at is distinct from r.read_only_at then 'changed'
                when r.suspend_done_at is null and o.status <> 'read_only' then 'status_changed'
                when r.suspend_done_at is not null and o.status not in ('suspended', 'cancelled') then 'status_changed'
           end as reason
      from app.billing_unpaid_suspensions r
      left join public.organizations o on o.id = r.organization_id
      left join app.billing_accounts a on a.organization_id = r.organization_id
     where r.ended_at is null and (p_org is null or r.organization_id = p_org)
  )
  update app.billing_unpaid_suspensions r set ended_at = p_now, ended_reason = over.reason
    from over where r.id = over.id and over.reason is not null;
  get diagnostics v_ended = row_count;

  -- 2. new closures (the rule decides; a business with an open row keeps it)
  insert into app.billing_unpaid_suspensions (organization_id, read_only_at, suspend_at)
  select a.organization_id, a.payment_closed_at,
         -- review 8: never sooner than 7 full days after the run first sees the closure (the week's notice window), also
         -- for a closure older than 30 days when this run starts, and when no owner can be told
         greatest(app.billing_day_start(a.organization_id, app.billing_day_of(a.organization_id, a.payment_closed_at) + 30),
                  app.billing_day_start(a.organization_id, app.billing_day_of(a.organization_id, p_now) + 8))
    from app.billing_accounts a
    join public.organizations o on o.id = a.organization_id and o.deleted_at is null and o.status = 'read_only'
   where a.payment_closed_at is not null
     and (p_org is null or a.organization_id = p_org)
     and not exists (select 1 from app.billing_unpaid_suspensions r where r.organization_id = a.organization_id and r.ended_at is null)
     and app.billing_unpaid_read_only_since(a.organization_id) = a.payment_closed_at
   order by a.payment_closed_at
   limit v_limit
  on conflict do nothing;
  get diagnostics v_opened = row_count;

  -- 3. due rows
  for t in
    select r.id, r.organization_id, r.failures
      from app.billing_unpaid_suspensions r
      join public.organizations o on o.id = r.organization_id and o.deleted_at is null
     where r.ended_at is null and r.suspend_done_at is null and r.gave_up_at is null
       and (p_org is null or r.organization_id = p_org)
       and (p_now >= r.suspend_at or (r.notice_at is null and p_now >= r.suspend_at - interval '8 days'))
       and not app.org_deletion_pending(r.organization_id)
     order by r.last_turn_at nulls first, r.id
     limit v_limit
  loop
    begin
      -- lock order: the subscription, the business, the row
      perform 1 from public.subscriptions s where s.organization_id = t.organization_id for update skip locked;
      if not found and exists (select 1 from public.subscriptions s where s.organization_id = t.organization_id) then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      select o.status into v_status from public.organizations o
       where o.id = t.organization_id and o.deleted_at is null for update;
      select * into v_row from app.billing_unpaid_suspensions r where r.id = t.id for update;
      if v_status is null or v_row.ended_at is not null or v_row.suspend_done_at is not null or v_row.gave_up_at is not null then
        continue;
      end if;
      if app.org_deletion_pending(t.organization_id) then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      -- judged again under the locks
      v_since := app.billing_unpaid_read_only_since(t.organization_id);
      if v_since is distinct from v_row.read_only_at then
        update app.billing_unpaid_suspensions r
           set ended_at = p_now,
               ended_reason = case when v_status <> 'read_only' then 'status_changed'
                                   when v_since is null
                                        and exists (select 1 from app.billing_cancellations c
                                                     where c.organization_id = t.organization_id and c.ended_at is null)
                                     then 'cancel_open'
                                   when v_since is null then 'staff' else 'changed' end
         where r.id = t.id;
        v_ended := v_ended + 1;
        continue;
      end if;

      -- delta review: while an active owner exists the notice is tried on every run; if it still reached nobody 7 days after
      -- the (unmoved) suspension day, the business is suspended on schedule, as when there is no owner to tell
      if v_row.notice_at is null
         and p_now < v_row.suspend_at + interval '7 days'
         and exists (select 1 from public.memberships m
                      where m.organization_id = t.organization_id and m.status = 'active' and m.role = 'owner') then
        -- a week before, once; a late run moves the suspension to the start of the local day today + 8
        v_at := greatest(v_row.suspend_at,
                         app.billing_day_start(t.organization_id, app.billing_day_of(t.organization_id, p_now) + 8));
        -- DRAFT wording
        if app.billing_cancel_notice(t.organization_id,
             'בעוד שבוע הגישה לעסק תיסגר: ' || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_at)),
             'החיוב של המנוי לא עבר, והעסק במצב קריאה בלבד. אם המנוי לא ישולם, ב-'
             || app.billing_cancel_day(app.billing_day_of(t.organization_id, v_at))
             || ' הגישה לעסק תיסגר. כדי שהעסק ייפתח מיד, עדכנו את אמצעי התשלום ושלמו במסך החבילה.') > 0 then
          update app.billing_unpaid_suspensions r set notice_at = p_now, suspend_at = v_at where r.id = t.id;
          v_notices := v_notices + 1;
        end if;
      elsif p_now >= v_row.suspend_at
            and (v_row.notice_at is not null or p_now >= v_row.suspend_at + interval '7 days'
                 or not exists (select 1 from public.memberships m
                                 where m.organization_id = t.organization_id and m.status = 'active' and m.role = 'owner')) then
        update public.organizations o set status = 'suspended' where o.id = t.organization_id and o.status = 'read_only';
        if not found then
          update app.billing_unpaid_suspensions r set ended_at = p_now, ended_reason = 'status_changed' where r.id = t.id;
          v_ended := v_ended + 1;
          continue;
        end if;
        update app.billing_unpaid_suspensions r set suspend_done_at = now() where r.id = t.id;
        perform app.log_platform('billing.unpaid_suspended', t.organization_id,
          jsonb_build_object('read_only_on', app.billing_day_of(t.organization_id, v_row.read_only_at)));
        -- DRAFT wording
        perform app.billing_cancel_notice(t.organization_id, 'הגישה לעסק נסגרה',
          'החיוב של המנוי לא עבר, והעסק היה במצב קריאה בלבד 30 יום. לכן הגישה לעסק נסגרה. הבעלים עדיין יכולים להוריד '
          || 'את כל הנתונים. כדי לפתוח את העסק מחדש, עדכנו את אמצעי התשלום ושלמו במסך החבילה.');
        v_suspended := v_suspended + 1;
      end if;
      update app.billing_unpaid_suspensions r set failures = 0, last_turn_at = p_now where r.id = t.id;
    exception when others then
      update app.billing_unpaid_suspensions r
         set failures = r.failures + 1, last_failure_at = p_now, last_turn_at = p_now,
             gave_up_at = case when r.failures + 1 >= 3 then p_now end
       where r.id = t.id;
      insert into app.platform_log (actor_id, action, organization_id, details)
      values (null, 'billing.unpaid_suspension_failed', t.organization_id, jsonb_build_object('code', sqlstate));
      if t.failures + 1 >= 3 then
        insert into app.platform_log (actor_id, action, organization_id, details)
        values (null, 'billing.unpaid_suspension_gave_up', t.organization_id, jsonb_build_object('failures', t.failures + 1));
        v_gave_up := v_gave_up + 1;
      end if;
      raise warning 'run_billing_unpaid_suspensions: business % (%)', t.organization_id, sqlstate;
      v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('ended', v_ended, 'opened', v_opened, 'notices', v_notices, 'suspended', v_suspended,
    'skipped', v_skipped, 'failed', v_failed, 'gave_up', v_gave_up);
end;
$$;
revoke all on function app.run_billing_unpaid_suspensions(timestamptz, integer, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- BIL-11: a suspension this run made counts as ended (redefined from 021371; the rest of the body unchanged)
-- ----------------------------------------------------------------------------
create or replace function app.subscription_end_since(p_org uuid) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
  v_s app.org_suspensions%rowtype;
  v_closed timestamptz;
  v_unpaid timestamptz;
  v_from timestamptz;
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
  if v_s.id is null then
    return null;
  end if;
  -- BIL-09 (owner (511) א): the suspension billing's own run made 30 days after it made the business read-only; its staff
  -- checks count from that read-only moment
  v_unpaid := app.billing_unpaid_suspended_from(p_org, v_s.suspended_at);
  -- else the suspension itself was the trial end's automatic closure
  if v_unpaid is null and not app.subscription_end_trial_closed(p_org, v_s.suspended_at) then
    return null;
  end if;
  v_from := coalesce(v_unpaid, v_s.suspended_at);
  -- a closure staff touched by hand stays with staff (RVW-24's rule)
  if app.suspension_by_staff(p_org, v_from)
     or exists (select 1 from app.platform_log l
                 where l.organization_id = p_org and l.action = 'organization.status'
                   and l.created_at >= v_from) then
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

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-unpaid-suspensions', '37 * * * *', 'select app.run_billing_unpaid_suspensions();');
  end if;
end;
$$;
