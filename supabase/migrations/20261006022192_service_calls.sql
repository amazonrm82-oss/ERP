-- =============================================================================
-- FSM-02: service calls (field service, wave 6)
-- =============================================================================
-- SPEC-ADDITIONS 19.2 FSM-02: a service call: type, asset, technician, arrival window and status; opened from a support
-- ticket (TKT-01), from a deal, or by hand. Plan key `field_service` (migration field_service, off in every plan): a
-- person's write needs it (hint feature:field_service); reading existing rows and removing one never do.
--
-- * public.service_call_types: a managed list (members read; owners and admins of a writable business write; 50; audited;
--   four defaults seeded for every new business and once for existing ones, the managed-lists rule). A type a call uses is
--   never removed (the calls' FK has no delete action; a clear refusal first, hint service_call_type:in_use): it is switched
--   off instead.
-- * public.service_calls: type, asset (set null), technician (an active non-viewer member; composite FK to memberships set
--   null of the column), arrival window (from / until, until after from), status open|scheduled|on_the_way|in_progress|done|
--   cancelled, description, the customer (contact and/or company, optional deal; composite FKs set null of the column), the
--   ticket it was opened from (set null) and how it was opened (source manual|ticket|deal, insert only). completed_at is the
--   server's (set while done). Rights follow the customer record as assets do (app.field_service_editable: the contact, else
--   the company, else the deal); in addition the call's technician reads it and changes its status only (below).
-- * A person's write (invoker app.service_calls_links_check): a new call names a contact or a company (hint
--   service_call:customer); every record, asset and ticket it links is live and read by the person (hint
--   service_call:link); source 'ticket' needs the ticket and 'deal' the deal (hint service_call:source); a picked type is an
--   active type of the business (hint service_call:type).
-- Review fixes (L1-L4) and the delta review:
-- * L1, the technician's path: app.field_service_technician = the call's technician is the caller and an active non-viewer
--   member by app.membership_role (a suspended person, a viewer, a closed business or a session that still owes the second
--   step get nothing); PRM-03 custom roles do not narrow it. The technician reads the call; updates it only while
--   app.can_write, the plan key holds (app.field_service_key_check) and the customer record is live
--   (app.field_service_customer_live, L3), and then changes the status only (definer app.service_calls_guard, hint
--   service_call:technician_status; the guard also refuses with 42501, behind the policy, a technician no longer active or
--   a call whose customer is in the recycle bin).
-- * L2, one customer: on a person's write (auth.uid() set, trigger depth 1) whenever the customer, the asset, the ticket or
--   the deal changes, definer app.service_calls_customer_match (trigger service_calls_zz_customer_match, after the links
--   check) requires: the asset fits the call's customer (app.field_service_asset_fits: the asset's contact is the call's
--   contact, or the asset's company is the call's company; hint service_call:asset_customer); the ticket and the deal are
--   the same customer (app.field_service_same_customer, definer, no grants, read within the business whatever the person
--   reads: each side is its contact and its companies, its own company and its contact's company; when both sides have a
--   contact they are equal, otherwise the company sets share one; a side with neither never matches; hints
--   service_call:ticket_customer / service_call:deal_customer). From the asset side, definer app.assets_live_calls_check
--   (trigger assets_zz_live_calls) refuses a person's change of an asset's contact or company while a live call (not done,
--   not cancelled) names the asset and the asset would no longer fit that call (hint asset:live_call_customer). Server
--   writes inside another trigger (a merge moves assets and then calls; a purge's set-null) are not judged.
-- * L3: a customer record in the recycle bin makes its calls read-only for everyone, the technician too.
-- * L4: the technician of a live call reads the call's asset while it still fits the call's customer
--   (app.field_service_technician_asset, a branch of FSM-01's assets_select).
-- * Privacy, merge: as assets (former_contact_id / former_company_id kept by BEFORE DELETE triggers on contacts and
--   companies; an `erase` audit entry empties the calls' description and erases their history; a merge moves the
--   duplicate's calls).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Types (a managed list)
-- ----------------------------------------------------------------------------
create table if not exists public.service_call_types (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  position        integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists service_call_types_name_key on public.service_call_types (organization_id, lower(name));
create index if not exists service_call_types_org_idx on public.service_call_types (organization_id, position);

comment on table public.service_call_types is 'FSM-02: the types of service calls; a managed list of owners and admins';

alter table public.service_call_types enable row level security;
revoke all on public.service_call_types from anon, authenticated;
grant select, delete on public.service_call_types to authenticated;
grant insert (organization_id, name, position, is_active) on public.service_call_types to authenticated;
grant update (name, position, is_active) on public.service_call_types to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_call_types' and policyname = 'service_call_types_select') then
    create policy service_call_types_select on public.service_call_types for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_call_types' and policyname = 'service_call_types_insert') then
    create policy service_call_types_insert on public.service_call_types for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_call_types' and policyname = 'service_call_types_update') then
    create policy service_call_types_update on public.service_call_types for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_call_types' and policyname = 'service_call_types_delete') then
    create policy service_call_types_delete on public.service_call_types for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger service_call_types_touch before update on public.service_call_types
  for each row execute function app.touch_row();
create or replace trigger service_call_types_audit after insert or update or delete on public.service_call_types
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- Service calls
-- ----------------------------------------------------------------------------
create table if not exists public.service_calls (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  type_id           uuid,
  asset_id          uuid,
  technician_id     uuid,
  window_start      timestamptz,
  window_end        timestamptz,
  status            text not null default 'open' check (status in ('open', 'scheduled', 'on_the_way', 'in_progress', 'done', 'cancelled')),
  description       text check (description is null or char_length(description) between 1 and 5000),
  contact_id        uuid,
  company_id        uuid,
  deal_id           uuid,
  ticket_id         uuid,
  source            text not null default 'manual' check (source in ('manual', 'ticket', 'deal')),
  -- server only: set while the call is done
  completed_at      timestamptz,
  -- server only: the contact / company this call named when that record was purged (privacy erasure finds it by them)
  former_contact_id uuid,
  former_company_id uuid,
  created_by        uuid references auth.users (id) on delete set null,
  updated_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint service_calls_window check (window_start is null or window_end is null or window_end > window_start),
  constraint service_calls_type_fkey foreign key (organization_id, type_id)
    references public.service_call_types (organization_id, id),
  constraint service_calls_asset_fkey foreign key (organization_id, asset_id)
    references public.assets (organization_id, id) on delete set null (asset_id),
  constraint service_calls_technician_fkey foreign key (organization_id, technician_id)
    references public.memberships (organization_id, user_id) on delete set null (technician_id),
  constraint service_calls_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id),
  constraint service_calls_company_fkey foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete set null (company_id),
  constraint service_calls_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete set null (deal_id),
  constraint service_calls_ticket_fkey foreign key (organization_id, ticket_id)
    references public.tickets (organization_id, id) on delete set null (ticket_id)
);
create index if not exists service_calls_type_idx on public.service_calls (organization_id, type_id);
create index if not exists service_calls_asset_idx on public.service_calls (organization_id, asset_id);
create index if not exists service_calls_technician_idx on public.service_calls (organization_id, technician_id);
create index if not exists service_calls_contact_idx on public.service_calls (organization_id, contact_id);
create index if not exists service_calls_company_idx on public.service_calls (organization_id, company_id);
create index if not exists service_calls_deal_idx on public.service_calls (organization_id, deal_id);
create index if not exists service_calls_ticket_idx on public.service_calls (organization_id, ticket_id);
create index if not exists service_calls_former_contact_idx on public.service_calls (organization_id, former_contact_id) where former_contact_id is not null;
create index if not exists service_calls_former_company_idx on public.service_calls (organization_id, former_company_id) where former_company_id is not null;
create index if not exists service_calls_org_window_idx on public.service_calls (organization_id, window_start);
create index if not exists service_calls_org_created_idx on public.service_calls (organization_id, created_at desc);

comment on table public.service_calls is 'FSM-02: a service call; rights follow its contact, else company, else deal; its technician reads it and moves its status';
comment on column public.service_calls.former_contact_id is 'server only: the contact this call named when the contact was purged';
comment on column public.service_calls.former_company_id is 'server only: the company this call named when the company was purged';

alter table public.service_calls enable row level security;
revoke all on public.service_calls from anon, authenticated;
grant select, delete on public.service_calls to authenticated;
grant insert (organization_id, type_id, asset_id, technician_id, window_start, window_end, status, description, contact_id, company_id, deal_id, ticket_id, source)
  on public.service_calls to authenticated;
grant update (type_id, asset_id, technician_id, window_start, window_end, status, description, contact_id, company_id, deal_id, ticket_id)
  on public.service_calls to authenticated;

-- The technician's own path (review L1, L4): the call's technician reads it, and moves its status only, only while an
-- active non-viewer member of the business by app.membership_role (a suspended person, a viewer, a closed business or a
-- session that still owes the second step get nothing). A PRM-03 custom role does not narrow this path: the technician
-- reads the call assigned to them (lead's choice).
create or replace function app.field_service_technician(p_org uuid, p_technician uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_technician is not null and p_technician = auth.uid()
     and coalesce(app.membership_role(p_org) <> 'viewer', false);
$$;
revoke all on function app.field_service_technician(uuid, uuid) from public, anon;
grant execute on function app.field_service_technician(uuid, uuid) to authenticated, service_role;

-- The one rule for "the asset belongs to the call's customer" (L2; pure): the asset's contact is the call's contact, or the
-- asset's company is the call's company. Used by the call's check, the asset's check and the technician's asset read.
create or replace function app.field_service_asset_fits(p_asset_contact uuid, p_asset_company uuid, p_call_contact uuid, p_call_company uuid)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce((p_call_contact is not null and p_asset_contact = p_call_contact)
               or (p_call_company is not null and p_asset_company = p_call_company), false);
$$;
revoke all on function app.field_service_asset_fits(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The technician of a live call (not done, not cancelled) on an asset reads that asset while the asset still belongs to the
-- call's customer (review L4; definer, so the assets policy never reads service_calls through its own RLS)
create or replace function app.field_service_technician_asset(p_org uuid, p_asset uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.service_calls sc
                   join public.assets a on a.organization_id = sc.organization_id and a.id = sc.asset_id
                  where sc.organization_id = p_org and sc.asset_id = p_asset
                    and sc.technician_id = auth.uid() and sc.status not in ('done', 'cancelled')
                    and app.field_service_asset_fits(a.contact_id, a.company_id, sc.contact_id, sc.company_id))
     and app.field_service_technician(p_org, auth.uid());
$$;
revoke all on function app.field_service_technician_asset(uuid, uuid) from public, anon;
grant execute on function app.field_service_technician_asset(uuid, uuid) to authenticated, service_role;

-- The call's customer record is live (L3): a record in the recycle bin makes the call read-only for its technician too, as
-- app.field_service_editable already makes it for everyone else. A call whose customer was purged (no record left) is not
-- held back by this rule.
create or replace function app.field_service_customer_live(p_org uuid, p_contact uuid, p_company uuid, p_deal uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  -- defence in depth (delta review): nothing for a caller outside the business (a server call has no session)
  select (auth.uid() is null or app.is_member(p_org)) and case
    when p_contact is not null then exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
    when p_company is not null then exists (select 1 from public.companies c where c.organization_id = p_org and c.id = p_company and c.deleted_at is null)
    when p_deal is not null then exists (select 1 from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null)
    else true
  end;
$$;
revoke all on function app.field_service_customer_live(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.field_service_customer_live(uuid, uuid, uuid, uuid) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_calls' and policyname = 'service_calls_select') then
    create policy service_calls_select on public.service_calls for select to authenticated
      using (app.field_service_technician(service_calls.organization_id, service_calls.technician_id)
             or case when service_calls.contact_id is not null
                     then exists (select 1 from public.contacts c where c.organization_id = service_calls.organization_id and c.id = service_calls.contact_id)
                     when service_calls.company_id is not null
                     then exists (select 1 from public.companies c where c.organization_id = service_calls.organization_id and c.id = service_calls.company_id)
                     when service_calls.deal_id is not null
                     then exists (select 1 from public.deals d where d.organization_id = service_calls.organization_id and d.id = service_calls.deal_id)
                     else coalesce(app.role_in(service_calls.organization_id) in ('owner', 'admin', 'manager'), false)
                end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_calls' and policyname = 'service_calls_insert') then
    create policy service_calls_insert on public.service_calls for insert to authenticated
      with check (app.field_service_editable(organization_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_calls' and policyname = 'service_calls_update') then
    create policy service_calls_update on public.service_calls for update to authenticated
      using (app.field_service_editable(organization_id, contact_id, company_id, deal_id)
             or (app.field_service_technician(organization_id, technician_id) and app.can_write(organization_id)
                 and app.field_service_customer_live(organization_id, contact_id, company_id, deal_id)))
      with check (app.field_service_editable(organization_id, contact_id, company_id, deal_id)
                  or (app.field_service_technician(organization_id, technician_id) and app.can_write(organization_id)
                      and app.field_service_customer_live(organization_id, contact_id, company_id, deal_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'service_calls' and policyname = 'service_calls_delete') then
    create policy service_calls_delete on public.service_calls for delete to authenticated
      using (app.field_service_editable(organization_id, contact_id, company_id, deal_id));
  end if;
end;
$$;

-- L4: the technician of a live call on an asset reads the asset (FSM-01's policy, one more branch)
alter policy assets_select on public.assets
  using (case when assets.contact_id is not null
              then exists (select 1 from public.contacts c where c.organization_id = assets.organization_id and c.id = assets.contact_id)
              when assets.company_id is not null
              then exists (select 1 from public.companies c where c.organization_id = assets.organization_id and c.id = assets.company_id)
              when assets.deal_id is not null
              then exists (select 1 from public.deals d where d.organization_id = assets.organization_id and d.id = assets.deal_id)
              else coalesce(app.role_in(assets.organization_id) in ('owner', 'admin', 'manager'), false)
         end
         or app.field_service_technician_asset(assets.organization_id, assets.id));

create or replace trigger service_calls_touch before update on public.service_calls
  for each row execute function app.touch_row();
create or replace trigger service_calls_audit after insert or update or delete on public.service_calls
  for each row execute function app.audit_row();
create or replace trigger service_calls_key_check before insert or update on public.service_calls
  for each row execute function app.field_service_key_check();

-- The technician, the technician-only path and completed_at (definer: reads memberships and the customer record whoever writes)
create or replace function app.service_calls_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- checked before the outsider pass below, so a technician whose membership is no longer active is refused here too
  if tg_op = 'UPDATE' and auth.uid() is not null and pg_trigger_depth() = 1
     and old.technician_id = auth.uid()
     and not app.field_service_editable(old.organization_id, old.contact_id, old.company_id, old.deal_id)
     and (not app.field_service_technician(old.organization_id, old.technician_id)
          or not app.field_service_customer_live(old.organization_id, old.contact_id, old.company_id, old.deal_id)) then
    -- defence in depth behind the update policy: a technician no longer active, or a customer in the recycle bin (L3)
    raise exception 'the technician may not change this call' using errcode = '42501';
  end if;
  -- an outsider gets RLS's plain 42501 next
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.technician_id is not null and (tg_op = 'INSERT' or new.technician_id is distinct from old.technician_id)
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.technician_id
                        and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the technician is not an active member' using errcode = 'P0001', hint = 'service_call:technician';
  end if;
  -- the technician who may not edit the customer record changes the status only (a person's direct write)
  if tg_op = 'UPDATE' and auth.uid() is not null and pg_trigger_depth() = 1
     and old.technician_id = auth.uid()
     and not app.field_service_editable(old.organization_id, old.contact_id, old.company_id, old.deal_id)
     and row(new.type_id, new.asset_id, new.technician_id, new.window_start, new.window_end, new.description,
             new.contact_id, new.company_id, new.deal_id, new.ticket_id)
         is distinct from row(old.type_id, old.asset_id, old.technician_id, old.window_start, old.window_end, old.description,
                              old.contact_id, old.company_id, old.deal_id, old.ticket_id) then
    raise exception 'the technician changes the status only' using errcode = 'P0001', hint = 'service_call:technician_status';
  end if;
  if new.status = 'done' then
    if tg_op = 'INSERT' or old.status <> 'done' or old.completed_at is null then
      new.completed_at := now();
    else
      new.completed_at := old.completed_at;
    end if;
  else
    new.completed_at := null;
  end if;
  if tg_op = 'UPDATE' then
    new.source := old.source;
  end if;
  return new;
end;
$$;
revoke all on function app.service_calls_guard() from public, anon, authenticated, service_role;
create or replace trigger service_calls_guard before insert or update on public.service_calls
  for each row execute function app.service_calls_guard();

-- A person names a customer and links only live records, assets and tickets they read (invoker: RLS reads them)
create or replace function app.service_calls_links_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.contact_id is null and new.company_id is null
     and (tg_op = 'INSERT' or old.contact_id is not null or old.company_id is not null) then
    raise exception 'a service call needs a customer' using errcode = 'P0001', hint = 'service_call:customer';
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id)
     and not exists (select 1 from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id and c.deleted_at is null) then
    raise exception 'the contact cannot be linked' using errcode = 'P0001', hint = 'service_call:link';
  end if;
  if new.company_id is not null and (tg_op = 'INSERT' or new.company_id is distinct from old.company_id)
     and not exists (select 1 from public.companies c where c.organization_id = new.organization_id and c.id = new.company_id and c.deleted_at is null) then
    raise exception 'the company cannot be linked' using errcode = 'P0001', hint = 'service_call:link';
  end if;
  if new.deal_id is not null and (tg_op = 'INSERT' or new.deal_id is distinct from old.deal_id)
     and not exists (select 1 from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id and d.deleted_at is null) then
    raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'service_call:link';
  end if;
  if new.asset_id is not null and (tg_op = 'INSERT' or new.asset_id is distinct from old.asset_id)
     and not exists (select 1 from public.assets a where a.organization_id = new.organization_id and a.id = new.asset_id) then
    raise exception 'the asset cannot be linked' using errcode = 'P0001', hint = 'service_call:link';
  end if;
  if new.ticket_id is not null and (tg_op = 'INSERT' or new.ticket_id is distinct from old.ticket_id)
     and not exists (select 1 from public.tickets t where t.organization_id = new.organization_id and t.id = new.ticket_id and t.deleted_at is null) then
    raise exception 'the ticket cannot be linked' using errcode = 'P0001', hint = 'service_call:link';
  end if;
  if tg_op = 'INSERT' and ((new.source = 'ticket' and new.ticket_id is null) or (new.source = 'deal' and new.deal_id is null)) then
    raise exception 'the source does not match the links' using errcode = 'P0001', hint = 'service_call:source';
  end if;
  if new.type_id is not null and (tg_op = 'INSERT' or new.type_id is distinct from old.type_id)
     and not exists (select 1 from public.service_call_types t where t.organization_id = new.organization_id and t.id = new.type_id and t.is_active) then
    raise exception 'the type cannot be picked' using errcode = 'P0001', hint = 'service_call:type';
  end if;
  return new;
end;
$$;
revoke all on function app.service_calls_links_check() from public, anon;
grant execute on function app.service_calls_links_check() to authenticated;
create or replace trigger service_calls_links_check
  before insert or update of contact_id, company_id, deal_id, asset_id, ticket_id, type_id on public.service_calls
  for each row execute function app.service_calls_links_check();

-- L2, positive "same customer" rule for a ticket or a deal (definer, no grants; read within the business whatever the
-- caller reads, so a ticket or deal the person cannot read is judged like any other). Each side is its contact (may be
-- null) and its companies: its own company and its contact's company. Same customer = when both sides have a contact, the
-- contacts are equal; otherwise the two sets of companies share one. A side with neither a contact nor a company never
-- matches.
create or replace function app.field_service_same_customer(p_org uuid, p_contact uuid, p_company uuid, p_other_contact uuid, p_other_company uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  with a as (
    select array_remove(array[p_company,
             (select c.company_id from public.contacts c where c.organization_id = p_org and c.id = p_contact)], null) as companies),
  b as (
    select array_remove(array[p_other_company,
             (select c.company_id from public.contacts c where c.organization_id = p_org and c.id = p_other_contact)], null) as companies)
  select case when p_contact is not null and p_other_contact is not null then p_contact = p_other_contact
              else coalesce(a.companies && b.companies, false) end
    from a, b;
$$;
revoke all on function app.field_service_same_customer(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- L2: the asset, the ticket and the deal belong to the call's own customer, judged on a person's write (auth.uid() set,
-- trigger depth 1: a merge, a purge's set-null or an erasure moves records one by one and is never refused) whenever the
-- customer, the asset, the ticket or the deal changes. Definer, so records the person cannot read are judged too; it fires
-- after service_calls_links_check (name order), so an unreadable link answers service_call:link first.
create or replace function app.service_calls_customer_match() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_contact uuid;
  v_company uuid;
begin
  if auth.uid() is null or pg_trigger_depth() > 1 or not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and row(new.contact_id, new.company_id, new.deal_id, new.asset_id, new.ticket_id)
                          is not distinct from row(old.contact_id, old.company_id, old.deal_id, old.asset_id, old.ticket_id) then
    return new;
  end if;
  if new.asset_id is not null and not exists (
       select 1 from public.assets a
        where a.organization_id = new.organization_id and a.id = new.asset_id
          and app.field_service_asset_fits(a.contact_id, a.company_id, new.contact_id, new.company_id)) then
    raise exception 'the asset belongs to another customer' using errcode = 'P0001', hint = 'service_call:asset_customer';
  end if;
  if new.ticket_id is not null then
    select t.contact_id, t.company_id into v_contact, v_company
      from public.tickets t where t.organization_id = new.organization_id and t.id = new.ticket_id;
    if not app.field_service_same_customer(new.organization_id, new.contact_id, new.company_id, v_contact, v_company) then
      raise exception 'the ticket belongs to another customer' using errcode = 'P0001', hint = 'service_call:ticket_customer';
    end if;
  end if;
  if new.deal_id is not null then
    select d.contact_id, d.company_id into v_contact, v_company
      from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id;
    if not app.field_service_same_customer(new.organization_id, new.contact_id, new.company_id, v_contact, v_company) then
      raise exception 'the deal belongs to another customer' using errcode = 'P0001', hint = 'service_call:deal_customer';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.service_calls_customer_match() from public, anon, authenticated, service_role;
create or replace trigger service_calls_zz_customer_match
  before insert or update of contact_id, company_id, deal_id, asset_id, ticket_id on public.service_calls
  for each row execute function app.service_calls_customer_match();

-- The asset side of L2: a person never moves an asset to another customer while a live call (not done, not cancelled)
-- names it and the asset would no longer belong to that call's customer (definer: reads every call of the business; a
-- server write made inside another trigger, such as a merge that moves the asset and then its calls, is not judged).
create or replace function app.assets_live_calls_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 or not app.is_member(new.organization_id) then
    return new;
  end if;
  if row(new.contact_id, new.company_id) is not distinct from row(old.contact_id, old.company_id) then
    return new;
  end if;
  if exists (select 1 from public.service_calls sc
              where sc.organization_id = new.organization_id and sc.asset_id = new.id
                and sc.status not in ('done', 'cancelled')
                and not app.field_service_asset_fits(new.contact_id, new.company_id, sc.contact_id, sc.company_id)) then
    raise exception 'a live service call names this asset for its current customer' using errcode = 'P0001',
      hint = 'asset:live_call_customer';
  end if;
  return new;
end;
$$;
revoke all on function app.assets_live_calls_check() from public, anon, authenticated, service_role;
create or replace trigger assets_zz_live_calls before update of contact_id, company_id on public.assets
  for each row execute function app.assets_live_calls_check();

-- The types' guard: the cap, and a type a call uses is never removed (reads the calls, so attached once they exist)
create or replace function app.service_call_types_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if auth.uid() is not null and app.is_admin(old.organization_id) and app.org_exists(old.organization_id)
       and exists (select 1 from public.service_calls c where c.organization_id = old.organization_id and c.type_id = old.id) then
      raise exception 'the type is in use' using errcode = 'P0001', hint = 'service_call_type:in_use';
    end if;
    return old;
  end if;
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('service_call_types:' || new.organization_id::text, 0));
    if (select count(*) from public.service_call_types t where t.organization_id = new.organization_id) >= 50 then
      raise exception 'too many service call types' using errcode = 'P0001', hint = 'service_call_types:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.service_call_types_guard() from public, anon, authenticated, service_role;
create or replace trigger service_call_types_guard before insert or update or delete on public.service_call_types
  for each row execute function app.service_call_types_guard();

-- ----------------------------------------------------------------------------
-- Privacy and merge (as assets)
-- ----------------------------------------------------------------------------
create or replace function app.service_calls_detach() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  if tg_table_name = 'contacts' then
    update public.service_calls c set former_contact_id = old.id
     where c.organization_id = old.organization_id and c.contact_id = old.id;
  elsif tg_table_name = 'companies' then
    update public.service_calls c set former_company_id = old.id
     where c.organization_id = old.organization_id and c.company_id = old.id;
  end if;
  return old;
end;
$$;
revoke all on function app.service_calls_detach() from public, anon, authenticated, service_role;

create or replace trigger contacts_service_calls_detach before delete on public.contacts
  for each row execute function app.service_calls_detach();
create or replace trigger companies_service_calls_detach before delete on public.companies
  for each row execute function app.service_calls_detach();

create or replace function app.service_calls_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case new.entity_type when 'contacts' then 'contact_id' else 'company_id' end;
  v_ids uuid[];
begin
  with erased as (
    update public.service_calls c
       set description = null
     where c.organization_id = new.organization_id
       and ((new.entity_type = 'contacts' and (c.contact_id = new.entity_id or c.former_contact_id = new.entity_id))
         or (new.entity_type = 'companies' and (c.company_id = new.entity_id or c.former_company_id = new.entity_id)))
    returning c.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = new.organization_id and a.entity_type = 'service_calls'
     and (a.entity_id = any (v_ids)
          or a.changes ->> v_col = new.entity_id::text
          or a.changes -> v_col ->> 'old' = new.entity_id::text
          or a.changes -> v_col ->> 'new' = new.entity_id::text);
  return null;
end;
$$;
revoke all on function app.service_calls_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_service_calls_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('contacts', 'companies') and new.entity_id is not null)
  execute function app.service_calls_erase();

create or replace function app.merge_service_calls() returns trigger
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
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.service_calls c set contact_id = new.contact_id
     where c.organization_id = new.organization_id and c.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.service_calls c set company_id = new.company_id
     where c.organization_id = new.organization_id and c.company_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_service_calls() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_service_calls after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_service_calls();

-- ----------------------------------------------------------------------------
-- Defaults (managed list): four types, seeded for every new business and once for the existing ones
-- ----------------------------------------------------------------------------
create or replace function app.seed_service_call_types(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.service_call_types (organization_id, name, position)
  select p_org, d.name, (d.n - 1)::integer
    from (values (1, 'התקנה'), (2, 'תיקון'), (3, 'טיפול תקופתי'), (4, 'בדיקה')) as d(n, name)
   where not exists (select 1 from public.service_call_types t where t.organization_id = p_org)
   order by d.n;
end;
$$;
revoke all on function app.seed_service_call_types(uuid) from public, anon, authenticated, service_role;

create or replace function app.organizations_seed_service_call_types() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_service_call_types(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_service_call_types() from public, anon, authenticated, service_role;

create or replace trigger organizations_seed_service_call_types after insert on public.organizations
  for each row execute function app.organizations_seed_service_call_types();

do $$
declare
  v_org uuid;
begin
  for v_org in select o.id from public.organizations o
                where not exists (select 1 from public.service_call_types t where t.organization_id = o.id) loop
    perform app.seed_service_call_types(v_org);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
