-- =============================================================================
-- Weekly review of 25 December 2026 (docs/reviews/2026-12-25.md): RVW-231 to RVW-238
-- =============================================================================
-- * RVW-231: the accountant's answers (accountant_documents, accountant_document, accountant_payments, and a payment line's
--   label in accountant_ledger) leave out the free
--   text a rep typed: cancel and credit reasons, and the reference of a payment, a refund or an allocation's payment.
-- * RVW-232: a person who becomes an active member of a business loses their live accountant grant there (and a pending
--   invitation to their sign-in email ends): revoked_reason 'became_member', one `system` notice to the active owners;
--   app.accountant_gate refuses an active member and public.accountant_access_answer refuses accepting while one.
--   The revoke-shape check gains the value; added not valid here, validated by _review_1225_validate.sql.
-- * RVW-233: public.external_calendar_busy answers other people's busy time only to a person who can write
--   (app.can_write, as meeting_busy); the caller's own events are unchanged.
-- * RVW-234: accountant grants that ended (revoked, declined, expired) are removed 13 months after they ended, through the
--   hand-pasted app.accountant_access_purge_rows (_accountant_access_purge.sql), called by app.run_accountant_access_purge
--   from a new block of app.run_old_rows_purge (a no-op until pasted).
-- * RVW-235: a Google Ads or TikTok arrival refused because the plan lacked `meta_leads` (code feature_off) is taken again
--   when it is delivered again once the key is back, as an 'expired' one; and the active owners and admins get one `system`
--   notice a business and day (app.ad_lead_feature_off_notice, app.ad_lead_feature_off_days).
-- * RVW-238 (d): public.external_calendars stays without an audit trigger, on purpose (the table comment says why).
-- No statement deletes; every statement is safe to run twice.

-- =============================================================================
-- RVW-231: the accountant's answers hold accounting facts only. 021616's bodies, minus the free text a rep typed: a
-- document's cancel_reason and credit_reason, a payment's cancel_reason, and the reference of a payment, a refund and an
-- allocation's payment. Number, amount, date, state and allocation number stay. (The BAL-01 ledger copy is verbatim and
-- unchanged.)
-- =============================================================================
create or replace function public.accountant_documents(p_org uuid, p_from date, p_to date, p_limit integer default 500, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate  jsonb := app.accountant_gate(p_org, array['documents']);
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 5000);
  v_ids   uuid[];
  v_more  boolean;
  v_out   jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a list needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  select coalesce(array_agg(x.id order by x.doc_date desc, x.created_at desc, x.id desc), '{}') into v_ids
    from (select d.id, d.doc_date, d.created_at from public.accounting_documents d
           where d.organization_id = p_org and d.doc_date between p_from and p_to
           order by d.doc_date desc, d.created_at desc, d.id desc
           limit v_limit + 1) x;
  v_more := cardinality(v_ids) > v_limit;
  v_ids := v_ids[1:v_limit];
  with state as (
    select (x ->> 'id')::uuid as id, x ->> 'state' as state, (x ->> 'balance')::bigint as balance
      from jsonb_array_elements(public.money_allocation_state(p_org, v_ids, '{}') -> 'documents') x
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'type', d.doc_type, 'number', d.number, 'date', d.doc_date, 'due_date', d.due_date,
           'amount', d.amount_agorot, 'net', d.net_agorot, 'vat', d.vat_agorot, 'vat_rate_bp', d.vat_rate_bp,
           'currency', d.currency, 'status', d.status, 'cancelled_at', d.cancelled_at,
           'allocation_number', d.allocation_number, 'provider', d.provider is not null, 'imported', d.imported_at is not null,
           'proforma_number', (select p.number from public.accounting_documents p where p.organization_id = d.organization_id and p.id = d.proforma_id),
           'original_number', (select o.number from public.accounting_documents o where o.organization_id = d.organization_id and o.id = d.original_document_id),
           'state', s.state, 'balance', s.balance,
           'files', (select count(*) from public.files f where f.organization_id = d.organization_id and f.accounting_document_id = d.id and f.unconfirmed_since is null),
           'customer', app.accountant_customer(d.organization_id, d.contact_id, d.deal_id, d.company_id))
           order by u.n), '[]'::jsonb)
    into v_out
    from unnest(v_ids) with ordinality u(id, n)
    join public.accounting_documents d on d.organization_id = p_org and d.id = u.id
    left join state s on s.id = d.id;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'documents', 'from', p_from, 'to', p_to, 'rows', cardinality(v_ids)));
  return jsonb_build_object('allowed', true, 'from', p_from, 'to', p_to, 'more', v_more, 'documents', v_out);
end;
$$;
revoke all on function public.accountant_documents(uuid, date, date, integer, boolean) from public, anon;
grant execute on function public.accountant_documents(uuid, date, date, integer, boolean) to authenticated;

