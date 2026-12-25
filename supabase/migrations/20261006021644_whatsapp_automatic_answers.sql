-- =============================================================================
-- Automatic WhatsApp: the owner's answers (881) ב, (882) ב, (883) ב, (884) ב of 25 December 2026 (021637 built them as (א))
-- =============================================================================
-- * (881) ב: an automation's send_whatsapp step with a UTILITY template carries `message_type` 'requested_document'
--   (default, as before) or 'collection'. A collection step is saved only by a person who holds app.can_record_payments
--   (judged on the collection steps a write adds, as automations_sms_collection does for SMS; hint
--   automation:whatsapp_collection) and only while the plan holds collection, documents and payments (hints
--   feature:collection|documents|payments). At run time app.automation_send_whatsapp_step judges the keys again and, for a
--   button press, the presser's right; the job's message_type is 'collection' (a service type); the composer judges the
--   payload's type against the template's category and the keys a third time. A marketing template carries no message_type.
-- * (882) ב: the step may carry `fields`, one key per template variable ({{1}}..{{3}}, exactly the template's count) from
--   the closed list app.whatsapp_automation_field_keys() (= WHATSAPP_AUTOMATION_FIELDS in
--   src/features/automations/send-whatsapp.ts): first_name, full_name, business_name, business_phone, owner_name,
--   deal_name (deal rules only), today. Judged at save (hint automation:whatsapp_fields) and at run time; kept on the send
--   row (app.whatsapp_sends.variable_fields, server only) and filled again by the composer through
--   app.whatsapp_automation_field_values. A stored step without `fields` keeps 021637's fixed order (first name, business
--   name, record owner); app.whatsapp_automation_values is now that wrapper.
-- * (883) ב: the service-only rule is decided when the run STARTS and kept on the run: public.automation_runs.service_only
--   (server only; none | payment_link | recurring_charge | chain) is set by BEFORE INSERT trigger automation_runs_service_only
--   from the rule's own trigger and the run's chain (its `chain` column, the rule ids that led to it) as they are at that
--   moment (app.automation_service_only_of). app.automation_service_only_reason (read by the SMS, email and WhatsApp steps)
--   still narrows by the rule's own trigger now, then reads the stored decision of the run app.automation_run_id names (the
--   engine sets it for the run, an AUT-06 retry and a resumed wait), so a rule deleted mid-chain, a retry or a resumed wait
--   still narrows; only a run with no stored decision (made before this migration) judges the chain as 021637 did.
-- * (896) ב: a 'collection' step is sent only while the customer (BAL-02's rule, app.whatsapp_collection_has_debt over
--   app.customer_open_documents, read as the server) has an active debt document with a balance: judged when the step
--   queues (nothing queued, a step warning) and again by the composer (refused no_open_debt, usage and charge given back;
--   its failed message row is the timeline entry). A step that queues nothing writes one system line on the record, at
--   most once per rule, record and business day (kind whatsapp_not_sent, no author, guarded, neither contact nor
--   activity: app.scheduled_no_activity, app.automation_run_facts and app.automation_event_still_holds redefined with
--   the kind, as 021639 last wrote them), no notice. A NEW or changed collection step on a lead rule is refused (a lead
--   holds no documents; hint automation:whatsapp_collection_lead); a stored one held unchanged stays saveable. (895) א and
--   (897) א are as built: the button leads only to our page; "owner name" falls back to the business's display name.
-- * (884) ב: a WhatsApp Cloud template may carry ONE URL button (whatsapp_cloud_templates.meeting_link_button, button_text
--   1..25 characters; content, so changed only while draft or rejected; owners/admins through column grants) whose address is
--   our site's /f/book/manage/{{1}}: Meta's dynamic suffix is the customer's CAL-10b change or cancel link token. Only on a
--   utility template, never with the punch card mark or the collection reminder mark (hint whatsapp_template:button); the
--   automation step and a person's card send refuse it (nothing there fills the link; hints automation:whatsapp_template,
--   whatsapp_send:template_button) and the composer refuses it on any send that is not a meeting message (template_changed).
--   For a meeting message the composer mints the link LAST (after every refusal and the wallet charge) through
--   public.meeting_reminder_link (the SMS composer's path; now also for a WhatsApp meeting send row whose template has the
--   button) and answers `button_url_suffix`; a refusal there sends nothing and gives the count and the charge back
--   (link_refused). The constraint is added not valid here and validated in _whatsapp_automatic_answers_validate.sql.
--   THE REAL CLOUD ADAPTER (none yet; only the fake): when it submits a template with meeting_link_button to Meta it must
--   send ONE button of type URL with the text button_text and the address <NEXT_PUBLIC_SITE_URL>/f/book/manage/{{1}}
--   (meetingLinkButtonUrl() in src/features/whatsapp/cloud/templates.ts), and when it sends such a template it must pass
--   the composer's button_url_suffix (CloudOutgoing.buttonUrlSuffix) as that button's parameter (component type button,
--   sub_type url, index 0); a template with the button is never sent without it.
-- Redefined, each its latest committed body plus the lines named: app.run_automation_actions (021637: the step's call),
-- public.whatsapp_job_compose, app.whatsapp_cloud_templates_guard, app.whatsapp_send_enqueue, app.automation_send_whatsapp,
-- app.automations_whatsapp_step_check, app.automation_service_only_reason, app.whatsapp_automation_values (all 021637),
-- public.meeting_reminder_link (021196). No statement starts with drop; nothing is deleted; no escaped code points. Every
-- statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (883) ב: the run's service-only decision
-- ----------------------------------------------------------------------------
alter table public.automation_runs add column if not exists service_only text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'automation_runs_service_only_known'
                  and conrelid = 'public.automation_runs'::regclass) then
    alter table public.automation_runs add constraint automation_runs_service_only_known
      check (service_only is null or service_only in ('none', 'payment_link', 'recurring_charge', 'chain')) not valid;
  end if;
end;
$$;
comment on column public.automation_runs.service_only is
  '(883) ב: the service-only rule as decided when the run started (none | payment_link | recurring_charge | chain); server only';

