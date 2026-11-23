-- =============================================================================
-- DOC-12, owner (472) ג: documents of the history import stay out of debt until an owner or admin clears their mark
-- =============================================================================
-- Every document the history import records carries the server-only accounting_documents.imported_at (previous file). These
-- functions leave such a document out, each body the latest one read back from the built database plus only the marked lines:
-- the "debt overdue" automation trigger (app.scheduled_debt_overdue, 021076's body), the COL-04 / COL-07 reminders, their
-- tasks and customer messages (app.send_collection_reminders, 021226's), the broken-promise notice (app.send_promise_breaks,
-- 021109's: an imported document never counts as still owed for a promise) and the documents a customer promise covers
-- (app.customer_open_documents, 021109's), BAL-02's kept totals (app.debt_document_sync: balance 0 while marked, 021096's) and
-- card (public.customer_debt_summary, 021096's), BAL-03's aging (public.report_debt_aging, 021097's), COL-01's screen
-- (public.collection_documents, 021098's), MNY-01's debts group (public.report_money_waiting, 021144's) and the daily summary's
-- debt count (app.digest_counts, 021281's). The ledger and the statement still list them (marked, out of their totals:
-- the file after next).
-- public.accounting_document_imported_clear(org, document): owners and admins by role of a writable business with the
-- `documents` key clear the mark on one document (audited by the row's own audit trigger) and its kept debt totals are
-- refreshed at once.
-- Every statement is safe to run twice. No drop statement, no row removal.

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
  if p_auto.entity_type not in ('deal', 'contact') or p_budget <= 0 then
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
      select d.id, d.due_date, case when p_auto.entity_type = 'deal' then d.deal_id else d.contact_id end as record_id
        from public.accounting_documents d
       where d.organization_id = p_auto.organization_id and d.status = 'active'
         -- DOC-12, owner (472) ג: a document of the history import is never "overdue" here, whatever its due date
         and d.imported_at is null
         -- GAP-12: a positive opening balance is a debt like a tax invoice (a negative one has no balance and no due date)
         and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
         and d.due_date is not null and d.due_date + v_days < v_today
         and (case when p_auto.entity_type = 'deal' then d.deal_id else d.contact_id end) is not null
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

CREATE OR REPLACE FUNCTION app.send_collection_reminders(p_orgs uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row record;
  v_balance bigint;
  v_rep uuid;
  v_task uuid;
  v_title text;
  v_due_at timestamptz;
  v_done integer := 0;
  v_served uuid[] := '{}'::uuid[];
  -- COL-07: the customer's message of this stage
  v_customer_outcome text;
  v_customer_job uuid;
begin
  -- answers (4): first close the reminder tasks whose debt was paid
  perform app.close_paid_collection_tasks(p_orgs);
  -- COL-07: and cancel the customer messages still waiting in the queue for a debt that no longer is (paid, cancelled, held)
  begin
    perform app.cancel_settled_collection_messages(p_orgs);
  exception when others then
    raise warning 'crm-collection-reminders: settled messages not cancelled (SQLSTATE %)', sqlstate;
  end;

  for v_row in
    -- answers (review): the businesses first (writable, the three keys), then the documents that can be due at all, and only
    -- then the per-document rule (app.collection_reminder_at)
    with cand as materialized (
      select d.organization_id, d.id, d.doc_type, d.number, d.due_date, d.deal_id, d.contact_id, d.company_id, d.amount_agorot,
             o.timezone
        from app.collection_reminder_orgs(p_orgs) og(id)
        join public.organizations o on o.id = og.id
        join public.accounting_documents d on d.organization_id = og.id
       where d.status = 'active'
         -- DOC-12, owner (472) ג: a document of the history import gets no reminder, task or customer message
         and d.imported_at is null
         and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
         and d.amount_agorot > 0
         -- 021116: a document with no customer left (deal, contact and company all purged) gets no reminder
         and (d.deal_id is not null or d.contact_id is not null or d.company_id is not null)
         -- a cheap bound first (every zone's today is within a day of the server's): an offset's day is reached only while
         -- today - due is in -3..20 plus the days it was moved (answers (2): up to 30), so nothing outside it can be due
         and d.due_date between current_date - 52 and current_date + 4
         -- a proforma billed by an active tax invoice owes through the invoice
         and not (d.doc_type = 'proforma'
                  and exists (select 1 from public.accounting_documents i
                               where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
         -- a document whose deal, contact or company is in the recycle bin waits (nothing is recorded)
         and not exists (select 1 from public.deals dl where dl.organization_id = d.organization_id and dl.id = d.deal_id and dl.deleted_at is not null)
         and not exists (select 1 from public.contacts ct where ct.organization_id = d.organization_id and ct.id = d.contact_id and ct.deleted_at is not null)
         and not exists (select 1 from public.companies co where co.organization_id = d.organization_id and co.id = d.company_id and co.deleted_at is not null)
         -- a cheap first cut (public.collection_documents' candidates); the balance itself is read below
         and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                        where a.organization_id = d.organization_id and a.document_id = d.id
                          and a.released_at is null and a.removed_at is null), 0)
             + coalesce((select sum(oc.amount_agorot) from public.opening_credit_allocations oc
                          where oc.organization_id = d.organization_id and oc.document_id = d.id
                            and oc.released_at is null and oc.removed_at is null), 0)
             < d.amount_agorot
    )
    select z.* from (
      select d.organization_id, d.id, d.doc_type, d.number, d.due_date, d.deal_id, d.contact_id, d.company_id,
             c.today, c.zone, c.offset_days, c.reminder_day, s.last_attempt_at, tn.served_at,
             -- a document that failed before goes after the fresh ones, so failing rows never starve the rest
             row_number() over (partition by d.organization_id order by s.last_attempt_at nulls first, d.due_date, d.id) as n
        from cand d
        cross join lateral (
          select (now() at time zone app.intake_zone(d.timezone))::date as today, app.intake_zone(d.timezone) as zone
        ) t0
        -- answers (2): the reminder moved to the business's next working day (app.collection_reminder_at)
        cross join lateral (
          select t0.today, t0.zone, r.offset_days, r.reminder_day
            -- no day (nothing to do, the rule is not evaluated) outside the bound or before 08:00 in the business's zone
            from app.collection_reminder_at(d.organization_id, d.due_date,
                                            case when d.due_date between t0.today - 50 and t0.today + 3
                                                      and (now() at time zone t0.zone)::time >= time '08:00'
                                                 then t0.today end) r
        ) c
        left join app.collection_reminders_sent s
          on s.document_id = d.id and s.due_date = d.due_date and s.offset_days = c.offset_days
        left join app.collection_reminder_turns tn on tn.organization_id = d.organization_id
       where c.offset_days is not null
         and (s.document_id is null or (s.done_at is null and s.failures < 3))
         -- COL-03: a promise holds the reminders; nothing is recorded, so the offset is judged again after the promise. Here,
         -- before the per-business cap, so held documents never take the places of the others
         and app.collection_held_until(d.organization_id, d.id) is null
    ) z
     where z.n <= app.collection_reminder_per_org()
     -- businesses take turns: every business's first document, then every business's second, ...; among businesses, the
     -- one served longest ago first (app.collection_reminder_turns), so a business with many documents never blocks another
     order by z.n, z.served_at nulls first, z.organization_id, z.last_attempt_at nulls first, z.due_date, z.id
     limit app.collection_reminder_limit()
  loop
    v_rep := null;
    v_task := null;
    v_balance := null;
    -- COL-07
    v_customer_outcome := null;
    v_customer_job := null;
    if not (v_row.organization_id = any (v_served)) then
      v_served := v_served || v_row.organization_id;
    end if;
    begin
      select coalesce((x ->> 'balance')::bigint, 0) into v_balance
        from jsonb_array_elements(public.money_allocation_state(v_row.organization_id, array[v_row.id], '{}'::uuid[]) -> 'documents') x
       where (x ->> 'id')::uuid = v_row.id;

      if coalesce(v_balance, 0) > 0 then
        -- answers (2): the stage by the (moved) reminder day
        v_title := left('תזכורת גבייה: ' || app.document_type_label(v_row.doc_type) || coalesce(' ' || v_row.number, '')
                        || ' · ' || app.collection_reminder_stage(v_row.reminder_day - v_row.due_date), 300);
        v_due_at := greatest(now(), (v_row.today + time '12:00') at time zone v_row.zone);

        -- COL-07: with the business's switch on and this stage chosen (owner (256) ג), the stage first queues ONE message to
        -- the customer (its own block inside the function: a failure there is recorded as 'failed' and the task is made)
        select cm.o_outcome, cm.o_job into v_customer_outcome, v_customer_job
          from app.collection_customer_message(v_row.organization_id, v_row.id, v_row.deal_id, v_row.contact_id,
                                           v_row.due_date, v_row.offset_days, v_row.reminder_day, v_row.zone) cm;

        -- COL-07, owner (258) ב: the rep's task only when no message to the customer was queued for this stage, and always at
        -- the last stage (+14). The task lines below are 021135's, unchanged, inside this condition
        if v_customer_outcome is distinct from 'queued' or v_row.offset_days = 14 then

        -- third review 1 (b): 021135's task lines moved unchanged into app.collection_stage_task, which the sweep's
        -- backstop calls too
        select st.o_task, st.o_due_at, st.o_title into v_task, v_due_at, v_title
          from app.collection_stage_task(v_row.organization_id, v_row.id, v_row.doc_type, v_row.number, v_row.deal_id,
                                         v_row.contact_id, v_row.company_id, v_row.due_date, v_row.reminder_day,
                                         v_row.today, v_row.zone) st;
        else
          -- COL-07 (258) ב: the customer was sent the message of this stage; no task, and an earlier open task is left as it is
          v_title := null;
          v_due_at := null;
        end if;
      else
        v_task := null;
        v_due_at := null;
        v_title := null;
      end if;

      -- COL-07: the customer's message is kept on the stage's own row
      insert into app.collection_reminders_sent (organization_id, document_id, due_date, offset_days, task_id, task_due_at, task_title, done_at,
                                                 customer_outcome, customer_job_id)
      values (v_row.organization_id, v_row.id, v_row.due_date, v_row.offset_days, v_task, v_due_at, v_title, now(),
              v_customer_outcome, v_customer_job)
      on conflict (document_id, due_date, offset_days)
        do update set task_id = excluded.task_id, task_due_at = excluded.task_due_at, task_title = excluded.task_title,
                      done_at = excluded.done_at, customer_outcome = excluded.customer_outcome,
                      customer_job_id = excluded.customer_job_id;
      v_done := v_done + 1;
    exception when others then
      -- this document's reminder is tried again on a later run, after the fresh ones; after 3 failures it is skipped. One
      -- redacted line: the document id and the SQLSTATE only
      insert into app.collection_reminders_sent (organization_id, document_id, due_date, offset_days, failures, last_attempt_at)
      values (v_row.organization_id, v_row.id, v_row.due_date, v_row.offset_days, 1, now())
      on conflict (document_id, due_date, offset_days)
        do update set failures = app.collection_reminders_sent.failures + 1, last_attempt_at = excluded.last_attempt_at;
      raise warning 'crm-collection-reminders: document % failed (SQLSTATE %)%', v_row.id, sqlstate,
        case when coalesce((select s.failures from app.collection_reminders_sent s
                             where s.document_id = v_row.id and s.due_date = v_row.due_date and s.offset_days = v_row.offset_days), 0) >= 3
             then ', skipped after 3 failures' else '' end;
    end;
  end loop;

  -- the businesses served in this run go to the back of the line
  insert into app.collection_reminder_turns (organization_id, served_at)
  select o, clock_timestamp() from unnest(v_served) o
  on conflict (organization_id) do update set served_at = excluded.served_at;
  return v_done;
end;
$function$;
revoke all on function app.send_collection_reminders(uuid[]) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.send_promise_breaks()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row record;
  v_docs uuid[];
  v_open boolean;
  v_rep uuid;
  v_recorder uuid;
  v_to uuid;
  v_body text;
  v_entity_type text;
  v_entity uuid;
  v_done integer := 0;
begin
  for v_row in
    select z.* from (
      select p.organization_id, p.id, p.promised_date, p.document_id, p.contact_id, p.company_id, p.created_by,
             j.last_attempt_at,
             -- a promise that failed before goes after the fresh ones, so failing rows never starve the rest
             row_number() over (partition by p.organization_id
                                order by j.last_attempt_at nulls first, p.promised_date, p.id) as n
        from public.payment_promises p
        join public.organizations o on o.id = p.organization_id
        left join app.payment_promise_judged j on j.promise_id = p.id and j.promised_date = p.promised_date
       where p.promised_date < (now() at time zone app.intake_zone(o.timezone))::date
         and (now() at time zone app.intake_zone(o.timezone))::time >= time '08:00'
         and app.org_writable(p.organization_id)
         and (j.promise_id is null or (j.kept is null and j.failures < 3))
    ) z
     where z.n <= app.promise_break_per_org()
     order by z.last_attempt_at nulls first, z.organization_id, z.promised_date, z.id
     limit app.promise_break_limit()
  loop
    begin
      -- the documents this promise speaks for: its own document, or the covered ones whose effective promise is still this
      -- one (a covered document with its own promise is judged by that promise)
      v_docs := case when v_row.document_id is not null then array[v_row.document_id]
                     else array(select c.document_id from public.payment_promise_documents c
                                 where c.organization_id = v_row.organization_id and c.promise_id = v_row.id
                                   and app.document_promise(v_row.organization_id, c.document_id) = v_row.id) end;
      -- a proforma billed by an active tax invoice owes through that invoice (PAY-02): judge the invoice's balance
      v_docs := array(select coalesce((select i.id from public.accounting_documents i
                                        where i.organization_id = v_row.organization_id and i.proforma_id = d.id
                                          and i.status = 'active' and d.doc_type = 'proforma'
                                        order by i.created_at, i.id limit 1), d.id)
                        from public.accounting_documents d
                       where d.organization_id = v_row.organization_id and d.id = any (v_docs));
      -- still owed: an active covered document with a balance (money_allocation_state, every allocation counted)
      select exists (
        select 1
          from jsonb_array_elements(public.money_allocation_state(v_row.organization_id,
                 array(select d.id from public.accounting_documents d
                        where d.organization_id = v_row.organization_id and d.id = any (v_docs) and d.status = 'active'
                          -- DOC-12, owner (472) ג: an imported document never breaks a promise
                          and d.imported_at is null),
                 '{}'::uuid[]) -> 'documents') x
         where coalesce((x ->> 'balance')::bigint, 0) > 0)
        into v_open;
      insert into app.payment_promise_judged (promise_id, promised_date, kept, judged_at)
      values (v_row.id, v_row.promised_date, not v_open, now())
      on conflict (promise_id, promised_date) do update set kept = excluded.kept, judged_at = excluded.judged_at;
      if v_open then
        v_recorder := null;
        if v_row.document_id is not null then
          select coalesce(dl.owner_id, ct.owner_id, co.owner_id),
                 app.document_type_label(d.doc_type) || coalesce(' ' || d.number, ''),
                 case when d.deal_id is not null then 'deal' when d.contact_id is not null then 'contact' when d.company_id is not null then 'company' end,
                 coalesce(d.deal_id, d.contact_id, d.company_id)
            into v_rep, v_body, v_entity_type, v_entity
            from public.accounting_documents d
            left join public.deals dl on dl.organization_id = d.organization_id and dl.id = d.deal_id
            left join public.contacts ct on ct.organization_id = d.organization_id and ct.id = d.contact_id
            left join public.companies co on co.organization_id = d.organization_id and co.id = d.company_id
           where d.organization_id = v_row.organization_id and d.id = v_row.document_id;
        elsif v_row.company_id is not null then
          select co.owner_id into v_rep from public.companies co where co.organization_id = v_row.organization_id and co.id = v_row.company_id;
          v_body := 'הבטחת תשלום על החובות של הלקוח';
          v_entity_type := 'company';
          v_entity := v_row.company_id;
          -- answer (5) א: no usable owner = the person who recorded the promise
          v_recorder := v_row.created_by;
        else
          select ct.owner_id into v_rep from public.contacts ct where ct.organization_id = v_row.organization_id and ct.id = v_row.contact_id;
          v_body := 'הבטחת תשלום על החובות של הלקוח';
          v_entity_type := 'contact';
          v_entity := v_row.contact_id;
          v_recorder := v_row.created_by;
        end if;
        -- the first usable one (an active member who is not a viewer): the rep, else (customer promises) the recorder
        v_to := coalesce(
          (select m.user_id from public.memberships m
            where m.organization_id = v_row.organization_id and m.user_id = v_rep and m.status = 'active' and m.role <> 'viewer'),
          (select m.user_id from public.memberships m
            where m.organization_id = v_row.organization_id and m.user_id = v_recorder and m.status = 'active' and m.role <> 'viewer'));
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
        select v_row.organization_id, r.user_id, 'payment', 'ההבטחה לא קוימה', v_body, v_entity_type, v_entity
          from (
            select v_to as user_id where v_to is not null
            union
            select m.user_id from public.memberships m
             where v_to is null and m.organization_id = v_row.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
          ) r;
      end if;
      v_done := v_done + 1;
    exception when others then
      -- this promise is judged again on a later run, after the fresh ones; after 3 failures it is skipped. One redacted line:
      -- the promise id and the SQLSTATE only
      insert into app.payment_promise_judged (promise_id, promised_date, failures, last_attempt_at)
      values (v_row.id, v_row.promised_date, 1, now())
      on conflict (promise_id, promised_date)
        do update set failures = app.payment_promise_judged.failures + 1, last_attempt_at = excluded.last_attempt_at;
      raise warning 'crm-promise-breaks: promise % failed (SQLSTATE %)%', v_row.id, sqlstate,
        case when coalesce((select j.failures from app.payment_promise_judged j
                             where j.promise_id = v_row.id and j.promised_date = v_row.promised_date), 0) >= 3
             then ', skipped after 3 failures' else '' end;
    end;
  end loop;
  return v_done;
end;
$function$;
revoke all on function app.send_promise_breaks() from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.debt_document_sync(p_org uuid, p_document uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_doc record;
  v_balance bigint := 0;
  v_companies uuid[];
  v_contact uuid;
  v_before_companies uuid[];
  v_before_contacts uuid[];
  v_id uuid;
begin
  -- PAY-03's business lock (see the header): one business's money totals are refreshed one commit at a time
  perform pg_advisory_xact_lock(hashtextextended('customer_credit:' || p_org::text, 0));
  select d.id, d.doc_type, d.status, d.amount_agorot, d.due_date, d.contact_id, d.deal_id, d.company_id, d.imported_at
    into v_doc
    from public.accounting_documents d
   where d.organization_id = p_org and d.id = p_document;
  if not found or v_doc.doc_type not in ('tax_invoice', 'proforma', 'opening_balance') then
    return;
  end if;
  -- DOC-12, owner (472) ג: a document of the history import is out of debt (balance 0 here) until its mark is cleared
  if v_doc.status = 'active' and v_doc.amount_agorot > 0 and v_doc.imported_at is null then
    select coalesce((x ->> 'balance')::bigint, 0) into v_balance
      from jsonb_array_elements(public.money_allocation_state(p_org, array[p_document], '{}'::uuid[]) -> 'documents') x
     where (x ->> 'id')::uuid = p_document;
    v_balance := coalesce(v_balance, 0);
  end if;
  v_companies := array(select distinct x from unnest(array[
                   v_doc.company_id,
                   (select c.company_id from public.contacts c where c.organization_id = p_org and c.id = v_doc.contact_id),
                   (select d.company_id from public.deals d where d.organization_id = p_org and d.id = v_doc.deal_id)]) x
                 where x is not null);
  v_contact := v_doc.contact_id;
  v_before_companies := array(select r.company_id from public.debt_document_customers r
                               where r.organization_id = p_org and r.document_id = p_document and r.company_id is not null
                                 and r.balance_agorot > 0);
  v_before_contacts := array(select r.contact_id from public.debt_document_customers r
                              where r.organization_id = p_org and r.document_id = p_document and r.contact_id is not null
                                and r.balance_agorot > 0);
  -- a customer the document left, or a balance that reached 0: the row stays at 0
  update public.debt_document_customers r set balance_agorot = 0
   where r.organization_id = p_org and r.document_id = p_document and r.balance_agorot <> 0
     and (v_balance = 0
          or (r.company_id is not null and not (r.company_id = any (v_companies)))
          or (r.contact_id is not null and r.contact_id is distinct from v_contact));
  if v_balance > 0 then
    insert into public.debt_document_customers as r (organization_id, document_id, company_id, balance_agorot, due_date)
    select p_org, p_document, x, v_balance, v_doc.due_date from unnest(v_companies) x
    on conflict (organization_id, document_id, company_id)
      do update set balance_agorot = excluded.balance_agorot, due_date = excluded.due_date
       where (r.balance_agorot, r.due_date) is distinct from (excluded.balance_agorot, excluded.due_date);
    if v_contact is not null then
      insert into public.debt_document_customers as r (organization_id, document_id, contact_id, balance_agorot, due_date)
      values (p_org, p_document, v_contact, v_balance, v_doc.due_date)
      on conflict (organization_id, document_id, contact_id)
        do update set balance_agorot = excluded.balance_agorot, due_date = excluded.due_date
         where (r.balance_agorot, r.due_date) is distinct from (excluded.balance_agorot, excluded.due_date);
    end if;
  end if;
  for v_id in select distinct x from unnest(v_before_companies || v_companies) x where x is not null order by x loop
    perform app.customer_debt_refresh(p_org, v_id, null);
  end loop;
  for v_id in select distinct x from unnest(v_before_contacts || array[v_contact]) x where x is not null order by x loop
    perform app.customer_debt_refresh(p_org, null, v_id);
  end loop;
end;
$function$;
revoke all on function app.debt_document_sync(uuid, uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.customer_debt_summary(p_org uuid, p_contact uuid, p_company uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_out jsonb;
  v_partial boolean;
  v_today date;
begin
  if not app.can_record_payments(p_org)
     or not (app.org_has_feature(p_org, 'balances') and app.org_has_feature(p_org, 'documents')
             and app.org_has_feature(p_org, 'payments')) then
    return jsonb_build_object('allowed', false);
  end if;

  -- BAL-01's partial rule and scope (public.customer_ledger; keep in step): a row of the customer hidden from the caller
  with origin_companies as (
    select p_company as company_id where p_company is not null
    union
    select c.company_id from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
  ),
  same_contacts as (
    select p_contact as id where p_contact is not null
    union
    select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
  ),
  same_deals as (
    select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
  )
  select coalesce(app.customer_money_rows(p_org, p_contact, p_company), 0) >
         (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
                  or d.company_id in (select company_id from origin_companies)))
         + (select count(*) from public.payments p
             where p.organization_id = p_org
               and (p.contact_id in (select id from same_contacts) or p.deal_id in (select id from same_deals)))
    into v_partial;
  if v_partial then
    return jsonb_build_object('allowed', true, 'partial', true);
  end if;

  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  with origin_companies as (
    select p_company as company_id where p_company is not null
    union
    select c.company_id from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
  ),
  same_contacts as (
    select p_contact as id where p_contact is not null
    union
    select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
  ),
  same_deals as (
    select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
  ),
  docs as (
    select d.id, d.due_date
      from public.accounting_documents d
     where d.organization_id = p_org
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
       -- DOC-12, owner (472) ג: a document of the history import is out of debt until an owner or admin clears its mark
       and d.imported_at is null
       and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
            or d.company_id in (select company_id from origin_companies))
  ),
  open_docs as (
    select d.id, d.due_date, s.balance, (v_today - d.due_date) as days_late
      from docs d
      join (select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
              from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from docs),
                                                                      '{}'::uuid[]) -> 'documents') x) s on s.id = d.id
     where s.balance > 0
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'today', v_today,
    'open_debt', coalesce(sum(o.balance), 0)::bigint,
    'open_documents', count(*),
    'overdue_debt', coalesce(sum(o.balance) filter (where o.due_date < v_today), 0)::bigint,
    'overdue_documents', count(*) filter (where o.due_date < v_today),
    'oldest_due_date', min(o.due_date) filter (where o.due_date < v_today),
    -- BAL-03: whole days late in the business's zone; not overdue (due today or later, or no due date) = current
    'aging', jsonb_build_object(
      'current', coalesce(sum(o.balance) filter (where o.days_late is null or o.days_late <= 0), 0)::bigint,
      'd1_30', coalesce(sum(o.balance) filter (where o.days_late between 1 and 30), 0)::bigint,
      'd31_60', coalesce(sum(o.balance) filter (where o.days_late between 31 and 60), 0)::bigint,
      'd61_90', coalesce(sum(o.balance) filter (where o.days_late between 61 and 90), 0)::bigint,
      'd91_plus', coalesce(sum(o.balance) filter (where o.days_late > 90), 0)::bigint))
    into v_out
    from open_docs o;
  return v_out;
end;
$function$;
revoke all on function public.customer_debt_summary(uuid, uuid, uuid) from public, anon;
grant execute on function public.customer_debt_summary(uuid, uuid, uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.report_debt_aging(p_org uuid, p_owner uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_out jsonb;
  v_today date;
begin
  if not app.can_record_payments(p_org)
     or not (app.org_has_feature(p_org, 'balances') and app.org_has_feature(p_org, 'documents')
             and app.org_has_feature(p_org, 'payments')) then
    return jsonb_build_object('allowed', false);
  end if;
  -- BAL-01's partial rule for the business: a document or payment hidden from the caller means no amount at all
  if coalesce(app.business_money_rows(p_org), 0) >
     (select count(*) from public.accounting_documents d where d.organization_id = p_org)
     + (select count(*) from public.payments p where p.organization_id = p_org) then
    return jsonb_build_object('allowed', true, 'partial', true);
  end if;

  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  with cand as (
    select d.id, d.due_date, d.deal_id, d.contact_id, d.company_id,
           coalesce(d.company_id, ct.company_id, dl.company_id) as customer_company,
           coalesce(dl.owner_id, ct.owner_id, co.owner_id) as owner_id
      from public.accounting_documents d
      left join public.deals dl on dl.organization_id = d.organization_id and dl.id = d.deal_id
      left join public.contacts ct on ct.organization_id = d.organization_id and ct.id = d.contact_id
      left join public.companies co on co.organization_id = d.organization_id and co.id = d.company_id
     where d.organization_id = p_org
       and d.status = 'active'
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
       -- DOC-12, owner (472) ג: a document of the history import is out of debt until an owner or admin clears its mark
       and d.imported_at is null
       and d.amount_agorot > 0
       and (p_owner is null or coalesce(dl.owner_id, ct.owner_id, co.owner_id) = p_owner)
       -- candidates only (MNY-01's narrowing): a proforma billed by an active invoice, or a document whose own counted
       -- allocations reach its amount, has no balance; money_allocation_state decides the rest
       and not (d.doc_type = 'proforma'
                and exists (select 1 from public.accounting_documents i
                             where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
       and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                      where a.organization_id = d.organization_id and a.document_id = d.id
                        and a.released_at is null and a.removed_at is null), 0)
           + coalesce((select sum(o.amount_agorot) from public.opening_credit_allocations o
                        where o.organization_id = d.organization_id and o.document_id = d.id
                          and o.released_at is null and o.removed_at is null), 0)
           < d.amount_agorot
  ),
  state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from cand), '{}'::uuid[])
                                -> 'documents') x
  ),
  debts as (
    select c.*, s.balance, (v_today - c.due_date) as days_late,
           case when c.customer_company is not null then 'company'
                when c.contact_id is not null then 'contact'
                else 'deal' end as customer_kind,
           coalesce(c.customer_company, c.contact_id, c.deal_id) as customer_id
      from cand c join state s on s.id = c.id
     where s.balance > 0
  ),
  per_customer as (
    select d.customer_kind, d.customer_id,
           coalesce(sum(d.balance) filter (where d.days_late is null or d.days_late <= 0), 0)::bigint as current,
           coalesce(sum(d.balance) filter (where d.days_late between 1 and 30), 0)::bigint as d1_30,
           coalesce(sum(d.balance) filter (where d.days_late between 31 and 60), 0)::bigint as d31_60,
           coalesce(sum(d.balance) filter (where d.days_late between 61 and 90), 0)::bigint as d61_90,
           coalesce(sum(d.balance) filter (where d.days_late > 90), 0)::bigint as d91_plus,
           sum(d.balance)::bigint as total,
           coalesce(sum(d.balance) filter (where d.days_late >= 1), 0)::bigint as overdue,
           count(*) as documents,
           min(d.due_date) filter (where d.days_late >= 1) as oldest_due_date
      from debts d
     group by d.customer_kind, d.customer_id
  ),
  named as (
    select p.*,
           case p.customer_kind
             when 'company' then (select co.name from public.companies co where co.organization_id = p_org and co.id = p.customer_id)
             when 'contact' then (select ct.full_name from public.contacts ct where ct.organization_id = p_org and ct.id = p.customer_id)
             else (select dl.name from public.deals dl where dl.organization_id = p_org and dl.id = p.customer_id) end as name
      from per_customer p
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'today', v_today,
    'totals', (select jsonb_build_object(
                 'current', coalesce(sum(n.current), 0)::bigint,
                 'd1_30', coalesce(sum(n.d1_30), 0)::bigint,
                 'd31_60', coalesce(sum(n.d31_60), 0)::bigint,
                 'd61_90', coalesce(sum(n.d61_90), 0)::bigint,
                 'd91_plus', coalesce(sum(n.d91_plus), 0)::bigint,
                 'total', coalesce(sum(n.total), 0)::bigint,
                 'overdue', coalesce(sum(n.overdue), 0)::bigint,
                 'customers', count(*),
                 'documents', coalesce(sum(n.documents), 0)::bigint)
                 from named n),
    'customers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', z.customer_kind, 'id', z.customer_id, 'name', z.name,
               'current', z.current, 'd1_30', z.d1_30, 'd31_60', z.d31_60, 'd61_90', z.d61_90, 'd91_plus', z.d91_plus,
               'total', z.total, 'overdue', z.overdue, 'documents', z.documents, 'oldest_due_date', z.oldest_due_date)
               order by z.overdue desc, z.total desc, z.name, z.customer_id)
        from (select * from named order by overdue desc, total desc, name, customer_id limit 300) z), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$function$;
revoke all on function public.report_debt_aging(uuid, uuid) from public, anon;
grant execute on function public.report_debt_aging(uuid, uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.collection_documents(p_org uuid, p_owner uuid DEFAULT NULL::uuid, p_overdue boolean DEFAULT false, p_bucket text DEFAULT NULL::text, p_customer_kind text DEFAULT NULL::text, p_customer_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_out jsonb;
  v_today date;
  v_limit constant integer := 500;
  -- COL-01 (3) ב: the caller does not read every money row: documents yes, totals no
  v_partial boolean := false;
begin
  if not app.can_record_payments(p_org)
     or not (app.org_has_feature(p_org, 'collection') and app.org_has_feature(p_org, 'documents')
             and app.org_has_feature(p_org, 'payments')) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_bucket is not null and p_bucket not in ('current', 'd1_30', 'd31_60', 'd61_90', 'd91_plus') then
    raise exception 'unknown age bucket' using errcode = '22023';
  end if;
  if (p_customer_kind is null) <> (p_customer_id is null)
     or (p_customer_kind is not null and p_customer_kind not in ('company', 'contact', 'deal')) then
    raise exception 'unknown customer' using errcode = '22023';
  end if;
  -- BAL-01's partial check for the business (as public.report_debt_aging); a partial view still lists what the caller reads.
  -- Owners and admins read every document and payment (BAL-02), so the count, which reads every row under RLS, is skipped
  if not app.is_admin(p_org) and coalesce(app.business_money_rows(p_org), 0) >
     (select count(*) from public.accounting_documents d where d.organization_id = p_org)
     + (select count(*) from public.payments p where p.organization_id = p_org) then
    v_partial := true;
  end if;

  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  with cand as (
    -- public.report_debt_aging's candidates, customer and rep (keep in step)
    select d.id, d.doc_type, d.number, d.doc_date, d.due_date, d.amount_agorot, d.deal_id, d.contact_id, d.company_id,
           coalesce(d.company_id, ct.company_id, dl.company_id) as customer_company,
           coalesce(d.contact_id, dl.contact_id) as customer_contact,
           coalesce(dl.owner_id, ct.owner_id, co.owner_id) as owner_id
      from public.accounting_documents d
      left join public.deals dl on dl.organization_id = d.organization_id and dl.id = d.deal_id
      left join public.contacts ct on ct.organization_id = d.organization_id and ct.id = d.contact_id
      left join public.companies co on co.organization_id = d.organization_id and co.id = d.company_id
     where d.organization_id = p_org
       and d.status = 'active'
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
       -- DOC-12, owner (472) ג: a document of the history import is out of debt until an owner or admin clears its mark
       and d.imported_at is null
       and d.amount_agorot > 0
       and (p_owner is null or coalesce(dl.owner_id, ct.owner_id, co.owner_id) = p_owner)
       and not (d.doc_type = 'proforma'
                and exists (select 1 from public.accounting_documents i
                             where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
       and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                      where a.organization_id = d.organization_id and a.document_id = d.id
                        and a.released_at is null and a.removed_at is null), 0)
           + coalesce((select sum(o.amount_agorot) from public.opening_credit_allocations o
                        where o.organization_id = d.organization_id and o.document_id = d.id
                          and o.released_at is null and o.removed_at is null), 0)
           < d.amount_agorot
  ),
  customers as (
    select c.*,
           case when c.customer_company is not null then 'company'
                when c.contact_id is not null then 'contact'
                else 'deal' end as customer_kind,
           coalesce(c.customer_company, c.contact_id, c.deal_id) as customer_id
      from cand c
  ),
  picked as (
    select c.* from customers c
     where p_customer_kind is null or (c.customer_kind = p_customer_kind and c.customer_id = p_customer_id)
  ),
  state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from picked), '{}'::uuid[])
                                -> 'documents') x
  ),
  debts as (
    select p.*, s.balance, (v_today - p.due_date) as days_late,
           case when p.due_date is null or v_today - p.due_date <= 0 then 'current'
                when v_today - p.due_date <= 30 then 'd1_30'
                when v_today - p.due_date <= 60 then 'd31_60'
                when v_today - p.due_date <= 90 then 'd61_90'
                else 'd91_plus' end as bucket
      from picked p join state s on s.id = p.id
     where s.balance > 0
  ),
  shown as (
    select d.* from debts d
     where (not coalesce(p_overdue, false) or d.days_late >= 1)
       and (p_bucket is null or d.bucket = p_bucket)
  ),
  page as (
    select * from shown order by days_late desc nulls last, balance desc, id limit v_limit
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', v_partial,
    'today', v_today,
    'totals', case when v_partial then null else (select jsonb_build_object(
                 'total', coalesce(sum(d.balance), 0)::bigint,
                 'overdue', coalesce(sum(d.balance) filter (where d.days_late >= 1), 0)::bigint,
                 'documents', count(*),
                 'overdue_documents', count(*) filter (where d.days_late >= 1),
                 'current', coalesce(sum(d.balance) filter (where d.bucket = 'current'), 0)::bigint,
                 'd1_30', coalesce(sum(d.balance) filter (where d.bucket = 'd1_30'), 0)::bigint,
                 'd31_60', coalesce(sum(d.balance) filter (where d.bucket = 'd31_60'), 0)::bigint,
                 'd61_90', coalesce(sum(d.balance) filter (where d.bucket = 'd61_90'), 0)::bigint,
                 'd91_plus', coalesce(sum(d.balance) filter (where d.bucket = 'd91_plus'), 0)::bigint)
                 from debts d) end,
    'shown', case when v_partial then null
                  else (select jsonb_build_object('total', coalesce(sum(s.balance), 0)::bigint, 'documents', count(*)) from shown s) end,
    'more', (select count(*) > v_limit from shown),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'doc_type', g.doc_type, 'number', g.number, 'doc_date', g.doc_date, 'due_date', g.due_date,
               'amount', g.amount_agorot, 'balance', g.balance, 'days_late', g.days_late, 'bucket', g.bucket,
               'deal_id', g.deal_id, 'contact_id', g.contact_id, 'company_id', g.customer_company,
               'customer_kind', g.customer_kind, 'customer_id', g.customer_id,
               'customer_name', case g.customer_kind
                  when 'company' then (select co.name from public.companies co where co.organization_id = p_org and co.id = g.customer_id)
                  when 'contact' then (select ct.full_name from public.contacts ct where ct.organization_id = p_org and ct.id = g.customer_id)
                  else (select dl.name from public.deals dl where dl.organization_id = p_org and dl.id = g.customer_id) end,
               'owner_id', g.owner_id,
               -- COL-03: the document's effective promise (its own, else the newest customer promise that covered it)
               'promised_date', pp.promised_date, 'promise_note', pp.note, 'promise_kind', pp.kind,
               -- COL-05: the customer is held (the document's or its deal's contact, or the customer's company)
               'held', exists (select 1 from public.customer_holds h
                                where h.organization_id = p_org and h.cleared_at is null
                                  and ((g.customer_contact is not null and h.contact_id = g.customer_contact)
                                       or (g.customer_company is not null and h.company_id = g.customer_company))))
               order by g.days_late desc nulls last, g.balance desc, g.id)
        from page g
        left join lateral (
          select p.promised_date, p.note, case when p.document_id is null then 'customer' else 'document' end as kind
            from public.payment_promises p
           where p.organization_id = p_org
             and (p.document_id = g.id
                  or p.id in (select c.promise_id from public.payment_promise_documents c
                               where c.organization_id = p_org and c.document_id = g.id))
           -- the rule of app.document_promise (keep in step), under the caller's RLS
           order by (p.document_id is not null) desc, p.created_at desc, p.id
           limit 1) pp on true), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$function$;
revoke all on function public.collection_documents(uuid, uuid, boolean, text, text, uuid) from public, anon;
grant execute on function public.collection_documents(uuid, uuid, boolean, text, text, uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.report_money_waiting(p_org uuid, p_owner uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  with cur as (
    select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date as today
      from public.organizations o
     where o.id = p_org
  ), flags as (
    select app.org_has_feature(p_org, 'quotes') as quotes,
           (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')
            and app.can_record_payments(p_org)) as debts
  ), vat as (
    select v.rate,
           case when v.rate is null then 'unknown' when v.rate = 0 then 'none' else 'included' end as mode
      from (select app.org_document_vat_rate(p_org, (select today from cur)) as rate where exists (select 1 from cur)) v
  ), won as (
    select count(*) as deals, avg(w.amount_agorot) as average
      from public.deals w
     where w.organization_id = p_org and w.deleted_at is null and w.status = 'won'
       and w.closed_at >= now() - interval '90 days'
  ), l as (
    select l.id, l.full_name, l.company_name, l.phone, l.phone_e164, l.email, l.owner_id, l.created_at
      from public.leads l
      join public.lead_statuses st on st.organization_id = l.organization_id and st.id = l.status_id
     where l.organization_id = p_org and l.deleted_at is null and l.converted_at is null
       and l.import_job_id is null and st.kind = 'open'
       and (p_owner is null or l.owner_id = p_owner)
       and not exists (
         select 1 from public.activities a
          where a.organization_id = l.organization_id and a.lead_id = l.id
            and a.created_by is not null and a.type = any (app.contact_types())
            and not a.is_private)
       and (l.taken_at is null
            or l.owner_id = (select auth.uid())
            or app.membership_role(p_org) in ('owner', 'admin')
            or (app.membership_role(p_org) = 'manager' and l.team_id is not null and app.manages_team(l.team_id)))
  ), avg_value as (
    select case when won.deals >= 5 then app.money_with_vat(round(won.average)::bigint, (select rate from vat)) end as average,
           won.deals
      from won
  ),
  -- quotes sent and not answered; q_rows narrows to p_owner
  q_all as (
    select q.id, q.number_display, q.title, q.status, q.sent_at, q.valid_until, q.net_total_agorot, q.total_agorot,
           q.deal_id, q.contact_id, q.owner_id, q.customer_name,
           case when (select mode from vat) = 'unknown' then q.net_total_agorot else q.total_agorot end as value
      from public.quotes q
     where q.organization_id = p_org
       and (select f.quotes from flags f)
       and q.status in ('sent', 'viewed')
       and q.sent_at is not null
       and q.customer_deleted_at is null
       and (q.valid_until is null or q.valid_until >= (select today from cur))
       and not exists (select 1 from public.quotes n
                        where n.organization_id = q.organization_id and n.previous_id = q.id and n.sent_at is not null)
       and (case when q.deal_id is not null then
              exists (select 1 from public.deals d
                       where d.organization_id = q.organization_id and d.id = q.deal_id and d.deleted_at is null
                         and d.status <> 'lost')
            else
              exists (select 1 from public.contacts k
                       where k.organization_id = q.organization_id and k.id = q.contact_id and k.deleted_at is null)
            end)
  ), q_rows as (
    select * from q_all where p_owner is null or owner_id = p_owner
  ), q_deals as (
    -- only the quotes this view counts hide their deals
    select distinct deal_id from q_rows where deal_id is not null
  ),
  -- the cleanup's stuck and overdue deals in one pass, less the deals counted in quotes
  att as (
    select x.*, app.money_with_vat(x.amount_agorot, (select rate from vat)) as amount
      from (
        select a.id, a.name, a.owner_id, a.pipeline_id, d.stage_id, a.stage_name, s.position as stage_position,
               a.amount_agorot, d.contact_id, d.expected_close_date, a.days_in_stage, a.limit_days, a.last_activity_at,
               a.idle_days, a.stuck,
               (d.expected_close_date is not null and d.expected_close_date < (select today from cur)
                and (d.snoozed_until is null or d.snoozed_until <= (select today from cur))) as overdue
          from app.deal_attention_rows(p_org, null, p_owner, 14, null) a
          join public.deals d on d.organization_id = p_org and d.id = a.id
          join public.stages s on s.organization_id = d.organization_id and s.id = d.stage_id
      ) x
     where (x.stuck or x.overdue)
       and x.id not in (select deal_id from q_deals)
  ),
  -- recurring deals renewing in the next 30 days
  r_rows as (
    select d.id, d.name, d.owner_id, d.status, d.billing_kind,
           app.money_with_vat(d.recurring_amount_agorot, (select rate from vat)) as amount, d.renewal_date, d.contact_id
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status in ('open', 'won')
       and d.billing_kind is not null and d.renewal_date is not null
       and d.renewal_date >= (select today from cur) and d.renewal_date <= (select today from cur) + 30
       and (p_owner is null or d.owner_id = p_owner)
       and not exists (select 1 from public.deals f
                        where f.organization_id = d.organization_id and f.previous_deal_id = d.id and f.deleted_at is null)
       and d.id not in (select deal_id from q_deals)
       and d.id not in (select id from att)
  ),
  -- overdue debts
  debt_docs as (
    select d.id, d.doc_type, d.number, d.doc_date, d.due_date, d.amount_agorot, d.deal_id, d.contact_id, d.company_id,
           d.order_id, dl.contact_id as deal_contact_id, coalesce(ct.full_name, co.name, dl.name) as customer_name,
           coalesce(dl.owner_id, ct.owner_id, co.owner_id) as owner_id
      from public.accounting_documents d
      left join public.deals dl on dl.organization_id = d.organization_id and dl.id = d.deal_id
      left join public.contacts ct on ct.organization_id = d.organization_id and ct.id = d.contact_id
      left join public.companies co on co.organization_id = d.organization_id and co.id = d.company_id
     where d.organization_id = p_org
       and (select f.debts from flags f)
       and d.status = 'active'
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
       -- DOC-12, owner (472) ג: a document of the history import is out of debt until an owner or admin clears its mark
       and d.imported_at is null
       and d.amount_agorot > 0
       and d.due_date is not null and d.due_date < (select today from cur)
       and (p_owner is null or coalesce(dl.owner_id, ct.owner_id, co.owner_id) = p_owner)
       -- candidates only: a proforma billed by an active invoice, or a document whose own counted allocations reach
       -- its amount, has no balance (money_allocation_state's rule; proforma payments only lower an invoice further)
       and not (d.doc_type = 'proforma'
                and exists (select 1 from public.accounting_documents i
                             where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
       and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                      where a.organization_id = d.organization_id and a.document_id = d.id
                        and a.released_at is null and a.removed_at is null), 0)
           + coalesce((select sum(o.amount_agorot) from public.opening_credit_allocations o
                        where o.organization_id = d.organization_id and o.document_id = d.id
                          and o.released_at is null and o.removed_at is null), 0)
           < d.amount_agorot
  ), debt_state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(
             public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from debt_docs), '{}'::uuid[])
               -> 'documents') x
  ), debts as (
    select d.*, s.balance, ((select today from cur) - d.due_date) as days_overdue
      from debt_docs d join debt_state s on s.id = d.id
     where s.balance > 0
  )
  select jsonb_build_object(
    'today', (select today from cur),
    'vat', (select jsonb_build_object('mode', v.mode, 'rate_bp', v.rate) from vat v),
    'to_close', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att),
    'stuck', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att where stuck),
    'overdue', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att where overdue and not stuck),
    'deals', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', z.id, 'name', z.name, 'owner_id', z.owner_id, 'pipeline_id', z.pipeline_id, 'stage_id', z.stage_id,
               'stage_name', z.stage_name, 'stage_position', z.stage_position, 'amount_agorot', z.amount,
               'contact_id', z.contact_id, 'expected_close_date', z.expected_close_date, 'days_in_stage', z.days_in_stage,
               'limit_days', z.limit_days, 'last_activity_at', z.last_activity_at, 'idle_days', z.idle_days,
               'stuck', z.stuck, 'overdue', z.overdue)
               order by z.last_activity_at asc nulls first, z.days_in_stage desc, z.amount_agorot desc, z.id)
        from (select * from att
               order by last_activity_at asc nulls first, days_in_stage desc, amount_agorot desc, id
               limit 300) z), '[]'::jsonb),
    'estimate', (
      select jsonb_build_object(
               'leads', (select count(*) from l),
               'won_deals', av.deals,
               'average', av.average,
               'amount', av.average * (select count(*) from l),
               'days', 90,
               'min_deals', 5)
        from avg_value av),
    'leads', coalesce((
      select jsonb_agg(z order by z.created_at desc, z.id)
        from (select * from l order by l.created_at desc, l.id limit 100) z), '[]'::jsonb),
    'quotes', case when (select f.quotes from flags f) then jsonb_build_object(
      'count', (select count(*) from q_rows),
      'amount', (select coalesce(sum(value), 0) from q_rows),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'number', z.number_display, 'title', z.title, 'status', z.status, 'sent_at', z.sent_at,
                 'valid_until', z.valid_until, 'amount_agorot', z.value, 'net_agorot', z.net_total_agorot,
                 'total_agorot', z.total_agorot, 'deal_id', z.deal_id, 'contact_id', z.contact_id, 'owner_id', z.owner_id,
                 'customer_name', z.customer_name)
                 order by z.sent_at, z.id)
          from (select * from q_rows order by sent_at, id limit 300) z), '[]'::jsonb)) end,
    'debts', case when (select f.debts from flags f) then jsonb_build_object(
      'count', (select count(*) from debts),
      'amount', (select coalesce(sum(balance), 0) from debts),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'doc_type', z.doc_type, 'number', z.number, 'doc_date', z.doc_date, 'due_date', z.due_date,
                 'days_overdue', z.days_overdue, 'amount_agorot', z.amount_agorot, 'balance', z.balance,
                 'deal_id', z.deal_id, 'contact_id', z.contact_id, 'company_id', z.company_id, 'order_id', z.order_id,
                 'deal_contact_id', z.deal_contact_id, 'owner_id', z.owner_id, 'customer_name', z.customer_name)
                 order by z.due_date, z.id)
          from (select * from debts order by due_date, id limit 300) z), '[]'::jsonb)) end,
    'renewals', jsonb_build_object(
      'count', (select count(*) from r_rows),
      'amount', (select coalesce(sum(amount), 0) from r_rows),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'name', z.name, 'owner_id', z.owner_id, 'status', z.status, 'billing_kind', z.billing_kind,
                 'amount_agorot', z.amount, 'renewal_date', z.renewal_date, 'contact_id', z.contact_id)
                 order by z.renewal_date, z.id)
          from (select * from r_rows order by renewal_date, id limit 300) z), '[]'::jsonb)))
    from cur;
