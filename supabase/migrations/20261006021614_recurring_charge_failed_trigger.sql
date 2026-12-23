-- =============================================================================
-- AUT-04 follow-up: automation triggers "recurring charge failed" and "recurring charge failed finally"
-- =============================================================================
-- SUB-06..SUB-09 charge a recurring billing's saved card automatically: the cycle's charge, then retries on days 1, 3 and 7
-- after the first failure (attempts 1..4, one public.recurring_charges row each). Owner's answer (836) ד (23 December 2026):
-- * recurring_charge_failed (deal and contact rules; plan keys recurring_billing AND recurring_auto_charge AND payments,
--   app.automation_trigger_flags) runs on the FIRST failed try of a cycle only: the AFTER UPDATE OF status trigger
--   recurring_charges_emit_failed fires on a charge's move into `failed` while no other charge of the same cycle is failed.
--   `failed` is the provider's decline (app.recurring_charge_end from the worker's record) or an owner's or admin's close of
--   an unrecorded try as "not charged" (public.recurring_charge_close; SUB-08 treats it as a decline). A Mexuz-side failure
--   never fires it: those end `cancelled` (app.recurring_charge_our_code, method off, no payer, job refused) or `unrecorded`.
-- * recurring_charge_failed_final (same records and keys) runs once per cycle when its LAST try failed and the cycle is still
--   unpaid: the try whose handling by app.recurring_charge_failure (it stamps failure_handled_at, then opens the next try or
--   marks the billing `failed`) leaves no later attempt of the cycle: attempt 4 (day 7), or an earlier try when no retry was
--   opened (automatic charge off, card expired, billing not active). The deferred constraint trigger
--   recurring_charges_emit_failed_final judges it at commit; app.recurring_charge_final_events keeps it once per cycle.
-- * Neither fires for a cycle already settled (app.recurring_cycle_settled: paid by another try, collected by hand, skipped,
--   stopped), so a late "not charged" close after the cycle was settled never tells a rule that a payment failed (review).
-- * A send step of such a rule (send_sms, send_email) names a SERVICE template only (requested_document or collection), the
--   payment-link triggers' rule (LNK-05, owner (416) א): the invoker trigger automations_recurring_charge_service refuses a
--   person's save (hint automation:recurring_charge_service), and app.automation_send_email / app.automation_send_sms (bodies
--   of 021336 / 021365 plus the two types in their send-time check) send nothing when the template's CURRENT type is not one
--   (step warning 'a recurring charge rule sends a service template only').
-- The events (app.emit_commercial_event, origin automation while an automation runs) go to the billing's deal and to its
-- contact, else the deal's contact (a company billing with no contact of its own, 021545's payer); a company is not a rule
-- record for these triggers. Payload ids, numbers and one code only: {charge_id, billing_id, cycle_id, attempt,
-- amount_agorot, source provider|closed} (closed = the owner's "not charged" close, close_outcome; payload only: automation
-- conditions read record fields, not event payloads); never the provider's code or a card detail. The emitters never fail
-- the charge's write: any error is one warning, except 40P01, 40001 and 55P03, raised again. No pinned function changes
-- (test 488's recurring-charge functions are untouched).
-- AUT-06 (836): the facts are the cycle (and the charge) of the run's own outbox event; a retry runs only while the cycle is
-- still unpaid (not app.recurring_cycle_settled).
-- app.automation_trigger_feature, app.automation_trigger_flags and app.automation_event_matches are 021352's bodies,
-- app.process_outbox 021417's, app.automation_run_facts and app.automation_event_still_holds 021490's, each with the new
-- types' lines only. The trigger-type constraint is added NOT VALID here and validated in the next file (RVW-136).
-- Every statement is safe to run twice. No drops but the constraint's own replacement, no row removal.
-- =============================================================================

alter table public.automations drop constraint if exists automations_trigger_type_check;
alter table public.automations add constraint automations_trigger_type_check check (trigger_type = any (array[
  'created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'no_activity', 'stuck_in_stage', 'birthday',
  'task_due_soon', 'date_reached', 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted',
  'quote_declined', 'quote_expired', 'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
  'debt_overdue', 'form_submitted', 'schedule', 'manual', 'customer_dormant', 'payment_link_failed',
  'payment_link_abandoned', 'document_issued', 'document_paid', 'credit_invoice_issued', 'recurring_charge_failed',
  'recurring_charge_failed_final'])) not valid;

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
    -- recurring charge failed: the automatic charge's own key (app.automation_trigger_flags adds recurring_billing, payments)
    when p_trigger in ('recurring_charge_failed', 'recurring_charge_failed_final') then 'recurring_auto_charge'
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
    -- recurring charge failed: the module's keys (SUB-06: recurring_billing, recurring_auto_charge and payments)
    when p_trigger in ('recurring_charge_failed', 'recurring_charge_failed_final') then array['recurring_billing', 'recurring_auto_charge', 'payments']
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
    -- (836) ד: the first declined try of a cycle of a recurring billing of the record, and the cycle's last try declined
    when 'recurring_charge_failed' then p_event.event_type = 'recurring_charge_failed'
    when 'recurring_charge_failed_final' then p_event.event_type = 'recurring_charge_failed_final'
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

-- app.process_outbox: 021417's body, the new type in the event-trigger list
create or replace function app.process_outbox(p_limit integer default 500)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_event public.outbox_events%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_count integer := 0;
  -- AUT-12: the chain of an event an automation's step wrote (null for any other event)
  v_origin text;
  v_chain jsonb;
begin
  for v_event in
    select * from public.outbox_events e
     where e.processed_at is null
       -- tried earlier in this run (same transaction): wait for the next run
       and (e.last_attempt_at is null or e.last_attempt_at < now())
     order by e.id limit p_limit for update skip locked
  loop
    begin
      v_origin := coalesce(v_event.payload ->> 'origin', '');
      v_chain := case when v_origin = 'automation' and jsonb_typeof(v_event.payload -> 'chain') = 'array'
                           and jsonb_array_length(v_event.payload -> 'chain') between 1 and 3
                      then v_event.payload -> 'chain' end;
      if (v_origin not in ('automation', 'import')
          or (v_chain is not null and app.org_has_feature(v_event.organization_id, 'automation_flows')))
         and app.org_writable(v_event.organization_id) then
        for v_auto in
          select * from public.automations a
           where a.organization_id = v_event.organization_id and a.is_active and a.entity_type = v_event.entity_type
             and a.trigger_type in ('created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'payment_received',
                                   'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired',
                                   'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
                                   'form_submitted', 'payment_link_failed', 'payment_link_abandoned',
                                   'document_issued', 'document_paid', 'credit_invoice_issued',
                                   'recurring_charge_failed', 'recurring_charge_failed_final')
             -- AUT-04: a rule whose trigger belongs to a module runs only while the plan has it; LNK-05: every flag it
             -- needs (app.automation_trigger_flags; one flag for every earlier type, so the same answer for them)
             and app.automation_trigger_flags_ok(a.organization_id, a.trigger_type)
        loop
          v_record := app.automation_record(v_event.entity_type, v_event.organization_id, v_event.entity_id);
          if v_record is not null and app.automation_event_matches(v_auto, v_event, v_record) then
            if v_chain is null then
              perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
            elsif (v_record ->> 'deleted_at') is not null or not app.automation_conditions_match(v_record, v_auto.conditions) then
              null; -- would not run: nothing to log, as for any event
            elsif v_chain ? v_auto.id::text then
              null; -- AUT-12 (591) ב: an automation's change never starts that same automation again: silent, as before
            elsif jsonb_array_length(v_chain) >= 3 then
              -- AUT-12 (581) א: depth 3 at most
              perform app.automation_chain_stop(v_auto, v_event.entity_id, 'event:' || v_event.id, v_chain, 'automation chain too deep');
            else
              perform set_config('app.automation_chain_parent', v_chain::text, true);
              perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
              perform set_config('app.automation_chain_parent', '', true);
            end if;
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

-- app.automation_run_facts: 021490's body, the new type's facts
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
    when 'recurring_charge_failed', 'recurring_charge_failed_final' then
      -- (836) ד: the cycle (and the declined charge) named by the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      return case when v_payload ->> 'cycle_id' is not null and v_payload ->> 'charge_id' is not null
                  then jsonb_build_object('cycle_id', (v_payload ->> 'cycle_id')::uuid, 'charge_id', (v_payload ->> 'charge_id')::uuid) end;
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

-- app.automation_event_still_holds: 021490's body, the new type's check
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
    when 'recurring_charge_failed', 'recurring_charge_failed_final' then
      -- (836) ד: the cycle is still unpaid (not paid by another try, collected by hand, skipped or stopped since)
      return exists (select 1 from public.recurring_billing_cycles c
                      where c.organization_id = p_org and c.id = (p_facts ->> 'cycle_id')::uuid)
         and not app.recurring_cycle_settled(p_org, (p_facts ->> 'cycle_id')::uuid);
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
-- The emitter: one outbox event per linked record when an automatic charge moves into `failed`
-- ----------------------------------------------------------------------------
create or replace function app.emit_recurring_charge_failed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_deal uuid;
  v_contact uuid;
begin
  begin
    select b.deal_id, coalesce(b.contact_id,
             (select d.contact_id from public.deals d where d.organization_id = b.organization_id and d.id = b.deal_id))
      into v_deal, v_contact
      from public.recurring_billings b
     where b.organization_id = new.organization_id and b.id = new.billing_id;
    if v_deal is null and v_contact is null then
      return null;
    end if;
    -- review: a cycle already settled (paid by another try, collected by hand, skipped, stopped) tells no rule that a
    -- payment failed: an owner's late "not charged" close of an unrecorded try after the cycle was settled starts nothing
    if app.recurring_cycle_settled(new.organization_id, new.cycle_id) then
      return null;
    end if;
    -- (836) ד: the first failed try of the cycle only; a later failed try (days 1, 3, 7) starts nothing
    if exists (select 1 from public.recurring_charges r
                where r.organization_id = new.organization_id and r.cycle_id = new.cycle_id and r.id <> new.id
                  and r.status = 'failed') then
      return null;
    end if;
    perform app.emit_commercial_event(new.organization_id, 'recurring_charge_failed',
      jsonb_build_object('charge_id', new.id, 'billing_id', new.billing_id, 'cycle_id', new.cycle_id,
                         'attempt', new.attempt, 'amount_agorot', new.amount_agorot,
                         -- review: provider = the provider declined it; closed = an owner or admin closed an unrecorded
                         -- try as "not charged" (public.recurring_charge_close stamps close_outcome before the status)
                         'source', case when new.close_outcome = 'not_charged' then 'closed' else 'provider' end),
      jsonb_build_object('deal', v_deal, 'contact', v_contact));
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'recurring_charge_failed event not written for charge % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.emit_recurring_charge_failed() from public, anon, authenticated, service_role;

create or replace trigger recurring_charges_emit_failed after update of status on public.recurring_charges
  for each row when (new.status = 'failed' and old.status is distinct from 'failed')
  execute function app.emit_recurring_charge_failed();

-- ----------------------------------------------------------------------------
-- (836) ד: the cycle's last try failed and the cycle is still unpaid: one event per cycle
-- ----------------------------------------------------------------------------
-- "The last try" (delta review): the try whose failure handling (app.recurring_charge_failure, which stamps
-- failure_handled_at first and then may open the next try) leaves no later attempt of the cycle: attempt 4, or an earlier try
-- when no retry was opened (automatic charge off, the card expired, the billing not active). Judged at commit by a DEFERRABLE
-- INITIALLY DEFERRED constraint trigger, so a retry the same handling opened is seen. At most once per cycle: a marker row in
-- app.recurring_charge_final_events (ids only, RLS on, no grants, cascades with its cycle and the business), so a try SUB-08's card page
-- opens later and that fails again starts no second event.
create table if not exists app.recurring_charge_final_events (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  cycle_id        uuid not null,
  charge_id       uuid not null,
  created_at      timestamptz not null default now(),
  primary key (organization_id, cycle_id),
  -- the marker goes with its cycle (and so with the billing); the primary key is the FK's index (test 130)
  constraint recurring_charge_final_events_cycle_fk foreign key (organization_id, cycle_id)
    references public.recurring_billing_cycles (organization_id, id) on delete cascade
);
alter table app.recurring_charge_final_events enable row level security;
revoke all on table app.recurring_charge_final_events from public, anon, authenticated, service_role;

create or replace function app.emit_recurring_charge_failed_final() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_deal uuid;
  v_contact uuid;
begin
  begin
    -- the row as it stands at commit
    select * into v_c from public.recurring_charges r where r.organization_id = new.organization_id and r.id = new.id;
    if v_c.id is null or v_c.status <> 'failed' or v_c.failure_handled_at is null
       or app.recurring_cycle_settled(v_c.organization_id, v_c.cycle_id) then
      return null;
    end if;
    -- a later try of the cycle exists (the handling opened a retry): not the last try
    if v_c.attempt < 4 and exists (select 1 from public.recurring_charges r
                                    where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id
                                      and r.attempt > v_c.attempt) then
      return null;
    end if;
    select b.deal_id, coalesce(b.contact_id,
             (select d.contact_id from public.deals d where d.organization_id = b.organization_id and d.id = b.deal_id))
      into v_deal, v_contact
      from public.recurring_billings b
     where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
    if v_deal is null and v_contact is null then
      return null;
    end if;
    -- once per cycle
    insert into app.recurring_charge_final_events (organization_id, cycle_id, charge_id)
    values (v_c.organization_id, v_c.cycle_id, v_c.id)
    on conflict do nothing;
    if not found then
      return null;
    end if;
    perform app.emit_commercial_event(v_c.organization_id, 'recurring_charge_failed_final',
      jsonb_build_object('charge_id', v_c.id, 'billing_id', v_c.billing_id, 'cycle_id', v_c.cycle_id,
                         'attempt', v_c.attempt, 'amount_agorot', v_c.amount_agorot,
                         'source', case when v_c.close_outcome = 'not_charged' then 'closed' else 'provider' end),
      jsonb_build_object('deal', v_deal, 'contact', v_contact));
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'recurring_charge_failed_final event not written for charge % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.emit_recurring_charge_failed_final() from public, anon, authenticated, service_role;

-- A deferred constraint trigger (CREATE OR REPLACE is not available for constraint triggers: created only when missing; the
-- name present as anything but a deferred constraint trigger is refused). app.recurring_charge_failure stamps
-- failure_handled_at once per failed charge.
do $$
begin
  if exists (select 1 from pg_trigger t where t.tgrelid = 'public.recurring_charges'::regclass
              and t.tgname = 'recurring_charges_emit_failed_final' and not t.tgisinternal
              and not (t.tgconstraint <> 0 and t.tgdeferrable and t.tginitdeferred)) then
    raise exception 'recurring_charges_emit_failed_final exists as a plain trigger; it must be a deferred constraint trigger'
      using errcode = '55000';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.recurring_charges'::regclass
                  and tgname = 'recurring_charges_emit_failed_final' and not tgisinternal) then
    create constraint trigger recurring_charges_emit_failed_final
      after update of failure_handled_at on public.recurring_charges
      deferrable initially deferred
      for each row when (new.failure_handled_at is not null and old.failure_handled_at is null)
      execute function app.emit_recurring_charge_failed_final();
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- (836) ד: a recurring charge rule sends a service message only: its send_sms / send_email steps name a requested_document
-- or collection template, never a marketing one (a person's save; the twin of automations_payment_link_service, LNK-05;
-- the builder says the same, serviceOnlyTriggerProblem())
-- ----------------------------------------------------------------------------
create or replace function app.automations_recurring_charge_service_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not coalesce(app.is_member(new.organization_id), false) then
    return new;
  end if;
  if new.trigger_type not in ('recurring_charge_failed', 'recurring_charge_failed_final') then
    return new;
  end if;
  if exists (select 1
               from jsonb_array_elements(case when jsonb_typeof(new.actions) = 'array' then new.actions else '[]'::jsonb end) a
               join public.message_templates t
                 on t.organization_id = new.organization_id
                and (a ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                and t.id = (a ->> 'template_id')::uuid
              where a ->> 'type' in ('send_sms', 'send_email')
                and t.message_type not in ('requested_document', 'collection')) then
    raise exception 'a recurring charge message is a service message' using errcode = 'P0001', hint = 'automation:recurring_charge_service';
  end if;
  return new;
end;
$$;
-- a trigger function: no role needs execute on it (the trigger runs it whatever the caller's grants)
revoke all on function app.automations_recurring_charge_service_check() from public, anon, authenticated, service_role;

create or replace trigger automations_recurring_charge_service before insert or update of trigger_type, actions on public.automations
  for each row execute function app.automations_recurring_charge_service_check();

-- ----------------------------------------------------------------------------
-- app.automation_send_email: 021336's body plus the recurring charge rules in the send-time service check
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_email(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_email text;
  v_contact uuid;
  v_deleted timestamptz;
  v_c_owner uuid;
  v_c_team uuid;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an email goes to a lead, a contact or a deal''s contact';
  end if;
  if p_template is null then
    raise exception 'the email template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.email, l.deleted_at into v_email, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.email, c.deleted_at into v_email, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.email, c.owner_id, c.team_id into v_email, v_c_owner, v_c_team from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
    -- EML-02: with a session the deal's contact must be readable by that person
    if v_presser is not null and not app.record_email_readable(v_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if v_email is null or btrim(v_email) !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'the record has no email';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_email_template_refusal(v_org, p_template, v_presser is not null);
  if v_refusal = 'template' then
    raise exception 'the email template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an email template';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the email template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the email template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a payment link rule sends a service template only';
  end if;
  -- (836) ד: a recurring charge rule likewise sends a service template only (the template's CURRENT type)
  if p_auto.trigger_type in ('recurring_charge_failed', 'recurring_charge_failed_final')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a recurring charge rule sends a service template only';
  end if;

  -- one email per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_email:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'channel') = 'email'
       and (j.payload ->> 'automation_id') = p_auto.id::text
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an email was already sent today by this rule';
  end if;
  -- a run with a session counts in that person's 30 emails an hour (the card's lock, so the two cannot pass it together)
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    if app.automation_email_sent_last_hour(v_presser) >= app.record_email_hourly_limit() then
      return 'too many emails this hour by the person who pressed';
    end if;
  end if;

  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'email', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_email(public.automations, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.automation_send_sms: 021365's body plus the recurring charge rules in the send-time service check
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_sms(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_phone text;
  v_contact uuid;
  v_deleted timestamptz;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an SMS goes to a lead, a contact or a deal''s contact';
  end if;
  -- review F1: the plan's sms flag
  if not app.org_has_feature(v_org, 'sms') then
    raise exception 'SMS is not in the plan';
  end if;
  if p_template is null then
    raise exception 'the SMS template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(v_phone), '') is null then
    raise exception 'the record has no phone';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_sms_template_refusal(v_org, p_template, auth.uid() is not null);
  if v_refusal = 'template' then
    raise exception 'the SMS template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an SMS template';
  elsif v_refusal = 'feature:sms' then
    raise exception 'SMS is not in the plan';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    -- SGN-03 review M1
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the SMS template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the SMS template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a payment link rule sends a service template only';
  end if;
  -- (836) ד: a recurring charge rule likewise sends a service template only (the template's CURRENT type)
  if p_auto.trigger_type in ('recurring_charge_failed', 'recurring_charge_failed_final')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a recurring charge rule sends a service template only';
  end if;

  -- review F4: one SMS per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_sms:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       -- AUT-08: only this rule's SMS (its email of the same record is counted by app.automation_send_email)
       and (j.payload ->> 'channel') = 'sms'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an SMS was already sent today by this rule';
  end if;
  -- review (7): a run with a session (a button press, an admin's test run) counts in that person's 30 an hour
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
    if app.record_sms_sent_last_hour(v_presser) >= app.record_sms_hourly_limit() then
      return 'too many SMS this hour by the person who pressed';
    end if;
  end if;

  -- SMS-06 follow-up (item 3): no SMS balance was ever loaded, or it was cleared: the channel is off, so nothing is queued
  -- (it would only wait 24 hours and be cancelled); judged after every other refusal and warning of the step, as the card's
  -- send (public.record_sms_send) does; the step fails and AUT-06 tries it again later
  if not app.sms_channel_open(v_org) then
    raise exception 'the business has no SMS balance';
  end if;
  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'sms', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_sms(public.automations, text, uuid, uuid) from public, anon, authenticated;