create or replace function public.accountant_document(p_org uuid, p_document uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_gate jsonb := app.accountant_gate(p_org, array['documents']);
  v_doc  public.accounting_documents;
  v_out  jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  if v_doc.id is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  select jsonb_build_object(
    'allowed', true, 'found', true,
    'document', jsonb_build_object(
      'id', v_doc.id, 'type', v_doc.doc_type, 'number', v_doc.number, 'date', v_doc.doc_date, 'due_date', v_doc.due_date,
      'amount', v_doc.amount_agorot, 'net', v_doc.net_agorot, 'vat', v_doc.vat_agorot, 'vat_rate_bp', v_doc.vat_rate_bp,
      'currency', v_doc.currency, 'status', v_doc.status, 'cancelled_at', v_doc.cancelled_at,
      'allocation_number', v_doc.allocation_number, 'provider', v_doc.provider is not null,
      'imported', v_doc.imported_at is not null,
      'proforma_number', (select p.number from public.accounting_documents p where p.organization_id = p_org and p.id = v_doc.proforma_id),
      'original_number', (select o.number from public.accounting_documents o where o.organization_id = p_org and o.id = v_doc.original_document_id),
      'customer', app.accountant_customer(p_org, v_doc.contact_id, v_doc.deal_id, v_doc.company_id)),
    'state', (select x from jsonb_array_elements(public.money_allocation_state(p_org, array[v_doc.id], '{}') -> 'documents') x limit 1),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('position', l.position, 'description', l.description, 'quantity', l.quantity,
                                                           'unit_price', l.unit_price_agorot, 'discount', l.discount_agorot,
                                                           'vat_exempt', l.vat_exempt, 'total', l.total_agorot)
                                        order by l.position, l.id)
                         from public.accounting_document_lines l where l.organization_id = p_org and l.document_id = v_doc.id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'created_at', f.created_at)
                                        order by f.created_at, f.id)
                         from public.files f
                        where f.organization_id = p_org and f.accounting_document_id = v_doc.id and f.unconfirmed_since is null), '[]'::jsonb),
    'allocations', coalesce((select jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'method', p.method, 'amount', a.amount_agorot)
                                              order by p.paid_on, a.created_at, a.id)
                               from public.payment_allocations a
                               join public.payments p on p.organization_id = a.organization_id and p.id = a.payment_id
                              where a.organization_id = p_org and a.document_id = v_doc.id and a.removed_at is null and a.released_at is null), '[]'::jsonb))
    into v_out;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, false, jsonb_build_object('list', 'document', 'document_id', v_doc.id, 'rows', 1));
  return v_out;
end;
$$;
revoke all on function public.accountant_document(uuid, uuid) from public, anon;
grant execute on function public.accountant_document(uuid, uuid) to authenticated;

create or replace function public.accountant_payments(p_org uuid, p_from date, p_to date, p_limit integer default 500, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate  jsonb := app.accountant_gate(p_org, array['payments']);
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 5000);
  v_ids   uuid[];
  v_more  boolean;
  v_out   jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a list needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  select coalesce(array_agg(x.id order by x.paid_on desc, x.created_at desc, x.id desc), '{}') into v_ids
    from (select p.id, p.paid_on, p.created_at from public.payments p
           where p.organization_id = p_org and p.paid_on between p_from and p_to
           order by p.paid_on desc, p.created_at desc, p.id desc
           limit v_limit + 1) x;
  v_more := cardinality(v_ids) > v_limit;
  v_ids := v_ids[1:v_limit];
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'paid_on', p.paid_on, 'amount', p.amount_agorot, 'currency', p.currency, 'method', p.method,
           'installments', p.installments, 'status', p.status, 'cancelled_at', p.cancelled_at,
           'is_advance', p.is_advance,
           'cheque_number', p.cheque_number, 'cheque_bank', p.cheque_bank, 'cheque_bank_name', p.cheque_bank_name,
           'cheque_branch', p.cheque_branch, 'cheque_due_date', p.cheque_due_date, 'cheque_status', p.cheque_status,
           'refunded', coalesce((select sum(r.amount_agorot) from public.payment_refunds r
                                  where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0),
           'refunds', coalesce((select jsonb_agg(jsonb_build_object('refunded_on', r.refunded_on, 'amount', r.amount_agorot, 'method', r.method,
                                                                    'status', r.status)
                                                 order by r.refunded_on, r.created_at, r.id)
                                  from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id), '[]'::jsonb),
           'allocations', coalesce((select jsonb_agg(jsonb_build_object('document_type', d.doc_type, 'document_number', d.number, 'amount', a.amount_agorot)
                                                     order by d.doc_date, d.id)
                                      from public.payment_allocations a
                                      join public.accounting_documents d on d.organization_id = a.organization_id and d.id = a.document_id
                                     where a.organization_id = p.organization_id and a.payment_id = p.id
                                       and a.removed_at is null and a.released_at is null), '[]'::jsonb),
           'files', (select count(*) from public.files f where f.organization_id = p.organization_id and f.payment_id = p.id and f.unconfirmed_since is null),
           'customer', app.accountant_customer(p.organization_id, p.contact_id, p.deal_id, null))
           order by u.n), '[]'::jsonb)
    into v_out
    from unnest(v_ids) with ordinality u(id, n)
    join public.payments p on p.organization_id = p_org and p.id = u.id;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'payments', 'from', p_from, 'to', p_to, 'rows', cardinality(v_ids)));
  return jsonb_build_object('allowed', true, 'from', p_from, 'to', p_to, 'more', v_more, 'payments', v_out);
end;
$$;
revoke all on function public.accountant_payments(uuid, date, date, integer, boolean) from public, anon;
grant execute on function public.accountant_payments(uuid, date, date, integer, boolean) to authenticated;

