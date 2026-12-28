-- =============================================================================
-- TKT-02 (owner (1026) ב, 28 December 2026): a support ticket opened automatically from a web form or a shared inbox
-- =============================================================================
-- Owner (1026) ב: "טופס ומייל הם ערוצים שכבר נכנסים למערכת ומאושרים; WhatsApp נכנס עדיין על ספק מדומה, ופתיחת פנייה מהפורטל
-- היא כתיבה אנונימית חדשה שמצריכה סבב משלה. להוסיף אותם כשיהיו אמיתיים." No new service-key function and no new route: the
-- two existing service_role paths (public.intake_submit, through app.emit_form_submitted, and public.email_inbound) open the
-- ticket themselves.
--
-- * forms.opens_ticket (owners and admins, the forms' column grants): a WEB form (kind 'form') marked "opens a support ticket".
--   Every inquiry still goes through intake_submit exactly as before; then app.emit_form_submitted (021225's body plus one
--   call in its own exception block) opens a ticket on the record intake answered (the contact, else the lead), subject the
--   form's name, description the inquiry's message. Marking it needs the plan key `tickets` (hint feature:tickets) and a web
--   form (hint form:opens_ticket); unmarking never does (invoker check trigger forms_opens_ticket_check).
-- * app.shared_inboxes.opens_tickets (EML-07), switched only through public.shared_inbox_tickets_set (owners and admins of a
--   writable business; switching on needs the key; audited `shared_inbox` without the address); public.shared_inboxes_list
--   (021911's body) answers it. public.email_inbound (021925's body plus two marked calls) opens a ticket for an inbox so marked:
--   on the record the email is kept on (a proven sender, or a new record), subject the email's subject, description its text;
--   for an EXISTING record and an unproven sender (owner (996) א: never the sender's text in an existing record) a fixed text
--   only, the email staying where email_inbound keeps it (nowhere on the record, RVW-206's rule).
-- * app.ticket_auto_open (definer, no grants; never raises but 40P01/40001/55P03): the key, a writable business, a live record,
--   then under a per-business lock at most app.ticket_auto_record_max() (3) automatic tickets per record and
--   app.ticket_auto_business_max() (200) per business in 24 hours (a transaction may only lower them); over a cap nothing is
--   opened (the inquiry or email is kept as before). The owner is the record's owner while an active non-viewer, else none.
--   The channel is 'web' or 'email'; opened_via 'form' or 'email' (server only: app.tickets_check, 021751's body plus the
--   insert's path, honoured only without a session and only while the transaction setting app.ticket_auto names the path and
--   the record). The constraint tickets_opened_via_check is re-added NOT VALID here and validated in the next file.
-- * tickets.lead_id (server only, composite FK on delete set null of the column, full index): a ticket an automatic path opened
--   on a lead. Read: the restrictive tickets_customer_limit_* policies and app.ticket_recipient_may_read also require the lead
--   readable (021695's rule extended); a conversion moves the lead's tickets to its contact (trigger leads_tickets_convert); a
--   lead's merge moves them to the kept lead (app.merge_tickets, 021688's body plus the lead branch); a privacy erasure of the
--   lead empties them (app.tickets_erase, 021751's body plus 'leads').
-- * Review fixes: a lead's purge keeps server-only tickets.former_lead_id and stamps customer_deleted_at (trigger
--   leads_tickets_detach, app.tickets_detach_customer = 021693's body plus the lead's branch, skipped while the business itself
--   is deleted); such a ticket is read and changed only by owners, admins, managers by role and its owner
--   (tickets_detached_limit_select / _update, 021695's bodies plus former_lead_id; app.ticket_recipient_may_read's customer-less
--   branch too), and the lead's erasure still finds it. An automatic ticket takes the record's team with its owner.
--   app.shared_inbox_ticket_open takes an explicit unproven flag (a proven sender's empty email is not "unproven").
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Columns
-- ----------------------------------------------------------------------------
alter table public.tickets add column if not exists lead_id uuid;
comment on column public.tickets.lead_id is
  'TKT-02: server only, the lead an automatic path (web form, shared inbox) opened the ticket for; a conversion moves it to the contact';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tickets_lead_fk' and conrelid = 'public.tickets'::regclass) then
    alter table public.tickets add constraint tickets_lead_fk foreign key (organization_id, lead_id)
      references public.leads (organization_id, id) on delete set null (lead_id);
  end if;
end;
$$;
create index if not exists tickets_lead_idx on public.tickets (organization_id, lead_id);
-- review (MEDIUM): a purged lead's ticket keeps the lead's id, server only, so the person's erasure still finds it and the
-- ticket is read like a purged contact's (owners, admins, managers by role and its owner; tickets_detached_limit_*)
alter table public.tickets add column if not exists former_lead_id uuid;
comment on column public.tickets.former_lead_id is 'server only: the lead this ticket named when the lead was purged';
create index if not exists tickets_former_lead_idx on public.tickets (organization_id, former_lead_id) where former_lead_id is not null;
create index if not exists tickets_auto_created_idx on public.tickets (organization_id, created_at)
  where opened_via <> 'manual';

alter table public.tickets
  drop constraint if exists tickets_opened_via_check,
  add constraint tickets_opened_via_check check (opened_via in ('manual', 'form', 'email')) not valid;

alter table public.forms add column if not exists opens_ticket boolean not null default false;
comment on column public.forms.opens_ticket is
  'TKT-02 (owner (1026) ב): each inquiry of this web form also opens a support ticket (owners/admins; the tickets key to switch on)';
grant insert (opens_ticket), update (opens_ticket) on public.forms to authenticated;

alter table app.shared_inboxes add column if not exists opens_tickets boolean not null default false;

-- ----------------------------------------------------------------------------
-- Marking a form: a web form, with the key (unmarking never needs it)
-- ----------------------------------------------------------------------------
create or replace function app.forms_opens_ticket_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if not new.opens_ticket or (tg_op = 'UPDATE' and old.opens_ticket and new.kind = old.kind) then
    return new;
  end if;
  -- an outsider gets RLS's plain refusal next and learns nothing about the plan
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.kind <> 'form' then
    raise exception 'only a web form opens support tickets' using errcode = 'P0001', hint = 'form:opens_ticket';
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'tickets'), false) then
    raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
  end if;
  return new;
end;
$$;
revoke all on function app.forms_opens_ticket_check() from public, anon, service_role;
grant execute on function app.forms_opens_ticket_check() to authenticated;

create or replace trigger forms_opens_ticket_check before insert or update of opens_ticket, kind on public.forms
  for each row execute function app.forms_opens_ticket_check();

-- ----------------------------------------------------------------------------
-- app.tickets_check: 021751's body plus the automatic path (opened_via, lead_id)
-- ----------------------------------------------------------------------------
create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
  -- (938) ב: this write is the reply log's own (app.ticket_replies_log names the ticket, inside a trigger)
  v_reply  boolean := tg_op = 'UPDATE' and pg_trigger_depth() > 1
                      and coalesce(current_setting('app.ticket_reply', true), '') = new.id::text;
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
    -- RVW-246 (021722): a per-business counter, so a deleted ticket's number is never given again. A business that had
    -- tickets before starts from its highest number on its next ticket.
    insert into app.ticket_counters as c (organization_id, last_number)
    values (new.organization_id,
            coalesce((select max(t.number) from public.tickets t where t.organization_id = new.organization_id), 0) + 1)
    on conflict (organization_id) do update set last_number = greatest(c.last_number, excluded.last_number - 1) + 1
    returning c.last_number into new.number;
    -- TKT-02 (owner (1026) ב, 021949): a ticket opened by a web form or a shared inbox carries its path; only
    -- app.ticket_auto_open sets it (no session, the transaction setting naming the path and the record); every other insert
    -- is a person's ('manual') and names no lead (lead_id has no client grant; a server write without the setting neither)
    if auth.uid() is null
       and coalesce(current_setting('app.ticket_auto', true), '') in
           ('form:' || coalesce(new.contact_id, new.lead_id)::text, 'email:' || coalesce(new.contact_id, new.lead_id)::text) then
      new.opened_via := split_part(current_setting('app.ticket_auto', true), ':', 1);
    else
      new.opened_via := 'manual';
      new.lead_id := null;
    end if;
    new.first_response_at := null;
    new.resolved_at := null;
    new.closed_at := null;
    -- TKT-01 review (021693): the detach columns are the server's
    new.former_contact_id := null;
    new.former_company_id := null;
    new.former_lead_id := null;
    new.customer_deleted_at := null;
    -- owner answers (021751): a new ticket is not binned and has no reply yet
    new.deleted_at := null;
    new.last_reply_at := null;
  else
    new.number := old.number;
    new.opened_via := old.opened_via;
    new.created_at := old.created_at;
    -- TKT-01 review (021693): only the purge's detach (app.tickets_detach_customer, which marks the transaction and runs
    -- inside a trigger) changes them
    if not (pg_trigger_depth() > 1 and current_setting('app.ticket_detach', true) = 'on') then
      new.former_contact_id := old.former_contact_id;
      new.former_company_id := old.former_company_id;
      new.former_lead_id := old.former_lead_id;
      new.customer_deleted_at := old.customer_deleted_at;
    end if;
    -- (942) ב: a person changes nothing on a binned ticket but taking it out of the bin (the server's own writes pass: a
    -- merge, a purge's detach, a handover, the erasure)
    if old.deleted_at is not null and new.deleted_at is not null
       and auth.uid() is not null and pg_trigger_depth() <= 1
       and coalesce(current_setting('app.bulk_transfer', true), '') <> 'on'
       and coalesce(current_setting('app.ticket_server', true), '') <> 'on' then
      raise exception 'this ticket is in the recycle bin' using errcode = 'P0001', hint = 'ticket:in_trash';
    end if;
    -- (938) ב: the last reply is the reply log's
    if v_reply then
      new.last_reply_at := now();
    else
      new.last_reply_at := old.last_reply_at;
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

  -- (938) ב: first response = the first reply logged (never cleared); a first reply on a 'new' ticket opens it
  if tg_op = 'UPDATE' then
    if v_reply and old.first_response_at is null then
      new.first_response_at := now();
      if old.status = 'new' and new.status = 'new' then
        new.status := 'open';
      end if;
    elsif auth.uid() is null and coalesce(current_setting('app.ticket_first_response_clear', true), '') = 'on'
          and new.first_response_at is null
          and not exists (select 1 from public.ticket_replies r
                           where r.organization_id = new.organization_id and r.ticket_id = new.id) then
      -- owner (983) ב: the server's one-off clear (021753, no session) of a stamp the old rule made on a ticket that has no
      -- reply logged
      new.first_response_at := null;
    else
      new.first_response_at := old.first_response_at;
    end if;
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
  -- (944) ב: when the current wait for the customer began
  if new.status = 'waiting' then
    if tg_op = 'INSERT' or old.status <> 'waiting' or old.waiting_since is null then
      new.waiting_since := now();
    else
      new.waiting_since := old.waiting_since;
    end if;
  else
    new.waiting_since := null;
  end if;
  return new;
end;
$$;

revoke all on function app.tickets_check() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The caps and the one opener
-- ----------------------------------------------------------------------------
create or replace function app.ticket_auto_record_max() returns integer
language plpgsql stable
set search_path = ''
as $$
declare
  v_set integer := case when coalesce(current_setting('app.ticket_auto_record_max', true), '') ~ '^[0-9]{1,6}$'
                        then current_setting('app.ticket_auto_record_max', true)::integer end;
begin
  -- a transaction may only lower it
  return least(3, coalesce(v_set, 3));
end;
$$;
revoke all on function app.ticket_auto_record_max() from public, anon, authenticated, service_role;

create or replace function app.ticket_auto_business_max() returns integer
language plpgsql stable
set search_path = ''
as $$
declare
  v_set integer := case when coalesce(current_setting('app.ticket_auto_business_max', true), '') ~ '^[0-9]{1,6}$'
                        then current_setting('app.ticket_auto_business_max', true)::integer end;
begin
  return least(200, coalesce(v_set, 200));
end;
$$;
revoke all on function app.ticket_auto_business_max() from public, anon, authenticated, service_role;

create or replace function app.ticket_auto_open(p_org uuid, p_via text, p_lead uuid, p_contact uuid,
                                                p_subject text, p_description text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  -- the contact wins (a lead converted into it, or a repeat inquiry on it)
  v_lead uuid := case when p_contact is null then p_lead end;
  v_owner uuid;
  v_team uuid;
  v_subject text := left(nullif(btrim(regexp_replace(coalesce(p_subject, ''), '[[:cntrl:]]+', ' ', 'g')), ''), 200);
  v_id uuid;
begin
  if p_org is null or p_via is null or p_via not in ('form', 'email') or num_nonnulls(v_lead, p_contact) <> 1 then
    return null;
  end if;
  if not coalesce(app.org_has_feature(p_org, 'tickets'), false) or not coalesce(app.org_writable(p_org), false) then
    return null;
  end if;
  if p_contact is not null then
    select c.owner_id, c.team_id into v_owner, v_team from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null for key share;
  else
    select l.owner_id, l.team_id into v_owner, v_team from public.leads l
     where l.organization_id = p_org and l.id = v_lead and l.deleted_at is null and l.converted_at is null for key share;
  end if;
  if not found then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ticket_auto:' || p_org::text, 0));
  if (select count(*) from public.tickets t
       where t.organization_id = p_org and t.opened_via <> 'manual' and t.created_at > now() - interval '24 hours')
     >= app.ticket_auto_business_max() then
    return null;
  end if;
  if (select count(*) from public.tickets t
       where t.organization_id = p_org and t.opened_via <> 'manual' and t.created_at > now() - interval '24 hours'
         and ((p_contact is not null and t.contact_id = p_contact) or (v_lead is not null and t.lead_id = v_lead)))
     >= app.ticket_auto_record_max() then
    return null;
  end if;
  if v_owner is not null and not exists (select 1 from public.memberships m
                                          where m.organization_id = p_org and m.user_id = v_owner
                                            and m.status = 'active' and m.role <> 'viewer') then
    v_owner := null;
  end if;
  perform set_config('app.ticket_auto', p_via || ':' || coalesce(p_contact, v_lead)::text, true);
  -- review (LOW): the record's team goes with its owner
  insert into public.tickets (organization_id, subject, description, contact_id, lead_id, channel, owner_id, team_id)
  values (p_org, coalesce(v_subject, case p_via when 'form' then 'פנייה מטופס' else 'פנייה מאימייל' end),
          left(nullif(btrim(coalesce(p_description, '')), ''), 10000),
          p_contact, v_lead, case p_via when 'form' then 'web' else 'email' end, v_owner, v_team)
  returning id into v_id;
  perform set_config('app.ticket_auto', '', true);
  return v_id;
end;
$$;
revoke all on function app.ticket_auto_open(uuid, text, uuid, uuid, text, text) from public, anon, authenticated, service_role;

-- The web form's path: the form marked, its name the subject, the inquiry's message (the submission this intake call kept)
create or replace function app.form_ticket_open(p_org uuid, p_form uuid, p_lead uuid, p_contact uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name text;
  v_message text;
begin
  select f.name into v_name from public.forms f
   where f.organization_id = p_org and f.id = p_form and f.kind = 'form' and f.opens_ticket;
  if not found then
    return null;
  end if;
  -- the submission intake kept in this very transaction (its time is the transaction's)
  select s.payload ->> 'message' into v_message from public.form_submissions s
   where s.organization_id = p_org and s.form_id = p_form and s.created_at = now() and s.status <> 'spam'
   order by s.id desc limit 1;
  return app.ticket_auto_open(p_org, 'form', p_lead, p_contact, v_name, v_message);
end;
$$;
revoke all on function app.form_ticket_open(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The shared inbox's path: the inbox marked; p_unproven = an unproven sender's existing record (a fixed text, (996) א);
-- a kept email with no subject and no text gets the inbox's subject and no description
create or replace function app.shared_inbox_ticket_open(p_org uuid, p_local text, p_lead uuid, p_contact uuid,
                                                        p_subject text, p_text text, p_unproven boolean)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_label text;
  v_id uuid;
begin
  begin
    select s.label into v_label from app.shared_inboxes s
     where s.organization_id = p_org and s.local_part = p_local and s.active and s.opens_tickets;
    if not found then
      return null;
    end if;
    if coalesce(p_unproven, true) then
      v_id := app.ticket_auto_open(p_org, 'email', p_lead, p_contact, 'פנייה לתיבה ' || v_label,
                                   'התקבל אימייל משולח שלא אומת. תוכן האימייל לא נשמר ברשומה.');
    else
      v_id := app.ticket_auto_open(p_org, 'email', p_lead, p_contact,
                                   coalesce(nullif(btrim(coalesce(p_subject, '')), ''), 'פנייה לתיבה ' || v_label), p_text);
    end if;
    return v_id;
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then raise;
    when others then
      raise warning 'shared inbox ticket for business % not opened (SQLSTATE %)', p_org, sqlstate;
      return null;
  end;
end;
$$;
revoke all on function app.shared_inbox_ticket_open(uuid, text, uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.emit_form_submitted: 021225's body plus the form's ticket
-- ----------------------------------------------------------------------------
create or replace function app.emit_form_submitted(p_org uuid, p_form uuid, p_submission text, p_lead uuid, p_contact uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_lead uuid := p_lead;
begin
  if v_lead is not null and exists (select 1 from public.leads l
                                     where l.organization_id = p_org and l.id = v_lead and l.converted_at is not null) then
    v_lead := null;
  end if;
  perform app.emit_commercial_event(p_org, 'form_submitted',
    jsonb_build_object('form_id', p_form, 'submission', p_submission),
    jsonb_build_object('lead', v_lead, 'contact', p_contact));
  -- SPD-04: the instant reply to the address typed in this submission (the lead, else the contact)
  begin
    perform app.instant_reply_queue(p_org, p_form, v_lead, case when v_lead is null then p_contact end);
  exception when others then
    raise warning 'instant reply for business % failed (SQLSTATE %)', p_org, sqlstate;
  end;
  -- TKT-02 (owner (1026) ב, 021949): a web form marked "opens a support ticket" opens one on the record intake answered (the
  -- contact, else the lead), its own exception block: never fails the inquiry (a lock or serialization conflict is raised
  -- so the inquiry is retried)
  begin
    perform app.form_ticket_open(p_org, p_form, v_lead, p_contact);
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then raise;
    when others then raise warning 'form ticket for business % not opened (SQLSTATE %)', p_org, sqlstate;
  end;
end;
$$;

revoke all on function app.emit_form_submitted(uuid, uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021925's body plus the two marked TKT-02 calls
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  -- owner (811) א: the record of the first BCC entry, named on every other entry of the same email
  v_first_lead uuid;
  v_first_contact uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  -- review 1 (021911): a reply (reply+) is taken under either inbound key, so a shared inbox's answers come back
  v_unstored := v_route.kind = 'reply'
                and (app.org_has_feature(v_route.organization_id, 'email_inbound')
                     or app.org_has_feature(v_route.organization_id, 'shared_inbox'))
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  -- EML-07: a shared inbox (inbox-) has its own plan key and takes mail like intake (app.org_takes_leads)
  if not v_unstored and (not (app.org_has_feature(v_route.organization_id,
                                                 case when v_route.kind = 'shared' then 'shared_inbox' else 'email_inbound' end)
                              or (v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'shared_inbox')))
     or (v_route.kind in ('intake', 'shared') and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind not in ('intake', 'shared') and not app.org_writable(v_route.organization_id))) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind in ('intake', 'shared') then
      -- CAP-14 and EML-07 (the same rules): the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      -- EML-07 (997) ב: a shared inbox's mail takes the inbox's own source through intake's path (app.intake_qr_source);
      -- null (or an error inside it) leaves the setting empty, so the email form's "אימייל" applies as before
      if v_route.kind = 'shared' then
        perform set_config('app.shared_inbox_source',
                           coalesce(app.shared_inbox_lead_source(v_route.organization_id, v_local)::text, ''), true);
      end if;
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          -- EML-07 (997) ב: the setting lives only around the intake calls
          perform set_config('app.shared_inbox_source', '', true);
          -- TKT-02 (owner (1026) ב, 021949): a shared inbox marked "opens support tickets" opens one on the existing record;
          -- the sender is not proven, so (996) א: the ticket gets a fixed text, never the sender's (the email itself is not
          -- kept on the record either)
          if v_route.kind = 'shared' then
            perform app.shared_inbox_ticket_open(v_route.organization_id, v_local,
              case when v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' and coalesce(v_result ->> 'contact_id', '') !~ '^[0-9a-f-]{36}$'
                   then (v_result ->> 'lead_id')::uuid end,
              case when v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then (v_result ->> 'contact_id')::uuid end,
              null, null, true);
          end if;
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      -- EML-07 (997) ב: the setting lives only around the intake calls
      perform set_config('app.shared_inbox_source', '', true);
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments)
                  -- owner (811) א: the files are kept once, on the first entry; every other entry of an email with attachments
                  -- names that entry and its record (server-written; the timeline links to it only for a reader of that record)
                  || case when v_first_activity is not null and coalesce(v_attachments, 0) > 0
                          then jsonb_build_object('attachments_on', jsonb_strip_nulls(jsonb_build_object(
                                 'activity_id', v_first_activity, 'lead_id', v_first_lead, 'contact_id', v_first_contact)))
                          else '{}'::jsonb end,
                v_at, v_route.user_id)
        returning id into v_activity;
        if v_first_activity is null then
          v_first_activity := v_activity;
          v_first_lead := v_rec.lead_id;
          v_first_contact := v_rec.contact_id;
        end if;
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'shared' then
      -- EML-07: the conversation goes to a member by the inbox's own assignment (its own exception block: never fails the email)
      perform app.shared_inbox_assign(v_route.organization_id, v_local, case when v_contact is null then v_lead end, v_contact);
      -- TKT-02 (owner (1026) ב, 021949): a shared inbox marked "opens support tickets" opens one on the record the email is
      -- kept on (a proven sender, or a new record); the email's subject and text (its own exception block)
      perform app.shared_inbox_ticket_open(v_route.organization_id, v_local, case when v_contact is null then v_lead end,
                                           v_contact, v_subject, v_text, false);
    end if;
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;

revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- The inbox's switch
-- ----------------------------------------------------------------------------
create or replace function public.shared_inboxes_list(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'in_plan', app.org_has_feature(p_org, 'shared_inbox'),
    'max', app.shared_inbox_max(),
    -- review 5: only switched-on inboxes count toward the cap
    'active_count', (select count(*) from app.shared_inboxes s where s.organization_id = p_org and s.active),
    -- TKT-02 (021949): whether the business may mark an inbox to open support tickets
    'tickets_in_plan', app.org_has_feature(p_org, 'tickets'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'active', s.active,
                                          'local_part', case when s.active then s.local_part end,
                                          'assign_mode', s.assign_mode, 'team_id', s.team_id,
                                          -- review 4: the inbox's team was deleted and its round robin switched off
                                          'team_removed', s.team_removed_at is not null,
                                          -- TKT-02 (021949)
                                          'opens_tickets', s.opens_tickets)
                       order by s.created_at, s.id)
        from app.shared_inboxes s where s.organization_id = p_org), '[]'::jsonb));
end;
$$;
revoke all on function public.shared_inboxes_list(uuid) from public, anon;
grant execute on function public.shared_inboxes_list(uuid) to authenticated;

create or replace function public.shared_inbox_tickets_set(p_org uuid, p_id uuid, p_on boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_on and not app.org_has_feature(p_org, 'tickets') then
    raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
  end if;
  update app.shared_inboxes s set opens_tickets = p_on, updated_at = now()
   where s.organization_id = p_org and s.id = p_id
  returning s.id into v_id;
  if v_id is null then
    raise exception 'no such inbox' using errcode = 'P0001', hint = 'shared_inbox:not_found';
  end if;
  -- never the address in the audit log
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'shared_inbox', 'organizations', p_org,
          jsonb_build_object('action', case when p_on then 'tickets_on' else 'tickets_off' end, 'inbox_id', v_id));
  return public.shared_inboxes_list(p_org);
end;
$$;
revoke all on function public.shared_inbox_tickets_set(uuid, uuid, boolean) from public, anon;
grant execute on function public.shared_inbox_tickets_set(uuid, uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- Reading a ticket on a lead: 021695's rules plus the lead
-- ----------------------------------------------------------------------------
create or replace function app.ticket_recipient_may_read(p_org uuid, p_ticket uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_t record;
  v_role public.membership_role;
  v_c record;
begin
  select m.role into v_role from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
  if v_role is null then
    return false;
  end if;
  select t.owner_id, t.contact_id, t.company_id, t.former_contact_id, t.former_company_id, t.lead_id, t.former_lead_id into v_t
    from public.tickets t where t.organization_id = p_org and t.id = p_ticket;
  if not found then
    return false;
  end if;
  if v_role in ('owner', 'admin') or v_t.owner_id is not distinct from p_user then
    return true;
  end if;
  if v_t.contact_id is null and v_t.company_id is null and v_t.lead_id is null then
    return (v_t.former_contact_id is null and v_t.former_company_id is null and v_t.former_lead_id is null) or v_role = 'manager';
  end if;
  if v_t.contact_id is not null then
    select c.owner_id, c.team_id, c.created_by into v_c from public.contacts c
     where c.organization_id = p_org and c.id = v_t.contact_id;
    if not found or not app.user_can_read_record(p_org, p_user, v_c.owner_id, v_c.team_id)
       or not app.user_role_scope_covers(p_org, p_user, 'contact', 'view', v_c.owner_id, v_c.team_id, v_c.created_by) then
      return false;
    end if;
  end if;
  if v_t.company_id is not null then
    select co.owner_id, co.team_id, co.created_by into v_c from public.companies co
     where co.organization_id = p_org and co.id = v_t.company_id;
    if not found or not app.user_can_read_record(p_org, p_user, v_c.owner_id, v_c.team_id)
       or not app.user_role_scope_covers(p_org, p_user, 'company', 'view', v_c.owner_id, v_c.team_id, v_c.created_by) then
      return false;
    end if;
  end if;
  -- TKT-02 (021949): a ticket an automatic path opened on a lead
  if v_t.lead_id is not null then
    select l.owner_id, l.team_id, l.created_by into v_c from public.leads l
     where l.organization_id = p_org and l.id = v_t.lead_id;
    if not found or not app.user_can_read_record(p_org, p_user, v_c.owner_id, v_c.team_id)
       or not app.user_role_scope_covers(p_org, p_user, 'lead', 'view', v_c.owner_id, v_c.team_id, v_c.created_by) then
      return false;
    end if;
  end if;
  return true;
end;
$$;

revoke all on function app.ticket_recipient_may_read(uuid, uuid, uuid) from public, anon, authenticated, service_role;

alter policy tickets_customer_limit_select on public.tickets
  using ((contact_id is null and company_id is null and lead_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))
                 and (lead_id is null or exists (select 1 from public.leads l
                                                  where l.organization_id = tickets.organization_id and l.id = tickets.lead_id))));
alter policy tickets_customer_limit_update on public.tickets
  using ((contact_id is null and company_id is null and lead_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))
                 and (lead_id is null or exists (select 1 from public.leads l
                                                  where l.organization_id = tickets.organization_id and l.id = tickets.lead_id))));
