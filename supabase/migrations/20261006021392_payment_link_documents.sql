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
-- * Never fails the webhook, and never makes it wait long: every error is caught in the step's own block (one warning), and
--   the step waits at most 2 seconds for a lock (its own lock_timeout). A request refused at the webhook tells the maker
--   (else the owners and admins) once, with the link's title only (app.payment_link_notice). Lead's review L1: a
--   deadlock, a serialization failure or a lock not taken is not a refusal, nor (delta review M-a/M-b) a cap refusal: the
--   payment is kept in app.payment_link_document_retries (ids only) and pg_cron `crm-server-documents-retry` (every 5
--   minutes, app.retry_server_documents, which also retries the recurring cycles of 021391) tries again, the same key so at
--   most one request per payment, 5 minutes then 15 then hourly, given up after 30 tries. Rows are kept when done (done_at,
--   outcome): removing them needs a hand-pasted delete. A business that cannot write for now, a missing key or a provider not
--   usable keeps the row waiting (delta review 2 M-2); a cancelled or deleted business, the setting off or a payment that no
--   longer counts ends it. Each sweep run sends at most one summary notice per business for what it gave up or found refused
--   (never one per payment).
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
-- The payment's issue request (no grants). Answers 'requested' (a request is open for the payment), 'off' (final: the
-- business is cancelled or deleted, the setting is off, the payment no longer counts), 'unavailable' (for now: the business
-- cannot write, a key is missing, the provider is not usable; the webhook asks nothing new, the sweep keeps waiting),
-- 'not_made' (refused for good; p_notify: the maker told, else the sweep counts it for its summary), 'retry' (a cap, a
-- deadlock, a serialization failure or a lock not taken: the sweep tries again) or 'failed'. Never raises. Delta review 2
-- M-1: it waits at most 2 seconds for a lock (lock_timeout, this function only), so the webhook never waits long.
-- ----------------------------------------------------------------------------
create or replace function app.payment_link_issue_document(p_link public.payment_links, p_notify boolean) returns text
language plpgsql volatile security definer
set search_path = ''
set lock_timeout = '2s'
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
    return 'off';
  end if;
  if exists (select 1 from public.organizations o where o.id = v_org and (o.deleted_at is not null or o.status = 'cancelled')) then
    return 'off';
  end if;
  select s.payment_link_document into v_setting from public.org_document_settings s where s.organization_id = v_org;
  if coalesce(v_setting, 'none') not in ('receipt', 'invoice_receipt') then
    return 'off';
  end if;
  select * into v_pay from public.payments p where p.organization_id = v_org and p.id = p_link.payment_id;
  if v_pay.id is null or v_pay.status not in ('recorded', 'confirmed') then
    return 'off';
  end if;
  -- delta review 2 M-2: for now only
  if not (app.org_writable(v_org) and app.org_has_feature(v_org, 'documents') and app.org_has_feature(v_org, 'payments')
          and app.org_has_feature(v_org, 'payment_links')) then
    return 'unavailable';
  end if;
  v_provider := app.invoice_provider_of(v_org);
  if v_provider is null or not app.invoice_provider_usable(v_provider) then
    return 'unavailable';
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
    return 'requested';
  end if;
  v_code := coalesce(v_res ->> 'code', v_status);
  -- delta review M-a/M-b: a cap is temporary; the sweep asks again with the same key
  if v_code in ('invoice_issue:rate', 'invoice_issue:daily') then
    return 'retry';
  end if;
  v_why := case
    when v_status = 'blocked' then 'חסרים פרטי לקוח שנדרשים במסמך'
    when v_code = 'invoice:parent' then 'התשלום לא משויך ללקוח'
    when v_code = 'invoice:type_exempt' then 'עסק שלא גובה מע"מ לא מפיק חשבונית מס/קבלה'
    when v_code = 'invoice:vat_unknown' then 'מעמד העסק במע"מ עוד לא נקבע'
    else 'הבקשה לא התקבלה' end;
  if coalesce(p_notify, true) then
    perform app.payment_link_notice(v_org, p_link.created_by, 'לא נפתחה בקשה להפקת מסמך לתשלום בקישור',
      left('הלקוח שילם בקישור' || coalesce(' "' || left(p_link.title, 120) || '"', '')
           || ' והתשלום נרשם, אבל בקשת ההפקה אצל ספק החשבוניות לא נפתחה (' || v_why || '). הפיקו את המסמך ידנית.', 1000));
  end if;
  return 'not_made';
