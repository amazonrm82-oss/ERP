-- =============================================================================
-- PRM-03: custom roles (a business clones a built-in role and edits its matrix: object, action, scope)
-- =============================================================================
-- Wave 4. Owner, 30 November 2026, answer (588) א: a custom role is derived from a built-in role and can only NARROW it,
-- never widen it. The five built-in roles stay exactly as they are. Plan key: the existing `custom_roles` (pro and up,
-- plan_pricing; an older key: a plan that does not hold it has it off).
--
-- * public.custom_roles: name (1..60, one line, unique per business ignoring case), `base_role` (admin | manager |
--   member | viewer; never owner; insert-only), `scopes` (the matrix, checked by app.custom_role_scopes_ok =
--   customRoleScopesProblem() in src/features/custom-roles/matrix.ts, shared fixture custom-role-scopes.json) and
--   `denied` (keys of app.member_permission_keys() the role takes away; never 'mass_send', which nothing reads yet). Every member reads; owners, and admins who hold
--   no custom role themselves (app.can_manage_roles), of a writable business write; audited; 30 per business (hint
--   custom_roles:max). Adding or changing a role needs the key (feature:custom_roles); removing one never does, but a role
--   a member holds cannot be removed (hint custom_role:in_use).
-- * The matrix: {"lead"|"contact"|"company"|"deal"|"task": {"view": none|own|team|team_sub|all, "edit": none|own|team|all,
--   "delete": none|own|team|all, "reassign": none|own|team|all, "create": true|false}}. A missing object or action is
--   "all" (no narrowing). A role cloned from admin narrows only the system keys (hint custom_role:admin_scopes): owners and
--   admins see every record by many other rules (the audit log, the full export, erasure, complete money totals), so the
--   record matrix never applies to an owner or an admin (app.my_role_scopes leaves them out). own = the record's owner is me (a task: or I created it); team = own, or the record's team is
--   a team I am in; team_sub = team, or a sub-team of one (10 levels). "all" = what the built-in role allows.
-- * An admin-based role (review M3, M4): the owner alone adds, changes or removes it; it denies only export, import,
--   edit_catalog, manage_automations and view_costs (hint custom_role:admin_denied), the keys every path asks.
-- * A member who stops being active loses the custom role (review L2). A business being deleted drops its roles (L4).
-- * memberships.custom_role_id (composite FK to custom_roles, no on delete action; members read it through a column
--   grant; written only by public.set_member_custom_role). The base role must equal the member's role (hint
--   custom_role:base_mismatch at assignment); owner (627) ב: a role change to another base, becoming the owner or a
--   suspension removes it automatically, with a `system` notice to the person who made the change (memberships_audit
--   records the change).
--
-- Narrowing by construction:
-- * The five record tables get RESTRICTIVE policies (leads, contacts, companies, deals, tasks: *_role_limit_select |
--   insert | update). Purging (a hard delete) is for admins only, and an admin is never narrowed by records, so no delete
--   policy is needed. PostgreSQL ANDs a restrictive policy with the permissive ones, so it can only take rows
--   away: no existing policy is changed, and nothing a built-in role does not allow can pass. A member without a custom
--   role is judged by an empty set (no limit). Child tables that read their record under the caller's RLS (activities,
--   files, deal lines, deal contacts, quotes ...) follow the view scope by themselves; security invoker reports too.
-- * Changing the owner of a record (reassign) and moving it to or from the recycle bin (delete) are judged on the old
--   row by trigger *_role_limit_guard (invoker: a person's write only, current_user = authenticated), hints
--   custom_role:reassign / custom_role:delete.
-- * The system keys: app.has_grant, app.has_permission, app.can_export, app.can_import, app.can_edit_catalog,
--   app.can_manage_automations, app.can_record_payments, app.can_record_documents, app.can_view_costs and
--   app.can_manage_customer_holds keep their bodies and add "and not app.role_denies(org, key)": a key the custom role
--   denies is off whatever the built-in role or a PRM-01 grant says.
-- * Every policy first asks app.my_role_limited() (an initplan: does the caller hold a custom role at all), so a member
--   without one pays one indexed lookup per (sub)query, also when another table's policy reads a record row by row.
-- * The rule is read per statement as sets (app.my_role_scopes, app.my_role_scope_teams), as the read rules of 021280;
--   the per-row app.role_scope_covers (triggers) applies the same rule to one row (keep in step; test 443 compares).
-- * A custom role applies whatever the plan says (the safe side): without the key a business can only remove it.
-- * Support sessions (FXS-08) are not narrowed (the staff user holds no membership there), and the MFA and closed-business
--   rules of app.membership_role are untouched: the restrictive policies only take away.
--
-- public.plans_public: 021436's body plus 'custom_roles' (now built; test 344's pin rechecked).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The matrix rule (pure)
-- ----------------------------------------------------------------------------
create or replace function app.custom_role_scopes_ok(p_scopes jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_scopes is not null and jsonb_typeof(p_scopes) = 'object'
     and not exists (
       select 1 from jsonb_each(p_scopes) o
        where o.key not in ('lead', 'contact', 'company', 'deal', 'task')
           or jsonb_typeof(o.value) <> 'object'
           or exists (
                select 1 from jsonb_each(o.value) a
                 where not (
                   (a.key = 'view' and a.value in ('"none"', '"own"', '"team"', '"team_sub"', '"all"'))
                   or (a.key in ('edit', 'delete', 'reassign') and a.value in ('"none"', '"own"', '"team"', '"all"'))
                   or (a.key = 'create' and jsonb_typeof(a.value) = 'boolean'))))
$$;
revoke all on function app.custom_role_scopes_ok(jsonb) from public, anon;
grant execute on function app.custom_role_scopes_ok(jsonb) to authenticated, service_role;

-- the scope of one object and action in a matrix: 'all' when not set; create false = 'none'
create or replace function app.custom_role_scope(p_scopes jsonb, p_object text, p_action text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_action = 'create'
              then case when (p_scopes -> p_object -> 'create') = 'false'::jsonb then 'none' else 'all' end
              else coalesce(p_scopes -> p_object ->> p_action, 'all') end
$$;
revoke all on function app.custom_role_scope(jsonb, text, text) from public, anon;
grant execute on function app.custom_role_scope(jsonb, text, text) to authenticated, service_role;

-- 'mass_send' is a PRM-01 key nothing reads yet, so a role does not offer to deny it (review, M3)
create or replace function app.custom_role_denied_ok(p_denied text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_denied is not null and cardinality(p_denied) <= 20
     and p_denied <@ array['issue_documents', 'issue_credits', 'record_payments', 'view_costs', 'export', 'import',
                           'edit_catalog', 'manage_automations', 'documents']::text[]
$$;
revoke all on function app.custom_role_denied_ok(text[]) from public, anon;
grant execute on function app.custom_role_denied_ok(text[]) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The roles
-- ----------------------------------------------------------------------------
create table if not exists public.custom_roles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  base_role       public.membership_role not null check (base_role in ('admin', 'manager', 'member', 'viewer')),
  scopes          jsonb not null default '{}'::jsonb check (app.custom_role_scopes_ok(scopes)),
  denied          text[] not null default '{}'::text[] check (app.custom_role_denied_ok(denied)),
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists custom_roles_org_name_key on public.custom_roles (organization_id, lower(name));

comment on table public.custom_roles is
  'PRM-03: a role cloned from a built-in role that only narrows it (matrix + denied keys); plan key custom_roles';

alter table public.custom_roles enable row level security;
revoke all on public.custom_roles from anon, authenticated;
grant select, delete on public.custom_roles to authenticated;
grant insert (organization_id, name, base_role, scopes, denied) on public.custom_roles to authenticated;
grant update (name, scopes, denied) on public.custom_roles to authenticated;

-- who manages custom roles: the owner, or an admin who holds no custom role (one who does could lift their own limits)
create or replace function app.can_manage_roles(p_org uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.membership_role(p_org);
begin
  if v_role = 'owner' then
    return true;
  end if;
  return v_role = 'admin'
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = auth.uid() and m.custom_role_id is null);
end;
$$;
revoke all on function app.can_manage_roles(uuid) from public, anon;
grant execute on function app.can_manage_roles(uuid) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_roles' and policyname = 'custom_roles_select') then
    create policy custom_roles_select on public.custom_roles for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_roles' and policyname = 'custom_roles_insert') then
    create policy custom_roles_insert on public.custom_roles for insert to authenticated
      with check (app.can_manage_roles(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_roles' and policyname = 'custom_roles_update') then
    create policy custom_roles_update on public.custom_roles for update to authenticated
      using (app.can_manage_roles(organization_id) and app.org_writable(organization_id))
      with check (app.can_manage_roles(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_roles' and policyname = 'custom_roles_delete') then
    create policy custom_roles_delete on public.custom_roles for delete to authenticated
      using (app.can_manage_roles(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger custom_roles_touch before update on public.custom_roles
  for each row execute function app.touch_row();
create or replace trigger custom_roles_audit after insert or update or delete on public.custom_roles
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- A member's custom role
-- ----------------------------------------------------------------------------
alter table public.memberships add column if not exists custom_role_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'memberships_custom_role_fkey' and conrelid = 'public.memberships'::regclass) then
    alter table public.memberships add constraint memberships_custom_role_fkey
      foreign key (organization_id, custom_role_id) references public.custom_roles (organization_id, id);
  end if;
end;
$$;
create index if not exists memberships_custom_role_idx on public.memberships (organization_id, custom_role_id);
grant select (custom_role_id) on public.memberships to authenticated;

-- The key, the cap, the fixed base and a role in use (definer: it counts the business's rows and reads memberships)
create or replace function app.custom_roles_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := case when tg_op = 'DELETE' then old.organization_id else new.organization_id end;
begin
  -- the business itself is being deleted: its roles go with it (review, L4)
  if tg_op = 'DELETE' and not app.org_exists(old.organization_id) then
    return old;
  end if;
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.can_manage_roles(v_org) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- an admin-based role is the owner's alone to add, change or remove (review, M4): an admin may not set the limits of
  -- another admin
  if auth.uid() is not null and app.membership_role(v_org) is distinct from 'owner'
     and (case when tg_op = 'DELETE' then old.base_role else new.base_role end) = 'admin' then
    raise exception 'only the owner manages an admin-based role' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if exists (select 1 from public.memberships m where m.organization_id = old.organization_id and m.custom_role_id = old.id) then
      raise exception 'the role is held by a member' using errcode = 'P0001', hint = 'custom_role:in_use';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.base_role is distinct from old.base_role then
    raise exception 'the base role of a custom role does not change' using errcode = 'P0001', hint = 'custom_role:base_fixed';
  end if;
  -- an admin-based role narrows only the system keys: owners and admins read and manage every record by many other rules
  -- (the audit log, the full export, erasure, the money reports' complete totals), so narrowing an admin's records would
  -- only hide them in lists while those paths still show them
  if new.base_role = 'admin'
     and exists (select 1 from jsonb_each(new.scopes) o, jsonb_each(o.value) a where a.value not in ('"all"'::jsonb, 'true'::jsonb)) then
    raise exception 'an admin-based role narrows only the system keys' using errcode = 'P0001', hint = 'custom_role:admin_scopes';
  end if;
  -- and only the keys whose every path asks the helper (review, M3): the payment, document and credit keys also have
  -- admin-only paths (corrections, refunds, cancels, opening balances) that judge app.is_admin, so an admin keeps them
  if new.base_role = 'admin'
     and not (new.denied <@ array['export', 'import', 'edit_catalog', 'manage_automations', 'view_costs']::text[]) then
    raise exception 'an admin-based role denies only export, import, the catalog, automations and costs'
      using errcode = 'P0001', hint = 'custom_role:admin_denied';
  end if;
  -- a person needs the key to add or change a role; removing one never does (the safe side)
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'custom_roles'), false) then
    raise exception 'custom roles are not in the plan' using errcode = 'P0001', hint = 'feature:custom_roles';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('custom_roles:' || new.organization_id::text, 0));
    if (select count(*) from public.custom_roles r where r.organization_id = new.organization_id) >= 30 then
      raise exception 'too many custom roles' using errcode = 'P0001', hint = 'custom_roles:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.custom_roles_guard() from public, anon, authenticated;
create or replace trigger custom_roles_guard before insert or update or delete on public.custom_roles
  for each row execute function app.custom_roles_guard();

-- A role change of a member who holds a custom role: becoming the owner clears it; another base is refused
create or replace function app.memberships_custom_role() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role_name text;
  v_person text;
begin
  if new.custom_role_id is null then
    return new;
  end if;
  -- an assignment (set_member_custom_role): the base must equal the member's role
  if tg_op = 'INSERT' or new.custom_role_id is distinct from old.custom_role_id then
    if not exists (select 1 from public.custom_roles r
                    where r.organization_id = new.organization_id and r.id = new.custom_role_id and r.base_role = new.role) then
      raise exception 'the custom role is derived from another role' using errcode = 'P0001', hint = 'custom_role:base_mismatch';
    end if;
    return new;
  end if;
  -- owner (627) ב: a member who stops being active, becomes the owner, or whose built-in role changes to another base loses
  -- the custom role AUTOMATICALLY; the person who made the change is told, and memberships_audit records the change.
  -- Reactivating them, perhaps in another role, starts from the built-in role (review, L2).
  if new.status = 'active' and new.role <> 'owner'
     and exists (select 1 from public.custom_roles r
                  where r.organization_id = new.organization_id and r.id = new.custom_role_id and r.base_role = new.role) then
    return new;
  end if;
  -- review LOW-2: an admin who holds a custom role may not manage custom roles (app.can_manage_roles), so they may not
  -- clear another member's one by changing that member's role either
  -- (re-review NEW-2: a suspension and reactivation clears it too)
  if tg_op = 'UPDATE' and (new.role is distinct from old.role or new.status is distinct from old.status) and auth.uid() is not null
     and app.membership_role(new.organization_id) = 'admin' and not app.can_manage_roles(new.organization_id) then
    raise exception 'an admin with a custom role does not change the role of a member who holds one'
      using errcode = 'P0001', hint = 'custom_role:actor_limited';
  end if;
  select r.name into v_role_name from public.custom_roles r where r.organization_id = new.organization_id and r.id = new.custom_role_id;
  new.custom_role_id := null;
  if auth.uid() is not null then
    select coalesce(nullif(btrim(p.full_name), ''), p.email, 'משתמש') into v_person from public.profiles p where p.id = new.user_id;
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (new.organization_id, auth.uid(), 'system', 'התפקיד המותאם הוסר',
            coalesce(v_person, 'משתמש') || ': התפקיד המותאם "' || coalesce(v_role_name, '') || '" הוסר, כי '
              || case when new.status <> 'active' then 'המשתמש הושבת' when new.role = 'owner' then 'המשתמש הפך לבעלים'
                      else 'התפקיד שלו השתנה' end
              || '. אפשר לתת תפקיד מותאם חדש בהגדרות המשתמשים.',
            null, null);
  end if;
  return new;
end;
$$;
revoke all on function app.memberships_custom_role() from public, anon, authenticated;
create or replace trigger memberships_custom_role before insert or update on public.memberships
  for each row execute function app.memberships_custom_role();

-- ----------------------------------------------------------------------------
-- The caller's limits, judged once per statement
-- ----------------------------------------------------------------------------
-- The businesses where the caller holds a custom role that narrows this object and action, with the scope (never 'all')
create or replace function app.my_role_scopes(p_object text, p_action text)
returns table (organization_id uuid, scope text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return query
  select m.organization_id, s.scope
    from public.memberships m
    join public.custom_roles r on r.organization_id = m.organization_id and r.id = m.custom_role_id
    cross join lateral (select app.custom_role_scope(r.scopes, p_object, p_action) as scope) s
   where m.user_id = auth.uid() and m.status = 'active' and m.role not in ('owner', 'admin') and m.custom_role_id is not null
     and s.scope <> 'all';
end;
$$;
revoke all on function app.my_role_scopes(text, text) from public, anon;
grant execute on function app.my_role_scopes(text, text) to authenticated, service_role;

-- The teams whose records a 'team' or 'team_sub' scope lets through: the caller's teams, and for team_sub their sub-teams
create or replace function app.my_role_scope_teams(p_object text, p_action text)
returns table (organization_id uuid, team_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return query
  with recursive lim as (
    select s.organization_id, s.scope from app.my_role_scopes(p_object, p_action) s where s.scope in ('team', 'team_sub')
  ), tree (organization_id, team_id, sub, depth) as (
    select tm.organization_id, tm.team_id, l.scope = 'team_sub', 1
      from public.team_members tm
      join lim l on l.organization_id = tm.organization_id
     where tm.user_id = auth.uid()
    union
    select t.organization_id, t.id, true, tr.depth + 1
      from public.teams t
      join tree tr on t.organization_id = tr.organization_id and t.parent_team_id = tr.team_id
     where tr.sub and tr.depth < 10
  )
  select distinct tr.organization_id, tr.team_id from tree tr;
end;
$$;
revoke all on function app.my_role_scope_teams(text, text) from public, anon;
grant execute on function app.my_role_scope_teams(text, text) to authenticated, service_role;

-- The same rule for one row (the triggers; keep in step with the policies below)
create or replace function app.role_scope_covers(p_org uuid, p_object text, p_action text, p_owner uuid, p_team uuid, p_creator uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  select s.scope into v_scope from app.my_role_scopes(p_object, p_action) s where s.organization_id = p_org;
  if v_scope is null then
    return true;
  end if;
  if v_scope = 'none' then
    return false;
  end if;
  if (p_owner is not null and p_owner = auth.uid())
     or (p_object = 'task' and p_creator is not null and p_creator = auth.uid()) then
    return true;
  end if;
  return p_team is not null
     and exists (select 1 from app.my_role_scope_teams(p_object, p_action) t where t.organization_id = p_org and t.team_id = p_team);
end;
$$;
revoke all on function app.role_scope_covers(uuid, text, text, uuid, uuid, uuid) from public, anon;
grant execute on function app.role_scope_covers(uuid, text, text, uuid, uuid, uuid) to authenticated, service_role;

-- A system key the caller's custom role takes away
create or replace function app.role_denies(p_org uuid, p_key text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (select 1 from public.memberships m
                   join public.custom_roles r on r.organization_id = m.organization_id and r.id = m.custom_role_id
                  where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
                    and m.role <> 'owner' and p_key = any (r.denied));
end;
$$;
revoke all on function app.role_denies(uuid, text) from public, anon;
grant execute on function app.role_denies(uuid, text) to authenticated, service_role;

-- The one cheap question every policy asks first: does the caller hold a custom role that may narrow records at all?
-- A policy reads it as an initplan, evaluated lazily once per (sub)query, and stops there for everyone without one, so a
-- read of a record from another table's policy (activities, files, deal lines ...) pays one indexed lookup, not the sets.
create or replace function app.my_role_limited() returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (select 1 from public.memberships m
                  where m.user_id = auth.uid() and m.custom_role_id is not null and m.status = 'active'
                    and m.role not in ('owner', 'admin'));
end;
$$;
revoke all on function app.my_role_limited() from public, anon;
grant execute on function app.my_role_limited() to authenticated, service_role;
create index if not exists memberships_custom_role_user_idx on public.memberships (user_id) where custom_role_id is not null;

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

-- ----------------------------------------------------------------------------
-- The restrictive policies of the five record tables
-- ----------------------------------------------------------------------------
do $$
declare
  t record;
  v_mine text;
  v_view text;
  v_edit text;
  v_create text;
  v_reassign_open text;
begin
  for t in select * from (values ('leads', 'lead'), ('contacts', 'contact'), ('companies', 'company'),
                                 ('deals', 'deal'), ('tasks', 'task')) v(tbl, obj) loop
    -- own: the owner, and for a task its creator too
    v_mine := case when t.obj = 'task'
                   then '(owner_id = (select auth.uid()) or created_by = (select auth.uid()))'
                   else 'owner_id = (select auth.uid())' end;
    v_view := format(
      '(not (select app.my_role_limited())'
      ' or organization_id not in (select s.organization_id from app.my_role_scopes(%1$L, %2$L) s)'
      ' or (%3$s and organization_id in (select s.organization_id from app.my_role_scopes(%1$L, %2$L) s where s.scope <> ''none''))'
      ' or (organization_id, team_id) in (select r.organization_id, r.team_id from app.my_role_scope_teams(%1$L, %2$L) r))',
      t.obj, 'view', v_mine);
    v_edit := replace(v_view, '''view''', '''edit''');
    v_create := format('(not (select app.my_role_limited()) or organization_id not in (select s.organization_id from app.my_role_scopes(%L, ''create'') s))', t.obj);
    v_reassign_open := format(
      '(not (select app.my_role_limited()) or organization_id not in (select s.organization_id from app.my_role_scopes(%L, ''reassign'') s where s.scope = ''none''))', t.obj);

    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_select') then
      execute format('create policy %I on public.%I as restrictive for select to authenticated using %s',
                     t.tbl || '_role_limit_select', t.tbl, v_view);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_insert') then
      execute format('create policy %I on public.%I as restrictive for insert to authenticated with check %s',
                     t.tbl || '_role_limit_insert', t.tbl, v_create);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_role_limit_update') then
      -- the new row stays in the edit scope, unless the role may hand records over (the trigger judges the old row)
      execute format('create policy %I on public.%I as restrictive for update to authenticated using %s with check (%s or %s)',
                     t.tbl || '_role_limit_update', t.tbl, v_edit, v_edit, v_reassign_open);
    end if;
  end loop;
end;
$$;

-- Reassign and the recycle bin, judged on the old row (invoker: only a person's write is judged)
create or replace function app.role_limit_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     and not app.role_scope_covers(old.organization_id, tg_argv[0], 'reassign', old.owner_id, old.team_id, old.created_by) then
    raise exception 'your role does not hand this record over' using errcode = '42501', hint = 'custom_role:reassign';
  end if;
  if new.deleted_at is distinct from old.deleted_at
     and not app.role_scope_covers(old.organization_id, tg_argv[0], 'delete', old.owner_id, old.team_id, old.created_by) then
    raise exception 'your role does not delete this record' using errcode = '42501', hint = 'custom_role:delete';
  end if;
  return new;
end;
$$;
revoke all on function app.role_limit_guard() from public, anon;
grant execute on function app.role_limit_guard() to authenticated;

create or replace trigger leads_role_limit_guard before update of owner_id, deleted_at on public.leads
  for each row execute function app.role_limit_guard('lead');
create or replace trigger contacts_role_limit_guard before update of owner_id, deleted_at on public.contacts
  for each row execute function app.role_limit_guard('contact');
create or replace trigger companies_role_limit_guard before update of owner_id, deleted_at on public.companies
  for each row execute function app.role_limit_guard('company');
create or replace trigger deals_role_limit_guard before update of owner_id, deleted_at on public.deals
  for each row execute function app.role_limit_guard('deal');
create or replace trigger tasks_role_limit_guard before update of owner_id, deleted_at on public.tasks
  for each row execute function app.role_limit_guard('task');

-- ----------------------------------------------------------------------------
-- The system keys: the same bodies, and a key the custom role denies is off
-- ----------------------------------------------------------------------------
create or replace function app.has_grant(p_org uuid, p_key text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.membership_role(p_org) in ('manager', 'member'), false)
     and app.org_has_feature(p_org, 'granular_permissions')
     and exists (select 1 from public.member_permissions mp
                  where mp.organization_id = p_org and mp.user_id = auth.uid()
                    and p_key = any (mp.permissions))
     and not app.role_denies(p_org, p_key);
$$;

create or replace function app.has_permission(p_org uuid, p_key text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.membership_role(p_org) in ('owner', 'admin'), false) or app.has_grant(p_org, p_key))
     and not app.role_denies(p_org, p_key);
$$;

create or replace function app.can_export(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'export'))
     and not app.role_denies(p_org, 'export');
$$;

create or replace function app.can_import(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.org_writable(p_org)
     and (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'import'))
     and not app.role_denies(p_org, 'import');
$$;

create or replace function app.can_edit_catalog(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (app.is_admin(p_org) or app.has_grant(p_org, 'edit_catalog')) and not app.role_denies(p_org, 'edit_catalog');
$$;

create or replace function app.can_manage_automations(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (app.is_admin(p_org) or app.has_grant(p_org, 'manage_automations')) and not app.role_denies(p_org, 'manage_automations');
$$;

create or replace function app.can_record_payments(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'record_payments'))
     and not app.role_denies(p_org, 'record_payments');
$$;

create or replace function app.can_record_documents(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'documents'))
     and not app.role_denies(p_org, 'documents');
$$;

create or replace function app.can_view_costs(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'view_costs'))
     and not app.role_denies(p_org, 'view_costs');
$$;

create or replace function app.can_manage_customer_holds(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) or app.has_grant(p_org, 'record_payments'))
     and not app.role_denies(p_org, 'record_payments');
$$;

-- ----------------------------------------------------------------------------
-- Giving a member a custom role, or taking it away
-- ----------------------------------------------------------------------------
create or replace function public.set_member_custom_role(p_org uuid, p_user uuid, p_role uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_target public.memberships;
begin
  if not app.can_manage_roles(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_target from public.memberships m where m.organization_id = p_org and m.user_id = p_user for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_target.role = 'owner' then
    raise exception 'the owner holds no custom role' using errcode = 'P0001', hint = 'custom_role:owner';
  end if;
  if p_user = auth.uid() then
    raise exception 'nobody changes their own role' using errcode = 'P0001', hint = 'custom_role:self';
  end if;
  -- as with roles: only the owner changes another admin
  if v_target.role = 'admin' and app.membership_role(p_org) <> 'owner' then
    raise exception 'only the owner changes another admin' using errcode = '42501';
  end if;
  if p_role is not null then
    if not coalesce(app.org_has_feature(p_org, 'custom_roles'), false) then
      raise exception 'custom roles are not in the plan' using errcode = 'P0001', hint = 'feature:custom_roles';
    end if;
    if v_target.status <> 'active' then
      raise exception 'the member is not active' using errcode = 'P0001', hint = 'custom_role:inactive';
    end if;
    if not exists (select 1 from public.custom_roles r where r.organization_id = p_org and r.id = p_role) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  end if;
  -- the base must equal the member's role (memberships_custom_role says so)
  update public.memberships m set custom_role_id = p_role
   where m.organization_id = p_org and m.user_id = p_user and m.custom_role_id is distinct from p_role;
end;
$$;
revoke all on function public.set_member_custom_role(uuid, uuid, uuid) from public, anon;
grant execute on function public.set_member_custom_role(uuid, uuid, uuid) to authenticated;

-- public.plans_public: 021436's body plus 'custom_roles' (a built capability of PLAN_CAPABILITIES, after 'goals_per_rep';
-- test 344's pin rechecked). Nothing else changes: no new field, table, argument or grant.
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

notify pgrst, 'reload schema';
