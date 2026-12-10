-- HEB-07, owner (690) ב, 10 December 2026: a customer PDF that is MADE AGAIN later (the recipient-erasure credit remake of
-- 021187-021189, the legacy quote PDF remake of 021015, the as-sent snapshot remake of 021190, the signed document made again
-- after a privacy erasure changed its text) is rendered in the language it was ORIGINALLY made in. So the language a stored
-- PDF was made in is kept next to it.
--
-- * public.files.pdf_locale (null | 'he' | 'en'; null = made before this migration = Hebrew; never backfilled). Server only:
--   clients have no insert or update grant on it (files has column insert grants and no update grant), and the BEFORE trigger
--   files_zz_pdf_locale (app.files_pdf_locale) sets it from the transaction-local setting app.pdf_locale ONLY on a PDF row of a
--   quote, order or signature document, only without a session (auth.uid() null: the service-role writers), and otherwise
--   keeps the old value on an update and writes null on an insert. Constraint files_pdf_locale is added NOT VALID here and
--   validated in 20261006021472 (RVW-136).
-- * The setting is set (app.pdf_locale_use) at the start of the six writers that store those rows:
--   - staff (public.quote_pdf_store, quote_signed_pdf_store, order_pdf_store, signature_pdf_store): the language the server
--     rendered with, sent by our server in request header x-crm-pdf-locale (app.pdf_locale_header: 'he' | 'en', anything else
--     ignored), as x-crm-signer-fields / x-crm-device-ip are. Their signatures are UNCHANGED (one line added to each body): a
--     new argument would need 0180's rename into schema app, and tests 64/88 re-run 021187, 021121 and 021227, which would make
--     the old public signature again beside the new one on every re-run (the reason 021161 kept its app overloads).
--   - the customer (public.quote_signed_pdf_public_store, signature_pdf_public_store): the DATABASE decides, never the visitor:
--     app.customer_locale_kept with the link's kept language, the same call quote_public / signature_pdf_public answer (021466,
--     021470). Our server's route also sends the language it actually rendered in (the same header); the language is stored
--     only when the two agree (app.pdf_locale_agreed), else null (review 3: a render that disagreed is never labelled with a
--     language it was not made in). The visitor never sends the header. 021461's statement_timeout is kept.
-- * A remake needs the language of a file that may be gone (021188 removes a quote's PDF as sent and an order's files; 021213
--   removes a signed document's PDF). app.pdf_locales_kept keeps, per document, the language of its latest confirmed PDF as
--   sent (quote; a quote's signed PDF is never kept: it is never made again), PDF (order; the latest confirmed version) or
--   signed PDF (signature document), written by the AFTER trigger files_zz_pdf_locale_keep only when a row's pdf_locale or
--   unconfirmed_since changed (review 2: a plain after trigger with an early return, since a BEFORE trigger's change does not
--   fire `update of`; any later write of the row leaves the kept language alone); RLS on,
--   no grants, cascades with the document. public.pdf_kept_locale (invoker: the document must be readable under the caller's
--   RLS) over app.pdf_kept_locale_of (definer, members only) answers it ('he' when none was kept), for the app's remakes.
-- Safe to run twice. No drop statement and no row removal in this file.

alter table public.files add column if not exists pdf_locale text;
alter table public.files drop constraint if exists files_pdf_locale;
alter table public.files add constraint files_pdf_locale
  check (pdf_locale is null or (pdf_locale in ('he', 'en') and mime_type = 'application/pdf')) not valid;

-- 'he' | 'en' from our server's request header, else null
create or replace function app.pdf_locale_header() returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_value text;
begin
  v_value := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-crm-pdf-locale';
  return case when v_value in ('he', 'en') then v_value end;
exception when others then
  return null;
end;
$$;
revoke all on function app.pdf_locale_header() from public, anon, authenticated, service_role;

-- the writers' one line: the language of the file this call stores ('' = none, the column stays as the trigger decides)
create or replace function app.pdf_locale_use(p_locale text) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  perform set_config('app.pdf_locale', case when p_locale in ('he', 'en') then p_locale else '' end, true);
end;
$$;
revoke all on function app.pdf_locale_use(text) from public, anon, authenticated, service_role;

-- the customer writers (review 3): the database's own decision, kept only when our server rendered in that same language
create or replace function app.pdf_locale_agreed(p_decided text) returns text
language sql stable
set search_path = ''
as $$
  select case when p_decided in ('he', 'en') and app.pdf_locale_header() = p_decided then p_decided end
$$;
revoke all on function app.pdf_locale_agreed(text) from public, anon, authenticated, service_role;

-- the link's kept language for a quote token (quote_public's v_link.customer_locale), or null
create or replace function app.quote_token_kept_locale(p_token text) returns text
language sql stable security definer
set search_path = ''
as $$
  select l.customer_locale
    from app.quote_link_tokens t
    join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
   where coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{64}$'
     and t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null
   limit 1
$$;
revoke all on function app.quote_token_kept_locale(text) from public, anon, authenticated, service_role;

-- BEFORE insert or update on files: pdf_locale only from a service-role writer's setting, on a PDF row of a document
create or replace function app.files_pdf_locale() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_locale text := coalesce(current_setting('app.pdf_locale', true), '');
begin
  if auth.uid() is null and v_locale in ('he', 'en') and new.mime_type = 'application/pdf'
     and (new.quote_id is not null or new.order_id is not null or new.signature_document_id is not null) then
    new.pdf_locale := v_locale;
  elsif tg_op = 'UPDATE' then
    new.pdf_locale := old.pdf_locale;
  else
    new.pdf_locale := null;
  end if;
  return new;
end;
$$;
revoke all on function app.files_pdf_locale() from public, anon, authenticated;

create or replace trigger files_zz_pdf_locale
  before insert or update on public.files
  for each row execute function app.files_pdf_locale();

-- The language of each document's latest confirmed PDF, kept while its file may be removed
create table if not exists app.pdf_locales_kept (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null,
  quote_id              uuid,
  order_id              uuid,
  signature_document_id uuid,
  pdf_locale            text not null check (pdf_locale in ('he', 'en')),
  kept_at               timestamptz not null default now(),
  constraint pdf_locales_kept_one_document
    check (num_nonnulls(quote_id, order_id, signature_document_id) = 1),
  constraint pdf_locales_kept_quote_fk foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id) on delete cascade,
  constraint pdf_locales_kept_order_fk foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete cascade,
  constraint pdf_locales_kept_signature_fk foreign key (organization_id, signature_document_id)
    references public.signature_documents (organization_id, id) on delete cascade
);
create unique index if not exists pdf_locales_kept_quote_idx on app.pdf_locales_kept (organization_id, quote_id)
  where quote_id is not null;
