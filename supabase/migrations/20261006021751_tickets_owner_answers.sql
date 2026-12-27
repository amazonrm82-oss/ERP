-- =============================================================================
-- Support tickets: the owner's answers of 27 December 2026 (938 ב, 940 ב, 942 ב, 944 ב)
-- =============================================================================
-- * (938) ב: "first response" is recorded only when a reply is logged, never when the ticket leaves 'new'.
--   public.ticket_replies is deliberately not audited: it is an append-only log that keeps who and when itself, and the
--   ticket's own audit entry records the last_reply_at / first_response_at it stamps; its note is emptied by
--   app.tickets_erase (privacy erasure) and the rows go with the ticket.
--   public.ticket_replies: a log of the answers a person gave the customer (ticket, channel, an optional note of up to 5,000
--   characters; who and when are the server's). Read by whoever reads the ticket; logged by whoever may change it (the
--   insert policy asks app.ticket_reply_allowed, a row lock taken under the person's own rights, so tickets_update's USING
--   and its restrictive update policies decide, with the write right; the key is judged by the insert trigger); never
--   changed or removed by a person; cascades with the ticket. The ticket's server-only last_reply_at is set (definer
--   trigger app.ticket_replies_stamp, after the row passed its policy), and first_response_at the first time, only through
--   that path
--   (app.tickets_check: the transaction setting app.ticket_reply names the ticket and the write runs inside a trigger); a
--   first reply on a 'new' ticket moves it to 'open'. The response target and the escalation follow first_response_at as
--   before. Owner (983) ב: a ticket that has no reply logged loses the first response the old rule gave it by leaving 'new'
--   (021753, the server's update under the setting app.ticket_first_response_clear, honoured only without a session).
-- * (940) ב: the escalation notice also goes to the ticket's owner (an active member who is not a viewer), under the same
--   reading rule as every recipient (app.ticket_recipient_may_read, which always lets the owner through); the managers, or
--   else the owners and admins, are told as before. app.escalate_tickets: 021695's body plus the owner and the rules below.
-- * (942) ב: deleting a ticket moves it to the recycle bin. tickets.deleted_at (a person moves it in and out through
--   app.guard_soft_delete, the records' rule: app.can_delete_record = owners, admins and the team's managers); a person
--   changes nothing else on a binned ticket (hint ticket:in_trash); removing one for good is for owners and admins and only
--   from the bin (tickets_delete altered, as leads); the server removes binned tickets 30 days after they were binned
--   through app.run_tickets_trash_purge (pg_cron crm-tickets-purge, 02:26 UTC), which calls the hand-pasted
--   app.tickets_trash_purge_rows (next file; a no-op until pasted). The escalation, the report and the app's lists, counts
--   and search skip binned tickets.
-- * (944) ב: the response and resolution clocks stop while the ticket is 'waiting' for the customer. tickets.waiting_since
--   (server only) is set when it enters 'waiting'; when it leaves, the working minutes it waited (app.ticket_working_minutes,
--   the rule of app.response_deadline: working hours, never a rest day or holiday) are added to
--   response_paused_minutes (while no first response) and resolve_paused_minutes (server only), and each due time is
--   worked out again as the target plus the paused minutes from its start, so the due time moves by the time waited. A
--   clock that was already late when the wait began keeps its due time; a reply logged during a wait counts the wait so far;
--   a reopening starts the resolution clock again with nothing paused. While a ticket waits the escalation and the report's
--   "late now" judge it at the moment the wait began. The paused minutes are capped at 500,000 working minutes, and a due
--   time app.response_deadline cannot reach within its 400-day walk falls back to the full target counted from now, so a
--   ticket with a target never loses its due time.
-- * app.tickets_check: 021722's body (RVW-246's ticket counter) plus the rules above. app.tickets_due: 021694's body plus the pause.
--   public.report_tickets: 021692's body plus the bin and the pause; a ticket resolved or closed with no reply logged is not
--   measured for the response. app.tickets_erase: 021694's body plus the reply notes.
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Columns
-- ----------------------------------------------------------------------------
alter table public.tickets add column if not exists deleted_at timestamptz;
alter table public.tickets add column if not exists last_reply_at timestamptz;
alter table public.tickets add column if not exists waiting_since timestamptz;
alter table public.tickets add column if not exists response_paused_minutes integer not null default 0;
alter table public.tickets add column if not exists resolve_paused_minutes integer not null default 0;
comment on column public.tickets.deleted_at is 'when the ticket was moved to the recycle bin (owner (942) ב)';
comment on column public.tickets.last_reply_at is 'server only: when a reply to the customer was last logged (public.ticket_replies)';
comment on column public.tickets.waiting_since is 'server only: when the ticket entered waiting (its clocks stop, owner (944) ב)';
comment on column public.tickets.response_paused_minutes is 'server only: working minutes the response clock was stopped';
comment on column public.tickets.resolve_paused_minutes is 'server only: working minutes the resolution clock was stopped since it started';

