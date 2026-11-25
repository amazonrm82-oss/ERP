-- =============================================================================
-- SUB-02 (owner (352) ב, the rest; DECISIONS "השלמות גל 3 מבדיקת השלמות": built without asking): a document for each
-- recurring billing cycle, through the provider
-- =============================================================================
-- Owner (352) ב made every due cycle a task for the rep and a draft order, and said a real document and a message to the
-- customer join once a documents provider and a sender exist. Both exist now (DOC-07/DOC-06, DOC-15 part 3).
-- * Off by default: org_document_settings.recurring_cycle_document none | tax_invoice | proforma (owners/admins of a writable
--   business through column grants, like the other document settings). An invoice-receipt or a receipt needs a recorded
--   payment (owner (478) ב), and a cycle has none when it is made, so neither is offered here.
-- * When on, each cycle the job makes (app.recurring_billing_make_cycle, 021257's body plus the lines marked SUB-02) opens ONE
--   issue request through the person's own path, app.invoice_issue_open (pinned in test 381, unchanged): the same checks,
--   the totals by the database, the caps, the queue's invoice.issue job, the payload's delivery (DOC-15 part 3), so an issued
--   document reaches the customer exactly as any other issued document. Only while the business is writable, has the
--   `documents` and `recurring_billing` keys and a connected provider that is usable now (app.invoice_provider_of,
--   app.invoice_provider_usable); else nothing new happens (as before).
-- * The request is the server's, made in the name of one person who may issue (app.auto_invoice_actor: the cycle's rep when
--   they may issue by app.can_issue_documents' rule for that user, else the business's first active owner). The person is
--   named because the path is the person's: the requester gets the provider-side notices (app.invoice_issue_late_notice) and
--   must stay an active member for the claim and the record (`requester_gone`), as for any request. app.auto_invoice_issue
--   sets that person's claims for the one call only (aal2: the decision is the business's setting, not a session's) and puts
--   the previous claims back on every path; nothing else runs under them.
-- * Once per cycle: the idempotency key is md5('recurring_cycle_document:' || cycle id) as a uuid, and the source is
--   {kind: 'recurring_cycle', id: the cycle} (so two cycles of one billing never share a request through the 15-minute
--   reload rule), with the billing's live deal (the draft order's rule), contact and company.
-- * The lines are the billing's lines (description cut to 500, quantity, unit price, the line discount in agorot: a
--   percentage discount turned into agorot by app.document_totals' own rounding, vat_exempt, product), the billing's price
--   mode. The document is dated the day it is made, as the draft order.
-- * A request not opened (missing customer details, no deal or contact, a cap, a type the business cannot issue) leaves the
--   cycle, its task and its order; the billing's history says so (`document_not_made`) and the rep (else the named person)
--   gets one `system` notice naming the billing only. An opened one is `document_requested`, and the cycle's task says the
--   document is on its way and will be linked by itself.
-- * When the request's document is recorded, the cycle is linked to it as the server (trigger
--   invoice_issue_requests_zz_recurring_cycle; a cycle already documented or skipped is left as it is; never fails the record).
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

alter table public.org_document_settings add column if not exists recurring_cycle_document text not null default 'none';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_document_settings_recurring_cycle_document_check'
                   and conrelid = 'public.org_document_settings'::regclass) then
    alter table public.org_document_settings add constraint org_document_settings_recurring_cycle_document_check
      check (recurring_cycle_document in ('none', 'tax_invoice', 'proforma'));
  end if;
end;
$$;
grant select (recurring_cycle_document) on public.org_document_settings to authenticated;
grant insert (recurring_cycle_document) on public.org_document_settings to authenticated;
grant update (recurring_cycle_document) on public.org_document_settings to authenticated;
comment on column public.org_document_settings.recurring_cycle_document is
  'SUB-02: the document each recurring billing cycle asks the invoice provider for (none = off, the default).';

alter table public.recurring_billing_events drop constraint if exists recurring_billing_events_kind_check;
alter table public.recurring_billing_events add constraint recurring_billing_events_kind_check
  check (kind in ('created', 'paused', 'resumed', 'cancelled', 'failed', 'ended', 'day_changed', 'price_changed', 'cycle_due',
                  'cycles_skipped', 'no_lines', 'order_not_made', 'deal_unlinked', 'document_requested', 'document_not_made'));

