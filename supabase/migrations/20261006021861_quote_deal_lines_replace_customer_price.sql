-- =============================================================================
-- Review of (914), item 4: the deal's lines from an accepted quote keep the special price a line names
-- =============================================================================
-- app.quote_deal_lines_replace (020480's body, pasted by hand then because it holds the delete of the deal's old lines) plus
-- customer_price_id in the copy. In its own file because the connector stops on a delete: the owner pastes it in the SQL
-- Editor (CLAUDE.md, Migrations). Nothing else changes; safe to run twice.
-- app.quote_deal_lines_replace: 020480's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION app.quote_deal_lines_replace(p_quote quotes, p_deal uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_count integer;
begin
  delete from public.deal_lines l where l.organization_id = p_quote.organization_id and l.deal_id = p_deal;

  insert into public.deal_lines (organization_id, deal_id, position, product_id, description, quantity, unit_price_agorot,
                                 discount_bp, discount_agorot, price_includes_vat, vat_exempt, billing, price_source,
                                 price_list_id, currency, customer_price_id)
  select ql.organization_id, p_deal, row_number() over (order by ql.position, ql.id), ql.product_id,
         left(btrim(ql.name) || coalesce(' – ' || nullif(btrim(ql.description), ''), ''), 1000),
         ql.quantity, ql.unit_price_agorot, ql.discount_bp, ql.discount_agorot, p_quote.prices_include_vat, ql.vat_exempt,
         ql.billing,
         -- a list deleted since keeps the price, as typed
         case when ql.price_source = 'price_list' and ql.price_list_id is null then 'manual' else ql.price_source end,
         ql.price_list_id, ql.currency, ql.customer_price_id
    from public.quote_lines ql
   where ql.organization_id = p_quote.organization_id and ql.quote_id = p_quote.id
     and ql.kind = 'item' and (not ql.is_optional or ql.optional_selected)
   order by ql.position, ql.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;
