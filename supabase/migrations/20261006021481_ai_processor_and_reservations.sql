-- =============================================================================
-- RVW-186 / RVW-187: AI waits for its own subprocessor entry; unfinished AI reservations go back to the quota
-- =============================================================================
-- Owner's answers of 11 December 2026:
-- (714) ב: the subprocessors list names Anthropic only as a development tool (021244), while AI-01..AI-05 send the text of
--   a business's records to Anthropic. A NEW entry 'Anthropic (יכולות AI)' joins the list with the DPA's 14 days' notice
--   and the one-time announcement to every business's active owners, through the same internal steps
--   platform_add_subprocessor takes after its platform check (as 021244 and 021286): app.subprocessor_input,
--   app.subprocessor_notice_ok, the insert (app.subprocessors_guard: a future day only), app.subprocessor_announce and one
--   app.platform_log line (action 'subprocessor.add', no actor). DRAFT wording until the lawyer. The location is the
--   existing 'Anthropic' entry's.
--   Until that entry is in force (its day has begun in Israel, not cancelled, not ended) AI is blocked:
--   * public.ai_credit_take refuses with P0001 hint 'ai:not_yet', also in a business that already switched AI on (after
--     the person, writable and switch checks, so an off business still hears 'ai:off');
--   * switching ai_settings.enabled ON (an insert with enabled, or false -> true) is refused with the same hint by the
--     definer trigger ai_settings_processor (outsider guard first: a session that is not an owner/admin of the business
--     is left to RLS, so an outsider still gets 42501); switching off, and saving the tone of an already-on row, pass.
--   The entry is found by its id, kept in app.ai_processor_entry (one row, RLS on, no grants), so a rename through
--   platform_update_subprocessor keeps it. A cancelled or deleted entry (the row cascades) keeps AI blocked: fail closed,
--   until a later migration names a new entry. Read by app.ai_processor_state (definer, no grants) and, for the screens,
--   public.ai_availability() (definer, authenticated: {in_force, opens_on}; public facts of the platform's list only).
-- (715) ב: a reservation that public.ai_credit_take made and nobody finished within app.ai_reservation_minutes() (10)
--   goes back to the quota: outcome 'expired', finished_at now, credits_returned, the finish token's hash cleared, and its
--   credits are taken off ITS OWN month's counter (never below 0). Done by app.ai_usage_expire(org, limit) (definer, no
--   grants) from public.ai_credit_take, for the business, before the quota decision, and by pg_cron
--   'crm-ai-usage-expiry' (:07 and :59 every hour: RVW-152's bound (tests/db/438) leaves no other minute free, so not every
--   5 minutes; app.run_ai_usage_expiry(): businesses with old pending rows, 500 a run,
--   1,000 rows a business, each business in its own exception block). The hourly rate still counts every row (60 an
--   hour), expired ones included. A finish that arrives after the expiry changes nothing: the hash is gone, so
--   public.ai_usage_finish answers {ok:false, reason:'not_found'}, as for any row already finished (unchanged function).
--   The server's own provider call is at most 60 s (providers/anthropic.ts, summary tier; one call, no retry), far
--   below the 10 minutes.
--   Lock order (every path): the log rows (FOR UPDATE; the expiry takes them SKIP LOCKED), then the month rows in
--   ascending month order. public.ai_usage_finish locks its one log row, then its month row (not_sent only);
--   public.ai_credit_take takes the person's rate advisory lock, expires (log rows skip locked, then months ascending),
--   then locks the current month row, then inserts its own new log row. The expiry never waits on a log row, so no cycle.
--   The outcome check is added `not valid` here and validated in the next file (RVW-136).
-- No statement starts with drop; no row is removed. Safe to run twice.

-- ----------------------------------------------------------------------------
-- (714) ב: the new subprocessor entry and its marker
-- ----------------------------------------------------------------------------
create table if not exists app.ai_processor_entry (
  singleton        boolean primary key default true check (singleton),
  subprocessor_id  uuid not null references public.subprocessors (id) on delete cascade,
  created_at       timestamptz not null default now()
);
create index if not exists ai_processor_entry_subprocessor_idx on app.ai_processor_entry (subprocessor_id);
alter table app.ai_processor_entry enable row level security;
revoke all on app.ai_processor_entry from public, anon, authenticated, service_role;

