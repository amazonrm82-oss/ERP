-- =============================================================================
-- PRM-03 / PRM-04: the independent review's fixes on paths outside the record tables' own policies
-- =============================================================================
-- Review of b3ad8646 / dc126fd7 / 8f8cedda (2 December 2026). The fixes inside 021437-021439 themselves (the share guard,
-- the pipeline's restricted mark, admin-based roles, suspension, org deletion) are made in those files. Here, the paths
-- that judged only the built-in role:
--
-- * H3, SPD-01's unowned leads: app.unowned_lead_visible and app.unowned_waiting_leads (and so public.unowned_lead,
--   unowned_lead_timeline, unowned_leads_waiting(_count)) add the caller's custom-role lead VIEW scope; public.take_lead
--   adds the view scope and, for an unowned lead, the REASSIGN scope (taking is a hand-over into the caller's name);
--   app.intake_unowned_recipients leaves out a team member whose custom role does not see the team's unowned lead
--   (app.user_role_scope_covers = app.role_scope_covers for a named user; keep the two in step; test 447 compares them).
-- * M1, definer paths: app.quote_editable (quotes, their lines and payment steps, quote_send and the other quote RPCs),
--   app.order_editable (a company's order), app.manual_automation_record (run_manual_automation), whatsapp_chat_import,
--   merge_records (the kept record's edit scope, the duplicate's delete scope) and convert_lead (the lead's edit scope,
--   create on contact, company and deal, and the deal pipeline's rule; hint custom_role:convert) add
--   app.my_record_edit_ok (021438) or app.role_scope_covers beside the built-in check.
-- * M1, child tables whose write policies call app.can_edit_record on their record: RESTRICTIVE policies on deal_lines,
--   deal_contacts (the deal), contact_channels, contact_companies (the contact) and task_checklist_items (the task), for
--   insert, update and delete, behind one cheap first question (app.my_edit_limited, an initplan). Narrowing only.
-- Every function is redefined from its latest body (named above it) with the lines marked PRM-03 added; nothing else
-- changes. Not reached yet (follow-ups): contact_relations, consents_insert, deal_contacts' contact side, files and notes
-- (edit = none still lets a person add a note or a file; the screens say so), mentions and followers
-- (app.user_can_read_record), the stored formula and roll-up readers. Safe to run twice; no statement deletes.

-- A user's custom-role scope covers one row (= app.role_scope_covers for p_user instead of auth.uid(); keep in step)
create or replace function app.user_role_scope_covers(p_org uuid, p_user uuid, p_object text, p_action text,
                                                      p_owner uuid, p_team uuid, p_creator uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  select app.custom_role_scope(r.scopes, p_object, p_action) into v_scope
    from public.memberships m
    join public.custom_roles r on r.organization_id = m.organization_id and r.id = m.custom_role_id
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role not in ('owner', 'admin');
  if v_scope is null or v_scope = 'all' then
    return true;
  end if;
  if v_scope = 'none' then
    return false;
  end if;
  if (p_owner is not null and p_owner = p_user) or (p_object = 'task' and p_creator is not null and p_creator = p_user) then
    return true;
  end if;
  return v_scope in ('team', 'team_sub') and p_team is not null and exists (
    with recursive tree (team_id, depth) as (
      select tm.team_id, 1 from public.team_members tm where tm.organization_id = p_org and tm.user_id = p_user
      union
      select t.id, tr.depth + 1 from public.teams t join tree tr on t.organization_id = p_org and t.parent_team_id = tr.team_id
       where v_scope = 'team_sub' and tr.depth < 10
    )
    select 1 from tree where tree.team_id = p_team);
end;
$$;
revoke all on function app.user_role_scope_covers(uuid, uuid, text, text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function app.user_role_scope_covers(uuid, uuid, text, text, uuid, uuid, uuid) to service_role;

-- the cheap first question of the child-table limits: a custom role or a restricted pipeline can reach the caller at all
create or replace function app.my_edit_limited() returns boolean
language sql stable security definer
set search_path = ''
as $$ select app.my_role_limited() or app.my_pipeline_limited() $$;
revoke all on function app.my_edit_limited() from public, anon;
grant execute on function app.my_edit_limited() to authenticated, service_role;

do $$
declare
  t record;
  v_rule text;
begin
  for t in select * from (values
      ('deal_lines', 'exists (select 1 from public.deals d where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id and app.my_record_edit_ok(d.organization_id, ''deal'', d.owner_id, d.team_id, d.created_by, d.pipeline_id))'),
      ('deal_contacts', 'exists (select 1 from public.deals d where d.organization_id = deal_contacts.organization_id and d.id = deal_contacts.deal_id and app.my_record_edit_ok(d.organization_id, ''deal'', d.owner_id, d.team_id, d.created_by, d.pipeline_id))'),
      ('contact_channels', 'exists (select 1 from public.contacts c where c.organization_id = contact_channels.organization_id and c.id = contact_channels.contact_id and app.my_record_edit_ok(c.organization_id, ''contact'', c.owner_id, c.team_id, c.created_by, null))'),
      ('contact_companies', 'exists (select 1 from public.contacts c where c.organization_id = contact_companies.organization_id and c.id = contact_companies.contact_id and app.my_record_edit_ok(c.organization_id, ''contact'', c.owner_id, c.team_id, c.created_by, null))'),
      ('task_checklist_items', 'exists (select 1 from public.tasks k where k.organization_id = task_checklist_items.organization_id and k.id = task_checklist_items.task_id and app.my_record_edit_ok(k.organization_id, ''task'', k.owner_id, k.team_id, k.created_by, null))')
    ) v(tbl, rule) loop
    v_rule := '(not (select app.my_edit_limited()) or ' || t.rule || ')';
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_insert') then
      execute format('create policy %I on public.%I as restrictive for insert to authenticated with check %s', t.tbl || '_role_limit_insert', t.tbl, v_rule);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_update') then
      execute format('create policy %I on public.%I as restrictive for update to authenticated using %s with check %s', t.tbl || '_role_limit_update', t.tbl, v_rule, v_rule);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_delete') then
      execute format('create policy %I on public.%I as restrictive for delete to authenticated using %s', t.tbl || '_role_limit_delete', t.tbl, v_rule);
    end if;
  end loop;
end;
$$;

-- app.unowned_lead_visible: 021206's body plus the custom-role lead view scope (review H3)
CREATE OR REPLACE FUNCTION app.unowned_lead_visible(p_org uuid, p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (select app.membership_role(p_org) as role)
  select p_org is not null and p_id is not null and exists (
    select 1
      from me
      join public.leads l on l.organization_id = p_org and l.id = p_id
      join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
     where me.role in ('owner', 'admin', 'manager', 'member')
       and l.owner_id is null and l.converted_at is null and l.deleted_at is null
       and s.kind = 'open'
       -- PRM-03 (review H3): the caller's custom-role lead view scope (an unowned lead: 'all', or its team in scope)
       and app.role_scope_covers(p_org, 'lead', 'view', null, l.team_id, null)
       and (l.team_id is null or me.role in ('owner', 'admin')
            or exists (select 1 from public.team_members tm
                        where tm.organization_id = p_org and tm.team_id = l.team_id and tm.user_id = auth.uid())
            or (me.role = 'manager' and app.manages_team(l.team_id))))
$function$;


-- app.unowned_waiting_leads: 021206's body plus the custom-role lead view scope (review H3)
CREATE OR REPLACE FUNCTION app.unowned_waiting_leads(p_org uuid, p_limit integer, p_oldest boolean)
 RETURNS TABLE(id uuid, full_name text, email text, phone text, phone_e164 text, company_name text, source_id uuid, team_id uuid, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_role text := app.membership_role(p_org);
  v_user uuid := auth.uid();
  v_limit integer := greatest(0, coalesce(p_limit, 0));
  -- PRM-03 (review H3): asked once; only a caller with a custom role is judged row by row
  v_limited boolean := app.my_role_limited();
begin
  if p_org is null or v_user is null or v_role is null or v_role not in ('owner', 'admin', 'manager', 'member') or v_limit = 0 then
    return;
  end if;
  return query
    select l.id, l.full_name, l.email, l.phone, l.phone_e164, l.company_name, l.source_id, l.team_id, l.created_at
      from public.leads l
      join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
     where l.organization_id = p_org
       and l.owner_id is null and l.converted_at is null and l.deleted_at is null and l.import_job_id is null
       and s.kind = 'open'
       and (not v_limited or app.role_scope_covers(p_org, 'lead', 'view', null, l.team_id, null))
       and (l.team_id is null or v_role in ('owner', 'admin')
            or exists (select 1 from public.team_members tm
                        where tm.organization_id = p_org and tm.team_id = l.team_id and tm.user_id = v_user)
            or (v_role = 'manager' and app.manages_team(l.team_id)))
       and not exists (select 1 from public.activities a
                        where a.organization_id = l.organization_id and a.lead_id = l.id
                          and a.type = any (app.contact_types()) and a.created_by is not null and not a.is_private)
     order by case when p_oldest then l.created_at end, case when p_oldest then l.id end
     limit v_limit;
end;
$function$;


-- public.take_lead: 021206's body plus the custom-role lead view and reassign scope (review H3)
CREATE OR REPLACE FUNCTION public.take_lead(p_org uuid, p_lead uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_lead record;
  v_owner uuid;
  v_owner_name text;
begin
  if v_user is null or p_org is null or p_lead is null
     or coalesce(app.membership_role(p_org) not in ('owner', 'admin', 'manager', 'member'), true)
     or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  select l.id, l.owner_id, l.team_id, l.converted_at, l.deleted_at, s.kind as status_kind into v_lead
    from public.leads l
    left join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
   where l.organization_id = p_org and l.id = p_lead;
  if v_lead.id is null or v_lead.deleted_at is not null
     or not (app.can_read_record(p_org, v_lead.owner_id, v_lead.team_id)
             -- SPD-01 (owner (186) א): an unowned open lead offered to the caller through app.unowned_lead_visible
             or app.unowned_lead_visible(p_org, p_lead)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- PRM-03 (review H3): the caller's custom role must let them see the lead, and taking an unowned lead is a hand-over
  -- into their name (its reassign scope covers the lead as it is)
  if not app.role_scope_covers(p_org, 'lead', 'view', v_lead.owner_id, v_lead.team_id, null)
     or (v_lead.owner_id is null and not app.role_scope_covers(p_org, 'lead', 'reassign', null, v_lead.team_id, null)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_lead.converted_at is not null or v_lead.status_kind is distinct from 'open' then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  if v_lead.owner_id is null then
    -- first one wins: a second caller waits for the first one's row lock, then
    -- finds owner_id set and updates nothing
    update public.leads l
       set owner_id = v_user, taken_at = now()
     where l.organization_id = p_org and l.id = p_lead and l.owner_id is null
       and l.deleted_at is null and l.converted_at is null
       and exists (select 1 from public.lead_statuses s
                    where s.organization_id = l.organization_id and s.id = l.status_id and s.kind = 'open')
    returning l.owner_id into v_owner;
  elsif v_lead.owner_id = v_user then
    update public.leads l
       set taken_at = coalesce(l.taken_at, now())
     where l.organization_id = p_org and l.id = p_lead and l.owner_id = v_user
       and l.deleted_at is null and l.converted_at is null
       and exists (select 1 from public.lead_statuses s
                    where s.organization_id = l.organization_id and s.id = l.status_id and s.kind = 'open')
    returning l.owner_id into v_owner;
  end if;

  if v_owner is null then
    -- closed (converted, moved out of the open statuses, binned) while this call waited
    select l.owner_id, l.converted_at, l.deleted_at, s.kind as status_kind into v_lead
      from public.leads l
      left join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
     where l.organization_id = p_org and l.id = p_lead;
    if v_lead.converted_at is not null or v_lead.deleted_at is not null or v_lead.status_kind is distinct from 'open' then
      return jsonb_build_object('ok', false, 'reason', 'closed');
    end if;
    v_owner := v_lead.owner_id;
    select p.full_name into v_owner_name from public.profiles p where p.id = v_owner;
    return jsonb_build_object('ok', false, 'reason', 'taken', 'owner_name', nullif(btrim(coalesce(v_owner_name, '')), ''));
  end if;

  -- SPD-01: the lead's call-back task, still without an owner, goes with it
  -- (the owner change above already did it through the trigger; this covers a
  -- lead the caller owned before)
  perform app.intake_callback_task_follow(p_org, p_lead);

  update public.notifications n
     set read_at = now()
   where n.user_id = v_user and n.organization_id = p_org
     and n.entity_type = 'lead' and n.entity_id = p_lead and n.read_at is null;

  return jsonb_build_object('ok', true, 'result', case when v_lead.owner_id is null then 'taken' else 'acknowledged' end);
end;
$function$;


-- app.intake_unowned_recipients: 0128's body plus the recipient's custom-role lead view scope (review H3)
CREATE OR REPLACE FUNCTION app.intake_unowned_recipients(p_org uuid, p_team uuid)
 RETURNS TABLE(user_id uuid)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if p_team is not null then
    return query
      select m.user_id
        from public.team_members tm
        join public.memberships m on m.organization_id = tm.organization_id and m.user_id = tm.user_id
       where tm.organization_id = p_org and tm.team_id = p_team
         and m.status = 'active' and m.role in ('owner', 'admin', 'manager', 'member') and m.seat_type = 'full'
         and app.user_can_read_record(p_org, m.user_id, null, p_team)
         -- PRM-03 (review H3): a member whose custom role does not see this team's unowned lead is not told
         and app.user_role_scope_covers(p_org, m.user_id, 'lead', 'view', null, p_team, null);
    if found then
      return;
    end if;
  end if;
  return query
    select m.user_id
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
end;
$function$;


-- app.quote_editable: 020105's body plus app.my_record_edit_ok (review M1; quotes, their lines, steps and RPCs)
CREATE OR REPLACE FUNCTION app.quote_editable(p_org uuid, p_deal uuid, p_contact uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_deal is not null then exists (
      select 1 from public.deals d
       where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null
         and app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
         and app.my_record_edit_ok(d.organization_id, 'deal', d.owner_id, d.team_id, d.created_by, d.pipeline_id))
    when p_contact is not null then exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
         and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
         and app.my_record_edit_ok(c.organization_id, 'contact', c.owner_id, c.team_id, c.created_by, null))
    else false
  end;
$function$;


-- app.order_editable: 020570's body plus app.my_record_edit_ok for a company (review M1; the deal and contact go through quote_editable)
CREATE OR REPLACE FUNCTION app.order_editable(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_deal is not null or p_contact is not null then app.quote_editable(p_org, p_deal, p_contact)
    when p_company is not null then exists (
      select 1 from public.companies c
       where c.organization_id = p_org and c.id = p_company and c.deleted_at is null
         and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
         and app.my_record_edit_ok(c.organization_id, 'company', c.owner_id, c.team_id, c.created_by, null))
    else false
  end;
$function$;


-- app.manual_automation_record: 021000's body plus app.my_record_edit_ok (review M1; run_manual_automation)
CREATE OR REPLACE FUNCTION app.manual_automation_record(p_org uuid, p_entity text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_record jsonb;
begin
  if p_entity not in ('lead', 'contact', 'company', 'deal') or app.role_in(p_org) is null then
    return null;
  end if;
  v_record := app.automation_record(p_entity, p_org, p_record);
  if v_record is null or (v_record ->> 'deleted_at') is not null
     or not app.can_edit_record(p_org, (v_record ->> 'owner_id')::uuid, (v_record ->> 'team_id')::uuid)
     or not app.my_record_edit_ok(p_org, p_entity, (v_record ->> 'owner_id')::uuid, (v_record ->> 'team_id')::uuid,
                                  (v_record ->> 'created_by')::uuid, (v_record ->> 'pipeline_id')::uuid) then
    return null;
  end if;
  return v_record;
end;
$function$;


-- public.whatsapp_chat_import: 021070's body plus app.my_record_edit_ok (review M1)
CREATE OR REPLACE FUNCTION public.whatsapp_chat_import(p_org uuid, p_type text, p_id uuid, p_body text, p_occurred_at timestamp with time zone, p_meta jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ok boolean;
  v_body text := btrim(p_body);
  v_key text;
  v_meta jsonb;
  v_names jsonb;
  v_first timestamptz;
  v_last timestamptz;
  v_id uuid;
begin
  if auth.uid() is null or p_org is null or p_id is null or p_type is null or p_type not in ('lead', 'contact', 'deal') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- a live record of this business the caller may edit; the same answer whether it is missing or not theirs
  if p_type = 'lead' then
    select app.can_edit_record(t.organization_id, t.owner_id, t.team_id)
           and app.my_record_edit_ok(t.organization_id, 'lead', t.owner_id, t.team_id, t.created_by, null) into v_ok
      from public.leads t where t.organization_id = p_org and t.id = p_id and t.deleted_at is null;
  elsif p_type = 'contact' then
    select app.can_edit_record(t.organization_id, t.owner_id, t.team_id)
           and app.my_record_edit_ok(t.organization_id, 'contact', t.owner_id, t.team_id, t.created_by, null) into v_ok
      from public.contacts t where t.organization_id = p_org and t.id = p_id and t.deleted_at is null;
  else
    select app.can_edit_record(t.organization_id, t.owner_id, t.team_id)
           and app.my_record_edit_ok(t.organization_id, 'deal', t.owner_id, t.team_id, t.created_by, t.pipeline_id) into v_ok
      from public.deals t where t.organization_id = p_org and t.id = p_id and t.deleted_at is null;
  end if;
  if not coalesce(v_ok, false) or not coalesce(app.can_write(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  if v_body is null or v_body = '' or char_length(v_body) > 10000 then
    raise exception 'the conversation text is empty or too long' using errcode = '22023', hint = 'whatsapp_import:body';
  end if;
  -- a mention would tell a colleague nothing here (the mention triggers serve a person's own entries): refused
  if coalesce(cardinality(app.mention_ids(v_body)), 0) > 0 then
    raise exception 'a conversation may not mention a colleague' using errcode = '22023', hint = 'whatsapp_import:mention';
  end if;
  -- a minute of grace for the server's clock against the database's; the entry is never dated after now
  if p_occurred_at is null or p_occurred_at > now() + interval '1 minute' or p_occurred_at < timestamptz '1990-01-01 00:00:00+00' then
    raise exception 'the conversation time is not valid' using errcode = '22023', hint = 'whatsapp_import:occurred_at';
  end if;

  -- the metadata: the closed list of keys, each of its type; rebuilt, so nothing else is stored
  if p_meta is null or jsonb_typeof(p_meta) <> 'object' then
    raise exception 'invalid metadata' using errcode = '22023', hint = 'whatsapp_import:meta';
  end if;
  for v_key in select jsonb_object_keys(p_meta) loop
    if v_key not in ('kind', 'via', 'first_message_at', 'last_message_at', 'message_count', 'kept_count', 'truncated',
                     'media_count', 'participants', 'participant_count') then
      raise exception 'invalid metadata' using errcode = '22023', hint = 'whatsapp_import:meta';
    end if;
  end loop;
  begin
    v_first := (p_meta ->> 'first_message_at')::timestamptz;
    v_last := (p_meta ->> 'last_message_at')::timestamptz;
  exception when others then
    raise exception 'invalid metadata' using errcode = '22023', hint = 'whatsapp_import:meta';
  end;
  v_names := p_meta -> 'participants';
  if coalesce(p_meta ->> 'kind', 'whatsapp_import') <> 'whatsapp_import'
     or coalesce(p_meta ->> 'via', 'import') <> 'import'
     or v_first is null or v_last is null or v_first > v_last or v_last > p_occurred_at + interval '1 minute'
     or v_first < timestamptz '1990-01-01 00:00:00+00'
     or jsonb_typeof(p_meta -> 'message_count') is distinct from 'number'
     or jsonb_typeof(p_meta -> 'kept_count') is distinct from 'number'
     or jsonb_typeof(p_meta -> 'media_count') is distinct from 'number'
     or jsonb_typeof(p_meta -> 'participant_count') is distinct from 'number'
     or jsonb_typeof(p_meta -> 'truncated') is distinct from 'boolean'
     or jsonb_typeof(v_names) is distinct from 'array'
     or jsonb_array_length(v_names) > 20
     or exists (select 1 from jsonb_array_elements(v_names) n
                 where jsonb_typeof(n) <> 'string' or char_length(n #>> '{}') not between 1 and 60)
     or (p_meta ->> 'message_count') !~ '^[0-9]{1,6}$' or (p_meta ->> 'message_count')::integer < 1
     or (p_meta ->> 'kept_count') !~ '^[0-9]{1,6}$'
     or (p_meta ->> 'kept_count')::integer not between 1 and (p_meta ->> 'message_count')::integer
     or (p_meta ->> 'media_count') !~ '^[0-9]{1,6}$'
     or (p_meta ->> 'media_count')::integer > (p_meta ->> 'message_count')::integer
     or (p_meta ->> 'participant_count') !~ '^[0-9]{1,6}$'
     or (p_meta ->> 'participant_count')::integer < jsonb_array_length(v_names) then
    raise exception 'invalid metadata' using errcode = '22023', hint = 'whatsapp_import:meta';
  end if;
  v_meta := jsonb_build_object(
    'kind', 'whatsapp_import',
    'via', 'import',
    'first_message_at', v_first,
    'last_message_at', v_last,
    'message_count', (p_meta ->> 'message_count')::integer,
    'kept_count', (p_meta ->> 'kept_count')::integer,
    'truncated', (p_meta ->> 'truncated')::boolean,
    'media_count', (p_meta ->> 'media_count')::integer,
    'participants', v_names,
    'participant_count', (p_meta ->> 'participant_count')::integer);

  -- the author is the caller (app.touch_row stamps auth.uid()); not a contact type, not activity
  insert into public.activities (organization_id, lead_id, contact_id, deal_id, type, body, occurred_at, metadata)
  values (p_org,
          case when p_type = 'lead' then p_id end,
          case when p_type = 'contact' then p_id end,
          case when p_type = 'deal' then p_id end,
          'import_note', v_body, least(p_occurred_at, now()), v_meta)
  returning id into v_id;
  return v_id;
end;
$function$;


-- public.merge_records: 021426's body plus the custom-role edit and delete scopes (review M1)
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


-- public.convert_lead: 0070's body plus the custom-role scopes and the pipeline rule (review M1)
CREATE OR REPLACE FUNCTION public.convert_lead(p_lead_id uuid, p_create_deal boolean DEFAULT true, p_deal_name text DEFAULT NULL::text, p_amount_agorot bigint DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_lead public.leads%rowtype;
  v_owner uuid;
  v_company uuid;
  v_contact uuid;
  v_deal uuid;
  v_pipeline uuid;
  v_stage uuid;
  v_status uuid;
  v_name text;
  v_first text;
  v_last text;
  v_automation text;
begin
  select * into v_lead from public.leads l where l.id = p_lead_id for update;

  -- same answer for "does not exist" and "not yours": no information leaks
  if not found or v_lead.deleted_at is not null
     or not app.can_edit_record(v_lead.organization_id, v_lead.owner_id, v_lead.team_id) then
    raise exception 'lead not found' using errcode = 'P0002';
  end if;
  -- PRM-03 / PRM-04 (review M1): the converting person's custom role (edit the lead; create the contact, the company and
  -- the deal it makes) and the rule of the pipeline the deal goes into
  if not app.my_record_edit_ok(v_lead.organization_id, 'lead', v_lead.owner_id, v_lead.team_id, v_lead.created_by, null)
     or not app.role_scope_covers(v_lead.organization_id, 'contact', 'create', null, null, null)
     or (coalesce(btrim(v_lead.company_name), '') <> ''
         and not app.role_scope_covers(v_lead.organization_id, 'company', 'create', null, null, null))
     or (p_create_deal
         and (not app.role_scope_covers(v_lead.organization_id, 'deal', 'create', null, null, null)
              or exists (select 1 from app.my_pipeline_limits() l
                          where l.organization_id = v_lead.organization_id
                            and l.pipeline_id = (select p.id from public.pipelines p
                                                  where p.organization_id = v_lead.organization_id and p.deleted_at is null
                                                  order by p.is_default desc, p.position, p.created_at limit 1)))) then
    raise exception 'your role does not convert this lead' using errcode = '42501', hint = 'custom_role:convert';
  end if;
  if v_lead.converted_at is not null then
    raise exception 'the lead is already converted' using errcode = 'P0001';
  end if;

  v_owner := coalesce(v_lead.owner_id, auth.uid());

  if coalesce(btrim(v_lead.company_name), '') <> '' then
    select c.id into v_company
    from public.companies c
    where c.organization_id = v_lead.organization_id
      and lower(c.name) = lower(btrim(v_lead.company_name))
      and c.deleted_at is null
    order by c.created_at
    limit 1;

    if v_company is null then
      insert into public.companies (organization_id, name, owner_id, team_id)
      values (v_lead.organization_id, btrim(v_lead.company_name), v_owner, v_lead.team_id)
      returning id into v_company;
    end if;
  end if;

  v_name := btrim(coalesce(v_lead.full_name, ''));
  if position(' ' in v_name) > 0 then
    v_first := split_part(v_name, ' ', 1);
    v_last := btrim(substr(v_name, position(' ' in v_name) + 1));
  else
    v_first := nullif(v_name, '');
  end if;

  insert into public.contacts (
    organization_id, first_name, last_name, email, phone, job_title,
    company_id, source_id, owner_id, team_id, tag_ids, last_contacted_at)
  values (
    v_lead.organization_id, v_first, v_last, v_lead.email, v_lead.phone, v_lead.job_title,
    v_company, v_lead.source_id, v_owner, v_lead.team_id, v_lead.tag_ids, v_lead.last_contacted_at)
  returning id into v_contact;

  if p_create_deal then
    select p.id into v_pipeline
    from public.pipelines p
    where p.organization_id = v_lead.organization_id and p.deleted_at is null
    order by p.is_default desc, p.position, p.created_at
    limit 1;

    select s.id into v_stage
    from public.stages s
    where s.pipeline_id = v_pipeline and s.kind = 'open'
    order by s.position
    limit 1;

    if v_stage is null then
      raise exception 'no open stage to put the deal in' using errcode = 'P0001';
    end if;

    insert into public.deals (
      organization_id, name, amount_agorot, pipeline_id, stage_id,
      contact_id, company_id, source_id, owner_id, team_id)
    values (
      v_lead.organization_id,
      coalesce(nullif(btrim(p_deal_name), ''), nullif(v_name, ''), nullif(btrim(v_lead.company_name), ''), 'עסקה חדשה'),
      greatest(coalesce(p_amount_agorot, 0), 0), v_pipeline, v_stage,
      v_contact, v_company, v_lead.source_id, v_owner, v_lead.team_id)
    returning id into v_deal;
  end if;

  select s.id into v_status
  from public.lead_statuses s
  where s.organization_id = v_lead.organization_id and s.kind = 'converted'
  order by s.position
  limit 1;

  update public.leads
     set converted_at = now(),
         converted_contact_id = v_contact,
         converted_company_id = v_company,
         converted_deal_id = v_deal,
         status_id = coalesce(v_status, status_id)
   where id = v_lead.id;

  -- the lead's history follows it to the contact and the deal
  update public.activities
     set contact_id = coalesce(contact_id, v_contact),
         deal_id = coalesce(deal_id, v_deal)
   where lead_id = v_lead.id;

  -- RVW-5: so do its open tasks and its meetings (housekeeping: no automation reacts)
  v_automation := current_setting('app.automation_running', true);
  perform set_config('app.automation_running', 'on', true);

  update public.tasks
     set contact_id = coalesce(contact_id, v_contact),
         deal_id = coalesce(deal_id, v_deal)
   where organization_id = v_lead.organization_id
     and lead_id = v_lead.id
     and status = 'open'
     and deleted_at is null;

  update public.meetings
     set contact_id = coalesce(contact_id, v_contact),
         deal_id = coalesce(deal_id, v_deal)
   where organization_id = v_lead.organization_id
     and lead_id = v_lead.id;

  perform set_config('app.automation_running', coalesce(v_automation, ''), true);

  insert into public.activities (organization_id, type, lead_id, contact_id, deal_id, metadata, created_by)
  values (v_lead.organization_id, 'conversion', v_lead.id, v_contact, v_deal,
          jsonb_build_object('company_id', v_company), auth.uid());

  return jsonb_build_object('contact_id', v_contact, 'company_id', v_company, 'deal_id', v_deal);
end;
$function$;

notify pgrst, 'reload schema';
