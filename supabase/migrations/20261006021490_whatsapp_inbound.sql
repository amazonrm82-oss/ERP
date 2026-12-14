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
-- (src/features/whatsapp/cloud/webhook-server.ts) calls with the service role ONLY public.whatsapp_inbound_rate_take()
-- (first, its own short transaction) and public.whatsapp_inbound(); no table is read or written directly.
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
-- Independent review of 14 December 2026:
-- * H1: the limits (6,000 items a minute in total, 600 per business) are taken by public.whatsapp_inbound_rate_take, its
--   own short call before public.whatsapp_inbound, so no counter row is held across the intake work.
-- * H2: a message the customer sent (public.messages, any channel, inbound) keeps a lead from the retention policy
--   (app.lead_retention_candidates) and counts as activity for the "no activity" trigger of lead and contact rules
--   (app.scheduled_no_activity, app.automation_run_facts, app.automation_event_still_holds); the shared activity filter
--   lines are unchanged.
-- * M1: a converted lead's messages and their texts move to its contact (trigger leads_messages_convert).
-- * M2 (a): a record in the bin that intake answers gets nothing (counted `refused`).
-- * Owner (753) ב: a number whose only lead is a CLOSED one (a status of a kind other than open, or converted with no live
--   contact; the most recent when several) makes a NEW lead through intake, exactly as an unknown number does. Intake is
--   given the sender without the number (its repeat-inquiry match is by phone and would attach the message to the closed
--   lead; nothing else in intake reads it for a lead), then the number is written on the new lead. The closed lead is
--   never touched. The new lead gets one `system` entry with no author, metadata {kind: whatsapp_previous_lead,
--   previous_lead_id} (an id, never the old lead's name), guarded by app.activities_whatsapp_previous_guard (hint
--   activity:whatsapp_previous_lead) and left out of the "no activity" filters. A converted lead whose contact is live
--   sends the message to that contact.
-- * L2: messages a known business never got (no plan key or closed, ignored, refused, failed) are counted per business
--   and UTC day in app.whatsapp_drop_days; pg_cron crm-whatsapp-drops writes one app.platform_log line
--   'whatsapp.dropped' per business and ended day (counts only). Rows stay (removal needs a hand-pasted delete).
-- * L4: no escaped character classes (the control-character class is built with chr()).
-- Delta review: M-a the number and name written after intake on the 753 path are marked as an automation's write
-- (app.automation_running, one statement), so no automation starts; a missing name stands in as 'WhatsApp', never the
-- number. M-b every "store nothing" answer raises inside the entry's block (hints whatsapp:refused / whatsapp:failed), so
-- what intake wrote rolls back. L3 a lead converted into a live contact comes before the newest lead. L5 only content
-- types count as engagement (app.whatsapp_engagement_types).
--
-- New check constraints are added NOT VALID here and validated in 021491 (RVW-136). No destructive statements, no
-- row removal of any kind, no escaped code points; every statement is safe to run twice.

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

-- The route's FIRST call, its own short transaction (review H1): the counters are taken and committed here, never held
-- across the intake work of public.whatsapp_inbound (which may run up to 60 seconds). 6,000 items a minute in total, then
-- 600 a minute for the business of the number's verified live connection. Answers {ok: true}, {rate_limited: true} or
-- {refused: 'input'}; nothing else. Definer, service_role only.
create or replace function public.whatsapp_inbound_rate_take(p_phone_number_id text, p_n integer) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{1,40}$' or p_n is null or p_n < 0 or p_n > 500 then
    return jsonb_build_object('refused', 'input');
  end if;
  if p_n = 0 then
    return jsonb_build_object('ok', true);
  end if;
  if not app.whatsapp_inbound_take('all', p_n, 6000) then
    return jsonb_build_object('rate_limited', true);
  end if;
  select i.organization_id into v_org from public.integrations i
   where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')
     and i.verified_at is not null
   limit 1;
  if v_org is not null and not app.whatsapp_inbound_take('org:' || v_org::text, p_n, 600) then
    return jsonb_build_object('rate_limited', true);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.whatsapp_inbound_rate_take(text, integer) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound_rate_take(text, integer) to service_role;

