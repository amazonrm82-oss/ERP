-- TEST ONLY. A minimal stand-in for what every Supabase project already has:
-- the three API roles, the auth schema with auth.users and auth.uid(), the
-- extensions schema, and Supabase's default privileges (which hand ALL on new
-- public objects to anon/authenticated/service_role -- our migrations must
-- take those back, and the tests prove that they do).
-- Never run this file against a real Supabase project.

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;

create schema auth;
create schema extensions;

create table auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  last_sign_in_at    timestamptz,
  created_at         timestamptz not null default now(),
  -- Supabase Auth's reauthentication code (ADM-03 reads it): hex SHA-224 of email || code, and when it was sent
  reauthentication_token    varchar(255) default '',
  reauthentication_sent_at  timestamptz,
  -- an email change Supabase Auth has not finished (ADM-03 refuses to confirm while one is open)
  email_change              varchar(255),
  email_change_sent_at      timestamptz,
  -- when Supabase Auth confirmed the address (CHN-03 reads it: an invitation to an email is answered only from a confirmed
  -- one); the shim's users are confirmed unless a test clears it
  email_confirmed_at        timestamptz default now()
);

-- the parts of Supabase Auth's own tables that the app reads
create table auth.sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  created_at   timestamptz default now(),
  updated_at   timestamptz default now(),
  refreshed_at timestamp,
  aal          text,
  -- when Supabase Auth ends the session (time-boxed sessions); null = no end (IMP-04 reads it)
  not_after    timestamptz,
  user_agent   text,
  ip           inet
);

-- as in Supabase Auth: a session's refresh tokens go with it (USR-13 signs out one device by removing its session)
create table auth.refresh_tokens (
  id         bigserial primary key,
  token      varchar(255),
  user_id    varchar(255),
  revoked    boolean,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  parent     varchar(255),
  session_id uuid references auth.sessions (id) on delete cascade
);

create table auth.mfa_factors (
  id      uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  status  text not null default 'unverified'
);

create table auth.audit_log_entries (
  id         uuid primary key default gen_random_uuid(),
  payload    json,
  created_at timestamptz default now(),
  ip_address varchar(64) not null default ''
);

create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(
    coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), '')::uuid
$$;

-- Storage: the bucket list and the objects table (RLS on, as in Supabase)
create schema storage;
create table storage.buckets (
  id              text primary key,
  name            text not null,
  public          boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets (id),
  name       text,
  owner      uuid,
  created_at timestamptz default now(),
  metadata   jsonb,  -- set by the Storage API after an upload: size, mimetype, ...
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;

grant usage on schema public, auth, extensions to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
