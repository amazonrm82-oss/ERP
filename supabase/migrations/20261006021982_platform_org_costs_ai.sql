-- =============================================================================
-- ADM-07 follow-up: the AI line of the cost per business (public.platform_org_costs)
-- =============================================================================
-- 021434 answered the AI line as "no data" (quantity null), because no AI usage was recorded then. Since AI-01/AI-02
-- (021473) and AUT-14 (021483) the credits a business used are counted per business and month in app.ai_usage_months
-- (`credits` for the persons' actions, `automation_credits` for the automations' AI steps; a reservation that expired or
-- was never sent is already given back there), and since BIL-13 (021627) credits drawn from bought packs are charges in
-- app.ai_credit_movements. The AI line is now read from it, exactly as the SMS line is:
-- * quantity = the included credits plus the bought ones:
--   - included: credits + automation_credits of the app.ai_usage_months row whose month equals the cost month's first day
--     (the counter keeps the month in the business's own zone, the costs screen in Asia/Jerusalem; for every business in
--     Israel they are the same month); no row = 0;
--   - bought (BIL-13, 021627/021631: an action paid from a bought pack, ai_usage_log.paid_from = 'bought', is not in
--     ai_usage_months): the credits of the business's 'charge' movements in app.ai_credit_movements created within the
--     month in Asia/Jerusalem time (the SMS line's window), less the 'refund' movements of those same charges (by usage_id,
--     whatever day they came, so a later give-back never makes a month negative), never below 0.
-- * cost = round(quantity x the 'ai_credit' unit price) half up, in agorot, while the price is set; no price = cost null,
--   and 'ai_credit' is named in missing_prices when the quantity is not 0 (the SMS and WhatsApp rule); the row's total
--   cost and margin include it.
-- Only app.platform_org_cost_row (021434's body, the AI lines changed) is redefined here: public.platform_org_costs
-- already reads the 'ai_credit' price and passes it in (p_ai), so its body, signature, settings, grants, logging and sort
-- order stay as in 021434. Same grants as 021434 (none). No statement starts with drop; safe to run twice.

create or replace function app.platform_org_cost_row(
  p_org uuid, p_from timestamptz, p_until timestamptz, p_first date, p_next date,
  p_sms numeric, p_whatsapp numeric, p_ai numeric, p_storage numeric)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_segments bigint;
  v_whatsapp bigint;
  v_bytes bigint;
  v_paid_net bigint;
  v_paid_total bigint;
  v_invoices integer;
  v_pending_net bigint;
  v_pending_total bigint;
  v_pending integer;
  v_sms_cost bigint;
  v_wa_cost bigint;
  v_storage_cost bigint;
  v_ai bigint;
  v_ai_cost bigint;
  v_missing text[] := array[]::text[];
  v_cost bigint;
begin
  with charges as (
    select m.job_id, -m.segments as segments
      from app.sms_balance_movements m
     where m.organization_id = p_org and m.kind = 'charge' and m.created_at >= p_from and m.created_at < p_until
  )
  select greatest(
           coalesce((select sum(c.segments) from charges c), 0)
           - coalesce((select sum(r.segments) from app.sms_balance_movements r
                        where r.organization_id = p_org and r.kind = 'refund' and r.job_id in (select c.job_id from charges c)), 0)
           + coalesce((select sum(v.message_segments) from app.sms_balance_movements v
                        where v.organization_id = p_org and v.kind = 'verification'
                          and v.created_at >= p_from and v.created_at < p_until), 0),
           0)::bigint
    into v_segments;

  select count(*)::bigint into v_whatsapp
    from public.messages msg
   where msg.organization_id = p_org and msg.channel = 'whatsapp' and msg.direction = 'outbound'
     and msg.status in ('sent', 'delivered', 'read') and coalesce(msg.provider, '') <> 'fake'
     and msg.sent_at >= p_from and msg.sent_at < p_until;

  select sn.bytes into v_bytes from app.storage_month_snapshots sn where sn.organization_id = p_org and sn.month = p_first;

  -- AI (021982): the month's included credits, the persons' and the automations' (AI-02's counter, AUT-14's
  -- automation_credits; no row = 0), plus the credits drawn from bought packs (BIL-13's charges in the SMS line's window,
  -- less the give-backs of those charges, whatever day they came), never below 0
  with ai_charges as (
    select m.usage_id, -m.amount as credits
      from app.ai_credit_movements m
     where m.organization_id = p_org and m.kind = 'charge' and m.created_at >= p_from and m.created_at < p_until
  )
  select coalesce((select sum(am.credits + am.automation_credits) from app.ai_usage_months am
                    where am.organization_id = p_org and am.month = p_first), 0)
         + greatest(
             coalesce((select sum(c.credits) from ai_charges c), 0)
             - coalesce((select sum(r.amount) from app.ai_credit_movements r
                          where r.organization_id = p_org and r.kind = 'refund'
                            and r.usage_id in (select c.usage_id from ai_charges c)), 0),
             0)
    into v_ai;

  select coalesce(sum(i.net_agorot) filter (where i.status = 'issued'), 0)::bigint,
         coalesce(sum(i.total_agorot) filter (where i.status = 'issued'), 0)::bigint,
         (count(*) filter (where i.status = 'issued'))::integer,
         coalesce(sum(i.net_agorot) filter (where i.status = 'pending'), 0)::bigint,
         coalesce(sum(i.total_agorot) filter (where i.status = 'pending'), 0)::bigint,
         (count(*) filter (where i.status = 'pending'))::integer
    into v_paid_net, v_paid_total, v_invoices, v_pending_net, v_pending_total, v_pending
    from app.billing_invoices i
   where i.organization_id = p_org and i.issued_on >= p_first and i.issued_on < p_next;

  v_sms_cost := case when p_sms is not null then round(v_segments * p_sms)::bigint end;
  v_wa_cost := case when p_whatsapp is not null then round(v_whatsapp * p_whatsapp)::bigint end;
  v_ai_cost := case when p_ai is not null then round(v_ai * p_ai)::bigint end;
  v_storage_cost := case when p_storage is not null and v_bytes is not null then round(v_bytes::numeric / 1073741824 * p_storage)::bigint end;
  if p_sms is null and v_segments <> 0 then v_missing := array_append(v_missing, 'sms_segment'); end if;
  if p_whatsapp is null and v_whatsapp <> 0 then v_missing := array_append(v_missing, 'whatsapp_message'); end if;
  if p_ai is null and v_ai <> 0 then v_missing := array_append(v_missing, 'ai_credit'); end if;
  if p_storage is null and coalesce(v_bytes, 0) <> 0 then v_missing := array_append(v_missing, 'storage_gb_month'); end if;
  v_cost := coalesce(v_sms_cost, 0) + coalesce(v_wa_cost, 0) + coalesce(v_ai_cost, 0) + coalesce(v_storage_cost, 0);

  return jsonb_build_object(
    'sms', jsonb_build_object('quantity', v_segments, 'cost_agorot', v_sms_cost),
    'whatsapp', jsonb_build_object('quantity', v_whatsapp, 'cost_agorot', v_wa_cost),
    'ai', jsonb_build_object('quantity', v_ai, 'cost_agorot', v_ai_cost),
    'storage', jsonb_build_object('quantity', v_bytes, 'cost_agorot', v_storage_cost),
    'cost_agorot', v_cost,
    'missing_prices', to_jsonb(v_missing),
    'paid_net_agorot', v_paid_net,
    'paid_total_agorot', v_paid_total,
    'invoices', v_invoices,
    'pending_net_agorot', v_pending_net,
    'pending_total_agorot', v_pending_total,
    'pending_invoices', v_pending,
    'margin_agorot', v_paid_net - v_cost);
end;
$$;
revoke all on function app.platform_org_cost_row(uuid, timestamptz, timestamptz, date, date, numeric, numeric, numeric, numeric)
  from public, anon, authenticated, service_role;

-- Review (performance): the bought-credit window above reads a business's charges by time; without this index every cost row
-- walked all of the business's movements through (organization_id, seq).
create index if not exists ai_credit_movements_org_charge_time_idx
  on app.ai_credit_movements (organization_id, created_at)
  where kind = 'charge';