-- 021616's body; RVW-231: a payment line's label (its reference) is left out. (021616's header says the accountant gets
-- accounting facts only; until this migration the documents, payments and ledger answers also carried free text a rep typed.
-- The verbatim copy app.accountant_ledger_full is unchanged, so test 554 still compares it with public.customer_ledger.)
create or replace function public.accountant_ledger(p_org uuid, p_contact uuid, p_company uuid, p_from date, p_to date, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate     jsonb := app.accountant_gate(p_org, array['balances', 'documents', 'payments']);
  v_customer jsonb;
  v_out      jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a ledger needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  -- exactly one customer of this business: a company, or a contact (whose ledger holds its company's rows, as BAL-01)
  if (p_contact is null) = (p_company is null) then
    raise exception 'one customer' using errcode = '22023', hint = 'accountant:customer';
  end if;
  v_customer := app.accountant_customer(p_org, p_contact, null, p_company);
  if v_customer is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  v_out := app.accountant_ledger_full(p_org, p_contact, p_company, p_from, p_to);
  -- RVW-231: a payment line's label is the payment's reference, text a rep typed: never to the accountant
  v_out := jsonb_set(v_out, '{lines}', coalesce((
    select jsonb_agg(case when x.l ->> 'kind' = 'payment' then x.l || jsonb_build_object('label', null) else x.l end order by x.n)
      from jsonb_array_elements(coalesce(v_out -> 'lines', '[]'::jsonb)) with ordinality x(l, n)), '[]'::jsonb));
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'ledger', 'customer_kind', v_customer ->> 'kind', 'customer_id', v_customer ->> 'id',
                       'from', p_from, 'to', p_to, 'rows', jsonb_array_length(coalesce(v_out -> 'lines', '[]'::jsonb))));
  return v_out || jsonb_build_object('found', true, 'customer', v_customer);
end;
$$;
revoke all on function public.accountant_ledger(uuid, uuid, uuid, date, date, boolean) from public, anon;
grant execute on function public.accountant_ledger(uuid, uuid, uuid, date, date, boolean) to authenticated;

-- =============================================================================
-- RVW-232: an accountant who becomes a member of the business loses the grant
-- =============================================================================
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.accountant_access'::regclass and conname = 'accountant_access_revoke_shape'
                    and pg_get_constraintdef(oid) like '%became_member%') then
    alter table public.accountant_access drop constraint if exists accountant_access_revoke_shape;
    alter table public.accountant_access add constraint accountant_access_revoke_shape check (
      (revoked_at is null and revoked_by is null and revoked_reason is null)
      or (revoked_at is not null and revoked_reason in ('manual', 'left', 'declined', 'expired', 'became_member'))) not valid;
  end if;
end;
$$;

-- When a membership becomes active (a new one, or one reactivated), the business's live grant held by that person, or a
-- pending invitation to their sign-in email, ends with reason 'became_member' (a member reads the business by their role's
-- rules, never also through the accountant's definers). The active owners get one `system` notice (no name, no email).
-- Definer, no grants.
create or replace function app.memberships_accountant_access_off() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_email text;
  v_n     integer;
begin
  if new.status <> 'active' or (tg_op = 'UPDATE' and old.status = 'active') then
    return new;
  end if;
  if not exists (select 1 from public.accountant_access a where a.organization_id = new.organization_id and a.revoked_at is null) then
    return new;
  end if;
  select lower(u.email) into v_email from auth.users u where u.id = new.user_id;
  update public.accountant_access a
     set revoked_at = now(), revoked_by = null, revoked_reason = 'became_member'
   where a.organization_id = new.organization_id and a.revoked_at is null
     and (a.user_id = new.user_id or (a.accepted_at is null and v_email is not null and a.email = v_email));
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select new.organization_id, m.user_id, 'system', 'הגישה של רואה החשבון הסתיימה',
           'רואה החשבון הצטרף לעסק כמשתמש, ולכן הגישה הנפרדת שלו כרואה חשבון בוטלה.', 'accountant_access', new.organization_id
      from public.memberships m
     where m.organization_id = new.organization_id and m.status = 'active' and m.role = 'owner' and m.user_id <> new.user_id;
  end if;
  return new;
end;
$$;
revoke all on function app.memberships_accountant_access_off() from public, anon, authenticated, service_role;
create or replace trigger memberships_accountant_access_off after insert or update of status on public.memberships
  for each row execute function app.memberships_accountant_access_off();

-- 021616's bodies; RVW-232: the gate answers 'none' to an active member of the business (so a pair that existed before this
-- migration reads nothing either; no row is rewritten), and accepting is refused while the person is an active member.
create or replace function app.accountant_gate(p_org uuid, p_keys text[]) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id  uuid;
  v_org public.organizations;
  v_key text;
begin
  if v_uid is null or p_org is null then
    return jsonb_build_object('reason', 'none');
  end if;
  select a.id into v_id from public.accountant_access a
   where a.organization_id = p_org and a.user_id = v_uid and a.accepted_at is not null and a.revoked_at is null;
  if v_id is null then
    return jsonb_build_object('reason', 'none');
  end if;
  -- RVW-232: an active member reads the business by their role's rules, never also through the accountant's definers
  if exists (select 1 from public.memberships m where m.organization_id = p_org and m.user_id = v_uid and m.status = 'active') then
    return jsonb_build_object('reason', 'none');
  end if;
  if app.session_aal() is distinct from 'aal2' then
    return jsonb_build_object('reason', 'mfa');
  end if;
  -- owner (831) א: only a deleted business ends the read; a business waiting for deletion, suspended or cancelled stays
  -- readable (as its owner keeps the role there); nothing here writes the business's data
  select * into v_org from public.organizations o where o.id = p_org;
  if v_org.id is null or v_org.deleted_at is not null then
    return jsonb_build_object('reason', 'closed');
  end if;
  if not coalesce(app.org_has_feature(p_org, 'accountant_access'), false) then
    return jsonb_build_object('reason', 'plan');
  end if;
  foreach v_key in array coalesce(p_keys, '{}'::text[]) loop
    if not coalesce(app.org_has_feature(p_org, v_key), false) then
      return jsonb_build_object('reason', 'plan');
    end if;
  end loop;
  update public.accountant_access a set last_used_at = now()
   where a.id = v_id and (a.last_used_at is null or a.last_used_at < now() - interval '1 minute');
  return jsonb_build_object('grant_id', v_id);
