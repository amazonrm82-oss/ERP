-- =============================================================================
-- Contact merge: the kept contact's old primary phone or email is kept (backlog 15, CON-01 follow-up)
-- =============================================================================
-- Until now, when a person merging two contacts picked the duplicate's primary phone or email, the kept contact's own
-- primary value was overwritten by the pick and lost: app.merge_contact_channels_move (0109) only looks at the kept row
-- as it is after the picks, so the old value was neither on the row nor among its further phones and emails.
--
-- * app.merge_keep_old_primary(org, keep, old) (definer, no grants; called only by public.merge_records, which has
--   checked the rights first) is handed the kept row as it was BEFORE the picks (merge_records' v_keep). When the
--   primary phone (by phone_e164) or the primary email (trimmed, lower case) changed, the old value becomes a further
--   phone / email of the kept contact in public.contact_channels: the value as typed (an email lower-cased), its old
--   type as the label (phone_type / email_type, else 'other'), after the kept contact's last position (at most 1000).
--   The same shape rules as 0109's copy of the duplicate's primary ones apply (a phone with a normalized number, 1..254
--   characters; an email that looks like one, no spaces, at most 254). A value the kept contact already has as a further
--   one is skipped (contact_channels_once, on conflict do nothing). It is an insert only, so nothing here needs to be
--   pasted by hand.
-- * It runs right after the picks' update and before app.merge_move_links, so the duplicate's further phone or email
--   holding that same old value is then skipped by app.merge_contact_channels_move (the kept contact has it) and goes
--   with the duplicate: the value appears once.
-- * The new row is audited like any further phone or email (entity contacts, extra_phone / extra_email) through the
--   existing contact_channels audit trigger, with the merging person as actor.
-- * Leads have no further phones or emails (CON-01 is contacts only): a lead merge that picks the duplicate's phone or
--   email still replaces the kept lead's value, and (owner (885) ב) the old value is written on the kept lead's
--   timeline as one `system` entry (below). Companies are unchanged.
-- * public.merge_records is 021443's body (as 021443 wrote it) plus the marked lines; app.scheduled_no_activity
--   (021490's body), app.automation_run_facts and app.automation_event_still_holds (021614's bodies) plus the new kind.
-- Every statement is safe to run twice.

create or replace function app.merge_keep_old_primary(p_org uuid, p_keep uuid, p_old jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_keep public.contacts%rowtype;
  v_next integer;
begin
  select * into v_keep from public.contacts c where c.organization_id = p_org and c.id = p_keep;
  if v_keep.id is null or p_old is null then
    return;
  end if;

  select coalesce(max(ch.position), -1) + 1 into v_next
    from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_keep;

  insert into public.contact_channels (organization_id, contact_id, kind, label, value, position)
  select p_org, p_keep, x.kind, x.label, x.value, least(v_next + (row_number() over (order by x.ord))::integer - 1, 1000)
    from (
      select 0 as ord, 'phone' as kind,
             case when p_old ->> 'phone_type' in ('mobile', 'work', 'home', 'other') then p_old ->> 'phone_type' else 'other' end as label,
             btrim(p_old ->> 'phone') as value
       where p_old ->> 'phone_e164' is not null
         and char_length(btrim(p_old ->> 'phone')) between 1 and 254
         and (p_old ->> 'phone_e164') is distinct from v_keep.phone_e164
      union all
      select 1, 'email',
             case when p_old ->> 'email_type' in ('work', 'home', 'other') then p_old ->> 'email_type' else 'other' end,
             lower(btrim(p_old ->> 'email'))
       where lower(btrim(p_old ->> 'email')) like '_%@_%._%' and btrim(p_old ->> 'email') !~ '[[:space:]]'
         and char_length(btrim(p_old ->> 'email')) <= 254
         and lower(btrim(p_old ->> 'email')) is distinct from lower(btrim(v_keep.email))
    ) x
  on conflict do nothing;
end;
$$;
revoke all on function app.merge_keep_old_primary(uuid, uuid, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Owner (885) ב: a lead merge writes the kept lead's old primary phone / email on its timeline
-- ----------------------------------------------------------------------------
-- app.merge_lead_old_primary(org, keep, merge, old) (definer, no grants; called only by public.merge_records after its
-- rights checks) is handed the kept lead as it was before the picks. When a pick replaced its primary phone (by
-- phone_e164, the old one non-empty) or email (trimmed, lower case, the old one non-empty), one `system` entry is written
-- on the kept lead: "טלפון קודם: … / אימייל קודם: …" (only the parts that changed), metadata {kind: 'merge_old_primary',
-- lead_id: the kept lead, from_lead_id: the duplicate, fields}; the values are in the body only, never in metadata. No
-- author (activities_zz_merge_old_primary_author). A person never writes, changes or removes it
-- (app.activities_merge_old_primary_guard, hint `activity:merge_old_primary`, record_link_removed's pattern). It is
-- neither contact (type system) nor activity: app.scheduled_no_activity, app.automation_run_facts and
-- app.automation_event_still_holds skip its kind beside record_link_removed (their latest bodies, 021490 / 021614,
-- plus that one word). Privacy erasure: purging the lead removes its own entries (app.purge_links); an entry a later
-- merge moved to another lead is neutralised by trigger audit_log_merge_old_primary_erase, which answers the `erase`
-- audit entry app.audit_erase_core writes for a lead (PRK-02's pattern): every such entry whose lead_id or from_lead_id
-- is the erased lead gets a neutral body and loses `fields`, and its own audit entries become {"erased": true}.
create or replace function app.merge_lead_old_primary(p_org uuid, p_keep uuid, p_merge uuid, p_old jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_keep public.leads%rowtype;
  v_parts text[] := '{}';
  v_fields text[] := '{}';
begin
  select * into v_keep from public.leads l where l.organization_id = p_org and l.id = p_keep;
  if v_keep.id is null or p_old is null then
    return;
  end if;
  if nullif(btrim(coalesce(p_old ->> 'phone', '')), '') is not null
     and coalesce(p_old ->> 'phone_e164', btrim(p_old ->> 'phone'))
         is distinct from coalesce(v_keep.phone_e164, nullif(btrim(coalesce(v_keep.phone, '')), '')) then
    v_parts := v_parts || ('טלפון קודם: ' || left(btrim(p_old ->> 'phone'), 254));
    v_fields := v_fields || 'phone'::text;
  end if;
  if nullif(btrim(coalesce(p_old ->> 'email', '')), '') is not null
     and lower(btrim(p_old ->> 'email')) is distinct from lower(nullif(btrim(coalesce(v_keep.email, '')), '')) then
    v_parts := v_parts || ('אימייל קודם: ' || left(lower(btrim(p_old ->> 'email')), 254));
    v_fields := v_fields || 'email'::text;
  end if;
  if cardinality(v_parts) = 0 then
    return;
  end if;
  insert into public.activities (organization_id, type, body, metadata, lead_id, created_by)
  values (p_org, 'system', array_to_string(v_parts, ' / '),
          jsonb_build_object('kind', 'merge_old_primary', 'lead_id', p_keep, 'from_lead_id', p_merge,
                             'fields', to_jsonb(v_fields)),
          p_keep, null);
end;
$$;
revoke all on function app.merge_lead_old_primary(uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function app.activities_merge_old_primary_guard() returns trigger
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
  if tg_op in ('UPDATE', 'DELETE') and coalesce(old.metadata ->> 'kind', '') = 'merge_old_primary' then
    raise exception 'an old phone or email kept by a merge is history' using errcode = '42501', hint = 'activity:merge_old_primary';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and coalesce(new.metadata ->> 'kind', '') = 'merge_old_primary' then
    raise exception 'only the server writes an old phone or email entry' using errcode = '42501', hint = 'activity:merge_old_primary';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function app.activities_merge_old_primary_guard() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_old_primary_guard before insert or update or delete on public.activities
  for each row execute function app.activities_merge_old_primary_guard();

-- the entry has no author (touch_row would name the person who merged)
create or replace function app.activities_merge_old_primary_author() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_by := null;
  return new;
end;
$$;
revoke all on function app.activities_merge_old_primary_author() from public, anon, authenticated, service_role;

create or replace trigger activities_zz_merge_old_primary_author before insert on public.activities
  for each row when (new.type = 'system' and new.metadata ->> 'kind' = 'merge_old_primary')
  execute function app.activities_merge_old_primary_author();

create or replace function app.merge_old_primary_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with erased as (
    update public.activities a
       set body = 'פרטי קשר קודמים נמחקו (מחיקת פרטיות)',
           metadata = (a.metadata - 'fields') || jsonb_build_object('erased', true)
     where a.organization_id = new.organization_id and a.type = 'system'
       and a.metadata ->> 'kind' = 'merge_old_primary'
       and (a.metadata ->> 'lead_id' = new.entity_id::text or a.metadata ->> 'from_lead_id' = new.entity_id::text)
    returning a.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  if cardinality(v_ids) > 0 then
    update public.audit_log l set changes = '{"erased": true}'::jsonb
     where l.organization_id = new.organization_id and l.entity_type = 'activities' and l.entity_id = any (v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.merge_old_primary_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_merge_old_primary_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type = 'leads' and new.entity_id is not null)
  execute function app.merge_old_primary_erase();

-- the kind is neither activity: app.scheduled_no_activity (021490's body), app.automation_run_facts and
-- app.automation_event_still_holds (021614's bodies), each plus 'merge_old_primary' beside record_link_removed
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
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary''))), t.created_at)%s) as last_at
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
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary''))),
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
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned'', ''whatsapp_previous_lead'', ''merge_old_primary''))),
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

