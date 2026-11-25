-- =============================================================================
-- LNK-04 (the document after a paid link; 021316's header: it waited for a documents provider; DECISIONS "השלמות גל 3
-- מבדיקת השלמות": built without asking)
-- =============================================================================
-- * Off by default: org_document_settings.payment_link_document none | receipt | invoice_receipt (owners/admins of a writable
--   business through column grants).
-- * When a payment link becomes paid with a recorded payment (public.payment_link_webhook, pinned in test 386 and unchanged:
--   its own update of the link to 'paid' fires the AFTER trigger payment_links_zz_issue_document), ONE issue request is
--   opened for that payment (payment_ids = [the payment], owner (478) ב) through app.invoice_issue_open's server branch
--   (021390, pinned in test 381) by 021391's app.auto_invoice_issue: a server request (requested_by_server 'payment_link',
--   never a person's claims), the link's maker stored only as the person to tell; totals by the database; the payload's delivery (DOC-15 part 3), so the
--   customer gets the document as any issued document. Only while the business is writable, has the `documents`, `payments`
--   and `payment_links` keys and a connected provider that is usable now; else nothing new happens (as before).
-- * The type: a receipt, or a tax invoice-receipt; a link that paid an existing document (an invoice) always gets a receipt,
--   since the invoice is already issued. One line, "תשלום בקישור" with the link's title, the amount paid with VAT included
--   (the invoice-receipt splits the VAT out of it; a receipt has none). The source is {kind: 'payment_link', id: the link}
--   with the payment's deal and contact, the customer's company, the order the payment is on (numbered, not cancelled) and
--   the quote of an advance (accepted only).
-- * Once per payment: the idempotency key is md5('payment_link_document:' || payment id) as a uuid; the link becomes paid once.
-- * Never fails the webhook: app.auto_invoice_issue catches app.invoice_issue_open's errors, and the trigger's whole body is
--   in its own exception block (one warning). A request not opened tells the maker (else the owners and admins) once, with
--   the link's title only (app.payment_link_notice).
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

alter table public.org_document_settings add column if not exists payment_link_document text not null default 'none';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_document_settings_payment_link_document_check'
                   and conrelid = 'public.org_document_settings'::regclass) then
    alter table public.org_document_settings add constraint org_document_settings_payment_link_document_check
      check (payment_link_document in ('none', 'receipt', 'invoice_receipt'));
  end if;
end;
$$;
grant select (payment_link_document) on public.org_document_settings to authenticated;
grant insert (payment_link_document) on public.org_document_settings to authenticated;
grant update (payment_link_document) on public.org_document_settings to authenticated;
comment on column public.org_document_settings.payment_link_document is
  'LNK-04: the document the invoice provider issues for a payment made through a payment link (none = off, the default).';

-- ----------------------------------------------------------------------------
-- The payment's issue request (no grants). Answers true when a request is open for the payment, false otherwise. Never
-- raises.
-- ----------------------------------------------------------------------------
create or replace function app.payment_link_issue_document(p_link public.payment_links) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_link.organization_id;
  v_setting text;
  v_type text;
  v_provider text;
  v_pay public.payments;
  v_company uuid;
  v_order uuid;
  v_quote uuid;
  v_res jsonb;
  v_status text;
  v_code text;
  v_why text;
