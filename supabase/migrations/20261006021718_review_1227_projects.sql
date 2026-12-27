-- =============================================================================
-- RVW-240 and RVW-245 (weekly review of 27 December 2026): projects follow a handover and a merge
-- =============================================================================
-- * RVW-240: public.transfer_records (021693's body plus the projects lines) moves the projects the person owns, in every
--   stage, answers 'projects' and names them in the summary notice (" פרויקטים: N.", read by notification-text.ts). The
--   new owner is the active non-viewer judged at the top, as for every other record.
-- * RVW-245: a lead, contact or company merge moves the duplicate's projects to the kept record (trigger
--   activities_merge_projects on the `merged` entry, the pattern of app.merge_expenses): contact_id and company_id; a
--   project has no lead link and deals are not merged. Without it the duplicate's delete set the links to null quietly.
-- * app.projects_guard (021679's body plus one early return): the two server moves above are never refused by the plan
--   check, so a business whose plan lost the projects key can still hand projects over and merge records (only the
--   columns of each move may change, judged by comparing the rest of the row).
-- * app.import_record_worked is redefined in _review_1227_import_work.sql (RVW-245's second part).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- 021693's body plus the projects lines (RVW-240)
create or replace function public.transfer_records(p_org uuid, p_from uuid, p_to uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_leads int; v_contacts int; v_companies int; v_deals int; v_tasks int; v_meetings int;
  v_quotes int; v_orders int; v_conversations int;
  -- TKT-01 review (021693): the tickets the person owns
  v_tickets int;
  -- RVW-240 (021718): the projects the person owns
  v_projects int;
  v_from_name text;
begin
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_from = p_to then
    raise exception 'the same person' using errcode = '22023';
  end if;
  if not exists (select 1 from public.memberships m where m.organization_id = p_org and m.user_id = p_from) then
    raise exception 'not a member' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_to and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the new owner must be an active user who can edit' using errcode = 'P0001', hint = 'transfer:target';
  end if;

  perform set_config('app.bulk_transfer', 'on', true);
  perform set_config('app.automation_running', 'on', true);

  update public.leads set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_leads = row_count;
  update public.contacts set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_contacts = row_count;
  update public.companies set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_companies = row_count;
  update public.deals set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_deals = row_count;
  update public.tasks set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_tasks = row_count;
  -- meetings have no recycle bin: every meeting they organize moves
  update public.meetings set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_meetings = row_count;

  -- quotes and orders keep their owner for every other writer (app.quotes_check, app.orders_check);
  -- app.document_owner_transfer moves it while these settings name this handover
  perform set_config('app.owner_transfer_org', p_org::text, true);
  perform set_config('app.owner_transfer_from', p_from::text, true);
  perform set_config('app.owner_transfer_to', p_to::text, true);
  update public.quotes set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_quotes = row_count;
  update public.orders set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_orders = row_count;
  -- RVW-240 (021718): the projects the person owns, in every stage (app.projects_guard lets this one change through while the
  -- settings above name this handover, also in a business whose plan no longer holds the projects key)
  update public.projects set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_projects = row_count;
  perform set_config('app.owner_transfer_org', '', true);
  perform set_config('app.owner_transfer_from', '', true);
  perform set_config('app.owner_transfer_to', '', true);

  -- RVW-204: the inbox's assignee moves too, only to a conversation the new owner may take (the records above moved first)
  update public.conversation_states s set assigned_to = p_to
   where s.organization_id = p_org and s.assigned_to = p_from
     and app.conversation_assignee_ok(p_org, s.lead_id, s.contact_id, p_to);
  get diagnostics v_conversations = row_count;

  -- TKT-01 review (021693): open and closed tickets the person owns move too (the new owner is an active non-viewer,
  -- judged above; app.tickets_notify_owner stays quiet while app.bulk_transfer is on)
  update public.tickets set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_tickets = row_count;

  perform set_config('app.bulk_transfer', 'off', true);
  perform set_config('app.automation_running', 'off', true);

  select coalesce(nullif(p.full_name, ''), p.email) into v_from_name from public.profiles p where p.id = p_from;
  -- RVW-204: the conversations count too, and are named in the body only when there are any (notification-text.ts
  -- reads the optional ending)
  if v_leads + v_contacts + v_companies + v_deals + v_tasks + v_meetings + v_quotes + v_orders + v_conversations + v_tickets + v_projects > 0
     and p_to is distinct from auth.uid() then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_org, p_to, 'assigned', 'הועברו אליכם רשומות של ' || coalesce(v_from_name, 'משתמש'),
            format('%s לידים, %s אנשי קשר, %s חברות, %s עסקאות, %s משימות, %s פגישות, %s הצעות מחיר ו-%s הזמנות.',
                   v_leads, v_contacts, v_companies, v_deals, v_tasks, v_meetings, v_quotes, v_orders)
            || case when v_conversations > 0 then format(' שיחות בתיבה: %s.', v_conversations) else '' end
            || case when v_tickets > 0 then format(' פניות שירות: %s.', v_tickets) else '' end
            || case when v_projects > 0 then format(' פרויקטים: %s.', v_projects) else '' end);
  end if;

  return jsonb_build_object('leads', v_leads, 'contacts', v_contacts, 'companies', v_companies, 'deals', v_deals,
                            'tasks', v_tasks, 'meetings', v_meetings, 'quotes', v_quotes, 'orders', v_orders,
                            'conversations', v_conversations, 'tickets', v_tickets, 'projects', v_projects);
end;
$$;
revoke all on function public.transfer_records(uuid, uuid, uuid) from public, anon;
grant execute on function public.transfer_records(uuid, uuid, uuid) to authenticated;

-- 021679's body plus the early return of the two server moves
create or replace function app.projects_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  -- RVW-240 / RVW-245 (021718): two server moves pass the plan check, so a business that lost the key can still hand
  -- its projects over and merge records: public.transfer_records' owner move (its transaction-local settings name this
  -- business, the old and the new owner, and nothing else of the row changes), and a merge's move of the duplicate's
  -- links (app.merge_projects, inside a trigger, marked by app.project_merge_move; only contact_id or company_id change)
  if tg_op = 'UPDATE'
     and ((current_setting('app.owner_transfer_org', true) = new.organization_id::text
           and current_setting('app.owner_transfer_from', true) = old.owner_id::text
           and current_setting('app.owner_transfer_to', true) = new.owner_id::text
           and (to_jsonb(new) - array['owner_id', 'updated_at', 'updated_by']) = (to_jsonb(old) - array['owner_id', 'updated_at', 'updated_by']))
          or (pg_trigger_depth() > 1 and current_setting('app.project_merge_move', true) = 'on'
              and (to_jsonb(new) - array['contact_id', 'company_id', 'updated_at', 'updated_by'])
                  = (to_jsonb(old) - array['contact_id', 'company_id', 'updated_at', 'updated_by']))) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if new.stage_id is null then
    select s.id into new.stage_id from public.project_stages s
     where s.organization_id = new.organization_id and s.kind = 'open'
     order by s.position, s.created_at, s.id limit 1;
  end if;
  select s.kind into v_kind from public.project_stages s where s.organization_id = new.organization_id and s.id = new.stage_id;
  if v_kind = 'done' then
    if tg_op = 'INSERT' or old.completed_at is null then
      new.completed_at := now();
    else
      new.completed_at := old.completed_at;
    end if;
  else
    new.completed_at := null;
  end if;
  -- completed_at and template_applied_at have no client grant: only the server writes them
  return new;
end;
$$;
revoke all on function app.projects_guard() from public, anon, authenticated;
create or replace trigger projects_guard before insert or update on public.projects
  for each row execute function app.projects_guard();

-- ----------------------------------------------------------------------------
-- RVW-245: a merge moves the duplicate's projects
-- ----------------------------------------------------------------------------
create or replace function app.merge_projects() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  perform set_config('app.project_merge_move', 'on', true);
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.projects x set contact_id = new.contact_id
     where x.organization_id = new.organization_id and x.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.projects x set company_id = new.company_id
     where x.organization_id = new.organization_id and x.company_id = v_merged;
  end if;
  perform set_config('app.project_merge_move', 'off', true);
  return null;
end;
$$;
revoke all on function app.merge_projects() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_projects after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_projects();

notify pgrst, 'reload schema';
