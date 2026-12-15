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
-- * Owner's answers of 15 December 2026: (767) ב the simulated approval stays; (768) ב free text inside the window goes at
--   once even outside the sending hours, a template still waits for them (app.whatsapp_reply_exempt, read by the window line
--   of public.job_message_may_send and the hours move of app.message_move_waiting: one line each, both redefined from their
--   latest bodies, 021365 and 021225); (770) ב a reply goes from the number the customer last wrote to
--   (public.whatsapp_messages.integration_id, written by public.whatsapp_inbound, 021494's body plus that id;
--   app.whatsapp_record_connection), else from the first; free text never from another number ('window_other_connection');
--   (771) א a template's category change is audited by app.audit_row (tested).
-- * Delta review of 15 December 2026: an inbound message keeps the number it came from (whatsapp_messages.from_e164, written
--   by public.whatsapp_inbound); free text goes only to that number while it is still one of the record's own numbers (its
--   phone, or a contact's further phone; else 'window_other_number', which replaces the audit-history check) and only from
--   the connection it came in on (none recorded = 'window_other_connection', fail closed); the marketing envelope needs the
--   reply word הסר in quotation marks; the cap-wait list is re-added only while it lacks 'whatsapp_balance'.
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
-- breaks trimmed, begins with פרסומת, and carries an opt-out instruction: the reply word הסר in quotation marks (any of
-- " ' ״ “ ” on each side), e.g. להסרה השיבו "הסר". A bare הסר (say "הסר דאגות") is no instruction. null = fine, 'prefix' or
-- 'optout' (= marketingEnvelopeProblem(), shared fixture whatsapp-marketing-envelope.json)
create or replace function app.whatsapp_marketing_envelope_problem(p_body text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when btrim(coalesce(p_body, ''), ' ' || chr(9) || chr(10) || chr(13)) not like 'פרסומת%' then 'prefix'
    when btrim(coalesce(p_body, ''), ' ' || chr(9) || chr(10) || chr(13)) !~ '["''״“”]הסר["''״“”]' then 'optout'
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
-- (delta review) only while the list lacks the value, so running this file again after the validation leaves it valid
do $$
begin
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'app.jobs'::regclass and c.conname = 'jobs_cap_wait_known'
                    and pg_get_constraintdef(c.oid) like '%whatsapp_balance%') then
    alter table app.jobs drop constraint if exists jobs_cap_wait_known;
    alter table app.jobs add constraint jobs_cap_wait_known
      check (cap_wait is null or cap_wait in ('over_cap', 'day_quota', 'sms_off', 'sms_balance', 'whatsapp_balance')) not valid;
  end if;
end;
$$;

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
  v_last_conn uuid;
  v_from text;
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
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- owner (770) ב: the live verified connection the customer last wrote to, else the business's first; its token's ciphertext
    select * into v_conn from public.integrations i
     where i.organization_id = v_org.id and i.id = app.whatsapp_record_connection(v_org.id, v_lead, v_contact);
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
      -- (770) ב and the delta review: the customer's newest inbound message names the connection it came in on and the number
      -- it came from. Free text goes only from that connection (none recorded = refused, fail closed) and only to that
      -- number, while it is still one of the record's own numbers (its phone, or a contact's further phone); else refused
      select w.integration_id, w.from_e164 into v_last_conn, v_from
        from public.whatsapp_messages w
       where w.organization_id = v_org.id and w.direction = 'inbound'
         and ((v_lead is not null and w.lead_id = v_lead) or (v_contact is not null and w.contact_id = v_contact))
       order by w.occurred_at desc, w.id desc
       limit 1;
      if v_last_conn is null or v_last_conn is distinct from v_conn.id then
        v_refusal := 'window_other_connection';
        exit judge;
      end if;
      if v_from is null then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
      if v_from is distinct from v_phone then
        if v_contact is not null and exists (
             select 1 from public.contact_channels ch
              where ch.organization_id = v_org.id and ch.contact_id = v_contact and ch.kind = 'phone' and ch.value_e164 = v_from) then
          v_phone := v_from;
        else
          v_refusal := 'window_other_number';
          exit judge;
        end if;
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
    -- consent again on the number the message goes to (review of 15 December 2026: judged after the free text's number): a service category (free text the customer opened, utility, authentication) is refused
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

-- ============================================================================
-- Owner's answers of 15 December 2026
-- ============================================================================
-- (770) ב: a reply goes from the number (connection) the customer last wrote to. public.whatsapp_messages.integration_id
-- (composite FK, set null of the column when the connection is deleted; full index) is written by public.whatsapp_inbound
-- (redefined below: 021494's body plus the connection's id, three lines; test 473's pin) for every inbound message.
alter table public.whatsapp_messages add column if not exists integration_id uuid;
-- the delta review: the number an inbound message came from (E.164, server only like the row; null on outbound rows)
alter table public.whatsapp_messages add column if not exists from_e164 text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_from_e164') then
    alter table public.whatsapp_messages add constraint whatsapp_messages_from_e164
      check (from_e164 is null or (direction = 'inbound' and from_e164 ~ '^[+][1-9][0-9]{6,14}$')) not valid;
  end if;
end;
$$;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_integration_fk') then
    alter table public.whatsapp_messages add constraint whatsapp_messages_integration_fk foreign key (organization_id, integration_id)
      references public.integrations (organization_id, id) on delete set null (integration_id) not valid;
  end if;
end;
$$;
create index if not exists whatsapp_messages_integration_idx on public.whatsapp_messages (organization_id, integration_id);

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
  v_integration uuid;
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
  select i.organization_id, i.id into v_org, v_integration from public.integrations i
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
        -- phone or an email: a neutral 'WhatsApp' stands in for a missing name and stays the lead's name (RVW-197: the
        -- notice, the inquiry and the intake's events already carry it; review M-a: never the number, so the inquiry's
        -- history holds no stand-in phone).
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
          -- review M-a: the number is the intake's own data, not a change: the write is marked as an
          -- automation's for its one statement (as transfer_records does), so it starts no automation, then the
          -- previous value comes back
          v_running := current_setting('app.automation_running', true);
          perform set_config('app.automation_running', 'on', true);
          -- RVW-197: only the number; the name stays the one intake made (the sender's, else 'WhatsApp')
          update public.leads l set phone = v_e164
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
      -- owner (770) ב: the number (connection) the customer wrote to, and the number they wrote from, so a reply goes from
      -- the one to the other
      insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at,
                                            integration_id, from_e164)
      values (v_org, v_message, v_lead, v_contact, 'inbound', v_type, v_body, v_at, v_integration, v_e164);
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

-- The connection a send to this record goes from: the live verified connection (with a stored token) the customer last wrote
-- to; else, for a record with no inbound message on a usable connection, the business's first (app.whatsapp_send_connection)
create or replace function app.whatsapp_record_connection(p_org uuid, p_lead uuid, p_contact uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select i.id
       from public.whatsapp_messages w
       join public.integrations i on i.organization_id = w.organization_id and i.id = w.integration_id
       join app.integration_secrets s on s.organization_id = i.organization_id and s.integration_id = i.id
      where w.organization_id = p_org and w.direction = 'inbound'
        and ((p_lead is not null and w.lead_id = p_lead) or (p_contact is not null and w.contact_id = p_contact))
        and i.provider = 'whatsapp_cloud' and i.status in ('connected', 'error') and i.verified_at is not null
      order by w.occurred_at desc, w.id desc
      limit 1),
    app.whatsapp_send_connection(p_org))
