-- =============================================================================
-- Ticket response and resolution targets, with escalation (TKT-03)
-- =============================================================================
-- SPEC-ADDITIONS TKT-03: time targets for the first response and for the resolution, per priority, counted in the
-- business's working hours, with escalation.
--
-- * public.ticket_targets: one row per business and priority (low | normal | high | urgent): response_minutes and
--   resolve_minutes, working minutes (null = no target). Seeded for every business with DRAFT defaults (=
--   DEFAULT_TICKET_TARGETS in src/features/tickets/model.ts, unit test); members read, owners and admins of a writable
--   business change them (an insert is allowed for a missing priority; no delete); audited.
-- * tickets.response_due_at / resolve_due_at (server only): worked out by definer app.tickets_due from the ticket's
--   created_at and its priority's targets through app.response_deadline (CAP-10's working time: the business's working
--   hours of org_calendar_settings, never a rest day or holiday), on insert and whenever the priority changes. A later
--   change of the targets moves only new tickets and new priorities (as meeting buffers).
-- * Escalation: pg_cron crm-ticket-escalations (every 5 minutes) runs app.escalate_tickets(): one run at a time
--   (try-lock), businesses that are writable and hold the `tickets` key only, at most 50 tickets per business and 500 a
--   run, oldest due first, a 30 s budget, each ticket in its own exception block, its row locked without waiting (a busy
--   ticket is looked at next run). A ticket that is still open (new, open or waiting) past its response due time without a
--   first response, or past its resolution due time, is escalated once for each: one bell notice (kind 'ticket') to the
--   managers of its team and of the teams above it who read it, else the active owners and admins
--   (app.ticket_escalation_recipients); never the ticket's owner as a manager of themself. tickets.response_escalated_at /
--   resolve_escalated_at (server only) keep it once; a priority change that moves a due time into the future clears them.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create table if not exists public.ticket_targets (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  priority         text not null check (priority in ('low', 'normal', 'high', 'urgent')),
  response_minutes integer check (response_minutes is null or response_minutes between 5 and 43200),
  resolve_minutes  integer check (resolve_minutes is null or resolve_minutes between 15 and 525600),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, priority)
);

alter table public.ticket_targets enable row level security;

revoke all on public.ticket_targets from anon, authenticated;
grant select on public.ticket_targets to authenticated;
grant insert (organization_id, priority, response_minutes, resolve_minutes) on public.ticket_targets to authenticated;
grant update (response_minutes, resolve_minutes) on public.ticket_targets to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_targets' and policyname = 'ticket_targets_select') then
    create policy ticket_targets_select on public.ticket_targets for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_targets' and policyname = 'ticket_targets_insert') then
    create policy ticket_targets_insert on public.ticket_targets for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_targets' and policyname = 'ticket_targets_update') then
    create policy ticket_targets_update on public.ticket_targets for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id));
  end if;
end;
$$;

create or replace trigger ticket_targets_touch before update on public.ticket_targets
  for each row execute function app.touch_row();
create or replace trigger ticket_targets_audit after insert or update or delete on public.ticket_targets
  for each row execute function app.audit_row();

-- the defaults (working minutes), mirrored by DEFAULT_TICKET_TARGETS in src/features/tickets/model.ts (unit test)
create or replace function app.seed_ticket_targets(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.ticket_targets (organization_id, priority, response_minutes, resolve_minutes)
  select p_org, d.priority, d.response, d.resolve
    from (values ('urgent', 60, 480),
                 ('high', 240, 1440),
                 ('normal', 480, 2880),
                 ('low', 1440, 7200)) as d(priority, response, resolve)
  on conflict (organization_id, priority) do nothing;
end;
$$;
revoke all on function app.seed_ticket_targets(uuid) from public, anon, authenticated, service_role;

create or replace function app.organizations_seed_ticket_targets() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_ticket_targets(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_ticket_targets() from public, anon, authenticated, service_role;

create or replace trigger organizations_seed_ticket_targets after insert on public.organizations
  for each row execute function app.organizations_seed_ticket_targets();

-- ----------------------------------------------------------------------------
-- Due times on the ticket
-- ----------------------------------------------------------------------------
alter table public.tickets add column if not exists response_due_at timestamptz;
alter table public.tickets add column if not exists resolve_due_at timestamptz;
alter table public.tickets add column if not exists response_escalated_at timestamptz;
alter table public.tickets add column if not exists resolve_escalated_at timestamptz;

create index if not exists tickets_response_due_idx on public.tickets (response_due_at)
  where status in ('new', 'open', 'waiting') and first_response_at is null and response_escalated_at is null;
create index if not exists tickets_resolve_due_idx on public.tickets (resolve_due_at)
  where status in ('new', 'open', 'waiting') and resolve_escalated_at is null;

create or replace function app.tickets_due() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_response integer;
  v_resolve integer;
begin
  if tg_op = 'UPDATE' and new.priority is not distinct from old.priority then
    -- the escalation job (no session) sets its own marks; a person's write keeps the server's values
    if auth.uid() is null then
      return new;
    end if;
    new.response_due_at := old.response_due_at;
    new.resolve_due_at := old.resolve_due_at;
    new.response_escalated_at := old.response_escalated_at;
    new.resolve_escalated_at := old.resolve_escalated_at;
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
  new.resolve_due_at := case when v_resolve is null then null
                             else app.response_deadline(new.organization_id, new.created_at, v_resolve) end;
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

create or replace trigger tickets_b_due before insert or update on public.tickets
  for each row execute function app.tickets_due();

-- ----------------------------------------------------------------------------
-- Escalation
-- ----------------------------------------------------------------------------
-- Who hears of a late ticket: the managers of its team and of the teams above it who read it (not its owner), else the
-- active owners and admins (not its owner when someone else is left).
create or replace function app.ticket_escalation_recipients(p_org uuid, p_team uuid, p_owner uuid)
returns table (user_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_team is not null then
    return query
      with recursive chain as (
        select t.id, t.parent_team_id, 1 as depth
          from public.teams t where t.organization_id = p_org and t.id = p_team
        union all
        select t.id, t.parent_team_id, c.depth + 1
          from public.teams t
          join chain c on t.id = c.parent_team_id
         where c.depth < 10
      )
      select distinct tm.user_id
        from chain c
        join public.team_members tm on tm.team_id = c.id and tm.is_manager
        join public.memberships m on m.organization_id = p_org and m.user_id = tm.user_id and m.status = 'active'
       where tm.user_id is distinct from p_owner
         and m.role <> 'viewer'
         and app.user_can_read_record(p_org, tm.user_id, p_owner, p_team);
    if found then
      return;
    end if;
  end if;
  return query
    select m.user_id from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
       and m.user_id is distinct from p_owner;
  if found then
    return;
  end if;
  return query
    select m.user_id from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
       and m.user_id = p_owner;
end;
$$;
revoke all on function app.ticket_escalation_recipients(uuid, uuid, uuid) from public, anon, authenticated, service_role;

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
      -- this ticket's changes are rolled back; it is looked at again next run
      raise warning 'ticket escalation % failed: %', v_row.id, sqlstate;
    end;
  end loop;
  return v_done;
end;
$$;
revoke all on function app.escalate_tickets(integer, integer, interval) from public, anon, authenticated, service_role;

-- existing businesses: once (an insert into the new table; a re-run adds only a missing priority)
select app.seed_ticket_targets(o.id) from public.organizations o;
-- tickets made before this file (none on hosted: the key is off everywhere) get their due times on the next priority change

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-ticket-escalations', '4-59/5 * * * *', 'select app.escalate_tickets();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
