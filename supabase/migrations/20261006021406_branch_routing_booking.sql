-- =============================================================================
-- BRN-02: branches in lead distribution, on web forms and booking pages (lists and the calendar filter in the app)
-- =============================================================================
-- Wave 4, plan key `branches` (business only, migration branches). Filtering lists (leads, deals, documents) and the
-- calendar by branch is app-only (LST-05's advanced filter and the calendar's query read branch_id under RLS).
--
-- * forms.branch_id (web forms; composite FK, on delete set null of the column; owners/admins through the forms policies
--   and a column grant; a person's pick judged by app.branch_pick_check): an inquiry that creates a lead through the form
--   gives the new lead the form's branch (app.branch_default_fill, redefined from 021405: while app.intake = 'on', the form
--   named by the transaction setting app.intake_form_id that public.intake_submit sets, before the owner's default).
--   public.intake_submit is NOT redefined.
-- * lead_routing_rules.branch_id: a CAP-08 rule condition "the lead's branch" (composite FK, ON DELETE CASCADE: a rule
--   about a removed branch goes with it, so a rule whose only condition was the branch never turns into "every lead").
--   The rule's condition constraint takes branch_id as a fifth condition (widened NOT VALID here, validated in the next
--   migration). app.lead_rule_match (019620's body plus the branch line) matches the lead's `branch_id` from the context;
--   intake's context (built inside public.intake_submit, not redefined) has no branch key, so the match then reads the
--   branch of the form named by app.intake_form_id (the branch the new lead will get). app.lead_routing_context (019620's
--   body plus branch_id) gives the automation round robin the lead's own branch. app.lead_routing_rules_check (019620's
--   body plus branch_id in the "changed" test) asks the lead_distribution key when a rule's branch changes; the branch
--   itself (the key `branches` and an active branch) is judged by app.branch_pick_check like every other branch pick.
-- * booking_pages.branch_id (composite FK, on delete set null of the column; written like the page's other settings;
--   judged by app.branch_pick_check): a booking through the page gives its meeting the page's branch, and a lead the
--   booking made in this transaction (created_at = now(); over the rep's default) the same branch, by an AFTER INSERT trigger on
--   app.booking_manage_links (every booking and every change of a booking writes one link row; public.booking_submit
--   and public.booking_manage_change are NOT redefined). Only while the page's branch is active and the business has the
--   key. The public booking page is unchanged (it shows nothing of the branch; a follow-up).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- Web forms
-- ----------------------------------------------------------------------------
alter table public.forms add column if not exists branch_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'forms_branch_fkey' and conrelid = 'public.forms'::regclass) then
    alter table public.forms add constraint forms_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id);
  end if;
end;
$$;
create index if not exists forms_branch_idx on public.forms (organization_id, branch_id);
comment on column public.forms.branch_id is 'BRN-02: a new lead from this form gets this branch';
grant insert (branch_id), update (branch_id) on public.forms to authenticated;
create or replace trigger forms_zz_branch_pick before insert or update of branch_id on public.forms
  for each row execute function app.branch_pick_check();

-- ----------------------------------------------------------------------------
-- Booking pages
-- ----------------------------------------------------------------------------
alter table public.booking_pages add column if not exists branch_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'booking_pages_branch_fkey' and conrelid = 'public.booking_pages'::regclass) then
    alter table public.booking_pages add constraint booking_pages_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete set null (branch_id);
  end if;
end;
$$;
create index if not exists booking_pages_branch_idx on public.booking_pages (organization_id, branch_id);
comment on column public.booking_pages.branch_id is 'BRN-02: meetings booked through this page (and a lead the booking makes) get this branch';
grant insert (branch_id), update (branch_id) on public.booking_pages to authenticated;
create or replace trigger booking_pages_zz_branch_pick before insert or update of branch_id on public.booking_pages
  for each row execute function app.branch_pick_check();

-- A booking's meeting (and the lead it made) take the page's branch
create or replace function app.booking_links_branch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_branch uuid;
  v_lead uuid;
