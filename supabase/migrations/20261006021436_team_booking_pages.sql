-- =============================================================================
-- CAL-15: a booking page for a team, with a round robin between the free reps
-- =============================================================================
-- "דף קביעה לצוות, עם סבב בין הנציגים הפנויים" (wave 4). Plan: the keys that have waited since the pricing of 13 October
-- 2026 (DECISIONS, "דפי תור צוותיים"): flag `booking_team_pages` (pro and business) and quota `max_booking_team_pages`
-- (10 pro, 50 business), separate from the personal pages' allowance; the plans already hold both (wave2_plan_keys).
--
-- * public.booking_pages.team_id (composite FK to teams, ON DELETE CASCADE: a team page goes with its team; meetings
--   booked through it stay). A page is a rep's page (user_id) or a team's page (team_id), exactly one
--   (booking_pages_rep_or_team); user_id is now nullable for that. team_id is written on insert only (column grant), so a
--   page never changes kind.
-- * Rights (owner, 15 October 2026 for CAL-10, carried to team pages): owners and admins, and a team manager (role
--   manager) of that team or a team above it (app.booking_manages_team_page, the rule of app.booking_manages_rep for a
--   team). The four policies are altered to add that branch; the rep branches are unchanged (a team page has no user_id,
--   so they never match it).
-- * The team's reps (app.booking_page_reps over app.booking_team_reps), judged live on every call and decided by the TEAM,
--   not by who made the page (owner, 1 December 2026, answer (614) ב, replacing (608)/(609)'s maker rule): every active
--   non-viewer member of the team and of every team below it (up to 10 levels), managers included, owners and admins
--   too when they are members; minus a MANAGER (role manager) who took themselves out of team pages
--   (public.booking_team_optouts, below). At most 25 reps, the first by user id. On a rep's page: the rep, as before.
--   CAL-10's rule of 15 October 2026 (a manager manages the PERSONAL pages of member-role people only) is unchanged.
-- * public.booking_team_optouts (new; owner (614) ב, "כל מנהל"): one row per business and person, written only by that
--   person for themselves while their role is manager in a writable business (insert, delete; no update); read by the
--   person and by owners/admins; read by the rep rule through app.booking_team_reps. Per business: a row in one business
--   says nothing about another. A row of someone whose role is no longer manager is ignored.
-- * Free times (app.booking_slots, same signature): the union of every rep's free times. Each rep's times are the old
--   rule, unchanged, now in app.booking_rep_slots(page, user, ...): the rep's working hours (own, else the business's),
--   minus rest days, holidays and the rep's leave (HEB-08 absence included), clear of the rep's meetings with their
--   buffers. app.booking_refusal is not redefined: it reads the union, so invalid_time / slot_taken keep their meaning
--   ("no rep would offer it" / "no rep is free now").
-- * Who gets the meeting (app.booking_pick_rep): on a rep's page the rep; on a team page, among the reps free at that
--   time, the one whose last booking through this page is the oldest (never = first; ties by user id), recorded in
--   app.booking_team_turns (one row per page and rep, no grants). Under app.booking_lock_reps: every rep of the page is
--   locked with CAL-10's per-rep key ('booking:<org>:<user>'), ordered by the key, so two pages sharing a rep serialize;
--   the pick chooses only among the reps that were locked. Owner (610) ג: among the reps free at that time, the one with
--   the fewest upcoming meetings ("upcoming" = meetings the rep organizes in the business, planned, not a blocked time,
--   starting from now and within the next 14 days); a tie goes to the round robin (the turn table, then user id). A
--   customer's change keeps the old meeting's rep when that rep is still a rep of the page and free at the new time (the
--   turn table untouched); only otherwise the load rule.
-- * Owner (613) ב: the team page's reps also read it in settings (a select policy branch, app.booking_team_page_rep);
--   they change nothing (the write policies are unchanged).
-- * public.booking_submit (021093's body) and public.booking_manage_change (020100's body) are redefined only for the
--   rep: the lock line, the pick after the refusal, and the picked rep instead of v_page.user_id (owner of the meeting,
--   of a new lead or contact, the confirmation's name, the "moved" notice). Same signatures, grants, limits, answers.
--   public.booking_page_public and public.booking_manage_public are NOT redefined (test 253's pins unchanged): on a team
--   page `rep` falls back to the business's display name (no profile behind a null user_id).
-- * app.booking_page_state (020080's body): a team page needs the `booking_team_pages` flag and at least one rep with
--   working hours; a rep's page is judged as before. link_preview_public, the QR scan and the business page read it.
-- * app.booking_pages_check (020080's body), app.booking_pages_hours (020080's) and app.booking_pages_quota (020340's) are
--   redefined for a
--   null user_id; the quota counts team pages against max_booking_team_pages (hint limit:max_booking_team_pages, flag hint
--   feature:booking_team_pages) and personal pages, as before, against max_booking_pages (team pages not counted there).
--   A team page with no eligible rep cannot be turned on (hint booking_page:team_empty).
-- * app.booking_page_close_check (020080's body): the notice goes to the page's rep when there is one, the team's managers on
--   a team page, and the owners (a null user_id never reaches public.notifications).
-- * public.plans_public: 021421's body plus 'booking_team_pages' after 'booking_page' (a built capability of
--   PLAN_CAPABILITIES; test 344's pin).
-- No statement deletes and none starts with drop. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The column, the shape, the grants
-- ----------------------------------------------------------------------------
alter table public.booking_pages add column if not exists team_id uuid;
alter table public.booking_pages alter column user_id drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'booking_pages_team_fk' and conrelid = 'public.booking_pages'::regclass) then
    alter table public.booking_pages add constraint booking_pages_team_fk foreign key (organization_id, team_id)
      references public.teams (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'booking_pages_rep_or_team' and conrelid = 'public.booking_pages'::regclass) then
    alter table public.booking_pages add constraint booking_pages_rep_or_team check ((user_id is null) <> (team_id is null));
  end if;
end;
$$;
create index if not exists booking_pages_team_idx on public.booking_pages (organization_id, team_id);
comment on column public.booking_pages.team_id is
  'CAL-15: a team page (user_id null): the free times of the team''s reps, a booking goes to a free rep by round robin';

grant insert (team_id) on public.booking_pages to authenticated;

-- ----------------------------------------------------------------------------
-- Who manages a team page: a team manager (role manager) of the team or a team above it
-- ----------------------------------------------------------------------------
create or replace function app.booking_manages_team_page(p_org uuid, p_team uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_team is not null
     and coalesce(app.membership_role(p_org) = 'manager', false)
     and exists (select 1 from public.teams t where t.organization_id = p_org and t.id = p_team)
     and app.manages_team(p_team)
$$;
revoke all on function app.booking_manages_team_page(uuid, uuid) from public, anon;
grant execute on function app.booking_manages_team_page(uuid, uuid) to authenticated, service_role;

alter policy booking_pages_insert on public.booking_pages
  with check (app.can_write(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)
              or app.booking_manages_rep(organization_id, user_id)
              or app.booking_manages_team_page(organization_id, team_id)));
alter policy booking_pages_update on public.booking_pages
  using (app.can_write(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)
         or app.booking_manages_rep(organization_id, user_id)
              or app.booking_manages_team_page(organization_id, team_id)))
  with check (app.can_write(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)
              or app.booking_manages_rep(organization_id, user_id)
              or app.booking_manages_team_page(organization_id, team_id)));
alter policy booking_pages_delete on public.booking_pages
  using (app.can_write(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)
         or app.booking_manages_rep(organization_id, user_id)
              or app.booking_manages_team_page(organization_id, team_id)));

-- ----------------------------------------------------------------------------
-- The page's reps
-- ----------------------------------------------------------------------------
-- A manager's choice to stay out of team pages (owner (614) ב): one row per business and person, written only by that
-- person for themselves while a manager in a writable business; read by the person and by owners/admins.
create table if not exists public.booking_team_optouts (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id),
  constraint booking_team_optouts_member_fk foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
comment on table public.booking_team_optouts is
  'CAL-15 (owner (614) ב): a manager who takes themselves out of team booking pages; per business, written only by that person';

alter table public.booking_team_optouts enable row level security;
revoke all on public.booking_team_optouts from anon, authenticated;
grant select, delete on public.booking_team_optouts to authenticated;
grant insert (organization_id, user_id) on public.booking_team_optouts to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_team_optouts' and policyname = 'booking_team_optouts_select') then
    create policy booking_team_optouts_select on public.booking_team_optouts for select to authenticated
      using (app.is_member(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_team_optouts' and policyname = 'booking_team_optouts_insert') then
    create policy booking_team_optouts_insert on public.booking_team_optouts for insert to authenticated
      with check (app.can_write(organization_id) and user_id = (select auth.uid())
                  and coalesce(app.membership_role(organization_id) = 'manager', false));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_team_optouts' and policyname = 'booking_team_optouts_delete') then
    create policy booking_team_optouts_delete on public.booking_team_optouts for delete to authenticated
      using (app.can_write(organization_id) and user_id = (select auth.uid()));
  end if;
end;
$$;

create or replace trigger booking_team_optouts_touch before insert or update on public.booking_team_optouts
  for each row execute function app.touch_row();
create or replace trigger booking_team_optouts_audit after insert or update or delete on public.booking_team_optouts
  for each row execute function app.audit_row();

-- The reps of a team page (owner (614) ב): every active non-viewer member of the team and of every team below it (up to
-- 10 levels, as app.manages_team walks), managers, owners and admins included, minus a manager who took themselves out
-- (public.booking_team_optouts; only while their role is manager). At most 25, the first by user id.
create or replace function app.booking_team_reps(p_org uuid, p_team uuid) returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  with recursive tree as (
    select t.id, 1 as depth from public.teams t where t.organization_id = p_org and t.id = p_team
    union all
    select c.id, tree.depth + 1
      from public.teams c
      join tree on c.parent_team_id = tree.id
     where c.organization_id = p_org and tree.depth < 10
  )
  select r.user_id
    from (
      select distinct tm.user_id
        from public.team_members tm
        join public.memberships m on m.organization_id = tm.organization_id and m.user_id = tm.user_id
       where tm.organization_id = p_org and tm.team_id in (select tree.id from tree)
         and m.status = 'active' and m.role <> 'viewer'
         and not (m.role = 'manager'
                  and exists (select 1 from public.booking_team_optouts o
                               where o.organization_id = p_org and o.user_id = tm.user_id))
    ) r
   order by r.user_id
   limit 25
$$;
revoke all on function app.booking_team_reps(uuid, uuid) from public, anon, authenticated, service_role;

-- A rep's page: its rep (judged by app.booking_page_state, as before). A team page: app.booking_team_reps.
create or replace function app.booking_page_reps(p_page public.booking_pages) returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select p_page.user_id where p_page.team_id is null and p_page.user_id is not null
  union all
  select r.user_id
    from app.booking_team_reps(p_page.organization_id, p_page.team_id) r(user_id)
   where p_page.team_id is not null
$$;
revoke all on function app.booking_page_reps(public.booking_pages) from public, anon, authenticated, service_role;

-- Owner (613) ב: a rep of a team page reads it (nothing more)
create or replace function app.booking_team_page_rep(p_org uuid, p_team uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_team is not null and auth.uid() is not null
     and exists (select 1 from app.booking_team_reps(p_org, p_team) r(user_id) where r.user_id = auth.uid())
$$;
revoke all on function app.booking_team_page_rep(uuid, uuid) from public, anon;
grant execute on function app.booking_team_page_rep(uuid, uuid) to authenticated, service_role;

alter policy booking_pages_select on public.booking_pages
  using (app.is_member(organization_id) and (user_id = (select auth.uid()) or app.is_admin(organization_id)
         or app.booking_manages_rep(organization_id, user_id) or app.booking_manages_team_page(organization_id, team_id)
         or app.booking_team_page_rep(organization_id, team_id)));

-- ----------------------------------------------------------------------------
-- What a person may write (020080's body; the rep check only when the page has a rep)
-- ----------------------------------------------------------------------------
create or replace function app.booking_pages_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_item jsonb;
  v_ids text[] := '{}';
begin
  new.intro := nullif(btrim(new.intro), '');
  -- the questions: [{id, label, required}], ids unique (also server writes)
  for v_item in select value from jsonb_array_elements(new.questions) loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'id', '') !~ '^[a-z0-9_-]{1,40}$'
       or char_length(btrim(coalesce(v_item ->> 'label', ''))) not between 1 and 200
       or jsonb_typeof(v_item -> 'required') is distinct from 'boolean'
       or (select count(*) from jsonb_object_keys(v_item)) <> 3
       or (v_item ->> 'id') = any (v_ids) then
      raise exception 'invalid booking questions' using errcode = '22023', hint = 'booking_page:questions';
    end if;
    v_ids := v_ids || (v_item ->> 'id');
  end loop;
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- someone who may not write here is refused by RLS (plain 42501) right after
  if not app.can_write(new.organization_id) then
    return new;
  end if;
  if new.user_id is not null and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id) then
    if not exists (select 1 from public.memberships m
                    where m.organization_id = new.organization_id and m.user_id = new.user_id
                      and m.status = 'active' and m.role <> 'viewer') then
      raise exception 'the rep is not an active member' using errcode = '22023', hint = 'booking_page:user';
    end if;
  end if;
  if new.meeting_type_id is not null and (tg_op = 'INSERT' or new.meeting_type_id is distinct from old.meeting_type_id) then
    if not exists (select 1 from public.meeting_types t
                    where t.organization_id = new.organization_id and t.id = new.meeting_type_id and t.is_active) then
      raise exception 'the meeting type is not active' using errcode = '22023', hint = 'booking_page:type';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.booking_pages_check() from public, anon, authenticated;

-- A page without hours is not published (020080's body; a team page needs a rep with hours)
create or replace function app.booking_pages_hours() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages := new;
begin
  if auth.uid() is null or not app.can_write(new.organization_id) then
    return new;
  end if;
  if not new.is_active
     or not (tg_op = 'INSERT' or not old.is_active or new.user_id is distinct from old.user_id) then
    return new;
  end if;
  if new.team_id is not null then
    if not exists (select 1 from app.booking_page_reps(v_page) r(user_id)) then
      raise exception 'the team has no rep' using errcode = '22023', hint = 'booking_page:team_empty';
    end if;
    if not exists (select 1 from app.booking_page_reps(v_page) r(user_id)
                    where app.booking_rep_has_hours(new.organization_id, r.user_id)) then
      raise exception 'no rep of the team has working hours' using errcode = '22023', hint = 'booking_page:no_hours';
    end if;
  elsif not app.booking_rep_has_hours(new.organization_id, new.user_id) then
    raise exception 'the rep has no working hours' using errcode = '22023', hint = 'booking_page:no_hours';
  end if;
  return new;
end;
$$;
revoke all on function app.booking_pages_hours() from public, anon, authenticated;

-- The plan (020340's body): personal pages as before, by paid seats (team pages not counted there); team pages their own
-- flag and quota
create or replace function app.booking_pages_quota() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_base numeric;
  v_per_user numeric;
  v_seats integer;
  v_cap numeric;
begin
  -- an outsider is refused by RLS (plain 42501) right after; answering here would tell about the business
  if auth.uid() is not null and not app.can_write(new.organization_id) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'booking_page') then
    raise exception 'booking pages are not in the plan' using errcode = 'P0001', hint = 'feature:booking_page';
  end if;
  if new.team_id is not null then
    if not coalesce(app.org_has_feature(new.organization_id, 'booking_team_pages'), false) then
      raise exception 'team booking pages are not in the plan' using errcode = 'P0001', hint = 'feature:booking_team_pages';
    end if;
    v_cap := app.org_limit(new.organization_id, 'max_booking_team_pages');
    if v_cap is null then
      return new;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('booking_pages:' || new.organization_id::text, 0));
    if (select count(*) from public.booking_pages b where b.organization_id = new.organization_id and b.team_id is not null)
       >= v_cap then
      raise exception 'team booking page limit reached' using errcode = 'P0001', hint = 'limit:max_booking_team_pages';
    end if;
    return new;
  end if;
  v_base := app.org_limit(new.organization_id, 'max_booking_pages');
  v_per_user := app.org_limit(new.organization_id, 'max_booking_pages_per_user');
  -- a null (unlimited) value of either key is unlimited, like the other quotas
  if v_base is null or v_per_user is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('booking_pages:' || new.organization_id::text, 0));
  v_seats := app.paid_seat_count(new.organization_id);
  v_cap := coalesce(v_base, 0) + coalesce(v_per_user, 0) * v_seats;
  if (select count(*) from public.booking_pages b where b.organization_id = new.organization_id and b.team_id is null)
     >= v_cap then
    raise exception 'booking page limit reached' using errcode = 'P0001', hint = 'limit:max_booking_pages';
  end if;
  return new;
end;
$$;
revoke all on function app.booking_pages_quota() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Whether a page can be shown (020080's body; a team page: its flag and a rep with hours)
-- ----------------------------------------------------------------------------
create or replace function app.booking_page_state(p_page public.booking_pages) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_page.id is null or not p_page.is_active then 'not_found'
    when not app.org_public_pages_open(p_page.organization_id) then 'not_found'
    when not app.org_has_feature(p_page.organization_id, 'booking_page') then 'not_found'
    when p_page.team_id is not null
         and not coalesce(app.org_has_feature(p_page.organization_id, 'booking_team_pages'), false) then 'not_found'
    when p_page.team_id is null and not exists (select 1 from public.memberships m
                      where m.organization_id = p_page.organization_id and m.user_id = p_page.user_id
                        and m.status = 'active' and m.role <> 'viewer') then 'not_found'
    when not exists (select 1 from public.meeting_types t
                      where t.organization_id = p_page.organization_id and t.id = p_page.meeting_type_id
                        and t.is_active) then 'not_found'
    when p_page.team_id is null and not app.booking_rep_has_hours(p_page.organization_id, p_page.user_id) then 'not_found'
    when p_page.team_id is not null and not exists (select 1 from app.booking_page_reps(p_page) r(user_id)
                      where app.booking_rep_has_hours(p_page.organization_id, r.user_id)) then 'not_found'
    when not app.org_writable(p_page.organization_id) then 'unavailable'
    else 'open'
  end
$$;
revoke all on function app.booking_page_state(public.booking_pages) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Free times: one rep's (020100's body of app.booking_slots, the rep as an argument), and the page's (the union)
-- ----------------------------------------------------------------------------
create or replace function app.booking_rep_slots(p_page_id uuid, p_user uuid, p_from date, p_days integer,
                                                 p_ignore_since timestamptz default null, p_ignore_meeting uuid default null)
returns setof timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_type public.meeting_types;
  v_org_zone text;
  v_zone text;
  v_own jsonb;
  v_profile_zone text;
  v_org_hours jsonb;
  v_hours jsonb;
  v_hours_zone text;
  v_today date;
  v_first date;
  v_last date;
  v_avail tstzmultirange;
  v_closed tstzmultirange;
begin
  select * into v_page from public.booking_pages b where b.id = p_page_id;
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  if v_page.id is null or v_type.id is null or p_user is null then
    return;
  end if;
  select app.intake_zone(o.timezone) into v_org_zone from public.organizations o where o.id = v_page.organization_id;
  select p.working_hours, p.timezone into v_own, v_profile_zone from public.profiles p where p.id = p_user;
  v_zone := case when v_profile_zone is null then v_org_zone else app.intake_zone(v_profile_zone) end;
  select c.working_hours into v_org_hours from public.org_calendar_settings c where c.organization_id = v_page.organization_id;
  -- working hours are needed: the rep's own or the business's (none = no slots, not "all day")
  if v_org_zone is null or (v_own is null and v_org_hours is null) then
    return;
  end if;
  v_hours := coalesce(v_own, v_org_hours);
  v_hours_zone := case when v_own is not null then v_zone else v_org_zone end;

  v_today := (now() at time zone v_org_zone)::date;
  v_first := greatest(p_from, v_today);
  v_last := least(p_from + least(greatest(p_days, 1), 7) - 1, v_today + v_page.max_days_ahead);
  if v_first > v_last then
    return;
  end if;

  -- the hours, a day around the window on each side (zones differ)
  select coalesce(range_agg(tstzrange(b.lo, b.hi)), '{}'::tstzmultirange)
    into v_avail
    from generate_series((v_first - 2)::timestamp, (v_last + 2)::timestamp, interval '1 day') g(day)
    cross join lateral (select g.day::date as d) dd
    cross join lateral (select v_hours -> (array['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[extract(dow from dd.d)::int + 1] as v) dv
    cross join lateral jsonb_array_elements(case when jsonb_typeof(dv.v) = 'array' then dv.v
                                                 when jsonb_typeof(dv.v) = 'object' then jsonb_build_array(dv.v)
                                                 else '[]'::jsonb end) r
    cross join lateral (
      select (dd.d + (r.value ->> 'start')::time) at time zone v_hours_zone as lo,
             case when r.value ->> 'end' = '23:59' then (dd.d + 1)::timestamp at time zone v_hours_zone
                  else (dd.d + (r.value ->> 'end')::time) at time zone v_hours_zone end as hi) b
   -- a range that a clock change empties (or turns around) holds nothing
   where jsonb_typeof(v_hours) = 'object' and b.lo < b.hi;

  -- closed: the business's rest days and holidays (its zone), the rep's leave (the rep's zone)
  select coalesce(range_agg(x.r), '{}'::tstzmultirange) into v_closed
    from (
      select tstzrange(g.day at time zone v_org_zone, (g.day + interval '1 day') at time zone v_org_zone) as r
        from generate_series((v_first - 2)::timestamp, (v_last + 2)::timestamp, interval '1 day') g(day)
       where app.org_rest_day(v_page.organization_id, g.day::date)
      union all
      select tstzrange(l.starts_on::timestamp at time zone v_zone, (l.ends_on + 1)::timestamp at time zone v_zone)
        from public.member_leaves l
       where l.organization_id = v_page.organization_id and l.user_id = p_user
         and l.ends_on >= v_first - 2 and l.starts_on <= v_last + 2
    ) x;
  v_avail := v_avail - v_closed;

  return query
  with candidates as (
    select (local_t at time zone v_org_zone) as starts_at
      from generate_series(v_first::timestamp, v_last::timestamp + interval '1 day' - make_interval(mins => v_page.slot_step_minutes),
                           make_interval(mins => v_page.slot_step_minutes)) local_t
  )
  select c.starts_at
    from candidates c
   where c.starts_at >= now() + make_interval(mins => v_page.min_notice_minutes)
     and v_avail @> tstzrange(c.starts_at, c.starts_at + make_interval(mins => v_type.duration_minutes))
     and not exists (
       select 1 from public.meetings mt
        where mt.organization_id = v_page.organization_id
          and mt.status not in ('cancelled', 'no_show')
          and (p_ignore_since is null or mt.created_at < p_ignore_since)
          -- CAL-10b: the meeting being moved never blocks its own new time
          and (p_ignore_meeting is null or mt.id <> p_ignore_meeting)
          and (mt.owner_id = p_user
               or exists (select 1 from public.meeting_participants mp
                           where mp.organization_id = v_page.organization_id and mp.meeting_id = mt.id
                             and mp.user_id = p_user))
          -- a first cut on the index: buffers are at most 240 minutes each
          and mt.starts_at < c.starts_at + make_interval(mins => v_type.duration_minutes + v_type.buffer_after_minutes) + interval '240 minutes'
          and mt.ends_at > c.starts_at - make_interval(mins => v_type.buffer_before_minutes) - interval '240 minutes'
          and (
            -- the new meeting inside another's busy time
            (mt.starts_at - make_interval(mins => mt.buffer_before_minutes) < c.starts_at + make_interval(mins => v_type.duration_minutes)
             and mt.ends_at + make_interval(mins => mt.buffer_after_minutes) > c.starts_at)
            -- or its own buffers on another meeting
            or (mt.starts_at < c.starts_at + make_interval(mins => v_type.duration_minutes + v_type.buffer_after_minutes)
                and mt.ends_at > c.starts_at - make_interval(mins => v_type.buffer_before_minutes))))
   order by c.starts_at;
end;
$$;
revoke all on function app.booking_rep_slots(uuid, uuid, date, integer, timestamptz, uuid) from public, anon, authenticated, service_role;

create or replace function app.booking_slots(p_page_id uuid, p_from date, p_days integer, p_ignore_since timestamptz default null,
                                             p_ignore_meeting uuid default null)
returns setof timestamptz
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
begin
  select * into v_page from public.booking_pages b where b.id = p_page_id;
  if v_page.id is null then
    return;
  end if;
  return query
  select distinct s.s
    from app.booking_page_reps(v_page) r(user_id)
    cross join lateral app.booking_rep_slots(v_page.id, r.user_id, p_from, p_days, p_ignore_since, p_ignore_meeting) s(s)
   order by s.s;
end;
$$;
revoke all on function app.booking_slots(uuid, date, integer, timestamptz, uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The round robin
-- ----------------------------------------------------------------------------
create table if not exists app.booking_team_turns (
  page_id         uuid not null,
  organization_id uuid not null,
  user_id         uuid not null,
  last_at         timestamptz not null,
  primary key (page_id, user_id),
  constraint booking_team_turns_page_fk foreign key (organization_id, page_id)
    references public.booking_pages (organization_id, id) on delete cascade
);
create index if not exists booking_team_turns_page_idx on app.booking_team_turns (organization_id, page_id);
alter table app.booking_team_turns enable row level security;
revoke all on app.booking_team_turns from public, anon, authenticated, service_role;

-- Every rep of the page, locked with CAL-10's per-rep key, in the order of the key (two pages sharing a rep never wait in
-- a circle). A rep's page locks its rep, exactly as before. Answers the reps it locked; the pick chooses among them only.
create or replace function app.booking_lock_reps(p_page public.booking_pages) returns uuid[]
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_reps uuid[] := array(select r.user_id from app.booking_page_reps(p_page) r(user_id) order by r.user_id);
  v_key bigint;
begin
  for v_key in
    select distinct hashtextextended('booking:' || p_page.organization_id::text || ':' || r.user_id::text, 0) as k
      from unnest(v_reps) r(user_id)
     order by 1
  loop
    perform pg_advisory_xact_lock(v_key);
  end loop;
  return v_reps;
end;
$$;
revoke all on function app.booking_lock_reps(public.booking_pages) from public, anon, authenticated, service_role;

-- The rep a booking at p_starts_at goes to: a rep's page, its rep; a team page, among the locked reps (p_reps) that are
-- still reps of the page and free at that time: p_prefer when it is one of them (a customer's change keeps its rep; the
-- turn table is not touched), else the one with the fewest upcoming meetings (organized, planned, not a block, from now
-- within 14 days; owner (610) ג), ties to the one whose last booking through the page is the oldest (never booked =
-- first), then by user id; that turn is recorded. Null when no rep is free. Called under app.booking_lock_reps, after
-- app.booking_refusal found the time free.
create or replace function app.booking_pick_rep(p_page public.booking_pages, p_reps uuid[], p_starts_at timestamptz,
                                                p_zone text, p_ignore_meeting uuid, p_prefer uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_rep uuid;
begin
  if p_page.team_id is null then
    return p_page.user_id;
  end if;
  if p_prefer is not null and p_prefer = any (p_reps)
     and exists (select 1 from app.booking_page_reps(p_page) r(user_id) where r.user_id = p_prefer)
     and exists (select 1 from app.booking_rep_slots(p_page.id, p_prefer, (p_starts_at at time zone p_zone)::date, 1, null,
                                                     p_ignore_meeting) s
                  where s = p_starts_at) then
    return p_prefer;
  end if;
  select r.user_id into v_rep
    from unnest(p_reps) r(user_id)
    left join app.booking_team_turns t on t.page_id = p_page.id and t.user_id = r.user_id
    cross join lateral (
      select count(*) as n
        from public.meetings mt
       where mt.organization_id = p_page.organization_id and mt.owner_id = r.user_id
         and mt.status = 'planned' and not mt.is_block
         and mt.starts_at >= now() and mt.starts_at < now() + interval '14 days') load
   where r.user_id in (select x.user_id from app.booking_page_reps(p_page) x(user_id))
     and exists (select 1 from app.booking_rep_slots(p_page.id, r.user_id, (p_starts_at at time zone p_zone)::date, 1, null,
                                                     p_ignore_meeting) s
                  where s = p_starts_at)
   order by load.n, t.last_at asc nulls first, r.user_id
   limit 1;
  if v_rep is not null then
    insert into app.booking_team_turns as tt (page_id, organization_id, user_id, last_at)
    values (p_page.id, p_page.organization_id, v_rep, clock_timestamp())
    on conflict (page_id, user_id) do update set last_at = excluded.last_at;
  end if;
  return v_rep;
end;
$$;
revoke all on function app.booking_pick_rep(public.booking_pages, uuid[], timestamptz, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The closing notice (020080's body): the rep when there is one, a team page's managers, and the owners
-- ----------------------------------------------------------------------------
create or replace function app.booking_page_close_check(p_page public.booking_pages) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if (select count(*) from app.booking_requests r
       where r.page_id = p_page.id and r.outcome = 'refused' and r.created_at > now() - interval '1 hour') < 200 then
    return;
  end if;
  insert into app.booking_page_closures as c (page_id, organization_id, closed_until)
  values (p_page.id, p_page.organization_id, now() + interval '1 hour')
  on conflict (page_id) do update set closed_until = excluded.closed_until, created_at = now()
   where c.closed_until <= now();
  if not found then
    return;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select p_page.organization_id, u.user_id, 'system', 'דף קביעת תור נסגר לשעה',
         left('הדף "' || p_page.title || '" קיבל הרבה ניסיונות קביעה שנכשלו בזמן קצר, ולכן נסגר לשעה. '
              || 'אחרי שעה הוא ייפתח שוב מעצמו.', 1000)
    from (select p_page.user_id as user_id
          union
          select tm.user_id from public.team_members tm
            join public.memberships m on m.organization_id = tm.organization_id and m.user_id = tm.user_id
           where p_page.team_id is not null and tm.organization_id = p_page.organization_id
             and tm.team_id = p_page.team_id and tm.is_manager and m.status = 'active'
          union
          select m.user_id from public.memberships m
           where m.organization_id = p_page.organization_id and m.role = 'owner' and m.status = 'active') u
   where u.user_id is not null;
end;
$$;
revoke all on function app.booking_page_close_check(public.booking_pages) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Booking one slot (021093's body; the rep is picked)
-- ----------------------------------------------------------------------------
create or replace function public.booking_submit(
  p_token      text,
  p_starts_at  timestamptz,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_type public.meeting_types;
  v_zone text;
  v_full_name text := nullif(left(btrim(coalesce(p_payload ->> 'full_name', '')), 200), '');
  v_phone text := nullif(left(btrim(coalesce(p_payload ->> 'phone', '')), 40), '');
  v_email text := nullif(lower(left(btrim(coalesce(p_payload ->> 'email', '')), 254)), '');
  v_answers_in jsonb := case when jsonb_typeof(p_payload -> 'answers') = 'object' then p_payload -> 'answers' else '{}'::jsonb end;
  v_attr jsonb := app.intake_attribution(p_payload -> 'attribution');
  v_phone_e164 text;
  v_question jsonb;
  v_answer text;
  v_lines text[] := '{}';
  v_lead uuid;
  v_contact uuid;
  v_status uuid;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  v_new_lead boolean := false;
  v_source uuid;
  v_refusal jsonb;
  -- CAL-15: the rep the meeting goes to (the page's rep, or on a team page the free rep whose turn it is)
  v_rep_id uuid;
  v_locked uuid[];
  -- LEAD-08: the business switched leads off; a new person becomes a contact
  v_leads_on boolean := true;
  v_name text;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    raise exception 'booking page not found' using errcode = 'P0002';
  end if;
  if v_state = 'unavailable' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;

  -- one attempt at a time per page, so a burst in parallel meets the counts (review of 15 October 2026)
  perform pg_advisory_xact_lock(hashtextextended('booking_submit:' || v_page.id::text, 0));
  -- closed for an hour after too many failed attempts (owner, 15 October 2026)
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;
  -- per sender 5 attempts in 10 minutes (spam included)
  if p_ip_hash is not null and (
    select count(*) from app.booking_requests r
     where r.page_id = v_page.id and r.ip_hash = p_ip_hash and r.created_at > now() - interval '10 minutes'
  ) >= 5 then
    raise exception 'too many attempts' using errcode = 'P0001', hint = 'rate_limited';
  end if;

  if p_is_spam then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'spam');
    return jsonb_build_object('status', 'spam');
  end if;

  -- the person and the answers
  v_phone_e164 := app.normalize_phone(v_phone);
  if v_full_name is null then
    raise exception 'a name is required' using errcode = '22023', hint = 'booking:full_name';
  end if;
  if v_phone_e164 is null then
    raise exception 'a valid phone is required' using errcode = '22023', hint = 'booking:phone';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023', hint = 'booking:email';
  end if;
  for v_question in select value from jsonb_array_elements(v_page.questions) loop
    v_answer := case when jsonb_typeof(v_answers_in -> (v_question ->> 'id')) = 'string'
                     then nullif(left(btrim(v_answers_in ->> (v_question ->> 'id')), 1000), '') end;
    if v_answer is null and (v_question -> 'required') = 'true'::jsonb then
      raise exception 'an answer is required' using errcode = '22023', hint = 'booking:answer';
    end if;
    if v_answer is not null then
      v_lines := v_lines || ((v_question ->> 'label') || ': ' || v_answer);
    end if;
  end loop;

  -- one booking at a time per rep (CAL-15: every rep of a team page, in one fixed order), then the slot must still be free
  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  -- invalid_time / slot_taken as in CAL-10 (app.booking_refusal; answered, not raised, so the attempt stays counted)
  v_refusal := app.booking_refusal(v_page, p_starts_at, p_ip_hash, v_zone, null);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: who takes it (a team page: round robin among the reps free at that time; the turn is recorded)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, null, null);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);

  -- linked by phone: a live lead (and the contact it became), else a contact (CON-01: any of its phones)
  -- LEAD-08: with leads off only contacts are matched, and a new person becomes a contact
  v_leads_on := app.org_leads_enabled(v_page.organization_id);
  if v_leads_on then
    select l.id, l.converted_contact_id into v_lead, v_contact
      from public.leads l
     where l.organization_id = v_page.organization_id and l.deleted_at is null and l.phone_e164 = v_phone_e164
     order by l.created_at desc
     limit 1;
  end if;
  -- the contact the lead became, unless it is in the recycle bin
  if v_contact is not null and not exists (select 1 from public.contacts c
                                            where c.organization_id = v_page.organization_id and c.id = v_contact
                                              and c.deleted_at is null) then
    v_contact := null;
  end if;
  if v_lead is null then
    select c.id into v_contact
      from public.contacts c
     where c.organization_id = v_page.organization_id and c.deleted_at is null
       and c.id in (
         select c2.id from public.contacts c2
          where c2.organization_id = v_page.organization_id and c2.phone_e164 = v_phone_e164
         union
         select ch.contact_id from public.contact_channels ch
          where ch.organization_id = v_page.organization_id and ch.value_e164 = v_phone_e164)
     order by c.created_at desc
     limit 1;
  end if;

  if v_lead is null and v_contact is null then
    if v_leads_on then
      select s.id into v_status from public.lead_statuses s
       where s.organization_id = v_page.organization_id and s.kind = 'open'
       order by s.is_default desc, s.position
       limit 1;
      if v_status is null then
        raise exception 'the organization has no open lead status' using errcode = 'P0001';
      end if;
    end if;
    -- the page's source, else "קוד QR" for a QR-tagged visit (BIZ-03, 021093), else "דף קביעת תור" from the lead
    -- sources list (made once when missing)
    v_source := app.intake_qr_source(v_page.organization_id, 'booking', v_page.source_id, v_attr);
    if v_source is null then
      -- one find-or-create at a time per business, so two bookings never make the source twice
      perform pg_advisory_xact_lock(hashtextextended('booking_source:' || v_page.organization_id::text, 0));
      select s.id into v_source from public.lead_sources s
       where s.organization_id = v_page.organization_id
         and (s.kind = 'booking' or btrim(s.name) = 'דף קביעת תור')
       order by s.is_active desc, (s.kind = 'booking') desc, s.created_at
       limit 1;
      if v_source is null then
        insert into public.lead_sources (organization_id, name, kind)
        values (v_page.organization_id, 'דף קביעת תור', 'booking')
        returning id into v_source;
      end if;
    end if;
    if not v_leads_on then
      -- LEAD-08: the rep's new contact, with the page's source; the meeting is its follow-up (no extra task)
      v_name := v_full_name;
      insert into public.contacts (organization_id, first_name, last_name, phone, email, source_id, owner_id)
      values (v_page.organization_id,
              case when position(' ' in v_name) > 0 then split_part(v_name, ' ', 1) else v_name end,
              case when position(' ' in v_name) > 0 then btrim(substr(v_name, position(' ' in v_name) + 1)) end,
              v_phone, v_email, v_source, v_rep_id)
      returning id into v_contact;
    else
    perform set_config('app.intake', 'on', true);
    insert into public.leads (organization_id, status_id, source_id, owner_id,
                              full_name, phone, email,
                              campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid)
    values (v_page.organization_id, v_status, v_source, v_rep_id,
            v_full_name, v_phone, v_email,
            coalesce(v_attr ->> 'utm_campaign', v_page.title),
            jsonb_strip_nulls(jsonb_build_object(
              'utm_source', v_attr -> 'utm_source', 'utm_medium', v_attr -> 'utm_medium',
              'utm_campaign', v_attr -> 'utm_campaign', 'utm_term', v_attr -> 'utm_term',
              'utm_content', v_attr -> 'utm_content', 'extra', v_attr -> 'extra')),
            v_attr ->> 'referrer_url', v_attr ->> 'landing_url',
            v_attr ->> 'gclid', v_attr ->> 'fbclid', v_attr ->> 'ctwa_clid')
    returning id into v_lead;
    perform set_config('app.intake', '', true);
    end if;
    v_new_lead := true;
  end if;

  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id)
  values (v_page.organization_id,
          left(v_type.name || ': ' || v_full_name, 300),
          coalesce(v_type.meeting_format, 'in_person'),
          v_type.id, p_starts_at, v_ends_at,
          v_type.location,
          left(array_to_string(array['נקבעה בדף קביעת התור "' || v_page.title || '".'] || v_lines, chr(10)), 5000),
          v_rep_id, v_lead, v_contact)
  returning id into v_meeting;

  -- an existing record: the booking on its timeline (a new lead's own row says it)
  if not v_new_lead then
    insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
    values (v_page.organization_id, 'inquiry', null, v_lead, v_contact,
            jsonb_build_object('booking_page_id', v_page.id, 'booking_page_title', v_page.title, 'meeting_id', v_meeting,
                               'full_name', v_full_name, 'phone', v_phone, 'email', v_email));
  end if;

  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, p_ip_hash, 'booked');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  -- only what the confirmation shows, and the personal link to cancel or change (CAL-10b; only its hash is kept)
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id));
end;
$$;
revoke all on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) to service_role;

-- ----------------------------------------------------------------------------
-- The customer's change (020100's body; the new meeting's rep is picked by the same rule)
-- ----------------------------------------------------------------------------
create or replace function public.booking_manage_change(p_token text, p_starts_at timestamptz, p_ip_hash text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_begin record;
  v_page public.booking_pages;
  v_old public.meetings;
  v_type public.meeting_types;
  v_zone text;
  v_refusal jsonb;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  -- CAL-15: the rep the new meeting goes to
  v_rep_id uuid;
  v_locked uuid[];
begin
  v_begin := app.booking_manage_begin(p_token, p_ip_hash);
  v_old := v_begin.meeting;
  v_page := v_begin.page;
  if v_old.status <> 'planned' then
    raise exception 'the meeting cannot be changed' using errcode = 'P0001', hint = 'booking:too_late';
  end if;
  -- the page must still take bookings, as booking_submit
  if v_page.id is null or app.booking_page_state(v_page) <> 'open' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;

  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_refusal := app.booking_refusal(v_page, p_starts_at, v_begin.sender, v_zone, v_old.id);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: the old meeting's rep when still a rep of the page and free then, else the same rule as a booking (the
  -- meeting being moved never blocks its own rep)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, v_old.id, v_old.owner_id);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, v_begin.sender, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);

  perform app.booking_manage_cancel_meeting(v_old, p_starts_at, v_rep_id);
  -- the "moved" notice above is the only one: no meeting_scheduled for the new meeting or its participants
  perform set_config('app.booking_moving', 'on', true);
  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id)
  values (v_page.organization_id, v_old.title, coalesce(v_type.meeting_format, 'in_person'), v_type.id,
          p_starts_at, v_ends_at, v_type.location,
          left(coalesce(v_old.description || chr(10), '') || 'הועברה בקישור האישי מ-'
               || to_char(v_old.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI') || '.', 5000),
          v_rep_id, v_old.lead_id, v_old.contact_id)
  returning id into v_meeting;
  -- the participants come along (the new organizer is not their own participant)
  insert into public.meeting_participants (organization_id, meeting_id, user_id, created_by)
  select mp.organization_id, v_meeting, mp.user_id, mp.created_by
    from public.meeting_participants mp
   where mp.organization_id = v_old.organization_id and mp.meeting_id = v_old.id and mp.user_id <> v_rep_id;
  perform set_config('app.booking_moving', '', true);
  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, v_begin.sender, 'changed');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id));
end;
$$;
revoke all on function public.booking_manage_change(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.booking_manage_change(text, timestamptz, text) to service_role;

-- ----------------------------------------------------------------------------
-- public.plans_public: 021421's body plus 'booking_team_pages' after 'booking_page'
-- ----------------------------------------------------------------------------
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

notify pgrst, 'reload schema';