$$;
revoke all on function app.whatsapp_record_connection(uuid, uuid, uuid) from public, anon, authenticated, service_role;


-- (768) ב: free text a person sends inside the customer's 24-hour window is a reply in a conversation the customer opened, so
-- it goes at once even outside the business's sending hours; a template still waits for them. The one rule both readers ask:
-- a WhatsApp message.send job whose send row is free text (the composer judges the window again before it goes)
create or replace function app.whatsapp_reply_exempt(p_job uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.whatsapp_sends s
      join app.jobs j on j.id = s.job_id
     where s.job_id = p_job and s.kind = 'text' and j.kind = 'message.send' and (j.payload ->> 'channel') = 'whatsapp')
$$;
revoke all on function app.whatsapp_reply_exempt(uuid) from public, anon, authenticated, service_role;

-- The send check: 021365's body, one line changed (the window line also asks app.whatsapp_reply_exempt); test 284's pin
CREATE OR REPLACE FUNCTION public.job_message_may_send(p_job uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs%rowtype;
  v_channel text;
  v_type text;
  v_record uuid;
  v_found boolean := false;
  v_email text;
  v_phone text;
  v_address text;
  v_suppressed boolean;
  v_blocked boolean;
  v_reason text;
  v_event_at timestamptz;
  v_paused_at timestamptz;
  v_pause public.org_sending_pauses%rowtype;
  v_open timestamptz;
  v_minute timestamptz;
  v_rate app.message_send_rate%rowtype;
  v_zone text;
  v_today date;
  v_marketing boolean;
  v_used_month integer;
  v_used_day integer;
  v_cap integer;
  v_cap_business integer;
  v_cap_plan integer;
  v_cap_day integer;
  v_wait timestamptz;
  v_hold app.message_cap_holds%rowtype;
  v_held boolean := false;
  -- SMS (owner (210) ב, scope (א2)): the plan's flag and month quota over every SMS to a customer
  v_sms_cap integer;
  v_sms_used integer;
  v_sms_counted boolean := false;
  -- SMS-06: the prepaid balance
  v_balance app.sms_balances;
  v_need integer;
  v_room boolean;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if not found or v_job.kind <> 'message.send' or v_job.status <> 'running'
     or p_lease is null or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('may_send', false, 'reason', 'stale');
  end if;

  v_channel := v_job.payload ->> 'channel';
  v_type := v_job.payload ->> 'message_type';
  if v_job.payload ? 'sender_check_id' then
    -- SMS-01b (owner (211) א): a sender-number check's code goes to the business's own phone the check holds, while the
    -- check is open (not verified, not expired, not dead)
    select true, null, k.phone into v_found, v_email, v_phone
      from app.sms_sender_checks k
     where k.organization_id = v_job.organization_id and k.id = (v_job.payload ->> 'sender_check_id')::uuid
       and k.verified_at is null and k.attempts < app.sms_sender_max_attempts() and k.created_at > now() - interval '1 hour';
  elsif v_job.payload ? 'lead_id' then
    v_record := (v_job.payload ->> 'lead_id')::uuid;
    select true, l.email, l.phone into v_found, v_email, v_phone
      from public.leads l
     where l.organization_id = v_job.organization_id and l.id = v_record and l.deleted_at is null;
  else
    v_record := (v_job.payload ->> 'contact_id')::uuid;
    select true, c.email, c.phone into v_found, v_email, v_phone
      from public.contacts c
     where c.organization_id = v_job.organization_id and c.id = v_record and c.deleted_at is null;
  end if;

  if v_job.payload ? 'event_at' then
    begin
      v_event_at := (v_job.payload ->> 'event_at')::timestamptz;
    exception when others then
      v_event_at := '-infinity';
    end;
  end if;

  -- RVW-105, owner (399) א: during ADM-03's 30-day deletion wait (and only then: deleted, suspended, cancelled and read-only
  -- are refused as before) the business is not writable, yet the message waits like HEB-09's pause instead of being refused
  if not app.org_writable(v_job.organization_id) and not app.org_deletion_waiting(v_job.organization_id) then
    v_reason := 'business_closed';
  elsif v_event_at is not null and v_event_at < now() then
    v_reason := 'event_passed';
  elsif app.org_deletion_waiting(v_job.organization_id) then
    -- uncounted, checked again in 15 minutes (sooner when the deletion is cancelled: trigger org_deletions_release_jobs);
    -- if the business is purged at the end of the 30 days the job goes with it (app.jobs cascades with the business)
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:org_deletion'
     where j.id = p_job;
    return jsonb_build_object('may_send', false, 'reason', 'org_deletion', 'retry', true);
  -- SMS-01b review (6): a sender check's code goes to the business's own phone, not a customer: HEB-09's pause does not hold it
  elsif not (v_job.payload ? 'sender_check_id') and app.customer_sending_paused(v_job.organization_id) then
    select p.paused_at into v_paused_at from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
    if coalesce(v_paused_at, now()) < now() - interval '24 hours' then
      v_reason := 'pause_expired';
    else
      -- (52) ג: wait for the business to resume; not refused, the attempt not counted
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = now() + interval '5 minutes', last_error = 'waiting:sending_paused'
       where j.id = p_job;
      -- the business's other message jobs already due wait with it, in one update (no attempt is counted: they were
      -- not claimed), so a paused business does not churn the queue one job at a time. Only jobs already due: a job
      -- due later is marked when its own time comes, so one due after the resume never carries the mark (review)
      -- (review 5) in id order, through the one batch move
      perform app.message_move_waiting(v_job.organization_id, p_job, now() + interval '5 minutes', 'sending_paused', null, 'pause');
      return jsonb_build_object('may_send', false, 'reason', 'sending_paused', 'retry', true);
    end if;
  end if;

  -- (52) ג after the resume: the business's latest pause lasted more than 24 hours and this job waited through it
  -- (it was told to wait, or it was made before the resume and due by its end) = cancelled, even when no check
  -- happened during the pause (worker down, hourly wake). A job made during the pause for a time after the resume
  -- never waited and is sent (review M-1). Only the latest pause is known: a re-pause before an older long pause's
  -- backlog drained forgets it (review L-a, accepted)
  if v_reason is null and not (v_job.payload ? 'sender_check_id') then
    select * into v_pause from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
    if found and not v_pause.paused and v_pause.paused_at is not null and v_pause.resumed_at is not null
       and v_pause.resumed_at - v_pause.paused_at > interval '24 hours'
       and (v_job.last_error = 'waiting:sending_paused'
            or (v_job.created_at <= v_pause.resumed_at and v_job.next_run_at <= v_pause.resumed_at)) then
      v_reason := 'pause_expired';
    end if;
  end if;

  if v_reason is not null then
    null;
  elsif not coalesce(v_found, false) then
    v_reason := 'record_gone';
  else
    v_address := nullif(btrim(case when v_channel = 'email' then v_email else v_phone end), '');
    if v_address is null then
      v_reason := 'no_address';
    else
      if v_type = any (app.service_message_types()) then
        -- CNS-07, owner (73) א: a service message goes after an ordinary opt-out from marketing, never to an address on
        -- the blocklist or blocked by a privacy erasure (the address, business-wide; cannot check = refused)
        v_blocked := app.consent_service_blocked(v_job.organization_id, v_channel, v_address);
        if v_blocked is null then
          v_reason := 'consent_unknown';
        elsif v_blocked then
          v_reason := 'consent_blocked';
        end if;
      else
        -- marketing (every type not in the service list, or none): no opt-out, and a recorded grant for the channel
        v_suppressed := app.consent_suppressed(v_job.organization_id, v_channel, v_address);
        if v_suppressed is null then
          v_reason := 'consent_unknown';
        elsif v_suppressed then
          v_reason := 'consent_suppressed';
        elsif app.consent_granted(v_job.organization_id, v_channel, v_address) is not true then
          v_reason := 'consent_missing';
        end if;
      end if;
    end if;
  end if;

  if v_reason is null then
    -- MSG-06 (119)-(120): outside the business's sending hours the message waits for the window, uncounted; a verification
    -- code always goes, and a meeting reminder goes when its meeting starts before the window opens
    -- SPD-04 (120) ג: the window exemption is app.message_window_exempt (verification_code, instant_reply); the rates below
    -- keep app.message_always_sends (verification_code only, (136) ב)
    -- owner (768) ב: a WhatsApp free-text reply inside the customer's 24-hour window goes at once too
    if not app.message_window_exempt(v_type) and not app.whatsapp_reply_exempt(p_job) then
      v_open := app.message_window_open_at(v_job.organization_id, now());
      if v_open > now() and not (v_type = 'meeting_reminder' and v_event_at is not null and v_event_at < v_open) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = v_open, last_error = 'waiting:sending_hours'
         where j.id = p_job;
        -- the business's other due message jobs that would wait too (app.message_move_waiting 'hours': never a pause-marked
        -- one or one still covered by the latest long pause, never one that always goes, a meeting reminder or a cap waiter)
        perform app.message_move_waiting(v_job.organization_id, p_job, v_open, 'sending_hours', null, 'hours');
        return jsonb_build_object('may_send', false, 'reason', 'sending_hours', 'retry', true);
      end if;
    end if;

    -- MSG-06 (121) א: at most app.message_rate_per_minute(channel) a minute per business and channel; the row is the
    -- business's lock for the channel, so two workers never pass the limit together
    v_minute := date_trunc('minute', now());
    insert into app.message_send_rate (organization_id, channel, minute_start, sent)
    values (v_job.organization_id, v_channel, v_minute, 0)
    on conflict (organization_id, channel) do nothing;
    select * into v_rate from app.message_send_rate r
     where r.organization_id = v_job.organization_id and r.channel = v_channel for update;

    -- MSG-05 (122) ג, (123) ב, (125) ב: a marketing message over the month's cap (the business's, or the plan's email quota)
    -- or over the plan's daily email quota waits, uncounted; a service message is never held by them. A job counted on an
    -- earlier attempt (the provider failed, it is tried again) already holds its place
    v_marketing := not coalesce(v_type = any (app.service_message_types()), false);
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_job.organization_id;
    v_zone := coalesce(v_zone, 'Asia/Jerusalem');
    v_today := (now() at time zone v_zone)::date;
    if v_marketing then
      v_cap_business := app.message_business_cap(v_job.organization_id, v_channel);
      v_cap_plan := app.message_plan_cap(v_job.organization_id, v_channel, 'month');
      v_cap_day := app.message_plan_cap(v_job.organization_id, v_channel, 'day');
      v_cap := least(v_cap_business, v_cap_plan);
      select coalesce(sum(u.marketing), 0)::integer,
             coalesce(sum(u.marketing) filter (where u.day = v_today), 0)::integer
        into v_used_month, v_used_day
        from app.message_usage_days u
       where u.organization_id = v_job.organization_id and u.channel = v_channel
         and u.day >= date_trunc('month', v_today)::date and u.day <= v_today;
    end if;
    -- (135) ב: a full month's cap holds the business's channel until the cap is raised, also across a new month; the hold
    -- keeps the cap it filled at and is lifted only by a higher cap (or none)
    if v_marketing and not v_job.usage_counted then
      select * into v_hold from app.message_cap_holds h
       where h.organization_id = v_job.organization_id and h.channel = v_channel;
      v_held := found and v_hold.cleared_at is null;
      if v_held and (v_cap is null or v_cap > v_hold.held_cap) then
        update app.message_cap_holds h set cleared_at = now()
         where h.organization_id = v_job.organization_id and h.channel = v_channel;
        v_held := false;
      end if;
      if not v_held and v_cap is not null and v_used_month >= v_cap then
        insert into app.message_cap_holds (organization_id, channel, held_cap, held_at, cleared_at)
        values (v_job.organization_id, v_channel, v_cap, now(), null)
        on conflict (organization_id, channel) do update
          set held_cap = excluded.held_cap, held_at = excluded.held_at, cleared_at = null;
        v_held := true;
      end if;
    end if;
    if v_marketing and not v_job.usage_counted and (v_held or (v_cap_day is not null and v_used_day >= v_cap_day)) then
      if v_held then
        -- the cap is full: checked again every 15 minutes, so a raised cap lets it go (a new month does not)
        v_wait := now() + interval '15 minutes';
        v_reason := 'over_cap';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                       v_cap_plan is not null and v_cap_plan = v_cap, v_today);
      else
        -- the plan's daily email quota: the next day in the business's zone
        v_wait := greatest((v_today + 1)::timestamp at time zone v_zone, now() + interval '1 minute');
        v_reason := 'day_quota';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'day', v_used_day, v_cap_day, true, v_today);
      end if;
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_wait, last_error = 'waiting:' || v_reason, cap_wait = v_reason
       where j.id = p_job;
      -- the channel's other due marketing messages wait with it (app.message_move_waiting 'cap': never a pause-marked one,
      -- one still covered by the latest long pause, a service type or one already counted)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_wait, v_reason, v_channel, 'cap');
      return jsonb_build_object('may_send', false, 'reason', v_reason, 'retry', true);
    end if;
    -- SMS-06 (owner 18 November 2026, answers (437) א, (438) א): an SMS is paid from the business's prepaid balance of segments
    -- (app.sms_balances), never from a monthly plan quota any more. Every SMS to a customer (never the sender-number code)
    -- needs the plan's `sms` flag (the channel offered at all) and a balance loaded once and not cleared (else the channel is
    -- off). A marketing SMS goes only while the balance holds its segments; a service SMS (app.service_message_types) down to
    -- minus app.sms_service_overdraft() (50), which the next pack covers. The segments are the ones the composer counted on an
    -- earlier try (app.jobs.sms_segments), else 1: the composer charges the real count of the final text. Without room the job
    -- waits uncounted (15 minutes, cap_wait 'sms_balance', so the owners' cancel takes it too), and a job that has waited for
    -- the balance more than 24 hours is cancelled ('sms_balance_expired'). Read under the channel's rate row lock taken above.
    if v_channel = 'sms' and v_type is distinct from 'verification_code' and not v_job.usage_counted then
      if not coalesce(app.org_has_feature(v_job.organization_id, 'sms'), false) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '1 hour', last_error = 'waiting:sms_off', cap_wait = 'sms_off'
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_off', 'retry', true);
      end if;
      v_need := greatest(coalesce(v_job.sms_segments, 1), 1);
      select * into v_balance from app.sms_balances b where b.organization_id = v_job.organization_id;
      v_room := v_balance.organization_id is not null and v_balance.loaded_at is not null
                and v_balance.balance - v_need >= case when v_marketing then 0 else -app.sms_service_overdraft() end;
      if not v_room then
        if v_job.sms_balance_wait_since is not null and v_job.sms_balance_wait_since < now() - interval '24 hours' then
          update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                                last_error = 'refused:sms_balance_expired'
           where j.id = p_job;
          insert into app.job_cancel_counts (organization_id, reason, pending)
          values (v_job.organization_id, 'sms_balance_expired', 1)
          on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
          return jsonb_build_object('may_send', false, 'reason', 'sms_balance_expired');
        end if;
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '15 minutes', last_error = 'waiting:sms_balance',
                              cap_wait = 'sms_balance', sms_balance_wait_since = coalesce(j.sms_balance_wait_since, now())
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_balance', 'retry', true);
      end if;
      v_sms_counted := true;
    end if;
    -- (review 6) the cap no longer holds this job: it is not a cap waiter any more
    if v_job.cap_wait is not null then
      update app.jobs j set cap_wait = null where j.id = p_job;
    end if;
    -- (136) ב: a verification code never waits for a rate and uses none; every other message passes the business's rate,
    -- then (133) ג the system-wide rate of the channel
    if not app.message_always_sends(v_type) then
    if v_rate.minute_start = v_minute and v_rate.sent >= app.message_rate_per_minute(v_channel) then
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:rate'
       where j.id = p_job;
      -- the channel's other due marketing messages (app.message_move_waiting 'rate': never a service type, a pause-marked
      -- one, one still covered by the latest long pause or a cap waiter)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_minute + interval '1 minute', 'rate', v_channel, 'rate');
      return jsonb_build_object('may_send', false, 'reason', 'rate', 'retry', true);
    end if;
    if not app.message_take_system_rate(v_channel, v_minute) then
      -- the whole system's minute is full for the channel: this job waits for the next minute, uncounted (other businesses'
      -- jobs are never moved from here)
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:system_rate'
       where j.id = p_job;
      return jsonb_build_object('may_send', false, 'reason', 'system_rate', 'retry', true);
    end if;
    update app.message_send_rate r
       set minute_start = v_minute, sent = case when r.minute_start = v_minute then r.sent + 1 else 1 end
     where r.organization_id = v_job.organization_id and r.channel = v_channel;
    end if;

    -- MSG-05: the message is counted once, marketing or service, on the business's day; then the notices of the month's cap
    if not v_job.usage_counted then
      insert into app.message_usage_days (organization_id, channel, day, marketing, service)
      values (v_job.organization_id, v_channel, v_today, case when v_marketing then 1 else 0 end, case when v_marketing then 0 else 1 end)
      on conflict (organization_id, channel, day) do update
        set marketing = app.message_usage_days.marketing + excluded.marketing,
            service = app.message_usage_days.service + excluded.service;
      update app.jobs j set usage_counted = true where j.id = p_job;
      -- SMS-06: no monthly quota counter any more (app.sms_quota_months keeps its history); the composer charges the job's
      -- segments from the balance, only for a job this check passed (sms_metered). SMS-06 follow-up (item 4): the wait for
      -- the balance is NOT ended here: the composer may still find no room for the final text, and its wait then goes on
      -- from when it began; app.sms_balance_charge ends it when the charge is taken
      if v_sms_counted then
        update app.jobs j set sms_metered = true where j.id = p_job;
      end if;
      if v_marketing and v_cap is not null and v_cap > 0 then
        v_used_month := v_used_month + 1;
        if v_used_month >= v_cap then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                         v_cap_plan is not null and v_cap_plan = v_cap, v_today);
        elsif v_used_month::bigint * 5 >= v_cap::bigint * 4 then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'warn', v_used_month, v_cap, false, v_today);
        end if;
      end if;
    end if;

    -- MSG-03: this lease passed the check; finish_job records the message only for such an attempt
    update app.jobs j set send_checked_lease = p_lease where j.id = p_job;
    return jsonb_build_object('may_send', true);
  end if;
  update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                        last_error = 'refused:' || v_reason
   where j.id = p_job;
  insert into app.job_cancel_counts (organization_id, reason, pending)
  values (v_job.organization_id, v_reason, 1)
  on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
  return jsonb_build_object('may_send', false, 'reason', v_reason);
