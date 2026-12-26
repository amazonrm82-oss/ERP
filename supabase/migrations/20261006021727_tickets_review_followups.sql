-- =============================================================================
-- Support tickets: delta review follow-ups (review 2 of lane/w5-g)
-- =============================================================================
-- * A ticket a purge left with no customer (former_contact_id / former_company_id set, no contact and no company) is read,
--   changed only by owners, admins and managers by role (app.role_in, as detached quotes) and by its owner: RESTRICTIVE
--   policies tickets_detached_limit_select / _update. Deleting needs no third one: tickets_delete (app.can_delete_record)
--   already allows only owners, admins and managers by role, all of whom this rule lets through.
-- * tickets.reopened_at (server only): set by app.tickets_due (021726's body plus the reopening's rule) when a resolved or
--   closed ticket is opened again; the resolution due time counts from it, also when the reopening and a priority change
--   are one write or the priority changes later; a due time in the future clears the resolution escalation mark.
-- * app.tickets_key_guard (definer, trigger tickets_a0_key_guard, before update or delete): without the `tickets` key a
--   person changes and deletes no ticket (hint feature:tickets); outsider guard first; the server passes (no session, inside
--   a trigger: a purge's detach, a merge, a foreign key; a handover under app.bulk_transfer; the erasure under
--   app.ticket_server, set by app.tickets_erase, 021726's body plus that setting).
-- * app.escalate_tickets (021726's body): the failure count is written in its own block.
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

alter table public.tickets add column if not exists reopened_at timestamptz;
comment on column public.tickets.reopened_at is 'server only: when a resolved or closed ticket was last opened again';

create or replace function app.tickets_due() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_response integer;
  v_resolve integer;
  -- TKT review 2 (021727): opened again from resolved or closed in this write
  v_reopen boolean := tg_op = 'UPDATE' and old.status in ('resolved', 'closed') and new.status in ('new', 'open', 'waiting');
begin
  -- server only: when the ticket was last opened again (kept for every writer, set by the reopening itself)
  if tg_op = 'INSERT' then
    new.reopened_at := null;
  else
    new.reopened_at := case when v_reopen then now() else old.reopened_at end;
  end if;
  if tg_op = 'UPDATE' and new.priority is not distinct from old.priority then
    -- the escalation job (no session) sets its own marks; a person's write keeps the server's values
    if auth.uid() is not null then
      new.response_due_at := old.response_due_at;
      new.resolve_due_at := old.resolve_due_at;
      new.response_escalated_at := old.response_escalated_at;
      new.resolve_escalated_at := old.resolve_escalated_at;
    end if;
    -- TKT-01 review (021726): a resolved or closed ticket opened again gets a new resolution time from the moment it was
    -- opened again, and may be escalated for it again (the response target is not reopened)
    if v_reopen and (auth.uid() is null or app.is_member(new.organization_id)) then
      select t.resolve_minutes into v_resolve
        from public.ticket_targets t where t.organization_id = new.organization_id and t.priority = new.priority;
      new.resolve_due_at := case when v_resolve is null then null else app.response_deadline(new.organization_id, now(), v_resolve) end;
      new.resolve_escalated_at := null;
    end if;
    return new;
  end if;
  -- an outsider is refused by RLS next; nothing to work out for them
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  select t.response_minutes, t.resolve_minutes into v_response, v_resolve
    from public.ticket_targets t where t.organization_id = new.organization_id and t.priority = new.priority;
  new.response_due_at := case when v_response is null then null
                              else app.response_deadline(new.organization_id, new.created_at, v_response) end;
  -- TKT review 2 (021727): the resolution counts from the last reopening, when there was one (also when the reopening and
  -- the priority change are one write)
  new.resolve_due_at := case when v_resolve is null then null
                             else app.response_deadline(new.organization_id, coalesce(new.reopened_at, new.created_at), v_resolve) end;
  if tg_op = 'INSERT' then
    new.response_escalated_at := null;
    new.resolve_escalated_at := null;
  else
    new.response_escalated_at := case when new.response_due_at is null or new.response_due_at > now() then null
                                      else old.response_escalated_at end;
    new.resolve_escalated_at := case when new.resolve_due_at is null or new.resolve_due_at > now() then null
                                     else old.resolve_escalated_at end;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_due() from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_detached_limit_select') then
    create policy tickets_detached_limit_select on public.tickets as restrictive for select to authenticated
      using (app.is_admin(organization_id) or owner_id = (select auth.uid())
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false)
             or not (contact_id is null and company_id is null
                     and (former_contact_id is not null or former_company_id is not null)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_detached_limit_update') then
    create policy tickets_detached_limit_update on public.tickets as restrictive for update to authenticated
      using (app.is_admin(organization_id) or owner_id = (select auth.uid())
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false)
             or not (contact_id is null and company_id is null
                     and (former_contact_id is not null or former_company_id is not null)));
  end if;
end;
$$;

create or replace function app.tickets_key_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := case when tg_op = 'DELETE' then old.organization_id else new.organization_id end;
begin
  -- an outsider gets RLS's plain answer and learns nothing about the plan
  if auth.uid() is not null and not app.is_member(v_org) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if auth.uid() is null or pg_trigger_depth() > 1
     or coalesce(current_setting('app.bulk_transfer', true), '') = 'on'
     or coalesce(current_setting('app.ticket_server', true), '') = 'on'
     or not app.org_exists(v_org)
     or app.org_has_feature(v_org, 'tickets') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
end;
$$;
revoke all on function app.tickets_key_guard() from public, anon, authenticated, service_role;

create or replace trigger tickets_a0_key_guard before update or delete on public.tickets
  for each row execute function app.tickets_key_guard();

create or replace function app.tickets_erase(p_org uuid, p_type text, p_id uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case p_type when 'contacts' then 'contact_id' when 'companies' then 'company_id' end;
  v_ids uuid[];
  v_count integer := 0;
  v_more integer;
begin
  if v_col is null then
    return 0;
  end if;
  -- the live tickets that named the record, and every ticket (deleted ones too) whose entries name it
  select coalesce(array_agg(distinct x.id), '{}') into v_ids
    from (
      select t.id from public.tickets t
       where t.organization_id = p_org
         and (case p_type when 'contacts' then t.contact_id = p_id or t.former_contact_id = p_id
                          else t.company_id = p_id or t.former_company_id = p_id end)
      union
      select a.entity_id from public.audit_log a
       where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id is not null
         and (a.changes ->> v_col = p_id::text or a.changes -> v_col ->> 'old' = p_id::text
              or a.changes -> v_col ->> 'new' = p_id::text)
    ) x;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  -- TKT review 2 (021727): the server's write, also in a business without the tickets key (app.tickets_key_guard)
  perform set_config('app.ticket_server', 'on', true);
  update public.tickets t
     set subject = 'פנייה (פרטי הלקוח נמחקו)', description = null
   where t.organization_id = p_org and t.id = any (v_ids)
     and (t.subject <> 'פנייה (פרטי הלקוח נמחקו)' or t.description is not null);
  get diagnostics v_more = row_count;
  perform set_config('app.ticket_server', '', true);
  v_count := v_count + v_more;
  -- after the update above, so its own entry is erased too
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = p_org and a.entity_type = 'tickets' and a.entity_id = any (v_ids)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  get diagnostics v_more = row_count;
  v_count := v_count + v_more;
  update public.notifications n set body = null
   where n.organization_id = p_org and n.entity_type = 'ticket' and n.entity_id = any (v_ids) and n.body is not null;
  get diagnostics v_more = row_count;
  return v_count + v_more;
end;
$$;
revoke all on function app.tickets_erase(uuid, text, uuid) from public, anon, authenticated, service_role;

create or replace function app.escalate_tickets(p_per_org integer default 50, p_limit integer default 500,
                                                p_budget interval default interval '30 seconds')
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_row record;
  v_ticket record;
  v_owner_name text;
  v_response boolean;
  v_resolve boolean;
  v_done integer := 0;
begin
  -- one run at a time
  if not pg_try_advisory_xact_lock(hashtextextended('crm-ticket-escalations', 0)) then
    return 0;
  end if;
  for v_row in
    with orgs as (
      select o.id
        from public.organizations o
       where app.org_writable(o.id) and app.org_has_feature(o.id, 'tickets')
         and exists (select 1 from public.tickets t where t.organization_id = o.id and t.status in ('new', 'open', 'waiting'))
    ),
    due as (
      select t.id, t.organization_id,
             least(case when t.first_response_at is null and t.response_escalated_at is null then t.response_due_at end,
                   case when t.resolve_escalated_at is null then t.resolve_due_at end) as due_at
        from public.tickets t
        join orgs o on o.id = t.organization_id
       where t.status in ('new', 'open', 'waiting')
         -- TKT-01 review (021726): a ticket that failed 3 times today waits for tomorrow (UTC day)
         and not exists (select 1 from app.ticket_escalation_failures f
                          where f.ticket_id = t.id and f.day = (now() at time zone 'UTC')::date and f.failures >= 3)
         and ((t.first_response_at is null and t.response_escalated_at is null and t.response_due_at <= now())
              or (t.resolve_escalated_at is null and t.resolve_due_at <= now()))
    ),
    ranked as (
      select d.id, d.organization_id, d.due_at,
             row_number() over (partition by d.organization_id order by d.due_at, d.id) as n
        from due d
    )
    select r.id, r.organization_id from ranked r
     where r.n <= greatest(coalesce(p_per_org, 50), 1)
     order by r.due_at, r.id
     limit greatest(coalesce(p_limit, 500), 1)
  loop
    exit when clock_timestamp() - v_started > p_budget;
    begin
      select t.number, t.subject, t.owner_id, t.team_id, t.status, t.first_response_at, t.response_due_at,
             t.resolve_due_at, t.response_escalated_at, t.resolve_escalated_at
        into v_ticket
        from public.tickets t
       where t.organization_id = v_row.organization_id and t.id = v_row.id
         for update skip locked;
      if not found or v_ticket.status not in ('new', 'open', 'waiting') then
        continue;
      end if;
      v_response := v_ticket.first_response_at is null and v_ticket.response_escalated_at is null
                    and v_ticket.response_due_at <= now();
      v_resolve := v_ticket.resolve_escalated_at is null and v_ticket.resolve_due_at <= now();
      if not v_response and not v_resolve then
        continue;
      end if;
      select nullif(btrim(p.full_name), '') into v_owner_name from public.profiles p where p.id = v_ticket.owner_id;
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_row.organization_id, r.user_id, 'ticket',
             case when v_response then 'פנייה לא נענתה בזמן' else 'פנייה לא נפתרה בזמן' end,
             left('#' || v_ticket.number || ' · ' || v_ticket.subject || coalesce(' · באחריות ' || v_owner_name, ''), 500),
             'ticket', v_row.id
        from app.ticket_escalation_recipients(v_row.organization_id, v_ticket.team_id, v_ticket.owner_id) r;
      -- a ticket late for both is told once and marked for both
      update public.tickets t
         set response_escalated_at = case when v_response then now() else t.response_escalated_at end,
             resolve_escalated_at = case when v_resolve then now() else t.resolve_escalated_at end
       where t.organization_id = v_row.organization_id and t.id = v_row.id;
      v_done := v_done + 1;
    exception when others then
      -- this ticket's changes are rolled back; it is looked at again next run, and after 3 failures in a UTC day it waits
      -- for the next day (TKT-01 review, 021726)
      raise warning 'ticket escalation % failed: %', v_row.id, sqlstate;
      -- TKT review 2 (021727): in its own block, so a ticket purged meanwhile (its row gone, the foreign key refusing) never
      -- stops the run
      begin
        insert into app.ticket_escalation_failures as f (organization_id, ticket_id, day, failures)
        values (v_row.organization_id, v_row.id, (now() at time zone 'UTC')::date, 1)
        on conflict (ticket_id) do update
          set failures = case when f.day = excluded.day then f.failures + 1 else 1 end,
              day = excluded.day;
      exception when others then
        raise warning 'ticket escalation failure count % not kept: %', v_row.id, sqlstate;
      end;
    end;
  end loop;
  return v_done;
end;
$$;
revoke all on function app.escalate_tickets(integer, integer, interval) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
