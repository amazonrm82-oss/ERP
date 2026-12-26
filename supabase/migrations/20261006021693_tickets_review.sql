-- =============================================================================
-- Support tickets: review fixes (TKT-01, TKT-03, TKT-06; review of lane/w5-g)
-- =============================================================================
-- * HIGH, privacy erasure: server-only tickets.former_contact_id / former_company_id / customer_deleted_at, filled by
--   BEFORE DELETE triggers on contacts and companies (contacts_tickets_detach / companies_tickets_detach, the
--   contacts_quotes_detach pattern, skipped while the business itself is deleted). app.tickets_erase (definer, no grants):
--   for the tickets whose current or former contact (company) is the erased record, subject = 'פנייה (פרטי הלקוח נמחקו)',
--   description null, their audit entries (and those of deleted tickets whose entries name the record) {"erased": true},
--   and the bodies of their notices (entity_type 'ticket') emptied, so only the title stays. app.audit_erase_core is
--   021686's body (the latest) plus one call (marked). app.tickets_check is 021688's body plus the detach columns' rule.
-- * MEDIUM: RESTRICTIVE policies tickets_customer_limit_select / _update / _delete: a ticket with a contact or a company
--   is seen only by someone who reads them (their RLS, custom roles included), or by its owner, or owners/admins.
-- * LOW 1: public.transfer_records (021525's body) moves tickets too and answers 'tickets'; the summary notice names them
--   (' פניות שירות: N.'), and app.tickets_notify_owner (021688's body) is quiet during the handover.
-- * LOW 2: app.tickets_due (021690's body): a resolved or closed ticket opened again gets a new resolution due time from
--   the reopening, and its resolution escalation mark is cleared. A later priority change counts from the opening again.
-- * LOW 3: app.ticket_escalation_failures (one row per ticket: UTC day and failures; RLS on, no grants, cascades with the
--   ticket); app.escalate_tickets (021690's body) counts a failure and skips a ticket that failed 3 times that day.
-- * LOW 5: the catalog's tickets row names module 'tickets' (app.scheduled_report_catalog, 021692's body) and
--   app.scheduled_report_available (021289's body) refuses it while org_modules.tickets_enabled is off.
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

alter table public.tickets add column if not exists former_contact_id uuid;
alter table public.tickets add column if not exists former_company_id uuid;
alter table public.tickets add column if not exists customer_deleted_at timestamptz;
create index if not exists tickets_former_contact_idx on public.tickets (organization_id, former_contact_id) where former_contact_id is not null;
create index if not exists tickets_former_company_idx on public.tickets (organization_id, former_company_id) where former_company_id is not null;
comment on column public.tickets.former_contact_id is 'server only: the contact this ticket named when the contact was purged';
comment on column public.tickets.former_company_id is 'server only: the company this ticket named when the company was purged';
comment on column public.tickets.customer_deleted_at is 'server only: when the ticket was left with no contact and no company by a purge';

create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
begin
  if tg_op = 'INSERT' then
    -- an outsider gets RLS's plain refusal next and learns nothing about the plan or the numbers
    if auth.uid() is not null and not app.is_member(new.organization_id) then
      new.number := 0;
      return new;
    end if;
    if not app.org_has_feature(new.organization_id, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tickets:' || new.organization_id::text, 0));
    select coalesce(max(t.number), 0) + 1 into new.number from public.tickets t where t.organization_id = new.organization_id;
    new.opened_via := 'manual';
    new.first_response_at := null;
    new.resolved_at := null;
    new.closed_at := null;
    -- TKT-01 review (021693): the detach columns are the server's
    new.former_contact_id := null;
    new.former_company_id := null;
    new.customer_deleted_at := null;
  else
    new.number := old.number;
    new.opened_via := old.opened_via;
    new.created_at := old.created_at;
    -- TKT-01 review (021693): only the purge's detach (app.tickets_detach_customer, which marks the transaction and runs
    -- inside a trigger) changes them
    if not (pg_trigger_depth() > 1 and current_setting('app.ticket_detach', true) = 'on') then
      new.former_contact_id := old.former_contact_id;
      new.former_company_id := old.former_company_id;
      new.customer_deleted_at := old.customer_deleted_at;
    end if;
  end if;

  -- the owner: an active member who is not a viewer
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    select m.role, m.status::text into v_role, v_status
      from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.owner_id;
    if v_role is null or v_role = 'viewer' or v_status <> 'active' then
      raise exception 'this person cannot own a ticket' using errcode = 'P0001', hint = 'ticket:owner';
    end if;
  end if;

  -- a person picks only an active category (a hidden one stays on the tickets that have it)
  if new.category_id is not null and auth.uid() is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    select c.is_active into v_active from public.ticket_categories c
     where c.organization_id = new.organization_id and c.id = new.category_id;
    if not coalesce(v_active, false) then
      raise exception 'this category is not on the list' using errcode = 'P0001', hint = 'ticket:category';
    end if;
  end if;

  -- first response: the first time the ticket leaves 'new' (never cleared)
  if new.status <> 'new' and (tg_op = 'INSERT' or old.first_response_at is null) then
    new.first_response_at := now();
  elsif tg_op = 'UPDATE' then
    new.first_response_at := old.first_response_at;
  end if;
  -- resolved: set when the ticket enters resolved or closed, cleared when it is opened again
  if new.status in ('resolved', 'closed') then
    if tg_op = 'INSERT' or old.status not in ('resolved', 'closed') then
      new.resolved_at := now();
    else
      new.resolved_at := old.resolved_at;
    end if;
  else
    new.resolved_at := null;
  end if;
  if new.status = 'closed' then
    if tg_op = 'INSERT' or old.status <> 'closed' then
      new.closed_at := now();
    else
      new.closed_at := old.closed_at;
    end if;
  else
    new.closed_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_check() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Purge: a ticket keeps the id of the customer it named, so the customer's erasure finds it
-- ----------------------------------------------------------------------------
create or replace function app.tickets_detach_customer() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- the whole business is being deleted: its tickets go with it
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  perform set_config('app.ticket_detach', 'on', true);
  if tg_table_name = 'contacts' then
    update public.tickets t
       set contact_id = null,
           former_contact_id = old.id,
           customer_deleted_at = case when t.company_id is null then now() else t.customer_deleted_at end
     where t.organization_id = old.organization_id and t.contact_id = old.id;
  else
    update public.tickets t
       set company_id = null,
           former_company_id = old.id,
           customer_deleted_at = case when t.contact_id is null then now() else t.customer_deleted_at end
     where t.organization_id = old.organization_id and t.company_id = old.id;
  end if;
  perform set_config('app.ticket_detach', '', true);
  return old;
end;
$$;
revoke all on function app.tickets_detach_customer() from public, anon, authenticated, service_role;

create or replace trigger contacts_tickets_detach before delete on public.contacts
  for each row execute function app.tickets_detach_customer();
create or replace trigger companies_tickets_detach before delete on public.companies
  for each row execute function app.tickets_detach_customer();

-- ----------------------------------------------------------------------------
-- Erasure
-- ----------------------------------------------------------------------------
create or replace function app.tickets_erase(p_org uuid, p_type text, p_id uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case p_type when 'contacts' then 'contact_id' when 'companies' then 'company_id' end;
  v_ids uuid[];
  v_count integer := 0;
  v_more integer;
begin
  if v_col is null then
    return 0;
  end if;
  -- the live tickets that named the record, and every ticket (deleted ones too) whose entries name it
  select coalesce(array_agg(distinct x.id), '{}') into v_ids
    from (
      select t.id from public.tickets t
       where t.organization_id = p_org
         and (case p_type when 'contacts' then t.contact_id = p_id or t.former_contact_id = p_id
                          else t.company_id = p_id or t.former_company_id = p_id end)
      union
      select a.entity_id from public.audit_log a
       where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id is not null
         and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text
              or a.changes -> v_col ->> 'new' = p_id::text)
    ) x;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  update public.tickets t
     set subject = 'פנייה (פרטי הלקוח נמחקו)', description = null
   where t.organization_id = p_org and t.id = any (v_ids)
     and (t.subject <> 'פנייה (פרטי הלקוח נמחקו)' or t.description is not null);
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  -- after the update above, so its own entry is erased too
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id = any (v_ids)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  update public.notifications n set body = null
   where n.organization_id = p_org and n.entity_type = 'ticket' and n.entity_id = any (v_ids) and n.body is not null;
  get diagnostics v_more = row_count;
  return v_count + v_more;
end;
$$;
revoke all on function app.tickets_erase(uuid, text, uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.audit_erase_core(p_org uuid, p_type text, p_id uuid, p_actor uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'leads' then 'lead_id' when 'contacts' then 'contact_id'
                            when 'companies' then 'company_id' when 'deals' then 'deal_id' end;
  v_exists boolean;
  v_row jsonb;
  v_child record;
  v_children text[] := '{}';
  v_count integer;
  v_more integer;
  -- RVW-45: the deals that were the contact's when it was purged
  v_deals uuid[] := '{}';
  v_payments uuid[] := '{}';
  -- CNS-06 answer 4: blocklist notes emptied
  v_notes integer := 0;
  -- SGN-02 (234) ב: the documents of other records that name the person
  v_named integer := 0;
begin
  if v_col is null then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', p_type)
    into v_exists using p_org, p_id;
  if v_exists then
    raise exception 'delete the record permanently first' using errcode = 'P0001', hint = 'erase:exists';
  end if;

  -- the deleted row, for the form submissions below (before it is erased)
  select a.changes into v_row from public.audit_log a
   where a.organization_id = p_org and a.entity_type = p_type and a.entity_id = p_id and a.action = 'delete'
   order by a.id desc limit 1;

  -- CNS-06 answer 4: the notes of blocklist entries of the person's addresses are emptied, while the record's audit
  -- entries still hold its addresses (they are erased below)
  if p_type in ('leads', 'contacts') then
    v_notes := app.consent_blocklist_erase_notes(p_org, p_type, p_id, v_row);
  end if;

  -- tasks, files, notes and deal lines (DLI-01) that were linked to it and no longer exist: by the
  -- ids in their entries, and for notes by every record they were ever linked to
  for v_child in
    select distinct a.entity_type, a.entity_id from public.audit_log a
     where a.organization_id = p_org and a.entity_type in ('tasks', 'files', 'activities', 'deal_lines', 'quotes', 'orders', 'accounting_documents', 'payments', 'customer_holds', 'punch_cards', 'recurring_billings', 'customer_prices', 'projects' /* PRJ-01 review M5 */) and a.entity_id is not null
       and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text or a.changes -> v_col ->> 'new' = p_id::text)
    union
    select 'activities', l.activity_id from app.activity_audit_links l
     where l.organization_id = p_org and l.record_id = p_id
  loop
    execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', v_child.entity_type)
      into v_exists using p_org, v_child.entity_id;
    if not v_exists then
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end if;
  end loop;

  -- QUO-01: the lines of those quotes (their entries carry quote_id, not the record's id); GAP-09: and their payment schedule
  for v_child in
    select distinct a.entity_type, a.entity_id from public.audit_log a
     where a.organization_id = p_org and a.entity_type in ('quote_lines', 'quote_payment_steps') and a.entity_id is not null
       and coalesce(a.changes ->> 'quote_id', a.changes -> 'quote_id' ->> 'old') = any (
             select substr(c, length('quotes:') + 1) from unnest(v_children) c where c like 'quotes:%')
  loop
    execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', v_child.entity_type)
      into v_exists using p_org, v_child.entity_id;
    if not v_exists then
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end if;
  end loop;

  -- SUB-01: the lines of those recurring billings (their entries carry billing_id, not the record's id); RVW-214: and their
  -- automatic charge method (SUB-07: the saved card's last 4 digits and expiry) and charges (SUB-06), whose entries carry
  -- billing_id the same way (every row's insert entry holds it, and its other entries share the row's entity_id)
  for v_child in
    select distinct a.entity_type, a.entity_id from public.audit_log a
     where a.organization_id = p_org
       and a.entity_type in ('recurring_billing_lines', 'recurring_charge_methods', 'recurring_charges') and a.entity_id is not null
       and coalesce(a.changes ->> 'billing_id', a.changes -> 'billing_id' ->> 'old') = any (
             select substr(c, length('recurring_billings:') + 1) from unnest(v_children) c where c like 'recurring_billings:%')
  loop
    execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', v_child.entity_type)
      into v_exists using p_org, v_child.entity_id;
    if not v_exists then
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end if;
  end loop;

  -- QUO-07: a sent quote that was detached from the record keeps its number, date and amounts; its
  -- personal details are emptied, and its own entries are erased below with the rest. A draft that
  -- only named the record (a deal's quote naming a purged contact) is the deal's and is left alone.
  if p_type in ('contacts', 'deals') then
    for v_child in
      update public.quotes q
         set customer_name = null, customer_contact_name = null, notes = null, title = 'הצעת מחיר',
             -- QUO-11: the reason staff wrote when cancelling an accepted quote may name the customer
             cancel_reason = null
       where q.organization_id = p_org and q.status <> 'draft'
         and ((p_type = 'contacts' and q.former_contact_id = p_id) or (p_type = 'deals' and q.former_deal_id = p_id))
      returning 'quotes'::text as entity_type, q.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- owner, 18 October 2026 (QUO-07): the free text of those quotes' lines goes too: quantity, price and amounts stay;
    -- a free line and a group heading get a neutral name; every description is emptied. Owner, 19 October 2026: a
    -- product line's name that was edited by hand goes too. "Edited by hand" in the data = the stored name differs
    -- (trimmed) from the product's current catalog name; such a line takes the catalog name (not personal), and a
    -- product that is gone leaves the neutral name. A product line still named as in the catalog keeps it. Payment
    -- steps, milestones and terms stay (owner). These lines' entries (the old text included) are erased below.
    for v_child in
      update public.quote_lines l
         set description = null,
             name = case
                      when l.kind = 'group' then 'קבוצה'
                      when l.product_id is null then 'שורה'
                      else coalesce((select p.name from public.products p
                                      where p.organization_id = l.organization_id and p.id = l.product_id), 'שורה')
                    end
       where l.organization_id = p_org
         and l.quote_id = any (select substr(c, length('quotes:') + 1)::uuid from unnest(v_children) c where c like 'quotes:%')
         and exists (select 1 from public.quotes q where q.organization_id = p_org and q.id = l.quote_id and q.status <> 'draft')
      returning 'quote_lines'::text as entity_type, l.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- QUO-11: the cancel entry of those quotes on the timeline loses its " · סיבה: …" part (the rest is number and author);
    -- the entries' audit history (the old body included) is erased below with the rest
    for v_child in
      update public.activities ac
         set body = regexp_replace(ac.body, ' · סיבה: .*$', '')
       where ac.organization_id = p_org and ac.metadata ->> 'kind' = 'quote_cancelled'
         and ac.metadata ->> 'quote_id' = any (select substr(c, length('quotes:') + 1) from unnest(v_children) c where c like 'quotes:%')
         and ac.body like '% · סיבה: %'
      returning 'activities'::text as entity_type, ac.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- QUO-08 (owner, 1 November 2026): the customer's questions on those quotes keep only that a question was asked; the
    -- entries' audit history (the text included) is erased below with the rest
    for v_child in
      update public.activities ac
         set body = 'שאלה מהלקוח על הצעת מחיר' || coalesce(' ' || (ac.metadata ->> 'number'), '') || ' (הטקסט נמחק)'
       where ac.organization_id = p_org and ac.type = 'system' and ac.metadata ->> 'kind' = 'quote_question'
         and ac.metadata ->> 'quote_id' = any (select substr(c, length('quotes:') + 1) from unnest(v_children) c where c like 'quotes:%')
      returning 'activities'::text as entity_type, ac.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- QUO-09 (owner, 18 October 2026): the customer's decision on those quotes keeps what, when and the fingerprint of the
    -- version; the signer's name, ID, signature, IP, browser and reason go (the table is not audited)
    update public.quote_decisions d
       set signer_name = null, signer_id_number = null, signature_image = null, ip = null, user_agent = null,
           decline_reason = null, erased_at = coalesce(d.erased_at, now())
     where d.organization_id = p_org
       and d.quote_id = any (select substr(c, length('quotes:') + 1)::uuid from unnest(v_children) c where c like 'quotes:%');
    -- RVW-42: the notices about those quotes: the title (it may name the customer) becomes "הצעת מחיר" after the notice's own
    -- words, the cancel reason leaves the body, and a "viewed" notice's body (the quote's title) is emptied
    update public.notifications n
       set title = case when n.type = 'quote' and n.title like '%: %'
                        then left(n.title, strpos(n.title, ': ') + 1) || 'הצעת מחיר' else n.title end,
           body = case when n.type = 'quote_viewed' then null
                       -- QUO-08: a question's text leaves the body like a decline reason
                       else nullif(regexp_replace(n.body, '( · )?(סיבה|שאלה): .*$', ''), '') end
     where n.organization_id = p_org and n.entity_type = 'quote'
       and n.entity_id = any (select substr(c, length('quotes:') + 1)::uuid from unnest(v_children) c where c like 'quotes:%')
       and (n.type = 'quote_viewed' or (n.type = 'quote' and (n.title like '%: %' or n.body like '%סיבה: %' or n.body like '%שאלה: %')));
    -- QUO-06 (review H1, lead's choice until the owner answers): the stored PDF of those quotes holds the customer's name,
    -- details, notes and line texts, so it goes; its object follows through the orphan cleanup (app.orphan_files)
    perform app.quote_pdf_drop(p_org, array(select substr(c, length('quotes:') + 1)::uuid from unnest(v_children) c where c like 'quotes:%'));
  end if;

  -- ORD-01: an order that was detached from the record keeps its number, date, lines' amounts and totals; the customer's
  -- name, the shipping address and the notes go, and its lines' free text goes as for quotes (a product line takes the
  -- catalog name, a free line and a heading a neutral one, every description is emptied). A draft only loses the
  -- shipping address and the name it may have copied from the record. Its entries are erased below with the rest.
  if p_type in ('contacts', 'companies', 'deals') then
    perform set_config('app.order_server', 'on', true);
    for v_child in
      update public.orders o
         set customer_name = case when o.status <> 'draft' then null else o.customer_name end,
             shipping_address = null,
             notes = case when o.status <> 'draft' then null else o.notes end
       where o.organization_id = p_org
         and ((p_type = 'contacts' and o.former_contact_id = p_id) or (p_type = 'deals' and o.former_deal_id = p_id)
              or (p_type = 'companies' and o.former_company_id = p_id))
      returning 'orders'::text as entity_type, o.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- ORD-05: the customer's answer on those orders keeps what, when and the fingerprint of what was shown; the signer's
    -- name, ID, signature, IP, browser and reason go (the table is not audited), as for quotes (QUO-09)
    update public.order_decisions d
       set signer_name = null, signer_id_number = null, signature_image = null, ip = null, user_agent = null,
           decline_reason = null, erased_at = coalesce(d.erased_at, now())
     where d.organization_id = p_org
       and d.order_id = any (select substr(c, length('orders:') + 1)::uuid from unnest(v_children) c where c like 'orders:%');
    -- ORD-05b: the customer's decline reason goes from the timeline entry (its audit history is erased below) and from the notices
    for v_child in
      update public.activities ac
         set body = regexp_replace(ac.body, ' · סיבה: .*$', '')
       where ac.organization_id = p_org and ac.metadata ->> 'kind' = 'order_answer_rejected'
         and ac.metadata ->> 'order_id' = any (select substr(c, length('orders:') + 1) from unnest(v_children) c where c like 'orders:%')
         and ac.body like '% · סיבה: %'
      returning 'activities'::text as entity_type, ac.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    update public.notifications n
       set body = nullif(regexp_replace(n.body, '( · )?סיבה: .*$', ''), '')
     where n.organization_id = p_org and n.entity_type = 'order'
       and n.entity_id = any (select substr(c, length('orders:') + 1)::uuid from unnest(v_children) c where c like 'orders:%')
       and n.body like '%סיבה: %';
    for v_child in
      update public.order_lines l
         set description = null,
             name = case
                      when l.kind = 'group' then 'קבוצה'
                      when l.product_id is null then 'שורה'
                      else coalesce((select p.name from public.products p
                                      where p.organization_id = l.organization_id and p.id = l.product_id), 'שורה')
                    end
       where l.organization_id = p_org
         and l.order_id = any (select substr(c, length('orders:') + 1)::uuid from unnest(v_children) c where c like 'orders:%')
         and exists (select 1 from public.orders o where o.organization_id = p_org and o.id = l.order_id and o.status <> 'draft')
      returning 'order_lines'::text as entity_type, l.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    -- ORD-05 PDF: the stored PDF of those orders holds the customer's name, details, notes and line texts, so it goes (as a
    -- quote's, QUO-06 answer (2) א); its object follows through the orphan cleanup (app.orphan_files)
    perform app.order_pdf_drop(p_org, array(select substr(c, length('orders:') + 1)::uuid from unnest(v_children) c where c like 'orders:%'));
    perform set_config('app.order_server', '', true);
  end if;
  -- DOC-01: a document that was ever on the record (by its entries, within the business) keeps its type, number, date, amount
  -- and state; a cancel reason (staff may have named the customer) becomes a neutral text; its entries are erased below
  -- RVW-45: a contact's deals at its purge, by the FK set-null entry on each deal (contact_id {old: <contact>, new: null})
  if p_type = 'contacts' then
    select coalesce(array_agg(distinct a.entity_id), '{}') into v_deals
      from public.audit_log a
     where a.organization_id = p_org and a.entity_type = 'deals' and a.action = 'update' and a.entity_id is not null
       and a.changes -> 'contact_id' ->> 'old' = p_id::text and a.changes -> 'contact_id' ->> 'new' is null;
  end if;
  -- GAP-12: and a company's opening balances (the only document a company carries)
  if p_type in ('contacts', 'deals', 'companies') then
    for v_child in
      select 'accounting_documents'::text as entity_type, d.id as entity_id
        from public.accounting_documents d
       where d.organization_id = p_org
         and d.id in (select a.entity_id from public.audit_log a
                       where a.organization_id = p_org and a.entity_type = 'accounting_documents' and a.entity_id is not null
                         and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text
                              or a.changes -> v_col ->> 'new' = p_id::text))
       union
       -- RVW-45: recorded on such a deal without a contact
       select 'accounting_documents'::text, d.id
         from public.accounting_documents d
        where d.organization_id = p_org and d.contact_id is null and d.deal_id = any (v_deals)
          -- recorded while the deal was still the contact's: not after an unlink of the contact from that deal
          and exists (select 1 from public.audit_log u
                        where u.organization_id = p_org and u.entity_type = 'deals' and u.entity_id = d.deal_id
                          and u.action = 'update' and u.changes -> 'contact_id' ->> 'old' = p_id::text
                          and u.changes -> 'contact_id' ->> 'new' is null and u.created_at >= d.created_at)
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    perform set_config('app.document_server', 'erase', true);
    update public.accounting_documents d
       set cancel_reason = 'הסיבה נמחקה (מחיקת פרטיות)'
     where d.organization_id = p_org and d.status = 'cancelled'
       and d.cancel_reason is distinct from 'הסיבה נמחקה (מחיקת פרטיות)'
       and ('accounting_documents:' || d.id) = any (v_children);
    -- DOC-02: the lines of those documents keep their numbers; a line's text (staff may have typed the customer's name)
    -- becomes the neutral text, and every entry of the lines (their insert and this update) is erased below with the rest
    for v_child in
      select 'accounting_document_lines'::text as entity_type, l.id as entity_id from public.accounting_document_lines l
       where l.organization_id = p_org
         and l.document_id = any (array(select substr(c, 22)::uuid from unnest(v_children) c where c like 'accounting_documents:%'))
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    update public.accounting_document_lines l set description = 'הפריט נמחק (מחיקת פרטיות)'
     where l.organization_id = p_org and l.description is distinct from 'הפריט נמחק (מחיקת פרטיות)'
       and l.document_id = any (array(select substr(c, 22)::uuid from unnest(v_children) c where c like 'accounting_documents:%'));
    perform set_config('app.document_server', '', true);
    -- COL-03: the payment promises of those documents keep their date; the collection note (staff may have named the customer)
    -- is emptied, and every entry of them (a removed one's too, by its delete entry) is erased below with the rest
    for v_child in
      select 'payment_promises'::text as entity_type, pp.id as entity_id from public.payment_promises pp
       where pp.organization_id = p_org and ('accounting_documents:' || pp.document_id) = any (v_children)
      union
      select 'payment_promises', a.entity_id from public.audit_log a
       where a.organization_id = p_org and a.entity_type = 'payment_promises' and a.entity_id is not null
         and ('accounting_documents:' || coalesce(a.changes ->> 'document_id', a.changes -> 'document_id' ->> 'old')) = any (v_children)
      union
      -- a customer promise of the erased contact or company (gone with it by cascade at the purge): its entries
      select 'payment_promises', a.entity_id from public.audit_log a
       where p_type in ('contacts', 'companies')
         and a.organization_id = p_org and a.entity_type = 'payment_promises' and a.entity_id is not null
         and coalesce(a.changes ->> v_col, a.changes -> v_col ->> 'old') = p_id::text
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    update public.payment_promises pp set note = null
     where pp.organization_id = p_org and pp.note is not null and ('accounting_documents:' || pp.document_id) = any (v_children);
  end if;
  -- PAY-01: a payment that was ever on the record (by its entries, within the business) keeps its amount, date, method and
  -- status; its reference and note go, a cancel reason becomes the neutral text, and its entries are erased below.
  if p_type in ('contacts', 'deals') then
    perform set_config('app.payment_server', 'erase', true);
    select coalesce(array_agg(pm.id), '{}') into v_payments
      from public.payments pm
     where pm.organization_id = p_org
       and pm.id in (select a.entity_id from public.audit_log a
                        where a.organization_id = p_org and a.entity_type = 'payments' and a.entity_id is not null
                          and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text
                               or a.changes -> v_col ->> 'new' = p_id::text)
                         union
                         -- RVW-45: recorded on such a deal without a contact
                         select p2.id from public.payments p2
                          where p2.organization_id = p_org and p2.contact_id is null and p2.deal_id = any (v_deals)
                            -- recorded while the deal was still the contact's (as for documents above)
                            and exists (select 1 from public.audit_log u
                                         where u.organization_id = p_org and u.entity_type = 'deals' and u.entity_id = p2.deal_id
                                           and u.action = 'update' and u.changes -> 'contact_id' ->> 'old' = p_id::text
                                           and u.changes -> 'contact_id' ->> 'new' is null and u.created_at >= p2.created_at));
    -- PAY-04: the cheque's due-date reminders lose its number (matched by the stored text, before the number is emptied)
    update public.notifications n
       set body = 'צ''ק · ' || app.payment_amount_text(pm.amount_agorot)
      from public.payments pm
     where pm.organization_id = p_org and pm.id = any (v_payments) and pm.cheque_number is not null
       and n.organization_id = p_org and n.type = 'payment' and n.title = 'צ''ק לפירעון היום'
       and ((n.entity_type = 'deal' and n.entity_id = pm.deal_id) or (n.entity_type = 'contact' and n.entity_id = pm.contact_id))
       and n.body = 'צ''ק ' || pm.cheque_number || ' · ' || app.payment_amount_text(pm.amount_agorot);
    for v_child in
      update public.payments pm
         set reference = null, note = null,
             -- PAY-04: the cheque's number, a foreign bank's name and the unbounce reason go too
             cheque_number = null, cheque_bank_name = null, cheque_unbounce_reason = null,
             cancel_reason = case when pm.status = 'cancelled' then 'הסיבה נמחקה (מחיקת פרטיות)' end
       where pm.organization_id = p_org and pm.id = any (v_payments)
      returning 'payments'::text as entity_type, pm.id as entity_id
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    perform set_config('app.payment_server', '', true);
  end if;
  -- DOC-04: the cancel reason goes from the timeline entries of those documents and payments (their audit history is erased
  -- below with the rest)
  for v_child in
    update public.activities ac
       set body = regexp_replace(ac.body, ' · סיבה: .*$', '')
     where ac.organization_id = p_org and ac.type = 'system'
       and ((ac.metadata ->> 'kind' = 'document_cancelled'
             and ('accounting_documents:' || (ac.metadata ->> 'document_id')) = any (v_children))
            or (ac.metadata ->> 'kind' = 'payment_cancelled'
             and ('payments:' || (ac.metadata ->> 'payment_id')) = any (v_children)))
       and ac.body like '% · סיבה: %'
    returning 'activities'::text as entity_type, ac.id as entity_id
  loop
    v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
  end loop;
  -- the lines of those orders (kept or gone) that are gone themselves: their entries carry order_id; ORD-04: and their
  -- payment steps, as for quotes (the steps of a kept order stay, like a quote's)
  for v_child in
    select distinct a.entity_type, a.entity_id from public.audit_log a
     where a.organization_id = p_org and a.entity_type in ('order_lines', 'order_payment_steps') and a.entity_id is not null
       and coalesce(a.changes ->> 'order_id', a.changes -> 'order_id' ->> 'old') = any (
             select substr(c, length('orders:') + 1) from unnest(v_children) c where c like 'orders:%')
  loop
    execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', v_child.entity_type)
      into v_exists using p_org, v_child.entity_id;
    if not v_exists then
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end if;
  end loop;

  -- the files of those documents and payments, kept or gone: a file's name may carry the customer's name. The file and its
  -- object stay with the document or payment (a business record); every entry of it is erased. A kept file is found by its
  -- row; a removed one by its delete entry, which holds the row (an insert's entry holds no values)
  for v_child in
    select f.id as entity_id from public.files f
     where f.organization_id = p_org
       and (f.accounting_document_id::text = any (
              select substr(c, length('accounting_documents:') + 1) from unnest(v_children) c where c like 'accounting_documents:%')
            or f.payment_id::text = any (
              select substr(c, length('payments:') + 1) from unnest(v_children) c where c like 'payments:%'))
    union
    select a.entity_id from public.audit_log a
     where a.organization_id = p_org and a.entity_type = 'files' and a.entity_id is not null
       and (coalesce(a.changes ->> 'accounting_document_id', a.changes -> 'accounting_document_id' ->> 'old') = any (
              select substr(c, length('accounting_documents:') + 1) from unnest(v_children) c where c like 'accounting_documents:%')
            or coalesce(a.changes ->> 'payment_id', a.changes -> 'payment_id' ->> 'old') = any (
              select substr(c, length('payments:') + 1) from unnest(v_children) c where c like 'payments:%'))
  loop
    v_children := v_children || ('files:' || v_child.entity_id);
  end loop;
  -- their names too (review of 020640, low 2): a name such as "חשבונית מיכל לוי.pdf" becomes "מסמך <number>.pdf" or
  -- "תשלום <date>.pdf". The file and its object stay (a tax document); the extension is kept, the name was never a fact
  update public.files f
     set name = case when f.accounting_document_id is not null
                     then 'מסמך ' || coalesce((select d.number from public.accounting_documents d
                                                where d.organization_id = f.organization_id and d.id = f.accounting_document_id), '')
                     else 'תשלום ' || coalesce((select to_char(pm.paid_on, 'YYYY-MM-DD') from public.payments pm
                                                 where pm.organization_id = f.organization_id and pm.id = f.payment_id), '')
                end || coalesce(lower(substring(f.name from '(\.[A-Za-z0-9]{1,8})$')), '')
   where f.organization_id = p_org
     and ('files:' || f.id) = any (v_children)
     and (f.accounting_document_id is not null or f.payment_id is not null);

  -- PKG-01 (owner (87) ב): a card transferred or merged away from the person keeps its numbers; its free text and the
  -- entries that name the person go (app.punch_cards_erase; PKG-02 adds the entries of the cards' used entries)
  if p_type = 'contacts' then
    v_children := v_children || app.punch_cards_erase(p_org, p_id, v_children);
  end if;

  -- SGN-02 (234) ב: the documents of OTHER records that name the person keep everything but the person's values, read from
  -- the record's audit entries, so before they are erased
  if p_type in ('leads', 'contacts') then
    v_named := app.signature_documents_erase_named(p_org, p_type, p_id, v_row, v_deals);
  end if;

  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org
     and ((a.entity_type = p_type and a.entity_id = p_id) or (a.entity_type || ':' || a.entity_id) = any (v_children))
     and a.action <> 'erase'
     and a.changes is distinct from '{"erased": true}'::jsonb;
  get diagnostics v_count = row_count;

  -- the copy kept by a merge, on the record it was merged into
  update public.activities ac
     set metadata = ac.metadata - 'merged', body = 'מוזג עם רשומה כפולה (הפרטים נמחקו)'
   where ac.organization_id = p_org and ac.metadata ->> 'merged_id' = p_id::text and ac.metadata ? 'merged';
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;

  v_count := v_count + app.erase_submissions(p_org, v_row);

  -- CNS-02: its consent history keeps only the hash, the state and the time
  if p_type in ('leads', 'contacts') then
    update public.consents c set method = null, wording = null, recorded_by = null, lift_note = null
     where c.organization_id = p_org
       and c.subject_type = case p_type when 'leads' then 'lead' else 'contact' end
       and c.subject_id = p_id
       and (c.method is not null or c.wording is not null or c.recorded_by is not null or c.lift_note is not null);
    get diagnostics v_more = row_count;
    v_count := v_count + v_more;
    -- an entry still waiting for its hash (written without the key): with the key there,
    -- it gets its hash first, so the opt-out keeps working; then the stored address is
    -- blanked. Without the key it stays unmatchable and keeps app.consent_suppressed() at
    -- "cannot check" for its channel (fail closed).
    if app.consent_key_present() then
      update public.consents c set address_hash = app.consent_pending_hash(c.id)
       where c.organization_id = p_org
         and c.subject_type = case p_type when 'leads' then 'lead' else 'contact' end
         and c.subject_id = p_id and c.address_hash is null and c.hash_version = 1
         and app.consent_pending_hash(c.id) is not null;
    end if;
    update app.consent_pending_address p set value = null
      from public.consents c
     where c.id = p.consent_id and c.organization_id = p_org
       and c.subject_type = case p_type when 'leads' then 'lead' else 'contact' end
       and c.subject_id = p_id and p.value is not null;
  end if;

  -- TKT-01 review (021693): the tickets of an erased contact or company (current or former) lose their text, and their
  -- entries and notices are emptied (app.tickets_erase). The only change to 021686's body.
  v_count := v_count + app.tickets_erase(p_org, p_type, p_id);

  -- SGN-02: the person's own detached documents for signature ((234) ב), and a deal's or a company's own detached documents
  -- (review 2), emptied
  v_count := v_count + app.signature_documents_erase(p_org, p_type, p_id, v_deals);

  v_count := v_count + v_notes;
  v_count := v_count + v_named;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, p_actor, 'erase', p_type, p_id, jsonb_build_object('entries', v_count));
  return v_count;
end;
$function$;

revoke all on function app.audit_erase_core(uuid, text, uuid, uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- A ticket with a customer is seen only by someone who reads that customer
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_customer_limit_select') then
    create policy tickets_customer_limit_select on public.tickets as restrictive for select to authenticated
      using (app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_customer_limit_update') then
    create policy tickets_customer_limit_update on public.tickets as restrictive for update to authenticated
      using (app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_customer_limit_delete') then
    create policy tickets_customer_limit_delete on public.tickets as restrictive for delete to authenticated
      using (app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Handover
-- ----------------------------------------------------------------------------
create or replace function app.tickets_notify_owner() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.owner_id is null or new.owner_id is not distinct from auth.uid() then
    return null;
  end if;
  -- TKT-01 review (021693): a handover (public.transfer_records) sends one summary notice instead
  if coalesce(current_setting('app.bulk_transfer', true), '') = 'on' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id then
    return null;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  values (new.organization_id, new.owner_id, 'ticket', 'הועברה אליך פנייה',
          left('#' || new.number || ' · ' || new.subject, 500), 'ticket', new.id);
  return null;
end;
$$;
revoke all on function app.tickets_notify_owner() from public, anon, authenticated, service_role;

create or replace function public.transfer_records(p_org uuid, p_from uuid, p_to uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_leads int; v_contacts int; v_companies int; v_deals int; v_tasks int; v_meetings int;
  v_quotes int; v_orders int; v_conversations int;
  -- TKT-01 review (021693): the tickets the person owns
  v_tickets int;
  v_from_name text;
begin
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_from = p_to then
    raise exception 'the same person' using errcode = '22023';
  end if;
  if not exists (select 1 from public.memberships m where m.organization_id = p_org and m.user_id = p_from) then
    raise exception 'not a member' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_to and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the new owner must be an active user who can edit' using errcode = 'P0001', hint = 'transfer:target';
  end if;

  perform set_config('app.bulk_transfer', 'on', true);
  perform set_config('app.automation_running', 'on', true);

  update public.leads set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_leads = row_count;
  update public.contacts set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_contacts = row_count;
  update public.companies set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_companies = row_count;
  update public.deals set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_deals = row_count;
  update public.tasks set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_tasks = row_count;
  -- meetings have no recycle bin: every meeting they organize moves
  update public.meetings set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_meetings = row_count;

  -- quotes and orders keep their owner for every other writer (app.quotes_check, app.orders_check);
  -- app.document_owner_transfer moves it while these settings name this handover
  perform set_config('app.owner_transfer_org', p_org::text, true);
  perform set_config('app.owner_transfer_from', p_from::text, true);
  perform set_config('app.owner_transfer_to', p_to::text, true);
  update public.quotes set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_quotes = row_count;
  update public.orders set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_orders = row_count;
  perform set_config('app.owner_transfer_org', '', true);
  perform set_config('app.owner_transfer_from', '', true);
  perform set_config('app.owner_transfer_to', '', true);

  -- RVW-204: the inbox's assignee moves too, only to a conversation the new owner may take (the records above moved first)
  update public.conversation_states s set assigned_to = p_to
   where s.organization_id = p_org and s.assigned_to = p_from
     and app.conversation_assignee_ok(p_org, s.lead_id, s.contact_id, p_to);
  get diagnostics v_conversations = row_count;

  -- TKT-01 review (021693): open and closed tickets the person owns move too (the new owner is an active non-viewer,
  -- judged above; app.tickets_notify_owner stays quiet while app.bulk_transfer is on)
  update public.tickets set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_tickets = row_count;

  perform set_config('app.bulk_transfer', 'off', true);
  perform set_config('app.automation_running', 'off', true);

  select coalesce(nullif(p.full_name, ''), p.email) into v_from_name from public.profiles p where p.id = p_from;
  -- RVW-204: the conversations count too, and are named in the body only when there are any (notification-text.ts
  -- reads the optional ending)
  if v_leads + v_contacts + v_companies + v_deals + v_tasks + v_meetings + v_quotes + v_orders + v_conversations + v_tickets > 0
     and p_to is distinct from auth.uid() then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_org, p_to, 'assigned', 'הועברו אליכם רשומות של ' || coalesce(v_from_name, 'משתמש'),
            format('%s לידים, %s אנשי קשר, %s חברות, %s עסקאות, %s משימות, %s פגישות, %s הצעות מחיר ו-%s הזמנות.',
                   v_leads, v_contacts, v_companies, v_deals, v_tasks, v_meetings, v_quotes, v_orders)
            || case when v_conversations > 0 then format(' שיחות בתיבה: %s.', v_conversations) else '' end
            || case when v_tickets > 0 then format(' פניות שירות: %s.', v_tickets) else '' end);
  end if;

  return jsonb_build_object('leads', v_leads, 'contacts', v_contacts, 'companies', v_companies, 'deals', v_deals,
                            'tasks', v_tasks, 'meetings', v_meetings, 'quotes', v_quotes, 'orders', v_orders,
                            'conversations', v_conversations, 'tickets', v_tickets);
end;
$$;
revoke all on function public.transfer_records(uuid, uuid, uuid) from public, anon;
grant execute on function public.transfer_records(uuid, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Due times after a reopening
-- ----------------------------------------------------------------------------
create or replace function app.tickets_due() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_response integer;
  v_resolve integer;
begin
  if tg_op = 'UPDATE' and new.priority is not distinct from old.priority then
    -- the escalation job (no session) sets its own marks; a person's write keeps the server's values
    if auth.uid() is not null then
      new.response_due_at := old.response_due_at;
      new.resolve_due_at := old.resolve_due_at;
      new.response_escalated_at := old.response_escalated_at;
      new.resolve_escalated_at := old.resolve_escalated_at;
    end if;
    -- TKT-01 review (021693): a resolved or closed ticket opened again gets a new resolution time from the moment it was
    -- opened again, and may be escalated for it again (the response target is not reopened)
    if old.status in ('resolved', 'closed') and new.status in ('new', 'open', 'waiting')
       and (auth.uid() is null or app.is_member(new.organization_id)) then
      select t.resolve_minutes into v_resolve
        from public.ticket_targets t where t.organization_id = new.organization_id and t.priority = new.priority;
      new.resolve_due_at := case when v_resolve is null then null else app.response_deadline(new.organization_id, now(), v_resolve) end;
      new.resolve_escalated_at := null;
    end if;
    return new;
  end if;
  -- an outsider is refused by RLS next; nothing to work out for them
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  select t.response_minutes, t.resolve_minutes into v_response, v_resolve
    from public.ticket_targets t where t.organization_id = new.organization_id and t.priority = new.priority;
  new.response_due_at := case when v_response is null then null
                              else app.response_deadline(new.organization_id, new.created_at, v_response) end;
  new.resolve_due_at := case when v_resolve is null then null
                             else app.response_deadline(new.organization_id, new.created_at, v_resolve) end;
  if tg_op = 'INSERT' then
    new.response_escalated_at := null;
    new.resolve_escalated_at := null;
  else
    new.response_escalated_at := case when new.response_due_at is null or new.response_due_at > now() then null
                                      else old.response_escalated_at end;
    new.resolve_escalated_at := case when new.resolve_due_at is null or new.resolve_due_at > now() then null
                                     else old.resolve_escalated_at end;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_due() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Escalation failures
-- ----------------------------------------------------------------------------
create table if not exists app.ticket_escalation_failures (
  organization_id uuid not null,
  ticket_id       uuid primary key,
  day             date not null,
  failures        integer not null default 1 check (failures >= 1),
  constraint ticket_escalation_failures_ticket_fk foreign key (organization_id, ticket_id)
    references public.tickets (organization_id, id) on delete cascade
);
create index if not exists ticket_escalation_failures_ticket_idx on app.ticket_escalation_failures (organization_id, ticket_id);
alter table app.ticket_escalation_failures enable row level security;
revoke all on app.ticket_escalation_failures from public, anon, authenticated, service_role;

create or replace function app.escalate_tickets(p_per_org integer default 50, p_limit integer default 500,
                                                p_budget interval default interval '30 seconds')
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_row record;
  v_ticket record;
  v_owner_name text;
  v_response boolean;
  v_resolve boolean;
  v_done integer := 0;
begin
  -- one run at a time
  if not pg_try_advisory_xact_lock(hashtextextended('crm-ticket-escalations', 0)) then
    return 0;
  end if;
  for v_row in
    with orgs as (
      select o.id
        from public.organizations o
       where app.org_writable(o.id) and app.org_has_feature(o.id, 'tickets')
         and exists (select 1 from public.tickets t where t.organization_id = o.id and t.status in ('new', 'open', 'waiting'))
    ),
    due as (
      select t.id, t.organization_id,
             least(case when t.first_response_at is null and t.response_escalated_at is null then t.response_due_at end,
                   case when t.resolve_escalated_at is null then t.resolve_due_at end) as due_at
        from public.tickets t
        join orgs o on o.id = t.organization_id
       where t.status in ('new', 'open', 'waiting')
         -- TKT-01 review (021693): a ticket that failed 3 times today waits for tomorrow (UTC day)
         and not exists (select 1 from app.ticket_escalation_failures f
                          where f.ticket_id = t.id and f.day = (now() at time zone 'UTC')::date and f.failures >= 3)
         and ((t.first_response_at is null and t.response_escalated_at is null and t.response_due_at <= now())
              or (t.resolve_escalated_at is null and t.resolve_due_at <= now()))
    ),
    ranked as (
      select d.id, d.organization_id, d.due_at,
             row_number() over (partition by d.organization_id order by d.due_at, d.id) as n
        from due d
    )
    select r.id, r.organization_id from ranked r
     where r.n <= greatest(coalesce(p_per_org, 50), 1)
     order by r.due_at, r.id
     limit greatest(coalesce(p_limit, 500), 1)
  loop
    exit when clock_timestamp() - v_started > p_budget;
    begin
      select t.number, t.subject, t.owner_id, t.team_id, t.status, t.first_response_at, t.response_due_at,
             t.resolve_due_at, t.response_escalated_at, t.resolve_escalated_at
        into v_ticket
        from public.tickets t
       where t.organization_id = v_row.organization_id and t.id = v_row.id
         for update skip locked;
      if not found or v_ticket.status not in ('new', 'open', 'waiting') then
        continue;
      end if;
      v_response := v_ticket.first_response_at is null and v_ticket.response_escalated_at is null
                    and v_ticket.response_due_at <= now();
      v_resolve := v_ticket.resolve_escalated_at is null and v_ticket.resolve_due_at <= now();
      if not v_response and not v_resolve then
        continue;
      end if;
      select nullif(btrim(p.full_name), '') into v_owner_name from public.profiles p where p.id = v_ticket.owner_id;
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_row.organization_id, r.user_id, 'ticket',
             case when v_response then 'פנייה לא נענתה בזמן' else 'פנייה לא נפתרה בזמן' end,
             left('#' || v_ticket.number || ' · ' || v_ticket.subject || coalesce(' · באחריות ' || v_owner_name, ''), 500),
             'ticket', v_row.id
        from app.ticket_escalation_recipients(v_row.organization_id, v_ticket.team_id, v_ticket.owner_id) r;
      -- a ticket late for both is told once and marked for both
      update public.tickets t
         set response_escalated_at = case when v_response then now() else t.response_escalated_at end,
             resolve_escalated_at = case when v_resolve then now() else t.resolve_escalated_at end
       where t.organization_id = v_row.organization_id and t.id = v_row.id;
      v_done := v_done + 1;
    exception when others then
      -- this ticket's changes are rolled back; it is looked at again next run, and after 3 failures in a UTC day it waits
      -- for the next day (TKT-01 review, 021693)
      raise warning 'ticket escalation % failed: %', v_row.id, sqlstate;
      insert into app.ticket_escalation_failures as f (organization_id, ticket_id, day, failures)
      values (v_row.organization_id, v_row.id, (now() at time zone 'UTC')::date, 1)
      on conflict (ticket_id) do update
        set failures = case when f.day = excluded.day then f.failures + 1 else 1 end,
            day = excluded.day;
    end;
  end loop;
  return v_done;
end;
$$;
revoke all on function app.escalate_tickets(integer, integer, interval) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The scheduled tickets report follows the module switch
-- ----------------------------------------------------------------------------
create or replace function app.scheduled_report_catalog()
returns table (report_key text, has_period boolean, features text[], restricted boolean, module text, costs boolean)
language sql immutable
set search_path = ''
as $$
  values
    -- scheduled-report-catalog
    ('sources', true, '{}'::text[], false, 'leads', false),
    ('funnel', true, '{}'::text[], false, null, false),
    ('response', true, '{}'::text[], false, 'leads', false),
    ('reps', true, '{}'::text[], false, null, false),
    ('activity', true, '{}'::text[], false, null, false),
    ('forecast', false, '{}'::text[], false, null, false),
    ('lost', true, '{}'::text[], false, null, false),
    ('cycle', true, '{}'::text[], false, null, false),
    ('stuck', false, '{}'::text[], false, null, false),
    ('revenue', true, '{}'::text[], false, null, false),
    ('source_revenue', true, '{}'::text[], false, null, false),
    ('campaign_roi', true, '{campaign_costs}'::text[], true, null, true),
    ('products', true, '{}'::text[], false, null, false),
    ('recurring', true, '{}'::text[], false, null, false),
    ('categories', true, '{}'::text[], true, null, true),
    ('profit', true, '{}'::text[], true, null, true),
    ('meetings', true, '{}'::text[], false, null, false),
    ('referrals', true, '{}'::text[], false, null, false),
    ('quotes', true, '{quotes}'::text[], false, null, false),
    ('debt_aging', false, '{balances,documents,payments}'::text[], true, null, false),
    ('collection', true, '{collection,documents,payments}'::text[], true, null, false),
    ('punch_cards', false, '{punch_cards}'::text[], true, null, false),
    ('recurring_billing', true, '{recurring_billing}'::text[], true, null, false),
    ('tickets', true, '{tickets}'::text[], false, 'tickets', false)
    -- end scheduled-report-catalog
$$;
revoke all on function app.scheduled_report_catalog() from public, anon, authenticated, service_role;

create or replace function app.scheduled_report_available(p_org uuid, p_report text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row record;
  v_key text;
begin
  select * into v_row from app.scheduled_report_catalog() c where c.report_key = p_report;
  if v_row.report_key is null then
    return false;
  end if;
  foreach v_key in array v_row.features loop
    if not app.org_has_feature(p_org, v_key) then
      return false;
    end if;
  end loop;
  if v_row.module = 'leads' and not app.org_leads_enabled(p_org) then
    return false;
  end if;
  -- TKT-01 review (021693): the tickets report goes only while the business switched the tickets module on
  if v_row.module = 'tickets'
     and not coalesce((select m.tickets_enabled from public.org_modules m where m.organization_id = p_org), false) then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function app.scheduled_report_available(uuid, text) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