exception when others then
  -- lead's review L1: a deadlock, a serialization failure or a lock not taken is tried again by the sweep
  if sqlstate in ('40P01', '40001', '55P03') then
    return 'retry';
  end if;
  raise warning 'payment_link: document request not made for link % (SQLSTATE %)', p_link.id, sqlstate;
  return 'failed';
end;
$$;
revoke all on function app.payment_link_issue_document(public.payment_links, boolean) from public, anon, authenticated, service_role;

-- The payments waiting for a retry (ids only; RLS on, no grants)
create table if not exists app.payment_link_document_retries (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  payment_id      uuid not null,
  link_id         uuid not null,
  tries           integer not null default 0,
  next_at         timestamptz not null default now(),
  done_at         timestamptz,
  outcome         text check (outcome is null or outcome in ('requested', 'off', 'not_made', 'failed', 'gave_up', 'gone')),
  created_at      timestamptz not null default now(),
  primary key (organization_id, payment_id),
  constraint payment_link_document_retries_payment_fk foreign key (organization_id, payment_id)
    references public.payments (organization_id, id) on delete cascade,
  constraint payment_link_document_retries_link_fk foreign key (organization_id, link_id)
    references public.payment_links (organization_id, id) on delete cascade
);
create index if not exists payment_link_document_retries_link_idx on app.payment_link_document_retries (organization_id, link_id);
create index if not exists payment_link_document_retries_due_idx on app.payment_link_document_retries (next_at) where done_at is null;
alter table app.payment_link_document_retries enable row level security;
revoke all on app.payment_link_document_retries from public, anon, authenticated, service_role;

create or replace function app.payment_links_issue_document() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    if app.payment_link_issue_document(new, true) = 'retry' then
      insert into app.payment_link_document_retries (organization_id, payment_id, link_id, next_at)
      values (new.organization_id, new.payment_id, new.id, now() + interval '5 minutes')
      on conflict (organization_id, payment_id) do nothing;
    end if;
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

-- The sweep (pg_cron `crm-server-documents-retry`): the due payment links and recurring cycles, skip locked, each in its own
-- block; 'unavailable' keeps waiting (delta review 2 M-2) until 30 tries; one summary notice per business and kind and run
-- for what ended without a request (no notice per payment or per cycle). A cycle that ends without a request gets
-- document_not_made and its task says the document is issued by hand.
create or replace function app.retry_server_documents(p_limit integer default 200) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row app.payment_link_document_retries;
  v_cycle app.recurring_cycle_document_retries;
  v_link public.payment_links;
  v_out text;
  v_done integer := 0;
  v_ended jsonb := '{}'::jsonb;
  v_cycles_ended jsonb := '{}'::jsonb;
  v_key text;