-- ----------------------------------------------------------------------------
-- Dropped messages (review L2): counted per business and UTC day, one app.platform_log line per business and day
-- ('whatsapp.dropped', counts only) written by pg_cron crm-whatsapp-drops after the day ended. A number no verified
-- connection takes (`not_taken` / `unknown_number`) names no business and is not counted.
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_drop_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  not_taken       integer not null default 0,
  ignored         integer not null default 0,
  refused         integer not null default 0,
  failed          integer not null default 0,
  logged_at       timestamptz,
  primary key (organization_id, day)
);
alter table app.whatsapp_drop_days enable row level security;
revoke all on app.whatsapp_drop_days from public, anon, authenticated, service_role;

create or replace function app.whatsapp_drop_note(p_org uuid, p_not_taken integer, p_ignored integer, p_refused integer,
                                                  p_failed integer) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if coalesce(p_not_taken, 0) + coalesce(p_ignored, 0) + coalesce(p_refused, 0) + coalesce(p_failed, 0) <= 0 then
    return;
  end if;
  insert into app.whatsapp_drop_days as d (organization_id, day, not_taken, ignored, refused, failed)
  values (p_org, (now() at time zone 'UTC')::date, coalesce(p_not_taken, 0), coalesce(p_ignored, 0),
          coalesce(p_refused, 0), coalesce(p_failed, 0))
  on conflict (organization_id, day) do update
    set not_taken = d.not_taken + excluded.not_taken, ignored = d.ignored + excluded.ignored,
        refused = d.refused + excluded.refused, failed = d.failed + excluded.failed;
end;
$$;
revoke all on function app.whatsapp_drop_note(uuid, integer, integer, integer, integer) from public, anon, authenticated, service_role;

-- one line per business and ended day, ids and counts only; safe to run twice (logged_at)
create or replace function app.flush_whatsapp_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with taken as (
    select d.organization_id, d.day from app.whatsapp_drop_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  ), marked as (
    update app.whatsapp_drop_days d set logged_at = now()
      from taken t
     where d.organization_id = t.organization_id and d.day = t.day
    returning d.organization_id, d.day, d.not_taken, d.ignored, d.refused, d.failed
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'whatsapp.dropped', m.organization_id,
           jsonb_build_object('day', m.day, 'not_taken', m.not_taken, 'ignored', m.ignored, 'refused', m.refused,
                              'failed', m.failed, 'total', m.not_taken + m.ignored + m.refused + m.failed)
      from marked m
    returning 1
  )
  select count(*) into v_n from logged;
  return v_n;
end;
$$;
revoke all on function app.flush_whatsapp_drops() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-whatsapp-drops', '53 0 * * *', 'select app.flush_whatsapp_drops();');
  end if;