alter policy tickets_customer_limit_delete on public.tickets
  using ((contact_id is null and company_id is null and lead_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))
                 and (lead_id is null or exists (select 1 from public.leads l
                                                  where l.organization_id = tickets.organization_id and l.id = tickets.lead_id))));

-- ----------------------------------------------------------------------------
-- A lead's purge (review, MEDIUM): 021693's app.tickets_detach_customer plus the lead's branch; the ticket keeps
-- former_lead_id and, left with no customer, customer_deleted_at; then only owners, admins, managers by role and its owner
-- read or change it (tickets_detached_limit_select / _update, 021695's bodies plus former_lead_id). Deleting needs no third
-- policy: tickets_delete already allows only owners and admins.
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
  elsif tg_table_name = 'leads' then
    update public.tickets t
       set lead_id = null,
           former_lead_id = old.id,
           customer_deleted_at = case when t.contact_id is null and t.company_id is null then now() else t.customer_deleted_at end
     where t.organization_id = old.organization_id and t.lead_id = old.id;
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

create or replace trigger leads_tickets_detach before delete on public.leads
  for each row execute function app.tickets_detach_customer();

alter policy tickets_detached_limit_select on public.tickets
  using (not (contact_id is null and company_id is null and lead_id is null
                  and (former_contact_id is not null or former_company_id is not null or former_lead_id is not null))
             or owner_id = (select auth.uid())
             or app.is_admin(organization_id)
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false));
alter policy tickets_detached_limit_update on public.tickets
  using (not (contact_id is null and company_id is null and lead_id is null
                  and (former_contact_id is not null or former_company_id is not null or former_lead_id is not null))
             or owner_id = (select auth.uid())
             or app.is_admin(organization_id)
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false));

