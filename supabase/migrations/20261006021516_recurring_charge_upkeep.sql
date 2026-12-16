-- =============================================================================
-- SUB-08 / SUB-09, part 3 of 3: the hourly upkeep of recurring billings' automatic charges and notices
-- =============================================================================
-- pg_cron `crm-recurring-charge-upkeep` (at :53 every hour but 00 and 02 UTC, the minutes with room in test 438) runs app.run_recurring_charge_upkeep():
-- * A charge whose job died or was refused before it recorded anything: refused on the first try = cancelled (nothing
--   reached the provider; the rep gets a task to collect by hand), else unrecorded (it may have reached the provider; told to
--   the owners and admins, closed by hand). As BIL-04's app.billing_mark_stale.
-- * SUB-09 (lead's choice, owner question pending): from 08:00 in the business's zone, for active billings of writable
--   businesses with `recurring_billing`, ONE `system` notice to the active owners and admins and ONE task for the billing's
--   rep, once per billing, kind and date (app.recurring_billing_notices):
--     commitment_end  - org_document_settings.recurring_notice_days (default 30; 0 = off) before the commitment's last day;
--     yearly_renewal  - the same days before the next cycle of a yearly billing that has had a cycle already;
--     card_expiry     - 30 days before the end of the saved card's expiry month, for a billing charged automatically (with
--                       `recurring_auto_charge`).
--   Notices hold dates and amounts only, never a customer's name; the rep's task names the billing.
--   At most 500 notices a run.
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

