-- =============================================================================
-- WA-04 and WA-03 outbound (WhatsApp, part two): the business's WhatsApp Cloud templates and sending to a customer
-- =============================================================================
-- Owner's answers of 15 December 2026 (DECISIONS.md): (760) א the OPS-04 worker sends WhatsApp messages through the Cloud
-- API (a new service-key use: ONE composer, below); (761) א whoever may write to the record sends (the card rule of EML-02 /
-- SMS-02); (762) א only owners and admins make and submit templates; (763) א media inbound only, later.
-- Built against the FAKE provider only (no Meta call anywhere).
--
-- * public.whatsapp_cloud_templates (WA-04): the business's message templates as Meta holds them (a Meta name of lower-case
--   letters, digits and '_', a language he|en, a Meta category marketing|utility|authentication, a body of 1..1024
--   characters with numbered variables {{1}}..{{n}}, n <= 20, each number once or more and none skipped). The status
--   (draft | pending | approved | rejected | paused), the rejection code, Meta's template id and the times are the
--   SERVER's (no client grant; Meta's id is not even readable). Members read; owners and admins of a writable business
--   with `whatsapp_inbox` add and change a draft or a rejected template (a change of a rejected one makes it a draft
--   again) and remove one (removal needs neither the key nor a writable business: the safe side); 100 a business
--   (hint whatsapp_cloud_templates:max). The guard app.whatsapp_cloud_templates_guard works out the variables
--   (app.whatsapp_template_variables = templateVariables() in src/features/whatsapp/cloud/templates.ts, shared fixture
--   whatsapp-template-variables.json) and refuses a change of a submitted template (hint whatsapp_template:locked).
--   Submitting: public.whatsapp_template_submit (definer: owners/admins, writable, the key; a draft or a rejected
--   template, valid variables) moves it to `pending`. Approval is the server's: ONLY while the app.settings key
--   `whatsapp_templates_fake` is 'on' (never set by a migration; tests and local stacks set it) the fake provider decides at
--   once (a name ending in `_reject` is rejected with code `fake_rejected`, any other approved with Meta id
--   'fake_<id>'), through app.whatsapp_template_decide (no grants). Otherwise the template waits `pending`: the real
--   submission to Meta and Meta's status events (message_template_status_update on the WA-03 webhook) are a follow-up
--   (owner question), so a real deployment never approves anything on its own.
-- * Sending (WA-03 outgoing): public.whatsapp_send(org, kind lead|contact|deal, record, text, template, variables)
--   (invoker: the record and the template read under the caller's RLS) over app.whatsapp_send_enqueue (definer, granted to
--   authenticated for that wrapper, re-checks everything itself): app.can_write, a writable business with
--   `whatsapp_inbox`, the record (a deal's live contact) readable by app.record_email_readable, its phone, a live VERIFIED
--   connection of the business holding a stored token, then EITHER free text (1..4096 characters, line breaks kept, no
--   other control character) while the customer's 24-hour window is open (app.whatsapp_window_until: the newest inbound
--   WhatsApp message on that record + 24 hours; hint whatsapp_send:window_closed) OR an APPROVED template with exactly its
--   number of variables (each 1..1000 characters, no line break or tab, never 4 spaces in a row; hint
--   whatsapp_send:variables), anytime. The wallet must be loaded and the message's category priced (hints
--   whatsapp_balance:none / whatsapp_balance:no_price; judged after every other refusal). 60 a person an hour across every
--   business (hint whatsapp_send:rate). It queues the existing OPS-04 kind message.send (NO new job kind), payload ids only
--   {channel 'whatsapp', lead_id | contact_id, deal_id?, message_type, sent_by_user_id}; message_type is 'marketing' for a
--   marketing template, else 'requested_document' (a service type: free text the customer's own message opened, a utility
--   or authentication template; lead's choice, owner question), so public.job_message_may_send applies the consent rule,
--   HEB-09, sending hours, rates and caps of the whatsapp channel unchanged. What to send is kept in app.whatsapp_sends
--   (schema app, no grants, one row per job; cascades with the record and the job); its text is emptied once the message is
--   recorded, and by the nightly sweep for a job that ended without one.
-- * public.whatsapp_send_ready(org) (definer, members): whether the card offers sending (booleans and a reason code only).
-- * app.job_payload_ok: 021483's body with two lines changed: sent_by_user_id (the person who sent it) and deal_id (a deal
--   card's send) are also allowed on the whatsapp channel.
-- * public.whatsapp_job_compose(job, lease) (definer, service_role only, the ONE new function the worker calls): only on the
--   live lease the send check passed, a counted job, once per lease (app.jobs.composed_lease), job row FOR UPDATE; re-reads
--   the send row, the business (ADM-03's wait and HEB-09 = 'paused', not writable, the key), the record FOR KEY SHARE and its
--   CURRENT phone (its typed phone normalized must be its phone_e164, as SMS), consent again on that number
--   (app.consent_service_blocked for a service category, else app.consent_suppressed + app.consent_granted; null =
--   refused), a deal's contact, the live verified connection and its ciphertext, the window (free text) or the template
--   still approved with the same number of variables; then charges the wallet (app.whatsapp_balance_charge(org, category,
--   job id): free text = 'service', a template = its Meta category; idempotent per job). No room or no balance = the job
--   waits like SMS-06's balance wait (attempt and count given back, the rate slot back, 15 minutes; 24 hours of waiting =
--   refused 'whatsapp_balance_expired'). No price = refused 'no_price' (fail closed). Every refusal but 'stale' and the
--   waits gives the day's count back and the job's charge back (app.whatsapp_usage_give_back). It answers only {to,
--   phone_number_id, integration_id, secret (the token's ciphertext, decrypted in memory by the adapter, INT-02), kind
--   'text', text} or {..., kind 'template', template_name, language, variables} or {refused}.
-- * The message is recorded by the existing app.jobs_record_message (unchanged); trigger messages_whatsapp_outbound_text on
--   public.messages writes its text into public.whatsapp_messages (direction outbound; a template filled with its
--   variables) and empties the send row's text. A message that ends failed (at the provider, or a final failed delivery
--   status from the WA-03 webhook) gives its charge back (row trigger messages_whatsapp_failed_refund for the insert
--   path, statement trigger messages_whatsapp_failed_refund_batch for the update path, in business then job order, as
--   SMS-06); an 'unknown' outcome stays charged. pg_cron crm-whatsapp-sends-sweep (01:25, 03:25, 04:25 UTC) gives back the charge of a
--   job the queue refused after a charged try and empties the text of every ended job.
-- * Independent review of 15 December 2026: (1) a marketing template carries the spam law's envelope (begins with פרסומת,
--   an opt-out line with the word הסר; app.whatsapp_marketing_envelope_problem = marketingEnvelopeProblem(), shared fixture),
--   judged by the guard on every new or changed content, by the submit and by the composer; (2) every refusal gives the
--   count back, also for a job of another channel or with no send row; a WhatsApp job with no send row (PKG-03's punch
--   card notice, the only automatic chooser that picks WhatsApp) is refused 'whatsapp_unsupported' and the owners are told
--   once a business day per template (app.message_send_refused; app.message_send_refusal_text redefined with that reason);
--   (5) the text is kept only for a message the provider accepted; (7) the update-path refund never fails the update;
--   (8) composite FKs from the send row to the deal, the template and the sender's membership (set null of the column),
--   the composer refuses a sender who is no longer an active non-viewer member ('whatsapp_sender_gone') and free text after the
--   record's phone changed to another number since the customer's last message ('window_other_number'), and a send
--   waiting for the wallet is a cap waiter ('whatsapp_balance', jobs_cap_wait_known added not valid here and validated in
--   _whatsapp_outbound_validate.sql), so public.message_cancel_waiting reaches it.
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Pure rules (= src/features/whatsapp/cloud/templates.ts)
-- ----------------------------------------------------------------------------
-- The number of variables of a body: {{1}}..{{n}} each at least once, none skipped, n <= 20; 0 = none; -1 = invalid (a
-- {{0}}, a number skipped, over 20, or braces around anything that is not a number)
create or replace function app.whatsapp_template_variables(p_body text) returns integer
language plpgsql immutable
set search_path = ''
as $$
declare
  v_nums integer[];
  v_max integer;