-- ----------------------------------------------------------------------------
-- Who a server-made issue request is in the name of (no grants). app.can_issue_documents' rule for a named user: an active
-- owner or admin, or an active manager or member holding the PRM-01 key `issue_documents` while the plan has
-- granular_permissions (app.has_grant). Keep in step with app.can_issue_documents. The preferred person when they may issue,
-- else the business's first active owner (who always may).
-- ----------------------------------------------------------------------------
create or replace function app.auto_invoice_actor(p_org uuid, p_preferred uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select m.user_id from public.memberships m
      where m.organization_id = p_org and m.user_id = p_preferred and m.status = 'active'
        and (m.role::text in ('owner', 'admin')
             or (m.role::text in ('manager', 'member')
                 and app.org_has_feature(p_org, 'granular_permissions')
                 and exists (select 1 from public.member_permissions mp
                              where mp.organization_id = p_org and mp.user_id = m.user_id
                                and 'issue_documents' = any (mp.permissions))))),
    (select m.user_id from public.memberships m
      where m.organization_id = p_org and m.status = 'active' and m.role::text = 'owner'
      order by m.created_at, m.user_id
      limit 1));
$$;
revoke all on function app.auto_invoice_actor(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- A server-made issue request through the person's path (no grants). Never raises: answers app.invoice_issue_open's answer,
-- or {status: 'refused', code} (its hint, else its SQLSTATE), with `actor`. The named person's claims are set for this one
-- call and the previous ones put back on every path (an exception inside is caught first, so the restore always runs).
-- ----------------------------------------------------------------------------
create or replace function app.auto_invoice_issue(p_org uuid, p_key uuid, p_source jsonb, p_doc jsonb, p_preferred uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_res jsonb;
  v_state text;
  v_hint text;
begin
  v_actor := app.auto_invoice_actor(p_org, p_preferred);
  if v_actor is null then
    return jsonb_build_object('status', 'refused', 'code', 'no_issuer');
  end if;
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_actor, 'role', 'authenticated', 'aal', 'aal2', 'crm_server_issue', true)::text, true);
  perform set_config('request.jwt.claim.sub', v_actor::text, true);
  begin
    v_res := app.invoice_issue_open(p_org, p_key, p_source, p_doc);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    v_res := jsonb_build_object('status', 'refused', 'code', left(coalesce(nullif(v_hint, ''), v_state), 64));
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return coalesce(v_res, '{}'::jsonb) || jsonb_build_object('actor', v_actor);
end;
$$;
revoke all on function app.auto_invoice_issue(uuid, uuid, jsonb, jsonb, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-02: one cycle's issue request (no grants). Answers true when a request is open for the cycle (new or the key's own),
-- false when the setting is off or nothing could be asked. Never raises.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_cycle_issue_document(p_org uuid, p_cycle uuid, p_rep uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_type text;
  v_provider text;
  v_cycle public.recurring_billing_cycles;
  v_b public.recurring_billings;
  v_deal uuid;
  v_contact uuid;
  v_company uuid;
  v_lines jsonb;
  v_res jsonb;
  v_status text;
  v_code text;
  v_to uuid;
  v_why text;
begin
  select s.recurring_cycle_document into v_type from public.org_document_settings s where s.organization_id = p_org;
  if coalesce(v_type, 'none') not in ('tax_invoice', 'proforma') then
    return false;
  end if;
  if not (app.org_writable(p_org) and app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'recurring_billing')) then
    return false;
  end if;
  v_provider := app.invoice_provider_of(p_org);
  if v_provider is null or not app.invoice_provider_usable(v_provider) then
    return false;
  end if;
  select * into v_cycle from public.recurring_billing_cycles c where c.organization_id = p_org and c.id = p_cycle;
  if v_cycle.id is null then
    return false;
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = v_cycle.billing_id;
  -- the draft order's rule (app.recurring_cycle_order): the billing's live deal of the same customer
  select d.id into v_deal from public.deals d
   where d.organization_id = p_org and d.id = v_b.deal_id and d.deleted_at is null
     and d.contact_id is not distinct from v_b.contact_id
     and (v_b.company_id is null or d.company_id = v_b.company_id);
  select c.id into v_contact from public.contacts c
   where c.organization_id = p_org and c.id = v_b.contact_id and c.deleted_at is null;
  select co.id into v_company from public.companies co
   where co.organization_id = p_org and co.id = v_b.company_id and co.deleted_at is null;
  if v_company is null and v_contact is not null then
    select co.id into v_company from public.contacts c
      join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id and co.deleted_at is null
     where c.organization_id = p_org and c.id = v_contact;
  end if;
  -- the billing's lines; a percentage discount in agorot by app.document_totals' own half-up rounding
  select coalesce(jsonb_agg(jsonb_build_object(
           'description', left(btrim(l.description), 500), 'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot,
           'discount_agorot', case
             when l.discount_agorot is not null then l.discount_agorot
             when l.discount_bp is not null
               then div(2 * div(2 * l.unit_price_agorot * (l.quantity * 1000) + 1000, 2000) * l.discount_bp + 10000, 20000)::bigint
             else 0 end,
           'vat_exempt', l.vat_exempt)
           || case when l.product_id is not null then jsonb_build_object('product_id', l.product_id) else '{}'::jsonb end
           order by l.position, l.id), '[]'::jsonb)
    into v_lines
    from public.recurring_billing_lines l where l.organization_id = p_org and l.billing_id = v_b.id;

  v_res := app.auto_invoice_issue(
    p_org, md5('recurring_cycle_document:' || p_cycle::text)::uuid,
    jsonb_build_object('kind', 'recurring_cycle', 'id', p_cycle, 'deal_id', v_deal, 'contact_id', v_contact,
                       'company_id', v_company, 'order_id', null, 'quote_id', null),
    jsonb_build_object('doc_type', v_type, 'prices_include_vat', v_b.prices_include_vat, 'lines', v_lines),
    p_rep);
  v_status := v_res ->> 'status';
  if v_status in ('pending', 'issued') then
    insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
    values (p_org, v_b.id, 'document_requested', v_cycle.cycle_on);
    return true;
  end if;
  v_code := coalesce(v_res ->> 'code', v_status);
  insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
  values (p_org, v_b.id, 'document_not_made', v_cycle.cycle_on);
  v_why := case
    when v_status = 'blocked' then 'חסרים פרטי לקוח שנדרשים במסמך'
    when v_code = 'invoice:parent' then 'לחיוב אין לקוח שאפשר להפיק לו מסמך'
    when v_code in ('invoice_issue:rate', 'invoice_issue:daily') then 'הגעתם למכסת הבקשות להפקת מסמכים'
    when v_code = 'invoice:type_exempt' then 'עסק שלא גובה מע"מ לא מפיק חשבונית מס'
    when v_code = 'invoice:vat_unknown' then 'מעמד העסק במע"מ עוד לא נקבע'
    else 'הבקשה לא התקבלה' end;
  v_to := coalesce(p_rep, nullif(v_res ->> 'actor', '')::uuid);
  if v_to is not null and exists (select 1 from public.memberships m
                                   where m.organization_id = p_org and m.user_id = v_to and m.status = 'active') then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_org, v_to, 'system', 'לא נפתחה בקשה להפקת מסמך למחזור חיוב',
            left('בחיוב החוזר "' || left(v_b.name, 120) || '" נוצר מחזור, אבל בקשת ההפקה אצל ספק החשבוניות לא נפתחה ('
                 || v_why || '). הפיקו את המסמך ידנית לפי המשימה של המחזור.', 1000));
  end if;
  return false;
