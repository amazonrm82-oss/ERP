-- =============================================================================
-- PRD-01 / PRD-02 follow-up (spec 4.2 "תמונה, ברקוד: רשות"): one image per product
-- =============================================================================
-- * A product's image is a public.files row with files.product_id (composite FK on delete cascade: removing the product
--   removes the row and files_after_delete queues its object for the nightly orphan cleanup), in the private
--   record-files bucket, through the ONE upload path: files_before_insert (the waiting mark, the 20 waiting cap, the
--   plan's storage_gb quota), public.confirm_file_upload and app.reconcile_pending_files (the real size and type).
--   files_one_subject counts thirteen columns; files_product_shape: never on a note, never a version, never a field's
--   file. Both, and the FK, are added not valid (RVW-136) and validated in 20261006021953_product_custom_fields_validate.
-- * PNG, JPEG or WebP only (app.product_image_types(); hint file:product_image_type on the declared type, 'type' on the
--   real object), 25 MB like every file; the plan's `products` key (hint feature:products).
-- * Rights: read follows the product (files_select: products_select, every member); adding and removing need
--   app.can_edit_catalog (PRD-06 / PRM-01 edit_catalog) of a writable business (files_insert, files_delete, the outsider
--   guard of files_before_insert). record_files_insert needs no change (it takes the uploader's own waiting row); the
--   object of a removed row goes with the orphan cleanup. record_files_delete (021651's) adds the product guard as LIB-01 and
--   EXP-01 did: an uploader who no longer edits the catalog cannot remove the object of a product's image.
-- * One image per product is kept by the app (the newest confirmed row is the image; after a new one is confirmed the
--   app removes the older rows), as LIB-01 keeps one file per library item. Never on a public page.
-- Redefined from their latest versions: the files_select, files_insert and files_delete policies and
-- app.files_before_insert (021742's), the storage policy record_files_delete (021651's), public.confirm_file_upload and app.reconcile_pending_files (021651's).
-- No statement starts with drop (the constraint is replaced by alter table ... drop constraint if exists, as 021742 did);
-- nothing is deleted; every statement is safe to run twice.

alter table public.files add column if not exists product_id uuid;
grant insert (product_id) on public.files to authenticated;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'files_product_fk') then
    alter table public.files add constraint files_product_fk
      foreign key (organization_id, product_id) references public.products (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_product_shape') then
    alter table public.files add constraint files_product_shape
      check (product_id is null or (activity_id is null and previous_id is null and custom_field_key is null)) not valid;
  end if;
end;
$$;

-- one subject each: a record, a document, a payment, a quote, an order, a library item, a signed document, an expense, a
-- project or a product
alter table public.files drop constraint if exists files_one_subject;
alter table public.files add constraint files_one_subject
  check (num_nonnulls(lead_id, contact_id, company_id, deal_id, accounting_document_id, payment_id, quote_id, order_id,
                      library_item_id, signature_document_id, expense_id, project_id, product_id) = 1) not valid;

create index if not exists files_product_idx on public.files (organization_id, product_id);

-- The image types a product takes (= PRODUCT_IMAGE_TYPES in src/features/products/image.ts; a unit test reads this file)
create or replace function app.product_image_types() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['image/png', 'image/jpeg', 'image/webp']::text[]
$$;
revoke all on function app.product_image_types() from public, anon;
grant execute on function app.product_image_types() to authenticated;

-- policies: 021742's files_select, files_insert and files_delete, with the product added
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
                  -- PRD-01 follow-up: a product's image follows its product (products_select: every member)
                  when product_id is not null
                  then exists (select 1 from public.products pr
                                where pr.organization_id = files.organization_id and pr.id = files.product_id)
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
                       -- PRD-01 follow-up: a product's image, by whoever edits the catalog, in a writable business with the key
                       when product_id is not null
                       then app.can_edit_catalog(organization_id) and app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'products')
                            and exists (select 1 from public.products pr
                                         where pr.organization_id = files.organization_id and pr.id = files.product_id)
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
                  -- PRD-01 follow-up: whoever edits the catalog removes a product's image (replacing it); its object goes with
                  -- the orphan cleanup
                  when product_id is not null
                  then app.can_edit_catalog(organization_id)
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


-- 021651's record_files_delete on storage.objects, plus: a product image's object only by whoever edits the catalog
alter policy record_files_delete on storage.objects
  using (bucket_id = 'record-files'
         and exists (select 1 from public.files f
                      where f.storage_path = objects.name and app.can_write(f.organization_id)
                        and (f.uploaded_by = (select auth.uid()) or app.is_admin(f.organization_id))
                        and ((f.accounting_document_id is null and f.payment_id is null and f.quote_id is null and f.order_id is null
                              and f.signature_document_id is null)
                             or (f.unconfirmed_since is not null and f.uploaded_by = (select auth.uid()))
                             or ((f.quote_id is not null or f.order_id is not null) and f.unconfirmed_since is not null
                                 and app.is_admin(f.organization_id)))
                        and (f.custom_field_key is null or not app.field_file_in_use(f.organization_id, f.id))
                        and (f.library_item_id is null or app.library_writable(f.organization_id))
                        and (f.expense_id is null or app.expense_writable(f.organization_id))
                        and (f.product_id is null or app.can_edit_catalog(f.organization_id))));

-- 021742's app.files_before_insert: the outsider guard adds a product's image (catalog editors, a writable business),
-- which needs the key and an image type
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
              and (new.project_id is null or app.org_writable(new.organization_id))
              -- PRD-01 follow-up: a product's image, whoever edits the catalog of a writable business
              and (new.product_id is null
                   or (app.can_edit_catalog(new.organization_id) and app.org_writable(new.organization_id)))) then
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
  -- PRD-01 follow-up: a product's image: the plan's flag, and PNG, JPEG or WebP only
  if new.product_id is not null and not app.org_has_feature(new.organization_id, 'products') then
    raise exception 'products are not in the plan' using errcode = 'P0001', hint = 'feature:products';
  end if;
  if new.product_id is not null and not (lower(coalesce(new.mime_type, '')) = any (app.product_image_types())) then
    raise exception 'a product''s image is a PNG, JPEG or WebP picture' using errcode = 'P0001', hint = 'file:product_image_type';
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

-- 021651's public.confirm_file_upload and app.reconcile_pending_files: a product's image is really a PNG, JPEG or WebP
CREATE OR REPLACE FUNCTION public.confirm_file_upload(p_org uuid, p_file uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := auth.uid();
  v_file    public.files%rowtype;
  v_obj     record;
  v_problem text;
begin
  if v_uid is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('files_quota:' || p_org::text, 0));
  select * into v_file from public.files f where f.organization_id = p_org and f.id = p_file for update;
  if not found or v_file.uploaded_by is distinct from v_uid then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_file.unconfirmed_since is null then
    return jsonb_build_object('ok', true);
  end if;
  select * into v_obj from app.record_file_object(v_file.storage_path);
  v_problem := app.file_upload_problem(v_obj.present, v_obj.size, v_obj.mimetype);
  if v_problem is null and (v_file.accounting_document_id is not null or v_file.payment_id is not null or v_file.expense_id is not null) and not (v_obj.mimetype = any (app.document_file_types())) then
    v_problem := 'type';
  end if;
  -- PRD-01 follow-up: a product's image must really be a PNG, JPEG or WebP picture
  if v_problem is null and v_file.product_id is not null and not (v_obj.mimetype = any (app.product_image_types())) then
    v_problem := 'type';
  end if;
  -- QUO-06 (review L2): a quote's PDF must really be a PDF; answered, never raised (files_quote_pdf_shape)
  if v_problem is null and v_file.quote_id is not null and v_obj.mimetype is distinct from 'application/pdf' then
    v_problem := 'type';
  end if;
  if v_problem is null and not app.files_quota_ok(p_org, v_obj.size, p_file) then
    v_problem := 'quota';
  end if;
  if v_problem is not null then
    -- the row keeps waiting (hidden); a larger real size counts against the cap until it is removed
    update public.files f
       set size_bytes = case when v_obj.size between 1 and 26214400 and v_obj.size > f.size_bytes then v_obj.size else f.size_bytes end,
           upload_checked_at = now()
     where f.organization_id = p_org and f.id = p_file;
    return jsonb_build_object('ok', false, 'reason', v_problem);
  end if;
  update public.files f
     set size_bytes = v_obj.size, mime_type = v_obj.mimetype, unconfirmed_since = null, upload_checked_at = now()
   where f.organization_id = p_org and f.id = p_file;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.confirm_file_upload(uuid, uuid) from public, anon;
grant execute on function public.confirm_file_upload(uuid, uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION app.reconcile_pending_files(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r         record;
  v_obj     record;
  v_problem text;
  v_done    integer := 0;
begin
  for r in
    select f.organization_id, f.id, f.storage_path, f.accounting_document_id, f.payment_id, f.expense_id, f.quote_id, f.product_id
      from public.files f
     where f.unconfirmed_since is not null
       -- QUO-06 follow-up (review M2): a quote's PDF written by the server is confirmed by public.quote_pdf_store only
       and not (f.quote_id is not null and f.sha256 is not null)
       -- ORD-05: an order's PDF is written by the server alone and confirmed by public.order_pdf_store only
       and f.order_id is null
       and f.unconfirmed_since < now() - interval '10 minutes'
       and f.unconfirmed_since > now() - interval '14 days'
       and (f.upload_checked_at is null or f.upload_checked_at < now() - interval '1 hour')
     order by f.upload_checked_at nulls first, f.unconfirmed_since
     limit greatest(1, least(coalesce(p_limit, 500), 5000))
     for update skip locked
  loop
    begin
      perform pg_advisory_xact_lock(hashtextextended('files_quota:' || r.organization_id::text, 0));
      select * into v_obj from app.record_file_object(r.storage_path);
      v_problem := app.file_upload_problem(v_obj.present, v_obj.size, v_obj.mimetype);
      if v_problem is null and (r.accounting_document_id is not null or r.payment_id is not null or r.expense_id is not null) and not (v_obj.mimetype = any (app.document_file_types())) then
        v_problem := 'type';
      end if;
      if v_problem is null and r.product_id is not null and not (v_obj.mimetype = any (app.product_image_types())) then
        v_problem := 'type';
      end if;
      if v_problem is null and r.quote_id is not null and v_obj.mimetype is distinct from 'application/pdf' then
        v_problem := 'type';
      end if;
      if v_problem is null and not app.files_quota_ok(r.organization_id, v_obj.size, r.id) then
        v_problem := 'quota';
      end if;
      if v_problem is null then
        update public.files f
           set size_bytes = v_obj.size, mime_type = v_obj.mimetype, unconfirmed_since = null, upload_checked_at = now()
         where f.organization_id = r.organization_id and f.id = r.id;
      else
        update public.files f
           set size_bytes = case when v_obj.size between 1 and 26214400 and v_obj.size > f.size_bytes then v_obj.size else f.size_bytes end,
               upload_checked_at = now()
         where f.organization_id = r.organization_id and f.id = r.id;
      end if;
      v_done := v_done + 1;
    exception when others then
      raise warning 'reconcile_pending_files: file % skipped: %', r.id, sqlerrm;
    end;
  end loop;
  return v_done;
end;
$function$;
revoke all on function app.reconcile_pending_files(integer) from public, anon, authenticated;