comment on table app.ai_processor_entry is
  'RVW-186 (714) ב: the one subprocessors entry AI waits for (by id, so a rename keeps it); no row = AI blocked';

do $$
declare
  v_from date := (now() at time zone 'Asia/Jerusalem')::date + 14;
  v_location text;
  v jsonb;
  v_id uuid;
  v_sent integer;
begin
  if exists (select 1 from app.ai_processor_entry) then
    return;
  end if;
  select s.id into v_id from public.subprocessors s
   where s.name = 'Anthropic (יכולות AI)' and s.cancelled_at is null
   order by s.created_at limit 1;
  if v_id is null then
    v_location := coalesce((select s.location from public.subprocessors s
                             where s.name = 'Anthropic' and s.cancelled_at is null and s.location is not null
                             order by s.created_at limit 1), 'ארצות הברית');
    v := app.subprocessor_input('Anthropic (יכולות AI)',
                                'יכולות AI: סיכום רשומה, טיוטת הודעה והצעת ערכים לשדות, רק לעסקים שהפעילו AI.',
                                'טקסט הרשומות שהעסק בחר לעבד בפעולת AI.', v_location, null, v_from);
    perform app.subprocessor_notice_ok(v_from);
    insert into public.subprocessors (name, purpose, data_categories, location, website, effective_from, created_at, updated_at)
    values (v->>'name', v->>'purpose', v->>'data_categories', v->>'location', v->>'website', v_from, now(), now())
    returning id into v_id;
    v_sent := app.subprocessor_announce(v_id);
    perform app.log_platform('subprocessor.add', null,
      v || jsonb_build_object('id', v_id, 'effective_from', v_from, 'notices', v_sent, 'by', 'migration RVW-186 (714)'));
  end if;
  insert into app.ai_processor_entry (singleton, subprocessor_id) values (true, v_id)
  on conflict (singleton) do nothing;
end;
$$;

-- {in_force, opens_on}: in force = the marked entry exists, is not cancelled, its day has begun in Israel and it has not
-- ended; opens_on = its day while it is still ahead (null otherwise)
create or replace function app.ai_processor_state() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
             'in_force', s.cancelled_at is null
                         and s.effective_from <= (now() at time zone 'Asia/Jerusalem')::date
                         and (s.ends_on is null or s.ends_on > (now() at time zone 'Asia/Jerusalem')::date),
             'opens_on', case when s.cancelled_at is null and s.effective_from > (now() at time zone 'Asia/Jerusalem')::date
                              then s.effective_from end)
      from app.ai_processor_entry e
      join public.subprocessors s on s.id = e.subprocessor_id),
    jsonb_build_object('in_force', false, 'opens_on', null))
$$;
revoke all on function app.ai_processor_state() from public, anon, authenticated, service_role;

create or replace function app.ai_processor_in_force() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((app.ai_processor_state() ->> 'in_force')::boolean, false)
$$;
revoke all on function app.ai_processor_in_force() from public, anon, authenticated, service_role;

-- the screens' line "יכולות ה-AI ייפתחו ב-<date>": only the platform's own public facts
create or replace function public.ai_availability() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select app.ai_processor_state()
$$;
revoke all on function public.ai_availability() from public, anon;
grant execute on function public.ai_availability() to authenticated;

-- switching AI on waits for the entry (switching off never does)
create or replace function app.ai_settings_processor_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- outsider guard: a session that may not write the row is left to RLS (42501), learning nothing
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.enabled and (tg_op = 'INSERT' or not old.enabled) and not app.ai_processor_in_force() then
    raise exception 'AI opens once its subprocessor entry is in force' using errcode = 'P0001', hint = 'ai:not_yet';
  end if;
  return new;
end;
$$;
revoke all on function app.ai_settings_processor_check() from public, anon, authenticated, service_role;