end;
$$;
revoke all on function app.accountant_gate(uuid, text[]) from public, anon, authenticated, service_role;

create or replace function public.accountant_access_answer(p_id uuid, p_accept boolean) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_row   public.accountant_access;
  v_org   public.organizations;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  -- review: only a confirmed sign-in address answers an invitation to it
  select lower(u.email) into v_email from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  select * into v_row from public.accountant_access a where a.id = p_id for update;
  if not found or v_email is null or v_row.email is distinct from v_email or v_row.revoked_at is not null
     or v_row.accepted_at is not null or v_row.invite_expires_at <= now() then
    raise exception 'the invitation is invalid or has expired' using errcode = 'P0002', hint = 'accountant:invitation';
  end if;
  if not coalesce(p_accept, false) then
    update public.accountant_access a set revoked_at = now(), revoked_by = v_uid, revoked_reason = 'declined' where a.id = p_id;
    return v_row.organization_id;
  end if;
  if app.session_aal() is distinct from 'aal2' then
    raise exception 'two-step verification first' using errcode = 'P0001', hint = 'accountant:mfa';
  end if;
  -- RVW-232: an active member of the business is not its accountant (as the invitation refuses one)
  if exists (select 1 from public.memberships m where m.organization_id = v_row.organization_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'an active member is not the accountant' using errcode = 'P0001', hint = 'accountant:is_member';
  end if;
  -- owner (831) א: only a deleted business refuses (reading is all the grant gives)
  select * into v_org from public.organizations o where o.id = v_row.organization_id;
  if v_org.id is null or v_org.deleted_at is not null then
    raise exception 'the business is closed' using errcode = 'P0001', hint = 'accountant:closed';
  end if;
  if not coalesce(app.org_has_feature(v_row.organization_id, 'accountant_access'), false) then
    raise exception 'the accountant''s account is not in the plan' using errcode = 'P0001', hint = 'feature:accountant_access';
  end if;
  update public.accountant_access a
     set user_id = v_uid, accepted_at = now(), accepted_email = v_email,
         accepted_name = (select left(coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '')), 120)
                            from auth.users u left join public.profiles pr on pr.id = u.id where u.id = v_uid)
   where a.id = p_id;
  return v_row.organization_id;
end;
$$;
revoke all on function public.accountant_access_answer(uuid, boolean) from public, anon;
grant execute on function public.accountant_access_answer(uuid, boolean) to authenticated;

-- =============================================================================
-- RVW-233: other people's busy time from their external calendars only for a person who can write (as CAL-05's
-- meeting_busy); a viewer and a support session get nothing of others. The caller's own events are unchanged.
-- 021634's body plus app.can_write(p_org) in the others' branch.
-- =============================================================================
create or replace function public.external_calendar_busy(p_org uuid, p_users uuid[], p_from timestamptz, p_to timestamptz)
returns table (user_id uuid, starts_at timestamptz, ends_at timestamptz, all_day boolean, summary text)
language plpgsql stable security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_me uuid := (select auth.uid());
  v_own boolean;
  v_write boolean;
