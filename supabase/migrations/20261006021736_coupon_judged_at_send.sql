-- =============================================================================
-- DSC-03: a coupon is judged again when its document is sent (owner's answer (915) א, 27 December 2026)
-- =============================================================================
-- 021657 judged a code only when it was put on a draft. Now the send-time trigger of 021732 (app.coupon_use_take, fired by
-- quotes_zzzzz_coupon_use / orders_zzzzz_coupon_use when a quote is sent or an order numbered) judges the coupon the
-- document carries again, under the coupon's advisory lock, before it takes the use:
-- * the plan key `coupons` (hint feature:coupons);
-- * the coupon is still switched on and today (the business's day) is within its dates (hint coupon:invalid_at_send);
-- * its sent documents do not already reach max_uses (hint coupon:used_up, as in 021732).
-- The person removes the code from the draft (public.coupon_remove) and sends it without it. A server write that moves a
-- document out of draft is judged the same way (the rule is about the document, not the writer).
-- app.coupon_use_take: 021732's body plus the first two checks.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function app.coupon_use_take() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_coupon public.coupons%rowtype;
  v_zone text;
  v_today date;
begin
  if new.coupon_id is null or old.status <> 'draft' or new.status in ('draft', 'cancelled') then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coupon_uses:' || new.coupon_id::text, 0));
  if not app.org_has_feature(new.organization_id, 'coupons') then
    raise exception 'coupons are not in this plan' using errcode = 'P0001', hint = 'feature:coupons';
  end if;
  select c.* into v_coupon from public.coupons c where c.organization_id = new.organization_id and c.id = new.coupon_id;
  if not found then
    raise exception 'the coupon is no longer valid' using errcode = 'P0001', hint = 'coupon:invalid_at_send';
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
  v_today := (now() at time zone app.intake_zone(v_zone))::date;
  if not v_coupon.is_active
     or (v_coupon.valid_from is not null and v_coupon.valid_from > v_today)
     or (v_coupon.valid_to is not null and v_coupon.valid_to < v_today) then
    raise exception 'the coupon is no longer valid' using errcode = 'P0001', hint = 'coupon:invalid_at_send';
  end if;
  if v_coupon.max_uses is not null and app.coupon_uses(new.organization_id, new.coupon_id) >= v_coupon.max_uses then
    raise exception 'the coupon is used up' using errcode = 'P0001', hint = 'coupon:used_up';
  end if;
  return new;
end;
$$;
revoke all on function app.coupon_use_take() from public, anon, authenticated, service_role;
