-- =============================================================================
-- DOC-11: documents issued directly at the invoice provider are pulled, matched to a customer, or wait "to assign"
-- DOC-12: the history of the first connection (the last 12 months, or another period an owner or admin picks)
-- =============================================================================
-- Owner (270) (1) א: built behind the FAKE provider, hidden on the live site until a real adapter exists; (270) (2) א: the
-- OPS-04 job kinds `documents.pull` and `documents.import` (previous file) under answer (55)'s conditions: ids and codes only
-- in the queue, the worker's two functions pinned by md5 (test 397), an "In use" line in CLAUDE.md.
--
-- * app.invoice_document_pulls (no grants): one row per pull. kind pull (DOC-11, made by pg_cron) | import (DOC-12, made by
--   an owner or admin); the provider; the date range asked for (from_date..to_date, the business's days); the provider's
--   paging cursor; open | done | failed; the job working on it now (job_id, null while it waits for the next run); counts
--   only. One open pull per business and kind.
-- * The worker (src/features/invoicing/pull-handler.ts) calls with the service key only
--   public.invoice_documents_claim(job, lease) and public.invoice_documents_record(job, lease, result) (service_role, the
--   job's LIVE lease only, job row then pull row). The claim re-checks the pull, the provider (app.invoice_provider_usable, the
--   business still connected to the same provider), a writable business and the `documents` key, else ends the pull failed
--   with that code. It answers the provider, the range, the cursor and the page size only: nothing of a customer.
--   The record takes ONE page (at most 100 documents) the provider answered and, for each, as the server (the JWT claims set
--   aside and restored, as invoice_issue_record does), under a per-document advisory lock (a pull and an import racing for
--   one document: the loser answers `known`):
--     - skips a document already here (accounting_documents_provider_once, or an inbox row of the same provider id), one this
--       system asked the provider for (its provider id, or the provider's `request_ref` = the id of an invoice issue request
--       of this business: invoice.issue records those), and one whose type and number this business already recorded by
--       hand (DOC-01; accounting_documents_number_once): never a second copy;
--     - records it on the ONE live contact it matches (app.invoice_document_match: our ref "contact:<id>" the document was
--       issued with, else the provider's customer id kept by DOC-13, else a unique billing tax id, else a unique email, else a
--       unique phone; a step with two or more contacts stops the match, the safe side), as accounting_documents with
--       provider / provider_document_id (server only, unique per business: a document is taken once);
--     - else keeps it in public.invoice_document_inbox ("לשיוך"), with the provider's customer name, tax id, email and phone
--       ONLY to let a person find the customer; 2,000 open rows per business at most. A full list stops the page at the
--       document that did not fit: the pull keeps its range and cursor (`paused_at`), the owners and admins are told once,
--       and the next pg_cron run after the list has room reads the page again (what it took answers `known`); nothing is
--       lost. A document too malformed to take is counted (`invalid`) and logged in app.platform_log by its provider id only.
--   A page with a next cursor queues the next page as a new job of the same kind and pull (ids only). A run takes at most 20
--   pages (2,000 documents), a history import's 200 (20,000); then the pull keeps its range and cursor, waits, and the next
--   pg_cron run continues it (no gap). A provider failure that may be retried waits for the queue's next try; a final one, or
--   the last try, ends the pull failed. When a pull ends with documents to assign, the active owners and admins get the
--   30-day reminder (below); a failed import tells them once, so they can start it again.
-- * Owner (472) ג: documents of the HISTORY import are all recorded and marked by the server-only
--   `accounting_documents.imported_at` (no client grant); the next file keeps them out of debt (BAL-02's kept totals and card),
--   aging (BAL-03), the collection screen and reminders (COL-01, COL-04, COL-07), promises, the money waiting and the daily
--   summary's debt count, and the "debt overdue" automation trigger; the ledger and the statement still list them. Owners and
--   admins (by role) clear the mark on one document (public.accounting_document_imported_clear, audited) to bring it into debt.
--   An import's inserts are also marked as automation (`app.automation_running` 'on'), so 12 months of documents run no
--   "document recorded" automation. Documents of the PERIODIC pull are ordinary documents: no mark, the due date by the usual
--   rule (the provider's, else the customer's terms, DOC-01), and they run automations. No document is ever emailed: DOC-15's
--   trigger sends only for an invoice issue request. The audit names who recorded: the importer, or the person who assigned
--   (the entries' actor is written explicitly, as invoice_issue_record does).
-- * Owner (473) ג: a document may be recorded on a company with no contact (accounting_documents_company_shape is relaxed;
--   reading follows the company, as an opening balance's). A provider document whose customer matches ONE company is recorded
--   on it; a match must be one record of either kind, else the document waits to be assigned.
-- * The race with invoice.issue (accepted, documented): a pull can read a document the provider issued for a live invoice issue
--   request before invoice_issue_record has run, when the adapter does not hand back `request_ref`. The pull then records it
--   (or keeps it to assign) and the issue's own record hits accounting_documents_provider_once: the request ends `unrecorded`
--   with `cannot_record`, and the requester and owners/admins are told to check at the provider. The pulled copy has none of
--   the request's lines, source links (deal, quote, order) or credit reason; a credit request keeps reserving its amount until
--   someone marks it `checked`, and the hand-credit cap (app.invoice_credit_hand_room) does not count the pulled credit. A real
--   adapter should hand back `request_ref` (the fake does), which closes the race.
-- * A real adapter (none yet) must bind the provider credentials it uses to ONE business, as CAP-11 binds a Meta page: the
--   same provider account connected by two businesses must never pull one business's documents into the other.
-- * pg_cron `crm-invoice-documents-pull` (hourly :53, app.queue_invoice_document_pulls): continues the waiting pulls and
--   imports, sends the 30-day reminders, then every connected, writable business with the key, while a worker asked for
--   `documents.pull` in the last day, at most one pull an hour: from the day before the last done pull's last day, never before
--   the day of the connection; the first pull of a connection from the connection's day (both in the business's zone):
--   history before it comes only through DOC-12's import; to today; 200 businesses a run. pg_cron `crm-invoice-documents-stale` (hourly :23,
--   app.invoice_document_pulls_sweep) ends an open pull whose job is gone, ended or dead (`job_ended`) or that made no progress
--   for 6 hours (`stale`), so the periodic pull resumes and a failed import may start again.
-- * The inbox: public.invoice_document_inbox (owner (475) א: whoever records documents, app.can_record_documents, with the
--   key: app.invoice_inbox_reader; no client writes; not audited, so the provider's customer details never enter audit_log).
--   Owner (474) ג: the details are kept until the row is handled; a `system` notice with the waiting count goes to the active
--   owners and admins at most once per business every 30 days (app.invoice_inbox_reminders). public.invoice_document_assign
--   (definer: the same people, a writable business; a live contact or company the person reads, app.document_caller_reads)
--   records the document there (the person is its recorder) and clears the row's details (only the document link stays);
--   public.invoice_document_dismiss needs a reason (1..500), keeps it on the row, clears the details and writes one audit
--   entry `invoice_document_dismiss` with the reason (owner (475) א). Assigning a row an import kept runs no automation,
--   as the import does. A purge of a contact, a lead or a company (the step before a privacy erasure) clears the details of
--   open rows holding one of its tax ids, emails or phones (plain columns; the phone normalized when the row was made).
-- * DOC-12: public.invoice_documents_import_start(org, months) (definer; owners and admins of a writable business with the
--   key, connected to a usable provider; months 1..84, default 12) makes the history import: it ends the day before the
--   connection's day (the business's zone), and the first periodic pull of the connection starts on that day, so they never
--   overlap and leave no gap; only a document dated up to the import's last day carries the imported mark; it makes the
--   business's ONE history import of that provider (a failed one may start again; an open or done one answers
--   invoice_import:exists). public.invoice_documents_sync_status (definer; the inbox's readers) feeds the settings card: the
--   last pull, the import and the open inbox count, counts only.
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- 1. The pulls (server only), the imported mark, documents on a company, who reads the inbox
-- ----------------------------------------------------------------------------
create table if not exists app.invoice_document_pulls (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  kind             text not null check (kind in ('pull', 'import')),
  provider         text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  from_date        date not null,
  to_date          date not null,
  cursor           text check (cursor is null or char_length(cursor) between 1 and 500),
  status           text not null default 'open' check (status in ('open', 'done', 'failed')),
  job_id           uuid,
  pages            integer not null default 0 check (pages >= 0),
  run_pages        integer not null default 0 check (run_pages >= 0),
  fetched          integer not null default 0 check (fetched >= 0),
  recorded         integer not null default 0 check (recorded >= 0),
  to_assign        integer not null default 0 check (to_assign >= 0),
  skipped          integer not null default 0 check (skipped >= 0),
  -- review item 3: provider documents too malformed to take (each logged by its provider id only), counted
  invalid          integer not null default 0 check (invalid >= 0),
  -- review item 3: the "to assign" list was full; the pull keeps its range and cursor and continues once there is room
  paused_at        timestamptz,
  -- delta review: the owners and admins were told of a pause of this pull (once per pull, however often it pauses)
  pause_noticed_at timestamptz,
  -- delta review: the provider ids this pull took (recorded or listed) on a page that then paused; the re-read of that page
  -- does not count them again as skipped
  paused_taken     text[],
  error_code       text check (error_code is null or error_code ~ '^[a-z][a-z0-9_:]{0,63}$'),
  requested_by     uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  progress_at      timestamptz not null default now(),
  finished_at      timestamptz,
  unique (organization_id, id),
  constraint invoice_document_pulls_range check (from_date <= to_date),
  constraint invoice_document_pulls_end check ((status = 'open') = (finished_at is null))
);
-- the columns of the review rounds, also where the table already exists
alter table app.invoice_document_pulls add column if not exists invalid integer not null default 0 check (invalid >= 0);
alter table app.invoice_document_pulls add column if not exists paused_at timestamptz;
alter table app.invoice_document_pulls add column if not exists pause_noticed_at timestamptz;
alter table app.invoice_document_pulls add column if not exists paused_taken text[];
create unique index if not exists invoice_document_pulls_open_once
  on app.invoice_document_pulls (organization_id, kind) where status = 'open';
create index if not exists invoice_document_pulls_org_idx on app.invoice_document_pulls (organization_id, kind, created_at desc);
create index if not exists invoice_document_pulls_job_idx on app.invoice_document_pulls (job_id) where job_id is not null;
alter table app.invoice_document_pulls enable row level security;
revoke all on app.invoice_document_pulls from public, anon, authenticated, service_role;

-- owner (474) ג: the waiting-documents reminder, at most once per business every 30 days
create table if not exists app.invoice_inbox_reminders (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  sent_at          timestamptz not null
);
alter table app.invoice_inbox_reminders enable row level security;
revoke all on app.invoice_inbox_reminders from public, anon, authenticated, service_role;

-- owner (472) ג: a document of the history import (server only: no client grant writes it; cleared by an owner or admin)
alter table public.accounting_documents add column if not exists imported_at timestamptz;
comment on column public.accounting_documents.imported_at is
  'DOC-12, owner (472) ג: imported with the provider''s history; kept out of debt, aging, collection and debt automations until an owner or admin clears it.';
-- owner (473) ג: every type may be recorded on a company with no contact (an opening balance's rule, accounting_documents_opening_shape,
-- stays). The constraint is replaced, not only dropped, so a test that re-runs an older migration brings this one back
-- (rerunClosure follows `add constraint` by name); a document on a company is on no deal (true of every stored row: before this
-- only opening balances had a company, and they never have a deal). Added not valid here and validated by the next file
-- (RVW-136: never under this file's lock).
alter table public.accounting_documents drop constraint if exists accounting_documents_company_shape;
alter table public.accounting_documents add constraint accounting_documents_company_shape check (company_id is null or deal_id is null) not valid;

-- The inbox's readers and resolvers (owner (475) א): whoever records documents, with the `documents` key.
create or replace function app.invoice_inbox_reader(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.can_record_documents(p_org), false) and app.org_has_feature(p_org, 'documents');
$$;
revoke all on function app.invoice_inbox_reader(uuid) from public, anon;
grant execute on function app.invoice_inbox_reader(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 2. The "to assign" list
-- ----------------------------------------------------------------------------
create table if not exists public.invoice_document_inbox (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations (id) on delete cascade,
  provider              text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  provider_document_id  text not null check (char_length(provider_document_id) between 1 and 200 and provider_document_id = btrim(provider_document_id)),
  doc_type              text not null check (doc_type in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_invoice', 'proforma')),
  number                text not null check (char_length(number) between 1 and 40 and number = btrim(number)),
  doc_date              date not null,
  due_date              date,
  amount_agorot         bigint not null check (amount_agorot between 0 and 1000000000000),
  net_agorot            bigint,
  vat_agorot            bigint,
  vat_rate_bp           integer,
  allocation_number     text check (allocation_number is null or allocation_number ~ '^[0-9]{1,20}$'),
  currency              text not null default 'ILS' check (currency = 'ILS'),
  -- the provider's customer, ONLY to let a person find who it is; kept until handled (owner (474) ג), cleared when assigned or
  -- dismissed, or when a contact holding the same address is purged
  customer_name         text check (customer_name is null or char_length(customer_name) between 1 and 200),
  customer_tax_id       text check (customer_tax_id is null or customer_tax_id ~ '^[0-9]{1,20}$'),
  customer_email        text check (customer_email is null or char_length(customer_email) between 3 and 254),
  customer_phone        text check (customer_phone is null or char_length(customer_phone) between 3 and 40),
  -- review item 5: customer_phone normalized when the row is made (app.invoice_inbox_phone), for the purge's plain comparison
  customer_phone_e164   text,
  pull_id               uuid,
  status                text not null default 'open' check (status in ('open', 'assigned', 'dismissed')),
  -- owner (475) א: why it was dismissed (1..500)
  dismiss_reason        text check (dismiss_reason is null or char_length(dismiss_reason) between 1 and 500),
  document_id           uuid,
  resolved_by           uuid references auth.users (id) on delete set null,
  resolved_at           timestamptz,
  details_cleared_at    timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, provider, provider_document_id),
  constraint invoice_document_inbox_document_fk foreign key (organization_id, document_id)
    references public.accounting_documents (organization_id, id) on delete set null (document_id),
  constraint invoice_document_inbox_vat_shape check ((net_agorot is null) = (vat_agorot is null)
    and (net_agorot is null or (net_agorot >= 0 and vat_agorot >= 0 and net_agorot + vat_agorot = amount_agorot))
    and (vat_rate_bp is null or (net_agorot is not null and vat_rate_bp between 0 and 10000))),
  constraint invoice_document_inbox_resolved check ((status = 'open') = (resolved_at is null)),
  constraint invoice_document_inbox_dismissed check ((status = 'dismissed') = (dismiss_reason is not null)),
  constraint invoice_document_inbox_cleared check (status = 'open' and details_cleared_at is null
    or (customer_name is null and customer_tax_id is null and customer_email is null and customer_phone is null
        and customer_phone_e164 is null))
);
comment on table public.invoice_document_inbox is
  'DOC-11: documents the invoice provider holds that matched no customer, waiting for a person to assign them. Server-written.';
alter table public.invoice_document_inbox add column if not exists customer_phone_e164 text;
create index if not exists invoice_document_inbox_document_idx on public.invoice_document_inbox (organization_id, document_id);
create index if not exists invoice_document_inbox_open_idx on public.invoice_document_inbox (organization_id, created_at) where status = 'open';
-- a purge's lookups (review items 5 and 8): plain columns of the rows that still hold details
create index if not exists invoice_document_inbox_tax_idx on public.invoice_document_inbox (organization_id, customer_tax_id)
  where details_cleared_at is null and customer_tax_id is not null;
create index if not exists invoice_document_inbox_email_idx on public.invoice_document_inbox (organization_id, customer_email)
  where details_cleared_at is null and customer_email is not null;
create index if not exists invoice_document_inbox_phone_idx on public.invoice_document_inbox (organization_id, customer_phone_e164)
  where details_cleared_at is null and customer_phone_e164 is not null;

create or replace trigger invoice_document_inbox_touch before insert or update on public.invoice_document_inbox
  for each row execute function app.touch_row();

alter table public.invoice_document_inbox enable row level security;
revoke all on public.invoice_document_inbox from anon, authenticated;
grant select on public.invoice_document_inbox to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'invoice_document_inbox'
                   and policyname = 'invoice_document_inbox_select') then
    create policy invoice_document_inbox_select on public.invoice_document_inbox for select to authenticated
      using (app.invoice_inbox_reader(organization_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 3. One provider document: its shape, its customer, its place (no grants: the definers below ask them)
-- ----------------------------------------------------------------------------
-- A text field of the provider's, cleaned: control characters removed, trimmed, cut; empty = null.
create or replace function app.invoice_document_text(p_value jsonb, p_max integer) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(left(btrim(regexp_replace(p_value #>> '{}', '[[:cntrl:]]', '', 'g')), p_max), '')
   where jsonb_typeof(p_value) = 'string';
$$;
revoke all on function app.invoice_document_text(jsonb, integer) from public, anon, authenticated, service_role;

-- The document as the worker hands it on (pull-handler.ts providerDocumentJson): null when it is not of the contract's shape.
-- Answers the cleaned fields, ready to insert.
create or replace function app.invoice_document_shape(p_doc jsonb) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_type text;
  v_id text;
  v_number text;
  v_date date;
  v_due date;
  v_total bigint;
  v_net bigint;
  v_vat bigint;
  v_rate integer;
  v_alloc text;
  v_customer jsonb;
  v_tax text;
  v_email text;
begin
  if p_doc is null or jsonb_typeof(p_doc) <> 'object' then
    return null;
  end if;
  v_type := p_doc ->> 'type';
  if v_type is null or v_type not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_invoice', 'proforma') then
    return null;
  end if;
  v_id := btrim(p_doc ->> 'provider_document_id');
  v_number := btrim(p_doc ->> 'number');
  if jsonb_typeof(p_doc -> 'provider_document_id') <> 'string' or v_id is null or char_length(v_id) not between 1 and 200
     or jsonb_typeof(p_doc -> 'number') <> 'string' or v_number is null or char_length(v_number) not between 1 and 40
     or v_number ~ '[[:cntrl:]]' or v_id ~ '[[:cntrl:]]' then
    return null;
  end if;
  if coalesce(p_doc ->> 'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or jsonb_typeof(p_doc -> 'total_agorot') <> 'number' then
    return null;
  end if;
  begin
    v_date := (p_doc ->> 'date')::date;
    v_total := (p_doc ->> 'total_agorot')::bigint;
    if p_doc ? 'due_date' and jsonb_typeof(p_doc -> 'due_date') = 'string' then
      if (p_doc ->> 'due_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        return null;
      end if;
      v_due := (p_doc ->> 'due_date')::date;
    end if;
    if jsonb_typeof(p_doc -> 'net_agorot') = 'number' and jsonb_typeof(p_doc -> 'vat_agorot') = 'number' then
      v_net := (p_doc ->> 'net_agorot')::bigint;
      v_vat := (p_doc ->> 'vat_agorot')::bigint;
      if jsonb_typeof(p_doc -> 'rate_bp') = 'number' then
        v_rate := (p_doc ->> 'rate_bp')::integer;
      end if;
    end if;
  exception when others then
    return null;
  end;
  if v_date < date '1990-01-01' or v_date > current_date + 1 or v_total < 0 or v_total > 1000000000000 then
    return null;
  end if;
  -- a due date only where DOC-01 takes one (a tax invoice or proforma, on or after its date); else it is dropped
  if v_due is not null and (v_type not in ('tax_invoice', 'proforma') or v_due < v_date) then
    v_due := null;
  end if;
  -- a VAT split that does not add up, or a receipt's, is dropped (the total stands)
  if v_net is not null and (v_type = 'receipt' or v_net < 0 or v_vat < 0 or v_net + v_vat <> v_total) then
    v_net := null; v_vat := null; v_rate := null;
  end if;
  if v_rate is not null and v_rate not between 0 and 10000 then
    v_rate := null;
  end if;
  if jsonb_typeof(p_doc -> 'allocation_number') = 'string' and v_type in ('tax_invoice', 'tax_invoice_receipt')
     and (p_doc ->> 'allocation_number') ~ '^[0-9]{1,20}$' then
    v_alloc := p_doc ->> 'allocation_number';
  end if;
  v_customer := case when jsonb_typeof(p_doc -> 'customer') = 'object' then p_doc -> 'customer' else '{}'::jsonb end;
  v_tax := regexp_replace(coalesce(app.invoice_document_text(v_customer -> 'tax_id', 40), ''), '[^0-9]', '', 'g');
  v_email := lower(app.invoice_document_text(v_customer -> 'email', 254));
  return jsonb_build_object(
    'provider_document_id', v_id, 'type', v_type, 'number', v_number, 'date', v_date, 'due_date', v_due,
    'total_agorot', v_total, 'net_agorot', v_net, 'vat_agorot', v_vat, 'rate_bp', v_rate, 'allocation_number', v_alloc,
    'request_ref', case when jsonb_typeof(p_doc -> 'request_ref') = 'string' then left(p_doc ->> 'request_ref', 200) end,
    'customer_ref', app.invoice_document_text(v_customer -> 'ref', 200),
    'provider_customer_id', app.invoice_document_text(v_customer -> 'provider_customer_id', 200),
    'name', app.invoice_document_text(v_customer -> 'name', 200),
    'tax_id', case when v_tax ~ '^[0-9]{1,20}$' then v_tax end,
    'email', case when char_length(v_email) between 3 and 254 and v_email ~ '^[^@[:space:]]+@[^@[:space:]]+$' then v_email end,
    'phone', case when char_length(app.invoice_document_text(v_customer -> 'phone', 40)) >= 3
                  then app.invoice_document_text(v_customer -> 'phone', 40) end);
end;
$$;
revoke all on function app.invoice_document_shape(jsonb) from public, anon, authenticated, service_role;

-- The ONE live customer a provider document belongs to: 'contact:<id>', 'company:<id>' (owner (473) ג), or null. Each step in
-- turn, contacts and companies together; a step that finds two or more records stops the match (null: a person assigns it),
-- the safe side.
create or replace function app.invoice_document_match(p_org uuid, p_provider text, p_doc jsonb) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_hits text[];
  v_ref text := p_doc ->> 'customer_ref';
  v_phone text;
begin
  -- 1. our own ref, as a document this system's customer upsert (DOC-13) made it
  if v_ref ~ '^(contact|company):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select array_agg(x) into v_hits from (
      select 'contact:' || c.id::text as x from public.contacts c
       where v_ref like 'contact:%' and c.organization_id = p_org and c.id = substr(v_ref, 9)::uuid and c.deleted_at is null
      union all
      select 'company:' || c.id::text from public.companies c
       where v_ref like 'company:%' and c.organization_id = p_org and c.id = substr(v_ref, 9)::uuid and c.deleted_at is null) y;
    if cardinality(v_hits) = 1 then
      return v_hits[1];
    end if;
  end if;
  -- 2. the provider's customer id DOC-13 keeps for a contact or a company of ours
  if p_doc ->> 'provider_customer_id' is not null then
    select array_agg(distinct x) into v_hits from (
      select 'contact:' || c.id::text as x
        from app.invoice_provider_customers k
        join public.contacts c on c.organization_id = k.organization_id and c.id = k.contact_id and c.deleted_at is null
       where k.organization_id = p_org and k.provider = p_provider and k.provider_customer_id = p_doc ->> 'provider_customer_id'
      union all
      select 'company:' || c.id::text
        from app.invoice_provider_customers k
        join public.companies c on c.organization_id = k.organization_id and c.id = k.company_id and c.deleted_at is null
       where k.organization_id = p_org and k.provider = p_provider and k.provider_customer_id = p_doc ->> 'provider_customer_id') y;
    if cardinality(v_hits) = 1 then
      return v_hits[1];
    elsif cardinality(v_hits) > 1 then
      return null;
    end if;
  end if;
  -- 3. the tax id (a contact's billing tax id, a company's tax id)
  if p_doc ->> 'tax_id' is not null then
    select array_agg(x) into v_hits from (
      select 'contact:' || c.id::text as x from public.contacts c
       where c.organization_id = p_org and c.deleted_at is null and c.billing_tax_id = p_doc ->> 'tax_id'
      union all
      select 'company:' || c.id::text from public.companies c
       where c.organization_id = p_org and c.deleted_at is null and c.tax_id = p_doc ->> 'tax_id') y;
    if cardinality(v_hits) = 1 then
      return v_hits[1];
    elsif cardinality(v_hits) > 1 then
      return null;
    end if;
  end if;
  -- 4. the email (a contact's primary or further one, CON-01; a company's)
  if p_doc ->> 'email' is not null then
    select array_agg(distinct x) into v_hits from (
      select 'contact:' || c.id::text as x from public.contacts c
       where c.organization_id = p_org and c.deleted_at is null and lower(btrim(c.email)) = p_doc ->> 'email'
      union all
      select 'contact:' || c.id::text from public.contact_channels ch
        join public.contacts c on c.organization_id = ch.organization_id and c.id = ch.contact_id and c.deleted_at is null
       where ch.organization_id = p_org and ch.kind = 'email' and lower(btrim(ch.value)) = p_doc ->> 'email'
      union all
      select 'company:' || c.id::text from public.companies c
       where c.organization_id = p_org and c.deleted_at is null and lower(btrim(c.email)) = p_doc ->> 'email') y;
    if cardinality(v_hits) = 1 then
      return v_hits[1];
    elsif cardinality(v_hits) > 1 then
      return null;
    end if;
  end if;
  -- 5. the phone, normalized as ours is (CON-01)
  if p_doc ->> 'phone' is not null then
    v_phone := app.invoice_inbox_phone(p_doc ->> 'phone');
    if v_phone is not null then
      select array_agg(distinct x) into v_hits from (
        select 'contact:' || c.id::text as x from public.contacts c
         where c.organization_id = p_org and c.deleted_at is null and c.phone_e164 = v_phone
        union all
        select 'contact:' || c.id::text from public.contact_channels ch
          join public.contacts c on c.organization_id = ch.organization_id and c.id = ch.contact_id and c.deleted_at is null
         where ch.organization_id = p_org and ch.kind = 'phone' and ch.value_e164 = v_phone
        union all
        select 'company:' || c.id::text from public.companies c
         where c.organization_id = p_org and c.deleted_at is null and c.phone_e164 = v_phone) y;
      if cardinality(v_hits) = 1 then
        return v_hits[1];
      end if;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_document_match(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- The insert of a provider document on a contact, as the server. The caller has set the JWT claims aside (no person: DOC-02's
-- triggers take the provider fields only from the server) and `app.invoice_document_pull` 'on'. p_by = its recorder.
-- A phone as the provider wrote it, normalized as ours is (CON-01); null when it cannot be read.
create or replace function app.invoice_inbox_phone(p_value text) returns text
language plpgsql stable
set search_path = ''
as $$
begin
  return app.normalize_phone(p_value);
exception when others then
  return null;
end;
$$;
revoke all on function app.invoice_inbox_phone(text) from public, anon, authenticated, service_role;

-- The insert of a provider document on a contact or a company, as the server. The caller has set the JWT claims aside (no
-- person: DOC-02's triggers take the provider fields only from the server). The due date is the provider's, else the usual
-- rule (DOC-01: the customer's terms); a history import's document carries the imported mark (owner (472) ג). p_by = its
-- recorder, also named as the actor of its audit entry.
create or replace function app.invoice_document_insert(p_org uuid, p_provider text, p_doc jsonb, p_customer text, p_by uuid,
                                                       p_imported boolean)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_customer is null or p_customer !~ '^(contact|company):[0-9a-f-]{36}$' then
    raise exception 'a document goes on a contact or a company' using errcode = '22023';
  end if;
  insert into public.accounting_documents
    (organization_id, contact_id, company_id, doc_type, number, doc_date, amount_agorot, due_date, allocation_number, net_agorot,
     vat_agorot, vat_rate_bp, provider, provider_document_id, imported_at, created_by)
  values
    (p_org, case when p_customer like 'contact:%' then substr(p_customer, 9)::uuid end,
     case when p_customer like 'company:%' then substr(p_customer, 9)::uuid end,
     p_doc ->> 'type', p_doc ->> 'number', (p_doc ->> 'date')::date, (p_doc ->> 'total_agorot')::bigint,
     (p_doc ->> 'due_date')::date, p_doc ->> 'allocation_number', (p_doc ->> 'net_agorot')::bigint,
     (p_doc ->> 'vat_agorot')::bigint, (p_doc ->> 'rate_bp')::integer, p_provider, p_doc ->> 'provider_document_id',
     case when p_imported then now() end, p_by)
  returning id into v_id;
  if p_by is not null then
    update public.audit_log a
       set actor_id = p_by
     where a.organization_id = p_org and a.actor_id is null and a.created_at = now()
       and a.entity_type = 'accounting_documents' and a.entity_id = v_id;
  end if;
  return v_id;
end;
$$;
revoke all on function app.invoice_document_insert(uuid, text, jsonb, text, uuid, boolean) from public, anon, authenticated, service_role;

-- One provider document's lock: a pull and an import (or an assign) never take the same document at once.
create or replace function app.invoice_document_lock(p_org uuid, p_provider text, p_id text) returns void
language sql volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('invoice_document:' || p_org::text || ':' || p_provider || ':' || p_id, 0));
$$;
revoke all on function app.invoice_document_lock(uuid, text, text) from public, anon, authenticated, service_role;

-- One document of a page: recorded | to_assign | known | issued_here | number_taken | inbox_full | invalid. Never raises but
-- a deadlock or a serialization failure (the record's queue tries again). p_imported_until: a history import's last day
-- (null for a periodic pull); only a document dated on or before it carries the imported mark (review item 2: a current
-- document never does, whatever the provider answers).
create or replace function app.invoice_document_take(p_org uuid, p_provider text, p_pull uuid, p_raw jsonb, p_by uuid,
                                                     p_imported_until date)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc jsonb := app.invoice_document_shape(p_raw);
  v_customer text;
  v_constraint text;
begin
  if v_doc is null then
    return 'invalid';
  end if;
  perform app.invoice_document_lock(p_org, p_provider, v_doc ->> 'provider_document_id');
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.provider = p_provider and d.provider_document_id = v_doc ->> 'provider_document_id')
     or exists (select 1 from public.invoice_document_inbox i
                 where i.organization_id = p_org and i.provider = p_provider and i.provider_document_id = v_doc ->> 'provider_document_id') then
    return 'known';
  end if;
  -- a document this system asked for: invoice.issue records it (or tells the people to check at the provider)
  if exists (select 1 from app.invoice_issue_requests r
              where r.organization_id = p_org
                and (r.provider_document_id = v_doc ->> 'provider_document_id' or r.id::text = v_doc ->> 'request_ref')) then
    return 'issued_here';
  end if;
  -- the same type and number recorded by hand already (DOC-01): never a second copy
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.doc_type = v_doc ->> 'type' and d.number = v_doc ->> 'number') then
    return 'number_taken';
  end if;
  v_customer := app.invoice_document_match(p_org, p_provider, v_doc);
  if v_customer is not null then
    begin
      perform app.invoice_document_insert(p_org, p_provider, v_doc, v_customer, p_by,
                                          coalesce((v_doc ->> 'date')::date <= p_imported_until, false));
      return 'recorded';
    exception
      when deadlock_detected or serialization_failure then raise;
      when unique_violation then
        -- someone recorded it (or its type and number) meanwhile: never a second copy, never an inbox row
        get stacked diagnostics v_constraint = constraint_name;
        return case when v_constraint = 'accounting_documents_number_once' then 'number_taken' else 'known' end;
      when others then
        -- the customer's document refused (a rule of DOC-01/02): the person assigns it instead
        null;
    end;
  end if;
  if (select count(*) from public.invoice_document_inbox i where i.organization_id = p_org and i.status = 'open') >= 2000 then
    return 'inbox_full';
  end if;
  insert into public.invoice_document_inbox
    (organization_id, provider, provider_document_id, doc_type, number, doc_date, due_date, amount_agorot, net_agorot,
     vat_agorot, vat_rate_bp, allocation_number, customer_name, customer_tax_id, customer_email, customer_phone,
     customer_phone_e164, pull_id)
  values
    (p_org, p_provider, v_doc ->> 'provider_document_id', v_doc ->> 'type', v_doc ->> 'number', (v_doc ->> 'date')::date,
     (v_doc ->> 'due_date')::date, (v_doc ->> 'total_agorot')::bigint, (v_doc ->> 'net_agorot')::bigint,
     (v_doc ->> 'vat_agorot')::bigint, (v_doc ->> 'rate_bp')::integer, v_doc ->> 'allocation_number', v_doc ->> 'name',
     v_doc ->> 'tax_id', v_doc ->> 'email', v_doc ->> 'phone', app.invoice_inbox_phone(v_doc ->> 'phone'), p_pull)
  on conflict (organization_id, provider, provider_document_id) do nothing;
  return case when found then 'to_assign' else 'known' end;
end;
$$;
revoke all on function app.invoice_document_take(uuid, text, uuid, jsonb, uuid, date) from public, anon, authenticated, service_role;

-- Owner (474) ג: documents wait to be assigned: one notice with the waiting count to the active owners and admins, at most
-- once per business every 30 days (app.invoice_inbox_reminders). Never raises.
create or replace function app.invoice_document_inbox_remind(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_waiting integer;
begin
  select count(*) into v_waiting from public.invoice_document_inbox i where i.organization_id = p_org and i.status = 'open';
  if v_waiting = 0 then
    return;
  end if;
  insert into app.invoice_inbox_reminders as r (organization_id, sent_at)
  values (p_org, now())
  on conflict (organization_id) do update set sent_at = excluded.sent_at
   where r.sent_at < now() - interval '30 days';
  if not found then
    return;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, m.user_id, 'system', 'מסמכים מספק החשבוניות מחכים לשיוך',
         v_waiting::text || ' מסמכים שהופקו אצל ספק החשבוניות מחכים לשיוך. אפשר לשייך אותם במסמכים > לשיוך.',
         'invoice_inbox', p_org
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
exception when others then
  raise warning 'invoice inbox notice not sent (%): %', p_org, sqlstate;
end;
$$;
revoke all on function app.invoice_document_inbox_remind(uuid) from public, anon, authenticated, service_role;

-- Review item 3: the "to assign" list is full: the pull stops where it is (its cursor and range are kept, nothing on the page
-- after the document that did not fit is read), waits, and continues once the list has room (app.queue_invoice_document_pulls).
-- The active owners and admins are told once per pull (delta review: a pull that pauses again after a resume tells no one
-- again). The caller holds the pull row.
create or replace function app.invoice_document_pull_pause(p_pull uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_pull app.invoice_document_pulls;
begin
  update app.invoice_document_pulls p set paused_at = now(), job_id = null, progress_at = now()
   where p.id = p_pull and p.status = 'open'
   returning * into v_pull;
  -- delta review: told once per pull, never again when the same pull pauses after a resume
  if v_pull.id is null or v_pull.pause_noticed_at is not null then
    return;
  end if;
  begin
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select v_pull.organization_id, m.user_id, 'system', 'קליטת המסמכים מספק החשבוניות עצרה',
           'רשימת המסמכים לשיוך מלאה (2,000). אחרי שתשייכו מסמכים או תסירו אותם מהרשימה, הקליטה תמשיך מאותו מקום.',
           'invoice_inbox', v_pull.organization_id
      from public.memberships m
     where m.organization_id = v_pull.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
    -- stamped only once the notice is in (same transaction): a failed notice leaves it null, so a later pause tells
    update app.invoice_document_pulls p set pause_noticed_at = now() where p.id = v_pull.id;
  exception when others then
    raise warning 'invoice pull pause notice not sent (%): %', v_pull.organization_id, sqlstate;
  end;
end;
$$;
revoke all on function app.invoice_document_pull_pause(uuid) from public, anon, authenticated, service_role;

-- Review item 3: a provider document too malformed to take is counted on its pull and logged by its provider id only (when
-- that id is itself a plain code; else no id): nothing of the customer, the amounts or the number. Never raises.
create or replace function app.invoice_document_invalid_log(p_org uuid, p_pull uuid, p_raw jsonb) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  v_id := case when jsonb_typeof(p_raw) = 'object' and jsonb_typeof(p_raw -> 'provider_document_id') = 'string'
                    and p_raw ->> 'provider_document_id' ~ '^[A-Za-z0-9_.:-]{1,64}$'
               then p_raw ->> 'provider_document_id' end;
  insert into app.platform_log (actor_id, action, organization_id, details)
  values (null, 'invoice_documents.invalid', p_org, jsonb_build_object('pull_id', p_pull, 'provider_document_id', v_id));
exception when others then
  raise warning 'invoice document invalid line not written (%): %', p_org, sqlstate;
end;
$$;
revoke all on function app.invoice_document_invalid_log(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function app.invoice_document_pull_pages(p_kind text) returns integer
language sql immutable
set search_path = ''
as $$ select case when p_kind = 'import' then 200 else 20 end $$;
revoke all on function app.invoice_document_pull_pages(text) from public, anon, authenticated, service_role;

-- Why a pull's business cannot take documents now, or null.
create or replace function app.invoice_document_pull_refusal(p_pull app.invoice_document_pulls) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when not app.invoice_provider_usable(p_pull.provider) then 'invoice:provider'
    when app.invoice_provider_of(p_pull.organization_id) is distinct from p_pull.provider then 'invoice:not_connected'
    when not app.org_writable(p_pull.organization_id) then 'org_not_writable'
    when not app.org_has_feature(p_pull.organization_id, 'documents') then 'feature:documents'
  end;
$$;
revoke all on function app.invoice_document_pull_refusal(app.invoice_document_pulls) from public, anon, authenticated, service_role;

-- A pull ends failed with a code: the inbox notice for what it kept, and a failed import tells the owners and admins once
-- (so they can start it again). The caller holds the pull row.
create or replace function app.invoice_document_pull_fail(p_pull uuid, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_pull app.invoice_document_pulls;
begin
  update app.invoice_document_pulls p set status = 'failed', error_code = p_code, finished_at = now(), job_id = null
   where p.id = p_pull and p.status = 'open'
   returning * into v_pull;
  if v_pull.id is null then
    return;
  end if;
  perform app.invoice_document_inbox_remind(v_pull.organization_id);
  if v_pull.kind = 'import' then
    begin
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_pull.organization_id, m.user_id, 'system', 'קליטת המסמכים הקודמים מספק החשבוניות נעצרה',
             'הקליטה לא הסתיימה. אפשר להתחיל אותה שוב בהגדרות > ספק חשבוניות; מסמכים שכבר נקלטו לא ייקלטו פעמיים.',
             'invoice_provider', v_pull.organization_id
        from public.memberships m
       where m.organization_id = v_pull.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
    exception when others then
      raise warning 'invoice import notice not sent (%): %', v_pull.organization_id, sqlstate;
    end;
  end if;
end;
$$;
revoke all on function app.invoice_document_pull_fail(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. The worker's claim (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
-- Answers {refused: stale} on a lease that is not this job's live one; {refused: invalid} for a payload or pull that does not
-- match; {refused: finished} when the pull already ended or another job works on it; {refused: <code>} after ending the pull
-- failed with that code; else {pull_id, kind, provider, from, to, cursor, page_size}.
create or replace function public.invoice_documents_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.invoice_document_pulls;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind not in ('documents.pull', 'documents.import') or v_job.status <> 'running'
     or v_job.lease_id is distinct from p_lease or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok(v_job.kind, v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_pull from app.invoice_document_pulls p
   where p.organization_id = v_job.organization_id and p.id = (v_job.payload ->> 'pull_id')::uuid
   for update;
  if v_pull.id is null or v_pull.kind <> (case v_job.kind when 'documents.import' then 'import' else 'pull' end) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_pull.status <> 'open' or v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'finished');
  end if;
  v_code := app.invoice_document_pull_refusal(v_pull);
  if v_code is not null then
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('pull_id', v_pull.id, 'kind', v_pull.kind, 'provider', v_pull.provider,
                            'from', v_pull.from_date, 'to', v_pull.to_date, 'cursor', v_pull.cursor, 'page_size', 100);
end;
$$;
revoke all on function public.invoice_documents_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_documents_claim(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- 5. The worker's record of one page (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
-- p_result: {ok: true, documents: [..., at most 100], next_cursor: text | null} or {ok: false, code, final}. Answers
-- {status: stale} on a dead lease; {status: pending} = the queue tries again (a retryable failure before the last try);
-- {status: more | waiting | paused | done | failed, counts} (waiting = the run's page limit: the next pg_cron run continues
-- it; paused = the "to assign" list is full, review item 3).
create or replace function public.invoice_documents_record(p_job uuid, p_lease uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.invoice_document_pulls;
  v_code text;
  v_doc jsonb;
  v_outcome text;
  v_cursor text;
  v_recorded integer := 0;
  v_assign integer := 0;
  v_skipped integer := 0;
  v_invalid integer := 0;
  v_count integer := 0;
  v_full boolean := false;
  v_invalid_docs jsonb := '[]'::jsonb;
  v_taken text[] := '{}';
  v_id text;
  v_claims text;
  v_sub text;
  v_auto text;
  v_next uuid;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind not in ('documents.pull', 'documents.import') or v_job.status <> 'running'
     or v_job.lease_id is distinct from p_lease or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('status', 'stale');
  end if;
  if not app.job_payload_ok(v_job.kind, v_job.payload) then
    return jsonb_build_object('status', 'stale');
  end if;
  select * into v_pull from app.invoice_document_pulls p
   where p.organization_id = v_job.organization_id and p.id = (v_job.payload ->> 'pull_id')::uuid
   for update;
  if v_pull.id is null or v_pull.status <> 'open' or v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('status', 'stale');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result -> 'ok') <> 'boolean' then
    raise exception 'a result is {ok, ...}' using errcode = '22023';
  end if;

  if not (p_result ->> 'ok')::boolean then
    v_code := coalesce(substring(p_result ->> 'code' from '^[a-z][a-z0-9_:]{0,63}$'), 'other');
    if coalesce((p_result ->> 'final')::boolean, false) is false and v_job.attempts < app.job_max_attempts() then
      update app.invoice_document_pulls p set progress_at = now() where p.id = v_pull.id;
      return jsonb_build_object('status', 'pending');
    end if;
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;

  if jsonb_typeof(p_result -> 'documents') <> 'array' or jsonb_array_length(p_result -> 'documents') > 100 then
    raise exception 'a page holds at most 100 documents' using errcode = '22023';
  end if;
  if p_result ? 'next_cursor' and jsonb_typeof(p_result -> 'next_cursor') not in ('string', 'null') then
    raise exception 'a cursor is text' using errcode = '22023';
  end if;
  v_cursor := nullif(p_result ->> 'next_cursor', '');
  if v_cursor is not null and char_length(v_cursor) > 500 then
    raise exception 'a cursor is at most 500 characters' using errcode = '22023';
  end if;
  -- the business may have closed since the claim: nothing is recorded
  v_code := app.invoice_document_pull_refusal(v_pull);
  if v_code is not null then
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;

  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_auto := current_setting('app.automation_running', true);
  begin
    -- DOC-02's triggers see the server: no person's claims during the inserts
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    -- DOC-12: a history import runs no "document recorded" automation (12 months of old documents)
    if v_pull.kind = 'import' then
      perform set_config('app.automation_running', 'on', true);
    end if;
    for v_doc in select x from jsonb_array_elements(p_result -> 'documents') x loop
      v_outcome := app.invoice_document_take(v_pull.organization_id, v_pull.provider, v_pull.id, v_doc,
                                             case when v_pull.kind = 'import' then v_pull.requested_by end,
                                             case when v_pull.kind = 'import' then v_pull.to_date end);
      -- review item 3: the list is full: stop here; the cursor stays on this page, which is read again after the pause
      -- (what it took already answers `known`)
      if v_outcome = 'inbox_full' then
        v_full := true;
        exit;
      end if;
      v_count := v_count + 1;
      v_id := app.invoice_document_shape(v_doc) ->> 'provider_document_id';
      if v_outcome = 'recorded' then
        v_recorded := v_recorded + 1;
        v_taken := v_taken || v_id;
      elsif v_outcome = 'to_assign' then
        v_assign := v_assign + 1;
        v_taken := v_taken || v_id;
      elsif v_outcome = 'known' and v_id = any (coalesce(v_pull.paused_taken, '{}')) then
        -- this pull took it before its pause: counted then, not again
        null;
      elsif v_outcome = 'invalid' then
        v_invalid := v_invalid + 1;
        v_invalid_docs := v_invalid_docs || jsonb_build_array(v_doc);
      else
        -- known, issued_here, number_taken: skipped on purpose, never a second copy
        v_skipped := v_skipped + 1;
      end if;
    end loop;
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  exception when others then
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    raise;
  end;

  if v_full then
    -- the page is read again after the pause: only what it really took counts now (recorded, to assign); fetched, skipped
    -- and invalid count once, when the page is read in full (its recorded documents then answer `known` and count as skipped)
    update app.invoice_document_pulls p
       set recorded = p.recorded + v_recorded, to_assign = p.to_assign + v_assign, progress_at = now(),
           paused_taken = coalesce(p.paused_taken, '{}') || v_taken
     where p.id = v_pull.id;
    perform app.invoice_document_pull_pause(v_pull.id);
    return jsonb_build_object('status', 'paused', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                              'invalid', v_invalid);
  end if;
  for v_doc in select x from jsonb_array_elements(v_invalid_docs) x loop
    perform app.invoice_document_invalid_log(v_pull.organization_id, v_pull.id, v_doc);
  end loop;
  update app.invoice_document_pulls p
     set pages = p.pages + 1, run_pages = p.run_pages + 1, fetched = p.fetched + v_count, recorded = p.recorded + v_recorded,
         to_assign = p.to_assign + v_assign, skipped = p.skipped + v_skipped, invalid = p.invalid + v_invalid, cursor = v_cursor,
         progress_at = now(), paused_taken = null
   where p.id = v_pull.id
   returning * into v_pull;

  if v_cursor is not null then
    if v_pull.run_pages < app.invoice_document_pull_pages(v_pull.kind) then
      -- the next page: a new job of the same kind, ids only
      v_next := app.enqueue_job(v_pull.organization_id, v_job.kind, jsonb_build_object('pull_id', v_pull.id));
      update app.invoice_document_pulls p set job_id = v_next where p.id = v_pull.id;
      return jsonb_build_object('status', 'more', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                                'invalid', v_invalid);
    end if;
    -- the run's page limit: the pull keeps its range and cursor and waits for the next pg_cron run (no gap)
    update app.invoice_document_pulls p set job_id = null where p.id = v_pull.id;
    return jsonb_build_object('status', 'waiting', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                              'invalid', v_invalid);
  end if;
  update app.invoice_document_pulls p set status = 'done', finished_at = now(), job_id = null where p.id = v_pull.id;
  perform app.invoice_document_inbox_remind(v_pull.organization_id);
  return jsonb_build_object('status', 'done', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                            'invalid', v_invalid);
end;
$$;
revoke all on function public.invoice_documents_record(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.invoice_documents_record(uuid, uuid, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- 6. The periodic pull, the waiting pulls and the stale sweep (pg_cron)
-- ----------------------------------------------------------------------------
create or replace function app.queue_invoice_document_pulls(p_limit integer default 200) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_pull uuid;
  v_job uuid;
  v_queued integer := 0;
  v_connected date;
begin
  -- owner (474) ג: the 30-day reminder of the documents that still wait (the details are kept until handled)
  for v_row in
    select distinct i.organization_id from public.invoice_document_inbox i
     where i.status = 'open'
       and not exists (select 1 from app.invoice_inbox_reminders r
                        where r.organization_id = i.organization_id and r.sent_at >= now() - interval '30 days')
     limit 500
  loop
    perform app.invoice_document_inbox_remind(v_row.organization_id);
  end loop;
  -- no worker pulls yet: queue nothing (a job nobody claims would only wait)
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'documents.pull' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('invoice_document_pull_queue', 0)) then
    return 0;
  end if;
  -- the pulls and imports that stopped at a run's page limit continue from their cursor; a paused one (review item 3) once
  -- the "to assign" list holds fewer than 1,900 open rows
  for v_row in
    select p.id, p.organization_id, p.kind from app.invoice_document_pulls p
     where p.status = 'open' and p.job_id is null
       and (p.paused_at is null
            -- delta review: a margin below the 2,000 cap, so a resume does not pause again at once
            or (select count(*) from public.invoice_document_inbox i
                 where i.organization_id = p.organization_id and i.status = 'open') < 1900)
     order by p.progress_at
     limit greatest(coalesce(p_limit, 200), 0)
     for update skip locked
  loop
    v_job := app.enqueue_job(v_row.organization_id, case v_row.kind when 'import' then 'documents.import' else 'documents.pull' end,
                             jsonb_build_object('pull_id', v_row.id));
    update app.invoice_document_pulls p set job_id = v_job, run_pages = 0, paused_at = null, progress_at = now() where p.id = v_row.id;
    v_queued := v_queued + 1;
  end loop;
  for v_row in
    select s.organization_id, s.provider, s.connected_at, app.intake_zone(o.timezone) as zone,
           (select max(p.to_date) from app.invoice_document_pulls p
             where p.organization_id = s.organization_id and p.kind = 'pull' and p.provider = s.provider and p.status = 'done') as last_to,
           (select max(p.created_at) from app.invoice_document_pulls p
             where p.organization_id = s.organization_id and p.kind = 'pull') as last_at
      from public.invoice_provider_settings s
      join public.organizations o on o.id = s.organization_id
     where s.status = 'connected'
       and not exists (select 1 from app.invoice_document_pulls p
                        where p.organization_id = s.organization_id and p.kind = 'pull' and p.status = 'open')
     order by s.organization_id
  loop
    exit when v_queued >= greatest(coalesce(p_limit, 200), 0);
    continue when v_row.last_at is not null and v_row.last_at > now() - interval '55 minutes';
    continue when not app.invoice_provider_usable(v_row.provider) or not app.org_writable(v_row.organization_id)
                  or not app.org_has_feature(v_row.organization_id, 'documents');
    v_connected := (v_row.connected_at at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date;
    begin
      insert into app.invoice_document_pulls (organization_id, kind, provider, from_date, to_date)
      values (v_row.organization_id, 'pull', v_row.provider,
              -- the day before the last done pull's last day (an overlap), never before the connection's day; the first pull
              -- of a connection from the connection's day (delta review: the day after the history import's last one, so
              -- nothing is missed however late it runs; history before it comes only through DOC-12's import)
              least(greatest(coalesce(v_row.last_to - 1, v_connected), v_connected),
                    (now() at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date),
              (now() at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date)
      returning id into v_pull;
      v_job := app.enqueue_job(v_row.organization_id, 'documents.pull', jsonb_build_object('pull_id', v_pull));
      update app.invoice_document_pulls p set job_id = v_job where p.id = v_pull;
      v_queued := v_queued + 1;
    exception when unique_violation then
      null;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_invoice_document_pulls(integer) from public, anon, authenticated, service_role;

-- An open pull whose job is gone, ended or failed for good (job_ended), or that made no progress for 6 hours (stale), ends
-- failed: the periodic pull resumes and a failed import may start again. A job that waits for its retry is left alone, and a
-- pull paused by a full "to assign" list too, unless its business can no longer take documents (the refusal's code).
create or replace function app.invoice_document_pulls_sweep(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_count integer := 0;
begin
  for v_row in
    select p.id,
           case when p.paused_at is not null then app.invoice_document_pull_refusal(p)
                when p.progress_at < now() - interval '6 hours' then 'stale' else 'job_ended' end as code
      from app.invoice_document_pulls p
      left join app.jobs j on j.id = p.job_id
     where p.status = 'open'
       -- review item 3: a paused pull waits for room in the list; it ends only when its business can no longer take documents
       and case when p.paused_at is not null then app.invoice_document_pull_refusal(p) is not null
                else p.progress_at < now() - interval '6 hours'
                     or (p.job_id is not null and (j.id is null or j.status in ('done', 'dead', 'refused'))) end
     order by p.progress_at
     limit greatest(coalesce(p_limit, 500), 0)
     for update of p skip locked
  loop
    perform app.invoice_document_pull_fail(v_row.id, v_row.code);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.invoice_document_pulls_sweep(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-invoice-documents-pull', '53 * * * *', 'select app.queue_invoice_document_pulls()');
    perform cron.schedule('crm-invoice-documents-stale', '23 * * * *', 'select app.invoice_document_pulls_sweep()');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. DOC-12: the history of the first connection
-- ----------------------------------------------------------------------------
create or replace function public.invoice_documents_import_start(p_org uuid, p_months integer default 12) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_provider text;
  v_to date;
  v_pull uuid;
  v_job uuid;
begin
  if not (app.is_admin(p_org) and app.org_writable(p_org)) then
    raise exception 'only owners and admins import the provider''s documents' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if p_months is null or p_months not between 1 and 84 then
    raise exception 'between 1 and 84 months' using errcode = 'P0001', hint = 'invoice_import:months';
  end if;
  v_provider := app.invoice_provider_of(p_org);
  if v_provider is null then
    raise exception 'the business is not connected' using errcode = 'P0001', hint = 'invoice:not_connected';
  end if;
  if not app.invoice_provider_usable(v_provider) then
    raise exception 'this provider is not offered' using errcode = 'P0001', hint = 'invoice:provider';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_document_import:' || p_org::text, 0));
  if exists (select 1 from app.invoice_document_pulls p
              where p.organization_id = p_org and p.kind = 'import' and p.provider = v_provider and p.status in ('open', 'done')) then
    raise exception 'the history was imported already' using errcode = 'P0001', hint = 'invoice_import:exists';
  end if;
  -- review item 2 (delta review): the history ends the day before the connection's day (in the business's zone), where the
  -- first periodic pull of the connection begins: no overlap and no gap; the months count back from that day
  select (s.connected_at at time zone app.intake_zone(o.timezone))::date - 1
    into v_to
    from public.invoice_provider_settings s
    join public.organizations o on o.id = s.organization_id
   where s.organization_id = p_org;
  insert into app.invoice_document_pulls (organization_id, kind, provider, from_date, to_date, requested_by)
  values (p_org, 'import', v_provider, (v_to - make_interval(months => p_months))::date, v_to, auth.uid())
  returning id into v_pull;
  v_job := app.enqueue_job(p_org, 'documents.import', jsonb_build_object('pull_id', v_pull));
  update app.invoice_document_pulls p set job_id = v_job where p.id = v_pull;
  return v_pull;
end;
$$;
revoke all on function public.invoice_documents_import_start(uuid, integer) from public, anon;
grant execute on function public.invoice_documents_import_start(uuid, integer) to authenticated;

-- The settings card: the last periodic pull, the business's import of its current provider, and the open inbox count.
create or replace function public.invoice_documents_sync_status(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_provider text;
begin
  if not app.invoice_inbox_reader(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_provider := app.invoice_provider_of(p_org);
  return jsonb_build_object(
    'allowed', true,
    'provider', v_provider,
    'last_pull', (select jsonb_build_object('status', p.status, 'at', coalesce(p.finished_at, p.progress_at), 'recorded', p.recorded,
                                            'to_assign', p.to_assign, 'error_code', p.error_code, 'paused', p.paused_at is not null,
                                            'invalid', p.invalid)
                    from app.invoice_document_pulls p
                   where p.organization_id = p_org and p.kind = 'pull' order by p.created_at desc limit 1),
    'import', (select jsonb_build_object('status', p.status, 'from', p.from_date, 'to', p.to_date, 'fetched', p.fetched,
                                         'recorded', p.recorded, 'to_assign', p.to_assign, 'skipped', p.skipped,
                                         'error_code', p.error_code, 'at', coalesce(p.finished_at, p.progress_at),
                                         'paused', p.paused_at is not null, 'invalid', p.invalid)
                 from app.invoice_document_pulls p
                where p.organization_id = p_org and p.kind = 'import' and p.provider is not distinct from v_provider
                order by p.created_at desc limit 1),
    'open_inbox', (select count(*) from public.invoice_document_inbox i where i.organization_id = p_org and i.status = 'open'));
end;
$$;
revoke all on function public.invoice_documents_sync_status(uuid) from public, anon;
grant execute on function public.invoice_documents_sync_status(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 8. A person resolves a document to assign
-- ----------------------------------------------------------------------------
create or replace function public.invoice_document_assign(p_org uuid, p_item uuid, p_contact uuid default null,
                                                          p_company uuid default null) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_item public.invoice_document_inbox;
  v_doc jsonb;
  v_id uuid;
  v_by uuid := auth.uid();
  v_claims text;
  v_sub text;
  v_auto text;
  v_imported boolean;
begin
  if v_by is null or not (app.invoice_inbox_reader(p_org) and app.org_writable(p_org)) then
    raise exception 'only those who record documents assign them' using errcode = '42501';
  end if;
  select * into v_item from public.invoice_document_inbox i where i.organization_id = p_org and i.id = p_item;
  if v_item.id is null then
    raise exception 'no such document' using errcode = '42501';
  end if;
  -- the pull's lock first (as a pull takes it), then the row
  perform app.invoice_document_lock(p_org, v_item.provider, v_item.provider_document_id);
  select * into v_item from public.invoice_document_inbox i where i.organization_id = p_org and i.id = p_item for update;
  if v_item.status <> 'open' then
    raise exception 'the document was handled already' using errcode = 'P0001', hint = 'invoice_inbox:handled';
  end if;
  -- exactly one customer: a live contact, or (owner (473) ג) a live company, that the person reads
  if (p_contact is null) = (p_company is null)
     or (p_contact is not null
         and (not exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
              or not app.document_caller_reads(p_org, 'contact', p_contact)))
     or (p_company is not null
         and (not exists (select 1 from public.companies c where c.organization_id = p_org and c.id = p_company and c.deleted_at is null)
              or not app.document_caller_reads(p_org, 'company', p_company))) then
    raise exception 'pick a contact or a company you can see' using errcode = 'P0001', hint = 'invoice_inbox:contact';
  end if;
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.provider = v_item.provider and d.provider_document_id = v_item.provider_document_id) then
    raise exception 'this provider document is recorded already' using errcode = 'P0001', hint = 'invoice_inbox:recorded';
  end if;
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.doc_type = v_item.doc_type and d.number = v_item.number) then
    raise exception 'a document of this type and number is recorded already' using errcode = 'P0001', hint = 'invoice_inbox:duplicate';
  end if;
  v_doc := jsonb_build_object('provider_document_id', v_item.provider_document_id, 'type', v_item.doc_type, 'number', v_item.number,
                              'date', v_item.doc_date, 'due_date', v_item.due_date, 'total_agorot', v_item.amount_agorot,
                              'net_agorot', v_item.net_agorot, 'vat_agorot', v_item.vat_agorot, 'rate_bp', v_item.vat_rate_bp,
                              'allocation_number', v_item.allocation_number);
  -- a document an import kept to assign: the import's mark follows it (dated up to the import's last day, review item 2),
  -- and, as on the import's own path, it runs no "document recorded" automation (review item 6)
  v_imported := exists (select 1 from app.invoice_document_pulls p
                         where p.id = v_item.pull_id and p.kind = 'import' and v_item.doc_date <= p.to_date);
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_auto := current_setting('app.automation_running', true);
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    if v_imported then
      perform set_config('app.automation_running', 'on', true);
    end if;
    -- the person is the recorder and the audit's actor (app.invoice_document_insert names them)
    v_id := app.invoice_document_insert(p_org, v_item.provider, v_doc,
                                        coalesce('contact:' || p_contact::text, 'company:' || p_company::text), v_by, v_imported);
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  exception when others then
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    if sqlstate = '23505' then
      raise exception 'a document of this type and number is recorded already' using errcode = 'P0001', hint = 'invoice_inbox:duplicate';
    end if;
    raise;
  end;
  update public.invoice_document_inbox i
     set status = 'assigned', document_id = v_id, resolved_by = v_by, resolved_at = now(),
         customer_name = null, customer_tax_id = null, customer_email = null, customer_phone = null,
         customer_phone_e164 = null, details_cleared_at = now()
   where i.id = v_item.id;
  return v_id;
end;
$$;
revoke all on function public.invoice_document_assign(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.invoice_document_assign(uuid, uuid, uuid, uuid) to authenticated;

-- Owner (475) א: a dismissal needs a reason (1..500, one line) kept on the row and in its audit entry (the owner's decision
-- wins over the privacy note: the text is tied to no record, so no erasure reaches it; accepted).
create or replace function public.invoice_document_dismiss(p_org uuid, p_item uuid, p_reason text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_item public.invoice_document_inbox;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
begin
  if auth.uid() is null or not (app.invoice_inbox_reader(p_org) and app.org_writable(p_org)) then
    raise exception 'only those who record documents handle them' using errcode = '42501';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'a dismissal needs a reason' using errcode = 'P0001', hint = 'invoice_inbox:reason';
  end if;
  select * into v_item from public.invoice_document_inbox i where i.organization_id = p_org and i.id = p_item for update;
  if v_item.id is null then
    raise exception 'no such document' using errcode = '42501';
  end if;
  if v_item.status <> 'open' then
    raise exception 'the document was handled already' using errcode = 'P0001', hint = 'invoice_inbox:handled';
  end if;
  update public.invoice_document_inbox i
     set status = 'dismissed', dismiss_reason = v_reason, resolved_by = auth.uid(), resolved_at = now(),
         customer_name = null, customer_tax_id = null, customer_email = null, customer_phone = null,
         customer_phone_e164 = null, details_cleared_at = now()
   where i.id = v_item.id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'invoice_document_dismiss', 'invoice_document_inbox', v_item.id,
          jsonb_build_object('doc_type', v_item.doc_type, 'number', v_item.number, 'reason', v_reason));
end;
$$;
revoke all on function public.invoice_document_dismiss(uuid, uuid, text) from public, anon;
grant execute on function public.invoice_document_dismiss(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 9. A purge (the step before a privacy erasure) clears the provider's details of open rows that hold the record's tax id,
--    emails or phones (contacts; review item 8: leads and companies too)
-- ----------------------------------------------------------------------------
-- Before the delete, so a contact's further phones and emails (CON-01) are still there. The row stays open (the document is
-- still to assign), only the details go: the safe side also for a merge's duplicate. Plain columns only (review item 5: the
-- phone was normalized when the row was made), through the partial indexes above. A row that holds a name only stays until
-- it is handled (accepted).
create or replace function app.invoice_inbox_clear_details(p_org uuid, p_tax_ids text[], p_emails text[], p_phones text[])
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update public.invoice_document_inbox i
     set customer_name = null, customer_tax_id = null, customer_email = null, customer_phone = null, customer_phone_e164 = null,
         details_cleared_at = now()
   where i.organization_id = p_org and i.status = 'open' and i.details_cleared_at is null
     and (i.customer_tax_id = any (coalesce(p_tax_ids, '{}'))
          or i.customer_email = any (coalesce(p_emails, '{}'))
          or i.customer_phone_e164 = any (coalesce(p_phones, '{}')));
end;
$$;
revoke all on function app.invoice_inbox_clear_details(uuid, text[], text[], text[]) from public, anon, authenticated, service_role;

create or replace function app.contacts_invoice_inbox_clear() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.invoice_document_inbox i where i.organization_id = old.organization_id and i.status = 'open'
                    and i.details_cleared_at is null) then
    return old;
  end if;
  perform app.invoice_inbox_clear_details(
    old.organization_id,
    array_remove(array[old.billing_tax_id], null),
    array(select lower(btrim(x)) from unnest(array[old.email, old.billing_email]) x where x is not null and btrim(x) <> ''
          union select lower(btrim(ch.value)) from public.contact_channels ch
                 where ch.organization_id = old.organization_id and ch.contact_id = old.id and ch.kind = 'email'),
    array(select x from unnest(array[old.phone_e164]) x where x is not null
          union select ch.value_e164 from public.contact_channels ch
                 where ch.organization_id = old.organization_id and ch.contact_id = old.id and ch.kind = 'phone'
                   and ch.value_e164 is not null));
  return old;
end;
$$;
revoke all on function app.contacts_invoice_inbox_clear() from public, anon, authenticated, service_role;

create or replace trigger contacts_invoice_inbox_clear before delete on public.contacts
  for each row execute function app.contacts_invoice_inbox_clear();

create or replace function app.leads_invoice_inbox_clear() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.invoice_document_inbox i where i.organization_id = old.organization_id and i.status = 'open'
                    and i.details_cleared_at is null) then
    return old;
  end if;
  perform app.invoice_inbox_clear_details(
    old.organization_id, '{}',
    array(select lower(btrim(x)) from unnest(array[old.email]) x where x is not null and btrim(x) <> ''),
    array_remove(array[old.phone_e164], null));
  return old;
end;
$$;
revoke all on function app.leads_invoice_inbox_clear() from public, anon, authenticated, service_role;

create or replace trigger leads_invoice_inbox_clear before delete on public.leads
  for each row execute function app.leads_invoice_inbox_clear();

create or replace function app.companies_invoice_inbox_clear() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.invoice_document_inbox i where i.organization_id = old.organization_id and i.status = 'open'
                    and i.details_cleared_at is null) then
    return old;
  end if;
  perform app.invoice_inbox_clear_details(
    old.organization_id,
    array_remove(array[nullif(regexp_replace(coalesce(old.tax_id, ''), '[^0-9]', '', 'g'), '')], null),
    array(select lower(btrim(x)) from unnest(array[old.email, old.billing_email]) x where x is not null and btrim(x) <> ''),
    array_remove(array[old.phone_e164], null));
  return old;
end;
$$;
revoke all on function app.companies_invoice_inbox_clear() from public, anon, authenticated, service_role;

create or replace trigger companies_invoice_inbox_clear before delete on public.companies
  for each row execute function app.companies_invoice_inbox_clear();