begin
  if p_body is null then
    return -1;
  end if;
  -- any {{ ... }} must hold a number only
  if exists (select 1 from regexp_matches(p_body, '[{][{]([^}]*)[}][}]', 'g') m where m[1] !~ '^[0-9]{1,2}$') then
    return -1;
  end if;
  select coalesce(array_agg(distinct (m[1])::integer), '{}') into v_nums
    from regexp_matches(p_body, '[{][{]([0-9]{1,2})[}][}]', 'g') m;
  if cardinality(v_nums) = 0 then
    return 0;
  end if;
  select max(x) into v_max from unnest(v_nums) x;
  if 0 = any (v_nums) or v_max > 20 or v_max <> cardinality(v_nums) then
    return -1;
  end if;
  return v_max;
end;
$$;
revoke all on function app.whatsapp_template_variables(text) from public, anon;
grant execute on function app.whatsapp_template_variables(text) to authenticated;

-- A variable's value Meta accepts: 1..1000 characters, no line break or tab, never 4 spaces in a row (= variableProblem())
create or replace function app.whatsapp_variable_ok(p_value text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_value is not null and char_length(btrim(p_value)) between 1 and 1000
     and p_value !~ ('[' || chr(9) || chr(10) || chr(13) || ']') and p_value !~ '    '
     and p_value !~ ('[' || chr(1) || '-' || chr(8) || chr(11) || chr(12) || chr(14) || '-' || chr(31) || chr(127) || ']')
$$;
revoke all on function app.whatsapp_variable_ok(text) from public, anon, authenticated, service_role;

-- A body with its variables in place (= fillTemplate() of the cloud templates module)
create or replace function app.whatsapp_template_fill(p_body text, p_values text[]) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_out text := p_body;
  v_i integer;
begin
  for v_i in reverse coalesce(cardinality(p_values), 0) .. 1 loop
    v_out := replace(v_out, '{{' || v_i::text || '}}', p_values[v_i]);
  end loop;
  return v_out;
end;
$$;
revoke all on function app.whatsapp_template_fill(text, text[]) from public, anon, authenticated, service_role;

-- The free text a person sends: 1..4096 characters after trimming, line breaks kept, no other control character
create or replace function app.whatsapp_text_ok(p_text text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_text is not null and char_length(btrim(p_text)) between 1 and 4096
     and p_text !~ ('[' || chr(1) || '-' || chr(8) || chr(11) || chr(12) || chr(14) || '-' || chr(31) || chr(127) || ']')
$$;
revoke all on function app.whatsapp_text_ok(text) from public, anon, authenticated, service_role;

-- Israel's spam law for a MARKETING template (the WhatsApp counterpart of marketingEnvelope()): the text, spaces, tabs and line
-- breaks trimmed, begins with the word פרסומת and carries an opt-out instruction holding the whole word הסר (no Hebrew letter
-- right before or after it), e.g. להסרה השיבו "הסר". null = fine, 'prefix' or 'optout' (= marketingEnvelopeProblem(),
-- shared fixture whatsapp-marketing-envelope.json)
create or replace function app.whatsapp_marketing_envelope_problem(p_body text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when btrim(coalesce(p_body, ''), ' ' || chr(9) || chr(10) || chr(13)) not like 'פרסומת%' then 'prefix'
    when btrim(coalesce(p_body, ''), ' ' || chr(9) || chr(10) || chr(13)) !~ '(^|[^א-ת])הסר([^א-ת]|$)' then 'optout'
  end
$$;
revoke all on function app.whatsapp_marketing_envelope_problem(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- WA-04: the templates
-- ----------------------------------------------------------------------------
create table if not exists public.whatsapp_cloud_templates (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null,
  language         text not null,
  category         text not null,
  body             text not null,
  variables        integer not null default 0,
  status           text not null default 'draft',
  rejection_code   text,
  meta_template_id text,
  submitted_at     timestamptz,
  decided_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint whatsapp_cloud_templates_name check (name ~ '^[a-z0-9_]{1,100}$'),
  constraint whatsapp_cloud_templates_name_unique unique (organization_id, name, language),
  constraint whatsapp_cloud_templates_language check (language in ('he', 'en')),
  constraint whatsapp_cloud_templates_category check (category in ('marketing', 'utility', 'authentication')),
  constraint whatsapp_cloud_templates_body check (char_length(body) between 1 and 1024 and body = btrim(body)),
  constraint whatsapp_cloud_templates_variables check (variables between 0 and 20),
  constraint whatsapp_cloud_templates_status check (status in ('draft', 'pending', 'approved', 'rejected', 'paused')),
  constraint whatsapp_cloud_templates_rejection check (rejection_code is null or rejection_code ~ '^[a-z0-9_]{1,64}$'),
  constraint whatsapp_cloud_templates_meta_id check (meta_template_id is null or meta_template_id ~ '^[A-Za-z0-9_-]{1,64}$')
);

comment on table public.whatsapp_cloud_templates is
  'WA-04: the business''s WhatsApp Cloud templates; status, rejection code and Meta''s id are the server''s';

alter table public.whatsapp_cloud_templates enable row level security;
revoke all on public.whatsapp_cloud_templates from anon, authenticated;
grant select (id, organization_id, name, language, category, body, variables, status, rejection_code, submitted_at,
              decided_at, created_by, created_at, updated_at) on public.whatsapp_cloud_templates to authenticated;
grant insert (organization_id, name, language, category, body) on public.whatsapp_cloud_templates to authenticated;
grant update (name, language, category, body) on public.whatsapp_cloud_templates to authenticated;
grant delete on public.whatsapp_cloud_templates to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'whatsapp_cloud_templates' and policyname = 'whatsapp_cloud_templates_select') then
    create policy whatsapp_cloud_templates_select on public.whatsapp_cloud_templates for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'whatsapp_cloud_templates' and policyname = 'whatsapp_cloud_templates_insert') then
    create policy whatsapp_cloud_templates_insert on public.whatsapp_cloud_templates for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'whatsapp_cloud_templates' and policyname = 'whatsapp_cloud_templates_update') then
    create policy whatsapp_cloud_templates_update on public.whatsapp_cloud_templates for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'whatsapp_cloud_templates' and policyname = 'whatsapp_cloud_templates_delete') then
    -- the safe side: an owner or admin removes a template also without the key or in a business that cannot write
    create policy whatsapp_cloud_templates_delete on public.whatsapp_cloud_templates for delete to authenticated
      using (app.is_admin(organization_id));
  end if;
