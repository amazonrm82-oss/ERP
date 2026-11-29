-- =============================================================================
-- BRN-01: branches (a branch as an entity, display only; a branch field on leads, deals, meetings and documents)
-- =============================================================================
-- Wave 4. Owner, 26 November 2026, answer (527) ב with its exception: the new plan key `branches` is on only in the
-- business plan (personal, basic and pro off); the fallback (app.plan_key_defaults) is off. Mirrored by PLAN_VALUES /
-- PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file).
--
-- * public.branches: one branch of the business: name 1..80 (one line, unique per business ignoring case), address
--   (<= 300), phone (<= 30), weekly working hours in CAP-09's shape (app.working_hours_ok, null = none shown) and a
--   responsible person (`contact_user_id`, a member of the business: composite FK to memberships, on delete set null of
--   the column; an active member when a person names them, hint branch:contact). `is_active`. Display only: a branch
--   gives and takes no right anywhere. A managed list without defaults (a business's branches are its own, there is
--   nothing to suggest): every member reads; owners and admins of a writable business write; audited; at most 50 per
--   business (hint branches:max). A person's insert, change or switch-on needs the key (hint feature:branches); switching
--   a branch off (nothing else changed) and removing one never do (the safe side, as SGN-01's templates).
-- * public.member_default_branches: a member's default branch (one row per member). Every member reads; the member
--   themselves or an owner/admin of a writable business writes; audited. Setting or changing it needs the key and an
--   active branch (hint branch:inactive); removing it never does. Cascades with the membership and the branch.
-- * branch_id on leads, deals, meetings and accounting_documents: composite FK (organization_id, branch_id) to the
--   branch, on delete set null of the column (removing a branch leaves its records without one), a full index each
--   (test 130). Column grants: insert and update on leads, deals and meetings; insert only on accounting_documents (a
--   recorded document does not change; its branch is set when it is recorded).
-- * The pick (app.branch_pick_check, invoker: current_user tells a person's write from a server write): a person's new or
--   changed non-null branch needs the key (feature:branches) and an active branch (branch:inactive); clearing never
--   does; server writes are not judged. Without the key, existing values stay readable and removable; nothing new is set.
-- * The default (app.branch_default_fill, definer, BEFORE INSERT, named to run after the default-owner triggers): a new
--   row without a branch, while the business has the key, takes the default branch of its owner (owner_id on leads,
--   deals and meetings), else of the person writing (auth.uid()), only while that branch is active. Imports and server
--   inserts with an owner are filled the same way.
-- * Conversion (trigger leads_convert_branch, definer, after converted_at is first set): the deal the conversion made in
--   this transaction (created_at = now()) takes the lead's branch when the lead has one.
-- * Card layout: 'branch_id' joins the built-in keys of lead and deal (app.card_layout_builtin_keys, 021133's body plus
--   the key; = CARD_LAYOUT_BUILT_IN, test 99).
-- * app.plan_key_defaults and public.plans_public: 021401's bodies plus 'branches' (after 'computed_fields'; test 344's pin
--   updated).
-- * public.accounting_document_record: 021104's body plus the optional branch_id.
-- Nullable columns: app.sample_row() needs nothing (0121). Merge picks unchanged (app.merge_columns is shared ground;
-- follow-up). Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The plan key: business only (owner (527) ב, the exception for branches)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "branches": false } },
  "basic": { "limits": {}, "features": { "branches": false } },
  "pro": { "limits": {}, "features": { "branches": false } },
  "business": { "limits": {}, "features": { "branches": true } }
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
   set features = jsonb_build_object('branches', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'branches');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021401's body plus branches)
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
    "branches": false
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
-- The branches
-- ----------------------------------------------------------------------------
create table if not exists public.branches (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  address         text check (address is null or (char_length(address) between 1 and 300 and address !~ '[[:cntrl:]]')),
  phone           text check (phone is null or (char_length(phone) between 1 and 30 and phone !~ '[[:cntrl:]]')),
  working_hours   jsonb check (app.working_hours_ok(working_hours)),
  contact_user_id uuid,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'branches_contact_user_fkey' and conrelid = 'public.branches'::regclass) then
    alter table public.branches add constraint branches_contact_user_fkey
      foreign key (organization_id, contact_user_id) references public.memberships (organization_id, user_id)
      on delete set null (contact_user_id);
  end if;