begin
  -- the payment links
  for v_row in
    select * from app.payment_link_document_retries r
     where r.done_at is null and r.next_at <= now()
     order by r.next_at
     limit greatest(coalesce(p_limit, 200), 1)
     for update skip locked
  loop
    v_link := null;
    begin
      select * into v_link from public.payment_links l
       where l.organization_id = v_row.organization_id and l.id = v_row.link_id
         and l.status = 'paid' and l.payment_id = v_row.payment_id;
      if v_link.id is null then
        v_out := 'gone';
      else
        v_out := app.payment_link_issue_document(v_link, false);
      end if;
    exception when others then
      v_out := 'retry';
    end;
    if v_out in ('retry', 'unavailable') and v_row.tries + 1 >= 30 then
      v_out := 'gave_up';
    end if;
    if v_out in ('retry', 'unavailable') then
      update app.payment_link_document_retries r
         set tries = r.tries + 1,
             next_at = now() + case when r.tries = 0 then interval '15 minutes' else interval '1 hour' end
       where r.organization_id = v_row.organization_id and r.payment_id = v_row.payment_id;
    else
      update app.payment_link_document_retries r
         set tries = r.tries + 1, done_at = now(), outcome = v_out
       where r.organization_id = v_row.organization_id and r.payment_id = v_row.payment_id;
      v_done := v_done + 1;
      if v_out in ('gave_up', 'not_made', 'failed') then
        v_key := v_row.organization_id::text;
        v_ended := v_ended || jsonb_build_object(v_key, coalesce((v_ended ->> v_key)::integer, 0) + 1);
      end if;
    end if;
  end loop;

  -- the recurring cycles (021391)
  for v_cycle in
    select * from app.recurring_cycle_document_retries r
     where r.done_at is null and r.next_at <= now()
     order by r.next_at
     limit greatest(coalesce(p_limit, 200), 1)
     for update skip locked
  loop
    begin
      v_out := app.recurring_cycle_issue_document(v_cycle.organization_id, v_cycle.cycle_id, v_cycle.rep_id);
      if v_out in ('waiting', 'unavailable') and v_cycle.tries + 1 >= 30 then
        v_out := 'gave_up';
      end if;
      -- the cycle still waits without a document and got none: its history and its task say so (a not_made already wrote
      -- its event)
      if v_out in ('off', 'gave_up', 'not_made')
         and exists (select 1 from public.recurring_billing_cycles c
                      where c.organization_id = v_cycle.organization_id and c.id = v_cycle.cycle_id
                        and c.status = 'due' and c.accounting_document_id is null) then
        if v_out <> 'not_made' then
          insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
          select v_cycle.organization_id, v_cycle.billing_id, 'document_not_made', c.cycle_on
            from public.recurring_billing_cycles c where c.organization_id = v_cycle.organization_id and c.id = v_cycle.cycle_id;
        end if;
        update public.tasks tk
           set description = 'המסמך למחזור לא הופק דרך ספק החשבוניות. יש להפיק אותו ידנית, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.'
         where tk.organization_id = v_cycle.organization_id and tk.status = 'open'
           and tk.id = (select c.task_id from public.recurring_billing_cycles c
                         where c.organization_id = v_cycle.organization_id and c.id = v_cycle.cycle_id);
        v_key := v_cycle.organization_id::text;
        v_cycles_ended := v_cycles_ended || jsonb_build_object(v_key, coalesce((v_cycles_ended ->> v_key)::integer, 0) + 1);
      end if;
    exception when others then
      v_out := case when v_cycle.tries + 1 >= 30 then 'gave_up' else 'waiting' end;
    end;
    if v_out in ('waiting', 'unavailable') then
      update app.recurring_cycle_document_retries r
         set tries = r.tries + 1,
             next_at = now() + case when r.tries = 0 then interval '15 minutes' else interval '1 hour' end
       where r.organization_id = v_cycle.organization_id and r.cycle_id = v_cycle.cycle_id;
    else
      update app.recurring_cycle_document_retries r
         set tries = r.tries + 1, done_at = coalesce(r.done_at, now()), outcome = coalesce(r.outcome, v_out)
       where r.organization_id = v_cycle.organization_id and r.cycle_id = v_cycle.cycle_id;
      v_done := v_done + 1;
    end if;
  end loop;
  -- the cycle's own counter (021391) belongs to the job's run, not to this one
  perform set_config('app.recurring_documents_not_made', '', true);

  -- one summary notice per business and kind and run
  perform app.payment_link_notice(e.key::uuid, null, 'לא נפתחו בקשות להפקת מסמכים לתשלומים בקישור',
            case when e.value::integer = 1 then 'לתשלום אחד' else 'ל-' || e.value || ' תשלומים' end
            || ' בקישור תשלום לא נפתחה בקשת הפקה אצל ספק החשבוניות. התשלומים נרשמו; הפיקו את המסמכים ידנית.')
     from jsonb_each_text(v_ended) e;
  perform app.recurring_document_summary(e.key::uuid, e.value::integer) from jsonb_each_text(v_cycles_ended) e;
  return v_done;
end;
$$;
revoke all on function app.retry_server_documents(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-server-documents-retry', '*/5 * * * *', 'select app.retry_server_documents();');
    -- delta review 2 L-4: the job's earlier name, from an earlier build of this file
    if exists (select 1 from cron.job j where j.jobname = 'crm-payment-link-documents') then
      perform cron.unschedule('crm-payment-link-documents');
    end if;
  end if;
end;
$$;
