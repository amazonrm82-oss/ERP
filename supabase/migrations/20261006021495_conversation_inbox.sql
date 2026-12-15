-- =============================================================================
-- MSG-07: one conversation inbox for every channel (assignment to a rep, status open | waiting | closed, internal note,
-- ready replies, filters "mine" and "unassigned"). Lead's choices (recorded in DECISIONS.md):
-- =============================================================================
-- * A conversation is one lead or one contact that holds at least one row in public.messages (any channel, any
--   direction). No sending path is new: the inbox's replies are the existing WA-01 wa.me button with its templates (the
--   "ready replies") and the card's email and SMS sends with their sendable templates, each with the person's own session.
-- * public.conversation_states: one row per lead or contact with messages, made and kept by the SERVER from every new
--   message (trigger messages_conversation_state on public.messages; existing messages are folded in once below): the
--   last message's time and direction, the last inbound time and the channels seen. A person changes only the assignee
--   (`assigned_to`) and the status, through column grants; nobody inserts or deletes (rows cascade with the record).
--   Read by whoever reads the record (the rule of messages_select / activities_select: app.can_read_activity_subject,
--   invoker, so deputies, shares and custom roles follow from the record's own select policy); written by whoever may
--   write in the business and reads the record (as activities_insert), within their PRM-03 custom role's edit scope
--   (app.conversation_edit_scope_ok). The inbox lists only rows of a live record and an unconverted lead
--   (computed field public.conversation_listed).
-- * The assignee is an active member who is not a viewer and reads the record (app.user_can_read_record, or a live
--   REC-12 share, and the member's PRM-03 custom role covers viewing it), judged by app.conversation_assignee_ok
--   (definer, boolean only) from the invoker trigger conversation_states_person (hint conversation:assignee). A member
--   deleted from the business clears the assignee (composite FK, set null of the column).
-- * A new inbound message reopens a closed or waiting conversation (waiting = waiting for the customer's answer: the
--   lead's choice, since an answer ends the wait).
-- * A lead's conversion folds its state into the contact's, a merge folds the duplicate's into the kept record's (the
--   pattern of app.convert_lead_messages / app.merge_messages) by insert ... on conflict under per-record locks: a target
--   with no state takes the source's, else it keeps its own status and assignee (the source's assignee fills an empty
--   one, only while they may take the surviving record) and takes the later times and every channel. The source row
--   stays (a merged duplicate's cascades with it; a converted lead's is no longer listed). Neither a message write nor
--   a conversion or merge ever fails because of the inbox (errors caught with one warning; the state is derived).
-- * Audited: a person's change of the assignee or the status only (not the server's reopen, fold or time stamps).
-- * The internal note is the record's existing private note (activities note, is_private), written with the person's
--   session; never sent to the customer.
-- No plan key: core. Every statement is safe to run twice. Existing rows of other tables are not changed.

-- ----------------------------------------------------------------------------
-- The table
-- ----------------------------------------------------------------------------
create table if not exists public.conversation_states (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  lead_id           uuid,
  contact_id        uuid,
  assigned_to       uuid,
  status            text not null default 'open',
  status_changed_at timestamptz,
  last_message_at   timestamptz not null default now(),
  last_direction    text not null default 'inbound',
  last_inbound_at   timestamptz,
  channels          text[] not null default '{}',
  updated_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint conversation_states_lead_unique unique (organization_id, lead_id),
  constraint conversation_states_contact_unique unique (organization_id, contact_id),
  constraint conversation_states_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint conversation_states_status check (status in ('open', 'waiting', 'closed')),
  constraint conversation_states_direction check (last_direction in ('inbound', 'outbound')),
  constraint conversation_states_channels check (channels <@ array['email', 'sms', 'whatsapp']::text[]),
  constraint conversation_states_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint conversation_states_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint conversation_states_assignee_fk foreign key (organization_id, assigned_to)
    references public.memberships (organization_id, user_id) on delete set null (assigned_to)
);

comment on table public.conversation_states is
  'MSG-07: the inbox state of a lead''s or contact''s conversation (assignee, status, last message); made by the server from public.messages; people change the assignee and status only';

-- the two unique constraints are full indexes on (organization_id, lead_id) / (organization_id, contact_id) (test 130)
create index if not exists conversation_states_assignee_idx on public.conversation_states (organization_id, assigned_to);
-- the inbox reads newest message first
create index if not exists conversation_states_last_idx on public.conversation_states (organization_id, last_message_at desc, id desc);

alter table public.conversation_states enable row level security;
revoke all on public.conversation_states from anon, authenticated;
grant select on public.conversation_states to authenticated;
grant update (assigned_to, status) on public.conversation_states to authenticated;

-- ----------------------------------------------------------------------------
-- Who may be assigned (definer: reads another member's rights; a boolean only)
-- ----------------------------------------------------------------------------
create or replace function app.conversation_assignee_ok(p_org uuid, p_lead uuid, p_contact uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_kind text;
  v_shared boolean;
begin
  -- review 6: a person asks only about a business they belong to (the server's own folds run without a session)
  if auth.uid() is not null and not app.is_member(p_org) then
    return false;
  end if;
  if p_user is null or not exists (
       select 1 from public.memberships m
        where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role <> 'viewer') then
    return false;
  end if;
  if p_lead is not null then
    v_kind := 'lead';
    select l.owner_id, l.team_id, l.created_by into v_owner, v_team, v_creator
      from public.leads l where l.organization_id = p_org and l.id = p_lead;
  elsif p_contact is not null then
    v_kind := 'contact';
    select c.owner_id, c.team_id, c.created_by into v_owner, v_team, v_creator
      from public.contacts c where c.organization_id = p_org and c.id = p_contact;
  else
    return false;
  end if;
  if not found then
    return false;
  end if;
  v_shared := exists (
    select 1 from public.record_shares s
     where s.organization_id = p_org and s.user_id = p_user
       and ((p_lead is not null and s.lead_id = p_lead) or (p_contact is not null and s.contact_id = p_contact))
       and (s.ends_on is null or s.ends_on >= app.org_zone_today(p_org)));
  return (app.user_can_read_record(p_org, p_user, v_owner, v_team) or v_shared)
         and coalesce(app.user_role_scope_covers(p_org, p_user, v_kind, 'view', v_owner, v_team, v_creator), false);
end;
$$;
revoke all on function app.conversation_assignee_ok(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
-- for the invoker trigger below only (schema app is not in the API)
grant execute on function app.conversation_assignee_ok(uuid, uuid, uuid, uuid) to authenticated;

-- review 5: the caller's PRM-03 custom role must cover editing the record (app.my_record_edit_ok; true for everyone
-- without a custom role, owners and admins). Definer: reads the record's owner, team and creator; a boolean only.
create or replace function app.conversation_edit_scope_ok(p_org uuid, p_lead uuid, p_contact uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
begin
  if not app.is_member(p_org) then
    return false;
  end if;
  if p_lead is not null then
    select l.owner_id, l.team_id, l.created_by into v_owner, v_team, v_creator
      from public.leads l where l.organization_id = p_org and l.id = p_lead;
    return found and coalesce(app.my_record_edit_ok(p_org, 'lead', v_owner, v_team, v_creator, null), false);
  elsif p_contact is not null then
    select c.owner_id, c.team_id, c.created_by into v_owner, v_team, v_creator
      from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    return found and coalesce(app.my_record_edit_ok(p_org, 'contact', v_owner, v_team, v_creator, null), false);
  end if;
  return false;
end;
$$;
revoke all on function app.conversation_edit_scope_ok(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.conversation_edit_scope_ok(uuid, uuid, uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'conversation_states' and policyname = 'conversation_states_select') then
    -- whoever reads the lead or contact (the rule of messages_select)
    create policy conversation_states_select on public.conversation_states for select to authenticated
      using (app.is_member(organization_id)
             and app.can_read_activity_subject(lead_id, contact_id, null, null));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'conversation_states' and policyname = 'conversation_states_update') then
    create policy conversation_states_update on public.conversation_states for update to authenticated
      using (true);
  end if;
end;
$$;
-- whoever writes in the business and reads the record (the rule of activities_insert), within their custom role's edit
-- scope (review 5)
alter policy conversation_states_update on public.conversation_states
  using (app.can_write(organization_id)
         and app.can_read_activity_subject(lead_id, contact_id, null, null)
         and app.conversation_edit_scope_ok(organization_id, lead_id, contact_id))
  with check (app.can_write(organization_id)
              and app.can_read_activity_subject(lead_id, contact_id, null, null)
              and app.conversation_edit_scope_ok(organization_id, lead_id, contact_id));

create or replace trigger conversation_states_touch before update on public.conversation_states
  for each row execute function app.touch_row();

-- review 8: a person's change of the assignee or the status only (never the server's reopen or fold)
create or replace trigger conversation_states_audit after update on public.conversation_states
  for each row
  when (current_user = 'authenticated'
        and (old.assigned_to is distinct from new.assigned_to or old.status is distinct from new.status))
  execute function app.audit_row();

-- A person's change (invoker, so current_user tells a person's write from the server's)
create or replace function app.conversation_states_person() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  new.updated_by := auth.uid();
  if new.status is distinct from old.status then
    new.status_changed_at := now();
  end if;
  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to
     and not app.conversation_assignee_ok(new.organization_id, new.lead_id, new.contact_id, new.assigned_to) then
    raise exception 'the assignee cannot take this conversation' using errcode = 'P0001', hint = 'conversation:assignee';
  end if;
  return new;
end;
$$;
revoke all on function app.conversation_states_person() from public, anon;

create or replace trigger conversation_states_person before update on public.conversation_states
  for each row execute function app.conversation_states_person();

-- ----------------------------------------------------------------------------
-- Which rows the inbox lists: a live record, and a lead that is not converted (review 3: a converted lead's or a binned
-- record's row stays, nothing is deleted). A computed field (`conversation_listed=is.true`), invoker and with no SET
-- clause so it inlines; the advisor's function_search_path_mutable on it is expected.
-- ----------------------------------------------------------------------------
create or replace function public.conversation_listed(public.conversation_states) returns boolean
language sql stable
as $$
  select case
           when $1.lead_id is not null then exists (
             select 1 from public.leads l
              where l.organization_id = $1.organization_id and l.id = $1.lead_id
                and l.deleted_at is null and l.converted_at is null)
           else exists (
             select 1 from public.contacts c
              where c.organization_id = $1.organization_id and c.id = $1.contact_id and c.deleted_at is null)
         end
$$;
revoke all on function public.conversation_listed(public.conversation_states) from public, anon;
grant execute on function public.conversation_listed(public.conversation_states) to authenticated;

-- ----------------------------------------------------------------------------
-- The server keeps the state from every new message
-- ----------------------------------------------------------------------------
-- one transaction-scoped lock per record, taken by every writer of its state (review 2)
create or replace function app.conversation_lock(p_record uuid) returns void
language sql
set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('conversation_state:' || p_record::text, 0)) $$;
revoke all on function app.conversation_lock(uuid) from public, anon, authenticated, service_role;

create or replace function app.conversation_touch(p_org uuid, p_lead uuid, p_contact uuid, p_at timestamptz,
                                                  p_direction text, p_channel text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.conversation_lock(coalesce(p_lead, p_contact));
  if p_lead is not null then
    insert into public.conversation_states as s (organization_id, lead_id, last_message_at, last_direction, last_inbound_at, channels)
    values (p_org, p_lead, p_at, p_direction, case when p_direction = 'inbound' then p_at end, array[p_channel])
    on conflict (organization_id, lead_id) do update
      set last_direction = case when excluded.last_message_at >= s.last_message_at then excluded.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, excluded.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, excluded.last_inbound_at),
          channels = case when p_channel = any (s.channels) then s.channels else s.channels || p_channel end,
          status = case when p_direction = 'inbound' and s.status <> 'open' then 'open' else s.status end,
          status_changed_at = case when p_direction = 'inbound' and s.status <> 'open' then now() else s.status_changed_at end;
  elsif p_contact is not null then
    insert into public.conversation_states as s (organization_id, contact_id, last_message_at, last_direction, last_inbound_at, channels)
    values (p_org, p_contact, p_at, p_direction, case when p_direction = 'inbound' then p_at end, array[p_channel])
    on conflict (organization_id, contact_id) do update
      set last_direction = case when excluded.last_message_at >= s.last_message_at then excluded.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, excluded.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, excluded.last_inbound_at),
          channels = case when p_channel = any (s.channels) then s.channels else s.channels || p_channel end,
          status = case when p_direction = 'inbound' and s.status <> 'open' then 'open' else s.status end,
          status_changed_at = case when p_direction = 'inbound' and s.status <> 'open' then now() else s.status_changed_at end;
  end if;
end;
$$;
revoke all on function app.conversation_touch(uuid, uuid, uuid, timestamptz, text, text) from public, anon, authenticated, service_role;

-- review 1: NEVER fails the message's own write (the job queue's app.jobs_record_message, the WhatsApp webhook): every
-- error, lock errors included, is caught with one warning; the state is derived and the next message keeps it again
create or replace function app.messages_conversation_state() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.conversation_touch(new.organization_id, new.lead_id, new.contact_id, new.occurred_at, new.direction, new.channel);
  exception
    when others then
      raise warning 'conversation state not kept for message % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_conversation_state() from public, anon, authenticated, service_role;

create or replace trigger messages_conversation_state after insert on public.messages
  for each row execute function app.messages_conversation_state();

-- ----------------------------------------------------------------------------
-- Conversion and merge: fold one record's state into another's
-- ----------------------------------------------------------------------------
-- Lock order (review 1): the source record's row FOR UPDATE first (it waits for a message insert holding the row's KEY SHARE
-- to finish, instead of holding the state row while that insert waits for it), then the two records' state locks in a fixed
-- order. The target's row is written by insert ... on conflict (review 2), never by moving the source row, so a message for
-- the target committed meanwhile is merged, not a unique violation. The source row stays (a merged duplicate's cascades
-- with it; a converted lead's is no longer listed, public.conversation_listed). The assignee is carried only while they
-- may take the surviving record (review 4).
create or replace function app.conversation_fold(p_org uuid, p_from_lead uuid, p_from_contact uuid,
                                                 p_to_lead uuid, p_to_contact uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_from_id uuid := coalesce(p_from_lead, p_from_contact);
  v_to_id uuid := coalesce(p_to_lead, p_to_contact);
  v_from public.conversation_states;
  v_assignee uuid;
begin
  if v_from_id is null or v_to_id is null or v_from_id = v_to_id then
    return;
  end if;
  if p_from_lead is not null then
    perform 1 from public.leads l where l.organization_id = p_org and l.id = p_from_lead for update;
  else
    perform 1 from public.contacts c where c.organization_id = p_org and c.id = p_from_contact for update;
  end if;
  if v_from_id::text < v_to_id::text then
    perform app.conversation_lock(v_from_id);
    perform app.conversation_lock(v_to_id);
  else
    perform app.conversation_lock(v_to_id);
    perform app.conversation_lock(v_from_id);
  end if;
  select * into v_from from public.conversation_states s
   where s.organization_id = p_org
     and ((p_from_lead is not null and s.lead_id = p_from_lead) or (p_from_contact is not null and s.contact_id = p_from_contact));
  if not found then
    return;
  end if;
  v_assignee := case when v_from.assigned_to is not null
                      and app.conversation_assignee_ok(p_org, p_to_lead, p_to_contact, v_from.assigned_to)
                     then v_from.assigned_to end;
  if p_to_lead is not null then
    insert into public.conversation_states as s (organization_id, lead_id, assigned_to, status, status_changed_at,
                                                 last_message_at, last_direction, last_inbound_at, channels)
    values (p_org, p_to_lead, v_assignee, v_from.status, v_from.status_changed_at,
            v_from.last_message_at, v_from.last_direction, v_from.last_inbound_at, v_from.channels)
    on conflict (organization_id, lead_id) do update
      set last_direction = case when v_from.last_message_at > s.last_message_at then v_from.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, v_from.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, v_from.last_inbound_at),
          channels = array(select distinct c from unnest(s.channels || v_from.channels) c order by c),
          assigned_to = coalesce(s.assigned_to, v_assignee);
  else
    insert into public.conversation_states as s (organization_id, contact_id, assigned_to, status, status_changed_at,
                                                 last_message_at, last_direction, last_inbound_at, channels)
    values (p_org, p_to_contact, v_assignee, v_from.status, v_from.status_changed_at,
            v_from.last_message_at, v_from.last_direction, v_from.last_inbound_at, v_from.channels)
    on conflict (organization_id, contact_id) do update
      set last_direction = case when v_from.last_message_at > s.last_message_at then v_from.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, v_from.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, v_from.last_inbound_at),
          channels = array(select distinct c from unnest(s.channels || v_from.channels) c order by c),
          assigned_to = coalesce(s.assigned_to, v_assignee);
  end if;
end;
$$;
revoke all on function app.conversation_fold(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- review 2: a conversion or a merge never fails because of the inbox (any error: one warning, the state is derived)
create or replace function app.conversation_fold_quietly(p_org uuid, p_from_lead uuid, p_from_contact uuid,
                                                         p_to_lead uuid, p_to_contact uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.conversation_fold(p_org, p_from_lead, p_from_contact, p_to_lead, p_to_contact);
  exception
    when others then
      raise warning 'conversation state not folded into % (%)', coalesce(p_to_lead, p_to_contact), sqlstate;
  end;
end;
$$;
revoke all on function app.conversation_fold_quietly(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.convert_lead_conversation() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.converted_at is null or new.converted_contact_id is null then
    return null;
  end if;
  perform app.conversation_fold_quietly(new.organization_id, new.id, null, null, new.converted_contact_id);
  return null;
end;
$$;
revoke all on function app.convert_lead_conversation() from public, anon, authenticated, service_role;

create or replace trigger leads_conversation_convert
  after update of converted_at, converted_contact_id on public.leads
  for each row
  when (new.converted_at is not null and new.converted_contact_id is not null)
  execute function app.convert_lead_conversation();

-- the merge's `merged` entry, before the duplicate is deleted (as app.merge_messages)
create or replace function app.merge_conversation_state() returns trigger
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
  if new.lead_id is not null and v_merged <> new.lead_id then
    perform app.conversation_fold_quietly(new.organization_id, v_merged, null, new.lead_id, null);
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    perform app.conversation_fold_quietly(new.organization_id, null, v_merged, null, new.contact_id);
  end if;
  return null;
end;
$$;
revoke all on function app.merge_conversation_state() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_conversation_state after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_conversation_state();

-- ----------------------------------------------------------------------------
-- Existing messages: one state per lead or contact (new rows only; a second run adds nothing). Review 7: separate lead
-- and contact branches, so each reads its own index (messages_lead_idx / messages_contact_idx).
-- ----------------------------------------------------------------------------
insert into public.conversation_states (organization_id, lead_id, last_message_at, last_direction, last_inbound_at, channels)
select g.organization_id, g.lead_id, g.last_at, d.direction, g.inbound_at, g.channels
  from (select m.organization_id, m.lead_id, max(m.occurred_at) as last_at,
               max(m.occurred_at) filter (where m.direction = 'inbound') as inbound_at,
               array_agg(distinct m.channel order by m.channel) as channels
          from public.messages m
         where m.lead_id is not null
         group by m.organization_id, m.lead_id) g
  join (select distinct on (m.organization_id, m.lead_id) m.organization_id, m.lead_id, m.direction
          from public.messages m
         where m.lead_id is not null
         order by m.organization_id, m.lead_id, m.occurred_at desc, m.id desc) d
    on d.organization_id = g.organization_id and d.lead_id = g.lead_id
on conflict (organization_id, lead_id) do nothing;

insert into public.conversation_states (organization_id, contact_id, last_message_at, last_direction, last_inbound_at, channels)
select g.organization_id, g.contact_id, g.last_at, d.direction, g.inbound_at, g.channels
  from (select m.organization_id, m.contact_id, max(m.occurred_at) as last_at,
               max(m.occurred_at) filter (where m.direction = 'inbound') as inbound_at,
               array_agg(distinct m.channel order by m.channel) as channels
          from public.messages m
         where m.contact_id is not null
         group by m.organization_id, m.contact_id) g
  join (select distinct on (m.organization_id, m.contact_id) m.organization_id, m.contact_id, m.direction
          from public.messages m
         where m.contact_id is not null
         order by m.organization_id, m.contact_id, m.occurred_at desc, m.id desc) d
    on d.organization_id = g.organization_id and d.contact_id = g.contact_id
on conflict (organization_id, contact_id) do nothing;
