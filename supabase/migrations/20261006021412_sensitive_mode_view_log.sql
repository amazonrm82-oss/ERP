-- =============================================================================
-- PRV-05: "sensitive information" mode for a business, and a log of who viewed which record
-- =============================================================================
-- Spec (SPEC-ADDITIONS 3, PRV-05, wave 4; SPEC 14.3): a business that keeps medical or financial information turns on a
-- mode with strict defaults: two-step verification is mandatory for everyone, and every view of a record is logged.
-- Privacy, so every plan, no plan key (CLAUDE.md, "Plans and capabilities").
--
-- * The switch lives on PRK-06's one row per business, public.org_privacy_settings: `sensitive_mode` (default off),
--   `sensitive_mode_at`, `sensitive_mode_by`. Server only: no client grant on these columns; members read them with the
--   row (everyone in the business may know that their views are logged). It is changed ONLY through
--   public.sensitive_mode_set(org, on) (definer): an active owner or admin (app.is_admin, so never a support session).
--   Turning it on needs the caller's own session to have passed two-step verification (the rule of app.guard_require_mfa,
--   hint mfa:self_first, so an admin never locks themselves out) and sets organizations.require_mfa in the same call; it is
--   allowed in a read-only business too (protection is the safe side), not in a deleted or closed one. Turning it off
--   needs a writable business and leaves require_mfa on (the owner turns that off separately). Audited by
--   org_privacy_settings' own audit trigger (app.audit_row).
-- * The mode cannot be on without the requirement: trigger organizations_sensitive_mfa (definer, before update of
--   require_mfa) refuses turning require_mfa off while the mode is on, for every writer (hint sensitive_mode:mfa).
-- * public.record_views: one row per person, record, kind of view and UTC hour (ids, times and a count only; never content,
--   never an address or a device). entity_type is lead|contact|company|deal; kind is card (the record's page, or the
--   lead side panel) | file (a file of the record opened through /o/[org]/files/[file]) | over_cap (see below). `support`
--   marks a view made in a platform support session (FXS-08). No foreign key to the user (the trail survives the user's
--   deletion, as audit_log.actor_id) or to the record (the trail survives the record's purge and erasure). Owners and
--   admins read it (app.is_admin); no client writes.
-- * Writing: public.record_view_log(org, type, id, kind) (INVOKER, the user's session) answers false at once while the
--   business is not in the mode (it reads org_privacy_settings under RLS); then checks that the caller reads the record
--   by its own select policy (a plain select under RLS; for a lead also the narrow SPD-01 read public.unowned_lead, since
--   the take-only page and the side panel show such a lead), and only then hands over to app.record_view_write (definer,
--   granted to authenticated for this wrapper only; app is not in the API). The helper checks again that the caller has a
--   role in the business (app.role_in: a member, or staff in a support session) and that the mode is on, then upserts the
--   hour's row. Accepted (as app.statement_link_issue): a direct SQL call of the helper skips only the readability check,
--   and nothing can make one from the API.
-- * Rate cap: at most app.record_view_hour_cap() (setting app.record_view_hour_cap, default 500) distinct rows per person
--   and hour. Past it, views of further records are not itemised but counted in the hour's single over_cap row
--   (entity_type and entity_id null), so the log still shows that the person viewed more than that; repeated views of a
--   record already logged in the hour keep counting on its row.
-- * Retention: 24 months after the hour (app.record_view_retention_months()). The delete lives in the hand-pasted
--   _record_views_purge.sql; pg_cron crm-record-views-purge calls app.purge_old_record_views(), a no-op until it exists.
-- * Erasure: a view row holds the record's id and the viewer's id only, exactly like the audit entries that
--   app.audit_erase_core keeps (it empties their contents, never their ids). After the record is purged and erased the id
--   points at nothing and no personal detail remains, while the business keeps the accountability the log exists for
--   (who looked at a sensitive record). So the rows are kept until their 24 months end; app.audit_erase_core is unchanged.
-- Every statement is safe to run twice. No drops, no row removal.

-- ----------------------------------------------------------------------------
-- The switch
-- ----------------------------------------------------------------------------
alter table public.org_privacy_settings add column if not exists sensitive_mode boolean not null default false;
alter table public.org_privacy_settings add column if not exists sensitive_mode_at timestamptz;
alter table public.org_privacy_settings add column if not exists sensitive_mode_by uuid;

comment on column public.org_privacy_settings.sensitive_mode is
  'PRV-05: sensitive information mode (two-step verification required, record views logged); server only, through public.sensitive_mode_set';

-- is the business in the mode (definer, for the server's own checks; no grants)
create or replace function app.org_sensitive_mode(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.sensitive_mode from public.org_privacy_settings s where s.organization_id = p_org), false)
$$;
revoke all on function app.org_sensitive_mode(uuid) from public, anon, authenticated, service_role;

create or replace function public.sensitive_mode_set(p_org uuid, p_on boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org public.organizations;
begin
  if auth.uid() is null or p_org is null or p_on is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  select * into v_org from public.organizations o where o.id = p_org for update;
  if v_org.id is null or v_org.deleted_at is not null or app.org_status_closed(v_org.status) then
    raise exception 'the business is closed' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_on then
    -- the rule of app.guard_require_mfa: an admin whose own session has not passed two-step verification would lock
    -- themselves out
    if app.session_aal() <> 'aal2' then
      raise exception 'turn on two-step verification for yourself first' using errcode = 'P0001', hint = 'mfa:self_first';
    end if;
    if not v_org.require_mfa then
      update public.organizations set require_mfa = true where id = p_org;
    end if;
  elsif not app.org_writable(p_org) then
    raise exception 'the business is read only' using errcode = 'P0001', hint = 'org:read_only';
  end if;

  insert into public.org_privacy_settings (organization_id, sensitive_mode, sensitive_mode_at, sensitive_mode_by, updated_by)
  values (p_org, p_on, now(), auth.uid(), auth.uid())
  on conflict (organization_id) do update
     set sensitive_mode = excluded.sensitive_mode,
         sensitive_mode_at = case when public.org_privacy_settings.sensitive_mode is distinct from excluded.sensitive_mode
                                  then excluded.sensitive_mode_at else public.org_privacy_settings.sensitive_mode_at end,
         sensitive_mode_by = case when public.org_privacy_settings.sensitive_mode is distinct from excluded.sensitive_mode
                                  then excluded.sensitive_mode_by else public.org_privacy_settings.sensitive_mode_by end,
         updated_by = excluded.updated_by;
  return jsonb_build_object('sensitive_mode', p_on, 'require_mfa', (select o.require_mfa from public.organizations o where o.id = p_org));
end;
$$;
revoke all on function public.sensitive_mode_set(uuid, boolean) from public, anon;
grant execute on function public.sensitive_mode_set(uuid, boolean) to authenticated;

-- the requirement cannot be turned off while the mode is on (every writer)
create or replace function app.organizations_sensitive_mfa() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.require_mfa and not new.require_mfa and app.org_sensitive_mode(new.id) then
    raise exception 'two-step verification is required while the business is in sensitive information mode'
      using errcode = 'P0001', hint = 'sensitive_mode:mfa';
  end if;
  return new;
end;
$$;
revoke all on function app.organizations_sensitive_mfa() from public, anon, authenticated, service_role;

create or replace trigger organizations_sensitive_mfa before update of require_mfa on public.organizations
  for each row execute function app.organizations_sensitive_mfa();

-- ----------------------------------------------------------------------------
-- The view log
-- ----------------------------------------------------------------------------
create table if not exists public.record_views (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- no foreign key: the trail must survive the deletion of the user (as audit_log.actor_id)
  user_id         uuid not null,
  -- no foreign key: the trail must survive the record's purge (ids only, see the header)
  entity_type     text,
  entity_id       uuid,
  kind            text not null,
  -- the UTC hour the row counts
  hour            timestamptz not null,
  first_at        timestamptz not null default now(),
  last_at         timestamptz not null default now(),
  views           integer not null default 1,
  support         boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint record_views_kind check (kind in ('card', 'file', 'over_cap')),
  constraint record_views_entity_type check (entity_type is null or entity_type in ('lead', 'contact', 'company', 'deal')),
  constraint record_views_shape check (
    (kind = 'over_cap' and entity_type is null and entity_id is null)
    or (kind <> 'over_cap' and entity_type is not null and entity_id is not null)),
  constraint record_views_views check (views >= 1)
);

create unique index if not exists record_views_one_hour on public.record_views
  (organization_id, user_id, hour, kind, entity_type, entity_id) nulls not distinct;
create index if not exists record_views_org_time_idx on public.record_views (organization_id, hour desc);
create index if not exists record_views_record_idx on public.record_views (organization_id, entity_type, entity_id);

comment on table public.record_views is
  'PRV-05: who viewed which record, one row per person, record, kind and UTC hour (ids and counts only); owners and admins read';

alter table public.record_views enable row level security;
revoke all on public.record_views from anon, authenticated;
grant select on public.record_views to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'record_views' and policyname = 'record_views_select') then
    create policy record_views_select on public.record_views for select to authenticated
      using (app.is_admin(organization_id));
  end if;
end;
$$;

-- distinct rows one person may add in one hour (tests lower it in their own transaction)
create or replace function app.record_view_hour_cap() returns integer
language sql stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('app.record_view_hour_cap', true), '')::integer, 500)
$$;
revoke all on function app.record_view_hour_cap() from public, anon, authenticated, service_role;

