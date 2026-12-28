-- =============================================================================
-- PRJ-05: billable hours of a project become a line in a DRAFT order (owner (906) ב: hours, no usage-based billing; never
-- SUB-10's recurring billing)
-- =============================================================================
-- Lead's choices (recorded in DECISIONS.md by the lead): the document is a draft ORDER (ORD-01's manual draft) on the
-- project's deal, else its contact, else its company, made or reused with the person's own session, so every order rule
-- holds (RLS orders_insert / order_lines_insert: the `orders` key and app.order_editable; app.orders_check and
-- app.order_lines_check). One billing makes ONE line: "שעות עבודה: <project>", quantity = the hours (minutes / 60, three
-- decimals, the line's own limit), the hourly price the person gives (a typed price, price_source 'manual', in the order's own VAT mode). No new
-- plan key: the existing `projects` key, and the hours' own `time_tracking` (lead's choice).
--
-- * time_entries.billed_order_line_id (server only: no client grant): the order line that billed the entry. Composite FK
--   to order_lines (organization_id, id), ON DELETE SET NULL of the column, added not valid here and validated in
--   021902. Deleting the line, or the draft order (its lines cascade), releases the hours at once; a numbered order's
--   lines cannot be deleted, so its hours stay billed (a cancelled order keeps them billed too; owner question).
-- * app.time_entries_guard (021687's body plus two parts): the FK's own release (only the mark cleared, at trigger depth
--   > 1) passes before any person rule, so deleting a draft order never fails on the hours' plan key; and a person never
--   changes the person, project, task, date, minutes or billable mark of a billed entry (hint time_entry:billed).
-- * BEFORE DELETE trigger time_entries_billed_delete: a person never deletes a billed entry (hint time_entry:billed); a
--   cascade (a task's or the business's delete, trigger depth > 1) passes.
-- * public.project_bill_hours(org, project, entries, unit_price, order default null) (INVOKER: the project, the entries
--   and the order are read under the caller's RLS, and the order and its line are written as the caller): the project the
--   caller reads; every given entry of that project, finished, billable, not billed and read by the caller (else hint
--   project_bill:entries); keys projects + time_tracking (orders through the order's own policy); an existing order must
--   be a draft the caller reads of the project's own deal (else contact, else company) (hint project_bill:order); with no
--   order a new draft is made on the project's deal, else contact, else company (hint project_bill:no_customer). Then
--   app.project_hours_mark marks the entries.
-- * app.project_hours_mark(org, line, entries) (definer, granted to authenticated for that wrapper only; it judges again
--   by itself): the line was made in this transaction (created_at = now()) on a draft order the caller may edit
--   (app.order_editable) and bills nothing yet; the entries are locked FOR UPDATE, of one project the caller reads
--   (app.can_read_record and app.project_deal_scope_ok 'view'), finished, billable, not billed and within the caller's
--   reach (app.time_entry_access); the line's quantity equals their hours. Anything else raises and the whole billing rolls
--   back. A direct call can only mark hours the caller reads onto a line they just made with exactly those hours.
-- * BEFORE UPDATE OF quantity trigger order_lines_billed_hours (definer: it reads hours the caller may not read; an
--   outsider gets RLS's plain answer first): a person never changes the quantity of a line that billed hours (hint
--   order_line:billed_hours); to change it, delete the line and bill again.
-- Accepted (review): deleting a task deletes its billed entries by cascade, so a draft line may stand with fewer (or no)
-- hours behind it; the line keeps what it billed.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

alter table public.time_entries add column if not exists billed_order_line_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'time_entries_billed_line_fkey' and conrelid = 'public.time_entries'::regclass) then
    alter table public.time_entries add constraint time_entries_billed_line_fkey foreign key (organization_id, billed_order_line_id)
      references public.order_lines (organization_id, id) on delete set null (billed_order_line_id) not valid;
  end if;
end;
$$;
create index if not exists time_entries_billed_line_idx on public.time_entries (organization_id, billed_order_line_id);

comment on column public.time_entries.billed_order_line_id is 'PRJ-05: the order line that billed this entry (server only); cleared when the draft line or order is deleted';

-- ----------------------------------------------------------------------------
-- app.time_entries_guard: 021687's body plus the release and the billed freeze
-- ----------------------------------------------------------------------------
create or replace function app.time_entries_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_task_project uuid;
begin
  -- PRJ-05: the order line's FK releasing the mark (a draft line or order deleted) changes nothing else; never refused
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1
     and old.billed_order_line_id is not null and new.billed_order_line_id is null
     and row(new.user_id, new.project_id, new.task_id, new.entry_date, new.minutes, new.running_since, new.description, new.billable)
         is not distinct from row(old.user_id, old.project_id, old.task_id, old.entry_date, old.minutes, old.running_since, old.description, old.billable) then
    return new;
  end if;
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null then
    if not coalesce(app.org_has_feature(new.organization_id, 'time_tracking'), false) then
      raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.memberships m
                                         where m.organization_id = new.organization_id and m.user_id = new.user_id
                                           and m.status = 'active' and m.role <> 'viewer') then
      raise exception 'the person is not an active member' using errcode = 'P0001', hint = 'time_entry:user';
    end if;
    -- PRJ-05: a billed entry keeps what the order line counted
    if tg_op = 'UPDATE' and old.billed_order_line_id is not null
       and row(new.user_id, new.project_id, new.task_id, new.entry_date, new.minutes, new.billable)
           is distinct from row(old.user_id, old.project_id, old.task_id, old.entry_date, old.minutes, old.billable) then
      raise exception 'the entry was billed' using errcode = 'P0001', hint = 'time_entry:billed';
    end if;
    -- a person starts a stopwatch only now, and only stops one
    if tg_op = 'INSERT' then
      if new.running_since is not null then
        new.running_since := now();
        new.minutes := null;
        select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
        new.entry_date := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
      end if;
    elsif new.running_since is not null and new.running_since is distinct from old.running_since then
      raise exception 'a stopwatch cannot be moved' using errcode = 'P0001', hint = 'time_entry:running';
    end if;
  end if;
  -- review L2: an entry of a task always names the task's project; another project is refused
  if new.task_id is not null
     and (tg_op = 'INSERT' or new.task_id is distinct from old.task_id or new.project_id is distinct from old.project_id) then
    select t.project_id into v_task_project
      from public.tasks t where t.organization_id = new.organization_id and t.id = new.task_id;
    -- delta review 3: a task with no project keeps the project the entry names
    if found and v_task_project is not null then
      if new.project_id is not null and new.project_id is distinct from v_task_project
         and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id or new.task_id is distinct from old.task_id) then
        raise exception 'the task belongs to another project' using errcode = 'P0001', hint = 'time_entry:project';
      end if;
      new.project_id := v_task_project;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.time_entries_guard() from public, anon, authenticated, service_role;

