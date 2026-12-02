-- =============================================================================
-- CAL-15 follow-up: a team booking page left with no rep (owner, 2 December 2026, "הצעה 4")
-- =============================================================================
-- "כשדף צוות נשאר בלי נציג, הודעה למי שמנהל את הדף ולבעלים, והדף הציבורי מציג 'אין נציגים זמינים כרגע'".
--
-- * Empty = an active team page none of whose reps (app.booking_page_reps, 021436: the team and the teams below it, active
--   non-viewers, minus managers who opted out, at most 25) has working hours (app.booking_rep_has_hours). That is exactly
--   the team branch of app.booking_page_state that answers not_found, so "empty" never disagrees with what the public page
--   can offer. Reps who opted out, left, became viewers, were suspended, lost their hours (own or the business's), or a
--   team that emptied or moved: all the same rule.
-- * The notice (app.booking_team_page_check): one `system` notice, the page's title only, to the active managers (role
--   manager) who manage the page by app.booking_manages_team_page's rule (is_manager of the team or of a team above it,
--   10 levels; app.booking_team_page_managers, the same walk for a named user) and to the active owners. Once per page each
--   time it becomes empty: app.booking_team_page_empty_marks keeps `empty_since` (set when told, cleared when the page has a
--   rep with hours again); nothing is told while it stays empty, and a page that filled and emptied again is told again.
--   An inactive page is left alone (neither told nor cleared); turning it on needs a rep with hours (021436's trigger), and
--   the first check after that clears its mark. No row is ever deleted: a mark goes with its page by the foreign key.
-- * Where it is detected: DEFERRABLE INITIALLY DEFERRED constraint triggers on every write that can change the answer,
--   judged at commit, so a move between teams (a delete and an insert in one transaction) is judged on the end state and
--   never tells a page that is empty only half way: booking_team_optouts (insert, delete), memberships (role, status,
--   delete), team_members (insert, delete, team or user changed), teams (parent changed), profiles (working_hours),
--   org_calendar_settings (insert, working_hours), booking_pages (insert, is_active). Each rechecks the business's active
--   team pages (at most max_booking_team_pages, 50) in its own exception block: a failed check never fails the write.
-- * The guard: pg_cron 'crm-team-page-empty' (four times an hour, :03 :19 :33 :47, inside RVW-152's per-minute bound;
--   app.sweep_empty_team_pages(2000)) judges every active team page again, so a change through a path no trigger watches
--   (a server write with triggers off, a restore) is told within about 16 minutes. The check is idempotent: the sweep and
--   the triggers can never tell the same emptiness twice (a per-page advisory lock, then the mark).
-- * The public page (public.booking_page_public, 021408's body): where app.booking_page_state answers not_found only because
--   the team page has no rep with hours (every other condition holds: active, public pages open, both plan flags, an active
--   meeting type), the answer is {no_reps: true} and nothing else (no title, business, brand or times), like
--   {unavailable: true}; the page shows "אין נציגים זמינים כרגע". Every other not-found stays P0002. Not counted as a view
--   (like `unavailable`). The link preview (link_preview_public, by booking_page_state) stays not found: the page's answer
--   shows no business either (test 253 counts no_reps as "shows no business"). A personal page is unchanged.
-- No statement deletes and none starts with drop. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The marks
-- ----------------------------------------------------------------------------
create table if not exists app.booking_team_page_empty_marks (
  page_id         uuid primary key references public.booking_pages (id) on delete cascade,
  organization_id uuid not null,
  empty_since     timestamptz,
  checked_at      timestamptz not null default now()
);
comment on table app.booking_team_page_empty_marks is
  'CAL-15 (owner, 2 December 2026): when an active team page was told it has no rep (empty_since); null = has a rep again';
alter table app.booking_team_page_empty_marks enable row level security;
revoke all on app.booking_team_page_empty_marks from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The rule
-- ----------------------------------------------------------------------------
-- An active team page with no rep who has working hours (the team branch of app.booking_page_state)
create or replace function app.booking_team_page_empty(p_page public.booking_pages) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_page.id is not null and p_page.team_id is not null and p_page.is_active
     and not exists (select 1 from app.booking_page_reps(p_page) r(user_id)
                      where app.booking_rep_has_hours(p_page.organization_id, r.user_id))
$$;
revoke all on function app.booking_team_page_empty(public.booking_pages) from public, anon, authenticated, service_role;

-- The public page's "no reps": every other condition of app.booking_page_state holds, only the reps are missing
create or replace function app.booking_team_page_no_reps(p_page public.booking_pages) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_page.id is not null and p_page.team_id is not null and p_page.is_active
     and app.org_public_pages_open(p_page.organization_id)
     and coalesce(app.org_has_feature(p_page.organization_id, 'booking_page'), false)
     and coalesce(app.org_has_feature(p_page.organization_id, 'booking_team_pages'), false)
     and exists (select 1 from public.meeting_types t
                  where t.organization_id = p_page.organization_id and t.id = p_page.meeting_type_id and t.is_active)
     and app.booking_team_page_empty(p_page)
$$;
revoke all on function app.booking_team_page_no_reps(public.booking_pages) from public, anon, authenticated, service_role;

-- Who manages a team page, as named users (app.booking_manages_team_page's rule for auth.uid(), 021436): an active member
-- with role manager who is is_manager of the team or of a team above it (10 levels, app.manages_team's walk)
create or replace function app.booking_team_page_managers(p_org uuid, p_team uuid) returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  with recursive chain as (
    select t.id, t.parent_team_id, 1 as depth
      from public.teams t where t.organization_id = p_org and t.id = p_team
    union all
    select t.id, t.parent_team_id, c.depth + 1
      from public.teams t
      join chain c on t.id = c.parent_team_id
     where t.organization_id = p_org and c.depth < 10
  )
  select distinct tm.user_id
    from chain c
    join public.team_members tm on tm.organization_id = p_org and tm.team_id = c.id and tm.is_manager
    join public.memberships m on m.organization_id = p_org and m.user_id = tm.user_id
   where m.status = 'active' and m.role = 'manager'
$$;
revoke all on function app.booking_team_page_managers(uuid, uuid) from public, anon, authenticated, service_role;

-- Judge one page and tell once per emptiness. Never raises for a page that is gone or a business being deleted.
create or replace function app.booking_team_page_check(p_page_id uuid) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_told boolean := false;
begin
  if p_page_id is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('booking_team_empty:' || p_page_id::text, 0));
  select * into v_page from public.booking_pages b where b.id = p_page_id;
  if v_page.id is null or v_page.team_id is null or not v_page.is_active or not app.org_exists(v_page.organization_id) then
    return false;
  end if;
  if app.booking_team_page_empty(v_page) then
    insert into app.booking_team_page_empty_marks as k (page_id, organization_id, empty_since, checked_at)
    values (v_page.id, v_page.organization_id, now(), now())
    on conflict (page_id) do update set empty_since = now(), checked_at = now()
     where k.empty_since is null;
    v_told := found;
    if v_told then
      insert into public.notifications (organization_id, user_id, type, title, body)
      select v_page.organization_id, u.user_id, 'system', 'דף קביעת תור של צוות נשאר בלי נציגים',
             left('בדף "' || v_page.title || '" אין כרגע נציגים זמינים, ולכן אי אפשר לקבוע בו תור. '
                  || 'כדי שהדף יחזור לעבוד, צריך שבצוות יהיה לפחות נציג אחד פעיל עם שעות עבודה.', 1000)
        from (select g.user_id from app.booking_team_page_managers(v_page.organization_id, v_page.team_id) g(user_id)
              union
              select m.user_id from public.memberships m
               where m.organization_id = v_page.organization_id and m.role = 'owner' and m.status = 'active') u
       where u.user_id is not null;
    end if;
  else
    update app.booking_team_page_empty_marks k
       set empty_since = null, checked_at = now()
     where k.page_id = v_page.id and k.empty_since is not null;
  end if;
  return v_told;
end;
$$;
revoke all on function app.booking_team_page_check(uuid) from public, anon, authenticated, service_role;

-- Every active team page of a business, each in its own block (a failed check is a warning, never the write's failure)
create or replace function app.booking_team_pages_recheck(p_org uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_told integer := 0;
begin
  if p_org is null then
    return 0;
  end if;
  for v_id in select b.id from public.booking_pages b
               where b.organization_id = p_org and b.team_id is not null and b.is_active
               order by b.id loop
    begin
      if app.booking_team_page_check(v_id) then
        v_told := v_told + 1;
      end if;
    exception when others then
      raise warning 'booking_team_page_check failed for page %: %', v_id, sqlstate;
    end;
  end loop;
  return v_told;
end;
$$;
revoke all on function app.booking_team_pages_recheck(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The triggers (deferred: judged on the transaction's end state)
-- ----------------------------------------------------------------------------
-- Tables with organization_id: the business's team pages
create or replace function app.booking_team_pages_watch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if tg_op = 'DELETE' then
    v_org := old.organization_id;
  else
    v_org := new.organization_id;
  end if;
  begin
    perform app.booking_team_pages_recheck(v_org);
  exception when others then
    raise warning 'booking_team_pages_watch failed on %: %', tg_table_name, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.booking_team_pages_watch() from public, anon, authenticated, service_role;

-- A person's own working hours: the team pages of every business they are a member of
create or replace function app.booking_team_pages_watch_profile() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  for v_org in select distinct m.organization_id from public.memberships m
                where m.user_id = new.id
                  and exists (select 1 from public.booking_pages b
                               where b.organization_id = m.organization_id and b.team_id is not null and b.is_active) loop
    begin
      perform app.booking_team_pages_recheck(v_org);
    exception when others then
      raise warning 'booking_team_pages_watch_profile failed: %', sqlstate;
    end;
  end loop;
  return null;
end;
$$;
revoke all on function app.booking_team_pages_watch_profile() from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'booking_team_optouts_zz_empty' and tgrelid = 'public.booking_team_optouts'::regclass) then
    create constraint trigger booking_team_optouts_zz_empty after insert or delete on public.booking_team_optouts
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'memberships_zz_team_page_empty' and tgrelid = 'public.memberships'::regclass) then
    create constraint trigger memberships_zz_team_page_empty after update of role, status or delete on public.memberships
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'team_members_zz_team_page_empty' and tgrelid = 'public.team_members'::regclass) then
    create constraint trigger team_members_zz_team_page_empty after insert or update of team_id, user_id or delete on public.team_members
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'teams_zz_team_page_empty' and tgrelid = 'public.teams'::regclass) then
    create constraint trigger teams_zz_team_page_empty after update of parent_team_id on public.teams
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'org_calendar_settings_zz_team_page_empty' and tgrelid = 'public.org_calendar_settings'::regclass) then
    create constraint trigger org_calendar_settings_zz_team_page_empty after insert or update of working_hours on public.org_calendar_settings
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'booking_pages_zz_team_page_empty' and tgrelid = 'public.booking_pages'::regclass) then
    create constraint trigger booking_pages_zz_team_page_empty after insert or update of is_active, team_id on public.booking_pages
      deferrable initially deferred for each row execute function app.booking_team_pages_watch();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'profiles_zz_team_page_empty' and tgrelid = 'public.profiles'::regclass) then
    create constraint trigger profiles_zz_team_page_empty after update of working_hours on public.profiles
      deferrable initially deferred for each row execute function app.booking_team_pages_watch_profile();
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The guard: every active team page again, every 15 minutes
-- ----------------------------------------------------------------------------
create or replace function app.sweep_empty_team_pages(p_limit integer default 2000) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_told integer := 0;
begin
  for v_id in select b.id from public.booking_pages b
               left join app.booking_team_page_empty_marks k on k.page_id = b.id
               where b.team_id is not null and b.is_active
               order by k.checked_at nulls first, b.id
               limit greatest(coalesce(p_limit, 2000), 0) loop
    begin
      if app.booking_team_page_check(v_id) then
        v_told := v_told + 1;
      end if;
      -- a page judged with a rep and no mark yet gets none; the order above then starts with it again, so a mark records
      -- the turn (empty_since untouched)
      insert into app.booking_team_page_empty_marks as k (page_id, organization_id, empty_since, checked_at)
      select b.id, b.organization_id, null, now() from public.booking_pages b where b.id = v_id
      on conflict (page_id) do update set checked_at = now();
    exception when others then
      raise warning 'sweep_empty_team_pages failed for page %: %', v_id, sqlstate;
    end;
  end loop;
  return v_told;