create or replace function app.record_view_retention_months() returns integer
language sql immutable
set search_path = ''
as $$
  select 24
$$;
revoke all on function app.record_view_retention_months() from public, anon, authenticated, service_role;

-- The write (definer): the caller has a role in the business (a member, or staff in a support session), the mode is on;
-- the readability of the record is the invoker wrapper's check (see the header). Answers whether a view was counted.
create or replace function app.record_view_write(p_org uuid, p_type text, p_id uuid, p_kind text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_hour timestamptz := date_trunc('hour', now(), 'UTC');
  v_support boolean;
begin
  if v_user is null or p_org is null or p_id is null
     or p_type not in ('lead', 'contact', 'company', 'deal') or p_kind not in ('card', 'file') then
    return false;
  end if;
  if app.role_in(p_org) is null or not app.org_sensitive_mode(p_org) then
    return false;
  end if;
  v_support := app.membership_role(p_org) is null and coalesce(app.support_session(p_org), false);

  -- a record already counted this hour: one more view on its row
  update public.record_views v
     set views = v.views + 1, last_at = now()
   where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind = p_kind
     and v.entity_type = p_type and v.entity_id = p_id;
  if found then
    return true;
  end if;

  if (select count(*) from public.record_views v
       where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind <> 'over_cap')
     >= app.record_view_hour_cap() then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
    values (p_org, v_user, null, null, 'over_cap', v_hour, v_support)
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + 1, last_at = now();
    return true;
  end if;

  insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
  values (p_org, v_user, p_type, p_id, p_kind, v_hour, v_support)
  on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
    do update set views = v.views + 1, last_at = now();
  return true;
end;
$$;
revoke all on function app.record_view_write(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function app.record_view_write(uuid, text, uuid, text) to authenticated;

-- The record page's call, with the user's session
create or replace function public.record_view_log(p_org uuid, p_type text, p_id uuid, p_kind text default 'card') returns boolean
language plpgsql volatile
set search_path = ''
as $$
declare
  v_reads boolean;
begin
  if p_type is null or p_type not in ('lead', 'contact', 'company', 'deal') or p_kind is null or p_kind not in ('card', 'file') then
    raise exception 'unknown record type or kind of view' using errcode = '22023';
  end if;
  if p_org is null or p_id is null then
    return false;
  end if;
  -- nothing to do outside the mode (members read the row; anyone else reads nothing and is refused below anyway)
  if not exists (select 1 from public.org_privacy_settings s where s.organization_id = p_org and s.sensitive_mode) then
    return false;
  end if;
  -- the record as the caller reads it, by its own select policy
  v_reads := case p_type
    when 'lead' then exists (select 1 from public.leads r where r.organization_id = p_org and r.id = p_id)
                     or public.unowned_lead(p_org, p_id) is not null
    when 'contact' then exists (select 1 from public.contacts r where r.organization_id = p_org and r.id = p_id)
    when 'company' then exists (select 1 from public.companies r where r.organization_id = p_org and r.id = p_id)
    when 'deal' then exists (select 1 from public.deals r where r.organization_id = p_org and r.id = p_id)
  end;
  if not v_reads then
    return false;
  end if;
  return app.record_view_write(p_org, p_type, p_id, p_kind);
end;
$$;
revoke all on function public.record_view_log(uuid, text, uuid, text) from public, anon;
grant execute on function public.record_view_log(uuid, text, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Retention: 24 months. The delete is app.record_views_purge_rows(limit) in _record_views_purge.sql (pasted by hand);
-- until it exists this wrapper does nothing, so the nightly job is harmless.
-- ----------------------------------------------------------------------------
create or replace function app.purge_old_record_views() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if to_regprocedure('app.record_views_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.record_views_purge_rows($1)' into v_count using 10000;
  return coalesce(v_count, 0);
end;
$$;
revoke all on function app.purge_old_record_views() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-record-views-purge', '53 2 * * *', 'select app.purge_old_record_views();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
