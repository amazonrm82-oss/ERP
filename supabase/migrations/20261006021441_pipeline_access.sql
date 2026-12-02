-- =============================================================================
-- PRM-04: permissions by sales process (pipeline): who sees each pipeline's deals and who edits them
-- =============================================================================
-- Wave 4. Owner, 30 November 2026, answer (589) ב: per pipeline, who sees and also who edits. Plan key: the existing
-- `custom_roles` (pro and up; owner's answer (623) ב, 2 December 2026).
--
-- * public.pipeline_access: one rule of one pipeline: a subject (a built-in role manager | member | viewer, a custom role
--   of PRM-03, or one member) and a level (view | edit). Every member reads; owners and admins of a writable business
--   write; audited; 100 rules per business (hint pipeline_access:max). Adding or changing a rule needs the key
--   (feature:custom_roles); removing one never does.
-- * The rule, narrowing only: a pipeline with no rule is open as before. A pipeline with at least one rule is restricted:
--   a member who is not the owner or an admin, and whom no rule of it names (by user, by their built-in role or by their
--   custom role), sees none of its deals; one named only with 'view' reads them as the normal rules allow and changes
--   none (no edit, no new deal, no move into it, no recycle bin); 'edit' = the normal rules. Owners and admins
--   are never narrowed (they set the rules); a support session (FXS-08) is not either (no membership there).
-- * By construction: RESTRICTIVE policies on public.deals (deals_pipeline_select | insert | update; purging is for admins
--   only, who are never narrowed, so no delete policy is needed), ANDed with
--   every other policy, so they can only take rows away. The caller's limits are one set per statement
--   (app.my_pipeline_limits, the 021280 pattern), behind one cheap first question (app.my_pipeline_limited, an initplan):
--   everyone a rule cannot reach stops there. Children that read their deal under the caller's RLS (deal lines, deal
--   contacts, quotes, activities ...) follow the view rule by themselves; security invoker reports too.
-- * The restricted state is the pipeline's own mark `pipelines.access_restricted` (review H2): set by its first rule,
--   cleared only by public.pipeline_access_open (owners/admins, once no rule is left). Rules lost by cascade leave it
--   closed to all but owners and admins; a custom role a rule names cannot be removed (hint custom_role:in_pipeline_rule).
-- * app.my_record_scope_ok / my_record_edit_ok: the custom-role scope and the pipeline rule for one row, for definer paths
--   and child-table policies (review M1).
-- * A rule applies whatever the plan says (the safe side); without the key a business can only remove rules.
-- Every statement is safe to run twice; no statement deletes.

