-- =============================================================================
-- CAP-13: leads from Google Ads lead forms and TikTok Lead Generation
-- =============================================================================
-- Owner, 23 December 2026, answer (818) א (DECISIONS.md; CLAUDE.md hard rule 5): two new uses of the service key, each under
-- CAP-11's conditions exactly: definer functions granted to service_role only that make the lead through intake_submit's
-- path; the POST refused before the database, without logging the body, when the authentication fails (Google: the body's
-- `google_key` against a per-business secret; TikTok: the webhook signature against the App Secret); a lead id unique per
-- business (`leads.google_lead_id` / `leads.tiktok_lead_id`), a repeated lead taken once; rate limits; tokens stored
-- encrypted (INT-02); a sweep for leads that arrived during a failure; a fake provider until the owner sets keys in Vercel;
-- database tests and an independent review before merge; its own "In use" line per provider once built. Plan key: the
-- existing `meta_leads` (lead's choice, recorded by the lead). The settings screen is renamed "לידים מפלטפורמות פרסום".
--
-- What is here (the routes, the key check, the signature and the TikTok provider are in src/features/google-ads-leads/ and
-- src/features/tiktok-leads/):
-- * Connections are INT-02 rows of the new providers 'google_ads_leads' and 'tiktok_leads' (CAP-11's rules for status and
--   the secret stay those of app.integrations_check and public.integration_secret_set, which are NOT changed here).
--   - google_ads_leads: external_id is a hook id OUR server makes (32 hex, set by app.integrations_ad_leads_check on every
--     insert, whatever the writer sent; unique across businesses). The webhook URL is /api/google-ads/leads/<hook>. The
--     secret is the webhook key, made by our server, encrypted (additional data: business, connection, hook) and stored
--     through integration_secret_set; it is shown once and never read back by a screen.
--   - tiktok_leads: external_id is the TikTok advertiser id (digits, once per business); the secret is the advertiser's
--     access token. CAP-11's ownership rule, copied: an advertiser id is proven only by a successful lead fetch
--     with the connection's own token (verified_at, server only); only a VERIFIED live connection blocks another business
--     (hint integration:advertiser_taken); the first verification ends every other connection naming the advertiser
--     (code page_taken, as Meta's, so app.meta_lead_connection_open treats it the same).
-- * Owner (834) ב: up to 5 live connections a business per provider (hint ad_leads:max; disconnected or ended ones do
--   not count). Each connection owns one intake form of
--   the new kinds 'google_ads' / 'tiktok' (forms.ad_lead_integration_id), made by app.integrations_ad_lead_form and locked
--   by app.forms_ad_lead_lock; routed first by the business's usual distribution (round robin with no team), then as owners
--   or admins set it per connection through public.ad_lead_routing_set (a fixed person, or the distribution with a team,
--   as Meta's meta_lead_forms); the source "Google Ads" / "TikTok" (lead_sources kind google_ads | tiktok,
--   made once per business by app.ad_lead_source, found by kind like app.meta_lead_source). Like meta forms they are not
--   web forms (outside max_forms and the forms lists).
-- * app.ad_lead_arrivals: one row per (business, provider, lead id), ids and codes only, never a person's details. The row
--   is the "taken once" rule.
-- * Google (the body carries the whole lead, so nothing is fetched): the route first asks public.google_lead_key(hook)
--   (a READ: the connection's ids and the key's envelope, decrypted in memory), compares the body's google_key timing-safe,
--   and only then calls public.google_lead_submit(hook, integration, lead), which writes. A failure that may pass
--   (intake rate limit, an intake error) keeps the arrival pending with its code and answers 'retry'; the route answers
--   503 and Google sends the same lead again, which then goes through (the arrival waits; it stores no personal data, so
--   there is nothing to fetch later: the "sweep" for Google is Google's own retry). A test lead (is_test) makes no lead and
--   only marks the connection verified: the key works. An arrival still pending 24 hours after it first came is given up
--   (code 'expired') by app.give_up_google_lead_arrivals (pg_cron `crm-google-leads-giveup`, hourly), with one notice a
--   business and day to its owners and admins: the leads can be downloaded from Google Ads (kept there 30 days).
--   The route answers 503 without reading the database until the owner sets GOOGLE_ADS_LEADS_ENABLED=on (review M1).
--   An unknown hook answers 404 and is never counted. A sender (keyed IP hash, scope google-leads, with the hook) that sent
--   a wrong key 30 times in 10 minutes to ONE connection is refused (429) for that connection only, before the key's
--   envelope is decrypted (public.google_lead_sender; only a bucket number per connection is kept). An arrival given up as
--   'expired' that Google delivers again is taken like a pending one (the lead is in the body).
-- * TikTok (the webhook carries ids; details are fetched with the advertiser's token): public.tiktok_lead_receive,
--   public.tiktok_lead_claim and public.tiktok_lead_finish, Meta's three in shape (claim answers the token's ENVELOPE; given
--   up after 3 days with one notice a business and day for a verified connection; retries 5 min, 15 min, then hourly,
--   app.meta_lead_retry_at). The sweep: pg_cron `crm-tiktok-leads-sweep` runs app.wake_tiktok_lead_sweep(), which wakes
--   POST /api/tiktok/leads/sweep (app.settings tiktok_leads_sweep_url, else derived from push_dispatch_url; secret
--   push_dispatch_secret) only while an arrival is due.
-- * Rate limits: 1,000 new arrivals per connection an hour and 3,000 a minute per provider in total (app.ad_lead_rate_counts),
--   then intake_submit's 500 per form an hour.
-- * Owner (835) ב: "בדיקת חיבור" for a TikTok connection with its stored token, INT-01's pattern: public.tiktok_test_claim
--   and public.tiktok_test_finish (service_role only; app.integration_tests' 5 per connection in 10 minutes; the finish
--   applies the ownership rule as tiktok_lead_finish does). Owner (833) א: a verified connection shows "החיבור עובד"; the
--   INT-03 log line 'verified' comes from the existing app.integrations_events trigger. app.integration_failure_notice now
--   names the connection's own platform.
-- * public.ad_lead_summary(org): the settings screen's counts (owners/admins; an unverified TikTok connection answers only
--   {verified: false}).
-- * Plan key `meta_leads` (lead's choice, owner (818)): a new connection, and a connection going live again, need it, for
--   every writer (hint feature:meta_leads); without it no lead is made (code feature_off).
-- * Finished arrivals are removed after 12 months by the hand-pasted _ad_lead_arrivals_retention.sql through
--   app.run_ad_lead_arrivals_purge() (pg_cron `crm-ad-lead-arrivals-purge`), a no-op until pasted.
-- * The service-role functions are pinned by md5 in tests/db/531-ad-platform-leads-pinned.test.ts.
--
-- Two CHECK constraints are added NOT VALID here and validated in _ad_platform_leads_validate.sql (RVW-136).
-- No statement starts with a destructive keyword and no escaped code points; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The lead's provider ids, unique per business, server only (leads has column grants: no client grant is added)
-- ----------------------------------------------------------------------------
alter table public.leads add column if not exists google_lead_id text;
alter table public.leads add column if not exists tiktok_lead_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.leads'::regclass and conname = 'leads_ad_lead_ids_shape') then
    alter table public.leads add constraint leads_ad_lead_ids_shape
      check (coalesce(char_length(google_lead_id), 0) <= 200 and coalesce(char_length(tiktok_lead_id), 0) <= 100) not valid;
  end if;
end;
$$;
create unique index if not exists leads_google_lead_id_uniq on public.leads (organization_id, google_lead_id)
  where google_lead_id is not null;
create unique index if not exists leads_tiktok_lead_id_uniq on public.leads (organization_id, tiktok_lead_id)
  where tiktok_lead_id is not null;

-- ----------------------------------------------------------------------------
-- The providers on public.integrations
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.integrations'::regclass
                  and conname = 'integrations_provider_check' and pg_get_constraintdef(oid) like '%tiktok_leads%') then
    alter table public.integrations drop constraint if exists integrations_provider_check;
    alter table public.integrations add constraint integrations_provider_check
      check (provider in ('meta_lead_ads', 'whatsapp_cloud', 'meta_ads', 'google_ads', 'google_ads_leads', 'tiktok_leads')) not valid;
  end if;
end;
$$;

-- a Google hook id names one connection across businesses
create unique index if not exists integrations_google_leads_hook_uniq
  on public.integrations (external_id) where provider = 'google_ads_leads';
-- one VERIFIED live connection per TikTok advertiser across businesses
create unique index if not exists integrations_tiktok_advertiser_verified
  on public.integrations (external_id)
  where provider = 'tiktok_leads' and status in ('connected', 'error') and verified_at is not null;
create index if not exists integrations_tiktok_advertiser_idx
  on public.integrations (provider, external_id) where provider = 'tiktok_leads';

-- Whether another VERIFIED live connection holds the TikTok advertiser. Definer: it reads other businesses' rows and answers
-- only true or false. Locks the advertiser id for the rest of the transaction (CAP-11's page lock).
create or replace function app.tiktok_advertiser_taken(p_advertiser text, p_self uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_advertiser is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tiktok_advertiser:' || p_advertiser, 0));
  return exists (select 1 from public.integrations i
                  where i.provider = 'tiktok_leads' and i.external_id = p_advertiser
                    and i.status in ('connected', 'error') and i.verified_at is not null
                    and i.id is distinct from p_self);
end;
$$;
revoke all on function app.tiktok_advertiser_taken(text, uuid) from public, anon, authenticated, service_role;

-- Owner (834) ב: at most 5 connections a business per platform
create or replace function app.ad_lead_connections_max() returns integer
language sql immutable
set search_path = ''
as $$ select 5 $$;
revoke all on function app.ad_lead_connections_max() from public, anon, authenticated, service_role;

-- A connection that counts in the cap: waiting for its key, or live by CAP-11's rule (not disconnected, not an unverified
-- connection ended by page_taken, token_invalid or secret_unreadable)
create or replace function app.ad_lead_connection_live(p_status text, p_verified_at timestamptz, p_error text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_status = 'pending' or app.meta_lead_connection_open(p_status, p_verified_at, p_error)
$$;
revoke all on function app.ad_lead_connection_live(text, timestamptz, text) from public, anon, authenticated, service_role;

-- A Google or TikTok connection: the server-made hook (Google), the advertiser id's shape (TikTok), at most 5 connections
-- per provider and business (an advertiser once per business), the plan key on insert and on going live again, and CAP-11's ownership rule for TikTok. Definer
-- (it counts and reads other businesses' rows); every writer; the outsider guard first (RVW-23).
create or replace function app.integrations_ad_leads_check() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.provider is distinct from 'google_ads_leads' and new.provider is distinct from 'tiktok_leads' then
    return new;
  end if;
  -- a caller the write policy refuses gets RLS's plain 42501, never this business's plan
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if not app.org_has_feature(new.organization_id, 'meta_leads') then
      raise exception 'ad platform leads are not in the plan' using errcode = 'P0001', hint = 'feature:meta_leads';
    end if;
    if new.provider = 'google_ads_leads' then
      -- the hook id is ours, never the writer's: 122 random bits
      new.external_id := replace(gen_random_uuid()::text, '-', '');
    end if;
    if new.provider = 'tiktok_leads' and exists (select 1 from public.integrations i
                where i.organization_id = new.organization_id and i.provider = new.provider
                  and i.external_id = new.external_id and i.id <> new.id) then
      raise exception 'this advertiser is connected already' using errcode = 'P0001', hint = 'ad_leads:same_account';
    end if;
  else
    if new.external_id is distinct from old.external_id then
      raise exception 'a connection keeps its id' using errcode = 'P0001', hint = 'integration:fixed';
    end if;
    if new.status in ('connected', 'error') and old.status not in ('connected', 'error')
       and not app.org_has_feature(new.organization_id, 'meta_leads') then
      raise exception 'ad platform leads are not in the plan' using errcode = 'P0001', hint = 'feature:meta_leads';
    end if;
  end if;
  -- owner (834) ב: up to 5 LIVE connections a business per platform (several ad accounts), each with its own form; a
  -- disconnected or ended connection does not count (delta review L2), and counts again when it goes live
  if app.ad_lead_connection_live(new.status, new.verified_at, new.last_error_code)
     and (tg_op = 'INSERT' or not app.ad_lead_connection_live(old.status, old.verified_at, old.last_error_code)) then
    perform pg_advisory_xact_lock(hashtextextended('ad_lead_connections:' || new.organization_id::text, 0));
    if (select count(*) from public.integrations i
         where i.organization_id = new.organization_id and i.provider = new.provider and i.id <> new.id
           and app.ad_lead_connection_live(i.status, i.verified_at, i.last_error_code))
       >= app.ad_lead_connections_max() then
      raise exception 'too many connections of this platform' using errcode = 'P0001', hint = 'ad_leads:max';
    end if;
  end if;
  if new.provider = 'tiktok_leads' then
    if new.external_id is null or new.external_id !~ '^[0-9]{1,40}$' then
      raise exception 'a TikTok advertiser id is digits' using errcode = 'P0001', hint = 'integration:advertiser_id';
    end if;
    -- going live, being verified, or re-opened (an error code cleared by a new token), while another connection holds the
    -- advertiser VERIFIED (021179 / 021217's rule for Meta pages)
    if new.status in ('connected', 'error')
       and (tg_op = 'INSERT' or new.status is distinct from old.status
            or (new.verified_at is not null and old.verified_at is null)
            or (old.last_error_code is not null and new.last_error_code is null))
       and app.tiktok_advertiser_taken(new.external_id, new.id) then
      raise exception 'this advertiser is connected elsewhere' using errcode = 'P0001', hint = 'integration:advertiser_taken';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.integrations_ad_leads_check() from public, anon, authenticated, service_role;

create or replace trigger integrations_ad_leads_check before insert or update on public.integrations
  for each row execute function app.integrations_ad_leads_check();

-- ----------------------------------------------------------------------------
-- The sources "Google Ads" and "TikTok", made once
-- ----------------------------------------------------------------------------
create or replace function app.ad_lead_source(p_org uuid, p_provider text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_kind text := case p_provider when 'google_ads_leads' then 'google_ads' when 'tiktok_leads' then 'tiktok' end;
  v_name text := case p_provider when 'google_ads_leads' then 'Google Ads' when 'tiktok_leads' then 'TikTok' end;
  v_source uuid;
begin
  if p_org is null or v_kind is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ad_lead_source:' || v_kind || ':' || p_org::text, 0));
  select s.id into v_source from public.lead_sources s
   where s.organization_id = p_org
     and (s.kind = v_kind or btrim(s.name) = v_name)
   order by s.is_active desc, (s.kind = v_kind) desc, s.created_at
   limit 1;
  if v_source is null then
    insert into public.lead_sources (organization_id, name, kind)
    values (p_org, v_name, v_kind)
    returning id into v_source;
  end if;
  return v_source;
end;
$$;
revoke all on function app.ad_lead_source(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Intake forms of kinds 'google_ads' and 'tiktok', one per connection
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_kind_check'
                  and pg_get_constraintdef(oid) like '%''tiktok''%') then
    alter table public.forms drop constraint if exists forms_kind_check;
    alter table public.forms add constraint forms_kind_check
      check (kind in ('form', 'webhook', 'card', 'widget', 'meta', 'page', 'whatsapp', 'email', 'google_ads', 'tiktok')) not valid;
  end if;
end;
$$;

alter table public.forms add column if not exists ad_lead_integration_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_ad_lead_integration_fk') then
    alter table public.forms add constraint forms_ad_lead_integration_fk foreign key (organization_id, ad_lead_integration_id)
      references public.integrations (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_ad_lead_shape') then
    alter table public.forms add constraint forms_ad_lead_shape
      check ((kind in ('google_ads', 'tiktok')) = (ad_lead_integration_id is not null)) not valid;
  end if;
end;
$$;
create unique index if not exists forms_ad_lead_integration_idx on public.forms (organization_id, ad_lead_integration_id)
  where ad_lead_integration_id is not null;

-- app.guard_form: 021515's body plus the ad-leads branch (a Google Ads or TikTok form is made only with its connection)
create or replace function app.guard_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
  v_count bigint;
begin
  if new.kind = 'card' then
    if coalesce(current_setting('app.card_form', true), '') <> 'on' then
      raise exception 'a card form is made with its card' using errcode = 'P0001', hint = 'form:card';
    end if;
    return new;
  end if;
  if new.kind = 'widget' then
    if coalesce(current_setting('app.widget_form', true), '') <> 'on' then
      raise exception 'a widget form is made with its widget' using errcode = 'P0001', hint = 'form:widget';
    end if;
    return new;
  end if;
  -- CAP-11 (021180): a Meta Lead Ads form is made and changed with its meta_lead_forms row
  if new.kind = 'meta' then
    if coalesce(current_setting('app.meta_form', true), '') <> 'on' then
      raise exception 'a Meta form is made with its page settings' using errcode = 'P0001', hint = 'form:meta';
    end if;
    return new;
  end if;
  -- CAP-13: a Google Ads or TikTok form is made and changed with its connection
  if new.kind in ('google_ads', 'tiktok') then
    if coalesce(current_setting('app.ad_lead_form', true), '') <> 'on' then
      raise exception 'an ad platform form is made with its connection' using errcode = 'P0001', hint = 'form:ad_leads';
    end if;
    return new;
  end if;
  -- BIZ-01 (021237): the business page's contact form is made with the page
  if new.kind = 'page' then
    if coalesce(current_setting('app.page_form', true), '') <> 'on' then
      raise exception 'a business page form is made with its page' using errcode = 'P0001', hint = 'form:page';
    end if;
    return new;
  end if;
  -- WA-03 (021490): the WhatsApp intake form is made by the server when a new number writes
  if new.kind = 'whatsapp' then
    if coalesce(current_setting('app.whatsapp_form', true), '') <> 'on' then
      raise exception 'a WhatsApp form is made by the system' using errcode = 'P0001', hint = 'form:whatsapp';
    end if;
    return new;
  end if;
  -- CAP-14 (021515): the email intake form is made by the server (app.email_intake_form)
  if new.kind = 'email' then
    if coalesce(current_setting('app.email_form', true), '') <> 'on' then
      raise exception 'an email intake form is made by the system' using errcode = 'P0001', hint = 'form:email';
    end if;
    return new;
  end if;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.kind = 'webhook' then
    if not app.org_has_feature(new.organization_id, 'webhook_intake') then
      raise exception 'webhooks are not included in this plan' using errcode = 'P0001', hint = 'feature:webhook_intake';
    end if;
    return new;
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_forms');
  if v_limit is not null then
    select count(*) into v_count from public.forms f
      where f.organization_id = new.organization_id and f.kind = 'form' and f.id <> new.id;
    if v_count + 1 > v_limit then
      raise exception 'plan limit reached (max_forms = %)', v_limit using errcode = 'P0001', hint = 'limit:max_forms';
    end if;
  end if;
  return new;
end;
$$;

-- A person never changes or removes a connection's form (it follows its connection; the cascade from it passes)
create or replace function app.ad_lead_integration_exists(p_org uuid, p_integration uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.integrations i where i.organization_id = p_org and i.id = p_integration)
$$;
revoke all on function app.ad_lead_integration_exists(uuid, uuid) from public, anon;
grant execute on function app.ad_lead_integration_exists(uuid, uuid) to authenticated, service_role;

create or replace function app.forms_ad_lead_lock() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and old.kind in ('google_ads', 'tiktok') then
    if tg_op = 'UPDATE' or app.ad_lead_integration_exists(old.organization_id, old.ad_lead_integration_id) then
      raise exception 'an ad platform form changes with its connection' using errcode = 'P0001', hint = 'form:ad_leads';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function app.forms_ad_lead_lock() from public, anon, authenticated;

create or replace trigger forms_ad_lead_lock before update or delete on public.forms
  for each row execute function app.forms_ad_lead_lock();

-- The connection's form, made with it and renamed with it (to the business's usual distribution)
create or replace function app.integrations_ad_lead_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_label text;
begin
  if new.provider is distinct from 'google_ads_leads' and new.provider is distinct from 'tiktok_leads' then
    return null;
  end if;
  v_kind := case new.provider when 'google_ads_leads' then 'google_ads' else 'tiktok' end;
  v_label := case new.provider when 'google_ads_leads' then 'Google Ads' else 'TikTok' end;
  perform set_config('app.ad_lead_form', 'on', true);
  if tg_op = 'INSERT' then
    insert into public.forms (organization_id, kind, name, title, assign_mode, source_id, is_active, ad_lead_integration_id)
    values (new.organization_id, v_kind, left(v_label || ': ' || new.name, 120), v_label,
            'round_robin', app.ad_lead_source(new.organization_id, new.provider), true, new.id)
    on conflict do nothing;
  elsif new.name is distinct from old.name then
    update public.forms f set name = left(v_label || ': ' || new.name, 120)
     where f.organization_id = new.organization_id and f.ad_lead_integration_id = new.id;
  end if;
  perform set_config('app.ad_lead_form', '', true);
  return null;
end;
$$;
revoke all on function app.integrations_ad_lead_form() from public, anon, authenticated;

create or replace trigger integrations_ad_lead_form after insert or update of name on public.integrations
  for each row execute function app.integrations_ad_lead_form();

-- ----------------------------------------------------------------------------
-- Arrivals: one per (business, provider, lead id), ids and codes only
-- ----------------------------------------------------------------------------
create table if not exists app.ad_lead_arrivals (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null,
  integration_id   uuid not null,
  provider         text not null check (provider in ('google_ads_leads', 'tiktok_leads')),
  provider_lead_id text not null check (provider_lead_id ~ '^[A-Za-z0-9_.-]{1,200}$'),
  status           text not null default 'pending' check (status in ('pending', 'done', 'refused', 'given_up')),
  attempts         integer not null default 0,
  next_try_at      timestamptz not null default now(),
  lease            uuid,
  lease_until      timestamptz,
  last_error_code  text check (last_error_code ~ '^[a-z_]{1,40}$'),
  outcome          text check (outcome in ('accepted', 'duplicate')),
  lead_id          uuid,
  received_at      timestamptz not null default now(),
  done_at          timestamptz,
  unique (organization_id, provider, provider_lead_id),
  constraint ad_lead_arrivals_integration_fk foreign key (organization_id, integration_id)
    references public.integrations (organization_id, id) on delete cascade,
  constraint ad_lead_arrivals_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete set null (lead_id)
);
create index if not exists ad_lead_arrivals_due_idx on app.ad_lead_arrivals (provider, next_try_at) where status = 'pending';
create index if not exists ad_lead_arrivals_integration_idx on app.ad_lead_arrivals (organization_id, integration_id);
create index if not exists ad_lead_arrivals_lead_idx on app.ad_lead_arrivals (organization_id, lead_id) where lead_id is not null;
create index if not exists ad_lead_arrivals_done_idx on app.ad_lead_arrivals (done_at) where status <> 'pending';
alter table app.ad_lead_arrivals enable row level security;
revoke all on app.ad_lead_arrivals from public, anon, authenticated, service_role;

-- Counters of new arrivals: per connection an hour, per provider a minute
create table if not exists app.ad_lead_rate_counts (
  bucket       text primary key check (bucket ~ '^(conn:[0-9a-f-]{36}|total:(google_ads_leads|tiktok_leads))$'),
  window_start timestamptz not null,
  used         integer not null
);
alter table app.ad_lead_rate_counts enable row level security;
revoke all on app.ad_lead_rate_counts from public, anon, authenticated, service_role;

-- One "not taken" notice per business, provider and day
create table if not exists app.ad_lead_notice_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  provider        text not null check (provider in ('google_ads_leads', 'tiktok_leads')),
  day             date not null,
  primary key (organization_id, provider, day)
);
alter table app.ad_lead_notice_days enable row level security;
revoke all on app.ad_lead_notice_days from public, anon, authenticated, service_role;

-- The room a bucket still has in its window (the window starts again when it passed). Definer, no grants.
create or replace function app.ad_lead_rate_room(p_bucket text, p_window interval, p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_used integer;
begin
  insert into app.ad_lead_rate_counts as c (bucket, window_start, used)
  values (p_bucket, now(), 0)
  on conflict (bucket) do update
    set window_start = case when c.window_start > now() - p_window then c.window_start else now() end,
        used = case when c.window_start > now() - p_window then c.used else 0 end
  returning c.used into v_used;
  return greatest(p_limit - v_used, 0);
end;
$$;
revoke all on function app.ad_lead_rate_room(text, interval, integer) from public, anon, authenticated, service_role;

-- Counts new arrivals in a bucket (after app.ad_lead_rate_room made its row). Definer, no grants.
create or replace function app.ad_lead_rate_add(p_bucket text, p_n integer) returns void
language sql volatile security definer
set search_path = ''
as $$
  update app.ad_lead_rate_counts c set used = c.used + greatest(coalesce(p_n, 0), 0) where c.bucket = p_bucket
$$;
revoke all on function app.ad_lead_rate_add(text, integer) from public, anon, authenticated, service_role;

-- 1,000 new arrivals per connection an hour; 3,000 a minute per provider in total
create or replace function app.ad_lead_receive_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 1000 $$;
revoke all on function app.ad_lead_receive_limit() from public, anon, authenticated, service_role;

create or replace function app.ad_lead_total_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 3000 $$;
revoke all on function app.ad_lead_total_limit() from public, anon, authenticated, service_role;

-- The connection's form (made again if it is gone), its source in step with the business's entry. Answers the form's
-- token, or null when the form is switched off. Definer, no grants.
create or replace function app.ad_lead_form_token(p_org uuid, p_integration uuid, p_provider text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_form public.forms;
  v_source uuid;
  v_name text;
begin
  select * into v_form from public.forms f where f.organization_id = p_org and f.ad_lead_integration_id = p_integration;
  if not found then
    select i.name into v_name from public.integrations i where i.organization_id = p_org and i.id = p_integration;
    perform set_config('app.ad_lead_form', 'on', true);
    insert into public.forms (organization_id, kind, name, title, assign_mode, source_id, is_active, ad_lead_integration_id)
    values (p_org, case p_provider when 'google_ads_leads' then 'google_ads' else 'tiktok' end,
            left(case p_provider when 'google_ads_leads' then 'Google Ads' else 'TikTok' end || ': ' || coalesce(v_name, ''), 120),
            case p_provider when 'google_ads_leads' then 'Google Ads' else 'TikTok' end,
            'round_robin', app.ad_lead_source(p_org, p_provider), true, p_integration)
    on conflict do nothing;
    perform set_config('app.ad_lead_form', '', true);
    select * into v_form from public.forms f where f.organization_id = p_org and f.ad_lead_integration_id = p_integration;
  end if;
  if not v_form.is_active then
    return null;
  end if;
  v_source := app.ad_lead_source(p_org, p_provider);
  if v_form.source_id is distinct from v_source then
    perform set_config('app.ad_lead_form', 'on', true);
    update public.forms f set source_id = v_source where f.organization_id = p_org and f.id = v_form.id;
    perform set_config('app.ad_lead_form', '', true);
  end if;
  return v_form.token;
end;
$$;
revoke all on function app.ad_lead_form_token(uuid, uuid, text) from public, anon, authenticated, service_role;

-- The lead through intake_submit, the provider id stamped once, the arrival ended. Answers accepted | duplicate | refused |
-- retry. Definer, no grants; called only by google_lead_submit and tiktok_lead_finish while they hold the arrival row.
create or replace function app.ad_lead_make(p_arrival uuid, p_payload jsonb) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_arr app.ad_lead_arrivals;
  v_token text;
  v_kind text;
  v_result jsonb;
  v_state text;
  v_hint text;
  v_lead uuid;
begin
  select * into v_arr from app.ad_lead_arrivals a where a.id = p_arrival;
  if not found then
    return 'refused';
  end if;
  v_kind := case v_arr.provider when 'google_ads_leads' then 'google_ads' else 'tiktok' end;
  v_token := app.ad_lead_form_token(v_arr.organization_id, v_arr.integration_id, v_arr.provider);
  if v_token is null then
    update app.ad_lead_arrivals a set status = 'refused', last_error_code = 'form_off', done_at = now(), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'refused';
  end if;
  begin
    v_result := public.intake_submit(v_token, v_kind, p_payload, null, v_arr.provider, false);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'rate_limited' or v_state not in ('22023', 'P0002', 'P0001') then
      update app.ad_lead_arrivals a
         set last_error_code = case when v_hint = 'rate_limited' then 'rate_limited' else 'intake_error' end,
             next_try_at = app.meta_lead_retry_at(v_arr.attempts), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'retry';
    end if;
    -- bad data (no name, phone or email; an invalid email), a business that takes no leads
    update app.ad_lead_arrivals a
       set status = 'refused', last_error_code = case when v_state = '22023' then 'invalid' else 'not_taken' end,
           done_at = now(), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'refused';
  end;
  v_lead := case when v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then (v_result ->> 'lead_id')::uuid end;
  if v_lead is not null then
    if v_arr.provider = 'google_ads_leads' then
      update public.leads l set google_lead_id = v_arr.provider_lead_id
       where l.organization_id = v_arr.organization_id and l.id = v_lead and l.google_lead_id is null
         and not exists (select 1 from public.leads o
                          where o.organization_id = v_arr.organization_id and o.google_lead_id = v_arr.provider_lead_id);
    else
      update public.leads l set tiktok_lead_id = v_arr.provider_lead_id
       where l.organization_id = v_arr.organization_id and l.id = v_lead and l.tiktok_lead_id is null
         and not exists (select 1 from public.leads o
                          where o.organization_id = v_arr.organization_id and o.tiktok_lead_id = v_arr.provider_lead_id);
    end if;
  end if;
  update app.ad_lead_arrivals a
     set status = 'done', outcome = case when v_result ->> 'status' = 'duplicate' then 'duplicate' else 'accepted' end,
         lead_id = v_lead, done_at = now(), last_error_code = null, lease = null, lease_until = null
   where a.id = v_arr.id;
  return case when v_result ->> 'status' = 'duplicate' then 'duplicate' else 'accepted' end;
end;
$$;
revoke all on function app.ad_lead_make(uuid, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Google Ads: the key's envelope for one hook (service_role only; a READ, before anything is written)
-- ----------------------------------------------------------------------------
create or replace function public.google_lead_key(p_hook text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  if p_hook is null or p_hook !~ '^[0-9a-f]{32}$' then
    return null;
  end if;
  select jsonb_build_object('organization_id', i.organization_id, 'integration_id', i.id, 'ciphertext', s.ciphertext)
    into v_out
    from public.integrations i
    join app.integration_secrets s on s.integration_id = i.id and s.organization_id = i.organization_id
   where i.provider = 'google_ads_leads' and i.external_id = p_hook and i.status = 'connected';
  return v_out;
end;
$$;
revoke all on function public.google_lead_key(text) from public, anon, authenticated;
grant execute on function public.google_lead_key(text) to service_role;

-- ----------------------------------------------------------------------------
-- Google Ads: one lead, after the route checked the key (service_role only)
-- ----------------------------------------------------------------------------
-- p_lead: {lead_id, is_test, full_name, phone, email, company_name, message, campaign_id, adgroup_id, creative_id, gclid}.
-- Answers accepted | duplicate | refused | retry | rate_limited | unknown | test.
create or replace function public.google_lead_submit(p_hook text, p_integration uuid, p_lead jsonb) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
  v_lead_id text;
  v_arr app.ad_lead_arrivals;
  v_id uuid;
  v_payload jsonb;
  v_text text;
begin
  if p_hook is null or p_hook !~ '^[0-9a-f]{32}$' or jsonb_typeof(p_lead) is distinct from 'object' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;
  select * into v_int from public.integrations i
   where i.provider = 'google_ads_leads' and i.external_id = p_hook and i.id = p_integration and i.status = 'connected'
     and exists (select 1 from app.integration_secrets s where s.integration_id = i.id);
  if not found then
    return 'unknown';
  end if;

  -- a test lead (Google's "send test data") makes nothing: it proves the key, so the connection is verified
  if p_lead -> 'is_test' = 'true'::jsonb then
    update public.integrations i set verified_at = coalesce(i.verified_at, now())
     where i.organization_id = v_int.organization_id and i.id = v_int.id and i.verified_at is null;
    return 'test';
  end if;

  v_lead_id := case when jsonb_typeof(p_lead -> 'lead_id') = 'string' then p_lead ->> 'lead_id' end;
  if v_lead_id is null or v_lead_id !~ '^[A-Za-z0-9_.-]{1,200}$' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;

  -- taken once: an arrival that ended answers as it ended; a pending one (a failure before) goes on
  select * into v_arr from app.ad_lead_arrivals a
   where a.organization_id = v_int.organization_id and a.provider = 'google_ads_leads' and a.provider_lead_id = v_lead_id
   for update;
  if found then
    if v_arr.status = 'done' then
      return 'duplicate';
    elsif v_arr.status = 'given_up' and v_arr.last_error_code = 'expired' then
      -- delta review L1: given up after 24 hours, then delivered again by Google: the lead is in the body, so it is
      -- taken like a pending one
      update app.ad_lead_arrivals a set status = 'pending', done_at = null, attempts = a.attempts + 1 where a.id = v_arr.id;
    elsif v_arr.status <> 'pending' then
      return 'refused';
    else
      update app.ad_lead_arrivals a set attempts = a.attempts + 1 where a.id = v_arr.id;
    end if;
    v_id := v_arr.id;
  else
    -- a new lead counts in the connection's hour and the provider's minute
    if app.ad_lead_rate_room('conn:' || v_int.id::text, interval '1 hour', app.ad_lead_receive_limit()) = 0 then
      return 'rate_limited';
    end if;
    if app.ad_lead_rate_room('total:google_ads_leads', interval '1 minute', app.ad_lead_total_limit()) = 0 then
      return 'rate_limited';
    end if;
    insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id, attempts)
    values (v_int.organization_id, v_int.id, 'google_ads_leads', v_lead_id, 1)
    on conflict (organization_id, provider, provider_lead_id) do nothing
    returning id into v_id;
    if v_id is null then
      -- another request took it at the same moment
      return 'duplicate';
    end if;
    perform app.ad_lead_rate_add('conn:' || v_int.id::text, 1);
    perform app.ad_lead_rate_add('total:google_ads_leads', 1);
  end if;

  if not app.org_has_feature(v_int.organization_id, 'meta_leads') then
    update app.ad_lead_arrivals a set status = 'refused', last_error_code = 'feature_off', done_at = now() where a.id = v_id;
    return 'refused';
  end if;

  -- the first real lead also proves the key
  update public.integrations i set verified_at = now()
   where i.organization_id = v_int.organization_id and i.id = v_int.id and i.verified_at is null;

  v_text := app.meta_lead_text(p_lead -> 'message', 5000);
  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'full_name', app.meta_lead_text(p_lead -> 'full_name', 200),
    'phone', app.meta_lead_text(p_lead -> 'phone', 40),
    'email', app.meta_lead_text(p_lead -> 'email', 254),
    'company_name', app.meta_lead_text(p_lead -> 'company_name', 200),
    'message', v_text,
    'attribution', jsonb_strip_nulls(jsonb_build_object(
      'utm_source', 'google', 'utm_medium', 'lead_form',
      'utm_campaign', app.meta_lead_text(p_lead -> 'campaign_id', 200),
      'utm_term', app.meta_lead_text(p_lead -> 'adgroup_id', 200),
      'utm_content', app.meta_lead_text(p_lead -> 'creative_id', 200),
      'gclid', app.meta_lead_text(p_lead -> 'gclid', 500)))));
  return app.ad_lead_make(v_id, v_payload);
end;
$$;
revoke all on function public.google_lead_submit(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.google_lead_submit(text, uuid, jsonb) to service_role;
alter function public.google_lead_submit(text, uuid, jsonb) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- Google Ads: wrong keys per connection and sender (review L1; delta review M1). Google posts for every business from the
-- same servers, so a count shared across hooks would let misses on one hook refuse another business's real leads. Here an
-- unknown hook is never counted (it answers 404 without any envelope read); only a WRONG KEY on a known hook counts, in a
-- bucket of THAT connection and the sender (keyed IP hash, scope google-leads, the hook a part of it; one of 4,096 bucket
-- numbers per connection kept, never the hash). 30 wrong keys in 10 minutes refuse (429) only that connection's posts from
-- that bucket, before the key's envelope is decrypted. p_miss false = only ask; true = count one wrong key. Answers true
-- while the sender may go on. No hash = never refused, never counted.
-- ----------------------------------------------------------------------------
create table if not exists app.google_lead_sender_counts (
  organization_id uuid not null,
  integration_id  uuid not null,
  bucket          smallint not null check (bucket between 0 and 4095),
  window_start    timestamptz not null,
  misses          integer not null default 0 check (misses >= 0),
  primary key (integration_id, bucket),
  constraint google_lead_sender_counts_integration_fk foreign key (organization_id, integration_id)
    references public.integrations (organization_id, id) on delete cascade
);
create index if not exists google_lead_sender_counts_org_idx on app.google_lead_sender_counts (organization_id, integration_id);
alter table app.google_lead_sender_counts enable row level security;
revoke all on app.google_lead_sender_counts from public, anon, authenticated, service_role;

create or replace function app.google_lead_sender_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 30 $$;
revoke all on function app.google_lead_sender_limit() from public, anon, authenticated, service_role;

create or replace function public.google_lead_sender(p_integration uuid, p_ip_hash text, p_miss boolean default false) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_bucket smallint;
  v_window timestamptz := now() - interval '10 minutes';
  v_misses integer;
begin
  if p_integration is null or p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    return true;
  end if;
  select i.organization_id into v_org from public.integrations i
   where i.id = p_integration and i.provider = 'google_ads_leads';
  if v_org is null then
    return true;
  end if;
  v_bucket := (('x' || left(p_ip_hash, 4))::bit(16)::integer % 4096)::smallint;
  if not coalesce(p_miss, false) then
    select case when c.window_start > v_window then c.misses else 0 end into v_misses
      from app.google_lead_sender_counts c where c.integration_id = p_integration and c.bucket = v_bucket;
    return coalesce(v_misses, 0) < app.google_lead_sender_limit();
  end if;
  insert into app.google_lead_sender_counts (organization_id, integration_id, bucket, window_start, misses)
  values (v_org, p_integration, v_bucket, now(), 0)
  on conflict (integration_id, bucket) do nothing;
  select case when c.window_start > v_window then c.misses else 0 end into v_misses
    from app.google_lead_sender_counts c where c.integration_id = p_integration and c.bucket = v_bucket for update;
  update app.google_lead_sender_counts c
     set misses = v_misses + 1,
         window_start = case when c.window_start > v_window then c.window_start else now() end
   where c.integration_id = p_integration and c.bucket = v_bucket;
  return v_misses + 1 < app.google_lead_sender_limit();
end;
$$;
revoke all on function public.google_lead_sender(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.google_lead_sender(uuid, text, boolean) to service_role;

-- ----------------------------------------------------------------------------
-- Google Ads: arrivals that waited 24 hours (Google stopped sending them again) are given up (review M2), code 'expired';
-- the active owners and admins get ONE notice a business and day with the count (counts only; the leads stay in Google
-- Ads for 30 days). The words are "פניות" (inquiries), never the business's record word, as the TikTok and Meta notices
-- (tests/unit/notification-text.test.ts redraws only listed patterns). Run hourly by pg_cron `crm-google-leads-giveup`. Never deletes. Definer, no grants.
-- ----------------------------------------------------------------------------
create or replace function app.give_up_google_lead_arrivals(p_limit integer default 5000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_int uuid;
  v_n integer;
  v_total integer := 0;
begin
  for v_org, v_int, v_n in
    with gone as (
      update app.ad_lead_arrivals a
         set status = 'given_up', last_error_code = 'expired', done_at = now(), lease = null, lease_until = null
       where a.id in (select o.id from app.ad_lead_arrivals o
                       where o.provider = 'google_ads_leads' and o.status = 'pending'
                         and o.received_at < now() - interval '24 hours'
                       order by o.received_at
                       limit greatest(1, least(coalesce(p_limit, 5000), 50000))
                       for update skip locked)
      returning a.organization_id, a.integration_id
    )
    select g.organization_id, min(g.integration_id::text)::uuid, count(*)::integer from gone g group by g.organization_id
  loop
    v_total := v_total + v_n;
    insert into app.ad_lead_notice_days (organization_id, provider, day)
    values (v_org, 'google_ads_leads',
            (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = v_org), 'Asia/Jerusalem'))::date)
    on conflict do nothing;
    if found then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_org, m.user_id, 'system', 'פניות מ-Google Ads לא נקלטו',
             case when v_n = 1 then 'פנייה אחת מ-Google Ads לא נקלטה; אפשר להוריד אותה מ-Google Ads (נשמרות שם 30 יום).'
                  else v_n::text || ' פניות מ-Google Ads לא נקלטו; אפשר להוריד אותן מ-Google Ads (נשמרות שם 30 יום).' end,
             'integration', v_int
        from public.memberships m
       where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end loop;
  return v_total;
end;
$$;
revoke all on function app.give_up_google_lead_arrivals(integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- TikTok: the webhook's lead ids for an advertiser (service_role only)
-- ----------------------------------------------------------------------------
create or replace function public.tiktok_lead_receive(p_advertiser text, p_leads jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
  v_item jsonb;
  v_lead text;
  v_count integer;
  v_total integer := 0;
  v_room integer;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_limited boolean := false;
  v_found boolean := false;
  v_verified boolean;
begin
  if p_advertiser is null or p_advertiser !~ '^[0-9]{1,40}$' or jsonb_typeof(p_leads) is distinct from 'array'
     or jsonb_array_length(p_leads) > 100 then
    raise exception 'invalid webhook' using errcode = '22023';
  end if;
  -- once a connection of the advertiser is verified, only it takes the leads; until then every open one does
  v_verified := exists (select 1 from public.integrations i
                         where i.provider = 'tiktok_leads' and i.external_id = p_advertiser
                           and i.status in ('connected', 'error') and i.verified_at is not null);
  for v_int in
    select * from public.integrations i
     where i.provider = 'tiktok_leads' and i.external_id = p_advertiser
       and app.meta_lead_connection_open(i.status, i.verified_at, i.last_error_code)
       and (not v_verified or i.verified_at is not null)
     order by (i.verified_at is null), i.created_at, i.id
  loop
    v_found := true;
    v_room := least(app.ad_lead_rate_room('conn:' || v_int.id::text, interval '1 hour', app.ad_lead_receive_limit()),
                    app.ad_lead_rate_room('total:tiktok_leads', interval '1 minute', app.ad_lead_total_limit()));
    v_count := 0;
    for v_item in select e.value from jsonb_array_elements(p_leads) e loop
      v_lead := case when jsonb_typeof(v_item -> 'id') = 'string' then v_item ->> 'id' end;
      continue when v_lead is null or v_lead !~ '^[0-9]{1,40}$';
      if v_count >= v_room then
        v_limited := true;
        exit;
      end if;
      v_id := null;
      insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id)
      values (v_int.organization_id, v_int.id, 'tiktok_leads', v_lead)
      on conflict (organization_id, provider, provider_lead_id) do nothing
      returning id into v_id;
      if v_id is not null then
        v_count := v_count + 1;
        v_ids := v_ids || v_id;
      end if;
    end loop;
    perform app.ad_lead_rate_add('conn:' || v_int.id::text, v_count);
    perform app.ad_lead_rate_add('total:tiktok_leads', v_count);
    v_total := v_total + v_count;
  end loop;
  if not v_found then
    return jsonb_build_object('status', 'unknown_advertiser');
  end if;
  return jsonb_build_object('status', case when v_limited then 'rate_limited' else 'ok' end,
                            'new', v_total, 'arrivals', to_jsonb(v_ids));
end;
$$;
revoke all on function public.tiktok_lead_receive(text, jsonb) from public, anon, authenticated;
grant execute on function public.tiktok_lead_receive(text, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- TikTok: due arrivals, leased, with the token's envelope (service_role only)
-- ----------------------------------------------------------------------------
create or replace function public.tiktok_lead_claim(p_limit integer default 20, p_ids uuid[] default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 100));
  v_org uuid;
  v_int uuid;
  v_out jsonb;
begin
  -- give up on what waited three days; owners and admins are told once a day, only about a VERIFIED connection
  for v_org, v_int in
    with gone as (
      update app.ad_lead_arrivals a
         set status = 'given_up', done_at = now(), lease = null, lease_until = null
       where a.provider = 'tiktok_leads' and a.status = 'pending' and a.received_at < now() - interval '3 days'
         and (a.lease_until is null or a.lease_until < now())
      returning a.organization_id, a.integration_id
    )
    select g.organization_id, min(g.integration_id::text)::uuid
      from gone g
      join public.integrations i on i.organization_id = g.organization_id and i.id = g.integration_id
     where i.verified_at is not null
     group by g.organization_id
  loop
    insert into app.ad_lead_notice_days (organization_id, provider, day)
    values (v_org, 'tiktok_leads',
            (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = v_org), 'Asia/Jerusalem'))::date)
    on conflict do nothing;
    if found then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_org, m.user_id, 'system', 'פניות מ-TikTok לא נקלטו',
             'ניסינו במשך שלושה ימים ולא הצלחנו למשוך אותן. כדאי לבדוק את החיבור בהגדרות.', 'integration', v_int
        from public.memberships m
       where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end loop;

  -- without the plan key no lead is made
  update app.ad_lead_arrivals a
     set status = 'refused', last_error_code = 'feature_off', done_at = now(), lease = null, lease_until = null
   where a.provider = 'tiktok_leads' and a.status = 'pending' and a.next_try_at <= now()
     and (a.lease_until is null or a.lease_until < now())
     and (p_ids is null or a.id = any (p_ids))
     and not app.org_has_feature(a.organization_id, 'meta_leads');

  with candidates as (
    select a.id, row_number() over (partition by a.organization_id order by a.next_try_at, a.id) as turn, a.next_try_at
      from app.ad_lead_arrivals a
      join public.integrations i on i.organization_id = a.organization_id and i.id = a.integration_id
      join app.integration_secrets s on s.integration_id = i.id
     where a.provider = 'tiktok_leads' and a.status = 'pending' and a.next_try_at <= now()
       and (a.lease_until is null or a.lease_until < now())
       and app.meta_lead_connection_open(i.status, i.verified_at, i.last_error_code)
       and (i.verified_at is not null
            or not exists (select 1 from public.integrations o
                            where o.provider = 'tiktok_leads' and o.external_id = i.external_id and o.id <> i.id
                              and o.status in ('connected', 'error') and o.verified_at is not null))
       and (p_ids is null or a.id = any (p_ids))
  ),
  picked as (
    select a.id from app.ad_lead_arrivals a
     where a.id in (select c.id from candidates c where c.turn <= 20 order by c.turn, c.next_try_at limit v_limit)
       and a.status = 'pending'
     for update of a skip locked
  ),
  leased as (
    update app.ad_lead_arrivals a
       set lease = gen_random_uuid(), lease_until = now() + interval '2 minutes', attempts = a.attempts + 1
      from picked p
     where a.id = p.id
    returning a.id, a.lease, a.provider_lead_id, a.organization_id, a.integration_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'arrival', l.id, 'lease', l.lease, 'tiktok_lead_id', l.provider_lead_id,
           'organization_id', l.organization_id, 'integration_id', l.integration_id, 'advertiser_id', i.external_id,
           'ciphertext', s.ciphertext)), '[]'::jsonb)
    into v_out
    from leased l
    join public.integrations i on i.organization_id = l.organization_id and i.id = l.integration_id
    join app.integration_secrets s on s.integration_id = l.integration_id;
  return v_out;
end;
$$;
revoke all on function public.tiktok_lead_claim(integer, uuid[]) from public, anon, authenticated;
grant execute on function public.tiktok_lead_claim(integer, uuid[]) to service_role;

-- A TikTok connection the advertiser is not theirs: 'error' with the code, every pending arrival of it ended. Rows another
-- transaction holds are skipped (Meta's app.meta_lead_end_connection). Definer, no grants.
create or replace function app.tiktok_lead_end_connection(p_org uuid, p_integration uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update public.integrations i set status = 'error', last_error_code = p_code, last_error_at = now()
   where i.id in (select o.id from public.integrations o
                   where o.organization_id = p_org and o.id = p_integration and o.status in ('connected', 'error')
                   for update skip locked);
  update app.ad_lead_arrivals a
     set status = 'refused', last_error_code = p_code, done_at = now(), lease = null, lease_until = null
   where a.id in (select o.id from app.ad_lead_arrivals o
                   where o.organization_id = p_org and o.integration_id = p_integration and o.status = 'pending'
                   for update skip locked);
end;
$$;
revoke all on function app.tiktok_lead_end_connection(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- TikTok: the outcome of one fetch (service_role only)
-- ----------------------------------------------------------------------------
-- Lock order, every path: the arrival row, then the advertiser's advisory lock, then integration rows (own row SKIP LOCKED).
create or replace function public.tiktok_lead_finish(p_arrival uuid, p_lease uuid, p_lead jsonb default null, p_error text default null)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_arr app.ad_lead_arrivals;
  v_code text;
  v_int public.integrations;
  v_other record;
  v_adv text;
  v_payload jsonb;
begin
  select * into v_arr from app.ad_lead_arrivals a
   where a.id = p_arrival and a.provider = 'tiktok_leads' and a.lease = p_lease and a.status = 'pending' and a.lease_until >= now()
   for update;
  if not found then
    return 'stale';
  end if;

  if not app.org_has_feature(v_arr.organization_id, 'meta_leads') then
    update app.ad_lead_arrivals a set status = 'refused', last_error_code = 'feature_off', done_at = now(), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'refused';
  end if;

  select i.external_id into v_adv from public.integrations i
   where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
  perform pg_advisory_xact_lock(hashtextextended('tiktok_advertiser:' || coalesce(v_adv, ''), 0));
  select * into v_int from public.integrations i
   where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id
   for update skip locked;
  if not found then
    update app.ad_lead_arrivals a
       set next_try_at = now() + interval '1 minute', attempts = greatest(a.attempts - 1, 0), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'retry';
  end if;

  if p_lead is null or p_error is not null then
    v_code := case when p_error ~ '^[a-z_]{1,40}$' then p_error else 'error' end;
    if v_int.verified_at is null and v_code = 'secret_unreadable' then
      perform app.tiktok_lead_end_connection(v_arr.organization_id, v_arr.integration_id, v_code);
      return 'refused';
    end if;
    if v_int.verified_at is null and v_code = 'token_invalid' then
      update public.integrations i set status = 'error', last_error_code = v_code, last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id and i.status in ('connected', 'error');
      update app.ad_lead_arrivals a
         set last_error_code = v_code, next_try_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'retry';
    end if;
    if v_code = 'not_found' then
      update app.ad_lead_arrivals a set status = 'refused', last_error_code = v_code, done_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'refused';
    end if;
    if v_code = 'token_invalid' then
      update public.integrations i set status = 'error', last_error_code = v_code, last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id and i.status = 'connected';
    end if;
    update app.ad_lead_arrivals a
       set last_error_code = v_code, next_try_at = app.meta_lead_retry_at(v_arr.attempts), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'retry';
  end if;

  if jsonb_typeof(p_lead) <> 'object' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;

  -- a successful fetch with the connection's own token proves the advertiser: the first one verifies it and ends every
  -- other connection naming the advertiser; one that lost the race ends itself (021215's shape)
  if v_int.verified_at is null then
    if exists (select 1 from public.integrations o
                where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
                  and o.status in ('connected', 'error') and o.verified_at is not null) then
      update public.integrations i set last_error_code = 'page_taken', last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
      update app.ad_lead_arrivals a
         set status = 'refused', last_error_code = 'page_taken', done_at = now(), lease = null, lease_until = null
       where a.id in (select o.id from app.ad_lead_arrivals o
                       where o.organization_id = v_arr.organization_id and o.integration_id = v_arr.integration_id
                         and o.status = 'pending'
                       for update skip locked);
      update app.ad_lead_arrivals a
         set status = 'refused', last_error_code = 'page_taken', done_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'refused';
    end if;
    for v_other in
      select o.organization_id, o.id from public.integrations o
       where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
         and o.status in ('connected', 'error')
       order by o.id
    loop
      perform app.tiktok_lead_end_connection(v_other.organization_id, v_other.id, 'page_taken');
    end loop;
    update public.integrations i set verified_at = now()
     where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
  end if;

  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'full_name', app.meta_lead_text(p_lead -> 'full_name', 200),
    'phone', app.meta_lead_text(p_lead -> 'phone', 40),
    'email', app.meta_lead_text(p_lead -> 'email', 254),
    'company_name', app.meta_lead_text(p_lead -> 'company_name', 200),
    'message', app.meta_lead_text(p_lead -> 'message', 5000),
    'attribution', jsonb_strip_nulls(jsonb_build_object(
      'utm_source', 'tiktok', 'utm_medium', 'lead_gen',
      'utm_campaign', app.meta_lead_text(p_lead -> 'campaign', 200),
      'utm_content', app.meta_lead_text(p_lead -> 'ad', 200)))));
  return app.ad_lead_make(v_arr.id, v_payload);
end;
$$;
revoke all on function public.tiktok_lead_finish(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.tiktok_lead_finish(uuid, uuid, jsonb, text) to service_role;
alter function public.tiktok_lead_finish(uuid, uuid, jsonb, text) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- The settings screen's counts (owners/admins): per connection, no ids of leads
-- ----------------------------------------------------------------------------
create or replace function public.ad_lead_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- an unverified TikTok connection shows no counts, so a claim on an advertiser it does not hold learns nothing
  return coalesce((
    select jsonb_object_agg(i.id, case when i.provider = 'tiktok_leads' and i.verified_at is null
                                       then jsonb_build_object('verified', false) else jsonb_build_object(
             'verified', i.verified_at is not null,
             'pending', (select count(*) from app.ad_lead_arrivals a where a.integration_id = i.id and a.status = 'pending'),
             'given_up', (select count(*) from app.ad_lead_arrivals a where a.integration_id = i.id and a.status = 'given_up'
                                                                       and a.done_at > now() - interval '30 days'),
             'refused', (select count(*) from app.ad_lead_arrivals a where a.integration_id = i.id and a.status = 'refused'
                                                                      and a.done_at > now() - interval '30 days'),
             'done', (select count(*) from app.ad_lead_arrivals a where a.integration_id = i.id and a.status = 'done'
                                                                   and a.done_at > now() - interval '30 days'),
             'last_received_at', (select max(a.received_at) from app.ad_lead_arrivals a where a.integration_id = i.id)) end)
      from public.integrations i
     where i.organization_id = p_org and i.provider in ('google_ads_leads', 'tiktok_leads')), '{}'::jsonb);
end;
$$;
revoke all on function public.ad_lead_summary(uuid) from public, anon;
grant execute on function public.ad_lead_summary(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Owner (834) ב: where one connection's leads go (owners and admins of a writable business). Meta's meta_lead_forms rule:
-- assign_mode 'owner' = a fixed active non-viewer member (and optionally the lead's team); 'round_robin' = the business's
-- distribution, optionally within a team (with an optional fallback person). The connection's form is written as the server
-- (app.ad_lead_form), so app.guard_form and app.forms_ad_lead_lock pass only through here. Answers nothing; refuses with a
-- hint. The forms audit trigger records the change with the person as actor.
-- ----------------------------------------------------------------------------
create or replace function public.ad_lead_routing_set(p_org uuid, p_integration uuid, p_assign_mode text, p_owner uuid, p_team uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_form uuid;
begin
  if p_org is null or p_integration is null or not app.is_admin(p_org) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business is read only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not exists (select 1 from public.integrations i
                  where i.organization_id = p_org and i.id = p_integration and i.provider in ('google_ads_leads', 'tiktok_leads')) then
    raise exception 'not found' using errcode = '42501';
  end if;
  -- delta review L3: a change needs the plan key, as connecting does
  if not app.org_has_feature(p_org, 'meta_leads') then
    raise exception 'ad platform leads are not in the plan' using errcode = 'P0001', hint = 'feature:meta_leads';
  end if;
  if p_assign_mode is null or p_assign_mode not in ('owner', 'round_robin') then
    raise exception 'unknown routing' using errcode = 'P0001', hint = 'ad_lead_routing:mode';
  end if;
  if (p_assign_mode = 'owner' and p_owner is null)
     or (p_owner is not null and not exists (select 1 from public.memberships m
                                              where m.organization_id = p_org and m.user_id = p_owner
                                                and m.status = 'active' and m.role <> 'viewer')) then
    raise exception 'the leads go to an active member' using errcode = 'P0001', hint = 'ad_lead_routing:owner';
  end if;
  if p_team is not null and not exists (select 1 from public.teams t where t.organization_id = p_org and t.id = p_team) then
    raise exception 'not found' using errcode = 'P0001', hint = 'ad_lead_routing:team';
  end if;
  -- the form exists (made again if it is gone)
  perform app.ad_lead_form_token(p_org, p_integration,
                                 (select i.provider from public.integrations i where i.organization_id = p_org and i.id = p_integration));
  perform set_config('app.ad_lead_form', 'on', true);
  update public.forms f set assign_mode = p_assign_mode, owner_id = p_owner, team_id = p_team
   where f.organization_id = p_org and f.ad_lead_integration_id = p_integration
  returning f.id into v_form;
  perform set_config('app.ad_lead_form', '', true);
  if v_form is null then
    raise exception 'not found' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.ad_lead_routing_set(uuid, uuid, text, uuid, uuid) from public, anon;
grant execute on function public.ad_lead_routing_set(uuid, uuid, text, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Owner (835) ב: "בדיקת חיבור" for TikTok with the stored token, INT-01's pattern exactly (public.integration_test_claim /
-- _finish are Meta's and pinned; these are TikTok's own). Called only by the server AFTER the person's own session was
-- checked (an active owner or admin who reads the connection under RLS). Service role only.
-- ----------------------------------------------------------------------------
-- Answers {lease, advertiser_id, ciphertext} or {refused: not_found | read_only | feature | closed | no_secret | rate,
-- retry_seconds}. 5 answered tests per connection in 10 minutes (app.integration_tests, shared with INT-01: one row per
-- connection). A refused call writes nothing.
create or replace function public.tiktok_test_claim(p_org uuid, p_integration uuid, p_user uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
  v_secret app.integration_secrets;
  v_row app.integration_tests;
  v_lease uuid := gen_random_uuid();
begin
  if p_org is null or p_integration is null or p_user is null
     or not exists (select 1 from public.memberships m
                     where m.organization_id = p_org and m.user_id = p_user
                       and m.status = 'active' and m.role in ('owner', 'admin')) then
    return jsonb_build_object('refused', 'not_found');
  end if;
  select * into v_int from public.integrations i
   where i.organization_id = p_org and i.id = p_integration and i.provider = 'tiktok_leads';
  if not found or v_int.external_id is null then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if not app.org_writable(p_org) then
    return jsonb_build_object('refused', 'read_only');
  end if;
  if not app.org_has_feature(p_org, 'meta_leads') then
    return jsonb_build_object('refused', 'feature');
  end if;
  if not app.meta_lead_connection_open(v_int.status, v_int.verified_at, v_int.last_error_code) then
    return jsonb_build_object('refused', 'closed');
  end if;
  select * into v_secret from app.integration_secrets s
   where s.organization_id = p_org and s.integration_id = v_int.id;
  if not found then
    return jsonb_build_object('refused', 'no_secret');
  end if;
  insert into app.integration_tests (integration_id, organization_id, window_start, tests)
  values (v_int.id, p_org, now(), 0)
  on conflict (integration_id) do nothing;
  select * into v_row from app.integration_tests t where t.integration_id = v_int.id for update;
  if v_row.window_start <= now() - interval '10 minutes' then
    v_row.window_start := now();
    v_row.tests := 0;
  end if;
  if v_row.tests >= app.integration_test_limit() then
    return jsonb_build_object('refused', 'rate',
      'retry_seconds', greatest(1, ceil(extract(epoch from v_row.window_start + interval '10 minutes' - now())))::integer);
  end if;
  update app.integration_tests t
     set window_start = v_row.window_start, tests = v_row.tests + 1,
         lease = v_lease, lease_until = now() + interval '60 seconds', secret_updated_at = v_secret.updated_at
   where t.integration_id = v_int.id;
  return jsonb_build_object('lease', v_lease, 'advertiser_id', v_int.external_id, 'ciphertext', v_secret.ciphertext);
end;
$$;
revoke all on function public.tiktok_test_claim(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.tiktok_test_claim(uuid, uuid, uuid) to service_role;

-- The test's outcome (the claim's lease, once). p_result: 'ok' or the provider's code (token_invalid, not_found,
-- provider_unavailable, rate_limited, secret_unreadable; anything else 'error'). Writes only verified_at / last_error_code
-- and one INT-03 line; a successful test of an UNVERIFIED connection applies the ownership rule as tiktok_lead_finish does
-- (an advertiser verified elsewhere ends this connection with page_taken; else every other connection of the advertiser
-- ends and this one is verified). Lock order as tiktok_lead_finish: the advertiser lock, then the connection row FOR NO KEY
-- UPDATE SKIP LOCKED (held = 'busy'), then the test row. Answers ok | page_taken | changed | closed | expired | busy | code.
create or replace function public.tiktok_test_finish(p_org uuid, p_integration uuid, p_lease uuid, p_result text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_code text := case when p_result in ('ok', 'token_invalid', 'not_found', 'provider_unavailable', 'rate_limited', 'secret_unreadable')
                      then p_result else 'error' end;
  v_adv text;
  v_int public.integrations;
  v_test app.integration_tests;
  v_secret timestamptz;
  v_other record;
begin
  select i.external_id into v_adv from public.integrations i
   where i.organization_id = p_org and i.id = p_integration and i.provider = 'tiktok_leads';
  if v_adv is null then
    return 'expired';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tiktok_advertiser:' || v_adv, 0));
  select * into v_int from public.integrations i
   where i.organization_id = p_org and i.id = p_integration
   for no key update skip locked;
  if not found then
    return 'busy';
  end if;
  if v_int.external_id is distinct from v_adv then
    return 'expired';
  end if;
  select * into v_test from app.integration_tests t
   where t.organization_id = p_org and t.integration_id = p_integration
   for update;
  if not found or p_lease is null or v_test.lease is distinct from p_lease or v_test.lease_until < now() then
    return 'expired';
  end if;
  update app.integration_tests t set lease = null, lease_until = null where t.integration_id = p_integration;

  select s.updated_at into v_secret from app.integration_secrets s
   where s.organization_id = p_org and s.integration_id = p_integration;
  if v_secret is null or v_secret is distinct from v_test.secret_updated_at then
    perform app.integration_event_log(p_org, p_integration, 'test_failed', 'changed');
    return 'changed';
  end if;
  if not app.meta_lead_connection_open(v_int.status, v_int.verified_at, v_int.last_error_code) then
    perform app.integration_event_log(p_org, p_integration, 'test_failed', 'closed');
    return 'closed';
  end if;

  if v_code = 'ok' then
    if v_int.verified_at is null then
      if exists (select 1 from public.integrations o
                  where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
                    and o.status in ('connected', 'error') and o.verified_at is not null) then
        update public.integrations i set last_error_code = 'page_taken'
         where i.organization_id = p_org and i.id = p_integration;
        perform app.integration_event_log(p_org, p_integration, 'test_failed', 'page_taken');
        return 'page_taken';
      end if;
      for v_other in
        select o.organization_id, o.id from public.integrations o
         where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
           and o.status in ('connected', 'error')
         order by o.id
      loop
        perform app.tiktok_lead_end_connection(v_other.organization_id, v_other.id, 'page_taken');
      end loop;
      update public.integrations i
         set verified_at = now(),
             last_error_code = case when i.last_error_code in ('token_invalid', 'secret_unreadable') then null
                                    else i.last_error_code end
       where i.organization_id = p_org and i.id = p_integration;
    elsif v_int.last_error_code in ('token_invalid', 'secret_unreadable') then
      update public.integrations i set last_error_code = null
       where i.organization_id = p_org and i.id = p_integration;
    end if;
    perform app.integration_event_log(p_org, p_integration, 'test_ok', null);
    return 'ok';
  end if;

  if v_code in ('token_invalid', 'secret_unreadable') then
    update public.integrations i set last_error_code = v_code
     where i.organization_id = p_org and i.id = p_integration and i.last_error_code is distinct from v_code;
  end if;
  perform app.integration_event_log(p_org, p_integration, 'test_failed', v_code);
  return v_code;
end;
$$;
revoke all on function public.tiktok_test_finish(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.tiktok_test_finish(uuid, uuid, uuid, text) to service_role;

-- ----------------------------------------------------------------------------
-- INT-03's failure notice names the connection's own platform (021208's body for Meta, unchanged; Google Ads and TikTok
-- get their own words). Definer, no grants; never raises.
-- ----------------------------------------------------------------------------
create or replace function app.integration_failure_notice(p_org uuid, p_integration uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_provider text;
begin
  insert into app.integration_notice_days (organization_id, integration_id, day)
  values (p_org, p_integration, app.integration_event_day(p_org))
  on conflict do nothing;
  if not found then
    return;
  end if;
  select i.provider into v_provider from public.integrations i where i.organization_id = p_org and i.id = p_integration;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, m.user_id, 'system',
         case v_provider
           when 'tiktok_leads' then 'חיבור ל-TikTok הפסיק לעבוד'
           when 'google_ads_leads' then 'חיבור ל-Google Ads הפסיק לעבוד'
           else 'חיבור לפייסבוק ולאינסטגרם הפסיק לעבוד'
         end,
         case
           when v_provider = 'tiktok_leads' then
             case p_code
               when 'token_invalid' then 'TikTok לא מקבלת את הטוקן של חשבון הפרסום. כדאי להחליף אותו בהגדרות > אינטגרציות.'
               when 'page_taken' then 'חשבון הפרסום מחובר לעסק אחר במקסוז, ולכן פניות ממנו לא ייכנסו כאן.'
               else 'לא הצלחנו לקרוא את הטוקן השמור של חשבון הפרסום. כדאי לשמור טוקן חדש בהגדרות > אינטגרציות.'
             end
           when v_provider = 'google_ads_leads' then
             'לא הצלחנו לקרוא את המפתח השמור של Google Ads. כדאי ליצור מפתח חדש בהגדרות > אינטגרציות.'
           else
             case p_code
               when 'token_invalid' then 'פייסבוק לא מקבלת את הטוקן של הדף. כדאי להחליף אותו בהגדרות > אינטגרציות.'
               when 'page_taken' then 'הדף מחובר לעסק אחר במקסוז, ולכן פניות ממנו לא ייכנסו כאן.'
               else 'לא הצלחנו לקרוא את הטוקן השמור. כדאי לשמור טוקן חדש בהגדרות > אינטגרציות.'
             end
         end,
         'integration', p_integration
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
exception when others then
  raise warning 'integration notice not sent (%): %', p_integration, sqlstate;
end;
$$;
revoke all on function app.integration_failure_notice(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The TikTok sweep: wake the route while an arrival is due
-- ----------------------------------------------------------------------------
create or replace function app.wake_tiktok_lead_sweep() returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_url text := coalesce(
    nullif((select s.value from app.settings s where s.key = 'tiktok_leads_sweep_url'), ''),
    replace(nullif((select s.value from app.settings s where s.key = 'push_dispatch_url'), ''), '/api/push/dispatch', '/api/tiktok/leads/sweep'));
  v_secret text := nullif((select s.value from app.settings s where s.key = 'push_dispatch_secret'), '');
begin
  if v_url is null or v_secret is null or not exists (select 1 from pg_extension where extname = 'pg_net') then
    return false;
  end if;
  if not exists (select 1 from app.ad_lead_arrivals a
                  where a.provider = 'tiktok_leads' and a.status = 'pending'
                    and (a.next_try_at <= now() or a.received_at < now() - interval '3 days')) then
    return false;
  end if;
  execute 'select net.http_post(url := $1, body := ''{}''::jsonb, headers := $2)'
    using v_url, jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret);
  return true;
end;
$$;
revoke all on function app.wake_tiktok_lead_sweep() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Retention: finished arrivals after 12 months, through the hand-pasted _ad_lead_arrivals_retention.sql
-- ----------------------------------------------------------------------------
create or replace function app.run_ad_lead_arrivals_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.ad_lead_arrivals_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.ad_lead_arrivals_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ad_lead_arrivals_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-tiktok-leads-sweep', '2-57/5 * * * *', 'select app.wake_tiktok_lead_sweep();');
    perform cron.schedule('crm-ad-lead-arrivals-purge', '36 2 * * *', 'select app.run_ad_lead_arrivals_purge();');
    perform cron.schedule('crm-google-leads-giveup', '27 * * * *', 'select app.give_up_google_lead_arrivals();');
  end if;
end;
$$;