$function$;
revoke all on function public.report_money_waiting(uuid, uuid) from public, anon;
grant execute on function public.report_money_waiting(uuid, uuid) to authenticated;

CREATE OR REPLACE FUNCTION app.digest_counts(p_org uuid, p_user uuid, p_kind text, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_role public.membership_role;
  v_visibility public.record_visibility;
  v_zone text;
  v_today date;
  v_all boolean;
  v_teams record;
  v_dep_lead uuid[];
  v_dep_contact uuid[];
  v_dep_deal uuid[];
  v_dep_task uuid[];
  v_reads boolean;
  v_leads_on boolean;
  v_new bigint;
  v_waiting bigint;
  v_overdue bigint;
  v_today_tasks bigint;
  v_money jsonb;
  v_rate integer;
  v_mode text;
  v_quotes boolean;
  v_debts boolean;
begin
  select m.role into v_role from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
  if v_role is null or p_kind not in ('manager', 'personal') then
    return null;
  end if;
  select o.record_visibility, app.intake_zone(o.timezone) into v_visibility, v_zone from public.organizations o where o.id = p_org;
  v_today := (v_now at time zone v_zone)::date;
  v_all := v_role in ('owner', 'admin') or v_visibility = 'org';
  select * into v_teams from app.digest_read_teams(p_org, p_user);
  select coalesce(array_agg(r.id), '{}') into v_dep_lead from app.deputy_records(p_user, 'lead', false) r where r.organization_id = p_org;
  select coalesce(array_agg(r.id), '{}') into v_dep_contact from app.deputy_records(p_user, 'contact', false) r where r.organization_id = p_org;
  select coalesce(array_agg(r.id), '{}') into v_dep_deal from app.deputy_records(p_user, 'deal', false) r where r.organization_id = p_org;
  select coalesce(array_agg(r.id), '{}') into v_dep_task from app.deputy_records(p_user, 'task', false) r where r.organization_id = p_org;

  v_reads := v_all or cardinality(v_teams.read_teams) > 0
    or cardinality(v_dep_lead) + cardinality(v_dep_contact) + cardinality(v_dep_deal) + cardinality(v_dep_task) > 0
    or exists (select 1 from public.leads l where l.organization_id = p_org and l.owner_id = p_user and l.deleted_at is null)
    or exists (select 1 from public.contacts c where c.organization_id = p_org and c.owner_id = p_user and c.deleted_at is null)
    or exists (select 1 from public.deals d where d.organization_id = p_org and d.owner_id = p_user and d.deleted_at is null)
    or exists (select 1 from public.tasks t where t.organization_id = p_org and t.deleted_at is null
                and (t.owner_id = p_user or t.created_by = p_user))
    or (v_role <> 'viewer' and exists (
          select 1 from public.tasks t where t.organization_id = p_org and t.owner_id is null and t.status = 'open'
             and t.deleted_at is null and t.team_id = any (v_teams.member_teams)));
  if not v_reads then
    return jsonb_build_object('reads_anything', false);
  end if;

  v_leads_on := app.org_leads_enabled(p_org);
  if v_leads_on then
    -- leads that arrived since yesterday began (the business's day), not imported
    if p_kind = 'manager' then
      select count(*) into v_new from public.leads l
       where l.organization_id = p_org and l.deleted_at is null and l.import_job_id is null
         and l.created_at >= ((v_today - 1)::timestamp at time zone v_zone) and l.created_at <= v_now
         and (v_all or l.owner_id = p_user or l.team_id = any (v_teams.read_teams) or l.id = any (v_dep_lead));
    end if;
    -- SPD-02: open, not converted, not imported, no contact entry a person logged that is not private; SPD-01: a lead someone
    -- else took is left out but for owners, admins and the managers of its team
    select count(*) into v_waiting
      from public.leads l
      join public.lead_statuses st on st.organization_id = l.organization_id and st.id = l.status_id and st.kind = 'open'
     where l.organization_id = p_org and l.deleted_at is null and l.converted_at is null and l.import_job_id is null
       and (case when p_kind = 'personal' then l.owner_id = p_user
                 else (v_all or l.owner_id = p_user or l.team_id = any (v_teams.read_teams) or l.id = any (v_dep_lead)) end)
       and (l.taken_at is null or l.owner_id = p_user or v_role in ('owner', 'admin')
            or (v_role = 'manager' and l.team_id = any (v_teams.managed)))
       and not exists (
         select 1 from public.activities a
          where a.organization_id = l.organization_id and a.lead_id = l.id
            and a.created_by is not null and a.type = any (app.contact_types())
            and not a.is_private);
  end if;

  -- open tasks past their due time: the person's own, or (manager) every task the person reads
  select count(*) into v_overdue from public.tasks t
   where t.organization_id = p_org and t.status = 'open' and t.deleted_at is null and t.due_at < v_now
     and (case when p_kind = 'personal' then t.owner_id = p_user
               else (v_all or t.owner_id = p_user or t.team_id = any (v_teams.read_teams) or t.created_by = p_user
                     or t.id = any (v_dep_task)
                     -- TASK-07: an open team task nobody took, for the team's members (not a viewer, not a call-back)
                     or (t.owner_id is null and t.team_id is not null and v_role <> 'viewer'
                         and t.team_id = any (v_teams.member_teams)
                         and not exists (select 1 from app.intake_callback_tasks ct
                                          where ct.organization_id = t.organization_id and ct.task_id = t.id))) end);
  -- the person's own open tasks still ahead today
  select count(*) into v_today_tasks from public.tasks t
   where t.organization_id = p_org and t.status = 'open' and t.deleted_at is null and t.owner_id = p_user
     and t.due_at >= v_now and t.due_at < ((v_today + 1)::timestamp at time zone v_zone);

  -- MNY-01's money waiting, for the manager's summary, with the plan's key
  if p_kind = 'manager' and app.org_has_feature(p_org, 'money_waiting') then
    v_rate := app.org_document_vat_rate(p_org, v_today);
    v_mode := case when v_rate is null then 'unknown' when v_rate = 0 then 'none' else 'included' end;
    v_quotes := app.org_has_feature(p_org, 'quotes');
    v_debts := app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments') and v_role in ('owner', 'admin');
    with rd as (
      select d.* from public.deals d
       where d.organization_id = p_org
         and (v_all or d.owner_id = p_user or d.team_id = any (v_teams.read_teams) or d.id = any (v_dep_deal))
    ), rc as (
      select c.id, c.deleted_at from public.contacts c
       where c.organization_id = p_org
         and (v_all or c.owner_id = p_user or c.team_id = any (v_teams.read_teams) or c.id = any (v_dep_contact))
    ), q_all as (
      select q.id, q.deal_id,
             case when v_mode = 'unknown' then q.net_total_agorot else q.total_agorot end as value
        from public.quotes q
       where q.organization_id = p_org and v_quotes
         and q.status in ('sent', 'viewed') and q.sent_at is not null and q.customer_deleted_at is null
         and (q.valid_until is null or q.valid_until >= v_today)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.sent_at is not null)
         and (case when q.deal_id is not null then
                exists (select 1 from rd d where d.id = q.deal_id and d.deleted_at is null and d.status <> 'lost')
              else
                exists (select 1 from rc k where k.id = q.contact_id and k.deleted_at is null)
              end)
    ), q_deals as (
      select distinct deal_id from q_all where deal_id is not null
    ), att as (
      select x.* from (
        select a.id, a.stuck, app.money_with_vat(a.amount_agorot, v_rate) as amount,
               (d.expected_close_date is not null and d.expected_close_date < v_today
                and (d.snoozed_until is null or d.snoozed_until <= v_today)) as overdue
          from app.deal_attention_rows(p_org, null, null, 14, null) a
          join rd d on d.id = a.id
      ) x
       where (x.stuck or x.overdue) and x.id not in (select deal_id from q_deals)
    ), r_rows as (
      select app.money_with_vat(d.recurring_amount_agorot, v_rate) as amount
        from rd d
       where d.deleted_at is null and d.status in ('open', 'won')
         and d.billing_kind is not null and d.renewal_date is not null
         and d.renewal_date >= v_today and d.renewal_date <= v_today + 30
         and not exists (select 1 from rd f where f.previous_deal_id = d.id and f.deleted_at is null)
         and d.id not in (select deal_id from q_deals)
         and d.id not in (select id from att)
    ), debt_docs as (
      select d.id
        from public.accounting_documents d
       where d.organization_id = p_org and v_debts
         and d.status = 'active' and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
         -- DOC-12, owner (472) ג: a document of the history import is out of debt
         and d.imported_at is null
         and d.amount_agorot > 0 and d.due_date is not null and d.due_date < v_today
         and not (d.doc_type = 'proforma'
                  and exists (select 1 from public.accounting_documents i
                               where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
         and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                        where a.organization_id = d.organization_id and a.document_id = d.id
                          and a.released_at is null and a.removed_at is null), 0)
             + coalesce((select sum(o.amount_agorot) from public.opening_credit_allocations o
                          where o.organization_id = d.organization_id and o.document_id = d.id
                            and o.released_at is null and o.removed_at is null), 0)
             < d.amount_agorot
    ), debt_state as (
      select coalesce((x ->> 'balance')::bigint, 0) as balance
        from jsonb_array_elements(
               case when v_debts then
                 public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from debt_docs), '{}'::uuid[])
                   -> 'documents'
               else '[]'::jsonb end) x
    )
    select jsonb_build_object(
      'vat_mode', v_mode,
      'groups', jsonb_build_object(
        'debts', case when v_debts then (select coalesce(sum(balance), 0) from debt_state where balance > 0) end,
        'quotes', case when v_quotes then (select coalesce(sum(value), 0) from q_all) end,
        'stuck', (select coalesce(sum(amount), 0) from att where stuck),
        'overdue', (select coalesce(sum(amount), 0) from att where overdue and not stuck),
        'renewals', (select coalesce(sum(amount), 0) from r_rows)))
      into v_money;
  end if;

  return jsonb_build_object(
    'reads_anything', true,
    'new_leads', v_new,
    'waiting_leads', v_waiting,
    'overdue_tasks', v_overdue,
    'tasks_today', v_today_tasks,
    'money', v_money);