create unique index if not exists pdf_locales_kept_order_idx on app.pdf_locales_kept (organization_id, order_id)
  where order_id is not null;
create unique index if not exists pdf_locales_kept_signature_idx on app.pdf_locales_kept (organization_id, signature_document_id)
  where signature_document_id is not null;
alter table app.pdf_locales_kept enable row level security;
revoke all on app.pdf_locales_kept from public, anon, authenticated, service_role;

-- AFTER insert or update on files: a confirmed PDF row with a language is its document's latest kept language
create or replace function app.files_pdf_locale_keep() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.pdf_locale is not distinct from old.pdf_locale
     and new.unconfirmed_since is not distinct from old.unconfirmed_since then
    return null;
  end if;
  if new.pdf_locale is null or new.unconfirmed_since is not null then
    return null;
  end if;
  if new.quote_id is not null and new.quote_signed is null then
    insert into app.pdf_locales_kept as k (organization_id, quote_id, pdf_locale)
    values (new.organization_id, new.quote_id, new.pdf_locale)
    on conflict (organization_id, quote_id) where quote_id is not null
    do update set pdf_locale = excluded.pdf_locale, kept_at = now();
  elsif new.order_id is not null then
    insert into app.pdf_locales_kept as k (organization_id, order_id, pdf_locale)
    values (new.organization_id, new.order_id, new.pdf_locale)
    on conflict (organization_id, order_id) where order_id is not null
    do update set pdf_locale = excluded.pdf_locale, kept_at = now();
  elsif new.signature_document_id is not null then
    insert into app.pdf_locales_kept as k (organization_id, signature_document_id, pdf_locale)
    values (new.organization_id, new.signature_document_id, new.pdf_locale)
    on conflict (organization_id, signature_document_id) where signature_document_id is not null
    do update set pdf_locale = excluded.pdf_locale, kept_at = now();
  end if;
  return null;
