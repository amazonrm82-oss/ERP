-- =============================================================================
-- CMS review fix (delta review of 021743): the store judges the very cost lines the wrapper read
-- =============================================================================
-- public.commission_statement_approve (INVOKER) works out the cost lines and reads their costs under the approver's RLS,
-- then hands both to app.commission_statement_store (definer). The store used to work the line set out again in a later
-- statement, so a deal line added in between would have been approved as uncosted. The store now takes the wrapper's line
-- set (p_lines) and, under its per-person lock, refuses when its own set differs (hint commission:changed, SQLSTATE 40001,
-- try again). The 5-argument store (p_needs_costs boolean) is retired as app.commission_statement_store_021744_retired.
-- The definers trust p_lines and p_costs only because schema app is not exposed through the API: their one caller is the
-- invoker wrapper, which read them with the caller's own rights.
-- Redefined here (source): app.commission_statement_store, public.commission_statement_approve (both 021743).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

do $$
begin
  if to_regprocedure('app.commission_statement_store(uuid, uuid, date, boolean, jsonb)') is not null then
    if to_regprocedure('app.commission_statement_store_021744_retired(uuid, uuid, date, boolean, jsonb)') is null then
      alter function app.commission_statement_store(uuid, uuid, date, boolean, jsonb) rename to commission_statement_store_021744_retired;
      revoke all on function app.commission_statement_store_021744_retired(uuid, uuid, date, boolean, jsonb)
        from public, anon, authenticated, service_role;
    else
      -- a re-run of 021743 made the old form again while the retired copy exists: leave it without a grant
      revoke all on function app.commission_statement_store(uuid, uuid, date, boolean, jsonb)
        from public, anon, authenticated, service_role;
    end if;
  end if;
end;
$$;

create or replace function app.commission_statement_store(p_org uuid, p_user uuid, p_month date, p_lines uuid[],
                                                          p_costs jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_zone text;
  v_plan jsonb;
  v_data jsonb;
  v_id uuid;
  v_lines uuid[];
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_may_approve(p_org, p_user) then
    raise exception 'not permitted to approve' using errcode = '42501', hint = 'commission:approve';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  -- the cost lines the wrapper read the costs of must be the lines the month needs now; a line added (or gone) in between
  -- would be approved uncosted
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  if (cardinality(v_lines) > 0 or cardinality(coalesce(p_lines, '{}'::uuid[])) > 0)
     and not coalesce(app.can_view_costs(p_org), false) then
    raise exception 'the month needs costs the approver may not see' using errcode = '42501', hint = 'commission:costs';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  if p_month >= date_trunc('month', (now() at time zone v_zone))::date then
    raise exception 'the month has not ended' using errcode = 'P0001', hint = 'commission:month_open';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('commission_statement:' || p_org::text || ':' || p_user::text, 0));
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  if (select coalesce(array_agg(x order by x), '{}') from unnest(v_lines) x)
     is distinct from (select coalesce(array_agg(distinct x order by x), '{}') from unnest(coalesce(p_lines, '{}'::uuid[])) x) then
    raise exception 'the month changed while it was approved' using errcode = '40001', hint = 'commission:changed';
  end if;
  if exists (select 1 from public.commission_statements s
              where s.organization_id = p_org and s.user_id = p_user and s.month = p_month) then
    return jsonb_build_object('ok', false, 'reason', 'approved');
  end if;
  v_plan := app.commission_plan_config(p_org, p_user);
  v_data := app.commission_statement_data(p_org, p_user, p_month, coalesce(p_costs, '{}'::jsonb));
  -- no current plan: approvable only to settle offsets of earlier approved months
  if v_plan is null and jsonb_array_length(v_data -> 'adjustments') = 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_plan');
  end if;
  insert into public.commission_statements
    (organization_id, user_id, month, plan_snapshot, deal_shares, items, adjustments, items_agorot, adjustments_agorot,
     total_agorot, approved_by)
  values
    (p_org, p_user, p_month, coalesce(v_plan, '{}'::jsonb),
     case when v_plan is null then '{}'::jsonb else app.commission_month_shares(p_org, p_user, p_month, v_plan ->> 'basis') end,
     v_data -> 'items', v_data -> 'adjustments', (v_data ->> 'items_agorot')::bigint,
     (v_data ->> 'adjustments_agorot')::bigint, (v_data ->> 'total_agorot')::bigint, auth.uid())
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'commission_approve', 'commission_statements', v_id,
          jsonb_build_object('user_id', p_user, 'month', p_month, 'total_agorot', (v_data ->> 'total_agorot')::bigint));
  return jsonb_build_object('ok', true, 'id', v_id, 'total_agorot', (v_data ->> 'total_agorot')::bigint);
end;
$$;
revoke all on function app.commission_statement_store(uuid, uuid, date, uuid[], jsonb) from public, anon;
grant execute on function app.commission_statement_store(uuid, uuid, date, uuid[], jsonb) to authenticated;

-- INVOKER: refuses a month whose cost lines the approver does not all read, then hands the costs to the store
create or replace function public.commission_statement_approve(p_org uuid, p_user uuid, p_month date) returns jsonb
language plpgsql volatile
set search_path = ''
set jit = off
as $$
declare
  v_lines uuid[];
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  if cardinality(v_lines) > 0 and coalesce(app.can_view_costs(p_org), false)
     and not app.commission_costs_complete(p_org, v_lines) then
    raise exception 'the approver does not read every deal line of the month' using errcode = '42501',
      hint = 'commission:costs_partial';
  end if;
  return app.commission_statement_store(p_org, p_user, p_month, v_lines, app.commission_costs_for(p_org, v_lines));
end;
$$;
revoke all on function public.commission_statement_approve(uuid, uuid, date) from public, anon;
grant execute on function public.commission_statement_approve(uuid, uuid, date) to authenticated;
