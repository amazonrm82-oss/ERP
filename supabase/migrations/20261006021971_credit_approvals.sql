-- =============================================================================
-- APR-01: approval for credit invoices (owner (570) א: "אחר כך"; wave 4, item 10)
-- =============================================================================
-- Spec 13.4 names "זיכוי, החזר" among the things an approval rule may require. Owner (570) א put them after the quote
-- approvals; this migration builds them under the existing design (021421, 021422, 021454): the same rules table, the
-- same requests table and the same request, decide, withdraw, inbox and count RPCs, the plan key `approvals`, owners and
-- admins exempt (569 ב), each rule its own step and approver (566 א), a rule without an approver falls to owners and
-- admins (564 א), the owner always approves (565 א), a decline needs a reason (568 א), without the key nothing applies
-- (567 א), 20 requests an hour per person (RVW-165).
--
-- Who credits today, and so who a rule binds:
--   * a hand credit invoice (an `accounting_documents` row of type credit_invoice a person records; DOC-01/DOC-02, and
--     DOC-14's hand credit against a provider original): app.can_record_documents, i.e. owners, admins and managers by role
--     or the PRM-01 key `documents`;
--   * a credit through the provider (DOC-14, public.invoice_credit_begin over app.invoice_credit_open): app.can_issue_credits,
--     i.e. owners and admins, or the two keys issue_documents + issue_credits.
--   A manager or member who credits is judged; owners and admins never are.
-- Refunds (PAY-08 manual refunds, LNK-07 provider refund requests) are NOT judged here: both are open to owners and admins
-- only (app.payment_refunds_check, public.payment_link_refund_begin), so an approval rule could never bind anyone. The rule
-- kind for them waits for the owner's answer on who may refund (a question in the report).
--
-- The rule: kind `credit_amount`, threshold_agorot = a credit whose amount BEFORE VAT is above X needs an approval; X = 0
-- means every credit (owner (1060) ב, 29 December 2026: one basis for every rule, as quotes, (560) ב). requester_roles, the
-- approver and the switch as every rule. The before-VAT amount (app.credit_net_amount):
--   * a credit request through the provider: the request's own net (payload.totals.net_agorot, what
--     app.invoice_credit_open computed from its lines or its split);
--   * a hand credit (review of 3077dfa5, item 1: typed figures never lower it): the floor is the total split at the
--     business's own document VAT rate today (half up; the total when it charges no VAT or its status is unknown, fail
--     closed); a typed net_agorot counts only above the floor; an original's own split (no VAT = the total, else its rate,
--     else its net/total ratio, half up) counts only when the server wrote the original (provider_document_id set) and only
--     above the floor; a person-recorded original never counts.
--
-- Owner (1062) ג, 29 December 2026: the amount compared with the threshold is this credit TOGETHER with every active
-- credit of the same customer (or of the same original) made in the last 30 days in the business zone, by any employee,
-- each before VAT (app.credit_recent_total): active credit invoices (app.credit_net_amount) and person-made provider credit
-- requests that may still exist at the provider and are not recorded (app.invoice_credit_reserves; a recorded request counts
-- through its document only). "Same customer" = the credits' keys meet (app.credit_customer_keys: the deal, the contact and
-- company, and the deal's contact and company, both sides kept; app.credit_scope_keys adds the original and its customer).
-- The check takes one advisory lock per key of the new credit, in one order (app.credit_scope_lock), before it sums, so two
-- credits of one customer at the same time are judged one after the other. An approved, used request is never reopened:
-- its credit just counts in the next one's sum. The fingerprint stays the credit's own amount with its original or
-- customer; the request keeps the total it was judged at (credit_total_agorot) for the approvers' notice and inbox
-- ("סה"כ זיכויים ללקוח ב-30 יום"). Accepted: the requester reads that total on their own request (the table's select), and
-- approval_credit_state's yes or no (asked only of a target the caller reads, app.credit_target_readable) tells a person who
-- credits that the customer has earlier credits; the refusal DETAIL gives total_agorot to the person trying the credit.
-- A DOC-12 history import (imported_at) is not counted. Accepted (delta review of aa2c8ec4): an owner's or admin's credit
-- takes no scope lock (they are never judged), so a member's credit at the same moment may not see it; an unrecorded
-- provider request whose document was also recorded by hand under another number counts twice (the safe side); a
-- multi-row insert of credit invoices takes the scope locks row by row and can meet another such insert in 40P01 (a
-- person's path inserts one row).
-- Final review of b1290095: each person's credit keeps its keys as made (app.credit_scope_keys_kept), and a past credit
-- matches by those together with its current ones, so moving a contact to another company, or changing a deal's company or
-- contact, never takes it out of the sum (the new credit itself is judged by its customer now: a credit to a company made
-- before a contact left it does not meet that contact's later credits, accepted). Only a contact's primary company (contacts.company_id) counts, as BAL-02; CON-05
-- further companies do not. Accepted: the total in the refusal DETAIL, on the requester's request and behind the state's
-- yes or no may include credits on the company's other contacts that the person does not read.
--
-- The request (subject_type 'credit'): a credit does not exist before it is made, so the request is its own subject. It
-- records the credit asked for: the original document (credit_document_id, a live tax invoice or invoice-receipt the caller
-- reads) or, for a credit with no original, the customer (credit_deal_id / credit_contact_id / credit_company_id, at least
-- one, read by the caller), and amount_agorot = the before-VAT amount above. Its fingerprint (app.credit_approval_fingerprint) is the amount with the
-- original, else with the customer; the reason is not part of it (owner (563) ב's rule for quotes: only money). The
-- request also keeps the original's own deal, contact and company, so a purge of the customer takes the request with it
-- (cascade; app.approval_requests_strip_notes then empties its notes in the audit log). A credit request is read by its
-- requester, owners and admins, and the approvers its steps name (the price-list rule of 021422).
--   One approval covers ONE credit by its requester: the first credit of the approved amount on that original (or that
--   customer) marks the request used (used_at, used_document_id for a hand credit, used_issue_request_id for a provider
--   request). A used request no longer counts; another credit needs a new request. Lead's choice: an approval is bound to
--   the person who asked (another rep cannot spend it).
--
-- Enforcement (no pinned function is redefined; tests 381 and 387 keep their md5):
--   * AFTER INSERT trigger accounting_documents_zz_credit_approval on public.accounting_documents (credit_invoice, a write
--     with a session: auth.uid() not null; the provider's record and the pull run without one);
--   * AFTER INSERT trigger invoice_issue_requests_zz_credit_approval on app.invoice_issue_requests (a person's credit
--     request: payload doc_type credit_invoice, requested_by_server null; amount = payload.totals.total_agorot, original =
--     source.original_document_id; the amount judged is payload.totals.net_agorot). A repeated idempotency key inserts
--     nothing, so it is never judged twice.
--   Both call app.credit_approval_take, which needs nothing when no rule applies to the caller's role (owners, admins,
--   no key, no rule, amount at or under every threshold), else takes the caller's own approved, unused credit request of
--   that fingerprint whose steps cover every rule that applies now to the 30-day total (row FOR UPDATE, so two credits never spend one
--   approval) and marks it used; otherwise P0001 hint approval:credit_required, DETAIL = a JSON object of the caller's own
--   credit: status (the latest request of that fingerprint: none | pending | declined | withdrawn | voided | used), and the
--   amount, original or customer ids public.approval_request_credit takes (the app asks with them).
--
-- RPCs:
--   public.approval_request_credit(org, document, deal, contact, company, amount, note): INVOKER, so the original or the
--     customer is read under the caller's RLS; then app.approval_credit_open (definer, granted to authenticated for that
--     wrapper only, as app.statement_link_issue: schema app is not in the API) asks: who may credit (app.can_record_documents
--     or app.can_issue_credits), a writable business, the keys `documents` and `approvals`; not_needed | approved (an unused
--     approved request covers it) | pending id; approval:pending, approval:no_approver; the approvers get an `approval`
--     notice "בקשה לאשר זיכוי" with the amount only.
--   public.approval_credit_state(org, document, deal, contact, company, amount): what the credit form shows (needed, the
--     steps, approved, the caller's latest request of that fingerprint). Definer; answers nothing of the record.
--   public.approval_decide / approval_inbox (021454's bodies plus marked lines) know the subject; approval_withdraw and
--   approval_waiting_count need no change (they read app.approval_subject / the steps).
-- app.quote_approval_needs (021421) and app.approval_rule_steps (021422) now read only the quote rules: a credit rule must
-- never join a quote, order or deal (before, an unreadable quote's "every rule applies" would have taken it).
--
-- Review of 3077dfa5: a credit request is withdrawn only by its requester, owners and admins (app.approval_subject's
-- `editable` = app.is_admin); app.approval_credit_open re-checks that the caller reads the original or each named customer
-- (app.credit_record_readable: visibility, deputies and shares, narrowed by PRM-03/PRM-04; an approximation of the select
-- policies only in the corners its comment names);
-- a provider credit request that ends `failed`, or that an owner or admin released, gives its approval back
-- (app.invoice_issue_requests_credit_release); app.approval_requests_erase (021422's body plus the marked lines) empties
-- the notes of credit requests of an erased customer.
-- Constraints on the growing approval_requests are added NOT VALID here and validated in the next migration (RVW-136).
-- Every statement is safe to run twice. No statement starts with drop; no row removal.

-- ----------------------------------------------------------------------------
-- The rule kind
-- ----------------------------------------------------------------------------
alter table public.approval_rules
  drop constraint if exists approval_rules_kind_check,
  add constraint approval_rules_kind_check check (kind in ('quote_discount', 'quote_amount', 'credit_amount')),
  drop constraint if exists approval_rules_threshold_shape,
  add constraint approval_rules_threshold_shape check (
    (kind = 'quote_discount' and threshold_bp is not null and threshold_agorot is null)
    or (kind in ('quote_amount', 'credit_amount') and threshold_agorot is not null and threshold_bp is null));

-- ----------------------------------------------------------------------------
-- The credit request
-- ----------------------------------------------------------------------------
alter table public.approval_requests add column if not exists credit_document_id uuid;
alter table public.approval_requests add column if not exists credit_deal_id uuid;
alter table public.approval_requests add column if not exists credit_contact_id uuid;
alter table public.approval_requests add column if not exists credit_company_id uuid;
alter table public.approval_requests add column if not exists used_at timestamptz;
alter table public.approval_requests add column if not exists used_document_id uuid;
alter table public.approval_requests add column if not exists used_issue_request_id uuid;
-- owner (1062) ג: the before-VAT total of the customer's credits of the last 30 days, this one included, when asked
alter table public.approval_requests add column if not exists credit_total_agorot bigint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_credit_document_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_credit_document_fkey foreign key (organization_id, credit_document_id)
      references public.accounting_documents (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_credit_deal_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_credit_deal_fkey foreign key (organization_id, credit_deal_id)
      references public.deals (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_credit_contact_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_credit_contact_fkey foreign key (organization_id, credit_contact_id)
      references public.contacts (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_credit_company_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_credit_company_fkey foreign key (organization_id, credit_company_id)
      references public.companies (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_used_document_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_used_document_fkey foreign key (organization_id, used_document_id)
      references public.accounting_documents (organization_id, id) on delete set null (used_document_id);
  end if;
end;
$$;
create index if not exists approval_requests_credit_document_idx on public.approval_requests (organization_id, credit_document_id);
create index if not exists approval_requests_credit_deal_idx on public.approval_requests (organization_id, credit_deal_id);
create index if not exists approval_requests_credit_contact_idx on public.approval_requests (organization_id, credit_contact_id);
create index if not exists approval_requests_credit_company_idx on public.approval_requests (organization_id, credit_company_id);
create index if not exists approval_requests_used_document_idx on public.approval_requests (organization_id, used_document_id);
-- one pending credit request per person and credit
create unique index if not exists approval_requests_one_pending_credit on public.approval_requests (organization_id, requested_by, fingerprint)
  where status = 'pending' and subject_type = 'credit';

alter table public.approval_requests
  drop constraint if exists approval_requests_subject_kinds,
  add constraint approval_requests_subject_kinds check (subject_type in ('quote', 'order', 'deal', 'price_list', 'credit')) not valid,
  drop constraint if exists approval_requests_one_subject,
  add constraint approval_requests_one_subject check (
    (subject_type = 'quote' and quote_id is not null and order_id is null and deal_id is null and price_list_id is null)
    or (subject_type = 'order' and order_id is not null and quote_id is null and deal_id is null and price_list_id is null)
    or (subject_type = 'deal' and deal_id is not null and quote_id is null and order_id is null and price_list_id is null)
    or (subject_type = 'price_list' and price_list_id is not null and quote_id is null and order_id is null and deal_id is null)
    or (subject_type = 'credit' and quote_id is null and order_id is null and deal_id is null and price_list_id is null)) not valid,
  drop constraint if exists approval_requests_credit_shape,
  add constraint approval_requests_credit_shape check (
    (subject_type = 'credit'
     and (credit_document_id is not null or credit_deal_id is not null or credit_contact_id is not null or credit_company_id is not null)
     and amount_agorot is not null and amount_agorot between 1 and 1000000000000
     and (used_at is not null or (used_document_id is null and used_issue_request_id is null))
     and (credit_total_agorot is null or credit_total_agorot >= amount_agorot))
    or (subject_type <> 'credit'
        and credit_document_id is null and credit_deal_id is null and credit_contact_id is null and credit_company_id is null
        and used_at is null and used_document_id is null and used_issue_request_id is null
        and credit_total_agorot is null)) not valid;

-- read: 021446's policy plus a credit request's approvers (the price-list rule; the requester and owners/admins as before)
alter policy approval_requests_select on public.approval_requests
  using (app.is_member(organization_id)
         and (requested_by = (select auth.uid())
              or app.is_admin(organization_id)
              or exists (select 1 from public.quotes q
                          where q.organization_id = approval_requests.organization_id and q.id = approval_requests.quote_id)
              or exists (select 1 from public.orders o
                          where o.organization_id = approval_requests.organization_id and o.id = approval_requests.order_id)
              or exists (select 1 from public.deals d
                          where d.organization_id = approval_requests.organization_id and d.id = approval_requests.deal_id)
              or (approval_requests.price_list_id is not null
                  and (app.can_edit_catalog(organization_id)
                       or app.approval_request_approver(organization_id, approval_requests.steps, approval_requests.requested_by)))
              -- APR-01 credits
              or (approval_requests.subject_type = 'credit'
                  and app.approval_request_approver(organization_id, approval_requests.steps, approval_requests.requested_by))));

-- ----------------------------------------------------------------------------
-- The measure, the fingerprint and the steps
-- ----------------------------------------------------------------------------
-- the credit asked for: the before-VAT amount (app.credit_net_amount) with the original document; with no original, with the
-- customer
create or replace function app.credit_approval_fingerprint(p_amount bigint, p_document uuid, p_deal uuid, p_contact uuid,
                                                           p_company uuid) returns text
language sql immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(case
    when p_document is not null then jsonb_build_object('credit', p_amount, 'document_id', p_document)
    else jsonb_build_object('credit', p_amount, 'deal_id', p_deal, 'contact_id', p_contact, 'company_id', p_company)
  end::text, 'UTF8')), 'hex')
$$;
revoke all on function app.credit_approval_fingerprint(bigint, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The before-VAT amount of a hand credit (owner (1060) ב; review of 3077dfa5, item 1): typed figures never LOWER it.
--   floor = the total split at the business's own document VAT rate today (app.org_document_vat_rate in the business zone,
--           half up); the total when the business charges no VAT or its status is unknown (fail closed);
--   a typed net (DOC-02) counts only above the floor (greatest);
--   an original that says it has no VAT (vat_agorot 0 or rate 0, whoever recorded it) makes the total the amount (it only
--           raises it, the safe side);
--   another original's own split counts only when the original was written by the server (provider_document_id set),
--           and only above the floor: its vat_rate_bp, half up (app.invoice_credit_open's split); else its net/total ratio.
-- A person-recorded original's rate, net or VAT never lowers the amount. Accepted under-count: a hand credit of an original
-- issued at an older, lower rate (17%) is judged at today's split unless the provider wrote the original. The provider path judges the net the
-- server computed (payload.totals.net_agorot) and does not use this function. p_total and p_net in agorot.
create or replace function app.credit_net_amount(p_org uuid, p_total bigint, p_net bigint, p_document uuid) returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_rate integer;
  v_floor bigint;
  v_judged bigint;
  v_doc record;
begin
  if p_total is null then
    return null;
  end if;
  v_rate := app.org_document_vat_rate(p_org,
              (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date);
  if coalesce(v_rate, 0) > 0 then
    v_floor := floor((2 * p_total::numeric * 10000 + (10000 + v_rate)) / (2 * (10000 + v_rate)))::bigint;
  else
    v_floor := p_total;
  end if;
  v_judged := greatest(v_floor, coalesce(p_net, v_floor));
  if p_document is not null then
    select d.amount_agorot, d.net_agorot, d.vat_agorot, d.vat_rate_bp, d.provider_document_id into v_doc
      from public.accounting_documents d
     where d.organization_id = p_org and d.id = p_document;
    -- delta review: an original that says it has no VAT (whoever wrote it) makes the total the amount: the safe side
    if found and (v_doc.vat_agorot = 0 or v_doc.vat_rate_bp = 0) then
      v_judged := greatest(v_judged, p_total);
    elsif found and v_doc.provider_document_id is not null then
      if coalesce(v_doc.vat_rate_bp, 0) > 0 then
        v_judged := greatest(v_judged,
          floor((2 * p_total::numeric * 10000 + (10000 + v_doc.vat_rate_bp)) / (2 * (10000 + v_doc.vat_rate_bp)))::bigint);
      elsif v_doc.net_agorot is not null and coalesce(v_doc.amount_agorot, 0) > 0 then
        v_judged := greatest(v_judged,
          floor((2 * p_total::numeric * v_doc.net_agorot + v_doc.amount_agorot) / (2 * v_doc.amount_agorot))::bigint);
      end if;
    end if;
  end if;
  return v_judged;
end;
$$;
revoke all on function app.credit_net_amount(uuid, bigint, bigint, uuid) from public, anon, authenticated, service_role;

-- the active credit rules that bind a credit of this before-VAT amount by a person of this role: [] without the key, for an
-- owner, admin, viewer or nobody (569 ב); a rule applies when the amount is above its threshold (0 = every credit)
create or replace function app.credit_approval_steps(p_org uuid, p_role text, p_amount bigint) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_role is null or p_role not in ('manager', 'member') or not coalesce(app.org_has_feature(p_org, 'approvals'), false)
      then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
               'rule_id', r.id, 'kind', r.kind, 'threshold_bp', r.threshold_bp, 'threshold_agorot', r.threshold_agorot,
               'approver_kind', r.approver_kind, 'approver_role', r.approver_role, 'approver_user_id', r.approver_user_id,
               'approved_by', null, 'approved_at', null) order by r.created_at, r.id)
        from public.approval_rules r
       where r.organization_id = p_org and r.is_active and r.kind = 'credit_amount' and p_role = any (r.requester_roles)
         and coalesce(p_amount, 0) > r.threshold_agorot), '[]'::jsonb)
  end
$$;
revoke all on function app.credit_approval_steps(uuid, text, bigint) from public, anon, authenticated, service_role;

-- The caller's own approved, unused credit request of this fingerprint whose steps cover p_steps (null when none)
create or replace function app.credit_approval_usable(p_org uuid, p_user uuid, p_fingerprint text, p_steps jsonb) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select r.id from public.approval_requests r
   where r.organization_id = p_org and r.subject_type = 'credit' and r.status = 'approved' and r.used_at is null
     and r.requested_by = p_user and r.fingerprint = p_fingerprint
     and not exists (
       select 1 from jsonb_array_elements(coalesce(p_steps, '[]'::jsonb)) s
        where not exists (select 1 from jsonb_array_elements(r.steps) a where a.value ->> 'rule_id' = s.value ->> 'rule_id'))
   order by r.decided_at, r.id
   limit 1
$$;
revoke all on function app.credit_approval_usable(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owner (1062) ג: the credit is judged with the customer's other credits of the last 30 days
-- ----------------------------------------------------------------------------
-- Each credit's customer keys as they were when it was made (final review of b1290095): a later move of a contact to
-- another company, or a deal's new company or contact, must not take a past credit out of the next one's sum. Written by
-- the approval triggers for every credit invoice and person credit request made with a session (owners and admins
-- included, so later member credits still meet theirs); a credit made without one (the provider's record, the pull) has
-- no row and is matched by its current keys only. RLS on, no grants (schema app); goes with its credit.
create table if not exists app.credit_scope_keys_kept (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  document_id      uuid,
  request_id       uuid,
  keys             text[] not null,
  created_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint credit_scope_keys_kept_one check (num_nonnulls(document_id, request_id) = 1),
  constraint credit_scope_keys_kept_document_fk foreign key (organization_id, document_id)
    references public.accounting_documents (organization_id, id) on delete cascade,
  constraint credit_scope_keys_kept_request_fk foreign key (organization_id, request_id)
    references app.invoice_issue_requests (organization_id, id) on delete cascade
);
create unique index if not exists credit_scope_keys_kept_document_once on app.credit_scope_keys_kept (organization_id, document_id);
create unique index if not exists credit_scope_keys_kept_request_once on app.credit_scope_keys_kept (organization_id, request_id);
alter table app.credit_scope_keys_kept enable row level security;
revoke all on app.credit_scope_keys_kept from public, anon, authenticated, service_role;

-- A credit's customer as tagged keys: its deal, its contact and company, the deal's contact and company
-- (app.approval_customer's rule, both sides kept so any shared one matches), and (delta review of aa2c8ec4) the company of
-- its contact and of the deal's contact (contacts.company_id: a company is the customer of its contacts, BAL-02/PAY-02's
-- scope, as app.invoice_credit_open's source.company_id). Two credits are of the same customer when their keys meet, or
-- when they credit the same original (key doc:<id>); so a credit to company X meets a credit to its contact C and credits
-- to two contacts of X meet.
create or replace function app.credit_customer_keys(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid) returns text[]
language sql stable security definer
set search_path = ''
as $$
  select array_remove(array['deal:' || p_deal::text, 'contact:' || p_contact::text, 'company:' || p_company::text,
                            'contact:' || d.contact_id::text, 'company:' || d.company_id::text,
                            'company:' || c.company_id::text, 'company:' || dc.company_id::text], null)
    from (select 1) one
    left join public.deals d on p_deal is not null and d.organization_id = p_org and d.id = p_deal
    left join public.contacts c on p_contact is not null and c.organization_id = p_org and c.id = p_contact
    left join public.contacts dc on d.contact_id is not null and dc.organization_id = p_org and dc.id = d.contact_id
$$;
revoke all on function app.credit_customer_keys(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- the keys of a new credit: with an original, the original's own customer and the original itself (delta review of
-- aa2c8ec4: never the caller's ids then); with none, the customer named
create or replace function app.credit_scope_keys(p_org uuid, p_document uuid, p_deal uuid, p_contact uuid, p_company uuid)
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select case when p_document is null then app.credit_customer_keys(p_org, p_deal, p_contact, p_company) else '{}'::text[] end
         || app.credit_customer_keys(p_org, d.deal_id, d.contact_id, d.company_id)
         || case when p_document is null then '{}'::text[] else array['doc:' || p_document::text] end
    from (select 1) one
    left join public.accounting_documents d on p_document is not null and d.organization_id = p_org and d.id = p_document
$$;
revoke all on function app.credit_scope_keys(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- one transaction-scoped advisory lock per key, in one order (no cycle): two credits that share any key judge one after the
-- other, so the second sees the first once it committed
create or replace function app.credit_scope_lock(p_org uuid, p_keys text[]) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key bigint;
begin
  for v_key in
    select distinct hashtextextended('credit_scope:' || p_org::text || ':' || k, 0) from unnest(p_keys) k where k is not null
     order by 1
  loop
    perform pg_advisory_xact_lock(v_key);
  end loop;
end;
$$;
revoke all on function app.credit_scope_lock(uuid, text[]) from public, anon, authenticated, service_role;

-- The before-VAT total of the business's credits of those keys made in the last 30 days (business zone, today included),
-- by anyone: active credit invoices (each by app.credit_net_amount) and person-made provider credit requests that may still
-- exist at the provider and are not recorded (app.invoice_credit_reserves, DOC-14's rule; a recorded request counts only
-- through its document), each at its net. p_skip_document / p_skip_request leave out the credit being judged.
create or replace function app.credit_recent_total(p_org uuid, p_keys text[], p_skip_document uuid, p_skip_request uuid)
returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_since timestamptz;
  v_docs bigint;
  v_requests bigint;
begin
  if p_org is null or p_keys is null or cardinality(p_keys) = 0 then
    return 0;
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
  v_since := (((now() at time zone v_zone)::date - 29)::timestamp at time zone v_zone);
  select coalesce(sum(app.credit_net_amount(p_org, d.amount_agorot, d.net_agorot, d.original_document_id)), 0) into v_docs
    from public.accounting_documents d
   where d.organization_id = p_org and d.doc_type = 'credit_invoice' and d.status = 'active' and d.created_at >= v_since
     -- delta review of aa2c8ec4: a DOC-12 history import is not a credit made now
     and d.imported_at is null
     and d.id is distinct from p_skip_document
     -- final review of b1290095: its keys as kept when it was made, together with its current ones (the safe side)
     and (app.credit_customer_keys(p_org, d.deal_id, d.contact_id, d.company_id)
          || array['doc:' || d.original_document_id::text]
          || coalesce((select k.keys from app.credit_scope_keys_kept k
                        where k.organization_id = p_org and k.document_id = d.id), '{}'::text[])) && p_keys;
  select coalesce(sum(coalesce((r.payload -> 'totals' ->> 'net_agorot')::bigint,
                               (r.payload -> 'totals' ->> 'total_agorot')::bigint)), 0) into v_requests
    from app.invoice_issue_requests r
   where r.organization_id = p_org and r.payload ->> 'doc_type' = 'credit_invoice' and r.requested_by_server is null
     and r.created_at >= v_since and r.id is distinct from p_skip_request
     and app.invoice_credit_reserves(r)
     and (app.credit_customer_keys(p_org, (r.source ->> 'deal_id')::uuid, (r.source ->> 'contact_id')::uuid,
                                   (r.source ->> 'company_id')::uuid)
          || array['doc:' || coalesce(r.source ->> 'original_document_id', r.payload ->> 'original_document_id')]
          -- final review of b1290095
          || coalesce((select k.keys from app.credit_scope_keys_kept k
                        where k.organization_id = p_org and k.request_id = r.id), '{}'::text[])) && p_keys;
  return v_docs + v_requests;
end;
$$;
revoke all on function app.credit_recent_total(uuid, text[], uuid, uuid) from public, anon, authenticated, service_role;
-- the sum's read goes by the existing index accounting_documents_org_created_idx (organization_id, created_at) (delta review of
-- aa2c8ec4 asked for a partial index of credit invoices by time: the planner chose the existing one over it, test 624, so a
-- second index would only cost writes)

-- The check at the moment a person credits: nothing when no rule binds the caller; else spends one approval or refuses
create or replace function app.credit_approval_take(p_org uuid, p_amount bigint, p_document uuid, p_deal uuid, p_contact uuid,
                                                    p_company uuid, p_used_document uuid, p_used_issue_request uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_keys text[];
  v_total bigint;
  v_steps jsonb;
  v_fingerprint text;
  v_id uuid;
  v_last text;
begin
  if v_uid is null then
    return;
  end if;
  v_role := app.membership_role(p_org)::text;
  -- nothing to judge when no rule could bind this person at any amount (owners, admins, no key, no rule)
  if jsonb_array_length(app.credit_approval_steps(p_org, v_role, 9223372036854775807)) = 0 then
    return;
  end if;
  -- owner (1062) ג: this credit with the customer's other credits of the last 30 days, under the customer's locks
  v_keys := app.credit_scope_keys(p_org, p_document, p_deal, p_contact, p_company);
  perform app.credit_scope_lock(p_org, v_keys);
  v_total := p_amount + app.credit_recent_total(p_org, v_keys, p_used_document, p_used_issue_request);
  v_steps := app.credit_approval_steps(p_org, v_role, v_total);
  if jsonb_array_length(v_steps) = 0 then
    return;
  end if;
  v_fingerprint := app.credit_approval_fingerprint(p_amount, p_document, case when p_document is null then p_deal end,
                                                   case when p_document is null then p_contact end,
                                                   case when p_document is null then p_company end);
  -- the row lock (and the used_at re-check under it) keeps two credits from spending one approval
  select r.id into v_id from public.approval_requests r
   where r.id = app.credit_approval_usable(p_org, v_uid, v_fingerprint, v_steps)
   for update;
  if v_id is not null then
    update public.approval_requests r
       set used_at = now(), used_document_id = p_used_document, used_issue_request_id = p_used_issue_request
     where r.id = v_id and r.used_at is null;
    if found then
      return;
    end if;
  end if;
  select case when r.used_at is not null then 'used' else r.status end into v_last
    from public.approval_requests r
   where r.organization_id = p_org and r.subject_type = 'credit' and r.requested_by = v_uid and r.fingerprint = v_fingerprint
   order by r.created_at desc, r.id desc limit 1;
  -- DETAIL: the caller's own facts of the credit (what public.approval_request_credit takes; amount_agorot before VAT), so
-- the app can ask for it
  raise exception 'this credit needs an approval' using errcode = 'P0001', hint = 'approval:credit_required',
    detail = jsonb_build_object('status', coalesce(v_last, 'none'), 'amount_agorot', p_amount, 'total_agorot', v_total,
                                'document_id', p_document,
                                'deal_id', case when p_document is null then p_deal end,
                                'contact_id', case when p_document is null then p_contact end,
                                'company_id', case when p_document is null then p_company end)::text;
end;
$$;
revoke all on function app.credit_approval_take(uuid, bigint, uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- a hand credit invoice a person records (a write with a session; the provider's record and the pull have none)
create or replace function app.accounting_documents_credit_approval() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_member(new.organization_id) then
    return null;
  end if;
  -- final review of b1290095: its keys as they are now, kept for later credits' sums (every person's credit)
  insert into app.credit_scope_keys_kept (organization_id, document_id, keys)
  values (new.organization_id, new.id,
          app.credit_customer_keys(new.organization_id, new.deal_id, new.contact_id, new.company_id)
          || app.credit_scope_keys(new.organization_id, new.original_document_id, new.deal_id, new.contact_id, new.company_id))
  on conflict (organization_id, document_id) do nothing;
  -- owner (1060) ב: judged before VAT
  perform app.credit_approval_take(new.organization_id,
                                   app.credit_net_amount(new.organization_id, new.amount_agorot, new.net_agorot,
                                                         new.original_document_id),
                                   new.original_document_id, new.deal_id, new.contact_id, new.company_id, new.id, null);
  return null;
end;
$$;
revoke all on function app.accounting_documents_credit_approval() from public, anon, authenticated, service_role;
create or replace trigger accounting_documents_zz_credit_approval after insert on public.accounting_documents
  for each row when (new.doc_type = 'credit_invoice') execute function app.accounting_documents_credit_approval();

-- a person's credit request through the provider (DOC-14)
create or replace function app.invoice_issue_requests_credit_approval() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or new.requested_by_server is not null then
    return null;
  end if;
  -- final review of b1290095: its keys as they are now, kept for later credits' sums (every person's credit request)
  insert into app.credit_scope_keys_kept (organization_id, request_id, keys)
  values (new.organization_id, new.id,
          app.credit_customer_keys(new.organization_id, (new.source ->> 'deal_id')::uuid, (new.source ->> 'contact_id')::uuid,
                                   (new.source ->> 'company_id')::uuid)
          || app.credit_scope_keys(new.organization_id, (new.source ->> 'original_document_id')::uuid,
                                   (new.source ->> 'deal_id')::uuid, (new.source ->> 'contact_id')::uuid,
                                   (new.source ->> 'company_id')::uuid))
  on conflict (organization_id, request_id) do nothing;
  -- owner (1060) ב: judged before VAT, on the net the request computed (its total when no net is stored)
  perform app.credit_approval_take(new.organization_id,
                                   coalesce((new.payload -> 'totals' ->> 'net_agorot')::bigint,
                                            (new.payload -> 'totals' ->> 'total_agorot')::bigint),
                                   (new.source ->> 'original_document_id')::uuid, (new.source ->> 'deal_id')::uuid,
                                   (new.source ->> 'contact_id')::uuid, (new.source ->> 'company_id')::uuid, null, new.id);
  return null;
end;
$$;
revoke all on function app.invoice_issue_requests_credit_approval() from public, anon, authenticated, service_role;
create or replace trigger invoice_issue_requests_zz_credit_approval after insert on app.invoice_issue_requests
  for each row when (new.payload ->> 'doc_type' = 'credit_invoice') execute function app.invoice_issue_requests_credit_approval();

-- review of 3077dfa5, item 4(a): a provider credit request that surely made nothing at the provider gives its approval
-- back (used_at cleared), so the person may send the credit again: the request ended `failed` (DOC-07: failed is used only
-- when nothing was issued; anything that may exist ends `unrecorded`), or an owner or admin released it after checking at
-- the provider (DOC-14: credit_released_at, only for a request the provider did not issue). An `unrecorded` request keeps
-- its approval spent until one of those.
create or replace function app.invoice_issue_requests_credit_release() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (new.status = 'failed' and old.status is distinct from 'failed')
     or (new.credit_released_at is not null and old.credit_released_at is null) then
    update public.approval_requests r
       set used_at = null, used_issue_request_id = null
     where r.organization_id = new.organization_id and r.subject_type = 'credit' and r.used_issue_request_id = new.id;
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_issue_requests_credit_release() from public, anon, authenticated, service_role;
create or replace trigger invoice_issue_requests_zz_credit_release after update of status, credit_released_at on app.invoice_issue_requests
  for each row when (new.payload ->> 'doc_type' = 'credit_invoice') execute function app.invoice_issue_requests_credit_release();

-- ----------------------------------------------------------------------------
-- Asking and the form's state
-- ----------------------------------------------------------------------------
-- Whether the caller reads a deal, contact or company as its select policy would (delta review): the built-in visibility
-- (app.user_can_read_record on owner and team), an HEB-08 deputy's reading (app.deputy_readable) or a live REC-12 share
-- (app.my_shares), each narrowed by the caller's PRM-03 custom role and, for a deal, the PRM-04 pipeline rule
-- (app.my_record_scope_ok, as the restrictive policies). An approximation of the select policies in the binned-record and
-- support-session corners (a binned record still reads here; a support session never reaches a writer's RPC), never wider
-- than them on the paths it names.
create or replace function app.credit_record_readable(p_org uuid, p_type text, p_id uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_pipeline uuid;
begin
  if p_org is null or p_id is null or auth.uid() is null then
    return false;
  end if;
  if p_type = 'deal' then
    select d.owner_id, d.team_id, d.created_by, d.pipeline_id into v_owner, v_team, v_creator, v_pipeline
      from public.deals d where d.organization_id = p_org and d.id = p_id;
  elsif p_type = 'contact' then
    select c.owner_id, c.team_id, c.created_by into v_owner, v_team, v_creator
      from public.contacts c where c.organization_id = p_org and c.id = p_id;
  elsif p_type = 'company' then
    select c.owner_id, c.team_id, c.created_by into v_owner, v_team, v_creator
      from public.companies c where c.organization_id = p_org and c.id = p_id;
  else
    return false;
  end if;
  if not found then
    return false;
  end if;
  return (coalesce(app.user_can_read_record(p_org, auth.uid(), v_owner, v_team), false)
          or exists (select 1 from app.deputy_readable(p_type) r where r.organization_id = p_org and r.id = p_id)
          or exists (select 1 from app.my_shares(p_type, 'view') s where s.organization_id = p_org and s.id = p_id))
     and coalesce(app.my_record_scope_ok(p_org, p_type, 'view', v_owner, v_team, v_creator, v_pipeline), false);
end;
$$;
revoke all on function app.credit_record_readable(uuid, text, uuid) from public, anon, authenticated, service_role;

-- Whether the caller reads the credit's target as app.approval_credit_open judges it (delta review of aa2c8ec4: also
-- public.approval_credit_state, so its yes or no is never asked of a record the caller does not read): the original by
-- accounting_documents_select's parent order, else each customer named (at least one).
create or replace function app.credit_target_readable(p_org uuid, p_document uuid, p_deal uuid, p_contact uuid, p_company uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
begin
  if p_document is not null then
    select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
    if not found then
      return false;
    end if;
    return (case when v_doc.deal_id is not null then app.credit_record_readable(p_org, 'deal', v_doc.deal_id)
                 when v_doc.contact_id is not null then app.credit_record_readable(p_org, 'contact', v_doc.contact_id)
                 when v_doc.company_id is not null then app.credit_record_readable(p_org, 'company', v_doc.company_id)
                 else coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) end);
  end if;
  return num_nonnulls(p_deal, p_contact, p_company) > 0
     and (p_contact is null or app.credit_record_readable(p_org, 'contact', p_contact))
     and (p_company is null or app.credit_record_readable(p_org, 'company', p_company))
     and (p_deal is null or app.credit_record_readable(p_org, 'deal', p_deal));
end;
$$;
revoke all on function app.credit_target_readable(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The asking itself (definer, granted to authenticated only for public.approval_request_credit, which reads the original
-- or the customer under the caller's RLS first). The ids are judged here by business and life only.
create or replace function app.approval_credit_open(p_org uuid, p_document uuid, p_deal uuid, p_contact uuid, p_company uuid,
                                                    p_amount bigint, p_note text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_doc public.accounting_documents;
  v_deal uuid := p_deal;
  v_contact uuid := p_contact;
  v_company uuid := p_company;
  v_steps jsonb;
  v_step jsonb;
  v_fingerprint text;
  v_approvers uuid[] := '{}';
  v_one uuid[];
  v_note text;
  v_id uuid;
  v_total bigint;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org)
     or not (coalesce(app.can_record_documents(p_org), false) or coalesce(app.can_issue_credits(p_org), false)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'documents'), false) then
    raise exception 'documents are not in the plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000000000 then
    raise exception 'a credit is above zero' using errcode = 'P0001', hint = 'approval:credit_amount';
  end if;
  if p_document is not null then
    select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
    -- review of 3077dfa5, item 3 / delta review: the caller reads it by accounting_documents_select's rule (its deal, else
    -- its contact, else its company, read as app.credit_record_readable judges; no parent = owners, admins, managers)
    if not found
       or not (case when v_doc.deal_id is not null then app.credit_record_readable(p_org, 'deal', v_doc.deal_id)
                    when v_doc.contact_id is not null then app.credit_record_readable(p_org, 'contact', v_doc.contact_id)
                    when v_doc.company_id is not null then app.credit_record_readable(p_org, 'company', v_doc.company_id)
                    else coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) end) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if v_doc.status <> 'active' or v_doc.doc_type not in ('tax_invoice', 'tax_invoice_receipt') then
      raise exception 'only an active tax invoice or invoice-receipt is credited' using errcode = 'P0001', hint = 'approval:credit_original';
    end if;
    v_deal := v_doc.deal_id;
    v_contact := v_doc.contact_id;
    v_company := v_doc.company_id;
  else
    if num_nonnulls(p_deal, p_contact, p_company) = 0
       or (p_deal is not null and not exists (select 1 from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null))
       or (p_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null))
       or (p_company is not null and not exists (select 1 from public.companies c where c.organization_id = p_org and c.id = p_company and c.deleted_at is null)) then
      raise exception 'a credit names its customer' using errcode = 'P0001', hint = 'approval:credit_customer';
    end if;
    -- review of 3077dfa5, item 3 / delta review: the caller reads each named customer (app.credit_record_readable), else as
    -- not found
    if (p_contact is not null and not app.credit_record_readable(p_org, 'contact', p_contact))
       or (p_company is not null and not app.credit_record_readable(p_org, 'company', p_company))
       or (p_deal is not null and not app.credit_record_readable(p_org, 'deal', p_deal)) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  end if;
  v_note := app.approval_note(p_note);
  -- owner (1062) ג: judged with the customer's other credits of the last 30 days
  v_total := p_amount + app.credit_recent_total(p_org, app.credit_scope_keys(p_org, p_document, p_deal, p_contact, p_company),
                                                null, null);
  v_steps := app.credit_approval_steps(p_org, v_role, v_total);
  if jsonb_array_length(v_steps) = 0 then
    return jsonb_build_object('status', 'not_needed');
  end if;
  v_fingerprint := app.credit_approval_fingerprint(p_amount, p_document, case when p_document is null then p_deal end,
                                                   case when p_document is null then p_contact end,
                                                   case when p_document is null then p_company end);
  if app.credit_approval_usable(p_org, v_uid, v_fingerprint, v_steps) is not null then
    return jsonb_build_object('status', 'approved');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('approval_credit:' || p_org::text || ':' || v_uid::text, 0));
  if exists (select 1 from public.approval_requests r
              where r.organization_id = p_org and r.subject_type = 'credit' and r.status = 'pending'
                and r.requested_by = v_uid and r.fingerprint = v_fingerprint) then
    raise exception 'an approval was already asked' using errcode = 'P0001', hint = 'approval:pending';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_steps) s loop
    v_one := app.approval_step_approvers(p_org, v_step, v_uid);
    if cardinality(v_one) = 0 then
      raise exception 'nobody can approve this' using errcode = 'P0001', hint = 'approval:no_approver';
    end if;
    v_approvers := v_approvers || v_one;
  end loop;

  insert into public.approval_requests (organization_id, subject_type, requested_by, requester_role, fingerprint, discount_bp,
                                        amount_agorot, steps, status, note, credit_document_id, credit_deal_id,
                                        credit_contact_id, credit_company_id, credit_total_agorot)
  values (p_org, 'credit', v_uid, v_role, v_fingerprint, null, p_amount, v_steps, 'pending', v_note, p_document, v_deal,
          v_contact, v_company, v_total)
  returning id into v_id;

  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select distinct p_org, a.user_id, 'approval', 'בקשה לאשר זיכוי',
         'סכום הזיכוי לפני מע"מ: ' || app.payment_amount_text(p_amount)
           || ' · סה"כ זיכויים ללקוח ב-30 יום: ' || app.payment_amount_text(v_total),
         'approval_request', v_id
    from unnest(v_approvers) as a(user_id)
   where a.user_id is distinct from v_uid;
  return jsonb_build_object('status', 'pending', 'id', v_id);
end;
$$;
revoke all on function app.approval_credit_open(uuid, uuid, uuid, uuid, uuid, bigint, text) from public, anon, service_role;
grant execute on function app.approval_credit_open(uuid, uuid, uuid, uuid, uuid, bigint, text) to authenticated;

-- INVOKER: the original document or the customer must be one the caller reads (RLS), then the definer asks. p_amount is the
-- credit's amount BEFORE VAT (the figure a credit_required refusal's DETAIL carries)
create or replace function public.approval_request_credit(p_org uuid, p_document uuid default null, p_deal uuid default null,
                                                          p_contact uuid default null, p_company uuid default null,
                                                          p_amount bigint default null, p_note text default null) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  if p_document is not null then
    if not exists (select 1 from public.accounting_documents d where d.organization_id = p_org and d.id = p_document) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  else
    if (p_deal is not null and not exists (select 1 from public.deals d where d.organization_id = p_org and d.id = p_deal))
       or (p_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact))
       or (p_company is not null and not exists (select 1 from public.companies c where c.organization_id = p_org and c.id = p_company)) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  end if;
  return app.approval_credit_open(p_org, p_document, p_deal, p_contact, p_company, p_amount, p_note);
end;
$$;
revoke all on function public.approval_request_credit(uuid, uuid, uuid, uuid, uuid, bigint, text) from public, anon;
grant execute on function public.approval_request_credit(uuid, uuid, uuid, uuid, uuid, bigint, text) to authenticated;

-- What a credit form shows before the credit is made: {allowed, key, needed, approved, steps, request} for the caller only.
-- Nothing of the record is read: only the rules (members read them) and the caller's own requests of that fingerprint.
create or replace function public.approval_credit_state(p_org uuid, p_document uuid default null, p_deal uuid default null,
                                                        p_contact uuid default null, p_company uuid default null,
                                                        p_amount bigint default null) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_steps jsonb;
  v_fingerprint text;
  v_request public.approval_requests;
begin
  if v_uid is null or v_role is null or v_role = 'viewer'
     or not (coalesce(app.can_record_documents(p_org), false) or coalesce(app.can_issue_credits(p_org), false)) then
    return jsonb_build_object('allowed', false);
  end if;
  -- delta review of aa2c8ec4: nothing is answered about a credit target the caller does not read
  if not app.credit_target_readable(p_org, p_document, p_deal, p_contact, p_company) then
    return jsonb_build_object('allowed', false);
  end if;
  -- owner (1062) ג: judged with the customer's other credits of the last 30 days (a yes or no only; no figure answered)
  v_steps := app.credit_approval_steps(p_org, v_role,
               coalesce(p_amount, 0) + app.credit_recent_total(p_org,
                                         app.credit_scope_keys(p_org, p_document, p_deal, p_contact, p_company), null, null));
  v_fingerprint := app.credit_approval_fingerprint(p_amount, p_document, case when p_document is null then p_deal end,
                                                   case when p_document is null then p_contact end,
                                                   case when p_document is null then p_company end);
  select * into v_request from public.approval_requests r
   where r.organization_id = p_org and r.subject_type = 'credit' and r.requested_by = v_uid and r.fingerprint = v_fingerprint
   order by r.created_at desc, r.id desc limit 1;
  return jsonb_build_object(
    'allowed', true,
    'key', coalesce(app.org_has_feature(p_org, 'approvals'), false),
    'steps', v_steps,
    'needed', jsonb_array_length(v_steps) > 0,
    'approved', jsonb_array_length(v_steps) > 0 and app.credit_approval_usable(p_org, v_uid, v_fingerprint, v_steps) is not null,
    'request', case when v_request.id is null then null else jsonb_build_object(
      'id', v_request.id, 'status', v_request.status, 'used', v_request.used_at is not null, 'created_at', v_request.created_at,
      'decided_at', v_request.decided_at, 'decision_note', v_request.decision_note, 'amount_agorot', v_request.amount_agorot,
      'steps', v_request.steps) end);
end;
$$;
revoke all on function public.approval_credit_state(uuid, uuid, uuid, uuid, uuid, bigint) from public, anon;
grant execute on function public.approval_credit_state(uuid, uuid, uuid, uuid, uuid, bigint) to authenticated;

-- ----------------------------------------------------------------------------
-- The shared approval functions, from their latest bodies
-- ----------------------------------------------------------------------------
-- 021421's body plus the marked line (APR-01 credits)
create or replace function app.quote_approval_needs(p_quote public.quotes, p_role text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_parts record;
  v_steps jsonb;
  v_discount_bp integer;
begin
  select * into v_parts from app.quote_discount_parts(p_quote);
  v_discount_bp := case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end;
  -- owners and admins never need an approval (owner (569) ב)
  if p_role is null or p_role not in ('manager', 'member')
     or not coalesce(app.org_has_feature(p_quote.organization_id, 'approvals'), false) then
    v_steps := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'rule_id', r.id,
             'kind', r.kind,
             'threshold_bp', r.threshold_bp,
             'threshold_agorot', r.threshold_agorot,
             'approver_kind', r.approver_kind,
             'approver_role', r.approver_role,
             'approver_user_id', r.approver_user_id,
             'approved_by', null,
             'approved_at', null) order by r.kind, r.created_at, r.id), '[]'::jsonb)
      into v_steps
      from public.approval_rules r
     where r.organization_id = p_quote.organization_id
       and r.is_active
       and p_role = any (r.requester_roles)
       -- APR-01 credits: only the quote rules (a credit rule is judged by app.credit_approval_steps)
       and r.kind in ('quote_discount', 'quote_amount')
       and ((r.kind = 'quote_discount' and v_parts.gross > 0 and v_parts.given * 10000 > r.threshold_bp::numeric * v_parts.gross)
            or (r.kind = 'quote_amount' and v_parts.net > r.threshold_agorot)
            or not v_parts.readable);
  end if;
  return jsonb_build_object('discount_bp', v_discount_bp, 'amount_agorot', v_parts.net::bigint,
                            'below_list', v_parts.below > 0, 'steps', v_steps);
end;
$$;
revoke all on function app.quote_approval_needs(public.quotes, text) from public, anon, authenticated, service_role;


-- 021422's body plus the marked line (APR-01 credits)
create or replace function app.approval_rule_steps(p_org uuid, p_role text, p_gross numeric, p_given numeric, p_net numeric,
                                                   p_readable boolean, p_amount boolean) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_role is null or p_role not in ('manager', 'member') or not coalesce(app.org_has_feature(p_org, 'approvals'), false)
      then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
               'rule_id', r.id, 'kind', r.kind, 'threshold_bp', r.threshold_bp, 'threshold_agorot', r.threshold_agorot,
               'approver_kind', r.approver_kind, 'approver_role', r.approver_role, 'approver_user_id', r.approver_user_id,
               'approved_by', null, 'approved_at', null) order by r.kind, r.created_at, r.id)
        from public.approval_rules r
       where r.organization_id = p_org and r.is_active and p_role = any (r.requester_roles)
         -- APR-01 credits: only the quote rules (a credit rule is judged by app.credit_approval_steps)
         and r.kind in ('quote_discount', 'quote_amount')
         and (r.kind = 'quote_discount' or p_amount)
         and ((r.kind = 'quote_discount' and p_gross > 0 and p_given * 10000 > r.threshold_bp::numeric * p_gross)
              or (r.kind = 'quote_amount' and p_net > r.threshold_agorot)
              or not coalesce(p_readable, false))), '[]'::jsonb)
  end
$$;
revoke all on function app.approval_rule_steps(uuid, text, numeric, numeric, numeric, boolean, boolean)
  from public, anon, authenticated, service_role;


-- app.approval_subject and app.approval_request_subject: 021422's bodies plus the marked lines (APR-01 credits)
create or replace function app.approval_subject(p_org uuid, p_type text, p_id uuid, p_role text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_order public.orders;
  v_deal public.deals;
  v_need jsonb;
  v_parts record;
  v_bp numeric;
  -- APR-01 credits
  v_request public.approval_requests;
begin
  if p_type = 'quote' then
    select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    v_need := app.quote_approval_needs(v_quote, p_role);
    return v_need || jsonb_build_object('found', true, 'open', v_quote.status = 'draft',
      'editable', app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id),
      'fingerprint', app.quote_approval_fingerprint(v_quote));
  elsif p_type = 'order' then
    select * into v_order from public.orders o where o.organization_id = p_org and o.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    select * into v_parts from app.order_discount_parts(v_order);
    return jsonb_build_object('found', true, 'open', v_order.status = 'draft',
      'editable', app.order_editable(p_org, v_order.deal_id, v_order.contact_id, v_order.company_id),
      'discount_bp', case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end,
      'amount_agorot', v_parts.net::bigint, 'below_list', v_parts.below > 0,
      'steps', app.approval_rule_steps(p_org, p_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, true),
      'fingerprint', app.order_approval_fingerprint(v_order));
  elsif p_type = 'deal' then
    select * into v_deal from public.deals d where d.organization_id = p_org and d.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    select * into v_parts from app.deal_discount_parts(p_org, p_id, v_deal.contact_id, v_deal.company_id);
    return jsonb_build_object('found', true, 'open', v_deal.deleted_at is null and v_deal.status <> 'lost',
      'editable', app.quote_editable(p_org, p_id, null),
      'discount_bp', case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end,
      'amount_agorot', v_parts.net::bigint, 'below_list', v_parts.below > 0,
      'steps', app.approval_rule_steps(p_org, p_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, false),
      'fingerprint', app.deal_approval_fingerprint(p_org, p_id));
  elsif p_type = 'credit' then
    -- APR-01 credits: the subject is the request itself (p_id = the request); its facts never change, so it is open while
    -- it is not used and its original document (when it names one) is still active
    select * into v_request from public.approval_requests r
     where r.organization_id = p_org and r.id = p_id and r.subject_type = 'credit';
    if not found then
      return jsonb_build_object('found', false);
    end if;
    return jsonb_build_object('found', true,
      'open', v_request.used_at is null
              and (v_request.credit_document_id is null
                   or exists (select 1 from public.accounting_documents d
                               where d.organization_id = p_org and d.id = v_request.credit_document_id and d.status = 'active')),
      -- review of 3077dfa5, item 2: only the requester (approval_withdraw's own rule), owners and admins withdraw a credit
      -- request
      'editable', coalesce(app.is_admin(p_org), false),
      'discount_bp', 0, 'amount_agorot', v_request.amount_agorot, 'below_list', false,
      'steps', app.credit_approval_steps(p_org, p_role, v_request.amount_agorot),
      'fingerprint', app.credit_approval_fingerprint(v_request.amount_agorot, v_request.credit_document_id,
                                                     v_request.credit_deal_id, v_request.credit_contact_id,
                                                     v_request.credit_company_id));
  elsif p_type = 'price_list' then
    -- owner (575) ב: the list itself; asked by whoever edits the catalog; no amount
    if not exists (select 1 from public.price_lists l where l.organization_id = p_org and l.id = p_id) then
      return jsonb_build_object('found', false);
    end if;
    v_bp := app.price_list_discount(p_org, p_id);
    return jsonb_build_object('found', true, 'open', true,
      'editable', coalesce(app.can_edit_catalog(p_org), false),
      'discount_bp', least(round(v_bp), 10000)::integer, 'amount_agorot', 0, 'below_list', false,
      'steps', app.price_list_steps(p_org, p_id),
      'fingerprint', app.price_list_fingerprint(p_org, p_id));
  end if;
  return jsonb_build_object('found', false);
end;
$$;
revoke all on function app.approval_subject(uuid, text, uuid, text) from public, anon, authenticated, service_role;


-- the request's subject: its type and id
create or replace function app.approval_request_subject(p_request public.approval_requests) returns uuid
language sql immutable
set search_path = ''
as $$
  -- APR-01 credits: a credit request is its own subject
  select coalesce(p_request.quote_id, p_request.order_id, p_request.deal_id, p_request.price_list_id,
                  case when p_request.subject_type = 'credit' then p_request.id end)
$$;
revoke all on function app.approval_request_subject(public.approval_requests) from public, anon, authenticated, service_role;



-- 021454's body plus the marked lines (APR-01 credits)
create or replace function public.approval_decide(p_org uuid, p_request uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_request public.approval_requests;
  v_subject jsonb;
  v_note text;
  v_steps jsonb := '[]'::jsonb;
  v_step jsonb;
  v_mine boolean := false;
  v_left integer := 0;
  v_status text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'decline') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  select * into v_request from public.approval_requests r where r.organization_id = p_org and r.id = p_request for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_request.requested_by = v_uid then
    raise exception 'a request is not approved by who asked for it' using errcode = 'P0001', hint = 'approval:self';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
    if v_step ->> 'approved_by' is null
       and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
      v_mine := true;
    end if;
  end loop;
  if v_request.status <> 'pending' then
    if v_mine or app.is_admin(p_org) then
      return jsonb_build_object('status', v_request.status, 'closed', true);
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not v_mine then
    -- item 3: an approver who changed the list since its last approval may not approve it
    if v_request.subject_type = 'price_list'
       and exists (select 1 from jsonb_array_elements(v_request.steps) s
                    where s.value ->> 'approved_by' is null
                      and app.approval_may_decide(p_org, s.value, v_request.requested_by, v_uid)) then
      raise exception 'a price list is not approved by who changed it' using errcode = 'P0001', hint = 'approval:own_change';
    end if;
    raise exception 'not an approver of this request' using errcode = 'P0001', hint = 'approval:not_approver';
  end if;
  v_note := app.approval_note(p_note);
  if p_decision = 'decline' and v_note is null then
    raise exception 'a decline needs a note' using errcode = 'P0001', hint = 'approval:decline_note';
  end if;

  -- the subject as it is now: a change of its pricing since the request voids it (the role does not matter here)
  if v_request.subject_type = 'quote' then
    perform 1 from public.quotes q where q.organization_id = p_org and q.id = v_request.quote_id for share;
  elsif v_request.subject_type = 'order' then
    perform 1 from public.orders o where o.organization_id = p_org and o.id = v_request.order_id for share;
  elsif v_request.subject_type = 'credit' then
    -- APR-01 credits: the request row itself is the subject (locked above)
    null;
  elsif v_request.subject_type = 'price_list' then
    -- third review: for update, so a stamp or a changer note (which take the list for share) waits for the decision
    perform 1 from public.price_lists l where l.organization_id = p_org and l.id = v_request.price_list_id for update;
  else
    perform 1 from public.deals d where d.organization_id = p_org and d.id = v_request.deal_id for share;
  end if;
  v_subject := app.approval_subject(p_org, v_request.subject_type, app.approval_request_subject(v_request), null);
  if not (v_subject ->> 'found')::boolean or not (v_subject ->> 'open')::boolean
     -- ANS-644: a customer-change request is compared with the deal's lines for the customer it asked for
     or app.approval_current_fingerprint(v_request.customer_change, v_subject) <> v_request.fingerprint
     -- review H1: an ordinary deal request whose deal changed customer
     or app.approval_request_moved(p_org, v_request.subject_type, v_request.deal_id, v_request.customer_change,
                                   v_request.deal_customer) then
    update public.approval_requests r
       set status = 'voided', decided_by = v_uid, decided_at = now()
     where r.organization_id = p_org and r.id = p_request;
    if v_request.requested_by is not null then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (p_org, v_request.requested_by, 'approval', 'הבקשה לאישור בוטלה',
              -- APR-01 credits: the credited document was cancelled meanwhile
              case when v_request.subject_type = 'credit' then 'המסמך שביקשת לזכות בוטל בינתיים.'
                   else 'המחירים השתנו אחרי הבקשה. אפשר לבקש אישור מחדש.' end,
              'approval_request', p_request);
    end if;
    return jsonb_build_object('status', 'voided');
  end if;

  if p_decision = 'decline' then
    v_status := 'declined';
  else
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null
         and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
        v_step := v_step || jsonb_build_object('approved_by', v_uid, 'approved_at', now());
      end if;
      if v_step ->> 'approved_by' is null then
        v_left := v_left + 1;
      end if;
      v_steps := v_steps || jsonb_build_array(v_step);
    end loop;
    v_status := case when v_left = 0 then 'approved' else 'pending' end;
  end if;

  update public.approval_requests r
     set status = v_status,
         steps = case when p_decision = 'approve' then v_steps else r.steps end,
         decided_by = case when v_status = 'pending' then r.decided_by else v_uid end,
         -- a price list's decision on the clock of its stamps and changers (clock_timestamp), so a change made in the
         -- decision's own transaction time window is never taken as before it (third review)
         decided_at = case when v_status = 'pending' then r.decided_at
                           when r.subject_type = 'price_list' then clock_timestamp() else now() end,
         decision_note = case when v_status = 'pending' then r.decision_note else v_note end
   where r.organization_id = p_org and r.id = p_request;

  if v_status <> 'pending' and v_request.requested_by is not null then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (p_org, v_request.requested_by, 'approval',
            case when v_status = 'approved' and v_request.subject_type = 'quote' then 'ההצעה אושרה לשליחה'
                 -- APR-01 credits
                 when v_status = 'approved' and v_request.subject_type = 'credit' then 'הזיכוי אושר'
                 when v_status = 'approved' then 'הבקשה לאישור אושרה'
                 else 'הבקשה לאישור נדחתה' end,
            case when v_status = 'approved' and v_request.subject_type = 'quote' then 'אפשר לסמן את ההצעה כנשלחה.'
                 -- ANS-644
                 when v_status = 'approved' and v_request.customer_change is not null then 'אפשר להחליף את הלקוח.'
                 -- APR-01 credits
                 when v_status = 'approved' and v_request.subject_type = 'credit' then 'אפשר להפיק את הזיכוי בסכום שאושר.'
                 when v_status = 'approved' then 'אפשר להמשיך.'
                 else 'הסיבה מופיעה בדף הבקשות.' end,
            'approval_request', p_request);
  end if;
  return jsonb_build_object('status', v_status, 'left', v_left);
end;
$$;
revoke all on function public.approval_decide(uuid, uuid, text, text) from public, anon;
grant execute on function public.approval_decide(uuid, uuid, text, text) to authenticated;


-- 021454's body plus the marked lines (APR-01 credits)
create or replace function public.approval_inbox(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_waiting jsonb := '[]'::jsonb;
  v_mine jsonb;
  v_row record;
  v_step jsonb;
  v_may boolean;
  v_subject jsonb;
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('allowed', false);
  end if;
  if v_role <> 'viewer' then
    for v_row in
      select r.*, p.full_name as requester_name
        from public.approval_requests r
        left join public.profiles p on p.id = r.requested_by
       where r.organization_id = p_org and r.status = 'pending' and r.requested_by is distinct from v_uid
       order by r.created_at desc, r.id desc
       limit 200
    loop
      v_may := false;
      for v_step in select s.value from jsonb_array_elements(v_row.steps) s loop
        if v_step ->> 'approved_by' is null
           and app.approval_user_may_decide(p_org, v_row.subject_type, v_row.price_list_id, v_step, v_row.requested_by, v_uid) then
          v_may := true;
        end if;
      end loop;
      if v_may then
        -- APR-01 credits: a credit request is its own subject
        v_subject := app.approval_subject(p_org, v_row.subject_type,
                                          coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id,
                                                   case when v_row.subject_type = 'credit' then v_row.id end), null);
        v_waiting := v_waiting || jsonb_build_array(jsonb_build_object(
          'id', v_row.id,
          'subject_type', v_row.subject_type,
          'subject_id', coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id,
                                 -- APR-01 credits: the credited document, else the customer
                                 v_row.credit_document_id, v_row.credit_deal_id, v_row.credit_contact_id, v_row.credit_company_id),
          'quote_id', v_row.quote_id,
          -- APR-01 credits
          'credit', case when v_row.subject_type = 'credit' then jsonb_build_object(
                      'document_id', v_row.credit_document_id, 'deal_id', v_row.credit_deal_id,
                      'contact_id', v_row.credit_contact_id, 'company_id', v_row.credit_company_id,
                      -- owner (1062) ג
                      'total_agorot', v_row.credit_total_agorot) end,
          -- ANS-644: a customer-change request is compared with the deal's lines for the customer it asked for
          'changed', not coalesce((v_subject ->> 'open')::boolean, false)
                     or app.approval_current_fingerprint(v_row.customer_change, v_subject) is distinct from v_row.fingerprint
                     -- review H1
                     or app.approval_request_moved(p_org, v_row.subject_type, v_row.deal_id, v_row.customer_change,
                                                   v_row.deal_customer),
          -- ANS-644
          'customer_change', v_row.customer_change,
          'requester_name', v_row.requester_name,
          'created_at', v_row.created_at,
          'note', v_row.note,
          'discount_bp', v_row.discount_bp,
          'amount_agorot', v_row.amount_agorot,
          'steps', v_row.steps));
      end if;
    end loop;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'subject_type', x.subject_type,
           'subject_id', coalesce(x.quote_id, x.order_id, x.deal_id, x.price_list_id,
                                  -- APR-01 credits
                                  x.credit_document_id, x.credit_deal_id, x.credit_contact_id, x.credit_company_id),
           'quote_id', x.quote_id,
           -- APR-01 credits
           'credit', case when x.subject_type = 'credit' then jsonb_build_object(
                       'document_id', x.credit_document_id, 'deal_id', x.credit_deal_id,
                       'contact_id', x.credit_contact_id, 'company_id', x.credit_company_id, 'used_at', x.used_at,
                       -- owner (1062) ג
                       'total_agorot', x.credit_total_agorot) end,
           'status', x.status,
           'created_at', x.created_at,
           'decided_at', x.decided_at,
           'decision_note', x.decision_note,
           'discount_bp', x.discount_bp,
           'amount_agorot', x.amount_agorot,
           -- ANS-644
           'customer_change', x.customer_change) order by x.created_at desc, x.id desc), '[]'::jsonb)
    into v_mine
    from (select r.id, r.subject_type, r.quote_id, r.order_id, r.deal_id, r.price_list_id, r.status, r.created_at, r.decided_at,
                 r.decision_note, r.discount_bp, r.amount_agorot,
                 -- ANS-644
                 r.customer_change,
                 -- APR-01 credits
                 r.credit_document_id, r.credit_deal_id, r.credit_contact_id, r.credit_company_id, r.used_at,
                 r.credit_total_agorot
            from public.approval_requests r
           where r.organization_id = p_org and r.requested_by = v_uid and r.created_at > now() - interval '30 days'
           order by r.created_at desc, r.id desc
           limit 50) x;
  return jsonb_build_object('allowed', true, 'waiting', v_waiting, 'mine', v_mine);