begin
  if not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
    return new;
  end if;
  select p.branch_id into v_branch
    from public.booking_pages p
    join public.branches b on b.organization_id = p.organization_id and b.id = p.branch_id and b.is_active
   where p.organization_id = new.organization_id and p.id = new.page_id;
  if v_branch is null then
    return new;
  end if;
  update public.meetings m
     set branch_id = v_branch
   where m.organization_id = new.organization_id and m.id = new.meeting_id and m.branch_id is distinct from v_branch
  returning m.lead_id into v_lead;
  if v_lead is null then
    select m.lead_id into v_lead from public.meetings m where m.organization_id = new.organization_id and m.id = new.meeting_id;
  end if;
  if v_lead is not null then
    update public.leads l
       set branch_id = v_branch
     where l.organization_id = new.organization_id and l.id = v_lead
       and l.created_at = now() and l.branch_id is distinct from v_branch;
  end if;
  return new;
end;
$$;
revoke all on function app.booking_links_branch() from public, anon, authenticated;
create or replace trigger booking_links_branch after insert on app.booking_manage_links
  for each row execute function app.booking_links_branch();

-- ----------------------------------------------------------------------------
-- The default on insert: 021405's body plus, for a lead an inquiry creates, the web form's branch first
-- ----------------------------------------------------------------------------
create or replace function app.branch_default_fill() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_user uuid;
  v_branch uuid;
  v_form text;
begin
  if new.branch_id is not null or not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
    return new;
  end if;
  -- BRN-02: a lead public.intake_submit creates takes its web form's active branch
  if tg_table_name = 'leads' and coalesce(current_setting('app.intake', true), '') = 'on' then
    v_form := nullif(current_setting('app.intake_form_id', true), '');
    if v_form is not null and v_form ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select f.branch_id into v_branch
        from public.forms f
        join public.branches b on b.organization_id = f.organization_id and b.id = f.branch_id and b.is_active
       where f.organization_id = new.organization_id and f.id = v_form::uuid;
      if v_branch is not null then
        new.branch_id := v_branch;
        return new;
      end if;
    end if;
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

-- ----------------------------------------------------------------------------
-- Lead distribution: a rule on the lead's branch
-- ----------------------------------------------------------------------------
alter table public.lead_routing_rules add column if not exists branch_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lead_routing_rules_branch_fkey' and conrelid = 'public.lead_routing_rules'::regclass) then
    alter table public.lead_routing_rules add constraint lead_routing_rules_branch_fkey foreign key (organization_id, branch_id)
      references public.branches (organization_id, id) on delete cascade;
  end if;
end;
$$;
create index if not exists lead_routing_rules_branch_idx on public.lead_routing_rules (organization_id, branch_id);
comment on column public.lead_routing_rules.branch_id is
  'BRN-02: the rule matches a lead of this branch; removing the branch removes the rule';
grant insert (branch_id), update (branch_id) on public.lead_routing_rules to authenticated;
create or replace trigger lead_routing_rules_zz_branch_pick before insert or update of branch_id on public.lead_routing_rules
  for each row execute function app.branch_pick_check();

-- at least one condition, now of five (widened: every stored row holds; validated in the next migration)
alter table public.lead_routing_rules
  drop constraint if exists lead_routing_rules_condition,
  add constraint lead_routing_rules_condition
    check (source_id is not null or product_id is not null or locale is not null or field_key is not null or branch_id is not null)
    not valid;

