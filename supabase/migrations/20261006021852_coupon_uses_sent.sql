-- =============================================================================
-- DSC-03: a draft does not use a coupon; only a sent document does (owner's answer (917) ב, 27 December 2026)
-- =============================================================================
-- "טיוטות לא שורפות קופון מוגבל". A coupon's uses are the documents that carry it and LEFT draft and are not cancelled: a
-- quote that was sent (sent, viewed, accepted, rejected, expired) or an order that was numbered.
-- * app.coupon_uses (021657's body): drafts no longer count. public.coupon_use_counts reads it unchanged.
-- * public.coupon_apply (021657's body): a code is used up when its sent documents reach max_uses (the draft it goes on is
--   never one of them, so the subtraction of 021657 is gone). Many drafts may carry a code with room left.
-- * The use is taken when the document leaves draft: BEFORE UPDATE triggers quotes_zzzzz_coupon_use / orders_zzzzz_coupon_use
--   (app.coupon_use_take, definer, no grants; named after the *_zzzz_coupon triggers, which may drop the mark first) take
--   the coupon's advisory lock (the one coupon_apply takes) and refuse the move while the coupon's sent documents already
--   reach max_uses (P0001 hint 'coupon:used_up'), so two drafts sent at once never pass the cap together. The person removes
--   the code from the draft (coupon_remove) and sends it without it. Nothing else of the coupon is judged at send here.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- the documents that carry the coupon, left draft and are not cancelled
create or replace function app.coupon_uses(p_org uuid, p_coupon uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select ((select count(*) from public.quotes q
            where q.organization_id = p_org and q.coupon_id = p_coupon and q.status not in ('draft', 'cancelled'))
        + (select count(*) from public.orders o
            where o.organization_id = p_org and o.coupon_id = p_coupon and o.status not in ('draft', 'cancelled')))::integer
$$;
revoke all on function app.coupon_uses(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.coupon_apply(p_org uuid, p_kind text, p_document uuid, p_code text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc record;
  v_coupon public.coupons%rowtype;
  v_zone text;
  v_today date;
  v_found boolean;
begin
  select * into v_doc from app.coupon_document(p_org, p_kind, p_document);
  if not app.org_has_feature(p_org, 'coupons') then
    raise exception 'coupons are not in this plan' using errcode = 'P0001', hint = 'feature:coupons';
  end if;
  if not app.org_has_feature(p_org, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;
  select c.* into v_coupon from public.coupons c
   where c.organization_id = p_org and c.code = upper(btrim(coalesce(p_code, '')));
  v_found := found;
  if v_found then
    perform pg_advisory_xact_lock(hashtextextended('coupon_uses:' || v_coupon.id::text, 0));
    select o.timezone into v_zone from public.organizations o where o.id = p_org;
    v_today := (now() at time zone app.intake_zone(v_zone))::date;
  end if;
  -- owner (917) ב: only sent documents use the coupon; the draft it goes on is never one of them
  if not v_found
     or not v_coupon.is_active
     or (v_coupon.valid_from is not null and v_coupon.valid_from > v_today)
     or (v_coupon.valid_to is not null and v_coupon.valid_to < v_today)
     or (v_coupon.max_uses is not null and app.coupon_uses(p_org, v_coupon.id) >= v_coupon.max_uses) then
    raise exception 'the code cannot be used' using errcode = 'P0001', hint = 'coupon:invalid';
  end if;
  perform set_config('app.coupon_apply', p_document::text, true);
  if p_kind = 'quote' then
    update public.quotes q set discount_bp = v_coupon.discount_bp, discount_agorot = v_coupon.discount_agorot, coupon_id = v_coupon.id
     where q.organization_id = p_org and q.id = p_document;
  else
    update public.orders o set discount_bp = v_coupon.discount_bp, discount_agorot = v_coupon.discount_agorot, coupon_id = v_coupon.id
     where o.organization_id = p_org and o.id = p_document;
  end if;
  perform set_config('app.coupon_apply', '', true);
  return jsonb_build_object('coupon_id', v_coupon.id, 'name', v_coupon.name, 'discount_bp', v_coupon.discount_bp,
                            'discount_agorot', v_coupon.discount_agorot);
end;
$$;
revoke all on function public.coupon_apply(uuid, text, uuid, text) from public, anon;
grant execute on function public.coupon_apply(uuid, text, uuid, text) to authenticated;

-- the use is taken when the document leaves draft (sent quote, numbered order), under the coupon's lock
create or replace function app.coupon_use_take() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  if new.coupon_id is null or old.status <> 'draft' or new.status in ('draft', 'cancelled') then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coupon_uses:' || new.coupon_id::text, 0));
  select c.max_uses into v_max from public.coupons c where c.organization_id = new.organization_id and c.id = new.coupon_id;
  if v_max is not null and app.coupon_uses(new.organization_id, new.coupon_id) >= v_max then
    raise exception 'the coupon is used up' using errcode = 'P0001', hint = 'coupon:used_up';
  end if;
  return new;
end;
$$;
revoke all on function app.coupon_use_take() from public, anon, authenticated, service_role;

create or replace trigger quotes_zzzzz_coupon_use before update of status on public.quotes
  for each row execute function app.coupon_use_take();
create or replace trigger orders_zzzzz_coupon_use before update of status on public.orders
  for each row execute function app.coupon_use_take();