end;
$$;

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
  select nullif(btrim(left(regexp_replace(p_value #>> '{}',
                                          '[' || chr(1) || '-' || chr(8) || chr(11) || chr(12) || chr(14) || '-' || chr(31)
                                              || chr(127) || ']', '', 'g'), 4096)), '')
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
  v_previous uuid;
  v_previous_contact uuid;
  v_running text;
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
  v_refused integer := 0;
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
  -- the limits are taken before this call by public.whatsapp_inbound_rate_take, in its own short transaction (H1)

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
    perform app.whatsapp_drop_note(v_org, jsonb_array_length(v_messages), 0, 0, 0);
    return jsonb_build_object('status', 'not_taken');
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
      v_previous := null;
      v_previous_contact := null;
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
      -- (753) ב a lead with the number that is not open (a closed status, or converted): the most recent one. Converted
      -- into a live contact: the message goes to that contact (as intake's repeat inquiry would). Otherwise it stays
      -- closed and untouched, and the message makes a NEW lead below that points back to it.
      -- review L3: among the number's live leads, one converted into a LIVE contact comes first (its contact takes the
      -- message), before the newest lead is treated as closed
      if v_leads_on and v_lead is null and v_contact is null then
        select l.converted_contact_id into v_previous_contact from public.leads l
          join public.contacts c on c.organization_id = l.organization_id and c.id = l.converted_contact_id
         where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164 and c.deleted_at is null
         order by l.created_at desc, l.id
         limit 1;
        if v_previous_contact is not null then
          v_contact := v_previous_contact;
        else
          select l.id into v_previous from public.leads l
           where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164
           order by l.created_at desc, l.id
           limit 1;
        end if;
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
        -- (753) ב: with a closed lead on the number, intake is given the sender WITHOUT the number, so its repeat-inquiry
        -- match (by phone) cannot attach the message to the closed lead; every other rule of intake holds (distribution,
        -- notices, source, limits). The number is written on the new lead right after (below). Intake needs a name, a
        -- phone or an email: a neutral 'WhatsApp' stands in for a missing name and is taken back below (review M-a: never
        -- the number, so the inquiry's history holds no stand-in phone).
        v_result := public.intake_submit(v_token, 'whatsapp',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', case when v_previous is null then v_name else coalesce(v_name, 'WhatsApp') end,
                        'phone', case when v_previous is null then v_e164 end,
                        'message', v_body, 'attribution', v_attr)),
                      null, 'whatsapp-cloud', false);
        if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
          v_contact := (v_result ->> 'contact_id')::uuid;
        elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
          v_lead := (v_result ->> 'lead_id')::uuid;
        end if;
        -- review M-b: every "store nothing" answer below raises, so this entry's subtransaction rolls back what intake
        -- wrote; the handler counts it
        if v_contact is null and v_lead is null then
          raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
        end if;
        -- review M2 (a): intake may answer a record in the bin; nothing is stored on it
        if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_org
                                                 and c.id = v_contact and c.deleted_at is not null))
           or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_org
                                                and l.id = v_lead and l.deleted_at is not null)) then
          raise exception 'whatsapp entry refused' using errcode = 'P0001', hint = 'whatsapp:refused';
        end if;
        if v_previous is not null then
          if v_lead is null or v_contact is not null then
            -- not a new lead of this business (never expected with leads on): nothing is stored
            raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
          end if;
          -- review M-a: the number and name are the intake's own data, not a change: the write is marked as an
          -- automation's for its one statement (as transfer_records does), so it starts no automation, then the
          -- previous value comes back
          v_running := current_setting('app.automation_running', true);
          perform set_config('app.automation_running', 'on', true);
          update public.leads l set phone = v_e164, full_name = v_name
           where l.organization_id = v_org and l.id = v_lead;
          perform set_config('app.automation_running', coalesce(v_running, ''), true);
          -- one server entry with no author on the new lead: the closed lead it follows (its id only, never its name, so
          -- an erasure of the old lead leaves nothing of it here); neither contact nor activity
          insert into public.activities (organization_id, type, lead_id, body, metadata, created_by)
          values (v_org, 'system', v_lead, 'פנייה חדשה ממספר של ליד קודם שנסגר.',
                  jsonb_build_object('kind', 'whatsapp_previous_lead', 'previous_lead_id', v_previous), null);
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
      elsif v_hint = 'whatsapp:refused' then
        v_refused := v_refused + 1;
      elsif v_hint = 'whatsapp:failed' then
        v_failed := v_failed + 1;
      else
        v_failed := v_failed + 1;
        raise warning 'whatsapp message not stored (%): %', v_org, v_state;
      end if;
    end;
  end loop;

  -- review L2: what the business never got, counted for the day (a short row lock taken last, right before commit)
  perform app.whatsapp_drop_note(v_org, 0, v_ignored, v_refused, v_failed);
  return jsonb_build_object('status', 'ok', 'received', v_received, 'duplicates', v_duplicates, 'ignored', v_ignored,
                            'retry', v_retry, 'failed', v_failed, 'refused', v_refused, 'statuses', v_settled);