end;
$function$;
revoke all on function public.job_message_may_send(uuid, uuid) from public, anon, authenticated;
grant execute on function public.job_message_may_send(uuid, uuid) to service_role;

-- The batch move: 021225's body, one line added (the hours move never takes a WhatsApp free-text reply)
CREATE OR REPLACE FUNCTION app.message_move_waiting(p_org uuid, p_except uuid, p_wait timestamp with time zone, p_mark text, p_channel text, p_kind text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_resumed timestamptz;
  v_count integer;
begin
  if p_kind <> 'pause' then
    select p.resumed_at into v_resumed
      from public.org_sending_pauses p
     where p.organization_id = p_org and not p.paused and p.paused_at is not null and p.resumed_at is not null
       and p.resumed_at - p.paused_at > interval '24 hours';
  end if;
  with picked as (
    select j.id
      from app.jobs j
     where j.organization_id = p_org and j.kind = 'message.send' and j.id <> p_except
       and j.status in ('queued', 'failed') and j.next_run_at <= now()
       and (p_kind = 'pause' or j.last_error is distinct from 'waiting:sending_paused')
       and (v_resumed is null or not (j.created_at <= v_resumed and j.next_run_at <= v_resumed))
       and case p_kind
             when 'pause' then true
             when 'hours' then not app.message_window_exempt(j.payload ->> 'message_type')
                               and not app.whatsapp_reply_exempt(j.id)
                               and (j.payload ->> 'message_type') is distinct from 'meeting_reminder'
                               and j.cap_wait is null
             when 'rate' then (j.payload ->> 'channel') = p_channel
                              and not coalesce((j.payload ->> 'message_type') = any (app.service_message_types()), false)
                              and j.cap_wait is null
             when 'cap' then (j.payload ->> 'channel') = p_channel
                             and not coalesce((j.payload ->> 'message_type') = any (app.service_message_types()), false)
                             and not j.usage_counted
             else false
           end
     order by j.id
       for update of j
  ), moved as (
    update app.jobs j
       set next_run_at = p_wait, last_error = 'waiting:' || p_mark,
           cap_wait = case when p_kind = 'cap' then p_mark else j.cap_wait end
      from picked x
     where j.id = x.id
    returning 1
  )
  select count(*)::integer into v_count from moved;
  return v_count;
end;
$function$;
revoke all on function app.message_move_waiting(uuid, uuid, timestamptz, text, text, text) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- RVW-152: every daytime minute is at its bound, so the backstop runs at night only (01:25, 03:25, 04:25)
    perform cron.schedule('crm-whatsapp-sends-sweep', '25 1,3,4 * * *', 'select app.whatsapp_sends_sweep(5000);');
  end if;
end;
$$;