-- the rule's own trigger, else any other rule of the chain of this business with a payment trigger, as they are now
create or replace function app.automation_service_only_of(p_org uuid, p_automation uuid, p_chain jsonb) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when (select a.trigger_type from public.automations a where a.organization_id = p_org and a.id = p_automation)
         in ('payment_link_failed', 'payment_link_abandoned') then 'payment_link'
    when (select a.trigger_type from public.automations a where a.organization_id = p_org and a.id = p_automation)
         in ('recurring_charge_failed', 'recurring_charge_failed_final') then 'recurring_charge'
    -- review: only well-formed ids reach the cast (filtered first, and the cast itself sits behind a CASE)
    when jsonb_typeof(p_chain) = 'array' and exists (
           select 1
             from (select case when c.x ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then c.x::uuid end as id
                     from jsonb_array_elements_text(p_chain) c(x)
                    where c.x ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') ids
             join public.automations a on a.organization_id = p_org and a.id = ids.id
            where a.id is distinct from p_automation
              and a.trigger_type in ('payment_link_failed', 'payment_link_abandoned',
                                     'recurring_charge_failed', 'recurring_charge_failed_final')) then 'chain'
  end
$$;
revoke all on function app.automation_service_only_of(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automation_runs_service_only() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.service_only := coalesce(app.automation_service_only_of(new.organization_id, new.automation_id, new.chain), 'none');
  return new;
end;
$$;
revoke all on function app.automation_runs_service_only() from public, anon, authenticated, service_role;

create or replace trigger automation_runs_service_only before insert on public.automation_runs
  for each row execute function app.automation_runs_service_only();

-- The rule's own trigger now; then the decision kept on the run this step belongs to; a run without one (made before this
-- migration) judges the chain from app.automation_chain as 021637 did
create or replace function app.automation_service_only_reason(p_auto public.automations) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_chain jsonb;
  v_run text;
  v_stored text;
begin
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned') then
    return 'payment_link';
  end if;
  if p_auto.trigger_type in ('recurring_charge_failed', 'recurring_charge_failed_final') then
    return 'recurring_charge';
  end if;
  -- (883) ב: the run the engine names (its run, an AUT-06 retry, a resumed wait), of this rule and business
  v_run := current_setting('app.automation_run_id', true);
  if coalesce(v_run, '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select r.service_only into v_stored from public.automation_runs r
     where r.organization_id = p_auto.organization_id and r.id = v_run::uuid and r.automation_id = p_auto.id;
    if v_stored is not null then
      return nullif(v_stored, 'none');
    end if;
  end if;
  -- AUT-12: the rule ids that led to this run (set only while a run's steps run, on a retry and a resumed wait too); a rule
  -- of the run's own business only
  v_chain := app.automation_chain_read('app.automation_chain');
  if exists (select 1 from jsonb_array_elements_text(v_chain) x
               join public.automations a on a.organization_id = p_auto.organization_id and a.id = x::uuid
              where a.id <> p_auto.id
                and a.trigger_type in ('payment_link_failed', 'payment_link_abandoned',
                                       'recurring_charge_failed', 'recurring_charge_failed_final')) then
    return 'chain';
  end if;
  return null;
end;
$$;
revoke all on function app.automation_service_only_reason(public.automations) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (884) ב: the meeting link button on a WhatsApp template
-- ----------------------------------------------------------------------------
alter table public.whatsapp_cloud_templates add column if not exists meeting_link_button boolean not null default false;
alter table public.whatsapp_cloud_templates add column if not exists button_text text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_cloud_templates_button_shape'
                  and conrelid = 'public.whatsapp_cloud_templates'::regclass) then
    alter table public.whatsapp_cloud_templates add constraint whatsapp_cloud_templates_button_shape
      check ((not meeting_link_button and button_text is null)
             or (meeting_link_button and button_text is not null and char_length(button_text) between 1 and 25)) not valid;
  end if;
end;
$$;
grant select (meeting_link_button, button_text) on public.whatsapp_cloud_templates to authenticated;
grant insert (meeting_link_button, button_text) on public.whatsapp_cloud_templates to authenticated;
grant update (meeting_link_button, button_text) on public.whatsapp_cloud_templates to authenticated;
comment on column public.whatsapp_cloud_templates.meeting_link_button is
  '(884) ב: one URL button whose address ends in the customer''s CAL-10b change or cancel link (Meta''s dynamic suffix); utility, meeting messages only';

-- ----------------------------------------------------------------------------
-- (882) ב: the step's fields, kept on the send row
-- ----------------------------------------------------------------------------
alter table app.whatsapp_sends add column if not exists variable_fields text[];
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_sends_variable_fields_shape'
                  and conrelid = 'app.whatsapp_sends'::regclass) then
    alter table app.whatsapp_sends add constraint whatsapp_sends_variable_fields_shape
      check (variable_fields is null
             or (automatic = 'automation' and cardinality(variable_fields) between 1 and 3
                 and variable_fields <@ array['first_name', 'full_name', 'business_name', 'business_phone', 'owner_name',
                                              'deal_name', 'today']::text[])) not valid;
  end if;
end;
$$;

-- the closed list (= WHATSAPP_AUTOMATION_FIELDS)
create or replace function app.whatsapp_automation_field_keys() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['first_name', 'full_name', 'business_name', 'business_phone', 'owner_name', 'deal_name', 'today']::text[]
$$;
revoke all on function app.whatsapp_automation_field_keys() from public, anon, authenticated, service_role;
-- the save trigger is invoker (it reads the template under the writer's RLS) and reads this closed list; a constant only
grant execute on function app.whatsapp_automation_field_keys() to authenticated;

-- The values of an automation's template: p_fields names each variable's field (null = 021637's fixed order: first name,
-- business name, record owner); a date in English for an English template; null = cannot be filled
create or replace function app.whatsapp_automation_field_values(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid,
                                                                p_count integer, p_fields text[], p_language text)
returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_fields text[];
  v_business text;
  v_phone text;
  v_zone text;
  v_owner uuid;
  v_rep text;
  v_full text;
  v_deal_name text;
  v_today jsonb;
  v_field text;
  v_out text[] := '{}'::text[];
  v_value text;
begin
  if p_count is null or p_count < 0 or p_count > 3 then
    return null;
  end if;
  if p_count = 0 then
    return case when p_fields is null or cardinality(p_fields) = 0 then '{}'::text[] end;
  end if;
  v_fields := coalesce(p_fields, (array['first_name', 'business_name', 'owner_name']::text[])[1:p_count]);
  if cardinality(v_fields) <> p_count or not v_fields <@ app.whatsapp_automation_field_keys()
     or exists (select 1 from unnest(v_fields) f where f is null) then
    return null;
  end if;
  select nullif(btrim(coalesce(o.name, '')), ''), nullif(btrim(coalesce(o.phone, '')), ''), app.intake_zone(o.timezone)
    into v_business, v_phone, v_zone
    from public.organizations o where o.id = p_org;
  if p_deal is not null then
    select d.owner_id, nullif(btrim(coalesce(d.name, '')), '') into v_owner, v_deal_name
      from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
  elsif p_contact is not null then
    select c.owner_id into v_owner from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  else
    select l.owner_id into v_owner from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  end if;
  if v_owner is not null and exists (select 1 from public.memberships m
                                      where m.organization_id = p_org and m.user_id = v_owner
                                        and m.status = 'active' and m.role <> 'viewer') then
    select nullif(btrim(coalesce(p.full_name, '')), '') into v_rep from public.profiles p where p.id = v_owner;
  end if;
  foreach v_field in array v_fields loop
    v_value := case v_field
      when 'first_name' then app.whatsapp_customer_first(p_org, p_contact, p_lead)
      when 'business_name' then v_business
      when 'business_phone' then v_phone
      -- as 021637: the record's owner while an active member who is not a viewer, else the business's name
      when 'owner_name' then coalesce(v_rep, v_business)
      when 'deal_name' then v_deal_name
    end;
    if v_field = 'full_name' then
      if p_contact is not null then
        select nullif(btrim(coalesce(c.full_name, '')), '') into v_full
          from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
      else
        select nullif(btrim(coalesce(l.full_name, '')), '') into v_full
          from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
      end if;
      v_value := v_full;
    elsif v_field = 'today' then
      -- as the SMS composer fills {תאריך}
      v_today := jsonb_build_object('תאריך', app.sms_hebrew_date((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date, true));
      if p_language = 'en' then
        v_today := app.message_values_english(v_today);
      end if;
      v_value := v_today ->> 'תאריך';
    end if;
    v_out := v_out || v_value;
  end loop;
  if exists (select 1 from unnest(v_out) x where x is null or not app.whatsapp_variable_ok(x)) then
    return null;
  end if;
  return v_out;
end;
$$;
revoke all on function app.whatsapp_automation_field_values(uuid, uuid, uuid, uuid, integer, text[], text)
  from public, anon, authenticated, service_role;

-- 021637's function, now its fixed order through the one rule above
create or replace function app.whatsapp_automation_values(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid, p_count integer)
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select app.whatsapp_automation_field_values(p_org, p_contact, p_lead, p_deal, p_count, null, null)
$$;
revoke all on function app.whatsapp_automation_values(uuid, uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owner (896) ב: a collection WhatsApp from an automation goes only while the customer has an active debt document with a
-- balance: BAL-02's customer (a deal's company, else its contact's company, else the contact alone; a lead holds no
-- documents), through app.customer_open_documents (active tax invoices, proformas and opening balances, never an imported
-- one, with a balance by public.money_allocation_state), read as the server (this function is a definer; never under a
-- person's RLS)
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_collection_has_debt(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_contact uuid := p_contact;
  v_company uuid;
begin
  if p_deal is not null then
    select d.company_id, coalesce(v_contact, d.contact_id) into v_company, v_contact
      from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
  end if;
  if v_company is null and v_contact is not null then
    select c.company_id into v_company from public.contacts c where c.organization_id = p_org and c.id = v_contact;
  end if;
  if v_company is null and v_contact is null then
    return false;
  end if;
  return cardinality(app.customer_open_documents(p_org, case when v_company is null then v_contact end, v_company)) > 0;
end;
$$;
revoke all on function app.whatsapp_collection_has_debt(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- the one system line on the record (no author; neither contact nor activity: the three skip lists below name its kind),
-- written only when a step queues nothing (the composer's refusal is shown by its own failed message row), and at most once
-- per rule, record and business day (in the business's zone), so button presses and schedules never flood the timeline
create or replace function app.whatsapp_no_debt_note(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid, p_automation uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_day date;
begin
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  v_day := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
  -- two runs of the same rule on the same record at once write one line
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_not_sent:' || p_org::text || ':' || coalesce(p_automation::text, '')
                                                 || ':' || coalesce(p_deal, p_contact, p_lead)::text || ':' || v_day::text, 0));
  if exists (select 1 from public.activities a
              where a.organization_id = p_org and a.type = 'system'
                and a.deal_id is not distinct from p_deal and a.contact_id is not distinct from p_contact
                and a.lead_id is not distinct from p_lead
                and coalesce(a.metadata ->> 'kind', '') = 'whatsapp_not_sent'
                and (a.metadata ->> 'automation_id') is not distinct from p_automation::text
                and a.created_at >= (v_day::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem'))) then
    return;
  end if;
  insert into public.activities (organization_id, type, lead_id, contact_id, deal_id, body, metadata)
  values (p_org, 'system', p_lead, p_contact, p_deal,
          'הודעת WhatsApp של גבייה לא נשלחה: אין ללקוח חוב פתוח',
          jsonb_build_object('kind', 'whatsapp_not_sent', 'code', 'no_open_debt', 'automation_id', p_automation));
end;
$$;
revoke all on function app.whatsapp_no_debt_note(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- no person writes, changes or removes such a line (as the payment link entries)
create or replace function app.activities_whatsapp_not_sent_guard() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and coalesce(old.metadata ->> 'kind', '') = 'whatsapp_not_sent' then
    raise exception 'a WhatsApp not sent on the timeline is history' using errcode = '42501', hint = 'activity:whatsapp_not_sent';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and coalesce(new.metadata ->> 'kind', '') = 'whatsapp_not_sent' then
    raise exception 'only the server writes this entry' using errcode = '42501', hint = 'activity:whatsapp_not_sent';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function app.activities_whatsapp_not_sent_guard() from public, anon, authenticated, service_role;

create or replace trigger activities_whatsapp_not_sent_guard before insert or update or delete on public.activities
  for each row execute function app.activities_whatsapp_not_sent_guard();

-- the line has no author, also when a button press queued the step (touch_row would set the presser): 020750's function
create or replace trigger activities_zz_whatsapp_not_sent_author before insert on public.activities
  for each row when (new.type = 'system' and coalesce(new.metadata ->> 'kind', '') = 'whatsapp_not_sent')
  execute function app.activities_money_entry_author();

-- ----------------------------------------------------------------------------
-- The line is neither activity nor contact: app.scheduled_no_activity (021490's body), app.automation_run_facts and
-- app.automation_event_still_holds (021614's bodies), as 021639 last wrote them, plus 'whatsapp_not_sent' beside 'merge_old_primary'
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.scheduled_no_activity(p_auto automations)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row record;
  v_count integer := 0;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_after_at timestamptz;
  v_after_id uuid;
  v_days integer := greatest(coalesce((p_auto.trigger_config ->> 'days')::int, 3), 1);
  v_fk text := p_auto.entity_type || '_id';
  v_extra text := case p_auto.entity_type when 'lead' then ' and t.converted_at is null'
                                          when 'deal' then ' and t.status = ''open''' else '' end;
  -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
  v_inbound text := case when p_auto.entity_type in ('lead', 'contact')
                         then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = t.organization_id and m.%I = t.id and m.direction = ''inbound'' and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', v_fk)
                         else '' end;
begin
  select c.after_at, c.after_id into v_after_at, v_after_id from app.scan_cursor_get(p_auto) c;
  loop
    v_page := 0;
    for v_row in execute format(
      'select x.id, x.last_at from (
         select t.id, greatest(coalesce((select max(a.occurred_at) from public.activities a where a.%I = t.id and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary'', ''whatsapp_not_sent''))), t.created_at)%s) as last_at
           from public.%I t
          where t.organization_id = $1 and t.deleted_at is null %s
       ) x
       where x.last_at < now() - make_interval(days => $2)
         and (x.last_at, x.id) > ($3, $4)
         and not exists (select 1 from public.automation_runs r
                          where r.automation_id = $5 and r.run_key = ''noact:'' || x.id || '':'' || x.last_at)
       order by x.last_at, x.id
       limit $6', v_fk, v_inbound, app.automation_table(p_auto.entity_type), v_extra)
      using p_auto.organization_id, v_days, v_after_at, v_after_id, p_auto.id, v_page_size
    loop
      v_page := v_page + 1;
      v_after_at := v_row.last_at;
      v_after_id := v_row.id;
      if app.execute_automation(p_auto, v_row.id, 'noact:' || v_row.id || ':' || v_row.last_at) is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next run starts again from the oldest record
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, v_after_at, v_after_id);
      exit;
    end if;
  end loop;
  return v_count;
end;
$function$
;

revoke all on function app.scheduled_no_activity(public.automations) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.automation_run_facts(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_run_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_record jsonb;
  v_text text;
  v_payment text;
  v_payload jsonb;
  v_last timestamptz;
begin
  case p_trigger
    when 'created', 'deal_won', 'deal_lost', 'task_completed' then
      return '{}'::jsonb;
    when 'field_changed' then
      v_record := app.automation_record(p_entity, p_org, p_id);
      if v_record is null or (p_config ->> 'field') is null then
        return null;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      return jsonb_build_object('value', app.automation_field_value(v_record, p_config ->> 'field'));
    when 'no_activity' then
      -- the last activity when the run ends, by the rule of the check below (and of app.scheduled_no_activity), so the
      -- run's own timeline entries (a status or stage change by its steps) count as seen; only later activity ends retries
      if p_entity not in ('lead', 'contact', 'company', 'deal') then
        return null;
      end if;
      execute format(
        'select greatest(coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary'', ''whatsapp_not_sent''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))%s)',
        p_entity || '_id', app.automation_table(p_entity),
        -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
        case when p_entity in ('lead', 'contact')
             then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = $1 and m.%I = $2 and m.direction = %L and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', p_entity || '_id', 'inbound')
             else '' end)
        into v_last using p_org, p_id;
      return case when v_last is not null then jsonb_build_object('last_at', v_last) end;
    when 'stuck_in_stage' then
      v_text := substring(p_run_key from '^stuck:[0-9a-f-]{36}:(.+)$');
      if v_text is null then
        return null;
      end if;
      return (select jsonb_build_object('stage_id', d.stage_id, 'stage_entered_at', v_text::timestamptz)
                from public.deals d where d.organization_id = p_org and d.id = p_id);
    when 'task_due_soon' then
      v_text := substring(p_run_key from '^due:[0-9a-f-]{36}:(.+)$');
      return case when v_text is not null then jsonb_build_object('due_at', v_text::timestamptz) end;
    when 'birthday' then
      return (select jsonb_build_object('birth_date', c.birth_date)
                from public.contacts c where c.organization_id = p_org and c.id = p_id and c.birth_date is not null);
    when 'date_reached' then
      v_text := substring(p_run_key from ':([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('day', v_text::date) end;
    when 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired', 'document_recorded', 'document_issued', 'document_paid', 'credit_invoice_issued', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show' then
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      -- the outbox event of the run's own type; its payload names the payment, quote, document or meeting
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      if v_payload is null then
        return null;
      end if;
      if p_trigger like 'payment_%' then
        return case when v_payload ->> 'payment_id' is not null then jsonb_build_object('payment_id', (v_payload ->> 'payment_id')::uuid) end;
      elsif p_trigger like 'quote_%' then
        return case when v_payload ->> 'quote_id' is not null then jsonb_build_object('quote_id', (v_payload ->> 'quote_id')::uuid) end;
      elsif p_trigger in ('document_recorded', 'document_issued', 'document_paid', 'credit_invoice_issued') then
        return case when v_payload ->> 'document_id' is not null then jsonb_build_object('document_id', (v_payload ->> 'document_id')::uuid) end;
      elsif p_trigger = 'meeting_scheduled' then
        return case when v_payload ->> 'meeting_id' is not null and v_payload ->> 'starts_at' is not null
                    then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid,
                                            'starts_at', (v_payload ->> 'starts_at')::timestamptz) end;
      else
        return case when v_payload ->> 'meeting_id' is not null then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid) end;
      end if;
    when 'payment_link_failed', 'payment_link_abandoned' then
      -- LNK-05: the payment link named by the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      return case when v_payload ->> 'link_id' is not null then jsonb_build_object('link_id', (v_payload ->> 'link_id')::uuid) end;
    when 'recurring_charge_failed', 'recurring_charge_failed_final' then
      -- (836) ד: the cycle (and the declined charge) named by the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      return case when v_payload ->> 'cycle_id' is not null and v_payload ->> 'charge_id' is not null
                  then jsonb_build_object('cycle_id', (v_payload ->> 'cycle_id')::uuid, 'charge_id', (v_payload ->> 'charge_id')::uuid) end;
    when 'debt_overdue' then
      -- AUT-04 follow-up: the document and the due date the scan saw, from the run key
      v_text := substring(p_run_key from '^debt:([0-9a-f-]{36}):[0-9]{4}-[0-9]{2}-[0-9]{2}:');
      if v_text is null then
        return null;
      end if;
      return jsonb_build_object('document_id', v_text::uuid,
                                'due_date', substring(p_run_key from '^debt:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}):')::date);
    when 'form_submitted' then
      -- AUT-03: the form the inquiry came through, from the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = 'form_submitted';
      return case when v_payload ->> 'form_id' is not null then jsonb_build_object('form_id', (v_payload ->> 'form_id')::uuid) end;
    when 'schedule' then
      -- AUT-03: the scheduled time the run belongs to, from the run key sched:<record>:<YYYY-MM-DDTHH:MI>
      v_text := substring(p_run_key from '^sched:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('slot', v_text) end;
    when 'manual' then
      -- AUT-03: a manual rule (run from the card's button, 'button:' key) has no facts, so AUT-06 never retries it
      return null;
    when 'customer_dormant' then
      -- RET-01: the last purchase the dormancy counts from, from the run key dormant:<record>:<YYYY-MM-DD>, and the day the
      -- customer became dormant by the thresholds at the time of the run
      v_text := substring(p_run_key from '^dormant:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object(
        'last_purchase_on', v_text::date,
        'dormant_on', (v_text::date + make_interval(months => (select m.dormant_months from app.customer_status_months(p_org) m)))::date) end;
    else
      -- a trigger type without a decision: never retried
      return null;
  end case;
exception when others then
  return null;
end;
$function$;
revoke all on function app.automation_run_facts(text, jsonb, text, uuid, uuid, text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.automation_event_still_holds(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_record jsonb, p_facts jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_field text := p_config ->> 'field';
  v_last timestamptz;
  v_zone text;
  v_type text;
  v_day date;
begin
  if p_facts is null or p_record is null then
    return false;
  end if;
  case p_trigger
    when 'created' then
      return true;
    when 'deal_won' then
      return coalesce(p_record ->> 'status' = 'won', false);
    when 'deal_lost' then
      return coalesce(p_record ->> 'status' = 'lost', false);
    when 'task_completed' then
      return coalesce(p_record ->> 'status' = 'done', false);
    when 'field_changed' then
      if v_field is null then
        return false;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      if (p_config ->> 'to') is not null then
        return app.automation_field_value(p_record, v_field) #>> '{}' is not distinct from p_config ->> 'to';
      end if;
      return p_facts ? 'value' and app.automation_field_value(p_record, v_field) is not distinct from (p_facts -> 'value');
    when 'no_activity' then
      if p_entity not in ('lead', 'contact', 'company', 'deal')
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      execute format(
        'select greatest(coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'', ''ai_summary'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary'', ''whatsapp_not_sent''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))%s)',
        p_entity || '_id', app.automation_table(p_entity),
        -- WA-03 review H2: the customer's own inbound message (any channel) is activity for a lead or a contact
        case when p_entity in ('lead', 'contact')
             then format(', (select max(m.occurred_at) from public.messages m where m.organization_id = $1 and m.%I = $2 and m.direction = %L and not exists (select 1 from public.whatsapp_messages w where w.organization_id = m.organization_id and w.message_id = m.id and w.message_type <> all (app.whatsapp_engagement_types())))', p_entity || '_id', 'inbound')
             else '' end)
        into v_last using p_org, p_id;
      return coalesce(v_last = (p_facts ->> 'last_at')::timestamptz, false);
    when 'stuck_in_stage' then
      return coalesce(p_entity = 'deal' and p_record ->> 'status' = 'open'
                      and p_record ->> 'stage_id' = p_facts ->> 'stage_id'
                      and (p_record ->> 'stage_entered_at')::timestamptz = (p_facts ->> 'stage_entered_at')::timestamptz, false);
    when 'task_due_soon' then
      return coalesce(p_entity = 'task' and p_record ->> 'status' = 'open'
                      and (p_record ->> 'due_at')::timestamptz = (p_facts ->> 'due_at')::timestamptz, false);
    when 'birthday' then
      return coalesce(p_entity = 'contact' and (p_record ->> 'birth_date')::date = (p_facts ->> 'birth_date')::date, false);
    when 'date_reached' then
      if v_field is null
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and v_field = 'expected_close_date' and p_record ->> 'status' is distinct from 'open')
         or (p_entity = 'task' and v_field = 'due_at' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
      v_zone := coalesce(v_zone, 'Asia/Jerusalem');
      if v_field like 'cf:%' then
        if p_entity not in ('lead', 'contact', 'company', 'deal') then
          return false;
        end if;
        select f.field_type into v_type from public.field_definitions f
         where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(v_field, 4) and f.is_active
           and f.field_type in ('date', 'datetime');
        if v_type is null then
          return false;
        end if;
        v_day := app.automation_value_day(p_record -> 'custom_fields' ->> substr(v_field, 4), v_type, v_zone);
      elsif v_field = any (app.automation_date_fields(p_entity)) then
        if v_field in ('created_at', 'due_at') then
          v_day := ((p_record ->> v_field)::timestamptz at time zone v_zone)::date;
        else
          v_day := (p_record ->> v_field)::date;
        end if;
      else
        return false;
      end if;
      return coalesce(v_day = (p_facts ->> 'day')::date, false);
    when 'payment_received' then
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid
                        and p.status not in ('cancelled', 'failed', 'refunded'));
    -- AUT-04: the quote, document or meeting is still in the state the event put it in
    when 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired' then
      return exists (select 1 from public.quotes q
                      where q.organization_id = p_org and q.id = (p_facts ->> 'quote_id')::uuid
                        and q.status = case p_trigger when 'quote_viewed' then 'viewed' when 'quote_accepted' then 'accepted'
                                                      when 'quote_declined' then 'rejected' else 'expired' end);
    when 'document_recorded' then
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active');
    when 'document_issued', 'credit_invoice_issued' then
      -- DOC-18: the document the provider issued is still active (not cancelled since)
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active'
                        and d.provider is not null);
    when 'document_paid' then
      -- DOC-18: the document is still active and still paid in full (app.document_paid_now, the rule that wrote the event)
      return app.document_paid_now(p_org, (p_facts ->> 'document_id')::uuid);
    when 'meeting_scheduled' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid and mt.status = 'planned'
                        and mt.starts_at = (p_facts ->> 'starts_at')::timestamptz);
    when 'meeting_cancelled', 'meeting_no_show' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid
                        and mt.status = case p_trigger when 'meeting_cancelled' then 'cancelled' else 'no_show' end);
    when 'debt_overdue' then
      -- the document is still active, its due date unchanged and its balance still above zero (app.document_balance)
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active'
                        and d.due_date = (p_facts ->> 'due_date')::date)
         and app.document_balance(p_org, (p_facts ->> 'document_id')::uuid) > 0;
    when 'payment_link_failed' then
      -- LNK-05: the link failed and is still unpaid (pending, not paid, cancelled or expired since)
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status = 'pending' and l.failed_at is not null);
    when 'payment_link_abandoned' then
      -- LNK-05: the link is still unpaid: pending (abandoned) or expired, not paid or cancelled since
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status in ('pending', 'expired') and l.abandoned_at is not null);
    when 'recurring_charge_failed', 'recurring_charge_failed_final' then
      -- (836) ד: the cycle is still unpaid (not paid by another try, collected by hand, skipped or stopped since)
      return exists (select 1 from public.recurring_billing_cycles c
                      where c.organization_id = p_org and c.id = (p_facts ->> 'cycle_id')::uuid)
         and not app.recurring_cycle_settled(p_org, (p_facts ->> 'cycle_id')::uuid);
    when 'payment_confirmed' then
      -- the payment is still confirmed (not moved back to recorded, failed, refunded or cancelled)
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid and p.status = 'confirmed');
    when 'form_submitted' then
      -- AUT-03: a sent inquiry stays sent (the rule unchanged since the run is checked by the caller)
      return p_facts ? 'form_id';
    when 'schedule' then
      -- AUT-03: the record is still one the schedule runs on (app.schedule_record_open: a lead not converted, an open deal)
      return p_facts ? 'slot' and app.schedule_record_open(p_entity, p_record);
    when 'manual' then
      -- AUT-03: a run from the card's button is never retried
      return false;
    when 'customer_dormant' then
      -- RET-01: no purchase since the run (the same last purchase) and the record is still a contact or company
      return p_entity in ('contact', 'company')
         and coalesce(app.customer_last_purchase_all(p_org, case when p_entity = 'contact' then p_id end,
                                                    case when p_entity = 'company' then p_id end)
                      = (p_facts ->> 'last_purchase_on')::date, false);
    else
      -- a trigger type without a decision is never retried
      return false;
  end case;
end;
$function$;
revoke all on function app.automation_event_still_holds(text, jsonb, text, uuid, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- The automation step send_whatsapp, 021637's body judging the whole step: (881) ב its message type, (882) ב its fields,
-- (884) ב a template with the meeting link button is refused
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_whatsapp_step(p_auto public.automations, p_entity text, p_id uuid, p_step jsonb)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_template uuid;
  v_phone text;
  v_contact uuid;
  v_lead uuid;
  v_deal uuid;
  v_deleted timestamptz;
  v_tpl public.whatsapp_cloud_templates;
  v_reason text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_vars text[];
  v_fields text[];
  v_type text;
  v_job uuid;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms
  -- (the SMS and email steps' order), so a WhatsApp step beside them never makes a cycle; the person's WhatsApp lock comes last
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'a WhatsApp goes to a lead, a contact or a deal''s contact';
  end if;
  if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan';
  end if;
  if coalesce(p_step ->> 'template_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_template := (p_step ->> 'template_id')::uuid;
  end if;
  if v_template is null then
    raise exception 'the WhatsApp template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
    v_lead := p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
    v_deal := p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    raise exception 'the record has no phone';
  end if;
  select * into v_tpl from public.whatsapp_cloud_templates t where t.organization_id = v_org and t.id = v_template;
  if v_tpl.id is null then
    raise exception 'the WhatsApp template no longer exists';
  end if;
  if v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null or v_tpl.meeting_link_button then
    raise exception 'the system sends this template itself, not an automation';
  end if;
  if v_tpl.category not in ('utility', 'marketing') then
    raise exception 'this WhatsApp template is not sent by an automation';
  end if;
  if v_tpl.variables > 3 then
    raise exception 'the WhatsApp template has more values than an automation fills';
  end if;
  if v_tpl.status <> 'approved' then
    raise exception 'the WhatsApp template is not approved by Meta';
  end if;
  -- (881) ב: the message type: a utility template 'requested_document' (the default) or 'collection'; a marketing one
  -- 'marketing' (no type of its own)
  if v_tpl.category = 'utility' then
    v_type := coalesce(p_step ->> 'message_type', 'requested_document');
    if v_type not in ('requested_document', 'collection') then
      raise exception 'the WhatsApp step''s message type is not valid';
    end if;
  else
    if p_step ? 'message_type' and (p_step ->> 'message_type') is distinct from 'marketing' then
      raise exception 'the WhatsApp step''s message type is not valid';
    end if;
    v_type := 'marketing';
  end if;
  if v_type = 'collection' then
    if not (coalesce(app.org_has_feature(v_org, 'collection'), false) and coalesce(app.org_has_feature(v_org, 'documents'), false)
            and coalesce(app.org_has_feature(v_org, 'payments'), false)) then
      raise exception 'collection messages are not in the plan';
    end if;
    -- a run with a session (a button press, an admin's test run) judges collection by that person's right
    if v_presser is not null and not coalesce(app.can_record_payments(v_org), false) then
      raise exception 'collection messages need the payments right of the person who pressed';
    end if;
    -- owner (896) ב: nothing is queued while the customer has no open debt (the composer judges it again at send time);
    -- the step is ok with a warning and the record gets the same system line
    if not app.whatsapp_collection_has_debt(v_org, v_contact, v_lead, v_deal) then
      perform app.whatsapp_no_debt_note(v_org, v_contact, v_lead, v_deal, p_auto.id);
      return 'the customer has no open debt';
    end if;
  end if;
  -- (882) ב: the step's field for each variable, exactly the template's count, from the closed list (none = the fixed order)
  if p_step ? 'fields' then
    if jsonb_typeof(p_step -> 'fields') <> 'array'
       or exists (select 1 from jsonb_array_elements(p_step -> 'fields') f where jsonb_typeof(f) <> 'string') then
      raise exception 'the WhatsApp step''s fields are not valid';
    end if;
    v_fields := array(select f from jsonb_array_elements_text(p_step -> 'fields') with ordinality u(f, n) order by n);
    if cardinality(v_fields) <> v_tpl.variables or not v_fields <@ app.whatsapp_automation_field_keys()
       or (p_entity <> 'deal' and 'deal_name' = any (v_fields)) then
      raise exception 'the WhatsApp step''s fields are not valid';
    end if;
    if cardinality(v_fields) = 0 then
      v_fields := null;
    end if;
  end if;
  -- the service-only rule, judged now: the rule's own trigger or the decision kept on the run; the template's CURRENT
  -- category is read (both utility types are service messages)
  v_reason := app.automation_service_only_reason(p_auto);
  if v_reason is not null and v_tpl.category <> 'utility' then
    return app.automation_service_only_warning(v_reason);
  end if;

  -- one WhatsApp per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_whatsapp:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       and (j.payload ->> 'channel') = 'whatsapp'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'a WhatsApp was already sent today by this rule';
  end if;
  -- a button press counts in the presser's 60 WhatsApp messages an hour, under the card's own lock of the person
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_send:' || v_presser::text, 0));
    -- review (1): the card's sends and every button press, across every business (app.whatsapp_sent_last_hour)
    if app.whatsapp_sent_last_hour(v_presser) >= app.whatsapp_send_hourly_limit() then
      return 'too many WhatsApp messages this hour by the person who pressed';
    end if;
  end if;
  -- the business's WhatsApp path is closed (no provider asked, no key, no number, a wallet never loaded or cleared): nothing
  -- is queued; the step fails and AUT-06 tries it again later. An empty loaded wallet queues: the job waits for the wallet
  if not app.whatsapp_automatic_ready(v_org, v_tpl.category, false) then
    raise exception 'the business cannot send WhatsApp now';
  end if;
  v_vars := app.whatsapp_automation_field_values(v_org, v_contact, v_lead, v_deal, v_tpl.variables, v_fields, v_tpl.language);
  if v_vars is null then
    raise exception 'the WhatsApp template''s values cannot be filled';
  end if;
  v_job := app.whatsapp_automatic_enqueue(
    v_org, v_contact, v_lead, v_deal, 'automation', null, v_tpl.id, v_tpl.category, v_vars,
    jsonb_build_object('message_type', v_type, 'automation_id', p_auto.id)
    || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end);
  -- (882) ב: the composer fills the same fields again at send time
  if v_fields is not null then
    update app.whatsapp_sends s set variable_fields = v_fields where s.job_id = v_job;
  end if;
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_whatsapp_step(public.automations, text, uuid, jsonb) from public, anon, authenticated, service_role;

-- 021637's signature, kept: the step of a template only (the fixed order, 'requested_document' for utility)
create or replace function app.automation_send_whatsapp(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language sql volatile security definer
set search_path = ''
as $$
  select app.automation_send_whatsapp_step(p_auto, p_entity, p_id,
                                           case when p_template is not null then jsonb_build_object('template_id', p_template)
                                                else '{}'::jsonb end)
$$;
revoke all on function app.automation_send_whatsapp(public.automations, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Saving a rule with a send_whatsapp step (a person's write): 021637's checks plus (881) ב, (882) ב, (884) ב
-- ----------------------------------------------------------------------------
create or replace function app.automations_whatsapp_step_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
  v_tpl record;
  v_type text;
  v_fields text[];
begin
  if current_user <> 'authenticated' or not coalesce(app.is_member(new.organization_id), false) then
    return new;
  end if;
  if jsonb_typeof(new.actions) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'send_whatsapp') then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;
  for v_step in select a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'send_whatsapp' loop
    v_tpl := null;
    if coalesce(v_step ->> 'template_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select t.category, t.variables, t.punch_card_kind, t.automatic_kind, t.meeting_link_button into v_tpl
        from public.whatsapp_cloud_templates t
       where t.organization_id = new.organization_id and t.id = (v_step ->> 'template_id')::uuid;
    end if;
    -- (884) ב: a template with the meeting link button is a meeting message, never an automation's
    if v_tpl is null or v_tpl.category not in ('utility', 'marketing') or v_tpl.variables > 3
       or v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null or v_tpl.meeting_link_button then
      raise exception 'not a WhatsApp template an automation sends' using errcode = 'P0001', hint = 'automation:whatsapp_template';
    end if;
    if new.trigger_type in ('payment_link_failed', 'payment_link_abandoned', 'recurring_charge_failed', 'recurring_charge_failed_final')
       and v_tpl.category <> 'utility' then
      raise exception 'a payment rule sends a service WhatsApp only' using errcode = 'P0001', hint = 'automation:whatsapp_service';
    end if;
    -- (881) ב: the message type: requested_document or collection on a utility template; none (or marketing) on a marketing one
    v_type := v_step ->> 'message_type';
    if v_step ? 'message_type'
       and (jsonb_typeof(v_step -> 'message_type') <> 'string'
            or not ((v_tpl.category = 'utility' and v_type in ('requested_document', 'collection'))
                    or (v_tpl.category = 'marketing' and v_type = 'marketing'))) then
      raise exception 'not a message type of this WhatsApp template' using errcode = 'P0001', hint = 'automation:whatsapp_template';
    end if;
    if v_type = 'collection' then
      -- a lead never holds documents, so a collection step on a lead rule could never send: refused when this write adds
      -- or changes it (a stored step held unchanged on a lead rule stays saveable)
      if new.entity_type = 'lead'
         and (tg_op = 'INSERT' or old.entity_type is distinct from 'lead'
              or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(old.actions) = 'array' then old.actions else '[]'::jsonb end) o
                              where o = v_step)) then
        raise exception 'a lead holds no debt documents' using errcode = 'P0001', hint = 'automation:whatsapp_collection_lead';
      end if;
      if not coalesce(app.org_has_feature(new.organization_id, 'collection'), false) then
        raise exception 'collection is not in the plan' using errcode = 'P0001', hint = 'feature:collection';
      end if;
      if not coalesce(app.org_has_feature(new.organization_id, 'documents'), false) then
        raise exception 'documents are not in the plan' using errcode = 'P0001', hint = 'feature:documents';
      end if;
      if not coalesce(app.org_has_feature(new.organization_id, 'payments'), false) then
        raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
      end if;
      -- a rule that runs without a session sends on the plan keys alone, so the person who adds a collection step must
      -- record payments (as automations_sms_collection): judged on a collection step this write adds (template and type)
      if (tg_op = 'INSERT'
          or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(old.actions) = 'array' then old.actions else '[]'::jsonb end) o
                          where o ->> 'type' = 'send_whatsapp' and (o ->> 'template_id') = (v_step ->> 'template_id')
                            and (o ->> 'message_type') = 'collection'))
         and not coalesce(app.can_record_payments(new.organization_id), false) then
        raise exception 'a collection WhatsApp step needs the payments right' using errcode = 'P0001',
          hint = 'automation:whatsapp_collection';
      end if;
    end if;
    -- (882) ב: one field of the closed list for each of the template's variables; the deal's name on a deal rule only
    if v_step ? 'fields' then
      if jsonb_typeof(v_step -> 'fields') <> 'array'
         or exists (select 1 from jsonb_array_elements(v_step -> 'fields') f where jsonb_typeof(f) <> 'string') then
        raise exception 'not the fields of this WhatsApp template' using errcode = 'P0001', hint = 'automation:whatsapp_fields';
      end if;
      v_fields := array(select f from jsonb_array_elements_text(v_step -> 'fields') with ordinality u(f, n) order by n);
      if cardinality(v_fields) <> v_tpl.variables or not v_fields <@ app.whatsapp_automation_field_keys()
         or (new.entity_type <> 'deal' and 'deal_name' = any (v_fields)) then
        raise exception 'not the fields of this WhatsApp template' using errcode = 'P0001', hint = 'automation:whatsapp_fields';
      end if;
    end if;
  end loop;
  return new;
end;
$$;
-- a trigger function: no role needs execute on it (the trigger runs it whatever the caller's grants)
revoke all on function app.automations_whatsapp_step_check() from public, anon, authenticated, service_role;

create or replace trigger automations_whatsapp_step before insert or update of trigger_type, actions, entity_type on public.automations
  for each row execute function app.automations_whatsapp_step_check();

-- ----------------------------------------------------------------------------
-- The engine: 021637's body; the send_whatsapp branch hands the whole step to app.automation_send_whatsapp_step
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.run_automation_actions(p_auto automations, p_entity text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := p_auto.organization_id;
  v_table text := app.automation_table(p_entity);
  v_record jsonb;
  v_action jsonb;
  v_type text;
  v_steps jsonb := '[]'::jsonb;
  v_name text;
  v_title text;
  v_user uuid;
  v_id uuid;
  v_due timestamptz;
  v_task_type text;
  v_count integer;
  v_kind public.lead_status_kind;
  v_reason text;
  v_warning text;
  v_warning_name text;
  v_kept uuid;
  v_zone text;
  v_local timestamp;
  -- CAP-08: a distribution rule that names one person
  v_rule_user uuid;
  -- CAP-08 review: the team the route chose (a rule's team or the step's) and the owner before the step
  v_route_team uuid;
  v_prev_owner uuid;
  v_set_owner uuid;
  -- AUT-01: the field a set_field step writes
  v_field text;
  v_key text;
  v_value jsonb;
  v_def uuid;
  v_field_type text;
  v_options jsonb;
  v_read_only boolean;
  v_unique boolean;
  -- AUT-01 part B: a relative date
  v_relative boolean;
  v_date date;
  -- AUT-02: a create_deal step
  v_pipeline uuid;
  v_stage uuid;
  v_amount bigint;
  v_contact uuid;
  v_company uuid;
  v_hint text;
  v_note_lead uuid;
  v_note_deal uuid;
  -- DEAL-08 follow-up: a create_deal step that follows its source deal
  v_source public.deals;
  v_line public.deal_lines;
  v_skipped integer;
  v_claims text;
  v_claim_sub text;
  -- AUT-02 (rest): a create_quote step
  v_template public.quote_templates;
  v_tline public.quote_template_lines;
  v_day date;
  v_mode boolean;
  v_rate integer;
  v_list uuid;
  v_contact_list uuid;
  v_contact_co uuid;
  v_price bigint;
  v_p_price bigint;
  v_p_incl boolean;
  v_p_kind text;
  v_tier_price bigint;
  v_tier_bp integer;
  v_tier_incl boolean;
  v_source_kind text;
  v_list_used uuid;
  v_pos integer;
  -- AUT-02 follow-up: every warning of a create_quote step (the first is also 'warning')
  v_warnings text[];
begin
  for v_action in select * from jsonb_array_elements(p_auto.actions) loop
    v_type := v_action ->> 'type';
    v_record := app.automation_record(p_entity, v_org, p_id);
    v_name := app.automation_display_name(v_record);
    v_warning_name := null;
    begin
      if v_record is null then
        raise exception 'the record no longer exists';
      end if;

      if v_type = 'create_task' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'משימה'), '{{name}}', v_name), 300);
        v_due := null;
        v_warning := null;
        -- HEB-03: due in N business days (0..60), at the current local time of day
        if v_action ? 'due_in_business_days' then
          if jsonb_typeof(v_action -> 'due_in_business_days') = 'number'
             and (v_action ->> 'due_in_business_days')::numeric between 0 and 60
             and (v_action ->> 'due_in_business_days')::numeric = trunc((v_action ->> 'due_in_business_days')::numeric) then
            select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
            v_zone := coalesce(v_zone, 'Asia/Jerusalem');
            v_local := now() at time zone v_zone;
            v_due := (app.add_business_days(v_org, v_local::date, (v_action ->> 'due_in_business_days')::numeric::int) + v_local::time)
                     at time zone v_zone;
          else
            v_warning := 'the business-day offset is invalid';
          end if;
        end if;
        if v_due is null and (v_action ? 'due_in_minutes' or v_action ? 'due_in_days') then
          v_due := now()
            + make_interval(mins => coalesce((v_action ->> 'due_in_minutes')::int, 0))
            + make_interval(days => coalesce((v_action ->> 'due_in_days')::int, 0));
        end if;
        v_user := case when v_action ->> 'assign' = 'user'
                       then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                       else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
        v_task_type := case when v_action ->> 'task_type' in ('todo', 'call', 'meeting', 'follow_up')
                            then v_action ->> 'task_type' else 'todo' end;
        insert into public.tasks (organization_id, title, task_type, due_at, owner_id, lead_id, contact_id, company_id, deal_id)
        values (
          v_org, v_title, v_task_type, v_due, v_user,
          case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end,
          case when p_entity = 'contact' then p_id when p_entity in ('task', 'deal') then (v_record ->> 'contact_id')::uuid end,
          case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end,
          case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end);

      elsif v_type = 'notify' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'עדכון מאוטומציה'), '{{name}}', v_name), 200);
        if v_action ->> 'to' = 'admins' then
          insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
          select v_org, m.user_id, 'automation', v_title, p_entity, p_id
            from public.memberships m
           where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
          get diagnostics v_count = row_count;
        else
          v_user := case when v_action ->> 'to' = 'user'
                         then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                         else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
          v_count := 0;
          if v_user is not null then
            insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
            values (v_org, v_user, 'automation', v_title, p_entity, p_id);
            v_count := 1;
          end if;
        end if;
        if v_count = 0 then
          raise exception 'nobody to notify';
        end if;

      elsif v_type = 'assign_owner' then
        v_warning := null;
        if v_action ->> 'mode' = 'round_robin' then
          if (v_action ->> 'team_id') is not null and not exists (
            select 1 from public.teams t where t.organization_id = v_org and t.id = (v_action ->> 'team_id')::uuid) then
            raise exception 'the team no longer exists';
          end if;
          v_rule_user := null;
          if p_entity = 'lead' then
            -- CAP-08: the rules (source, requested product, language, list field; a team or one
            -- person), then the pick
            select p.owner_id, p.rule_user, p.team_id into v_user, v_rule_user, v_route_team
              from app.lead_distribution_route(v_org, (v_action ->> 'team_id')::uuid, now(),
                                               app.lead_routing_context(v_org, p_id), '{}'::uuid[]) p;
          else
            v_user := app.next_lead_owner(v_org, (v_action ->> 'team_id')::uuid);
          end if;
          if v_rule_user is not null then
            -- a rule's person: the HEB-08 rule of a fixed person, as the "assign to a person" step
            -- the lead's team: the rule's person's by app.default_team()'s rule, else as it is
            v_id := app.member_default_team(v_org, v_rule_user);
            v_prev_owner := (v_record ->> 'owner_id')::uuid;
            v_set_owner := app.assign_lead_owner_auto(v_org, p_id, v_rule_user, coalesce(v_id, (v_record ->> 'team_id')::uuid));
            if v_set_owner is null then
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- set after the owner change (which applies default_team to the new owner, a deputy too),
            -- so the team is the person's whoever took the lead; only when the owner changed to the
            -- person or their deputy, or the lead had no owner before (review: a lead that stays with
            -- the owner it has keeps its team too)
            if v_id is not null
               and (v_prev_owner is null or (v_set_owner is not null and v_set_owner is distinct from v_prev_owner)) then
              update public.leads set team_id = v_id
               where organization_id = v_org and id = p_id and team_id is distinct from v_id;
            end if;
            v_user := null;
          elsif v_user is null then
            raise exception 'nobody is available';
          elsif p_entity = 'lead' then
            -- CAP-08 review: as intake does, the lead takes the team the route chose (a rule's team,
            -- else the step's), in the same statement as the owner, so default_team leaves it; no team
            -- chosen (the step names the whole business): the owner's default team, as before
            update public.leads
               set owner_id = v_user, team_id = coalesce(v_route_team, team_id)
             where organization_id = v_org and id = p_id;
            v_user := null;
          end if;
        else
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
          -- HEB-08: a lead goes through the one rule for automatic assignment of a fixed
          -- person (present: them; away: their deputy; away with none: no owner, and back to
          -- them on their return)
          if p_entity = 'lead' then
            v_warning := null;
            if app.assign_lead_owner_auto(v_org, p_id, v_user, (v_record ->> 'team_id')::uuid) is null then
              -- the lead keeps the owner it has (owner, 14 October 2026): say who it stays with
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- assigned (or left unowned) above
            v_user := null;
          end if;
        end if;
        if v_user is not null then
          execute format('update public.%I set owner_id = $1 where organization_id = $2 and id = $3', v_table)
            using v_user, v_org, p_id;
        end if;

      elsif v_type = 'add_tag' then
        if p_entity = 'task' then
          raise exception 'tasks have no tags';
        end if;
        select t.id into v_id from public.tags t where t.organization_id = v_org and t.id = (v_action ->> 'tag_id')::uuid;
        if v_id is null then
          raise exception 'the tag no longer exists';
        end if;
        execute format(
          'update public.%I set tag_ids = case when $1 = any (tag_ids) then tag_ids else array_append(tag_ids, $1) end
            where organization_id = $2 and id = $3', v_table)
          using v_id, v_org, p_id;

      elsif v_type = 'set_lead_status' then
        if p_entity <> 'lead' then
          raise exception 'only for leads';
        end if;
        select s.id, s.kind into v_id, v_kind from public.lead_statuses s
         where s.organization_id = v_org and s.id = (v_action ->> 'status_id')::uuid and s.kind <> 'converted';
        if v_id is null then
          raise exception 'the status no longer exists';
        end if;
        v_warning := null;
        if v_kind = 'disqualified' then
          -- the reason is kept by id and read by name now, so a renamed reason still works;
          -- only an active reason of this organization counts (a hidden, deleted or foreign id does not)
          v_reason := null;
          -- absent, null, empty or blank: no reason was set (an old rule); anything else is looked up
          if nullif(btrim(v_action ->> 'reason_id'), '') is null then
            v_warning := 'no reason is set';
          else
            select r.name into v_reason from public.disqualify_reasons r
             where r.organization_id = v_org and r.is_active
               and r.id::text = (v_action ->> 'reason_id');
            if v_reason is null then
              v_warning := 'the reason no longer exists';
            end if;
          end if;
          -- status and reason in one update: leads_disqualify_reason keeps a reason a server write sets
          -- together with the move, and clears the old one when none is given
          if v_reason is not null then
            update public.leads set status_id = v_id, disqualify_reason = v_reason where organization_id = v_org and id = p_id;
          else
            update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
          end if;
        else
          update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
        end if;

      elsif v_type = 'move_deal_stage' then
        if p_entity <> 'deal' then
          raise exception 'only for deals';
        end if;
        select s.id into v_id from public.stages s
         where s.organization_id = v_org and s.id = (v_action ->> 'stage_id')::uuid
           and s.pipeline_id = (v_record ->> 'pipeline_id')::uuid;
        if v_id is null then
          raise exception 'the stage is not in this deal''s pipeline';
        end if;
        update public.deals set stage_id = v_id where organization_id = v_org and id = p_id;

      elsif v_type = 'set_field' then
        -- AUT-01: one field of the record: a custom field ("cf:<key>", any type, checked as a person's
        -- write is) or a built-in field (source_id on leads, contacts and deals; task_type on tasks; part B, owner
        -- 18 October 2026: preferred_channel and preferred_locale on leads and contacts, expected_close_date on deals;
        -- never a name or a phone: an automation does not rewrite identity).
        -- An absent or null value clears the field (task_type cannot be empty).
        -- Part B: a date field (expected_close_date, a date or datetime custom field) may take a relative date
        -- {"relative": {"days": 0..365, "unit": "calendar" | "business"}}, worked out when the step runs (an AUT-06 retry
        -- works it out again at its own time) from today in the business's zone (business days by app.add_business_days;
        -- 0 = today, or the next working day). An invalid one leaves the field as it is: the step is ok with a warning.
        v_warning := null;
        v_field := v_action ->> 'field';
        v_value := case when jsonb_typeof(v_action -> 'value') is distinct from 'null' then v_action -> 'value' end;
        v_relative := jsonb_typeof(v_value) = 'object' and v_value ? 'relative';
        if v_field like 'cf:%' then
          if p_entity not in ('lead', 'contact', 'company', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_key := substr(v_field, 4);
          v_def := null;
          select f.id, f.field_type, f.options, f.is_read_only, f.is_unique
            into v_def, v_field_type, v_options, v_read_only, v_unique
            from public.field_definitions f
           where f.organization_id = v_org and f.object_type = p_entity and f.key = v_key and f.is_active;
          if v_def is null then
            raise exception 'the field no longer exists';
          end if;
          -- part B: a relative date becomes the field's own value (a datetime keeps the current local time, to the minute)
          if v_relative then
            if v_field_type not in ('date', 'datetime') then
              raise exception 'the value does not fit the field';
            end if;
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            elsif v_field_type = 'date' then
              v_value := to_jsonb(to_char(v_date, 'YYYY-MM-DD'));
            else
              select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
              v_zone := coalesce(v_zone, 'Asia/Jerusalem');
              v_local := date_trunc('minute', now() at time zone v_zone);
              v_value := to_jsonb(to_char(((v_date + v_local::time) at time zone v_zone) at time zone 'UTC',
                                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
            end if;
          end if;
          if v_warning is null then
          if not app.custom_value_ok(v_field_type, v_options, v_value) then
            raise exception 'the value does not fit the field';
          end if;
          -- a "user" field holds a member of the record's organization (as app.check_custom_fields)
          if v_field_type = 'user' and v_value is not null and not exists (
            select 1 from public.memberships m
             where m.organization_id = v_org and m.user_id = (v_value #>> '{}')::uuid) then
            raise exception 'the value does not fit the field';
          end if;
          -- FLD-07: a filled read-only value stays (an empty one may be filled once)
          if v_read_only and not app.custom_value_empty(v_record -> 'custom_fields' -> v_key)
             and (v_record -> 'custom_fields' -> v_key) is distinct from v_value then
            raise exception 'the field is read-only';
          end if;
          -- FLD-07: a unique field is judged now, inside this step, as intake_submit does, so a taken
          -- value fails the step instead of the whole run at commit
          begin
            if v_unique then
              set constraints app.custom_unique_values_value immediate;
            end if;
            execute format(
              'update public.%I
                  set custom_fields = case when $1 is null then coalesce(custom_fields, ''{}''::jsonb) - $2
                                           else coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($2, $1) end
                where organization_id = $3 and id = $4', v_table)
              using v_value, v_key, v_org, p_id;
            if v_unique then
              set constraints app.custom_unique_values_value deferred;
            end if;
          exception when unique_violation then
            -- (the rollback of this block restores the mode too; said again for clarity)
            set constraints app.custom_unique_values_value deferred;
            raise exception 'the value is already on another record';
          end;
          end if;
        elsif v_field = 'source_id' then
          if p_entity not in ('lead', 'contact', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_id := null;
          if v_value is not null then
            select s.id into v_id from public.lead_sources s
             where s.organization_id = v_org and s.id::text = (v_value #>> '{}') and s.is_active;
            if v_id is null then
              raise exception 'the source no longer exists';
            end if;
          end if;
          -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 3): on a lead or a contact an automation only fills an empty
          -- first source (source, campaign and UTM all empty); otherwise the step is ok with a warning and nothing changes
          if (p_entity = 'lead' and exists (
                select 1 from public.leads l
                 where l.organization_id = v_org and l.id = p_id and not app.first_source_empty(l.source_id, l.campaign, l.utm)))
             or (p_entity = 'contact' and exists (
                select 1 from public.contacts c
                 where c.organization_id = v_org and c.id = p_id and not app.first_source_empty(c.source_id, c.campaign, c.utm))) then
            v_warning := 'the first source is already set';
          else
            execute format('update public.%I set source_id = $1 where organization_id = $2 and id = $3', v_table)
              using v_id, v_org, p_id;
          end if;
        elsif v_field = 'task_type' then
          if p_entity not in ('task') then
            raise exception 'the field does not fit this record';
          end if;
          if v_value is null or (v_value #>> '{}') not in ('todo', 'call', 'meeting', 'follow_up') then
            raise exception 'the value does not fit the field';
          end if;
          update public.tasks set task_type = (v_value #>> '{}') where organization_id = v_org and id = p_id;
        elsif v_field = 'preferred_channel' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_channel_check, leads_preferred_channel_check; CONTACT_CHANNELS)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['phone', 'whatsapp', 'email', 'sms'])) then
            raise exception 'the value does not fit the field';
          end if;
          -- the source (owner, 26 October 2026): a record that has one keeps it (option ג: form stays form, manual stays
          -- manual); a new channel on a record with no source makes it 'form' (answer ב), so a later public form may replace
          -- it; writing the channel the record already has changes nothing; clearing clears it (app.preferred_channel_source
          -- leaves a server write's source as given, empties it with the channel). The right-hand side reads the old row.
          execute format(
            'update public.%I set preferred_channel = $1,'
            ' preferred_channel_source = case when $1 is not null and preferred_channel_source is null'
            ' and preferred_channel is distinct from $1 then ''form'' else preferred_channel_source end'
            ' where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'preferred_locale' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_locale_check, leads_preferred_locale_check; CONTACT_LOCALES)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es'])) then
            raise exception 'the value does not fit the field';
          end if;
          execute format('update public.%I set preferred_locale = $1 where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'expected_close_date' then
          if p_entity not in ('deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_date := null;
          if v_relative then
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            end if;
          elsif v_value is not null then
            if jsonb_typeof(v_value) <> 'string' or not app.custom_value_ok('date', '[]'::jsonb, v_value) then
              raise exception 'the value does not fit the field';
            end if;
            v_date := (v_value #>> '{}')::date;
          end if;
          if v_warning is null then
            update public.deals set expected_close_date = v_date where organization_id = v_org and id = p_id;
          end if;
        else
          raise exception 'the field does not fit this record';
        end if;

      elsif v_type = 'create_deal' then
        -- AUT-02: a new deal for the record's customer. A contact gives itself and its company, a company itself, a
        -- deal or a task its contact and company (a link to a record in the recycle bin is left out). A lead becomes
        -- a deal by conversion, not here. A deal made from a deal names it as the previous deal (DEAL-11).
        v_warning := null;
        if p_entity not in ('contact', 'company', 'deal', 'task') then
          raise exception 'a lead becomes a deal by conversion';
        end if;
        v_pipeline := null;
        v_stage := null;
        v_source := null;
        if p_entity = 'deal' then
          select d.* into v_source from public.deals d where d.organization_id = v_org and d.id = p_id;
        end if;
        -- DEAL-08 follow-up: "pipeline": "source" = the triggering deal's sales process, in its first open stage; when the
        -- trigger is not a deal, or that process is gone or has no open stage, the step's own pipeline_id rule below
        if v_action ->> 'pipeline' = 'source' and v_source.id is not null then
          select s.pipeline_id, s.id into v_pipeline, v_stage
            from public.stages s
            join public.pipelines p on p.organization_id = s.organization_id and p.id = s.pipeline_id
           where s.organization_id = v_org and s.pipeline_id = v_source.pipeline_id and s.kind = 'open' and p.deleted_at is null
           order by s.position, s.created_at, s.id
           limit 1;
        end if;
        if v_pipeline is null then
        select p.id into v_pipeline from public.pipelines p
         where p.organization_id = v_org and p.id::text = (v_action ->> 'pipeline_id') and p.deleted_at is null;
        if v_pipeline is null then
          raise exception 'the pipeline no longer exists';
        end if;
        v_stage := null;
        if nullif(btrim(v_action ->> 'stage_id'), '') is not null then
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.id::text = (v_action ->> 'stage_id')
             and s.kind = 'open';
          if v_stage is null then
            raise exception 'the stage is not an open stage of the pipeline';
          end if;
        else
          -- no stage chosen: the pipeline's first open stage
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.kind = 'open'
           order by s.position, s.created_at, s.id
           limit 1;
          if v_stage is null then
            raise exception 'the pipeline has no open stage';
          end if;
        end if;
        end if;
        -- the value in agorot: a whole number from 0 to 100,000,000,000 (a billion shekels); absent or null = empty
        v_amount := 0;
        if jsonb_typeof(v_action -> 'amount_agorot') is not null and jsonb_typeof(v_action -> 'amount_agorot') <> 'null' then
          if jsonb_typeof(v_action -> 'amount_agorot') <> 'number'
             or (v_action ->> 'amount_agorot')::numeric < 0
             or (v_action ->> 'amount_agorot')::numeric > 100000000000
             or (v_action ->> 'amount_agorot')::numeric <> trunc((v_action ->> 'amount_agorot')::numeric) then
            raise exception 'the amount is invalid';
          end if;
          v_amount := (v_action ->> 'amount_agorot')::numeric::bigint;
        end if;
        v_title := left(btrim(replace(coalesce(nullif(btrim(v_action ->> 'name'), ''), 'עסקה: {{name}}'), '{{name}}', v_name)), 200);
        if v_title = '' then
          v_title := 'עסקה';
        end if;
        if v_action ->> 'assign' = 'user' then
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
        else
          v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        end if;
        v_contact := case when p_entity = 'contact' then p_id
                          when p_entity in ('deal', 'task') then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id else (v_record ->> 'company_id')::uuid end;
        if v_contact is not null and not exists (
          select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
          v_contact := null;
        end if;
        if v_company is not null and not exists (
          select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
          v_company := null;
        end if;
        -- DEAL-08 follow-up: "copy_from_source": true (deal triggers only) copies the source deal's recurring revenue. A
        -- recurring amount that followed the source's lines is left empty, so the copied lines fill it again (DLI-03);
        -- a typed one is copied as typed. The value follows the lines unless the step names an amount.
        if not (coalesce(v_action -> 'copy_from_source', 'false'::jsonb) = 'true'::jsonb and v_source.id is not null) then
          v_source := null;
        end if;
        begin
          insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, owner_id, contact_id, company_id,
                                    previous_deal_id, billing_kind, recurring_amount_agorot, recurring_start_date, renewal_date)
          values (v_org, v_title, v_pipeline, v_stage, v_amount, v_user, v_contact, v_company,
                  case when p_entity = 'deal' then p_id end,
                  v_source.billing_kind,
                  case when v_source.billing_kind is not null and v_source.recurring_amount_auto is not true then v_source.recurring_amount_agorot end,
                  -- the next period: it starts on the source's renewal date and renews after the same term; never
                  -- the source's own renewal date, or a date rule on it would renew the copy again
                  case when v_source.billing_kind is not null then coalesce(v_source.renewal_date, v_source.recurring_start_date) end,
                  -- the term in whole months: the source's term rounded to the nearest month (15 days or more count as a
                  -- month), at least one, so a month end stays a month end (Postgres clamps the day)
                  case when v_source.billing_kind is not null and v_source.renewal_date > v_source.recurring_start_date
                       then (v_source.renewal_date + make_interval(months => greatest(1, (
                              extract(year from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) * 12
                              + extract(month from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp))
                              + case when extract(day from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) >= 15
                                     then 1 else 0 end)::integer)))::date end)
          returning id into v_id;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint = 'limit:max_records' then
            raise exception 'the plan record limit is reached';
          end if;
          raise;
        end;
        -- the source deal's lines, as they are (the deal_lines triggers judge each one; the run already marks its writes
        -- as an automation's, so nothing re-fires). A line the rules no longer let in (a product a person may not offer
        -- any more, a plan without products or discounts) is left out and the step says so; a line whose price list was
        -- removed keeps its price as a manual one.
        if v_source.id is not null then
          v_skipped := 0;
          -- the lines are copied as the server, the same whether the rule runs on its own or a person runs it now:
          -- with the person's session, deal_lines_check would skip every rule for a deal that person may not edit.
          -- The session is put back after the loop and on any error that leaves it.
          v_claims := current_setting('request.jwt.claims', true);
          v_claim_sub := current_setting('request.jwt.claim.sub', true);
          if v_claims is not null then
            perform set_config('request.jwt.claims', '', true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', '', true);
          end if;
          begin
          for v_line in
            select l.* from public.deal_lines l
             where l.organization_id = v_org and l.deal_id = v_source.id
             order by l.position, l.created_at, l.id
          loop
            begin
              insert into public.deal_lines (organization_id, deal_id, position, product_id, description, quantity, unit_price_agorot,
                                             discount_bp, discount_agorot, price_includes_vat, vat_exempt, price_source, price_list_id,
                                             billing, currency)
              values (v_org, v_id, v_line.position, v_line.product_id, v_line.description, v_line.quantity, v_line.unit_price_agorot,
                      v_line.discount_bp, v_line.discount_agorot, v_line.price_includes_vat, v_line.vat_exempt,
                      case when v_line.price_source = 'price_list' and v_line.price_list_id is null then 'manual' else v_line.price_source end,
                      v_line.price_list_id, v_line.billing, v_line.currency);
            exception when raise_exception or integrity_constraint_violation or insufficient_privilege then
              v_skipped := v_skipped + 1;
            end;
          end loop;
          exception when others then
            if v_claims is not null then
              perform set_config('request.jwt.claims', v_claims, true);
            end if;
            if v_claim_sub is not null then
              perform set_config('request.jwt.claim.sub', v_claim_sub, true);
            end if;
            raise;
          end;
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          if v_skipped > 0 then
            v_warning := 'some lines were not copied';
          end if;
        end if;

      elsif v_type = 'create_note' then
        -- AUT-02: a note on the record's timeline (a task's note goes on the records the task is linked to). It is
        -- an 'automation_note', not a person's 'note': it is not contact with the customer (last contact, response
        -- time, activation, lead score) and does not count as activity for a "no activity" rule.
        v_title := left(btrim(replace(coalesce(v_action ->> 'body', ''), '{{name}}', v_name)), 2000);
        if v_title = '' then
          raise exception 'the note is empty';
        end if;
        -- the records the note goes on: the record itself, or a task's links that are not in the recycle bin
        v_note_lead := case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end;
        v_contact := case when p_entity = 'contact' then p_id when p_entity = 'task' then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end;
        v_note_deal := case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end;
        if p_entity = 'task' then
          if v_note_lead is not null and not exists (
            select 1 from public.leads l where l.organization_id = v_org and l.id = v_note_lead and l.deleted_at is null) then
            v_note_lead := null;
          end if;
          if v_contact is not null and not exists (
            select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
            v_contact := null;
          end if;
          if v_company is not null and not exists (
            select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
            v_company := null;
          end if;
          if v_note_deal is not null and not exists (
            select 1 from public.deals d where d.organization_id = v_org and d.id = v_note_deal and d.deleted_at is null) then
            v_note_deal := null;
          end if;
          if num_nonnulls(v_note_lead, v_contact, v_company, v_note_deal) = 0 then
            raise exception 'the task is not linked to a record';
          end if;
        end if;
        -- written by the automation, not by a person: no author (the trigger activities_zz_automation_note clears it
        -- after touch_row, which would set the person who ran the rule by hand)
        insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, company_id, deal_id, created_by)
        values (
          v_org, 'automation_note', v_title,
          jsonb_build_object('automation_id', p_auto.id, 'automation_name', left(p_auto.name, 80)),
          v_note_lead, v_contact, v_company, v_note_deal, null);

      elsif v_type = 'create_quote' then
        -- AUT-02 (rest): a draft quote from a quote template (QUO-04), on the deal or the contact the rule runs on. The
        -- template is read by its id within the rule's business only. The quote is a draft: never sent, no number.
        -- It is written as the server (the session is put aside, as for a create_deal step's copied lines), so a person
        -- who runs the rule by hand gets the same quote as the rule on its own; the VAT mode is the template's (else the
        -- business's). The owner (owner's answer of 26 October 2026, (ב)): the record's owner while an active member who
        -- is not a viewer; else the step's optional owner_id while usable (a fallback); else no owner and the warning
        -- 'the record owner is not usable, the quote has no owner'.
        v_warning := null;
        v_warnings := '{}'::text[];
        if p_entity not in ('deal', 'contact') then
          raise exception 'a quote is made on a deal or a contact';
        end if;
        if (v_record ->> 'deleted_at') is not null then
          raise exception 'the record is in the recycle bin';
        end if;
        if not app.org_has_feature(v_org, 'quotes') then
          raise exception 'quotes are not in the plan';
        end if;
        select t.* into v_template from public.quote_templates t
         where t.organization_id = v_org and t.id::text = (v_action ->> 'template_id');
        if not found then
          raise exception 'the quote template no longer exists';
        end if;
        -- the record's owner first (they know the customer)
        v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        -- the step's chosen owner only when the record's owner is not usable
        if v_user is null and (v_action ->> 'owner_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_user := app.automation_member(v_org, (v_action ->> 'owner_id')::uuid);
        end if;
        -- neither is usable (a chosen owner who is not usable is noted only then, by this same warning)
        if v_user is null then
          v_warnings := v_warnings || 'the record owner is not usable, the quote has no owner'::text;
        end if;
        -- the quote's date as quotes_check sets it (the business's today), valid for 30 days (DEFAULT_VALID_DAYS)
        select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_day
          from public.organizations o where o.id = v_org;
        -- a template with item lines brings its VAT mode (its typed prices are written in it), as applyTemplateToQuote
        v_mode := case when exists (select 1 from public.quote_template_lines tl
                                     where tl.organization_id = v_org and tl.template_id = v_template.id and tl.kind = 'item')
                       then v_template.prices_include_vat
                       else coalesce((select s.prices_include_vat from public.org_document_settings s where s.organization_id = v_org), false) end;
        v_title := btrim(v_name);
        v_title := case when v_title = '' then 'הצעת מחיר' else rtrim(left('הצעת מחיר: ' || v_title, 200)) end;
        v_skipped := 0;
        v_claims := current_setting('request.jwt.claims', true);
        v_claim_sub := current_setting('request.jwt.claim.sub', true);
        if v_claims is not null then
          perform set_config('request.jwt.claims', '', true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', '', true);
        end if;
        begin
          -- quotes_check fills a deal's contact and company, or a contact's company
          insert into public.quotes (organization_id, title, deal_id, contact_id, owner_id, valid_until, prices_include_vat, notes, terms)
          values (v_org, v_title,
                  case when p_entity = 'deal' then p_id end,
                  case when p_entity = 'contact' then p_id end,
                  v_user, v_day + 30, v_mode, v_template.notes, v_template.terms)
          returning id, contact_id, company_id into v_id, v_contact, v_company;

          -- PL-03, as the app prices a product line saved without a price (src/features/quotes/template-server.ts): the
          -- customer's price list (plan flag price_lists): the first that is active and valid today of the quote contact's
          -- own list, that contact's company's, the quote's company's; within it the product's tier with the largest
          -- min_quantity not above the line's quantity; then into the quote's VAT mode at the conversion rate
          -- (app.product_line_price, app.price_list_discounted: the SQL mirrors of RVW-27)
          v_list := null;
          if app.org_has_feature(v_org, 'price_lists') then
            v_contact_list := null;
            v_contact_co := null;
            if v_contact is not null then
              select c.price_list_id, c.company_id into v_contact_list, v_contact_co
                from public.contacts c where c.organization_id = v_org and c.id = v_contact;
            end if;
            select l.id into v_list
              from (values (1, v_contact_list),
                           (2, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_contact_co)),
                           (3, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_company)))
                   as o(n, list_id)
              join public.price_lists l on l.organization_id = v_org and l.id = o.list_id
             where l.is_active
               and (l.valid_from is null or l.valid_from <= v_day)
               and (l.valid_to is null or l.valid_to >= v_day)
             order by o.n
             limit 1;
          end if;
          v_rate := 0;
          if app.org_charges_vat(v_org) is distinct from false then
            v_rate := coalesce(app.vat_rate_at(v_day), 0);
          end if;

          v_pos := 0;
          for v_tline in
            select tl.* from public.quote_template_lines tl
             where tl.organization_id = v_org and tl.template_id = v_template.id
             order by tl.position, tl.created_at, tl.id
          loop
            v_price := v_tline.unit_price_agorot;
            v_source_kind := 'manual';
            v_list_used := null;
            if v_tline.kind = 'item' and v_tline.product_id is not null then
              -- only a product that may still be offered (quote_lines_check judges this for a person only)
              select p.price_agorot, p.vat_kind = 'taxable' and p.price_includes_vat, p.vat_kind
                into v_p_price, v_p_incl, v_p_kind
                from public.products p
               where p.organization_id = v_org and p.id = v_tline.product_id and p.is_active and p.archived_at is null;
              if not found then
                v_skipped := v_skipped + 1;
                continue;
              end if;
              if v_price is null then
                v_source_kind := 'product';
                v_tier_price := null;
                v_tier_bp := null;
                v_tier_incl := null;
                if v_list is not null then
                  select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier_price, v_tier_bp, v_tier_incl
                    from public.price_list_lines t
                   where t.organization_id = v_org and t.price_list_id = v_list and t.product_id = v_tline.product_id
                     and t.min_quantity <= v_tline.quantity
                   order by t.min_quantity desc, t.id
                   limit 1;
                  if v_tier_price is not null then
                    v_p_price := v_tier_price;
                    v_p_incl := v_p_kind = 'taxable' and v_tier_incl;
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  elsif v_tier_bp is not null then
                    v_p_price := app.price_list_discounted(v_p_price, v_tier_bp);
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  end if;
                end if;
                v_price := app.product_line_price(v_p_price, v_p_incl, v_p_kind, v_mode, v_rate);
              end if;
            elsif v_tline.kind = 'group' then
              v_price := 0;
            end if;
            v_pos := v_pos + 1;
            begin
              insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                              unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                              optional_selected, price_source, price_list_id)
              values (v_org, v_id, v_pos, v_tline.kind, v_tline.product_id, v_tline.name, v_tline.description, v_tline.quantity,
                      v_price, v_tline.discount_bp, v_tline.discount_agorot, v_tline.vat_exempt, v_tline.billing, v_tline.is_optional,
                      v_tline.optional_selected, v_source_kind, v_list_used);
            exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
              -- the rules refuse this line today (a plan flag: products, discounts; a constraint): leave it out and count it,
              -- like quote_duplicate. Anything else fails the step, and the quote with it.
              v_skipped := v_skipped + 1;
              v_pos := v_pos - 1;
            end;
          end loop;
        exception when others then
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          raise;
        end;
        if v_claims is not null then
          perform set_config('request.jwt.claims', v_claims, true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', v_claim_sub, true);
        end if;
        if v_skipped > 0 then
          v_warnings := v_warnings || 'some template lines were skipped'::text;
        end if;
        -- COL-05 (owner's answer of 26 October 2026): a customer on hold still gets the quote, with a warning. The rule of
        -- the app's warning at quote creation (CustomerHoldWarning): only with the plan's 'collection' flag; the quote's
        -- contact and its company (quotes_check filled them: the deal's contact and company, else the contact's company);
        -- an active hold (not cleared) on either. The contact's own hold first.
        if app.org_has_feature(v_org, 'collection') then
          if v_contact is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.contact_id = v_contact and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer is on hold'::text;
          end if;
          if v_company is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.company_id = v_company and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer''s company is on hold'::text;
          end if;
        end if;
        v_warning := v_warnings[1];

      elsif v_type = 'send_sms' then
        -- SMS-02: one SMS of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks (consent for marketing, HEB-09, hours, caps); while the pause holds it waits
        -- null, or the warning: 'customer sending is paused' / 'an SMS was already sent today by this rule' (review F4)
        v_warning := app.automation_send_sms(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_email' then
        -- AUT-08: one email of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks; null, or the warning: 'customer sending is paused' / 'an email was already sent
        -- today by this rule' / 'too many emails this hour by the person who pressed'
        v_warning := app.automation_send_email(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_whatsapp' then
        -- (821) א: one WhatsApp of the business's approved Cloud template to the record (a deal: its live contact), an OPS-04
        -- message.send job with a send row marked automatic 'automation', judged by the queue and the composer; null, or the
        -- warning: 'customer sending is paused' / 'a WhatsApp was already sent today by this rule' / the service-only rule's
        -- owner (881) ב, (882) ב: the whole step goes in (its template, its message type and its fields for the variables)
        v_warning := app.automation_send_whatsapp_step(p_auto, p_entity, p_id, v_action);

      elsif v_type = 'call_webhook' then
        -- AUT-09 (owner (779) א): one delivery of the step to ONE existing outgoing webhook destination of the business
        -- (API-04's pipeline: signed, retried, switched off after 24 hours of failures, logged); ids only
        -- (app.automation_call_webhook); a destination that is gone or off, a business that cannot write or a plan without
        -- api_access raises, so the step fails and AUT-06 retries it (so does a busy lock of the rule and record); null, or
        -- the warning 'a call to this destination is already waiting' (the loop guard) or 'too many calls for this record'
        -- (10 an hour per rule and record): nothing queued
        v_warning := app.automation_call_webhook(p_auto, p_entity, p_id,
             case when (v_action ->> 'webhook_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'webhook_id')::uuid end);

      elsif v_type = 'prepare_document' then
        -- DOC-18: a task for the record's owner to issue a document from the deal or the contact; nothing is issued and
        -- nothing reaches the provider (app.automation_prepare_document); null, or the warning 'an open task to prepare this
        -- document already exists'
        v_warning := app.automation_prepare_document(p_auto, p_entity, p_id, v_action ->> 'document_type');

      else
        raise exception 'unknown action';
      end if;

      v_steps := v_steps || jsonb_build_array(
        jsonb_build_object('action', v_type, 'status', 'ok')
        || case when v_type in ('set_lead_status', 'create_task', 'assign_owner', 'create_deal', 'set_field', 'create_quote', 'send_sms', 'send_email', 'send_whatsapp',
                           'prepare_document', 'call_webhook') and v_warning is not null
                then jsonb_build_object('warning', v_warning) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_skipped > 0
                then jsonb_build_object('warning_count', v_skipped) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_warning is not null
                then jsonb_build_object('warnings', to_jsonb(v_warnings)) else '{}'::jsonb end
        || case when v_type = 'assign_owner' and v_warning is not null and v_warning_name is not null
                then jsonb_build_object('warning_name', v_warning_name) else '{}'::jsonb end);
    exception when others then
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', v_type, 'status', 'error', 'error', left(sqlerrm, 300)));
    end;
  end loop;
  return v_steps;
end;
$function$;

-- ----------------------------------------------------------------------------
-- The composer: 021637's body plus (881) ב the collection type, (882) ב the step's fields, (884) ב the meeting link button
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_org public.organizations;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_raw_phone text;
  v_on boolean;
  v_deal_contact uuid;
  v_conn public.integrations;
  v_secret text;
  v_tpl public.whatsapp_cloud_templates;
  v_charge text;
  v_refusal text;
  v_answer jsonb;
  v_last_conn uuid;
  v_from text;
  v_card public.punch_cards;
  v_mrow app.meeting_customer_messages;
  v_meeting public.meetings;
  v_m_contact uuid;
  v_m_lead uuid;
  v_switch boolean;
  v_offset integer;
  v_auto public.automations;
  v_deal uuid;
  v_link jsonb;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j set composed_lease = p_lease where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'whatsapp' then
    -- review (2): every refusal gives the count back
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'not_whatsapp');
  end if;
  select * into v_send from app.whatsapp_sends s
   where s.job_id = p_job and s.organization_id = v_job.organization_id for update;
  if v_send.job_id is null then
    -- review (2): a message an automatic chooser queued on WhatsApp (PKG-03's punch card notice, from a message template):
    -- a Cloud message outside the window needs an approved Meta template, which such a template is not, so nothing is
    -- sent; the count back, and the owners told once a day per template (never silent)
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_send_refused(v_job.organization_id,
                                     case when (v_job.payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (v_job.payload ->> 'template_id')::uuid end,
                                     'whatsapp_unsupported');
    return jsonb_build_object('refused', 'whatsapp_unsupported');
  end if;
  update app.whatsapp_sends s
     set counted_on = coalesce(s.counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                                from public.organizations o where o.id = s.organization_id))
   where s.job_id = p_job;
  select s.counted_on into v_send.counted_on from app.whatsapp_sends s where s.job_id = p_job;

  -- every refusal below (not the waits) gives the count and the job's charge back
  <<judge>>
  begin
    select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
    if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
      v_refusal := 'not_writable';
      exit judge;
    end if;
    if coalesce(app.customer_sending_paused(v_org.id), true) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'whatsapp_inbox'), false) then
      v_refusal := 'feature_off';
      exit judge;
    end if;
    -- review (8): the person who sent it is still an active member who writes (never a viewer); (773) ג an automatic punch
    -- card send has no sender and is judged below as PKG-03's sender; (821) א so are the meeting, collection and automation
    -- sends, each judged below as its own sender
    if v_send.automatic is null and v_send.sent_by is null then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    if v_send.automatic is null and not exists (
         select 1 from public.memberships m
          where m.organization_id = v_org.id and m.user_id = v_send.sent_by and m.status = 'active' and m.role <> 'viewer') then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    -- the record, live, with its CURRENT phone; the send row and the payload name the same record
    v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'lead_id')::uuid end;
    v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then (v_job.payload ->> 'contact_id')::uuid end;
    if num_nonnulls(v_lead, v_contact) <> 1 or v_lead is distinct from v_send.lead_id or v_contact is distinct from v_send.contact_id then
      v_refusal := 'no_customer';
      exit judge;
    end if;
    if v_lead is not null then
      select l.phone_e164, l.phone into v_phone, v_raw_phone
        from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
    else
      select c.phone_e164, c.phone into v_phone, v_raw_phone
        from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
    end if;
    if not found then
      v_refusal := 'record_gone';
      exit judge;
    end if;
    if nullif(btrim(coalesce(v_phone, '')), '') is null then
      v_refusal := 'no_phone';
      exit judge;
    end if;
    -- the number the send check judged (the record's typed phone, normalized)
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      v_refusal := 'address_changed';
      exit judge;
    end if;
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- owner (770) ב: the live verified connection the customer last wrote to, else the business's first; its token's ciphertext
    select * into v_conn from public.integrations i
     where i.organization_id = v_org.id and i.id = app.whatsapp_record_connection(v_org.id, v_lead, v_contact);
    select s.ciphertext into v_secret from app.integration_secrets s
     where s.organization_id = v_org.id and s.integration_id = v_conn.id;
    if v_conn.id is null or v_secret is null then
      v_refusal := 'no_number';
      exit judge;
    end if;
    if v_send.kind = 'text' then
      if v_send.body is null then
        v_refusal := 'unsupported';
        exit judge;
      end if;
      if coalesce(app.whatsapp_window_until(v_org.id, v_lead, v_contact) > now(), false) is not true then
        v_refusal := 'window_closed';
        exit judge;
      end if;
      -- (770) ב and the delta review: the customer's newest inbound message names the connection it came in on and the number
      -- it came from. Free text goes only from that connection (none recorded = refused, fail closed) and only to that
      -- number, while it is still one of the record's own numbers (its phone, or a contact's further phone); else refused
      select w.integration_id, w.from_e164 into v_last_conn, v_from
        from public.whatsapp_messages w
       where w.organization_id = v_org.id and w.direction = 'inbound'
         and ((v_lead is not null and w.lead_id = v_lead) or (v_contact is not null and w.contact_id = v_contact))
       order by w.occurred_at desc, w.id desc
       limit 1;
      if v_last_conn is null or v_last_conn is distinct from v_conn.id then
        v_refusal := 'window_other_connection';
        exit judge;
      end if;
      if v_from is null then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
      if v_from is distinct from v_phone then
        if v_contact is not null and exists (
             select 1 from public.contact_channels ch
              where ch.organization_id = v_org.id and ch.contact_id = v_contact and ch.kind = 'phone' and ch.value_e164 = v_from) then
          v_phone := v_from;
        else
          v_refusal := 'window_other_number';
          exit judge;
        end if;
      end if;
    else
      select * into v_tpl from public.whatsapp_cloud_templates t
       where t.organization_id = v_org.id and t.id = v_send.template_id for share;
      if v_tpl.id is null or v_tpl.status <> 'approved' or v_tpl.category <> v_send.category then
        v_refusal := 'template_not_approved';
        exit judge;
      end if;
      if v_tpl.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_tpl.body) is not null then
        v_refusal := 'marketing_envelope';
        exit judge;
      end if;
      -- (773) ג: PKG-03's FUTURE SENDER: the card re-read by punch_card_id, scoped to the job's business and contact, active,
      -- held or paid for by that contact, not past its last day; the key and the business's switch; the template still
      -- marked; the values filled again from the card now
      if v_send.automatic = 'punch_card' then
        -- review 4: the template still carries the notice's own kind
        if (v_job.payload ->> 'message_type') is distinct from 'punch_card_notice'
           or v_contact is null or v_tpl.punch_card_kind is null
           or v_tpl.punch_card_kind is distinct from v_send.notice_kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- review 6: by the primary key (the payload's id checked first)
        if (v_job.payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_card from public.punch_cards c
           where c.organization_id = v_org.id and c.id = (v_job.payload ->> 'punch_card_id')::uuid;
        end if;
        if v_card.id is null or v_card.status <> 'active'
           or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact)
           or (v_card.expires_on is not null
               and v_card.expires_on < (now() at time zone app.intake_zone(v_org.timezone))::date) then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
          v_refusal := 'messages_off';
          exit judge;
        end if;
        v_send.variables := app.punch_card_whatsapp_values(v_org.id, v_card.id, v_contact, v_send.notice_kind, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      -- (821) א: CAL-12's FUTURE SENDER (the SMS composer's rule): the queued row by job_id, the meeting re-read FOR KEY SHARE,
      -- still planned, not a block, at the queued start, in the future, with the same customer; the key and the business's
      -- switch of that kind; the template still marked with the send's kind; the values filled again now
      if v_send.automatic = 'meeting' then
        select * into v_mrow from app.meeting_customer_messages r where r.job_id = p_job and r.organization_id = v_org.id;
        if v_mrow.meeting_id is null or (v_job.payload ->> 'message_type') is distinct from 'meeting_reminder'
           or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
          v_refusal := 'meeting_changed';
          exit judge;
        end if;
        select * into v_meeting from public.meetings m
         where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
        -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead
        select mt.contact_id, mt.lead_id into v_m_contact, v_m_lead
          from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
                 where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
                union all
                select null, l.id from public.leads l
                 where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
                   and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                      and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
        if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
           or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
           or v_m_contact is distinct from v_contact or v_m_lead is distinct from v_lead then
          v_refusal := 'meeting_changed';
          exit judge;
        end if;
        select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
          into v_switch from public.org_message_settings s where s.organization_id = v_org.id;
        if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_switch, false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if v_tpl.automatic_kind is null or v_tpl.automatic_kind is distinct from v_send.notice_kind
           or v_send.notice_kind is distinct from 'meeting_' || v_mrow.kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        v_send.variables := app.whatsapp_meeting_values(v_org.id, v_meeting.id, v_contact, v_lead, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      elsif v_send.automatic = 'collection' then
        -- COL-07's FUTURE SENDER: the stage row this job is, app.collection_customer_refusal with the stage's offset
        if (v_job.payload ->> 'message_type') is distinct from 'collection'
           or coalesce(v_job.payload ->> 'collection_document_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_refusal := 'document_changed';
          exit judge;
        end if;
        select r.offset_days into v_offset from app.collection_reminders_sent r
         where r.organization_id = v_org.id and r.customer_job_id = p_job
           and r.document_id = (v_job.payload ->> 'collection_document_id')::uuid;
        if not found then
          v_refusal := 'document_changed';
          exit judge;
        end if;
        v_refusal := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
        if v_refusal is not null then
          exit judge;
        end if;
        if v_tpl.automatic_kind is distinct from 'collection_reminder' or v_send.notice_kind is distinct from 'collection_reminder' then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        v_send.variables := app.whatsapp_collection_values(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact,
                                                           v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      elsif v_send.automatic = 'automation' then
        -- the automation step's sender: the rule still in the business, the service-only rule of its own trigger judged
        -- again (the run's chain was judged when the step queued it), the payload's type matching the category, a template
        -- the system does not send itself; the values filled again now
        if (v_job.payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_auto from public.automations a
           where a.organization_id = v_org.id and a.id = (v_job.payload ->> 'automation_id')::uuid;
        end if;
        if v_auto.id is null then
          v_refusal := 'automation_gone';
          exit judge;
        end if;
        if v_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned', 'recurring_charge_failed', 'recurring_charge_failed_final')
           and v_tpl.category <> 'utility' then
          v_refusal := 'service_only';
          exit judge;
        end if;
        -- owner (881) ב: a utility template goes as 'requested_document' or 'collection' (the builder's choice), a marketing
        -- one as 'marketing'
        if not coalesce((v_job.payload ->> 'message_type') = any
                          (case when v_tpl.category = 'utility' then array['requested_document', 'collection']
                                when v_tpl.category = 'marketing' then array['marketing'] end), false)
           or v_tpl.punch_card_kind is not null or v_tpl.automatic_kind is not null or v_tpl.variables > 3 then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- (881) ב: a collection message needs the plan keys collection needs, judged again now
        if (v_job.payload ->> 'message_type') = 'collection'
           and not (coalesce(app.org_has_feature(v_org.id, 'collection'), false)
                    and coalesce(app.org_has_feature(v_org.id, 'documents'), false)
                    and coalesce(app.org_has_feature(v_org.id, 'payments'), false)) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        -- owner (896) ב: a collection message goes only while the customer has an active debt document with a balance NOW
        -- (BAL-02's customer, app.customer_open_documents, read as the server); else refused, the usage and charge given back
        if (v_job.payload ->> 'message_type') = 'collection' then
          if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            v_deal := (v_job.payload ->> 'deal_id')::uuid;
          end if;
          if not app.whatsapp_collection_has_debt(v_org.id, v_contact, v_lead, v_deal) then
            -- the failed message row on the timeline says "לא נשלחה: אין ללקוח חוב פתוח." (one entry, no system line here)
            v_refusal := 'no_open_debt';
            exit judge;
          end if;
        end if;
        if (v_job.payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_deal := (v_job.payload ->> 'deal_id')::uuid;
        end if;
        -- owner (882) ב: the step's own field for each variable (none = the fixed order)
        v_send.variables := app.whatsapp_automation_field_values(v_org.id, v_contact, v_lead, v_deal, v_tpl.variables,
                                                                 v_send.variable_fields, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'unfilled_field';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      -- owner (884) ב: a template with the meeting link button goes only as the automatic meeting message (nothing else
      -- fills the link)
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables
         or (v_tpl.meeting_link_button and v_send.automatic is distinct from 'meeting') then
        v_refusal := 'template_changed';
        exit judge;
      end if;
    end if;
    -- consent again on the number the message goes to (review of 15 December 2026: judged after the free text's number): a service category (free text the customer opened, utility, authentication) is refused
    -- only on the blocklist or an erasure block; marketing needs no opt-out and a recorded grant (cannot check = refused)
    if v_send.category <> 'marketing' then
      v_on := app.consent_service_blocked(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_blocked';
        exit judge;
      end if;
    else
      v_on := app.consent_suppressed(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_suppressed';
        exit judge;
      elsif app.consent_granted(v_org.id, 'whatsapp', v_phone) is not true then
        v_refusal := 'consent_missing';
        exit judge;
      end if;
    end if;
    -- 24 hours of waiting for the wallet: refused
    if v_send.balance_wait_since is not null and v_send.balance_wait_since < now() - interval '24 hours' then
      v_refusal := 'whatsapp_balance_expired';
      exit judge;
    end if;
  end judge;

  if v_refusal is not null then
    -- as SMS: every refusal but 'stale' gives the count back ('paused' too: the next try is counted again)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', v_refusal);
  end if;

  -- WA-06: the charge, idempotent per job (a later try of a charged job charges nothing again)
  v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  if v_charge in ('no_balance', 'no_room') then
    -- as SMS-06's balance wait: the count and the rate slot back, the attempt not counted, tried again in 15 minutes
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_rate_give_back(v_org.id, 'whatsapp', date_trunc('minute', now()));
    -- review (8): a cap waiter, so the owners' "cancel the waiting" (public.message_cancel_waiting) takes it
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:whatsapp_balance',
                          cap_wait = 'whatsapp_balance'
     where j.id = p_job;
    update app.whatsapp_sends s set balance_wait_since = coalesce(s.balance_wait_since, now()) where s.job_id = p_job;
    return jsonb_build_object('refused', 'whatsapp_balance');
  elsif v_charge is not null then
    -- no customer price (or an unknown category): never sent (fail closed)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'no_price');
  end if;
  -- RVW-212 (c): a charge taken again after a give-back (refunded_at set) is stamped now; a later try of a job still
  -- charged (app.whatsapp_balance_charge charged nothing again) keeps the time of its charge
  update app.whatsapp_sends s
     set balance_wait_since = null,
         charged_at = case when s.charged_at is null or s.refunded_at is not null then now() else s.charged_at end,
         refunded_at = null
   where s.job_id = p_job;

  -- owner (884) ב: a meeting message whose template carries the link button gets the customer's CAL-10b change or cancel
  -- link, minted last (after every refusal and the charge) through the SMS composer's path, public.meeting_reminder_link
  -- (the meeting judged again, the business's public pages open; a new token replaces the customer's earlier link); its
  -- token is the button's dynamic suffix. A refusal there sends nothing and gives the count and the charge back
  if v_send.kind = 'template' and v_send.automatic = 'meeting' and v_tpl.meeting_link_button then
    v_link := public.meeting_reminder_link(p_job, p_lease);
    if v_link ? 'refused' or coalesce(v_link ->> 'token', '') !~ '^[0-9a-f]{64}$' then
      perform app.whatsapp_usage_give_back(p_job);
      return jsonb_build_object('refused', 'link_refused');
    end if;
  end if;
  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables))
         || case when v_link is not null then jsonb_build_object('button_url_suffix', v_link ->> 'token') else '{}'::jsonb end;
end;
$$;

revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- A person's card send: 021637's body; (884) ב a template with the meeting link button is refused
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_send_enqueue(p_org uuid, p_kind text, p_record uuid, p_text text, p_template uuid,
                                                     p_variables text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_team uuid;
  v_deleted timestamptz;
  v_lead uuid;
  v_contact uuid;
  v_c_owner uuid;
  v_c_team uuid;
  v_c_deleted timestamptz;
  v_phone text;
  v_tpl public.whatsapp_cloud_templates;
  v_category text;
  v_vars text[];
  v_balance app.whatsapp_balances;
  v_payload jsonb;
  v_job uuid;
begin
  if v_user is null or p_org is null or p_record is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('lead', 'contact', 'deal') then
    raise exception 'unknown record type' using errcode = 'P0001', hint = 'whatsapp_send:kind';
  end if;
  -- (761) א the card rule: a member who may write (never a viewer or a support session) in a writable business
  if not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501', hint = 'whatsapp_send:not_permitted';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false) then
    raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
  end if;

  if p_kind = 'lead' then
    select l.owner_id, l.team_id, l.deleted_at, l.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.leads l where l.organization_id = p_org and l.id = p_record;
    v_lead := p_record;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_owner, v_team, v_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = p_record;
    v_contact := p_record;
  else
    select d.owner_id, d.team_id, d.deleted_at, d.contact_id into v_owner, v_team, v_deleted, v_contact
      from public.deals d where d.organization_id = p_org and d.id = p_record;
  end if;
  if not found or v_deleted is not null or not app.record_email_readable(p_org, p_kind, p_record, v_owner, v_team) then
    raise exception 'record not found' using errcode = 'P0001', hint = 'whatsapp_send:not_found';
  end if;
  if p_kind = 'deal' then
    if v_contact is null then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
    select c.owner_id, c.team_id, c.deleted_at, c.phone_e164 into v_c_owner, v_c_team, v_c_deleted, v_phone
      from public.contacts c where c.organization_id = p_org and c.id = v_contact;
    if not found or v_c_deleted is not null
       or not app.record_email_readable(p_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact' using errcode = 'P0001', hint = 'whatsapp_send:no_contact';
    end if;
  end if;
  if nullif(btrim(coalesce(v_phone, '')), '') is null then
    raise exception 'the record has no phone' using errcode = 'P0001', hint = 'whatsapp_send:no_phone';
  end if;
  if app.whatsapp_send_connection(p_org) is null then
    raise exception 'no connected WhatsApp number' using errcode = 'P0001', hint = 'whatsapp_send:no_number';
  end if;

  if (p_text is null) = (p_template is null) then
    raise exception 'a text or a template' using errcode = 'P0001', hint = 'whatsapp_send:content';
  end if;
  if p_text is not null then
    if not app.whatsapp_text_ok(p_text) then
      raise exception 'the text is empty or too long' using errcode = 'P0001', hint = 'whatsapp_send:text';
    end if;
    if coalesce(app.whatsapp_window_until(p_org, v_lead, v_contact) > now(), false) is not true then
      raise exception 'the customer''s 24-hour window is closed' using errcode = 'P0001', hint = 'whatsapp_send:window_closed';
    end if;
    v_category := 'service';
  else
    select * into v_tpl from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_template;
    if not found or v_tpl.status <> 'approved' then
      raise exception 'the template is not approved' using errcode = 'P0001', hint = 'whatsapp_send:template';
    end if;
    -- owner (884) ב: a template with the meeting link button is sent only as the automatic meeting message (nothing here
    -- fills the link)
    if v_tpl.meeting_link_button then
      raise exception 'the template is a meeting message' using errcode = 'P0001', hint = 'whatsapp_send:template_button';
    end if;
    v_vars := coalesce(p_variables, '{}'::text[]);
    if cardinality(v_vars) <> v_tpl.variables
       or exists (select 1 from unnest(v_vars) x where not app.whatsapp_variable_ok(x)) then
      raise exception 'the template''s values are missing or invalid' using errcode = 'P0001', hint = 'whatsapp_send:variables';
    end if;
    v_vars := array(select btrim(x) from unnest(v_vars) with ordinality u(x, n) order by n);
    v_category := v_tpl.category;
  end if;

  -- at most 60 a person an hour across every business, counted under a lock of the person so two tabs cannot pass it together
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_send:' || v_user::text, 0));
  -- (821) א review (1): the person's button-pressed automation WhatsApp messages count too (app.whatsapp_sent_last_hour)
  if app.whatsapp_sent_last_hour(v_user) >= app.whatsapp_send_hourly_limit() then
    raise exception 'too many WhatsApp messages this hour' using errcode = 'P0001', hint = 'whatsapp_send:rate';
  end if;

  -- WA-06: the wallet loaded and the category priced (judged after every other refusal; the charge itself is the composer's)
  select * into v_balance from app.whatsapp_balances b where b.organization_id = p_org;
  if v_balance.organization_id is null or v_balance.loaded_at is null then
    raise exception 'no WhatsApp balance' using errcode = 'P0001', hint = 'whatsapp_balance:none';
  end if;
  if not exists (select 1 from app.whatsapp_prices p where p.category = v_category and p.price_agorot is not null) then
    raise exception 'no price for the category' using errcode = 'P0001', hint = 'whatsapp_balance:no_price';
  end if;

  v_payload := jsonb_build_object('channel', 'whatsapp',
                                  'message_type', case when v_category = 'marketing' then 'marketing' else 'requested_document' end,
                                  'sent_by_user_id', v_user)
               || case when p_kind = 'lead' then jsonb_build_object('lead_id', p_record)
                       else jsonb_build_object('contact_id', v_contact) end
               || case when p_kind = 'deal' then jsonb_build_object('deal_id', p_record) else '{}'::jsonb end;
  v_job := app.enqueue_job(p_org, 'message.send', v_payload, null);
  insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, deal_id, kind, body, template_id, variables,
                                  category, sent_by)
  values (v_job, p_org, v_lead, case when v_lead is null then v_contact end, case when p_kind = 'deal' then p_record end,
          case when p_text is not null then 'text' else 'template' end,
          case when p_text is not null then btrim(p_text) end, p_template, case when p_template is not null then v_vars end,
          v_category, v_user);
  return jsonb_build_object('job_id', v_job, 'paused', coalesce(app.customer_sending_paused(p_org), false));
end;
$$;
revoke all on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) from public, anon, authenticated;
grant execute on function app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[]) to authenticated;

-- ----------------------------------------------------------------------------
-- The templates' guard: 021637's body; the button is content, and (884) ב its rule
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_cloud_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.meta_template_id := null;
    new.submitted_at := null;
    new.decided_at := null;
    new.created_by := auth.uid();
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_cloud_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.whatsapp_cloud_templates t where t.organization_id = new.organization_id) >= 100 then
      raise exception 'too many WhatsApp templates' using errcode = 'P0001', hint = 'whatsapp_cloud_templates:max';
    end if;
  elsif (new.name, new.language, new.category, new.body, new.meeting_link_button, new.button_text)
       is distinct from (old.name, old.language, old.category, old.body, old.meeting_link_button, old.button_text) then
    -- a person's change of the content (the server changes only the status columns): a draft or a rejected template only
    if old.status not in ('draft', 'rejected') then
      raise exception 'a submitted template is not changed' using errcode = 'P0001', hint = 'whatsapp_template:locked';
    end if;
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.decided_at := null;
    new.submitted_at := null;
  end if;
  -- owner (884) ב: the meeting link button's text, trimmed; none without the button
  new.button_text := case when coalesce(new.meeting_link_button, false) then nullif(btrim(coalesce(new.button_text, '')), '') end;
  new.variables := app.whatsapp_template_variables(new.body);
  if new.variables < 0 then
    raise exception 'the template''s variables are not numbered 1, 2, 3' using errcode = 'P0001', hint = 'whatsapp_template:variables';
  end if;
  -- review (1): a marketing template carries the spam law's envelope, judged on every new or changed content
  if new.category = 'marketing'
     and (tg_op = 'INSERT' or (new.name, new.language, new.category, new.body, new.meeting_link_button, new.button_text)
       is distinct from (old.name, old.language, old.category, old.body, old.meeting_link_button, old.button_text))
     and app.whatsapp_marketing_envelope_problem(new.body) is not null then
    raise exception 'a marketing template needs its envelope' using errcode = 'P0001', hint = 'whatsapp_template:marketing_envelope';
  end if;
  -- PKG-03 (773) ג: a template marked as the business's punch card notice is a utility template with exactly 3 variables
  -- ({{1}} first name, {{2}} card name, {{3}} entries left or the last day), judged on a new mark and on every change of the
  -- content of a marked template
  if new.punch_card_kind is not null
     and (tg_op = 'INSERT' or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body, new.meeting_link_button, new.button_text)
       is distinct from (old.name, old.language, old.category, old.body, old.meeting_link_button, old.button_text))
     and (new.category <> 'utility' or new.variables <> 3) then
    raise exception 'a punch card template is a utility template with 3 variables' using errcode = 'P0001', hint = 'whatsapp_template:punch_card';
  end if;
  -- (821) א: a template marked as an automatic message (CAL-12's meeting messages, COL-07's collection reminder) is a utility
  -- template with exactly 3 variables, and never carries the punch card mark too; judged on a new mark and on every change of
  -- the content or of either mark
  if new.automatic_kind is not null
     and (tg_op = 'INSERT' or new.automatic_kind is distinct from old.automatic_kind
          or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body, new.meeting_link_button, new.button_text)
       is distinct from (old.name, old.language, old.category, old.body, old.meeting_link_button, old.button_text))
     and (new.category <> 'utility' or new.variables <> 3 or new.punch_card_kind is not null) then
    raise exception 'an automatic template is a utility template with 3 variables' using errcode = 'P0001', hint = 'whatsapp_template:automatic';
  end if;
  -- owner (884) ב: a template may carry ONE URL button whose address ends in the customer's CAL-10b change or cancel link
  -- (Meta's dynamic suffix {{1}} = the link's token, minted at send time by public.meeting_reminder_link). Only a utility
  -- template, with a text of 1..25 characters and no control character, never a punch card notice or a collection reminder
  -- (nothing fills the link there); judged on a new or changed content and on a change of either mark
  if coalesce(new.meeting_link_button, false)
     and (tg_op = 'INSERT' or new.automatic_kind is distinct from old.automatic_kind
          or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body, new.meeting_link_button, new.button_text)
             is distinct from (old.name, old.language, old.category, old.body, old.meeting_link_button, old.button_text))
     and (new.category <> 'utility' or new.button_text is null or char_length(new.button_text) > 25
          -- review: no control, bidi, zero-width or other invisible character (the sign-up emails' class)
          or new.button_text ~ app.signup_invisible_class() or new.punch_card_kind is not null
          or new.automatic_kind is not distinct from 'collection_reminder') then
    raise exception 'a meeting link button goes on a utility template of a meeting message' using errcode = 'P0001',
      hint = 'whatsapp_template:button';
  end if;
  return new;
end;
$$;
revoke all on function app.whatsapp_cloud_templates_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- public.meeting_reminder_link: 021196's body; (884) ב also a WhatsApp meeting send whose template carries the button
-- ----------------------------------------------------------------------------
create or replace function public.meeting_reminder_link(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.meeting_customer_messages;
  v_meeting public.meetings;
  v_contact uuid;
  v_lead uuid;
  v_token text;
  v_hash text;
begin
  select * into v_job from app.jobs j where j.id = p_job for share;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  select * into v_row from app.meeting_customer_messages r
   where r.job_id = v_job.id and r.organization_id = v_job.organization_id;
  if v_row.meeting_id is null or (v_job.payload ->> 'meeting_id') is distinct from v_row.meeting_id::text then
    return jsonb_build_object('refused', 'not_a_meeting_message');
  end if;
  select * into v_meeting from public.meetings m
   where m.organization_id = v_row.organization_id and m.id = v_row.meeting_id
   for key share;
  select mt.contact_id, mt.lead_id into v_contact, v_lead
    from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
           where c.organization_id = v_meeting.organization_id and c.id = v_meeting.contact_id and c.deleted_at is null
          union all
          select null, l.id from public.leads l
           where l.organization_id = v_meeting.organization_id and l.id = v_meeting.lead_id and l.deleted_at is null
             and not exists (select 1 from public.contacts c
                              where c.organization_id = v_meeting.organization_id and c.id = v_meeting.contact_id
                                and c.deleted_at is null)) mt;
  -- a row the meeting's change marked replaced is a message that no longer describes it
  if v_row.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
     or v_meeting.starts_at <> v_row.starts_at
     or v_meeting.starts_at <= now()
     or (v_job.payload ->> 'contact_id') is distinct from v_contact::text
     or (v_job.payload ->> 'lead_id') is distinct from v_lead::text then
    return jsonb_build_object('refused', 'meeting_changed');
  end if;
  if not app.org_writable(v_meeting.organization_id) or not app.org_public_pages_open(v_meeting.organization_id)
     or not coalesce(app.org_has_feature(v_meeting.organization_id, 'meeting_reminders'), false) then
    return jsonb_build_object('refused', 'business');
  end if;
  -- only a message whose template carries the link (a mint replaces the customer's earlier link); owner (884) ב: or a
  -- WhatsApp meeting message (its send row marked automatic 'meeting') whose Cloud template carries the meeting link button
  if not exists (select 1 from public.message_templates t
                  where t.organization_id = v_meeting.organization_id and t.id::text = (v_job.payload ->> 'template_id')
                    and (strpos(coalesce(t.subject, ''), '{קישור}') > 0 or strpos(t.body, '{קישור}') > 0))
     and not exists (select 1 from app.whatsapp_sends s
                       join public.whatsapp_cloud_templates w on w.organization_id = s.organization_id and w.id = s.template_id
                      where s.job_id = v_job.id and s.organization_id = v_job.organization_id
                        and (v_job.payload ->> 'channel') = 'whatsapp' and s.automatic = 'meeting' and w.meeting_link_button) then
    return jsonb_build_object('refused', 'no_link_field');
  end if;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');
  -- one row per meeting; a meeting set by staff has no page: its own id scopes the link's limits (see the header). A new
  -- token clears the earlier confirmation.
  insert into app.booking_manage_links as l (token_hash, organization_id, meeting_id, page_id)
  values (v_hash, v_meeting.organization_id, v_meeting.id, v_meeting.id)
  on conflict (meeting_id) do update set token_hash = excluded.token_hash, created_at = now(), confirmed_at = null;
  return jsonb_build_object('token', v_token);
end;
$$;
revoke all on function public.meeting_reminder_link(uuid, uuid) from public, anon, authenticated;
grant execute on function public.meeting_reminder_link(uuid, uuid) to service_role;