end;
$$;
revoke all on function public.whatsapp_inbound(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound(text, jsonb, jsonb) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א; a post can make up to 500 records through intake)
alter function public.whatsapp_inbound(text, jsonb, jsonb) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- Review L5: the WhatsApp message types that are the customer's engagement (H2): text, image, audio, video, document,
-- sticker, location, contacts, interactive and button replies, order, and unsupported (a real message Meta cannot show).
-- A reaction, a WhatsApp `system` notice and an unknown type ('other') are not. Other channels count every inbound row.
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_engagement_types() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['text', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'contacts', 'interactive', 'button',
               'order', 'unsupported']::text[]
$$;
revoke all on function app.whatsapp_engagement_types() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (753) ב: the "previous closed lead" entry is the server's; a person never writes, changes or removes it
-- ----------------------------------------------------------------------------
create or replace function app.activities_whatsapp_previous_guard() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and coalesce(old.metadata ->> 'kind', '') = 'whatsapp_previous_lead' then
    raise exception 'a previous lead entry on the timeline is history' using errcode = '42501', hint = 'activity:whatsapp_previous_lead';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and coalesce(new.metadata ->> 'kind', '') = 'whatsapp_previous_lead' then
    raise exception 'only the server writes a previous lead entry' using errcode = '42501', hint = 'activity:whatsapp_previous_lead';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function app.activities_whatsapp_previous_guard() from public, anon, authenticated, service_role;

create or replace trigger activities_whatsapp_previous_guard before insert or update or delete on public.activities
  for each row execute function app.activities_whatsapp_previous_guard();

-- ----------------------------------------------------------------------------
-- Review M1 (owner 749 ב, "when the lead is converted everything unites"): a converted lead's messages and their texts
-- move to its contact, as the server (the pattern of leads_library_links_convert)
-- ----------------------------------------------------------------------------
create or replace function app.convert_lead_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.converted_at is null or new.converted_contact_id is null then
    return null;
  end if;
  update public.messages m set contact_id = new.converted_contact_id, lead_id = null
   where m.organization_id = new.organization_id and m.lead_id = new.id;
  update public.whatsapp_messages w set contact_id = new.converted_contact_id, lead_id = null
   where w.organization_id = new.organization_id and w.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.convert_lead_messages() from public, anon, authenticated, service_role;

create or replace trigger leads_messages_convert
  after update of converted_at, converted_contact_id on public.leads
  for each row
  when (new.converted_at is not null and new.converted_contact_id is not null)
  execute function app.convert_lead_messages();

-- ----------------------------------------------------------------------------
-- Review H2: an inbound customer message is engagement. Each body below is its LATEST one (021479; the retention rule
-- 021268) with only the inbound-message lines added: the shared activity filter lines are unchanged, the message is
-- taken beside them through greatest() (null ignored). Companies and deals hold no messages and are unchanged.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.scheduled_no_activity(p_auto automations)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row record;
  v_count integer := 0;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_after_at timestamptz;
  v_after_id uuid;
  v_days integer := greatest(coalesce((p_auto.trigger_config ->> 'days')::int, 3), 1);
  v_fk text := p_auto.entity_type || '_id';
  v_extra text := case p_auto.entity_type when 'lead' then ' and t.converted_at is null'
                                          when 'deal' then ' and t.status = ''open''' else '' end;
  -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
  v_inbound text := case when p_auto.entity_type in ('lead', 'contact')
                         then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = t.organization_id and m.%I = t.id and m.direction = ''inbound'' and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', v_fk)
                         else '' end;
