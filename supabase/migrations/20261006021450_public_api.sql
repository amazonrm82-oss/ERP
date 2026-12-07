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
-- The key check, app.api_key_take (one place): unknown, revoked or expired key, a member who is not active (or left: the
-- key goes with the membership), a deleted business = 401 with no detail; a plan without api_access = 403; then the rate
-- limits (counted for every request of a live key); then an object not in the key's `objects` = 403, and for writes a
-- read-only key, a viewer, or a business that is not writable = 403. A business closed to the member (suspended or
-- cancelled, not the owner) answers 403 through app.membership_role. last_used_at is written at most once a minute.
-- Rate counters: one row per key (minute bucket) and one per business (business day in its time zone), reused in place,
-- so nothing ever needs deleting. Idempotency-Key (writes): kept 24 hours per key in app.api_idempotency; a replay of the
-- same request (SHA-256 of action, object, id and body) answers the stored result, a different request with the same key
-- answers 409; expired rows are reused in place and removed by the hand-pasted _public_api_purge.sql (pg_cron
-- crm-api-idempotency-purge through app.run_api_idempotency_purge, a no-op while it is missing). Logs hold ids only.
--
-- leads.external_id / contacts.external_id: nullable, 1..200 printable characters, unique per business (binned records
-- included), written by the API (and by a person through the column grant); upsert matches by it, by phone (phone_e164) or
-- by email, among the live records the member reads; two matches = 409.
-- No CORS: the API is for servers. Companies, deals, tasks, notes and products follow the same pattern in a later slice
-- (app.api_objects() then grows).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The plan keys (owner (635) א)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": { "max_api_requests_per_minute": 0, "max_api_requests_per_day": 0 }, "features": {} },
  "basic": { "limits": { "max_api_requests_per_minute": 0, "max_api_requests_per_day": 0 }, "features": {} },
  "pro": { "limits": { "max_api_requests_per_minute": 60, "max_api_requests_per_day": 10000 }, "features": {} },
  "business": { "limits": { "max_api_requests_per_minute": 300, "max_api_requests_per_day": 100000 }, "features": {} }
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
  if not pg_has_role(current_user, 'authenticated', 'MEMBER') then
    raise exception 'API-02: the migration role must be a member of authenticated (the inner API functions are owned by it)';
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
begin
  if v_op = 'upsert' then
    if p_match = 'external_id' then
      execute format('select array_agg(s.id) from (select t.id from public.%I t where t.organization_id = $1 and t.deleted_at is null
                        and t.external_id = $2 limit 2) s', p_table) into v_ids using p_org, v_body ->> 'external_id';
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
    execute format('insert into public.%1$I (organization_id%2$s) select $1%2$s from jsonb_populate_record(null::public.%1$I, $2) returning id',
                   p_table, coalesce(', ' || v_cols, ''))
      into v_id using p_org, v_body;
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
        into v_id using p_org, v_id;
      if v_id is null then
        raise exception 'not permitted' using errcode = 'P0001', hint = 'api:forbidden';
      end if;
      return jsonb_build_object('status', 200, 'data', jsonb_build_object('id', p_id, 'in_recycle_bin', true), 'result', 'deleted');
    end if;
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

  execute format(
    'select (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(t)) e where e.key = any($3))
       from public.%I t where t.organization_id = $1 and t.id = $2', p_table)
    into v_row using p_org, v_id, p_read_cols;
  return jsonb_build_object('status', v_status, 'data', coalesce(v_row, jsonb_build_object('id', v_id)), 'result', v_result);
end;
$$;

alter function app.api_as_list(uuid, text, jsonb, text[], text[]) owner to authenticated;
alter function app.api_as_get(uuid, text, uuid, text[]) owner to authenticated;
alter function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) owner to authenticated;
revoke all on function app.api_as_list(uuid, text, jsonb, text[], text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_get(uuid, text, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) from public, anon, authenticated, service_role;
grant execute on function app.api_as_list(uuid, text, jsonb, text[], text[]) to postgres;
grant execute on function app.api_as_get(uuid, text, uuid, text[]) to postgres;
grant execute on function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) to postgres;