end;
$$;

create or replace function app.whatsapp_cloud_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.meta_template_id := null;
    new.submitted_at := null;
    new.decided_at := null;
    new.created_by := auth.uid();
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_cloud_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.whatsapp_cloud_templates t where t.organization_id = new.organization_id) >= 100 then
      raise exception 'too many WhatsApp templates' using errcode = 'P0001', hint = 'whatsapp_cloud_templates:max';
    end if;
  elsif (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body) then
    -- a person's change of the content (the server changes only the status columns): a draft or a rejected template only
    if old.status not in ('draft', 'rejected') then
      raise exception 'a submitted template is not changed' using errcode = 'P0001', hint = 'whatsapp_template:locked';
    end if;
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.decided_at := null;
    new.submitted_at := null;
  end if;
  new.variables := app.whatsapp_template_variables(new.body);
  if new.variables < 0 then
    raise exception 'the template''s variables are not numbered 1, 2, 3' using errcode = 'P0001', hint = 'whatsapp_template:variables';
  end if;
  -- review (1): a marketing template carries the spam law's envelope, judged on every new or changed content
  if new.category = 'marketing'
     and (tg_op = 'INSERT' or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and app.whatsapp_marketing_envelope_problem(new.body) is not null then
    raise exception 'a marketing template needs its envelope' using errcode = 'P0001', hint = 'whatsapp_template:marketing_envelope';
  end if;
  return new;
end;
$$;
revoke all on function app.whatsapp_cloud_templates_guard() from public, anon, authenticated;
create or replace trigger whatsapp_cloud_templates_guard before insert or update on public.whatsapp_cloud_templates
  for each row execute function app.whatsapp_cloud_templates_guard();
create or replace trigger whatsapp_cloud_templates_touch before update on public.whatsapp_cloud_templates
  for each row execute function app.touch_row();
create or replace trigger whatsapp_cloud_templates_audit after insert or update or delete on public.whatsapp_cloud_templates
  for each row execute function app.audit_row();

-- whether the fake provider decides templates (the app.settings key, set only by hand on a test or local stack)
create or replace function app.whatsapp_templates_fake() returns boolean
language sql stable security definer
set search_path = ''
as $$ select coalesce((select s.value from app.settings s where s.key = 'whatsapp_templates_fake'), '') = 'on' $$;
revoke all on function app.whatsapp_templates_fake() from public, anon, authenticated, service_role;

-- The server's decision about a template (the fake provider now; Meta's status events later): approved, rejected or paused
create or replace function app.whatsapp_template_decide(p_org uuid, p_template uuid, p_status text, p_code text, p_meta_id text)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_status not in ('approved', 'rejected', 'paused') then
    return false;
  end if;
  update public.whatsapp_cloud_templates t
     set status = p_status,
         rejection_code = case when p_status = 'rejected' then coalesce(p_code, 'other') end,
         meta_template_id = coalesce(p_meta_id, t.meta_template_id),
         decided_at = now()
   where t.organization_id = p_org and t.id = p_template and t.status in ('pending', 'approved', 'paused');
  return found;
end;
$$;
revoke all on function app.whatsapp_template_decide(uuid, uuid, text, text, text) from public, anon, authenticated, service_role;