begin
  select c.after_at, c.after_id into v_after_at, v_after_id from app.scan_cursor_get(p_auto) c;
  loop
    v_page := 0;
    for v_row in execute format(
      'select x.id, x.last_at from (
         select t.id, greatest(coalesce((select max(a.occurred_at) from public.activities a where a.%I = t.id and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead''))), t.created_at)%s) as last_at
           from public.%I t
          where t.organization_id = $1 and t.deleted_at is null %s
       ) x
       where x.last_at < now() - make_interval(days => $2)
         and (x.last_at, x.id) > ($3, $4)
         and not exists (select 1 from public.automation_runs r
                          where r.automation_id = $5 and r.run_key = ''noact:'' || x.id || '':'' || x.last_at)
       order by x.last_at, x.id
       limit $6', v_fk, v_inbound, app.automation_table(p_auto.entity_type), v_extra)
      using p_auto.organization_id, v_days, v_after_at, v_after_id, p_auto.id, v_page_size
    loop
      v_page := v_page + 1;
      v_after_at := v_row.last_at;
      v_after_id := v_row.id;
      if app.execute_automation(p_auto, v_row.id, 'noact:' || v_row.id || ':' || v_row.last_at) is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next run starts again from the oldest record
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, v_after_at, v_after_id);
      exit;
    end if;
  end loop;
  return v_count;
end;
$function$

;

