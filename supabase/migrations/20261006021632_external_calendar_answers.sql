-- =============================================================================
-- 021632 GAP-07 owner answers (873) ב, (874) ב, (875) א, (876) ב (24 December 2026): external calendars
-- =============================================================================
-- Owner, word for word: "(873) ב — רק מי שיכול לכתוב (לא צופה, לא סשן תמיכה). (874) ב — אחרי 7 ימים בלי קריאה מוצלחת
-- הזמנים מפסיקים להיספר, הבעלים של היומן מקבל התראה אחת, והמסך מראה "לא נקרא מאז <תאריך>"; חוזר להיספר בקריאה המוצלחת
-- הבאה. (875) א — כמו זמן חסום פנימי. (876) ב — קודם VTIMEZONE מתוך הקובץ, אחר כך אזור העסק; אירוע שאי אפשר לקבוע לו
-- אזור מדולג ונספר ב"אירועים שלא נקראו"."
--
-- * (873) ב: only a person who can write adds a calendar: public.external_calendar_add (021630's body) refuses a viewer
--   (P0001 hint external_calendar:viewer) besides a non-member and a support session (42501). A viewer's existing calendars
--   are kept (the person may still remove them) but are not read and do not count while the person is a viewer:
--   app.external_calendar_refusal answers 'viewer', app.queue_external_calendar_pulls skips them, app.external_busy_of and
--   public.external_calendar_busy leave them out. Becoming a writer again brings them back at the next pull.
-- * (874) ב: a calendar whose last successful read is older than app.external_calendar_stale_days() (7) no longer counts
--   anywhere (booking slots through app.external_busy_of, the conflict warning and the calendar screen through
--   public.external_calendar_busy, the person's own named events included). app.queue_external_calendar_pulls, while a
--   worker asked for the kind, tells the person once per stale episode (`system`, their own calendar's label and the day it
--   was last read, in the business zone; server-only external_calendars.stale_notified_at), only for an active calendar of
--   an active non-viewer member of a writable business with no pull in flight; a never-read calendar counts from the day it
--   was added. The next good pull clears the mark and the calendar counts again. The 3-failure daily notice is not sent for
--   a calendar that is already stale (the one stale notice replaces it). Switching a calendar on again clears the mark
--   (trigger external_calendars_reactivated), so a long-off calendar still not read is told again.
-- * (875) א: unchanged (others see busy time only, as internal blocked time).
-- * (876) ב: the reader (src/features/external-calendars/ics.ts) resolves a TZID that is neither IANA nor a known Windows
--   name from the file's own VTIMEZONE, then the business zone; an event whose zone the file defines but cannot be worked
--   out is skipped and counted. The count reaches the database in the record's p_events as {"events": [...], "unread": n}
--   (the bare array of 021630 is still accepted, unread 0, so the live worker keeps working until the deploy); kept in the
--   server-only external_calendars.unread_events. public.external_calendar_record keeps its signature (no retired copy).
-- No line drops anything, no row is deleted, nothing is granted to anon. Safe to run twice.

alter table public.external_calendars
  add column if not exists unread_events integer not null default 0
    constraint external_calendars_unread check (unread_events between 0 and 100000),
  add column if not exists stale_notified_at timestamptz;
comment on column public.external_calendars.unread_events is
  'GAP-07 (876) ב: events of the last good pull whose time zone could not be worked out (skipped); server only';
comment on column public.external_calendars.stale_notified_at is
  'GAP-07 (874) ב: when the person was told the calendar has not been read for 7 days; cleared by the next good pull; server only';

-- (874) ב: a calendar switched on again starts a new episode, so one still not read is told again (the person's own update of
-- is_active; stale_notified_at stays server-only)
create or replace function app.external_calendar_reactivated() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_active and not old.is_active then
    new.stale_notified_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app.external_calendar_reactivated() from public, anon, authenticated, service_role;
create or replace trigger external_calendars_reactivated before update of is_active on public.external_calendars
  for each row execute function app.external_calendar_reactivated();

-- the days without a good read after which a calendar's busy time stops counting
create or replace function app.external_calendar_stale_days() returns integer
language sql immutable
set search_path = ''
as $$ select 7 $$;
revoke all on function app.external_calendar_stale_days() from public, anon, authenticated, service_role;

-- A person's busy time from their external calendars: the union of their ACTIVE, FRESH (a good read within 7 days)
-- calendars' busy time while they are an active member who is not a viewer ('{}' otherwise). For the definers only.
create or replace function app.external_busy_of(p_org uuid, p_user uuid) returns tstzmultirange
language sql stable security definer
set search_path = ''
as $$
  select coalesce(range_agg(r), '{}'::tstzmultirange)
    from app.external_calendar_busy b
    join public.external_calendars c on c.organization_id = b.organization_id and c.id = b.calendar_id and c.is_active
     and c.last_ok_at > now() - make_interval(days => app.external_calendar_stale_days())
    join public.memberships m on m.organization_id = b.organization_id and m.user_id = b.user_id and m.status = 'active'
     and m.role <> 'viewer'
    cross join lateral unnest(b.busy) r
   where b.organization_id = p_org and b.user_id = p_user
$$;
revoke all on function app.external_busy_of(uuid, uuid) from public, anon, authenticated, service_role;

-- 021630's body; (873) ב: a viewer is refused with its own hint
create or replace function public.external_calendar_add(p_org uuid, p_id uuid, p_label text, p_host text, p_envelope text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_label text := btrim(coalesce(p_label, ''));
  v_role text;
begin
  v_role := case when p_org is null then null else app.membership_role(p_org) end;
  if v_user is null or v_role is null or app.support_session(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if v_role = 'viewer' then
    raise exception 'a viewer does not add calendars' using errcode = 'P0001', hint = 'external_calendar:viewer';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business does not accept changes' using errcode = 'P0001', hint = 'external_calendar:closed';
  end if;
  if p_id is null or char_length(v_label) not between 1 and 60 or v_label ~ '[[:cntrl:]]'
     or p_host is null or p_host !~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'
     or p_envelope is null or char_length(p_envelope) > 12100 or p_envelope !~ '^ps1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$' then
    raise exception 'invalid calendar' using errcode = 'P0001', hint = 'external_calendar:invalid';
  end if;
  -- one person's calendars in this business, judged under a lock per person and business
  perform pg_advisory_xact_lock(hashtextextended('external_calendars:' || p_org::text || ':' || v_user::text, 0));
  if (select count(*) from public.external_calendars c where c.organization_id = p_org and c.user_id = v_user)
     >= app.external_calendar_max() then
    raise exception 'too many calendars' using errcode = 'P0001', hint = 'external_calendar:max';
  end if;
  insert into public.external_calendars (id, organization_id, user_id, label, url_host)
  values (p_id, p_org, v_user, v_label, p_host);
  insert into app.external_calendar_secrets (calendar_id, organization_id, ciphertext) values (p_id, p_org, p_envelope);
  insert into app.external_calendar_busy (calendar_id, organization_id, user_id) values (p_id, p_org, v_user);
  return p_id;
end;
$$;
revoke all on function public.external_calendar_add(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.external_calendar_add(uuid, uuid, text, text, text) to authenticated;

-- why the calendar cannot be pulled now (null = it can); 021630's body plus 'viewer'
create or replace function app.external_calendar_refusal(p_cal public.external_calendars) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when not p_cal.is_active then 'off'
    when not exists (select 1 from public.memberships m where m.organization_id = p_cal.organization_id
                       and m.user_id = p_cal.user_id and m.status = 'active') then 'member_off'
    when exists (select 1 from public.memberships m where m.organization_id = p_cal.organization_id
                   and m.user_id = p_cal.user_id and m.role = 'viewer') then 'viewer'
    when not app.org_writable(p_cal.organization_id) then 'business_off'
    when not exists (select 1 from app.external_calendar_secrets s where s.organization_id = p_cal.organization_id
                       and s.calendar_id = p_cal.id) then 'no_secret'
    else null
  end
$$;
revoke all on function app.external_calendar_refusal(public.external_calendars) from public, anon, authenticated, service_role;

-- 021630's body; (876) ב: p_events may be {"events": [...], "unread": n} (unread kept); (874) ב: a good pull clears the
-- stale mark, and the 3-failure notice is not sent for a calendar that is already stale
create or replace function public.external_calendar_record(p_job uuid, p_lease uuid, p_outcome text, p_events jsonb default null,
                                                           p_code text default null, p_truncated boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_cal public.external_calendars;
  v_code text;
  v_events jsonb;
  v_list jsonb := p_events;
  v_unread integer := 0;
  v_busy tstzmultirange;
  v_today date;
begin
  v_job := app.external_calendar_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_cal from public.external_calendars c
   where c.id = (v_job.payload ->> 'calendar_id')::uuid and c.organization_id = v_job.organization_id
   for update;
  if v_cal.id is null or v_cal.job_id is distinct from v_job.id then
    return jsonb_build_object('status', 'finished');
  end if;
  if p_outcome = 'ok' then
    -- {"events": [...], "unread": 0..100000} exactly, or the bare array of 021630
    if jsonb_typeof(p_events) = 'object' then
      if coalesce((select bool_and(k in ('events', 'unread')) and count(*) = 2 from jsonb_object_keys(p_events) k), false)
         and jsonb_typeof(p_events -> 'unread') = 'number'
         and (p_events ->> 'unread') ~ '^[0-9]{1,6}$' and (p_events ->> 'unread')::integer <= 100000 then
        v_list := p_events -> 'events';
        v_unread := (p_events ->> 'unread')::integer;
      else
        v_list := null;
      end if;
    end if;
    if not coalesce(app.external_calendar_events_ok(v_list), false) then
      p_outcome := 'failed';
      p_code := 'invalid_events';
    else
      select coalesce(jsonb_agg(x order by x ->> 's', x ->> 'e'), '[]'::jsonb),
             coalesce(range_agg(tstzrange((x ->> 's')::timestamptz, (x ->> 'e')::timestamptz)), '{}'::tstzmultirange)
        into v_events, v_busy
        from jsonb_array_elements(v_list) x;
      update public.external_calendars c
         set events = v_events, event_count = jsonb_array_length(v_events), truncated = coalesce(p_truncated, false),
             unread_events = v_unread, last_ok_at = now(), last_error_code = null, failing_since = null, fail_count = 0,
             job_id = null, stale_notified_at = null
       where c.id = v_cal.id;
      insert into app.external_calendar_busy (calendar_id, organization_id, user_id, busy, updated_at)
      values (v_cal.id, v_cal.organization_id, v_cal.user_id, v_busy, now())
      on conflict (calendar_id) do update set busy = excluded.busy, user_id = excluded.user_id, updated_at = now();
      return jsonb_build_object('status', 'done', 'events', jsonb_array_length(v_events));
    end if;
  end if;
  if p_outcome = 'failed' then
    v_code := case when p_code = any (app.external_calendar_codes()) then p_code else 'other' end;
    update public.external_calendars c
       set last_error_code = v_code, failing_since = coalesce(c.failing_since, now()), fail_count = c.fail_count + 1,
           job_id = null
     where c.id = v_cal.id
     returning * into v_cal;
    -- after 3 failures in a row, the person is told once per business day (their own calendar's label only), until the
    -- calendar is stale: then the one stale notice of app.queue_external_calendar_pulls replaces it
    select (now() at time zone app.intake_zone(o.timezone))::date into v_today from public.organizations o
     where o.id = v_cal.organization_id;
    if v_cal.fail_count >= 3 and v_today is not null and v_cal.notified_on is distinct from v_today
       and v_cal.stale_notified_at is null
       and coalesce(v_cal.last_ok_at, v_cal.created_at) > now() - make_interval(days => app.external_calendar_stale_days())
       and exists (select 1 from public.memberships m where m.organization_id = v_cal.organization_id
                     and m.user_id = v_cal.user_id and m.status = 'active') then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (v_cal.organization_id, v_cal.user_id, 'system', 'היומן החיצוני לא מתעדכן',
              'לא הצלחנו לקרוא את היומן "' || v_cal.label || '" כמה פעמים ברצף. כדאי לבדוק שהקישור עדיין תקף, בחשבון שלי.',
              'external_calendar', v_cal.id);
      update public.external_calendars c set notified_on = v_today where c.id = v_cal.id;
    end if;
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;
  return jsonb_build_object('refused', 'invalid');
end;
$$;
revoke all on function public.external_calendar_record(uuid, uuid, text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.external_calendar_record(uuid, uuid, text, jsonb, text, boolean) to service_role;

-- 021630's body; (873) ב: a viewer's calendars are not queued; (874) ב: after the queueing, the stale notices (once per
-- episode, at most 500 a run, only while a worker asked for the kind)
create or replace function app.queue_external_calendar_pulls(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  r record;
  v_job uuid;
  v_n integer := 0;
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
begin
  -- a pull whose job ended without a record (died, refused, gone) frees its calendar
  update public.external_calendars c set job_id = null
   where c.job_id is not null and c.queued_at < now() - interval '30 minutes'
     and not exists (select 1 from app.jobs j where j.id = c.job_id and j.status in ('queued', 'running', 'failed'));
  if v_limit = 0 then
    return 0;
  end if;
  if not exists (select 1 from app.job_kind_seen s where s.kind = 'calendar.pull' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  for r in
    select c.id, c.organization_id
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
       and m.role <> 'viewer'
     where c.is_active and c.job_id is null
       and exists (select 1 from app.external_calendar_secrets s where s.organization_id = c.organization_id and s.calendar_id = c.id)
       and (c.last_pulled_at is null or c.last_pulled_at < now() - interval '25 minutes')
       -- after 3 failures in a row: 30 minutes x 2^(failures - 2), at most 6 hours
       and (c.fail_count < 3 or c.last_pulled_at is null
            or c.last_pulled_at < now() - least(interval '30 minutes' * power(2, least(c.fail_count - 2, 4)), interval '6 hours'))
       and app.org_writable(c.organization_id)
     order by c.last_pulled_at nulls first, c.id
     limit v_limit
     for update of c skip locked
  loop
    v_job := app.enqueue_job(r.organization_id, 'calendar.pull', jsonb_build_object('calendar_id', r.id));
    update public.external_calendars c set job_id = v_job, queued_at = now() where c.id = r.id;
    v_n := v_n + 1;
  end loop;
  -- (874) ב: a calendar with no good read for 7 days (a never-read one: since it was added) tells its person once
  for r in
    select c.id, c.organization_id, c.user_id, c.label, coalesce(c.last_ok_at, c.created_at) as since,
           app.intake_zone(o.timezone) as zone, c.last_ok_at is null as never
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
       and m.role <> 'viewer'
      join public.organizations o on o.id = c.organization_id
     where c.is_active and c.stale_notified_at is null and c.job_id is null
       and coalesce(c.last_ok_at, c.created_at) < now() - make_interval(days => app.external_calendar_stale_days())
       and app.org_writable(c.organization_id)
     order by coalesce(c.last_ok_at, c.created_at), c.id
     limit 500
     for update of c skip locked
  loop
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (r.organization_id, r.user_id, 'system', 'היומן החיצוני לא נקרא שבוע',
            'היומן "' || r.label || '" ' || case when r.never then 'לא נקרא בהצלחה מאז שנוסף' else 'לא נקרא בהצלחה מאז' end || ' ב-'
              || to_char((r.since at time zone coalesce(r.zone, 'Asia/Jerusalem'))::date, 'DD/MM/YYYY')
              || ', ולכן הזמנים התפוסים שלו כבר לא נספרים. כדאי לבדוק שהקישור עדיין תקף, בחשבון שלי.',
            'external_calendar', r.id);
    update public.external_calendars c set stale_notified_at = now() where c.id = r.id;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.queue_external_calendar_pulls(integer) from public, anon, authenticated, service_role;

-- 021630's body; (873) ב: the caller's own named events only while not a viewer; (874) ב: only calendars read within 7 days
-- (anyone else's busy time comes from app.external_busy_of, which applies both rules)
create or replace function public.external_calendar_busy(p_org uuid, p_users uuid[], p_from timestamptz, p_to timestamptz)
returns table (user_id uuid, starts_at timestamptz, ends_at timestamptz, all_day boolean, summary text)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me uuid := (select auth.uid());
  v_own boolean;
begin
  if p_org is null or not app.is_member(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if p_users is null or p_from is null or p_to is null
     or cardinality(p_users) > 51 or p_to <= p_from or p_to > p_from + interval '45 days' then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  v_own := v_me is not null and v_me = any (p_users) and not app.support_session(p_org)
           and app.membership_role(p_org) is not null;
  return query
  with mine as (
    select c.user_id, (x ->> 's')::timestamptz as s, (x ->> 'e')::timestamptz as e, (x ->> 'a')::boolean as a,
           nullif(x ->> 't', '') as t
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
       and m.role <> 'viewer'
      cross join lateral jsonb_array_elements(c.events) x
     where v_own and c.organization_id = p_org and c.user_id = v_me and c.is_active
       and c.last_ok_at > now() - make_interval(days => app.external_calendar_stale_days())
  ),
  others as (
    select u.uid as user_id, lower(r) as s, upper(r) as e
      from (select distinct x as uid from unnest(p_users) x where not v_own or x <> v_me) u
      cross join lateral unnest(app.external_busy_of(p_org, u.uid) * tstzmultirange(tstzrange(p_from, p_to))) r
  )
  select m.user_id, m.s, m.e, m.a, m.t from mine m where m.s < p_to and m.e > p_from
  union all
  select o.user_id, o.s, o.e, null::boolean, null::text from others o
  order by 2, 3, 1
  limit 1000;
end;
$$;
revoke all on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) to authenticated;