end;
$$;
revoke all on function app.sweep_empty_team_pages(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-team-page-empty', '3,19,33,47 * * * *', 'select app.sweep_empty_team_pages(2000);');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The public page (021408's body; a team page with no rep answers {no_reps: true})
-- ----------------------------------------------------------------------------
create or replace function public.booking_page_public(p_token text, p_from date default null, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_zone text;
  v_today date;
  v_from date;
  v_result jsonb;
  v_bucket integer;
  v_views integer;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  -- the sender's hash, scoped to this page (CAL-10b review): the same visitor is a different sender on every page
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    -- CAL-15 (owner, 2 December 2026): a team page that is not found only because no rep has working hours says so, and
    -- nothing else (no title, business, brand or times); not counted as a view, like `unavailable`
    if app.booking_team_page_no_reps(v_page) then
      return jsonb_build_object('no_reps', true);
    end if;
    raise exception 'booking page not found' using errcode = 'P0002';
  end if;
  -- read only or suspended, or closed for an hour after too many failed attempts: "not available now"
  if v_state = 'unavailable'
     or exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    return jsonb_build_object('unavailable', true);
  end if;

  -- view limit (FXS-11 style): 60 per sender in 10 minutes, then "try again later" without working out any times.
  -- Views never close a page (owner, 15 October 2026). The view is counted first and the returned count decides, so
  -- the limit is exact under parallel load; the only lock is the bucket's row (one sender, or the rare senders that
  -- share its bucket). A view without a sender hash is not counted.
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.booking_view_counts as vc (page_id, bucket, window_start, views)
    values (v_page.id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_today := (now() at time zone v_zone)::date;
  v_from := least(greatest(coalesce(p_from, v_today), v_today), v_today + v_page.max_days_ahead);

  -- only what the page shows: no ids, no contact details of the rep; the business's contact only inside `notice`, for
  -- the privacy notice under the booking form (LEGAL-2 (4), section 11 of the privacy law)
  select jsonb_build_object(
           'title', v_page.title,
           'intro', v_page.intro,
           'business', o.name,
           'rep', coalesce(nullif(btrim(p.full_name), ''), o.name),
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'time_zone', v_zone,
           'meeting', jsonb_build_object('name', t.name, 'duration_minutes', t.duration_minutes,
                                         'format', coalesce(t.meeting_format, 'in_person'), 'location', t.location),
           'questions', v_page.questions,
           'today', v_today,
           'last_day', v_today + v_page.max_days_ahead,
           'from', v_from,
           'slots', coalesce((select jsonb_agg(s order by s) from app.booking_slots(v_page.id, v_from, 7) s), '[]'::jsonb),
           'notice', app.privacy_notice_contact(o.id),
           -- BRN-02 (546 א): the page's branch, public fields only, while the key holds and the branch is active
           'branch', (select jsonb_build_object('name', b.name, 'address', b.address, 'working_hours', b.working_hours)
                        from public.branches b
                       where b.organization_id = v_page.organization_id and b.id = v_page.branch_id and b.is_active
                         and coalesce(app.org_has_feature(v_page.organization_id, 'branches'), false)))
    into v_result
    from public.organizations o
    join public.meeting_types t on t.organization_id = o.id and t.id = v_page.meeting_type_id
    left join public.profiles p on p.id = v_page.user_id
   where o.id = v_page.organization_id;

  return v_result;
end;
$$;
revoke all on function public.booking_page_public(text, date, text) from public, anon, authenticated;
grant execute on function public.booking_page_public(text, date, text) to service_role;

notify pgrst, 'reload schema';
