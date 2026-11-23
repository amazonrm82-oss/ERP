-- =============================================================================
-- DOC-06: Morning (Green Invoice), the first real invoice provider (owner, 23 November 2026)
-- =============================================================================
-- Morning is a per-business provider: every business connects its own Morning API key (id + secret). The key is never a
-- global env value; it is stored encrypted (INT-02, src/features/integrations/crypto.ts, PROVIDER_SECRETS_KEY) and the
-- database keeps the envelope only.
--
-- * app.invoice_provider_secrets: one row per business (no grants, RLS on, cascades with the business). `envelope` is the
--   INT-02 envelope of the key, made on our server only after Morning accepted the key and answered its business
--   (src/features/invoicing/morning-actions.ts); its additional data binds it to the business, the Morning environment
--   (sandbox) and `account_ref`, so it never decrypts on another business, in another environment or under another account
--   ref. `account_ref` = SHA-256 of the environment and the Morning business id (morningAccountRef,
--   src/features/invoicing/providers/morning-api.ts). `environment` is 'sandbox' only (production is refused here too).
-- * Binding (DOC-11, review L1, the CAP-11 pattern): `verified_at` (server only) is stamped when the worker's call with this
--   connection succeeded (an issue request recorded issued, or a pull page recorded): the adapter refuses every call unless
--   Morning's /businesses/me matches the stored account ref. Only a VERIFIED live key of a business that is not suspended,
--   cancelled, deleted or waiting for deletion blocks another business from the same account (hint invoice:account_taken).
--   When a business verifies, any other business's unverified live key on the same account is emptied (its next call ends
--   auth:no_key and DOC-16 tells its owners); a second business verifying the same account while one is verified empties
--   its own key instead. All under one advisory lock per account.
-- * public.invoice_provider_secret_set(org, provider, ciphertext, key_version, account_ref, environment): owners and admins
--   of a writable business with the `documents` key and on the sandbox list (below); only for 'morning'; stores the
--   envelope and connects the business in one transaction. A replaced key with ANOTHER account ref (review L2) is refused
--   while the business has an open issue request of Morning (pending, stale, or unrecorded and not yet checked) or an open
--   documents pull or history import (hint invoice:account_busy), because a late lookup of such a request would ask the new account; otherwise the kept DOC-13
--   customer and product ids of Morning are set aside (their provider renamed to a one-off marker, so no claim answers them
--   and the next issue makes the customer and products again in the new account; an update, nothing is removed).
-- * public.invoice_provider_connect_try(org) (review M3): the connect action calls it BEFORE asking Morning: owners and
--   admins only, 5 tries per person and 5 per business in a fixed 10-minute window (app.invoice_provider_connect_tries, no
--   grants; one row per kind and id, so the table never grows past people + businesses); over = hint invoice:connect_rate.
-- * Owner (479) ב: an off switch, app.settings `invoice_provider_morning`, which must be 'on' (set by the owner, never by a
--   migration), exactly like the fake's `invoice_provider_fake`: app.invoice_provider_usable('morning') holds only then, so
--   begin, the two worker claims, the pulls' queue and the connection test refuse Morning while it is off (nothing is
--   issued). public.invoice_issue_record does NOT judge the switch, on purpose: a document the provider already issued is
--   always recorded. The fake's switch never
--   gates Morning. public.invoice_provider_offered(provider) answers the screens whether it is on (a yes or no only).
-- * Owner (481) ב, a new approved service-key use (INT-01's pattern): public.invoice_provider_test_claim(org, user) and
--   public.invoice_provider_test_finish(org, lease, result), service_role only, for "בדיקת חיבור": the claim answers only
--   that business's envelope with a 60-second lease (5 tests per business in 10 minutes, app.invoice_provider_tests), the
--   finish writes only `verified_at` (the binding rule) and `last_error_code`.
-- * The worker's claims are redefined in the next file (invoice_issue_payments), with the payments a receipt names.
-- Every statement is safe to run twice. No drops, no row removal, no escaped code points.

create table if not exists app.invoice_provider_secrets (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  provider        text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  environment     text not null default 'sandbox' check (environment in ('sandbox')),
  envelope        text check (envelope is null or app.secret_envelope_version(envelope) is not null),
  key_version     integer check (key_version between 1 and 9999),
  account_ref     text not null check (account_ref ~ '^[0-9a-f]{64}$'),
  verified_at     timestamptz,
  -- the last "test the connection" press's code (owner (481) ב), server only; null = the last test passed or none ran
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z][a-z0-9_]{0,39}$'),
  set_at          timestamptz not null default now(),
  set_by          uuid references auth.users (id) on delete set null,
  constraint invoice_provider_secrets_shape check ((envelope is null) = (key_version is null))
);
comment on table app.invoice_provider_secrets is
  'DOC-06: a business''s invoice provider key, INT-02 envelope only; a verified live account blocks other businesses.';
