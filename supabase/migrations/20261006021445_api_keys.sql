-- =============================================================================
-- API-01: the business's API keys (management only; the API itself waits for owner questions 633-637)
-- =============================================================================
-- Wave 4. Owner, 26 November 2026: (522) ב the API goes only through narrow database functions that check the key, with no
-- user token; (527) ב pro and up: a NEW plan key `api_access` (pro and business on, personal and basic off; the fallback,
-- app.plan_key_defaults, off). Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys
-- reads this file). API-05: every key belongs to a member of the business and is narrowed by its own settings.
--
-- What this file does NOT build (owner questions 633-637 are open): no REST route, no use of the service key, no function
-- callable by anon, no function that checks a key (nothing answers "which key is this token"), no rate limits, no webhooks.
-- `last_used_at` is server-only and nothing writes it yet.
--
-- * public.api_keys: one key of one member (composite FK to memberships, cascade: a member who leaves takes their keys
--   with them; the audit log keeps the delete). Name 1..60, the shown prefix (`mxz_live_` + 4 characters), `read_only`,
--   `objects` (a subset of lead|contact|company|deal|task|note|product, app.api_key_objects() = API_KEY_OBJECTS in
--   src/features/api-keys/model.ts), optional `expires_at` (at most 2 years ahead when made), `revoked_at` / `revoked_by`
--   / `revoked_reason` (manual | member_inactive | member_viewer), `last_used_at`, `created_by`.
-- * The secret is never in a public table: only its SHA-256 (hex), in app.api_key_secrets (RLS on, no grants, cascade with
--   the key). So it can never be selected by a client, and never reaches audit_log (app.audit_row sees api_keys only).
-- * Clients read (owners and admins every key of the business; a member their own) and rename (owners and admins of a
--   writable business, column grant on `name` only). No client insert or delete. Keys are made only by
--   public.api_key_create (definer: owners and admins of a writable business whose plan holds `api_access`; at most 20
--   live keys a business, hint api_keys:max), which makes the token in the database, keeps only its hash and answers the
--   token ONCE. Until owner question 639 is answered a key is made only for ONESELF (hint api_key:self_only; the p_user
--   argument stays so an answer can widen it); owners and admins still read and revoke every key.
-- * A name is 1..60 characters without control, direction or zero-width characters, for every writer (api_keys_guard,
--   app.document_invisible_class and U+FEFF; hint api_key:name). public.api_key_revoke (definer: owners and admins,
--   or the key's own member) revokes; a revoke is final. Revoking needs no plan key and works in a read-only business (the
--   safe side).
-- * A member who is suspended or becomes a viewer has their keys revoked automatically (trigger memberships_api_keys_off).
--   If keys for OTHER members are ever allowed (owner question 639), memberships_api_keys_off must also revoke the live keys a
--   person CREATED for others when that person is suspended, made a viewer or loses the owner/admin role (review, 2 December 2026).
-- * Trigger api_keys_guard (every writer): nothing but the name, the revoke columns (once) and last_used_at ever changes.
-- * Audited (insert, delete, and updates of the name or the revoke).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The plan key: pro and up (owner (527) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "api_access": false } },
  "basic": { "limits": {}, "features": { "api_access": false } },
  "pro": { "limits": {}, "features": { "api_access": true } },
  "business": { "limits": {}, "features": { "api_access": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('api_access', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'api_access');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021442's body plus api_access)
create or replace function app.plan_key_defaults() returns jsonb
language sql immutable
set search_path = ''
as $$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0
  }
}
$json$::jsonb
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The objects a key may name (= API_KEY_OBJECTS in src/features/api-keys/model.ts)
-- ----------------------------------------------------------------------------
create or replace function app.api_key_objects() returns text[]
language sql immutable
set search_path = ''
as $$ select array['lead', 'contact', 'company', 'deal', 'task', 'note', 'product']::text[] $$;
revoke all on function app.api_key_objects() from public, anon, authenticated;