end;
$$;
revoke all on function app.files_pdf_locale_keep() from public, anon, authenticated;

create or replace trigger files_zz_pdf_locale_keep
  after insert or update on public.files
  for each row execute function app.files_pdf_locale_keep();

-- ----------------------------------------------------------------------------
-- The four staff writers (bodies of their last definitions, unchanged but the one line after `begin`)
-- ----------------------------------------------------------------------------

-- body of 20261006021187_recipient_erase_pdfs.sql
create or replace function public.quote_pdf_store(p_org uuid, p_quote uuid, p_user uuid, p_size bigint, p_sha256 text, p_name text,
                                                  p_path text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_file  public.files;
  v_obj   record;
  v_path  text;
begin
  -- HEB-07 (690) ב: the language the server rendered this file in (request header x-crm-pdf-locale, set only by our server)
  perform app.pdf_locale_use(app.pdf_locale_header());
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_size is null or p_size < 1 or p_size > 26214400
     or coalesce(btrim(p_name), '') = '' or char_length(p_name) > 200 or p_name ~ '[/\\]' or lower(p_name) !~ '\.pdf$' then
    raise exception 'invalid PDF details' using errcode = '22023', hint = 'quote_pdf:invalid';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found or not app.quote_pdf_user_may(p_org, p_user, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- one render at a time per quote
  perform pg_advisory_xact_lock(hashtextextended('quote_pdf:' || p_quote::text, 0));
  -- QUO-09: the PDF as sent (a signed version after it is written by app.quote_signed_pdf_write only)
  select * into v_file from public.files f
   where f.organization_id = p_org and f.quote_id = p_quote and f.quote_signed is null
     for update;
  if found and v_file.unconfirmed_since is null then
    -- QUO-06 follow-up (owner, 26 October 2026, answer 1 (ג)): a PDF kept before the fingerprint existed is made again by
    -- the server, once (app.quote_pdf_remake); never counted in the quota (no new row, so files_quote_pdf never fires)
    if v_file.sha256 is null then
      return app.quote_pdf_remake(v_quote, v_file, p_user, p_size, p_sha256, btrim(p_name), p_path);
    end if;
    -- a stale render that uploaded to its own path: that object is not the file
    if p_path is distinct from v_file.storage_path then
      perform app.quote_pdf_abandon(p_org, p_path);
    end if;
    return jsonb_build_object('status', 'stored', 'file_id', v_file.id);
  end if;
  if v_quote.status = 'draft' then
    raise exception 'a draft quote has no PDF' using errcode = 'P0001', hint = 'quote_pdf:draft';
  end if;
  -- 021187 (owner (172) ב): a quote whose PDF as sent a service recipient's erasure removed is made again whatever its status
  if v_quote.status not in ('sent', 'viewed')
     and not (v_quote.customer_deleted_at is null
              and (app.recipient_pdf_credit_open(p_org, p_quote, null)
                   -- the second call of the remake: its waiting row holds the credit
                   or (v_file.id is not null and app.recipient_pdf_credit_holds(p_org, v_file.id)))) then
    raise exception 'a quote''s PDF is made while it is sent or viewed' using errcode = 'P0001', hint = 'quote_pdf:closed';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in the plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;

  if v_file.id is null then
    -- files_before_insert sets the path (`<org>/<file id>`, this attempt's own) and no uploader (no session);
    -- files_quote_pdf takes the quota and the rate
    -- 021187: after a recipient's erasure the quote's signed PDF (when kept) is its first file; the PDF as sent made again
    -- follows it (files_quote_pdf_root holds one first file per quote)
    insert into public.files (organization_id, quote_id, name, mime_type, size_bytes, unconfirmed_since, sha256, previous_id)
    values (p_org, p_quote, btrim(p_name), 'application/pdf', p_size, now(), p_sha256,
            (select f.id from public.files f
              where f.organization_id = p_org and f.quote_id = p_quote and f.quote_signed
                and app.recipient_pdf_credit_open(p_org, p_quote, null)))
    returning * into v_file;
    update public.files f set upload_checked_at = now() where f.organization_id = p_org and f.id = v_file.id;
    perform app.quote_pdf_abandon(p_org, p_path);
    return jsonb_build_object('status', 'upload', 'path', v_file.storage_path);
  end if;

  if v_file.sha256 = p_sha256 and (p_path is null or p_path = v_file.storage_path) then
    -- the second call of the attempt that holds the row: its own path must hold a PDF of the stated size
    select * into v_obj from app.record_file_object(v_file.storage_path);
    if v_obj.present and v_obj.size = v_file.size_bytes and v_obj.mimetype = 'application/pdf' then
      update public.files f set unconfirmed_since = null, upload_checked_at = now()
       where f.organization_id = p_org and f.id = v_file.id;
      return jsonb_build_object('status', 'stored', 'file_id', v_file.id);
    end if;
    if not v_obj.present then
      return jsonb_build_object('status', 'upload', 'path', v_file.storage_path);
    end if;
    -- something else is on the attempt's path: leave it to the cleanup and start a fresh path
  else
    -- another attempt holds the row; a stale caller's own upload is queued for the cleanup
    if p_path is distinct from v_file.storage_path then
      perform app.quote_pdf_abandon(p_org, p_path);
    end if;
    -- after two minutes without its object the row is taken over (an earlier session's waiting row, from before this
    -- change, is taken over the same way and loses its uploader)
    if coalesce(v_file.upload_checked_at, v_file.created_at) > now() - interval '2 minutes' then
      return jsonb_build_object('status', 'busy');
    end if;
  end if;

  -- a fresh path for this attempt; the abandoned one goes to the orphan cleanup once no row uses it
  v_path := p_org::text || '/' || gen_random_uuid()::text;
  update public.files f
     set storage_path = v_path, sha256 = p_sha256, size_bytes = p_size, name = btrim(p_name), uploaded_by = null,
         upload_checked_at = now()
   where f.organization_id = p_org and f.id = v_file.id;
  perform app.quote_pdf_abandon(p_org, v_file.storage_path);
  return jsonb_build_object('status', 'upload', 'path', v_path);
end;
$$;
revoke all on function public.quote_pdf_store(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.quote_pdf_store(uuid, uuid, uuid, bigint, text, text, text) to service_role;


-- body of 20261006021227_in_person_signing.sql
create or replace function public.quote_signed_pdf_store(p_org uuid, p_quote uuid, p_user uuid, p_size bigint, p_sha256 text,
                                                         p_name text, p_path text default null, p_fingerprint text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  -- HEB-07 (690) ב: the language the server rendered this file in (request header x-crm-pdf-locale, set only by our server)
  perform app.pdf_locale_use(app.pdf_locale_header());
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  -- review (high): written for an active owner or admin only, who may also edit the quote (app.quote_pdf_user_may)
  if not found
     or not (exists (select 1 from public.memberships m
                      where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role in ('owner', 'admin'))
             -- SGN-07 (276) א: or the rep who was present at an in-person acceptance, within the hour
             or app.quote_in_person_rep(p_org, p_quote, p_user))
     or not app.quote_pdf_user_may(p_org, p_user, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.quote_signed_pdf_write(p_quote, p_org, p_size, p_sha256, p_name, p_path, p_fingerprint);
end;
$$;
revoke all on function public.quote_signed_pdf_store(uuid, uuid, uuid, bigint, text, text, text, text) from public, anon, authenticated;
grant execute on function public.quote_signed_pdf_store(uuid, uuid, uuid, bigint, text, text, text, text) to service_role;


-- body of 20261006021121_order_pdf_versions.sql
create or replace function public.order_pdf_store(p_org uuid, p_order uuid, p_user uuid, p_size bigint, p_sha256 text, p_name text,
                                                  p_path text default null, p_content_stamp timestamptz default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_file  public.files;
  v_obj   record;
  v_path  text;
begin
  -- HEB-07 (690) ב: the language the server rendered this file in (request header x-crm-pdf-locale, set only by our server)
  perform app.pdf_locale_use(app.pdf_locale_header());
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_size is null or p_size < 1 or p_size > 26214400
     or coalesce(btrim(p_name), '') = '' or char_length(p_name) > 200 or p_name ~ '[/\\]' or lower(p_name) !~ '\.pdf$' then
    raise exception 'invalid PDF details' using errcode = '22023', hint = 'order_pdf:invalid';
  end if;
  select * into v_order from public.orders o where o.organization_id = p_org and o.id = p_order;
  if not found or not app.order_pdf_user_may(p_org, p_user, v_order.deal_id, v_order.contact_id, v_order.company_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- one render at a time per order; the order is read again under the lock, so a change committed meanwhile is seen
  perform pg_advisory_xact_lock(hashtextextended('order_pdf:' || p_order::text, 0));
  select * into v_order from public.orders o where o.organization_id = p_org and o.id = p_order;
  -- the order's current file: its files are one line (files_order_pdf_root, files_one_newer)
  select * into v_file from public.files f
   where f.organization_id = p_org and f.order_id = p_order
     and not exists (select 1 from public.files n where n.organization_id = f.organization_id and n.previous_id = f.id)
     for update;
  if found and v_file.unconfirmed_since is null
     and v_file.order_content_stamp is not distinct from v_order.pdf_content_changed_at then
    -- made from the order's present content: it stays; a stale render that uploaded to its own path is not the file
    if p_path is distinct from v_file.storage_path then
      perform app.quote_pdf_abandon(p_org, p_path);
    end if;
    return jsonb_build_object('status', 'stored', 'file_id', v_file.id);
  end if;
  if v_order.status = 'draft' then
    raise exception 'a draft order has no PDF' using errcode = 'P0001', hint = 'order_pdf:draft';
  end if;
  if v_order.status = 'cancelled' or v_order.customer_deleted_at is not null then
    raise exception 'an order''s PDF is made while it is numbered and not cancelled' using errcode = 'P0001', hint = 'order_pdf:closed';
  end if;
  if not app.org_has_feature(p_org, 'orders') then
    raise exception 'orders are not in the plan' using errcode = 'P0001', hint = 'feature:orders';
  end if;

  if v_file.id is null or v_file.unconfirmed_since is null then
    -- the first file, or (answer (34) ב) a new version after the confirmed current one that was made from older content; only
    -- from a render of the present content
    if p_content_stamp is distinct from v_order.pdf_content_changed_at then
      perform app.quote_pdf_abandon(p_org, p_path);
      return jsonb_build_object('status', 'changed');
    end if;
    -- the triggers set the path and no uploader, check the line and take the quota
    insert into public.files (organization_id, order_id, name, mime_type, size_bytes, unconfirmed_since, sha256, previous_id,
                              order_content_stamp)
    values (p_org, p_order, btrim(p_name), 'application/pdf', p_size, now(), p_sha256, v_file.id, p_content_stamp)
    returning * into v_file;
    update public.files f set upload_checked_at = now() where f.organization_id = p_org and f.id = v_file.id;
    perform app.quote_pdf_abandon(p_org, p_path);
    return jsonb_build_object('status', 'upload', 'path', v_file.storage_path);
  end if;

  if v_file.sha256 = p_sha256 and (p_path is null or p_path = v_file.storage_path) then
    -- the second call of the attempt that holds the row: its own path must hold a PDF of the stated size (the row keeps the
    -- content stamp it was inserted or taken over with)
    select * into v_obj from app.record_file_object(v_file.storage_path);
    if v_obj.present and v_obj.size = v_file.size_bytes and v_obj.mimetype = 'application/pdf' then
      update public.files f set unconfirmed_since = null, upload_checked_at = now()
       where f.organization_id = p_org and f.id = v_file.id;
      return jsonb_build_object('status', 'stored', 'file_id', v_file.id);
    end if;
    if not v_obj.present then
      return jsonb_build_object('status', 'upload', 'path', v_file.storage_path);
    end if;
    -- something else is on the attempt's path: leave it to the cleanup and start a fresh path
  else
    -- another attempt holds the row; a stale caller's own upload is queued for the cleanup
    if p_path is distinct from v_file.storage_path then
      perform app.quote_pdf_abandon(p_org, p_path);
    end if;
    -- after two minutes without its object the row is taken over
    if coalesce(v_file.upload_checked_at, v_file.created_at) > now() - interval '2 minutes' then
      return jsonb_build_object('status', 'busy');
    end if;
  end if;

  -- a fresh path for this attempt, only from a render of the present content; it takes over the row with its own content stamp,
  -- so a takeover never leaves an out-of-date row behind (and never costs an extra version)
  if p_content_stamp is distinct from v_order.pdf_content_changed_at then
    perform app.quote_pdf_abandon(p_org, p_path);
    return jsonb_build_object('status', 'changed');
  end if;
  v_path := p_org::text || '/' || gen_random_uuid()::text;
  update public.files f
     set storage_path = v_path, sha256 = p_sha256, size_bytes = p_size, name = btrim(p_name), uploaded_by = null,
         upload_checked_at = now(), order_content_stamp = p_content_stamp
   where f.organization_id = p_org and f.id = v_file.id;
  perform app.quote_pdf_abandon(p_org, v_file.storage_path);
  return jsonb_build_object('status', 'upload', 'path', v_path);
end;
$$;
revoke all on function public.order_pdf_store(uuid, uuid, uuid, bigint, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.order_pdf_store(uuid, uuid, uuid, bigint, text, text, text, timestamptz) to service_role;


-- body of 20261006021227_in_person_signing.sql
create or replace function public.signature_pdf_store(p_org uuid, p_doc uuid, p_user uuid, p_size bigint, p_sha256 text,
                                                      p_path text default null, p_fingerprint text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  -- HEB-07 (690) ב: the language the server rendered this file in (request header x-crm-pdf-locale, set only by our server)
  perform app.pdf_locale_use(app.pdf_locale_header());
  -- written for an active owner or admin of a writable business with the key only
  if not (exists (select 1 from public.memberships m
                   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role in ('owner', 'admin'))
          -- SGN-07 (276) א: or the rep who was present at an in-person signing, within the hour, who may still edit the record
          or (app.signature_in_person_rep(p_org, p_doc, p_user) and app.signature_pdf_user_may(p_org, p_user, p_doc)))
     or not exists (select 1 from public.signature_documents d where d.organization_id = p_org and d.id = p_doc)
     or not app.org_writable(p_org) or not app.org_has_feature(p_org, 'signatures') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.signature_pdf_write(p_doc, p_org, p_path, p_size, p_sha256, p_fingerprint);
end;
$$;
revoke all on function public.signature_pdf_store(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.signature_pdf_store(uuid, uuid, uuid, bigint, text, text, text) to service_role;


-- ----------------------------------------------------------------------------
-- The two customer writers: the database decides the language, never the visitor (bodies of 021122 / 021212, one line
-- added; 021461's statement_timeout kept)
-- ----------------------------------------------------------------------------

-- body of 20261006021122_quote_signed_pdf.sql
create or replace function public.quote_signed_pdf_public_store(p_token text, p_size bigint, p_sha256 text, p_name text,
                                                                p_path text default null, p_fingerprint text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_quote public.quotes := app.quote_signed_pdf_token_quote(p_token);
begin
  -- HEB-07 (690) ב: the language public.quote_signed_pdf_public answered (quote_public's rule: the live person, else the link's)
  -- (review 3) stored only when our server rendered in that same language
  perform app.pdf_locale_use(app.pdf_locale_agreed(app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null,
                                                                            v_quote.deal_id, app.quote_token_kept_locale(p_token))));
  return app.quote_signed_pdf_write(v_quote.id, v_quote.organization_id, p_size, p_sha256, p_name, p_path, p_fingerprint);
end;
$$;
revoke all on function public.quote_signed_pdf_public_store(text, bigint, text, text, text, text) from public, anon, authenticated;
grant execute on function public.quote_signed_pdf_public_store(text, bigint, text, text, text, text) to service_role;


-- body of 20261006021212_signature_documents.sql
create or replace function public.signature_pdf_public_store(p_token text, p_size bigint, p_sha256 text,
                                                             p_path text default null, p_fingerprint text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_doc public.signature_documents := app.signature_token_document(p_token);
begin
  -- HEB-07 (690) ב: the language public.signature_pdf_public answered (021470)
  -- (review 3) stored only when our server rendered in that same language
  perform app.pdf_locale_use(app.pdf_locale_agreed(app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, v_doc.lead_id,
    v_doc.deal_id, (select l.customer_locale from app.signature_links l where l.document_id = v_doc.id))));
  return app.signature_pdf_write(v_doc.id, v_doc.organization_id, p_path, p_size, p_sha256, p_fingerprint);
end;
$$;
revoke all on function public.signature_pdf_public_store(text, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.signature_pdf_public_store(text, bigint, text, text, text) to service_role;


-- ----------------------------------------------------------------------------
-- The language a remake renders in: the document's kept language ('he' when none was kept: made before this migration)
-- ----------------------------------------------------------------------------
-- the server's read for a member of the business (definer; granted to authenticated for the invoker function below only)
create or replace function app.pdf_kept_locale_of(p_org uuid, p_quote uuid, p_order uuid, p_signature_document uuid)
returns text
language sql stable security definer
set search_path = ''
as $$
  select case when app.is_member(p_org) then
           coalesce((select k.pdf_locale from app.pdf_locales_kept k
                      where k.organization_id = p_org
                        and ((p_quote is not null and k.quote_id = p_quote)
                             or (p_order is not null and k.order_id = p_order)
                             or (p_signature_document is not null and k.signature_document_id = p_signature_document))
                      order by k.kept_at desc
                      limit 1), 'he')
         end
$$;
revoke all on function app.pdf_kept_locale_of(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.pdf_kept_locale_of(uuid, uuid, uuid, uuid) to authenticated;

-- With the person's own session: the language a remake of this quote's PDF as sent, this order's PDF or this signature
-- document's signed PDF is rendered in (one document, which the caller must read; null when it cannot be read)
create or replace function public.pdf_kept_locale(p_org uuid, p_quote uuid default null, p_order uuid default null,
                                                  p_signature_document uuid default null)
returns text
language sql stable security invoker
set search_path = ''
as $$
  select case
           when num_nonnulls(p_quote, p_order, p_signature_document) <> 1 then null
           when p_quote is not null
                and exists (select 1 from public.quotes q where q.organization_id = p_org and q.id = p_quote) then
             app.pdf_kept_locale_of(p_org, p_quote, null, null)
           when p_order is not null
                and exists (select 1 from public.orders o where o.organization_id = p_org and o.id = p_order) then
             app.pdf_kept_locale_of(p_org, null, p_order, null)
           when p_signature_document is not null
                and exists (select 1 from public.signature_documents d
                             where d.organization_id = p_org and d.id = p_signature_document) then
             app.pdf_kept_locale_of(p_org, null, null, p_signature_document)
         end
$$;
revoke all on function public.pdf_kept_locale(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.pdf_kept_locale(uuid, uuid, uuid, uuid) to authenticated;
