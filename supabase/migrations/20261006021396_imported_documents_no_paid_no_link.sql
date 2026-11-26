-- =============================================================================
-- RVW-142 (weekly review 25 November 2026): a document of the provider's history import (DOC-12, `imported_at` set) stays
-- out of everything that treats it as a debt, until an owner or admin clears the mark
-- (public.accounting_document_imported_clear):
--  * app.document_paid_now (021352's body): an imported document is never "paid now", so an allocation that completes it
--    writes no `document_paid` event (app.emit_document_paid) and runs no rule. A proforma billed by an imported invoice is
--    judged by that invoice, as before (COL-03's rule), so it starts nothing either.
--  * app.payment_link_source_open (021294's body): an imported document is not open for a payment link (LNK-02's insert
--    check app.payment_links_check, the closing job, the pay button of 021337 and every other caller read this one rule).
--    QUO-19's deposit link has a quote as its source and is not touched.
-- Every statement is safe to run twice. No drops, no row removal, no escaped code points.
-- =============================================================================

create or replace function app.document_paid_now(p_org uuid, p_document uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    exists (select 1 from public.accounting_documents d
             where d.organization_id = p_org and d.id = p_document and d.status = 'active'
               and d.doc_type = 'tax_invoice_receipt' and d.amount_agorot > 0
               -- RVW-142: a document of the history import runs no automation
               and d.imported_at is null)
    or (exists (select 1 from public.accounting_documents d
                 where d.organization_id = p_org and d.id = p_document and d.status = 'active'
                   and d.doc_type in ('tax_invoice', 'proforma') and d.amount_agorot > 0
                   and d.imported_at is null)
        and (public.money_allocation_state(p_org, array[p_document], '{}'::uuid[]) -> 'documents' -> 0 ->> 'state') = 'paid'),
    false)
$$;
revoke all on function app.document_paid_now(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.payment_link_source_open(p_org uuid, p_quote uuid, p_order uuid, p_document uuid, p_contact uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date;
  v_ok boolean;
begin
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today from public.organizations o where o.id = p_org;
  if p_quote is not null then
    select q.customer_deleted_at is null
           and (q.status = 'accepted' or (q.status in ('sent', 'viewed') and (q.valid_until is null or q.valid_until >= v_today)))
           -- a newer version that was sent replaces it
           and not exists (select 1 from public.quotes n where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft')
      into v_ok
      from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  elsif p_order is not null then
    select o.status not in ('draft', 'cancelled') and o.customer_deleted_at is null
      into v_ok
      from public.orders o where o.organization_id = p_org and o.id = p_order;
  elsif p_document is not null then
    select d.status = 'active'
           and (d.doc_type in ('tax_invoice', 'proforma') or (d.doc_type = 'opening_balance' and d.amount_agorot > 0))
           -- RVW-142: a document of the history import is kept out of debt, so nobody is asked to pay it
           and d.imported_at is null
           and app.document_balance(d.organization_id, d.id) > 0
      into v_ok
      from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  elsif p_contact is not null then
    select c.deleted_at is null into v_ok from public.contacts c where c.organization_id = p_org and c.id = p_contact;
  end if;
  return v_ok;
end;
$$;
revoke all on function app.payment_link_source_open(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
