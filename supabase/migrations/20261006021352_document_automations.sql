-- =============================================================================
-- DOC-18: automations on accounting documents
-- =============================================================================
-- Spec (SPEC-ADDITIONS 6.5): triggers "a document was issued", "paid", "overdue"; an action "prepare a draft document"; full
-- automatic issuing only when the business explicitly turned it on. Lead's choices (owner questions in DECISIONS.md):
-- * document_issued (deal and contact rules, plan key documents): a document the invoice provider issued through Mexuz.
--   Written by the AFTER INSERT trigger accounting_documents_emit_issued only while public.invoice_issue_record names its
--   request in the transaction-local setting app.document_issue_request (021343) and that request is of the document's
--   business and provider: the rule of DOC-15's accounting_documents_zz_document_message, so a document taken in from the
--   provider (a future documents.pull / documents.import) or typed by hand never starts it. A credit invoice starts credit_invoice_issued instead (owner answers below).
--   document_recorded (AUT-04) is unchanged: it starts on EVERY document that enters the system, typed or issued, so an
--   issued document starts both kinds of rules.
-- * document_paid (deal and contact rules, plan keys documents AND payments): an active tax invoice or proforma whose
--   balance reached 0 (public.money_allocation_state's state 'paid'; a proforma billed by an active tax invoice is judged by
--   that invoice, as COL-03 and COL-04 do). Judged at commit by DEFERRABLE INITIALLY DEFERRED constraint triggers on
--   payment_allocations and opening_credit_allocations (a counted allocation inserted or changed), so several allocations
--   in one transaction are judged once on the final state. Once per document (app.document_paid_events, RLS on, no grants,
--   cascades with the document): a document that becomes unpaid again (a refund, an undone allocation) and is paid again
--   starts nothing a second time. An invoice-receipt is paid on issue and is not a debt: it starts document_paid at insert (owner answers below). An
--   invoice recorded over an already paid proforma moves no allocation and starts nothing. A failure is caught (one
--   warning): an allocation's commit never fails because of an automation.
-- * "Overdue" is AUT-04's existing scheduled debt_overdue trigger (deal and contact, days after the due date): reused, not
--   duplicated.
-- * Action prepare_document {document_type: tax_invoice | tax_invoice_receipt | receipt | proforma} (deal and contact rules,
--   plan key documents): the "draft" is a TASK, never a document and never a request to the provider. One open task for the
--   record's usable owner (app.automation_member, else no owner), due today (the next working day on a rest day, CAL-03),
--   titled with the type and the record's name, linked to the deal (and its contact) or the contact, and marked by the
--   server-only tasks.document_prepare_type; its row links to the issue page of that record with the type chosen, where a
--   person who may issue (DOC-17) checks and confirms. An open marked task of the same type on the same record is not made
--   twice (the step is ok with the warning 'an open task to prepare this document already exists'). Full automatic issuing
--   is not built (the spec's "only if the business turned it on": an owner question).
-- * AUT-06: the facts of both triggers are the document id of the run's own outbox event; a retry runs only while an issued
--   document is still active, and while a paid document is still active and paid in full. AUT-07 counting is unchanged.
-- * app.automation_trigger_feature, app.automation_trigger_flags, app.automation_event_matches, app.process_outbox,
--   app.automation_run_facts and app.automation_event_still_holds are 021336's bodies with the new types' lines only;
--   app.run_automation_actions is 021224's body with the prepare_document branch and its warning only.
-- Owner's answers (23 November 2026):
-- * (468) ג: a credit invoice the provider issued through Mexuz starts its own trigger type credit_invoice_issued (deal and
--   contact rules, the flags of document_issued), never document_issued.
-- * (470) ב, (469) א: a tax invoice-receipt the provider issued through Mexuz also starts document_paid at once (it is paid on
--   issue), once per document (app.document_paid_events); app.document_paid_now holds for an active invoice-receipt.
-- * (476) ב: a tax invoice-receipt typed in Mexuz (inserted with no provider: a person's insert, or a server path such as
--   quick_sale) also starts document_paid on insert, once per document, by the AFTER INSERT trigger
--   accounting_documents_emit_paid_typed (same payload, so the doc_types filter applies). A document pulled from the provider
--   (provider set, no issue request) starts nothing (467); document_issued stays only for issue through Mexuz.
-- * (471) ב: document_issued and document_paid take an optional trigger_config.doc_types (a non-empty array of distinct types of
--   that trigger's closed list: issued tax_invoice | tax_invoice_receipt | receipt | proforma, paid tax_invoice |
--   tax_invoice_receipt | proforma; absent = every type), judged on a person's save by the invoker trigger
--   automations_doc_types_check (hint automation:doc_types; = docTypesProblem() in TS) and in app.automation_event_matches.
-- * (465) א, (466) א, (467) א: as built (prepare_document makes a task only; nothing is issued by an automation; a document
--   taken in from the provider never starts document_issued).
-- Review of 23 November 2026:
-- * Both new constraints are added NOT VALID here and validated in 20261006021353_document_automations_validate.sql, so the
--   scan never runs under this file's ACCESS EXCLUSIVE lock (RVW-136).
-- * The paid judge takes no row lock: it reads the documents and allocations plainly, and app.document_paid_events has no
--   FK to the document (see the table), so commit never locks a document out of PAY-02's order. 40P01, 40001 and 55P03 in
--   either emitter are raised again (never swallowed); any other error only warns.
-- * Accepted: each counted allocation row runs public.money_allocation_state for its document at commit, so a bulk path
--   (a payment allocated over many documents) pays one call per row; the calls are per document and indexed.
-- * prepare_document takes a transaction advisory lock per (business, record, type) before its "one open task" check, and
--   links a deal's contact only while that contact is live.
-- Every statement is safe to run twice. No drops but the constraint's own replacement, no row removal.
-- =============================================================================

-- ----------------------------------------------------------------------------
-- The task mark of the prepare_document step (server only: no client grant)
-- ----------------------------------------------------------------------------
alter table public.tasks add column if not exists document_prepare_type text;
alter table public.tasks drop constraint if exists tasks_document_prepare_type_check;
alter table public.tasks add constraint tasks_document_prepare_type_check
  check (document_prepare_type is null or document_prepare_type in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma'))
  not valid;

-- ----------------------------------------------------------------------------
-- Once per document: the paid event
-- ----------------------------------------------------------------------------
-- Ids only, and no foreign key to the document on purpose (review of 23 November 2026): an FK insert takes KEY SHARE on the
-- document row at commit, and for an allocation onto a billed proforma the row judged is its invoice, which PAY-02's lock
-- order (payment, document, proforma) may have a concurrent allocation holding while it waits for the proforma this
-- transaction holds (40P01). A document is deleted only with its business (organizations cascade below) or by the one-time
-- reset of 021195 (already applied); a row whose document is gone only lingers as ids, never matches a live document again
-- (ids are uuids) and is removed with its business; the rows hold no personal data, so erasure has nothing to clear here.
create table if not exists app.document_paid_events (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  document_id     uuid not null,
  paid_at         timestamptz not null default now(),
  primary key (organization_id, document_id)
);
alter table app.document_paid_events enable row level security;
revoke all on table app.document_paid_events from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (471) ב: the optional document-type filter of document_issued and document_paid
-- ----------------------------------------------------------------------------
-- The closed list per trigger type (= DOC_TYPE_TRIGGERS in src/features/automations/definitions.ts; keep in step)
create or replace function app.automation_doc_types(p_trigger text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_trigger
    when 'document_issued' then array['tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma']
    when 'document_paid' then array['tax_invoice', 'tax_invoice_receipt', 'proforma']
  end
$$;
revoke all on function app.automation_doc_types(text) from public, anon, service_role;

-- the filter's shape: null = fine, else the problem (= docTypesProblem() in TS)
create or replace function app.automation_doc_types_problem(p_trigger text, p_config jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_config is null or not (p_config ? 'doc_types') then null
    when app.automation_doc_types(p_trigger) is null then 'not_allowed'
    when jsonb_typeof(p_config -> 'doc_types') <> 'array' or jsonb_array_length(p_config -> 'doc_types') = 0 then 'shape'
    when exists (select 1 from jsonb_array_elements(p_config -> 'doc_types') e
                  where jsonb_typeof(e) <> 'string' or not (e #>> '{}' = any (app.automation_doc_types(p_trigger)))) then 'unknown'
    when (select count(*) from jsonb_array_elements_text(p_config -> 'doc_types'))
         <> (select count(distinct x) from jsonb_array_elements_text(p_config -> 'doc_types') x) then 'repeated'
  end
$$;
revoke all on function app.automation_doc_types_problem(text, jsonb) from public, anon, service_role;

-- event matching: no filter = every type; a stored filter that is not well formed matches nothing (fail closed)
create or replace function app.automation_doc_type_ok(p_config jsonb, p_doc_type text) returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when p_config is null or not (p_config ? 'doc_types') then true
    when jsonb_typeof(p_config -> 'doc_types') <> 'array' then false
    else coalesce(p_config -> 'doc_types' ? p_doc_type, false)
  end
$$;
revoke all on function app.automation_doc_type_ok(jsonb, text) from public, anon, authenticated, service_role;

-- a person's save (invoker: current_user tells a person from the server; the server's own writes are not judged)
create or replace function app.automations_doc_types_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (tg_op = 'INSERT' or new.trigger_type is distinct from old.trigger_type or new.trigger_config is distinct from old.trigger_config)
     and app.automation_doc_types_problem(new.trigger_type, new.trigger_config) is not null then
    raise exception 'the document types of the rule are invalid' using errcode = 'P0001', hint = 'automation:doc_types';
  end if;
  return new;
end;
$$;
-- invoker: a person's save runs it and its two helpers with the person's rights (as app.automations_conditions_check)
revoke all on function app.automations_doc_types_check() from public, anon, service_role;
grant execute on function app.automations_doc_types_check() to authenticated;
grant execute on function app.automation_doc_types_problem(text, jsonb) to authenticated;
grant execute on function app.automation_doc_types(text) to authenticated;

create or replace trigger automations_doc_types_check before insert or update of trigger_type, trigger_config on public.automations
  for each row execute function app.automations_doc_types_check();

-- ----------------------------------------------------------------------------
-- The trigger types
-- ----------------------------------------------------------------------------
alter table public.automations drop constraint if exists automations_trigger_type_check;
alter table public.automations add constraint automations_trigger_type_check check (trigger_type = any (array[
  'created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'no_activity', 'stuck_in_stage', 'birthday',
  'task_due_soon', 'date_reached', 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted',
  'quote_declined', 'quote_expired', 'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
  'debt_overdue', 'form_submitted', 'schedule', 'manual', 'customer_dormant', 'payment_link_failed',
  'payment_link_abandoned', 'document_issued', 'document_paid', 'credit_invoice_issued'])) not valid;

CREATE OR REPLACE FUNCTION app.automation_trigger_feature(p_trigger text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_trigger in ('payment_received', 'payment_confirmed') then 'payments'
    when p_trigger in ('quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired') then 'quotes'
    when p_trigger = 'document_recorded' then 'documents'
    -- DOC-18: a document the provider issued through Mexuz, and a document paid in full (app.automation_trigger_flags adds
    -- payments for the latter)
    when p_trigger in ('document_issued', 'document_paid', 'credit_invoice_issued') then 'documents'
    -- LNK-05: the link's own key (app.automation_trigger_flags adds payments)
    when p_trigger in ('payment_link_failed', 'payment_link_abandoned') then 'payment_links'
  end
$function$;
revoke all on function app.automation_trigger_feature(text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.automation_trigger_flags(p_trigger text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_trigger = 'debt_overdue' then array['documents', 'payments']
    -- DOC-18: a document is paid by payments
    when p_trigger = 'document_paid' then array['documents', 'payments']
    -- LNK-05: payment links need payments and payment links
    when p_trigger in ('payment_link_failed', 'payment_link_abandoned') then array['payments', 'payment_links']
    when app.automation_trigger_feature(p_trigger) is not null then array[app.automation_trigger_feature(p_trigger)]
    else array[]::text[]
  end
$function$;
revoke all on function app.automation_trigger_flags(text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.automation_event_matches(p_auto automations, p_event outbox_events, p_record jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select p_auto.entity_type = p_event.entity_type and case p_auto.trigger_type
    when 'created' then p_event.event_type = p_auto.entity_type || '.created'
    when 'field_changed' then p_event.event_type = p_auto.entity_type || '.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? (p_auto.trigger_config ->> 'field')
      -- AUT-03: any built-in column or a custom field ('cf:<key>'); the value compared as text
      and ((p_auto.trigger_config ->> 'to') is null
           or app.automation_field_value(p_record, p_auto.trigger_config ->> 'field') #>> '{}' = p_auto.trigger_config ->> 'to')
    when 'task_completed' then p_event.event_type = 'task.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'done'
    when 'deal_won' then p_event.event_type = 'deal.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'won'
    when 'deal_lost' then p_event.event_type = 'deal.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'lost'
    -- PAY-07: at least min_agorot when the rule sets it (a value that is not a JSON number is ignored)
    when 'payment_received' then p_event.event_type = 'payment_received'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'amount_agorot') = 'number'
              and (p_event.payload ->> 'amount_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    -- PAY-07 (owner, 21 October 2026, answer 3): the payment was confirmed; the same minimum
    when 'payment_confirmed' then p_event.event_type = 'payment_confirmed'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'amount_agorot') = 'number'
              and (p_event.payload ->> 'amount_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    -- AUT-04: the commercial events, one outbox event per linked record (the record type is matched above)
    when 'quote_viewed' then p_event.event_type = 'quote_viewed'
    -- the owner, 25 October 2026 (4 ב): at least min_agorot of the quote's amount before VAT (net_total_agorot, after the
    -- document discount), when the rule sets it; the payment triggers' rule (a value that is not a JSON number is ignored)
    when 'quote_accepted' then p_event.event_type = 'quote_accepted'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'net_total_agorot') = 'number'
              and (p_event.payload ->> 'net_total_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    when 'quote_declined' then p_event.event_type = 'quote_declined'
    when 'quote_expired' then p_event.event_type = 'quote_expired'
    when 'document_recorded' then p_event.event_type = 'document_recorded'
    -- DOC-18: the provider issued a document through Mexuz (public.invoice_issue_record), and a tax invoice or proforma was
    -- paid in full (its balance reached 0)
    -- (471) ב: only the chosen document types when the rule names them (app.automation_doc_type_ok)
    when 'document_issued' then p_event.event_type = 'document_issued'
      and app.automation_doc_type_ok(p_auto.trigger_config, p_event.payload ->> 'doc_type')
    when 'document_paid' then p_event.event_type = 'document_paid'
      and app.automation_doc_type_ok(p_auto.trigger_config, p_event.payload ->> 'doc_type')
    -- (468) ג: a credit invoice the provider issued through Mexuz
    when 'credit_invoice_issued' then p_event.event_type = 'credit_invoice_issued'
    -- LNK-05: a payment link of the record failed, or the customer abandoned it (opened and did not pay in 24 hours, or it
    -- expired unpaid)
    when 'payment_link_failed' then p_event.event_type = 'payment_link_failed'
    when 'payment_link_abandoned' then p_event.event_type = 'payment_link_abandoned'
    when 'meeting_scheduled' then p_event.event_type = 'meeting_scheduled'
    when 'meeting_cancelled' then p_event.event_type = 'meeting_cancelled'
    when 'meeting_no_show' then p_event.event_type = 'meeting_no_show'
    -- AUT-03: a public form created or matched the record; only the chosen form when the rule names one
    when 'form_submitted' then p_event.event_type = 'form_submitted'
      and ((p_auto.trigger_config ->> 'form_id') is null or p_event.payload ->> 'form_id' = p_auto.trigger_config ->> 'form_id')
    -- AUT-03: a fixed schedule (app.run_schedule_automations) and the card's button (public.run_manual_automation) never
    -- start from an event
    when 'schedule' then false
    -- RET-01: the dormant scan (app.run_dormant_automations) never starts from an event
    when 'customer_dormant' then false
    when 'manual' then false
    else false
  end
$function$;
revoke all on function app.automation_event_matches(public.automations, public.outbox_events, jsonb) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.process_outbox(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event public.outbox_events%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_count integer := 0;
begin
  for v_event in
    select * from public.outbox_events e
     where e.processed_at is null
       -- tried earlier in this run (same transaction): wait for the next run
       and (e.last_attempt_at is null or e.last_attempt_at < now())
     order by e.id limit p_limit for update skip locked
  loop
    begin
      if coalesce(v_event.payload ->> 'origin', '') not in ('automation', 'import') and app.org_writable(v_event.organization_id) then
        for v_auto in
          select * from public.automations a
           where a.organization_id = v_event.organization_id and a.is_active and a.entity_type = v_event.entity_type
             and a.trigger_type in ('created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'payment_received',
                                   'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired',
                                   'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
                                   'form_submitted', 'payment_link_failed', 'payment_link_abandoned',
                                   'document_issued', 'document_paid', 'credit_invoice_issued')
             -- AUT-04: a rule whose trigger belongs to a module runs only while the plan has it; LNK-05: every flag it
             -- needs (app.automation_trigger_flags; one flag for every earlier type, so the same answer for them)
             and app.automation_trigger_flags_ok(a.organization_id, a.trigger_type)
        loop
          v_record := app.automation_record(v_event.entity_type, v_event.organization_id, v_event.entity_id);
          if v_record is not null and app.automation_event_matches(v_auto, v_event, v_record) then
            perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
          end if;
        end loop;
      end if;
      update public.outbox_events set processed_at = now(), attempts = attempts + 1, last_attempt_at = now() where id = v_event.id;
    exception when others then
      update public.outbox_events
         set attempts = attempts + 1, last_error = left(sqlerrm, 500), last_attempt_at = now(),
             processed_at = case when attempts + 1 >= 5 then now() end
       where id = v_event.id;
    end;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.process_outbox(integer) from public, anon, authenticated;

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
        'select coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))',
        p_entity || '_id', app.automation_table(p_entity))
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
$function$;
revoke all on function app.automation_run_facts(text, jsonb, text, uuid, uuid, text) from public, anon, authenticated, service_role;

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
        'select coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))',
        p_entity || '_id', app.automation_table(p_entity))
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
$function$;
revoke all on function app.automation_event_still_holds(text, jsonb, text, uuid, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- document_issued: the provider issued a document through Mexuz
-- ----------------------------------------------------------------------------
-- The rule of app.accounting_documents_document_message (021339): only while public.invoice_issue_record names its request
-- in app.document_issue_request, and the request is of this document's business and provider. Keep the two in step.
create or replace function app.emit_document_issued() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_setting text := coalesce(current_setting('app.document_issue_request', true), '');
  v_event text := case when new.doc_type = 'credit_invoice' then 'credit_invoice_issued' else 'document_issued' end;
begin
  if new.status <> 'active' or new.doc_type not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma', 'credit_invoice')
     or v_setting !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  begin
    if exists (select 1 from app.invoice_issue_requests r
                where r.organization_id = new.organization_id and r.id = v_setting::uuid and r.provider = new.provider) then
      -- (468) ג: a credit invoice starts credit_invoice_issued, every other type document_issued
      perform app.emit_commercial_event(new.organization_id, v_event,
        jsonb_build_object('document_id', new.id, 'doc_type', new.doc_type, 'amount_agorot', new.amount_agorot),
        jsonb_build_object('deal', new.deal_id, 'contact', new.contact_id));
      -- (470) ב: an invoice-receipt is paid on issue: document_paid at once, once per document
      if new.doc_type = 'tax_invoice_receipt' and new.amount_agorot > 0 then
        insert into app.document_paid_events (organization_id, document_id) values (new.organization_id, new.id)
        on conflict (organization_id, document_id) do nothing;
        if found then
          perform app.emit_commercial_event(new.organization_id, 'document_paid',
            jsonb_build_object('document_id', new.id, 'doc_type', new.doc_type, 'amount_agorot', new.amount_agorot),
            jsonb_build_object('deal', new.deal_id, 'contact', new.contact_id));
        end if;
      end if;
    end if;
  exception
    -- a deadlock, a serialization failure or a lock not taken is raised again (the caller's transaction retries it), as
    -- LNK-04b's app.payment_link_owner_notice: the event is never lost silently
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
      raise;
    when others then
    -- an automation never fails the record of an issued document
    raise warning 'document issue events not written for document % (SQLSTATE %)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.emit_document_issued() from public, anon, authenticated, service_role;

create or replace trigger accounting_documents_emit_issued after insert on public.accounting_documents
  for each row when (new.provider is not null and new.provider_document_id is not null)
  execute function app.emit_document_issued();

-- (476) ב: a tax invoice-receipt typed in Mexuz (no provider) is paid on its face: document_paid on insert, once per document
create or replace function app.emit_document_paid_typed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' or new.doc_type <> 'tax_invoice_receipt' or new.provider is not null or new.amount_agorot <= 0 then
    return null;
  end if;
  begin
    insert into app.document_paid_events (organization_id, document_id) values (new.organization_id, new.id)
    on conflict (organization_id, document_id) do nothing;
    if found then
      perform app.emit_commercial_event(new.organization_id, 'document_paid',
        jsonb_build_object('document_id', new.id, 'doc_type', new.doc_type, 'amount_agorot', new.amount_agorot),
        jsonb_build_object('deal', new.deal_id, 'contact', new.contact_id));
    end if;
  exception
    -- a deadlock, a serialization failure or a lock not taken is raised again; the event is never lost silently
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
      raise;
    when others then
    -- any other failure never fails the record of the document
    raise warning 'document paid event not written for document % (SQLSTATE %)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.emit_document_paid_typed() from public, anon, authenticated, service_role;

create or replace trigger accounting_documents_emit_paid_typed after insert on public.accounting_documents
  for each row when (new.provider is null and new.doc_type = 'tax_invoice_receipt')
  execute function app.emit_document_paid_typed();

-- ----------------------------------------------------------------------------
-- document_paid: an active tax invoice or proforma paid in full (an invoice-receipt: on insert, issued or typed)
-- ----------------------------------------------------------------------------
-- Paid now = public.money_allocation_state's state 'paid' (a billed proforma reads 'transferred': its invoice is judged), or an
-- active invoice-receipt (paid on issue, (470) ב).
create or replace function app.document_paid_now(p_org uuid, p_document uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    exists (select 1 from public.accounting_documents d
             where d.organization_id = p_org and d.id = p_document and d.status = 'active'
               and d.doc_type = 'tax_invoice_receipt' and d.amount_agorot > 0)
    or (exists (select 1 from public.accounting_documents d
                 where d.organization_id = p_org and d.id = p_document and d.status = 'active'
                   and d.doc_type in ('tax_invoice', 'proforma') and d.amount_agorot > 0)
        and (public.money_allocation_state(p_org, array[p_document], '{}'::uuid[]) -> 'documents' -> 0 ->> 'state') = 'paid'),
    false)
$$;
revoke all on function app.document_paid_now(uuid, uuid) from public, anon, authenticated, service_role;

-- at commit, for a counted allocation (payment_allocations or opening_credit_allocations) inserted or changed
create or replace function app.emit_document_paid() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc uuid;
  v_row public.accounting_documents;
begin
  if new.released_at is not null or new.removed_at is not null then
    return null;
  end if;
  begin
    -- a proforma billed by an active tax invoice owes through the invoice (COL-03's rule)
    select coalesce((select i.id from public.accounting_documents p
                       join public.accounting_documents i
                         on i.organization_id = p.organization_id and i.proforma_id = p.id and i.status = 'active'
                      where p.organization_id = new.organization_id and p.id = new.document_id and p.doc_type = 'proforma'
                      limit 1), new.document_id)
      into v_doc;
    if not app.document_paid_now(new.organization_id, v_doc) then
      return null;
    end if;
    insert into app.document_paid_events (organization_id, document_id) values (new.organization_id, v_doc)
    on conflict (organization_id, document_id) do nothing;
    if not found then
      return null;
    end if;
    select * into v_row from public.accounting_documents d where d.organization_id = new.organization_id and d.id = v_doc;
    perform app.emit_commercial_event(new.organization_id, 'document_paid',
      jsonb_build_object('document_id', v_row.id, 'doc_type', v_row.doc_type, 'amount_agorot', v_row.amount_agorot),
      jsonb_build_object('deal', v_row.deal_id, 'contact', v_row.contact_id));
  exception
    -- a deadlock, a serialization failure or a lock not taken is raised again: the commit fails and is retried by its
    -- caller, so the event is never lost silently (LNK-04b's rule)
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
      raise;
    when others then
    -- any other failure never fails the commit of an allocation (one warning; the document is not marked, so a later
    -- allocation change judges it again)
    raise warning 'document_paid event not written for document % (SQLSTATE %)', new.document_id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.emit_document_paid() from public, anon, authenticated, service_role;

-- Constraint triggers, deferred to commit. CREATE OR REPLACE is not available for constraint triggers: each is created only
-- when missing; one of these names that is not a deferred constraint trigger is refused.
do $$
declare
  v_plain text;
begin
  select string_agg(t.tgname, ', ') into v_plain
    from pg_trigger t
   where (t.tgrelid, t.tgname) in (('public.payment_allocations'::regclass, 'payment_allocations_document_paid'),
                                   ('public.opening_credit_allocations'::regclass, 'opening_credit_allocations_document_paid'))
     and not (t.tgconstraint <> 0 and t.tgdeferrable and t.tginitdeferred);
  if v_plain is not null then
    raise exception 'DOC-18: % exist as plain triggers; they must be deferred constraint triggers', v_plain
      using errcode = '55000';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.payment_allocations'::regclass
                  and tgname = 'payment_allocations_document_paid' and not tgisinternal) then
    create constraint trigger payment_allocations_document_paid
      after insert or update on public.payment_allocations
      deferrable initially deferred
      for each row execute function app.emit_document_paid();
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.opening_credit_allocations'::regclass
                  and tgname = 'opening_credit_allocations_document_paid' and not tgisinternal) then
    create constraint trigger opening_credit_allocations_document_paid
      after insert or update on public.opening_credit_allocations
      deferrable initially deferred
      for each row execute function app.emit_document_paid();
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The prepare_document step: a task, never a document
-- ----------------------------------------------------------------------------
-- Raises the step's error, or answers null / the warning 'an open task to prepare this document already exists'.
create or replace function app.automation_prepare_document(p_auto public.automations, p_entity text, p_id uuid, p_type text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_record jsonb;
  v_contact uuid;
  v_deal uuid;
  v_zone text;
  v_local timestamp;
  v_due timestamptz;
  v_title text;
begin
  if p_entity not in ('deal', 'contact') then
    raise exception 'a document is prepared on a deal or a contact';
  end if;
  if p_type is null or p_type not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma') then
    raise exception 'the document type is invalid';
  end if;
  if not app.org_has_feature(v_org, 'documents') then
    raise exception 'documents are not in the plan';
  end if;
  v_record := app.automation_record(p_entity, v_org, p_id);
  if v_record is null then
    raise exception 'the record no longer exists';
  end if;
  if (v_record ->> 'deleted_at') is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    v_deal := p_id;
    -- the deal's contact only while it is live in the business (not in the bin)
    select c.id into v_contact from public.contacts c
     where c.organization_id = v_org and c.id = (v_record ->> 'contact_id')::uuid and c.deleted_at is null;
  else
    v_contact := p_id;
  end if;
  -- one open task per record and type: two runs at once are serialized by a transaction lock on (business, record, type)
  perform pg_advisory_xact_lock(hashtext('prepare_document:' || v_org::text), hashtext(p_id::text || ':' || p_type));
  if exists (select 1 from public.tasks t
              where t.organization_id = v_org and t.document_prepare_type = p_type and t.status = 'open'
                and t.deleted_at is null
                and case when p_entity = 'deal' then t.deal_id = p_id else t.contact_id = p_id and t.deal_id is null end) then
    return 'an open task to prepare this document already exists';
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_local := now() at time zone v_zone;
  v_due := (app.add_business_days(v_org, v_local::date, 0) + v_local::time) at time zone v_zone;
  v_title := left('להפיק ' || app.document_type_label(p_type) || ': ' || app.automation_display_name(v_record), 300);
  insert into public.tasks (organization_id, title, description, task_type, due_at, owner_id, contact_id, deal_id,
                            document_prepare_type)
  values (v_org, v_title,
          left('האוטומציה "' || p_auto.name || '" ביקשה להכין את המסמך. שום מסמך לא הופק ולא נשלח לספק: בודקים את הפרטים ומפיקים מהמשימה.', 1000),
          'todo', v_due, app.automation_member(v_org, (v_record ->> 'owner_id')::uuid), v_contact, v_deal, p_type);
  return null;
end;
$$;
revoke all on function app.automation_prepare_document(public.automations, text, uuid, text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.run_automation_actions(p_auto automations, p_entity text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := p_auto.organization_id;
  v_table text := app.automation_table(p_entity);
  v_record jsonb;
  v_action jsonb;
  v_type text;
  v_steps jsonb := '[]'::jsonb;
  v_name text;
  v_title text;
  v_user uuid;
  v_id uuid;
  v_due timestamptz;
  v_task_type text;
  v_count integer;
  v_kind public.lead_status_kind;
  v_reason text;
  v_warning text;
  v_warning_name text;
  v_kept uuid;
  v_zone text;
  v_local timestamp;
  -- CAP-08: a distribution rule that names one person
  v_rule_user uuid;
  -- CAP-08 review: the team the route chose (a rule's team or the step's) and the owner before the step
  v_route_team uuid;
  v_prev_owner uuid;
  v_set_owner uuid;
  -- AUT-01: the field a set_field step writes
  v_field text;
  v_key text;
  v_value jsonb;
  v_def uuid;
  v_field_type text;
  v_options jsonb;
  v_read_only boolean;
  v_unique boolean;
  -- AUT-01 part B: a relative date
  v_relative boolean;
  v_date date;
  -- AUT-02: a create_deal step
  v_pipeline uuid;
  v_stage uuid;
  v_amount bigint;
  v_contact uuid;
  v_company uuid;
  v_hint text;
  v_note_lead uuid;
  v_note_deal uuid;
  -- DEAL-08 follow-up: a create_deal step that follows its source deal
  v_source public.deals;
  v_line public.deal_lines;
  v_skipped integer;
  v_claims text;
  v_claim_sub text;
  -- AUT-02 (rest): a create_quote step
  v_template public.quote_templates;
  v_tline public.quote_template_lines;
  v_day date;
  v_mode boolean;
  v_rate integer;
  v_list uuid;
  v_contact_list uuid;
  v_contact_co uuid;
  v_price bigint;
  v_p_price bigint;
  v_p_incl boolean;
  v_p_kind text;
  v_tier_price bigint;
  v_tier_bp integer;
  v_tier_incl boolean;
  v_source_kind text;
  v_list_used uuid;
  v_pos integer;
  -- AUT-02 follow-up: every warning of a create_quote step (the first is also 'warning')
  v_warnings text[];
begin
  for v_action in select * from jsonb_array_elements(p_auto.actions) loop
    v_type := v_action ->> 'type';
    v_record := app.automation_record(p_entity, v_org, p_id);
    v_name := app.automation_display_name(v_record);
    v_warning_name := null;
    begin
      if v_record is null then
        raise exception 'the record no longer exists';
      end if;

      if v_type = 'create_task' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'משימה'), '{{name}}', v_name), 300);
        v_due := null;
        v_warning := null;
        -- HEB-03: due in N business days (0..60), at the current local time of day
        if v_action ? 'due_in_business_days' then
          if jsonb_typeof(v_action -> 'due_in_business_days') = 'number'
             and (v_action ->> 'due_in_business_days')::numeric between 0 and 60
             and (v_action ->> 'due_in_business_days')::numeric = trunc((v_action ->> 'due_in_business_days')::numeric) then
            select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
            v_zone := coalesce(v_zone, 'Asia/Jerusalem');
            v_local := now() at time zone v_zone;
            v_due := (app.add_business_days(v_org, v_local::date, (v_action ->> 'due_in_business_days')::numeric::int) + v_local::time)
                     at time zone v_zone;
          else
            v_warning := 'the business-day offset is invalid';
          end if;
        end if;
        if v_due is null and (v_action ? 'due_in_minutes' or v_action ? 'due_in_days') then
          v_due := now()
            + make_interval(mins => coalesce((v_action ->> 'due_in_minutes')::int, 0))
            + make_interval(days => coalesce((v_action ->> 'due_in_days')::int, 0));
        end if;
        v_user := case when v_action ->> 'assign' = 'user'
                       then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                       else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
        v_task_type := case when v_action ->> 'task_type' in ('todo', 'call', 'meeting', 'follow_up')
                            then v_action ->> 'task_type' else 'todo' end;
        insert into public.tasks (organization_id, title, task_type, due_at, owner_id, lead_id, contact_id, company_id, deal_id)
        values (
          v_org, v_title, v_task_type, v_due, v_user,
          case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end,
          case when p_entity = 'contact' then p_id when p_entity in ('task', 'deal') then (v_record ->> 'contact_id')::uuid end,
          case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end,
          case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end);

      elsif v_type = 'notify' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'עדכון מאוטומציה'), '{{name}}', v_name), 200);
        if v_action ->> 'to' = 'admins' then
          insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
          select v_org, m.user_id, 'automation', v_title, p_entity, p_id
            from public.memberships m
           where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
          get diagnostics v_count = row_count;
        else
          v_user := case when v_action ->> 'to' = 'user'
                         then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                         else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
          v_count := 0;
          if v_user is not null then
            insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
            values (v_org, v_user, 'automation', v_title, p_entity, p_id);
            v_count := 1;
          end if;
        end if;
        if v_count = 0 then
          raise exception 'nobody to notify';
        end if;

      elsif v_type = 'assign_owner' then
        v_warning := null;
        if v_action ->> 'mode' = 'round_robin' then
          if (v_action ->> 'team_id') is not null and not exists (
            select 1 from public.teams t where t.organization_id = v_org and t.id = (v_action ->> 'team_id')::uuid) then
            raise exception 'the team no longer exists';
          end if;
          v_rule_user := null;
          if p_entity = 'lead' then
            -- CAP-08: the rules (source, requested product, language, list field; a team or one
            -- person), then the pick
            select p.owner_id, p.rule_user, p.team_id into v_user, v_rule_user, v_route_team
              from app.lead_distribution_route(v_org, (v_action ->> 'team_id')::uuid, now(),
                                               app.lead_routing_context(v_org, p_id), '{}'::uuid[]) p;
          else
            v_user := app.next_lead_owner(v_org, (v_action ->> 'team_id')::uuid);
          end if;
          if v_rule_user is not null then
            -- a rule's person: the HEB-08 rule of a fixed person, as the "assign to a person" step
            -- the lead's team: the rule's person's by app.default_team()'s rule, else as it is
            v_id := app.member_default_team(v_org, v_rule_user);
            v_prev_owner := (v_record ->> 'owner_id')::uuid;
            v_set_owner := app.assign_lead_owner_auto(v_org, p_id, v_rule_user, coalesce(v_id, (v_record ->> 'team_id')::uuid));
            if v_set_owner is null then
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- set after the owner change (which applies default_team to the new owner, a deputy too),
            -- so the team is the person's whoever took the lead; only when the owner changed to the
            -- person or their deputy, or the lead had no owner before (review: a lead that stays with
            -- the owner it has keeps its team too)
            if v_id is not null
               and (v_prev_owner is null or (v_set_owner is not null and v_set_owner is distinct from v_prev_owner)) then
              update public.leads set team_id = v_id
               where organization_id = v_org and id = p_id and team_id is distinct from v_id;
            end if;
            v_user := null;
          elsif v_user is null then
            raise exception 'nobody is available';
          elsif p_entity = 'lead' then
            -- CAP-08 review: as intake does, the lead takes the team the route chose (a rule's team,
            -- else the step's), in the same statement as the owner, so default_team leaves it; no team
            -- chosen (the step names the whole business): the owner's default team, as before
            update public.leads
               set owner_id = v_user, team_id = coalesce(v_route_team, team_id)
             where organization_id = v_org and id = p_id;
            v_user := null;
          end if;
        else
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
          -- HEB-08: a lead goes through the one rule for automatic assignment of a fixed
          -- person (present: them; away: their deputy; away with none: no owner, and back to
          -- them on their return)
          if p_entity = 'lead' then
            v_warning := null;
            if app.assign_lead_owner_auto(v_org, p_id, v_user, (v_record ->> 'team_id')::uuid) is null then
              -- the lead keeps the owner it has (owner, 14 October 2026): say who it stays with
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- assigned (or left unowned) above
            v_user := null;
          end if;
        end if;
        if v_user is not null then
          execute format('update public.%I set owner_id = $1 where organization_id = $2 and id = $3', v_table)
            using v_user, v_org, p_id;
        end if;

      elsif v_type = 'add_tag' then
        if p_entity = 'task' then
          raise exception 'tasks have no tags';
        end if;
        select t.id into v_id from public.tags t where t.organization_id = v_org and t.id = (v_action ->> 'tag_id')::uuid;
        if v_id is null then
          raise exception 'the tag no longer exists';
        end if;
        execute format(
          'update public.%I set tag_ids = case when $1 = any (tag_ids) then tag_ids else array_append(tag_ids, $1) end
            where organization_id = $2 and id = $3', v_table)
          using v_id, v_org, p_id;

      elsif v_type = 'set_lead_status' then
        if p_entity <> 'lead' then
          raise exception 'only for leads';
        end if;
        select s.id, s.kind into v_id, v_kind from public.lead_statuses s
         where s.organization_id = v_org and s.id = (v_action ->> 'status_id')::uuid and s.kind <> 'converted';
        if v_id is null then
          raise exception 'the status no longer exists';
        end if;
        v_warning := null;
        if v_kind = 'disqualified' then
          -- the reason is kept by id and read by name now, so a renamed reason still works;
          -- only an active reason of this organization counts (a hidden, deleted or foreign id does not)
          v_reason := null;
          -- absent, null, empty or blank: no reason was set (an old rule); anything else is looked up
          if nullif(btrim(v_action ->> 'reason_id'), '') is null then
            v_warning := 'no reason is set';
          else
            select r.name into v_reason from public.disqualify_reasons r
             where r.organization_id = v_org and r.is_active
               and r.id::text = (v_action ->> 'reason_id');
            if v_reason is null then
              v_warning := 'the reason no longer exists';
            end if;
          end if;
          -- status and reason in one update: leads_disqualify_reason keeps a reason a server write sets
          -- together with the move, and clears the old one when none is given
          if v_reason is not null then
            update public.leads set status_id = v_id, disqualify_reason = v_reason where organization_id = v_org and id = p_id;
          else
            update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
          end if;
        else
          update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
        end if;

      elsif v_type = 'move_deal_stage' then
        if p_entity <> 'deal' then
          raise exception 'only for deals';
        end if;
        select s.id into v_id from public.stages s
         where s.organization_id = v_org and s.id = (v_action ->> 'stage_id')::uuid
           and s.pipeline_id = (v_record ->> 'pipeline_id')::uuid;
        if v_id is null then
          raise exception 'the stage is not in this deal''s pipeline';
        end if;
        update public.deals set stage_id = v_id where organization_id = v_org and id = p_id;

      elsif v_type = 'set_field' then
        -- AUT-01: one field of the record: a custom field ("cf:<key>", any type, checked as a person's
        -- write is) or a built-in field (source_id on leads, contacts and deals; task_type on tasks; part B, owner
        -- 18 October 2026: preferred_channel and preferred_locale on leads and contacts, expected_close_date on deals;
        -- never a name or a phone: an automation does not rewrite identity).
        -- An absent or null value clears the field (task_type cannot be empty).
        -- Part B: a date field (expected_close_date, a date or datetime custom field) may take a relative date
        -- {"relative": {"days": 0..365, "unit": "calendar" | "business"}}, worked out when the step runs (an AUT-06 retry
        -- works it out again at its own time) from today in the business's zone (business days by app.add_business_days;
        -- 0 = today, or the next working day). An invalid one leaves the field as it is: the step is ok with a warning.
        v_warning := null;
        v_field := v_action ->> 'field';
        v_value := case when jsonb_typeof(v_action -> 'value') is distinct from 'null' then v_action -> 'value' end;
        v_relative := jsonb_typeof(v_value) = 'object' and v_value ? 'relative';
        if v_field like 'cf:%' then
          if p_entity not in ('lead', 'contact', 'company', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_key := substr(v_field, 4);
          v_def := null;
          select f.id, f.field_type, f.options, f.is_read_only, f.is_unique
            into v_def, v_field_type, v_options, v_read_only, v_unique
            from public.field_definitions f
           where f.organization_id = v_org and f.object_type = p_entity and f.key = v_key and f.is_active;
          if v_def is null then
            raise exception 'the field no longer exists';
          end if;
          -- part B: a relative date becomes the field's own value (a datetime keeps the current local time, to the minute)
          if v_relative then
            if v_field_type not in ('date', 'datetime') then
              raise exception 'the value does not fit the field';
            end if;
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            elsif v_field_type = 'date' then
              v_value := to_jsonb(to_char(v_date, 'YYYY-MM-DD'));
            else
              select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
              v_zone := coalesce(v_zone, 'Asia/Jerusalem');
              v_local := date_trunc('minute', now() at time zone v_zone);
              v_value := to_jsonb(to_char(((v_date + v_local::time) at time zone v_zone) at time zone 'UTC',
                                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
            end if;
          end if;
          if v_warning is null then
          if not app.custom_value_ok(v_field_type, v_options, v_value) then
            raise exception 'the value does not fit the field';
          end if;
          -- a "user" field holds a member of the record's organization (as app.check_custom_fields)
          if v_field_type = 'user' and v_value is not null and not exists (
            select 1 from public.memberships m
             where m.organization_id = v_org and m.user_id = (v_value #>> '{}')::uuid) then
            raise exception 'the value does not fit the field';
          end if;
          -- FLD-07: a filled read-only value stays (an empty one may be filled once)
          if v_read_only and not app.custom_value_empty(v_record -> 'custom_fields' -> v_key)
             and (v_record -> 'custom_fields' -> v_key) is distinct from v_value then
            raise exception 'the field is read-only';
          end if;
          -- FLD-07: a unique field is judged now, inside this step, as intake_submit does, so a taken
          -- value fails the step instead of the whole run at commit
          begin
            if v_unique then
              set constraints app.custom_unique_values_value immediate;
            end if;
            execute format(
              'update public.%I
                  set custom_fields = case when $1 is null then coalesce(custom_fields, ''{}''::jsonb) - $2
                                           else coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($2, $1) end
                where organization_id = $3 and id = $4', v_table)
              using v_value, v_key, v_org, p_id;
            if v_unique then
              set constraints app.custom_unique_values_value deferred;
            end if;
          exception when unique_violation then
            -- (the rollback of this block restores the mode too; said again for clarity)
            set constraints app.custom_unique_values_value deferred;
            raise exception 'the value is already on another record';
          end;
          end if;
        elsif v_field = 'source_id' then
          if p_entity not in ('lead', 'contact', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_id := null;
          if v_value is not null then
            select s.id into v_id from public.lead_sources s
             where s.organization_id = v_org and s.id::text = (v_value #>> '{}') and s.is_active;
            if v_id is null then
              raise exception 'the source no longer exists';
            end if;
          end if;
          -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 3): on a lead or a contact an automation only fills an empty
          -- first source (source, campaign and UTM all empty); otherwise the step is ok with a warning and nothing changes
          if (p_entity = 'lead' and exists (
                select 1 from public.leads l
                 where l.organization_id = v_org and l.id = p_id and not app.first_source_empty(l.source_id, l.campaign, l.utm)))
             or (p_entity = 'contact' and exists (
                select 1 from public.contacts c
                 where c.organization_id = v_org and c.id = p_id and not app.first_source_empty(c.source_id, c.campaign, c.utm))) then
            v_warning := 'the first source is already set';
          else
            execute format('update public.%I set source_id = $1 where organization_id = $2 and id = $3', v_table)
              using v_id, v_org, p_id;
          end if;
        elsif v_field = 'task_type' then
          if p_entity not in ('task') then
            raise exception 'the field does not fit this record';
          end if;
          if v_value is null or (v_value #>> '{}') not in ('todo', 'call', 'meeting', 'follow_up') then
            raise exception 'the value does not fit the field';
          end if;
          update public.tasks set task_type = (v_value #>> '{}') where organization_id = v_org and id = p_id;
        elsif v_field = 'preferred_channel' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_channel_check, leads_preferred_channel_check; CONTACT_CHANNELS)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['phone', 'whatsapp', 'email', 'sms'])) then
            raise exception 'the value does not fit the field';
          end if;
          -- the source (owner, 26 October 2026): a record that has one keeps it (option ג: form stays form, manual stays
          -- manual); a new channel on a record with no source makes it 'form' (answer ב), so a later public form may replace
          -- it; writing the channel the record already has changes nothing; clearing clears it (app.preferred_channel_source
          -- leaves a server write's source as given, empties it with the channel). The right-hand side reads the old row.
          execute format(
            'update public.%I set preferred_channel = $1,'
            ' preferred_channel_source = case when $1 is not null and preferred_channel_source is null'
            ' and preferred_channel is distinct from $1 then ''form'' else preferred_channel_source end'
            ' where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'preferred_locale' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_locale_check, leads_preferred_locale_check; CONTACT_LOCALES)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es'])) then
            raise exception 'the value does not fit the field';
          end if;
          execute format('update public.%I set preferred_locale = $1 where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'expected_close_date' then
          if p_entity not in ('deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_date := null;
          if v_relative then
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            end if;
          elsif v_value is not null then
            if jsonb_typeof(v_value) <> 'string' or not app.custom_value_ok('date', '[]'::jsonb, v_value) then
              raise exception 'the value does not fit the field';
            end if;
            v_date := (v_value #>> '{}')::date;
          end if;
          if v_warning is null then
            update public.deals set expected_close_date = v_date where organization_id = v_org and id = p_id;
          end if;
        else
          raise exception 'the field does not fit this record';
        end if;

      elsif v_type = 'create_deal' then
        -- AUT-02: a new deal for the record's customer. A contact gives itself and its company, a company itself, a
        -- deal or a task its contact and company (a link to a record in the recycle bin is left out). A lead becomes
        -- a deal by conversion, not here. A deal made from a deal names it as the previous deal (DEAL-11).
        v_warning := null;
        if p_entity not in ('contact', 'company', 'deal', 'task') then
          raise exception 'a lead becomes a deal by conversion';
        end if;
        v_pipeline := null;
        v_stage := null;
        v_source := null;
        if p_entity = 'deal' then
          select d.* into v_source from public.deals d where d.organization_id = v_org and d.id = p_id;
        end if;
        -- DEAL-08 follow-up: "pipeline": "source" = the triggering deal's sales process, in its first open stage; when the
        -- trigger is not a deal, or that process is gone or has no open stage, the step's own pipeline_id rule below
        if v_action ->> 'pipeline' = 'source' and v_source.id is not null then
          select s.pipeline_id, s.id into v_pipeline, v_stage
            from public.stages s
            join public.pipelines p on p.organization_id = s.organization_id and p.id = s.pipeline_id
           where s.organization_id = v_org and s.pipeline_id = v_source.pipeline_id and s.kind = 'open' and p.deleted_at is null
           order by s.position, s.created_at, s.id
           limit 1;
        end if;
        if v_pipeline is null then
        select p.id into v_pipeline from public.pipelines p
         where p.organization_id = v_org and p.id::text = (v_action ->> 'pipeline_id') and p.deleted_at is null;
        if v_pipeline is null then
          raise exception 'the pipeline no longer exists';
        end if;
        v_stage := null;
        if nullif(btrim(v_action ->> 'stage_id'), '') is not null then
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.id::text = (v_action ->> 'stage_id')
             and s.kind = 'open';
          if v_stage is null then
            raise exception 'the stage is not an open stage of the pipeline';
          end if;
        else
          -- no stage chosen: the pipeline's first open stage
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.kind = 'open'
           order by s.position, s.created_at, s.id
           limit 1;
          if v_stage is null then
            raise exception 'the pipeline has no open stage';
          end if;
        end if;
        end if;
        -- the value in agorot: a whole number from 0 to 100,000,000,000 (a billion shekels); absent or null = empty
        v_amount := 0;
        if jsonb_typeof(v_action -> 'amount_agorot') is not null and jsonb_typeof(v_action -> 'amount_agorot') <> 'null' then
          if jsonb_typeof(v_action -> 'amount_agorot') <> 'number'
             or (v_action ->> 'amount_agorot')::numeric < 0
             or (v_action ->> 'amount_agorot')::numeric > 100000000000
             or (v_action ->> 'amount_agorot')::numeric <> trunc((v_action ->> 'amount_agorot')::numeric) then
            raise exception 'the amount is invalid';
          end if;
          v_amount := (v_action ->> 'amount_agorot')::numeric::bigint;
        end if;
        v_title := left(btrim(replace(coalesce(nullif(btrim(v_action ->> 'name'), ''), 'עסקה: {{name}}'), '{{name}}', v_name)), 200);
        if v_title = '' then
          v_title := 'עסקה';
        end if;
        if v_action ->> 'assign' = 'user' then
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
        else
          v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        end if;
        v_contact := case when p_entity = 'contact' then p_id
                          when p_entity in ('deal', 'task') then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id else (v_record ->> 'company_id')::uuid end;
        if v_contact is not null and not exists (
          select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
          v_contact := null;
        end if;
        if v_company is not null and not exists (
          select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
          v_company := null;
        end if;
        -- DEAL-08 follow-up: "copy_from_source": true (deal triggers only) copies the source deal's recurring revenue. A
        -- recurring amount that followed the source's lines is left empty, so the copied lines fill it again (DLI-03);
        -- a typed one is copied as typed. The value follows the lines unless the step names an amount.
        if not (coalesce(v_action -> 'copy_from_source', 'false'::jsonb) = 'true'::jsonb and v_source.id is not null) then
          v_source := null;
        end if;
        begin
          insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, owner_id, contact_id, company_id,
                                    previous_deal_id, billing_kind, recurring_amount_agorot, recurring_start_date, renewal_date)
          values (v_org, v_title, v_pipeline, v_stage, v_amount, v_user, v_contact, v_company,
                  case when p_entity = 'deal' then p_id end,
                  v_source.billing_kind,
                  case when v_source.billing_kind is not null and v_source.recurring_amount_auto is not true then v_source.recurring_amount_agorot end,
                  -- the next period: it starts on the source's renewal date and renews after the same term; never
                  -- the source's own renewal date, or a date rule on it would renew the copy again
                  case when v_source.billing_kind is not null then coalesce(v_source.renewal_date, v_source.recurring_start_date) end,
                  -- the term in whole months: the source's term rounded to the nearest month (15 days or more count as a
                  -- month), at least one, so a month end stays a month end (Postgres clamps the day)
                  case when v_source.billing_kind is not null and v_source.renewal_date > v_source.recurring_start_date
                       then (v_source.renewal_date + make_interval(months => greatest(1, (
                              extract(year from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) * 12
                              + extract(month from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp))
                              + case when extract(day from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) >= 15
                                     then 1 else 0 end)::integer)))::date end)
          returning id into v_id;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint = 'limit:max_records' then
            raise exception 'the plan record limit is reached';
          end if;
          raise;
        end;
        -- the source deal's lines, as they are (the deal_lines triggers judge each one; the run already marks its writes
        -- as an automation's, so nothing re-fires). A line the rules no longer let in (a product a person may not offer
        -- any more, a plan without products or discounts) is left out and the step says so; a line whose price list was
        -- removed keeps its price as a manual one.
        if v_source.id is not null then
          v_skipped := 0;
          -- the lines are copied as the server, the same whether the rule runs on its own or a person runs it now:
          -- with the person's session, deal_lines_check would skip every rule for a deal that person may not edit.
          -- The session is put back after the loop and on any error that leaves it.
          v_claims := current_setting('request.jwt.claims', true);
          v_claim_sub := current_setting('request.jwt.claim.sub', true);
          if v_claims is not null then
            perform set_config('request.jwt.claims', '', true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', '', true);
          end if;
          begin
          for v_line in
            select l.* from public.deal_lines l
             where l.organization_id = v_org and l.deal_id = v_source.id
             order by l.position, l.created_at, l.id
          loop
            begin
              insert into public.deal_lines (organization_id, deal_id, position, product_id, description, quantity, unit_price_agorot,
                                             discount_bp, discount_agorot, price_includes_vat, vat_exempt, price_source, price_list_id,
                                             billing, currency)
              values (v_org, v_id, v_line.position, v_line.product_id, v_line.description, v_line.quantity, v_line.unit_price_agorot,
                      v_line.discount_bp, v_line.discount_agorot, v_line.price_includes_vat, v_line.vat_exempt,
                      case when v_line.price_source = 'price_list' and v_line.price_list_id is null then 'manual' else v_line.price_source end,
                      v_line.price_list_id, v_line.billing, v_line.currency);
            exception when raise_exception or integrity_constraint_violation or insufficient_privilege then
              v_skipped := v_skipped + 1;
            end;
          end loop;
          exception when others then
            if v_claims is not null then
              perform set_config('request.jwt.claims', v_claims, true);
            end if;
            if v_claim_sub is not null then
              perform set_config('request.jwt.claim.sub', v_claim_sub, true);
            end if;
            raise;
          end;
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          if v_skipped > 0 then
            v_warning := 'some lines were not copied';
          end if;
        end if;

      elsif v_type = 'create_note' then
        -- AUT-02: a note on the record's timeline (a task's note goes on the records the task is linked to). It is
        -- an 'automation_note', not a person's 'note': it is not contact with the customer (last contact, response
        -- time, activation, lead score) and does not count as activity for a "no activity" rule.
        v_title := left(btrim(replace(coalesce(v_action ->> 'body', ''), '{{name}}', v_name)), 2000);
        if v_title = '' then
          raise exception 'the note is empty';
        end if;
        -- the records the note goes on: the record itself, or a task's links that are not in the recycle bin
        v_note_lead := case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end;
        v_contact := case when p_entity = 'contact' then p_id when p_entity = 'task' then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end;
        v_note_deal := case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end;
        if p_entity = 'task' then
          if v_note_lead is not null and not exists (
            select 1 from public.leads l where l.organization_id = v_org and l.id = v_note_lead and l.deleted_at is null) then
            v_note_lead := null;
          end if;
          if v_contact is not null and not exists (
            select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
            v_contact := null;
          end if;
          if v_company is not null and not exists (
            select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
            v_company := null;
          end if;
          if v_note_deal is not null and not exists (
            select 1 from public.deals d where d.organization_id = v_org and d.id = v_note_deal and d.deleted_at is null) then
            v_note_deal := null;
          end if;
          if num_nonnulls(v_note_lead, v_contact, v_company, v_note_deal) = 0 then
            raise exception 'the task is not linked to a record';
          end if;
        end if;
        -- written by the automation, not by a person: no author (the trigger activities_zz_automation_note clears it
        -- after touch_row, which would set the person who ran the rule by hand)
        insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, company_id, deal_id, created_by)
        values (
          v_org, 'automation_note', v_title,
          jsonb_build_object('automation_id', p_auto.id, 'automation_name', left(p_auto.name, 80)),
          v_note_lead, v_contact, v_company, v_note_deal, null);

      elsif v_type = 'create_quote' then
        -- AUT-02 (rest): a draft quote from a quote template (QUO-04), on the deal or the contact the rule runs on. The
        -- template is read by its id within the rule's business only. The quote is a draft: never sent, no number.
        -- It is written as the server (the session is put aside, as for a create_deal step's copied lines), so a person
        -- who runs the rule by hand gets the same quote as the rule on its own; the VAT mode is the template's (else the
        -- business's). The owner (owner's answer of 26 October 2026, (ב)): the record's owner while an active member who
        -- is not a viewer; else the step's optional owner_id while usable (a fallback); else no owner and the warning
        -- 'the record owner is not usable, the quote has no owner'.
        v_warning := null;
        v_warnings := '{}'::text[];
        if p_entity not in ('deal', 'contact') then
          raise exception 'a quote is made on a deal or a contact';
        end if;
        if (v_record ->> 'deleted_at') is not null then
          raise exception 'the record is in the recycle bin';
        end if;
        if not app.org_has_feature(v_org, 'quotes') then
          raise exception 'quotes are not in the plan';
        end if;
        select t.* into v_template from public.quote_templates t
         where t.organization_id = v_org and t.id::text = (v_action ->> 'template_id');
        if not found then
          raise exception 'the quote template no longer exists';
        end if;
        -- the record's owner first (they know the customer)
        v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        -- the step's chosen owner only when the record's owner is not usable
        if v_user is null and (v_action ->> 'owner_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_user := app.automation_member(v_org, (v_action ->> 'owner_id')::uuid);
        end if;
        -- neither is usable (a chosen owner who is not usable is noted only then, by this same warning)
        if v_user is null then
          v_warnings := v_warnings || 'the record owner is not usable, the quote has no owner'::text;
        end if;
        -- the quote's date as quotes_check sets it (the business's today), valid for 30 days (DEFAULT_VALID_DAYS)
        select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_day
          from public.organizations o where o.id = v_org;
        -- a template with item lines brings its VAT mode (its typed prices are written in it), as applyTemplateToQuote
        v_mode := case when exists (select 1 from public.quote_template_lines tl
                                     where tl.organization_id = v_org and tl.template_id = v_template.id and tl.kind = 'item')
                       then v_template.prices_include_vat
                       else coalesce((select s.prices_include_vat from public.org_document_settings s where s.organization_id = v_org), false) end;
        v_title := btrim(v_name);
        v_title := case when v_title = '' then 'הצעת מחיר' else rtrim(left('הצעת מחיר: ' || v_title, 200)) end;
        v_skipped := 0;
        v_claims := current_setting('request.jwt.claims', true);
        v_claim_sub := current_setting('request.jwt.claim.sub', true);
        if v_claims is not null then
          perform set_config('request.jwt.claims', '', true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', '', true);
        end if;
        begin
          -- quotes_check fills a deal's contact and company, or a contact's company
          insert into public.quotes (organization_id, title, deal_id, contact_id, owner_id, valid_until, prices_include_vat, notes, terms)
          values (v_org, v_title,
                  case when p_entity = 'deal' then p_id end,
                  case when p_entity = 'contact' then p_id end,
                  v_user, v_day + 30, v_mode, v_template.notes, v_template.terms)
          returning id, contact_id, company_id into v_id, v_contact, v_company;

          -- PL-03, as the app prices a product line saved without a price (src/features/quotes/template-server.ts): the
          -- customer's price list (plan flag price_lists): the first that is active and valid today of the quote contact's
          -- own list, that contact's company's, the quote's company's; within it the product's tier with the largest
          -- min_quantity not above the line's quantity; then into the quote's VAT mode at the conversion rate
          -- (app.product_line_price, app.price_list_discounted: the SQL mirrors of RVW-27)
          v_list := null;
          if app.org_has_feature(v_org, 'price_lists') then
            v_contact_list := null;
            v_contact_co := null;
            if v_contact is not null then
              select c.price_list_id, c.company_id into v_contact_list, v_contact_co
                from public.contacts c where c.organization_id = v_org and c.id = v_contact;
            end if;
            select l.id into v_list
              from (values (1, v_contact_list),
                           (2, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_contact_co)),
                           (3, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_company)))
                   as o(n, list_id)
              join public.price_lists l on l.organization_id = v_org and l.id = o.list_id
             where l.is_active
               and (l.valid_from is null or l.valid_from <= v_day)
               and (l.valid_to is null or l.valid_to >= v_day)
             order by o.n
             limit 1;
          end if;
          v_rate := 0;
          if app.org_charges_vat(v_org) is distinct from false then
            v_rate := coalesce(app.vat_rate_at(v_day), 0);
          end if;

          v_pos := 0;
          for v_tline in
            select tl.* from public.quote_template_lines tl
             where tl.organization_id = v_org and tl.template_id = v_template.id
             order by tl.position, tl.created_at, tl.id
          loop
            v_price := v_tline.unit_price_agorot;
            v_source_kind := 'manual';
            v_list_used := null;
            if v_tline.kind = 'item' and v_tline.product_id is not null then
              -- only a product that may still be offered (quote_lines_check judges this for a person only)
              select p.price_agorot, p.vat_kind = 'taxable' and p.price_includes_vat, p.vat_kind
                into v_p_price, v_p_incl, v_p_kind
                from public.products p
               where p.organization_id = v_org and p.id = v_tline.product_id and p.is_active and p.archived_at is null;
              if not found then
                v_skipped := v_skipped + 1;
                continue;
              end if;
              if v_price is null then
                v_source_kind := 'product';
                v_tier_price := null;
                v_tier_bp := null;
                v_tier_incl := null;
                if v_list is not null then
                  select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier_price, v_tier_bp, v_tier_incl
                    from public.price_list_lines t
                   where t.organization_id = v_org and t.price_list_id = v_list and t.product_id = v_tline.product_id
                     and t.min_quantity <= v_tline.quantity
                   order by t.min_quantity desc, t.id
                   limit 1;
                  if v_tier_price is not null then
                    v_p_price := v_tier_price;
                    v_p_incl := v_p_kind = 'taxable' and v_tier_incl;
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  elsif v_tier_bp is not null then
                    v_p_price := app.price_list_discounted(v_p_price, v_tier_bp);
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  end if;
                end if;
                v_price := app.product_line_price(v_p_price, v_p_incl, v_p_kind, v_mode, v_rate);
              end if;
            elsif v_tline.kind = 'group' then
              v_price := 0;
            end if;
            v_pos := v_pos + 1;
            begin
              insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                              unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                              optional_selected, price_source, price_list_id)
              values (v_org, v_id, v_pos, v_tline.kind, v_tline.product_id, v_tline.name, v_tline.description, v_tline.quantity,
                      v_price, v_tline.discount_bp, v_tline.discount_agorot, v_tline.vat_exempt, v_tline.billing, v_tline.is_optional,
                      v_tline.optional_selected, v_source_kind, v_list_used);
            exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
              -- the rules refuse this line today (a plan flag: products, discounts; a constraint): leave it out and count it,
              -- like quote_duplicate. Anything else fails the step, and the quote with it.
              v_skipped := v_skipped + 1;
              v_pos := v_pos - 1;
            end;
          end loop;
        exception when others then
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          raise;
        end;
        if v_claims is not null then
          perform set_config('request.jwt.claims', v_claims, true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', v_claim_sub, true);
        end if;
        if v_skipped > 0 then
          v_warnings := v_warnings || 'some template lines were skipped'::text;
        end if;
        -- COL-05 (owner's answer of 26 October 2026): a customer on hold still gets the quote, with a warning. The rule of
        -- the app's warning at quote creation (CustomerHoldWarning): only with the plan's 'collection' flag; the quote's
        -- contact and its company (quotes_check filled them: the deal's contact and company, else the contact's company);
        -- an active hold (not cleared) on either. The contact's own hold first.
        if app.org_has_feature(v_org, 'collection') then
          if v_contact is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.contact_id = v_contact and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer is on hold'::text;
          end if;
          if v_company is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.company_id = v_company and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer''s company is on hold'::text;
          end if;
        end if;
        v_warning := v_warnings[1];

      elsif v_type = 'send_sms' then
        -- SMS-02: one SMS of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks (consent for marketing, HEB-09, hours, caps); while the pause holds it waits
        -- null, or the warning: 'customer sending is paused' / 'an SMS was already sent today by this rule' (review F4)
        v_warning := app.automation_send_sms(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_email' then
        -- AUT-08: one email of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks; null, or the warning: 'customer sending is paused' / 'an email was already sent
        -- today by this rule' / 'too many emails this hour by the person who pressed'
        v_warning := app.automation_send_email(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'prepare_document' then
        -- DOC-18: a task for the record's owner to issue a document from the deal or the contact; nothing is issued and
        -- nothing reaches the provider (app.automation_prepare_document); null, or the warning 'an open task to prepare this
        -- document already exists'
        v_warning := app.automation_prepare_document(p_auto, p_entity, p_id, v_action ->> 'document_type');

      else
        raise exception 'unknown action %', coalesce(v_type, '(none)');
      end if;

      v_steps := v_steps || jsonb_build_array(
        jsonb_build_object('action', v_type, 'status', 'ok')
        || case when v_type in ('set_lead_status', 'create_task', 'assign_owner', 'create_deal', 'set_field', 'create_quote', 'send_sms', 'send_email',
                           'prepare_document') and v_warning is not null
                then jsonb_build_object('warning', v_warning) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_skipped > 0
                then jsonb_build_object('warning_count', v_skipped) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_warning is not null
                then jsonb_build_object('warnings', to_jsonb(v_warnings)) else '{}'::jsonb end
        || case when v_type = 'assign_owner' and v_warning is not null and v_warning_name is not null
                then jsonb_build_object('warning_name', v_warning_name) else '{}'::jsonb end);
    exception when others then
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', v_type, 'status', 'error', 'error', left(sqlerrm, 300)));
    end;
  end loop;
  return v_steps;
end;
$function$;
revoke all on function app.run_automation_actions(public.automations, text, uuid) from public, anon, authenticated;