-- Submit a draft or a rejected template (owners and admins): pending, then the fake decides while switched on
create or replace function public.whatsapp_template_submit(p_org uuid, p_template uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row public.whatsapp_cloud_templates;
begin
  if auth.uid() is null or p_org is null or p_template is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business cannot write' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;
  select * into v_row from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_template for update;
  if not found then
    raise exception 'template not found' using errcode = 'P0001', hint = 'whatsapp_template:not_found';
  end if;
  if v_row.status not in ('draft', 'rejected') then
    raise exception 'the template was already submitted' using errcode = 'P0001', hint = 'whatsapp_template:locked';
  end if;
  if v_row.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_row.body) is not null then
    raise exception 'a marketing template needs its envelope' using errcode = 'P0001', hint = 'whatsapp_template:marketing_envelope';
  end if;
  update public.whatsapp_cloud_templates t
     set status = 'pending', submitted_at = now(), rejection_code = null, decided_at = null
   where t.organization_id = p_org and t.id = p_template;
  if app.whatsapp_templates_fake() then
    if v_row.name like '%\_reject' then
      perform app.whatsapp_template_decide(p_org, p_template, 'rejected', 'fake_rejected', null);
    else
      perform app.whatsapp_template_decide(p_org, p_template, 'approved', null, 'fake_' || replace(p_template::text, '-', ''));
    end if;
  end if;
  return jsonb_build_object('status', (select t.status from public.whatsapp_cloud_templates t
                                        where t.organization_id = p_org and t.id = p_template));