begin
  if p_org is null or not app.is_member(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  if p_users is null or p_from is null or p_to is null
     or cardinality(p_users) > 51 or p_to <= p_from or p_to > p_from + interval '45 days' then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  v_own := v_me is not null and v_me = any (p_users) and not app.support_session(p_org)
           and app.membership_role(p_org) is not null;
  v_write := app.can_write(p_org);
  return query
  with mine as (
    select c.user_id, (x ->> 's')::timestamptz as s, (x ->> 'e')::timestamptz as e, (x ->> 'a')::boolean as a,
           nullif(x ->> 't', '') as t
      from public.external_calendars c
      join public.memberships m on m.organization_id = c.organization_id and m.user_id = c.user_id and m.status = 'active'
       and m.role <> 'viewer'
      cross join lateral jsonb_array_elements(c.events) x
     where v_own and c.organization_id = p_org and c.user_id = v_me and c.is_active
       and c.last_ok_at > now() - make_interval(days => app.external_calendar_stale_days())
  ),
  others as (
    select u.uid as user_id, lower(r) as s, upper(r) as e
      from (select distinct x as uid from unnest(p_users) x where v_write and (not v_own or x <> v_me)) u
      cross join lateral unnest(app.external_busy_of(p_org, u.uid) * tstzmultirange(tstzrange(p_from, p_to))) r
  )
  select m.user_id, m.s, m.e, m.a, m.t from mine m where m.s < p_to and m.e > p_from
  union all
  select o.user_id, o.s, o.e, null::boolean, null::text from others o
  order by 2, 3, 1
  limit 1000;
end;
$$;
revoke all on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.external_calendar_busy(uuid, uuid[], timestamptz, timestamptz) to authenticated;

-- =============================================================================
-- RVW-234: ended accountant grants are removed 13 months after they ended (the delete is the hand-pasted
-- app.accountant_access_purge_rows of _accountant_access_purge.sql; a no-op until it exists)
-- =============================================================================
create or replace function app.run_accountant_access_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.accountant_access_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.accountant_access_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_accountant_access_purge() from public, anon, authenticated, service_role;

-- 021625's body plus the accountant grants' block (RVW-234)
create or replace function app.run_old_rows_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  begin
    v_n := v_n + app.run_recurring_charge_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_billing_notices_purge();
  exception when others then
    raise warning 'old rows purge of recurring_billing_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_webhook_cap_notices_purge();
  exception when others then
    raise warning 'old rows purge of automation_webhook_cap_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forwards_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forwards failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forward_days_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forward_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_charge_setups_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_setups failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_waits_purge();
  exception when others then
    raise warning 'old rows purge of automation_waits failed: %', sqlstate;
  end;
  -- the refund requests before the jobs, so a job a removed request named can go the same night
  begin
    v_n := v_n + app.run_payment_link_refund_requests_purge();
  exception when others then
    raise warning 'old rows purge of payment_link_refund_requests failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_payment_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of payment_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_billing_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of billing_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_accountant_access_purge();
  exception when others then
    raise warning 'old rows purge of accountant_access failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;

-- =============================================================================
-- RVW-235: inquiries from Google Ads or TikTok refused for the plan key: one notice a business and day
-- =============================================================================
create table if not exists app.ad_lead_feature_off_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  primary key (organization_id, day)
);
alter table app.ad_lead_feature_off_days enable row level security;
revoke all on app.ad_lead_feature_off_days from public, anon, authenticated, service_role;

-- One `system` notice to the active owners and admins, once a business and local day; counts nothing, names nothing.
-- Definer, no grants.
create or replace function app.ad_lead_feature_off_notice(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into app.ad_lead_feature_off_days (organization_id, day)
  values (p_org, (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date)
  on conflict do nothing;
  if found then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select p_org, m.user_id, 'system', 'פניות מפלטפורמות פרסום לא נקלטו: החבילה לא כוללת',
           'החבילה של העסק לא כוללת קליטת פניות מפלטפורמות פרסום. פנייה שתישלח שוב אחרי שהחבילה תכלול זאת תיקלט.',
           'subscription', p_org
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
end;
$$;
revoke all on function app.ad_lead_feature_off_notice(uuid) from public, anon, authenticated, service_role;

-- 021609's body; RVW-235: an arrival refused for the plan key is taken again, and the owners are told once a day
create or replace function public.google_lead_submit(p_hook text, p_integration uuid, p_lead jsonb) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
  v_lead_id text;
  v_arr app.ad_lead_arrivals;
  v_id uuid;
  v_payload jsonb;
  v_text text;
begin
  if p_hook is null or p_hook !~ '^[0-9a-f]{32}$' or jsonb_typeof(p_lead) is distinct from 'object' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;
  select * into v_int from public.integrations i
   where i.provider = 'google_ads_leads' and i.external_id = p_hook and i.id = p_integration and i.status = 'connected'
     and exists (select 1 from app.integration_secrets s where s.integration_id = i.id);
  if not found then
    return 'unknown';
  end if;

  -- a test lead (Google's "send test data") makes nothing: it proves the key, so the connection is verified
  if p_lead -> 'is_test' = 'true'::jsonb then
    update public.integrations i set verified_at = coalesce(i.verified_at, now())
     where i.organization_id = v_int.organization_id and i.id = v_int.id and i.verified_at is null;
    return 'test';
  end if;

  v_lead_id := case when jsonb_typeof(p_lead -> 'lead_id') = 'string' then p_lead ->> 'lead_id' end;
  if v_lead_id is null or v_lead_id !~ '^[A-Za-z0-9_.-]{1,200}$' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;

  -- taken once: an arrival that ended answers as it ended; a pending one (a failure before) goes on
  select * into v_arr from app.ad_lead_arrivals a
   where a.organization_id = v_int.organization_id and a.provider = 'google_ads_leads' and a.provider_lead_id = v_lead_id
   for update;
  if found then
    if v_arr.status = 'done' then
      return 'duplicate';
    elsif v_arr.status = 'given_up' and v_arr.last_error_code = 'expired' then
      -- delta review L1: given up after 24 hours, then delivered again by Google: the lead is in the body, so it is
      -- taken like a pending one
      update app.ad_lead_arrivals a set status = 'pending', done_at = null, attempts = a.attempts + 1 where a.id = v_arr.id;
    elsif v_arr.status = 'refused' and v_arr.last_error_code = 'feature_off' then
      -- RVW-235: refused while the plan lacked the key, delivered again: taken like a pending one (refused again, and told,
      -- while the key is still off)
      -- (review) it counts in the connection's hour and the provider's minute, as a new one and as tiktok_lead_receive
      if app.ad_lead_rate_room('conn:' || v_int.id::text, interval '1 hour', app.ad_lead_receive_limit()) = 0 then
        return 'rate_limited';
      end if;
      if app.ad_lead_rate_room('total:google_ads_leads', interval '1 minute', app.ad_lead_total_limit()) = 0 then
        return 'rate_limited';
      end if;
      update app.ad_lead_arrivals a
         set status = 'pending', done_at = null, last_error_code = null, integration_id = v_int.id, attempts = a.attempts + 1
       where a.id = v_arr.id;
      perform app.ad_lead_rate_add('conn:' || v_int.id::text, 1);
      perform app.ad_lead_rate_add('total:google_ads_leads', 1);
    elsif v_arr.status <> 'pending' then
      return 'refused';
    else
      update app.ad_lead_arrivals a set attempts = a.attempts + 1 where a.id = v_arr.id;
    end if;
    v_id := v_arr.id;
  else
    -- a new lead counts in the connection's hour and the provider's minute
    if app.ad_lead_rate_room('conn:' || v_int.id::text, interval '1 hour', app.ad_lead_receive_limit()) = 0 then
      return 'rate_limited';
    end if;
    if app.ad_lead_rate_room('total:google_ads_leads', interval '1 minute', app.ad_lead_total_limit()) = 0 then
      return 'rate_limited';
    end if;
    insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id, attempts)
    values (v_int.organization_id, v_int.id, 'google_ads_leads', v_lead_id, 1)
    on conflict (organization_id, provider, provider_lead_id) do nothing
    returning id into v_id;
    if v_id is null then
      -- another request took it at the same moment
      return 'duplicate';
    end if;
    perform app.ad_lead_rate_add('conn:' || v_int.id::text, 1);
    perform app.ad_lead_rate_add('total:google_ads_leads', 1);
  end if;

  if not app.org_has_feature(v_int.organization_id, 'meta_leads') then
    update app.ad_lead_arrivals a set status = 'refused', last_error_code = 'feature_off', done_at = now() where a.id = v_id;
    perform app.ad_lead_feature_off_notice(v_int.organization_id);
    return 'refused';
  end if;

  -- the first real lead also proves the key
  update public.integrations i set verified_at = now()
   where i.organization_id = v_int.organization_id and i.id = v_int.id and i.verified_at is null;

  v_text := app.meta_lead_text(p_lead -> 'message', 5000);
  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'full_name', app.meta_lead_text(p_lead -> 'full_name', 200),
    'phone', app.meta_lead_text(p_lead -> 'phone', 40),
    'email', app.meta_lead_text(p_lead -> 'email', 254),
    'company_name', app.meta_lead_text(p_lead -> 'company_name', 200),
    'message', v_text,
    'attribution', jsonb_strip_nulls(jsonb_build_object(
      'utm_source', 'google', 'utm_medium', 'lead_form',
      'utm_campaign', app.meta_lead_text(p_lead -> 'campaign_id', 200),
      'utm_term', app.meta_lead_text(p_lead -> 'adgroup_id', 200),
      'utm_content', app.meta_lead_text(p_lead -> 'creative_id', 200),
      'gclid', app.meta_lead_text(p_lead -> 'gclid', 500)))));
  return app.ad_lead_make(v_id, v_payload);