create or replace trigger ai_settings_processor before insert or update of enabled on public.ai_settings
  for each row execute function app.ai_settings_processor_check();

-- ----------------------------------------------------------------------------
-- (715) ב: unfinished reservations expire
-- ----------------------------------------------------------------------------
-- Review L1: changed only while the stored check does not yet know 'expired', so a re-run of this file after 021482 never
-- turns the validated check back into an unvalidated one.
do $$
begin
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.ai_usage_log'::regclass and c.conname = 'ai_usage_log_outcome_check'
                    and pg_get_constraintdef(c.oid) like '%expired%') then
    alter table public.ai_usage_log drop constraint if exists ai_usage_log_outcome_check;
    alter table public.ai_usage_log add constraint ai_usage_log_outcome_check
      check (outcome in ('pending', 'ok', 'refused', 'provider_error', 'timeout', 'not_sent', 'expired')) not valid;
  end if;
end;
$$;

create index if not exists ai_usage_log_pending_idx on public.ai_usage_log (organization_id, created_at)
  where outcome = 'pending';

create or replace function app.ai_reservation_minutes() returns integer
language sql immutable
set search_path = ''
as $$ select 10 $$;
revoke all on function app.ai_reservation_minutes() from public, anon, authenticated, service_role;

-- expires up to p_limit pending rows of the business older than the reservation window; answers how many
create or replace function app.ai_usage_expire(p_org uuid, p_limit integer default 1000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
  v_months date[];
  v_credits integer[];
  v_i integer;
begin
  with picked as (
    select l.id
      from public.ai_usage_log l
     where l.organization_id = p_org and l.outcome = 'pending'
       and l.created_at < now() - make_interval(mins => app.ai_reservation_minutes())
     order by l.created_at, l.id
     limit greatest(coalesce(p_limit, 0), 0)
       for update skip locked
  ), done as (
    update public.ai_usage_log u
       set outcome = 'expired', finished_at = now(), credits_returned = (u.credits > 0), finish_token_sha256 = null
      from picked p
     where u.id = p.id
    returning u.month, u.credits
  ), by_month as (
    select d.month, sum(d.credits)::integer as credits, count(*)::integer as n from done d group by d.month
  )
  select coalesce(sum(b.n), 0)::integer,
         array_agg(b.month order by b.month) filter (where b.credits > 0),
         array_agg(b.credits order by b.month) filter (where b.credits > 0)
    into v_n, v_months, v_credits
    from by_month b;

  -- each row's credits go back to its own month, in ascending month order
  for v_i in 1 .. coalesce(array_length(v_months, 1), 0) loop
    update app.ai_usage_months
       set credits = greatest(credits - v_credits[v_i], 0)
     where organization_id = p_org and month = v_months[v_i];
  end loop;
  return v_n;
end;
$$;
revoke all on function app.ai_usage_expire(uuid, integer) from public, anon, authenticated, service_role;

-- pg_cron: every business with old pending rows, each in its own block
create or replace function app.run_ai_usage_expiry() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_total integer := 0;
begin
  for v_org in
    select distinct l.organization_id
      from public.ai_usage_log l
     where l.outcome = 'pending' and l.created_at < now() - make_interval(mins => app.ai_reservation_minutes())
     limit 500
  loop
    begin
      v_total := v_total + app.ai_usage_expire(v_org, 1000);
    exception when others then
      raise warning 'ai usage expiry failed for %: %', v_org, sqlstate;
    end;
  end loop;
  return v_total;
end;
$$;
revoke all on function app.run_ai_usage_expiry() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-ai-usage-expiry', '7,59 * * * *', 'select app.run_ai_usage_expiry();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.ai_credit_take: the 021473 body plus the 'ai:not_yet' refusal and the business's expiry before the quota
-- ----------------------------------------------------------------------------
create or replace function public.ai_credit_take(p_org uuid, p_action text, p_input_trimmed boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.membership_role;
  v_credits integer;
  v_quota numeric;
  v_month date;
  v_row app.ai_usage_months%rowtype;
  v_used integer;
  v_id uuid;
  v_title text;
  v_token text;
  v_recent integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  v_role := app.membership_role(p_org);
  if v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business is read-only' using errcode = 'P0001', hint = 'ai:read_only';
  end if;
  if not app.ai_enabled(p_org) then
    raise exception 'AI is switched off in this business' using errcode = 'P0001', hint = 'ai:off';
  end if;
  -- (714) ב: nothing runs before the AI subprocessor entry is in force
  if not app.ai_processor_in_force() then
    raise exception 'AI opens once its subprocessor entry is in force' using errcode = 'P0001', hint = 'ai:not_yet';
  end if;
  v_credits := (app.ai_action_credits() ->> coalesce(p_action, ''))::integer;
  if v_credits is null then
    raise exception 'unknown AI action' using errcode = '22023', hint = 'ai:action';
  end if;

  -- review L2: at most app.ai_rate_per_hour() actions a person an hour in a business (one decision per person); every
  -- row counts, an expired one included
  perform pg_advisory_xact_lock(hashtextextended('ai_rate:' || p_org::text || ':' || auth.uid()::text, 0));
  select count(*) into v_recent from public.ai_usage_log l
   where l.organization_id = p_org and l.user_id = auth.uid() and l.created_at > now() - interval '1 hour';
  if v_recent >= app.ai_rate_per_hour() then
    raise exception 'too many AI actions this hour' using errcode = 'P0001', hint = 'ai:rate';
  end if;

  -- (715) ב: the business's unfinished reservations older than 10 minutes go back to their months first
  perform app.ai_usage_expire(p_org, 200);

  v_quota := app.ai_credit_quota(p_org);
  v_month := app.ai_month(p_org);
  insert into app.ai_usage_months (organization_id, month) values (p_org, v_month)
  on conflict (organization_id, month) do nothing;
  select * into v_row from app.ai_usage_months
   where organization_id = p_org and month = v_month for update;

  if v_quota is not null and v_row.credits + v_credits > v_quota then
    raise exception 'the monthly AI credits are used up' using errcode = 'P0001', hint = 'limit:ai_credits';
  end if;

  update app.ai_usage_months set credits = credits + v_credits
   where organization_id = p_org and month = v_month
  returning credits into v_used;

  -- review H1: a one-time token for the server's finish; only its SHA-256 is kept
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.ai_usage_log (organization_id, user_id, action, credits, month, input_trimmed, finish_token_sha256)
  values (p_org, auth.uid(), p_action, v_credits, v_month, coalesce(p_input_trimmed, false),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
  returning id into v_id;

  -- the owners and admins hear once at 80% and once at 100% of the month's quota
  if v_quota is not null and v_quota > 0 then
    v_title := null;
    if v_used >= v_quota and v_row.warned_100_at is null then
      update app.ai_usage_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
       where organization_id = p_org and month = v_month;
      v_title := 'קרדיטי ה-AI של החודש נגמרו';
    elsif v_used >= ceil(v_quota * 0.8) and v_row.warned_80_at is null then
      update app.ai_usage_months set warned_80_at = now()
       where organization_id = p_org and month = v_month;
      v_title := 'נוצלו 80% מקרדיטי ה-AI של החודש';
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, body)
      select p_org, m.user_id, 'system', v_title,
             'נוצלו ' || v_used || ' מתוך ' || trunc(v_quota)::bigint || ' קרדיטים החודש. כשהם נגמרים, פעולות ה-AI נעצרות עד תחילת החודש הבא או עד הגדלת החבילה.'
        from public.memberships m
       where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'usage_id', v_id,
    'finish_token', v_token,
    'credits', v_credits,
    'credits_left', case when v_quota is null then null else greatest(trunc(v_quota)::bigint - v_used, 0) end);
end;
$$;
revoke all on function public.ai_credit_take(uuid, text, boolean) from public, anon;
grant execute on function public.ai_credit_take(uuid, text, boolean) to authenticated;

notify pgrst, 'reload schema';
