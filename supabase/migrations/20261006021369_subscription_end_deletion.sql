-- =============================================================================
-- 021369 BIL-11: a business whose subscription ended is deleted 90 days after the end, after two notices to its
-- owners. Built OFF behind one platform switch (owner, 24 November 2026, answer (489) א: "לבנות, כבוי עד שאדליק").
-- =============================================================================
-- "Ended" (decided from the code; app.subscription_end_since). A spell counts ONLY with a positive marker that the system
-- closed the business by itself (the owner's rule with the lead's decision on (489): never a business staff or a person
-- closed by hand, never one whose automatic end is unknown):
-- * Suspended: BIL-08's trial-end run closed it. The open app.org_suspensions row's suspended_at equals both the
--   'trial_end.closed' entry that run writes in app.platform_log and the closed_done_at of an app.trial_end_transitions row
--   that ended 'closed' (organizations_track_suspension opens the suspension in the same transaction, so the three times
--   are the same now()). A suspension made any other way (a status set by hand in the SQL Editor, staff's
--   platform_set_org_status, the rows 0172 backfilled with its own now()) carries no such marker and is never covered.
-- * Cancelled: BIL-09's cancel-after-suspension run cancelled it: the latest suspension ended 'cancelled' with cancelled_at
--   equal to its ended_at and to a 'suspension.cancelled' platform_log entry, AND that suspension carries the trial-end
--   marker above. A cancellation without both markers is never covered.
-- * The end is the spell's suspended_at. Staff touching it stops it all the same: any app.platform_assignments row, or any
--   'organization.status' entry in app.platform_log, at or after the end (RVW-24's rule). A business with an ADM-03
--   deletion pending is left to ADM-03; once the owner cancels that request the spell is covered again.
-- * Not ended: billing's read-only after three failed renewals (BIL-02..07, owner (458) ב). Read-only is the stage before
--   the end (owner (494)); the business can still pay and open at once, and billing never suspends it (follow-up: BIL-10).
-- * A business that opened again (paid: app.billing_reopen; staff changed its status) is no longer closed; a later
--   automatic closure is a new spell with new 90 days and new notices.
--
-- * app.subscription_end_deletion_settings: one row, the switch. Default OFF. Changed only by
--   public.platform_set_subscription_end_deletion(enabled) (platform owner, aal2), logged 'subscription_end_deletion.switch'.
--   Switching off closes every waiting row ('switch_off'): a later switch-on starts again with new notices.
-- * app.subscription_end_deletions (RLS on, no grants; cascades with the business): one row per closed spell.
--   ended_at (the spell's start), delete_at (the start of the business's local day after greatest(end + 90 days,
--   now + 30 days)), notice_30_at, notice_7_at, closed_at/closed_reason (reopened | staff | stopped | switch_off |
--   owner_deletion), stopped_by, failures (in a row), gave_up_at, last_failure_at, last_turn_at.
-- * pg_cron 'crm-subscription-end-deletions' (daily 01:43 UTC, before ADM-03's 02:13 run and the 03:00 file cleanup) runs
--   app.run_subscription_end_deletions(now, 50, null). OFF: nothing at all. ON: rows of businesses no longer ended are
--   closed, new ended businesses get a row, then up to 50 rows are handled in turns (oldest last_turn_at first), each in its
--   own exception block. A failure counts on the row and is logged 'subscription_end_deletion.failed' (ids and SQLSTATE
--   only); a row handled without an error resets the count; after 3 failures in a row the row is given up (gave_up_at,
--   logged once 'subscription_end_deletion.gave_up', counted as failing on the card): it is never deleted, only closed by
--   the usual reasons, a stop or the switch.
--     The 30-day notice when delete_at is 30 days away or less; delete_at moves so that at least 30 full local days follow
--     the notice's day. The 7-day notice on a later run when delete_at is 7 days away or less; delete_at moves so that at
--     least 7 full local days follow its day. A notice counts only when it reached at least one active owner (rows
--     actually written); otherwise nothing is marked and the business waits, never deleted unnoticed.
--     On a later run on or after delete_at (at most 20 deletions a run, ADM-03's number): the waiting row (the loop's lock)
--     then the business row are locked and judged again (still the same marked spell), then the deletion is ADM-03's: one
--     row in app.org_deletions (source 'subscription_end', no requester, confirmed and due now) carried out at once by the
--     pasted app.org_deletion_purge(org) (021273: files queued for the nightly cleanup, the cascade, accounts and profiles
--     kept, Mexuz's own invoices app.billing_invoices kept since they carry no foreign key), done_at set and
--     'org_deletion.done' logged {request_id, source}, exactly as app.run_org_deletions does. A failing purge rolls the
--     request back with it. No delete is written here. Until the purge exists nothing is deleted ('waiting_purge').
--   Notices: 'system' bell notices to the active owners only (the path billing's own notices take; billing sends owners no
--   email, and no new email job kind is added), the date in the business's zone, DRAFT wording per state (suspended: renew
--   on the plan screen; cancelled: contact support, since a cancelled business cannot reopen by paying).
-- * public.platform_stop_subscription_end_deletion(org) (platform owner, support, finance; aal2): stops that business's
--   deletion for its current spell (closed 'stopped'; a business with no waiting row gets a stopped row, so a later
--   switch-on does not cover it); its owners are told when a notice already reached them. Logged
--   'subscription_end_deletion.stop'. Lock order, the run's: the waiting row first, then the business row.
-- * public.platform_subscription_end_deletion_status() (platform owner, finance; aal2; logged
--   'subscription_end_deletion.read'): the switch, counts (ended now, waiting, told 30 / 7 days, stopped, deleted,
--   failing) and the waiting businesses (id, name, end, deletion day, notices, failures, given up), at most 200.
-- * app.org_deletions gains source ('owner' | 'subscription_end'); requested_by may be null only for 'subscription_end'.
--   Nothing of ADM-03's functions changes.
-- No line drops anything, no row is deleted by this file, nothing is granted to anon. Safe to run twice.

-- ----------------------------------------------------------------------------
-- ADM-03's request table: the source of a deletion
-- ----------------------------------------------------------------------------
alter table app.org_deletions add column if not exists source text not null default 'owner';
alter table app.org_deletions alter column requested_by drop not null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_deletions_source_shape'
                  and conrelid = 'app.org_deletions'::regclass) then
    alter table app.org_deletions add constraint org_deletions_source_shape check (
      source in ('owner', 'subscription_end') and (source = 'owner') = (requested_by is not null));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The switch and the rows
-- ----------------------------------------------------------------------------
create table if not exists app.subscription_end_deletion_settings (
  id         boolean primary key default true check (id),
  enabled    boolean not null default false,
  enabled_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table app.subscription_end_deletion_settings enable row level security;
revoke all on app.subscription_end_deletion_settings from public, anon, authenticated, service_role;
insert into app.subscription_end_deletion_settings (id) values (true) on conflict (id) do nothing;

create table if not exists app.subscription_end_deletions (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  ended_at        timestamptz not null,
  delete_at       timestamptz not null,
  notice_30_at    timestamptz,
  notice_7_at     timestamptz,
  closed_at       timestamptz,
  closed_reason   text,
  stopped_by      uuid,
  failures        integer not null default 0,
  gave_up_at      timestamptz,
  last_failure_at timestamptz,
  last_turn_at    timestamptz,
  created_at      timestamptz not null default now(),
  constraint subscription_end_deletions_reason check (
    (closed_at is null) = (closed_reason is null)
    and (closed_reason is null or closed_reason in ('reopened', 'staff', 'stopped', 'switch_off', 'owner_deletion'))),
  constraint subscription_end_deletions_failures check (failures >= 0)
);
alter table app.subscription_end_deletions enable row level security;
revoke all on app.subscription_end_deletions from public, anon, authenticated, service_role;
-- one waiting row per business
create unique index if not exists subscription_end_deletions_open_idx
  on app.subscription_end_deletions (organization_id) where closed_at is null;
create index if not exists subscription_end_deletions_org_idx
  on app.subscription_end_deletions (organization_id, ended_at);
create index if not exists subscription_end_deletions_turn_idx
  on app.subscription_end_deletions (last_turn_at nulls first, id) where closed_at is null;

-- ----------------------------------------------------------------------------
-- The rule: the start of the business's automatically ended spell, or null
-- ----------------------------------------------------------------------------
-- the trial-end run's own marker on a suspension that began at p_at
create or replace function app.subscription_end_trial_closed(p_org uuid, p_at timestamptz) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_at is not null
     and exists (select 1 from app.platform_log l
                  where l.organization_id = p_org and l.action = 'trial_end.closed' and l.created_at = p_at)
     and exists (select 1 from app.trial_end_transitions tr
                  where tr.organization_id = p_org and tr.ended_reason = 'closed' and tr.closed_done_at = p_at)
$$;
revoke all on function app.subscription_end_trial_closed(uuid, timestamptz) from public, anon, authenticated, service_role;

create or replace function app.subscription_end_since(p_org uuid) returns timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
  v_s app.org_suspensions%rowtype;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null;
  if v_status is null or not app.org_status_closed(v_status) then
    return null;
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

-- why a waiting row no longer holds (the row's spell started at p_since)
create or replace function app.subscription_end_close_reason(p_org uuid, p_since timestamptz) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when app.org_deletion_pending(p_org) then 'owner_deletion'
    when app.suspension_by_staff(p_org, p_since)
      or exists (select 1 from app.platform_log l
                  where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= p_since)
      then 'staff'
    else 'reopened'
  end
$$;
revoke all on function app.subscription_end_close_reason(uuid, timestamptz) from public, anon, authenticated, service_role;

-- the start of the business's local day after p_at
create or replace function app.subscription_end_day_after(p_org uuid, p_at timestamptz) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select app.trial_end_day_start(z.tz, (p_at at time zone z.tz)::date + 1)
    from (select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as tz) z
$$;
revoke all on function app.subscription_end_day_after(uuid, timestamptz) from public, anon, authenticated, service_role;

-- DRAFT wording (until the owner and the lawyer approve it): the date only, nothing personal. Answers how many active
-- owners it reached (rows actually written); 0 = nobody was told.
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
    || case when v_status = 'cancelled'
            then 'כדי שהעסק לא יימחק, פנו לתמיכה לפני כן. '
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
-- The daily run. p_now and p_org exist for the tests; the cron passes neither.
-- ----------------------------------------------------------------------------
create or replace function app.run_subscription_end_deletions(
  p_now timestamptz default now(),
  p_limit integer default 50,
  p_org uuid default null
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_enabled boolean;
  v_closed integer := 0;
  v_opened integer := 0;
  v_notices integer := 0;
  v_unreached integer := 0;
  v_deleted integer := 0;
  v_purges integer := 0;
  v_waiting_purge integer := 0;
  v_failed integer := 0;
  v_gave_up integer := 0;
  t record;
  v_since timestamptz;
  v_at timestamptz;
  v_tz text;
  v_req uuid;
  v_done boolean;
  v_n integer;
  v_now timestamptz := least(now(), coalesce(p_now, now()));
begin
  select st.enabled into v_enabled from app.subscription_end_deletion_settings st where st.id for share;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('enabled', false);
  end if;

  -- 1. waiting rows of businesses that are no longer in the same ended spell
  update app.subscription_end_deletions r
     set closed_at = p_now, closed_reason = app.subscription_end_close_reason(r.organization_id, r.ended_at)
   where r.closed_at is null
     and (p_org is null or r.organization_id = p_org)
     and app.subscription_end_since(r.organization_id) is distinct from r.ended_at;
  get diagnostics v_closed = row_count;

  -- 2. ended businesses without a waiting row; a spell staff stopped (or took by hand) stays stopped
  insert into app.subscription_end_deletions (organization_id, ended_at, delete_at)
  select c.id, c.since,
         app.subscription_end_day_after(c.id, greatest(c.since + interval '90 days', p_now + interval '30 days'))
    from (select o.id, app.subscription_end_since(o.id) as since
            from public.organizations o
           where o.deleted_at is null and o.status in ('suspended', 'cancelled')
             and (p_org is null or o.id = p_org)) c
   where c.since is not null
     and not exists (select 1 from app.subscription_end_deletions r where r.organization_id = c.id and r.closed_at is null)
     and not exists (select 1 from app.subscription_end_deletions r
                      where r.organization_id = c.id and r.ended_at = c.since and r.closed_reason in ('stopped', 'staff'))
  on conflict do nothing;
  get diagnostics v_opened = row_count;

  -- 3. notices and deletions, businesses in turns (lock order: the waiting row, then the business row)
  for t in
    select r.*, coalesce(o.timezone, 'Asia/Jerusalem') as tz
      from app.subscription_end_deletions r
      join public.organizations o on o.id = r.organization_id
     where r.closed_at is null and r.gave_up_at is null
       and (p_org is null or r.organization_id = p_org)
     order by r.last_turn_at nulls first, r.id
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  loop
    v_tz := t.tz;
    if t.notice_7_at is not null and t.notice_7_at < t.delete_at and p_now >= t.delete_at and v_purges >= 20 then
      -- ADM-03's cap: the rest wait for the next run, first in turn
      continue;
    end if;
    begin
      if t.notice_7_at is not null and t.notice_7_at < t.delete_at and p_now >= t.delete_at then
        if to_regprocedure('app.org_deletion_purge(uuid)') is null then
          -- the pasted purge (021273) is missing: nothing is deleted, the row waits
          v_waiting_purge := v_waiting_purge + 1;
        else
          perform 1 from public.organizations o where o.id = t.organization_id for update;
          v_since := app.subscription_end_since(t.organization_id);
          if v_since is distinct from t.ended_at then
            update app.subscription_end_deletions r
               set closed_at = p_now, closed_reason = app.subscription_end_close_reason(t.organization_id, t.ended_at)
             where r.id = t.id;
            v_closed := v_closed + 1;
          else
            v_purges := v_purges + 1;
            -- ADM-03's path: a confirmed request, due now, carried out by its purge
            insert into app.org_deletions (organization_id, requested_by, requested_at, confirmed_at, scheduled_for, source)
            values (t.organization_id, null, v_now, v_now, v_now, 'subscription_end')
            returning id into v_req;
            execute 'select app.org_deletion_purge($1)' into v_done using t.organization_id;
            if not coalesce(v_done, false) then
              raise exception 'the purge refused business %', t.organization_id;
            end if;
            update app.org_deletions d set done_at = now() where d.id = v_req;
            insert into app.platform_log (actor_id, action, organization_id, details)
            values (null, 'org_deletion.done', t.organization_id,
                    jsonb_build_object('request_id', v_req, 'source', 'subscription_end', 'ended_at', t.ended_at));
            v_deleted := v_deleted + 1;
          end if;
        end if;
      elsif t.notice_30_at is not null and t.notice_7_at is null and p_now >= t.delete_at - interval '7 days' then
        -- at least 7 full local days after the notice's day
        v_at := greatest(t.delete_at, app.trial_end_day_start(v_tz, (p_now at time zone v_tz)::date + 8));
        v_n := app.subscription_end_notify(t.organization_id, 7, v_at);
        if v_n > 0 then
          update app.subscription_end_deletions r set notice_7_at = p_now, delete_at = v_at where r.id = t.id;
          v_notices := v_notices + 1;
        else
          v_unreached := v_unreached + 1;
        end if;
      elsif t.notice_30_at is null and p_now >= t.delete_at - interval '30 days' then
        -- at least 30 full local days after the notice's day
        v_at := greatest(t.delete_at, app.trial_end_day_start(v_tz, (p_now at time zone v_tz)::date + 31));
        v_n := app.subscription_end_notify(t.organization_id, 30, v_at);
        if v_n > 0 then
          update app.subscription_end_deletions r set notice_30_at = p_now, delete_at = v_at where r.id = t.id;
          v_notices := v_notices + 1;
        else
          v_unreached := v_unreached + 1;
        end if;
      end if;
      update app.subscription_end_deletions r set failures = 0, last_turn_at = p_now where r.id = t.id;
    exception when others then
      update app.subscription_end_deletions r
         set failures = r.failures + 1, last_failure_at = p_now, last_turn_at = p_now,
             gave_up_at = case when r.failures + 1 >= 3 then p_now end
       where r.id = t.id;
      insert into app.platform_log (actor_id, action, organization_id, details)
      values (null, 'subscription_end_deletion.failed', t.organization_id, jsonb_build_object('code', sqlstate));
      if t.failures + 1 >= 3 then
        insert into app.platform_log (actor_id, action, organization_id, details)
        values (null, 'subscription_end_deletion.gave_up', t.organization_id, jsonb_build_object('failures', t.failures + 1));
        v_gave_up := v_gave_up + 1;
      end if;
      raise warning 'run_subscription_end_deletions: business % (%)', t.organization_id, sqlstate;
      v_failed := v_failed + 1;
    end;
  end loop;

  return jsonb_build_object('enabled', true, 'closed', v_closed, 'opened', v_opened, 'notices', v_notices,
    'unreached', v_unreached, 'deleted', v_deleted, 'waiting_purge', v_waiting_purge, 'failed', v_failed,
    'gave_up', v_gave_up);
end;
$$;
revoke all on function app.run_subscription_end_deletions(timestamptz, integer, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Platform: the switch (owner), stopping one business (owner, support, finance), the card (owner, finance)
-- ----------------------------------------------------------------------------
create or replace function public.platform_set_subscription_end_deletion(p_enabled boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old boolean;
  v_cleared integer := 0;
begin
  perform app.require_platform(array[]::text[]);
  if p_enabled is null then
    raise exception 'invalid value' using errcode = '22023';
  end if;
  insert into app.subscription_end_deletion_settings (id) values (true) on conflict (id) do nothing;
  select st.enabled into v_old from app.subscription_end_deletion_settings st where st.id for update;
  if v_old = p_enabled then
    return jsonb_build_object('enabled', p_enabled, 'changed', false);
  end if;
  if p_enabled then
    update app.subscription_end_deletion_settings
       set enabled = true, enabled_at = now(), updated_by = auth.uid(), updated_at = now() where id;
  else
    update app.subscription_end_deletion_settings
       set enabled = false, updated_by = auth.uid(), updated_at = now() where id;
    -- off: no deletion days; a later switch-on starts again with new notices
    update app.subscription_end_deletions r set closed_at = now(), closed_reason = 'switch_off' where r.closed_at is null;
    get diagnostics v_cleared = row_count;
  end if;
  perform app.log_platform('subscription_end_deletion.switch', null,
    jsonb_build_object('old', v_old, 'new', p_enabled, 'cleared', v_cleared));
  return jsonb_build_object('enabled', p_enabled, 'changed', true, 'cleared', v_cleared);
end;
$$;
revoke all on function public.platform_set_subscription_end_deletion(boolean) from public, anon;
grant execute on function public.platform_set_subscription_end_deletion(boolean) to authenticated;

create or replace function public.platform_stop_subscription_end_deletion(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.subscription_end_deletions%rowtype;
  v_since timestamptz;
begin
  perform app.require_platform(array['support', 'finance']);
  if p_org is null then
    raise exception 'invalid value' using errcode = '22023';
  end if;
  -- the run's lock order: the waiting row first, then the business row
  select * into v_row from app.subscription_end_deletions r
   where r.organization_id = p_org and r.closed_at is null for update;
  perform 1 from public.organizations o where o.id = p_org for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.id is not null then
    update app.subscription_end_deletions r
       set closed_at = now(), closed_reason = 'stopped', stopped_by = auth.uid()
     where r.id = v_row.id;
    if v_row.notice_30_at is not null then
      perform app.billing_notice(p_org, 'העסק לא יימחק',
        'המחיקה של העסק שתוכננה אחרי סיום המנוי בוטלה. הנתונים נשארים.');
    end if;
  else
    v_since := app.subscription_end_since(p_org);
    if v_since is null then
      return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if exists (select 1 from app.subscription_end_deletions r
                where r.organization_id = p_org and r.ended_at = v_since and r.closed_reason = 'stopped') then
      return jsonb_build_object('ok', true, 'already', true);
    end if;
    -- no waiting row (the switch is off, or the run has not seen it yet): stopped for this spell all the same
    insert into app.subscription_end_deletions (organization_id, ended_at, delete_at, closed_at, closed_reason, stopped_by)
    values (p_org, v_since, v_since + interval '90 days', now(), 'stopped', auth.uid());
  end if;
  perform app.log_platform('subscription_end_deletion.stop', p_org, jsonb_build_object('waiting', v_row.id is not null));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.platform_stop_subscription_end_deletion(uuid) from public, anon;
grant execute on function public.platform_stop_subscription_end_deletion(uuid) to authenticated;

create or replace function public.platform_subscription_end_deletion_status() returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_set app.subscription_end_deletion_settings;
  v_items jsonb;
begin
  perform app.require_platform(array['finance']);
  perform app.log_platform('subscription_end_deletion.read', null, '{}'::jsonb);
  select * into v_set from app.subscription_end_deletion_settings st where st.id;
  select coalesce(jsonb_agg(jsonb_build_object(
           'organization_id', x.organization_id, 'business', x.name, 'status', x.status,
           'ended_at', x.ended_at, 'delete_at', x.delete_at,
           'notice_30_at', x.notice_30_at, 'notice_7_at', x.notice_7_at, 'failures', x.failures,
           'gave_up_at', x.gave_up_at)
           order by x.delete_at, x.id), '[]'::jsonb)
    into v_items
    from (select r.*, o.name, o.status::text as status
            from app.subscription_end_deletions r
            join public.organizations o on o.id = r.organization_id
           where r.closed_at is null
           order by r.delete_at, r.id
           limit 200) x;
  return jsonb_build_object(
    'enabled', coalesce(v_set.enabled, false),
    'enabled_at', v_set.enabled_at,
    'purge_ready', to_regprocedure('app.org_deletion_purge(uuid)') is not null,
    'ended', (select count(*) from public.organizations o
               where o.deleted_at is null and o.status in ('suspended', 'cancelled')
                 and app.subscription_end_since(o.id) is not null),
    'waiting', (select count(*) from app.subscription_end_deletions r where r.closed_at is null),
    'told_30', (select count(*) from app.subscription_end_deletions r
                 where r.closed_at is null and r.notice_30_at is not null and r.notice_7_at is null),
    'told_7', (select count(*) from app.subscription_end_deletions r where r.closed_at is null and r.notice_7_at is not null),
    'failing', (select count(*) from app.subscription_end_deletions r
                 where r.closed_at is null and (r.failures > 0 or r.gave_up_at is not null)),
    'stopped', (select count(*) from app.subscription_end_deletions r
                 where r.closed_reason = 'stopped' and app.subscription_end_since(r.organization_id) = r.ended_at),
    'deleted', (select count(*) from app.org_deletions d where d.source = 'subscription_end' and d.done_at is not null),
    'items', v_items);
end;
$$;
revoke all on function public.platform_subscription_end_deletion_status() from public, anon;
grant execute on function public.platform_subscription_end_deletion_status() to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-subscription-end-deletions', '43 1 * * *', 'select app.run_subscription_end_deletions();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
