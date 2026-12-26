-- =============================================================================
-- Wave 5 lane D review fixes (HEB-04, RET-03, RET-04)
-- =============================================================================
-- RET-04 (review 1, high): with the leads module off, intake_submit inserts the contact WITHOUT its utm and writes it a
--   moment later through app.activities_inquiry_source -> app.attribution_touch (an UPDATE), so the insert mark never saw
--   the code. The mark now also runs on a server UPDATE of contacts.utm (no session, no mark yet, the row made in this
--   same transaction: created_at = now()), and the CON-06 relation also fires when referral_link_id goes from null to a
--   link (AFTER UPDATE OF referral_link_id). The leads path still reads the utm of the INSERT: intake_submit must keep utm
--   in its leads insert (test 559 pins it).
-- RET-04 (review 2): the server's referral relation is never held back by CON-06's 50-per-contact cap: that cap is judged
--   only for a person's write (app.check_contact_relation returns before it when current_user is not authenticated/anon,
--   and app.referral_relation_add is a definer). Test 559 proves a 51st relation is made.
-- HEB-04 (review 3): a retry of a Hebrew date rule's run ends 'feature_off' without the hebrew_dates key
--   (app.retry_automation_run, 021417's body plus that check).
-- HEB-04 (review 4): a rule on a contact's birth date runs only by the Hebrew calendar: refused at save otherwise (hint
--   automation:birth_date_hebrew, app.automations_hebrew_calendar 021666's body plus that check), and skipped by the scan
--   (app.scheduled_date_reached, 021666's body plus that branch). A Gregorian birthday stays the birthday trigger's.
-- HEB-04 (perf): the Hebrew branch works out app.hebrew_anniversary once per record with a date of that rule, within
--   app.scheduled_scan_limit() records a run (test 557 bounds 2,000 records).
-- RET-03 (review 5): public.nps_report answers partial = true when the caller reads fewer scores than the business holds
--   (app.nps_response_count, definer, members only, a count only); the screen says "לפי הלקוחות שאתם רואים".
-- RET-03 (review 6): a score's day, when not sent, is the business's today (the column's UTC default is dropped and the
--   trigger fills it); "due" is judged against the business's today (app.nps_today).
-- RET-03 (review 7): the monthly reminder takes businesses in turns (the one told longest ago first, 500 a run), a failed
--   business is marked for the month and skipped; the notice reads "סקר המלצה: N אנשי קשר שהגיע זמנם לסקר", redrawn in
--   the business's terms by notification-text.ts (pattern nps_due).
-- RET-04 (review 8): app.referral_link_of needs a live (not binned) referrer; a referral link or a score is import work
--   (app.import_record_worked, 021659's body, with EXP-01's and PL-04's lines, plus those lines).
-- Notes (review 9, 10): a merge drops the duplicate's own referral_link_id (the kept contact keeps its own mark, accepted);
--   public.referral_forms shows the active web forms' public tokens to every member (a web form's address is public anyway).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- RET-04: the mark and the relation on the leads-off path
-- ----------------------------------------------------------------------------
create or replace function app.referral_link_of(p_org uuid, p_utm jsonb) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select l.id
    from public.referral_links l
    join public.contacts c on c.organization_id = l.organization_id and c.id = l.contact_id and c.deleted_at is null
   where l.organization_id = p_org and l.revoked_at is null
     and p_utm ->> 'utm_source' = 'referral'
     and (p_utm -> 'extra' ->> 'utm_id') ~ '^[0-9a-f]{16}$'
     and l.code = p_utm -> 'extra' ->> 'utm_id'
     and app.org_has_feature(p_org, 'referral_links')
$$;
revoke all on function app.referral_link_of(uuid, jsonb) from public, anon, authenticated;

-- 021668's body plus the comment: the insert mark reads the row's own utm
create or replace function app.referral_link_mark() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- only a record the server made (no session); a person never marks one.
  -- intake_submit must keep utm in its leads insert (test 559 pins it); a contact made with leads off gets its utm by a
  -- later update, marked by app.referral_link_mark_update
  new.referral_link_id := null;
  if auth.uid() is null and jsonb_typeof(new.utm) = 'object' then
    new.referral_link_id := app.referral_link_of(new.organization_id, new.utm);
  end if;
  return new;
end;
$$;
revoke all on function app.referral_link_mark() from public, anon, authenticated;

-- a contact the server made in this transaction and gave its utm afterwards (intake_submit with leads off)
create or replace function app.referral_link_mark_update() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null and old.referral_link_id is null and new.created_at = now()
     and jsonb_typeof(new.utm) = 'object' and new.utm is distinct from old.utm then
    new.referral_link_id := app.referral_link_of(new.organization_id, new.utm);
  else
    new.referral_link_id := old.referral_link_id;
  end if;
  return new;
end;
$$;
revoke all on function app.referral_link_mark_update() from public, anon, authenticated;

create or replace trigger contacts_referral_link_mark_update before update of utm on public.contacts
  for each row execute function app.referral_link_mark_update();

-- not "update of referral_link_id": the column is set by the BEFORE trigger, never in the UPDATE's own list
create or replace trigger contacts_referral_relation_update after update on public.contacts
  for each row when (old.referral_link_id is null and new.referral_link_id is not null)
  execute function app.contacts_referral_relation();

-- ----------------------------------------------------------------------------
-- RET-04: a referral link or a score is import work (021659's body plus those lines)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)
         -- RVW-163 (REC-12): shared with a member (an import shares nothing)
         or exists (select 1 from public.record_shares x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id);
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- EXP-01: an expense is always recorded after the import (it names the contact as its supplier)
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        -- RET-04 / RET-03: a referral link or a recommendation score is always made after the import
        or exists (select 1 from public.referral_links x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.nps_responses x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- EXP-01: an expense naming the company as its supplier
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        -- EXP-01: an expense recorded on the deal
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$;

-- ----------------------------------------------------------------------------
-- HEB-04: retry, save and scan
-- ----------------------------------------------------------------------------
create or replace function app.retry_automation_run(p_run uuid) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_run public.automation_runs%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_failed integer[];
  v_actions jsonb;
  v_new jsonb;
  v_steps jsonb;
  v_i integer;
  v_j integer := 0;
  v_ok integer;
  v_total integer;
  v_status text;
  v_slot integer;
  v_labelled boolean;
  v_all integer;
begin
  select * into v_run from public.automation_runs r
   where r.id = p_run and r.next_retry_at is not null and r.next_retry_at <= now()
   for update skip locked;
  if not found then
    return null;
  end if;
  select * into v_auto from public.automations a where a.organization_id = v_run.organization_id and a.id = v_run.automation_id;
  -- the reasons to stop trying; the owner, 21 October 2026 (6): a read-only or closed business's retries are cancelled
  if not app.org_writable(v_run.organization_id) then
    update public.automation_runs set next_retry_at = null, retry_note = 'org_closed' where id = v_run.id;
    return 'ended';
  end if;
  -- AUT-04 review: a rule whose trigger needs a plan flag the business no longer has is not tried again
  if v_auto.id is not null and not app.automation_trigger_flags_ok(v_run.organization_id, v_auto.trigger_type) then
    update public.automation_runs set next_retry_at = null, retry_note = 'feature_off' where id = v_run.id;
    return 'ended';
  end if;
  -- HEB-04 review: a date rule by the Hebrew calendar needs the hebrew_dates key at retry time too
  if v_auto.id is not null and v_auto.trigger_type = 'date_reached'
     and coalesce(v_auto.trigger_config, '{}'::jsonb) ? 'calendar'
     and not app.org_has_feature(v_run.organization_id, 'hebrew_dates') then
    update public.automation_runs set next_retry_at = null, retry_note = 'feature_off' where id = v_run.id;
    return 'ended';
  end if;
  if v_auto.id is not null and not v_auto.is_active then
    update public.automation_runs set next_retry_at = null, retry_note = 'rule_off' where id = v_run.id;
    return 'ended';
  end if;
  if v_auto.id is null or v_auto.updated_at > v_run.created_at then
    update public.automation_runs set next_retry_at = null, retry_note = 'rule_changed' where id = v_run.id;
    return 'ended';
  end if;
  v_record := app.automation_record(v_run.entity_type, v_run.organization_id, v_run.entity_id);
  if v_record is null or (v_record ->> 'deleted_at') is not null then
    update public.automation_runs set next_retry_at = null, retry_note = 'record_gone' where id = v_run.id;
    return 'ended';
  end if;
  if not app.automation_conditions_match(v_record, v_auto.conditions) then
    update public.automation_runs set next_retry_at = null, retry_note = 'conditions' where id = v_run.id;
    return 'ended';
  end if;
  if not app.automation_event_still_holds(v_auto.trigger_type, v_auto.trigger_config, v_run.entity_type, v_run.organization_id,
                                          v_run.entity_id, v_record, v_run.event_facts) then
    update public.automation_runs set next_retry_at = null, retry_note = 'event_changed' where id = v_run.id;
    return 'ended';
  end if;

  -- the owner, 21 October 2026 (3): the failed step and every step after it that did not run, never one that worked. The
  -- engine runs every step and records each (it continues past a failure), so this is every position of the rule's
  -- actions whose step is not 'ok': failed, or missing from the log (never ran). The rule is unchanged since the run, so
  -- its actions line up with the steps by position.
  select coalesce(array_agg(a.ord order by a.ord), '{}') into v_failed
    from jsonb_array_elements(v_auto.actions) with ordinality a(action, ord)
   where coalesce(v_run.steps -> (a.ord::integer - 1) ->> 'status', '') <> 'ok';
  if cardinality(v_failed) = 0 then
    update public.automation_runs set next_retry_at = null where id = v_run.id;
    return 'ended';
  end if;
  select coalesce(jsonb_agg(v_auto.actions -> (i - 1) order by i), '[]'::jsonb) into v_actions from unnest(v_failed) i;
  v_all := jsonb_array_length(v_auto.actions);
  v_auto.actions := v_actions;

  perform set_config('app.automation_running', 'on', true);
  -- AUT-12: the retried steps' changes carry the run's own chain (a run logged before AUT-12 has none: its rule alone)
  perform set_config('app.automation_chain', coalesce(v_run.chain, jsonb_build_array(v_run.automation_id::text))::text, true);
  perform set_config('app.automation_chain_parent', '', true);
  perform set_config('app.automation_run_id', v_run.id::text, true);
  v_slot := (txid_current() % 65536)::integer;
  perform 1 from app.automation_rule_runs where slot = v_slot for update skip locked;
  v_labelled := found;
  if v_labelled then
    update app.automation_rule_runs
       set txid = txid_current(), organization_id = v_auto.organization_id, rule_id = v_auto.id
     where slot = v_slot;
  end if;
  v_new := coalesce(app.automation_run_steps(v_auto, v_run.entity_id, v_run.id) -> 'steps', '[]'::jsonb);
  if v_labelled then
    update app.automation_rule_runs set rule_id = null where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.automation_running', 'off', true);
  perform set_config('app.automation_chain', '', true);
  perform set_config('app.automation_run_id', '', true);

  -- each retried step takes its new result, marked with the attempt; a step that worked keeps its old entry
  v_steps := '[]'::jsonb;
  for v_i in 1 .. v_all loop
    if v_i = any (v_failed) then
      v_steps := v_steps || jsonb_build_array((v_new -> v_j) || jsonb_build_object('attempt', v_run.retry_count + 2));
      v_j := v_j + 1;
    else
      v_steps := v_steps || jsonb_build_array(v_run.steps -> (v_i - 1));
    end if;
  end loop;
  select count(*) filter (where s ->> 'status' = 'ok'), count(*) into v_ok, v_total from jsonb_array_elements(v_steps) s;
  v_status := case when v_ok = v_total then 'success' when v_ok = 0 then 'failed' else 'partial' end;
  update public.automation_runs
     set steps = v_steps, status = v_status, retry_count = v_run.retry_count + 1,
         next_retry_at = case when v_status = 'success' then null
                              else now() + app.automation_retry_delay(v_run.retry_count + 1) end
   where id = v_run.id;
  return v_status;
end;
$$;
revoke all on function app.retry_automation_run(uuid) from public, anon, authenticated, service_role;

create or replace function app.automations_hebrew_calendar() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's own refusal, and learns nothing about the plan
  if auth.uid() is not null and not app.can_manage_automations(new.organization_id) then
    return new;
  end if;
  if new.trigger_type is distinct from 'date_reached' then
    return new;
  end if;
  if coalesce(new.trigger_config, '{}'::jsonb) ? 'calendar' and new.trigger_config -> 'calendar' is distinct from '"hebrew"'::jsonb then
    raise exception 'unknown calendar' using errcode = 'P0001', hint = 'automation:calendar';
  end if;
  -- HEB-04 review: a birth date rule only by the Hebrew calendar (a Gregorian birthday is the birthday trigger's)
  if new.trigger_config ->> 'field' = 'birth_date'
     and not (coalesce(new.trigger_config, '{}'::jsonb) ? 'calendar')
     and (tg_op = 'INSERT' or old.trigger_config is distinct from new.trigger_config or old.trigger_type is distinct from new.trigger_type) then
    raise exception 'a birth date rule runs by the Hebrew calendar' using errcode = 'P0001', hint = 'automation:birth_date_hebrew';
  end if;
  if not (coalesce(new.trigger_config, '{}'::jsonb) ? 'calendar') then
    return new;
  end if;
  if new.trigger_config -> 'calendar' is distinct from '"hebrew"'::jsonb then
    raise exception 'unknown calendar' using errcode = 'P0001', hint = 'automation:calendar';
  end if;
  if (tg_op = 'INSERT'
      or old.trigger_config is distinct from new.trigger_config
      or old.trigger_type is distinct from new.trigger_type
      or (new.is_active and not old.is_active))
     and not app.org_has_feature(new.organization_id, 'hebrew_dates') then
    raise exception 'the plan does not include Hebrew dates' using errcode = 'P0001', hint = 'feature:hebrew_dates';
  end if;
  return new;
end;
$$;
revoke all on function app.automations_hebrew_calendar() from public, anon, authenticated;

-- One 'date_reached' rule: the records whose date reaches today, once each (021666's body plus: a birth date runs only by the Hebrew calendar)
create or replace function app.scheduled_date_reached(p_auto public.automations) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entity text := p_auto.entity_type;
  v_table text := app.automation_table(p_auto.entity_type);
  v_field text := p_auto.trigger_config ->> 'field';
  v_direction text := p_auto.trigger_config ->> 'direction';
  v_days integer;
  v_zone text;
  v_local timestamp;
  v_today date;
  v_source date;
  v_day text;
  v_extra text := '';
  v_key text;
  v_type text;
  v_prefix text;
  v_row record;
  v_count integer := 0;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_after_id uuid;
  v_hebrew boolean := coalesce(p_auto.trigger_config, '{}'::jsonb) ? 'calendar';
  v_hyear integer;
  v_match text;
begin
  if v_table is null or v_field is null or v_direction not in ('before', 'after')
     or jsonb_typeof(p_auto.trigger_config -> 'days') is distinct from 'number'
     or (p_auto.trigger_config ->> 'days') !~ '^[0-9]{1,3}$' then
    return 0;
  end if;
  v_days := (p_auto.trigger_config ->> 'days')::int;
  if v_days > 365 then
    return 0;
  end if;
  -- HEB-04: a Hebrew rule only with the key and only with "calendar": "hebrew"
  if v_hebrew and (p_auto.trigger_config -> 'calendar' is distinct from '"hebrew"'::jsonb
                   or not app.org_has_feature(p_auto.organization_id, 'hebrew_dates')) then
    return 0;
  end if;

  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_auto.organization_id;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_local := now() at time zone v_zone;
  if extract(hour from v_local) < app.date_trigger_hour() then
    return 0;
  end if;
  v_today := v_local::date;
  -- the day the field must hold for the rule to run today
  v_source := case when v_direction = 'after' then v_today - v_days else v_today + v_days end;
  -- HEB-04: the day the date comes round this Hebrew year, and that year
  if v_hebrew then
    select h.h_year into v_hyear from app.hebrew_date(v_source) h;
  end if;

  -- the day of the field, as an SQL expression over the row t
  if v_field like 'cf:%' then
    if v_entity not in ('lead', 'contact', 'company', 'deal') then
      return 0;
    end if;
    v_key := substr(v_field, 4);
    select f.field_type into v_type from public.field_definitions f
     where f.organization_id = p_auto.organization_id and f.object_type = v_entity and f.key = v_key and f.is_active
       and f.field_type in ('date', 'datetime');
    if v_type is null then
      return 0;
    end if;
    v_day := format('app.automation_value_day(t.custom_fields ->> %L, %L, %L)', v_key, v_type, v_zone);
  elsif v_field = 'birth_date' and not v_hebrew then
    -- HEB-04 review: a Gregorian birthday is the birthday trigger's; a birth date rule runs only by the Hebrew calendar
    return 0;
  elsif v_field = any (app.automation_date_fields(v_entity)) then
    if v_field in ('created_at', 'due_at') then
      v_day := format('(t.%I at time zone %L)::date', v_field, v_zone);
    else
      v_day := format('t.%I', v_field);
    end if;
  else
    return 0;
  end if;

  if v_entity = 'lead' then
    v_extra := ' and t.converted_at is null';
  elsif v_entity = 'deal' and v_field = 'expected_close_date' then
    v_extra := ' and t.status = ''open''';
  elsif v_entity = 'task' and v_field = 'due_at' then
    v_extra := ' and t.status = ''open''';
  end if;

  -- one occasion per rule setting, record and date
  v_prefix := 'date:' || v_field || ':' || v_direction || ':' || v_days || ':';
  -- the condition on the field's day, and the run key's last part (the field's own day, as for a Gregorian rule)
  v_match := v_day || ' = $2';
  if v_hebrew then
    -- one occasion per rule setting, Hebrew year, record and date
    v_prefix := 'hdate:' || v_field || ':' || v_direction || ':' || v_days || ':' || v_hyear || ':';
    v_match := format('app.hebrew_anniversary(%s, %s) = $2', v_day, v_hyear);
  end if;
  select c.after_id into v_after_id from app.scan_cursor_get(p_auto) c;
  loop
    v_page := 0;
    for v_row in execute format(
      'select t.id, (%s)::text as source_day from public.%I t
        where t.organization_id = $1 and t.deleted_at is null %s
          and %s
          and t.id > $3
          and not exists (select 1 from public.automation_runs r
                           where r.automation_id = $4 and r.run_key = $5 || t.id || '':'' || (%s)::text)
        order by t.id
        limit $6', v_day, v_table, v_extra, v_match, v_day)
      using p_auto.organization_id, v_source, v_after_id, p_auto.id, v_prefix, v_page_size
    loop
      v_page := v_page + 1;
      v_after_id := v_row.id;
      if app.execute_automation(p_auto, v_row.id, v_prefix || v_row.id || ':' || v_row.source_day) is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next run starts again from the first record
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, '-infinity', v_after_id);
      exit;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.scheduled_date_reached(public.automations) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- RET-03: the business's today, the score's day, due, partial, the reminder in turns
-- ----------------------------------------------------------------------------
create or replace function app.nps_today(p_org uuid) returns date
language sql stable security definer
set search_path = ''
as $$
  select (now() at time zone coalesce((select app.intake_zone(o.timezone) from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date
$$;
revoke all on function app.nps_today(uuid) from public, anon, authenticated;
grant execute on function app.nps_today(uuid) to authenticated;

alter table public.nps_responses alter column responded_on drop default;

create or replace function app.nps_responses_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal, and learns nothing about the plan
  if auth.uid() is not null and not app.can_write(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null then
    new.recorded_by := auth.uid();
    new.source := 'manual';
    if not app.org_has_feature(new.organization_id, 'nps_surveys') then
      raise exception 'the plan does not include NPS surveys' using errcode = 'P0001', hint = 'feature:nps_surveys';
    end if;
  end if;
  -- not sent: the business's today
  new.responded_on := coalesce(new.responded_on, app.nps_today(new.organization_id));
  if new.responded_on > app.nps_today(new.organization_id) then
    raise exception 'a score cannot be given in the future' using errcode = 'P0001', hint = 'nps:future';
  end if;
  return new;
end;
$$;
revoke all on function app.nps_responses_check() from public, anon, authenticated;

create or replace function app.nps_response_count(p_org uuid, p_from date, p_to date) returns bigint
language sql stable security definer
set search_path = ''
as $$
  select case when app.is_member(p_org)
              then (select count(*) from public.nps_responses r where r.organization_id = p_org and r.responded_on between p_from and p_to) end
$$;
revoke all on function app.nps_response_count(uuid, date, date) from public, anon, authenticated;
grant execute on function app.nps_response_count(uuid, date, date) to authenticated;

create or replace function public.nps_contact_summary(p_org uuid, p_contact uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_last record;
  v_months integer := app.nps_interval_months(p_org);
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'nps_surveys') then
    return jsonb_build_object('allowed', false);
  end if;
  select r.score, r.responded_on into v_last
    from public.nps_responses r
   where r.organization_id = p_org and r.contact_id = p_contact
   order by r.responded_on desc, r.created_at desc
   limit 1;
  return jsonb_build_object(
    'allowed', true,
    'score', v_last.score,
    'responded_on', v_last.responded_on,
    'count', (select count(*) from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_contact),
    'due', v_last.responded_on is null or v_last.responded_on <= app.nps_today(p_org) - make_interval(months => v_months));
end;
$$;
revoke all on function public.nps_contact_summary(uuid, uuid) from public, anon;
grant execute on function public.nps_contact_summary(uuid, uuid) to authenticated;

create or replace function public.nps_report(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_totals record;
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'nps_surveys') then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:period';
  end if;
  select count(*) as total,
         count(*) filter (where r.score >= 9) as promoters,
         count(*) filter (where r.score between 7 and 8) as passives,
         count(*) filter (where r.score <= 6) as detractors,
         round(avg(r.score)::numeric, 1) as average
    into v_totals
    from public.nps_responses r
   where r.organization_id = p_org and r.responded_on between p_from and p_to;
  return jsonb_build_object(
    'allowed', true,
    -- the caller reads fewer scores than the business holds (a count only)
    'partial', v_totals.total < coalesce(app.nps_response_count(p_org, p_from, p_to), 0),
    'total', v_totals.total,
    'promoters', v_totals.promoters,
    'passives', v_totals.passives,
    'detractors', v_totals.detractors,
    'average', v_totals.average,
    'nps', case when v_totals.total >= 5
                then round(100.0 * (v_totals.promoters - v_totals.detractors) / v_totals.total)::integer end,
    'by_month', coalesce((
      select jsonb_agg(jsonb_build_object(
               'month', to_char(m.month, 'YYYY-MM'),
               'total', m.total,
               'nps', case when m.total >= 5 then round(100.0 * (m.promoters - m.detractors) / m.total)::integer end)
             order by m.month)
        from (select date_trunc('month', r.responded_on)::date as month, count(*) as total,
                     count(*) filter (where r.score >= 9) as promoters,
                     count(*) filter (where r.score <= 6) as detractors
                from public.nps_responses r
               where r.organization_id = p_org and r.responded_on between p_from and p_to
               group by 1) m), '[]'::jsonb));
end;
$$;
revoke all on function public.nps_report(uuid, date, date) from public, anon;
grant execute on function public.nps_report(uuid, date, date) to authenticated;

create or replace function public.nps_due_contacts(p_org uuid, p_limit integer default 100)
returns table (contact_id uuid, full_name text, last_score integer, last_responded_on date)
language sql stable
set search_path = ''
as $$
  select c.id, c.full_name, l.score, l.responded_on
    from public.contacts c
    left join lateral (
      select r.score, r.responded_on from public.nps_responses r
       where r.organization_id = c.organization_id and r.contact_id = c.id
       order by r.responded_on desc, r.created_at desc limit 1) l on true
   where c.organization_id = p_org and c.deleted_at is null
     and app.is_member(p_org) and app.org_has_feature(p_org, 'nps_surveys')
     and exists (select 1 from public.deals d
                  where d.organization_id = c.organization_id and d.contact_id = c.id and d.status = 'won' and d.deleted_at is null)
     and (l.responded_on is null or l.responded_on <= app.nps_today(p_org) - make_interval(months => app.nps_interval_months(p_org)))
   order by l.responded_on nulls first, c.full_name, c.id
   limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;
revoke all on function public.nps_due_contacts(uuid, integer) from public, anon;
grant execute on function public.nps_due_contacts(uuid, integer) to authenticated;

alter table app.nps_reminder_months add column if not exists failed boolean not null default false;

create or replace function app.send_nps_reminders() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org record;
  v_due integer;
  v_sent integer := 0;
begin
  -- businesses not told this month (in their own zone), the one told longest ago first; 500 a run
  for v_org in
    select x.organization_id, x.interval_months, x.zone, x.month
      from (select s.organization_id, s.interval_months,
                   coalesce(app.intake_zone(o.timezone), 'Asia/Jerusalem') as zone,
                   date_trunc('month', now() at time zone coalesce(app.intake_zone(o.timezone), 'Asia/Jerusalem'))::date as month
              from public.nps_settings s
              join public.organizations o on o.id = s.organization_id
             where s.enabled and app.org_writable(s.organization_id) and app.org_has_feature(s.organization_id, 'nps_surveys')) x
     where not exists (select 1 from app.nps_reminder_months m where m.organization_id = x.organization_id and m.month = x.month)
     order by (select max(m.sent_at) from app.nps_reminder_months m where m.organization_id = x.organization_id) nulls first,
              x.organization_id
     limit 500
  loop
    begin
      select count(*) into v_due
        from public.contacts c
       where c.organization_id = v_org.organization_id and c.deleted_at is null
         and exists (select 1 from public.deals d where d.organization_id = c.organization_id and d.contact_id = c.id
                       and d.status = 'won' and d.deleted_at is null)
         and not exists (select 1 from public.nps_responses r where r.organization_id = c.organization_id and r.contact_id = c.id
                           and r.responded_on > (now() at time zone v_org.zone)::date - make_interval(months => v_org.interval_months));
      insert into app.nps_reminder_months (organization_id, month) values (v_org.organization_id, v_org.month)
        on conflict do nothing;
      if v_due > 0 then
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type)
        select v_org.organization_id, m.user_id, 'system', 'סקר המלצה: ' || v_due || ' אנשי קשר שהגיע זמנם לסקר',
               'אפשר לראות אותם ולרשום ציון בדוח סקר ההמלצה.', 'nps'
          from public.memberships m
         where m.organization_id = v_org.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
        v_sent := v_sent + 1;
      end if;
    exception when others then
      raise warning 'nps reminder for % failed: %', v_org.organization_id, sqlstate;
      -- marked for the month, so a failing business never holds the others back
      begin
        insert into app.nps_reminder_months (organization_id, month, failed) values (v_org.organization_id, v_org.month, true)
          on conflict do nothing;
      exception when others then
        raise warning 'nps reminder mark for % failed: %', v_org.organization_id, sqlstate;
      end;
    end;
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_nps_reminders() from public, anon, authenticated;

notify pgrst, 'reload schema';