end;
$$;

create unique index if not exists branches_org_name_key on public.branches (organization_id, lower(name));
create index if not exists branches_contact_user_idx on public.branches (organization_id, contact_user_id);

comment on table public.branches is
  'BRN-01: a branch of the business (display only, no rights); managed by owners and admins; plan key branches';

alter table public.branches enable row level security;
revoke all on public.branches from anon, authenticated;
grant select, delete on public.branches to authenticated;
grant insert (organization_id, name, address, phone, working_hours, contact_user_id, is_active) on public.branches to authenticated;
grant update (name, address, phone, working_hours, contact_user_id, is_active) on public.branches to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'branches' and policyname = 'branches_select') then
    create policy branches_select on public.branches for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'branches' and policyname = 'branches_insert') then
    create policy branches_insert on public.branches for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'branches' and policyname = 'branches_update') then
    create policy branches_update on public.branches for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'branches' and policyname = 'branches_delete') then
    create policy branches_delete on public.branches for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger branches_touch before update on public.branches
  for each row execute function app.touch_row();
create or replace trigger branches_audit after insert or update or delete on public.branches
  for each row execute function app.audit_row();

-- The plan key, the cap and the responsible person (definer: it counts the business's rows and reads memberships)
create or replace function app.branches_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- a person needs the key to add, change or switch on a branch; switching one OFF (nothing else changed) and removing
  -- one never do (the safe side)
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'branches'), false)
     and not (tg_op = 'UPDATE'
              and old.is_active and not new.is_active
              and row(new.name, new.address, new.phone, new.working_hours, new.contact_user_id)
                  is not distinct from row(old.name, old.address, old.phone, old.working_hours, old.contact_user_id)) then
    raise exception 'branches are not in the plan' using errcode = 'P0001', hint = 'feature:branches';
  end if;
  -- the responsible person: an active member when a person names them (a later suspension keeps the stored value)
  if auth.uid() is not null and new.contact_user_id is not null
     and (tg_op = 'INSERT' or new.contact_user_id is distinct from old.contact_user_id)
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.contact_user_id
                        and m.status = 'active') then
    raise exception 'the responsible person is not an active member' using errcode = 'P0001', hint = 'branch:contact';
  end if;
  if tg_op = 'INSERT' then
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('branches:' || new.organization_id::text, 0));
    if (select count(*) from public.branches b where b.organization_id = new.organization_id) >= 50 then
      raise exception 'too many branches' using errcode = 'P0001', hint = 'branches:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.branches_guard() from public, anon, authenticated;
create or replace trigger branches_guard before insert or update on public.branches
  for each row execute function app.branches_guard();

-- ----------------------------------------------------------------------------
-- A member's default branch
-- ----------------------------------------------------------------------------
create table if not exists public.member_default_branches (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null,
  branch_id       uuid not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id),
  constraint member_default_branches_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade,
  constraint member_default_branches_branch_fkey foreign key (organization_id, branch_id)
    references public.branches (organization_id, id) on delete cascade
);
create index if not exists member_default_branches_branch_idx on public.member_default_branches (organization_id, branch_id);

comment on table public.member_default_branches is
  'BRN-01: the branch a member''s new leads, deals, meetings and documents start with (display only)';

