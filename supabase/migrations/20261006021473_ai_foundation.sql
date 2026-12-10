-- =============================================================================
-- AI-01 / AI-02: the AI switch, the monthly credit counter and the usage log
-- =============================================================================
-- Owner's answers, 26 November 2026: (520) א, Anthropic Claude behind a provider layer (a listed subprocessor since
-- 021244); (521) א, a monthly credit quota in every paid plan (plan keys ai_credits_per_month +
-- ai_credits_per_user_per_month x the paid seats, app.paid_seat_count; purchases beyond the quota are not built).
-- Lead's interim choices (open owner questions; each is one place to change):
-- * One credit per AI action call, from a CLOSED table of action kinds (app.ai_action_credits = AI_ACTIONS in
--   src/features/ai/actions.ts; every kind 1 for now).
-- * public.ai_settings: one row per business, `enabled` OFF by default (no row = off). Members read it; owners/admins
--   write it through a column grant; switching ON needs a writable business, switching off never does.
-- * Who may use AI: an active member who is not a viewer, by app.membership_role (so no support session, and the
--   business's two-step rule holds), of a writable business.
-- * The quota: app.ai_usage_months, one counter row per business and month (the month in the business's time zone),
--   taken FOR UPDATE before the decision, so the check and the count are one decision under one lock (as AUT-07's
--   app.automation_run_months). Over the quota = refused (P0001, hint limit:ai_credits). One `system` notice to the
--   active owners and admins the first time the month reaches 80% and 100%.
-- * public.ai_usage_log: who, when, which action, how many credits, the model, token counts and an outcome code.
--   NEVER the prompt or the output text (no column can hold them). Owners/admins read the business's rows; a person
--   reads their own. No client writes: only public.ai_credit_take (insert) and public.ai_usage_finish (update).
-- * public.ai_credit_take(org, action) reserves the action's credits BEFORE the provider is called; the server calls
--   public.ai_usage_finish(org, usage, outcome, model, tokens) after it. Outcome `not_sent` (the provider was never
--   reached or refused before answering) gives the credits back to the row's month, once; every other outcome keeps
--   them. A reservation the server never finishes stays `pending` and counted (the safe side).
-- * public.ai_usage_summary(org): owners/admins, the month's quota, use, and use per person (credits and actions).
-- * Owner (691) א: the server sends at most the newest 3,000 words of one action's text; ai_credit_take records only
--   whether it trimmed (`input_trimmed`). Owner (692) ג: the model tier per action (short = Haiku, summary = Sonnet)
--   lives in the app's closed table (AI_ACTIONS); the log keeps the model actually used.
-- * Owner (697) א: log rows are kept 12 months. The removal is in its own small file pasted by hand
--   (_ai_usage_log_purge.sql, app.ai_usage_log_purge_rows); pg_cron 'crm-ai-usage-log-purge' runs
--   app.run_ai_usage_log_purge(), a no-op until that file is pasted. Old month counters stay (one row a month).
-- * Independent review of the first draft: H1, ai_credit_take answers a one-time random `finish_token`; only its
--   SHA-256 is kept (`finish_token_sha256`, no client select grant, cleared when finished) and ai_usage_finish
--   changes nothing without it, so a person cannot finish their own row as `not_sent` while the provider runs and
--   take the credit back. The token reaches only the server code (src/features/ai/run-server.ts). L2, at most 60
--   actions a person an hour in a business (hint ai:rate). L3, ai_settings.updated_by is stamped from auth.uid().
--   L4, the notice prints the quota as a whole number. M2, the app also cuts the text to its newest 40,000
--   characters; `input_trimmed` is true when either cap cut it. M1, `output_cut` marks an answer that stopped at the
--   provider's max_tokens. L1, the credit goes back (`not_sent`) only when surely nothing ran at the provider.
-- Everything runs with the user's own session; no service-key use. Safe to run twice. No drops, no row removal.

-- ----------------------------------------------------------------------------
-- The switch
-- ----------------------------------------------------------------------------
create table if not exists public.ai_settings (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  enabled          boolean not null default false,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id)
);

comment on table public.ai_settings is
  'AI-01: one row per business; AI on or off (off by default, no row = off)';

alter table public.ai_settings enable row level security;
revoke all on public.ai_settings from anon, authenticated;
grant select on public.ai_settings to authenticated;
grant insert (organization_id, enabled) on public.ai_settings to authenticated;
grant update (enabled) on public.ai_settings to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_settings' and policyname = 'ai_settings_select') then
    create policy ai_settings_select on public.ai_settings for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_settings' and policyname = 'ai_settings_insert') then
    create policy ai_settings_insert on public.ai_settings for insert to authenticated
      with check (app.is_admin(organization_id) and (not enabled or app.org_writable(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_settings' and policyname = 'ai_settings_update') then
    create policy ai_settings_update on public.ai_settings for update to authenticated
      using (app.is_admin(organization_id))
      with check (app.is_admin(organization_id) and (not enabled or app.org_writable(organization_id)));
  end if;
end;
$$;

create or replace trigger ai_settings_touch before insert or update on public.ai_settings
  for each row execute function app.touch_row();

-- who last changed the switch: always the writing session, never a value the client sends
create or replace function app.ai_settings_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_by := auth.uid();
  return new;
end;
$$;
revoke all on function app.ai_settings_stamp() from public, anon, authenticated, service_role;

create or replace trigger ai_settings_stamp before insert or update on public.ai_settings
  for each row execute function app.ai_settings_stamp();
create or replace trigger ai_settings_audit after insert or update or delete on public.ai_settings
  for each row execute function app.audit_row();

-- whether the business has AI switched on (no row = off)
create or replace function app.ai_enabled(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.enabled from public.ai_settings s where s.organization_id = p_org), false)
$$;
revoke all on function app.ai_enabled(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The closed list of action kinds and their credits (= AI_ACTIONS in src/features/ai/actions.ts)
-- ----------------------------------------------------------------------------
create or replace function app.ai_action_credits() returns jsonb
language sql immutable
set search_path = ''
as $$
  select '{
    "record_summary": 1,
    "draft_message": 1,
    "extract_fields": 1,
    "voice_note": 1,
    "setup_suggest": 1,
    "import_suggest": 1,
    "next_actions": 1,
    "automation_draft": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The monthly counter and the quota
-- ----------------------------------------------------------------------------
create table if not exists app.ai_usage_months (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  month            date not null,
  credits          integer not null default 0 check (credits >= 0),
  warned_80_at     timestamptz,
  warned_100_at    timestamptz,
  primary key (organization_id, month)
);
alter table app.ai_usage_months enable row level security;
revoke all on app.ai_usage_months from public, anon, authenticated, service_role;

-- review L2: actions a person may start in a business in one hour
create or replace function app.ai_rate_per_hour() returns integer
language sql immutable
set search_path = ''
as $$ select 60 $$;
revoke all on function app.ai_rate_per_hour() from public, anon, authenticated, service_role;

-- the business's current month (its own time zone)
create or replace function app.ai_month(p_org uuid) returns date
language sql stable security definer
set search_path = ''
as $$
  select date_trunc('month', now() at time zone coalesce(
           (select nullif(o.timezone, '') from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date
$$;
revoke all on function app.ai_month(uuid) from public, anon, authenticated, service_role;

-- the month's quota: ai_credits_per_month + ai_credits_per_user_per_month x paid seats; null = no cap (only when the
-- plan or an override holds null for one of the two keys, as app.booking_pages_quota reads a null)
create or replace function app.ai_credit_quota(p_org uuid) returns numeric
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_base numeric := app.org_limit(p_org, 'ai_credits_per_month');
  v_per_user numeric := app.org_limit(p_org, 'ai_credits_per_user_per_month');
begin
  if v_base is null or v_per_user is null then
    return null;
  end if;
  return v_base + v_per_user * coalesce(app.paid_seat_count(p_org), 0);
end;
$$;
revoke all on function app.ai_credit_quota(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The usage log (no prompt or output text, ever)
-- ----------------------------------------------------------------------------
create table if not exists public.ai_usage_log (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid references auth.users (id) on delete set null,
  action           text not null check (action ~ '^[a-z_]{1,40}$'),
  credits          integer not null check (credits between 0 and 1000),
  month            date not null,
  outcome          text not null default 'pending'
                   check (outcome in ('pending', 'ok', 'refused', 'provider_error', 'timeout', 'not_sent')),
  model            text check (model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  input_tokens     integer check (input_tokens between 0 and 100000000),
  output_tokens    integer check (output_tokens between 0 and 100000000),
  credits_returned boolean not null default false,
  -- owner (691) א: the text sent was cut to its newest 3,000 words (a flag only, never the text)
  input_trimmed    boolean not null default false,
  -- review M1: the answer stopped at the provider's max_tokens and the person got a partial text
  output_cut       boolean not null default false,
  -- review H1: only the SHA-256 of the one-time finish token ai_credit_take hands the server; no client grant
  finish_token_sha256 text check (finish_token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (organization_id, id)
);

create index if not exists ai_usage_log_org_month_idx on public.ai_usage_log (organization_id, month, user_id);
create index if not exists ai_usage_log_org_created_idx on public.ai_usage_log (organization_id, created_at desc);
create index if not exists ai_usage_log_org_user_created_idx on public.ai_usage_log (organization_id, user_id, created_at);

comment on table public.ai_usage_log is
  'AI-02: one row per AI action: who, when, which action, credits, model, tokens and outcome; never prompt or output text';

alter table public.ai_usage_log enable row level security;
revoke all on public.ai_usage_log from anon, authenticated;
-- every column but finish_token_sha256 (review H1: the hash is never readable by a client)
grant select (id, organization_id, user_id, action, credits, month, outcome, model, input_tokens, output_tokens,
              credits_returned, input_trimmed, output_cut, created_at, finished_at) on public.ai_usage_log to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_usage_log' and policyname = 'ai_usage_log_select') then
    create policy ai_usage_log_select on public.ai_usage_log for select to authenticated
      using (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id)));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Reserve the credits of one action (the server calls it with the person's own session before the provider)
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
  v_credits := (app.ai_action_credits() ->> coalesce(p_action, ''))::integer;
  if v_credits is null then
    raise exception 'unknown AI action' using errcode = '22023', hint = 'ai:action';
  end if;

  -- review L2: at most app.ai_rate_per_hour() actions a person an hour in a business (one decision per person)
  perform pg_advisory_xact_lock(hashtextextended('ai_rate:' || p_org::text || ':' || auth.uid()::text, 0));
  select count(*) into v_recent from public.ai_usage_log l
   where l.organization_id = p_org and l.user_id = auth.uid() and l.created_at > now() - interval '1 hour';
  if v_recent >= app.ai_rate_per_hour() then
    raise exception 'too many AI actions this hour' using errcode = 'P0001', hint = 'ai:rate';
  end if;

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

-- ----------------------------------------------------------------------------
-- Record the outcome of one reserved action (the same person, once, with the finish token ai_credit_take answered)
-- ----------------------------------------------------------------------------
create or replace function public.ai_usage_finish(
  p_org uuid, p_usage uuid, p_token text, p_outcome text, p_model text default null,
  p_input_tokens integer default null, p_output_tokens integer default null, p_output_cut boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.ai_usage_log%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('ok', 'refused', 'provider_error', 'timeout', 'not_sent') then
    raise exception 'unknown outcome' using errcode = '22023', hint = 'ai:outcome';
  end if;
  if p_model is not null and p_model !~ '^[A-Za-z0-9._:-]{1,64}$' then
    p_model := null;
  end if;
  if p_input_tokens is not null and (p_input_tokens < 0 or p_input_tokens > 100000000) then
    p_input_tokens := null;
  end if;
  if p_output_tokens is not null and (p_output_tokens < 0 or p_output_tokens > 100000000) then
    p_output_tokens := null;
  end if;

  select * into v_row from public.ai_usage_log l
   where l.organization_id = p_org and l.id = p_usage and l.user_id = auth.uid()
   for update;
  -- review H1: without the right token nothing changes (the same answer as a missing row)
  if not found or not app.is_member(p_org) or p_token is null or p_token !~ '^[0-9a-f]{64}$'
     or v_row.finish_token_sha256 is null
     or v_row.finish_token_sha256 <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex') then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.outcome <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'finished');
  end if;

  update public.ai_usage_log
     set outcome = p_outcome, model = p_model, input_tokens = p_input_tokens, output_tokens = p_output_tokens,
         finished_at = now(), credits_returned = (p_outcome = 'not_sent' and credits > 0),
         output_cut = (p_outcome = 'ok' and coalesce(p_output_cut, false)),
         finish_token_sha256 = null
   where id = v_row.id;

  -- the provider was never reached, or refused before answering: the credits go back to the row's own month
  if p_outcome = 'not_sent' and v_row.credits > 0 then
    update app.ai_usage_months
       set credits = greatest(credits - v_row.credits, 0)
     where organization_id = p_org and month = v_row.month;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.ai_usage_finish(uuid, uuid, text, text, text, integer, integer, boolean) from public, anon;
grant execute on function public.ai_usage_finish(uuid, uuid, text, text, text, integer, integer, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The month's use for the settings card (owners/admins)
-- ----------------------------------------------------------------------------
create or replace function public.ai_usage_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_month date;
begin
  if not app.is_admin(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_month := app.ai_month(p_org);
  return jsonb_build_object(
    'allowed', true,
    'enabled', app.ai_enabled(p_org),
    'month', v_month,
    'quota', app.ai_credit_quota(p_org),
    'used', coalesce((select m.credits from app.ai_usage_months m where m.organization_id = p_org and m.month = v_month), 0),
    'by_user', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'credits', x.credits, 'actions', x.actions)
                       order by x.credits desc, x.user_id)
        from (select l.user_id,
                     sum(case when l.credits_returned then 0 else l.credits end)::integer as credits,
                     count(*)::integer as actions
                from public.ai_usage_log l
               where l.organization_id = p_org and l.month = v_month
               group by l.user_id) x), '[]'::jsonb));
end;
$$;
revoke all on function public.ai_usage_summary(uuid) from public, anon;
grant execute on function public.ai_usage_summary(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Owner (697) א: the log is kept 12 months; the delete lives in the hand-pasted _ai_usage_log_purge.sql
-- ----------------------------------------------------------------------------
create or replace function app.ai_usage_log_keep_months() returns integer
language sql immutable
set search_path = ''
as $$ select 12 $$;
revoke all on function app.ai_usage_log_keep_months() from public, anon, authenticated, service_role;

create or replace function app.run_ai_usage_log_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.ai_usage_log_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.ai_usage_log_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ai_usage_log_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-ai-usage-log-purge', '25 2 * * *', 'select app.run_ai_usage_log_purge();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
