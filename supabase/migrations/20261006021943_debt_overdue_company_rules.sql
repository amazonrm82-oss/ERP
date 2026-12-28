-- =============================================================================
-- GAP-12 follow-up: the "debt overdue" automation trigger on company rules
-- =============================================================================
-- AUT-04's scheduled debt_overdue ran only on deal and contact rules, so a company's own opening balance (GAP-12, a debt on
-- the company alone) and a company's documents had no rule. A company rule now runs once per overdue debt document of the
-- company: the document's own company, else its contact's company, else its deal's company (BAL-03's one-customer rule of
-- report_debt_aging; a live company only, and through a contact or deal only while it is not in the bin, as COL-04).
-- Everything else is 021356's body unchanged: the same documents (active tax invoices, proformas and positive opening balances, never a history-import document), the same due date and days, the
-- same balance check (app.document_balance), run key and scan cursor; AUT-06's facts and still-holds read only the run key's
-- document, so they hold for a company rule unchanged. The builder offers "חוב של חברה עבר את מועדו" (definitions.ts).
-- Safe to run twice.

CREATE OR REPLACE FUNCTION app.scheduled_debt_overdue(p_auto public.automations, p_budget integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_days integer := 0;
  v_zone text;
  v_local timestamp;
  v_today date;
  v_after uuid;
  v_row record;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_count integer := 0;
  v_key text;
begin
  if p_auto.entity_type not in ('deal', 'contact', 'company') or p_budget <= 0 then
    return 0;
  end if;
  if jsonb_typeof(p_auto.trigger_config -> 'days_overdue') = 'number'
     and (p_auto.trigger_config ->> 'days_overdue') ~ '^[0-9]{1,3}$'
     and (p_auto.trigger_config ->> 'days_overdue')::integer <= 365 then
    v_days := (p_auto.trigger_config ->> 'days_overdue')::integer;
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_auto.organization_id;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_local := now() at time zone v_zone;
  if extract(hour from v_local) < app.date_trigger_hour() then
    return 0;
  end if;
  v_today := v_local::date;
  select c.after_id into v_after from app.scan_cursor_get(p_auto) c;
  <<pages>>
  loop
    v_page := 0;
    for v_row in
      select d.id, d.due_date, x.record_id
        from public.accounting_documents d
        -- GAP-12 follow-up: a company rule takes the document's one company (BAL-03's rule: its own company, else its
        -- contact's, else its deal's; a live company only, reached through a contact or deal only while that contact or
        -- deal is not in the bin, as COL-04), so a company's documents and its contacts' and deals' are reached once each
        cross join lateral (
          select case p_auto.entity_type
                   when 'deal' then d.deal_id
                   when 'contact' then d.contact_id
                   else (select co.id from public.companies co
                          where co.organization_id = d.organization_id and co.deleted_at is null
                            and co.id = coalesce(d.company_id,
                                                 (select c.company_id from public.contacts c
                                                   where c.organization_id = d.organization_id and c.id = d.contact_id
                                                     and c.deleted_at is null),
                                                 (select dl.company_id from public.deals dl
                                                   where dl.organization_id = d.organization_id and dl.id = d.deal_id
                                                     and dl.deleted_at is null)))
                 end as record_id
        ) x
       where d.organization_id = p_auto.organization_id and d.status = 'active'
         -- DOC-12, owner (472) ג: a document of the history import is never "overdue" here, whatever its due date
         and d.imported_at is null
         -- GAP-12: a positive opening balance is a debt like a tax invoice (a negative one has no balance and no due date)
         and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
         and d.due_date is not null and d.due_date + v_days < v_today
         and x.record_id is not null
         and d.id > v_after
         and not exists (select 1 from public.automation_runs r
                          where r.automation_id = p_auto.id and r.run_key = 'debt:' || d.id || ':' || d.due_date || ':' || v_days)
       order by d.id
       limit v_page_size
    loop
      v_page := v_page + 1;
      v_after := v_row.id;
      if app.document_balance(p_auto.organization_id, v_row.id) > 0 then
        v_key := 'debt:' || v_row.id || ':' || v_row.due_date || ':' || v_days;
        if app.execute_automation(p_auto, v_row.record_id, v_key) is not null then
          v_count := v_count + 1;
        end if;
        if v_count >= p_budget then
          perform app.scan_cursor_set(p_auto, '-infinity', v_after);
          exit pages;
        end if;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next pass starts again from the first document
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, '-infinity', v_after);
      exit;
    end if;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.scheduled_debt_overdue(public.automations, integer) from public, anon, authenticated, service_role;