alter table public.member_default_branches enable row level security;
revoke all on public.member_default_branches from anon, authenticated;
grant select, delete on public.member_default_branches to authenticated;
grant insert (organization_id, user_id, branch_id) on public.member_default_branches to authenticated;
grant update (branch_id) on public.member_default_branches to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_default_branches' and policyname = 'member_default_branches_select') then
    create policy member_default_branches_select on public.member_default_branches for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_default_branches' and policyname = 'member_default_branches_insert') then
    create policy member_default_branches_insert on public.member_default_branches for insert to authenticated
      with check (app.org_writable(organization_id)
                  and (app.is_admin(organization_id) or (user_id = auth.uid() and app.is_member(organization_id))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_default_branches' and policyname = 'member_default_branches_update') then
    create policy member_default_branches_update on public.member_default_branches for update to authenticated
      using (app.org_writable(organization_id)
             and (app.is_admin(organization_id) or (user_id = auth.uid() and app.is_member(organization_id))))
      with check (app.org_writable(organization_id)
                  and (app.is_admin(organization_id) or (user_id = auth.uid() and app.is_member(organization_id))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'member_default_branches' and policyname = 'member_default_branches_delete') then
    create policy member_default_branches_delete on public.member_default_branches for delete to authenticated
      using (app.org_writable(organization_id)
             and (app.is_admin(organization_id) or (user_id = auth.uid() and app.is_member(organization_id))));
  end if;
end;
$$;

create or replace trigger member_default_branches_touch before update on public.member_default_branches
  for each row execute function app.touch_row();
create or replace trigger member_default_branches_audit after insert or update or delete on public.member_default_branches
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The branch field on leads, deals, meetings and documents
-- ----------------------------------------------------------------------------
alter table public.leads add column if not exists branch_id uuid;
alter table public.deals add column if not exists branch_id uuid;
alter table public.meetings add column if not exists branch_id uuid;
alter table public.accounting_documents add column if not exists branch_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_branch_fkey' and conrelid = 'public.leads'::regclass) then
    alter table public.leads add constraint leads_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deals_branch_fkey' and conrelid = 'public.deals'::regclass) then
    alter table public.deals add constraint deals_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'meetings_branch_fkey' and conrelid = 'public.meetings'::regclass) then
    alter table public.meetings add constraint meetings_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'accounting_documents_branch_fkey' and conrelid = 'public.accounting_documents'::regclass) then
    alter table public.accounting_documents add constraint accounting_documents_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id) not valid;
  end if;
end;
$$;

create index if not exists leads_branch_idx on public.leads (organization_id, branch_id);
create index if not exists deals_branch_idx on public.deals (organization_id, branch_id);
create index if not exists meetings_branch_idx on public.meetings (organization_id, branch_id);
create index if not exists accounting_documents_branch_idx on public.accounting_documents (organization_id, branch_id);

comment on column public.leads.branch_id is 'BRN-01: the branch (display only); removing the branch clears it';
comment on column public.deals.branch_id is 'BRN-01: the branch (display only); removing the branch clears it';
comment on column public.meetings.branch_id is 'BRN-01: the branch (display only); removing the branch clears it';
comment on column public.accounting_documents.branch_id is 'BRN-01: the branch, set when the document is recorded (display only)';

grant insert (branch_id), update (branch_id) on public.leads to authenticated;
grant insert (branch_id), update (branch_id) on public.deals to authenticated;
grant insert (branch_id), update (branch_id) on public.meetings to authenticated;
grant insert (branch_id) on public.accounting_documents to authenticated;

-- A person's pick: the key and an active branch (invoker on purpose: current_user tells a person's write from a server
-- write; the branch is read under the writer's RLS, so another business's branch reads as missing; the composite FK
-- holds it to the row's own business anyway). Every table it fires on has a branch_id column.
create or replace function app.branch_pick_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain 42501, never a hint about another business's plan or branches (RVW-23)
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if current_user <> 'authenticated' or new.branch_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.branch_id is not distinct from old.branch_id then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
    raise exception 'branches are not in the plan' using errcode = 'P0001', hint = 'feature:branches';
  end if;
  if not exists (select 1 from public.branches b
                  where b.organization_id = new.organization_id and b.id = new.branch_id and b.is_active) then
    raise exception 'the branch is not in use' using errcode = 'P0001', hint = 'branch:inactive';
  end if;
  return new;
end;
$$;
revoke all on function app.branch_pick_check() from public, anon;
grant execute on function app.branch_pick_check() to authenticated;

