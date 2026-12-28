-- =============================================================================
-- PRJ-05, owner's answers of 28 December 2026: (1009) ב hours billed into an order are released when that order is
-- cancelled; (1010) ב one billing line per employee (the person who logged the hours)
-- =============================================================================
-- (1009) ב: AFTER UPDATE OF status trigger orders_release_billed_hours (app.orders_release_billed_hours, definer, no grants):
--   when an order moves into 'cancelled' (from any other status, by any writer), every time entry its lines billed loses the
--   mark (time_entries.billed_order_line_id set null), so the hours can be billed again. The release is the server's: the
--   update runs inside the trigger (trigger depth > 1), so app.time_entries_guard's FK-release branch (021901) passes it
--   unchanged (only the mark cleared), and time_entries_audit records it as an update of the entry by the person who
--   cancelled, as the mark itself was. The cancelled order's lines are untouched (a numbered order stays frozen; its line
--   keeps the quantity it billed); a cancelled order never returns to another status (ORD-01), so nothing re-marks.
--   Lead's choice: the order's own rows only (its lines through order_lines.order_id); an addendum order is its own order.
-- (1010) ב: public.project_bill_hours (021901's signature and checks unchanged) makes ONE line per person who logged the
--   given hours, ordered by the person's name then id: "שעות עבודה: <project> · <name>" (the profile's name as the caller
--   reads it, else "עובד/ת"; 300 characters), quantity = that person's minutes / 60 rounded to three decimals (the line's
--   own limit; each person rounded on their own), at the hourly price the caller gives (the existing design's one rate:
--   the price typed, starting from the project's hourly rate; no per-person rate exists), price_source 'manual'. Each line
--   is marked through app.project_hours_mark (021901, unchanged: it judges each line and its entries again by itself). It
--   answers order_id, line_id (the first line, as before), line_ids, lines, entries and minutes.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (1009) ב: a cancelled order releases the hours its lines billed
-- ----------------------------------------------------------------------------
create or replace function app.orders_release_billed_hours() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.time_entries e
       set billed_order_line_id = null
     where e.organization_id = new.organization_id
       and e.billed_order_line_id in (select l.id from public.order_lines l
                                       where l.organization_id = new.organization_id and l.order_id = new.id);
  end if;
  return null;
end;
$$;
revoke all on function app.orders_release_billed_hours() from public, anon, authenticated, service_role;
create or replace trigger orders_release_billed_hours after update of status on public.orders
  for each row when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function app.orders_release_billed_hours();

-- ----------------------------------------------------------------------------
-- (1010) ב: one line per employee (021901's body; only the line part changed)
-- ----------------------------------------------------------------------------
create or replace function public.project_bill_hours(p_org uuid, p_project uuid, p_entries uuid[], p_unit_price_agorot bigint,
                                                    p_order uuid default null)
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_project record;
  v_wanted integer;
  v_count integer;
  v_minutes bigint;
  v_order uuid := p_order;
  v_order_row record;
  v_position integer;
  v_line uuid;
  v_lines uuid[] := '{}'::uuid[];
  v_person record;
  v_hours numeric;
begin
  if p_entries is null or cardinality(p_entries) = 0 or cardinality(p_entries) > 500 then
    raise exception 'pick the hours to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  if p_unit_price_agorot is null or p_unit_price_agorot < 0 or p_unit_price_agorot > 100000000 then
    raise exception 'the hourly price is not valid' using errcode = 'P0001', hint = 'project_bill:price';
  end if;
  -- the project the caller reads (RLS, the restrictive policies included)
  select p.id, p.name, p.deal_id, p.contact_id, p.company_id into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'time_tracking'), false) then
    raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
  end if;
  -- the entries the caller reads, of this project, finished, billable and not billed
  select count(distinct x) into v_wanted from unnest(p_entries) x;
  select count(*), coalesce(sum(e.minutes), 0)
    into v_count, v_minutes
    from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries) and e.project_id = p_project
     and e.billable and e.minutes is not null and e.running_since is null and e.billed_order_line_id is null;
  if v_count <> v_wanted or v_minutes <= 0 then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;

  if v_order is null then
    if v_project.deal_id is null and v_project.contact_id is null and v_project.company_id is null then
      raise exception 'the project has no customer' using errcode = 'P0001', hint = 'project_bill:no_customer';
    end if;
    -- a new draft on the project's deal, else its contact, else its company (the order's own rules fill the rest)
    if v_project.deal_id is not null then
      insert into public.orders (organization_id, deal_id) values (p_org, v_project.deal_id) returning id into v_order;
    elsif v_project.contact_id is not null then
      insert into public.orders (organization_id, contact_id) values (p_org, v_project.contact_id) returning id into v_order;
    else
      insert into public.orders (organization_id, company_id) values (p_org, v_project.company_id) returning id into v_order;
    end if;
  else
    select o.id, o.status, o.deal_id, o.contact_id, o.company_id into v_order_row
      from public.orders o where o.organization_id = p_org and o.id = v_order;
    if not found or v_order_row.status <> 'draft'
       or not (case when v_project.deal_id is not null then v_order_row.deal_id = v_project.deal_id
                    when v_project.contact_id is not null then v_order_row.contact_id = v_project.contact_id
                    when v_project.company_id is not null then v_order_row.company_id = v_project.company_id
                    else false end) then
      raise exception 'pick a draft order of the project''s customer' using errcode = 'P0001', hint = 'project_bill:order';
    end if;
  end if;

  select coalesce(max(l.position), -1) + 1 into v_position
    from public.order_lines l where l.organization_id = p_org and l.order_id = v_order;

  -- owner (1010) ב: one line per person who logged the hours
  for v_person in
    select g.user_id, g.minutes, g.ids, g.date_from, g.date_to,
           coalesce(nullif(btrim(pr.full_name), ''), 'עובד/ת') as person_name
      from (select e.user_id, sum(e.minutes)::bigint as minutes, array_agg(e.id order by e.id) as ids,
                   min(e.entry_date) as date_from, max(e.entry_date) as date_to
              from public.time_entries e
             where e.organization_id = p_org and e.id = any(p_entries) and e.project_id = p_project
             group by e.user_id) g
      left join public.profiles pr on pr.id = g.user_id
     order by coalesce(nullif(btrim(pr.full_name), ''), 'עובד/ת'), g.user_id
  loop
    v_hours := round(v_person.minutes::numeric / 60, 3);
    if v_hours <= 0 then
      raise exception 'too few minutes to bill' using errcode = 'P0001', hint = 'project_bill:entries';
    end if;
    insert into public.order_lines (organization_id, order_id, position, name, description, quantity, unit_price_agorot,
                                    vat_exempt, billing, price_source)
    values (p_org, v_order, least(v_position, 100000),
            left('שעות עבודה: ' || v_project.name || ' · ' || v_person.person_name, 300),
            case when v_person.date_from = v_person.date_to then 'שעות מ-' || to_char(v_person.date_from, 'DD/MM/YYYY')
                 else 'שעות מ-' || to_char(v_person.date_from, 'DD/MM/YYYY') || ' עד ' || to_char(v_person.date_to, 'DD/MM/YYYY') end,
            v_hours, p_unit_price_agorot, false, 'one_time', 'manual')
    returning id into v_line;
    perform app.project_hours_mark(p_org, v_line, v_person.ids);
    v_lines := v_lines || v_line;
    v_position := v_position + 1;
  end loop;

  return jsonb_build_object('order_id', v_order, 'line_id', v_lines[1], 'line_ids', to_jsonb(v_lines),
                            'lines', cardinality(v_lines), 'entries', v_count, 'minutes', v_minutes);
end;
$$;
revoke all on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) from public, anon;
grant execute on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) to authenticated;

notify pgrst, 'reload schema';