-- ----------------------------------------------------------------------------
-- Answers
-- ----------------------------------------------------------------------------
-- {status, body, headers}: the route sends status, body and headers as they are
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
-- The rate limits (owner (635) א): per key and minute, per business and business day. Counted only when allowed.
-- Lock order: the key's minute row, then the business's day row.
-- ----------------------------------------------------------------------------
create or replace function app.api_rate_take(p_key uuid, p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_min_limit numeric := app.org_limit(p_org, 'max_api_requests_per_minute');
  v_day_limit numeric := app.org_limit(p_org, 'max_api_requests_per_day');
  v_minute    timestamptz := date_trunc('minute', now());
  v_tz        text;
  v_day       date;
  v_day_end   timestamptz;
  v_min_used  integer;
  v_day_used  integer;
  v_headers   jsonb;
  v_retry     integer;
begin
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_day := (now() at time zone v_tz)::date;
  v_day_end := (v_day + 1)::timestamp at time zone v_tz;

  insert into app.api_rate_minutes (api_key_id, organization_id, minute_start, used) values (p_key, p_org, v_minute, 0)
  on conflict (api_key_id) do nothing;
  select case when m.minute_start = v_minute then m.used else 0 end into v_min_used
    from app.api_rate_minutes m where m.api_key_id = p_key for update;
  insert into app.api_rate_days (organization_id, day, used) values (p_org, v_day, 0)
  on conflict (organization_id) do nothing;
  select case when d.day = v_day then d.used else 0 end into v_day_used
    from app.api_rate_days d where d.organization_id = p_org for update;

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
    return jsonb_build_object('ok', false, 'retry_after', v_retry, 'headers', v_headers || jsonb_build_object('Retry-After', v_retry::text));
  end if;
  update app.api_rate_minutes m set minute_start = v_minute, used = v_min_used + 1 where m.api_key_id = p_key;
  update app.api_rate_days d set day = v_day, used = v_day_used + 1 where d.organization_id = p_org;
  return jsonb_build_object('ok', true, 'headers', v_headers);
end;
$$;
revoke all on function app.api_rate_take(uuid, uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The key check (one place). Answers {ok, key, user, org, read_only, objects, role, headers} or {ok:false, answer}.
-- ----------------------------------------------------------------------------
create or replace function app.api_key_take(p_token_sha256 text, p_object text, p_write boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key    public.api_keys;
  v_member public.memberships;
  v_org    public.organizations;
  v_rate   jsonb;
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
  if not coalesce(app.org_has_feature(v_org.id, 'api_access'), false) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'plan_without_api', 'The business''s plan does not include the API.', 'feature:api_access'));
  end if;

  v_rate := app.api_rate_take(v_key.id, v_org.id);
  if not (v_rate ->> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(429, 'rate_limited', 'Too many requests. Try again after Retry-After seconds.', null, v_rate -> 'headers'));
  end if;
  if v_key.last_used_at is null or v_key.last_used_at < now() - interval '1 minute' then
    update public.api_keys k set last_used_at = now() where k.organization_id = v_key.organization_id and k.id = v_key.id;
  end if;

  if p_object is null or not p_object = any(app.api_objects()) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(404, 'unknown_object', 'This object is not served.', null, v_rate -> 'headers'));
  end if;
  if not p_object = any(v_key.objects) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'object_not_allowed', 'This key does not cover this object.', null, v_rate -> 'headers'));
  end if;
  if p_write then
    if v_key.read_only then
      return jsonb_build_object('ok', false, 'answer',
        app.api_error(403, 'read_only_key', 'This key may only read.', null, v_rate -> 'headers'));
    end if;
    if v_member.role = 'viewer' then
      return jsonb_build_object('ok', false, 'answer',
        app.api_error(403, 'forbidden', 'The key''s member may not write.', null, v_rate -> 'headers'));
    end if;
    if not app.org_writable(v_org.id) then
      return jsonb_build_object('ok', false, 'answer',
        app.api_error(403, 'business_read_only', 'The business cannot be changed now.', null, v_rate -> 'headers'));
    end if;
  end if;
  return jsonb_build_object('ok', true, 'key', v_key.id, 'user', v_key.user_id, 'org', v_org.id, 'headers', v_rate -> 'headers');