end;
$$;
revoke all on function public.approval_inbox(uuid) from public, anon;
grant execute on function public.approval_inbox(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Erasure: app.approval_requests_erase (review of 3077dfa5, item 4(b))
-- ----------------------------------------------------------------------------
-- 021422's body plus the marked lines (APR-01 credits)
create or replace function app.approval_requests_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with erased as (
    update public.approval_requests r
       set note = null, decision_note = null
     where r.organization_id = new.organization_id
       and (exists (select 1 from public.quotes q
                     where q.organization_id = r.organization_id and q.id = r.quote_id
                       and ((new.entity_type = 'deals' and (q.deal_id = new.entity_id or q.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (q.contact_id = new.entity_id or q.former_contact_id = new.entity_id))))
         -- review F3: a deal request whose deal was the contact's (now, or unlinked: by the purge's FK set-null or by hand,
         -- found by the deal's audit entries, as RVW-45 does for documents and payments)
         -- (second review, item 4) only a request made while the deal was still the contact's: at or before the entry that
         -- unlinked the contact. A contact is purged before it is erased, so no deal still names it (that branch is dead).
         or (new.entity_type = 'contacts' and r.deal_id is not null
             and exists (select 1 from public.audit_log a
                          where a.organization_id = r.organization_id and a.entity_type = 'deals' and a.entity_id = r.deal_id
                            and a.action = 'update' and a.changes -> 'contact_id' ->> 'old' = new.entity_id::text
                            and r.created_at <= a.created_at))
         or exists (select 1 from public.orders o
                     where o.organization_id = r.organization_id and o.id = r.order_id
                       and ((new.entity_type = 'deals' and (o.deal_id = new.entity_id or o.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (o.contact_id = new.entity_id or o.former_contact_id = new.entity_id))
                         or (new.entity_type = 'companies' and (o.company_id = new.entity_id or o.former_company_id = new.entity_id))))
         -- review of 3077dfa5, item 4(b): a credit request whose customer is the erased record (now: the request's own
         -- customer, its original's or its deal's; or unlinked: the original's or the deal's audit entry that took the contact
         -- off, made at or after the request). A purged customer's own requests went with it (cascade).
         or (r.subject_type = 'credit'
             and ((new.entity_type = 'contacts' and r.credit_contact_id = new.entity_id)
                  or (new.entity_type = 'companies' and r.credit_company_id = new.entity_id)
                  or (new.entity_type = 'deals' and r.credit_deal_id = new.entity_id)
                  or exists (select 1 from public.accounting_documents d
                              where d.organization_id = r.organization_id and d.id = r.credit_document_id
                                and ((new.entity_type = 'contacts' and d.contact_id = new.entity_id)
                                     or (new.entity_type = 'companies' and d.company_id = new.entity_id)
                                     or (new.entity_type = 'deals' and d.deal_id = new.entity_id)))
                  or (new.entity_type = 'contacts'
                      and exists (select 1 from public.deals d
                                   where d.organization_id = r.organization_id and d.id = r.credit_deal_id
                                     and d.contact_id = new.entity_id))
                  or (new.entity_type = 'contacts'
                      and exists (select 1 from public.audit_log a
                                   where a.organization_id = r.organization_id
                                     and ((a.entity_type = 'accounting_documents' and a.entity_id = r.credit_document_id)
                                          or (a.entity_type = 'deals' and a.entity_id = r.credit_deal_id))
                                     and a.action = 'update' and a.changes -> 'contact_id' ->> 'old' = new.entity_id::text
                                     and r.created_at <= a.created_at)))))
    returning r.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  if cardinality(v_ids) > 0 then
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = new.organization_id and a.entity_type = 'approval_requests' and a.entity_id = any (v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.approval_requests_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_approval_requests_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('deals', 'contacts', 'companies') and new.entity_id is not null)
  execute function app.approval_requests_erase();