create table if not exists public.pipeline_access (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  pipeline_id     uuid not null,
  subject_kind    text not null check (subject_kind in ('role', 'custom_role', 'user')),
  role            public.membership_role check (role is null or role in ('manager', 'member', 'viewer')),
  custom_role_id  uuid,
  user_id         uuid,
  level           text not null check (level in ('view', 'edit')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint pipeline_access_subject_shape check (
    (subject_kind = 'role' and role is not null and custom_role_id is null and user_id is null)
    or (subject_kind = 'custom_role' and custom_role_id is not null and role is null and user_id is null)
    or (subject_kind = 'user' and user_id is not null and role is null and custom_role_id is null)),
  constraint pipeline_access_pipeline_fkey foreign key (organization_id, pipeline_id)
    references public.pipelines (organization_id, id) on delete cascade,
  constraint pipeline_access_custom_role_fkey foreign key (organization_id, custom_role_id)
    references public.custom_roles (organization_id, id) on delete cascade,
  constraint pipeline_access_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
-- one rule per pipeline and subject
create unique index if not exists pipeline_access_role_key on public.pipeline_access (organization_id, pipeline_id, role)
  where subject_kind = 'role';
create unique index if not exists pipeline_access_custom_role_key on public.pipeline_access (organization_id, pipeline_id, custom_role_id)
  where subject_kind = 'custom_role';
create unique index if not exists pipeline_access_user_key on public.pipeline_access (organization_id, pipeline_id, user_id)
  where subject_kind = 'user';
create index if not exists pipeline_access_pipeline_idx on public.pipeline_access (organization_id, pipeline_id);
create index if not exists pipeline_access_custom_role_idx on public.pipeline_access (organization_id, custom_role_id);
create index if not exists pipeline_access_user_idx on public.pipeline_access (organization_id, user_id);

comment on table public.pipeline_access is
  'PRM-04: who sees (view) and who edits (edit) the deals of a restricted pipeline; narrowing only; owners and admins exempt';

alter table public.pipeline_access enable row level security;
revoke all on public.pipeline_access from anon, authenticated;
grant select, delete on public.pipeline_access to authenticated;
grant insert (organization_id, pipeline_id, subject_kind, role, custom_role_id, user_id, level) on public.pipeline_access to authenticated;
grant update (level) on public.pipeline_access to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pipeline_access' and policyname = 'pipeline_access_select') then
    create policy pipeline_access_select on public.pipeline_access for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pipeline_access' and policyname = 'pipeline_access_insert') then
    create policy pipeline_access_insert on public.pipeline_access for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pipeline_access' and policyname = 'pipeline_access_update') then
    create policy pipeline_access_update on public.pipeline_access for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pipeline_access' and policyname = 'pipeline_access_delete') then
    create policy pipeline_access_delete on public.pipeline_access for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger pipeline_access_touch before update on public.pipeline_access
  for each row execute function app.touch_row();
create or replace trigger pipeline_access_audit after insert or update or delete on public.pipeline_access
  for each row execute function app.audit_row();

-- The key and the cap (definer: it counts the business's rows)
create or replace function app.pipeline_access_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'custom_roles'), false) then
    raise exception 'pipeline permissions are not in the plan' using errcode = 'P0001', hint = 'feature:custom_roles';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('pipeline_access:' || new.organization_id::text, 0));
    if (select count(*) from public.pipeline_access a where a.organization_id = new.organization_id) >= 100 then
      raise exception 'too many pipeline rules' using errcode = 'P0001', hint = 'pipeline_access:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.pipeline_access_guard() from public, anon, authenticated;
create or replace trigger pipeline_access_guard before insert or update on public.pipeline_access
  for each row execute function app.pipeline_access_guard();

-- ----------------------------------------------------------------------------
-- The pipeline's restricted mark (review, H2): set by the first rule, cleared only by an owner or admin who opens the
-- pipeline again once it has no rule. Rule rows can disappear by cascade (a member removed, a custom role deleted); the
-- mark stays, so the pipeline never opens to everyone by accident.
-- ----------------------------------------------------------------------------
alter table public.pipelines add column if not exists access_restricted boolean not null default false;
create index if not exists pipelines_access_restricted_idx on public.pipelines (organization_id) where access_restricted;

-- a person never writes the mark (pipelines has a table-level update grant): invoker, current_user tells
create or replace function app.pipelines_access_restricted_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and ((tg_op = 'INSERT' and new.access_restricted) or (tg_op = 'UPDATE' and new.access_restricted is distinct from old.access_restricted)) then
    raise exception 'the pipeline''s access mark is the server''s' using errcode = '42501', hint = 'pipeline_access:mark';
  end if;
  return new;
end;
$$;
revoke all on function app.pipelines_access_restricted_guard() from public, anon;
grant execute on function app.pipelines_access_restricted_guard() to authenticated;
create or replace trigger pipelines_access_restricted_guard before insert or update of access_restricted on public.pipelines
  for each row execute function app.pipelines_access_restricted_guard();

-- the first rule marks its pipeline restricted (definer: the person has no write on the mark)
create or replace function app.pipeline_access_mark() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.pipelines p set access_restricted = true
   where p.organization_id = new.organization_id and p.id = new.pipeline_id and not p.access_restricted;
  return null;
