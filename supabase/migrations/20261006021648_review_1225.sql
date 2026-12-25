-- =============================================================================
-- Weekly review of 25 December 2026 (docs/reviews/2026-12-25.md): RVW-231 to RVW-238
-- =============================================================================
-- * RVW-231: the accountant's answers (accountant_documents, accountant_document, accountant_payments) leave out the free
--   text a rep typed: cancel and credit reasons, and the reference of a payment, a refund or an allocation's payment.
-- * RVW-232: a person who becomes an active member of a business loses their live accountant grant there (and a pending
--   invitation to their sign-in email ends): revoked_reason 'became_member', one `system` notice to the active owners.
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