begin
  if p_link.payment_id is null then
    return false;
  end if;
  select s.payment_link_document into v_setting from public.org_document_settings s where s.organization_id = v_org;
  if coalesce(v_setting, 'none') not in ('receipt', 'invoice_receipt') then
    return false;
  end if;
  if not (app.org_writable(v_org) and app.org_has_feature(v_org, 'documents') and app.org_has_feature(v_org, 'payments')
          and app.org_has_feature(v_org, 'payment_links')) then
    return false;
  end if;
  v_provider := app.invoice_provider_of(v_org);
  if v_provider is null or not app.invoice_provider_usable(v_provider) then
    return false;
  end if;
  select * into v_pay from public.payments p where p.organization_id = v_org and p.id = p_link.payment_id;
  if v_pay.id is null or v_pay.status not in ('recorded', 'confirmed') then
    return false;
  end if;
  -- a link that paid an existing document gets a receipt: the invoice is already issued
  v_type := case when v_setting = 'invoice_receipt' and p_link.accounting_document_id is null then 'tax_invoice_receipt'
                 else 'receipt' end;
  select coalesce(
           (select d.company_id from public.deals d where d.organization_id = v_org and d.id = v_pay.deal_id and d.deleted_at is null),
           (select c.company_id from public.contacts c where c.organization_id = v_org and c.id = v_pay.contact_id and c.deleted_at is null))
    into v_company;
  if v_company is not null and not exists (select 1 from public.companies co
                                            where co.organization_id = v_org and co.id = v_company and co.deleted_at is null) then
    v_company := null;
  end if;
  -- the document names the order the payment is on (numbered, not cancelled: DOC-01's order rule), or an advance's
  -- accepted quote; never both
  select o.id into v_order from public.orders o
   where o.organization_id = v_org and o.id = v_pay.order_id and o.status not in ('draft', 'cancelled');
  if v_order is null then
    select q.id into v_quote from public.quotes q
     where q.organization_id = v_org and q.id = v_pay.advance_quote_id and q.status = 'accepted';
  end if;

  v_res := app.auto_invoice_issue(
    v_org, md5('payment_link_document:' || v_pay.id::text)::uuid,
    jsonb_build_object('kind', 'payment_link', 'id', p_link.id,
      'deal_id', (select d.id from public.deals d where d.organization_id = v_org and d.id = v_pay.deal_id and d.deleted_at is null),
      'contact_id', (select c.id from public.contacts c where c.organization_id = v_org and c.id = v_pay.contact_id and c.deleted_at is null),
      'company_id', v_company, 'order_id', v_order, 'quote_id', v_quote),
    jsonb_build_object('doc_type', v_type, 'prices_include_vat', true, 'payment_ids', jsonb_build_array(v_pay.id),
      'lines', jsonb_build_array(jsonb_build_object(
        'description', left('תשלום בקישור' || coalesce(': ' || nullif(btrim(regexp_replace(p_link.title, '[[:cntrl:]]', ' ', 'g')), ''), ''), 500),
        'quantity', 1, 'unit_price_agorot', v_pay.amount_agorot, 'discount_agorot', 0, 'vat_exempt', false))),
    'payment_link', p_link.created_by);
  v_status := v_res ->> 'status';
  if v_status in ('pending', 'issued') then
    return true;
  end if;
  v_code := coalesce(v_res ->> 'code', v_status);
  v_why := case
    when v_status = 'blocked' then 'חסרים פרטי לקוח שנדרשים במסמך'
    when v_code = 'invoice:parent' then 'התשלום לא משויך ללקוח'
    when v_code in ('invoice_issue:rate', 'invoice_issue:daily') then 'הגעתם למכסת הבקשות להפקת מסמכים'
    when v_code = 'invoice:type_exempt' then 'עסק שלא גובה מע"מ לא מפיק חשבונית מס/קבלה'
    when v_code = 'invoice:vat_unknown' then 'מעמד העסק במע"מ עוד לא נקבע'
    else 'הבקשה לא התקבלה' end;
  perform app.payment_link_notice(v_org, p_link.created_by, 'לא נפתחה בקשה להפקת מסמך לתשלום בקישור',
    left('הלקוח שילם בקישור' || coalesce(' "' || left(p_link.title, 120) || '"', '')
         || ' והתשלום נרשם, אבל בקשת ההפקה אצל ספק החשבוניות לא נפתחה (' || v_why || '). הפיקו את המסמך ידנית.', 1000));
  return false;
exception when others then
  raise warning 'payment_link: document request not made for link % (SQLSTATE %)', p_link.id, sqlstate;
  return false;
end;
$$;
revoke all on function app.payment_link_issue_document(public.payment_links) from public, anon, authenticated, service_role;

create or replace function app.payment_links_issue_document() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.payment_link_issue_document(new);
  exception when others then
    raise warning 'payment_link: document request step failed for link % (SQLSTATE %)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.payment_links_issue_document() from public, anon, authenticated, service_role;

create or replace trigger payment_links_zz_issue_document after update of status on public.payment_links
  for each row
  when (new.status = 'paid' and old.status is distinct from 'paid' and new.payment_id is not null)
  execute function app.payment_links_issue_document();