-- a person moves a ticket in and out of the bin (app.guard_soft_delete)
grant update (deleted_at) on public.tickets to authenticated;

create index if not exists tickets_deleted_idx on public.tickets (deleted_at) where deleted_at is not null;

-- ----------------------------------------------------------------------------
-- Working minutes between two moments (the rule of app.response_deadline; keep the two in step)
-- ----------------------------------------------------------------------------
create or replace function app.ticket_working_minutes(p_org uuid, p_from timestamptz, p_to timestamptz) returns numeric
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_hours jsonb;
  v_from timestamp;
  v_to timestamp;
  v_day date;
  v_ranges jsonb;
  v_range record;
  v_start timestamp;
  v_end timestamp;
  v_sum numeric := 0;
  i integer;
begin
  if p_org is null or p_from is null or p_to is null or p_to <= p_from then
    return 0;
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  if v_zone is null then
    return 0;
  end if;
  select c.working_hours into v_hours from public.org_calendar_settings c where c.organization_id = p_org;
  v_from := p_from at time zone v_zone;
  v_to := p_to at time zone v_zone;
  v_day := v_from::date;
  for i in 0 .. 400 loop
    exit when v_day > v_to::date;
    if not app.org_rest_day(p_org, v_day) then
      if v_hours is null then
        v_ranges := '[{"start": "00:00", "end": "23:59"}]'::jsonb;
      else
        v_ranges := v_hours -> (array['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[extract(dow from v_day)::int + 1];
        if v_ranges is not null and jsonb_typeof(v_ranges) <> 'array' then
          v_ranges := jsonb_build_array(v_ranges);
        end if;
      end if;
      if v_ranges is not null then
        for v_range in
          select (r.value ->> 'start') as s, (r.value ->> 'end') as e
            from jsonb_array_elements(v_ranges) r
        loop
          v_start := greatest(v_day + v_range.s::time, v_from);
          -- a range ending 23:59 runs to midnight (app.hours_cover)
          v_end := least(case when v_range.e = '23:59' then v_day + 1 else v_day + v_range.e::time end, v_to);
          if v_end > v_start then
            v_sum := v_sum + extract(epoch from v_end - v_start) / 60;
          end if;
        end loop;
      end if;
    end if;
    v_day := v_day + 1;
  end loop;
  return v_sum;
end;
$$;
revoke all on function app.ticket_working_minutes(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.tickets_check: 021722's body (the counter) plus the reply, the bin and the wait (938 ב, 942 ב, 944 ב)
-- ----------------------------------------------------------------------------
create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
  -- (938) ב: this write is the reply log's own (app.ticket_replies_log names the ticket, inside a trigger)
  v_reply  boolean := tg_op = 'UPDATE' and pg_trigger_depth() > 1
                      and coalesce(current_setting('app.ticket_reply', true), '') = new.id::text;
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
    -- owner answers (021751): a new ticket is not binned and has no reply yet
    new.deleted_at := null;
    new.last_reply_at := null;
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
    -- (942) ב: a person changes nothing on a binned ticket but taking it out of the bin (the server's own writes pass: a
    -- merge, a purge's detach, a handover, the erasure)
    if old.deleted_at is not null and new.deleted_at is not null
       and auth.uid() is not null and pg_trigger_depth() <= 1
       and coalesce(current_setting('app.bulk_transfer', true), '') <> 'on'
       and coalesce(current_setting('app.ticket_server', true), '') <> 'on' then
      raise exception 'this ticket is in the recycle bin' using errcode = 'P0001', hint = 'ticket:in_trash';
    end if;
    -- (938) ב: the last reply is the reply log's
    if v_reply then
      new.last_reply_at := now();
    else
      new.last_reply_at := old.last_reply_at;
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

  -- (938) ב: first response = the first reply logged (never cleared); a first reply on a 'new' ticket opens it
  if tg_op = 'UPDATE' then
    if v_reply and old.first_response_at is null then
      new.first_response_at := now();
      if old.status = 'new' and new.status = 'new' then
        new.status := 'open';
      end if;
    elsif auth.uid() is null and coalesce(current_setting('app.ticket_first_response_clear', true), '') = 'on'
          and new.first_response_at is null
          and not exists (select 1 from public.ticket_replies r
                           where r.organization_id = new.organization_id and r.ticket_id = new.id) then
      -- owner (983) ב: the server's one-off clear (021753, no session) of a stamp the old rule made on a ticket that has no
      -- reply logged
      new.first_response_at := null;
    else
      new.first_response_at := old.first_response_at;
    end if;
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
  -- (944) ב: when the current wait for the customer began
  if new.status = 'waiting' then
    if tg_op = 'INSERT' or old.status <> 'waiting' or old.waiting_since is null then
      new.waiting_since := now();
    else
      new.waiting_since := old.waiting_since;
    end if;
  else
    new.waiting_since := null;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_check() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.tickets_due: 021694's body plus the stopped clock (944 ב)
-- ----------------------------------------------------------------------------
create or replace function app.tickets_due() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_response integer;
  v_resolve integer;
  -- TKT review 2 (021694): opened again from resolved or closed in this write
  v_reopen boolean := tg_op = 'UPDATE' and old.status in ('resolved', 'closed') and new.status in ('new', 'open', 'waiting');
  -- (944) ב: a wait for the customer ends in this write, or a reply is logged during one (app.tickets_check ran first)
  v_wait_end boolean := tg_op = 'UPDATE' and old.status = 'waiting' and new.status <> 'waiting' and old.waiting_since is not null;
  v_wait_reply boolean := tg_op = 'UPDATE' and old.status = 'waiting' and new.status = 'waiting' and old.waiting_since is not null
                          and old.first_response_at is null and new.first_response_at is not null;
  v_waited integer;
  v_recalc_response boolean := tg_op = 'INSERT';
  v_recalc_resolve boolean := tg_op = 'INSERT';
begin
  -- an outsider is refused by RLS next; nothing to work out for them
  if tg_op = 'INSERT' and auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  -- server only: when the ticket was last opened again (kept for every writer, set by the reopening itself), and the
  -- paused minutes (kept for every writer, moved only below)
  if tg_op = 'INSERT' then
    new.reopened_at := null;
    new.response_paused_minutes := 0;
    new.resolve_paused_minutes := 0;
  else
    new.reopened_at := case when v_reopen then now() else old.reopened_at end;
    new.response_paused_minutes := old.response_paused_minutes;
    new.resolve_paused_minutes := old.resolve_paused_minutes;
    if new.priority is distinct from old.priority then
      v_recalc_response := true;
      v_recalc_resolve := true;
    end if;
    -- (944) ב: the working minutes waited are added to a clock that was still in time when the wait began; a clock already
    -- late then keeps its due time
    if v_wait_end or v_wait_reply then
      v_waited := least(ceil(app.ticket_working_minutes(new.organization_id, old.waiting_since, now())), 500000)::integer;
      if old.first_response_at is null and old.response_due_at is not null and old.response_due_at > old.waiting_since then
        new.response_paused_minutes := least(old.response_paused_minutes + v_waited, 500000);
        v_recalc_response := true;
      end if;
      if v_wait_end and old.resolve_due_at is not null and old.resolve_due_at > old.waiting_since then
        new.resolve_paused_minutes := least(old.resolve_paused_minutes + v_waited, 500000);
        v_recalc_resolve := true;
      end if;
    end if;
    -- TKT-01 review (021693): a resolved or closed ticket opened again gets a new resolution time from the moment it was
    -- opened again, with nothing paused, and may be escalated for it again (the response target is not reopened)
    if v_reopen then
      new.resolve_paused_minutes := 0;
      v_recalc_resolve := true;
    end if;
  end if;

  if not v_recalc_response and not v_recalc_resolve then
    -- the escalation job (no session) sets its own marks; a person's write keeps the server's values
    if auth.uid() is not null then
      new.response_due_at := old.response_due_at;
      new.resolve_due_at := old.resolve_due_at;
      new.response_escalated_at := old.response_escalated_at;
      new.resolve_escalated_at := old.resolve_escalated_at;
    end if;
    return new;
  end if;

  select t.response_minutes, t.resolve_minutes into v_response, v_resolve
    from public.ticket_targets t where t.organization_id = new.organization_id and t.priority = new.priority;
  if v_recalc_response then
    new.response_due_at := case when v_response is null then null
                                else app.response_deadline(new.organization_id, new.created_at, v_response + new.response_paused_minutes) end;
    -- a target is never lost: when app.response_deadline's 400-day walk cannot reach the start plus the target and the
    -- paused minutes (capped at 500,000 working minutes), the clock counts the full target again from now
    if v_response is not null and new.response_due_at is null then
      new.response_due_at := coalesce(app.response_deadline(new.organization_id, now(), v_response), old.response_due_at);
    end if;
    new.response_escalated_at := case when tg_op = 'INSERT' or new.response_due_at is null or new.response_due_at > now() then null
                                      else old.response_escalated_at end;
  elsif auth.uid() is not null then
    new.response_due_at := old.response_due_at;
    new.response_escalated_at := old.response_escalated_at;
  end if;
  if v_recalc_resolve then
    -- TKT review 2 (021694): the resolution counts from the last reopening, when there was one
    new.resolve_due_at := case when v_resolve is null then null
                               else app.response_deadline(new.organization_id, coalesce(new.reopened_at, new.created_at),
                                                          v_resolve + new.resolve_paused_minutes) end;
    if v_resolve is not null and new.resolve_due_at is null then
      new.resolve_due_at := coalesce(app.response_deadline(new.organization_id, now(), v_resolve), old.resolve_due_at);
    end if;
    new.resolve_escalated_at := case when tg_op = 'INSERT' or new.resolve_due_at is null or new.resolve_due_at > now() then null
                                     else old.resolve_escalated_at end;
  elsif auth.uid() is not null then
    new.resolve_due_at := old.resolve_due_at;
    new.resolve_escalated_at := old.resolve_escalated_at;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_due() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The recycle bin (942 ב)
-- ----------------------------------------------------------------------------
-- moving in or out of the bin: the records' rule (app.can_delete_record on the ticket's owner and team)
create or replace trigger tickets_soft_delete before update of deleted_at on public.tickets
  for each row execute function app.guard_soft_delete();

-- removing for good: owners and admins, only from the bin (as leads); the restrictive customer rule still applies
alter policy tickets_delete on public.tickets
  using (app.is_admin(organization_id) and deleted_at is not null);

-- the nightly removal 30 days after the bin: the hand-pasted app.tickets_trash_purge_rows (a no-op until pasted)
create or replace function app.run_tickets_trash_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.tickets_trash_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.tickets_trash_purge_rows($1)' into v_n using 5000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_tickets_trash_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-tickets-purge', '26 2 * * *', 'select app.run_tickets_trash_purge();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The reply log (938 ב)
-- ----------------------------------------------------------------------------
create table if not exists public.ticket_replies (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id       uuid not null,
  channel         text not null default 'phone' check (channel in ('phone', 'email', 'whatsapp', 'in_person', 'web', 'other')),
  body            text check (body is null or char_length(body) <= 5000),
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint ticket_replies_ticket_fk foreign key (organization_id, ticket_id)
    references public.tickets (organization_id, id) on delete cascade
);

create index if not exists ticket_replies_ticket_idx on public.ticket_replies (organization_id, ticket_id, created_at);

alter table public.ticket_replies enable row level security;

revoke all on public.ticket_replies from anon, authenticated;
grant select on public.ticket_replies to authenticated;
grant insert (organization_id, ticket_id, channel, body) on public.ticket_replies to authenticated;

-- Whoever may change the ticket logs a reply: a row lock taken under the person's own rights (security invoker; SELECT
-- ... FOR NO KEY UPDATE passes only the rows tickets_update's USING and its restrictive update policies let through), on
-- a ticket that is not in the bin. The policy below asks it with the business's write right.
create or replace function app.ticket_reply_allowed(p_org uuid, p_ticket uuid) returns boolean
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  perform 1 from public.tickets t
   where t.organization_id = p_org and t.id = p_ticket and t.deleted_at is null
     for no key update of t;
  return found;
end;
$$;
revoke all on function app.ticket_reply_allowed(uuid, uuid) from public, anon, service_role;
grant execute on function app.ticket_reply_allowed(uuid, uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_replies' and policyname = 'ticket_replies_select') then
    create policy ticket_replies_select on public.ticket_replies for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.tickets t
                          where t.organization_id = ticket_replies.organization_id and t.id = ticket_replies.ticket_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_replies' and policyname = 'ticket_replies_insert') then
    create policy ticket_replies_insert on public.ticket_replies for insert to authenticated
      with check (app.can_write(organization_id)
                  and created_by = (select auth.uid())
                  and app.ticket_reply_allowed(organization_id, ticket_id));
  end if;
end;
$$;

-- Who and when are the server's; a member is told plainly when the plan lacks the key or the ticket is binned (an outsider
-- gets RLS's plain refusal and learns nothing).
create or replace function app.ticket_replies_log() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_binned boolean;
begin
  new.created_by := auth.uid();
  new.created_at := now();
  if auth.uid() is not null and app.is_member(new.organization_id) then
    if not app.org_has_feature(new.organization_id, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    select t.deleted_at is not null into v_binned from public.tickets t
     where t.organization_id = new.organization_id and t.id = new.ticket_id;
    if coalesce(v_binned, false) then
      raise exception 'this ticket is in the recycle bin' using errcode = 'P0001', hint = 'ticket:in_trash';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.ticket_replies_log() from public, anon, service_role;
grant execute on function app.ticket_replies_log() to authenticated;

create or replace trigger ticket_replies_log before insert on public.ticket_replies
  for each row execute function app.ticket_replies_log();

-- After the row passed its policy: the ticket's last reply, and app.tickets_check stamps the first response (the
-- transaction setting names the ticket; the write runs inside this trigger).
create or replace function app.ticket_replies_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform set_config('app.ticket_reply', new.ticket_id::text, true);
  update public.tickets t set last_reply_at = now()
   where t.organization_id = new.organization_id and t.id = new.ticket_id and t.deleted_at is null;
  perform set_config('app.ticket_reply', '', true);
  return null;
end;
$$;
revoke all on function app.ticket_replies_stamp() from public, anon, authenticated, service_role;

create or replace trigger ticket_replies_stamp after insert on public.ticket_replies
  for each row execute function app.ticket_replies_stamp();

-- ----------------------------------------------------------------------------
-- app.tickets_erase: 021694's body plus the notes of the tickets' replies
-- ----------------------------------------------------------------------------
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
  -- TKT review 2 (021694): the server's write, also in a business without the tickets key (app.tickets_key_guard)
  perform set_config('app.ticket_server', 'on', true);
  update public.tickets t
     set subject = 'פנייה (פרטי הלקוח נמחקו)', description = null
   where t.organization_id = p_org and t.id = any (v_ids)
     and (t.subject <> 'פנייה (פרטי הלקוח נמחקו)' or t.description is not null);
  get diagnostics v_more = row_count;
  perform set_config('app.ticket_server', '', true);
  v_count := v_count + v_more;
  -- owner answers (021751): the notes of the replies logged on those tickets
  update public.ticket_replies r set body = null
   where r.organization_id = p_org and r.ticket_id = any (v_ids) and r.body is not null;
  get diagnostics v_more = row_count;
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

-- ----------------------------------------------------------------------------
-- app.escalate_tickets: 021695's body plus the owner (940 ב), the bin (942 ב) and the stopped clock (944 ב)
-- ----------------------------------------------------------------------------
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
  v_clock timestamptz;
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
         and exists (select 1 from public.tickets t where t.organization_id = o.id and t.status in ('new', 'open', 'waiting')
                       and t.deleted_at is null)
    ),
    due as (
      select t.id, t.organization_id,
             least(case when t.first_response_at is null and t.response_escalated_at is null then t.response_due_at end,
                   case when t.resolve_escalated_at is null then t.resolve_due_at end) as due_at
        from public.tickets t
        join orgs o on o.id = t.organization_id
       where t.status in ('new', 'open', 'waiting')
         -- (942) ב: a binned ticket is not escalated
         and t.deleted_at is null
         -- TKT-01 review (021693): a ticket that failed 3 times today waits for tomorrow (UTC day)
         and not exists (select 1 from app.ticket_escalation_failures f
                          where f.ticket_id = t.id and f.day = (now() at time zone 'UTC')::date and f.failures >= 3)
         -- (944) ב: a waiting ticket's clock stopped when the wait began
         and ((t.first_response_at is null and t.response_escalated_at is null
               and t.response_due_at <= case when t.status = 'waiting' then least(now(), coalesce(t.waiting_since, now())) else now() end)
              or (t.resolve_escalated_at is null
                  and t.resolve_due_at <= case when t.status = 'waiting' then least(now(), coalesce(t.waiting_since, now())) else now() end))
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
             t.resolve_due_at, t.response_escalated_at, t.resolve_escalated_at, t.deleted_at, t.waiting_since
        into v_ticket
        from public.tickets t
       where t.organization_id = v_row.organization_id and t.id = v_row.id
         for update skip locked;
      if not found or v_ticket.status not in ('new', 'open', 'waiting') or v_ticket.deleted_at is not null then
        continue;
      end if;
      v_clock := case when v_ticket.status = 'waiting' then least(now(), coalesce(v_ticket.waiting_since, now())) else now() end;
      v_response := v_ticket.first_response_at is null and v_ticket.response_escalated_at is null
                    and v_ticket.response_due_at <= v_clock;
      v_resolve := v_ticket.resolve_escalated_at is null and v_ticket.resolve_due_at <= v_clock;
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
          -- TKT review 3 (021695): only people who may read the ticket under the customer rules of its policies (a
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
          union
          -- (940) ב: the ticket's owner too, while an active member who is not a viewer (the reading rule lets them in)
          select m.user_id from public.memberships m
           where m.organization_id = v_row.organization_id and m.user_id = v_ticket.owner_id
             and m.status = 'active' and m.role <> 'viewer'
             and app.ticket_recipient_may_read(v_row.organization_id, v_row.id, m.user_id)
        ) r;
      -- a ticket late for both is told once and marked for both
      update public.tickets t
         set response_escalated_at = case when v_response then now() else t.response_escalated_at end,
             resolve_escalated_at = case when v_resolve then now() else t.resolve_escalated_at end
       where t.organization_id = v_row.organization_id and t.id = v_row.id;
      v_done := v_done + 1;
    exception when others then
      -- this ticket's changes are rolled back; it is looked at again next run, and after 3 failures in a UTC day it waits
      -- for the next day (TKT-01 review, 021693)
      raise warning 'ticket escalation % failed: %', v_row.id, sqlstate;
      -- TKT review 2 (021694): in its own block, so a ticket purged meanwhile (its row gone, the foreign key refusing) never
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

-- ----------------------------------------------------------------------------
-- public.report_tickets: 021692's body plus the bin (942 ב) and the stopped clock (944 ב)
-- ----------------------------------------------------------------------------
create or replace function public.report_tickets(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_owner uuid default null,
  p_category uuid default null
) returns jsonb
language sql stable security invoker
set search_path = ''
set jit = off
as $$
  with base as (
    select t.*,
           -- (944) ב: a waiting ticket is judged at the moment its wait began
           case when t.status = 'waiting' then least(now(), coalesce(t.waiting_since, now())) else now() end as clock_at
      from public.tickets t
     where t.organization_id = p_org
       -- (942) ב: a binned ticket is not counted
       and t.deleted_at is null
       and (p_owner is null or t.owner_id = p_owner)
       and (p_category is null or t.category_id = p_category)
  ),
  made as (
    select b.*,
           extract(epoch from (b.first_response_at - b.created_at)) / 60 as response_minutes,
           extract(epoch from (b.resolved_at - b.created_at)) / 60 as resolve_minutes,
           -- review: a ticket resolved or closed with no reply logged (or made that way) is not a missed response
           (b.response_due_at is not null
            and (b.first_response_at is not null
                 or (b.response_due_at <= b.clock_at and b.status in ('new', 'open', 'waiting')))) as response_measured,
           (b.response_due_at is not null and b.first_response_at is not null and b.first_response_at <= b.response_due_at) as response_met,
           (b.resolve_due_at is not null and (b.resolved_at is not null or b.resolve_due_at <= b.clock_at)) as resolve_measured,
           (b.resolve_due_at is not null and b.resolved_at is not null and b.resolved_at <= b.resolve_due_at) as resolve_met
      from base b
     where b.created_at >= p_from and b.created_at < p_to
  ),
  open_now as (
    select b.* from base b where b.status in ('new', 'open', 'waiting')
  ),
  owners as (
    select m.owner_id,
           count(*)::int as created,
           round(avg(m.response_minutes)::numeric, 1)::float8 as avg_response_minutes,
           round(avg(m.resolve_minutes)::numeric, 1)::float8 as avg_resolve_minutes,
           case when count(*) filter (where m.response_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end as response_rate,
           case when count(*) filter (where m.resolve_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end as resolve_rate
      from made m group by m.owner_id
  ),
  owner_open as (
    select o.owner_id, count(*)::int as open_now from open_now o group by o.owner_id
  ),
  cats as (
    select m.category_id,
           count(*)::int as created,
           round(avg(m.response_minutes)::numeric, 1)::float8 as avg_response_minutes,
           round(avg(m.resolve_minutes)::numeric, 1)::float8 as avg_resolve_minutes,
           case when count(*) filter (where m.response_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end as response_rate,
           case when count(*) filter (where m.resolve_measured) = 0 then null
                else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end as resolve_rate
      from made m group by m.category_id
  ),
  cat_open as (
    select o.category_id, count(*)::int as open_now from open_now o group by o.category_id
  )
  select jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'created', count(*)::int,
        'responded', count(*) filter (where m.first_response_at is not null)::int,
        'resolved', count(*) filter (where m.resolved_at is not null)::int,
        'avg_response_minutes', round(avg(m.response_minutes)::numeric, 1)::float8,
        'median_response_minutes', round((percentile_cont(0.5) within group (order by m.response_minutes))::numeric, 1)::float8,
        'avg_resolve_minutes', round(avg(m.resolve_minutes)::numeric, 1)::float8,
        'median_resolve_minutes', round((percentile_cont(0.5) within group (order by m.resolve_minutes))::numeric, 1)::float8,
        'response_measured', count(*) filter (where m.response_measured)::int,
        'response_met', count(*) filter (where m.response_met)::int,
        'resolve_measured', count(*) filter (where m.resolve_measured)::int,
        'resolve_met', count(*) filter (where m.resolve_met)::int,
        'response_rate', case when count(*) filter (where m.response_measured) = 0 then null
                              else round(100.0 * count(*) filter (where m.response_met) / count(*) filter (where m.response_measured), 1)::float8 end,
        'resolve_rate', case when count(*) filter (where m.resolve_measured) = 0 then null
                             else round(100.0 * count(*) filter (where m.resolve_met) / count(*) filter (where m.resolve_measured), 1)::float8 end
      ) from made m
    ),
    'open', (
      select jsonb_build_object(
        'total', count(*)::int,
        'new', count(*) filter (where o.status = 'new')::int,
        'open', count(*) filter (where o.status = 'open')::int,
        'waiting', count(*) filter (where o.status = 'waiting')::int,
        'urgent', count(*) filter (where o.priority = 'urgent')::int,
        'high', count(*) filter (where o.priority = 'high')::int,
        'normal', count(*) filter (where o.priority = 'normal')::int,
        'low', count(*) filter (where o.priority = 'low')::int,
        'response_overdue', count(*) filter (where o.first_response_at is null and o.response_due_at <= o.clock_at)::int,
        'resolve_overdue', count(*) filter (where o.resolve_due_at <= o.clock_at)::int
      ) from open_now o
    ),
    'by_owner', coalesce((
      select jsonb_agg(jsonb_build_object(
               'owner_id', k.owner_id,
               'created', coalesce(w.created, 0),
               'open_now', coalesce(x.open_now, 0),
               'avg_response_minutes', w.avg_response_minutes,
               'avg_resolve_minutes', w.avg_resolve_minutes,
               'response_rate', w.response_rate,
               'resolve_rate', w.resolve_rate)
             order by coalesce(w.created, 0) desc, coalesce(x.open_now, 0) desc, k.owner_id)
        from (select owner_id from owners union select owner_id from owner_open) k
        left join owners w on w.owner_id is not distinct from k.owner_id
        left join owner_open x on x.owner_id is not distinct from k.owner_id
    ), '[]'::jsonb),
    'by_category', coalesce((
      select jsonb_agg(jsonb_build_object(
               'category_id', k.category_id,
               'category_name', c.name,
               'created', coalesce(w.created, 0),
               'open_now', coalesce(x.open_now, 0),
               'avg_response_minutes', w.avg_response_minutes,
               'avg_resolve_minutes', w.avg_resolve_minutes,
               'response_rate', w.response_rate,
               'resolve_rate', w.resolve_rate)
             order by coalesce(w.created, 0) desc, coalesce(x.open_now, 0) desc, c.name nulls last)
        from (select category_id from cats union select category_id from cat_open) k
        left join cats w on w.category_id is not distinct from k.category_id
        left join cat_open x on x.category_id is not distinct from k.category_id
        left join public.ticket_categories c on c.organization_id = p_org and c.id = k.category_id
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.report_tickets(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_tickets(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
