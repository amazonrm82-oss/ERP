-- =============================================================================
-- ANS-644 (owner (644) ב, 7 December 2026): a won deal's customer change that needs an approval is asked for
-- =============================================================================
-- RVW-157 (021446) refuses a person's change of a WON deal's contact or company when the deal as it would stand needs
-- a discount approval it lacks (trigger deals_zz_customer_approval over app.deal_lines_guard): the new customer's
-- reference price can make the deal's list prices a discount. Only owners and admins could make such a change. Owner
-- (644) ב: the rep asks for an approval of the change through the approvals mechanism, like a discount.
--
-- Design (the smallest change that keeps every APR rule): the deal's own approval subject, with the new customer in the
-- request's fingerprint. No new subject type.
--   * public.approval_requests.customer_change jsonb (server only, deal requests only): {contact_id, company_id}, the
--     customer the request asks for. Ids only (a merge or purge of that customer leaves an id no deal will match, so the
--     request simply never holds).
--   * app.deal_customer_fingerprint(lines fingerprint, contact, company): the deal's lines fingerprint (021422, pricing
--     inputs only) joined with the customer.
--   * public.approval_request_deal_customer(org, deal, contact, company, note) (definer, authenticated): the rights of
--     public.approval_request for a deal (not a viewer, may edit the deal, the deal open, the approvals key), the deal
--     WON (otherwise the change needs nothing: not_needed), a customer that differs from the deal's and that the caller
--     reads live (app.document_caller_reads; 42501 otherwise). The steps are the deal's lines judged for the NEW
--     customer (app.deal_discount_parts + app.approval_rule_steps, as app.deal_lines_guard); none = not_needed; an
--     approved request of that fingerprint covering them = approved; one pending request per deal (approval:pending);
--     every step needs an approver (approval:no_approver); the per-person cap (RVW-165, trigger approval_requests_rate)
--     holds on the insert; the approvers get an `approval` notice "בקשה לאשר החלפת לקוח אחרי זכייה".
--   * The change itself is made by the rep after the approval, as a win after its approval: app.approval_valid
--     (021422's body plus the marked lines) also accepts, for a deal, an approved customer-change request whose
--     fingerprint is the deal's CURRENT lines with the customer the deal holds NOW, and only while that customer is
--     exactly the one the request asked for (customer_change compared with the deal's contact and company; owner,
--     7 December 2026: an approval for customer X never covers another customer). So app.deal_lines_guard (the trigger
--     above, order_from_deal, the won triggers, corrective line edits) passes while the deal keeps those lines and that
--     customer, and stops passing when either changes. Until the approval the change stays refused.
--   * public.approval_request (021422's body plus the marked lines) records the deal's customer (review H1, below).
--   * public.approval_decide, public.approval_state and public.approval_inbox (021422's bodies plus the marked lines)
--     compare a customer-change request with the deal's lines for the customer it asked for
--     (app.approval_current_fingerprint), so deciding does not void it, and they answer `customer_change`.
--     public.approval_withdraw is unchanged (withdrawing works as for any request).
--   * app.deals_customer_approval (021446's body plus the marked line) raises hint approval:deal_customer_required
--     (detail = the deal's latest request status, as before), so the deal screen offers the request.
--   * Owners and admins are never judged (app.deal_lines_guard's own rule) and change the customer directly. The 593-595
--     rules (contacts_zz_company_price_list) are untouched: they judge the contact's company link, not the deal.
--   * Review H1 (independent review of this change): an ordinary deal approval was judged on the lines alone
--     (app.deal_approval_fingerprint), so a won deal approved for customer C could be moved to any customer Y whose
--     reference price makes the same lines a deeper discount. Every deal request now records the customer it was judged
--     for, server-only `approval_requests.deal_customer` {contact_id, company_id}: the deal's own customer for an
--     ordinary request (public.approval_request, 021422's body plus the marked lines), the asked customer for a
--     customer-change request. app.approval_valid holds a deal request only while the deal's contact and company equal
--     it (app.approval_deal_customer_held); a deal request without one never holds. A pending ordinary request whose
--     deal changed customer reads as changed, and deciding it voids it (decide, state, inbox: app.approval_request_moved).
--     Server writes that move a deal's customer (a contact's merge or purge) therefore need a new approval for later
--     won-deal line changes, which is the safe side.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

alter table public.approval_requests add column if not exists customer_change jsonb;
alter table public.approval_requests
  drop constraint if exists approval_requests_customer_change_shape,
  add constraint approval_requests_customer_change_shape check (
    customer_change is null
    or (subject_type = 'deal'
        and jsonb_typeof(customer_change) = 'object'
        and customer_change ? 'contact_id' and customer_change ? 'company_id'
        and customer_change - 'contact_id' - 'company_id' = '{}'::jsonb
        and jsonb_typeof(customer_change -> 'contact_id') in ('string', 'null')
        and jsonb_typeof(customer_change -> 'company_id') in ('string', 'null')));

-- review H1: the customer every deal request was judged for
alter table public.approval_requests add column if not exists deal_customer jsonb;
alter table public.approval_requests
  drop constraint if exists approval_requests_deal_customer_shape,
  add constraint approval_requests_deal_customer_shape check (
    deal_customer is null
    or (subject_type = 'deal'
        and jsonb_typeof(deal_customer) = 'object'
        and deal_customer ? 'contact_id' and deal_customer ? 'company_id'
        and deal_customer - 'contact_id' - 'company_id' = '{}'::jsonb
        and jsonb_typeof(deal_customer -> 'contact_id') in ('string', 'null')
        and jsonb_typeof(deal_customer -> 'company_id') in ('string', 'null')));

-- review H1: the deal holds exactly the recorded customer now (no record = never)
create or replace function app.approval_deal_customer_held(p_org uuid, p_deal uuid, p_customer jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_customer is not null
     and exists (select 1 from public.deals d
                  where d.organization_id = p_org and d.id = p_deal
                    and d.contact_id is not distinct from (p_customer ->> 'contact_id')::uuid
                    and d.company_id is not distinct from (p_customer ->> 'company_id')::uuid)
$$;
revoke all on function app.approval_deal_customer_held(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- review H1: an ordinary (not customer-change) deal request whose deal no longer holds its customer
create or replace function app.approval_request_moved(p_org uuid, p_type text, p_deal uuid, p_customer_change jsonb,
                                                      p_deal_customer jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_type = 'deal' and p_customer_change is null
     and not app.approval_deal_customer_held(p_org, p_deal, p_deal_customer)
$$;
revoke all on function app.approval_request_moved(uuid, text, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function app.deal_customer_fingerprint(p_lines_fingerprint text, p_contact uuid, p_company uuid) returns text
language sql immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'lines', p_lines_fingerprint, 'contact_id', p_contact, 'company_id', p_company)::text, 'UTF8')), 'hex')
$$;
revoke all on function app.deal_customer_fingerprint(text, uuid, uuid) from public, anon, authenticated, service_role;

-- the fingerprint a request is compared with now: the subject's (021422), or for a customer-change request the deal's
-- lines for the customer it asked for
create or replace function app.approval_current_fingerprint(p_customer_change jsonb, p_subject jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_customer_change is null then p_subject ->> 'fingerprint'
              else app.deal_customer_fingerprint(p_subject ->> 'fingerprint', (p_customer_change ->> 'contact_id')::uuid,
                                                 (p_customer_change ->> 'company_id')::uuid) end
$$;
revoke all on function app.approval_current_fingerprint(jsonb, jsonb) from public, anon, authenticated, service_role;

-- 021422's body plus the marked lines (ANS-644)
create or replace function app.approval_valid(p_org uuid, p_type text, p_id uuid, p_fingerprint text, p_steps jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.approval_requests r
     where r.organization_id = p_org and r.status = 'approved' and r.subject_type = p_type
       and ((p_type = 'quote' and r.quote_id = p_id) or (p_type = 'order' and r.order_id = p_id)
            or (p_type = 'deal' and r.deal_id = p_id) or (p_type = 'price_list' and r.price_list_id = p_id))
       -- ANS-644 / review H1: a deal request holds only while the deal holds exactly the customer it was judged for
       -- (owner, 7 December 2026: an approval covers that customer alone; any other customer asks again); then its
       -- lines, or for a customer-change request its lines with that customer
       and (p_type <> 'deal' and r.fingerprint = p_fingerprint
            or (p_type = 'deal' and app.approval_deal_customer_held(p_org, p_id, r.deal_customer)
                and (r.fingerprint = p_fingerprint
                     or (r.customer_change is not null
                         and r.fingerprint = app.deal_customer_fingerprint(p_fingerprint,
                                               (r.deal_customer ->> 'contact_id')::uuid,
                                               (r.deal_customer ->> 'company_id')::uuid)))))
       and not exists (
         select 1 from jsonb_array_elements(coalesce(p_steps, '[]'::jsonb)) s
          where not exists (select 1 from jsonb_array_elements(r.steps) a where a.value ->> 'rule_id' = s.value ->> 'rule_id')))
$$;
revoke all on function app.approval_valid(uuid, text, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- 021422's body plus the marked lines (ANS-644)
create or replace function public.approval_state(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_subject jsonb;
  v_request public.approval_requests;
  v_can_decide boolean := false;
  v_step jsonb;
begin
  if v_uid is null or v_role is null or p_type is null or p_type not in ('order', 'deal', 'price_list') then
    return jsonb_build_object('allowed', false);
  end if;
  v_subject := app.approval_subject(p_org, p_type, p_id, v_role);
  if not (v_subject ->> 'found')::boolean then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_request from public.approval_requests r
   where r.organization_id = p_org and r.subject_type = p_type
     and ((p_type = 'order' and r.order_id = p_id) or (p_type = 'deal' and r.deal_id = p_id)
          or (p_type = 'price_list' and r.price_list_id = p_id))
   order by r.created_at desc, r.id desc limit 1;
  if found and v_request.status = 'pending' and v_role <> 'viewer' then
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null
         and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
        v_can_decide := true;
      end if;
    end loop;
  end if;
  if not (v_subject ->> 'editable')::boolean and not v_can_decide
     and (v_request.id is null or v_request.requested_by is distinct from v_uid) then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object(
    'allowed', true,
    'key', coalesce(app.org_has_feature(p_org, 'approvals'), false),
    'status', case when (v_subject ->> 'open')::boolean then 'draft' else 'closed' end,
    'editable', (v_subject ->> 'editable')::boolean and (v_subject ->> 'open')::boolean,
    'discount_bp', v_subject -> 'discount_bp',
    'amount_agorot', v_subject -> 'amount_agorot',
    'below_list', v_subject -> 'below_list',
    'steps', v_subject -> 'steps',
    'needed', jsonb_array_length(v_subject -> 'steps') > 0,
    'approved', jsonb_array_length(v_subject -> 'steps') > 0
                and app.approval_valid(p_org, p_type, p_id, v_subject ->> 'fingerprint', v_subject -> 'steps'),
    'can_decide', v_can_decide,
    'request', case when v_request.id is null then null else jsonb_build_object(
      'id', v_request.id, 'status', v_request.status, 'mine', v_request.requested_by = v_uid,
      'requested_by', v_request.requested_by, 'created_at', v_request.created_at, 'note', v_request.note,
      'decided_by', v_request.decided_by, 'decided_at', v_request.decided_at, 'decision_note', v_request.decision_note,
      'discount_bp', v_request.discount_bp, 'amount_agorot', v_request.amount_agorot,
      -- ANS-644: a customer-change request is compared with the deal's lines for the customer it asked for
      'changed', v_request.fingerprint is distinct from app.approval_current_fingerprint(v_request.customer_change, v_subject)
                 -- review H1
                 or app.approval_request_moved(p_org, v_request.subject_type, v_request.deal_id, v_request.customer_change,
                                               v_request.deal_customer),
      -- ANS-644
      'customer_change', v_request.customer_change,
      'steps', v_request.steps) end);
end;
$$;
revoke all on function public.approval_state(uuid, text, uuid) from public, anon;
grant execute on function public.approval_state(uuid, text, uuid) to authenticated;

-- 021422's body plus the marked lines (ANS-644)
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
              'המחירים השתנו אחרי הבקשה. אפשר לבקש אישור מחדש.', 'approval_request', p_request);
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
                 when v_status = 'approved' then 'הבקשה לאישור אושרה'
                 else 'הבקשה לאישור נדחתה' end,
            case when v_status = 'approved' and v_request.subject_type = 'quote' then 'אפשר לסמן את ההצעה כנשלחה.'
                 -- ANS-644
                 when v_status = 'approved' and v_request.customer_change is not null then 'אפשר להחליף את הלקוח.'
                 when v_status = 'approved' then 'אפשר להמשיך.'
                 else 'הסיבה מופיעה בדף הבקשות.' end,
            'approval_request', p_request);
  end if;
  return jsonb_build_object('status', v_status, 'left', v_left);
end;
$$;
revoke all on function public.approval_decide(uuid, uuid, text, text) from public, anon;
grant execute on function public.approval_decide(uuid, uuid, text, text) to authenticated;

-- 021422's body plus the marked lines (ANS-644)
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
        v_subject := app.approval_subject(p_org, v_row.subject_type, coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id), null);
        v_waiting := v_waiting || jsonb_build_array(jsonb_build_object(
          'id', v_row.id,
          'subject_type', v_row.subject_type,
          'subject_id', coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id),
          'quote_id', v_row.quote_id,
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
           'subject_id', coalesce(x.quote_id, x.order_id, x.deal_id, x.price_list_id),
           'quote_id', x.quote_id,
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
                 r.customer_change
            from public.approval_requests r
           where r.organization_id = p_org and r.requested_by = v_uid and r.created_at > now() - interval '30 days'
           order by r.created_at desc, r.id desc
           limit 50) x;
  return jsonb_build_object('allowed', true, 'waiting', v_waiting, 'mine', v_mine);
end;
$$;
revoke all on function public.approval_inbox(uuid) from public, anon;
grant execute on function public.approval_inbox(uuid) to authenticated;

-- 021422's body plus the marked lines (review H1)
create or replace function public.approval_request(p_org uuid, p_type text, p_id uuid, p_note text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_subject jsonb;
  v_steps jsonb;
  v_step jsonb;
  v_approvers uuid[] := '{}';
  v_one uuid[];
  v_note text;
  v_id uuid;
  v_body text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or p_type is null or p_type not in ('order', 'deal', 'price_list') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the subject's row, locked against a concurrent request (and an order's numbering)
  if p_type = 'order' then
    perform 1 from public.orders o where o.organization_id = p_org and o.id = p_id for update;
  elsif p_type = 'price_list' then
    perform 1 from public.price_lists l where l.organization_id = p_org and l.id = p_id for update;
  else
    perform 1 from public.deals d where d.organization_id = p_org and d.id = p_id for update;
  end if;
  v_subject := app.approval_subject(p_org, p_type, p_id, v_role);
  if not (v_subject ->> 'found')::boolean or not (v_subject ->> 'editable')::boolean then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not (v_subject ->> 'open')::boolean and p_type = 'order' then
    raise exception 'the order was already confirmed' using errcode = 'P0001', hint = 'order:frozen';
  end if;
  if not (v_subject ->> 'open')::boolean then
    raise exception 'the deal is lost or in the bin' using errcode = 'P0001', hint = 'approval:deal_closed';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  v_note := app.approval_note(p_note);
  v_steps := v_subject -> 'steps';
  if jsonb_array_length(v_steps) = 0 then
    return jsonb_build_object('status', 'not_needed');
  end if;
  if app.approval_valid(p_org, p_type, p_id, v_subject ->> 'fingerprint', v_steps) then
    return jsonb_build_object('status', 'approved');
  end if;
  if exists (select 1 from public.approval_requests r
              where r.organization_id = p_org and r.status = 'pending'
                and ((p_type = 'order' and r.order_id = p_id) or (p_type = 'deal' and r.deal_id = p_id)
                     or (p_type = 'price_list' and r.price_list_id = p_id))) then
    raise exception 'an approval was already asked' using errcode = 'P0001', hint = 'approval:pending';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_steps) s loop
    v_one := app.approval_step_approvers(p_org, v_step, v_uid);
    if cardinality(v_one) = 0 then
      raise exception 'nobody can approve this' using errcode = 'P0001', hint = 'approval:no_approver';
    end if;
    v_approvers := v_approvers || v_one;
  end loop;

  insert into public.approval_requests (organization_id, subject_type, order_id, deal_id, price_list_id, requested_by,
                                        requester_role, fingerprint, discount_bp, amount_agorot, steps, status, note,
                                        -- review H1
                                        deal_customer)
  values (p_org, p_type, case when p_type = 'order' then p_id end, case when p_type = 'deal' then p_id end,
          case when p_type = 'price_list' then p_id end, v_uid, v_role,
          v_subject ->> 'fingerprint', (v_subject ->> 'discount_bp')::integer, (v_subject ->> 'amount_agorot')::bigint,
          v_steps, 'pending', v_note,
          -- review H1: the customer the deal's lines were judged for (the deal is locked above)
          case when p_type = 'deal' then (select jsonb_build_object('contact_id', d.contact_id, 'company_id', d.company_id)
                                            from public.deals d where d.organization_id = p_org and d.id = p_id) end)
  returning id into v_id;

  v_body := 'הנחה: ' || trim(to_char(coalesce((v_subject ->> 'discount_bp')::numeric, 0) / 100, 'FM990.99')) || '%'
            || ' · סכום לפני מע"מ: ' || app.payment_amount_text(coalesce((v_subject ->> 'amount_agorot')::bigint, 0));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select distinct p_org, a.user_id, 'approval',
         case when p_type = 'order' then 'בקשה לאשר הנחה בהזמנה'
              when p_type = 'price_list' then 'בקשה לאשר הנחה במחירון'
              else 'בקשה לאשר הנחה לפני סגירה כזכייה' end,
         v_body, 'approval_request', v_id
    from unnest(v_approvers) as a(user_id)
   where a.user_id is distinct from v_uid;
  return jsonb_build_object('status', 'pending', 'id', v_id);
end;
$$;
revoke all on function public.approval_request(uuid, text, uuid, text) from public, anon;
grant execute on function public.approval_request(uuid, text, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Deciding, withdrawing, the approvals page (021421's bodies, for the three subjects)

-- 021446's body plus the marked lines (ANS-644)
create or replace function app.deals_customer_approval() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_refusal text;
begin
  if current_user <> 'authenticated' or old.status is distinct from 'won' or new.status is distinct from 'won'
     or (new.contact_id is not distinct from old.contact_id and new.company_id is not distinct from old.company_id) then
    return null;
  end if;
  v_refusal := app.deal_lines_guard(new.organization_id, new.id, false);
  if v_refusal is not null then
    -- ANS-644 (owner (644) ב): the rep asks for this customer (public.approval_request_deal_customer); its own hint
    raise exception 'the won deal''s customer needs a discount approval' using errcode = 'P0001',
      hint = 'approval:deal_customer_required', detail = v_refusal;
  end if;
  return null;
end;
$$;
revoke all on function app.deals_customer_approval() from public, anon, authenticated, service_role;
create or replace trigger deals_zz_customer_approval after update of contact_id, company_id on public.deals
  for each row execute function app.deals_customer_approval();

-- ----------------------------------------------------------------------------
-- The request (public.approval_request's deal branch, judged for the new customer)
-- ----------------------------------------------------------------------------
create or replace function public.approval_request_deal_customer(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid,
                                                                 p_note text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_deal record;
  v_subject jsonb;
  v_parts record;
  v_steps jsonb;
  v_step jsonb;
  v_approvers uuid[] := '{}';
  v_one uuid[];
  v_note text;
  v_fingerprint text;
  v_discount integer;
  v_id uuid;
  v_body text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- review L4: the rights first, then the deal's row, locked against a concurrent request, and read again
  v_subject := app.approval_subject(p_org, 'deal', p_deal, v_role);
  if not (v_subject ->> 'found')::boolean or not (v_subject ->> 'editable')::boolean then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select d.status, d.contact_id, d.company_id into v_deal
    from public.deals d where d.organization_id = p_org and d.id = p_deal for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_subject := app.approval_subject(p_org, 'deal', p_deal, v_role);
  -- the new customer: live and read by the caller
  if (p_contact is not null and (not app.document_caller_reads(p_org, 'contact', p_contact)
                                 or not exists (select 1 from public.contacts c
                                                 where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)))
     or (p_company is not null and (not app.document_caller_reads(p_org, 'company', p_company)
                                    or not exists (select 1 from public.companies c
                                                    where c.organization_id = p_org and c.id = p_company and c.deleted_at is null))) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not (v_subject ->> 'open')::boolean then
    raise exception 'the deal is lost or in the bin' using errcode = 'P0001', hint = 'approval:deal_closed';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  v_note := app.approval_note(p_note);
  -- only a won deal's customer change is judged (app.deals_customer_approval); the same customer changes nothing
  if v_deal.status is distinct from 'won'
     or (p_contact is not distinct from v_deal.contact_id and p_company is not distinct from v_deal.company_id) then
    return jsonb_build_object('status', 'not_needed');
  end if;
  -- the deal's lines judged for the new customer (app.deal_lines_guard's measure)
  select * into v_parts from app.deal_discount_parts_of(p_org, app.deal_lines_json(p_org, p_deal), p_contact, p_company);
  v_steps := app.approval_rule_steps(p_org, v_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, false);
  if jsonb_array_length(v_steps) = 0 then
    return jsonb_build_object('status', 'not_needed');
  end if;
  v_fingerprint := app.deal_customer_fingerprint(v_subject ->> 'fingerprint', p_contact, p_company);
  -- an approved request for exactly these lines and this customer, covering the steps (the deal still holds the old
  -- customer, so app.approval_valid does not answer this)
  if exists (
    select 1 from public.approval_requests r
     where r.organization_id = p_org and r.status = 'approved' and r.subject_type = 'deal' and r.deal_id = p_deal
       and r.customer_change is not null and r.fingerprint = v_fingerprint
       and r.deal_customer = jsonb_build_object('contact_id', p_contact, 'company_id', p_company)
       and not exists (
         select 1 from jsonb_array_elements(v_steps) s
          where not exists (select 1 from jsonb_array_elements(r.steps) a where a.value ->> 'rule_id' = s.value ->> 'rule_id'))) then
    return jsonb_build_object('status', 'approved');
  end if;
  if exists (select 1 from public.approval_requests r
              where r.organization_id = p_org and r.status = 'pending' and r.deal_id = p_deal) then
    raise exception 'an approval was already asked' using errcode = 'P0001', hint = 'approval:pending';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_steps) s loop
    v_one := app.approval_step_approvers(p_org, v_step, v_uid);
    if cardinality(v_one) = 0 then
      raise exception 'nobody can approve this' using errcode = 'P0001', hint = 'approval:no_approver';
    end if;
    v_approvers := v_approvers || v_one;
  end loop;
  v_discount := case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end;

  insert into public.approval_requests (organization_id, subject_type, deal_id, requested_by, requester_role, fingerprint,
                                        discount_bp, amount_agorot, steps, status, note, customer_change, deal_customer)
  values (p_org, 'deal', p_deal, v_uid, v_role, v_fingerprint, v_discount, v_parts.net::bigint, v_steps, 'pending', v_note,
          jsonb_build_object('contact_id', p_contact, 'company_id', p_company),
          jsonb_build_object('contact_id', p_contact, 'company_id', p_company))
  returning id into v_id;

  v_body := 'הנחה: ' || trim(to_char(v_discount::numeric / 100, 'FM990.99')) || '%'
            || ' · סכום לפני מע"מ: ' || app.payment_amount_text(coalesce(v_parts.net::bigint, 0));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select distinct p_org, a.user_id, 'approval', 'בקשה לאשר החלפת לקוח אחרי זכייה', v_body, 'approval_request', v_id
    from unnest(v_approvers) as a(user_id)
   where a.user_id is distinct from v_uid;
  return jsonb_build_object('status', 'pending', 'id', v_id);
end;
$$;
revoke all on function public.approval_request_deal_customer(uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.approval_request_deal_customer(uuid, uuid, uuid, uuid, text) to authenticated;