CREATE OR REPLACE FUNCTION app.automation_run_facts(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_run_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_record jsonb;
  v_text text;
  v_payment text;
  v_payload jsonb;
  v_last timestamptz;
begin
  case p_trigger
    when 'created', 'deal_won', 'deal_lost', 'task_completed' then
      return '{}'::jsonb;
    when 'field_changed' then
      v_record := app.automation_record(p_entity, p_org, p_id);
      if v_record is null or (p_config ->> 'field') is null then
        return null;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      return jsonb_build_object('value', app.automation_field_value(v_record, p_config ->> 'field'));
    when 'no_activity' then
      -- the last activity when the run ends, by the rule of the check below (and of app.scheduled_no_activity), so the
      -- run's own timeline entries (a status or stage change by its steps) count as seen; only later activity ends retries
      if p_entity not in ('lead', 'contact', 'company', 'deal') then
        return null;
      end if;
      execute format(
        'select greatest(coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))%s)',
        p_entity || '_id', app.automation_table(p_entity),
        -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
        case when p_entity in ('lead', 'contact')
             then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = $1 and m.%I = $2 and m.direction = %L and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', p_entity || '_id', 'inbound')
             else '' end)
        into v_last using p_org, p_id;
      return case when v_last is not null then jsonb_build_object('last_at', v_last) end;
    when 'stuck_in_stage' then
      v_text := substring(p_run_key from '^stuck:[0-9a-f-]{36}:(.+)$');
      if v_text is null then
        return null;
      end if;
      return (select jsonb_build_object('stage_id', d.stage_id, 'stage_entered_at', v_text::timestamptz)
                from public.deals d where d.organization_id = p_org and d.id = p_id);
    when 'task_due_soon' then
      v_text := substring(p_run_key from '^due:[0-9a-f-]{36}:(.+)$');
      return case when v_text is not null then jsonb_build_object('due_at', v_text::timestamptz) end;
    when 'birthday' then
      return (select jsonb_build_object('birth_date', c.birth_date)
                from public.contacts c where c.organization_id = p_org and c.id = p_id and c.birth_date is not null);
    when 'date_reached' then
      v_text := substring(p_run_key from ':([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('day', v_text::date) end;
    when 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired', 'document_recorded', 'document_issued', 'document_paid', 'credit_invoice_issued', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show' then
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      -- the outbox event of the run's own type; its payload names the payment, quote, document or meeting
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      if v_payload is null then
        return null;
      end if;
      if p_trigger like 'payment_%' then
        return case when v_payload ->> 'payment_id' is not null then jsonb_build_object('payment_id', (v_payload ->> 'payment_id')::uuid) end;
      elsif p_trigger like 'quote_%' then
        return case when v_payload ->> 'quote_id' is not null then jsonb_build_object('quote_id', (v_payload ->> 'quote_id')::uuid) end;
      elsif p_trigger in ('document_recorded', 'document_issued', 'document_paid', 'credit_invoice_issued') then
        return case when v_payload ->> 'document_id' is not null then jsonb_build_object('document_id', (v_payload ->> 'document_id')::uuid) end;
      elsif p_trigger = 'meeting_scheduled' then
        return case when v_payload ->> 'meeting_id' is not null and v_payload ->> 'starts_at' is not null
                    then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid,
                                            'starts_at', (v_payload ->> 'starts_at')::timestamptz) end;
      else
        return case when v_payload ->> 'meeting_id' is not null then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid) end;
      end if;
    when 'payment_link_failed', 'payment_link_abandoned' then
      -- LNK-05: the payment link named by the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      return case when v_payload ->> 'link_id' is not null then jsonb_build_object('link_id', (v_payload ->> 'link_id')::uuid) end;
    when 'debt_overdue' then
      -- AUT-04 follow-up: the document and the due date the scan saw, from the run key
      v_text := substring(p_run_key from '^debt:([0-9a-f-]{36}):[0-9]{4}-[0-9]{2}-[0-9]{2}:');
      if v_text is null then
        return null;
      end if;
      return jsonb_build_object('document_id', v_text::uuid,
                                'due_date', substring(p_run_key from '^debt:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}):')::date);
    when 'form_submitted' then
      -- AUT-03: the form the inquiry came through, from the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = 'form_submitted';
      return case when v_payload ->> 'form_id' is not null then jsonb_build_object('form_id', (v_payload ->> 'form_id')::uuid) end;
    when 'schedule' then
      -- AUT-03: the scheduled time the run belongs to, from the run key sched:<record>:<YYYY-MM-DDTHH:MI>
      v_text := substring(p_run_key from '^sched:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('slot', v_text) end;
    when 'manual' then
      -- AUT-03: a manual rule (run from the card's button, 'button:' key) has no facts, so AUT-06 never retries it
      return null;
    when 'customer_dormant' then
      -- RET-01: the last purchase the dormancy counts from, from the run key dormant:<record>:<YYYY-MM-DD>, and the day the
      -- customer became dormant by the thresholds at the time of the run
      v_text := substring(p_run_key from '^dormant:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object(
        'last_purchase_on', v_text::date,
        'dormant_on', (v_text::date + make_interval(months => (select m.dormant_months from app.customer_status_months(p_org) m)))::date) end;
    else
      -- a trigger type without a decision: never retried
      return null;
  end case;
exception when others then
  return null;
end;
$function$

;

CREATE OR REPLACE FUNCTION app.automation_event_still_holds(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_record jsonb, p_facts jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_field text := p_config ->> 'field';
  v_last timestamptz;
  v_zone text;
  v_type text;
  v_day date;
begin
  if p_facts is null or p_record is null then
    return false;
  end if;
  case p_trigger
    when 'created' then
      return true;
    when 'deal_won' then
      return coalesce(p_record ->> 'status' = 'won', false);
    when 'deal_lost' then
      return coalesce(p_record ->> 'status' = 'lost', false);
    when 'task_completed' then
      return coalesce(p_record ->> 'status' = 'done', false);
    when 'field_changed' then
      if v_field is null then
        return false;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      if (p_config ->> 'to') is not null then
        return app.automation_field_value(p_record, v_field) #>> '{}' is not distinct from p_config ->> 'to';
      end if;
      return p_facts ? 'value' and app.automation_field_value(p_record, v_field) is not distinct from (p_facts -> 'value');
    when 'no_activity' then
      if p_entity not in ('lead', 'contact', 'company', 'deal')
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      execute format(
        'select greatest(coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))%s)',
        p_entity || '_id', app.automation_table(p_entity),
        -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
        case when p_entity in ('lead', 'contact')
             then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = $1 and m.%I = $2 and m.direction = %L and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', p_entity || '_id', 'inbound')
             else '' end)
        into v_last using p_org, p_id;
      return coalesce(v_last = (p_facts ->> 'last_at')::timestamptz, false);
    when 'stuck_in_stage' then
      return coalesce(p_entity = 'deal' and p_record ->> 'status' = 'open'
                      and p_record ->> 'stage_id' = p_facts ->> 'stage_id'
                      and (p_record ->> 'stage_entered_at')::timestamptz = (p_facts ->> 'stage_entered_at')::timestamptz, false);
    when 'task_due_soon' then
      return coalesce(p_entity = 'task' and p_record ->> 'status' = 'open'
                      and (p_record ->> 'due_at')::timestamptz = (p_facts ->> 'due_at')::timestamptz, false);
    when 'birthday' then
      return coalesce(p_entity = 'contact' and (p_record ->> 'birth_date')::date = (p_facts ->> 'birth_date')::date, false);
    when 'date_reached' then
      if v_field is null
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and v_field = 'expected_close_date' and p_record ->> 'status' is distinct from 'open')
         or (p_entity = 'task' and v_field = 'due_at' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
      v_zone := coalesce(v_zone, 'Asia/Jerusalem');
      if v_field like 'cf:%' then
        if p_entity not in ('lead', 'contact', 'company', 'deal') then
          return false;
        end if;
        select f.field_type into v_type from public.field_definitions f
         where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(v_field, 4) and f.is_active
           and f.field_type in ('date', 'datetime');
        if v_type is null then
          return false;
        end if;
        v_day := app.automation_value_day(p_record -> 'custom_fields' ->> substr(v_field, 4), v_type, v_zone);
      elsif v_field = any (app.automation_date_fields(p_entity)) then
        if v_field in ('created_at', 'due_at') then
          v_day := ((p_record ->> v_field)::timestamptz at time zone v_zone)::date;
        else
          v_day := (p_record ->> v_field)::date;
        end if;
      else
        return false;
      end if;
      return coalesce(v_day = (p_facts ->> 'day')::date, false);
    when 'payment_received' then
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid
                        and p.status not in ('cancelled', 'failed', 'refunded'));
    -- AUT-04: the quote, document or meeting is still in the state the event put it in
    when 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired' then
      return exists (select 1 from public.quotes q
                      where q.organization_id = p_org and q.id = (p_facts ->> 'quote_id')::uuid
                        and q.status = case p_trigger when 'quote_viewed' then 'viewed' when 'quote_accepted' then 'accepted'
                                                      when 'quote_declined' then 'rejected' else 'expired' end);
    when 'document_recorded' then
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active');
    when 'document_issued', 'credit_invoice_issued' then
      -- DOC-18: the document the provider issued is still active (not cancelled since)
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active'
                        and d.provider is not null);
    when 'document_paid' then
      -- DOC-18: the document is still active and still paid in full (app.document_paid_now, the rule that wrote the event)
      return app.document_paid_now(p_org, (p_facts ->> 'document_id')::uuid);
    when 'meeting_scheduled' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid and mt.status = 'planned'
                        and mt.starts_at = (p_facts ->> 'starts_at')::timestamptz);
    when 'meeting_cancelled', 'meeting_no_show' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid
                        and mt.status = case p_trigger when 'meeting_cancelled' then 'cancelled' else 'no_show' end);
    when 'debt_overdue' then
      -- the document is still active, its due date unchanged and its balance still above zero (app.document_balance)
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active'
                        and d.due_date = (p_facts ->> 'due_date')::date)
         and app.document_balance(p_org, (p_facts ->> 'document_id')::uuid) > 0;
    when 'payment_link_failed' then
      -- LNK-05: the link failed and is still unpaid (pending, not paid, cancelled or expired since)
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status = 'pending' and l.failed_at is not null);
    when 'payment_link_abandoned' then
      -- LNK-05: the link is still unpaid: pending (abandoned) or expired, not paid or cancelled since
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status in ('pending', 'expired') and l.abandoned_at is not null);
    when 'payment_confirmed' then
      -- the payment is still confirmed (not moved back to recorded, failed, refunded or cancelled)
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid and p.status = 'confirmed');
    when 'form_submitted' then
      -- AUT-03: a sent inquiry stays sent (the rule unchanged since the run is checked by the caller)
      return p_facts ? 'form_id';
    when 'schedule' then
      -- AUT-03: the record is still one the schedule runs on (app.schedule_record_open: a lead not converted, an open deal)
      return p_facts ? 'slot' and app.schedule_record_open(p_entity, p_record);
    when 'manual' then
      -- AUT-03: a run from the card's button is never retried
      return false;
    when 'customer_dormant' then
      -- RET-01: no purchase since the run (the same last purchase) and the record is still a contact or company
      return p_entity in ('contact', 'company')
         and coalesce(app.customer_last_purchase_all(p_org, case when p_entity = 'contact' then p_id end,
                                                    case when p_entity = 'company' then p_id end)
                      = (p_facts ->> 'last_purchase_on')::date, false);
    else
      -- a trigger type without a decision is never retried
      return false;
  end case;