create index if not exists invoice_provider_secrets_account_idx on app.invoice_provider_secrets (provider, account_ref);
alter table app.invoice_provider_secrets enable row level security;
revoke all on app.invoice_provider_secrets from public, anon, authenticated, service_role;

create table if not exists app.invoice_provider_connect_tries (
  kind         text not null check (kind in ('person', 'org')),
  subject_id   uuid not null,
  window_start timestamptz not null,
  tries        integer not null check (tries >= 0),
  primary key (kind, subject_id)
);
alter table app.invoice_provider_connect_tries enable row level security;
revoke all on app.invoice_provider_connect_tries from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The closed list of providers: 021296's, plus 'morning' while the owner's switch app.settings `invoice_provider_morning`
-- is 'on' (owner (479) ב; set by the owner, never by a migration; exactly like the fake's `invoice_provider_fake`)
-- ----------------------------------------------------------------------------
create or replace function app.invoice_provider_usable(p_provider text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_provider = any (array['fake', 'morning']::text[]), false)
     and (p_provider <> 'fake'
          or coalesce((select s.value from app.settings s where s.key = 'invoice_provider_fake'), '') = 'on')
     and (p_provider <> 'morning'
          or coalesce((select s.value from app.settings s where s.key = 'invoice_provider_morning'), '') = 'on');
$$;
revoke all on function app.invoice_provider_usable(text) from public, anon, authenticated, service_role;

-- Whether a provider may be used now (the screens say "הפקה דרך Morning כבויה כרגע" when it may not): a yes or no about the
-- platform's switch only, nothing of any business
create or replace function public.invoice_provider_offered(p_provider text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.invoice_provider_usable(p_provider);
$$;
revoke all on function public.invoice_provider_offered(text) from public, anon;
grant execute on function public.invoice_provider_offered(text) to authenticated;

-- ----------------------------------------------------------------------------
-- The connect action's rate limit (review M3): before Morning is asked
-- ----------------------------------------------------------------------------
create or replace function public.invoice_provider_connect_try(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_id uuid;
  v_tries integer;
begin
  if p_org is null or auth.uid() is null or not app.is_admin(p_org) then
    raise exception 'only owners and admins connect an invoice provider' using errcode = '42501';
  end if;
  foreach v_kind in array array['person', 'org'] loop
    v_id := case v_kind when 'person' then auth.uid() else p_org end;
    insert into app.invoice_provider_connect_tries (kind, subject_id, window_start, tries)
    values (v_kind, v_id, now(), 1)
    on conflict (kind, subject_id) do update
      set window_start = case when app.invoice_provider_connect_tries.window_start < now() - interval '10 minutes'
                              then now() else app.invoice_provider_connect_tries.window_start end,
          tries = case when app.invoice_provider_connect_tries.window_start < now() - interval '10 minutes'
                       then 1 else app.invoice_provider_connect_tries.tries + 1 end
    returning tries into v_tries;
    if v_tries > 5 then
      raise exception 'too many connection tries' using errcode = 'P0001', hint = 'invoice:connect_rate';
    end if;
  end loop;
end;
$$;
revoke all on function public.invoice_provider_connect_try(uuid) from public, anon;
grant execute on function public.invoice_provider_connect_try(uuid) to authenticated;

-- A business whose key may block another: open (not suspended, cancelled, deleted or waiting for deletion)
create or replace function app.invoice_provider_holder_open(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o
                  where o.id = p_org and o.deleted_at is null and not app.org_status_closed(o.status))
     and not app.org_deletion_waiting(p_org);
$$;
revoke all on function app.invoice_provider_holder_open(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Storing the key and connecting (owners and admins)
-- ----------------------------------------------------------------------------
create or replace function public.invoice_provider_secret_set(p_org uuid, p_provider text, p_ciphertext text,
                                                              p_key_version integer, p_account_ref text,
                                                              p_environment text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.invoice_provider_secrets;
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'only owners and admins connect an invoice provider' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if p_provider is distinct from 'morning' or not app.invoice_provider_usable(p_provider)
     or p_environment is distinct from 'sandbox' then
    raise exception 'this provider is not offered' using errcode = 'P0001', hint = 'invoice:provider';
  end if;
  if p_key_version is null or app.secret_envelope_version(p_ciphertext) is distinct from p_key_version then
    raise exception 'not an encrypted value' using errcode = '22023', hint = 'integration:secret_format';
  end if;
  if p_account_ref is null or p_account_ref !~ '^[0-9a-f]{64}$' then
    raise exception 'not an account ref' using errcode = '22023';
  end if;
  -- one lock per provider account, so two businesses connecting the same account never both pass
  perform pg_advisory_xact_lock(hashtextextended('invoice_provider_account:' || p_provider || ':' || p_account_ref, 0));
  -- only a VERIFIED live key of an open business blocks (review L1)
  if exists (select 1 from app.invoice_provider_secrets s
              where s.provider = p_provider and s.account_ref = p_account_ref and s.envelope is not null
                and s.verified_at is not null and s.organization_id <> p_org
                and app.invoice_provider_holder_open(s.organization_id)) then
    raise exception 'this provider account is connected to another business' using errcode = 'P0001', hint = 'invoice:account_taken';
  end if;
  -- delta review: the settings row first, then the secrets row, the order of the disconnect path (its trigger)
  perform 1 from public.invoice_provider_settings x where x.organization_id = p_org for update;
  select * into v_old from app.invoice_provider_secrets s where s.organization_id = p_org for update;
  if v_old.organization_id is not null and v_old.account_ref <> p_account_ref then
    -- review L2: another account. A late lookup of an open request would ask the new account, so none may be open
    if exists (select 1 from app.invoice_issue_requests r
                where r.organization_id = p_org and r.provider = p_provider
                  and (r.status in ('pending', 'stale')
                       or (r.status = 'unrecorded' and r.error_code is distinct from 'checked')))
       -- delta review: an open pull or history import of the old account too
       or exists (select 1 from app.invoice_document_pulls d
                   where d.organization_id = p_org and d.provider = p_provider and d.status = 'open') then
      raise exception 'requests of this provider are still open' using errcode = 'P0001', hint = 'invoice:account_busy';
    end if;
    -- the kept DOC-13 ids belong to the old account: set aside (no claim answers them; the next issue makes them again)
    update app.invoice_provider_customers c set provider = 'replaced_' || substr(md5(random()::text || clock_timestamp()::text), 1, 24)
     where c.organization_id = p_org and c.provider = p_provider;
    update app.invoice_provider_products x set provider = 'replaced_' || substr(md5(random()::text || clock_timestamp()::text), 1, 24)
     where x.organization_id = p_org and x.provider = p_provider;
  end if;
  insert into app.invoice_provider_secrets (organization_id, provider, environment, envelope, key_version, account_ref, verified_at, set_at, set_by)
  values (p_org, p_provider, p_environment, p_ciphertext, p_key_version, p_account_ref, null, now(), auth.uid())
  on conflict (organization_id) do update
    set provider = excluded.provider, environment = excluded.environment, envelope = excluded.envelope,
        key_version = excluded.key_version, account_ref = excluded.account_ref,
        -- the same account keeps its proof; another account is proven again by the worker
        verified_at = case when app.invoice_provider_secrets.account_ref = excluded.account_ref
                                and app.invoice_provider_secrets.provider = excluded.provider
                           then app.invoice_provider_secrets.verified_at end,
        last_error_code = null, set_at = now(), set_by = auth.uid();
  -- the settings row says only that the business is connected (audited without the key); Morning accepted the key on our
  -- server right before this call, so the check is recorded as passed
  insert into public.invoice_provider_settings
    (organization_id, provider, status, connected_at, connected_by, last_check_at, last_check_ok)
  values (p_org, p_provider, 'connected', now(), auth.uid(), now(), true)
  on conflict (organization_id) do update
    set provider = excluded.provider, status = 'connected', connected_at = now(), connected_by = auth.uid(),
        last_check_at = now(), last_check_ok = true;
  return 'connected';
end;
$$;
revoke all on function public.invoice_provider_secret_set(uuid, text, text, integer, text, text) from public, anon;
grant execute on function public.invoice_provider_secret_set(uuid, text, text, integer, text, text) to authenticated;

-- A disconnect, or a switch to another provider (the fake's connect included), empties the stored key: a business that
-- connects again enters its key again. An update, never a removal.
create or replace function app.invoice_provider_secrets_clear() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.status <> 'connected' or new.provider is distinct from old.provider then
    update app.invoice_provider_secrets s set envelope = null, key_version = null, verified_at = null
     where s.organization_id = new.organization_id and s.envelope is not null
       and (new.status <> 'connected' or s.provider is distinct from new.provider);
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_provider_secrets_clear() from public, anon, authenticated, service_role;

create or replace trigger invoice_provider_settings_secret_clear after update of status, provider on public.invoice_provider_settings
  for each row execute function app.invoice_provider_secrets_clear();

-- ----------------------------------------------------------------------------
-- The binding proof (review L1): a successful worker call with the connection's key
-- ----------------------------------------------------------------------------
create or replace function app.invoice_provider_mark_verified(p_org uuid, p_provider text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.invoice_provider_secrets;
begin
  select * into v_row from app.invoice_provider_secrets s
   where s.organization_id = p_org and s.provider = p_provider and s.envelope is not null;
  if v_row.organization_id is null or v_row.verified_at is not null then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_provider_account:' || v_row.provider || ':' || v_row.account_ref, 0));
  if exists (select 1 from app.invoice_provider_secrets s
              where s.provider = v_row.provider and s.account_ref = v_row.account_ref and s.envelope is not null
                and s.verified_at is not null and s.organization_id <> p_org
                and app.invoice_provider_holder_open(s.organization_id)) then
    -- another open business holds this account verified: this key is the one that ends
    update app.invoice_provider_secrets s set envelope = null, key_version = null
     where s.organization_id = p_org and s.envelope is not null;
    return;
  end if;
  update app.invoice_provider_secrets s set verified_at = now()
   where s.organization_id = p_org and s.envelope is not null and s.verified_at is null;
  -- every other business's unverified key on the same account ends (its next call: auth:no_key, DOC-16 tells its owners)
  update app.invoice_provider_secrets s set envelope = null, key_version = null
   where s.provider = v_row.provider and s.account_ref = v_row.account_ref and s.organization_id <> p_org
     and s.envelope is not null and s.verified_at is null;
end;
$$;
revoke all on function app.invoice_provider_mark_verified(uuid, text) from public, anon, authenticated, service_role;

-- A request recorded issued (a document Morning issued or a late lookup found) proves the key's account
create or replace function app.invoice_issue_requests_verify() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.status = 'issued' and old.status is distinct from 'issued' and new.provider <> 'fake' then
    perform app.invoice_provider_mark_verified(new.organization_id, new.provider);
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_issue_requests_verify() from public, anon, authenticated, service_role;

create or replace trigger invoice_issue_requests_verify after update of status on app.invoice_issue_requests
  for each row execute function app.invoice_issue_requests_verify();

-- A page of documents recorded proves it too
create or replace function app.invoice_document_pulls_verify() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.pages > old.pages and new.provider <> 'fake' then
    perform app.invoice_provider_mark_verified(new.organization_id, new.provider);
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_document_pulls_verify() from public, anon, authenticated, service_role;

create or replace trigger invoice_document_pulls_verify after update of pages on app.invoice_document_pulls
  for each row execute function app.invoice_document_pulls_verify();

-- What the worker gets to call the provider with, as a part of the claim's answer: {credentials: {organization_id, envelope,
-- account_ref, environment}} for a provider that needs the business's own key and has one stored; {} otherwise (the fake's
-- answer keeps its shape; a Morning claim without a stored key makes the worker end the call `auth:no_key`)
create or replace function app.invoice_provider_credentials(p_org uuid, p_provider text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('credentials',
              jsonb_build_object('organization_id', s.organization_id, 'envelope', s.envelope, 'account_ref', s.account_ref,
                                 'environment', s.environment))
       from app.invoice_provider_secrets s
      where s.organization_id = p_org and s.provider = p_provider and p_provider <> 'fake' and s.envelope is not null),
    '{}'::jsonb);
$$;
revoke all on function app.invoice_provider_credentials(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- "בדיקת חיבור" for Morning (owner (481) ב, a new approved service-key use; INT-01's integration_test_claim/_finish pattern)
-- ----------------------------------------------------------------------------
create table if not exists app.invoice_provider_tests (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  window_start    timestamptz not null,
  tests           integer not null check (tests >= 0),
  lease           uuid,
  lease_until     timestamptz,
  secret_set_at   timestamptz
);
alter table app.invoice_provider_tests enable row level security;
revoke all on app.invoice_provider_tests from public, anon, authenticated, service_role;

-- The server's test, service role only, after the person's own session was checked (src/features/invoicing/test-server.ts,
-- called only by testMorningConnectionAction). Checks the person again (an active owner or admin), a writable business with
-- `documents`, Morning switched on and connected, a stored key; 5 tests per business in 10 minutes. Answers only that
-- business's envelope, account ref and environment, with a 60-second lease; or {refused}.
create or replace function public.invoice_provider_test_claim(p_org uuid, p_user uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_secret app.invoice_provider_secrets;
  v_row app.invoice_provider_tests;
  v_lease uuid := gen_random_uuid();
begin
  if p_org is null or p_user is null
     or not exists (select 1 from public.memberships m
                     where m.organization_id = p_org and m.user_id = p_user
                       and m.status = 'active' and m.role in ('owner', 'admin')) then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if not app.org_writable(p_org) then
    return jsonb_build_object('refused', 'read_only');
  end if;
  if not app.org_has_feature(p_org, 'documents') then
    return jsonb_build_object('refused', 'feature');
  end if;
  if not app.invoice_provider_usable('morning') then
    return jsonb_build_object('refused', 'switched_off');
  end if;
  if app.invoice_provider_of(p_org) is distinct from 'morning' then
    return jsonb_build_object('refused', 'not_connected');
  end if;
  select * into v_secret from app.invoice_provider_secrets s
   where s.organization_id = p_org and s.provider = 'morning' and s.envelope is not null;
  if not found then
    return jsonb_build_object('refused', 'no_secret');
  end if;
  insert into app.invoice_provider_tests (organization_id, window_start, tests)
  values (p_org, now(), 0)
  on conflict (organization_id) do nothing;
  select * into v_row from app.invoice_provider_tests t where t.organization_id = p_org for update;
  if v_row.window_start <= now() - interval '10 minutes' then
    v_row.window_start := now();
    v_row.tests := 0;
  end if;
  if v_row.tests >= 5 then
    return jsonb_build_object('refused', 'rate',
      'retry_seconds', greatest(1, ceil(extract(epoch from v_row.window_start + interval '10 minutes' - now())))::integer);
  end if;
  update app.invoice_provider_tests t
     set window_start = v_row.window_start, tests = v_row.tests + 1,
         lease = v_lease, lease_until = now() + interval '60 seconds', secret_set_at = v_secret.set_at
   where t.organization_id = p_org;
  return jsonb_build_object('lease', v_lease, 'organization_id', p_org, 'envelope', v_secret.envelope,
                            'account_ref', v_secret.account_ref, 'environment', v_secret.environment);
end;
$$;
revoke all on function public.invoice_provider_test_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_provider_test_claim(uuid, uuid) to service_role;

-- The test's outcome (service role only, the claim's lease, once). p_result: 'ok' or a code of the closed list (anything else
-- is 'other'). Writes only the key's `verified_at` (through the binding rule, app.invoice_provider_mark_verified) and
-- `last_error_code`. Answers ok | changed | expired | the code.
create or replace function public.invoice_provider_test_finish(p_org uuid, p_lease uuid, p_result text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_code text := case when p_result in ('ok', 'key_refused', 'token_refused', 'forbidden', 'account_mismatch', 'no_key',
                                        'secret_unreadable', 'key_version', 'unreachable', 'timeout', 'server_error',
                                        'throttled', 'token_unreadable', 'account_unreadable', 'environment')
                      then p_result else 'other' end;
  v_test app.invoice_provider_tests;
  v_set timestamptz;
begin
  select * into v_test from app.invoice_provider_tests t where t.organization_id = p_org for update;
  if not found or p_lease is null or v_test.lease is distinct from p_lease or v_test.lease_until < now() then
    return 'expired';
  end if;
  update app.invoice_provider_tests t set lease = null, lease_until = null where t.organization_id = p_org;
  -- the key tested must still be the stored one
  select s.set_at into v_set from app.invoice_provider_secrets s
   where s.organization_id = p_org and s.provider = 'morning' and s.envelope is not null;
  if v_set is null or v_set is distinct from v_test.secret_set_at then
    return 'changed';
  end if;
  if v_code = 'ok' then
    perform app.invoice_provider_mark_verified(p_org, 'morning');
    update app.invoice_provider_secrets s set last_error_code = null
     where s.organization_id = p_org and s.last_error_code is not null;
    return 'ok';
  end if;
  update app.invoice_provider_secrets s set last_error_code = v_code
   where s.organization_id = p_org and s.last_error_code is distinct from v_code;
  return v_code;
end;
$$;
revoke all on function public.invoice_provider_test_finish(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.invoice_provider_test_finish(uuid, uuid, text) to service_role;