end;
$$;
revoke all on function app.pipeline_access_mark() from public, anon, authenticated;
create or replace trigger pipeline_access_mark after insert on public.pipeline_access
  for each row execute function app.pipeline_access_mark();

-- an owner or admin opens a pipeline to everyone again, only once it has no rule left (hint pipeline_access:has_rules)
create or replace function public.pipeline_access_open(p_org uuid, p_pipeline uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform 1 from public.pipelines p where p.organization_id = p_org and p.id = p_pipeline for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if exists (select 1 from public.pipeline_access a where a.organization_id = p_org and a.pipeline_id = p_pipeline) then
    raise exception 'the pipeline still has rules' using errcode = 'P0001', hint = 'pipeline_access:has_rules';
  end if;
  update public.pipelines p set access_restricted = false where p.organization_id = p_org and p.id = p_pipeline;
end;
$$;
revoke all on function public.pipeline_access_open(uuid, uuid) from public, anon;
grant execute on function public.pipeline_access_open(uuid, uuid) to authenticated;

-- a custom role a pipeline rule names is not removed (review, H2), unless the business itself is being deleted
create or replace function app.custom_roles_pipeline_rule_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.org_exists(old.organization_id) or (auth.uid() is not null and not app.can_manage_roles(old.organization_id)) then
    return old;
  end if;
  if exists (select 1 from public.pipeline_access a where a.organization_id = old.organization_id and a.custom_role_id = old.id) then
    raise exception 'a pipeline rule names the role' using errcode = 'P0001', hint = 'custom_role:in_pipeline_rule';
  end if;
  return old;
end;
$$;
revoke all on function app.custom_roles_pipeline_rule_guard() from public, anon, authenticated;
create or replace trigger custom_roles_pipeline_rule_guard before delete on public.custom_roles
  for each row execute function app.custom_roles_pipeline_rule_guard();

-- The restricted pipelines where the caller may not edit: level 'none' (sees nothing) or 'view' (reads only).
-- Owners and admins, and businesses where the caller has no active membership, give no row.
create or replace function app.my_pipeline_limits()
returns table (organization_id uuid, pipeline_id uuid, level text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return query
  with mine as (
    select m.organization_id, m.role, m.custom_role_id
      from public.memberships m
     where m.user_id = auth.uid() and m.status = 'active' and m.role not in ('owner', 'admin')
  ), restricted as (
    -- the pipeline's own mark (review, H2), never inferred from the rule rows: losing the last rule (a removed member or
    -- custom role) leaves the pipeline closed to all but owners and admins
    select p.organization_id, p.id as pipeline_id
      from public.pipelines p join mine mi on mi.organization_id = p.organization_id
     where p.access_restricted
  ), granted as (
    select a.organization_id, a.pipeline_id, max(case a.level when 'edit' then 2 else 1 end) as g
      from public.pipeline_access a join mine mi on mi.organization_id = a.organization_id
     where a.user_id = auth.uid() or a.role = mi.role or (mi.custom_role_id is not null and a.custom_role_id = mi.custom_role_id)
     group by a.organization_id, a.pipeline_id
  )
  select r.organization_id, r.pipeline_id, case when coalesce(g.g, 0) = 0 then 'none' else 'view' end
    from restricted r
    left join granted g on g.organization_id = r.organization_id and g.pipeline_id = r.pipeline_id
   where coalesce(g.g, 0) < 2;
end;
$$;
revoke all on function app.my_pipeline_limits() from public, anon;
grant execute on function app.my_pipeline_limits() to authenticated, service_role;

-- The cheap first question (an initplan, lazily once per (sub)query): is the caller named by any pipeline limit at all?
-- Everyone else, owners and admins included, stops there.
create or replace function app.my_pipeline_limited() returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (select 1 from public.memberships m
                  where m.user_id = auth.uid() and m.status = 'active' and m.role not in ('owner', 'admin')
                    and exists (select 1 from public.pipelines p where p.organization_id = m.organization_id and p.access_restricted));
end;
$$;
revoke all on function app.my_pipeline_limited() from public, anon;
grant execute on function app.my_pipeline_limited() to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deals' and policyname = 'deals_pipeline_select') then
    create policy deals_pipeline_select on public.deals as restrictive for select to authenticated
      using (not (select app.my_pipeline_limited())
             or (organization_id, pipeline_id) not in (select l.organization_id, l.pipeline_id from app.my_pipeline_limits() l where l.level = 'none'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deals' and policyname = 'deals_pipeline_insert') then
    create policy deals_pipeline_insert on public.deals as restrictive for insert to authenticated
      with check (not (select app.my_pipeline_limited())
                  or (organization_id, pipeline_id) not in (select l.organization_id, l.pipeline_id from app.my_pipeline_limits() l));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deals' and policyname = 'deals_pipeline_update') then
    create policy deals_pipeline_update on public.deals as restrictive for update to authenticated
      using (not (select app.my_pipeline_limited())
             or (organization_id, pipeline_id) not in (select l.organization_id, l.pipeline_id from app.my_pipeline_limits() l))
      with check (not (select app.my_pipeline_limited())
                  or (organization_id, pipeline_id) not in (select l.organization_id, l.pipeline_id from app.my_pipeline_limits() l));
  end if;
end;
$$;

-- A pipeline's rule hides it from a named user (= app.my_pipeline_limits' 'none' for p_user; keep in step): for a notice
-- or a share made by someone else (review LOW-1)
create or replace function app.user_pipeline_hidden(p_org uuid, p_user uuid, p_pipeline uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
begin
  if p_pipeline is null then
    return false;
  end if;
  select * into v_member from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role not in ('owner', 'admin');
  if not found then
    return false;
  end if;
  if not exists (select 1 from public.pipelines p where p.organization_id = p_org and p.id = p_pipeline and p.access_restricted) then
    return false;
  end if;
  return not exists (select 1 from public.pipeline_access a
                      where a.organization_id = p_org and a.pipeline_id = p_pipeline
                        and (a.user_id = p_user or a.role = v_member.role
                             or (v_member.custom_role_id is not null and a.custom_role_id = v_member.custom_role_id)));
end;
$$;
revoke all on function app.user_pipeline_hidden(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function app.user_pipeline_hidden(uuid, uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- One helper for definer paths and child-table policies (review, M1): the caller's custom-role scope for the object and
-- action, and, for a deal, its pipeline's rule. True for everyone a limit cannot reach (the cheap first questions).
-- ----------------------------------------------------------------------------
create or replace function app.my_record_scope_ok(p_org uuid, p_object text, p_action text, p_owner uuid, p_team uuid,
                                                  p_creator uuid, p_pipeline uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.my_role_limited() and not app.my_pipeline_limited() then
    return true;
  end if;
  if not app.role_scope_covers(p_org, p_object, p_action, p_owner, p_team, p_creator) then
    return false;
  end if;
  return p_pipeline is null
      or not exists (select 1 from app.my_pipeline_limits() l
                      where l.organization_id = p_org and l.pipeline_id = p_pipeline
                        and (p_action <> 'view' or l.level = 'none'));
end;
$$;
revoke all on function app.my_record_scope_ok(uuid, text, text, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.my_record_scope_ok(uuid, text, text, uuid, uuid, uuid, uuid) to authenticated, service_role;

create or replace function app.my_record_edit_ok(p_org uuid, p_object text, p_owner uuid, p_team uuid, p_creator uuid, p_pipeline uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$ select app.my_record_scope_ok(p_org, p_object, 'edit', p_owner, p_team, p_creator, p_pipeline) $$;
revoke all on function app.my_record_edit_ok(uuid, text, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.my_record_edit_ok(uuid, text, uuid, uuid, uuid, uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
