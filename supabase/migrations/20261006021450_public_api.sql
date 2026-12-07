-- =============================================================================
-- API-02 (leads and contacts), API-03, API-05: the public REST API's first slice
-- =============================================================================
-- Wave 4. Owner, 2 December 2026: (633) א one security definer function per action, granted to service_role only, each
-- checking the key (only the SHA-256 of the token is ever compared; the route hashes it and the database never sees the
-- token); (634) א the key acts with the rights of the member who owns it, with every rule that member has (teams,
-- visibility, HEB-08 deputies, PRM-03 custom role scopes, PRM-04 pipeline rules, REC-12 shares), the key's settings
-- (read_only, objects) only narrowing, and a suspended or departed member's key stops at once; (635) א per plan: Pro 60
-- requests a minute and 10,000 a day, Business 300 and 100,000 (plan keys max_api_requests_per_minute /
-- max_api_requests_per_day, mirrored by PLAN_VALUES in src/lib/plan-keys.ts; personal and basic 0, the fallback 0); over =
-- 429 with Retry-After; answers carry the remaining allowance. (639) א a key is made only for oneself (API-01). (640) ב where
-- the business requires two-step verification only an aal2 session MAKES a key (API-01, test 448); USING a key never
-- requires it (the key is the factor), so the member's claims carry aal2 here.
--
-- How the member's rights are judged (API-05; the owner refused a signed user token, (522) ב). A security definer function
-- cannot SET ROLE. So each public function (owner postgres, service_role only) checks the key, the limits and the
-- idempotency key, then puts the member's claims in place for the call ({sub: member, role: authenticated, aal: aal2,
-- crm_api_key: key id}, transaction-local, the earlier claims restored afterwards, as SGN-07's quote paths set claims aside),
-- and hands the record work to ONE inner function per kind of work (app.api_as_list / app.api_as_get / app.api_as_write)
-- that is security definer OWNED BY THE ROLE authenticated. Inside it current_user is authenticated and auth.uid() is the
-- member, so every select, insert and update goes through the very RLS policies, column grants and triggers a browser
-- session of that member meets: the permissive policies (app.my_record_orgs, my_read_teams, deputy_readable, my_shares),
-- the RESTRICTIVE custom-role and pipeline policies, the person-only triggers that test current_user = 'authenticated'
-- (custom field checks, validation rules, record_share_guard, role_limit_guard, guard_soft_delete, first_source_lock,
-- disqualify reason, default_owner, requested product, branch pick, price list rights, quota guards). No rule is copied, so
-- none can drift. The inner functions grant NOTHING beyond the claims they are called with (whoever could call one could
-- already do the same with that member's own session): they are revoked from public, anon, authenticated and service_role
-- and executable by postgres only (the owner of the public functions), in schema app, which the API does not expose.
-- Writes are attributed to the member: audit_row, touch_row (updated_by), created_by and default_owner read auth.uid(); a
-- new trigger audit_log_api stamps changes.api = {key_id} on the member's audit entries made under the key (like IMP-04's
-- audit_log_background), so the audit log records the use of the key (API-05).
--
-- H1 (independent review, 7 December 2026): the role authenticated owns the three inner functions and so could ALTER,
-- GRANT on or SET on them. app.api_call therefore checks each one's catalogue row right before calling it
-- (app.api_inner_ok: owner, security definer, exactly search_path '', the reviewed md5 of its body, ACL exactly
-- postgres=X/authenticated); any difference = 500 and nothing runs. tests/db/01-schema-guards.test.ts proves these three
-- functions are the only objects of the whole database owned by authenticated.
--
-- The key check, app.api_key_check (one place): unknown, revoked or expired key, a member who is not active (or left: the
-- key goes with the membership), a deleted business = 401 with no detail; a closed business (suspended or cancelled) =
-- 403 business_closed for every call, reads too (L2); a plan without api_access = 403; an object not in the key's
-- `objects` = 403; for writes a read-only key, a viewer, or a business that is not writable = 403. With the leads module
-- off no lead is created (403 module_off, the lead's choice).
-- The rate (M2): the route calls public.api_rate_take FIRST, in its own short transaction (key check, a sender's 401
-- limit, the per-key minute and per-business day counters, last_used_at at most once a minute), so a refused, failed or
-- timed-out action still counts and the day row is held only for that moment. Counters: one reused row per key and one
-- per business (business day in its time zone), so nothing ever needs deleting. Unknown keys (the lead's choice, L4): a
-- sender (keyed IP hash, scope api, IPv6 by its /64) with 30 answers of 401 in 10 minutes gets 429 instead of another 401
-- (D2: the key is looked up first, so a valid key is never refused by this limit);
-- only one of 4,096 bucket numbers is kept (app.api_unauthorized_counts).
-- Idempotency-Key (writes): kept 24 hours per key in app.api_idempotency, holding only the outcome (M4: the record's id
-- and result, or an error body; never the record's fields, so an erasure has nothing to reach); a replay of the same
-- request (SHA-256 of action, object, id and body) reads the record again as the member and answers it with
-- Idempotent-Replayed (an erased or no-longer-readable record answers its id only); a different request with the same key
-- answers 409; expired rows are reused in place and removed by the hand-pasted _public_api_purge.sql (pg_cron
-- crm-api-idempotency-purge, hourly :57, through app.run_api_idempotency_purge, a no-op while it is missing).
-- Commit-time checks (M3): app.api_as_write runs the deferred custom-unique and contacts' kept-totals constraints before it
-- returns, so a custom-unique clash answers 409 conflict with hint custom_field:unique. Lock waits are bounded at 3 s
-- (L5; a statement timeout cannot be armed from inside a running call); a lock timeout, deadlock or cancel = 503 timeout.
-- L1: app.platform_role answers nothing under a key, so a staff member's key is never a staff session.
-- Logs hold ids and codes only.
--
-- leads.external_id / contacts.external_id: nullable, 1..200 printable characters, unique per business (binned records
-- included), written by the API (and by a person through the column grant); upsert matches by it, by phone (phone_e164;
-- for contacts also the further phones of contact_channels, CON-01, the lead's choice) or by email, among the live
-- records the member reads; two matches = 409; a create that loses a race on the same external_id matches once more.
-- A clash answers a neutral 409 conflict (L3). Accepted: a person in the browser who writes an external_id another
-- record holds gets the unique refusal, so they learn that some record holds it (the same holds for any unique field).
-- No CORS: the API is for servers. Companies, deals, tasks, notes and products follow the same pattern in a later slice
-- (app.api_objects() then grows).
-- Owner (641) ב: the old plan key `api` (incoming lead webhooks) becomes `webhook_intake` (below).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- Owner (641) ב, 7 December 2026: the old capability key `api` gated only the incoming lead webhook (forms.kind =
-- 'webhook'); it becomes `webhook_intake` (basic and up, the values `api` holds today) and `api` is removed from the plans
-- and from every business's overrides (the owner's answer approves the removal). A plan row or an override that holds
-- `api` carries its value over first, so nothing a business has today changes. Safe to run twice (a row without `api`
-- is not touched). app.carry_api_feature (no grants) is the one place of that move; test 449 calls it again.
-- ----------------------------------------------------------------------------
create or replace function app.carry_api_feature() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_plans integer;
  v_subs  integer;
begin
  update public.plans p
     set features = (p.features - 'api')
                    || case when p.features ? 'webhook_intake' then '{}'::jsonb
                            else jsonb_build_object('webhook_intake', p.features -> 'api') end
   where p.features ? 'api';
  get diagnostics v_plans = row_count;
  update public.subscriptions s
     set feature_overrides = (s.feature_overrides - 'api')
                             || case when s.feature_overrides ? 'webhook_intake' then '{}'::jsonb
                                     else jsonb_build_object('webhook_intake', s.feature_overrides -> 'api') end
   where s.feature_overrides ? 'api';
  get diagnostics v_subs = row_count;
  return v_plans + v_subs;
end;
$$;
revoke all on function app.carry_api_feature() from public, anon, authenticated, service_role;
select app.carry_api_feature();

-- ----------------------------------------------------------------------------
-- The plan keys (owner (635) א)
-- ----------------------------------------------------------------------------
-- `webhook_intake` is in the same delta (the four sold plans already hold it from the carry-over above; the values match),
-- and `api` is gone from them: $removed$["api"]$removed$::jsonb (read by tests/unit/plan-keys.test.ts)
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": { "max_api_requests_per_minute": 0, "max_api_requests_per_day": 0 }, "features": { "webhook_intake": false } },
  "basic": { "limits": { "max_api_requests_per_minute": 0, "max_api_requests_per_day": 0 }, "features": { "webhook_intake": true } },
  "pro": { "limits": { "max_api_requests_per_minute": 60, "max_api_requests_per_day": 10000 }, "features": { "webhook_intake": true } },
  "business": { "limits": { "max_api_requests_per_minute": 300, "max_api_requests_per_day": 100000 }, "features": { "webhook_intake": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021445's body plus the two API limits)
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
    "api_access": false,
    "webhook_intake": false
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
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;


-- ----------------------------------------------------------------------------
-- The inner functions are owned by the role authenticated: the migration's role must be able to hand them over
-- (on Supabase, postgres is a member of authenticated). Refuse clearly before anything else changes.
-- ----------------------------------------------------------------------------
do $$
begin
  -- PG16+: handing an object to a role needs SET on it (the hosted project is PG17)
  if not pg_has_role(current_user, 'authenticated', 'SET') then
    raise exception 'API-02: the migration role must be able to SET ROLE authenticated (the inner API functions are owned by it)';
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- An outside system's id, per business (upsert by external_id)
-- ----------------------------------------------------------------------------
alter table public.leads add column if not exists external_id text;
alter table public.contacts add column if not exists external_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_external_id_shape') then
    alter table public.leads add constraint leads_external_id_shape
      check (external_id is null or (char_length(external_id) between 1 and 200 and external_id ~ '^[!-~]+$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'contacts_external_id_shape') then
    alter table public.contacts add constraint contacts_external_id_shape
      check (external_id is null or (char_length(external_id) between 1 and 200 and external_id ~ '^[!-~]+$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leads_external_id_key') then
    alter table public.leads add constraint leads_external_id_key unique (organization_id, external_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'contacts_external_id_key') then
    alter table public.contacts add constraint contacts_external_id_key unique (organization_id, external_id);
  end if;
end;
$$;
comment on column public.leads.external_id is 'API-02: an outside system''s id of the lead, unique per business; upsert matches by it';
comment on column public.contacts.external_id is 'API-02: an outside system''s id of the contact, unique per business; upsert matches by it';
-- leads and contacts have column grants (0038, 0073): the API writes as the member, so the column needs them too
grant insert (external_id), update (external_id) on public.leads to authenticated;
grant insert (external_id), update (external_id) on public.contacts to authenticated;

-- ----------------------------------------------------------------------------
-- Counters and the idempotency keys (schema app: RLS on, no grants)
-- ----------------------------------------------------------------------------
-- one row per key: the current minute and what it used (reused in place)
create table if not exists app.api_rate_minutes (
  api_key_id      uuid primary key,
  organization_id uuid not null,
  minute_start    timestamptz not null,
  used            integer not null default 0 check (used >= 0),
  constraint api_rate_minutes_key_fkey foreign key (organization_id, api_key_id)
    references public.api_keys (organization_id, id) on delete cascade
);
create index if not exists api_rate_minutes_key_idx on app.api_rate_minutes (organization_id, api_key_id);
alter table app.api_rate_minutes enable row level security;
revoke all on app.api_rate_minutes from public, anon, authenticated, service_role;

-- one row per business: its current business day and what it used (reused in place)
create table if not exists app.api_rate_days (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  day             date not null,
  used            integer not null default 0 check (used >= 0)
);
alter table app.api_rate_days enable row level security;
revoke all on app.api_rate_days from public, anon, authenticated, service_role;

-- an Idempotency-Key of a key, for 24 hours: the request's hash and the answer given (status null = not answered)
create table if not exists app.api_idempotency (
  api_key_id      uuid not null,
  idem_key        text not null,
  organization_id uuid not null,
  request_sha256  text not null,
  status          smallint,
  response        jsonb,
  created_at      timestamptz not null default now(),
  primary key (api_key_id, idem_key),
  constraint api_idempotency_key_shape check (char_length(idem_key) between 1 and 255 and idem_key ~ '^[!-~]+$'),
  constraint api_idempotency_hash_shape check (request_sha256 ~ '^[0-9a-f]{64}$'),
  constraint api_idempotency_key_fkey foreign key (organization_id, api_key_id)
    references public.api_keys (organization_id, id) on delete cascade
);
create index if not exists api_idempotency_key_idx on app.api_idempotency (organization_id, api_key_id);
create index if not exists api_idempotency_created_idx on app.api_idempotency (created_at);
alter table app.api_idempotency enable row level security;
revoke all on app.api_idempotency from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Fixed lists (the route's mirror is src/features/public-api/fields.ts; a unit test compares)
-- ----------------------------------------------------------------------------
-- the objects this slice serves (a later slice adds company, deal, task, note, product)
create or replace function app.api_objects() returns text[]
language sql immutable
set search_path = ''
as $$ select array['lead', 'contact']::text[] $$;
revoke all on function app.api_objects() from public, anon, authenticated;

create or replace function app.api_table(p_object text) returns text
language sql immutable
set search_path = ''
as $$ select case p_object when 'lead' then 'leads' when 'contact' then 'contacts' end $$;
revoke all on function app.api_table(text) from public, anon, authenticated;

-- what a caller may write (anything else = 422 unknown_field); custom_fields is merged on update (FXD-04)
create or replace function app.api_write_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['full_name', 'email', 'phone', 'company_name', 'job_title', 'status_id', 'source_id', 'campaign',
                           'message', 'budget_agorot', 'owner_id', 'team_id', 'tag_ids', 'custom_fields', 'preferred_channel',
                           'preferred_locale', 'gender', 'requested_product_id', 'disqualify_reason', 'external_id']
    when 'contact' then array['first_name', 'last_name', 'email', 'phone', 'job_title', 'contact_type', 'company_id', 'source_id',
                              'type_id', 'address_line', 'city', 'birth_date', 'owner_id', 'team_id', 'tag_ids', 'custom_fields',
                              'preferred_channel', 'preferred_locale', 'gender', 'external_id']
  end::text[]
$$;
revoke all on function app.api_write_fields(text) from public, anon, authenticated;

-- what an answer holds
create or replace function app.api_read_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['id', 'full_name', 'email', 'phone', 'phone_e164', 'company_name', 'job_title', 'status_id', 'source_id',
                           'campaign', 'message', 'budget_agorot', 'currency', 'owner_id', 'team_id', 'tag_ids', 'custom_fields',
                           'preferred_channel', 'preferred_locale', 'gender', 'requested_product_id', 'disqualify_reason',
                           'external_id', 'converted_at', 'converted_contact_id', 'last_contacted_at', 'created_at', 'updated_at']
    when 'contact' then array['id', 'first_name', 'last_name', 'full_name', 'email', 'phone', 'phone_e164', 'job_title',
                              'contact_type', 'company_id', 'source_id', 'type_id', 'address_line', 'city', 'birth_date', 'owner_id',
                              'team_id', 'tag_ids', 'custom_fields', 'preferred_channel', 'preferred_locale', 'gender',
                              'external_id', 'last_contacted_at', 'created_at', 'updated_at']
  end::text[]
$$;
revoke all on function app.api_read_fields(text) from public, anon, authenticated;

-- the list filters: equality on these (email folded, phone by phone_e164)
create or replace function app.api_filter_fields(p_object text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_object
    when 'lead' then array['owner_id', 'team_id', 'status_id', 'source_id', 'external_id', 'email', 'phone']
    when 'contact' then array['owner_id', 'team_id', 'company_id', 'source_id', 'type_id', 'external_id', 'email', 'phone']
  end::text[]
$$;
revoke all on function app.api_filter_fields(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The inner functions: security definer OWNED BY authenticated, so they run exactly as the member's own session (RLS,
-- column grants, person-only triggers). Called only by app.api_call after it put the member's claims in place; nobody
-- else may execute them. Their arguments (table and column names) come only from app.api_call's fixed lists.
-- ----------------------------------------------------------------------------

-- a page of live records the member reads: equality filters, created/updated ranges, sort created_at|updated_at either way,
-- a cursor (base64url of {"k": sort value, "id": id}), at most 100
create or replace function app.api_as_list(p_org uuid, p_table text, p_params jsonb, p_read_cols text[], p_filters text[])
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_params  jsonb := coalesce(p_params, '{}'::jsonb);
  v_sort    text := coalesce(v_params ->> 'sort', '-created_at');
  v_col     text;
  v_desc    boolean;
  v_limit   integer;
  v_where   text := '';
  v_key     text;
  v_cursor  jsonb;
  v_ck      timestamptz;
  v_cid     uuid;
  v_sql     text;
  v_rows    jsonb := '[]'::jsonb;
  v_n       integer := 0;
  v_more    boolean := false;
  v_last_k  timestamptz;
  v_last_id uuid;
  r         record;
begin
  if v_sort not in ('created_at', '-created_at', 'updated_at', '-updated_at') then
    raise exception 'unknown sort' using errcode = '22023', hint = 'api:invalid_sort';
  end if;
  v_desc := left(v_sort, 1) = '-';
  v_col := ltrim(v_sort, '-');
  v_limit := coalesce((v_params ->> 'limit')::integer, 50);
  if v_limit not between 1 and 100 then
    raise exception 'limit is 1 to 100' using errcode = '22023', hint = 'api:invalid_limit';
  end if;

  for v_key in select jsonb_object_keys(coalesce(v_params -> 'filters', '{}'::jsonb)) loop
    if not v_key = any(p_filters) then
      raise exception 'unknown filter' using errcode = '22023', hint = 'api:invalid_filter';
    end if;
    if v_key = 'email' then
      v_where := v_where || format(' and t.email = nullif(lower(btrim($2 -> %L ->> %L)), %L)', 'filters', v_key, '');
    elsif v_key = 'phone' then
      v_where := v_where || format(' and t.phone_e164 = app.normalize_phone($2 -> %L ->> %L)', 'filters', v_key);
    elsif v_key = 'external_id' then
      v_where := v_where || format(' and t.external_id = ($2 -> %L ->> %L)', 'filters', v_key);
    else
      v_where := v_where || format(' and t.%I = ($2 -> %L ->> %L)::uuid', v_key, 'filters', v_key);
    end if;
  end loop;
  if v_params ? 'created_after' then v_where := v_where || ' and t.created_at > ($2 ->> ''created_after'')::timestamptz'; end if;
  if v_params ? 'created_before' then v_where := v_where || ' and t.created_at < ($2 ->> ''created_before'')::timestamptz'; end if;
  if v_params ? 'updated_after' then v_where := v_where || ' and t.updated_at > ($2 ->> ''updated_after'')::timestamptz'; end if;
  if v_params ? 'updated_before' then v_where := v_where || ' and t.updated_at < ($2 ->> ''updated_before'')::timestamptz'; end if;

  if nullif(v_params ->> 'cursor', '') is not null then
    begin
      v_cursor := convert_from(decode(rpad(translate(v_params ->> 'cursor', '-_', '+/'),
                                            ((char_length(v_params ->> 'cursor') + 3) / 4) * 4, '='), 'base64'), 'UTF8')::jsonb;
      v_ck := (v_cursor ->> 'k')::timestamptz;
      v_cid := (v_cursor ->> 'id')::uuid;
    exception when others then
      v_ck := null;
    end;
    if v_ck is null or v_cid is null or v_cursor ->> 's' is distinct from v_sort then
      raise exception 'the cursor is not valid' using errcode = '22023', hint = 'api:invalid_cursor';
    end if;
    v_where := v_where || format(' and (t.%I, t.id) %s ($4, $5)', v_col, case when v_desc then '<' else '>' end);
  end if;

  v_sql := format(
    'select t.id, t.%1$I as k, (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3)) as j
       from public.%2$I t
      where t.organization_id = $1 and t.deleted_at is null%3$s
      order by t.%1$I %4$s, t.id %4$s
      limit %5$s',
    v_col, p_table, v_where, case when v_desc then 'desc' else 'asc' end, v_limit + 1);
  for r in execute v_sql using p_org, v_params, p_read_cols, v_ck, v_cid loop
    v_n := v_n + 1;
    if v_n > v_limit then
      v_more := true;
      exit;
    end if;
    v_rows := v_rows || jsonb_build_array(r.j);
    v_last_k := r.k;
    v_last_id := r.id;
  end loop;

  return jsonb_build_object(
    'data', v_rows,
    'has_more', v_more,
    'next_cursor', case when v_more then
      rtrim(translate(encode(convert_to(jsonb_build_object('s', v_sort, 'k', v_last_k, 'id', v_last_id)::text, 'UTF8'), 'base64'),
                      E'+/\n', '-_'), '=') end);
end;
$$;

-- one live record the member reads, or null
create or replace function app.api_as_get(p_org uuid, p_table text, p_id uuid, p_read_cols text[])
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row jsonb;
begin
  execute format(
    'select (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3))
       from public.%I t where t.organization_id = $1 and t.id = $2 and t.deleted_at is null', p_table)
    into v_row using p_org, p_id, p_read_cols;
  return v_row;
end;
$$;

-- create | update | delete (to the recycle bin) | upsert, as the member. Answers {status, data, result}. A record the
-- member does not read = api:not_found; one they read but may not change = api:forbidden; RLS refusals raise 42501.
-- An upsert whose create loses a race on the same external_id matches again once and updates (M2). The commit-time
-- deferred checks of the rows it wrote are run before it returns (M3: app.custom_unique_values_value, and the contacts'
-- kept-totals constraint triggers), so their errors reach app.api_call's mapping; they are deferred again afterwards.
create or replace function app.api_as_write(
  p_org uuid, p_table text, p_op text, p_id uuid, p_body jsonb, p_read_cols text[], p_match text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_op     text := p_op;
  v_id     uuid := p_id;
  v_body   jsonb := coalesce(p_body, '{}'::jsonb);
  v_ids    uuid[];
  v_cols   text;
  v_n      integer;
  v_done   uuid;
  v_row    jsonb;
  v_status integer := 200;
  v_result text;
  v_try    integer := 0;
  v_con    text;
begin
  loop
    v_try := v_try + 1;
    v_op := p_op;
    v_id := p_id;
    if v_op = 'upsert' then
      if p_match = 'external_id' then
        execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1 and t.deleted_at is null
                          and t.external_id = $2 limit 2) s', p_table) into v_ids using p_org, v_body ->> 'external_id';
      elsif p_match = 'phone' and p_table = 'contacts' then
        -- CON-01: a contact's further phones match too (as public.contact_channel_matches)
        select array_agg(s.id) into v_ids from (
          select c.id from public.contacts c
           where c.organization_id = p_org and c.deleted_at is null
             and app.normalize_phone(v_body ->> 'phone') is not null
             and (c.phone_e164 = app.normalize_phone(v_body ->> 'phone')
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = p_org
                                 and ch.value_e164 = app.normalize_phone(v_body ->> 'phone')))
           limit 2) s;
      elsif p_match = 'phone' then
        execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1 and t.deleted_at is null
                          and t.phone_e164 = app.normalize_phone($2) limit 2) s', p_table) into v_ids using p_org, v_body ->> 'phone';
      elsif p_match = 'email' then
        execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1 and t.deleted_at is null
                          and t.email = nullif(lower(btrim($2)), %L) limit 2) s', p_table, '') into v_ids using p_org, v_body ->> 'email';
      else
        raise exception 'unknown match' using errcode = '22023', hint = 'api:match_missing';
      end if;
      if coalesce(cardinality(v_ids), 0) > 1 then
        raise exception 'more than one record matches' using errcode = 'P0001', hint = 'api:ambiguous_match';
      end if;
      if coalesce(cardinality(v_ids), 0) = 1 then
        v_op := 'update';
        v_id := v_ids[1];
      else
        v_op := 'create';
      end if;
    end if;

    if v_op = 'create' then
      -- a lead takes the business's default status when none is sent (as the app's form)
      if p_table = 'leads' and not v_body ? 'status_id' then
        v_body := v_body || jsonb_build_object('status_id',
          (select s.id from public.lead_statuses s where s.organization_id = p_org and s.is_default limit 1));
      end if;
      select string_agg(format('%I', k), ', ' order by k) into v_cols from jsonb_object_keys(v_body) k;
      begin
        execute format('insert into public.%1$I (organization_id%2$s) select $1%2$s from jsonb_populate_record(null::public.%1$I, $2) returning id',
                       p_table, coalesce(', ' || v_cols, ''))
          into v_id using p_org, v_body;
      exception when unique_violation then
        get stacked diagnostics v_con = constraint_name;
        -- another request made the same external_id first: match it once more and update it
        if p_op = 'upsert' and p_match = 'external_id' and v_con = p_table || '_external_id_key' and v_try = 1 then
          continue;
        end if;
        raise;
      end;
      v_status := 201;
      v_result := 'created';
    else
      execute format('select count(*) from public.%I t where t.organization_id = $1 and t.id = $2 and t.deleted_at is null', p_table)
        into v_n using p_org, v_id;
      if v_n = 0 then
        raise exception 'not found' using errcode = 'P0001', hint = 'api:not_found';
      end if;
      if v_op = 'delete' then
        execute format('update public.%I t set deleted_at = now() where t.organization_id = $1 and t.id = $2 and t.deleted_at is null returning t.id', p_table)
          into v_done using p_org, v_id;
        if v_done is null then
          raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
        end if;
        v_result := 'deleted';
      else
        -- custom fields are merged, never replaced (FXD-04: the *_cf_merge trigger)
        if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') = 'object' then
          v_body := jsonb_set(v_body, '{custom_fields}', jsonb_build_object('$merge', v_body -> 'custom_fields'));
        end if;
        select string_agg(format('%I', k), ', ' order by k) into v_cols from jsonb_object_keys(v_body) k;
        if v_cols is not null then
          execute format('update public.%1$I t set (%2$s) = (select %2$s from jsonb_populate_record(null::public.%1$I, $3))
                           where t.organization_id = $1 and t.id = $2 and t.deleted_at is null returning t.id', p_table, v_cols)
            into v_done using p_org, v_id, v_body;
          if v_done is null then
            raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
          end if;
        end if;
        v_result := 'updated';
      end if;
    end if;
    exit;
  end loop;

  -- the commit-time checks of what was written, now (their errors are mapped by app.api_call), then deferred again
  if p_table = 'contacts' then
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.contacts_credit_companies, public.contacts_customer_debt,
                    public.contacts_customer_facts immediate;
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value, public.contacts_credit_companies, public.contacts_customer_debt,
                    public.contacts_customer_facts deferred;
  else
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value immediate;
    set constraints app."A_custom_unique_values_message", app.custom_unique_values_value deferred;
  end if;

  if v_result = 'deleted' then
    return jsonb_build_object('status', 200, 'data', jsonb_build_object('id', v_id, 'in_recycle_bin', true), 'result', 'deleted');
  end if;
  execute format(
    'select (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3))
       from public.%I t where t.organization_id = $1 and t.id = $2', p_table)
    into v_row using p_org, v_id, p_read_cols;
  return jsonb_build_object('status', v_status, 'data', coalesce(v_row, jsonb_build_object('id', v_id)), 'result', v_result);
end;
$$;

-- A new owner needs CREATE on the function's schema when the role handing it over is not a superuser (the hosted project
-- and the local Supabase stack, where postgres is not one: the dry run of 7 December 2026 refused it). authenticated gets
-- CREATE on schema app only for the three hand-overs, inside this migration's transaction, and loses it at once (it has
-- only USAGE before and after; test teardown compares the schema grants).
-- One block, so the five steps are atomic even when the file is run in autocommit.
do $$
begin
  grant create on schema app to authenticated;
  alter function app.api_as_list(uuid, text, jsonb, text[], text[]) owner to authenticated;
  alter function app.api_as_get(uuid, text, uuid, text[]) owner to authenticated;
  alter function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) owner to authenticated;
  revoke create on schema app from authenticated;
end;
$$;
revoke all on function app.api_as_list(uuid, text, jsonb, text[], text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_get(uuid, text, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) from public, anon, authenticated, service_role;
grant execute on function app.api_as_list(uuid, text, jsonb, text[], text[]) to postgres;
grant execute on function app.api_as_get(uuid, text, uuid, text[]) to postgres;
grant execute on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) to postgres;

-- ----------------------------------------------------------------------------
-- Answers
-- ----------------------------------------------------------------------------
-- {status, body, headers}: the route sends status, body and headers as they are; `log_code` (never sent) is logged
create or replace function app.api_error(p_status integer, p_code text, p_message text, p_hint text default null,
                                         p_headers jsonb default '{}'::jsonb)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'status', p_status,
    'body', jsonb_build_object('error', jsonb_strip_nulls(jsonb_build_object('code', p_code, 'message', p_message, 'hint', p_hint))),
    'headers', coalesce(p_headers, '{}'::jsonb))
$$;
revoke all on function app.api_error(integer, text, text, text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- H1 (review of 7 December 2026): the role authenticated owns the three inner functions, so it could ALTER them (for
-- example make one security invoker, which would then run as postgres, past RLS, for every key). Right before each call
-- app.api_call checks the function's catalogue row against what this migration made: owner authenticated, security
-- definer, exactly search_path '', the reviewed body (md5 of prosrc) and the ACL exactly postgres=X/authenticated
-- (authenticated itself may not execute it). Any difference = 500, nothing run, one log line with the code.
-- ----------------------------------------------------------------------------
create or replace function app.api_inner_ok(p_fn regprocedure) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = p_fn
       and p.proowner = 'authenticated'::regrole
       and p.prosecdef
       and p.proconfig = array['search_path=""']::text[]
       and p.proacl::text[] = array['postgres=X/authenticated']::text[]
       and not pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')
       and md5(p.prosrc) = case p.proname
             when 'api_as_list' then '621dbed79472690f8258de660245c0b2'
             when 'api_as_get' then 'cbaf8f050d5b377cbe962840c06b6a29'
             when 'api_as_write' then '73253370c61a35905b6c1d80bdae4d0c'
           end)
$$;
revoke all on function app.api_inner_ok(regprocedure) from public, anon, authenticated;

-- D1: the catalogue row's xmin while app.api_inner_ok holds, else null (app.api_call compares it before and after a call)
create or replace function app.api_inner_stamp(p_fn regprocedure) returns text
language sql stable security definer
set search_path = ''
as $$
  select p.xmin::text from pg_catalog.pg_proc p where p.oid = p_fn and app.api_inner_ok(p_fn)
$$;
revoke all on function app.api_inner_stamp(regprocedure) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The key check (one place). Answers {ok, key, user, org, headers?} or {ok:false, answer}. A closed business (suspended,
-- cancelled; L2) refuses everything, reads too: the owner's role there is for the plan screen and the export only.
-- ----------------------------------------------------------------------------
create or replace function app.api_key_check(p_token_sha256 text, p_object text, p_write boolean) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_key    public.api_keys;
  v_member public.memberships;
  v_org    public.organizations;
  v_unauth jsonb := app.api_error(401, 'unauthorized', 'A valid API key is required.', null,
                                  jsonb_build_object('WWW-Authenticate', 'Bearer'));
begin
  if p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  select k.* into v_key
    from app.api_key_secrets s
    join public.api_keys k on k.organization_id = s.organization_id and k.id = s.api_key_id
   where s.key_sha256 = p_token_sha256;
  if not found or v_key.revoked_at is not null or (v_key.expires_at is not null and v_key.expires_at <= now()) then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  select * into v_member from public.memberships m where m.organization_id = v_key.organization_id and m.user_id = v_key.user_id;
  select * into v_org from public.organizations o where o.id = v_key.organization_id;
  -- a member who is not active (or left: the key went with the membership) or a deleted business stops the key at once
  if v_member.user_id is null or v_member.status <> 'active' or v_org.id is null or v_org.deleted_at is not null then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  if app.org_status_closed(v_org.status) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'business_closed', 'The business is closed; the API is not available.'));
  end if;
  if not coalesce(app.org_has_feature(v_org.id, 'api_access'), false) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'plan_without_api', 'The business''s plan does not include the API.', 'feature:api_access'));
  end if;
  if p_object is not null then
    if not p_object = any(app.api_objects()) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(404, 'unknown_object', 'This object is not served.'));
    end if;
    if not p_object = any(v_key.objects) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'object_not_allowed', 'This key does not cover this object.'));
    end if;
  end if;
  if p_write then
    if v_key.read_only then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'read_only_key', 'This key may only read.'));
    end if;
    if v_member.role = 'viewer' then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'forbidden', 'The key''s member may not write.'));
    end if;
    if not app.org_writable(v_org.id) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'business_read_only', 'The business cannot be changed now.'));
    end if;
  end if;
  return jsonb_build_object('ok', true, 'key', v_key.id, 'user', v_key.user_id, 'org', v_org.id,
                            'last_used_at', v_key.last_used_at);