-- merges (021443's body plus the marked lines): the old primary phone or email of the kept contact is kept
CREATE OR REPLACE FUNCTION public.merge_records(p_org uuid, p_type text, p_keep uuid, p_merge uuid, p_picks jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_table   text;
  v_keep    jsonb;
  v_merge   jsonb;
  v_allowed text[] := app.merge_columns(p_type);
  v_col     text;
  v_cols    text[];
  v_name    text;
  v_new_name text;
begin
  if v_allowed is null then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  if p_keep = p_merge then
    raise exception 'a record cannot be merged with itself' using errcode = '22023';
  end if;
  v_table := case p_type when 'lead' then 'leads' when 'contact' then 'contacts' else 'companies' end;
  execute format('select to_jsonb(t) from public.%I t where organization_id = $1 and id = $2 and deleted_at is null', v_table)
    into v_keep using p_org, p_keep;
  execute format('select to_jsonb(t) from public.%I t where organization_id = $1 and id = $2 and deleted_at is null', v_table)
    into v_merge using p_org, p_merge;
  if v_keep is null or v_merge is null
     or not app.org_writable(p_org)
     or not app.can_edit_record(p_org, (v_keep ->> 'owner_id')::uuid, (v_keep ->> 'team_id')::uuid)
     or not app.can_delete_record(p_org, (v_merge ->> 'owner_id')::uuid, (v_merge ->> 'team_id')::uuid)
     -- PRM-03 (review M1): the kept record in the caller's edit scope, the duplicate in their delete scope
     or not app.my_record_edit_ok(p_org, p_type, (v_keep ->> 'owner_id')::uuid, (v_keep ->> 'team_id')::uuid,
                                  (v_keep ->> 'created_by')::uuid, null)
     or not app.role_scope_covers(p_org, p_type, 'delete', (v_merge ->> 'owner_id')::uuid, (v_merge ->> 'team_id')::uuid,
                                  (v_merge ->> 'created_by')::uuid) then
    raise exception 'not found or not permitted' using errcode = '42501';
  end if;
  if p_type = 'lead' and v_keep ->> 'converted_at' is not null and v_merge ->> 'converted_at' is not null then
    raise exception 'both leads were converted' using errcode = 'P0001', hint = 'merge:both_converted';
  end if;

  -- owner (593) ב (review of 021423): a company merge moves the duplicate's contacts to the kept company
  -- (app.merge_move_links, as the server); when either company has a price list and the duplicate has any contact (in
  -- the bin too), that move needs the right of a person's link (app.is_admin or app.can_edit_catalog)
  if p_type = 'company'
     and (app.company_has_price_list(p_org, p_keep) or app.company_has_price_list(p_org, p_merge))
     and exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_merge)
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors move contacts to or from a company with a price list'
      using errcode = 'P0001', hint = 'contact:company_price_list';
  end if;

  -- the fields picked from the duplicate (an owner comes with their team), judged by a person's rules and written in one
  -- update, so columns that are checked together (payment_terms + payment_days) are judged together (RVW-26)
  select coalesce(array_agg(key order by key), '{}') into v_cols
    from jsonb_each_text(coalesce(p_picks, '{}'::jsonb)) where value = 'merge';
  foreach v_col in array v_cols loop
    if not v_col = any (v_allowed) then
      raise exception 'field % cannot be merged', v_col using errcode = '22023';
    end if;
  end loop;
  if cardinality(v_cols) > 0 then
    perform app.merge_pick_check(p_org, p_type, v_keep, v_merge, v_cols);
  end if;

  -- delta review of 021424 (after the picks' own rules, so a refused pick keeps its own hint): a company merge deletes the duplicate (app.merge_delete_duplicate) and may pick its name, as
  -- the server, so companies_zz_price_list_name does not judge it; the same rule is applied here to both companies: without
  -- the right, the duplicate must have no price list, a listed kept company keeps its folded name, and neither company's
  -- old name nor the kept company's new name may change which company app.company_name_match answers, to or from a
  -- company with a price list
  if p_type = 'company' and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    v_new_name := case when coalesce(p_picks, '{}'::jsonb) ->> 'name' = 'merge' then v_merge ->> 'name' else v_keep ->> 'name' end;
    if v_merge ->> 'price_list_id' is not null
       or (v_keep ->> 'price_list_id' is not null
           and lower(v_new_name) is distinct from lower(v_keep ->> 'name'))
       or app.company_name_match_moves(p_org, array[v_keep ->> 'name', v_merge ->> 'name', v_new_name],
            jsonb_build_array(jsonb_build_object('id', p_merge, 'live', false),
                              jsonb_build_object('id', p_keep, 'name', v_new_name, 'live', true,
                                                 'created_at', v_keep -> 'created_at'))) then
      raise exception 'only owners, admins and catalog editors merge a company tied to a price list'
        using errcode = 'P0001', hint = 'company:price_list_name';
    end if;
  end if;

  if cardinality(v_cols) > 0 then
    if 'owner_id' = any (v_cols) then
      v_cols := v_cols || 'team_id'::text;
    end if;
    execute format('update public.%1$I k set (%2$s) = row(%3$s) from public.%1$I m where k.id = $1 and m.id = $2',
                   v_table,
                   (select string_agg(format('%I', c), ', ' order by n) from unnest(v_cols) with ordinality u(c, n)),
                   (select string_agg(format('m.%I', c), ', ' order by n) from unnest(v_cols) with ordinality u(c, n)))
      using p_keep, p_merge;
    -- a company number stored the way app.check_company_tax_id stores a person's (merge_pick_check judged the pair)
    if p_type = 'company' and ('tax_id' = any (v_cols) or 'country' = any (v_cols)) then
      update public.companies
         set tax_id = case when country = 'IL' then lpad(tax_id, 9, '0') else btrim(tax_id, E' \t\r\n') end
       where organization_id = p_org and id = p_keep and tax_id is not null
         and tax_id is distinct from (case when country = 'IL' then lpad(tax_id, 9, '0') else btrim(tax_id, E' \t\r\n') end);
    end if;
  end if;

  -- backlog 15 (021639): a contact's old primary phone or email that a pick replaced becomes a further one
  if p_type = 'contact' and cardinality(v_cols) > 0 then
    perform app.merge_keep_old_primary(p_org, p_keep, v_keep);
  end if;
  -- owner (885) ב (021639): a lead's old primary phone or email that a pick replaced is written on its timeline
  if p_type = 'lead' and cardinality(v_cols) > 0 then
    perform app.merge_lead_old_primary(p_org, p_keep, p_merge, v_keep);
  end if;

  -- tags joined; custom fields joined, the kept record's values winning
  execute format(
    'update public.%1$I k set tag_ids = array(select distinct unnest(k.tag_ids || m.tag_ids)),
                             custom_fields = m.custom_fields || k.custom_fields
       from public.%1$I m where k.id = $1 and m.id = $2', v_table)
    using p_keep, p_merge;

  -- a converted duplicate passes its conversion to the kept lead
  if p_type = 'lead' and v_merge ->> 'converted_at' is not null then
    update public.leads k
       set converted_at = m.converted_at, converted_contact_id = m.converted_contact_id,
           converted_company_id = m.converted_company_id, converted_deal_id = m.converted_deal_id, status_id = m.status_id
      from public.leads m where k.id = p_keep and m.id = p_merge;
  end if;

  perform app.merge_move_links(p_org, p_type, p_keep, p_merge);

  v_name := coalesce(nullif(v_merge ->> 'full_name', ''), nullif(v_merge ->> 'name', ''), v_merge ->> 'email', v_merge ->> 'phone', '');
  execute format(
    'insert into public.activities (organization_id, type, body, metadata, %I, created_by)
     values ($1, ''system'', $2, $3, $4, $5)', p_type || '_id')
    using p_org, 'מוזג עם רשומה כפולה: ' || v_name, jsonb_build_object('merged_id', p_merge, 'merged', v_merge), p_keep, auth.uid();

  perform app.merge_delete_duplicate(p_org, v_table, p_merge);
end;
$function$;

revoke all on function public.merge_records(uuid, text, uuid, uuid, jsonb) from public, anon;
grant execute on function public.merge_records(uuid, text, uuid, uuid, jsonb) to authenticated;
