-- =============================================================================
-- PRJ-02, owner (936) ב: a project has files of its own (the card still links to the deal's files)
-- =============================================================================
-- Owner, 27 December 2026, answer (936) ב, "עם קישור לקבצי העסקה": "לפרויקט חיים משלו".
-- * A project's file is a public.files row with files.project_id (composite FK on delete cascade: deleting the project
--   deletes the row and files_after_delete queues its object for the nightly orphan cleanup, as an expense's receipt).
--   Uploaded through the ONE upload path: files_before_insert (the waiting mark, the 20 waiting cap, the plan's storage_gb
--   quota), public.confirm_file_upload and app.reconcile_pending_files (the real size and type; any allowed type, as a
--   record's file, so neither function changes). files_one_subject counts twelve columns; files_project_shape: never on a
--   note, never a version, never a field's file. Both are added not valid (RVW-136) and validated in
--   20261006021743_project_files_validate.
-- * Rights: read follows the project (files_select's sub-select runs projects_select and the restrictive deal-scope
--   policies, so a project's narrowing reaches its files); adding needs app.can_write, a writable business, the
--   `projects` key and a project the person reads (files_insert; the outsider guard of files_before_insert adds the
--   writable business, the key refuses with feature:projects); removing: the uploader or an admin, while they read the
--   project (files_delete). The storage policies need no change: record_files_insert takes the uploader's own waiting row,
--   record_files_delete the uploader or an admin of a file that is not a document's, payment's, quote's or order's.
-- * Erasure: app.audit_erase_core (021719's body plus one block) also erases the audit entries of the files of a project
--   that is gone and named the erased record (021686 already erases the project's own entries).
-- * Merge and purge: a project's files follow the project, never a record; a purge leaves the project and its files.
-- * PRM-03 / PRM-04: adding (the restrictive files_role_limit_insert, 021636's, plus a project clause) and removing
--   (files_delete) a project's file need the caller's custom-role and pipeline edit scope on the project's deal
--   (app.project_files_edit_ok over app.project_deal_scope_ok 'edit'), as editing the project itself.
-- Redefined from their latest versions: files_role_limit_insert (021636's), the files_select, files_insert and files_delete policies and
-- app.files_before_insert (021651's), app.audit_erase_core (021719's).
-- No statement starts with drop (the constraint is replaced by alter table ... drop constraint if exists, as 021651 did);
-- nothing is deleted; every statement is safe to run twice.

alter table public.files add column if not exists project_id uuid;
grant insert (project_id) on public.files to authenticated;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'files_project_fk') then
    alter table public.files add constraint files_project_fk
      foreign key (organization_id, project_id) references public.projects (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_project_shape') then
    alter table public.files add constraint files_project_shape
      check (project_id is null or (activity_id is null and previous_id is null and custom_field_key is null)) not valid;
  end if;
end;
$$;

-- one subject each: a record, a document, a payment, a quote, an order, a library item, a signed document, an expense or a
-- project
alter table public.files drop constraint if exists files_one_subject;
alter table public.files add constraint files_one_subject
  check (num_nonnulls(lead_id, contact_id, company_id, deal_id, accounting_document_id, payment_id, quote_id, order_id,
                      library_item_id, signature_document_id, expense_id, project_id) = 1) not valid;

create index if not exists files_project_idx on public.files (organization_id, project_id);

-- PRM-03 / PRM-04: a project's file is added or removed only within the edit scope the caller's custom role and pipeline
-- rules give on the project's deal (the narrowing projects_deal_scope_update applies to the project itself); a project
-- with no deal is not narrowed. Members only; the server (no session) is not narrowed.
create or replace function app.project_files_edit_ok(p_org uuid, p_project uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_deal uuid;
begin
  if auth.uid() is null then
    return true;
  end if;
  if not app.is_member(p_org) then
    return false;
  end if;
  select pj.deal_id into v_deal from public.projects pj where pj.organization_id = p_org and pj.id = p_project;
  return v_deal is null or app.project_deal_scope_ok(p_org, v_deal, 'edit');
end;
$$;
revoke all on function app.project_files_edit_ok(uuid, uuid) from public, anon, service_role;
grant execute on function app.project_files_edit_ok(uuid, uuid) to authenticated;

-- policies: 021651's files_select, files_insert and files_delete, with the project added
alter policy files_select on public.files
  using (app.is_member(organization_id)
         and case when accounting_document_id is not null
                  then exists (select 1 from public.accounting_documents d
                                where d.organization_id = files.organization_id and d.id = files.accounting_document_id)
                  when payment_id is not null
                  then exists (select 1 from public.payments pm
                                where pm.organization_id = files.organization_id and pm.id = files.payment_id)
                  when quote_id is not null
                  then exists (select 1 from public.quotes qu
                                where qu.organization_id = files.organization_id and qu.id = files.quote_id)
                       -- QUO-09: the signed PDF for owners and admins only
                       and (quote_signed is not true or app.is_admin(organization_id))
                  -- ORD-05: an order's PDF follows the order (orders_select)
                  when order_id is not null
                  then exists (select 1 from public.orders od
                                where od.organization_id = files.organization_id and od.id = files.order_id)
                  -- LIB-01: a library file follows its item (library_items_select)
                  when library_item_id is not null
                  then exists (select 1 from public.library_items li
                                where li.organization_id = files.organization_id and li.id = files.library_item_id)
                  -- SGN-02: a signed document's PDF: its document (signature_documents_select) and an owner or admin
                  when signature_document_id is not null
                  then app.is_admin(organization_id)
                       and exists (select 1 from public.signature_documents sd
                                    where sd.organization_id = files.organization_id and sd.id = files.signature_document_id)
                  -- EXP-01: a receipt follows its expense (expenses_select: the cost rights)
                  when expense_id is not null
                  then exists (select 1 from public.expenses ex
                                where ex.organization_id = files.organization_id and ex.id = files.expense_id)
                  -- PRJ-01 (936) ב: a project's own file follows its project (projects_select and its deal's narrowing)
                  when project_id is not null
                  then exists (select 1 from public.projects pj
                                where pj.organization_id = files.organization_id and pj.id = files.project_id)
                  else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                       and (activity_id is null
                            or exists (select 1 from public.activities a
                                        where a.organization_id = files.organization_id and a.id = files.activity_id))
             end);

alter policy files_insert on public.files
  with check (app.can_write(organization_id)
              and uploaded_by = (select auth.uid())
              and case when accounting_document_id is not null
                       then app.can_record_documents(organization_id) and app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'documents')
                            and exists (select 1 from public.accounting_documents d
                                         where d.organization_id = files.organization_id and d.id = files.accounting_document_id)
                       when payment_id is not null
                       then app.can_record_payments(organization_id) and app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'payments')
                            and exists (select 1 from public.payments pm
                                         where pm.organization_id = files.organization_id and pm.id = files.payment_id)
                       -- QUO-06 (owner's answer 3) and ORD-05 (answer (1) ב): only the server writes these PDFs
                       when quote_id is not null or order_id is not null
                       then false
                       -- LIB-01: whoever writes the library, on an item of its business
                       when library_item_id is not null
                       then app.library_writable(organization_id)
                            and exists (select 1 from public.library_items li
                                         where li.organization_id = files.organization_id and li.id = files.library_item_id)
                       -- EXP-01: whoever writes expenses, on an expense of its business, with the key
                       when expense_id is not null
                       then app.expense_writable(organization_id)
                            and app.org_has_feature(organization_id, 'expenses')
                            and exists (select 1 from public.expenses ex
                                         where ex.organization_id = files.organization_id and ex.id = files.expense_id)
                       -- PRJ-01 (936) ב: whoever writes in the business and reads the project, in a writable business with the key
                       when project_id is not null
                       then app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'projects')
                            and exists (select 1 from public.projects pj
                                         where pj.organization_id = files.organization_id and pj.id = files.project_id)
                       else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                            and (activity_id is null
                                 or exists (select 1 from public.activities a
                                             where a.organization_id = files.organization_id and a.id = files.activity_id))
                  end);

alter policy files_delete on public.files
  using (app.can_write(organization_id)
         and case when library_item_id is not null
                  -- LIB-01: any library writer removes a library file (replacing it); its object goes with the orphan cleanup
                  then app.library_writable(organization_id)
                  -- EXP-01: any expense writer removes a receipt; its object goes with the orphan cleanup
                  when expense_id is not null
                  then app.expense_writable(organization_id)
                  else (uploaded_by = (select auth.uid()) or app.is_admin(organization_id))
                       and case when accounting_document_id is not null or payment_id is not null
                                -- never removed (owner); only the uploader's own upload that never arrived goes
                                then unconfirmed_since is not null and uploaded_by = (select auth.uid())
                                -- a quote's or an order's PDF: likewise, and an owner or admin also removes a server row that
                                -- never got its object (it would block the PDF for good); the prefix above already asks for one
                                when quote_id is not null or order_id is not null
                                then unconfirmed_since is not null
                                -- PRJ-01 (936) ב: a project's file, by its uploader or an admin who reads the project, within
                                -- their custom role's and pipeline rules' edit scope on its deal (PRM-03 / PRM-04)
                                when project_id is not null
                                then exists (select 1 from public.projects pj
                                              where pj.organization_id = files.organization_id and pj.id = files.project_id)
                                     and (not (select app.my_edit_limited())
                                          or app.project_files_edit_ok(organization_id, project_id))
                                else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                                     and (activity_id is null
                                          or exists (select 1 from public.activities a
                                                      where a.organization_id = files.organization_id and a.id = files.activity_id))
                           end
             end);


-- 021636's files_role_limit_insert, plus: a project's file needs the edit scope on the project's deal
alter policy files_role_limit_insert on public.files
  with check (not (select app.my_edit_limited())
              or (not app.my_subjects_edit_none(organization_id, lead_id, contact_id, company_id, deal_id)
                  and (project_id is null or app.project_files_edit_ok(organization_id, project_id))));

-- 021651's app.files_before_insert: the outsider guard adds a writable business for a project's file, and a project's
-- file needs the key
CREATE OR REPLACE FUNCTION app.files_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_gb  numeric := app.org_limit(new.organization_id, 'storage_gb');
  v_uid uuid := auth.uid();
begin
  new.storage_path := new.organization_id::text || '/' || new.id::text;
  new.uploaded_by := v_uid;
  new.upload_checked_at := null;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota or plan
  if auth.uid() is not null
     and not (app.can_write(new.organization_id)
              and (new.accounting_document_id is null
                   or (app.can_record_documents(new.organization_id) and app.org_writable(new.organization_id)))
              and (new.payment_id is null
                   or (app.can_record_payments(new.organization_id) and app.org_writable(new.organization_id)))
              and (new.library_item_id is null or app.library_writable(new.organization_id))
              -- EXP-01: an expense's receipt, whoever writes expenses
              and (new.expense_id is null or app.expense_writable(new.organization_id))
              -- PRJ-01 (936) ב: a project's own file, in a writable business
              and (new.project_id is null or app.org_writable(new.organization_id))) then
    return new;
  end if;
  -- a document's or a payment's file: the plan's flag, and PDF or an image only
  if new.accounting_document_id is not null and not app.org_has_feature(new.organization_id, 'documents') then
    raise exception 'accounting documents are not in the plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if new.payment_id is not null and not app.org_has_feature(new.organization_id, 'payments') then
    raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
  end if;
  -- EXP-01: an expense's receipt: the plan's flag, and PDF or an image only (as a document's)
  if new.expense_id is not null and not app.org_has_feature(new.organization_id, 'expenses') then
    raise exception 'expenses are not in the plan' using errcode = 'P0001', hint = 'feature:expenses';
  end if;
  -- PRJ-01 (936) ב: a project's own file: the plan's flag (any allowed type, as a record's file)
  if new.project_id is not null and not app.org_has_feature(new.organization_id, 'projects') then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if (new.accounting_document_id is not null or new.payment_id is not null or new.expense_id is not null)
     and not (lower(coalesce(new.mime_type, '')) = any (app.document_file_types())) then
    raise exception 'a document''s or a payment''s file is a PDF or an image' using errcode = 'P0001', hint = 'file:document_type';
  end if;
  if v_uid is not null then
    -- FXS-07: a person's row waits until its upload is confirmed
    new.unconfirmed_since := now();
    perform pg_advisory_xact_lock(hashtextextended('files_pending:' || new.organization_id::text || ':' || v_uid::text, 0));
    if (select count(*) from public.files f
         where f.organization_id = new.organization_id and f.uploaded_by = v_uid
           and f.unconfirmed_since > now() - interval '1 hour') >= 20 then
      raise exception 'too many uploads are waiting for confirmation' using errcode = 'P0001', hint = 'file:pending_max';
    end if;
  end if;
  if v_gb is not null then
    perform pg_advisory_xact_lock(hashtextextended('files_quota:' || new.organization_id::text, 0));
    if not app.files_quota_ok(new.organization_id, new.size_bytes) then
      raise exception 'plan storage limit reached (% GB)', v_gb using errcode = 'P0001', hint = 'limit:storage_gb';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function app.files_before_insert() from public, anon, authenticated;

-- app.audit_erase_core: 021719's body plus the PRJ-01 (936) ב block (the files of a gone project)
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
  -- RVW-241 (021719): the entries of expenses that named the person as supplier
  v_expenses integer := 0;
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
     where a.organization_id = p_org and a.entity_type in ('tasks', 'files', 'activities', 'deal_lines', 'quotes', 'orders', 'accounting_documents', 'payments', 'customer_holds', 'punch_cards', 'recurring_billings', 'customer_prices', 'projects' /* PRJ-01 review M5 */, 'nps_responses', 'referral_links' /* RVW-241 */) and a.entity_id is not null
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

  -- PRJ-01 (936) ב: the files of those projects (their entries carry project_id, not the record's id; a project's files go
  -- with it, so its name and the files' names may hold the customer's name)
  for v_child in
    select distinct a.entity_type, a.entity_id from public.audit_log a
     where a.organization_id = p_org and a.entity_type = 'files' and a.entity_id is not null
       and coalesce(a.changes ->> 'project_id', a.changes -> 'project_id' ->> 'old') = any (
             select substr(c, length('projects:') + 1) from unnest(v_children) c where c like 'projects:%')
  loop
    execute format('select exists (select 1 from public.%I where organization_id = $1 and id = $2)', v_child.entity_type)
      into v_exists using p_org, v_child.entity_id;
    if not v_exists and not (v_child.entity_type || ':' || v_child.entity_id) = any (v_children) then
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

  -- RVW-241 (021719): the entries of an expense that name the contact or company as its supplier (supplier_contact_id /
  -- supplier_company_id as a value, or the old or new side of a change). Only those entries: the expense's other history
  -- and the row itself (supplier_name, description) are kept, as bookkeeping records are for 7 years (owner (968) א)
  if p_type in ('contacts', 'companies') then
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = p_org and a.entity_type = 'expenses' and a.entity_id is not null
       and a.action <> 'erase' and a.changes is distinct from '{"erased": true}'::jsonb
       and (a.changes ->> (case p_type when 'contacts' then 'supplier_contact_id' else 'supplier_company_id' end) = p_id::text
            or a.changes -> (case p_type when 'contacts' then 'supplier_contact_id' else 'supplier_company_id' end) ->> 'old' = p_id::text
            or a.changes -> (case p_type when 'contacts' then 'supplier_contact_id' else 'supplier_company_id' end) ->> 'new' = p_id::text);
    get diagnostics v_expenses = row_count;
  end if;

  -- CAL-16 / PKG-04 / PKG-05 (review of 26 December 2026): the person's waitlist entries, class enrollments and policy events
  -- (all gone with the record by cascade, so their delete entries name the person): every entry of them is erased below with
  -- the rest; a policy event's waive reason (staff may have named the customer), on one still kept, is emptied
  if p_type in ('leads', 'contacts') then
    for v_child in
      select distinct a.entity_type, a.entity_id from public.audit_log a
       where a.organization_id = p_org and a.entity_type in ('booking_waitlist_entries', 'class_enrollments', 'meeting_policy_events')
         and a.entity_id is not null
         and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text or a.changes -> v_col ->> 'new' = p_id::text)
    loop
      v_children := v_children || (v_child.entity_type || ':' || v_child.entity_id);
    end loop;
    update public.meeting_policy_events e set waive_reason = null
     where e.organization_id = p_org and e.waive_reason is not null
       and ('meeting_policy_events:' || e.id) = any (v_children);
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
  v_count := v_count + v_expenses;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, p_actor, 'erase', p_type, p_id, jsonb_build_object('entries', v_count));
  return v_count;
end;
$function$;
revoke all on function app.audit_erase_core(uuid, text, uuid, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
