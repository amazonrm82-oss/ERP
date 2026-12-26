-- =============================================================================
-- PLB-01: a checklist per pipeline stage (what must happen before a deal moves on)
-- =============================================================================
-- "רשימת תיוג לכל שלב בפייפליין: מה צריך לקרות לפני שעוברים שלב".
--
-- * public.stage_checklist_items: the items of one OPEN stage (label 1..200, required or not, position). Members read;
--   owners and admins of a writable business write; at most 20 per stage (hint stage_checklist:max); audited. An item may
--   sit only on an open stage (hint stage_checklist:stage_kind): a won or lost stage is never left forward. Cascades with
--   its stage.
-- * public.deal_stage_checks: one row per deal and ticked item (who and when, server-kept). It follows its deal: a person
--   sees a tick with the deal (the deal's own select policy, shares and custom roles included) and ticks or unticks on a
--   deal they may edit (deal_contacts' rule of 021447 plus the PRM-03/PRM-04 edit narrowing, app.my_record_edit_ok), live,
--   in a writable business; only an item of the deal's CURRENT stage is ticked. Unlike deal_contacts, insert and delete
--   also ask app.can_write: deliberate (a viewer or a closed business never writes a tick). No update: untick = delete. Not audited
--   (a ticked box, as TASK-06's steps). Cascades with the deal and with the item.
-- * The rule is app-only, like DEAL-05 and FLD-09 (lead's choice, the spec does not say the database refuses): every move
--   by hand that takes a deal FORWARD out of its stage (a later open stage of the same pipeline by position, or a won
--   stage) asks for the current stage's required items that are not ticked, as checkboxes in the same window that asks
--   for required fields; ticking them saves the ticks and the move together. A bulk move skips such a deal. A move back,
--   to a lost stage or to another pipeline asks nothing. Automations, imports and server writers never come here.
-- * Plan key `stage_checklists` (a new capability of wave 5; OFF in every plan until the owner assigns it, question 902;
--   app.plan_key_defaults off). Adding or changing an item, and ticking, need it (hint feature:stage_checklists, a person's
--   write only, after the outsider guard); removing an item or a tick never does. Without the key the move asks nothing.
--   Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "stage_checklists": false } },
  "basic": { "limits": {}, "features": { "stage_checklists": false } },
  "pro": { "limits": {}, "features": { "stage_checklists": false } },
  "business": { "limits": {}, "features": { "stage_checklists": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'stage_checklists');

update public.plans p
   set features = jsonb_build_object('stage_checklists', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'stage_checklists');

-- app.plan_key_defaults: 021657's body (with EXP-01's and lane A's keys) plus "stage_checklists": false
CREATE OR REPLACE FUNCTION app.plan_key_defaults()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false,
    "recurring_auto_charge": false,
    "email_tracking": false,
    "accountant_access": false,
    "expenses": false,
    "customer_prices": false,
    "bulk_price_update": false,
    "coupons": false,
    "stage_checklists": false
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
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The items of a stage
-- ----------------------------------------------------------------------------
create table if not exists public.stage_checklist_items (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  stage_id        uuid not null,
  label           text not null check (char_length(label) between 1 and 200 and label = btrim(label)),
  is_required     boolean not null default true,
  position        integer not null default 0 check (position between 0 and 100000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint stage_checklist_items_stage_fk foreign key (organization_id, stage_id)
    references public.stages (organization_id, id) on delete cascade
);
create index if not exists stage_checklist_items_stage_idx on public.stage_checklist_items (organization_id, stage_id, position);

alter table public.stage_checklist_items enable row level security;
revoke all on public.stage_checklist_items from anon, authenticated;
grant select, delete on public.stage_checklist_items to authenticated;
grant insert (organization_id, stage_id, label, is_required, position) on public.stage_checklist_items to authenticated;
grant update (label, is_required, position) on public.stage_checklist_items to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stage_checklist_items' and policyname = 'stage_checklist_items_select') then
    create policy stage_checklist_items_select on public.stage_checklist_items for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stage_checklist_items' and policyname = 'stage_checklist_items_insert') then
    create policy stage_checklist_items_insert on public.stage_checklist_items for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stage_checklist_items' and policyname = 'stage_checklist_items_update') then
    create policy stage_checklist_items_update on public.stage_checklist_items for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'stage_checklist_items' and policyname = 'stage_checklist_items_delete') then
    create policy stage_checklist_items_delete on public.stage_checklist_items for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger stage_checklist_items_touch before update on public.stage_checklist_items
  for each row execute function app.touch_row();
create or replace trigger stage_checklist_items_audit after insert or update or delete on public.stage_checklist_items
  for each row execute function app.audit_row();

-- The key, the stage's kind and the cap. An outsider gets RLS's plain refusal first and learns nothing about the plan.
create or replace function app.stage_checklist_items_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'stage_checklists') then
    raise exception 'stage checklists are not in the plan' using errcode = 'P0001', hint = 'feature:stage_checklists';
  end if;
  if tg_op = 'INSERT' then
    select s.kind::text into v_kind from public.stages s where s.organization_id = new.organization_id and s.id = new.stage_id;
    if v_kind is distinct from 'open' then
      raise exception 'a checklist item belongs to an open stage' using errcode = 'P0001', hint = 'stage_checklist:stage_kind';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('stage_checklist:' || new.stage_id::text, 0));
    if (select count(*) from public.stage_checklist_items i
         where i.organization_id = new.organization_id and i.stage_id = new.stage_id) >= 20 then
      raise exception 'at most 20 checklist items in a stage' using errcode = 'P0001', hint = 'stage_checklist:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.stage_checklist_items_check() from public, anon, authenticated;

create or replace trigger stage_checklist_items_check before insert or update on public.stage_checklist_items
  for each row execute function app.stage_checklist_items_check();

-- ----------------------------------------------------------------------------
-- A deal's ticks
-- ----------------------------------------------------------------------------
create table if not exists public.deal_stage_checks (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  deal_id         uuid not null,
  item_id         uuid not null,
  checked_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, deal_id, item_id),
  constraint deal_stage_checks_deal_fk foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete cascade,
  constraint deal_stage_checks_item_fk foreign key (organization_id, item_id)
    references public.stage_checklist_items (organization_id, id) on delete cascade
);
create index if not exists deal_stage_checks_item_idx on public.deal_stage_checks (organization_id, item_id);

