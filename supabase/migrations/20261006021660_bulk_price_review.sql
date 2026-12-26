-- =============================================================================
-- PL-05 review follow-ups (lane w5-a): rounding never goes against the change, and the preview's fingerprint holds the new prices
-- =============================================================================
-- app.price_bulk_new (021656): with whole-shekel rounding a raise could round down below the old price (120 agorot +1% ->
-- 100) and a cut could round up above it (160 -1% -> 200) or down to 0 (40 -10% -> 0). Now the shekel result is kept only
-- when it moves the price in the change's direction (or keeps it) and is not 0 for a price above 0; else the agora result
-- is used (a cut is at most 50%, so the agora result of a price above 0 is never 0). Mirrored by bulkPrice() in
-- src/features/price-lists/bulk.ts; both run tests/unit/fixtures/bulk-prices.json.
-- public.price_bulk_preview / price_bulk_apply (021656's bodies): the fingerprint is md5 of id:old:new (was id:old), so an
-- apply with another percent or rounding than the preview fails price_bulk:changed.
-- No statement starts with drop; nothing is deleted; safe to run twice.

create or replace function app.price_bulk_new(p_old bigint, p_percent_bp integer, p_rounding text) returns bigint
language sql immutable
set search_path = ''
as $$
  select case
           when p_old is null or p_old < 0 or p_percent_bp is null or p_rounding not in ('agora', 'shekel') then null
           when p_rounding = 'agora' then x.agora
           when (p_percent_bp > 0 and x.shekel < p_old) or (p_percent_bp < 0 and x.shekel > p_old) or (x.shekel = 0 and p_old > 0)
             then x.agora
           else x.shekel
         end
    from (select a.agora, (floor((a.agora * 2 + 100) / 200) * 100)::bigint as shekel
            from (select floor((p_old::numeric * (10000 + p_percent_bp) * 2 + 10000) / 20000)::bigint as agora) a) x
$$;
revoke all on function app.price_bulk_new(bigint, integer, text) from public, anon;
grant execute on function app.price_bulk_new(bigint, integer, text) to authenticated;

create or replace function public.price_bulk_preview(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_fingerprint text;
  v_rows jsonb;
  v_too_high boolean;
  v_skipped integer := 0;
begin
  perform app.price_bulk_check(p_org, p_target, p_target_id, p_percent_bp, p_rounding);
  select count(*), md5(coalesce(string_agg(r.id::text || ':' || r.old_agorot::text || ':' || r.new_agorot::text, ',' order by r.id), '')),
         coalesce(bool_or(r.new_agorot > 1000000000000), false)
    into v_count, v_fingerprint, v_too_high
    from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'product_id', r.product_id, 'min_quantity', r.min_quantity,
                                               'old_agorot', r.old_agorot, 'new_agorot', r.new_agorot)
                            order by r.name, r.min_quantity nulls first, r.id), '[]'::jsonb)
    into v_rows
    from (select * from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
           order by r.name, r.min_quantity nulls first, r.id limit 200) r;
  if p_target = 'price_list' then
    select count(*) into v_skipped from public.price_list_lines l
     where l.organization_id = p_org and l.price_list_id = p_target_id and l.discount_bp is not null;
  end if;
  return jsonb_build_object('count', v_count, 'more', v_count > 200, 'fingerprint', v_fingerprint, 'too_high', v_too_high,
                            'too_many', v_count > 2000, 'skipped_discount', v_skipped, 'rows', v_rows);
end;
$$;
revoke all on function public.price_bulk_preview(uuid, text, uuid, integer, text) from public, anon;
grant execute on function public.price_bulk_preview(uuid, text, uuid, integer, text) to authenticated;

create or replace function public.price_bulk_apply(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text,
                                                   p_fingerprint text)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_fingerprint text;
  v_too_high boolean;
  v_updated integer;
begin
  perform app.price_bulk_check(p_org, p_target, p_target_id, p_percent_bp, p_rounding);
  -- one bulk update at a time per business and target; a row a person changed meanwhile is not updated, and then the
  -- row count tells (price_bulk:forbidden), so the call fails whole
  perform pg_advisory_xact_lock(hashtextextended('price_bulk:' || p_org::text || ':' || p_target_id::text, 0));
  select count(*), md5(coalesce(string_agg(r.id::text || ':' || r.old_agorot::text || ':' || r.new_agorot::text, ',' order by r.id), '')),
         coalesce(bool_or(r.new_agorot > 1000000000000), false)
    into v_count, v_fingerprint, v_too_high
    from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r;
  if p_fingerprint is null or v_fingerprint is distinct from p_fingerprint then
    raise exception 'the prices changed since the preview' using errcode = 'P0001', hint = 'price_bulk:changed';
  end if;
  if v_count = 0 then
    return jsonb_build_object('updated', 0);
  end if;
  if v_count > 2000 then
    raise exception 'too many prices in one update' using errcode = 'P0001', hint = 'price_bulk:too_many';
  end if;
  if v_too_high then
    raise exception 'a new price is too high' using errcode = 'P0001', hint = 'price_bulk:too_high';
  end if;
  if p_target = 'category' then
    update public.products p set price_agorot = r.new_agorot
      from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
     where p.organization_id = p_org and p.id = r.id and p.price_agorot = r.old_agorot;
  else
    update public.price_list_lines l set price_agorot = r.new_agorot
      from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
     where l.organization_id = p_org and l.id = r.id and l.price_agorot = r.old_agorot;
  end if;
  get diagnostics v_updated = row_count;
  if v_updated <> v_count then
    raise exception 'some prices could not be updated' using errcode = 'P0001', hint = 'price_bulk:forbidden';
  end if;
  return jsonb_build_object('updated', v_updated);
end;
$$;
revoke all on function public.price_bulk_apply(uuid, text, uuid, integer, text, text) from public, anon;
grant execute on function public.price_bulk_apply(uuid, text, uuid, integer, text, text) to authenticated;
