-- ADS-02 .. ADS-06 (wave 4, advertising; owner (526) א: build against a fake provider until Meta and Google approve; (528) ב:
-- reports from the server only, never a pixel in a public page; (527) ב: pro and up; (781) א, 16 December 2026: two new
-- OPS-04 job kinds, `ads.event` (one conversion event to an ad platform) and `ads.spend` (one daily pull of an ad account's
-- spend), against a fake provider only, under answer (55)'s conditions: ids only in the queue, the new service_role bodies
-- pinned by md5 in test 489).
--
-- * Plan key `ad_platforms` (pro and business; app.plan_key_defaults off). Not in public.plans_public's closed list: the
--   capability is marked built: false in PLAN_CAPABILITIES until a real provider exists (test 344's pin unchanged).
-- * public.integrations takes providers `meta_ads` (an ad account id, digits) and `google_ads` (a customer id, 10 digits),
--   one of each per business (app.integrations_ads_check; app.integrations_check, pinned by test 305, is unchanged). The
--   access token is stored only through public.integration_secret_set (INT-02, unchanged).
-- * public.ad_platform_settings: one row per business, both switches OFF by default (conversions_on: send events; spend_on:
--   pull daily spend). Owners/admins of a writable business write; switching on needs the plan key; audited. Owner (793) ג:
--   `relevant_status_ids` (0..50 lead statuses of the same business, checked by the settings trigger, hint
--   `ads:relevant_status`) are the statuses the report counts as a relevant lead; empty = the default rule (not marked not
--   relevant, and contacted or converted). A status deleted later simply matches no lead.
-- * public.ad_event_mappings: the business maps a lead status, a deal stage, "a lead marked not relevant" (ADS-05, the
--   fixed stage code 'disqualified' travels as the event's stage, never the reason's text) or "a deal won" to an event name, per platform. Owners/admins of a
--   writable business write, members read, audited; composite FKs to the status / stage set null of the column on delete
--   (the mapping then matches nothing and the screen says so).
-- * app.ad_events (no grants): one row per business, platform, mapping target and record, so each event goes ONCE. Made by
--   AFTER triggers on leads (status) and deals (stage, won) only while the business holds the key, has conversions_on, a
--   live connected account of that platform and an active mapping; Meta only for a lead with `meta_lead_id` (CAP-11),
--   Google only for a lead with `gclid` (CAP-02 / ADS-01); a deal's event uses the lead it was converted from. convert_lead
--   makes the deal before it sets leads.converted_deal_id, so the conversion itself (trigger leads_ad_events_convert) also
--   queues the deal's current stage and, when it is won, its won event; the once-row dedupes them against the deal's own.
--   Only for a deal made in the same transaction: a merge that links an older deal queues nothing.
-- * The worker calls only public.ad_event_claim / ad_event_record and public.ad_spend_claim / ad_spend_record (service_role,
--   the job's live lease). The claim judges everything again and answers only the platform's own identifier (Meta's lead
--   id, Google's gclid), the event name, its time, the deal's amount and the account's sealed token. Owner (791) ב, 16
--   December 2026: never an email or a phone, not even hashed; a lead without one of the two identifiers is never queued.
--   Consent, owner (792) ב: an event goes out only with a RECORDED MARKETING GRANT of the person (app.consent_granted true
--   for the email on 'email', or the phone on 'sms', 'whatsapp' or 'phone', of the lead or of the contact it was converted
--   into, the same person whose identifier is sent; the deal's contact counts only when it is that contact; any one
--   recorded grant counts; cannot check = refused `no_consent`). An address the
--   business blocked or that opted out (app.consent_suppressed on email, sms, whatsapp and phone, the blocklist's 'all'
--   entries included; null = cannot check), or a withdrawn or erasure-blocked consent on the records of the lead and of its
--   converted contact (every event) and of the deal's contact (deal events), on any channel, still refuses the whole
--   event (`consent`), first.
-- * Sensitive mode (PRV-05, review of 16 December 2026): while org_privacy_settings.sensitive_mode is on nothing is queued
--   (app.ad_conversions_on), a queued event is refused `sensitive_mode` by the claim, and switching conversions_on on or
--   adding / switching on a mapping is refused (hint ads:sensitive_mode). The spend pull carries no personal data and goes on.
-- * Never business-typed free text: a lead marked not relevant goes with the fixed stage code 'disqualified', never the
--   reason's text. The event name is the business's own mapping (closed ASCII shape), never a record's value.
-- * Account binding (CAP-11's page-ownership rule): integrations.verified_at (server only) is set only by the worker after a
--   successful provider call with the connection's own token (ad_event_record 'sent', ad_spend_record 'pulled'). One VERIFIED
--   live connection per provider and account across businesses (unique index integrations_ads_account_verified); a
--   connection to an account another business holds verified is refused (hint ads:account_taken) and, if it already exists,
--   is skipped by app.ad_account (it neither sends nor pulls); a connection that loses the race is marked
--   last_error_code 'account_taken'; public.ad_accounts_taken (owners/admins, the business's own ids only) feeds the
--   screen's badge. The spend pull and its record use only the business's usable account (app.ad_account). The connect
--   screen counts 5 tries per person in 10 minutes
--   (public.ad_account_connect_try) before it asks the provider.
-- * public.ad_spend_days: the pulled spend per platform, campaign and day (server-written; read by app.can_view_costs, the
--   rule of SEG-03's costs). Kept apart from SEG-03's person-entered public.campaign_costs, which stays as it is.
-- * Pulls (pg_cron 'crm-ad-spend-pull', hourly, from 06:00 in the business zone): each of the last 7 days that has no done
--   pull is pulled; D-1..D-3 are pulled again once a business day for late changes, and a pull of a day replaces its stored
--   figures of that ad account (a campaign of the account no longer in the answer goes to 0, also on rows an earlier
--   connection of the same account pulled: ad_spend_days.account_ref, server-set, keeps the account; another account's
--   rows are never touched); a failed or refused pull is tried again after 1, 2, 4 ..
--   up to 24 hours; at most 200 pulls queued a run. Each run first ends events and pulls whose job ended (job_ended).
-- * public.report_ad_performance (ADS-04 + ADS-06): owners and admins, the plan key; per campaign: leads, relevant leads,
--   won deals, revenue, pulled cost, cost per lead / relevant lead / deal, ROI; per campaign and ad: the quality counts.
--   Report key `ad_performance` in public.log_export. At most 3,660 days (22023 hint report:range); the spend meets the
--   leads through one hash join on the campaign key (test 489's bulk measure).
-- * app.settings `ads_fake` = 'on' is the database's side of the fake provider (never set by a migration).
--
-- Safe to run on a database where the first version of this file (dfd903ae) ran: the old one-pull-a-day constraint is
-- dropped if it exists and the spend policy is set again by `alter policy`.
-- New check constraints are added NOT VALID here and validated in 021523 (RVW-136). No destructive statements, no row
-- removal (the purge of old event rows is the hand-pasted 021524), no escaped code points; safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key (527) ב: pro and business; read by tests/unit/plan-keys.test.ts
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "ad_platforms": false } },
  "basic": { "limits": {}, "features": { "ad_platforms": false } },
  "pro": { "limits": {}, "features": { "ad_platforms": true } },
  "business": { "limits": {}, "features": { "ad_platforms": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept
update public.plans p
   set features = jsonb_build_object('ad_platforms', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'ad_platforms');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021490's body plus ad_platforms)
create or replace function app.plan_key_defaults() returns jsonb
language sql immutable
set search_path = ''
as $$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false,
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The connections: providers 'meta_ads' and 'google_ads' on public.integrations
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.integrations'::regclass
                  and conname = 'integrations_provider_check' and pg_get_constraintdef(oid) like '%google_ads%') then
    alter table public.integrations drop constraint if exists integrations_provider_check;
    alter table public.integrations add constraint integrations_provider_check
      check (provider in ('meta_lead_ads', 'whatsapp_cloud', 'meta_ads', 'google_ads')) not valid;
  end if;
end;
$$;

-- Whether another connection (any business) holds the ad account VERIFIED and live. Definer: it reads other businesses'
-- rows and answers only true or false. Locks the account for the rest of the transaction, so two never both pass.
create or replace function app.ad_account_taken(p_provider text, p_external text, p_self uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_external is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ad_account:' || p_provider || ':' || p_external, 0));
  return exists (select 1 from public.integrations i
                  where i.provider = p_provider and i.external_id = p_external
                    and i.status in ('connected', 'error') and i.verified_at is not null
                    and i.id is distinct from p_self);
end;
$$;
revoke all on function app.ad_account_taken(text, text, uuid) from public, anon, authenticated, service_role;

-- A new ad account connection: its account id's shape, the plan key, and one per provider and business; and, for every
-- writer, never an account another connection holds verified (CAP-11's rule): on insert, on going live and on being
-- verified. Definer (it counts the business's connections under a lock); the outsider guard first (RVW-23).
create or replace function app.integrations_ads_check() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.provider is distinct from 'meta_ads' and new.provider is distinct from 'google_ads' then
    return new;
  end if;
  -- a caller the write policy refuses gets RLS's plain 42501, never this business's plan
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.provider = 'meta_ads' and (new.external_id is null or new.external_id !~ '^[0-9]{1,40}$') then
      raise exception 'a Meta ad account id is digits' using errcode = 'P0001', hint = 'integration:ad_account';
    end if;
    if new.provider = 'google_ads' and (new.external_id is null or new.external_id !~ '^[0-9]{10}$') then
      raise exception 'a Google Ads customer id is 10 digits' using errcode = 'P0001', hint = 'integration:ad_account';
    end if;
    if not app.org_has_feature(new.organization_id, 'ad_platforms') then
      raise exception 'ad platforms are not included in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('ad_accounts:' || new.organization_id::text, 0));
    if exists (select 1 from public.integrations i
                where i.organization_id = new.organization_id and i.provider = new.provider and i.id <> new.id) then
      raise exception 'one ad account of each platform' using errcode = 'P0001', hint = 'integration:ads_one';
    end if;
  end if;
  if (tg_op = 'INSERT'
      or (new.status in ('connected', 'error') and new.status is distinct from old.status)
      or (new.verified_at is not null and old.verified_at is null))
     and app.ad_account_taken(new.provider, new.external_id, new.id) then
    raise exception 'this ad account is connected to another business' using errcode = 'P0001', hint = 'ads:account_taken';
  end if;
  return new;
end;
$$;
revoke all on function app.integrations_ads_check() from public, anon, authenticated, service_role;

create or replace trigger integrations_ads_check before insert or update of status, verified_at on public.integrations
  for each row execute function app.integrations_ads_check();

-- CAP-11's rule for ad accounts: one VERIFIED live connection per provider and account across businesses
create unique index if not exists integrations_ads_account_verified
  on public.integrations (provider, external_id)
  where provider in ('meta_ads', 'google_ads') and status in ('connected', 'error') and verified_at is not null;

-- the platform of an ads provider code
create or replace function app.ad_platform_of(p_provider text) returns text
language sql immutable
set search_path = ''
as $$ select case p_provider when 'meta_ads' then 'meta' when 'google_ads' then 'google' end $$;
revoke all on function app.ad_platform_of(text) from public, anon, authenticated, service_role;

-- the business's live connected account of a platform with a stored token (null = none); never one whose account another
-- connection holds verified (CAP-11's rule: an unverified claim neither sends nor pulls)
create or replace function app.ad_account(p_org uuid, p_platform text) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select i.id
    from public.integrations i
   where i.organization_id = p_org
     and i.provider = case p_platform when 'meta' then 'meta_ads' when 'google' then 'google_ads' end
     and i.status in ('connected', 'error') and i.secret_set_at is not null
     and exists (select 1 from app.integration_secrets s where s.organization_id = i.organization_id and s.integration_id = i.id)
     and not exists (select 1 from public.integrations o
                      where o.provider = i.provider and o.external_id = i.external_id and o.id <> i.id
                        and o.status in ('connected', 'error') and o.verified_at is not null)
   order by i.created_at, i.id
   limit 1
$$;
revoke all on function app.ad_account(uuid, text) from public, anon, authenticated, service_role;

-- Marks a connection verified after a successful provider call with its own token (the worker's record functions only).
-- Lost the race to another business: marked last_error_code 'account_taken', never verified. Never raises but a lock
-- conflict (40P01, 40001, 55P03 are raised again so the job tries again).
create or replace function app.ad_account_verify(p_org uuid, p_integration uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
begin
  select * into v_int from public.integrations i where i.organization_id = p_org and i.id = p_integration for update;
  if v_int.id is null or v_int.verified_at is not null or v_int.status not in ('connected', 'error') then
    return;
  end if;
  if app.ad_account_taken(v_int.provider, v_int.external_id, v_int.id) then
    update public.integrations i set last_error_code = 'account_taken', last_error_at = now() where i.id = v_int.id;
    return;
  end if;
  update public.integrations i
     set verified_at = now(),
         last_error_code = case when i.last_error_code = 'account_taken' then null else i.last_error_code end
   where i.id = v_int.id;
exception when others then
  if sqlstate in ('40P01', '40001', '55P03') then
    raise;
  end if;
  raise warning 'ad account not verified (%)', sqlstate;
end;
$$;
revoke all on function app.ad_account_verify(uuid, uuid) from public, anon, authenticated, service_role;

-- 5 connection tries per person in 10 minutes, counted before the provider is asked (owners and admins of a writable
-- business). The table holds one row per person, so it never grows past the people. Over = hint ads:connect_rate.
create table if not exists app.ad_connect_tries (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  window_start timestamptz not null,
  tries        integer not null check (tries >= 0)
);
alter table app.ad_connect_tries enable row level security;
revoke all on app.ad_connect_tries from public, anon, authenticated, service_role;

create or replace function public.ad_account_connect_try(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tries integer;
begin
  if p_org is null or auth.uid() is null or not (app.is_admin(p_org) and app.org_writable(p_org)) then
    raise exception 'only owners and admins of a writable business connect an ad account' using errcode = '42501';
  end if;
  insert into app.ad_connect_tries as t (user_id, window_start, tries)
  values (auth.uid(), now(), 1)
  on conflict (user_id) do update
    set window_start = case when t.window_start < now() - interval '10 minutes' then now() else t.window_start end,
        tries = case when t.window_start < now() - interval '10 minutes' then 1 else t.tries + 1 end
  returning tries into v_tries;
  if v_tries > 5 then
    raise exception 'too many connection tries' using errcode = 'P0001', hint = 'ads:connect_rate';
  end if;
end;
$$;
revoke all on function public.ad_account_connect_try(uuid) from public, anon;
grant execute on function public.ad_account_connect_try(uuid) to authenticated;

-- the database's side of the provider: only the fake exists, and only while app.settings `ads_fake` is 'on' (set by hand
-- in tests and on local stacks; never by a migration). A real adapter redefines this with its own switch.
create or replace function app.ad_provider_usable() returns boolean
language sql stable security definer
set search_path = ''
as $$ select coalesce((select s.value from app.settings s where s.key = 'ads_fake'), '') = 'on' $$;
revoke all on function app.ad_provider_usable() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The business's switches (both off by default)
-- ----------------------------------------------------------------------------
create table if not exists public.ad_platform_settings (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  conversions_on   boolean not null default false,
  spend_on         boolean not null default false,
  relevant_status_ids uuid[] not null default '{}',
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id)
);
-- added after the first version of this file (a database where it ran keeps its table)
alter table public.ad_platform_settings add column if not exists relevant_status_ids uuid[] not null default '{}';
comment on table public.ad_platform_settings is
  'ADS-02..ADS-04: the business sends conversion events / pulls daily spend only while its switch is on; no row = both off.';

create or replace trigger ad_platform_settings_touch before insert or update on public.ad_platform_settings
  for each row execute function app.touch_row();
create or replace trigger ad_platform_settings_audit after insert or update or delete on public.ad_platform_settings
  for each row execute function app.audit_row();

alter table public.ad_platform_settings enable row level security;
revoke all on public.ad_platform_settings from anon, authenticated;
grant select on public.ad_platform_settings to authenticated;
grant insert (organization_id, conversions_on, spend_on, relevant_status_ids) on public.ad_platform_settings to authenticated;
grant update (conversions_on, spend_on, relevant_status_ids) on public.ad_platform_settings to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_platform_settings'
                   and policyname = 'ad_platform_settings_select') then
    create policy ad_platform_settings_select on public.ad_platform_settings for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_platform_settings'
                   and policyname = 'ad_platform_settings_insert') then
    create policy ad_platform_settings_insert on public.ad_platform_settings for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_platform_settings'
                   and policyname = 'ad_platform_settings_update') then
    create policy ad_platform_settings_update on public.ad_platform_settings for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

-- switching on needs the plan key; switching off never does. Definer, the outsider guard first.
create or replace function app.ad_platform_settings_check() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  -- owner (793) ג: the report's relevant statuses, each a lead status of this business, at most 50, no repeats
  if tg_op = 'INSERT' or new.relevant_status_ids is distinct from old.relevant_status_ids then
    if new.relevant_status_ids is null or cardinality(new.relevant_status_ids) > 50
       or array_position(new.relevant_status_ids, null) is not null
       or (select count(distinct x) from unnest(new.relevant_status_ids) x) <> cardinality(new.relevant_status_ids)
       or exists (select 1 from unnest(new.relevant_status_ids) x
                   where not exists (select 1 from public.lead_statuses s
                                      where s.organization_id = new.organization_id and s.id = x)) then
      raise exception 'the relevant statuses are lead statuses of this business' using errcode = 'P0001', hint = 'ads:relevant_status';
    end if;
  end if;
  if ((new.conversions_on and (tg_op = 'INSERT' or not old.conversions_on))
      or (new.spend_on and (tg_op = 'INSERT' or not old.spend_on)))
     and not app.org_has_feature(new.organization_id, 'ad_platforms') then
    raise exception 'ad platforms are not included in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
  end if;
  -- PRV-05: no conversion events leave a business in sensitive mode (the spend pull carries no personal data)
  if new.conversions_on and (tg_op = 'INSERT' or not old.conversions_on) and app.org_sensitive_mode(new.organization_id) then
    raise exception 'the business is in sensitive mode' using errcode = 'P0001', hint = 'ads:sensitive_mode';
  end if;
  return new;
end;
$$;
revoke all on function app.ad_platform_settings_check() from public, anon, authenticated, service_role;

create or replace trigger ad_platform_settings_check before insert or update on public.ad_platform_settings
  for each row execute function app.ad_platform_settings_check();

-- ----------------------------------------------------------------------------
-- The mappings: a lead status, a deal stage, "not relevant" or "won" -> an event name, per platform
-- ----------------------------------------------------------------------------
create table if not exists public.ad_event_mappings (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  platform         text not null,
  trigger_kind     text not null,
  status_id        uuid,
  stage_id         uuid,
  event_name       text not null,
  is_active        boolean not null default true,
  created_by       uuid references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint ad_event_mappings_platform check (platform in ('meta', 'google')),
  constraint ad_event_mappings_kind check (trigger_kind in ('lead_status', 'deal_stage', 'lead_disqualified', 'deal_won')),
  constraint ad_event_mappings_event_name check (event_name ~ '^[A-Za-z][A-Za-z0-9 _-]{0,39}$'),
  constraint ad_event_mappings_target_shape check (
    (trigger_kind = 'lead_status' and stage_id is null)
    or (trigger_kind = 'deal_stage' and status_id is null)
    or (trigger_kind in ('lead_disqualified', 'deal_won') and status_id is null and stage_id is null)),
  foreign key (organization_id, status_id) references public.lead_statuses (organization_id, id) on delete set null (status_id),
  foreign key (organization_id, stage_id) references public.stages (organization_id, id) on delete set null (stage_id)
);
comment on table public.ad_event_mappings is
  'ADS-02/03/05: which move sends which event to which ad platform; a target status or stage that was deleted matches nothing.';

create index if not exists ad_event_mappings_status_idx on public.ad_event_mappings (organization_id, status_id);
create index if not exists ad_event_mappings_stage_idx on public.ad_event_mappings (organization_id, stage_id);
create unique index if not exists ad_event_mappings_status_uniq on public.ad_event_mappings (organization_id, platform, status_id)
  where status_id is not null;
create unique index if not exists ad_event_mappings_stage_uniq on public.ad_event_mappings (organization_id, platform, stage_id)
  where stage_id is not null;
create unique index if not exists ad_event_mappings_kind_uniq on public.ad_event_mappings (organization_id, platform, trigger_kind)
  where trigger_kind in ('lead_disqualified', 'deal_won');

create or replace trigger ad_event_mappings_touch before insert or update on public.ad_event_mappings
  for each row execute function app.touch_row();
create or replace trigger ad_event_mappings_audit after insert or update or delete on public.ad_event_mappings
  for each row execute function app.audit_row();

alter table public.ad_event_mappings enable row level security;
revoke all on public.ad_event_mappings from anon, authenticated;
grant select, delete on public.ad_event_mappings to authenticated;
grant insert (organization_id, platform, trigger_kind, status_id, stage_id, event_name, is_active) on public.ad_event_mappings to authenticated;
grant update (event_name, is_active) on public.ad_event_mappings to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_event_mappings'
                   and policyname = 'ad_event_mappings_select') then
    create policy ad_event_mappings_select on public.ad_event_mappings for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_event_mappings'
                   and policyname = 'ad_event_mappings_insert') then
    create policy ad_event_mappings_insert on public.ad_event_mappings for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_event_mappings'
                   and policyname = 'ad_event_mappings_update') then
    create policy ad_event_mappings_update on public.ad_event_mappings for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_event_mappings'
                   and policyname = 'ad_event_mappings_delete') then
    create policy ad_event_mappings_delete on public.ad_event_mappings for delete to authenticated
      using (app.is_admin(organization_id));
  end if;
end;
$$;

-- the plan key for a new or switched-on mapping (switching off and deleting never need it), and 50 per business. Definer
-- (it counts under a lock), the outsider guard first.
create or replace function app.ad_event_mappings_check() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if new.is_active and (tg_op = 'INSERT' or not old.is_active or new.event_name is distinct from old.event_name)
     and not app.org_has_feature(new.organization_id, 'ad_platforms') then
    raise exception 'ad platforms are not included in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
  end if;
  -- PRV-05: no new or switched-on mapping while the business is in sensitive mode
  if new.is_active and (tg_op = 'INSERT' or not old.is_active) and app.org_sensitive_mode(new.organization_id) then
    raise exception 'the business is in sensitive mode' using errcode = 'P0001', hint = 'ads:sensitive_mode';
  end if;
  if tg_op = 'INSERT' then
    if (new.trigger_kind = 'lead_status' and new.status_id is null) or (new.trigger_kind = 'deal_stage' and new.stage_id is null) then
      raise exception 'a mapping names its status or stage' using errcode = 'P0001', hint = 'ad_mapping:target';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('ad_event_mappings:' || new.organization_id::text, 0));
    if (select count(*) from public.ad_event_mappings m where m.organization_id = new.organization_id) >= 50 then
      raise exception 'at most 50 mappings' using errcode = 'P0001', hint = 'ad_event_mappings:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.ad_event_mappings_check() from public, anon, authenticated, service_role;

create or replace trigger ad_event_mappings_check before insert or update on public.ad_event_mappings
  for each row execute function app.ad_event_mappings_check();

-- ----------------------------------------------------------------------------
-- The events: one row per business, platform, mapping target and record (no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.ad_events (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  platform         text not null,
  mapping_id       uuid not null,
  trigger_kind     text not null,
  target_id        uuid,
  lead_id          uuid not null,
  deal_id          uuid,
  -- the connection the claim answered (the record marks it verified after a send)
  integration_id   uuid,
  event_name       text not null,
  occurred_at      timestamptz not null,
  state            text not null default 'queued',
  code             text,
  job_id           uuid,
  lease_id         uuid,
  created_at       timestamptz not null default now(),
  done_at          timestamptz,
  constraint ad_events_platform check (platform in ('meta', 'google')),
  constraint ad_events_kind check (trigger_kind in ('lead_status', 'deal_stage', 'lead_disqualified', 'deal_won')),
  constraint ad_events_state check (state in ('queued', 'sent', 'refused', 'failed')),
  constraint ad_events_code check (code is null or code ~ '^[a-z_]{1,40}$'),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade,
  foreign key (organization_id, deal_id) references public.deals (organization_id, id) on delete cascade
);
-- once per platform, kind, target and record (a deal's events by the deal, a lead's by the lead)
create unique index if not exists ad_events_once on app.ad_events
  (organization_id, platform, trigger_kind, coalesce(target_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(deal_id, lead_id));
create index if not exists ad_events_lead_idx on app.ad_events (organization_id, lead_id);
create index if not exists ad_events_deal_idx on app.ad_events (organization_id, deal_id);
alter table app.ad_events add column if not exists integration_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'app.ad_events'::regclass and conname = 'ad_events_integration_fk') then
    alter table app.ad_events add constraint ad_events_integration_fk foreign key (organization_id, integration_id)
      references public.integrations (organization_id, id) on delete set null (integration_id);
  end if;
end;
$$;
create index if not exists ad_events_integration_idx on app.ad_events (organization_id, integration_id);
create index if not exists ad_events_queued_idx on app.ad_events (created_at) where state = 'queued';
create index if not exists ad_events_done_idx on app.ad_events (done_at) where done_at is not null;
alter table app.ad_events enable row level security;
revoke all on app.ad_events from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The pulled spend (server-written; read by those who may view costs)
-- ----------------------------------------------------------------------------
create table if not exists public.ad_spend_days (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  platform         text not null,
  integration_id   uuid,
  -- the ad account (the connection's external_id) the row was pulled from, server-set: kept when the connection is gone
  account_ref      text,
  day              date not null,
  campaign_ref     text not null,
  campaign_name    text not null,
  cost_agorot      bigint not null,
  currency         text not null default 'ILS',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint ad_spend_days_platform check (platform in ('meta', 'google')),
  constraint ad_spend_days_ref check (campaign_ref ~ '^[A-Za-z0-9._:-]{1,100}$'),
  constraint ad_spend_days_name check (char_length(campaign_name) between 1 and 200 and campaign_name !~ '[[:cntrl:]]'),
  constraint ad_spend_days_cost check (cost_agorot between 0 and 100000000000),
  constraint ad_spend_days_currency check (currency = 'ILS'),
  foreign key (organization_id, integration_id) references public.integrations (organization_id, id) on delete set null (integration_id)
);
-- added after the first version of this file (a database where it ran keeps its table)
alter table public.ad_spend_days add column if not exists account_ref text;
comment on table public.ad_spend_days is
  'ADS-04: an ad account''s spend per campaign and day, before VAT, pulled by the ads.spend job; a pull of the same day replaces it.';
create unique index if not exists ad_spend_days_uniq on public.ad_spend_days (organization_id, platform, campaign_ref, day);
create index if not exists ad_spend_days_day_idx on public.ad_spend_days (organization_id, day);
create index if not exists ad_spend_days_integration_idx on public.ad_spend_days (organization_id, integration_id);

alter table public.ad_spend_days enable row level security;
revoke all on public.ad_spend_days from anon, authenticated;
grant select on public.ad_spend_days to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ad_spend_days'
                   and policyname = 'ad_spend_days_select') then
    -- the caller's businesses where they may see costs, computed once per statement (OPS-09's set), never per row: a
    -- report reads tens of thousands of spend rows (test 489's bulk measure)
    create policy ad_spend_days_select on public.ad_spend_days for select to authenticated
      using (organization_id in (select r.organization_id from app.my_record_orgs() r
                                  where r.is_member and app.can_view_costs(r.organization_id)));
  end if;
end;
$$;
-- a database where the first version of this file ran holds the per-row policy: set the expression every time
alter policy ad_spend_days_select on public.ad_spend_days
  using (organization_id in (select r.organization_id from app.my_record_orgs() r
                              where r.is_member and app.can_view_costs(r.organization_id)));

-- the pulls of a connection's days: several per day (a failure is tried again, D-1..D-3 again for late changes), at most
-- one queued at a time (no grants)
create table if not exists app.ad_spend_pulls (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  integration_id   uuid not null,
  platform         text not null,
  day              date not null,
  state            text not null default 'queued',
  code             text,
  rows_kept        integer,
  job_id           uuid,
  created_at       timestamptz not null default now(),
  done_at          timestamptz,
  constraint ad_spend_pulls_platform check (platform in ('meta', 'google')),
  constraint ad_spend_pulls_state check (state in ('queued', 'done', 'refused', 'failed')),
  constraint ad_spend_pulls_code check (code is null or code ~ '^[a-z_]{1,40}$'),
  foreign key (organization_id, integration_id) references public.integrations (organization_id, id) on delete cascade
);
-- the first version of this file kept one pull per connection and day (a table unique constraint): gone, re-runs too
alter table app.ad_spend_pulls drop constraint if exists ad_spend_pulls_organization_id_integration_id_day_key;
create index if not exists ad_spend_pulls_queued_idx on app.ad_spend_pulls (created_at) where state = 'queued';
create unique index if not exists ad_spend_pulls_one_queued on app.ad_spend_pulls (organization_id, integration_id, day)
  where state = 'queued';
create index if not exists ad_spend_pulls_day_idx on app.ad_spend_pulls (organization_id, integration_id, day, created_at);

create index if not exists ad_spend_pulls_done_idx on app.ad_spend_pulls (done_at) where done_at is not null;
alter table app.ad_spend_pulls enable row level security;
revoke all on app.ad_spend_pulls from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The two job kinds and their payloads (ids only)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- app.job_payload_ok: 021502's body plus two branches, exactly {event_id} for ads.event and {pull_id} for ads.spend
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      -- WA-03 outbound: a person's WhatsApp from a deal's card names the deal too
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      -- WA-03 outbound (owner (761) א): sent_by_user_id also names the person who sent a WhatsApp from a card
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') in ('sms', 'whatsapp'))
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WA-05 (owner (769) א): one inbound media item to download (its media row's id), nothing else
    when p_kind = 'whatsapp.media' then
      coalesce(
        coalesce((select bool_and(k = 'media_row_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'media_row_id') = 'string'
        and (p_payload ->> 'media_row_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-02 .. ADS-05 (owner (781) א): one conversion event to an ad platform (its row id), nothing else
    when p_kind = 'ads.event' then
      coalesce(
        coalesce((select bool_and(k = 'event_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'event_id') = 'string'
        and (p_payload ->> 'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-04 (owner (781) א): one day's spend pull of an ad account (its pull row id), nothing else
    when p_kind = 'ads.spend' then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Queueing an event (internal): the record's identifier for the platform, a live account, once per target and record
-- ----------------------------------------------------------------------------
create or replace function app.ad_event_queue(p_org uuid, p_mapping public.ad_event_mappings, p_lead uuid, p_deal uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead public.leads;
  v_id uuid;
  v_job uuid;
begin
  select * into v_lead from public.leads l where l.organization_id = p_org and l.id = p_lead;
  if v_lead.id is null or v_lead.deleted_at is not null then
    return;
  end if;
  -- Meta's Conversions API for CRM needs Meta's own lead id (CAP-11); Google's offline conversion needs the click id
  if (p_mapping.platform = 'meta' and v_lead.meta_lead_id is null) or (p_mapping.platform = 'google' and v_lead.gclid is null) then
    return;
  end if;
  if app.ad_account(p_org, p_mapping.platform) is null then
    return;
  end if;
  insert into app.ad_events (organization_id, platform, mapping_id, trigger_kind, target_id, lead_id, deal_id, event_name, occurred_at)
  values (p_org, p_mapping.platform, p_mapping.id, p_mapping.trigger_kind, coalesce(p_mapping.status_id, p_mapping.stage_id),
          p_lead, p_deal, p_mapping.event_name, now())
  on conflict do nothing
  returning id into v_id;
  if v_id is null then
    return;
  end if;
  v_job := app.enqueue_job(p_org, 'ads.event', jsonb_build_object('event_id', v_id));
  update app.ad_events e set job_id = v_job where e.id = v_id;
end;
$$;
revoke all on function app.ad_event_queue(uuid, public.ad_event_mappings, uuid, uuid) from public, anon, authenticated, service_role;

-- is the business sending conversion events now (the key and its switch, and never in sensitive mode: PRV-05)
create or replace function app.ad_conversions_on(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.org_has_feature(p_org, 'ad_platforms')
     and coalesce((select s.conversions_on from public.ad_platform_settings s where s.organization_id = p_org), false)
     and not app.org_sensitive_mode(p_org)
$$;
revoke all on function app.ad_conversions_on(uuid) from public, anon, authenticated, service_role;

-- AFTER a lead is made or its status moves: a mapped status, or a move into a status of kind disqualified (ADS-05).
-- Never fails the lead's write (a deadlock, a serialization failure or a lock wait is raised again so the write retries).
create or replace function app.ad_events_lead() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_kind public.lead_status_kind;
  v_mapping public.ad_event_mappings;
begin
  if new.deleted_at is not null or (new.meta_lead_id is null and new.gclid is null) then
    return null;
  end if;
  if not exists (select 1 from public.ad_event_mappings m
                  where m.organization_id = new.organization_id and m.is_active
                    and m.trigger_kind in ('lead_status', 'lead_disqualified')) then
    return null;
  end if;
  begin
    if not app.ad_conversions_on(new.organization_id) then
      return null;
    end if;
    select s.kind into v_kind from public.lead_statuses s where s.organization_id = new.organization_id and s.id = new.status_id;
    for v_mapping in
      select * from public.ad_event_mappings m
       where m.organization_id = new.organization_id and m.is_active
         and ((m.trigger_kind = 'lead_status' and m.status_id = new.status_id)
              or (m.trigger_kind = 'lead_disqualified' and v_kind = 'disqualified'))
       order by m.platform, m.id
    loop
      perform app.ad_event_queue(new.organization_id, v_mapping, new.id, null);
    end loop;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'ad event not queued for lead % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.ad_events_lead() from public, anon, authenticated, service_role;

create or replace trigger leads_ad_events_insert after insert on public.leads
  for each row execute function app.ad_events_lead();
create or replace trigger leads_ad_events_update after update of status_id on public.leads
  for each row when (old.status_id is distinct from new.status_id) execute function app.ad_events_lead();

-- AFTER a deal is made or moves: a mapped stage, or a move into a won stage. The event goes for the lead the deal was
-- converted from (the first one), never for a deal without one.
create or replace function app.ad_events_deal() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lead uuid;
  v_won boolean;
  v_mapping public.ad_event_mappings;
begin
  if new.deleted_at is not null then
    return null;
  end if;
  if not exists (select 1 from public.ad_event_mappings m
                  where m.organization_id = new.organization_id and m.is_active
                    and m.trigger_kind in ('deal_stage', 'deal_won')) then
    return null;
  end if;
  begin
    if not app.ad_conversions_on(new.organization_id) then
      return null;
    end if;
    select l.id into v_lead from public.leads l
     where l.organization_id = new.organization_id and l.converted_deal_id = new.id
       and (l.meta_lead_id is not null or l.gclid is not null)
     order by l.converted_at nulls last, l.id
     limit 1;
    if v_lead is null then
      return null;
    end if;
    v_won := new.status = 'won' and (tg_op = 'INSERT' or old.status is distinct from 'won');
    for v_mapping in
      select * from public.ad_event_mappings m
       where m.organization_id = new.organization_id and m.is_active
         and ((m.trigger_kind = 'deal_stage' and m.stage_id = new.stage_id
               and (tg_op = 'INSERT' or old.stage_id is distinct from new.stage_id))
              or (m.trigger_kind = 'deal_won' and v_won))
       order by m.platform, m.id
    loop
      perform app.ad_event_queue(new.organization_id, v_mapping, v_lead, new.id);
    end loop;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'ad event not queued for deal % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.ad_events_deal() from public, anon, authenticated, service_role;

-- AFTER a lead's converted_deal_id is set: convert_lead makes the deal BEFORE it sets the link, so the deal's own triggers
-- found no lead. Queues the deal's current stage and, when it is won now, its won event, for the deal's first lead (the
-- rule of app.ad_events_deal); the once-row dedupes against anything already queued. Never fails the conversion.
create or replace function app.ad_events_lead_converted() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deal public.deals;
  v_first uuid;
  v_mapping public.ad_event_mappings;
begin
  if new.converted_deal_id is null or new.deleted_at is not null or (new.meta_lead_id is null and new.gclid is null) then
    return null;
  end if;
  if not exists (select 1 from public.ad_event_mappings m
                  where m.organization_id = new.organization_id and m.is_active
                    and m.trigger_kind in ('deal_stage', 'deal_won')) then
    return null;
  end if;
  begin
    if not app.ad_conversions_on(new.organization_id) then
      return null;
    end if;
    select * into v_deal from public.deals d where d.organization_id = new.organization_id and d.id = new.converted_deal_id;
    -- only a deal made in this transaction (convert_lead's): a link to an older deal (a merge) queues no stale events
    if v_deal.id is null or v_deal.deleted_at is not null or v_deal.created_at <> now() then
      return null;
    end if;
    select l.id into v_first from public.leads l
     where l.organization_id = new.organization_id and l.converted_deal_id = v_deal.id
       and (l.meta_lead_id is not null or l.gclid is not null)
     order by l.converted_at nulls last, l.id
     limit 1;
    if v_first is distinct from new.id then
      return null;
    end if;
    for v_mapping in
      select * from public.ad_event_mappings m
       where m.organization_id = new.organization_id and m.is_active
         and ((m.trigger_kind = 'deal_stage' and m.stage_id = v_deal.stage_id)
              or (m.trigger_kind = 'deal_won' and v_deal.status = 'won'))
       order by m.platform, m.id
    loop
      perform app.ad_event_queue(new.organization_id, v_mapping, new.id, v_deal.id);
    end loop;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'ad event not queued for converted lead % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.ad_events_lead_converted() from public, anon, authenticated, service_role;

create or replace trigger leads_ad_events_convert after update of converted_deal_id on public.leads
  for each row when (new.converted_deal_id is not null and old.converted_deal_id is distinct from new.converted_deal_id)
  execute function app.ad_events_lead_converted();

create or replace trigger deals_ad_events_insert after insert on public.deals
  for each row execute function app.ad_events_deal();
create or replace trigger deals_ad_events_update after update of stage_id, status on public.deals
  for each row when (old.stage_id is distinct from new.stage_id or old.status is distinct from new.status)
  execute function app.ad_events_deal();

-- ----------------------------------------------------------------------------
-- The worker's calls (service_role, the job's live lease)
-- ----------------------------------------------------------------------------
-- the job of the lease, locked; null when the lease is not live or the job is not of the kind
create or replace function app.ad_job(p_job uuid, p_lease uuid, p_kind text) returns app.jobs
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> p_kind or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() or not app.job_payload_ok(p_kind, v_job.payload) then
    return null;
  end if;
  return v_job;
end;
$$;
revoke all on function app.ad_job(uuid, uuid, text) from public, anon, authenticated, service_role;

-- why the event cannot be sent now (null = it can)
create or replace function app.ad_event_refusal(p_event app.ad_events) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_mapping public.ad_event_mappings;
  v_lead public.leads;
  v_email text;
  v_phone text;
  v_contact public.contacts;
begin
  if not app.org_writable(p_event.organization_id) then
    return 'business_off';
  end if;
  if not app.org_has_feature(p_event.organization_id, 'ad_platforms') then
    return 'feature_off';
  end if;
  -- PRV-05: sending pauses while the business is in sensitive mode
  if app.org_sensitive_mode(p_event.organization_id) then
    return 'sensitive_mode';
  end if;
  if not app.ad_conversions_on(p_event.organization_id) then
    return 'off';
  end if;
  if not app.ad_provider_usable() then
    return 'no_provider';
  end if;
  select * into v_mapping from public.ad_event_mappings m where m.organization_id = p_event.organization_id and m.id = p_event.mapping_id;
  if v_mapping.id is null or not v_mapping.is_active or v_mapping.platform <> p_event.platform
     or v_mapping.trigger_kind <> p_event.trigger_kind
     or coalesce(v_mapping.status_id, v_mapping.stage_id) is distinct from p_event.target_id then
    return 'mapping_off';
  end if;
  select * into v_lead from public.leads l where l.organization_id = p_event.organization_id and l.id = p_event.lead_id;
  if v_lead.id is null or v_lead.deleted_at is not null then
    return 'record_gone';
  end if;
  if p_event.deal_id is not null
     and not exists (select 1 from public.deals d where d.organization_id = p_event.organization_id and d.id = p_event.deal_id
                        and d.deleted_at is null) then
    return 'record_gone';
  end if;
  if (p_event.platform = 'meta' and v_lead.meta_lead_id is null) or (p_event.platform = 'google' and v_lead.gclid is null) then
    return 'no_identifier';
  end if;
  -- Meta takes CRM events up to 7 days late; Google offline conversions up to 60 days after the click (the lead)
  if (p_event.platform = 'meta' and p_event.occurred_at < now() - interval '7 days')
     or (p_event.platform = 'google' and v_lead.created_at < now() - interval '60 days') then
    return 'stale_event';
  end if;
  if app.ad_account(p_event.organization_id, p_event.platform) is null then
    return 'connection';
  end if;
  -- an address the business blocked, or that opted out, on any channel: the person is never reported (null = cannot check).
  -- app.consent_suppressed reads the blocklist's 'all' entries beside the channel's own.
  v_email := nullif(lower(btrim(v_lead.email)), '');
  v_phone := nullif(v_lead.phone_e164, '');
  if v_email is not null and coalesce(app.consent_suppressed(p_event.organization_id, 'email', v_email), true) then
    return 'consent';
  end if;
  if v_phone is not null
     and (coalesce(app.consent_suppressed(p_event.organization_id, 'sms', v_phone), true)
          or coalesce(app.consent_suppressed(p_event.organization_id, 'whatsapp', v_phone), true)
          or coalesce(app.consent_suppressed(p_event.organization_id, 'phone', v_phone), true)) then
    return 'consent';
  end if;
  -- the lead's own record, on any channel (also a lead with no address, which goes with its platform identifier only)
  if exists (select 1 from unnest(array['email', 'sms', 'whatsapp', 'phone']) c(channel)
              where app.consent_state_of(p_event.organization_id, c.channel, null, v_lead.id, null) in ('out', 'blocked')) then
    return 'consent';
  end if;
  -- the customer the lead became: the converted contact's record and its current addresses, on every event (an opt-out
  -- written on the contact after the conversion holds); for a deal's event also the deal's own contact (opt-outs only:
  -- the safe side)
  if v_lead.converted_contact_id is not null or p_event.deal_id is not null then
    for v_contact in
      select c.* from public.contacts c
       where c.organization_id = p_event.organization_id
         and c.id in (v_lead.converted_contact_id,
                      (select d.contact_id from public.deals d
                        where p_event.deal_id is not null
                          and d.organization_id = p_event.organization_id and d.id = p_event.deal_id))
    loop
      if exists (select 1 from unnest(array['email', 'sms', 'whatsapp', 'phone']) c(channel)
                  where app.consent_state_of(p_event.organization_id, c.channel, null, null, v_contact.id) in ('out', 'blocked')) then
        return 'consent';
      end if;
      v_email := nullif(lower(btrim(v_contact.email)), '');
      v_phone := nullif(v_contact.phone_e164, '');
      if v_email is not null and coalesce(app.consent_suppressed(p_event.organization_id, 'email', v_email), true) then
        return 'consent';
      end if;
      if v_phone is not null
         and (coalesce(app.consent_suppressed(p_event.organization_id, 'sms', v_phone), true)
              or coalesce(app.consent_suppressed(p_event.organization_id, 'whatsapp', v_phone), true)
              or coalesce(app.consent_suppressed(p_event.organization_id, 'phone', v_phone), true)) then
        return 'consent';
      end if;
    end loop;
  end if;
  -- owner (792) ב: only with a recorded marketing grant of the SAME person whose identifier is sent: the lead itself or
  -- the contact it was converted into (the deal's contact counts only when it is that contact); any channel; a null
  -- (cannot check) is not a grant
  if not exists (
    select 1
      from (select v_lead.email as email, v_lead.phone_e164 as phone
            union all
            select c.email, c.phone_e164 from public.contacts c
             where c.organization_id = p_event.organization_id and c.id = v_lead.converted_contact_id) a

     cross join lateral (values ('email', a.email), ('sms', a.phone), ('whatsapp', a.phone), ('phone', a.phone)) ch(channel, address)
     where nullif(btrim(ch.address), '') is not null
       and app.consent_granted(p_event.organization_id, ch.channel, ch.address) is true) then
    return 'no_consent';
  end if;
  return null;
end;
$$;
revoke all on function app.ad_event_refusal(app.ad_events) from public, anon, authenticated, service_role;

create or replace function public.ad_event_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_event app.ad_events;
  v_lead public.leads;
  v_code text;
  v_account uuid;
  v_external text;
  v_secret text;
  v_value bigint;
begin
  v_job := app.ad_job(p_job, p_lease, 'ads.event');
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_event from app.ad_events e
   where e.id = (v_job.payload ->> 'event_id')::uuid and e.organization_id = v_job.organization_id
   for update;
  -- the record went (purge): its event with it
  if v_event.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_event.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_event.state <> 'queued' then
    return jsonb_build_object('refused', 'finished');
  end if;
  v_code := app.ad_event_refusal(v_event);
  if v_code is not null then
    update app.ad_events e set state = 'refused', code = v_code, done_at = now() where e.id = v_event.id;
    return jsonb_build_object('refused', v_code);
  end if;
  select * into v_lead from public.leads l where l.organization_id = v_event.organization_id and l.id = v_event.lead_id;
  v_account := app.ad_account(v_event.organization_id, v_event.platform);
  select i.external_id, s.ciphertext into v_external, v_secret
    from public.integrations i
    join app.integration_secrets s on s.organization_id = i.organization_id and s.integration_id = i.id
   where i.organization_id = v_event.organization_id and i.id = v_account;
  if v_event.trigger_kind in ('deal_stage', 'deal_won') then
    select d.amount_agorot into v_value from public.deals d
     where d.organization_id = v_event.organization_id and d.id = v_event.deal_id;
  end if;
  update app.ad_events e set lease_id = p_lease, integration_id = v_account where e.id = v_event.id;
  return jsonb_build_object(
    'event_id', v_event.id,
    'platform', v_event.platform,
    'event_name', v_event.event_name,
    'event_time', floor(extract(epoch from v_event.occurred_at))::bigint,
    'identifier', case v_event.platform when 'meta' then v_lead.meta_lead_id else v_lead.gclid end,
    'value_agorot', v_value,
    'currency', 'ILS',
    -- ADS-05: a lead marked not relevant goes with the fixed stage code 'disqualified', never the reason's text (the
    -- managed list's names are typed by the business)
    'stage', case when v_event.trigger_kind = 'lead_disqualified' then 'disqualified' end,
    'integration_id', v_account,
    'external_id', v_external,
    'secret', v_secret);
end;
$$;
revoke all on function public.ad_event_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ad_event_claim(uuid, uuid) to service_role;

create or replace function public.ad_event_record(p_job uuid, p_lease uuid, p_outcome text, p_code text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_event app.ad_events;
  v_code text;
begin
  v_job := app.ad_job(p_job, p_lease, 'ads.event');
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_event from app.ad_events e
   where e.id = (v_job.payload ->> 'event_id')::uuid and e.organization_id = v_job.organization_id
   for update;
  if v_event.id is null or v_event.state <> 'queued' then
    return jsonb_build_object('status', 'finished');
  end if;
  if v_event.lease_id is distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  if p_outcome = 'sent' then
    update app.ad_events e set state = 'sent', code = null, done_at = now() where e.id = v_event.id;
    -- the platform took the event with this connection's token: the account is proven
    if v_event.integration_id is not null then
      perform app.ad_account_verify(v_event.organization_id, v_event.integration_id);
    end if;
    return jsonb_build_object('status', 'sent');
  elsif p_outcome = 'failed' then
    v_code := case when p_code ~ '^[a-z_]{1,40}$' then p_code else 'provider' end;
    update app.ad_events e set state = 'failed', code = v_code, done_at = now() where e.id = v_event.id;
    return jsonb_build_object('status', 'failed', 'code', v_code);
  elsif p_outcome = 'retry' then
    if v_job.attempts >= app.job_max_attempts() then
      update app.ad_events e set state = 'failed', code = 'provider', done_at = now() where e.id = v_event.id;
      return jsonb_build_object('status', 'failed', 'code', 'provider');
    end if;
    return jsonb_build_object('status', 'retry');
  end if;
  return jsonb_build_object('refused', 'invalid');
end;
$$;
revoke all on function public.ad_event_record(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ad_event_record(uuid, uuid, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- The daily spend pull
-- ----------------------------------------------------------------------------
-- why the pull cannot run now (null = it can)
create or replace function app.ad_spend_refusal(p_pull app.ad_spend_pulls) returns text
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.org_writable(p_pull.organization_id) then
    return 'business_off';
  end if;
  if not app.org_has_feature(p_pull.organization_id, 'ad_platforms') then
    return 'feature_off';
  end if;
  if not coalesce((select s.spend_on from public.ad_platform_settings s where s.organization_id = p_pull.organization_id), false) then
    return 'off';
  end if;
  if not app.ad_provider_usable() then
    return 'no_provider';
  end if;
  if app.ad_account(p_pull.organization_id, p_pull.platform) is distinct from p_pull.integration_id then
    return 'connection';
  end if;
  return null;
end;
$$;
revoke all on function app.ad_spend_refusal(app.ad_spend_pulls) from public, anon, authenticated, service_role;

create or replace function public.ad_spend_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.ad_spend_pulls;
  v_code text;
  v_external text;
  v_secret text;
begin
  v_job := app.ad_job(p_job, p_lease, 'ads.spend');
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_pull from app.ad_spend_pulls p
   where p.id = (v_job.payload ->> 'pull_id')::uuid and p.organization_id = v_job.organization_id
   for update;
  if v_pull.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_pull.state <> 'queued' then
    return jsonb_build_object('refused', 'finished');
  end if;
  v_code := app.ad_spend_refusal(v_pull);
  if v_code is not null then
    update app.ad_spend_pulls p set state = 'refused', code = v_code, done_at = now() where p.id = v_pull.id;
    return jsonb_build_object('refused', v_code);
  end if;
  select i.external_id, s.ciphertext into v_external, v_secret
    from public.integrations i
    join app.integration_secrets s on s.organization_id = i.organization_id and s.integration_id = i.id
   where i.organization_id = v_pull.organization_id and i.id = v_pull.integration_id;
  return jsonb_build_object(
    'pull_id', v_pull.id,
    'platform', v_pull.platform,
    'day', v_pull.day,
    'integration_id', v_pull.integration_id,
    'external_id', v_external,
    'secret', v_secret);
end;
$$;
revoke all on function public.ad_spend_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ad_spend_claim(uuid, uuid) to service_role;

-- the rows a provider answered: at most 1,000 campaigns, each {campaign_ref, campaign_name, cost_agorot}; null = malformed
create or replace function app.ad_spend_rows_ok(p_rows jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_rows) = 'array' and jsonb_array_length(p_rows) <= 1000
     and coalesce((select bool_and(
           jsonb_typeof(r) = 'object'
           and (select count(*) from jsonb_object_keys(r)) = 3
           and jsonb_typeof(r -> 'campaign_ref') = 'string' and (r ->> 'campaign_ref') ~ '^[A-Za-z0-9._:-]{1,100}$'
           and jsonb_typeof(r -> 'campaign_name') = 'string'
           and char_length(btrim(r ->> 'campaign_name')) between 1 and 200 and (r ->> 'campaign_name') !~ '[[:cntrl:]]'
           and jsonb_typeof(r -> 'cost_agorot') = 'number'
           and (r ->> 'cost_agorot') ~ '^[0-9]{1,12}$' and (r ->> 'cost_agorot')::bigint <= 100000000000)
         from jsonb_array_elements(p_rows) r), true)
     and (select count(*) from jsonb_array_elements(p_rows) r) = (select count(distinct r ->> 'campaign_ref') from jsonb_array_elements(p_rows) r)
$$;
revoke all on function app.ad_spend_rows_ok(jsonb) from public, anon, authenticated, service_role;

create or replace function public.ad_spend_record(p_job uuid, p_lease uuid, p_outcome text, p_rows jsonb default null,
                                                  p_code text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.ad_spend_pulls;
  v_code text;
  v_n integer;
  v_account_ref text;
begin
  v_job := app.ad_job(p_job, p_lease, 'ads.spend');
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_pull from app.ad_spend_pulls p
   where p.id = (v_job.payload ->> 'pull_id')::uuid and p.organization_id = v_job.organization_id
   for update;
  if v_pull.id is null or v_pull.state <> 'queued' then
    return jsonb_build_object('status', 'finished');
  end if;
  if p_outcome = 'pulled' then
    -- the connection is still the business's usable account (not disconnected, replaced or verified elsewhere)
    if app.ad_account(v_pull.organization_id, v_pull.platform) is distinct from v_pull.integration_id then
      update app.ad_spend_pulls p set state = 'refused', code = 'connection', done_at = now() where p.id = v_pull.id;
      return jsonb_build_object('status', 'failed', 'code', 'connection');
    end if;
    if p_rows is null or not coalesce(app.ad_spend_rows_ok(p_rows), false) then
      update app.ad_spend_pulls p set state = 'failed', code = 'invalid_rows', done_at = now() where p.id = v_pull.id;
      return jsonb_build_object('status', 'failed', 'code', 'invalid_rows');
    end if;
    select i.external_id into v_account_ref from public.integrations i
     where i.organization_id = v_pull.organization_id and i.id = v_pull.integration_id;
    insert into public.ad_spend_days (organization_id, platform, integration_id, account_ref, day, campaign_ref, campaign_name, cost_agorot)
    select v_pull.organization_id, v_pull.platform, v_pull.integration_id, v_account_ref, v_pull.day,
           r ->> 'campaign_ref', btrim(r ->> 'campaign_name'), (r ->> 'cost_agorot')::bigint
      from jsonb_array_elements(p_rows) r
    on conflict (organization_id, platform, campaign_ref, day) do update
      set campaign_name = excluded.campaign_name, cost_agorot = excluded.cost_agorot,
          integration_id = excluded.integration_id, account_ref = excluded.account_ref, updated_at = now();
    get diagnostics v_n = row_count;
    -- a pull of a day replaces its figures: a campaign of THIS AD ACCOUNT no longer in the answer goes to 0 (never a row
    -- removal), also rows an earlier connection of the same account pulled (account_ref is kept when the connection
    -- goes); another account's rows are never touched. The key stays (business, platform, campaign id, day): a campaign
    -- id belongs to one ad account on its platform, so the same account connected again updates its own rows instead
    -- of counting a day twice.
    update public.ad_spend_days a set cost_agorot = 0, updated_at = now()
     where a.organization_id = v_pull.organization_id and a.platform = v_pull.platform and a.day = v_pull.day
       and (a.integration_id = v_pull.integration_id or a.account_ref = v_account_ref)
       and a.cost_agorot <> 0
       and not exists (select 1 from jsonb_array_elements(p_rows) r where r ->> 'campaign_ref' = a.campaign_ref);
    update app.ad_spend_pulls p set state = 'done', code = null, rows_kept = v_n, done_at = now() where p.id = v_pull.id;
    -- the platform answered with this connection's token: the account is proven
    perform app.ad_account_verify(v_pull.organization_id, v_pull.integration_id);

    return jsonb_build_object('status', 'done', 'rows', v_n);
  elsif p_outcome = 'failed' then
    v_code := case when p_code ~ '^[a-z_]{1,40}$' then p_code else 'provider' end;
    update app.ad_spend_pulls p set state = 'failed', code = v_code, done_at = now() where p.id = v_pull.id;
    return jsonb_build_object('status', 'failed', 'code', v_code);
  elsif p_outcome = 'retry' then
    if v_job.attempts >= app.job_max_attempts() then
      update app.ad_spend_pulls p set state = 'failed', code = 'provider', done_at = now() where p.id = v_pull.id;
      return jsonb_build_object('status', 'failed', 'code', 'provider');
    end if;
    return jsonb_build_object('status', 'retry');
  end if;
  return jsonb_build_object('refused', 'invalid');
end;
$$;
revoke all on function public.ad_spend_record(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ad_spend_record(uuid, uuid, text, jsonb, text) to service_role;

-- Ends events and pulls whose job ended without them (job_ended), so a pull's day can be pulled again and the settings
-- screen's counts settle. Run first by every pg_cron 'crm-ad-spend-pull' (hourly), whether or not a worker asked.
create or replace function app.sweep_ad_jobs() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events integer;
  v_pulls integer;
begin
  update app.ad_events e set state = 'failed', code = 'job_ended', done_at = now()
   where e.state = 'queued' and e.created_at < now() - interval '1 hour'
     and not exists (select 1 from app.jobs j where j.id = e.job_id and j.status in ('queued', 'running', 'failed'));
  get diagnostics v_events = row_count;
  update app.ad_spend_pulls p set state = 'failed', code = 'job_ended', done_at = now()
   where p.state = 'queued' and p.created_at < now() - interval '1 hour'
     and not exists (select 1 from app.jobs j where j.id = p.job_id and j.status in ('queued', 'running', 'failed'));
  get diagnostics v_pulls = row_count;
  return v_events + v_pulls;
end;
$$;
revoke all on function app.sweep_ad_jobs() from public, anon, authenticated, service_role;

-- pg_cron 'crm-ad-spend-pull' (hourly but 00 and 02 UTC): first app.sweep_ad_jobs(); then, for every live connected account of a writable business with the key and spend_on,
-- from 06:00 in the business zone, only while a worker asked for the kind in the last day, each of the last 7 days
-- (D-1..D-7 in the business zone) that needs a pull and has none queued:
--   * D-1..D-3: no pull of it ended done today (the business's day), so each is pulled once a day for 3 days (late changes);
--   * D-4..D-7: no pull of it ever ended done (a missed day);
--   * after failed or refused pulls since its last done one, it waits 1, 2, 4, 8, 16, then 24 hours from the last.
-- At most p_limit pulls queued a run (connections in turn by business and id). p_from_hour: the cron's 06:00 (tests pass 0).
create or replace function app.queue_ad_spend_pulls(p_limit integer default 200, p_from_hour integer default 6) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  r record;
  v_back integer;
  v_day date;
  v_last_done timestamptz;
  v_fails integer;
  v_last_fail timestamptz;
  v_pull uuid;
  v_job uuid;
  v_n integer := 0;
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
begin
  perform app.sweep_ad_jobs();
  if v_limit = 0 then
    return 0;
  end if;
  if not exists (select 1 from app.job_kind_seen s where s.kind = 'ads.spend' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  for r in
    select i.organization_id, i.id, app.ad_platform_of(i.provider) as platform, z.tz,
           (now() at time zone z.tz)::date as today
      from public.integrations i
      join public.organizations o on o.id = i.organization_id
      cross join lateral (select app.intake_zone(o.timezone) as tz) z
      join public.ad_platform_settings s on s.organization_id = i.organization_id and s.spend_on
     where i.provider in ('meta_ads', 'google_ads') and i.status in ('connected', 'error') and i.secret_set_at is not null
       -- the business's usable account only (never one another business holds verified)
       and app.ad_account(i.organization_id, app.ad_platform_of(i.provider)) = i.id
       and extract(hour from now() at time zone z.tz) >= coalesce(p_from_hour, 6)
       and app.org_writable(i.organization_id) and app.org_has_feature(i.organization_id, 'ad_platforms')
     order by i.organization_id, i.id
  loop
    exit when v_n >= v_limit;
    for v_back in 1 .. 7 loop
      exit when v_n >= v_limit;
      v_day := r.today - v_back;
      continue when exists (select 1 from app.ad_spend_pulls p
                             where p.organization_id = r.organization_id and p.integration_id = r.id and p.day = v_day
                               and p.state = 'queued');
      select max(p.created_at) into v_last_done from app.ad_spend_pulls p
       where p.organization_id = r.organization_id and p.integration_id = r.id and p.day = v_day and p.state = 'done';
      -- done already: D-4..D-7 once is enough; D-1..D-3 once per business day
      continue when v_last_done is not null
                and (v_back > 3 or (v_last_done at time zone r.tz)::date >= r.today);
      select count(*), max(p.done_at) into v_fails, v_last_fail from app.ad_spend_pulls p
       where p.organization_id = r.organization_id and p.integration_id = r.id and p.day = v_day
         and p.state in ('failed', 'refused') and (v_last_done is null or p.created_at > v_last_done);
      continue when v_fails > 0
                and v_last_fail > now() - least(interval '1 hour' * power(2, least(v_fails - 1, 5)), interval '24 hours');
      v_pull := null;
      insert into app.ad_spend_pulls (organization_id, integration_id, platform, day)
      values (r.organization_id, r.id, r.platform, v_day)
      on conflict do nothing
      returning id into v_pull;
      if v_pull is not null then
        v_job := app.enqueue_job(r.organization_id, 'ads.spend', jsonb_build_object('pull_id', v_pull));
        update app.ad_spend_pulls p set job_id = v_job where p.id = v_pull;
        v_n := v_n + 1;
      end if;
    end loop;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.queue_ad_spend_pulls(integer, integer) from public, anon, authenticated, service_role;

-- the purge of old event and pull rows lives in the hand-pasted 021524 (it deletes); a no-op until it is there
create or replace function app.run_ad_events_purge() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.purge_ad_events(integer)') is null then
    return 0;
  end if;
  execute 'select app.purge_ad_events($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ad_events_purge() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- every hour but 00 and 02 UTC (test 438's bound: :53 is the one minute with room in the other hours)
    perform cron.schedule('crm-ad-spend-pull', '53 1,3-23 * * *', 'select app.queue_ad_spend_pulls();');
    perform cron.schedule('crm-ad-events-purge', '58 2 * * *', 'select app.run_ad_events_purge();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The business's ad connections whose account another business holds verified (ids of the caller's own business only,
-- never whose): the settings screen's "connected to another business" badge. Owners and admins.
create or replace function public.ad_accounts_taken(p_org uuid) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select array_agg(i.id order by i.id)
      from public.integrations i
     where i.organization_id = p_org and i.provider in ('meta_ads', 'google_ads') and i.verified_at is null
       -- integrations.status is pending | connected | disconnected | error: a disconnected one shows nothing
       and i.status in ('pending', 'connected', 'error')
       and exists (select 1 from public.integrations o
                    where o.provider = i.provider and o.external_id = i.external_id and o.id <> i.id
                      and o.status in ('connected', 'error') and o.verified_at is not null)), '{}'::uuid[]);
end;
$$;
revoke all on function public.ad_accounts_taken(uuid) from public, anon;
grant execute on function public.ad_accounts_taken(uuid) to authenticated;

-- The settings screen's counts (owners and admins; counts and dates only)

-- ----------------------------------------------------------------------------
create or replace function public.ad_platform_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('platform', x.platform, 'state', x.state, 'count', x.n) order by x.platform, x.state)
        from (select e.platform, e.state, count(*) as n from app.ad_events e
               where e.organization_id = p_org and e.created_at > now() - interval '30 days'
               group by e.platform, e.state) x), '[]'::jsonb),
    'refusals', coalesce((
      select jsonb_agg(jsonb_build_object('platform', x.platform, 'code', x.code, 'count', x.n) order by x.n desc, x.code)
        from (select e.platform, e.code, count(*) as n from app.ad_events e
               where e.organization_id = p_org and e.created_at > now() - interval '30 days' and e.code is not null
               group by e.platform, e.code) x), '[]'::jsonb),
    'pulls', coalesce((
      select jsonb_agg(jsonb_build_object('platform', x.platform, 'day', x.day, 'state', x.state, 'code', x.code, 'rows', x.rows_kept)
                       order by x.platform)
        from (select distinct on (p.platform) p.platform, p.day, p.state, p.code, p.rows_kept
                from app.ad_spend_pulls p where p.organization_id = p_org
               order by p.platform, p.day desc, p.created_at desc) x), '[]'::jsonb));
end;
$$;
revoke all on function public.ad_platform_summary(uuid) from public, anon;
grant execute on function public.ad_platform_summary(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The report (ADS-04 + ADS-06): owners and admins, the plan key
-- ----------------------------------------------------------------------------
-- The leads made in the period (a cohort), by their campaign (leads.campaign, else utm_campaign) and ad (utm_content):
-- how many, how many relevant (the business's chosen statuses, owner (793) ג; none chosen = not marked not relevant, and
-- contacted or converted), how many converted into a deal that
-- is won now, and that money; per campaign also the pulled spend of the period's days (a campaign's spend meets its leads
-- by its name, or by its id when the lead's campaign holds the id), cost per lead / relevant lead / deal and ROI.
create or replace function public.report_ad_performance(p_org uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_costs  boolean;
  v_result jsonb;
begin
  if not app.is_admin(p_org) or not app.org_has_feature(p_org, 'ad_platforms') then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > interval '3660 days' then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:range';
  end if;
  v_costs := app.can_view_costs(p_org);

  with zone as (
    select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as tz
  ),
  bounds as (
    select (p_from at time zone z.tz)::date as d_from, (p_to at time zone z.tz)::date as d_to from zone z
  ),
  leads_in as materialized (
    select l.id, l.converted_deal_id,
           coalesce(nullif(btrim(l.campaign), ''), nullif(btrim(l.utm ->> 'utm_campaign'), '')) as campaign,
           nullif(btrim(l.utm ->> 'utm_content'), '') as ad,
           case when l.meta_lead_id is not null or l.fbclid is not null then 'meta'
                when l.gclid is not null then 'google' else 'other' end as platform,
           -- owner (793) ג: the business's chosen statuses; none chosen = the default rule
           case when cardinality(rs.ids) > 0 then l.status_id = any (rs.ids)
                else (coalesce(s.kind::text, 'open') <> 'disqualified' and (l.converted_at is not null or l.last_contacted_at is not null))
           end as relevant
      from public.leads l
      cross join (select coalesce((select a.relevant_status_ids from public.ad_platform_settings a where a.organization_id = p_org),
                                  '{}'::uuid[]) as ids) rs
      left join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id

     where l.organization_id = p_org and l.deleted_at is null and l.created_at >= p_from and l.created_at < p_to
  ),
  spend_rows as materialized (
    select a.campaign_ref, btrim(a.campaign_name) as campaign_name, a.cost_agorot
      from public.ad_spend_days a, bounds b
     where a.organization_id = p_org and a.day >= b.d_from and a.day < b.d_to and v_costs
  ),
  -- one row per campaign id (lower case), its name as the key leads of that id are grouped by; met by one hash join
  spend_keys as materialized (
    select distinct on (lower(r.campaign_ref)) lower(r.campaign_ref) as rkey, lower(r.campaign_name) as ckey
      from spend_rows r order by lower(r.campaign_ref), r.campaign_name
  ),
  lead_rows as materialized (
    select li.campaign, li.ad, li.platform, li.relevant,
           coalesce(k.ckey, lower(li.campaign)) as gkey,
           (d.id is not null) as won, coalesce(d.amount_agorot, 0)::bigint as revenue
      from leads_in li
      left join spend_keys k on k.rkey = lower(li.campaign)

      left join public.deals d on d.organization_id = p_org and d.id = li.converted_deal_id
                              and d.deleted_at is null and d.status = 'won'
  ),
  facts as (
    select gkey, campaign, 1 as leads, relevant::int as relevant, won::int as deals, revenue, 0::bigint as cost from lead_rows
    union all
    select lower(campaign_name), campaign_name, 0, 0, 0, 0::bigint, cost_agorot from spend_rows
  ),
  by_campaign as (
    select f.gkey, min(f.campaign) as campaign, sum(f.leads)::bigint as leads, sum(f.relevant)::bigint as relevant,
           sum(f.deals)::bigint as deals, sum(f.revenue)::bigint as revenue, sum(f.cost)::bigint as cost
      from facts f group by f.gkey
  ),
  by_ad as (
    select min(r.campaign) as campaign, r.ad, count(*)::bigint as leads, count(*) filter (where r.relevant)::bigint as relevant,
           count(*) filter (where r.won)::bigint as deals, sum(r.revenue)::bigint as revenue
      from lead_rows r group by r.gkey, r.ad
  ),
  by_platform as (
    select r.platform, count(*)::bigint as leads, count(*) filter (where r.relevant)::bigint as relevant,
           count(*) filter (where r.won)::bigint as deals, sum(r.revenue)::bigint as revenue
      from lead_rows r group by r.platform
  ),
  totals as (
    select (select count(*) from lead_rows)::bigint as leads,
           (select count(*) from lead_rows where relevant)::bigint as relevant,
           (select count(*) from lead_rows where won)::bigint as deals,
           (select coalesce(sum(revenue), 0) from lead_rows)::bigint as revenue,
           (select coalesce(sum(cost_agorot), 0) from spend_rows)::bigint as cost,
           (select count(*) from spend_rows) as cost_entries
  )
  select jsonb_build_object(
    'allowed', true,
    'costs_shown', v_costs,
    'has_account', exists (select 1 from public.integrations i where i.organization_id = p_org
                            and i.provider in ('meta_ads', 'google_ads') and i.status in ('connected', 'error')),
    'totals', (
      select jsonb_build_object(
        'leads', t.leads, 'relevant', t.relevant, 'deals', t.deals, 'revenue', t.revenue,
        'cost', case when v_costs then t.cost end,
        'cost_entries', case when v_costs then t.cost_entries end,
        'cost_per_lead', case when v_costs and t.leads > 0 and t.cost > 0 then round(t.cost::numeric / t.leads) end,
        'cost_per_relevant', case when v_costs and t.relevant > 0 and t.cost > 0 then round(t.cost::numeric / t.relevant) end,
        'cost_per_deal', case when v_costs and t.deals > 0 and t.cost > 0 then round(t.cost::numeric / t.deals) end,
        'roi', case when v_costs and t.cost > 0 then round((t.revenue - t.cost)::numeric / t.cost, 4) end)
        from totals t),
    'by_campaign', coalesce((
      select jsonb_agg(jsonb_build_object(
               'campaign', r.campaign, 'leads', r.leads, 'relevant', r.relevant, 'deals', r.deals, 'revenue', r.revenue,
               'cost', case when v_costs then r.cost end,
               'cost_per_lead', case when v_costs and r.leads > 0 and r.cost > 0 then round(r.cost::numeric / r.leads) end,
               'cost_per_relevant', case when v_costs and r.relevant > 0 and r.cost > 0 then round(r.cost::numeric / r.relevant) end,
               'cost_per_deal', case when v_costs and r.deals > 0 and r.cost > 0 then round(r.cost::numeric / r.deals) end,
               'roi', case when v_costs and r.cost > 0 then round((r.revenue - r.cost)::numeric / r.cost, 4) end)
             order by r.cost desc, r.leads desc, r.campaign nulls last)
        from (select * from by_campaign order by cost desc, leads desc, campaign nulls last limit 500) r), '[]'::jsonb),
    'by_ad', coalesce((
      select jsonb_agg(jsonb_build_object('campaign', r.campaign, 'ad', r.ad, 'leads', r.leads, 'relevant', r.relevant,
                                          'deals', r.deals, 'revenue', r.revenue)
             order by r.leads desc, r.campaign nulls last, r.ad nulls last)
        from (select * from by_ad order by leads desc, campaign nulls last, ad nulls last limit 500) r), '[]'::jsonb),
    'by_platform', coalesce((
      select jsonb_agg(jsonb_build_object('platform', r.platform, 'leads', r.leads, 'relevant', r.relevant,
                                          'deals', r.deals, 'revenue', r.revenue)
             order by r.platform)
        from by_platform r), '[]'::jsonb))
    into v_result;
  return v_result;
end;
$$;
revoke all on function public.report_ad_performance(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.report_ad_performance(uuid, timestamptz, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- The export of the report: 021258's body plus the key `ad_performance` (owners and admins, the plan key)
-- ----------------------------------------------------------------------------
create or replace function public.log_export(
  p_org uuid,
  p_kind text,
  p_report text,
  p_rows integer,
  p_format text default 'csv'
) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.role_in(p_org);
begin
  if p_kind = 'full' then
    if v_role is distinct from 'owner' then
      raise exception 'the full export is for the owner' using errcode = '42501';
    end if;
  elsif p_kind = 'report' then
    if not app.can_export(p_org) then
      raise exception 'export is for owners, admins, team managers and members with the export permission' using errcode = '42501';
    end if;
    -- the report keys of src/features/reports/definitions.ts; keep the two in step
    if p_report is null or p_report not in ('sources', 'funnel', 'response', 'reps', 'activity', 'forecast', 'lost', 'cycle', 'stuck', 'revenue', 'meetings', 'referrals', 'products', 'categories', 'profit', 'quotes', 'source_revenue', 'debt_aging', 'collection', 'recurring', 'campaign_roi', 'punch_cards', 'recurring_billing', 'ad_performance') then
      raise exception 'invalid export' using errcode = '22023';
    end if;
    -- DLI-06: gross profit carries costs
    if p_report = 'profit' and not app.can_view_costs(p_org) then
      raise exception 'the gross profit report is for those who may see costs' using errcode = '42501';
    end if;
    -- QUO-17: the quotes report belongs to the quotes capability
    if p_report = 'quotes' and not app.org_has_feature(p_org, 'quotes') then
      raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
    end if;
    -- SEG-03 (owner (61) ב): the campaign ROI report belongs to the campaign_costs capability
    if p_report = 'campaign_roi' and not app.org_has_feature(p_org, 'campaign_costs') then
      raise exception 'campaign costs are not in this plan' using errcode = 'P0001', hint = 'feature:campaign_costs';
    end if;
    -- PKG-07: the punch cards report belongs to the punch_cards capability
    if p_report = 'punch_cards' then
      -- owner (118) ב: the report is for owners, admins and managers by role (an export grant alone is not enough)
      if coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin', 'manager') then
        raise exception 'the punch cards report is for owners, admins and managers' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'punch_cards') then
        raise exception 'punch cards are not in this plan' using errcode = 'P0001', hint = 'feature:punch_cards';
      end if;
    end if;
    -- SUB-05 (owner (356) ב): the recurring billing report is for owners, admins and managers by role, with its plan key
    if p_report = 'recurring_billing' then
      if coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin', 'manager') then
        raise exception 'the recurring billing report is for owners, admins and managers' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'recurring_billing') then
        raise exception 'recurring billing is not in this plan' using errcode = 'P0001', hint = 'feature:recurring_billing';
      end if;
    end if;
    -- ADS-04 / ADS-06: the ad performance report is for owners and admins, with its plan key
    if p_report = 'ad_performance' then
      if not app.is_admin(p_org) then
        raise exception 'the ad performance report is for owners and admins' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'ad_platforms') then
        raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
      end if;
    end if;
    -- BAL-03: debt aging is for those who open a ledger (BAL-01's rule), with its three keys
    if p_report = 'debt_aging' then
      if not app.can_record_payments(p_org) then
        raise exception 'debt aging is for those who record payments' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'balances') then
        raise exception 'balances are not in this plan' using errcode = 'P0001', hint = 'feature:balances';
      end if;
      if not (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')) then
        raise exception 'documents and payments are not in this plan' using errcode = 'P0001', hint = 'feature:payments';
      end if;
    end if;
    -- COL-06: the collection report is for those who open the collection screen (BAL-01's rule), with its three keys
    if p_report = 'collection' then
      if not app.can_record_payments(p_org) then
        raise exception 'the collection report is for those who record payments' using errcode = '42501';
      end if;
      if not app.org_has_feature(p_org, 'collection') then
        raise exception 'collection is not in this plan' using errcode = 'P0001', hint = 'feature:collection';
      end if;
      if not (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')) then
        raise exception 'documents and payments are not in this plan' using errcode = 'P0001', hint = 'feature:payments';
      end if;
    end if;
  else
    raise exception 'invalid export' using errcode = '22023';
  end if;
  if p_rows is null or p_rows < 0 or p_rows > 10000000 then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- RPT-02: the file formats of a report export; a PDF only for a report (the full export is a zip)
  if p_format is null or p_format not in ('csv', 'xlsx', 'pdf') or (p_format = 'pdf' and p_kind <> 'report') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  -- RPT-02 (owner, 1 November 2026, answer (4) א): a report's PDF is made on our server for every export, never stored, and
  -- counts one production in max_pdf_per_month (app.pdf_take: limit:max_pdf_per_month, rate:pdf, the 80% notice). Taken in
  -- the same statement as the audit entry, so a refused export counts nothing and leaves no entry.
  if p_format = 'pdf' then
    perform app.pdf_take(p_org);
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (
    p_org, auth.uid(), 'export',
    case p_kind when 'full' then 'full_export' else 'reports' end,
    null,
    jsonb_build_object('kind', p_kind, 'rows', p_rows, 'format', case p_kind when 'full' then 'zip' else p_format end)
      || case when p_kind = 'report' then jsonb_build_object('report', p_report) else '{}'::jsonb end
  );
end;
$$;
revoke all on function public.log_export(uuid, text, text, integer, text) from public, anon;
grant execute on function public.log_export(uuid, text, text, integer, text) to authenticated;
