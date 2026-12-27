-- =============================================================================
-- PKG-04: a cancellation policy: a late cancel or a no-show uses an entry or takes a cancellation fee
-- =============================================================================
-- "מדיניות ביטול: ביטול מאוחר או אי-הגעה מורידים כניסה או מחייבים דמי ביטול, לפי הגדרת הארגון. יחד עם מקדמה בקביעת תור
-- (CAL-16)" (SPEC-ADDITIONS, wave 5). A NEW plan key `cancellation_policy`, off in every plan and in app.plan_key_defaults()
-- until the owner assigns it (PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public.
--
-- No new public page, no service-key function, no job kind and no customer message (lead's choices, DECISIONS.md):
-- * public.cancellation_policies: one row per business (members read; owners/admins of a writable business write through
--   column grants; no delete; audited): enabled (off by default), late_hours 1..168 (default 24: a cancel this close to the
--   start, or after it, is late), late_cancel_action and no_show_action none | use_entry | fee, fee_agorot (100..10,000,000,
--   with VAT; required while an action is fee). Switching it on, or changing its rules while on, needs the key (hint
--   feature:cancellation_policy); switching off never does.
-- * public.meeting_policy_events: what the policy did to one meeting (server written; read by whoever reads the meeting;
--   audited): kind late_cancel | no_show | early_cancel | staff_cancel, action use_entry | fee | refund_deposit, the entry it used
--   (punch_card_uses.policy_kind marks it), the fee, whether a paid deposit was kept instead, the task it made, and a
--   closed code note (no_card | no_person). One live event per meeting.
-- * Trigger meetings_cancellation_policy (definer, after update of status on meetings; named to run BEFORE
--   meetings_punch_card_use, so a meeting that leaves no_show for held gives the policy's entry back first and PKG-02 then
--   uses its own). A planned meeting (not a block) with a contact or a lead, in a writable business with the key and the
--   policy on (lead's choice, review of 26 December 2026; owner question to follow):
--   - the CUSTOMER's cancel (no session: the personal booking link) at or after starts_at - late_hours runs
--     late_cancel_action; any no-show runs no_show_action. A cancel by a signed-in person (staff) records nothing
--     automatic.
--     use_entry: one entry of the meeting's contact's card, by PKG-02's own choice of card (active, activated by the
--     meeting's day, not expired then, covering the meeting's type, with an entry left; the card ending first; the contact's
--     active cards locked first); no card = an event with note no_card and nothing used.
--     fee: when the meeting's CAL-16 deposit was paid, the deposit is kept as the fee (deposit_kept, no task); else one task
--     for the meeting's owner (active non-viewer, else unowned) "דמי ביטול מאוחר / דמי אי-הגעה: <amount>" due today, on
--     the meeting's contact or lead. The business collects it its own way (a payment link from the record, PAY-01).
--   - the customer's cancel that is not late (or with the policy off), or any staff cancel, of a meeting whose deposit was
--     paid, while the business holds booking_deposits: an early_cancel / staff_cancel event and one task "להחזיר מקדמה:
--     <amount>" (owners/admins refund it through LNK-07).
--   - a cancelled or no-show meeting whose deposit link is still pending gets the link cancelled (closed_reason
--     source_closed, the payment links' server path, the person's claims set aside), so it cannot be paid later.
--   - a customer's MOVE through the personal link (booking_manage_change, 021712) is none of these: it marks the old meeting
--     in the transaction-local `app.booking_move_from`, honoured only without a session, and the deposit link moves to the
--     new meeting.
--   - a meeting that leaves cancelled or no_show ends its live event: the entry is given back (return_kind 'meeting') and
--     an open task the policy made is cancelled.
-- * public.meeting_policy_waive(org, event, reason) (definer): owners, admins and managers (by role) of a writable business
--   who read the meeting waive a live event with a reason (1..500): the entry is given back ('manual', the reason), the
--   open task is cancelled. Audited through the event's row.
-- * Conversion and merge move the events' lead or contact (app.leads_policy_events_convert, app.merge_policy_events).
-- * The booking page and the personal page show the policy (app.booking_page_extras / app.booking_manage_extras, 021712's
--   bodies plus `policy`; the personal page also `policy_late_now`).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "cancellation_policy": false } },
  "basic": { "limits": {}, "features": { "cancellation_policy": false } },
  "pro": { "limits": {}, "features": { "cancellation_policy": false } },
  "business": { "limits": {}, "features": { "cancellation_policy": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

update public.plans p
   set features = jsonb_build_object('cancellation_policy', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'cancellation_policy');

-- app.plan_key_defaults: 021712's body plus "cancellation_policy": false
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
    "stage_checklists": false,
    "call_scripts": false,
    "forecast_categories": false,
    "hebrew_dates": false,
    "nps_surveys": false,
    "referral_links": false,
    "quote_alternatives": false,
    "order_delivery": false,
    "commissions": false,
    "projects": false,
    "time_tracking": false,
    "tickets": false,
    "knowledge_base": false,
    "campaigns": false,
    "customer_portal": false,
    "group_balance": false,
    "booking_waitlist": false,
    "booking_deposits": false,
    "cancellation_policy": false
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
-- The policy
-- ----------------------------------------------------------------------------
create table if not exists public.cancellation_policies (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  enabled             boolean not null default false,
  late_hours          integer not null default 24 check (late_hours between 1 and 168),
  late_cancel_action  text not null default 'none' check (late_cancel_action in ('none', 'use_entry', 'fee')),
  no_show_action      text not null default 'none' check (no_show_action in ('none', 'use_entry', 'fee')),
  fee_agorot          integer check (fee_agorot is null or fee_agorot between 100 and 10000000),
  currency            text not null default 'ILS' check (currency = 'ILS'),
  created_by          uuid references auth.users (id) on delete set null,
  updated_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id),
  constraint cancellation_policies_fee check (fee_agorot is not null or (late_cancel_action <> 'fee' and no_show_action <> 'fee'))
);

alter table public.cancellation_policies enable row level security;
revoke all on public.cancellation_policies from anon, authenticated;
grant select on public.cancellation_policies to authenticated;
grant insert (organization_id, enabled, late_hours, late_cancel_action, no_show_action, fee_agorot) on public.cancellation_policies to authenticated;
grant update (enabled, late_hours, late_cancel_action, no_show_action, fee_agorot) on public.cancellation_policies to authenticated;

comment on table public.cancellation_policies is
  'PKG-04: the business''s cancellation policy (late cancel and no-show: use an entry or a fee); owners and admins write.';

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cancellation_policies' and policyname = 'cancellation_policies_select') then
    create policy cancellation_policies_select on public.cancellation_policies for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cancellation_policies' and policyname = 'cancellation_policies_insert') then
    create policy cancellation_policies_insert on public.cancellation_policies for insert to authenticated
      with check (app.can_write(organization_id) and app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cancellation_policies' and policyname = 'cancellation_policies_update') then
    create policy cancellation_policies_update on public.cancellation_policies for update to authenticated
      using (app.can_write(organization_id) and app.is_admin(organization_id))
      with check (app.can_write(organization_id) and app.is_admin(organization_id));
  end if;
end;
$$;

create or replace trigger cancellation_policies_touch before insert or update on public.cancellation_policies
  for each row execute function app.touch_row();
create or replace trigger cancellation_policies_audit after insert or update or delete on public.cancellation_policies
  for each row execute function app.audit_row();

-- Switching on, or changing the rules while on, needs the key; switching off never does (outsider guard first)
create or replace function app.cancellation_policies_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' and not (app.can_write(new.organization_id) and app.is_admin(new.organization_id)) then
    return new;
  end if;
  if new.enabled
     and (tg_op = 'INSERT' or not old.enabled
          or (new.late_hours, new.late_cancel_action, new.no_show_action, new.fee_agorot)
             is distinct from (old.late_hours, old.late_cancel_action, old.no_show_action, old.fee_agorot))
     and not coalesce(app.org_has_feature(new.organization_id, 'cancellation_policy'), false) then
    raise exception 'the cancellation policy is not in the plan' using errcode = 'P0001', hint = 'feature:cancellation_policy';
  end if;
  return new;
end;
$$;
revoke all on function app.cancellation_policies_check() from public, anon, authenticated;

create or replace trigger cancellation_policies_check before insert or update on public.cancellation_policies
  for each row execute function app.cancellation_policies_check();

-- ----------------------------------------------------------------------------
-- The entry a policy used is marked on PKG-02's table (server only)
-- ----------------------------------------------------------------------------
alter table public.punch_card_uses add column if not exists policy_kind text;
alter table public.punch_card_uses drop constraint if exists punch_card_uses_policy_kind;
alter table public.punch_card_uses add constraint punch_card_uses_policy_kind
  check (policy_kind is null or policy_kind in ('late_cancel', 'no_show')) not valid;

-- ----------------------------------------------------------------------------
-- What the policy did
-- ----------------------------------------------------------------------------
create table if not exists public.meeting_policy_events (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  meeting_id         uuid not null,
  kind               text not null check (kind in ('late_cancel', 'no_show', 'early_cancel', 'staff_cancel')),
  action             text not null check (action in ('use_entry', 'fee', 'refund_deposit')),
  contact_id         uuid,
  lead_id            uuid,
  punch_card_use_id  uuid,
  fee_agorot         integer,
  currency           text not null default 'ILS' check (currency = 'ILS'),
  deposit_kept       boolean not null default false,
  task_id            uuid,
  -- a paid deposit given back on a late cancel or no-show whose action is not a fee (the customer never loses both): the amount
  -- and, when the event's action is use_entry, the refund task (a refund_deposit event keeps its refund task in task_id)
  deposit_refund_agorot integer check (deposit_refund_agorot is null or deposit_refund_agorot > 0),
  refund_task_id     uuid,
  note               text check (note is null or note in ('no_card', 'no_person')),
  waived_at          timestamptz,
  waived_by          uuid references auth.users (id) on delete set null,
  waive_reason       text check (waive_reason is null or char_length(waive_reason) between 1 and 500),
  ended_at           timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (organization_id, id),
  constraint meeting_policy_events_meeting_fk foreign key (organization_id, meeting_id)
    references public.meetings (organization_id, id) on delete cascade,
  -- the event is about the person: it goes with them when they are purged, so its delete entry names them for an erasure
  constraint meeting_policy_events_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint meeting_policy_events_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint meeting_policy_events_use_fk foreign key (organization_id, punch_card_use_id)
    references public.punch_card_uses (organization_id, id) on delete set null (punch_card_use_id),
  constraint meeting_policy_events_task_fk foreign key (organization_id, task_id)
    references public.tasks (organization_id, id) on delete set null (task_id),
  constraint meeting_policy_events_refund_task_fk foreign key (organization_id, refund_task_id)
    references public.tasks (organization_id, id) on delete set null (refund_task_id)
);
create index if not exists meeting_policy_events_meeting_idx on public.meeting_policy_events (organization_id, meeting_id);
create index if not exists meeting_policy_events_contact_idx on public.meeting_policy_events (organization_id, contact_id);
create index if not exists meeting_policy_events_lead_idx on public.meeting_policy_events (organization_id, lead_id);
create index if not exists meeting_policy_events_use_idx on public.meeting_policy_events (organization_id, punch_card_use_id);
create index if not exists meeting_policy_events_task_idx on public.meeting_policy_events (organization_id, task_id);
create index if not exists meeting_policy_events_refund_task_idx on public.meeting_policy_events (organization_id, refund_task_id);
create index if not exists meeting_policy_events_recent_idx on public.meeting_policy_events (organization_id, created_at desc);

alter table public.meeting_policy_events enable row level security;
revoke all on public.meeting_policy_events from anon, authenticated;
grant select on public.meeting_policy_events to authenticated;

comment on table public.meeting_policy_events is
  'PKG-04: what the cancellation policy did to a meeting (an entry used, a fee task, a deposit kept or to refund); server written.';

do $$
begin
  -- whoever reads the meeting reads what the policy did to it (the meeting's own select policy decides)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'meeting_policy_events' and policyname = 'meeting_policy_events_select') then
    create policy meeting_policy_events_select on public.meeting_policy_events for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.meetings m
                          where m.organization_id = meeting_policy_events.organization_id and m.id = meeting_policy_events.meeting_id));
  end if;
end;
$$;

create or replace trigger meeting_policy_events_touch before insert or update on public.meeting_policy_events
  for each row execute function app.touch_row();
-- audited on insert, delete, a waive and an end only: the FKs' own set-null (a task or an entry removed, also inside the
-- business's own cascade, when no audit entry can be attached any more) writes no entry
create or replace trigger meeting_policy_events_audit after insert or delete or update of waived_at, ended_at on public.meeting_policy_events
  for each row execute function app.audit_row();

-- PKG-05 (a later file) names the class enrollment an event is about; until then every event is the meeting's own
alter table public.meeting_policy_events add column if not exists enrollment_id uuid;
create unique index if not exists meeting_policy_events_live_one on public.meeting_policy_events (organization_id, meeting_id)
  where enrollment_id is null and waived_at is null and ended_at is null;
-- ----------------------------------------------------------------------------
-- The policy in force for a business (null = none: off, no row, or no key)
-- ----------------------------------------------------------------------------
create or replace function app.cancellation_policy_of(p_org uuid) returns public.cancellation_policies
language sql stable security definer
set search_path = ''
as $$
  select p.* from public.cancellation_policies p
   where p.organization_id = p_org and p.enabled
     and coalesce(app.org_has_feature(p_org, 'cancellation_policy'), false)
$$;
revoke all on function app.cancellation_policy_of(uuid) from public, anon, authenticated, service_role;

-- PKG-02's choice of card for a contact and a meeting (the card ending first, then the oldest); the contact's active cards
-- are locked first in one order, so two writers never take the same last entry. Null = none usable.
create or replace function app.punch_card_for_meeting(p_org uuid, p_contact uuid, p_type uuid, p_starts_at timestamptz) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_day date;
  v_card uuid;
begin
  if p_contact is null or p_type is null then
    return null;
  end if;
  perform 1 from public.punch_cards c
    where c.organization_id = p_org and c.contact_id = p_contact and c.status = 'active'
    order by c.id
    for update;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
  v_day := (p_starts_at at time zone v_zone)::date;
  select c.id into v_card
    from public.punch_cards c
    join public.products p on p.organization_id = c.organization_id and p.id = c.product_id
   where c.organization_id = p_org and c.contact_id = p_contact and c.status = 'active'
     and (c.expires_on is null or c.expires_on >= v_day)
     and c.activated_at is not null
     and v_day >= (c.activated_at at time zone v_zone)::date
     and p_type = any(coalesce(p.punch_meeting_type_ids, '{}'::uuid[]))
     and c.entries_total > (select count(*) from public.punch_card_uses u
                             where u.organization_id = c.organization_id and u.card_id = c.id and u.returned_at is null)
   order by c.expires_on nulls last, c.activated_at, c.id
   limit 1;
  return v_card;
end;
$$;
revoke all on function app.punch_card_for_meeting(uuid, uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- A server task for the policy (one per event); the owner only while an active non-viewer, else unowned
create or replace function app.cancellation_policy_task(
  p_org uuid, p_owner uuid, p_contact uuid, p_lead uuid, p_title text, p_description text
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_task uuid;
  v_owner uuid;
begin
  select m.user_id into v_owner from public.memberships m
   where m.organization_id = p_org and m.user_id = p_owner and m.status = 'active' and m.role <> 'viewer';
  insert into public.tasks (organization_id, title, description, task_type, due_at, owner_id, contact_id, lead_id)
  values (p_org, left(p_title, 200), left(p_description, 2000), 'todo', now(), v_owner,
          p_contact, case when p_contact is null then p_lead end)
  returning id into v_task;
  return v_task;
end;
$$;
revoke all on function app.cancellation_policy_task(uuid, uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;

-- Ends a live event: gives its entry back and cancels its still-open task. p_manual = a person's waive (with the reason)
create or replace function app.meeting_policy_event_end(p_event public.meeting_policy_events, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_event.punch_card_use_id is not null then
    update public.punch_card_uses u
       set returned_at = now(), returned_by = auth.uid(),
           return_kind = case when p_reason is null then 'meeting' else 'manual' end,
           return_reason = p_reason
     where u.organization_id = p_event.organization_id and u.id = p_event.punch_card_use_id and u.returned_at is null;
  end if;
  if p_event.task_id is not null then
    update public.tasks t set status = 'cancelled'
     where t.organization_id = p_event.organization_id and t.id = p_event.task_id and t.status = 'open';
  end if;
  -- a deposit refund stands when the event is waived (the customer gets the entry back and the refund); it ends only when the
  -- meeting itself leaves cancelled or no_show
  if p_event.refund_task_id is not null and p_reason is null then
    update public.tasks t set status = 'cancelled'
     where t.organization_id = p_event.organization_id and t.id = p_event.refund_task_id and t.status = 'open';
  end if;
  update public.meeting_policy_events e
     set ended_at = case when p_reason is null then now() else e.ended_at end,
         waived_at = case when p_reason is not null then now() else e.waived_at end,
         waived_by = case when p_reason is not null then auth.uid() else e.waived_by end,
         waive_reason = coalesce(p_reason, e.waive_reason)
   where e.organization_id = p_event.organization_id and e.id = p_event.id;
end;
$$;
revoke all on function app.meeting_policy_event_end(public.meeting_policy_events, text) from public, anon, authenticated, service_role;

-- The words of an amount in shekels (agorot, two decimals only when needed)
create or replace function app.policy_amount_text(p_agorot integer) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_agorot % 100 = 0 then to_char(p_agorot / 100, 'FM999G999G990')
              else to_char(p_agorot / 100.0, 'FM999G999G990D00') end || ' ש"ח'
$$;
revoke all on function app.policy_amount_text(integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The meeting's status moves: the policy acts, or its live event ends
-- ----------------------------------------------------------------------------
create or replace function app.meetings_cancellation_policy() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_event public.meeting_policy_events;
  v_policy public.cancellation_policies;
  v_kind text;
  v_action text;
  v_card uuid;
  v_use uuid;
  v_task uuid;
  v_note text;
  v_deposit public.payment_links;
  v_kept boolean := false;
  v_refund integer;
  v_refund_task uuid;
  v_zone text;
  v_when text;
  v_claims text;
  v_claim_sub text;
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  -- a customer's move through the personal link (booking_manage_change) is not a cancel: nothing here. The mark names the old
  -- meeting and is honoured only without a session (the service route); a signed-in person never carries it.
  if auth.uid() is null and current_setting('app.booking_move_from', true) = new.id::text then
    return null;
  end if;
  -- leaving cancelled or no_show: the live event ends (its entry back, its open task cancelled)
  if old.status in ('cancelled', 'no_show') then
    for v_event in select * from public.meeting_policy_events e
                    where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                      and e.waived_at is null and e.ended_at is null loop
      perform app.meeting_policy_event_end(v_event, null);
    end loop;
  end if;
  if old.status <> 'planned' or new.is_block or new.status not in ('cancelled', 'no_show') then
    return null;
  end if;

  -- a deposit still waiting for payment cannot be paid once the meeting is cancelled or missed: the link is cancelled through
  -- the payment links' server path (closed_reason source_closed), as the server with no person
  if new.deposit_link_id is not null then
    select * into v_deposit from public.payment_links l
     where l.organization_id = new.organization_id and l.id = new.deposit_link_id;
    if v_deposit.status = 'pending' then
      v_claims := current_setting('request.jwt.claims', true);
      v_claim_sub := current_setting('request.jwt.claim.sub', true);
      if v_claims is not null then
        perform set_config('request.jwt.claims', '', true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', '', true);
      end if;
      perform set_config('app.payment_link_server', 'on', true);
      begin
        update public.payment_links l set status = 'cancelled'
         where l.organization_id = new.organization_id and l.id = new.deposit_link_id and l.status = 'pending';
      exception when others then
        if sqlstate in ('40P01', '40001', '55P03') then
          raise;
        end if;
        raise warning 'PKG-04: the deposit link of meeting % was not cancelled: % (%)', new.id, sqlerrm, sqlstate;
      end;
      perform set_config('app.payment_link_server', '', true);
      if v_claims is not null then
        perform set_config('request.jwt.claims', v_claims, true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', v_claim_sub, true);
      end if;
    end if;
    if v_deposit.status is distinct from 'paid' then
      v_deposit := null;
    end if;
  end if;

  if not app.org_writable(new.organization_id) then
    return null;
  end if;
  v_policy := app.cancellation_policy_of(new.organization_id);
  -- the kind of the move. The policy acts by itself only on the customer's cancel (no session: the personal booking link) and on
  -- a no-show; a cancel by a signed-in person records nothing automatic, but a paid deposit still gets a refund task
  if new.status = 'no_show' then
    v_kind := 'no_show';
  elsif auth.uid() is not null then
    v_kind := 'staff_cancel';
  elsif v_policy.id is not null and now() >= new.starts_at - make_interval(hours => v_policy.late_hours) then
    v_kind := 'late_cancel';
  else
    v_kind := 'early_cancel';
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = new.organization_id));
  v_when := to_char(new.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI');

  if v_kind in ('early_cancel', 'staff_cancel') then
    -- a paid deposit of a meeting cancelled in time, or by the business, goes back to the customer: a task for the meeting's owner
    if v_deposit.id is null or not coalesce(app.org_has_feature(new.organization_id, 'booking_deposits'), false)
       or exists (select 1 from public.meeting_policy_events e
                   where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                     and e.waived_at is null and e.ended_at is null) then
      return null;
    end if;
    v_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                'להחזיר מקדמה: ' || app.policy_amount_text(v_deposit.amount_agorot::integer),
                'הפגישה מ-' || v_when
                  || case when v_kind = 'staff_cancel' then ' בוטלה על ידי העסק' else ' בוטלה בזמן' end
                  || ', ולפי מדיניות הביטול המקדמה מוחזרת ללקוח. ההחזר נעשה מכרטיס התשלום.');
    insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id, fee_agorot, task_id)
    values (new.organization_id, new.id, v_kind, 'refund_deposit', new.contact_id, new.lead_id,
            v_deposit.amount_agorot::integer, v_task);
    return null;
  end if;

  if v_policy.id is null then
    return null;
  end if;
  v_action := case when v_kind = 'no_show' then v_policy.no_show_action else v_policy.late_cancel_action end;
  if new.contact_id is null and new.lead_id is null then
    return null;
  end if;
  -- the deposit is kept only when the action is a fee: with no action, or with an entry used, a paid deposit goes back
  if v_deposit.id is not null and v_action <> 'fee' and coalesce(app.org_has_feature(new.organization_id, 'booking_deposits'), false) then
    v_refund := v_deposit.amount_agorot::integer;
  end if;
  if v_action = 'none' and v_refund is null then
    return null;
  end if;
  -- one live event per meeting
  if exists (select 1 from public.meeting_policy_events e
              where e.organization_id = new.organization_id and e.meeting_id = new.id and e.enrollment_id is null
                and e.waived_at is null and e.ended_at is null) then
    return null;
  end if;

  if v_action = 'use_entry' then
    v_card := app.punch_card_for_meeting(new.organization_id, new.contact_id, new.meeting_type_id, new.starts_at);
    if v_card is not null and not exists (select 1 from public.punch_card_uses u
                                           where u.organization_id = new.organization_id and u.meeting_id = new.id
                                             and u.returned_at is null) then
      insert into public.punch_card_uses (organization_id, card_id, meeting_id, used_on, policy_kind)
      values (new.organization_id, v_card, new.id, (new.starts_at at time zone v_zone)::date, v_kind)
      returning id into v_use;
    else
      v_note := case when new.contact_id is null then 'no_person' else 'no_card' end;
    end if;
  else
    if v_deposit.id is not null then
      v_kept := true;
    else
      v_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                  case when v_kind = 'no_show' then 'דמי אי-הגעה: ' else 'דמי ביטול מאוחר: ' end
                    || app.policy_amount_text(v_policy.fee_agorot),
                  case when v_kind = 'no_show' then 'הלקוח לא הגיע לפגישה מ-' else 'הפגישה מ-' end || v_when
                    || case when v_kind = 'no_show' then '' else ' בוטלה מאוחר' end
                    || '. לפי מדיניות הביטול של העסק יש לגבות דמי ביטול.');
    end if;
  end if;
  if v_refund is not null then
    v_refund_task := app.cancellation_policy_task(new.organization_id, new.owner_id, new.contact_id, new.lead_id,
                       'להחזיר מקדמה: ' || app.policy_amount_text(v_refund),
                       case when v_kind = 'no_show' then 'הלקוח לא הגיע לפגישה מ-' || v_when
                            else 'הפגישה מ-' || v_when || ' בוטלה מאוחר' end
                         || case when v_action = 'use_entry' then ', ונוצלה כניסה מהכרטיסייה' else '' end
                         || '. לפי מדיניות הביטול של העסק המקדמה מוחזרת ללקוח. ההחזר נעשה מכרטיס התשלום.');
  end if;
  if v_action = 'none' then
    -- no action of the policy: the event records the refund alone, as an early cancel's
    insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id, fee_agorot, task_id,
                                              deposit_refund_agorot, refund_task_id)
    values (new.organization_id, new.id, v_kind, 'refund_deposit', new.contact_id, new.lead_id, v_refund, v_refund_task,
            v_refund, null);
    return null;
  end if;
  insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, contact_id, lead_id,
                                            punch_card_use_id, fee_agorot, deposit_kept, task_id, note,
                                            deposit_refund_agorot, refund_task_id)
  values (new.organization_id, new.id, v_kind, v_action, new.contact_id, new.lead_id, v_use,
          case when v_action = 'fee' then case when v_kept then v_deposit.amount_agorot::integer else v_policy.fee_agorot end end,
          v_kept, v_task, v_note, v_refund, v_refund_task);
  return null;
end;
$$;
revoke all on function app.meetings_cancellation_policy() from public, anon, authenticated, service_role;

-- named so that it runs before meetings_punch_card_use (triggers of one timing fire in name order)
create or replace trigger meetings_cancellation_policy after update of status on public.meetings
  for each row execute function app.meetings_cancellation_policy();

-- ----------------------------------------------------------------------------
-- A person waives a live event (owners, admins and managers by role who read the meeting)
-- ----------------------------------------------------------------------------
create or replace function public.meeting_policy_waive(p_org uuid, p_event uuid, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_event public.meeting_policy_events;
  v_meeting public.meetings;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not app.can_write(p_org) or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin', 'manager') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_event from public.meeting_policy_events e where e.organization_id = p_org and e.id = p_event for update;
  if v_event.id is not null then
    select * into v_meeting from public.meetings m where m.organization_id = p_org and m.id = v_event.meeting_id;
  end if;
  -- the meeting's own select rule (meetings_select; keep in step)
  if v_meeting.id is null or not (
       app.can_read_record(p_org, v_meeting.owner_id, null)
       or app.manages_meeting_organizer(p_org, v_meeting.owner_id)
       or v_meeting.created_by = auth.uid()
       or app.is_meeting_participant(p_org, v_meeting.id)
       or app.meeting_subject_ok(p_org, v_meeting.lead_id, v_meeting.contact_id, v_meeting.company_id, v_meeting.deal_id, false)) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'a reason is required' using errcode = 'P0001', hint = 'meeting_policy:reason';
  end if;
  if v_event.waived_at is not null or v_event.ended_at is not null then
    raise exception 'the event already ended' using errcode = 'P0001', hint = 'meeting_policy:ended';
  end if;
  -- a refund of a paid deposit is the customer's money: it is never waived (a waive would cancel the refund task)
  if v_event.action = 'refund_deposit' then
    raise exception 'a deposit refund is not waived' using errcode = 'P0001', hint = 'meeting_policy:refund';
  end if;
  perform app.meeting_policy_event_end(v_event, v_reason);
end;
$$;
revoke all on function public.meeting_policy_waive(uuid, uuid, text) from public, anon;
grant execute on function public.meeting_policy_waive(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The public pages show the policy (021712's bodies plus `policy`)
-- ----------------------------------------------------------------------------
create or replace function app.booking_policy_public(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_policy public.cancellation_policies := app.cancellation_policy_of(p_org);
begin
  if v_policy.id is null or (v_policy.late_cancel_action = 'none' and v_policy.no_show_action = 'none') then
    return null;
  end if;
  return jsonb_build_object('late_hours', v_policy.late_hours, 'late_cancel', v_policy.late_cancel_action,
                            'no_show', v_policy.no_show_action, 'fee_agorot', v_policy.fee_agorot);
end;
$$;
revoke all on function app.booking_policy_public(uuid) from public, anon, authenticated, service_role;

create or replace function app.booking_page_extras(p_page public.booking_pages) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_policy jsonb;
begin
  if p_page.id is null then
    return v_out;
  end if;
  if p_page.waitlist_enabled and coalesce(app.org_has_feature(p_page.organization_id, 'booking_waitlist'), false) then
    v_out := v_out || jsonb_build_object('waitlist', true);
  end if;
  if app.booking_deposit_amount(p_page) is not null then
    v_out := v_out || jsonb_build_object('deposit_agorot', p_page.deposit_agorot);
  end if;
  -- PKG-04: the cancellation policy in force
  v_policy := app.booking_policy_public(p_page.organization_id);
  if v_policy is not null then
    v_out := v_out || jsonb_build_object('policy', v_policy);
  end if;
  return v_out;
end;
$$;
revoke all on function app.booking_page_extras(public.booking_pages) from public, anon, authenticated, service_role;

create or replace function app.booking_manage_extras(p_meeting public.meetings) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_link public.payment_links;
  v_state text;
  v_out jsonb := '{}'::jsonb;
  v_policy jsonb;
begin
  -- PKG-04: the cancellation policy in force, and whether a cancel now would be late
  v_policy := app.booking_policy_public(p_meeting.organization_id);
  if v_policy is not null then
    v_out := jsonb_build_object('policy', v_policy,
      'policy_late_now', now() >= p_meeting.starts_at - make_interval(hours => (v_policy ->> 'late_hours')::integer));
  end if;
  if p_meeting.deposit_link_id is null then
    return v_out;
  end if;
  select * into v_link from public.payment_links l
   where l.organization_id = p_meeting.organization_id and l.id = p_meeting.deposit_link_id;
  if v_link.id is null then
    return v_out;
  end if;
  v_state := case when v_link.status = 'paid' then 'paid'
                  when v_link.status = 'pending' and v_link.expires_at > now() and v_link.hosted_url is not null then 'pending'
                  when v_link.status = 'pending' and v_link.expires_at > now() then 'preparing'
                  else 'closed' end;
  return v_out || jsonb_build_object('deposit', jsonb_build_object(
    'amount_agorot', v_link.amount_agorot,
    'state', v_state,
    'pay_url', case when v_state = 'pending' and p_meeting.status = 'planned' and p_meeting.ends_at > now() then v_link.hosted_url end));
end;
$$;
revoke all on function app.booking_manage_extras(public.meetings) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Conversion and merge move the events' person (review of 26 December 2026), as the waitlist and the enrollments
-- ----------------------------------------------------------------------------
create or replace function app.leads_policy_events_convert() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.meeting_policy_events e set lead_id = null, contact_id = new.converted_contact_id
   where e.organization_id = new.organization_id and e.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.leads_policy_events_convert() from public, anon, authenticated, service_role;

create or replace trigger leads_policy_events_convert after update of converted_contact_id on public.leads
  for each row
  when (new.converted_contact_id is not null and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_policy_events_convert();

create or replace function app.merge_policy_events() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.meeting_policy_events e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    update public.meeting_policy_events e set lead_id = new.lead_id
     where e.organization_id = new.organization_id and e.lead_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_policy_events() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_policy_events after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id')
  execute function app.merge_policy_events();

notify pgrst, 'reload schema';
