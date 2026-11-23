-- =============================================================================
-- DOC-15 part 3 (owner, 18 November 2026, answers (413) ג and (414) א): org_document_settings.document_delivery works.
-- 'system' (the default, no row = 'system'): OUR email sends the customer the link to the document's page (021324), by a person
-- from the documents card and automatically when the server records a document the invoicing provider issued. 'provider': the
-- provider emails it (20261006021342_document_delivery_provider.sql) and nothing is queued by us.
-- This file: the person's send, the automatic send, the template, the message's rule and its link.
-- The email composer's branch is 20261006021341_document_message_compose.sql; app.job_payload_ok is 20261006021340_document_message_payload.sql.
-- =============================================================================
-- * The job is an OPS-04 message.send of the SERVICE type requested_document with ids only: channel 'email', message_type,
--   template_id, document_id, contact_id and, on a person's send, reply_to_user_id. app.job_payload_ok takes `document_id`
--   only on a requested_document to a contact by email, with no files, rule, button, deal, event time or other subject.
--   The SMS composer never sees such a job (email only; lead's choice: the owner asked for email).
-- * The customer: the document's contact, else its deal's contact (app.document_message_customer), live; its CURRENT email.
-- * public.document_message_send(org, document) (invoker: the document read under the caller's RLS) hands over to
--   app.document_message_enqueue (definer, granted to authenticated for that wrapper; it judges everything itself): the rights
--   of the document's link (app.document_link_check: app.can_record_documents or app.can_issue_documents, a document the
--   caller reads by app.document_link_readable), a member who may write in a writable business (app.can_write), the `documents`
--   key, a type of app.document_link_types(), an active document with a live record, public pages open (the link must open),
--   document_delivery 'system' (else hint document_message:provider_delivery), a customer the sender reads with a plain email,
--   the card's 30 emails a person an hour (the person's lock record_email:<user> is taken before the template seed's lock),
--   and the business's DRAFT template. Every refusal has its hint (document_message:*, document_link:*, record_email:*).
--   The sender is judged again by the composer (app.document_sender_may: an active member who may still send the link).
-- * The template: one email template of type requested_document with the server-only mark notice_kind 'document_link', seeded
--   when it is needed while the business has no marked one (a business at the 50 cap, or with a template of the same name,
--   gets it once there is room; until then the send answers document_message:no_template). It is kept for a person's write
--   like the instant replies (021233): trigger message_templates_document_link refuses deleting it (hint
--   message_template:document_link_delete) and changing its channel, type or mark (hint message_template:document_link_kind);
--   a person edits its name, subject, wording, locale and switch. {קישור למסמך} is allowed only on that mark
--   (app.message_notice_fields; TS NOTICE_KIND_FIELDS) and is a merge field (app.message_merge_fields; TS MESSAGE_MERGE_FIELDS).
--   A template with a notice_kind stays refused on every person's and rule's free send path (unchanged).
-- * Automatic (trigger accounting_documents_zz_document_message, AFTER INSERT of a row with a provider id, acting only while
--   public.invoice_issue_record names its request in the setting app.document_issue_request, 20261006021343): one decision per
--   request (app.document_request_ours): our email is queued only when the request was opened with send_email false and under
--   'system' (021342 stores `delivery`; an older request without it: send_email true = the provider emails it, false =
--   ours), never by the current document_delivery. One job per document, once (app.document_messages, RLS on, no grants, one
--   row per document with its request and outcome: queued | no_customer | no_address | no_template | closed); any outcome
--   but queued tells the requester while an active member, else the active owners and admins, once (a `system` notice with
--   the document's type and number only, app.document_message_notice). It runs in its own exception block, so a failure
--   never fails the record; no session, so no person's cap; the reply-to is empty and {שם הנציג} is the contact's owner while
--   an active member who is not a viewer, else the business's name.
-- * app.document_message_refusal is the one rule the composer asks right before it sends: the document still active, of a
--   link type, its record live, the key, public pages open, the same customer, the marked template; for a person's job the
--   sender still may send it (sender_gone); for an automatic job its once-row naming this job and its request still saying
--   our email sends it (the stored choice, delivery_changed otherwise).
-- * The link is minted LAST by the composer (app.document_message_link_issue): one more live link of the document
--   (app.document_link_token_issue, 021338, made_by 'message'); up to 10 links work at once, an 11th revokes the oldest
--   (owner (456) א). Audited
--   'document_link' with {link: 'created', via: 'message', job_id} and the document's ids (never the token).
-- * public.document_message_queue(org, document) (definer, the rights of the link) lists the document's emails of the last 30
--   days, waiting | sent | not_sent with a reason code; never an address.
-- * Owner (453) ב (23 November 2026): a provider-issued document goes to the customer (app.document_customer_of) by EMAIL;
--   with no email, by SMS with the link (service type requested_document, through the same OPS-04 message.send and the SMS
--   composer, 20261006021344_document_message_sms.sql, so SMS-06's balance, consent_service_blocked and the sending rules
--   apply; the job is not queued while app.collection_sms_room says no room, outcome no_sms); with neither, nothing is sent
--   (outcome no_address). Every outcome but queued is told once to the requester and reads "לא נשלח ללקוח" on the documents
--   card and list (public.document_send_outcomes, definer, the documents' link-reading rule, outcome and channel only). This
--   holds in both delivery modes: under 'provider' only a request with send_email true is the provider's; with send_email
--   false (the provider has no address, or a credit, whose provider call carries no email request) ours goes by email, else
--   SMS. A marked SMS template (notice_kind document_link, channel sms, DRAFT wording) is seeded beside the email one under the
--   same rules and protection. A list full of templates (50) is told as such (owner (457) א, hint
--   document_message:templates_full for a person's send). The manual button stays email only.
--   Intended (as COL-07): no SMS is queued while app.collection_sms_room says no room (the `sms` key off, or no loaded balance);
--   the outcome is no_sms and the notice says which. A queued message that ends without being sent (the queue's refusal:
--   consent, 24 hours waiting for SMS balance; the composer's refusal; dead) is turned into outcome not_sent with its end_code
--   by the sweep app.document_message_ends (pg_cron crm-document-message-ends, every 5 minutes) and told once (a sent one
--   becomes outcome sent; a row 8 days old whose job never ended is taken once as not_sent/other); the card's list
--   (public.document_message_queue) shows each message's channel and a reason for the SMS codes.
--   A template that already holds the seeded name makes the seed take the first free " (2)".." (9)" (review item E).
-- * Review of 23 November 2026: when the trigger's block fails, its handler records 'closed' and tells
--   the requester in a block of its own. The marked template keeps {קישור למסמך} (hint message_template:document_link_field)
--   and the composer refuses one without it (template_changed). A queued person's email is refused delivery_changed once the
--   business chose the provider. Intended: a request a person closed and that is recorded later on the late lookup path
--   (invoice_issue_record's v_late) also triggers the automatic email, by the request's stored choice.
--   Accepted: the documents card's "email from the system" reads the customer under the person's RLS, while the server's
--   customer rule is a definer; a person's send is judged by the sender's own reading anyway (record_email_readable).
-- Every statement is safe to run twice. No drops, no row removal.

-- ----------------------------------------------------------------------------
-- The mark and the merge field
-- ----------------------------------------------------------------------------
alter table public.message_templates
  drop constraint if exists message_templates_notice_kind_check,
  add constraint message_templates_notice_kind_check
    check (notice_kind is null or notice_kind in ('punch_card_low', 'punch_card_expiry',
                                                  'meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour',
                                                  'signature_reminder', 'instant_reply_open', 'instant_reply_closed',
                                                  'collection_reminder', 'review_request', 'quote_reminder',
                                                  'document_link')) not valid;
alter table public.message_templates validate constraint message_templates_notice_kind_check;

-- 021235's list, plus {קישור למסמך} (DOC-15 part 3), mirrored by MESSAGE_MERGE_FIELDS
create or replace function app.message_merge_fields() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['שם פרטי', 'שם מלא', 'שם הנציג', 'שם העסק', 'תאריך', 'שעה', 'מסמך', 'סכום', 'מועד תשלום', 'קישור להצעה',
               'טלפון העסק', 'כתובת העסק', 'תוקף', 'תוכן העדכון', 'קישור הסרה', 'קוד אימות', 'שם הכרטיסייה', 'כניסות',
               'מיקום', 'קישור', 'שם המסמך', 'קישור לביקורת', 'קישור למסמך']::text[]
$$;
revoke all on function app.message_merge_fields() from public, anon;

-- 021218's rule, plus the document link's mark (mirrored by NOTICE_KIND_FIELDS)
create or replace function app.message_notice_fields(p_type text, p_notice_kind text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case
    when p_type = 'requested_document' and p_notice_kind = 'signature_reminder' then array['תאריך', 'קישור', 'שם המסמך']::text[]
    when p_type = 'requested_document' and p_notice_kind = 'document_link' then array['קישור למסמך']::text[]
    else '{}'::text[]
  end
$$;
revoke all on function app.message_notice_fields(text, text) from public, anon;

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
-- the automatic send, once per document
create table if not exists app.document_messages (
  organization_id uuid not null,
  document_id     uuid not null,
  job_id          uuid,
  -- the issue request whose stored choice (send_email not true) queued it
  request_id      uuid,
  -- owner (453) ב: by email, else by SMS; no_address = neither (the document reads "לא נשלח ללקוח", as every outcome but queued)
  channel         text check (channel in ('email', 'sms')),
  -- queued, then (the sweep app.document_message_ends) sent or not_sent; the rest are decided when the document is recorded
  outcome         text not null check (outcome in ('queued', 'sent', 'no_customer', 'no_address', 'no_template', 'no_sms', 'closed',
                                                    'not_sent')),
  -- review: the reason a queued job ended without being sent (outcome not_sent): consent | sms_balance | other
  end_code        text check (end_code is null or end_code in ('consent', 'sms_balance', 'other')),
  created_at      timestamptz not null default now(),
  primary key (organization_id, document_id),
  constraint document_messages_document_fk foreign key (organization_id, document_id)
    references public.accounting_documents (organization_id, id) on delete cascade
);
create index if not exists document_messages_job_idx on app.document_messages (job_id) where job_id is not null;
create index if not exists document_messages_queued_idx on app.document_messages (created_at) where outcome = 'queued';
alter table app.document_messages enable row level security;
revoke all on app.document_messages from public, anon, authenticated, service_role;

create table if not exists app.document_link_template_seeds (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  seeded_at       timestamptz not null default now()
);
alter table app.document_link_template_seeds enable row level security;
revoke all on app.document_link_template_seeds from public, anon, authenticated, service_role;

-- the jobs of a document, for its list
create index if not exists jobs_document_message_idx on app.jobs (organization_id, ((payload ->> 'document_id')))
  where kind = 'message.send' and payload ? 'document_id';

-- ----------------------------------------------------------------------------
-- The template: seeded while the business has no marked one, DRAFT wording (DEFAULT_DOCUMENT_LINK_TEMPLATES in
-- src/features/document-links/templates.ts; tests/unit/document-links.test.ts keeps the two equal)
-- ----------------------------------------------------------------------------
create or replace function app.seed_document_link_templates(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_channel text;
  v_name text;
begin
  if p_org is null then
    return;
  end if;
  -- one marked template per channel (owner (453) ב: email, and SMS when the customer has no email). A marked template is
  -- kept (message_templates_document_link: never deleted, never another channel, type or mark), so each is seeded while the
  -- business has none of its channel, on every call: a business that was at the 50 cap, or held a template of the same name,
  -- gets it once there is room
  foreach v_channel in array array['email', 'sms'] loop
    continue when exists (select 1 from public.message_templates t
                           where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = v_channel);
    v_name := case v_channel when 'email' then 'מסמך ללקוח (אימייל)' else 'מסמך ללקוח (SMS)' end;
    -- one insert at a time per business (message_templates_cap's lock), the cap judged here for every caller
    perform pg_advisory_xact_lock(hashtextextended('message_templates:' || p_org::text, 0));
    continue when (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50
      or exists (select 1 from public.message_templates t
                  where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = v_channel);
    -- review item E: a template of the business already holds the name: the first free variant " (2)" .. " (9)"
    if exists (select 1 from public.message_templates t where t.organization_id = p_org and lower(t.name) = lower(v_name)) then
      select v_name || ' (' || n || ')' into v_name
        from generate_series(2, 9) n
       where not exists (select 1 from public.message_templates t
                          where t.organization_id = p_org and lower(t.name) = lower(v_name || ' (' || n || ')'))
       order by n limit 1;
      continue when not found;
    end if;
    -- when it was first seeded (history only; it decides nothing)
    insert into app.document_link_template_seeds (organization_id) values (p_org) on conflict (organization_id) do nothing;
    begin
      if v_channel = 'email' then
        insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
        values (p_org, v_name, 'email', 'requested_document', '{מסמך} מ{שם העסק}',
                'שלום {שם פרטי},' || chr(10) || chr(10) || '{מסמך} מ{שם העסק} מחכה לך כאן: {קישור למסמך}' || chr(10) || chr(10)
                  || 'בכל שאלה אפשר לפנות אלינו{ בטלפון {טלפון העסק}}.' || chr(10) || chr(10) || '{שם העסק}',
                'document_link', 'document-link-draft-1');
      else
        insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, wording_version)
        values (p_org, v_name, 'sms', 'requested_document', null, '{שם העסק}: {מסמך} מחכה לך כאן: {קישור למסמך}',
                'document_link', 'document-link-sms-draft-1');
      end if;
    exception when others then
      raise warning 'document link template not seeded for business % (SQLSTATE %)', p_org, sqlstate;
    end;
  end loop;
end;
$$;
revoke all on function app.seed_document_link_templates(uuid) from public, anon, authenticated, service_role;

-- The business's template for the document's message on a channel: the active marked one, sendable now; null = none
create or replace function app.document_message_template(p_org uuid, p_channel text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.seed_document_link_templates(p_org);
  select t.id into v_id from public.message_templates t
   where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = p_channel
     and t.message_type = 'requested_document' and t.is_active
   order by t.created_at, t.id
   limit 1;
  if v_id is null or app.message_template_sendable(p_org, v_id) is not null then
    return null;
  end if;
  return v_id;
end;
$$;
revoke all on function app.document_message_template(uuid, text) from public, anon, authenticated, service_role;

-- owner (457) א: the marked template is missing because the list is full (50); the notice and the refusal say what to do
create or replace function app.document_template_list_full(p_org uuid, p_channel text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not exists (select 1 from public.message_templates t
                      where t.organization_id = p_org and t.notice_kind = 'document_link' and t.channel = p_channel)
     and (select count(*) from public.message_templates t where t.organization_id = p_org) >= 50
$$;
revoke all on function app.document_template_list_full(uuid, text) from public, anon, authenticated, service_role;


-- The marked template is kept for a person's write (021233's rule for the instant replies): never deleted, never moved to
-- another channel, type or mark; a person edits its name, subject, wording, locale and switch. A switched-off or broken one
-- is told by the automatic send's notice (app.document_message_notice).
create or replace function app.message_templates_document_link() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or pg_trigger_depth() <> 1 then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if old.notice_kind = 'document_link' then
      raise exception 'the documents email template is not deleted' using errcode = 'P0001',
        hint = 'message_template:document_link_delete';
    end if;
    return old;
  end if;
  if old.notice_kind = 'document_link'
     and (new.channel, new.message_type, new.notice_kind) is distinct from (old.channel, old.message_type, old.notice_kind) then
    raise exception 'the documents email template keeps its channel and type' using errcode = 'P0001',
      hint = 'message_template:document_link_kind';
  end if;
  -- review item D: the template's whole point is the document's link
  if old.notice_kind = 'document_link' and position('{קישור למסמך}' in coalesce(new.body, '')) = 0 then
    raise exception 'the documents email template keeps the document link field' using errcode = 'P0001',
      hint = 'message_template:document_link_field';
  end if;
  return new;
end;
$$;
revoke all on function app.message_templates_document_link() from public, anon;
grant execute on function app.message_templates_document_link() to authenticated;

create or replace trigger message_templates_document_link before update or delete on public.message_templates
  for each row execute function app.message_templates_document_link();

-- ----------------------------------------------------------------------------
-- The document's customer: its contact, else its deal's contact; live; null = none
-- ----------------------------------------------------------------------------
create or replace function app.document_customer_of(p_org uuid, p_contact uuid, p_deal uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select c.id from public.contacts c
      where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null),
    (select c.id from public.deals d
       join public.contacts c on c.organization_id = d.organization_id and c.id = d.contact_id and c.deleted_at is null
      where p_contact is null and d.organization_id = p_org and d.id = p_deal and d.deleted_at is null))
$$;
revoke all on function app.document_customer_of(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- the same rule for a recorded document (the provider path's send_email judges it on the issue request's source, 021342)
create or replace function app.document_message_customer(p_doc public.accounting_documents) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select app.document_customer_of(p_doc.organization_id, p_doc.contact_id, p_doc.deal_id)
$$;
revoke all on function app.document_message_customer(public.accounting_documents) from public, anon, authenticated, service_role;

-- The document's delivery setting: no row = 'system'
create or replace function app.document_delivery_of(p_org uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.document_delivery from public.org_document_settings s where s.organization_id = p_org), 'system')
$$;
revoke all on function app.document_delivery_of(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Who may still send a document's link by our email (the composer judges a queued person's send again): an active member
-- by role owner, admin or manager (app.can_record_documents / app.can_issue_documents by role), or a manager or member with
-- the PRM-01 grant `documents` or `issue_documents` while the plan holds granular_permissions (app.has_grant's rule for a
-- named person; keep in step)
-- ----------------------------------------------------------------------------
create or replace function app.document_sender_may(p_org uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
     where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
       and (m.role in ('owner', 'admin', 'manager')
            or (m.role = 'member'
                and coalesce(app.org_has_feature(p_org, 'granular_permissions'), false)
                and exists (select 1 from public.member_permissions mp
                             where mp.organization_id = p_org and mp.user_id = p_user
                               and mp.permissions && array['documents', 'issue_documents']::text[]))))
$$;
revoke all on function app.document_sender_may(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- One decision per issue request: our message sends the document unless the request asked the provider to email it
-- (send_email true; also a request opened before 021342 under the old provider_sends_email). Owner (453) ב: under
-- 'provider' with send_email false (the provider has no address) our SMS goes, and a credit (whose provider call carries
-- no email request) goes by our email, else SMS. The payload's `delivery` stays information only.
-- ----------------------------------------------------------------------------
create or replace function app.document_request_ours(p_req app.invoice_issue_requests) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_req.id is not null and coalesce(p_req.payload ->> 'send_email', 'false') <> 'true'
$$;
revoke all on function app.document_request_ours(app.invoice_issue_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The one rule the composer asks about a document's email, right before it goes
-- ----------------------------------------------------------------------------
create or replace function app.document_message_refusal(p_job app.jobs, p_doc public.accounting_documents, p_contact uuid,
                                                        p_template public.message_templates)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_req app.invoice_issue_requests;
begin
  if p_doc.id is null or p_doc.organization_id is distinct from p_job.organization_id then
    return 'document_changed';
  end if;
  if not coalesce(app.org_has_feature(p_doc.organization_id, 'documents'), false) then
    return 'feature_off';
  end if;
  if p_doc.status <> 'active' or not (p_doc.doc_type = any (app.document_link_types()))
     or not app.document_link_record_live(p_doc) then
    return 'document_changed';
  end if;
  if not coalesce(app.org_public_pages_open(p_doc.organization_id), false) then
    return 'pages_closed';
  end if;
  if p_contact is null or app.document_message_customer(p_doc) is distinct from p_contact then
    return 'customer_changed';
  end if;
  if p_template.notice_kind is distinct from 'document_link'
     or position('{קישור למסמך}' in coalesce(p_template.body, '')) = 0 then
    return 'template_changed';
  end if;
  if p_job.payload ? 'reply_to_user_id' then
    -- a person's send: the sender is still an active member who may send the document's link
    if (p_job.payload ->> 'reply_to_user_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not app.document_sender_may(p_doc.organization_id, (p_job.payload ->> 'reply_to_user_id')::uuid) then
      return 'sender_gone';
    end if;
    -- review item E: a queued person's email is not sent once the business chose the provider
    if app.document_delivery_of(p_doc.organization_id) <> 'system' then
      return 'delivery_changed';
    end if;
    return null;
  end if;
  -- an automatic send: its once-row names this job, and the issue request it was queued for still says our email sends it
  -- (the choice stored when the request was opened; a later change of document_delivery does not move it)
  select r.* into v_req
    from app.document_messages m
    join app.invoice_issue_requests r on r.organization_id = m.organization_id and r.id = m.request_id
   where m.organization_id = p_doc.organization_id and m.document_id = p_doc.id and m.job_id = p_job.id;
  if v_req.id is null then
    return 'unsupported';
  end if;
  if not app.document_request_ours(v_req) then
    return 'delivery_changed';
  end if;
  return null;
end;
$$;
revoke all on function app.document_message_refusal(app.jobs, public.accounting_documents, uuid, public.message_templates)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- A new customer link for a message: ADDED beside the document's earlier links (021338); the token answered once
-- ----------------------------------------------------------------------------
create or replace function app.document_message_link_issue(p_doc public.accounting_documents, p_user uuid, p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if p_doc.id is null or p_doc.status <> 'active' or not app.document_link_record_live(p_doc) then
    return null;
  end if;
  v_token := app.document_link_token_issue(p_doc.organization_id, p_doc.id, p_user, 'message', p_job);
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_doc.organization_id, p_user, 'document_link', 'accounting_documents', p_doc.id,
          jsonb_build_object('link', 'created', 'via', 'message', 'job_id', p_job,
                             'contact_id', p_doc.contact_id, 'deal_id', p_doc.deal_id, 'company_id', p_doc.company_id));
  return v_token;
end;
$$;
revoke all on function app.document_message_link_issue(public.accounting_documents, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The person's send: the definer half judges and queues
-- ----------------------------------------------------------------------------
create or replace function app.document_message_enqueue(p_org uuid, p_document uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_doc public.accounting_documents;
  v_contact uuid;
  v_owner uuid;
  v_team uuid;
  v_email text;
  v_template uuid;
  v_found integer;
  v_job uuid;
begin
  if v_user is null or p_org is null or p_document is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- a member who may write (never a viewer or a support session) in a writable business
  if not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501', hint = 'document_message:not_permitted';
  end if;
  -- the rights of the document's link, for a document the caller reads (42501 otherwise)
  v_doc := app.document_link_check(p_org, p_document);
  if not coalesce(app.org_has_feature(p_org, 'documents'), false) then
    raise exception 'documents are not in this plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not (v_doc.doc_type = any (app.document_link_types())) then
    raise exception 'this document type has no customer link' using errcode = 'P0001', hint = 'document_link:type';
  end if;
  if v_doc.status <> 'active' then
    raise exception 'the document is cancelled' using errcode = 'P0001', hint = 'document_link:cancelled';
  end if;
  if not app.document_link_record_live(v_doc) then
    raise exception 'the document''s record is not live' using errcode = 'P0001', hint = 'document_link:deleted';
  end if;
  if not coalesce(app.org_public_pages_open(p_org), false) then
    raise exception 'the customer link cannot open now' using errcode = 'P0001', hint = 'document_message:link_closed';
  end if;
  -- the business chose the invoicing provider to email its documents: our system sends none
  if app.document_delivery_of(p_org) <> 'system' then
    raise exception 'the provider emails the documents' using errcode = 'P0001', hint = 'document_message:provider_delivery';
  end if;

  -- the customer, live and readable by the sender, with a plain email
  v_contact := app.document_message_customer(v_doc);
  if v_contact is not null then
    select c.owner_id, c.team_id, c.email into v_owner, v_team, v_email
      from public.contacts c where c.organization_id = p_org and c.id = v_contact;
  end if;
  if v_contact is null or not app.record_email_readable(p_org, 'contact', v_contact, v_owner, v_team) then
    raise exception 'the document has no customer to send to' using errcode = 'P0001', hint = 'document_message:no_contact';
  end if;
  if not coalesce(app.email_address_ok(nullif(btrim(coalesce(v_email, '')), '')), false) then
    raise exception 'the customer has no email' using errcode = 'P0001', hint = 'record_email:no_address';
  end if;

  -- the card's cap: 30 a person an hour across every business, counted under a lock of the person; the person's lock is
  -- taken before the template seed's lock (every send path takes record_email:<user> first)
  perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_user::text, 0));
  v_found := app.automation_email_sent_last_hour(v_user);
  if v_found >= app.record_email_hourly_limit() then
    raise exception 'too many emails this hour' using errcode = 'P0001', hint = 'record_email:rate';
  end if;

  v_template := app.document_message_template(p_org, 'email');
  if v_template is null then
    if app.document_template_list_full(p_org, 'email') then
      raise exception 'the template list is full' using errcode = 'P0001', hint = 'document_message:templates_full';
    end if;
    raise exception 'no email template for documents' using errcode = 'P0001', hint = 'document_message:no_template';
  end if;

  v_job := app.enqueue_job(p_org, 'message.send',
                           jsonb_build_object('channel', 'email', 'message_type', 'requested_document', 'template_id', v_template,
                                              'document_id', v_doc.id, 'contact_id', v_contact, 'reply_to_user_id', v_user),
                           null);
  return jsonb_build_object('job_id', v_job, 'paused', coalesce(app.customer_sending_paused(p_org), false));
end;
$$;
revoke all on function app.document_message_enqueue(uuid, uuid) from public, anon;
grant execute on function app.document_message_enqueue(uuid, uuid) to authenticated;

-- The invoker half: the document as the caller reads it (RLS), then the definer judges everything again
create or replace function public.document_message_send(p_org uuid, p_document uuid) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform 1 from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.document_message_enqueue(p_org, p_document);
end;
$$;
revoke all on function public.document_message_send(uuid, uuid) from public, anon;
grant execute on function public.document_message_send(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The document's emails and their state, for whoever manages its link; never an address
-- ----------------------------------------------------------------------------
create or replace function public.document_message_queue(p_org uuid, p_document uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
begin
  if auth.uid() is null or p_org is null or p_document is null
     or not (coalesce(app.can_record_documents(p_org), false) or coalesce(app.can_issue_documents(p_org), false)) then
    return '[]'::jsonb;
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  if not found or not app.document_link_readable(v_doc) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'job_id', j.id,
             'created_at', j.created_at,
             'automatic', not (j.payload ? 'reply_to_user_id'),
             'channel', j.payload ->> 'channel',
             'sender_id', j.payload ->> 'reply_to_user_id',
             'state', case when j.status = 'done' then 'sent'
                           when j.status in ('queued', 'running', 'failed') then 'waiting'
                           else 'not_sent' end,
             'reason', case when j.status in ('refused', 'dead') then
                              case when j.last_error in ('refused:consent_blocked', 'refused:consent_suppressed')
                                        or (j.provider is null and j.provider_error_code in ('consent_blocked', 'consent_suppressed'))
                                   then 'consent'
                                   when j.last_error = 'refused:sms_balance_expired'
                                        or (j.provider is null and j.provider_error_code = 'sms_balance') then 'sms_balance'
                                   when j.provider is null and j.provider_error_code = 'marketing_sms_off' then 'sms_off'
                                   when j.provider is null and j.provider_error_code in ('no_address', 'bad_address') then 'no_address'
                                   when j.provider is null and j.provider_error_code in ('document_changed', 'customer_changed', 'record_gone') then 'document_changed'
                                   when j.provider is null and j.provider_error_code = 'pages_closed' then 'pages_closed'
                                   when j.provider is null and j.provider_error_code = 'delivery_changed' then 'delivery_changed'
                                   when j.last_error = 'refused:pause_expired' then 'paused'
                                   else 'other' end
                       end)
           order by j.created_at desc, j.id)
      from (select * from app.jobs j
             where j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'document_id'
               and (j.payload ->> 'document_id') = p_document::text
               and j.created_at > now() - interval '30 days'
             order by j.created_at desc, j.id
             limit 20) j), '[]'::jsonb);
end;
$$;
revoke all on function public.document_message_queue(uuid, uuid) from public, anon;
grant execute on function public.document_message_queue(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The automatic send of a document the provider issued (no session; once per document), decided by its issue request
-- ----------------------------------------------------------------------------
-- When the automatic email is not queued, the requester (while an active member), else the active owners and admins, are
-- told once: the document's type and number only, never the customer.
create or replace function app.document_message_notice(p_doc public.accounting_documents, p_req app.invoice_issue_requests,
                                                       p_outcome text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text := 'מסמך לא נשלח ללקוח';
  v_body text;
  v_provider boolean := coalesce(p_req.payload ->> 'delivery', 'system') = 'provider';
begin
  v_body := btrim(app.document_type_label(p_doc.doc_type) || coalesce(' ' || left(p_doc.number, 40), ''))
            || ' הופק ולא נשלח ללקוח, '
            || case p_outcome
                 when 'no_customer' then 'כי אין למסמך נמען. '
                 when 'no_address' then 'כי לנמען אין אימייל ואין טלפון. '
                 when 'no_sms' then case when not coalesce(app.org_has_feature(p_doc.organization_id, 'sms'), false)
                                         then 'כי לנמען אין אימייל, ושליחת SMS אינה כלולה בחבילה של העסק. '
                                         else 'כי לנמען אין אימייל, ואין לעסק יתרת SMS. ' end
                 when 'not_sent_consent' then 'כי הנמען ביקש לא לקבל הודעות. '
                 when 'not_sent_sms_balance' then 'כי יתרת ה-SMS של העסק נגמרה לפני השליחה. '
                 when 'not_sent_other' then 'כי ההודעה אליו לא יצאה. '
                 when 'templates_full' then 'כי רשימת התבניות מלאה (50). '
                 when 'no_template' then 'כי תבנית ההודעה למסמכים כבויה או לא תקינה. '
                 else 'כי העסק לא יכול לשלוח אותו כרגע. ' end
            || case p_outcome
                 -- owner (457) א
                 when 'templates_full' then 'מחקו תבנית שלא בשימוש כדי שמסמכים יישלחו ללקוחות אוטומטית.'
                 when 'no_sms' then case when not coalesce(app.org_has_feature(p_doc.organization_id, 'sms'), false)
                                         then 'הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.'
                                         else 'טענו יתרת SMS, או הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.' end
                 when 'not_sent_sms_balance' then 'טענו יתרת SMS, או הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.'
                 -- a card send to a blocked address is refused too
                 when 'not_sent_consent' then 'הכתובת חסומה לשליחה. אפשר לשלוח ללקוח בדרך אחרת.'
                 -- under 'provider' the card's email from the system is refused (document_message:provider_delivery)
                 when 'no_address' then case when v_provider then 'הוסיפו ללקוח אימייל ושלחו אותו מאתר ספק החשבוניות.'
                                             else 'הוסיפו ללקוח אימייל או טלפון ושלחו אותו מכרטיס המסמכים.' end
                 else case when v_provider then 'שלחו אותו מאתר ספק החשבוניות.'
                           else 'אפשר לשלוח אותו מכרטיס המסמכים.' end end;
  if exists (select 1 from public.memberships m
              where m.organization_id = p_doc.organization_id and m.user_id = p_req.requested_by and m.status = 'active') then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_doc.organization_id, p_req.requested_by, 'system', v_title, v_body);
  else
    insert into public.notifications (organization_id, user_id, type, title, body)
    select m.organization_id, m.user_id, 'system', v_title, v_body
      from public.memberships m
     where m.organization_id = p_doc.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
end;
$$;
revoke all on function app.document_message_notice(public.accounting_documents, app.invoice_issue_requests, text)
  from public, anon, authenticated, service_role;

create or replace function app.document_message_auto(p_doc public.accounting_documents, p_req app.invoice_issue_requests)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_contact uuid;
  v_email text;
  v_phone text;
  v_channel text;
  v_template uuid;
  v_outcome text;
  v_notice text;
  v_job uuid;
begin
  if p_doc.id is null or p_doc.provider is null or p_doc.provider_document_id is null or p_doc.status <> 'active'
     or not (p_doc.doc_type = any (app.document_link_types())) then
    return null;
  end if;
  -- one decision per request: the provider emails what it was asked to (send_email true); ours sends nothing then, whatever
  -- document_delivery says now
  if not app.document_request_ours(p_req) then
    return null;
  end if;
  insert into app.document_messages (organization_id, document_id, request_id, outcome)
  values (p_doc.organization_id, p_doc.id, p_req.id, 'closed')
  on conflict (organization_id, document_id) do nothing;
  if not found then
    return null;
  end if;
  v_contact := app.document_message_customer(p_doc);
  if v_contact is not null then
    select nullif(btrim(coalesce(c.email, '')), ''), c.phone_e164 into v_email, v_phone
      from public.contacts c where c.organization_id = p_doc.organization_id and c.id = v_contact;
  end if;
  -- owner (453) ב: by email; with no email, by SMS (a service message, so SMS-06's balance and consent_service_blocked apply
  -- in the queue and the composer); with neither, nothing is sent and the document reads "לא נשלח ללקוח"
  v_channel := case when coalesce(app.email_address_ok(v_email), false) then 'email'
                    when v_phone is not null then 'sms' end;
  if not coalesce(app.org_writable(p_doc.organization_id), false)
     or not coalesce(app.org_has_feature(p_doc.organization_id, 'documents'), false)
     or not coalesce(app.org_public_pages_open(p_doc.organization_id), false)
     or not app.document_link_record_live(p_doc) then
    v_outcome := 'closed';
  elsif v_contact is null then
    v_outcome := 'no_customer';
  elsif v_channel is null then
    v_outcome := 'no_address';
  elsif v_channel = 'sms' and not coalesce(app.collection_sms_room(p_doc.organization_id), false) then
    v_outcome := 'no_sms';
  else
    v_template := app.document_message_template(p_doc.organization_id, v_channel);
    if v_template is null then
      v_outcome := 'no_template';
      if app.document_template_list_full(p_doc.organization_id, v_channel) then
        v_notice := 'templates_full';
      end if;
    else
      v_job := app.enqueue_job(p_doc.organization_id, 'message.send',
                               jsonb_build_object('channel', v_channel, 'message_type', 'requested_document',
                                                  'template_id', v_template, 'document_id', p_doc.id, 'contact_id', v_contact),
                               null);
      v_outcome := 'queued';
    end if;
  end if;
  update app.document_messages m set outcome = v_outcome, job_id = v_job, channel = v_channel
   where m.organization_id = p_doc.organization_id and m.document_id = p_doc.id;
  if v_outcome <> 'queued' then
    perform app.document_message_notice(p_doc, p_req, coalesce(v_notice, v_outcome));
  end if;
  return v_outcome;
end;
$$;
revoke all on function app.document_message_auto(public.accounting_documents, app.invoice_issue_requests)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owner (453) ב: the documents card and list mark a provider-issued document our system did not send ("לא נשלח ללקוח"):
-- the automatic outcome of each document the caller reads (the documents' link-reading rule), outcome and channel only;
-- the first 200 ids are judged
-- ----------------------------------------------------------------------------
create or replace function public.document_send_outcomes(p_org uuid, p_documents uuid[]) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or p_documents is null or not coalesce(app.is_member(p_org), false) then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(d.id::text, jsonb_build_object('outcome', m.outcome, 'channel', m.channel))
      from public.accounting_documents d
      join app.document_messages m on m.organization_id = d.organization_id and m.document_id = d.id
     where d.organization_id = p_org and d.id = any (p_documents[1:200]) and app.document_link_readable(d)), '{}'::jsonb);
end;
$$;
revoke all on function public.document_send_outcomes(uuid, uuid[]) from public, anon;
grant execute on function public.document_send_outcomes(uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Review: a queued automatic message that ended without being sent (the queue refused it: consent, an SMS that waited past
-- 24 hours for balance; or the composer refused it; or it died) marks the document "לא נשלח ללקוח" (outcome not_sent, its
-- end_code) and tells the requester once. pg_cron `crm-document-message-ends` (every 5 minutes) runs this sweep, so no pinned
-- function of the queue changes (app.jobs_record_message, test 284). At most p_limit rows a run, skip locked.
-- ----------------------------------------------------------------------------
create or replace function app.document_message_ends(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  r record;
  v_doc public.accounting_documents;
  v_req app.invoice_issue_requests;
  v_code text;
  v_n integer := 0;
begin
  -- review: a queued row whose job was sent leaves the queue (outcome sent), so the partial index and the scan stay small
  update app.document_messages m set outcome = 'sent'
    from app.jobs j
   where m.outcome = 'queued' and j.id = m.job_id and j.organization_id = m.organization_id and j.status = 'done';
  for r in
    select m.organization_id, m.document_id, m.request_id, m.created_at, j.status, j.last_error, j.provider, j.provider_error_code
      from app.document_messages m
      left join app.jobs j on j.id = m.job_id and j.organization_id = m.organization_id
     where m.outcome = 'queued'
       -- a job that ended without being sent; or, past 8 days (beyond every retry and the 24-hour balance wait), one that
       -- never ended or is gone: taken once as not_sent/other
       and (j.status in ('refused', 'dead') or m.created_at <= now() - interval '8 days')
     order by m.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of m skip locked
  loop
    -- review item 3: only a real block or opt-out is 'consent'; a consent that could not be judged (consent_unknown,
    -- consent_missing: fail closed, e.g. no hash key) is 'other'
    v_code := case when r.status in ('refused', 'dead')
                        and (r.last_error in ('refused:consent_blocked', 'refused:consent_suppressed')
                             or (r.provider is null and r.provider_error_code in ('consent_blocked', 'consent_suppressed')))
                   then 'consent'
                   when r.status in ('refused', 'dead')
                        and (r.last_error = 'refused:sms_balance_expired' or (r.provider is null and r.provider_error_code = 'sms_balance'))
                   then 'sms_balance'
                   else 'other' end;
    -- review item 2: the outcome is kept whatever the notice does
    update app.document_messages m set outcome = 'not_sent', end_code = v_code
     where m.organization_id = r.organization_id and m.document_id = r.document_id and m.outcome = 'queued';
    v_n := v_n + 1;
    begin
      select * into v_doc from public.accounting_documents d where d.organization_id = r.organization_id and d.id = r.document_id;
      select * into v_req from app.invoice_issue_requests q where q.organization_id = r.organization_id and q.id = r.request_id;
      if v_doc.id is not null and v_req.id is not null then
        perform app.document_message_notice(v_doc, v_req, 'not_sent_' || v_code);
      end if;
    exception when others then
      raise warning 'document message notice not sent for document % (SQLSTATE %)', r.document_id, sqlstate;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.document_message_ends(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-document-message-ends', '*/5 * * * *', 'select app.document_message_ends();');
  end if;
end;
$$;

-- The trigger acts only inside public.invoice_issue_record (20261006021343_document_message_record.sql), which names its
-- request in the transaction-local setting app.document_issue_request around its insert; any other insert of a document
-- with provider ids (a future documents.pull / documents.import, a test) emails nothing. The request must be this
-- document's: same business and provider. A failure here never fails the record (its own exception block).
create or replace function app.accounting_documents_document_message() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_setting text := coalesce(current_setting('app.document_issue_request', true), '');
  v_req app.invoice_issue_requests;
begin
  if v_setting !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  begin
    select * into v_req from app.invoice_issue_requests r
     where r.organization_id = new.organization_id and r.id = v_setting::uuid and r.provider = new.provider;
    if v_req.id is not null then
      perform app.document_message_auto(new, v_req);
    end if;
  exception when others then
    raise warning 'document email not queued for document % (SQLSTATE %)', new.id, sqlstate;
    -- review item B: the failed block rolled its row back; record 'closed' and tell the requester, once, in a block of its own
    if v_req.id is not null then
      begin
        insert into app.document_messages (organization_id, document_id, request_id, outcome)
        values (new.organization_id, new.id, v_req.id, 'closed')
        on conflict (organization_id, document_id) do nothing;
        if found then
          perform app.document_message_notice(new, v_req, 'closed');
        end if;
      exception when others then
        raise warning 'document email outcome not kept for document % (SQLSTATE %)', new.id, sqlstate;
      end;
    end if;
  end;
  return null;
end;
$$;
revoke all on function app.accounting_documents_document_message() from public, anon, authenticated, service_role;

create or replace trigger accounting_documents_zz_document_message after insert on public.accounting_documents
  for each row when (new.provider is not null and new.provider_document_id is not null)
  execute function app.accounting_documents_document_message();