end;
$function$;
revoke all on function app.digest_counts(uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.customer_open_documents(p_org uuid, p_contact uuid, p_company uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with docs as (
    select d.id from public.accounting_documents d
     where d.organization_id = p_org and d.status = 'active'
       -- DOC-12, owner (472) ג: a document of the history import is out of debt
       and d.imported_at is null
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.amount_agorot > 0
       and ((p_company is not null
             and (d.company_id = p_company
                  or d.contact_id in (select c.id from public.contacts c where c.organization_id = p_org and c.company_id = p_company)
                  or d.deal_id in (select dl.id from public.deals dl where dl.organization_id = p_org and dl.company_id = p_company)))
            -- a contact without a company: its own documents, leaving out those on a deal that has a company (BAL-02 puts
            -- them under the company)
            or (p_company is null and p_contact is not null and d.contact_id = p_contact
                and not exists (select 1 from public.deals dl
                                 where dl.organization_id = p_org and dl.id = d.deal_id and dl.company_id is not null)))
  )
  select coalesce(array_agg((x ->> 'id')::uuid order by (x ->> 'id')), '{}'::uuid[])
    from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from docs), '{}'::uuid[])
                              -> 'documents') x
   where coalesce((x ->> 'balance')::bigint, 0) > 0;
$function$;
revoke all on function app.customer_open_documents(uuid, uuid, uuid) from public, anon, authenticated, service_role;


-- Owners and admins (by role) bring one imported document into debt.
create or replace function public.accounting_document_imported_clear(p_org uuid, p_document uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (coalesce(app.membership_role(p_org)::text in ('owner', 'admin'), false) and app.org_writable(p_org)) then
    raise exception 'only owners and admins bring an imported document into debt' using errcode = '42501';
  end if;
  -- review item 7: the documents key, as every other path to an accounting document
  if not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not exists (select 1 from public.accounting_documents d where d.organization_id = p_org and d.id = p_document) then
    raise exception 'no such document' using errcode = '42501';
  end if;
  -- PAY-03's business lock first, as the kept totals take it
  perform pg_advisory_xact_lock(hashtextextended('customer_credit:' || p_org::text, 0));
  update public.accounting_documents d set imported_at = null
   where d.organization_id = p_org and d.id = p_document and d.imported_at is not null;
  if not found then
    raise exception 'the document is not marked as imported' using errcode = 'P0001', hint = 'document:not_imported';
  end if;
  perform app.debt_document_family_sync(p_org, p_document);
end;
$$;
revoke all on function public.accounting_document_imported_clear(uuid, uuid) from public, anon;
grant execute on function public.accounting_document_imported_clear(uuid, uuid) to authenticated;
