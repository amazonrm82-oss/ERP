-- RVW-134 (weekly review 23 November 2026): since 021330 app.payment_link_refund_requests.requested_by is null once the
-- requester's account is deleted. public.payment_link_refund_begin compared the key's request with `<>`, which is null for
-- such a request, so another owner or admin of the business who sent the same key got its state instead of the refusal.
-- 021317's body with the three key-ownership checks written with `is distinct from`; nothing else changed. Safe to run twice.

create or replace function public.payment_link_refund_begin(p_org uuid, p_key uuid, p_payment uuid, p_amount bigint, p_note text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.payment_link_refund_requests;
  v_payment public.payments;
  v_link public.payment_links;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_room bigint;
  v_id uuid;
begin
  -- outsider guard first: PAY-08's refund rights, as RLS would refuse
  if auth.uid() is null or not (app.is_admin(p_org) and app.org_writable(p_org)) then
    raise exception 'only owners and admins refund' using errcode = '42501';
  end if;
  if p_key is null or p_payment is null then
    raise exception 'a request and a payment' using errcode = '22023';
  end if;
  select * into v_req from app.payment_link_refund_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if v_req.id is not null then
    if v_req.payment_id is distinct from p_payment or v_req.requested_by is distinct from auth.uid() then
      raise exception 'the key belongs to another request' using errcode = '22023';
    end if;
    return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'code', v_req.error_code);
  end if;
  if not app.org_has_feature(p_org, 'payments') then
    raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
  end if;
  if not app.org_has_feature(p_org, 'payment_links') then
    raise exception 'payment links are not in the plan' using errcode = 'P0001', hint = 'feature:payment_links';
  end if;
  -- the payment first (PAY-08's lock order), then its link
  select * into v_payment from public.payments p where p.organization_id = p_org and p.id = p_payment for update;
  if v_payment.id is null then
    raise exception 'the payment is of this business' using errcode = 'P0001', hint = 'refund:payment_state';
  end if;
  -- delta review (3): a double submit waited on the payment row above; the request the first one made is answered
  select * into v_req from app.payment_link_refund_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if v_req.id is not null then
    if v_req.payment_id is distinct from p_payment or v_req.requested_by is distinct from auth.uid() then
      raise exception 'the key belongs to another request' using errcode = '22023';
    end if;
    return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'code', v_req.error_code);
  end if;
  if v_payment.status not in ('recorded', 'confirmed') then
    raise exception 'only a recorded or confirmed payment is refunded' using errcode = 'P0001', hint = 'refund:payment_state';
  end if;
  select * into v_link from public.payment_links l
   where l.organization_id = p_org and l.payment_id = p_payment and l.status = 'paid' and l.provider_payment_id is not null
   order by l.paid_at limit 1;
  if v_link.id is null then
    raise exception 'the payment did not come from a payment link' using errcode = 'P0001', hint = 'payment_link_refund:not_link';
  end if;
  if not app.payment_link_provider_usable(v_link.provider) then
    raise exception 'the payment provider is off here' using errcode = 'P0001', hint = 'payment_link:provider';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'the note is at most 1000 characters' using errcode = '22023';
  end if;
  v_room := app.payment_link_refund_room(p_org, p_payment, null);
  if p_amount is null or p_amount < 1 or p_amount > coalesce(v_room, 0) then
    raise exception 'more than the payment holds' using errcode = 'P0001', hint = 'refund:over';
  end if;
  begin
    insert into app.payment_link_refund_requests
      (organization_id, payment_id, link_id, idempotency_key, amount_agorot, note, provider, requested_by)
    values (p_org, p_payment, v_link.id, p_key, p_amount, v_note, v_link.provider, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    -- review 10: the same key sent twice at once answers the request the other call made
    select * into v_req from app.payment_link_refund_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
    if v_req.payment_id is distinct from p_payment or v_req.requested_by is distinct from auth.uid() then
      raise exception 'the key belongs to another request' using errcode = '22023';
    end if;
    return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'code', v_req.error_code);
  end;
  update app.payment_link_refund_requests r
     set job_id = app.enqueue_job(p_org, 'payment_link.refund', jsonb_build_object('request_id', v_id::text), now())
   where r.id = v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'refund_request', 'payments', p_payment, jsonb_build_object('amount_agorot', p_amount, 'request_id', v_id));
  return jsonb_build_object('request_id', v_id, 'status', 'pending');
end;
$$;
revoke all on function public.payment_link_refund_begin(uuid, uuid, uuid, bigint, text) from public, anon;
grant execute on function public.payment_link_refund_begin(uuid, uuid, uuid, bigint, text) to authenticated;