exception when others then
  raise warning 'crm-recurring-billings: cycle % document request not made (SQLSTATE %)', p_cycle, sqlstate;
  return false;
end;
$$;
revoke all on function app.recurring_cycle_issue_document(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- One cycle of a billing on a day: 021257's body; SUB-02 lines marked (the cycle's issue request before its task, and the
-- task's text when a request was opened)
create or replace function app.recurring_billing_make_cycle(p_org uuid, p_billing uuid, p_on date) returns date
language plpgsql security definer
set search_path = ''
as $$
declare
  v_b public.recurring_billings;
  v_zone text;
  v_next date;
  v_end date;
  v_totals jsonb;
  v_cycle uuid;
  v_task uuid;
  v_order uuid;
  v_rep uuid;
  v_requested boolean := false;
begin
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
  v_next := app.recurring_next_cycle(v_b.start_date, v_b.cycle, v_b.billing_day, p_on + 1);
  v_end := v_next - 1;
  if v_b.end_date is not null and v_end > v_b.end_date then
    v_end := v_b.end_date;
  end if;
  if not exists (select 1 from public.recurring_billing_lines l where l.organization_id = p_org and l.billing_id = p_billing) then
    -- review L3: a billing with no lines makes no cycle and no task; it says so once (until a cycle is made again)
    if not exists (select 1 from public.recurring_billing_events e
                    where e.organization_id = p_org and e.billing_id = p_billing and e.kind = 'no_lines'
                      and e.created_at > coalesce((select max(c.created_at) from public.recurring_billing_cycles c
                                                    where c.organization_id = p_org and c.billing_id = p_billing), '-infinity')) then
      insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
      values (p_org, p_billing, 'no_lines', p_on);
    end if;
  else
    v_totals := app.recurring_billing_totals(p_org, p_billing, p_on);
    insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot,
                                                 total_agorot, vat_rate_bp)
    values (p_org, p_billing, p_on, v_end,
            (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
            case when (v_totals ->> 'rate_known')::boolean then (v_totals ->> 'rate_bp')::integer end)
    on conflict (billing_id, cycle_on) do nothing
    returning id into v_cycle;
  end if;

  if v_cycle is not null then
    v_rep := app.recurring_billing_rep(p_org, p_billing);
    -- SUB-02: the cycle's document through the invoice provider, when the business turned it on (never raises)
    v_requested := app.recurring_cycle_issue_document(p_org, v_cycle, v_rep);
    insert into public.tasks (organization_id, title, description, task_type, due_at, priority, owner_id, deal_id, contact_id, company_id)
    values (p_org,
            left('חיוב חוזר: ' || v_b.name || ' · מחזור ' || to_char(p_on, 'DD/MM/YYYY'), 300),
            case when v_requested
              -- SUB-02
              then 'בקשה להפקת מסמך למחזור נשלחה לספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.'
              else 'להפיק מסמך ללקוח במערכת החשבונות, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.' end,
            'todo', greatest(now(), (p_on + time '12:00') at time zone v_zone), 2, v_rep,
            (select dl.id from public.deals dl where dl.organization_id = p_org and dl.id = v_b.deal_id and dl.deleted_at is null),
            v_b.contact_id, v_b.company_id)
    returning id into v_task;
    -- owner (352) ב: the cycle's draft order, in its own block (a refused order leaves the cycle and the task)
    begin
      v_order := app.recurring_cycle_order(p_org, p_billing, v_rep);
    exception when others then
      v_order := null;
      perform set_config('app.order_server', '', true);
      insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
      values (p_org, p_billing, 'order_not_made', p_on);
      raise warning 'crm-recurring-billings: billing % cycle % order not made (SQLSTATE %)', p_billing, p_on, sqlstate;
    end;
    update public.recurring_billing_cycles c set task_id = v_task, order_id = v_order
     where c.organization_id = p_org and c.id = v_cycle;
    insert into public.recurring_billing_events (organization_id, billing_id, kind, new_amount_agorot, effective_on)
    values (p_org, p_billing, 'cycle_due', (v_totals ->> 'net_total_agorot')::bigint, p_on);
  end if;
  return case when v_b.end_date is not null and v_next > v_b.end_date then null else v_next end;
end;
$$;
revoke all on function app.recurring_billing_make_cycle(uuid, uuid, date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-02: the recorded document becomes the cycle's record, as the server (no person's claims during the write). Only a
-- cycle still waiting with no document; any failure is caught, so a record never fails here.
-- ----------------------------------------------------------------------------
create or replace function app.invoice_issue_requests_recurring_cycle() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    update public.recurring_billing_cycles c
       set accounting_document_id = new.document_id, status = 'documented', documented_at = now()
     where c.organization_id = new.organization_id and c.id::text = new.source ->> 'id'
       and c.status = 'due' and c.accounting_document_id is null
       and exists (select 1 from public.accounting_documents d
                    where d.organization_id = new.organization_id and d.id = new.document_id and d.status = 'active');
  exception when others then
    raise warning 'invoice_issue: cycle % not linked to its document (SQLSTATE %)', new.source ->> 'id', sqlstate;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return null;
end;
$$;
revoke all on function app.invoice_issue_requests_recurring_cycle() from public, anon, authenticated, service_role;

create or replace trigger invoice_issue_requests_zz_recurring_cycle after update of document_id on app.invoice_issue_requests
  for each row
  when (old.document_id is null and new.document_id is not null and new.source ->> 'kind' = 'recurring_cycle')
  execute function app.invoice_issue_requests_recurring_cycle();