-- ----------------------------------------------------------------------------
-- A lead's conversion, merge and erasure
-- ----------------------------------------------------------------------------
create or replace function app.convert_lead_tickets() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.converted_at is not null or new.converted_contact_id is null then
    return null;
  end if;
  perform set_config('app.ticket_server', 'on', true);
  update public.tickets t
     set contact_id = coalesce(t.contact_id, new.converted_contact_id), lead_id = null
   where t.organization_id = new.organization_id and t.lead_id = new.id;
  perform set_config('app.ticket_server', '', true);
  return null;
end;
$$;
revoke all on function app.convert_lead_tickets() from public, anon, authenticated, service_role;

create or replace trigger leads_tickets_convert
  after update of converted_at, converted_contact_id on public.leads
  for each row
  when (new.converted_at is not null and new.converted_contact_id is not null)
  execute function app.convert_lead_tickets();

create or replace function app.merge_tickets() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  -- TKT-02 (021949): a lead's merge moves the duplicate's tickets to the kept lead
  if new.lead_id is not null and v_merged <> new.lead_id then
    update public.tickets t set lead_id = new.lead_id
     where t.organization_id = new.organization_id and t.lead_id = v_merged;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.tickets t set contact_id = new.contact_id
     where t.organization_id = new.organization_id and t.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.tickets t set company_id = new.company_id
     where t.organization_id = new.organization_id and t.company_id = v_merged;
  end if;
  return null;