-- A person never deletes a billed entry (delete the order line first); a cascade passes
create or replace function app.time_entries_billed_delete() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.billed_order_line_id is not null and auth.uid() is not null and pg_trigger_depth() = 1
     and app.is_member(old.organization_id) then
    raise exception 'the entry was billed' using errcode = 'P0001', hint = 'time_entry:billed';
  end if;
  return old;
end;
$$;
revoke all on function app.time_entries_billed_delete() from public, anon, authenticated, service_role;
create or replace trigger time_entries_billed_delete before delete on public.time_entries
  for each row execute function app.time_entries_billed_delete();

-- A line that billed hours keeps its quantity (delete it and bill again)
create or replace function app.order_lines_billed_hours() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.quantity is distinct from old.quantity
     and exists (select 1 from public.time_entries e where e.organization_id = old.organization_id and e.billed_order_line_id = old.id) then
    raise exception 'the line billed hours' using errcode = 'P0001', hint = 'order_line:billed_hours';
  end if;
  return new;
end;
$$;
revoke all on function app.order_lines_billed_hours() from public, anon, authenticated, service_role;
create or replace trigger order_lines_billed_hours before update of quantity on public.order_lines
  for each row execute function app.order_lines_billed_hours();

-- ----------------------------------------------------------------------------
-- Marking the billed hours (definer, judged again by itself)
-- ----------------------------------------------------------------------------
create or replace function app.project_hours_mark(p_org uuid, p_line uuid, p_entries uuid[]) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_line record;
  v_project record;
  v_count integer;
  v_minutes bigint;
  v_projects integer;
  v_project_id uuid;
  v_marked integer;
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_entries is null or cardinality(p_entries) = 0 or cardinality(p_entries) > 500 then
    raise exception 'pick the hours to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  -- the line: made in this transaction, on a draft order the caller may edit, billing nothing yet
  select l.id, l.quantity, o.status, o.deal_id, o.contact_id, o.company_id into v_line
    from public.order_lines l
    join public.orders o on o.organization_id = l.organization_id and o.id = l.order_id
   where l.organization_id = p_org and l.id = p_line and l.created_at = now()
   for update of o;
  if not found or v_line.status <> 'draft'
     or not coalesce(app.order_editable(p_org, v_line.deal_id, v_line.contact_id, v_line.company_id), false)
     or exists (select 1 from public.time_entries e where e.organization_id = p_org and e.billed_order_line_id = p_line) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the entries, locked
  perform 1 from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries)
   order by e.id
   for update;
  select count(*), coalesce(sum(e.minutes), 0), count(distinct e.project_id), min(e.project_id::text)::uuid
    into v_count, v_minutes, v_projects, v_project_id
    from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries)
     and e.project_id is not null and e.billable and e.minutes is not null and e.running_since is null
     and e.billed_order_line_id is null
     and app.time_entry_access(p_org, e.user_id);
  if v_count <> (select count(distinct x) from unnest(p_entries) x) or v_projects <> 1 then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  select p.owner_id, p.team_id, p.deal_id into v_project
    from public.projects p where p.organization_id = p_org and p.id = v_project_id;
  if not found or not app.can_read_record(p_org, v_project.owner_id, v_project.team_id)
     or not coalesce(app.project_deal_scope_ok(p_org, v_project.deal_id, 'view'), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_line.quantity <> round(v_minutes::numeric / 60, 3) then
    raise exception 'the line does not match the hours' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  update public.time_entries e
     set billed_order_line_id = p_line
   where e.organization_id = p_org and e.id = any(p_entries) and e.billed_order_line_id is null;
  get diagnostics v_marked = row_count;
  if v_marked <> v_count then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  return v_marked;
end;
$$;
revoke all on function app.project_hours_mark(uuid, uuid, uuid[]) from public, anon, service_role;
grant execute on function app.project_hours_mark(uuid, uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Billing the hours (invoker: RLS decides what is read and written)
-- ----------------------------------------------------------------------------
create or replace function public.project_bill_hours(p_org uuid, p_project uuid, p_entries uuid[], p_unit_price_agorot bigint,
                                                    p_order uuid default null)
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_project record;
  v_wanted integer;
  v_count integer;
  v_minutes bigint;
  v_from date;
  v_to date;
  v_order uuid := p_order;
  v_order_row record;
  v_position integer;
  v_line uuid;
  v_hours numeric;
begin
  if p_entries is null or cardinality(p_entries) = 0 or cardinality(p_entries) > 500 then
    raise exception 'pick the hours to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  if p_unit_price_agorot is null or p_unit_price_agorot < 0 or p_unit_price_agorot > 100000000 then
    raise exception 'the hourly price is not valid' using errcode = 'P0001', hint = 'project_bill:price';
  end if;
  -- the project the caller reads (RLS, the restrictive policies included)
  select p.id, p.name, p.deal_id, p.contact_id, p.company_id into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'time_tracking'), false) then
    raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
  end if;
  -- the entries the caller reads, of this project, finished, billable and not billed
  select count(distinct x) into v_wanted from unnest(p_entries) x;
  select count(*), coalesce(sum(e.minutes), 0), min(e.entry_date), max(e.entry_date)
    into v_count, v_minutes, v_from, v_to
    from public.time_entries e
   where e.organization_id = p_org and e.id = any(p_entries) and e.project_id = p_project
     and e.billable and e.minutes is not null and e.running_since is null and e.billed_order_line_id is null;
  if v_count <> v_wanted or v_minutes <= 0 then
    raise exception 'some hours cannot be billed' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;
  v_hours := round(v_minutes::numeric / 60, 3);
  if v_hours <= 0 then
    raise exception 'too few minutes to bill' using errcode = 'P0001', hint = 'project_bill:entries';
  end if;

  if v_order is null then
    if v_project.deal_id is null and v_project.contact_id is null and v_project.company_id is null then
      raise exception 'the project has no customer' using errcode = 'P0001', hint = 'project_bill:no_customer';
    end if;
    -- a new draft on the project's deal, else its contact, else its company (the order's own rules fill the rest)
    if v_project.deal_id is not null then
      insert into public.orders (organization_id, deal_id) values (p_org, v_project.deal_id) returning id into v_order;
    elsif v_project.contact_id is not null then
      insert into public.orders (organization_id, contact_id) values (p_org, v_project.contact_id) returning id into v_order;
    else
      insert into public.orders (organization_id, company_id) values (p_org, v_project.company_id) returning id into v_order;
    end if;
  else
    select o.id, o.status, o.deal_id, o.contact_id, o.company_id into v_order_row
      from public.orders o where o.organization_id = p_org and o.id = v_order;
    if not found or v_order_row.status <> 'draft'
       or not (case when v_project.deal_id is not null then v_order_row.deal_id = v_project.deal_id
                    when v_project.contact_id is not null then v_order_row.contact_id = v_project.contact_id
                    when v_project.company_id is not null then v_order_row.company_id = v_project.company_id
                    else false end) then
      raise exception 'pick a draft order of the project''s customer' using errcode = 'P0001', hint = 'project_bill:order';
    end if;
  end if;

  select coalesce(max(l.position), -1) + 1 into v_position
    from public.order_lines l where l.organization_id = p_org and l.order_id = v_order;
  insert into public.order_lines (organization_id, order_id, position, name, description, quantity, unit_price_agorot,
                                  vat_exempt, billing, price_source)
  values (p_org, v_order, least(v_position, 100000),
          left('שעות עבודה: ' || v_project.name, 300),
          case when v_from = v_to then 'שעות מ-' || to_char(v_from, 'DD/MM/YYYY')
               else 'שעות מ-' || to_char(v_from, 'DD/MM/YYYY') || ' עד ' || to_char(v_to, 'DD/MM/YYYY') end,
          v_hours, p_unit_price_agorot, false, 'one_time', 'manual')
  returning id into v_line;

  perform app.project_hours_mark(p_org, v_line, p_entries);
  return jsonb_build_object('order_id', v_order, 'line_id', v_line, 'entries', v_count, 'minutes', v_minutes);
end;
$$;
revoke all on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) from public, anon;
grant execute on function public.project_bill_hours(uuid, uuid, uuid[], bigint, uuid) to authenticated;

notify pgrst, 'reload schema';
