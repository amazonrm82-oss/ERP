-- =============================================================================
-- WA-02, WA-03, WAB-04 (WhatsApp, part one): a WhatsApp Cloud connection per business and the inbound webhook
-- =============================================================================
-- Owner, 26 November 2026, answer (523) א: built now against a FAKE provider, connected to Meta's Cloud API once Meta
-- approves the app. Owner's answers of 14 December 2026 (DECISIONS.md, 747-752):
--   (747) א the text of a message is kept, read by whoever reads the record, removed with the record (purge, privacy
--         erasure, retention: the rows cascade with it);
--   (748) א a number the business does not know makes a lead through the business's normal distribution (CAP-08), source
--         "WhatsApp" (the default managed source of kind 'whatsapp', made again once per business when missing);
--   (749) ב a number that matches an OPEN lead goes to the open lead first; only without one, to a contact;
--   (750) ב the plan key `whatsapp_inbox` from Basic up (as webhook_intake / lead_distribution): the personal plan now holds
--         false (the hidden free plan already did), basic, pro and business true; it joins app.plan_key_defaults; it is not
--         on the landing page's list until the inbox (MSG-07) is built;
--   (751) the wallet (WA-06) is a separate later branch;
--   (752) א the proof that a business holds a number comes from Meta's Embedded Signup (below).
-- CLAUDE.md hard rule 5, wave 3 use (2) (owner, 26 October 2026, approved): "one inbound webhook per provider, refused
-- before the database and without logging the body when the signature is not valid". The route
-- (src/features/whatsapp/cloud/webhook-server.ts) calls with the service role ONLY public.whatsapp_inbound(); no table is
-- read or written directly.
--
-- * public.integrations takes provider 'whatsapp_cloud' (INT-02's table and envelope; external_id = Meta's phone number id,
--   digits). The access token is encrypted in the app and stored only through public.integration_secret_set (unchanged; its
--   envelope is bound to business, connection and phone number id). config holds the WABA id and the display number.
--   A person adds a connection only with `whatsapp_inbox` and within max_whatsapp_numbers (trigger
--   integrations_whatsapp_check; app.integrations_check and integration_secret_set, pinned by test 305, are unchanged).
-- * FAIL CLOSED on number ownership (owner question 752): nothing a person writes proves the business holds the number (a
--   person could write a connection through the API with any number id). The proof is the existing server-only column
--   integrations.verified_at (no client grant; app.integrations_check clears it on a person's insert), and NOTHING in this
--   branch sets it for a WhatsApp connection. Owner (752) א: the future Meta Embedded Signup exchange (a token Meta issues to
--   our server for the business's number) sets it, in its own reviewed migration. Until then:
--   - public.whatsapp_inbound takes a number's messages only for a LIVE (connected or error) AND VERIFIED connection; an
--     unverified one answers `not_taken` and stores nothing;
--   - the cross-business uniqueness (integrations_whatsapp_number_live) covers only verified live connections, so an
--     unverified connection never blocks or claims another business's number, and several businesses may hold the same
--     unverified number id.
-- * public.whatsapp_messages: the TEXT of a WhatsApp message (747 א), one row per public.messages row of channel
--   'whatsapp' (composite FK, cascade), on the same lead or contact (composite FKs, cascade: purge, erasure, retention and
--   person erasure take it). Read by whoever reads the record (the activities rule, as public.messages); NO client writes;
--   not audited (the text never enters audit_log). A merge moves it with the messages (app.merge_whatsapp_messages on the
--   `merged` entry, as app.merge_messages).
-- * public.whatsapp_inbound(phone_number_id, messages, statuses) (definer, service_role only): finds the business by the
--   live connection of the number; refuses (stores nothing) when the business lacks `whatsapp_inbox` or takes no leads
--   (app.org_takes_leads: cancelled, deleted or waiting for deletion); limits 6,000 items a minute in total and 600 a
--   minute per business (app.whatsapp_inbound_counts), then {rate_limited: true} and Meta sends the post again. Each
--   message in its own exception block (one bad entry never fails the post): deduped by the provider message id (unique
--   per business and provider on public.messages), the sender's number E.164 matched under a per-sender advisory lock to a
--   open lead (leads module on), else a live contact (its primary phone or a CON-01 further phone), else a new lead
--   through public.intake_submit with the business's own server-made form of kind 'whatsapp' (made once by
--   app.whatsapp_intake_form; CAP-08 distribution, lead_new notices, the WhatsApp source, the leads-off contact path, all
--   intake_submit's own rules). A reaction or a system message from an unknown number makes nothing. Statuses
--   (sent/delivered/read/failed) settle an OUTBOUND public.messages row of the same provider id, never backwards.
-- * WAB-04: the first message of a click-to-WhatsApp ad carries `referral`: a NEW lead gets it as its attribution through
--   intake_submit (utm_source whatsapp, utm_medium ctwa, utm_campaign = the ad's headline, utm_content = the ad id,
--   ctwa_clid, referrer = the ad's source url, cleaned by app.intake_attribution); a matched existing record moves only its
--   LAST source (SEG-02's app.attribution_touch, which fills the first source only while it is empty: DQL-04).
-- * forms take kind 'whatsapp' (one per business, made only by the server; app.guard_form, 021450's body plus the
--   whatsapp branch; a person never changes or removes one: forms_whatsapp_lock).
--
-- New check constraints are added NOT VALID here and validated in 021491 (RVW-136). No destructive statements, no
-- `delete from`, no escaped code points; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key (750) א
-- ----------------------------------------------------------------------------
-- (750) ב from Basic up: personal false, basic / pro / business true (the hidden free plan already holds false); read by
-- tests/unit/plan-keys.test.ts
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "whatsapp_inbox": false } },
  "basic": { "limits": {}, "features": { "whatsapp_inbox": true } },
  "pro": { "limits": {}, "features": { "whatsapp_inbox": true } },
  "business": { "limits": {}, "features": { "whatsapp_inbox": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));
-- the value of a wave 2 key that a plan does not hold: the most restrictive (021450's body plus whatsapp_inbox)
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
    "whatsapp_inbox": false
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
-- The connection: provider 'whatsapp_cloud' on public.integrations
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.integrations'::regclass
                  and conname = 'integrations_provider_check' and pg_get_constraintdef(oid) like '%whatsapp_cloud%') then
    alter table public.integrations drop constraint if exists integrations_provider_check;
    alter table public.integrations add constraint integrations_provider_check
      check (provider in ('meta_lead_ads', 'whatsapp_cloud')) not valid;
  end if;
end;
$$;

-- one VERIFIED live connection per phone number id across businesses: the webhook names a number (an unverified
-- connection blocks nobody; question 752)
create unique index if not exists integrations_whatsapp_number_live
  on public.integrations (external_id)
  where provider = 'whatsapp_cloud' and status in ('connected', 'error') and verified_at is not null;

-- A new WhatsApp connection: a phone number id of digits, the plan key, and max_whatsapp_numbers. Definer (it counts the
-- business's connections under a lock); every writer, the outsider guard first (RVW-23).
create or replace function app.integrations_whatsapp_check() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit numeric;
  v_count bigint;
begin
  if new.provider is distinct from 'whatsapp_cloud' then
    return new;
  end if;
  -- a caller the write policy refuses gets RLS's plain 42501, never this business's plan
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if new.external_id is null or new.external_id !~ '^[0-9]{1,40}$' then
    raise exception 'a WhatsApp phone number id is digits' using errcode = 'P0001', hint = 'integration:phone_number_id';
  end if;
  if not app.org_has_feature(new.organization_id, 'whatsapp_inbox') then
    raise exception 'WhatsApp is not included in this plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_numbers:' || new.organization_id::text, 0));
  v_limit := app.org_limit(new.organization_id, 'max_whatsapp_numbers');
  if v_limit is not null then
    select count(*) into v_count from public.integrations i
     where i.organization_id = new.organization_id and i.provider = 'whatsapp_cloud' and i.id <> new.id;
    if v_count + 1 > v_limit then
      raise exception 'plan limit reached (max_whatsapp_numbers = %)', v_limit
        using errcode = 'P0001', hint = 'limit:max_whatsapp_numbers';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.integrations_whatsapp_check() from public, anon, authenticated, service_role;

create or replace trigger integrations_whatsapp_check before insert on public.integrations
  for each row execute function app.integrations_whatsapp_check();

-- ----------------------------------------------------------------------------
-- The source "WhatsApp", found by kind (the default managed source), made again once when missing
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_lead_source(p_org uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_source uuid;
begin
  if p_org is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_source:' || p_org::text, 0));
  select s.id into v_source from public.lead_sources s
   where s.organization_id = p_org
     and (s.kind = 'whatsapp' or btrim(s.name) = 'WhatsApp')
   order by s.is_active desc, (s.kind = 'whatsapp') desc, s.created_at
   limit 1;
  if v_source is null then
    insert into public.lead_sources (organization_id, name, kind)
    values (p_org, 'WhatsApp', 'whatsapp')
    returning id into v_source;
  end if;
  return v_source;
end;
$$;
revoke all on function app.whatsapp_lead_source(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The business's intake form of kind 'whatsapp' (made by the server only)
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_kind_check'
                  and pg_get_constraintdef(oid) like '%''whatsapp''%') then
    alter table public.forms drop constraint if exists forms_kind_check;
    alter table public.forms add constraint forms_kind_check
      check (kind in ('form', 'webhook', 'card', 'widget', 'meta', 'page', 'whatsapp')) not valid;
  end if;
end;
$$;
create unique index if not exists forms_whatsapp_one on public.forms (organization_id) where kind = 'whatsapp';

-- app.guard_form: 021450's body plus the whatsapp branch (a WhatsApp form is made only by app.whatsapp_intake_form)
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

-- A person never changes or removes the WhatsApp form (the business's own deletion cascades past it)
create or replace function app.forms_whatsapp_lock() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and old.kind = 'whatsapp' then
    raise exception 'the WhatsApp form is kept by the system' using errcode = 'P0001', hint = 'form:whatsapp';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function app.forms_whatsapp_lock() from public, anon, authenticated;

create or replace trigger forms_whatsapp_lock before update or delete on public.forms
  for each row execute function app.forms_whatsapp_lock();

-- The token of the business's WhatsApp form, made once (round robin: the business's normal distribution, CAP-08); its
-- source follows the business's "WhatsApp" entry. Definer, no grants.
create or replace function app.whatsapp_intake_form(p_org uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_form uuid;
  v_token text;
  v_source uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_form:' || p_org::text, 0));
  v_source := app.whatsapp_lead_source(p_org);
  select f.id, f.token into v_form, v_token from public.forms f
   where f.organization_id = p_org and f.kind = 'whatsapp';
  perform set_config('app.whatsapp_form', 'on', true);
  if v_form is null then
    insert into public.forms (organization_id, kind, name, title, assign_mode, source_id, is_active)
    values (p_org, 'whatsapp', 'WhatsApp', 'WhatsApp', 'round_robin', v_source, true)
    returning id, token into v_form, v_token;
  else
    update public.forms f set source_id = v_source, is_active = true
     where f.organization_id = p_org and f.id = v_form
       and (f.source_id is distinct from v_source or not f.is_active);
  end if;
  perform set_config('app.whatsapp_form', '', true);
  return v_token;
end;
$$;
revoke all on function app.whatsapp_intake_form(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The text of a WhatsApp message (747 א)
-- ----------------------------------------------------------------------------
create table if not exists public.whatsapp_messages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  message_id      uuid not null,
  lead_id         uuid,
  contact_id      uuid,
  direction       text not null,
  message_type    text not null,
  body            text,
  occurred_at     timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint whatsapp_messages_message_unique unique (organization_id, message_id),
  constraint whatsapp_messages_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint whatsapp_messages_direction check (direction in ('inbound', 'outbound')),
  constraint whatsapp_messages_type check (message_type in (
    'text', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'contacts', 'interactive', 'button',
    'reaction', 'order', 'system', 'unsupported', 'other')),
  constraint whatsapp_messages_body check (body is null or char_length(body) between 1 and 4096),
  constraint whatsapp_messages_message_fk foreign key (organization_id, message_id)
    references public.messages (organization_id, id) on delete cascade,
  constraint whatsapp_messages_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint whatsapp_messages_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);

comment on table public.whatsapp_messages is
  'WA-03 (747 א): the text of a WhatsApp message kept with its public.messages row; read by whoever reads the record; server writes only; not audited';

-- full indexes, so they also cover the foreign keys (test 130); the timeline reads by message
create index if not exists whatsapp_messages_lead_idx on public.whatsapp_messages (organization_id, lead_id, occurred_at desc);
create index if not exists whatsapp_messages_contact_idx on public.whatsapp_messages (organization_id, contact_id, occurred_at desc);

alter table public.whatsapp_messages enable row level security;
revoke all on public.whatsapp_messages from anon, authenticated;
grant select on public.whatsapp_messages to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'whatsapp_messages' and policyname = 'whatsapp_messages_select') then
    -- the rule of messages_select (and activities_select): whoever reads the lead or contact
    create policy whatsapp_messages_select on public.whatsapp_messages for select to authenticated
      using (app.is_member(organization_id)
             and app.can_read_activity_subject(lead_id, contact_id, null, null));
  end if;
end;
$$;

create or replace trigger whatsapp_messages_touch before update on public.whatsapp_messages
  for each row execute function app.touch_row();

-- Merge: the duplicate's texts go to the kept record with its messages (before the duplicate is deleted)
create or replace function app.merge_whatsapp_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null and v_merged <> new.lead_id then
    update public.whatsapp_messages w set lead_id = new.lead_id
     where w.organization_id = new.organization_id and w.lead_id = v_merged;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.whatsapp_messages w set contact_id = new.contact_id
     where w.organization_id = new.organization_id and w.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_whatsapp_messages() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_whatsapp_messages after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_whatsapp_messages();

-- ----------------------------------------------------------------------------
-- The webhook's limits (schema app: no grants, RLS on, no policies)
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_inbound_counts (
  scope   text primary key check (scope = 'all' or scope ~ '^org:[0-9a-f-]{36}$'),
  minute  timestamptz not null,
  n       integer not null
);
alter table app.whatsapp_inbound_counts enable row level security;
revoke all on app.whatsapp_inbound_counts from public, anon, authenticated, service_role;

-- counts p_n in this minute for the scope; false once over the cap
create or replace function app.whatsapp_inbound_take(p_scope text, p_n integer, p_cap integer) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_n integer;
begin
  insert into app.whatsapp_inbound_counts as c (scope, minute, n) values (p_scope, v_minute, p_n)
  on conflict (scope) do update
    set minute = excluded.minute, n = case when c.minute = excluded.minute then c.n + excluded.n else excluded.n end
  returning n into v_n;
  return v_n <= p_cap;
end;
$$;
revoke all on function app.whatsapp_inbound_take(text, integer, integer) from public, anon, authenticated, service_role;

-- A short text of the provider's: control characters (but line breaks and tabs) removed, cut, empty = null
create or replace function app.whatsapp_text(p_value jsonb, p_max integer) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(p_value #>> '{}', '[[:cntrl:]]', ' ', 'g'), p_max)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.whatsapp_text(jsonb, integer) from public, anon, authenticated, service_role;

-- The body of a message: line breaks kept, other control characters removed, at most 4,096 characters
create or replace function app.whatsapp_body(p_value jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(p_value #>> '{}', '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]', '', 'g'), 4096)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.whatsapp_body(jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The webhook's one function
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_inbound(p_phone_number_id text, p_messages jsonb, p_statuses jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_messages jsonb := case when jsonb_typeof(p_messages) = 'array' then p_messages else '[]'::jsonb end;
  v_statuses jsonb := case when jsonb_typeof(p_statuses) = 'array' then p_statuses else '[]'::jsonb end;
  v_n integer;
  v_org uuid;
  v_leads_on boolean;
  v_item jsonb;
  v_id text;
  v_from text;
  v_e164 text;
  v_type text;
  v_body text;
  v_name text;
  v_at timestamptz;
  v_ref jsonb;
  v_utm jsonb;
  v_attr jsonb;
  v_headline text;
  v_contact uuid;
  v_lead uuid;
  v_message uuid;
  v_token text;
  v_result jsonb;
  v_state text;
  v_hint text;
  v_received integer := 0;
  v_duplicates integer := 0;
  v_ignored integer := 0;
  v_retry integer := 0;
  v_failed integer := 0;
  v_settled integer := 0;
begin
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{1,40}$' then
    return jsonb_build_object('refused', 'number');
  end if;
  v_n := jsonb_array_length(v_messages) + jsonb_array_length(v_statuses);
  if v_n > 500 then
    return jsonb_build_object('refused', 'items');
  end if;
  if v_n = 0 then
    return jsonb_build_object('status', 'ok', 'received', 0);
  end if;
  if not app.whatsapp_inbound_take('all', v_n, 6000) then
    return jsonb_build_object('rate_limited', true);
  end if;

  -- only a live AND verified connection takes a number's messages (fail closed, question 752)
  select i.organization_id into v_org from public.integrations i
   where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')
     and i.verified_at is not null;
  if v_org is null then
    if exists (select 1 from public.integrations i
                where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')) then
      return jsonb_build_object('status', 'not_taken');
    end if;
    return jsonb_build_object('status', 'unknown_number');
  end if;
  -- (750) א the plan key; a cancelled or deleted business (or one waiting for deletion) takes nothing
  if not app.org_has_feature(v_org, 'whatsapp_inbox') or not app.org_takes_leads(v_org) then
    return jsonb_build_object('status', 'not_taken');
  end if;
  if not app.whatsapp_inbound_take('org:' || v_org::text, v_n, 600) then
    return jsonb_build_object('rate_limited', true);
  end if;
  v_leads_on := app.org_leads_enabled(v_org);

  -- statuses of messages the business sent: forward only (sent -> delivered -> read; failed only from sent)
  with items as (
    select distinct on (x ->> 'id') x ->> 'id' as id, x ->> 'status' as status,
           case when (x ->> 'code') ~ '^[A-Za-z0-9_.:-]{1,64}$' then x ->> 'code' end as code
      from jsonb_array_elements(v_statuses) x
     where jsonb_typeof(x) = 'object' and (x ->> 'id') ~ '^[!-~]{1,200}$'
       and (x ->> 'status') in ('sent', 'delivered', 'read', 'failed')
     order by x ->> 'id', case x ->> 'status' when 'read' then 0 when 'delivered' then 1 when 'sent' then 2 else 3 end
  ),
  done as (
    update public.messages m
       set status = i.status,
           delivered_at = case when i.status in ('delivered', 'read') then coalesce(m.delivered_at, now()) else m.delivered_at end,
           provider_error_code = case when i.status = 'failed' then coalesce(i.code, 'undelivered') else m.provider_error_code end,
           updated_at = now()
      from items i
     where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.channel = 'whatsapp'
       and m.direction = 'outbound' and m.provider_message_id = i.id
       and ((i.status = 'failed' and m.status = 'sent')
            or (i.status <> 'failed' and m.status in ('sent', 'delivered', 'read')
                and (case i.status when 'read' then 3 when 'delivered' then 2 else 1 end)
                    > (case m.status when 'read' then 3 when 'delivered' then 2 else 1 end)))
    returning 1
  )
  select count(*) into v_settled from done;

  for v_item in select x from jsonb_array_elements(v_messages) x loop
    begin
      v_contact := null;
      v_lead := null;
      if jsonb_typeof(v_item) <> 'object' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_id := btrim(coalesce(v_item ->> 'id', ''));
      v_from := btrim(coalesce(v_item ->> 'from', ''));
      if v_id !~ '^[!-~]{1,200}$' or v_from !~ '^[1-9][0-9]{7,14}$' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_e164 := '+' || v_from;
      v_type := case when v_item ->> 'type' in ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                                                'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                                                'unsupported')
                     then v_item ->> 'type' else 'other' end;
      v_body := app.whatsapp_body(v_item -> 'body');
      v_name := app.whatsapp_text(v_item -> 'name', 200);
      v_at := case when (v_item ->> 'timestamp') ~ '^[0-9]{1,12}$'
                   then least(now(), greatest(now() - interval '7 days', to_timestamp((v_item ->> 'timestamp')::bigint)))
                   else now() end;
      v_ref := case when jsonb_typeof(v_item -> 'referral') = 'object' then v_item -> 'referral' end;

      -- one sender at a time per business: two posts never make two leads for one new number
      perform pg_advisory_xact_lock(hashtextextended('whatsapp_sender:' || v_org::text || ':' || v_e164, 0));
      if exists (select 1 from public.messages m
                  where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.provider_message_id = v_id) then
        v_duplicates := v_duplicates + 1;
        continue;
      end if;

      -- WAB-04: the ad the conversation started from
      v_headline := app.whatsapp_text(v_ref -> 'headline', 200);
      v_utm := case when v_ref is not null then jsonb_strip_nulls(jsonb_build_object(
                 'utm_source', 'whatsapp', 'utm_medium', 'ctwa',
                 'utm_campaign', v_headline,
                 'utm_content', app.whatsapp_text(v_ref -> 'source_id', 200))) end;

      -- (749) ב an open lead first (leads module on), then a contact (its primary phone or a further one)
      if v_leads_on then
        select l.id into v_lead from public.leads l
          join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
         where l.organization_id = v_org and l.deleted_at is null and l.converted_at is null
           and s.kind = 'open' and l.phone_e164 = v_e164
         order by l.created_at desc, l.id
         limit 1;
      end if;
      if v_lead is null then
        select c.id into v_contact from public.contacts c
         where c.organization_id = v_org and c.deleted_at is null
           and (c.phone_e164 = v_e164
                or c.id in (select ch.contact_id from public.contact_channels ch
                             where ch.organization_id = v_org and ch.value_e164 = v_e164))
         order by c.created_at desc, c.id
         limit 1;
      end if;

      if v_contact is null and v_lead is null then
        -- a reaction or a system notice from an unknown number makes no lead
        if v_type in ('reaction', 'system') then
          v_ignored := v_ignored + 1;
          continue;
        end if;
        -- (748) א through the intake: distribution, notices, source and the leads-off path are intake_submit's own
        v_attr := case when v_ref is not null then jsonb_strip_nulls(v_utm || jsonb_build_object(
                    'ctwa_clid', app.whatsapp_text(v_ref -> 'ctwa_clid', 500),
                    'referrer_url', app.whatsapp_text(v_ref -> 'source_url', 2000))) end;
        v_token := app.whatsapp_intake_form(v_org);
        v_result := public.intake_submit(v_token, 'whatsapp',
                      jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'phone', v_e164, 'message', v_body,
                                                           'attribution', v_attr)),
                      null, 'whatsapp-cloud', false);
        if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
          v_contact := (v_result ->> 'contact_id')::uuid;
        elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
          v_lead := (v_result ->> 'lead_id')::uuid;
        end if;
        if v_contact is null and v_lead is null then
          v_failed := v_failed + 1;
          continue;
        end if;
      elsif v_ref is not null then
        -- WAB-04 / SEG-02: a known record moves its last source only (the first source is filled only while empty, DQL-04)
        perform app.attribution_touch(case when v_contact is not null then 'contact' else 'lead' end, v_org,
                                      coalesce(v_contact, v_lead), app.whatsapp_lead_source(v_org), v_headline, v_utm);
      end if;

      insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                   provider_message_id, occurred_at)
      values (v_org, v_lead, v_contact, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', v_id, v_at)
      returning id into v_message;
      insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at)
      values (v_org, v_message, v_lead, v_contact, 'inbound', v_type, v_body, v_at);
      v_received := v_received + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
      if v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03', '23505') then
        -- Meta sends the post again; what was stored is not stored twice
        v_retry := v_retry + 1;
      else
        v_failed := v_failed + 1;
        raise warning 'whatsapp message not stored (%): %', v_org, v_state;
      end if;
    end;
  end loop;

  return jsonb_build_object('status', 'ok', 'received', v_received, 'duplicates', v_duplicates, 'ignored', v_ignored,
                            'retry', v_retry, 'failed', v_failed, 'statuses', v_settled);
end;
$$;
revoke all on function public.whatsapp_inbound(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound(text, jsonb, jsonb) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א; a post can make up to 500 records through intake)
alter function public.whatsapp_inbound(text, jsonb, jsonb) set statement_timeout = '60s';

notify pgrst, 'reload schema';