-- a non-empty list of known objects, each once
create or replace function app.api_key_objects_ok(p_objects text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_objects is not null
     and cardinality(p_objects) between 1 and cardinality(app.api_key_objects())
     and p_objects <@ app.api_key_objects()
     and array_position(p_objects, null) is null
     and cardinality(p_objects) = (select count(distinct o) from unnest(p_objects) o)
$$;
revoke all on function app.api_key_objects_ok(text[]) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The keys
-- ----------------------------------------------------------------------------
create table if not exists public.api_keys (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null,
  name            text not null,
  key_prefix      text not null,
  read_only       boolean not null default true,
  objects         text[] not null,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  revoked_by      uuid,
  revoked_reason  text,
  last_used_at    timestamptz,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint api_keys_name_shape check (char_length(name) between 1 and 60 and name = btrim(name)),
  constraint api_keys_prefix_shape check (key_prefix ~ '^mxz_live_[A-Za-z0-9_-]{4}$'),
  -- the closed list of app.api_key_objects(), written out (a CHECK runs with the writer's rights); each once is judged by
  -- api_key_create, and the list never changes afterwards
  constraint api_keys_objects_known check (
    cardinality(objects) between 1 and 7
    and objects <@ array['lead', 'contact', 'company', 'deal', 'task', 'note', 'product']::text[]
    and array_position(objects, null) is null),
  constraint api_keys_revoke_shape check (
    (revoked_at is null and revoked_by is null and revoked_reason is null)
    or (revoked_at is not null and revoked_reason in ('manual', 'member_inactive', 'member_viewer'))),
  constraint api_keys_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
create index if not exists api_keys_user_idx on public.api_keys (organization_id, user_id);
create index if not exists api_keys_live_idx on public.api_keys (organization_id) where revoked_at is null;

comment on table public.api_keys is
  'API-01: an API key of one member, narrowed by read_only and objects; the secret''s hash is in app.api_key_secrets only; plan key api_access';

alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;
grant select on public.api_keys to authenticated;
grant update (name) on public.api_keys to authenticated;

-- the hash of the secret, never in the API
create table if not exists app.api_key_secrets (
  api_key_id      uuid primary key,
  organization_id uuid not null,
  key_sha256      text not null,
  created_at      timestamptz not null default now(),
  constraint api_key_secrets_hash_shape check (key_sha256 ~ '^[0-9a-f]{64}$'),
  constraint api_key_secrets_hash_key unique (key_sha256),
  constraint api_key_secrets_key_fkey foreign key (organization_id, api_key_id)
    references public.api_keys (organization_id, id) on delete cascade
);
create unique index if not exists api_key_secrets_key_idx on app.api_key_secrets (organization_id, api_key_id);
alter table app.api_key_secrets enable row level security;
revoke all on app.api_key_secrets from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'api_keys' and policyname = 'api_keys_select') then
    create policy api_keys_select on public.api_keys for select to authenticated
      using (app.is_admin(organization_id)
             or (user_id = (select auth.uid()) and app.is_member(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'api_keys' and policyname = 'api_keys_update') then
    create policy api_keys_update on public.api_keys for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger api_keys_touch before update on public.api_keys
  for each row execute function app.touch_row();
create or replace trigger api_keys_audit after insert or delete or update of name, revoked_at on public.api_keys
  for each row execute function app.audit_row();

-- Every writer: a key is made with a live expiry of at most 2 years, and afterwards only its name, its revoke (once) and
-- last_used_at change.
create or replace function app.api_keys_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain refusal and learns nothing more
  if auth.uid() is not null and not app.is_admin(coalesce(new.organization_id, old.organization_id)) then
    return new;
  end if;
  if (tg_op = 'INSERT' or new.name is distinct from old.name)
     and (new.name ~ '[[:cntrl:]]' or new.name ~ app.document_invisible_class() or position(chr(65279) in new.name) > 0) then
    raise exception 'the name holds control or invisible characters' using errcode = 'P0001', hint = 'api_key:name';
  end if;
  if tg_op = 'INSERT' then
    if new.expires_at is not null and (new.expires_at <= now() or new.expires_at > now() + interval '2 years') then
      raise exception 'the expiry must be ahead and at most two years away' using errcode = 'P0001', hint = 'api_key:expires';
    end if;
    return new;
  end if;
  if (new.id, new.organization_id, new.user_id, new.key_prefix, new.read_only, new.objects, new.expires_at, new.created_by, new.created_at)
     is distinct from
     (old.id, old.organization_id, old.user_id, old.key_prefix, old.read_only, old.objects, old.expires_at, old.created_by, old.created_at) then
    raise exception 'a key''s settings never change' using errcode = 'P0001', hint = 'api_key:fixed';
  end if;
  if old.revoked_at is not null
     and (new.revoked_at, new.revoked_by, new.revoked_reason) is distinct from (old.revoked_at, old.revoked_by, old.revoked_reason) then
    raise exception 'a revoke is final' using errcode = 'P0001', hint = 'api_key:revoked';
  end if;
  return new;
end;
$$;
revoke all on function app.api_keys_guard() from public, anon, authenticated;
create or replace trigger api_keys_guard before insert or update on public.api_keys
  for each row execute function app.api_keys_guard();

-- ----------------------------------------------------------------------------
-- Making a key: the token is made here, only its hash is kept, and it is answered once
-- ----------------------------------------------------------------------------
create or replace function public.api_key_create(
  p_org uuid, p_user uuid, p_name text, p_read_only boolean, p_objects text[], p_expires_at timestamptz default null
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name    text := btrim(coalesce(p_name, ''));
  v_objects text[];
  v_member  public.memberships;
  v_token   text;
  v_prefix  text;
  v_id      uuid;
begin
  if p_org is null or not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'api_access'), false) then
    raise exception 'API keys are not in the plan' using errcode = 'P0001', hint = 'feature:api_access';
  end if;
  -- owner question 639 is open: a key only for oneself (the safe side); p_user stays for a later answer
  if p_user is distinct from auth.uid() then
    raise exception 'a key is made only for oneself' using errcode = 'P0001', hint = 'api_key:self_only';
  end if;
  if char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]]' or v_name ~ app.document_invisible_class()
     or position(chr(65279) in v_name) > 0 then
    raise exception 'the name is 1 to 60 characters' using errcode = 'P0001', hint = 'api_key:name';
  end if;
  select array_agg(o order by array_position(app.api_key_objects(), o)) into v_objects
    from (select distinct o from unnest(coalesce(p_objects, '{}'::text[])) o) d;
  if not app.api_key_objects_ok(v_objects) then
    raise exception 'pick one or more known objects' using errcode = 'P0001', hint = 'api_key:objects';
  end if;
  if p_expires_at is not null and (p_expires_at <= now() or p_expires_at > now() + interval '2 years') then
    raise exception 'the expiry must be ahead and at most two years away' using errcode = 'P0001', hint = 'api_key:expires';
  end if;
  select * into v_member from public.memberships m where m.organization_id = p_org and m.user_id = p_user;
  if not found or v_member.status <> 'active' or v_member.role = 'viewer' then
    raise exception 'the key''s member must be active and not a viewer' using errcode = 'P0001', hint = 'api_key:member';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || p_org::text, 0));
  if (select count(*) from public.api_keys k
       where k.organization_id = p_org and k.revoked_at is null
         and (k.expires_at is null or k.expires_at > now())) >= 20 then
    raise exception 'too many live keys' using errcode = 'P0001', hint = 'api_keys:max';
  end if;

  -- 32 random bytes, base64url (43 characters)
  v_token := 'mxz_live_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), E'+/=\n', '-_');
  v_prefix := left(v_token, 13);
  insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, expires_at, created_by)
  values (p_org, p_user, v_name, v_prefix, coalesce(p_read_only, true), v_objects, p_expires_at, auth.uid())
  returning id into v_id;
  insert into app.api_key_secrets (api_key_id, organization_id, key_sha256)
  values (v_id, p_org, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'));
  return jsonb_build_object('id', v_id, 'token', v_token, 'prefix', v_prefix);
end;
$$;
revoke all on function public.api_key_create(uuid, uuid, text, boolean, text[], timestamptz) from public, anon;
grant execute on function public.api_key_create(uuid, uuid, text, boolean, text[], timestamptz) to authenticated;

-- Revoking: owners and admins, or the key's own member; final; no plan key, and allowed in a read-only business
create or replace function public.api_key_revoke(p_org uuid, p_key uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key public.api_keys;
  v_admin boolean := app.is_admin(p_org);
begin
  -- the caller's role first, before any row is locked
  if not v_admin and app.membership_role(p_org) is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_key from public.api_keys k where k.organization_id = p_org and k.id = p_key for update;
  if not found or not (v_admin or v_key.user_id = auth.uid()) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_key.revoked_at is not null then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  update public.api_keys k
     set revoked_at = now(), revoked_by = auth.uid(), revoked_reason = 'manual'
   where k.organization_id = p_org and k.id = p_key;
  return jsonb_build_object('ok', true, 'already', false);
end;
$$;
revoke all on function public.api_key_revoke(uuid, uuid) from public, anon;
grant execute on function public.api_key_revoke(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A member who is suspended or becomes a viewer loses their keys (a member who leaves takes them by cascade). A key is
-- its own member's and runs only within that member's rights (API-05), so losing the admin role needs no revoke: the
-- key narrows with the role.
-- ----------------------------------------------------------------------------
create or replace function app.memberships_api_keys_off() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' or new.role = 'viewer' then
    update public.api_keys k
       set revoked_at = now(),
           revoked_by = null,
           revoked_reason = case when new.status <> 'active' then 'member_inactive' else 'member_viewer' end
     where k.organization_id = new.organization_id
       and k.user_id = new.user_id
       and k.revoked_at is null;
  end if;
  return null;
end;
$$;
revoke all on function app.memberships_api_keys_off() from public, anon, authenticated;
create or replace trigger memberships_api_keys_off after update of status, role on public.memberships
  for each row execute function app.memberships_api_keys_off();