end;
$$;
revoke all on function public.whatsapp_template_submit(uuid, uuid) from public, anon;
grant execute on function public.whatsapp_template_submit(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- app.job_payload_ok: 021483's body with two lines changed (a person's WhatsApp names the person, sent_by_user_id, and a deal
-- card's WhatsApp its deal, deal_id; both were email/SMS only)
-- ----------------------------------------------------------------------------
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
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- What to send, per job (schema app: RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.whatsapp_sends (
  job_id             uuid primary key references app.jobs (id) on delete cascade,
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  lead_id            uuid,
  contact_id         uuid,
  deal_id            uuid,
  kind               text not null check (kind in ('text', 'template')),
  body               text check (body is null or char_length(body) between 1 and 4096),
  template_id        uuid,
  variables          text[],
  category           text not null check (category in ('marketing', 'utility', 'authentication', 'service')),
  sent_by            uuid,
  counted_on         date,
  balance_wait_since timestamptz,
  charged_at         timestamptz,
  refunded_at        timestamptz,
  recorded_at        timestamptz,
  created_at         timestamptz not null default now(),
  constraint whatsapp_sends_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  -- a template send keeps its template while the template lives (a deleted template empties the column; the composer then
  -- refuses); the sender stays while a member of the business (the composer refuses a sender who is gone)
  constraint whatsapp_sends_shape check (
    (kind = 'text' and template_id is null and variables is null and category = 'service')
    or (kind = 'template' and body is null and category <> 'service')),
  constraint whatsapp_sends_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint whatsapp_sends_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint whatsapp_sends_deal_fk foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete set null (deal_id),
  constraint whatsapp_sends_template_fk foreign key (organization_id, template_id)
    references public.whatsapp_cloud_templates (organization_id, id) on delete set null (template_id),
  constraint whatsapp_sends_sender_fk foreign key (organization_id, sent_by)
    references public.memberships (organization_id, user_id) on delete set null (sent_by)
);
create index if not exists whatsapp_sends_lead_idx on app.whatsapp_sends (organization_id, lead_id);
create index if not exists whatsapp_sends_contact_idx on app.whatsapp_sends (organization_id, contact_id);
create index if not exists whatsapp_sends_sender_idx on app.whatsapp_sends (sent_by, created_at);
create index if not exists whatsapp_sends_deal_idx on app.whatsapp_sends (organization_id, deal_id);
create index if not exists whatsapp_sends_template_idx on app.whatsapp_sends (organization_id, template_id);
create index if not exists whatsapp_sends_member_idx on app.whatsapp_sends (organization_id, sent_by);
create index if not exists whatsapp_sends_open_idx on app.whatsapp_sends (created_at)
  where recorded_at is null and (body is not null or variables is not null or (charged_at is not null and refunded_at is null));
alter table app.whatsapp_sends enable row level security;
revoke all on app.whatsapp_sends from public, anon, authenticated, service_role;

-- review (8): a WhatsApp send waiting for the wallet is a cap waiter (the owners' "cancel the waiting" takes it, as SMS-06's);
-- added not valid here, validated in the next migration (RVW-136)
alter table app.jobs drop constraint if exists jobs_cap_wait_known;
alter table app.jobs add constraint jobs_cap_wait_known
  check (cap_wait is null or cap_wait in ('over_cap', 'day_quota', 'sms_off', 'sms_balance', 'whatsapp_balance')) not valid;

-- review (2): the owners' notice names why an automatic WhatsApp message was not sent (021267's body plus one reason)
create or replace function app.message_send_refusal_text(p_reason text) returns text
language sql immutable
set search_path = ''
as $$
  select case p_reason
    when 'too_long' then 'ארוכה מדי: אחרי מילוי השדות היא עוברת את מספר התווים המותר בערוץ הזה'
    when 'field_not_allowed' then 'יש בתבנית שדה שלא מתאים לסוג ההודעה'
    when 'glued_address' then 'יש בתבנית כתובת צמודה לטקסט'
    when 'external_link' then 'יש בתבנית קישור חיצוני'
    -- SPD-04 (282) ב
    when 'offer' then 'יש בתבנית מחיר, הנחה או מילה שיווקית'
    when 'inactive' then 'התבנית כבויה'
    -- RVW-89: the business's own setup
    when 'unfilled_field' then 'שדה בהודעה לא התמלא (למשל כתובת העסק או הטלפון חסרים בהגדרות המסמכים, או פרט חסר אצל הלקוח)'
    when 'feature_off' then 'סוג ההודעה כבוי בהגדרות או לא כלול בחבילה'
    when 'link_blocked' then 'הקישורים החיצוניים של העסק כובו על ידי צוות המערכת'
    when 'link_invalid' then 'הקישור לביקורת לא תקין'
    -- WA-03 outbound, review (2): an automatic message on WhatsApp is not sent from the connected number
    when 'whatsapp_unsupported' then 'הודעות אוטומטיות ב-WhatsApp עוד לא נשלחות מהמספר המחובר, כי WhatsApp מרשה מחוץ לשיחה רק תבנית שהיא אישרה'
  end;
$$;
revoke all on function app.message_send_refusal_text(text) from public, anon, authenticated;

-- The customer's 24-hour window on a record: the newest inbound WhatsApp message + 24 hours (null = never opened)
create or replace function app.whatsapp_window_until(p_org uuid, p_lead uuid, p_contact uuid) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select max(m.occurred_at) + interval '24 hours'
    from public.messages m
   where m.organization_id = p_org and m.channel = 'whatsapp' and m.direction = 'inbound'
     and ((p_lead is not null and m.lead_id = p_lead) or (p_contact is not null and m.contact_id = p_contact))
$$;
revoke all on function app.whatsapp_window_until(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The business's connection that sends: live, VERIFIED (question 752: nothing sets it yet), with a stored token; the oldest
create or replace function app.whatsapp_send_connection(p_org uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select i.id from public.integrations i
    join app.integration_secrets s on s.organization_id = i.organization_id and s.integration_id = i.id
   where i.organization_id = p_org and i.provider = 'whatsapp_cloud' and i.status in ('connected', 'error')
     and i.verified_at is not null
   order by i.created_at, i.id
   limit 1
$$;
revoke all on function app.whatsapp_send_connection(uuid) from public, anon, authenticated, service_role;

-- 60 a person an hour, across every business
create or replace function app.whatsapp_send_hourly_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 60 $$;
revoke all on function app.whatsapp_send_hourly_limit() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The definer half of a person's send: judges and queues
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_send_enqueue(p_org uuid, p_kind text, p_record uuid, p_text text, p_template uuid,
                                                     p_variables text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_team uuid;
  v_deleted timestamptz;
  v_lead uuid;
  v_contact uuid;
  v_c_owner uuid;
  v_c_team uuid;
  v_c_deleted timestamptz;
  v_phone text;
  v_tpl public.whatsapp_cloud_templates;
  v_category text;
  v_vars text[];
  v_balance app.whatsapp_balances;
  v_payload jsonb;
  v_job uuid;
begin
  if v_user is null or p_org is null or p_record is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('lead', 'contact', 'deal') then
    raise exception 'unknown record type' using errcode = 'P0001', hint = 'whatsapp_send:kind';
  end if;
  -- (761) א the card rule: a member who may write (never a viewer or a support session) in a writable business
  if not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501', hint = 'whatsapp_send:not_permitted';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;

  if p_kind = 'lead' then
    select l.owner_id, l.team_id, l.deleted_at, l.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.leads l where l.organization_id = p_org and l.id = p_record;
    v_lead := p_record;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = p_record;
    v_contact := p_record;
  else
    select d.owner_id, d.team_id, d.deleted_at, d.contact_id into v_owner, v_team, v_deleted, v_contact
      from public.deals d where d.organization_id = p_org and d.id = p_record;
  end if;
  if not found or v_deleted is not null or not app.record_email_readable(p_org, p_kind, p_record, v_owner, v_team) then
    raise exception 'record not found' using errcode = 'P0001', hint = 'whatsapp_send:not_found';
  end if;
  if p_kind = 'deal' then
    if v_contact is null then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_c_owner, v_c_team, v_c_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = v_contact;
    if not found or v_c_deleted is not null
       or not app.record_email_readable(p_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    raise exception 'the record has no phone' using errcode = 'P0001', hint = 'whatsapp_send:no_phone';
  end if;
  if app.whatsapp_send_connection(p_org) is null then
    raise exception 'no connected WhatsApp number' using errcode = 'P0001', hint = 'whatsapp_send:no_number';
  end if;

  if (p_text is null) = (p_template is null) then
    raise exception 'a text or a template' using errcode = 'P0001', hint = 'whatsapp_send:content';
  end if;
  if p_text is not null then
    if not app.whatsapp_text_ok(p_text) then
      raise exception 'the text is empty or too long' using errcode = 'P0001', hint = 'whatsapp_send:text';
    end if;
    if coalesce(app.whatsapp_window_until(p_org, v_lead, v_contact) > now(), false) is not true then
      raise exception 'the customer''s 24-hour window is closed' using errcode = 'P0001', hint = 'whatsapp_send:window_closed';
    end if;
    v_category := 'service';
  else
    select * into v_tpl from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_template;
    if not found or v_tpl.status <> 'approved' then
      raise exception 'the template is not approved' using errcode = 'P0001', hint = 'whatsapp_send:template';
    end if;
    v_vars := coalesce(p_variables, '{}'::text[]);
    if cardinality(v_vars) <> v_tpl.variables
       or exists (select 1 from unnest(v_vars) x where not app.whatsapp_variable_ok(x)) then
      raise exception 'the template''s values are missing or invalid' using errcode = 'P0001', hint = 'whatsapp_send:variables';
    end if;
    v_vars := array(select btrim(x) from unnest(v_vars) with ordinality u(x, n) order by n);
    v_category := v_tpl.category;
  end if;

  -- at most 60 a person an hour across every business, counted under a lock of the person so two tabs cannot pass it together
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_send:' || v_user::text, 0));
  if (select count(*) from app.whatsapp_sends s where s.sent_by = v_user and s.created_at > now() - interval '1 hour')
       >= app.whatsapp_send_hourly_limit() then
    raise exception 'too many WhatsApp messages this hour' using errcode = 'P0001', hint = 'whatsapp_send:rate';
  end if;

  -- WA-06: the wallet loaded and the category priced (judged after every other refusal; the charge itself is the composer's)
  select * into v_balance from app.whatsapp_balances b where b.organization_id = p_org;
  if v_balance.organization_id is null or v_balance.loaded_at is null then
    raise exception 'no WhatsApp balance' using errcode = 'P0001', hint = 'whatsapp_balance:none';
  end if;
  if not exists (select 1 from app.whatsapp_prices p where p.category = v_category and p.price_agorot is not null) then
    raise exception 'no price for the category' using errcode = 'P0001', hint = 'whatsapp_balance:no_price';
  end if;

  v_payload := jsonb_build_object('channel', 'whatsapp',
                                  'message_type', case when v_category = 'marketing' then 'marketing' else 'requested_document' end,
                                  'sent_by_user_id', v_user)
               || case when p_kind = 'lead' then jsonb_build_object('lead_id', p_record)
                       else jsonb_build_object('contact_id', v_contact) end
               || case when p_kind = 'deal' then jsonb_build_object('deal_id', p_record) else '{}'::jsonb end;
  v_job := app.enqueue_job(p_org, 'message.send', v_payload, null);
  insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, deal_id, kind, body, template_id, variables,
                                  category, sent_by)
  values (v_job, p_org, v_lead, case when v_lead is null then v_contact end, case when p_kind = 'deal' then p_record end,
          case when p_text is not null then 'text' else 'template' end,
          case when p_text is not null then btrim(p_text) end, p_template, case when p_template is not null then v_vars end,
          v_category, v_user);
  return jsonb_build_object('job_id', v_job, 'paused', coalesce(app.customer_sending_paused(p_org), false));
end;
$$;
revoke all on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) from public, anon, authenticated;
grant execute on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) to authenticated;

-- The invoker half: the record and the template as the caller reads them (RLS, custom roles included)
create or replace function public.whatsapp_send(p_org uuid, p_kind text, p_record uuid, p_text text, p_template uuid,
                                                p_variables text[])
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_contact uuid;
begin
  if auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('lead', 'contact', 'deal') then
    raise exception 'unknown record type' using errcode = 'P0001', hint = 'whatsapp_send:kind';
  end if;
  if p_kind = 'lead' then
    perform 1 from public.leads l where l.organization_id = p_org and l.id = p_record and l.deleted_at is null;
  elsif p_kind = 'contact' then
    perform 1 from public.contacts c where c.organization_id = p_org and c.id = p_record and c.deleted_at is null;
  else
    select d.contact_id into v_contact from public.deals d
     where d.organization_id = p_org and d.id = p_record and d.deleted_at is null;
  end if;
  if not found then
    raise exception 'record not found' using errcode = 'P0001', hint = 'whatsapp_send:not_found';
  end if;
  if p_kind = 'deal' then
    perform 1 from public.contacts c where c.organization_id = p_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
  end if;
  if p_template is not null then
    perform 1 from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_template;
    if not found then
      raise exception 'the template is not approved' using errcode = 'P0001', hint = 'whatsapp_send:template';
    end if;
  end if;
  return app.whatsapp_send_enqueue(p_org, p_kind, p_record, p_text, p_template, p_variables);
end;
$$;
revoke all on function public.whatsapp_send(uuid, text, uuid, text, uuid, text[]) from public, anon;
grant execute on function public.whatsapp_send(uuid, text, uuid, text, uuid, text[]) to authenticated;

-- Whether a member's card offers WhatsApp sending (booleans and a reason code only): the key, a live verified number, a
-- loaded wallet. The send judges everything again.
create or replace function public.whatsapp_send_ready(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_member(p_org) then
    return jsonb_build_object('ready', false, 'reason', 'member');
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) then
    return jsonb_build_object('ready', false, 'reason', 'feature');
  end if;
  if app.whatsapp_send_connection(p_org) is null then
    return jsonb_build_object('ready', false, 'reason', 'no_number');
  end if;
  if not exists (select 1 from app.whatsapp_balances b where b.organization_id = p_org and b.loaded_at is not null) then
    return jsonb_build_object('ready', false, 'reason', 'no_balance');
  end if;
  return jsonb_build_object('ready', true, 'reason', null);
end;
$$;
revoke all on function public.whatsapp_send_ready(uuid) from public, anon;
grant execute on function public.whatsapp_send_ready(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The count and the charge given back (a refusal, a job the queue ended without sending)
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_usage_give_back(p_job uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_marketing boolean;
  v_day date;
  v_channel text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' then
    return false;
  end if;
  v_channel := v_job.payload ->> 'channel';
  -- review (2): the wallet's charge back (a WhatsApp send of this part only)
  select * into v_send from app.whatsapp_sends s where s.job_id = p_job for update;
  if v_send.job_id is not null and v_send.charged_at is not null and v_send.refunded_at is null then
    if app.whatsapp_balance_refund(v_job.organization_id, p_job) then
      update app.whatsapp_sends s set refunded_at = now() where s.job_id = p_job;
    end if;
  end if;
  if not v_job.usage_counted or v_channel is null or v_channel not in ('email', 'sms', 'whatsapp') then
    return false;
  end if;
  -- review (2): every refusal gives the count back, also for a job with no send row (an automatic chooser's) or of another
  -- channel; the day is the send row's stamp, else the business's today (the send check counted it moments ago)
  v_day := v_send.counted_on;
  if v_day is null then
    select (now() at time zone app.intake_zone(o.timezone))::date into v_day
      from public.organizations o where o.id = v_job.organization_id;
  end if;
  v_marketing := not coalesce((v_job.payload ->> 'message_type') = any (app.service_message_types()), false);
  update app.message_usage_days u
     set marketing = greatest(u.marketing - case when v_marketing then 1 else 0 end, 0),
         service = greatest(u.service - case when v_marketing then 0 else 1 end, 0)
   where u.organization_id = v_job.organization_id and u.channel = v_channel and u.day = v_day;
  -- a later try is counted again by the send check
  update app.jobs j set usage_counted = false where j.id = p_job;
  update app.whatsapp_sends s set counted_on = null where s.job_id = p_job;
  return true;
end;
$$;
revoke all on function app.whatsapp_usage_give_back(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The composer the worker calls (service_role only; the live lease the send check passed)
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_org public.organizations;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_raw_phone text;
  v_on boolean;
  v_deal_contact uuid;
  v_conn public.integrations;
  v_secret text;
  v_tpl public.whatsapp_cloud_templates;
  v_charge text;
  v_refusal text;
  v_answer jsonb;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j set composed_lease = p_lease where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'whatsapp' then
    -- review (2): every refusal gives the count back
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'not_whatsapp');
  end if;
  select * into v_send from app.whatsapp_sends s
   where s.job_id = p_job and s.organization_id = v_job.organization_id for update;
  if v_send.job_id is null then
    -- review (2): a message an automatic chooser queued on WhatsApp (PKG-03's punch card notice, from a message template):
    -- a Cloud message outside the window needs an approved Meta template, which such a template is not, so nothing is
    -- sent; the count back, and the owners told once a day per template (never silent)
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_send_refused(v_job.organization_id,
                                     case when (v_job.payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (v_job.payload ->> 'template_id')::uuid end,
                                     'whatsapp_unsupported');
    return jsonb_build_object('refused', 'whatsapp_unsupported');
  end if;
  update app.whatsapp_sends s
     set counted_on = coalesce(s.counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                                from public.organizations o where o.id = s.organization_id))
   where s.job_id = p_job;
  select s.counted_on into v_send.counted_on from app.whatsapp_sends s where s.job_id = p_job;

  -- every refusal below (not the waits) gives the count and the job's charge back
  <<judge>>
  begin
    select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
    if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
      v_refusal := 'not_writable';
      exit judge;
    end if;
    if coalesce(app.customer_sending_paused(v_org.id), true) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'whatsapp_inbox'), false) then
      v_refusal := 'feature_off';
      exit judge;
    end if;
    -- review (8): the person who sent it is still an active member who writes (never a viewer)
    if v_send.sent_by is null or not exists (
         select 1 from public.memberships m
          where m.organization_id = v_org.id and m.user_id = v_send.sent_by and m.status = 'active' and m.role <> 'viewer') then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    -- the record, live, with its CURRENT phone; the send row and the payload name the same record
    v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'lead_id')::uuid end;
    v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then (v_job.payload ->> 'contact_id')::uuid end;
    if num_nonnulls(v_lead, v_contact) <> 1 or v_lead is distinct from v_send.lead_id or v_contact is distinct from v_send.contact_id then
      v_refusal := 'no_customer';
      exit judge;
    end if;
    if v_lead is not null then
      select l.phone_e164, l.phone into v_phone, v_raw_phone
        from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
    else
      select c.phone_e164, c.phone into v_phone, v_raw_phone
        from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
    end if;
    if not found then
      v_refusal := 'record_gone';
      exit judge;
    end if;
    if nullif(btrim(coalesce(v_phone, '')), '') is null then
      v_refusal := 'no_phone';
      exit judge;
    end if;
    -- the number the send check judged (the record's typed phone, normalized)
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      v_refusal := 'address_changed';
      exit judge;
    end if;
    -- consent again on that number: a service category (free text the customer opened, utility, authentication) is refused
    -- only on the blocklist or an erasure block; marketing needs no opt-out and a recorded grant (cannot check = refused)
    if v_send.category <> 'marketing' then
      v_on := app.consent_service_blocked(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_blocked';
        exit judge;
      end if;
    else
      v_on := app.consent_suppressed(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_suppressed';
        exit judge;
      elsif app.consent_granted(v_org.id, 'whatsapp', v_phone) is not true then
        v_refusal := 'consent_missing';
        exit judge;
      end if;
    end if;
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- the business's live verified connection and its token's ciphertext
    select * into v_conn from public.integrations i where i.id = app.whatsapp_send_connection(v_org.id);
    select s.ciphertext into v_secret from app.integration_secrets s
     where s.organization_id = v_org.id and s.integration_id = v_conn.id;
    if v_conn.id is null or v_secret is null then
      v_refusal := 'no_number';
      exit judge;
    end if;
    if v_send.kind = 'text' then
      if v_send.body is null then
        v_refusal := 'unsupported';
        exit judge;
      end if;
      if coalesce(app.whatsapp_window_until(v_org.id, v_lead, v_contact) > now(), false) is not true then
        v_refusal := 'window_closed';
        exit judge;
      end if;
      -- review (8): the window was opened by the customer's message on the number the record held then; a phone changed to
      -- another number after that message was recorded (the record's audit history, which keeps the typed phone; the webhook
      -- writes a new lead's phone in the same transaction as the message, so the same moment never counts) means the window
      -- is not this number's
      if exists (
           select 1 from public.audit_log a
            where a.organization_id = v_org.id
              and a.entity_type = case when v_lead is not null then 'leads' else 'contacts' end
              and a.entity_id = coalesce(v_lead, v_contact)
              and a.action = 'update'
              and a.changes ? 'phone'
              and app.normalize_phone(a.changes -> 'phone' ->> 'old') is distinct from app.normalize_phone(a.changes -> 'phone' ->> 'new')
              and a.created_at > (select max(m.created_at) from public.messages m
                                   where m.organization_id = v_org.id and m.channel = 'whatsapp' and m.direction = 'inbound'
                                     and ((v_lead is not null and m.lead_id = v_lead)
                                          or (v_contact is not null and m.contact_id = v_contact)))) then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
    else
      select * into v_tpl from public.whatsapp_cloud_templates t
       where t.organization_id = v_org.id and t.id = v_send.template_id for share;
      if v_tpl.id is null or v_tpl.status <> 'approved' or v_tpl.category <> v_send.category then
        v_refusal := 'template_not_approved';
        exit judge;
      end if;
      if v_tpl.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_tpl.body) is not null then
        v_refusal := 'marketing_envelope';
        exit judge;
      end if;
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables then
        v_refusal := 'template_changed';
        exit judge;
      end if;
    end if;
    -- 24 hours of waiting for the wallet: refused
    if v_send.balance_wait_since is not null and v_send.balance_wait_since < now() - interval '24 hours' then
      v_refusal := 'whatsapp_balance_expired';
      exit judge;
    end if;
  end judge;

  if v_refusal is not null then
    -- as SMS: every refusal but 'stale' gives the count back ('paused' too: the next try is counted again)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', v_refusal);
  end if;

  -- WA-06: the charge, idempotent per job (a later try of a charged job charges nothing again)
  v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  if v_charge in ('no_balance', 'no_room') then
    -- as SMS-06's balance wait: the count and the rate slot back, the attempt not counted, tried again in 15 minutes
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_rate_give_back(v_org.id, 'whatsapp', date_trunc('minute', now()));
    -- review (8): a cap waiter, so the owners' "cancel the waiting" (public.message_cancel_waiting) takes it
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:whatsapp_balance',
                          cap_wait = 'whatsapp_balance'
     where j.id = p_job;
    update app.whatsapp_sends s set balance_wait_since = coalesce(s.balance_wait_since, now()) where s.job_id = p_job;
    return jsonb_build_object('refused', 'whatsapp_balance');
  elsif v_charge is not null then
    -- no customer price (or an unknown category): never sent (fail closed)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'no_price');
  end if;
  update app.whatsapp_sends s set balance_wait_since = null, charged_at = coalesce(s.charged_at, now()), refunded_at = null
   where s.job_id = p_job;

  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables));
end;
$$;
revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The recorded message: its text kept beside it (747 א), its charge given back when it failed
-- ----------------------------------------------------------------------------
create or replace function app.messages_whatsapp_outbound_text() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_send app.whatsapp_sends;
  v_body text;
begin
  begin
    select * into v_send from app.whatsapp_sends s where s.job_id = new.job_id and s.organization_id = new.organization_id;
    if v_send.job_id is null then
      return null;
    end if;
    -- review (5): the text is kept only for a message the provider accepted; any other end only empties the copy
    if new.status not in ('sent', 'delivered', 'read') then
      update app.whatsapp_sends s set body = null, variables = null, recorded_at = now() where s.job_id = new.job_id;
      return null;
    end if;
    if v_send.kind = 'text' then
      v_body := v_send.body;
    else
      select app.whatsapp_template_fill(t.body, v_send.variables) into v_body
        from public.whatsapp_cloud_templates t where t.organization_id = new.organization_id and t.id = v_send.template_id;
    end if;
    v_body := nullif(btrim(left(v_body, 4096)), '');
    insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at)
    values (new.organization_id, new.id, new.lead_id, new.contact_id, 'outbound', 'text', v_body, new.occurred_at)
    on conflict (organization_id, message_id) do nothing;
    update app.whatsapp_sends s set body = null, variables = null, recorded_at = now() where s.job_id = new.job_id;
  exception when others then
    -- recording the text never fails the message's own row (or the finish that writes it)
    raise warning 'messages_whatsapp_outbound_text: job % (%)', new.job_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_whatsapp_outbound_text() from public, anon, authenticated, service_role;
create or replace trigger messages_whatsapp_outbound_text
  after insert on public.messages
  for each row
  when (new.channel = 'whatsapp' and new.direction = 'outbound' and new.job_id is not null)
  execute function app.messages_whatsapp_outbound_text();

-- the insert path: a job that ends failed (at the provider or refused by the composer) gives its charge back; an
-- unknown_* outcome (it may have gone out) stays charged
create or replace function app.messages_whatsapp_failed_refund() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    if app.whatsapp_balance_refund(new.organization_id, new.job_id) then
      update app.whatsapp_sends s set refunded_at = now() where s.job_id = new.job_id;
    end if;
  exception when others then
    raise warning 'messages_whatsapp_failed_refund: job % (%)', new.job_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_whatsapp_failed_refund() from public, anon, authenticated, service_role;
create or replace trigger messages_whatsapp_failed_refund
  after insert on public.messages
  for each row
  when (new.channel = 'whatsapp' and new.direction = 'outbound' and new.status = 'failed' and new.job_id is not null
        and coalesce(new.provider_error_code, '') not like 'unknown\_%')
  execute function app.messages_whatsapp_failed_refund();

-- the update path (a failed delivery status from the WA-03 webhook): one statement trigger, in business then job order, so two
-- statements take the wallet rows in one order (SMS-06's rule)
create or replace function app.messages_whatsapp_failed_refund_batch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  -- review (7): the scan itself is guarded too, so it never fails another channel's status update (an SMS report)
  begin
    for v_row in
      select n.organization_id, n.job_id
        from new_rows n
        join old_rows o on o.id = n.id
       where n.channel = 'whatsapp' and n.direction = 'outbound' and n.status = 'failed' and n.job_id is not null
         and o.status is distinct from 'failed'
         and coalesce(n.provider_error_code, '') not like 'unknown\_%'
       order by n.organization_id, n.job_id
    loop
      begin
        if app.whatsapp_balance_refund(v_row.organization_id, v_row.job_id) then
          update app.whatsapp_sends s set refunded_at = now() where s.job_id = v_row.job_id;
        end if;
      exception when others then
        raise warning 'messages_whatsapp_failed_refund_batch: job % (%)', v_row.job_id, sqlstate;
      end;
    end loop;
  exception when others then
    raise warning 'messages_whatsapp_failed_refund_batch: scan (%)', sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_whatsapp_failed_refund_batch() from public, anon, authenticated, service_role;
create or replace trigger messages_whatsapp_failed_refund_batch
  after update on public.messages
  referencing old table as old_rows new table as new_rows
  for each statement execute function app.messages_whatsapp_failed_refund_batch();

-- ----------------------------------------------------------------------------
-- The nightly sweep: a charged job the queue refused gets its charge back; an ended job's text is emptied
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_sends_sweep(p_limit integer default 2000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_n integer := 0;
begin
  for v_row in
    select s.job_id, s.organization_id, j.status, s.charged_at, s.refunded_at
      from app.whatsapp_sends s
      join app.jobs j on j.id = s.job_id
     where s.recorded_at is null
       and (s.body is not null or s.variables is not null or (s.charged_at is not null and s.refunded_at is null))
       and j.status in ('done', 'dead', 'refused')
     order by s.organization_id, s.job_id
     limit greatest(coalesce(p_limit, 0), 0)
  loop
    begin
      -- refused = never sent on any try (a try that may have reached the provider ends the job dead, never refused)
      if v_row.status = 'refused' and v_row.charged_at is not null and v_row.refunded_at is null then
        if app.whatsapp_balance_refund(v_row.organization_id, v_row.job_id) then
          update app.whatsapp_sends s set refunded_at = now() where s.job_id = v_row.job_id;
        end if;
      end if;
      -- done or dead: a charge stays (it may have reached the provider; a failed message gave it back already)
      update app.whatsapp_sends s set body = null, variables = null, recorded_at = coalesce(s.recorded_at, now())
       where s.job_id = v_row.job_id;
      v_n := v_n + 1;
    exception when others then
      raise warning 'whatsapp_sends_sweep: job % (%)', v_row.job_id, sqlstate;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.whatsapp_sends_sweep(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- RVW-152: every daytime minute is at its bound, so the backstop runs at night only (01:25, 03:25, 04:25)
    perform cron.schedule('crm-whatsapp-sends-sweep', '25 1,3,4 * * *', 'select app.whatsapp_sends_sweep(5000);');
  end if;
end;
$$;
