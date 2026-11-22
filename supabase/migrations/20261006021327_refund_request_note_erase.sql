-- RVW-120 (weekly review 19 November 2026): a privacy erasure of a payment's customer also empties the free note of the
-- payment's provider refund requests (LNK-07, app.payment_link_refund_requests.note, typed by an owner or admin in
-- public.payment_link_refund_begin). Until now app.payments_refunds_erase (021154) emptied only public.payment_refunds.
-- The body is 021154's, plus the one update of the requests. Safe to run twice.

create or replace function app.payments_refunds_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('app.payment_server', true), '') <> 'erase' then
    return null;
  end if;
  update public.payment_refunds r
     set reference = null, note = null,
         cancel_reason = case when r.status = 'cancelled' then 'הסיבה נמחקה (מחיקת פרטיות)' end
   where r.organization_id = new.organization_id and r.payment_id = new.id;
  -- RVW-120: the note of the payment's provider refund requests (the request keeps its amount, status and ids)
  update app.payment_link_refund_requests q
     set note = null
   where q.organization_id = new.organization_id and q.payment_id = new.id and q.note is not null;
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = new.organization_id and a.entity_type = 'payment_refunds' and a.action <> 'erase'
     and a.entity_id in (select r.id from public.payment_refunds r
                          where r.organization_id = new.organization_id and r.payment_id = new.id)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  update public.activities ac
     set body = regexp_replace(ac.body, ' · סיבה: .*$', '')
   where ac.organization_id = new.organization_id and ac.metadata ->> 'kind' = 'payment_refunded'
     and ac.metadata ->> 'payment_id' = new.id::text and ac.body like '% · סיבה: %';
  return null;
end;
$$;
revoke all on function app.payments_refunds_erase() from public, anon, authenticated, service_role;