end;
$$;
revoke all on function app.api_key_take(text, text, boolean) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- One call: the key, the limits, the body's fields, the idempotency key, then the work as the member
-- ----------------------------------------------------------------------------
create or replace function app.api_call(
  p_token_sha256 text, p_object text, p_action text, p_id uuid, p_body jsonb, p_idem text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_write     boolean := p_action in ('create', 'update', 'delete', 'upsert');
  v_take      jsonb;
  v_headers   jsonb;
  v_org       uuid;
  v_user      uuid;
  v_key       uuid;
  v_table     text := app.api_table(p_object);
  v_body      jsonb := p_body;
  v_match     text;
  v_bad       text;
  v_hash      text;
  v_idem      record;
  v_out       jsonb;
  v_inner     jsonb;
  v_claims    text;
  v_sub       text;
  v_state     text;
  v_hint      text;
  v_constraint text;
begin
  if p_action is null or p_action not in ('list', 'get', 'create', 'update', 'delete', 'upsert') then
    return app.api_error(400, 'invalid_request', 'Unknown action.');
  end if;
  v_take := app.api_key_take(p_token_sha256, p_object, v_write);
  if not (v_take ->> 'ok')::boolean then
    return v_take -> 'answer';
  end if;
  v_headers := coalesce(v_take -> 'headers', '{}'::jsonb);
  v_org := (v_take ->> 'org')::uuid;
  v_user := (v_take ->> 'user')::uuid;
  v_key := (v_take ->> 'key')::uuid;

  -- the request's own shape
  if p_action in ('get', 'update', 'delete') and p_id is null then
    return app.api_error(404, 'not_found', 'Not found.', null, v_headers);
  end if;
  if p_action in ('create', 'update', 'upsert') then
    if v_body is null or jsonb_typeof(v_body) <> 'object' then
      return app.api_error(400, 'invalid_body', 'The body must be a JSON object.', null, v_headers);
    end if;
    if p_action = 'upsert' then
      v_match := coalesce(v_body ->> 'match_on',
                          case when v_body ? 'external_id' then 'external_id' when v_body ? 'phone' then 'phone'
                               when v_body ? 'email' then 'email' end);
      v_body := v_body - 'match_on';
      if v_match is null or v_match not in ('external_id', 'phone', 'email') or nullif(btrim(v_body ->> v_match), '') is null then
        return app.api_error(422, 'match_missing', 'An upsert needs external_id, phone or email to match on.', null, v_headers);
      end if;
    end if;
    select k into v_bad from jsonb_object_keys(v_body) k where not k = any(app.api_write_fields(p_object)) order by k limit 1;
    if v_bad is not null then
      return app.api_error(422, 'unknown_field', 'A field is unknown or cannot be written: ' || left(v_bad, 64), null, v_headers);
    end if;
    if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') not in ('object') then
      return app.api_error(422, 'invalid_value', 'custom_fields must be an object.', null, v_headers);
    end if;
    if v_body ? 'tag_ids' and jsonb_typeof(v_body -> 'tag_ids') not in ('array', 'null') then
      return app.api_error(422, 'invalid_value', 'tag_ids must be an array.', null, v_headers);
    end if;
  end if;

  -- Idempotency-Key (writes): one answer per key and request for 24 hours
  if v_write and p_idem is not null then
    if p_idem !~ '^[!-~]{1,255}$' then
      return app.api_error(400, 'invalid_idempotency_key', 'Idempotency-Key is 1 to 255 printable ASCII characters.', null, v_headers);
    end if;
    v_hash := encode(sha256(convert_to(jsonb_build_array(p_action, p_object, p_id, p_body)::text, 'UTF8')), 'hex');
    insert into app.api_idempotency (api_key_id, idem_key, organization_id, request_sha256)
    values (v_key, p_idem, v_org, v_hash)
    on conflict (api_key_id, idem_key) do nothing;
    select * into v_idem from app.api_idempotency i where i.api_key_id = v_key and i.idem_key = p_idem for update;
    if v_idem.created_at > now() - interval '24 hours' and v_idem.status is not null then
      if v_idem.request_sha256 <> v_hash then
        return app.api_error(409, 'idempotency_mismatch', 'This Idempotency-Key was used with a different request.', null, v_headers);
      end if;
      return jsonb_build_object('status', v_idem.status, 'body', v_idem.response,
                                'headers', v_headers || jsonb_build_object('Idempotent-Replayed', 'true'));
    end if;
    if v_idem.created_at <= now() - interval '24 hours' or v_idem.request_sha256 <> v_hash then
      -- an expired row (or one never answered) is taken over in place
      update app.api_idempotency i set request_sha256 = v_hash, status = null, response = null, created_at = now()
       where i.api_key_id = v_key and i.idem_key = p_idem;
    end if;
  end if;

  -- the work, as the member
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', v_user, 'role', 'authenticated', 'aal', 'aal2', 'crm_api_key', v_key)::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  begin
    -- a business closed to the member (suspended or cancelled; not the owner) gives the member no role
    if app.membership_role(v_org) is null then
      v_out := app.api_error(403, 'forbidden', 'The key''s member has no access to the business now.', null, v_headers);
    elsif p_action = 'list' then
      v_inner := app.api_as_list(v_org, v_table, p_body, app.api_read_fields(p_object), app.api_filter_fields(p_object));
      v_out := jsonb_build_object('status', 200, 'body', v_inner, 'headers', v_headers);
    elsif p_action = 'get' then
      v_inner := app.api_as_get(v_org, v_table, p_id, app.api_read_fields(p_object));
      v_out := case when v_inner is null then app.api_error(404, 'not_found', 'Not found.', null, v_headers)
                    else jsonb_build_object('status', 200, 'body', jsonb_build_object('data', v_inner), 'headers', v_headers) end;
    else
      v_inner := app.api_as_write(v_org, v_table, p_action, p_id, v_body, app.api_read_fields(p_object), v_match);
      v_out := jsonb_build_object('status', (v_inner ->> 'status')::integer,
                                  'body', jsonb_build_object('data', v_inner -> 'data', 'result', v_inner ->> 'result'),
                                  'headers', v_headers);
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_constraint = constraint_name;
    v_out := case
      when v_hint = 'api:not_found' then app.api_error(404, 'not_found', 'Not found.', null, v_headers)
      when v_hint = 'api:forbidden' or v_state = '42501' then
        app.api_error(403, 'forbidden', 'The key''s member may not do this.', nullif(v_hint, 'api:forbidden'), v_headers)
      when v_hint = 'api:ambiguous_match' then app.api_error(409, 'ambiguous_match', 'More than one record matches.', null, v_headers)
      when v_hint in ('api:invalid_sort', 'api:invalid_limit', 'api:invalid_filter', 'api:invalid_cursor') then
        app.api_error(400, substr(v_hint, 5), 'The request is not valid.', null, v_headers)
      when v_state = '23505' and v_constraint in ('leads_external_id_key', 'contacts_external_id_key') then
        app.api_error(409, 'duplicate_external_id', 'Another record of the business has this external_id.', null, v_headers)
      when v_state = '23505' then app.api_error(409, 'conflict', 'A value must be unique.', v_hint, v_headers)
      when v_hint like 'limit:%' then app.api_error(403, 'plan_limit', 'A limit of the business''s plan was reached.', v_hint, v_headers)
      when v_hint like 'feature:%' then app.api_error(403, 'feature_off', 'The business''s plan does not include this.', v_hint, v_headers)
      when v_state = 'P0001' or (v_state = '22023' and v_hint is not null) then
        app.api_error(422, 'rule_violation', 'A rule of the business refused the change.', v_hint, v_headers)
      when v_state like '22%' or v_state like '23%' or v_state in ('42804') then
        app.api_error(422, 'invalid_value', 'A value is not valid.', null, v_headers)
      else app.api_error(500, 'internal', 'Something went wrong.', null, v_headers)
    end;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);

  if v_write and p_idem is not null then
    -- an internal error is not kept: the same key may be tried again
    update app.api_idempotency i
       set status = case when (v_out ->> 'status')::integer < 500 then (v_out ->> 'status')::smallint end,
           response = case when (v_out ->> 'status')::integer < 500 then v_out -> 'body' end
     where i.api_key_id = v_key and i.idem_key = p_idem;
  end if;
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
-- The landing page's price list offers the API now (capabilities.ts: api_access built). 021442's body with 'api_access'
-- added to the closed list after 'orders'; nothing else changed (test 344 pins it).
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
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'api_access',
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