end;
$$;
revoke all on function app.api_key_check(text, text, boolean) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- API-03 (owner (635) א) and the lead's choice on unknown keys (DECISIONS, 7 December 2026). The route calls
-- public.api_rate_take FIRST, in its own short transaction (M2: a refused or failed request still counts, and the business's
-- day row is held only for that moment), then the action. Counters: per key and minute, per business and business day
-- (reused rows; lock order: the key's minute row, then the business's day row). A sender (keyed IP hash, scope api,
-- IPv6 by its /64) whose requests answered 401 thirty times in 10 minutes gets 429 for a key that is not valid (a valid key
-- is never refused by it, D2); only one of
-- 4,096 bucket numbers is kept, never the hash. last_used_at is written here, at most once a minute.
-- ----------------------------------------------------------------------------
create table if not exists app.api_unauthorized_counts (
  bucket       smallint primary key check (bucket between 0 and 4095),
  window_start timestamptz not null,
  misses       integer not null default 0 check (misses >= 0)
);
alter table app.api_unauthorized_counts enable row level security;
revoke all on app.api_unauthorized_counts from public, anon, authenticated, service_role;

create or replace function app.api_unauthorized_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 30 $$;
revoke all on function app.api_unauthorized_limit() from public, anon, authenticated;

create or replace function public.api_rate_take(p_token_sha256 text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_bucket    smallint;
  v_window    timestamptz := now() - interval '10 minutes';
  v_misses    integer;
  v_check     jsonb;
  v_key       uuid;
  v_org       uuid;
  v_min_limit numeric;
  v_day_limit numeric;
  v_minute    timestamptz := date_trunc('minute', now());
  v_tz        text;
  v_day       date;
  v_day_end   timestamptz;
  v_min_used  integer;
  v_day_used  integer;
  v_headers   jsonb;
  v_retry     integer;
begin
  -- D2 (delta review): the key first. The sender's 401 limit applies ONLY to a key that answers 401 (unknown, malformed,
  -- revoked, expired, or a gone member or business), so filling the buckets can never lock a valid key out.
  v_check := app.api_key_check(p_token_sha256, null, false);
  if not (v_check ->> 'ok')::boolean then
    if (v_check -> 'answer' ->> 'status')::integer = 401 and p_ip_hash ~ '^[0-9a-f]{64}$' then
      v_bucket := (('x' || left(p_ip_hash, 4))::bit(16)::integer % 4096)::smallint;
      insert into app.api_unauthorized_counts (bucket, window_start, misses) values (v_bucket, now(), 0)
      on conflict (bucket) do nothing;
      select case when c.window_start > v_window then c.misses else 0 end into v_misses
        from app.api_unauthorized_counts c where c.bucket = v_bucket for update;
      if v_misses >= app.api_unauthorized_limit() then
        return jsonb_build_object('ok', false, 'answer',
          app.api_error(429, 'rate_limited', 'Too many requests with a key that is not valid. Try again later.', null,
                        jsonb_build_object('Retry-After', '600')));
      end if;
      update app.api_unauthorized_counts c
         set misses = v_misses + 1,
             window_start = case when c.window_start > v_window then c.window_start else now() end
       where c.bucket = v_bucket;
    end if;
    return v_check;
  end if;
  v_key := (v_check ->> 'key')::uuid;
  v_org := (v_check ->> 'org')::uuid;

  v_min_limit := app.org_limit(v_org, 'max_api_requests_per_minute');
  v_day_limit := app.org_limit(v_org, 'max_api_requests_per_day');
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = v_org;
  v_day := (now() at time zone v_tz)::date;
  v_day_end := (v_day + 1)::timestamp at time zone v_tz;

  insert into app.api_rate_minutes (api_key_id, organization_id, minute_start, used) values (v_key, v_org, v_minute, 0)
  on conflict (api_key_id) do nothing;
  select case when m.minute_start = v_minute then m.used else 0 end into v_min_used
    from app.api_rate_minutes m where m.api_key_id = v_key for update;
  insert into app.api_rate_days (organization_id, day, used) values (v_org, v_day, 0)
  on conflict (organization_id) do nothing;
  select case when d.day = v_day then d.used else 0 end into v_day_used
    from app.api_rate_days d where d.organization_id = v_org for update;

  if v_min_limit is not null and v_min_used >= v_min_limit then
    v_retry := greatest(1, ceil(extract(epoch from (v_minute + interval '1 minute' - now())))::integer);
  elsif v_day_limit is not null and v_day_used >= v_day_limit then
    v_retry := greatest(1, ceil(extract(epoch from (v_day_end - now())))::integer);
  end if;

  v_headers := jsonb_strip_nulls(jsonb_build_object(
    'X-RateLimit-Limit', v_min_limit::text,
    'X-RateLimit-Remaining', case when v_min_limit is not null
      then greatest(0, v_min_limit - v_min_used - case when v_retry is null then 1 else 0 end)::text end,
    'X-RateLimit-Reset', case when v_min_limit is not null
      then greatest(1, ceil(extract(epoch from (v_minute + interval '1 minute' - now()))))::integer::text end,
    'X-RateLimit-Limit-Day', v_day_limit::text,
    'X-RateLimit-Remaining-Day', case when v_day_limit is not null
      then greatest(0, v_day_limit - v_day_used - case when v_retry is null then 1 else 0 end)::text end));

  if v_retry is not null then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(429, 'rate_limited', 'Too many requests. Try again after Retry-After seconds.', null,
                    v_headers || jsonb_build_object('Retry-After', v_retry::text)));
  end if;
  update app.api_rate_minutes m set minute_start = v_minute, used = v_min_used + 1 where m.api_key_id = v_key;
  update app.api_rate_days d set day = v_day, used = v_day_used + 1 where d.organization_id = v_org;
  if (v_check ->> 'last_used_at') is null or (v_check ->> 'last_used_at')::timestamptz < now() - interval '1 minute' then
    update public.api_keys k set last_used_at = now() where k.organization_id = v_org and k.id = v_key;
  end if;
  return jsonb_build_object('ok', true, 'headers', v_headers);