end;
$function$

;

CREATE OR REPLACE FUNCTION app.lead_retention_candidates(p_org uuid, p_cutoff timestamp with time zone, p_lead uuid DEFAULT NULL::uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select l.id
    from public.leads l
   where l.organization_id = p_org
     and (p_lead is null or l.id = p_lead)
     and l.deleted_at is null
     and l.converted_at is null
     and l.created_at < p_cutoff
     and (l.last_contacted_at is null or l.last_contacted_at < p_cutoff)
     -- sample data (USR-04) is removed by its own button, never by the policy
     and not exists (select 1 from app.sample_records s where s.organization_id = p_org and s.lead_id = l.id)
     -- contact of any author (call, message, note, meeting; private notes too) and the customer's own inquiries
     and not exists (select 1 from public.activities a
                      where a.organization_id = p_org and a.lead_id = l.id
                        and (a.type = any (app.contact_types()) or a.type = 'inquiry')
                        and (a.occurred_at >= p_cutoff or a.created_at >= p_cutoff))
     and not exists (select 1 from public.tasks t
                      where t.organization_id = p_org and t.lead_id = l.id
                        and t.deleted_at is null and t.status = 'open')
     -- a planned meeting still ahead, or any meeting that was not cancelled within the window
     and not exists (select 1 from public.meetings m
                      where m.organization_id = p_org and m.lead_id = l.id
                        and ((m.status = 'planned' and m.ends_at > now())
                             or (m.status <> 'cancelled' and m.starts_at >= p_cutoff)))
     and not exists (select 1 from app.lead_retention_keeps k
                      where k.organization_id = p_org and k.lead_id = l.id and k.kept_at >= p_cutoff)
     -- RVW-57: a restore from the bin since the cutoff counts as a keep, whoever binned and restored it
     and not exists (select 1 from public.audit_log al
                      where al.organization_id = p_org and al.entity_type = 'leads' and al.entity_id = l.id
                        and al.action = 'restore' and al.created_at >= p_cutoff)
     -- SGN-02 review 2: a lead that holds a signed document (its own, or one that names it) is kept
     and not exists (select 1 from public.signature_documents sd
                      where sd.organization_id = p_org and sd.status = 'signed'
                        and (sd.lead_id = l.id or l.id = any (sd.people)))
     -- RVW-95: the customer's own engagement since the cutoff: a library link opened (LIB-02) or a prefill form sent back
     -- (BIZ-05), both server `system` entries; contact_types() above does not hold them
     and not exists (select 1 from public.activities a
                      where a.organization_id = p_org and a.lead_id = l.id and a.type = 'system'
                        and coalesce(a.metadata ->> 'kind', '') in ('library_viewed', 'prefill_submitted')
                        and a.created_at >= p_cutoff)
     -- WA-03 review H2: a message the customer sent (any channel, inbound) since the cutoff
     and not exists (select 1 from public.messages ms
                      where ms.organization_id = p_org and ms.lead_id = l.id and ms.direction = 'inbound'
                        and (ms.occurred_at >= p_cutoff or ms.created_at >= p_cutoff)
                        -- review L5: a reaction or a WhatsApp notice is not engagement (whatsapp_messages_message_unique)
                        and not exists (select 1 from public.whatsapp_messages w
                                         where w.organization_id = ms.organization_id and w.message_id = ms.id
                                           and w.message_type <> all (app.whatsapp_engagement_types())));
$function$;
revoke all on function app.lead_retention_candidates(uuid, timestamptz, uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