-- The body of lead_distribution_rules_more (019620), plus branch_id in the changes that need the plan.
create or replace function app.lead_routing_rules_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RLS refuses this writer right after; answer nothing about the plan (the quota triggers' guard)
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.is_active and (
       tg_op = 'INSERT' or not old.is_active
       or new.source_id is distinct from old.source_id or new.product_id is distinct from old.product_id
       or new.team_id is distinct from old.team_id or new.user_id is distinct from old.user_id
       or new.locale is distinct from old.locale or new.field_key is distinct from old.field_key
       or new.field_value is distinct from old.field_value or new.branch_id is distinct from old.branch_id)
     and not app.org_has_feature(new.organization_id, 'lead_distribution') then
    raise exception 'distribution rules are not in the plan' using errcode = 'P0001', hint = 'feature:lead_distribution';
  end if;
  -- a select field of leads that is in use, and one of its options
  if new.field_key is not null
     and (tg_op = 'INSERT' or new.field_key is distinct from old.field_key or new.field_value is distinct from old.field_value)
     and not exists (
       select 1 from public.field_definitions d
        where d.organization_id = new.organization_id and d.object_type = 'lead' and d.key = new.field_key
          and d.is_active and d.field_type = 'select'
          and coalesce(d.options, '[]'::jsonb) @> jsonb_build_array(new.field_value)) then
    raise exception 'the field is not a list field of leads, or the value is not one of its options'
      using errcode = 'P0001', hint = 'lead_routing_rules:field';
  end if;
  -- the person: an active member who is not a viewer
  if new.user_id is not null
     and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id)
     and not exists (
       select 1 from public.memberships m
        where m.organization_id = new.organization_id and m.user_id = new.user_id
          and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the person is not an active member' using errcode = 'P0001', hint = 'lead_routing_rules:user_inactive';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('lead_routing_rules:' || new.organization_id::text, 0));
    if (select count(*) from public.lead_routing_rules r where r.organization_id = new.organization_id) >= 50 then
      raise exception 'too many distribution rules' using errcode = 'P0001', hint = 'lead_routing_rules:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.lead_routing_rules_check() from public, anon, authenticated;

-- The branch a rule judges: the context's `branch_id` when it has the key (an existing lead, app.lead_routing_context),
-- else, inside intake (public.intake_submit builds its context without one), the active branch of the web form named by
-- app.intake_form_id, the branch app.branch_default_fill gives the new lead. Null without the key `branches`.
create or replace function app.lead_routing_branch(p_org uuid, p_lead jsonb) returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_form text;
  v_branch uuid;
begin
  if p_org is null or p_lead is null or not coalesce(app.org_has_feature(p_org, 'branches'), false) then
    return null;
  end if;
  if p_lead ? 'branch_id' then
    return app.distribution_uuid(p_lead ->> 'branch_id');
  end if;
  v_form := nullif(current_setting('app.intake_form_id', true), '');
  if v_form is null or v_form !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  select f.branch_id into v_branch
    from public.forms f
    join public.branches b on b.organization_id = f.organization_id and b.id = f.branch_id and b.is_active
   where f.organization_id = p_org and f.id = v_form::uuid;
  return v_branch;
end;
$$;
revoke all on function app.lead_routing_branch(uuid, jsonb) from public, anon, authenticated;

-- 019620's body plus the branch condition: the first active rule (by position) that matches the lead ({source_id,
-- product_id, locale, custom_fields, branch_id}): its team, or its person. A branch rule needs the key `branches` at
-- match time (app.lead_routing_branch is null without it, so such a rule matches nothing).
create or replace function app.lead_rule_match(p_org uuid, p_lead jsonb, out team_id uuid, out user_id uuid)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_team uuid;
  v_user uuid;
  v_branch uuid;
begin
  if p_org is null or p_lead is null then
    return;
  end if;
  v_branch := app.lead_routing_branch(p_org, p_lead);
  select r.team_id, r.user_id into v_team, v_user
    from public.lead_routing_rules r
    left join public.memberships m on m.organization_id = r.organization_id and m.user_id = r.user_id
   where r.organization_id = p_org and r.is_active
     and (r.source_id is null or r.source_id = app.distribution_uuid(p_lead ->> 'source_id'))
     and (r.product_id is null or r.product_id = app.distribution_uuid(p_lead ->> 'product_id'))
     and (r.locale is null or r.locale = p_lead ->> 'locale')
     and (r.field_key is null or (case when jsonb_typeof(p_lead -> 'custom_fields') = 'object'
                                       then p_lead -> 'custom_fields' ->> r.field_key end) = r.field_value)
     and (r.branch_id is null or r.branch_id = v_branch)
     and (r.user_id is null or (m.status = 'active' and m.role <> 'viewer'))
   order by r.position, r.created_at, r.id
   limit 1;
  team_id := v_team;
  user_id := v_user;
end;
$$;
revoke all on function app.lead_rule_match(uuid, jsonb) from public, anon, authenticated;

-- 019620's body plus the lead's branch (the automation round robin on an existing lead)
create or replace function app.lead_routing_context(p_org uuid, p_lead uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('source_id', l.source_id, 'product_id', l.requested_product_id,
                            'locale', l.preferred_locale, 'custom_fields', l.custom_fields, 'branch_id', l.branch_id)
    from public.leads l
   where l.organization_id = p_org and l.id = p_lead
$$;
revoke all on function app.lead_routing_context(uuid, uuid) from public, anon, authenticated;