end;
$$;
revoke all on function public.google_lead_submit(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.google_lead_submit(text, uuid, jsonb) to service_role;
alter function public.google_lead_submit(text, uuid, jsonb) set statement_timeout = '60s';

-- 021609's body; RVW-235: a feature_off arrival delivered again is taken once the plan key is back
create or replace function public.tiktok_lead_receive(p_advertiser text, p_leads jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_int public.integrations;
  v_item jsonb;
  v_lead text;
  v_count integer;
  v_total integer := 0;
  v_room integer;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_limited boolean := false;
  v_found boolean := false;
  v_verified boolean;
begin
  if p_advertiser is null or p_advertiser !~ '^[0-9]{1,40}$' or jsonb_typeof(p_leads) is distinct from 'array'
     or jsonb_array_length(p_leads) > 100 then
    raise exception 'invalid webhook' using errcode = '22023';
  end if;
  -- once a connection of the advertiser is verified, only it takes the leads; until then every open one does
  v_verified := exists (select 1 from public.integrations i
                         where i.provider = 'tiktok_leads' and i.external_id = p_advertiser
                           and i.status in ('connected', 'error') and i.verified_at is not null);
  for v_int in
    select * from public.integrations i
     where i.provider = 'tiktok_leads' and i.external_id = p_advertiser
       and app.meta_lead_connection_open(i.status, i.verified_at, i.last_error_code)
       and (not v_verified or i.verified_at is not null)
     order by (i.verified_at is null), i.created_at, i.id
  loop
    v_found := true;
    v_room := least(app.ad_lead_rate_room('conn:' || v_int.id::text, interval '1 hour', app.ad_lead_receive_limit()),
                    app.ad_lead_rate_room('total:tiktok_leads', interval '1 minute', app.ad_lead_total_limit()));
    v_count := 0;
    for v_item in select e.value from jsonb_array_elements(p_leads) e loop
      v_lead := case when jsonb_typeof(v_item -> 'id') = 'string' then v_item ->> 'id' end;
      continue when v_lead is null or v_lead !~ '^[0-9]{1,40}$';
      if v_count >= v_room then
        v_limited := true;
        exit;
      end if;
      v_id := null;
      -- RVW-235: an arrival refused while the plan lacked the key is taken again once the key is back
      insert into app.ad_lead_arrivals as a (organization_id, integration_id, provider, provider_lead_id)
      values (v_int.organization_id, v_int.id, 'tiktok_leads', v_lead)
      on conflict (organization_id, provider, provider_lead_id) do update
         set status = 'pending', last_error_code = null, done_at = null, next_try_at = now(), lease = null, lease_until = null,
             integration_id = excluded.integration_id
       where a.status = 'refused' and a.last_error_code = 'feature_off'
         and app.org_has_feature(excluded.organization_id, 'meta_leads')
      returning a.id into v_id;
      if v_id is not null then
        v_count := v_count + 1;
        v_ids := v_ids || v_id;
      end if;
    end loop;
    perform app.ad_lead_rate_add('conn:' || v_int.id::text, v_count);
    perform app.ad_lead_rate_add('total:tiktok_leads', v_count);
    v_total := v_total + v_count;
  end loop;
  if not v_found then
    return jsonb_build_object('status', 'unknown_advertiser');
  end if;
  return jsonb_build_object('status', case when v_limited then 'rate_limited' else 'ok' end,
                            'new', v_total, 'arrivals', to_jsonb(v_ids));
end;
$$;
revoke all on function public.tiktok_lead_receive(text, jsonb) from public, anon, authenticated;
grant execute on function public.tiktok_lead_receive(text, jsonb) to service_role;

-- 021609's body; RVW-235: the feature_off refusals tell the owners once a day
create or replace function public.tiktok_lead_claim(p_limit integer default 20, p_ids uuid[] default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 100));
  v_org uuid;
  v_int uuid;
  v_out jsonb;
begin
  -- give up on what waited three days; owners and admins are told once a day, only about a VERIFIED connection
  for v_org, v_int in
    with gone as (
      update app.ad_lead_arrivals a
         set status = 'given_up', done_at = now(), lease = null, lease_until = null
       where a.provider = 'tiktok_leads' and a.status = 'pending' and a.received_at < now() - interval '3 days'
         and (a.lease_until is null or a.lease_until < now())
      returning a.organization_id, a.integration_id
    )
    select g.organization_id, min(g.integration_id::text)::uuid
      from gone g
      join public.integrations i on i.organization_id = g.organization_id and i.id = g.integration_id
     where i.verified_at is not null
     group by g.organization_id
  loop
    insert into app.ad_lead_notice_days (organization_id, provider, day)
    values (v_org, 'tiktok_leads',
            (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = v_org), 'Asia/Jerusalem'))::date)
    on conflict do nothing;
    if found then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_org, m.user_id, 'system', 'פניות מ-TikTok לא נקלטו',
             'ניסינו במשך שלושה ימים ולא הצלחנו למשוך אותן. כדאי לבדוק את החיבור בהגדרות.', 'integration', v_int
        from public.memberships m
       where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end loop;

  -- without the plan key no lead is made; RVW-235: the owners and admins are told once a business and day
  for v_org in
    with off as (
      update app.ad_lead_arrivals a
         set status = 'refused', last_error_code = 'feature_off', done_at = now(), lease = null, lease_until = null
       where a.provider = 'tiktok_leads' and a.status = 'pending' and a.next_try_at <= now()
         and (a.lease_until is null or a.lease_until < now())
         and (p_ids is null or a.id = any (p_ids))
         and not app.org_has_feature(a.organization_id, 'meta_leads')
      returning a.organization_id
    )
    select distinct o.organization_id from off o
  loop
    perform app.ad_lead_feature_off_notice(v_org);
  end loop;

  with candidates as (
    select a.id, row_number() over (partition by a.organization_id order by a.next_try_at, a.id) as turn, a.next_try_at
      from app.ad_lead_arrivals a
      join public.integrations i on i.organization_id = a.organization_id and i.id = a.integration_id
      join app.integration_secrets s on s.integration_id = i.id
     where a.provider = 'tiktok_leads' and a.status = 'pending' and a.next_try_at <= now()
       and (a.lease_until is null or a.lease_until < now())
       and app.meta_lead_connection_open(i.status, i.verified_at, i.last_error_code)
       and (i.verified_at is not null
            or not exists (select 1 from public.integrations o
                            where o.provider = 'tiktok_leads' and o.external_id = i.external_id and o.id <> i.id
                              and o.status in ('connected', 'error') and o.verified_at is not null))
       and (p_ids is null or a.id = any (p_ids))
  ),
  picked as (
    select a.id from app.ad_lead_arrivals a
     where a.id in (select c.id from candidates c where c.turn <= 20 order by c.turn, c.next_try_at limit v_limit)
       and a.status = 'pending'
     for update of a skip locked
  ),
  leased as (
    update app.ad_lead_arrivals a
       set lease = gen_random_uuid(), lease_until = now() + interval '2 minutes', attempts = a.attempts + 1
      from picked p
     where a.id = p.id
    returning a.id, a.lease, a.provider_lead_id, a.organization_id, a.integration_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'arrival', l.id, 'lease', l.lease, 'tiktok_lead_id', l.provider_lead_id,
           'organization_id', l.organization_id, 'integration_id', l.integration_id, 'advertiser_id', i.external_id,
           'ciphertext', s.ciphertext)), '[]'::jsonb)
    into v_out
    from leased l
    join public.integrations i on i.organization_id = l.organization_id and i.id = l.integration_id
    join app.integration_secrets s on s.integration_id = l.integration_id;
  return v_out;
