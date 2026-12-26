-- =============================================================================
-- Support tickets: delta review 3 (lane/w5-g)
-- =============================================================================
-- * app.ticket_recipient_may_read(org, ticket, user) (definer, no grants): the read rule of tickets_customer_limit_* and
--   tickets_detached_limit_* for a named person (owners/admins and the ticket's owner always; a ticket a purge left without
--   a customer: managers by role too; else every contact and company it names readable by that person:
--   app.user_can_read_record and the PRM-03 view scope, app.user_role_scope_covers). app.escalate_tickets (021727's body)
--   sends only to the recipients who pass it, else to the active owners and admins.
-- * The four restrictive policies keep their meaning with the plain column test first, so a row with no customer (or one
--   not detached) skips the helper calls.
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

create or replace function app.ticket_recipient_may_read(p_org uuid, p_ticket uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_t record;
  v_role public.membership_role;
  v_c record;
begin
  select m.role into v_role from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
  if v_role is null then
    return false;
  end if;
  select t.owner_id, t.contact_id, t.company_id, t.former_contact_id, t.former_company_id into v_t
    from public.tickets t where t.organization_id = p_org and t.id = p_ticket;
  if not found then
    return false;
  end if;
  if v_role in ('owner', 'admin') or v_t.owner_id is not distinct from p_user then
    return true;
  end if;
  if v_t.contact_id is null and v_t.company_id is null then
    return (v_t.former_contact_id is null and v_t.former_company_id is null) or v_role = 'manager';
  end if;
  if v_t.contact_id is not null then
    select c.owner_id, c.team_id, c.created_by into v_c from public.contacts c
     where c.organization_id = p_org and c.id = v_t.contact_id;
    if not found or not app.user_can_read_record(p_org, p_user, v_c.owner_id, v_c.team_id)
       or not app.user_role_scope_covers(p_org, p_user, 'contact', 'view', v_c.owner_id, v_c.team_id, v_c.created_by) then
      return false;
    end if;
  end if;
  if v_t.company_id is not null then
    select co.owner_id, co.team_id, co.created_by into v_c from public.companies co
     where co.organization_id = p_org and co.id = v_t.company_id;
    if not found or not app.user_can_read_record(p_org, p_user, v_c.owner_id, v_c.team_id)
       or not app.user_role_scope_covers(p_org, p_user, 'company', 'view', v_c.owner_id, v_c.team_id, v_c.created_by) then
      return false;
    end if;
  end if;
  return true;
end;
$$;
revoke all on function app.ticket_recipient_may_read(uuid, uuid, uuid) from public, anon, authenticated, service_role;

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
        from (
          -- TKT review 3 (021728): only people who may read the ticket under the customer rules of its policies (a
          -- detached ticket: owners, admins, managers by role and its owner); when none is left, the active owners and
          -- admins, who always may
          with picked as (
            select r.user_id
              from app.ticket_escalation_recipients(v_row.organization_id, v_ticket.team_id, v_ticket.owner_id) r
             where app.ticket_recipient_may_read(v_row.organization_id, v_row.id, r.user_id)
          )
          select p.user_id from picked p
          union
          select m.user_id from public.memberships m
           where m.organization_id = v_row.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
             and not exists (select 1 from picked)
        ) r;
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

alter policy tickets_customer_limit_select on public.tickets
  using ((contact_id is null and company_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
alter policy tickets_customer_limit_update on public.tickets
  using ((contact_id is null and company_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
alter policy tickets_customer_limit_delete on public.tickets
  using ((contact_id is null and company_id is null)
             or app.is_admin(organization_id) or owner_id = (select auth.uid())
             or ((contact_id is null or exists (select 1 from public.contacts c
                                                 where c.organization_id = tickets.organization_id and c.id = tickets.contact_id))
                 and (company_id is null or exists (select 1 from public.companies co
                                                     where co.organization_id = tickets.organization_id and co.id = tickets.company_id))));
alter policy tickets_detached_limit_select on public.tickets
  using (not (contact_id is null and company_id is null
                  and (former_contact_id is not null or former_company_id is not null))
             or owner_id = (select auth.uid())
             or app.is_admin(organization_id)
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false));
alter policy tickets_detached_limit_update on public.tickets
  using (not (contact_id is null and company_id is null
                  and (former_contact_id is not null or former_company_id is not null))
             or owner_id = (select auth.uid())
             or app.is_admin(organization_id)
             or coalesce(app.role_in(organization_id) in ('owner', 'admin', 'manager'), false));

notify pgrst, 'reload schema';
