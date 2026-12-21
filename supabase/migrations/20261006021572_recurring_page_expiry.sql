-- =============================================================================
-- RVW-216 (weekly review 2026-12-21): the provider's hosted card page is offered only while a card saved on it is kept
-- =============================================================================
-- public.recurring_charge_webhook (021527) keeps a card from a setup only while it was made in the last 14 days; a card saved
-- on an older page is answered `ignored` and dropped. app.recurring_charge_page_link_of (021528) still answered the newest
-- page_ready setup's address with no age limit, so a payment recorder could send the customer a page whose card would be
-- dropped quietly.
-- * app.recurring_charge_page_link_of: 021528's body plus the same 14-day window as the webhook
--   (app.recurring_charge_page_days()).
-- * app.recurring_charge_setups_expire(p_limit) (definer, no grants): a setup still pending or page_ready 14 days after it was
--   made becomes failed with error_code `expired`, its address emptied (finished_at kept when set); the billing's method moves
--   from pending/ready to failed when no fresh setup is left (the screen then offers a new page). Rows skip locked, oldest
--   first. Called by app.run_recurring_charge_upkeep (021528's body plus that call; pg_cron crm-recurring-charge-upkeep, no
--   new job).
-- No statement starts with drop; nothing is deleted; safe to run twice.

-- the webhook's window for a setup (021527: created_at > now() - interval '14 days'); keep the two equal
create or replace function app.recurring_charge_page_days() returns integer
language sql immutable
set search_path = ''
as $$ select 14 $$;
revoke all on function app.recurring_charge_page_days() from public, anon, authenticated, service_role;

create or replace function app.recurring_charge_page_link_of(p_org uuid, p_billing uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.can_record_payments(p_org) then
    return null;
  end if;
  return (select s.hosted_url from app.recurring_charge_setups s
           where s.organization_id = p_org and s.billing_id = p_billing and s.status = 'page_ready' and s.hosted_url is not null
             -- RVW-216: only a page whose card the webhook would still keep
             and s.created_at > now() - make_interval(days => app.recurring_charge_page_days())
             and exists (select 1 from public.recurring_charge_methods m
                          where m.organization_id = p_org and m.billing_id = p_billing and m.page_status = 'ready')
           order by s.finished_at desc nulls last, s.created_at desc
           limit 1);
end;
$$;
revoke all on function app.recurring_charge_page_link_of(uuid, uuid) from public, anon, service_role;
grant execute on function app.recurring_charge_page_link_of(uuid, uuid) to authenticated;

create or replace function app.recurring_charge_setups_expire(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ended uuid[];
begin
  with old as (
    select s.id from app.recurring_charge_setups s
     where s.status in ('pending', 'page_ready')
       and s.created_at <= now() - make_interval(days => app.recurring_charge_page_days())
     order by s.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of s skip locked
  ), ended as (
    update app.recurring_charge_setups s
       set status = 'failed', error_code = 'expired', hosted_url = null, finished_at = coalesce(s.finished_at, now())
      from old where s.id = old.id
    returning s.id
  )
  select coalesce(array_agg(e.id), '{}') into v_ended from ended e;
  -- the billing's page state, when no fresh setup is left
  update public.recurring_charge_methods m set page_status = 'failed', page_at = now()
   where m.page_status in ('pending', 'ready')
     and (m.organization_id, m.billing_id) in (select s.organization_id, s.billing_id from app.recurring_charge_setups s
                                                where s.id = any (v_ended))
     and not exists (select 1 from app.recurring_charge_setups s
                      where s.organization_id = m.organization_id and s.billing_id = m.billing_id
                        and s.status in ('pending', 'page_ready')
                        and s.created_at > now() - make_interval(days => app.recurring_charge_page_days()));
  return cardinality(v_ended);
end;
$$;
revoke all on function app.recurring_charge_setups_expire(integer) from public, anon, authenticated, service_role;

create or replace function app.run_recurring_charge_upkeep() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('recurring_charge_upkeep', 0)) then
    return 0;
  end if;
  v_count := app.recurring_charges_mark_stale();
  v_count := v_count + app.send_recurring_billing_notices();
  -- RVW-216: pages whose card the webhook would no longer keep
  v_count := v_count + app.recurring_charge_setups_expire();
  return v_count;
end;
$$;
revoke all on function app.run_recurring_charge_upkeep() from public, anon, authenticated, service_role;