end;
$$;
revoke all on function public.api_rate_take(text, text) from public, anon, authenticated;
grant execute on function public.api_rate_take(text, text) to service_role;

-- ----------------------------------------------------------------------------
-- One call: the key, the body's fields, the idempotency key, then the work as the member
-- ----------------------------------------------------------------------------
create or replace function app.api_call(
  p_token_sha256 text, p_object text, p_action text, p_id uuid, p_body jsonb, p_idem text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_write      boolean := p_action in ('create', 'update', 'delete', 'upsert');
  v_take       jsonb;
  v_org        uuid;
  v_user       uuid;
  v_key        uuid;
  v_table      text := app.api_table(p_object);
  v_body       jsonb := p_body;
  v_match      text;
  v_bad        text;
  v_hash       text;
  v_idem       record;
  v_replay     boolean := false;
  v_kept       jsonb;
  v_kept_at    smallint;
  v_out        jsonb;
  v_inner      jsonb;
  v_claims     text;
  v_sub        text;
  v_lock       text;
  v_state      text;
  v_hint       text;
  v_constraint text;
  v_id         uuid;
  v_fn         regprocedure;
  v_stamp      text;
begin
  if p_action is null or p_action not in ('list', 'get', 'create', 'update', 'delete', 'upsert') then
    return app.api_error(400, 'invalid_request', 'Unknown action.');
  end if;
  v_take := app.api_key_check(p_token_sha256, p_object, v_write);
  if not (v_take ->> 'ok')::boolean then
    return v_take -> 'answer';
  end if;
  v_org := (v_take ->> 'org')::uuid;
  v_user := (v_take ->> 'user')::uuid;
  v_key := (v_take ->> 'key')::uuid;

  -- the request's own shape
  if p_action in ('get', 'update', 'delete') and p_id is null then
    return app.api_error(404, 'not_found', 'Not found.');
  end if;
  if p_action in ('create', 'update', 'upsert') then
    if v_body is null or jsonb_typeof(v_body) <> 'object' then
      return app.api_error(400, 'invalid_body', 'The body must be a JSON object.');
    end if;
    if p_action = 'upsert' then
      v_match := coalesce(v_body ->> 'match_on',
                          case when v_body ? 'external_id' then 'external_id' when v_body ? 'phone' then 'phone'
                               when v_body ? 'email' then 'email' end);
      v_body := v_body - 'match_on';
      if v_match is null or v_match not in ('external_id', 'phone', 'email') or nullif(btrim(v_body ->> v_match), '') is null then
        return app.api_error(422, 'match_missing', 'An upsert needs external_id, phone or email to match on.');
      end if;
    end if;
    select k into v_bad from jsonb_object_keys(v_body) k where not k = any(app.api_write_fields(p_object)) order by k limit 1;
    if v_bad is not null then
      return app.api_error(422, 'unknown_field', 'A field is unknown or cannot be written: ' || left(v_bad, 64));
    end if;
    if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') not in ('object') then
      return app.api_error(422, 'invalid_value', 'custom_fields must be an object.');
    end if;
    if v_body ? 'tag_ids' and jsonb_typeof(v_body -> 'tag_ids') not in ('array', 'null') then
      return app.api_error(422, 'invalid_value', 'tag_ids must be an array.');
    end if;
  end if;
  -- the lead's choice (DECISIONS, 7 December 2026): with the leads module off no lead is created (as a leads import,
  -- LEAD-08); reads, changes and the bin keep working
  if p_object = 'lead' and p_action in ('create', 'upsert') and not app.org_leads_enabled(v_org) then
    return app.api_error(403, 'module_off', 'The business has switched leads off.');
  end if;

  -- Idempotency-Key (writes): one answer per key and request for 24 hours. M4: only the outcome is kept (the record's id
  -- and the result, or the error body, which holds no personal data); a replay reads the record again as the member.
  if v_write and p_idem is not null then
    if p_idem !~ '^[!-~]{1,255}$' then
      return app.api_error(400, 'invalid_idempotency_key', 'Idempotency-Key is 1 to 255 printable ASCII characters.');
    end if;
    v_hash := encode(sha256(convert_to(jsonb_build_array(p_action, p_object, p_id, p_body)::text, 'UTF8')), 'hex');
    insert into app.api_idempotency (api_key_id, idem_key, organization_id, request_sha256)
    values (v_key, p_idem, v_org, v_hash)
    on conflict (api_key_id, idem_key) do nothing;
    select * into v_idem from app.api_idempotency i where i.api_key_id = v_key and i.idem_key = p_idem for update;
    if v_idem.created_at > now() - interval '24 hours' and v_idem.status is not null then
      if v_idem.request_sha256 <> v_hash then
        return app.api_error(409, 'idempotency_mismatch', 'This Idempotency-Key was used with a different request.');
      end if;
      v_replay := true;
      v_kept := v_idem.response;
      v_kept_at := v_idem.status;
    elsif v_idem.created_at <= now() - interval '24 hours' or v_idem.request_sha256 <> v_hash then
      -- an expired row (or one never answered) is taken over in place
      update app.api_idempotency i set request_sha256 = v_hash, status = null, response = null, created_at = now()
       where i.api_key_id = v_key and i.idem_key = p_idem;
    end if;
  end if;

  -- the work, as the member; lock waits are bounded (L5: a statement timeout cannot be armed from inside a running call)
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_lock := current_setting('lock_timeout', true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', v_user, 'role', 'authenticated', 'aal', 'aal2', 'crm_api_key', v_key)::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('lock_timeout', '3000', true);
  -- D1: the inner function this call runs, checked (app.api_inner_stamp: its catalogue row passes app.api_inner_ok, and
  -- that row's xmin) before the call and again after it; a function changed in between raises, so the whole work rolls
  -- back and its answer is discarded
  v_fn := case when v_replay or p_action = 'get' then 'app.api_as_get(uuid, text, uuid, text[])'::regprocedure
               when p_action = 'list' then 'app.api_as_list(uuid, text, jsonb, text[], text[])'::regprocedure
               else 'app.api_as_write(uuid, text, text, uuid, jsonb, text[], text)'::regprocedure end;
  v_stamp := app.api_inner_stamp(v_fn);
  begin
    if app.membership_role(v_org) is null then
      v_out := app.api_error(403, 'forbidden', 'The key''s member has no access to the business now.');
    elsif v_replay and v_kept ? 'error' then
      v_out := jsonb_build_object('status', v_kept_at, 'body', v_kept);
    elsif v_replay then
      v_id := (v_kept ->> 'id')::uuid;
      if v_kept ->> 'result' = 'deleted' then
        v_inner := jsonb_build_object('id', v_id, 'in_recycle_bin', true);
      elsif v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := coalesce(app.api_as_get(v_org, v_table, v_id, app.api_read_fields(p_object)), jsonb_build_object('id', v_id));
      end if;
      if v_out is null then
        v_out := jsonb_build_object('status', v_kept_at,
                                    'body', jsonb_build_object('data', v_inner, 'result', v_kept ->> 'result'));
      end if;
    elsif p_action = 'list' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_list(v_org, v_table, p_body, app.api_read_fields(p_object), app.api_filter_fields(p_object));
        v_out := jsonb_build_object('status', 200, 'body', v_inner);
      end if;
    elsif p_action = 'get' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_get(v_org, v_table, p_id, app.api_read_fields(p_object));
        v_out := case when v_inner is null then app.api_error(404, 'not_found', 'Not found.')
                      else jsonb_build_object('status', 200, 'body', jsonb_build_object('data', v_inner)) end;
      end if;
    else
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_write(v_org, v_table, p_action, p_id, v_body, app.api_read_fields(p_object), v_match);
        v_out := jsonb_build_object('status', (v_inner ->> 'status')::integer,
                                    'body', jsonb_build_object('data', v_inner -> 'data', 'result', v_inner ->> 'result'));
      end if;
    end if;
    if v_stamp is not null and app.api_inner_stamp(v_fn) is distinct from v_stamp then
      raise exception 'an inner API function changed during the call' using errcode = 'P0001', hint = 'api:inner_changed';
    end if;
  exception
    when query_canceled then
      v_out := app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'));
    when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_constraint = constraint_name;
      v_hint := nullif(v_hint, '');
      v_out := case
        when v_hint = 'api:inner_changed' then
          app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed')
        when v_hint = 'api:not_found' then app.api_error(404, 'not_found', 'Not found.')
        when v_hint = 'api:forbidden' or v_state = '42501' then
          app.api_error(403, 'forbidden', 'The key''s member may not do this.', nullif(v_hint, 'api:forbidden'))
        when v_hint = 'api:ambiguous_match' then app.api_error(409, 'ambiguous_match', 'More than one record matches.')
        when v_hint in ('api:invalid_sort', 'api:invalid_limit', 'api:invalid_filter', 'api:invalid_cursor') then
          app.api_error(400, substr(v_hint, 5), 'The request is not valid.')
        when v_state in ('55P03', '40P01', '40001') then
          app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'))
        -- L3: a clash of external_id says nothing about the other record
        when v_state = '23505' and v_constraint in ('leads_external_id_key', 'contacts_external_id_key') then
          app.api_error(409, 'conflict', 'A value must be unique.')
        when v_state = '23505' then app.api_error(409, 'conflict', 'A value must be unique.', v_hint)
        when v_hint like 'limit:%' then app.api_error(403, 'plan_limit', 'A limit of the business''s plan was reached.', v_hint)
        when v_hint like 'feature:%' then app.api_error(403, 'feature_off', 'The business''s plan does not include this.', v_hint)
        when v_state = 'P0001' or (v_state = '22023' and v_hint is not null) then
          app.api_error(422, 'rule_violation', 'A rule of the business refused the change.', v_hint)
        when v_state like '22%' or v_state like '23%' or v_state in ('42804') then
          app.api_error(422, 'invalid_value', 'A value is not valid.')
        else app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'sqlstate_' || coalesce(v_state, 'none'))
      end;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('lock_timeout', coalesce(v_lock, '0'), true);

  if v_write and p_idem is not null and not v_replay then
    -- only the outcome: the id and result, or an error body; an internal error is not kept (the key may be tried again)
    update app.api_idempotency i
       set status = case when (v_out ->> 'status')::integer < 500 then (v_out ->> 'status')::smallint end,
           response = case
             when (v_out ->> 'status')::integer >= 500 then null
             when v_out -> 'body' ? 'error' then v_out -> 'body'
             else jsonb_build_object('id', v_out -> 'body' -> 'data' ->> 'id', 'result', v_out -> 'body' ->> 'result') end
     where i.api_key_id = v_key and i.idem_key = p_idem;
  end if;
  v_out := v_out || jsonb_build_object('headers', coalesce(v_out -> 'headers', '{}'::jsonb)
                                     || case when v_replay then jsonb_build_object('Idempotent-Replayed', 'true') else '{}'::jsonb end);
  return v_out;
end;
$$;
revoke all on function app.api_call(text, text, text, uuid, jsonb, text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The public functions: one per action, service_role only (owner (633) א). p_token_sha256 is the hex SHA-256 of the
-- presented token; the token itself never reaches the database.
-- ----------------------------------------------------------------------------
create or replace function public.api_list(p_token_sha256 text, p_object text, p_params jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'list', null, coalesce(p_params, '{}'::jsonb), null);
end;
$$;

create or replace function public.api_get(p_token_sha256 text, p_object text, p_id uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'get', p_id, null, null);
end;
$$;

create or replace function public.api_create(p_token_sha256 text, p_object text, p_body jsonb, p_idempotency_key text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'create', null, p_body, p_idempotency_key);
end;
$$;

create or replace function public.api_update(p_token_sha256 text, p_object text, p_id uuid, p_body jsonb,
                                             p_idempotency_key text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'update', p_id, p_body, p_idempotency_key);
end;
$$;

create or replace function public.api_delete(p_token_sha256 text, p_object text, p_id uuid, p_idempotency_key text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'delete', p_id, null, p_idempotency_key);
end;
$$;

create or replace function public.api_upsert(p_token_sha256 text, p_object text, p_body jsonb, p_idempotency_key text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  return app.api_call(p_token_sha256, p_object, 'upsert', null, p_body, p_idempotency_key);
end;
$$;

revoke all on function public.api_list(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.api_get(text, text, uuid) from public, anon, authenticated;
revoke all on function public.api_create(text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.api_update(text, text, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.api_delete(text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.api_upsert(text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.api_list(text, text, jsonb) to service_role;
grant execute on function public.api_get(text, text, uuid) to service_role;
grant execute on function public.api_create(text, text, jsonb, text) to service_role;
grant execute on function public.api_update(text, text, uuid, jsonb, text) to service_role;
grant execute on function public.api_delete(text, text, uuid, text) to service_role;
grant execute on function public.api_upsert(text, text, jsonb, text) to service_role;

-- ----------------------------------------------------------------------------
-- The audit names the key (API-05): the member's own entries made under it (as IMP-04's audit_log_background)
-- ----------------------------------------------------------------------------
create or replace function app.audit_log_api() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claim text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'crm_api_key';
begin
  if v_claim is null or new.actor_id is null
     or v_claim !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  if exists (select 1 from public.api_keys k
              where k.id = v_claim::uuid and k.organization_id = new.organization_id
                and k.user_id = new.actor_id and new.actor_id = auth.uid() and k.revoked_at is null) then
    new.changes := coalesce(new.changes, '{}'::jsonb) || jsonb_build_object('api', jsonb_build_object('key_id', v_claim));
  end if;
  return new;
end;
$$;
revoke all on function app.audit_log_api() from public, anon, authenticated;
create or replace trigger audit_log_api before insert on public.audit_log
  for each row execute function app.audit_log_api();

-- ----------------------------------------------------------------------------
-- Idempotency keys older than 24 hours: removed by app.purge_api_idempotency (the hand-pasted _public_api_purge.sql);
-- until it exists the wrapper does nothing and old rows are only reused in place
-- ----------------------------------------------------------------------------
create or replace function app.run_api_idempotency_purge() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.purge_api_idempotency(integer)') is null then
    return 0;
  end if;
  execute 'select app.purge_api_idempotency($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_api_idempotency_purge() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-api-idempotency-purge', '57 * * * *', 'select app.run_api_idempotency_purge();');
  end if;
end;
$$;


-- ----------------------------------------------------------------------------
-- L1 (review of 7 December 2026): a call under an API key carries aal2 (owner (640) ב: using a key never asks for the
-- second step), which must not make a platform staff member's key a staff session. app.platform_role (021280's body)
-- answers nothing while the claims carry crm_api_key; app.require_platform and app.support_session read it. The other
-- aal2 readers are the member's own gates (app.membership_role, completeness_keys, session_verified, owner_sort_name),
-- which a key passes on purpose, and RPCs no key reaches.
-- ----------------------------------------------------------------------------
create or replace function app.platform_role() returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if nullif(current_setting('request.jwt.claims', true), '')::jsonb ? 'crm_api_key' then
    return null;
  end if;
  select s.role into v_role from app.platform_staff s
   where s.user_id = auth.uid()
     and coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'aal', '') = 'aal2';
  return v_role;
end;
$$;

-- ----------------------------------------------------------------------------
-- Owner (641) ב: app.guard_form (021237's body) asks webhook_intake instead of api for a webhook form
-- ----------------------------------------------------------------------------
create or replace function app.guard_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
  v_count bigint;
begin
  if new.kind = 'card' then
    if coalesce(current_setting('app.card_form', true), '') <> 'on' then
      raise exception 'a card form is made with its card' using errcode = 'P0001', hint = 'form:card';
    end if;
    return new;
  end if;
  if new.kind = 'widget' then
    if coalesce(current_setting('app.widget_form', true), '') <> 'on' then
      raise exception 'a widget form is made with its widget' using errcode = 'P0001', hint = 'form:widget';
    end if;
    return new;
  end if;
  -- CAP-11 (021180): a Meta Lead Ads form is made and changed with its meta_lead_forms row
  if new.kind = 'meta' then
    if coalesce(current_setting('app.meta_form', true), '') <> 'on' then
      raise exception 'a Meta form is made with its page settings' using errcode = 'P0001', hint = 'form:meta';
    end if;
    return new;
  end if;
  -- BIZ-01 (021237): the business page's contact form is made with the page
  if new.kind = 'page' then
    if coalesce(current_setting('app.page_form', true), '') <> 'on' then
      raise exception 'a business page form is made with its page' using errcode = 'P0001', hint = 'form:page';
    end if;
    return new;
  end if;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.kind = 'webhook' then
    if not app.org_has_feature(new.organization_id, 'webhook_intake') then
      raise exception 'webhooks are not included in this plan' using errcode = 'P0001', hint = 'feature:webhook_intake';
    end if;
    return new;
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_forms');
  if v_limit is not null then
    select count(*) into v_count from public.forms f
      where f.organization_id = new.organization_id and f.kind = 'form' and f.id <> new.id;
    if v_count + 1 > v_limit then
      raise exception 'plan limit reached (max_forms = %)', v_limit using errcode = 'P0001', hint = 'limit:max_forms';
    end if;
  end if;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- The landing page's price list offers the API now (capabilities.ts: api_access built) and the incoming lead webhook
-- (webhook_intake, owner (641) ב, built). 021442's body with 'webhook_intake' and 'api_access' added to the closed list after
-- 'orders'; nothing else changed (test 344 pins it).
-- ----------------------------------------------------------------------------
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
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
