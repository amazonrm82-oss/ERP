-- =============================================================================
-- RVW-246 (weekly review of 27 December 2026): a ticket's number is never given again after a delete
-- =============================================================================
-- app.ticket_counters (RLS on, no grants; one row per business, cascades with it): the last ticket number given, the
-- pattern of app.order_delivery_counters (021674). app.tickets_check (021693's body, the numbering lines only) takes the
-- next number from it under the same per-business lock; a business with tickets made before starts from its highest
-- number. Deleting the newest ticket no longer hands its "#N" to the next one, so notices, escalation rows and audit
-- entries never point at another ticket.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create table if not exists app.ticket_counters (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  last_number     integer not null check (last_number >= 1)
);
alter table app.ticket_counters enable row level security;
revoke all on app.ticket_counters from public, anon, authenticated, service_role;

-- 021693's body, the numbering lines only
create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
begin
  if tg_op = 'INSERT' then
    -- an outsider gets RLS's plain refusal next and learns nothing about the plan or the numbers
    if auth.uid() is not null and not app.is_member(new.organization_id) then
      new.number := 0;
      return new;
    end if;
    if not app.org_has_feature(new.organization_id, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tickets:' || new.organization_id::text, 0));
    -- RVW-246 (021722): a per-business counter, so a deleted ticket's number is never given again. A business that had
    -- tickets before starts from its highest number on its next ticket.
    insert into app.ticket_counters as c (organization_id, last_number)
    values (new.organization_id,
            coalesce((select max(t.number) from public.tickets t where t.organization_id = new.organization_id), 0) + 1)
    on conflict (organization_id) do update set last_number = greatest(c.last_number, excluded.last_number - 1) + 1
    returning c.last_number into new.number;
    new.opened_via := 'manual';
    new.first_response_at := null;
    new.resolved_at := null;
    new.closed_at := null;
    -- TKT-01 review (021693): the detach columns are the server's
    new.former_contact_id := null;
    new.former_company_id := null;
    new.customer_deleted_at := null;
  else
    new.number := old.number;
    new.opened_via := old.opened_via;
    new.created_at := old.created_at;
    -- TKT-01 review (021693): only the purge's detach (app.tickets_detach_customer, which marks the transaction and runs
    -- inside a trigger) changes them
    if not (pg_trigger_depth() > 1 and current_setting('app.ticket_detach', true) = 'on') then
      new.former_contact_id := old.former_contact_id;
      new.former_company_id := old.former_company_id;
      new.customer_deleted_at := old.customer_deleted_at;
    end if;
  end if;

  -- the owner: an active member who is not a viewer
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    select m.role, m.status::text into v_role, v_status
      from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.owner_id;
    if v_role is null or v_role = 'viewer' or v_status <> 'active' then
      raise exception 'this person cannot own a ticket' using errcode = 'P0001', hint = 'ticket:owner';
    end if;
  end if;

  -- a person picks only an active category (a hidden one stays on the tickets that have it)
  if new.category_id is not null and auth.uid() is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    select c.is_active into v_active from public.ticket_categories c
     where c.organization_id = new.organization_id and c.id = new.category_id;
    if not coalesce(v_active, false) then
      raise exception 'this category is not on the list' using errcode = 'P0001', hint = 'ticket:category';
    end if;
  end if;

  -- first response: the first time the ticket leaves 'new' (never cleared)
  if new.status <> 'new' and (tg_op = 'INSERT' or old.first_response_at is null) then
    new.first_response_at := now();
  elsif tg_op = 'UPDATE' then
    new.first_response_at := old.first_response_at;
  end if;
  -- resolved: set when the ticket enters resolved or closed, cleared when it is opened again
  if new.status in ('resolved', 'closed') then
    if tg_op = 'INSERT' or old.status not in ('resolved', 'closed') then
      new.resolved_at := now();
    else
      new.resolved_at := old.resolved_at;
    end if;
  else
    new.resolved_at := null;
  end if;
  if new.status = 'closed' then
    if tg_op = 'INSERT' or old.status <> 'closed' then
      new.closed_at := now();
    else
      new.closed_at := old.closed_at;
    end if;
  else
    new.closed_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_check() from public, anon, authenticated, service_role;