-- The default on insert (definer: it reads the defaults of the row's owner, whoever writes). Generic over to_jsonb, so
-- a table without owner_id (accounting_documents) takes the writer's default.
create or replace function app.branch_default_fill() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_user uuid;
  v_branch uuid;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.branch_id is not null or not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
    return new;
  end if;
  v_row := to_jsonb(new);
  v_user := coalesce(nullif(v_row ->> 'owner_id', '')::uuid, auth.uid());
  if v_user is null then
    return new;
  end if;
  select d.branch_id into v_branch
    from public.member_default_branches d
    join public.branches b on b.organization_id = d.organization_id and b.id = d.branch_id
   where d.organization_id = new.organization_id and d.user_id = v_user and b.is_active;
  if v_branch is not null then
    new.branch_id := v_branch;
  end if;
  return new;
end;
$$;
revoke all on function app.branch_default_fill() from public, anon, authenticated;

create or replace trigger leads_zz_branch_default before insert on public.leads
  for each row execute function app.branch_default_fill();
create or replace trigger deals_zz_branch_default before insert on public.deals
  for each row execute function app.branch_default_fill();
create or replace trigger meetings_zz_branch_default before insert on public.meetings
  for each row execute function app.branch_default_fill();
create or replace trigger accounting_documents_zz_branch_default before insert on public.accounting_documents
  for each row execute function app.branch_default_fill();

create or replace trigger leads_zz_branch_pick before insert or update of branch_id on public.leads
  for each row execute function app.branch_pick_check();
create or replace trigger deals_zz_branch_pick before insert or update of branch_id on public.deals
  for each row execute function app.branch_pick_check();
create or replace trigger meetings_zz_branch_pick before insert or update of branch_id on public.meetings
  for each row execute function app.branch_pick_check();
create or replace trigger accounting_documents_zz_branch_pick before insert or update of branch_id on public.accounting_documents
  for each row execute function app.branch_pick_check();

-- The member's default: the key and an active branch for a person's new or changed default (removal never asks)
create or replace function app.member_default_branches_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and (tg_op = 'INSERT' or new.branch_id is distinct from old.branch_id) then
    if not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
      raise exception 'branches are not in the plan' using errcode = 'P0001', hint = 'feature:branches';
    end if;
    if not exists (select 1 from public.branches b
                    where b.organization_id = new.organization_id and b.id = new.branch_id and b.is_active) then
      raise exception 'the branch is not in use' using errcode = 'P0001', hint = 'branch:inactive';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.member_default_branches_check() from public, anon, authenticated;
create or replace trigger member_default_branches_check before insert or update on public.member_default_branches
  for each row execute function app.member_default_branches_check();

-- ----------------------------------------------------------------------------
-- Conversion: the new deal takes the lead's branch
-- ----------------------------------------------------------------------------
create or replace function app.convert_branch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.branch_id is null or new.converted_deal_id is null then
    return new;
  end if;
  -- only the deal this conversion made (in this transaction), and only while the branch is in use
  update public.deals d
     set branch_id = new.branch_id
   where d.organization_id = new.organization_id and d.id = new.converted_deal_id
     and d.created_at = now() and d.branch_id is distinct from new.branch_id
     and exists (select 1 from public.branches b
                  where b.organization_id = new.organization_id and b.id = new.branch_id and b.is_active);
  return new;
end;
$$;
revoke all on function app.convert_branch() from public, anon, authenticated;
create or replace trigger leads_convert_branch after update of converted_at on public.leads
  for each row
  when (old.converted_at is null and new.converted_at is not null)
  execute function app.convert_branch();

-- ----------------------------------------------------------------------------
-- Card layout: 021133's body plus 'branch_id' on leads and deals (= CARD_LAYOUT_BUILT_IN)
-- ----------------------------------------------------------------------------
create or replace function app.card_layout_builtin_keys(p_type text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then array['full_name', 'phone', 'email', 'company_name', 'source_id', 'requested_product_id',
                           'preferred_channel', 'preferred_locale', 'gender', 'owner_id', 'branch_id', 'budget', 'last_contacted_at', 'created_at', 'disqualify_reason']
    when 'contact' then array['full_name', 'phone', 'email', 'job_title', 'company_id', 'type', 'birth_date',
                              'preferred_locale', 'preferred_channel', 'gender', 'source_id', 'owner_id', 'created_at']
    when 'company' then array['type', 'parent_company_id', 'country', 'tax_id', 'industry', 'phone', 'email',
                              'website', 'city', 'address_line', 'owner_id', 'created_at']
    when 'deal' then array['amount', 'contact_id', 'company_id', 'expected_close_date', 'recurring_kind',
                           'recurring_amount', 'recurring_start', 'renewal_date', 'closed_at', 'lost_reason',
                           'competitor', 'owner_id', 'branch_id', 'created_at']
    else array[]::text[]
  end
$$;
revoke all on function app.card_layout_builtin_keys(text) from public, anon;
grant execute on function app.card_layout_builtin_keys(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.plans_public: 021401's body plus 'branches' (a built capability of PLAN_CAPABILITIES, after
-- 'computed_fields'); nothing else changed (no new field, table, argument or grant)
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
              'booking_page', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders',
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'branches', 'view_seats', 'remove_built_with'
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

-- anon and authenticated only (owner, 11 November 2026), as before; test 01 names it beside health_check
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- public.accounting_document_record: 021104's body plus the optional `branch_id` of the document (invoker, as before;
-- the pick is judged by the trigger). Nothing else changed.
-- ----------------------------------------------------------------------------
create or replace function public.accounting_document_record(p_org uuid, p_document jsonb, p_lines jsonb)
returns uuid
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_document is null or jsonb_typeof(p_document) <> 'object'
     or (p_lines is not null and jsonb_typeof(p_lines) <> 'array') then
    raise exception 'a document is an object and its lines an array' using errcode = '22023';
  end if;
  if coalesce(jsonb_array_length(p_lines), 0) > 200 then
    raise exception 'a document has at most 200 lines' using errcode = 'P0001', hint = 'document_lines:max';
  end if;
  insert into public.accounting_documents
    (organization_id, deal_id, contact_id, order_id, quote_id, original_document_id, doc_type, number, doc_date,
     amount_agorot, due_date, allocation_number, net_agorot, vat_agorot, vat_rate_bp, branch_id)
  values
    (p_org,
     (p_document ->> 'deal_id')::uuid,
     (p_document ->> 'contact_id')::uuid,
     (p_document ->> 'order_id')::uuid,
     (p_document ->> 'quote_id')::uuid,
     (p_document ->> 'original_document_id')::uuid,
     p_document ->> 'doc_type',
     p_document ->> 'number',
     coalesce((p_document ->> 'doc_date')::date,
              (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date),
     (p_document ->> 'amount_agorot')::bigint,
     (p_document ->> 'due_date')::date,
     p_document ->> 'allocation_number',
     (p_document ->> 'net_agorot')::bigint,
     (p_document ->> 'vat_agorot')::bigint,
     (p_document ->> 'vat_rate_bp')::integer,
     -- BRN-01: the branch (judged by app.branch_pick_check; none = the writer's default branch)
     (p_document ->> 'branch_id')::uuid)
  returning id into v_id;
  insert into public.accounting_document_lines
    (organization_id, document_id, position, description, quantity, unit_price_agorot, discount_agorot, vat_exempt)
  select p_org, v_id, x.n::integer,
         coalesce(x.line ->> 'description', ''),
         coalesce((x.line ->> 'quantity')::numeric, 1),
         coalesce((x.line ->> 'unit_price_agorot')::bigint, 0),
         coalesce((x.line ->> 'discount_agorot')::bigint, 0),
         coalesce((x.line ->> 'vat_exempt')::boolean, false)
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as x(line, n)
   order by x.n;
  return v_id;
end;
$$;
revoke all on function public.accounting_document_record(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.accounting_document_record(uuid, jsonb, jsonb) to authenticated;