end;
$$;

revoke all on function app.merge_tickets() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_tickets after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null or new.lead_id is not null)
        and new.metadata ? 'merged_id')
  execute function app.merge_tickets();

create or replace function app.tickets_erase(p_org uuid, p_type text, p_id uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case p_type when 'contacts' then 'contact_id' when 'companies' then 'company_id'
                            -- TKT-02 (021949): a ticket an automatic path opened on a lead
                            when 'leads' then 'lead_id' end;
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
                          when 'leads' then t.lead_id = p_id or t.former_lead_id = p_id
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
  -- TKT review 2 (021694): the server's write, also in a business without the tickets key (app.tickets_key_guard)
  perform set_config('app.ticket_server', 'on', true);
  update public.tickets t
     set subject = 'פנייה (פרטי הלקוח נמחקו)', description = null
   where t.organization_id = p_org and t.id = any (v_ids)
     and (t.subject <> 'פנייה (פרטי הלקוח נמחקו)' or t.description is not null);
  get diagnostics v_more = row_count;
  perform set_config('app.ticket_server', '', true);
  v_count := v_count + v_more;
  -- owner answers (021751): the notes of the replies logged on those tickets
  update public.ticket_replies r set body = null
   where r.organization_id = p_org and r.ticket_id = any (v_ids) and r.body is not null;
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

notify pgrst, 'reload schema';
