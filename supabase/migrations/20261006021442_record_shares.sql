-- =============================================================================
-- REC-12 (PRM-04's first half): sharing one record with one user, as a viewer or an editor
-- =============================================================================
-- Wave 4. Owner, 30 November 2026: (584) ב only owners, admins and team managers share; (585) א a shared editor edits only,
-- no deleting and no change of owner; (586) ב a share may end on a date; (587) ב pro and up: a NEW plan key
-- `record_sharing` (pro and business on, personal and basic off; the fallback, app.plan_key_defaults, off). Mirrored by
-- PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file).
--
-- * public.record_shares: one lead, contact, company or deal (exactly one; composite FKs, cascade with the record) shared
--   with one member (composite FK to memberships, cascade) at a level (view | edit), with an optional last day `ends_on`
--   (inclusive, the business's day). Who shares (app.can_share_record): owners and admins, and a manager by role for a
--   record they may edit (app.can_edit_record: their own and their teams' records). The record must be one the sharer
--   reads under their own rules (the policy reads it under RLS). Rows are read by owners and admins, by whoever may share
--   the record, and by the member it is shared with. Audited. 2,000 shares per business (hint record_shares:max), 50 per
--   record (record_shares:record_max). A person's new or changed share needs the key (feature:record_sharing); removing one
--   never does. The member must be active (record_share:member), not the sharer (record_share:self), and an editor share
--   needs a member who writes (not a viewer, record_share:viewer_edit); `ends_on` today or later (record_share:ends_on).
-- * Sharing WIDENS (that is its purpose), so it is the one permissive addition: <table>_shared_select (view or edit) and
--   <table>_shared_update (edit) on leads, contacts, companies and deals, over app.my_shares(object, level), one set per
--   statement (the 021280 pattern), behind one cheap first question (app.my_shares_any, an initplan). A share counts
--   only while: the business holds the key, the share has not ended, the
--   member has a role there (app.membership_role: active, the two-step rule, the closed-business rule), and, for edit, the
--   member may write (app.can_write). Without the key a share gives nothing (the safe side) and can only be removed.
-- * The restrictive limits stay hard limits: PRM-03's custom role and PRM-04's pipeline rules are ANDed with every policy,
--   a share included, so a share never lets a member past their custom role or a pipeline they may not see.
-- * (585) א: a member who edits a record only through a share cannot change its owner or team, or move it to or from the
--   recycle bin (trigger <table>_share_guard, invoker, a person's write only; hint record_share:edit_only). Purging stays
--   with admins.
-- * Review fixes: the guard also requires the new row to pass the base rule (H1); a share is refused for a member who
--   already edits the record (owner/admin, or its owner; hint record_share:already_edits); the sharer must hold the edit
--   scope of their own custom role and the pipeline rule for the record (M2, app.my_record_edit_ok).
-- * Owner (629) ב: the member a record is shared with gets a bell notice, new mutable kind `record_shared`.
-- * Children that read their record under the caller's RLS (activities, files, deal lines, quotes ...) follow the share by
--   themselves. Not shared: tasks.
-- * public.plans_public: 021437's body plus 'record_sharing' (after 'custom_roles'; test 344's pin rechecked).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The plan key: pro and up (owner (587) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "record_sharing": false } },
  "basic": { "limits": {}, "features": { "record_sharing": false } },
  "pro": { "limits": {}, "features": { "record_sharing": true } },
  "business": { "limits": {}, "features": { "record_sharing": true } }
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
   set features = jsonb_build_object('record_sharing', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'record_sharing');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021421's body plus record_sharing)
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
    "record_sharing": false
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
-- The shares
-- ----------------------------------------------------------------------------
create table if not exists public.record_shares (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid,
  contact_id      uuid,
  company_id      uuid,
  deal_id         uuid,
  user_id         uuid not null,
  level           text not null check (level in ('view', 'edit')),
  ends_on         date,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint record_shares_one_record check (num_nonnulls(lead_id, contact_id, company_id, deal_id) = 1),
  constraint record_shares_lead_fkey foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade,
  constraint record_shares_contact_fkey foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  constraint record_shares_company_fkey foreign key (organization_id, company_id) references public.companies (organization_id, id) on delete cascade,
  constraint record_shares_deal_fkey foreign key (organization_id, deal_id) references public.deals (organization_id, id) on delete cascade,
  constraint record_shares_member_fkey foreign key (organization_id, user_id) references public.memberships (organization_id, user_id) on delete cascade
);
create unique index if not exists record_shares_record_user_key
  on public.record_shares (organization_id, user_id, coalesce(lead_id, contact_id, company_id, deal_id));
create index if not exists record_shares_lead_idx on public.record_shares (organization_id, lead_id);
create index if not exists record_shares_contact_idx on public.record_shares (organization_id, contact_id);
create index if not exists record_shares_company_idx on public.record_shares (organization_id, company_id);
create index if not exists record_shares_deal_idx on public.record_shares (organization_id, deal_id);
create index if not exists record_shares_user_idx on public.record_shares (organization_id, user_id);
create index if not exists record_shares_user_only_idx on public.record_shares (user_id);

comment on table public.record_shares is
  'REC-12: one record shared with one member as viewer or editor, optionally until a day; plan key record_sharing';

alter table public.record_shares enable row level security;
revoke all on public.record_shares from anon, authenticated;
grant select, delete on public.record_shares to authenticated;
grant insert (organization_id, lead_id, contact_id, company_id, deal_id, user_id, level, ends_on) on public.record_shares to authenticated;
grant update (level, ends_on) on public.record_shares to authenticated;

-- Who shares a record (584 ב): owners and admins; a manager by role for a record they may edit
create or replace function app.can_share_record(p_org uuid, p_owner uuid, p_team uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.membership_role(p_org);
begin
  if v_role is null or not app.org_writable(p_org) then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  return v_role = 'manager' and app.can_edit_record(p_org, p_owner, p_team);
end;
$$;
revoke all on function app.can_share_record(uuid, uuid, uuid) from public, anon;
grant execute on function app.can_share_record(uuid, uuid, uuid) to authenticated, service_role;

-- The record of a share, read under the CALLER's RLS (invoker): it exists, is live and the caller may share it
create or replace function app.record_share_target_ok(p_org uuid, p_lead uuid, p_contact uuid, p_company uuid, p_deal uuid) returns boolean
language sql stable
set search_path = ''
as $$
  select case
    when p_lead is not null then exists (select 1 from public.leads r where r.organization_id = p_org and r.id = p_lead
                                          and r.deleted_at is null and app.can_share_record(r.organization_id, r.owner_id, r.team_id)
                                          and app.my_record_edit_ok(r.organization_id, 'lead', r.owner_id, r.team_id, r.created_by, null))
    when p_contact is not null then exists (select 1 from public.contacts r where r.organization_id = p_org and r.id = p_contact
                                          and r.deleted_at is null and app.can_share_record(r.organization_id, r.owner_id, r.team_id)
                                          and app.my_record_edit_ok(r.organization_id, 'contact', r.owner_id, r.team_id, r.created_by, null))
    when p_company is not null then exists (select 1 from public.companies r where r.organization_id = p_org and r.id = p_company
                                          and r.deleted_at is null and app.can_share_record(r.organization_id, r.owner_id, r.team_id)
                                          and app.my_record_edit_ok(r.organization_id, 'company', r.owner_id, r.team_id, r.created_by, null))
    when p_deal is not null then exists (select 1 from public.deals r where r.organization_id = p_org and r.id = p_deal
                                          and r.deleted_at is null and app.can_share_record(r.organization_id, r.owner_id, r.team_id)
                                          and app.my_record_edit_ok(r.organization_id, 'deal', r.owner_id, r.team_id, r.created_by, r.pipeline_id))
    else false end
$$;
revoke all on function app.record_share_target_ok(uuid, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.record_share_target_ok(uuid, uuid, uuid, uuid, uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'record_shares' and policyname = 'record_shares_select') then
    create policy record_shares_select on public.record_shares for select to authenticated
      using (app.is_admin(organization_id)
             or (user_id = (select auth.uid()) and app.is_member(organization_id))
             or app.record_share_target_ok(organization_id, lead_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'record_shares' and policyname = 'record_shares_insert') then
    create policy record_shares_insert on public.record_shares for insert to authenticated
      with check (app.record_share_target_ok(organization_id, lead_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'record_shares' and policyname = 'record_shares_update') then
    create policy record_shares_update on public.record_shares for update to authenticated
      using (app.record_share_target_ok(organization_id, lead_id, contact_id, company_id, deal_id))
      with check (app.record_share_target_ok(organization_id, lead_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'record_shares' and policyname = 'record_shares_delete') then
    -- the member it is shared with may also leave it
    create policy record_shares_delete on public.record_shares for delete to authenticated
      using (app.record_share_target_ok(organization_id, lead_id, contact_id, company_id, deal_id)
             or (user_id = (select auth.uid()) and app.is_member(organization_id)));
  end if;
end;
$$;

create or replace trigger record_shares_touch before update on public.record_shares
  for each row execute function app.touch_row();
create or replace trigger record_shares_audit after insert or update or delete on public.record_shares
  for each row execute function app.audit_row();

-- The key, the member, the level, the day and the caps (definer: it reads memberships and counts the business's rows)
create or replace function app.record_shares_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
begin
  -- RVW-23: an outsider, or a member who may not share this record, gets RLS's plain 42501 and learns nothing more
  if auth.uid() is not null
     and (not app.is_member(new.organization_id)
          or not app.record_share_target_ok(new.organization_id, new.lead_id, new.contact_id, new.company_id, new.deal_id)) then
    return new;
  end if;
  if auth.uid() is null then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'record_sharing'), false) then
    raise exception 'record sharing is not in the plan' using errcode = 'P0001', hint = 'feature:record_sharing';
  end if;
  if tg_op = 'INSERT' and new.user_id = auth.uid() then
    raise exception 'a record is not shared with oneself' using errcode = 'P0001', hint = 'record_share:self';
  end if;
  select * into v_member from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.user_id;
  if not found or v_member.status <> 'active' then
    raise exception 'the member is not active' using errcode = 'P0001', hint = 'record_share:member';
  end if;
  -- a member who already edits the record by role or by owning it gets nothing from a share (review, H1)
  if tg_op = 'INSERT'
     and (v_member.role in ('owner', 'admin')
          or exists (select 1 from public.leads r where new.lead_id is not null and r.organization_id = new.organization_id and r.id = new.lead_id and r.owner_id = new.user_id)
          or exists (select 1 from public.contacts r where new.contact_id is not null and r.organization_id = new.organization_id and r.id = new.contact_id and r.owner_id = new.user_id)
          or exists (select 1 from public.companies r where new.company_id is not null and r.organization_id = new.organization_id and r.id = new.company_id and r.owner_id = new.user_id)
          or exists (select 1 from public.deals r where new.deal_id is not null and r.organization_id = new.organization_id and r.id = new.deal_id and r.owner_id = new.user_id)) then
    raise exception 'the member already edits the record' using errcode = 'P0001', hint = 'record_share:already_edits';
  end if;
  -- review LOW-1: the member's own custom role or a pipeline rule hides the record from them (the share would give
  -- nothing, and its notice would tell them the record's name)
  if tg_op = 'INSERT'
     and (exists (select 1 from public.leads r where new.lead_id is not null and r.organization_id = new.organization_id and r.id = new.lead_id
                    and not app.user_role_scope_covers(r.organization_id, new.user_id, 'lead', 'view', r.owner_id, r.team_id, r.created_by))
          or exists (select 1 from public.contacts r where new.contact_id is not null and r.organization_id = new.organization_id and r.id = new.contact_id
                       and not app.user_role_scope_covers(r.organization_id, new.user_id, 'contact', 'view', r.owner_id, r.team_id, r.created_by))
          or exists (select 1 from public.companies r where new.company_id is not null and r.organization_id = new.organization_id and r.id = new.company_id
                       and not app.user_role_scope_covers(r.organization_id, new.user_id, 'company', 'view', r.owner_id, r.team_id, r.created_by))
          or exists (select 1 from public.deals r where new.deal_id is not null and r.organization_id = new.organization_id and r.id = new.deal_id
                       and (not app.user_role_scope_covers(r.organization_id, new.user_id, 'deal', 'view', r.owner_id, r.team_id, r.created_by)
                            or app.user_pipeline_hidden(r.organization_id, new.user_id, r.pipeline_id)))) then
    raise exception 'the member''s role or a pipeline rule hides the record' using errcode = 'P0001', hint = 'record_share:recipient_hidden';
  end if;
  if new.level = 'edit' and v_member.role = 'viewer' then
    raise exception 'a viewer cannot edit' using errcode = 'P0001', hint = 'record_share:viewer_edit';
  end if;
  if new.ends_on is not null and (tg_op = 'INSERT' or new.ends_on is distinct from old.ends_on)
     and new.ends_on < app.org_zone_today(new.organization_id) then
    raise exception 'the last day has passed' using errcode = 'P0001', hint = 'record_share:ends_on';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('record_shares:' || new.organization_id::text, 0));
    if (select count(*) from public.record_shares s where s.organization_id = new.organization_id) >= 2000 then
      raise exception 'too many shares' using errcode = 'P0001', hint = 'record_shares:max';
    end if;
    if (select count(*) from public.record_shares s
         where s.organization_id = new.organization_id
           and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id)
               = coalesce(new.lead_id, new.contact_id, new.company_id, new.deal_id)) >= 50 then
      raise exception 'too many shares of the record' using errcode = 'P0001', hint = 'record_shares:record_max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.record_shares_guard() from public, anon, authenticated;
create or replace trigger record_shares_guard before insert or update on public.record_shares
  for each row execute function app.record_shares_guard();

-- ----------------------------------------------------------------------------
-- The caller's shares, judged once per statement
-- ----------------------------------------------------------------------------
create or replace function app.my_shares(p_object text, p_level text)
returns table (organization_id uuid, id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return query
  with orgs as (
    select distinct s.organization_id from public.record_shares s where s.user_id = auth.uid()
  ), usable as (
    select o.organization_id from orgs o
     where app.membership_role(o.organization_id) is not null
       and coalesce(app.org_has_feature(o.organization_id, 'record_sharing'), false)
       and (p_level = 'view' or app.can_write(o.organization_id))
  )
  select s.organization_id,
         case p_object when 'lead' then s.lead_id when 'contact' then s.contact_id
                       when 'company' then s.company_id else s.deal_id end
    from public.record_shares s
    join usable u on u.organization_id = s.organization_id
   where s.user_id = auth.uid()
     and (p_level = 'view' or s.level = 'edit')
     and (s.ends_on is null or s.ends_on >= app.org_zone_today(s.organization_id))
     and case p_object when 'lead' then s.lead_id when 'contact' then s.contact_id
                       when 'company' then s.company_id else s.deal_id end is not null;
end;
$$;
revoke all on function app.my_shares(text, text) from public, anon;
grant execute on function app.my_shares(text, text) to authenticated, service_role;

-- The cheap first question (an initplan, lazily once per (sub)query): is anything shared with the caller at all? Everyone
-- else stops there, also when another table's policy reads a record row by row.
create or replace function app.my_shares_any() returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (select 1 from public.record_shares s where s.user_id = auth.uid());
end;
$$;
revoke all on function app.my_shares_any() from public, anon;
grant execute on function app.my_shares_any() to authenticated, service_role;

do $$
declare
  t record;
begin
  for t in select * from (values ('leads', 'lead'), ('contacts', 'contact'), ('companies', 'company'), ('deals', 'deal')) v(tbl, obj) loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_shared_select') then
      execute format('create policy %I on public.%I for select to authenticated using ((select app.my_shares_any()) and (organization_id, id) in (select s.organization_id, s.id from app.my_shares(%L, ''view'') s))',
                     t.tbl || '_shared_select', t.tbl, t.obj);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t.tbl and policyname = t.tbl || '_shared_update') then
      execute format('create policy %I on public.%I for update to authenticated'
                     ' using ((select app.my_shares_any()) and (organization_id, id) in (select s.organization_id, s.id from app.my_shares(%L, ''edit'') s))'
                     ' with check ((select app.my_shares_any()) and (organization_id, id) in (select s.organization_id, s.id from app.my_shares(%L, ''edit'') s))',
                     t.tbl || '_shared_update', t.tbl, t.obj, t.obj);
    end if;
  end loop;
end;
$$;

-- (585) א: an editor through a share edits only: no owner or team change, no recycle bin (invoker: a person's write only)
create or replace function app.record_share_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  -- the old row and the new one must both pass the base rule (review, H1): permissive policies OR their checks, so a
  -- member who owns a record and also holds an edit share would otherwise pass USING by the base policy and WITH CHECK by
  -- the share and hand the record to anyone
  if (new.owner_id is distinct from old.owner_id or new.team_id is distinct from old.team_id
      or new.deleted_at is distinct from old.deleted_at)
     and (not app.can_edit_record(old.organization_id, old.owner_id, old.team_id)
          or not app.can_edit_record(new.organization_id, new.owner_id, new.team_id)) then
    raise exception 'a shared editor edits only' using errcode = '42501', hint = 'record_share:edit_only';
  end if;
  return new;
end;
$$;
revoke all on function app.record_share_guard() from public, anon;
grant execute on function app.record_share_guard() to authenticated;

create or replace trigger leads_share_guard before update of owner_id, team_id, deleted_at on public.leads
  for each row execute function app.record_share_guard();
create or replace trigger contacts_share_guard before update of owner_id, team_id, deleted_at on public.contacts
  for each row execute function app.record_share_guard();
create or replace trigger companies_share_guard before update of owner_id, team_id, deleted_at on public.companies
  for each row execute function app.record_share_guard();
create or replace trigger deals_share_guard before update of owner_id, team_id, deleted_at on public.deals
  for each row execute function app.record_share_guard();

-- ----------------------------------------------------------------------------
-- Owner (629) ב: the member a record is shared with gets a bell notice of a new mutable kind `record_shared` (muted in
-- the notification settings like the others): the record's type (entity_type) and name and the sharer's name only.
-- The kinds lists are 021421's plus 'record_shared'.
-- ----------------------------------------------------------------------------
alter table public.notifications
  drop constraint if exists notifications_kinds,
  add constraint notifications_kinds check (type in (
    'system', 'assigned', 'task_reminder', 'inquiry', 'automation',
    'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
    'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
    'library_viewed', 'approval', 'record_shared'));

alter table public.notification_settings
  drop constraint if exists notification_settings_kinds,
  add constraint notification_settings_kinds check (
    muted <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                   'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                   'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                   'library_viewed', 'approval', 'record_shared']
    and no_push <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                         'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                         'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                         'library_viewed', 'approval', 'record_shared']);

create or replace function app.record_shares_notify() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text;
  v_id uuid;
  v_name text;
  v_sharer text;
begin
  if new.lead_id is not null then
    v_type := 'lead'; v_id := new.lead_id;
    select coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), l.email, l.phone, 'ליד') into v_name
      from public.leads l where l.organization_id = new.organization_id and l.id = new.lead_id;
  elsif new.contact_id is not null then
    v_type := 'contact'; v_id := new.contact_id;
    select coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, 'איש קשר') into v_name
      from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id;
  elsif new.company_id is not null then
    v_type := 'company'; v_id := new.company_id;
    select co.name into v_name from public.companies co where co.organization_id = new.organization_id and co.id = new.company_id;
  else
    v_type := 'deal'; v_id := new.deal_id;
    select d.name into v_name from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id;
  end if;
  select coalesce(nullif(btrim(p.full_name), ''), p.email) into v_sharer from public.profiles p where p.id = new.created_by;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  values (new.organization_id, new.user_id, 'record_shared', 'רשומה שותפה איתך',
          left(coalesce(v_name, ''), 200) || case when v_sharer is not null then ' · שיתף/ה: ' || left(v_sharer, 120) else '' end,
          v_type, v_id);
  return null;
end;
$$;
revoke all on function app.record_shares_notify() from public, anon, authenticated;
create or replace trigger record_shares_notify after insert on public.record_shares
  for each row execute function app.record_shares_notify();

-- public.plans_public: 021437's body plus 'record_sharing' (a built capability of PLAN_CAPABILITIES, after 'custom_roles';
-- test 344's pin rechecked). Nothing else changes.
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
