-- =============================================================================
-- FSM-02: a service call is real work for sample data and for undoing an import
-- =============================================================================
-- app.sample_untouched and app.import_record_worked: 022061's bodies (the latest) plus one block each, marked FSM-02, that
-- counts a service call on the contact, company or deal like an asset. Every other line is 022061's.
-- No destructive statement, no row removal; safe to run twice.

CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- PKG-05: a class enrollment of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-03 (977) א: a survey sent to a sample contact is real work
  if p_type = 'contact' and exists (select 1 from app.nps_requests r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
    return false;
  end if;
  -- FSM-01: an asset recorded on a sample contact, company or deal is real work (sample data makes none)
  if p_type = 'contact' and exists (select 1 from public.assets x where x.organization_id = p_org and x.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'company' and exists (select 1 from public.assets x where x.organization_id = p_org and x.company_id = p_id) then
    return false;
  end if;
  if p_type = 'deal' and exists (select 1 from public.assets x where x.organization_id = p_org and x.deal_id = p_id) then
    return false;
  end if;
  -- FSM-02: a service call opened for a sample contact, company or deal is real work
  if p_type = 'contact' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'company' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.company_id = p_id) then
    return false;
  end if;
  if p_type = 'deal' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.deal_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id)
       -- CMP-04: enrolled in a sequence by a person (sample data enrolls none)
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- CMP-04: enrolled in a sequence by a person
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.contact_id = p_id)
       -- TKT-01: sample data opens no tickets; one opened is real work (it would lose its customer)
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- PRJ-01: sample data makes no projects; one made for the contact is real work
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.contact_id = p_id)
       -- FLD-13: sample data makes no custom object records; one linked to the contact is real work
       and not exists (select 1 from public.custom_object_records co where co.organization_id = p_org and co.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- TKT-01: a ticket of the company
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- PRJ-01: a project of the company
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- PRJ-01: a project made from the deal
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.deal_id = p_id)
       -- FLD-13: a custom object record linked to the deal
       and not exists (select 1 from public.custom_object_records co where co.organization_id = p_org and co.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;
revoke all on function app.sample_untouched(uuid, text, uuid, jsonb) from public, anon, authenticated;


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
  -- FSM-01: an asset recorded on it (an import makes none; undoing would leave the asset without its customer)
  if (p_type = 'contact' and exists (select 1 from public.assets x where x.organization_id = p_org and x.contact_id = p_id))
     or (p_type = 'company' and exists (select 1 from public.assets x where x.organization_id = p_org and x.company_id = p_id))
     or (p_type = 'deal' and exists (select 1 from public.assets x where x.organization_id = p_org and x.deal_id = p_id)) then
    return true;
  end if;
  -- FSM-02: a service call opened for it
  if (p_type = 'contact' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.contact_id = p_id))
     or (p_type = 'company' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.company_id = p_id))
     or (p_type = 'deal' and exists (select 1 from public.service_calls x where x.organization_id = p_org and x.deal_id = p_id)) then
    return true;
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
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id)
        -- RVW-245 (021721): put on a campaign's recipient list (any row but one the sweep skipped; an import makes none)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.lead_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.lead_id = p_id);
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
        -- RET-03 (977) א: a survey sent to the contact is always made after the import
        or exists (select 1 from app.nps_requests x where x.organization_id = p_org and x.contact_id = p_id)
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
        -- TKT-01: a ticket opened for it (an import opens none)
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-245 (021721): a project opened for it, or put on a campaign's recipient list (an import makes neither)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.contact_id = p_id)
        -- FLD-13: a custom object record linked to it (an import makes none)
        or exists (select 1 from public.custom_object_records x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.contact_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.contact_id = p_id)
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
        -- TKT-01: a ticket of the company
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-245 (021721): a project of the company (an import makes none)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.company_id = p_id)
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
        -- RVW-245 (021721): a project opened from the deal, a stage checklist item ticked on it, or a commission split of it
        -- (an import makes none of them)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.deal_id = p_id)
        -- FLD-13: a custom object record linked to the deal
        or exists (select 1 from public.custom_object_records x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_stage_checks x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.commission_splits x where x.organization_id = p_org and x.deal_id = p_id)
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
revoke all on function app.import_record_worked(uuid, text, uuid, timestamptz, uuid) from public, anon, authenticated;

