-- =============================================================================
-- PRJ-07: a status update of a project for the customer, by a secret link (owner (906) ב; CLAUDE.md hard rule 5's approved
-- pattern for public secret-link pages)
-- =============================================================================
-- No new plan key: the existing `projects` key (lead's choice). No sign-in, no cookies, no visitor id.
--
-- * projects.customer_status_note (1..1000 characters, line breaks allowed, no other control character): a short update
--   staff write FOR THE CUSTOMER (no C1 control, bidi, zero-width or BOM character either); update column grant, so it is written under the projects rules (app.can_edit_record and
--   the key). projects.customer_status_note_at (server only) is stamped by BEFORE trigger projects_status_note_stamp when
--   the note changes (cleared with it). Audited with the row. The project's own description stays internal and is never
--   shown on the page.
-- * app.project_status_links: one link per project (no API access, no grants). Only the SHA-256 of the token is kept; the
--   link is shown once when it is made; a new link replaces the old one; turning it off clears the hash. The row cascades
--   with its project.
-- * Staff: public.project_status_link_create / _revoke / _status (security definer) for whoever may edit the project
--   (app.can_edit_record on its owner and team, and its deal's custom-role and pipeline rules, app.project_deal_scope_ok
--   'edit'), else 42501 (an outsider learns nothing). Create needs a writable business and the key; revoke and status need
--   neither (turning off only lessens access). Audited as action 'project_status_link' on the project,
--   {"link": "created" | "revoked"}: never the token or its hash.
-- * The one rule for a link (app.project_status_link_usable): not found (P0002) for an unknown or revoked token, a business
--   whose public pages are closed (app.org_public_pages_open) or without the key, and a project that is gone (the row goes
--   with it). A project has no recycle bin.
-- * public.project_status_public(token, ip_hash): service_role only. 120 views per link and, with the server's keyed IP hash
--   (FXS-11, scope "project"), 60 per sender in 10 minutes (app.project_status_link_view_counts, 1,024 reused buckets per
--   link, no hash kept), counted right after the token is looked up under the link row's lock and judged usable, before any
--   of the page's data is read. It answers only: the business's display name, logo, colour and built-with line; the
--   project's name; the current stage's name and whether it is a done stage; the progress (done and counted tasks, the
--   app.project_progress_counts rule); the staff note and the day it was written; the start day, the due day and the day it
--   was completed, in the business's zone. Never an id, a person, a cost, a price, a task's title or the description.
-- * A contact's privacy erasure (its `erase` audit entry, trigger audit_log_project_status_links_erase, as the payment
--   links' and privacy requests' hooks) turns off the status links of every project that named the contact: now, or in its
--   history (the projects' audit entries, read before the erasure reaches them; the purge's set-null left one). Lead's choice.
-- The note's check is added not valid here and validated in 021876.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The note for the customer
-- ----------------------------------------------------------------------------
alter table public.projects add column if not exists customer_status_note text;
alter table public.projects add column if not exists customer_status_note_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_customer_status_note_shape' and conrelid = 'public.projects'::regclass) then
    alter table public.projects add constraint projects_customer_status_note_shape check (
      customer_status_note is null
      or (char_length(customer_status_note) between 1 and 1000
          and btrim(customer_status_note) <> ''
          and translate(customer_status_note, E'\n\r', '') !~ '[[:cntrl:]]'
          -- C1 controls, bidi and invisible characters (app.document_invisible_class's list) and the BOM, by chr()
          and customer_status_note !~ ('[' || chr(128) || '-' || chr(159) || chr(8203) || '-' || chr(8207) || chr(8234) || '-' || chr(8238)
                                       || chr(8294) || '-' || chr(8297) || chr(8232) || chr(8233) || chr(65279) || ']'))) not valid;
  end if;
end;
$$;

grant update (customer_status_note) on public.projects to authenticated;

comment on column public.projects.customer_status_note is 'PRJ-07: a status update written for the customer (shown on the project''s secret link)';
comment on column public.projects.customer_status_note_at is 'PRJ-07: when the customer note was last written (server only)';

create or replace function app.projects_status_note_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.customer_status_note is distinct from old.customer_status_note then
    new.customer_status_note_at := case when new.customer_status_note is null then null else now() end;
  else
    new.customer_status_note_at := old.customer_status_note_at;
  end if;
  return new;
end;
$$;
revoke all on function app.projects_status_note_stamp() from public, anon;
grant execute on function app.projects_status_note_stamp() to authenticated;
create or replace trigger projects_status_note_stamp before update on public.projects
  for each row execute function app.projects_status_note_stamp();

-- ----------------------------------------------------------------------------
-- Tables (schema app: no API access, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.project_status_links (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null,
  project_id         uuid not null,
  -- hex SHA-256 of the token; null = turned off
  token_hash         text unique,
  created_by         uuid,
  created_at         timestamptz,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  constraint project_status_links_once unique (organization_id, project_id),
  constraint project_status_links_project_fk foreign key (organization_id, project_id)
    references public.projects (organization_id, id) on delete cascade
);
alter table app.project_status_links enable row level security;
revoke all on app.project_status_links from public, anon, authenticated, service_role;

create table if not exists app.project_status_link_view_counts (
  link_id       uuid not null references app.project_status_links (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (link_id, bucket)
);
alter table app.project_status_link_view_counts enable row level security;
revoke all on app.project_status_link_view_counts from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Rules
-- ----------------------------------------------------------------------------
create or replace function app.project_status_sender(p_link uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_link is null then null
              else encode(sha256(convert_to('project:' || p_link::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.project_status_sender(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.project_status_link_usable(p_link app.project_status_links) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_link.id is not null
     and p_link.token_hash is not null
     and coalesce(app.org_public_pages_open(p_link.organization_id), false)
     and coalesce(app.org_has_feature(p_link.organization_id, 'projects'), false)
     and exists (select 1 from public.projects p where p.organization_id = p_link.organization_id and p.id = p_link.project_id)
$$;
revoke all on function app.project_status_link_usable(app.project_status_links) from public, anon, authenticated, service_role;

-- Who may manage a project's link: whoever may edit the project (its rules, its deal's narrowing); anything else 42501
create or replace function app.project_status_link_check(p_org uuid, p_project uuid) returns void
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_project record;
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select p.owner_id, p.team_id, p.deal_id into v_project
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not coalesce(app.can_edit_record(p_org, v_project.owner_id, v_project.team_id), false)
     or not coalesce(app.project_deal_scope_ok(p_org, v_project.deal_id, 'edit'), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app.project_status_link_check(uuid, uuid) from public, anon, authenticated, service_role;

-- The link behind a token, judged usable and counted (120 per link, 60 per sender in 10 minutes); P0002 otherwise. Answers
-- the row, or a row with a null id when the visitor is over a limit.
create or replace function app.project_status_take(p_token text, p_ip_hash text) returns app.project_status_links
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.project_status_links;
  v_none app.project_status_links;
  v_count integer;
  v_bucket integer;
  v_views integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'project status not found' using errcode = 'P0002';
  end if;
  select * into v_link from app.project_status_links l
   where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
   for update;
  if not found or not app.project_status_link_usable(v_link) then
    raise exception 'project status not found' using errcode = 'P0002';
  end if;
  update app.project_status_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.id = v_link.id and l.token_hash = v_link.token_hash
  returning l.window_count into v_count;
  if v_count is null then
    raise exception 'project status not found' using errcode = 'P0002';
  end if;
  if v_count > 120 then
    return v_none;
  end if;
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.project_status_sender(v_link.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.project_status_link_view_counts as vc (link_id, bucket, window_start, views)
    values (v_link.id, v_bucket, now(), 1)
    on conflict (link_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return v_none;
    end if;
  end if;
  return v_link;
end;
$$;
revoke all on function app.project_status_take(text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Staff
-- ----------------------------------------------------------------------------
create or replace function public.project_status_link_create(p_org uuid, p_project uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  perform app.project_status_link_check(p_org, p_project);
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  -- 48 random bytes from three UUIDs, base64url: 64 characters
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');
  insert into app.project_status_links as l (organization_id, project_id, token_hash, created_by, created_at, window_started_at, window_count)
  values (p_org, p_project, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid(), now(), null, 0)
  on conflict (organization_id, project_id) do update
    set token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = excluded.created_at,
        window_started_at = null, window_count = 0;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'project_status_link', 'projects', p_project, jsonb_build_object('link', 'created'));
  return v_token;
end;
$$;
revoke all on function public.project_status_link_create(uuid, uuid) from public, anon;
grant execute on function public.project_status_link_create(uuid, uuid) to authenticated;

create or replace function public.project_status_link_revoke(p_org uuid, p_project uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link uuid;
begin
  perform app.project_status_link_check(p_org, p_project);
  update app.project_status_links l
     set token_hash = null, created_at = null, window_started_at = null, window_count = 0
   where l.organization_id = p_org and l.project_id = p_project and l.token_hash is not null
  returning l.id into v_link;
  if v_link is null then
    return false;
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'project_status_link', 'projects', p_project, jsonb_build_object('link', 'revoked'));
  return true;
end;
$$;
revoke all on function public.project_status_link_revoke(uuid, uuid) from public, anon;
grant execute on function public.project_status_link_revoke(uuid, uuid) to authenticated;

create or replace function public.project_status_link_status(p_org uuid, p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_link app.project_status_links;
begin
  perform app.project_status_link_check(p_org, p_project);
  select * into v_link from app.project_status_links l
   where l.organization_id = p_org and l.project_id = p_project and l.token_hash is not null;
  return jsonb_build_object('active', v_link.id is not null and app.project_status_link_usable(v_link),
                            'exists', v_link.id is not null,
                            'created_at', v_link.created_at,
                            'pages_open', coalesce(app.org_public_pages_open(p_org), false),
                            'feature', coalesce(app.org_has_feature(p_org, 'projects'), false));
end;
$$;
revoke all on function public.project_status_link_status(uuid, uuid) from public, anon;
grant execute on function public.project_status_link_status(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The customer's page
-- ----------------------------------------------------------------------------
create or replace function public.project_status_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.project_status_links;
  v_org public.organizations;
  v_design public.quote_designs;
  v_project public.projects;
  v_stage public.project_stages;
  v_zone text;
  v_total integer;
  v_done integer;
  v_built_with boolean;
begin
  v_link := app.project_status_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;

  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  select * into v_project from public.projects p where p.organization_id = v_link.organization_id and p.id = v_link.project_id;
  select * into v_stage from public.project_stages s where s.organization_id = v_link.organization_id and s.id = v_project.stage_id;
  v_zone := coalesce(v_org.timezone, 'Asia/Jerusalem');
  select count(t.id) filter (where t.status <> 'cancelled')::integer, count(t.id) filter (where t.status = 'done')::integer
    into v_total, v_done
    from public.tasks t
   where t.organization_id = v_link.organization_id and t.project_id = v_link.project_id and t.deleted_at is null;

  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'business', jsonb_build_object('name', v_org.name),
    'brand', jsonb_build_object('logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color)),
    'project', jsonb_build_object(
      'name', v_project.name,
      'stage', v_stage.name,
      'stage_done', coalesce(v_stage.kind = 'done', false),
      'tasks_total', coalesce(v_total, 0),
      'tasks_done', coalesce(v_done, 0),
      'start_date', to_char(v_project.start_date, 'YYYY-MM-DD'),
      'due_date', to_char(v_project.due_date, 'YYYY-MM-DD'),
      'completed_on', to_char((v_project.completed_at at time zone v_zone)::date, 'YYYY-MM-DD'),
      'note', v_project.customer_status_note,
      'note_on', to_char((v_project.customer_status_note_at at time zone v_zone)::date, 'YYYY-MM-DD')),
    'built_with', v_built_with);
end;
$$;
revoke all on function public.project_status_public(text, text) from public, anon, authenticated;
grant execute on function public.project_status_public(text, text) to service_role;

-- ----------------------------------------------------------------------------
-- A contact's privacy erasure turns off the links of its projects
-- ----------------------------------------------------------------------------
create or replace function app.project_status_links_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id text := new.entity_id::text;
  v_project uuid;
begin
  for v_project in
    update app.project_status_links l
       set token_hash = null, created_at = null, window_started_at = null, window_count = 0
     where l.organization_id = new.organization_id and l.token_hash is not null
       and l.project_id in (
         select p.id from public.projects p
          where p.organization_id = new.organization_id
            and (p.contact_id = new.entity_id
                 or p.id in (select a.entity_id from public.audit_log a
                              where a.organization_id = new.organization_id and a.entity_type = 'projects'
                                and (a.changes ->> 'contact_id' = v_id
                                     or a.changes -> 'contact_id' ->> 'old' = v_id
                                     or a.changes -> 'contact_id' ->> 'new' = v_id))))
    returning l.project_id
  loop
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (new.organization_id, null, 'project_status_link', 'projects', v_project, jsonb_build_object('link', 'revoked', 'erase', true));
  end loop;
  return null;
end;
$$;
revoke all on function app.project_status_links_erase() from public, anon, authenticated, service_role;
create or replace trigger audit_log_project_status_links_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type = 'contacts' and new.entity_id is not null)
  execute function app.project_status_links_erase();

notify pgrst, 'reload schema';