end;
$$;
revoke all on function public.tiktok_lead_claim(integer, uuid[]) from public, anon, authenticated;
grant execute on function public.tiktok_lead_claim(integer, uuid[]) to service_role;

-- 021609's body; RVW-235: a feature_off refusal tells the owners once a day
create or replace function public.tiktok_lead_finish(p_arrival uuid, p_lease uuid, p_lead jsonb default null, p_error text default null)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_arr app.ad_lead_arrivals;
  v_code text;
  v_int public.integrations;
  v_other record;
  v_adv text;
  v_payload jsonb;
begin
  select * into v_arr from app.ad_lead_arrivals a
   where a.id = p_arrival and a.provider = 'tiktok_leads' and a.lease = p_lease and a.status = 'pending' and a.lease_until >= now()
   for update;
  if not found then
    return 'stale';
  end if;

  if not app.org_has_feature(v_arr.organization_id, 'meta_leads') then
    update app.ad_lead_arrivals a set status = 'refused', last_error_code = 'feature_off', done_at = now(), lease = null, lease_until = null
     where a.id = v_arr.id;
    perform app.ad_lead_feature_off_notice(v_arr.organization_id);
    return 'refused';
  end if;

  select i.external_id into v_adv from public.integrations i
   where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
  perform pg_advisory_xact_lock(hashtextextended('tiktok_advertiser:' || coalesce(v_adv, ''), 0));
  select * into v_int from public.integrations i
   where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id
   for update skip locked;
  if not found then
    update app.ad_lead_arrivals a
       set next_try_at = now() + interval '1 minute', attempts = greatest(a.attempts - 1, 0), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'retry';
  end if;

  if p_lead is null or p_error is not null then
    v_code := case when p_error ~ '^[a-z_]{1,40}$' then p_error else 'error' end;
    if v_int.verified_at is null and v_code = 'secret_unreadable' then
      perform app.tiktok_lead_end_connection(v_arr.organization_id, v_arr.integration_id, v_code);
      return 'refused';
    end if;
    if v_int.verified_at is null and v_code = 'token_invalid' then
      update public.integrations i set status = 'error', last_error_code = v_code, last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id and i.status in ('connected', 'error');
      update app.ad_lead_arrivals a
         set last_error_code = v_code, next_try_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'retry';
    end if;
    if v_code = 'not_found' then
      update app.ad_lead_arrivals a set status = 'refused', last_error_code = v_code, done_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'refused';
    end if;
    if v_code = 'token_invalid' then
      update public.integrations i set status = 'error', last_error_code = v_code, last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id and i.status = 'connected';
    end if;
    update app.ad_lead_arrivals a
       set last_error_code = v_code, next_try_at = app.meta_lead_retry_at(v_arr.attempts), lease = null, lease_until = null
     where a.id = v_arr.id;
    return 'retry';
  end if;

  if jsonb_typeof(p_lead) <> 'object' then
    raise exception 'invalid lead' using errcode = '22023';
  end if;

  -- a successful fetch with the connection's own token proves the advertiser: the first one verifies it and ends every
  -- other connection naming the advertiser; one that lost the race ends itself (021215's shape)
  if v_int.verified_at is null then
    if exists (select 1 from public.integrations o
                where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
                  and o.status in ('connected', 'error') and o.verified_at is not null) then
      update public.integrations i set last_error_code = 'page_taken', last_error_at = now()
       where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
      update app.ad_lead_arrivals a
         set status = 'refused', last_error_code = 'page_taken', done_at = now(), lease = null, lease_until = null
       where a.id in (select o.id from app.ad_lead_arrivals o
                       where o.organization_id = v_arr.organization_id and o.integration_id = v_arr.integration_id
                         and o.status = 'pending'
                       for update skip locked);
      update app.ad_lead_arrivals a
         set status = 'refused', last_error_code = 'page_taken', done_at = now(), lease = null, lease_until = null
       where a.id = v_arr.id;
      return 'refused';
    end if;
    for v_other in
      select o.organization_id, o.id from public.integrations o
       where o.provider = 'tiktok_leads' and o.external_id = v_int.external_id and o.id <> v_int.id
         and o.status in ('connected', 'error')
       order by o.id
    loop
      perform app.tiktok_lead_end_connection(v_other.organization_id, v_other.id, 'page_taken');
    end loop;
    update public.integrations i set verified_at = now()
     where i.organization_id = v_arr.organization_id and i.id = v_arr.integration_id;
  end if;

  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'full_name', app.meta_lead_text(p_lead -> 'full_name', 200),
    'phone', app.meta_lead_text(p_lead -> 'phone', 40),
    'email', app.meta_lead_text(p_lead -> 'email', 254),
    'company_name', app.meta_lead_text(p_lead -> 'company_name', 200),
    'message', app.meta_lead_text(p_lead -> 'message', 5000),
    'attribution', jsonb_strip_nulls(jsonb_build_object(
      'utm_source', 'tiktok', 'utm_medium', 'lead_gen',
      'utm_campaign', app.meta_lead_text(p_lead -> 'campaign', 200),
      'utm_content', app.meta_lead_text(p_lead -> 'ad', 200)))));
  return app.ad_lead_make(v_arr.id, v_payload);
end;
$$;
revoke all on function public.tiktok_lead_finish(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.tiktok_lead_finish(uuid, uuid, jsonb, text) to service_role;
alter function public.tiktok_lead_finish(uuid, uuid, jsonb, text) set statement_timeout = '60s';

-- =============================================================================
-- RVW-238 (d): public.external_calendars has no audit trigger on purpose
-- =============================================================================
comment on table public.external_calendars is
  'GAP-07: a person''s external ICS calendars (busy time only for others). Not audited on purpose: the row holds the person''s private event names (events), which an audit snapshot would copy into audit_log, readable by owners and admins; the address is only in app.external_calendar_secrets.';