create or replace function app.recurring_charges_mark_stale(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_c public.recurring_charges;
  v_count integer := 0;
begin
  for v_row in
    select r.id, (j.status = 'dead' or j.attempts > 1) as alarm
      from public.recurring_charges r
      join app.jobs j on j.id = r.job_id
     where r.status = 'pending' and j.status in ('dead', 'refused')
     order by r.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of r skip locked
  loop
    select * into v_c from public.recurring_charges r where r.id = v_row.id;
    perform app.recurring_charge_end(v_c, case when v_row.alarm then 'unrecorded' else 'cancelled' end,
                                     case when v_row.alarm then 'job_dead' else 'job_refused' end);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.recurring_charges_mark_stale(integer) from public, anon, authenticated, service_role;

-- one notice and one rep task, once per billing, kind and date; true when sent now
create or replace function app.recurring_billing_notice_once(p_org uuid, p_billing uuid, p_kind text, p_on date, p_title text,
                                                            p_body text, p_task_title text, p_task text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_new boolean;
begin
  insert into app.recurring_billing_notices (billing_id, organization_id, kind, on_date)
  values (p_billing, p_org, p_kind, p_on)
  on conflict (billing_id, kind, on_date) do nothing
  returning true into v_new;
  if v_new is null then
    return false;
  end if;
  perform app.recurring_charge_notice(p_org, p_title, p_body);
  perform app.recurring_charge_task(p_org, p_billing, p_task_title, p_task);
  return true;
end;
$$;
revoke all on function app.recurring_billing_notice_once(uuid, uuid, text, date, text, text, text, text) from public, anon, authenticated, service_role;

create or replace function app.send_recurring_billing_notices(p_orgs uuid[] default null, p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_sent integer := 0;
  v_end date;
  v_card date;
begin
  for v_row in
    select b.organization_id, b.id, b.name, b.cycle, b.start_date, b.end_date, b.commitment_months, b.next_cycle_on,
           t0.today, coalesce(s.recurring_notice_days, 30) as days,
           m.enabled, m.card_exp_month, m.card_exp_year,
           exists (select 1 from public.recurring_billing_cycles c
                    where c.organization_id = b.organization_id and c.billing_id = b.id) as has_cycle
      from public.recurring_billings b
      join public.organizations o on o.id = b.organization_id
      cross join lateral (select app.intake_zone(o.timezone) as zone, (now() at time zone app.intake_zone(o.timezone))::date as today) t0
      left join public.org_document_settings s on s.organization_id = b.organization_id
      left join public.recurring_charge_methods m on m.organization_id = b.organization_id and m.billing_id = b.id
     where (p_orgs is null or b.organization_id = any (p_orgs))
       and b.status = 'active'
       and (now() at time zone t0.zone)::time >= time '08:00'
       and app.org_writable(b.organization_id)
       and app.org_has_feature(b.organization_id, 'recurring_billing')
     order by b.organization_id, b.id
  loop
    exit when v_sent >= greatest(coalesce(p_limit, 500), 1);
    -- the commitment's last day
    if v_row.days > 0 and v_row.commitment_months > 0 then
      v_end := (v_row.start_date + make_interval(months => v_row.commitment_months))::date - 1;
      if v_row.today between v_end - v_row.days and v_end
         and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'commitment_end', v_end,
               'התחייבות של חיוב חוזר מסתיימת',
               'תקופת ההתחייבות של חיוב חוזר מסתיימת ב-' || to_char(v_end, 'DD/MM/YYYY') || '. לנציג נוצרה משימה לדבר עם הלקוח.',
               'סוף התחייבות: ' || v_row.name,
               'תקופת ההתחייבות מסתיימת ב-' || to_char(v_end, 'DD/MM/YYYY') || '. לדבר עם הלקוח על המשך החיוב.') then
        v_sent := v_sent + 1;
      end if;
    end if;
    -- a yearly renewal (a billing that already had a cycle)
    if v_row.days > 0 and v_row.cycle = 'yearly' and v_row.has_cycle and v_row.next_cycle_on is not null
       and (v_row.end_date is null or v_row.next_cycle_on <= v_row.end_date)
       and v_row.today between v_row.next_cycle_on - v_row.days and v_row.next_cycle_on - 1
       and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'yearly_renewal', v_row.next_cycle_on,
             'חידוש שנתי של חיוב חוזר',
             'חיוב חוזר שנתי מתחדש ב-' || to_char(v_row.next_cycle_on, 'DD/MM/YYYY') || '. לנציג נוצרה משימה לעדכן את הלקוח.',
             'חידוש שנתי: ' || v_row.name,
             'החיוב השנתי מתחדש ב-' || to_char(v_row.next_cycle_on, 'DD/MM/YYYY') || '. לעדכן את הלקוח לפני החידוש.') then
      v_sent := v_sent + 1;
    end if;
    -- the saved card's expiry (a billing charged automatically)
    if coalesce(v_row.enabled, false) and v_row.card_exp_year is not null
       and app.org_has_feature(v_row.organization_id, 'recurring_auto_charge') then
      v_card := app.recurring_card_last_day(v_row.card_exp_year, v_row.card_exp_month);
      if v_row.today between v_card - 30 and v_card
         and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'card_expiry', v_card,
               'כרטיס אשראי של חיוב חוזר עומד לפוג',
               'הכרטיס השמור של חיוב חוזר בחיוב אוטומטי בתוקף עד ' || lpad(v_row.card_exp_month::text, 2, '0') || '/'
               || v_row.card_exp_year::text || '. לנציג נוצרה משימה לבקש מהלקוח לעדכן אותו.',
               'כרטיס עומד לפוג: ' || v_row.name,
               'הכרטיס השמור לחיוב האוטומטי בתוקף עד ' || lpad(v_row.card_exp_month::text, 2, '0') || '/' || v_row.card_exp_year::text
               || '. לשלוח ללקוח דף תשלום לעדכון הכרטיס מדף החיוב החוזר ("שליחת דף תשלום ללקוח").') then
        v_sent := v_sent + 1;
      end if;
    end if;
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_recurring_billing_notices(uuid[], integer) from public, anon, authenticated, service_role;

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
  return v_count;
end;
$$;
revoke all on function app.run_recurring_charge_upkeep() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-recurring-charge-upkeep', '53 1,3-23 * * *', 'select app.run_recurring_charge_upkeep();');
  end if;
end;
$$;