alter table public.deal_stage_checks enable row level security;
revoke all on public.deal_stage_checks from anon, authenticated;
grant select, delete on public.deal_stage_checks to authenticated;
grant insert (organization_id, deal_id, item_id) on public.deal_stage_checks to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deal_stage_checks' and policyname = 'deal_stage_checks_select') then
    -- seen with its deal: the subquery runs under the deal's own select policies
    create policy deal_stage_checks_select on public.deal_stage_checks for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.deals d
                          where d.organization_id = deal_stage_checks.organization_id and d.id = deal_stage_checks.deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deal_stage_checks' and policyname = 'deal_stage_checks_insert') then
    -- deal_contacts' rule (021447) and the PRM-03/PRM-04 edit narrowing, on a live deal, an item of its current stage
    create policy deal_stage_checks_insert on public.deal_stage_checks for insert to authenticated
      with check (app.can_write(organization_id)
                  and exists (select 1 from public.deals d
                               join public.stage_checklist_items i
                                 on i.organization_id = d.organization_id and i.id = deal_stage_checks.item_id and i.stage_id = d.stage_id
                              where d.organization_id = deal_stage_checks.organization_id and d.id = deal_stage_checks.deal_id
                                and d.deleted_at is null
                                and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                                     or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))
                                and app.my_record_edit_ok(d.organization_id, 'deal', d.owner_id, d.team_id, d.created_by, d.pipeline_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deal_stage_checks' and policyname = 'deal_stage_checks_delete') then
    create policy deal_stage_checks_delete on public.deal_stage_checks for delete to authenticated
      using (app.can_write(organization_id)
             and exists (select 1 from public.deals d
                          where d.organization_id = deal_stage_checks.organization_id and d.id = deal_stage_checks.deal_id
                            and d.deleted_at is null
                            and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                                 or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))
                            and app.my_record_edit_ok(d.organization_id, 'deal', d.owner_id, d.team_id, d.created_by, d.pipeline_id)));
  end if;
end;
$$;

-- Who ticked and when are the server's; ticking needs the key (a person's write; an outsider meets RLS first).
create or replace function app.deal_stage_checks_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.created_at := now();
  new.checked_by := auth.uid();
  if auth.uid() is not null and app.is_member(new.organization_id)
     and not app.org_has_feature(new.organization_id, 'stage_checklists') then
    raise exception 'stage checklists are not in the plan' using errcode = 'P0001', hint = 'feature:stage_checklists';
  end if;
  return new;
end;
$$;
revoke all on function app.deal_stage_checks_check() from public, anon, authenticated;

create or replace trigger deal_stage_checks_check before insert on public.deal_stage_checks
  for each row execute function app.deal_stage_checks_check();

notify pgrst, 'reload schema';
