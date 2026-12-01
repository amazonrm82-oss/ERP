-- =============================================================================
-- APR-01, APR-02, DSC-02, QUO-20: approval rules and approval requests for quotes (wave 4)
-- =============================================================================
-- Spec 13.4: "כלל אישור: מתי נדרש (הנחה מעל X אחוזים, הצעה מעל סכום, זיכוי, החזר) ומי מאשר (מנהל הצוות, בעל תפקיד, או
-- משתמש מסוים)"; "בקשת האישור נשלחת כהתראה. המאשר מאשר או דוחה עם הערה, גם מהנייד. הפעולה חסומה עד האישור, והכול נרשם
-- ביומן הביקורת". DSC-02: a discount ceiling by role (a member up to 10%), above it a manager approves before sending.
-- QUO-20: a manager approves an exceptional discount before a quote is sent.
--
-- Scope of this migration: quotes (kinds quote_discount and quote_amount). Credit invoices (DOC-14) and refunds (PAY-08,
-- LNK-07) are a follow-up: their paths are pinned by md5 (tests 381, 387) and today only owners and admins (or holders of
-- the credit keys) reach them; owner (570) א: later. The kind list is closed here and grows with them. Also a follow-up (review M3): orders
-- (a manual draft order's prices and discounts are not judged when public.order_confirm numbers it) and deal lines (a deal
-- line's discount needs no approval); both wait for the owner.
--
-- Plan key `approvals` (owner (527) ב: a new wave 4 capability, pro and up; the spec's plan table, chapter 16, says the
-- same: personal no, basic no, pro yes, business yes). The fallback (app.plan_key_defaults) is off. Mirrored by
-- PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts and PLAN_CAPABILITIES (built). Without the key no rule applies
-- (quote_send never asks), rules cannot be added, changed or switched on, and no request can be made; switching a rule
-- off, deleting it, deciding and withdrawing a request stay allowed (the safe side).
--
-- public.approval_rules (managed by owners and admins of a writable business; members read; audited; at most 50):
--   kind              quote_discount (threshold_bp: the quote's overall discount above X percent, in basis points) |
--                     quote_amount (threshold_agorot: the quote's net BEFORE VAT, after line and document discounts,
--                     above X (owner (560) ב); worst case: every optional line ticked, since the customer may tick them
--                     all on the quote's page; review H1).
--   requester_roles   which senders the rule binds: a subset of manager | member (DSC-02: a ceiling per role is a rule
--                     per role). Owners AND admins never need an approval (owner (569) ב); a viewer cannot send.
--   approver_kind     team_manager (a manager, team_members.is_manager, of a team the requester belongs to or of a parent
--                     team up the PRM-05 chain) | role (an active member of approver_role: owner, admin or manager) |
--                     user (approver_user_id). The requester never approves their own request. When the kind names
--                     nobody (no team manager, nobody of that role but the requester, the user left), the active owners
--                     and admins approve instead. An active owner may always approve, and in a team_manager step any
--                     active admin too (owner (573) ב). Only the step's own approvers are notified.
-- The quote's discount (owner (561) א: lines and document together), through app.document_totals in the quote's own
-- mode, before line and document discounts against after them: given = gross - (subtotal - document discount). It is
-- judged on the WORST set of lines the customer can accept (review H-1 of the delta review): the lines that are not
-- optional, plus every prefix of the optional lines taken by their own discount from the largest (when every line is
-- optional, also each one alone); the largest given / gross wins. Owner (562) ב: a product line typed below its
-- reference price counts too; the reference is the LARGER of the customer's PL-03 price (the quote contact's list, that
-- contact's company's, the quote company's; active and valid on the quote's date; the tier of the line's quantity; a
-- discount tier through app.price_list_discounted; no list = the product's price) and the price of the line's own list
-- (review M-1, lead's choice: a rep who names a deep list never hides a discount), carried into the quote's VAT mode by
-- app.product_line_price; (reference - typed unit price) x quantity, half up, when positive, joins both gross and given.
-- A free line (no product) has no reference. A rule applies when given x 10000 > threshold_bp x gross (exact).
-- (021422 replaces this reference with owner (575) ב's one measure: the catalog price, or the price of an approved
-- list the line is not below; the customer's list never lowers it.)
--
-- public.approval_requests (written only by the definer RPCs below; audited; one pending request per quote):
--   steps             a snapshot of every rule that applied when asked ({rule_id, kind, threshold_bp, threshold_agorot,
--                     approver_kind, approver_role, approver_user_id, approved_by, approved_at}); a later change of a
--                     rule does not change a request. Each step needs one approval by someone it entitles (judged when
--                     deciding: teams and roles as they are then); the request is approved when every step is.
--   fingerprint       app.quote_approval_fingerprint of the draft when asked: the pricing inputs ONLY (owner (563) ב, which
--                     replaces review M1): each item line's product, quantity, unit price, line discount, optional flag,
--                     vat_exempt and billing; the document discount; the VAT mode (prices_include_vat, no_vat_reason).
--                     Title, notes, terms, dates, the payment schedule and the customer are left out on purpose: changing
--                     them keeps the approval. A change of a pricing input voids the request: deciding it answers
--                     `voided`, and an approved request whose fingerprint no longer matches does not count when sending.
--                     app.quote_fingerprint (test 253) is not changed.
--   status            pending | approved | declined | withdrawn | voided.
--   note / decision_note   the requester's note and the approver's note (a decline needs one), 1..500 characters.
-- Read: the requester, owners and admins, and whoever reads the quote (quotes_select under the caller's RLS). Approvers
-- who cannot read the quote see what they need through public.approval_inbox, which answers no quote title (review L1:
-- the page reads titles under the caller's own RLS).
-- Erasure (review M2): trigger audit_log_approval_requests_erase answers the `erase` audit entry that app.audit_erase_core
-- writes for a deal or contact (the pattern of PRK-02's audit_log_privacy_requests_erase; app.audit_erase_core itself is
-- not redefined): the requests of that record's quotes, detached sent ones included (former_deal_id, former_contact_id),
-- lose note and decision_note, and their own audit entries become {"erased": true}. Drafts go with their record (cascade).
-- Quotes never hang on a lead; a company is never a quote's only parent (quotes_has_parent).
--
-- Enforcement: public.quote_send (020310's body plus the marked lines) refuses a quote that needs an approval for the
-- sender's role and has no approved request of its current fingerprint covering every rule that applies now (hint
-- approval:required).
--
-- RPCs (security definer, search_path ''; the permission checks come first):
--   public.quote_approval_state(org, quote)          what the quote screen shows (editors, requesters, approvers).
--   public.approval_request_quote(org, quote, note)  who may edit the draft asks; key `approvals`; notifies approvers.
--   public.approval_decide(org, request, decision, note)  an entitled approver approves or declines; notifies the requester.
--   public.approval_withdraw(org, request)           the requester, or who may edit the quote, withdraws a pending one.
--   public.approval_inbox(org)                       the pending requests the caller may decide, and the caller's own.
--                                                     It and public.approval_waiting_count read the newest 200 pending
--                                                     requests of the business (an older one is still decided from its
--                                                     quote's page).
--   public.approval_waiting_count(org)               how many requests wait for the caller's decision (the menu badge; owner
--                                                     (571) ב: "אישורים" in the menu for owners, admins and managers).
-- Notification kind 'approval' (mutable, shown in the settings), entity_type 'approval_request'. Notices name no quote
-- title and no customer.
-- Owner's answers of 30 November 2026 kept as built: (564) א owners and admins approve when a rule names nobody; (565) א an
-- owner may always approve; (566) א each matching rule needs its approver; (567) א without the key rules do not apply and
-- are kept for a return; (568) א a decline needs a reason, an approval does not.
--
-- Every statement is safe to run twice. No statement starts with drop; no row removal.

-- ----------------------------------------------------------------------------
-- The plan key: pro and up (owner (527) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "approvals": false } },
  "basic": { "limits": {}, "features": { "approvals": false } },
  "pro": { "limits": {}, "features": { "approvals": true } },
  "business": { "limits": {}, "features": { "approvals": true } }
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
   set features = jsonb_build_object('approvals', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'approvals');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021405's body plus approvals)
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
    "approvals": false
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

-- public.plans_public: 021420's body plus 'approvals' (a built capability of PLAN_CAPABILITIES, after 'computed_fields';
-- test 344's pin rechecked). Nothing else changes: no new field, table, argument or grant.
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
              'custom_reports', 'dashboards',
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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

-- ----------------------------------------------------------------------------
-- The notification kind (mutable, shown in the settings): an approval was asked of me, or my request was decided.
-- ----------------------------------------------------------------------------
alter table public.notifications
  drop constraint if exists notifications_kinds,
  add constraint notifications_kinds check (type in (
    'system', 'assigned', 'task_reminder', 'inquiry', 'automation',
    'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
    'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
    'library_viewed', 'approval'));

alter table public.notification_settings
  drop constraint if exists notification_settings_kinds,
  add constraint notification_settings_kinds check (
    muted <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                   'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                   'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                   'library_viewed', 'approval']
    and no_push <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                         'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                         'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                         'library_viewed', 'approval']);

-- ----------------------------------------------------------------------------
-- The rules
-- ----------------------------------------------------------------------------
create table if not exists public.approval_rules (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  kind              text not null check (kind in ('quote_discount', 'quote_amount')),
  threshold_bp      integer check (threshold_bp is null or threshold_bp between 0 and 9999),
  threshold_agorot  bigint check (threshold_agorot is null or threshold_agorot between 0 and 1000000000000),
  currency          text not null default 'ILS' check (currency = 'ILS'),
  requester_roles   text[] not null default array['manager', 'member']::text[],
  approver_kind     text not null check (approver_kind in ('team_manager', 'role', 'user')),
  approver_role     text check (approver_role is null or approver_role in ('owner', 'admin', 'manager')),
  approver_user_id  uuid,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint approval_rules_threshold_shape check (
    (kind = 'quote_discount' and threshold_bp is not null and threshold_agorot is null)
    or (kind = 'quote_amount' and threshold_agorot is not null and threshold_bp is null)),
  constraint approval_rules_roles_shape check (
    cardinality(requester_roles) between 1 and 2
    and requester_roles <@ array['manager', 'member']::text[]),
  constraint approval_rules_approver_shape check (
    (approver_kind = 'role') = (approver_role is not null)
    and (approver_kind = 'user' or approver_user_id is null)),
  -- a member who leaves: the rule names nobody and falls back to the owners and admins
  constraint approval_rules_approver_user_fkey foreign key (organization_id, approver_user_id)
    references public.memberships (organization_id, user_id) on delete set null (approver_user_id)
);
create index if not exists approval_rules_org_idx on public.approval_rules (organization_id, kind) where is_active;
create index if not exists approval_rules_approver_user_idx on public.approval_rules (organization_id, approver_user_id);

comment on table public.approval_rules is
  'APR-01 / DSC-02: when a quote needs an approval before it is sent, and who approves; owners and admins manage; plan key approvals';

alter table public.approval_rules enable row level security;
revoke all on public.approval_rules from anon, authenticated;
grant select, delete on public.approval_rules to authenticated;
grant insert (organization_id, kind, threshold_bp, threshold_agorot, currency, requester_roles, approver_kind, approver_role,
              approver_user_id, is_active)
  on public.approval_rules to authenticated;
grant update (threshold_bp, threshold_agorot, requester_roles, approver_kind, approver_role, approver_user_id, is_active)
  on public.approval_rules to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'approval_rules' and policyname = 'approval_rules_select') then
    create policy approval_rules_select on public.approval_rules for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'approval_rules' and policyname = 'approval_rules_insert') then
    create policy approval_rules_insert on public.approval_rules for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'approval_rules' and policyname = 'approval_rules_update') then
    create policy approval_rules_update on public.approval_rules for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'approval_rules' and policyname = 'approval_rules_delete') then
    create policy approval_rules_delete on public.approval_rules for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger approval_rules_touch before update on public.approval_rules
  for each row execute function app.touch_row();
create or replace trigger approval_rules_audit after insert or update or delete on public.approval_rules
  for each row execute function app.audit_row();

-- The plan key, the named approver and the cap (definer: it counts the business's rows and reads memberships)
create or replace function app.approval_rules_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- a person needs the key to add, change or switch on a rule; switching one OFF (nothing else changed) never does
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'approvals'), false)
     and not (tg_op = 'UPDATE'
              and old.is_active and not new.is_active
              and row(new.threshold_bp, new.threshold_agorot, new.requester_roles, new.approver_kind, new.approver_role,
                      new.approver_user_id)
                  is not distinct from row(old.threshold_bp, old.threshold_agorot, old.requester_roles, old.approver_kind,
                                           old.approver_role, old.approver_user_id)) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  -- a named approver: an active member who is not a viewer, when a person names them (a later change keeps the value)
  if auth.uid() is not null and new.approver_kind = 'user'
     and (tg_op = 'INSERT' or new.approver_user_id is distinct from old.approver_user_id
          or new.approver_kind is distinct from old.approver_kind)
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.approver_user_id
                        and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the approver is not an active member' using errcode = 'P0001', hint = 'approval_rule:approver';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('approval_rules:' || new.organization_id::text, 0));
    if (select count(*) from public.approval_rules r where r.organization_id = new.organization_id) >= 50 then
      raise exception 'too many approval rules' using errcode = 'P0001', hint = 'approval_rules:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.approval_rules_guard() from public, anon, authenticated;
create or replace trigger approval_rules_guard before insert or update on public.approval_rules
  for each row execute function app.approval_rules_guard();

-- ----------------------------------------------------------------------------
-- The requests
-- ----------------------------------------------------------------------------
create table if not exists public.approval_requests (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  subject_type     text not null default 'quote' check (subject_type in ('quote')),
  quote_id         uuid not null,
  requested_by     uuid references auth.users (id) on delete set null,
  requester_role   text check (requester_role is null or requester_role in ('manager', 'member')),
  fingerprint      text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  discount_bp      integer check (discount_bp is null or discount_bp between 0 and 10000),
  amount_agorot    bigint,
  currency         text not null default 'ILS' check (currency = 'ILS'),
  steps            jsonb not null check (jsonb_typeof(steps) = 'array'),
  status           text not null default 'pending'
                   check (status in ('pending', 'approved', 'declined', 'withdrawn', 'voided')),
  note             text check (note is null or char_length(note) between 1 and 500),
  decided_by       uuid references auth.users (id) on delete set null,
  decided_at       timestamptz,
  decision_note    text check (decision_note is null or char_length(decision_note) between 1 and 500),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint approval_requests_quote_fkey foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id) on delete cascade
);
create index if not exists approval_requests_quote_idx on public.approval_requests (organization_id, quote_id);
create unique index if not exists approval_requests_one_pending on public.approval_requests (organization_id, quote_id)
  where status = 'pending';
create index if not exists approval_requests_pending_idx on public.approval_requests (organization_id, created_at)
  where status = 'pending';
create index if not exists approval_requests_requester_idx on public.approval_requests (organization_id, requested_by, created_at);

comment on table public.approval_requests is
  'APR-02: an approval asked for a quote before it is sent; written only by the approval RPCs; audited';

alter table public.approval_requests enable row level security;
revoke all on public.approval_requests from anon, authenticated;
grant select on public.approval_requests to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'approval_requests' and policyname = 'approval_requests_select') then
    create policy approval_requests_select on public.approval_requests for select to authenticated
      using (app.is_member(organization_id)
             and (requested_by = auth.uid()
                  or app.is_admin(organization_id)
                  or exists (select 1 from public.quotes q
                              where q.organization_id = approval_requests.organization_id and q.id = approval_requests.quote_id)));
  end if;
  -- no client writes: no insert, update or delete grant (as quote_views); only the select policy
end;
$$;

create or replace trigger approval_requests_touch before update on public.approval_requests
  for each row execute function app.touch_row();
create or replace trigger approval_requests_audit after insert or update or delete on public.approval_requests
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The quote's discount and amount, and the rules that apply to it
-- ----------------------------------------------------------------------------
-- The reference unit price of a product line (owner (562) ב; review M-1), in the quote's own VAT mode at its rate: the
-- LARGER of
--   * the customer reference: PL-03's price from the customer's list (the quote contact's list, that contact's company's,
--     the quote company's; active and valid on the quote's date; the tier with the largest min_quantity not above the
--     line's quantity: a fixed tier price with its own VAT mode, or a discount off the product's price), else the
--     product's own price;
--   * the price of the line's own price list (when that list is active and valid on the quote's date and holds a tier),
-- so naming a deep list on the line never hides a price below the customer's (lead's choice, the safe side).
-- Null for a free line.
create or replace function app.quote_line_reference_price(p_quote public.quotes, p_line public.quote_lines) returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_base bigint;
  v_base_incl boolean;
  v_kind text;
  v_rate integer := greatest(coalesce(p_quote.vat_rate_bp, 0), 0);
  v_customer bigint;
  v_own bigint;
  v_list uuid;
  v_tier record;
begin
  if p_line.product_id is null then
    return null;
  end if;
  select p.price_agorot, p.price_includes_vat, p.vat_kind into v_base, v_base_incl, v_kind
    from public.products p where p.organization_id = p_quote.organization_id and p.id = p_line.product_id;
  if not found or v_base is null then
    return null;
  end if;
  v_base_incl := v_kind = 'taxable' and coalesce(v_base_incl, false);
  v_customer := app.product_line_price(v_base, v_base_incl, v_kind, p_quote.prices_include_vat, v_rate);
  if not app.org_has_feature(p_quote.organization_id, 'price_lists') then
    return v_customer;
  end if;
  -- the customer's list
  select l.id into v_list
    from (values (1, (select c.price_list_id from public.contacts c
                       where c.organization_id = p_quote.organization_id and c.id = p_quote.contact_id)),
                 (2, (select co.price_list_id from public.contacts c
                        join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id
                       where c.organization_id = p_quote.organization_id and c.id = p_quote.contact_id)),
                 (3, (select co.price_list_id from public.companies co
                       where co.organization_id = p_quote.organization_id and co.id = p_quote.company_id))) as o(n, list_id)
    join public.price_lists l on l.organization_id = p_quote.organization_id and l.id = o.list_id
   where l.is_active
     and (l.valid_from is null or l.valid_from <= p_quote.quote_date)
     and (l.valid_to is null or l.valid_to >= p_quote.quote_date)
   order by o.n
   limit 1;
  if v_list is not null then
    select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier
      from public.price_list_lines t
     where t.organization_id = p_quote.organization_id and t.price_list_id = v_list and t.product_id = p_line.product_id
       and t.min_quantity <= p_line.quantity
     order by t.min_quantity desc, t.id
     limit 1;
    if found then
      if v_tier.price_agorot is not null then
        v_customer := app.product_line_price(v_tier.price_agorot, v_kind = 'taxable' and coalesce(v_tier.price_includes_vat, false),
                                             v_kind, p_quote.prices_include_vat, v_rate);
      elsif v_tier.discount_bp is not null then
        v_customer := app.product_line_price(app.price_list_discounted(v_base, v_tier.discount_bp), v_base_incl, v_kind,
                                             p_quote.prices_include_vat, v_rate);
      end if;
    end if;
  end if;
  -- the line's own list (review M-1): counts only when it is higher
  if p_line.price_list_id is not null then
    select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier
      from public.price_lists l
      join public.price_list_lines t on t.organization_id = l.organization_id and t.price_list_id = l.id
     where l.organization_id = p_quote.organization_id and l.id = p_line.price_list_id and l.is_active
       and (l.valid_from is null or l.valid_from <= p_quote.quote_date)
       and (l.valid_to is null or l.valid_to >= p_quote.quote_date)
       and t.product_id = p_line.product_id and t.min_quantity <= p_line.quantity
     order by t.min_quantity desc, t.id
     limit 1;
    if found then
      if v_tier.price_agorot is not null then
        v_own := app.product_line_price(v_tier.price_agorot, v_kind = 'taxable' and coalesce(v_tier.price_includes_vat, false),
                                        v_kind, p_quote.prices_include_vat, v_rate);
      elsif v_tier.discount_bp is not null then
        v_own := app.product_line_price(app.price_list_discounted(v_base, v_tier.discount_bp), v_base_incl, v_kind,
                                        p_quote.prices_include_vat, v_rate);
      end if;
    end if;
  end if;
  return greatest(v_customer, v_own);
end;
$$;
revoke all on function app.quote_line_reference_price(public.quotes, public.quote_lines) from public, anon, authenticated, service_role;

-- gross and given of one set of lines (the jsonb of app.document_totals) with the document discount, plus what its lines
-- typed below their reference take off (p_below, added to both). A set the totals rule refuses (a document discount in
-- agorot above its subtotal) counts as given = gross: the whole of it is given away.
create or replace function app.approval_subset_parts(p_lines jsonb, p_below numeric, p_rate integer, p_mode boolean,
                                                     p_discount_bp integer, p_discount_agorot bigint,
                                                     out gross numeric, out given numeric)
language plpgsql immutable
set search_path = ''
as $$
declare
  v_totals jsonb;
begin
  begin
    v_totals := app.document_totals(p_lines, greatest(coalesce(p_rate, 0), 0), coalesce(p_mode, false), p_discount_bp,
                                    p_discount_agorot);
  exception when sqlstate '22023' then
    select coalesce(sum(div(2 * (e.value ->> 'unit_price_agorot')::numeric * ((e.value ->> 'quantity')::numeric * 1000) + 1000, 2000)), 0)
      into gross from jsonb_array_elements(p_lines) e;
    gross := gross + coalesce(p_below, 0);
    given := gross;
    return;
  end;
  select coalesce(sum((e.value ->> 'amount_agorot')::numeric), 0) into gross from jsonb_array_elements(v_totals -> 'lines') e;
  given := greatest(gross - ((v_totals ->> 'subtotal_agorot')::numeric - (v_totals ->> 'document_discount_agorot')::numeric), 0)
           + coalesce(p_below, 0);
  gross := gross + coalesce(p_below, 0);
end;
$$;
revoke all on function app.approval_subset_parts(jsonb, numeric, integer, boolean, integer, bigint) from public, anon, authenticated, service_role;

-- The discount rule judges the WORST set of lines the customer can accept (review H-1): base = the lines that are not
-- optional; the optional lines are taken in order of their own discount (line discount and below-reference, against the
-- line before them) from the largest, and every prefix base + o1, base + o1 + o2, ... is a candidate (base alone too when
-- it holds a line; when every line is optional, each optional line alone is a candidate as well). gross / given / below
-- are those of the candidate with the largest given / gross, each through app.document_totals with the document
-- discount. net = the net before VAT with EVERY line ticked (the amount rule's worst case, owner (560) ב). readable =
-- false when the whole quote's lines cannot be read by the totals rule: the caller then applies every rule.
create or replace function app.quote_discount_parts(p_quote public.quotes, out gross numeric, out given numeric,
                                                    out below numeric, out net numeric, out readable boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_rate integer := greatest(coalesce(p_quote.vat_rate_bp, 0), 0);
  v_base jsonb := '[]'::jsonb;
  v_base_below numeric := 0;
  v_all jsonb := '[]'::jsonb;
  v_opt record;
  v_lines jsonb;
  v_below numeric;
  v_parts record;
  v_totals jsonb;
  v_single record;
  v_items jsonb;
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  -- every item line with its own below-reference amount and its own discount ratio (one jsonb array; no table is written)
  select coalesce(jsonb_agg(jsonb_build_object('opt', x.is_optional, 'line', x.line, 'below', x.below, 'ratio', x.ratio,
                                                'n', x.n)), '[]'::jsonb)
    into v_items
    from (select l.is_optional,
                 jsonb_build_object('quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot,
                                    'discount_bp', l.discount_bp, 'discount_agorot', l.discount_agorot,
                                    'vat_exempt', l.vat_exempt) as line,
                 b.below,
                 case when a.amount + b.below > 0
                      then (least(coalesce(l.discount_agorot, round(a.amount * coalesce(l.discount_bp, 0) / 10000.0)), a.amount)
                            + b.below) / (a.amount + b.below)
                      else 0 end as ratio,
                 row_number() over (order by l.position, l.id) as n
            from public.quote_lines l
            cross join lateral (select round(l.unit_price_agorot::numeric * l.quantity) as amount) a
            cross join lateral (select greatest(round((coalesce(app.quote_line_reference_price(p_quote, l), l.unit_price_agorot)
                                                      - l.unit_price_agorot)::numeric * l.quantity), 0) as below) b
           where l.organization_id = p_quote.organization_id and l.quote_id = p_quote.id and l.kind = 'item') x;

  -- the amount rule: every line ticked
  select coalesce(jsonb_agg(i.value -> 'line' order by (i.value ->> 'n')::integer), '[]'::jsonb) into v_all
    from jsonb_array_elements(v_items) i;
  begin
    v_totals := app.document_totals(v_all, v_rate, p_quote.prices_include_vat, p_quote.discount_bp, p_quote.discount_agorot);
  exception when sqlstate '22023' then
    return;
  end;
  net := (v_totals ->> 'net_total_agorot')::numeric;
  readable := true;

  select coalesce(jsonb_agg(i.value -> 'line' order by (i.value ->> 'n')::integer), '[]'::jsonb),
         coalesce(sum((i.value ->> 'below')::numeric), 0)
    into v_base, v_base_below
    from jsonb_array_elements(v_items) i where not (i.value ->> 'opt')::boolean;

  -- base alone (when it holds a line)
  if jsonb_array_length(v_base) > 0 then
    select * into v_parts from app.approval_subset_parts(v_base, v_base_below, v_rate, p_quote.prices_include_vat,
                                                         p_quote.discount_bp, p_quote.discount_agorot);
    gross := v_parts.gross; given := v_parts.given; below := v_base_below;
  else
    -- every line optional: each optional line alone
    for v_single in select i.value -> 'line' as line, (i.value ->> 'below')::numeric as below
                      from jsonb_array_elements(v_items) i where (i.value ->> 'opt')::boolean loop
      select * into v_parts from app.approval_subset_parts(jsonb_build_array(v_single.line), v_single.below, v_rate,
                                                           p_quote.prices_include_vat, p_quote.discount_bp, p_quote.discount_agorot);
      if v_parts.gross > 0 and (gross = 0 or v_parts.given * gross > given * v_parts.gross) then
        gross := v_parts.gross; given := v_parts.given; below := v_single.below;
      end if;
    end loop;
  end if;
  -- the prefixes of the optional lines, the largest own discount first
  v_lines := v_base;
  v_below := v_base_below;
  for v_opt in select i.value -> 'line' as line, (i.value ->> 'below')::numeric as below
                 from jsonb_array_elements(v_items) i where (i.value ->> 'opt')::boolean
                order by (i.value ->> 'ratio')::numeric desc, (i.value ->> 'n')::integer loop
    v_lines := v_lines || jsonb_build_array(v_opt.line);
    v_below := v_below + v_opt.below;
    select * into v_parts from app.approval_subset_parts(v_lines, v_below, v_rate, p_quote.prices_include_vat,
                                                         p_quote.discount_bp, p_quote.discount_agorot);
    if v_parts.gross > 0 and (gross = 0 or v_parts.given * gross > given * v_parts.gross) then
      gross := v_parts.gross; given := v_parts.given; below := v_below;
    end if;
  end loop;
end;
$$;
revoke all on function app.quote_discount_parts(public.quotes) from public, anon, authenticated, service_role;

-- {discount_bp, amount_agorot, steps}: the active rules of the business that apply to this quote sent by a person of this
-- role (empty without the plan key, for an owner, a viewer or nobody). discount_bp is shown rounded half up; the rule
-- compares exactly. amount_agorot is the net before VAT, worst case (every optional line ticked); below_list is true when a
-- product line is priced below its reference. Lines the totals rule cannot read make every rule of the role apply.
create or replace function app.quote_approval_needs(p_quote public.quotes, p_role text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_parts record;
  v_steps jsonb;
  v_discount_bp integer;
begin
  select * into v_parts from app.quote_discount_parts(p_quote);
  v_discount_bp := case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end;
  -- owners and admins never need an approval (owner (569) ב)
  if p_role is null or p_role not in ('manager', 'member')
     or not coalesce(app.org_has_feature(p_quote.organization_id, 'approvals'), false) then
    v_steps := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'rule_id', r.id,
             'kind', r.kind,
             'threshold_bp', r.threshold_bp,
             'threshold_agorot', r.threshold_agorot,
             'approver_kind', r.approver_kind,
             'approver_role', r.approver_role,
             'approver_user_id', r.approver_user_id,
             'approved_by', null,
             'approved_at', null) order by r.kind, r.created_at, r.id), '[]'::jsonb)
      into v_steps
      from public.approval_rules r
     where r.organization_id = p_quote.organization_id
       and r.is_active
       and p_role = any (r.requester_roles)
       and ((r.kind = 'quote_discount' and v_parts.gross > 0 and v_parts.given * 10000 > r.threshold_bp::numeric * v_parts.gross)
            or (r.kind = 'quote_amount' and v_parts.net > r.threshold_agorot)
            or not v_parts.readable);
  end if;
  return jsonb_build_object('discount_bp', v_discount_bp, 'amount_agorot', v_parts.net::bigint,
                            'below_list', v_parts.below > 0, 'steps', v_steps);
end;
$$;
revoke all on function app.quote_approval_needs(public.quotes, text) from public, anon, authenticated, service_role;

-- Who a step names, the requester left out: active members who are not viewers; when that is nobody, the active owners and
-- admins (the requester left out). An empty array = nobody can approve.
create or replace function app.approval_step_approvers(p_org uuid, p_step jsonb, p_requester uuid) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_kind text := p_step ->> 'approver_kind';
  v_users uuid[];
begin
  if v_kind = 'team_manager' then
    with recursive chain as (
      select t.id, t.parent_team_id, 1 as depth
        from public.team_members tm
        join public.teams t on t.organization_id = tm.organization_id and t.id = tm.team_id
       where tm.organization_id = p_org and tm.user_id = p_requester
      union all
      select t.id, t.parent_team_id, c.depth + 1
        from public.teams t
        join chain c on t.id = c.parent_team_id
       where t.organization_id = p_org and c.depth < 10
    )
    select array_agg(distinct tm.user_id) into v_users
      from chain c
      join public.team_members tm on tm.organization_id = p_org and tm.team_id = c.id and tm.is_manager
      join public.memberships m on m.organization_id = p_org and m.user_id = tm.user_id
     where m.status = 'active' and m.role <> 'viewer' and tm.user_id is distinct from p_requester;
  elsif v_kind = 'role' then
    select array_agg(m.user_id) into v_users
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role::text = p_step ->> 'approver_role'
       and m.user_id is distinct from p_requester;
  elsif v_kind = 'user' then
    select array_agg(m.user_id) into v_users
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role <> 'viewer'
       and (p_step ->> 'approver_user_id') is not null
       and m.user_id = (p_step ->> 'approver_user_id')::uuid
       and m.user_id is distinct from p_requester;
  end if;
  if coalesce(cardinality(v_users), 0) = 0 then
    select array_agg(m.user_id) into v_users
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')
       and m.user_id is distinct from p_requester;
  end if;
  return coalesce(v_users, '{}'::uuid[]);
end;
$$;
revoke all on function app.approval_step_approvers(uuid, jsonb, uuid) from public, anon, authenticated, service_role;

-- May this user approve this step now: never the requester; an active member who is not a viewer; an active owner always,
-- else whoever the step names (app.approval_step_approvers).
create or replace function app.approval_may_decide(p_org uuid, p_step jsonb, p_requester uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_user is not null
     and p_user is distinct from p_requester
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and m.role <> 'viewer')
     and (exists (select 1 from public.memberships m
                   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
                     and (m.role = 'owner'
                          -- owner (573) ב: a team manager step may also be approved by any admin
                          or (m.role = 'admin' and p_step ->> 'approver_kind' = 'team_manager')))
          or p_user = any (app.approval_step_approvers(p_org, p_step, p_requester)))
$$;
revoke all on function app.approval_may_decide(uuid, jsonb, uuid, uuid) from public, anon, authenticated, service_role;

-- The fingerprint an approval is given for: the pricing inputs only (owner (563) ב). Each item line's product, quantity,
-- unit price, line discount, optional flag, vat_exempt and billing (by line id); the document discount; the VAT mode.
-- Title, notes, terms, dates, schedule and customer are left out on purpose. app.quote_fingerprint is not used or changed.
create or replace function app.quote_approval_fingerprint(p_quote public.quotes) returns text
language sql stable security definer
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'mode', jsonb_build_array(p_quote.prices_include_vat, p_quote.no_vat_reason),
    'discount', jsonb_build_array(p_quote.discount_bp, p_quote.discount_agorot),
    'lines', coalesce((select jsonb_agg(jsonb_build_array(l.id, l.product_id, l.quantity, l.unit_price_agorot, l.discount_bp,
                                                         l.discount_agorot, l.is_optional, l.vat_exempt, l.billing)
                                        order by l.id)
                         from public.quote_lines l
                        where l.organization_id = p_quote.organization_id and l.quote_id = p_quote.id
                          and l.kind = 'item'), '[]'::jsonb)
  )::text, 'UTF8')), 'hex');
$$;
revoke all on function app.quote_approval_fingerprint(public.quotes) from public, anon, authenticated, service_role;

-- Whether the quote, as it is now, holds an approval that covers every step that applies now: an approved request of the
-- same fingerprint whose steps name each of these rules.
create or replace function app.quote_approval_valid(p_quote public.quotes, p_steps jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.approval_requests r
     where r.organization_id = p_quote.organization_id and r.quote_id = p_quote.id
       and r.status = 'approved'
       and r.fingerprint = app.quote_approval_fingerprint(p_quote)
       and not exists (
         select 1 from jsonb_array_elements(coalesce(p_steps, '[]'::jsonb)) s
          where not exists (select 1 from jsonb_array_elements(r.steps) a where a.value ->> 'rule_id' = s.value ->> 'rule_id')))
$$;
revoke all on function app.quote_approval_valid(public.quotes, jsonb) from public, anon, authenticated, service_role;

-- A note: one line of 1..500 characters, white space folded; empty = null
create or replace function app.approval_note(p_note text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
  if v is not null and char_length(v) > 500 then
    raise exception 'the note is too long' using errcode = 'P0001', hint = 'approval:note';
  end if;
  return v;
end;
$$;
revoke all on function app.approval_note(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Sending: 020310's quote_send, plus the approval check (marked APR)
-- ----------------------------------------------------------------------------
create or replace function public.quote_send(p_org uuid, p_quote uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_contact record;
  v_company_name text;
  v_name text;
  v_number bigint;
  v_display text;
  v_need jsonb;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote for update;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_quote.status <> 'draft' then
    raise exception 'the quote was already sent' using errcode = 'P0001', hint = 'quote:frozen';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;
  if not exists (select 1 from public.quote_lines l where l.organization_id = p_org and l.quote_id = p_quote and l.kind = 'item') then
    raise exception 'a quote needs a line' using errcode = 'P0001', hint = 'quote:empty';
  end if;
  -- GAP-09: a payment schedule, when the quote has one, adds up to exactly 100% when it is sent
  if exists (select 1 from public.quote_payment_steps s where s.organization_id = p_org and s.quote_id = p_quote)
     and (select sum(s.percent_bp) from public.quote_payment_steps s where s.organization_id = p_org and s.quote_id = p_quote) <> 10000 then
    raise exception 'the payment schedule must add up to 100%%' using errcode = 'P0001', hint = 'quote:schedule_total';
  end if;
  if v_quote.no_vat_reason is null and app.org_document_vat_rate(p_org, v_quote.quote_date) is null then
    raise exception 'the VAT status of the business is not set' using errcode = 'P0001', hint = 'quote:vat_unknown';
  end if;
  -- APR-01 / DSC-02 / QUO-20: a quote that needs an approval for the sender's role is sent only with an approval of the
  -- quote as it is now, covering every rule that applies now
  v_need := app.quote_approval_needs(v_quote, app.membership_role(p_org)::text);
  if jsonb_array_length(v_need -> 'steps') > 0 and not app.quote_approval_valid(v_quote, v_need -> 'steps') then
    raise exception 'the quote needs an approval before it is sent' using errcode = 'P0001', hint = 'approval:required';
  end if;

  -- the customer as the quote names it (CON-08 order)
  select c.full_name, c.billing_name, co.name as company_name, co.billing_name as company_billing_name into v_contact
    from public.contacts c left join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id
   where c.organization_id = p_org and c.id = v_quote.contact_id;
  select co.name into v_company_name from public.companies co where co.organization_id = p_org and co.id = v_quote.company_id;
  v_name := coalesce(v_contact.billing_name, v_contact.company_billing_name, v_contact.company_name, v_company_name, v_contact.full_name);

  select n.o_number, n.o_display into v_number, v_display from app.next_document_number(p_org, 'quote') n;

  update public.quotes q
     set status = 'sent', sent_at = now(), number = v_number, number_display = v_display,
         customer_name = v_name,
         customer_contact_name = case when v_contact.full_name is distinct from v_name then v_contact.full_name end
   where q.organization_id = p_org and q.id = p_quote;
  return jsonb_build_object('number', v_display);
end;
$$;
revoke all on function public.quote_send(uuid, uuid) from public, anon;
grant execute on function public.quote_send(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- What the quote screen shows
-- ----------------------------------------------------------------------------
-- {allowed:false} unless the caller may edit the quote, asked for it, or may decide its pending request. Else the quote's
-- discount and amount, whether the plan holds the key, the rules that apply for the caller's role, whether the quote holds
-- a valid approval, and its latest request.
create or replace function public.quote_approval_state(p_org uuid, p_quote uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_quote public.quotes;
  v_editable boolean;
  v_need jsonb;
  v_request public.approval_requests;
  v_fp text;
  v_can_decide boolean := false;
  v_step jsonb;
  v_key boolean;
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found then
    return jsonb_build_object('allowed', false);
  end if;
  v_editable := app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id);
  select * into v_request from public.approval_requests r
   where r.organization_id = p_org and r.quote_id = p_quote
   order by r.created_at desc, r.id desc limit 1;
  if found and v_request.status = 'pending' and v_role <> 'viewer' then
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null and app.approval_may_decide(p_org, v_step, v_request.requested_by, v_uid) then
        v_can_decide := true;
      end if;
    end loop;
  end if;
  if not v_editable and not v_can_decide and (v_request.id is null or v_request.requested_by is distinct from v_uid) then
    return jsonb_build_object('allowed', false);
  end if;
  v_key := coalesce(app.org_has_feature(p_org, 'approvals'), false);
  v_need := app.quote_approval_needs(v_quote, v_role);
  v_fp := app.quote_approval_fingerprint(v_quote);
  return jsonb_build_object(
    'allowed', true,
    'key', v_key,
    'status', v_quote.status,
    'editable', v_editable and v_quote.status = 'draft',
    'discount_bp', v_need -> 'discount_bp',
    'amount_agorot', v_need -> 'amount_agorot',
    'below_list', v_need -> 'below_list',
    'steps', v_need -> 'steps',
    'needed', jsonb_array_length(v_need -> 'steps') > 0,
    'approved', jsonb_array_length(v_need -> 'steps') > 0 and app.quote_approval_valid(v_quote, v_need -> 'steps'),
    'can_decide', v_can_decide,
    'request', case when v_request.id is null then null else jsonb_build_object(
      'id', v_request.id,
      'status', v_request.status,
      'mine', v_request.requested_by = v_uid,
      'requested_by', v_request.requested_by,
      'created_at', v_request.created_at,
      'note', v_request.note,
      'decided_by', v_request.decided_by,
      'decided_at', v_request.decided_at,
      'decision_note', v_request.decision_note,
      'discount_bp', v_request.discount_bp,
      'amount_agorot', v_request.amount_agorot,
      'changed', v_request.fingerprint is distinct from v_fp,
      'steps', v_request.steps) end);
end;
$$;
revoke all on function public.quote_approval_state(uuid, uuid) from public, anon;
grant execute on function public.quote_approval_state(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Asking
-- ----------------------------------------------------------------------------
create or replace function public.approval_request_quote(p_org uuid, p_quote uuid, p_note text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_quote public.quotes;
  v_need jsonb;
  v_steps jsonb;
  v_step jsonb;
  v_approvers uuid[] := '{}';
  v_one uuid[];
  v_note text;
  v_id uuid;
  v_body text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote for update;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_quote.status <> 'draft' then
    raise exception 'the quote was already sent' using errcode = 'P0001', hint = 'quote:frozen';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  v_note := app.approval_note(p_note);
  v_need := app.quote_approval_needs(v_quote, v_role);
  v_steps := v_need -> 'steps';
  if jsonb_array_length(v_steps) = 0 then
    return jsonb_build_object('status', 'not_needed');
  end if;
  if app.quote_approval_valid(v_quote, v_steps) then
    return jsonb_build_object('status', 'approved');
  end if;
  if exists (select 1 from public.approval_requests r
              where r.organization_id = p_org and r.quote_id = p_quote and r.status = 'pending') then
    raise exception 'an approval was already asked for this quote' using errcode = 'P0001', hint = 'approval:pending';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_steps) s loop
    v_one := app.approval_step_approvers(p_org, v_step, v_uid);
    if cardinality(v_one) = 0 then
      raise exception 'nobody can approve this quote' using errcode = 'P0001', hint = 'approval:no_approver';
    end if;
    v_approvers := v_approvers || v_one;
  end loop;

  insert into public.approval_requests (organization_id, subject_type, quote_id, requested_by, requester_role, fingerprint,
                                        discount_bp, amount_agorot, steps, status, note)
  values (p_org, 'quote', p_quote, v_uid, v_role, app.quote_approval_fingerprint(v_quote),
          (v_need ->> 'discount_bp')::integer, (v_need ->> 'amount_agorot')::bigint, v_steps, 'pending', v_note)
  returning id into v_id;

  -- the approvers named by the rules (each once); no quote title, no customer
  v_body := 'הנחה: ' || trim(to_char(coalesce((v_need ->> 'discount_bp')::numeric, 0) / 100, 'FM990.99')) || '%'
            || ' · סכום לפני מע"מ: ' || app.payment_amount_text(coalesce((v_need ->> 'amount_agorot')::bigint, 0));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select distinct p_org, a.user_id, 'approval', 'בקשה לאשר הצעת מחיר לפני שליחה', v_body, 'approval_request', v_id
    from unnest(v_approvers) as a(user_id)
   where a.user_id is distinct from v_uid;
  return jsonb_build_object('status', 'pending', 'id', v_id);
end;
$$;
revoke all on function public.approval_request_quote(uuid, uuid, text) from public, anon;
grant execute on function public.approval_request_quote(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Deciding
-- ----------------------------------------------------------------------------
-- Answers {status}: approved (every step approved), pending (more steps wait for another approver), declined, voided (the
-- quote changed or left draft since it was asked), or {status, closed:true} for a request that is no longer pending.
create or replace function public.approval_decide(p_org uuid, p_request uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_request public.approval_requests;
  v_quote public.quotes;
  v_note text;
  v_steps jsonb := '[]'::jsonb;
  v_step jsonb;
  v_mine boolean := false;
  v_left integer := 0;
  v_status text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'decline') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  select * into v_request from public.approval_requests r where r.organization_id = p_org and r.id = p_request for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_request.requested_by = v_uid then
    raise exception 'a request is not approved by who asked for it' using errcode = 'P0001', hint = 'approval:self';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
    if v_step ->> 'approved_by' is null and app.approval_may_decide(p_org, v_step, v_request.requested_by, v_uid) then
      v_mine := true;
    end if;
  end loop;
  if v_request.status <> 'pending' then
    if v_mine or app.is_admin(p_org) then
      return jsonb_build_object('status', v_request.status, 'closed', true);
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not v_mine then
    raise exception 'not an approver of this request' using errcode = 'P0001', hint = 'approval:not_approver';
  end if;
  v_note := app.approval_note(p_note);
  if p_decision = 'decline' and v_note is null then
    raise exception 'a decline needs a note' using errcode = 'P0001', hint = 'approval:decline_note';
  end if;

  -- the quote as it is now: a change since the request voids it
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = v_request.quote_id for share;
  if not found or v_quote.status <> 'draft' or app.quote_approval_fingerprint(v_quote) <> v_request.fingerprint then
    update public.approval_requests r
       set status = 'voided', decided_by = v_uid, decided_at = now()
     where r.organization_id = p_org and r.id = p_request;
    if v_request.requested_by is not null then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (p_org, v_request.requested_by, 'approval', 'הבקשה לאישור בוטלה',
              'ההצעה השתנתה אחרי הבקשה. אפשר לבקש אישור מחדש.', 'approval_request', p_request);
    end if;
    return jsonb_build_object('status', 'voided');
  end if;

  if p_decision = 'decline' then
    v_status := 'declined';
  else
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null and app.approval_may_decide(p_org, v_step, v_request.requested_by, v_uid) then
        v_step := v_step || jsonb_build_object('approved_by', v_uid, 'approved_at', now());
      end if;
      if v_step ->> 'approved_by' is null then
        v_left := v_left + 1;
      end if;
      v_steps := v_steps || jsonb_build_array(v_step);
    end loop;
    v_status := case when v_left = 0 then 'approved' else 'pending' end;
  end if;

  update public.approval_requests r
     set status = v_status,
         steps = case when p_decision = 'approve' then v_steps else r.steps end,
         decided_by = case when v_status = 'pending' then r.decided_by else v_uid end,
         decided_at = case when v_status = 'pending' then r.decided_at else now() end,
         decision_note = case when v_status = 'pending' then r.decision_note else v_note end
   where r.organization_id = p_org and r.id = p_request;

  if v_status <> 'pending' and v_request.requested_by is not null then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (p_org, v_request.requested_by, 'approval',
            case when v_status = 'approved' then 'ההצעה אושרה לשליחה' else 'הבקשה לאישור נדחתה' end,
            case when v_status = 'approved' then 'אפשר לסמן את ההצעה כנשלחה.' else 'הסיבה מופיעה בדף ההצעה.' end,
            'approval_request', p_request);
  end if;
  return jsonb_build_object('status', v_status, 'left', v_left);
end;
$$;
revoke all on function public.approval_decide(uuid, uuid, text, text) from public, anon;
grant execute on function public.approval_decide(uuid, uuid, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Withdrawing: the requester, or whoever may edit the quote
-- ----------------------------------------------------------------------------
create or replace function public.approval_withdraw(p_org uuid, p_request uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_request public.approval_requests;
  v_quote public.quotes;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_request from public.approval_requests r where r.organization_id = p_org and r.id = p_request for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = v_request.quote_id;
  if v_request.requested_by is distinct from v_uid
     and not (found and app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_request.status <> 'pending' then
    return jsonb_build_object('status', v_request.status, 'closed', true);
  end if;
  update public.approval_requests r
     set status = 'withdrawn', decided_by = v_uid, decided_at = now()
   where r.organization_id = p_org and r.id = p_request;
  return jsonb_build_object('status', 'withdrawn');
end;
$$;
revoke all on function public.approval_withdraw(uuid, uuid) from public, anon;
grant execute on function public.approval_withdraw(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The approvals page: what waits for me, and what I asked (last 30 days)
-- ----------------------------------------------------------------------------
-- waiting: pending requests (newest 200 of the business) with a step the caller may approve now; each with whether the
-- quote changed since the request (no quote title: review L1, the page reads titles under the caller's own RLS), the requester's name, the amounts and notes.
-- mine: the caller's own requests of the last 30 days (50), with their state.
create or replace function public.approval_inbox(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_waiting jsonb := '[]'::jsonb;
  v_mine jsonb;
  v_row record;
  v_step jsonb;
  v_may boolean;
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('allowed', false);
  end if;
  if v_role <> 'viewer' then
    for v_row in
      select r.*, q.status as quote_status, app.quote_approval_fingerprint(q) as current_fp,
             p.full_name as requester_name
        from public.approval_requests r
        join public.quotes q on q.organization_id = r.organization_id and q.id = r.quote_id
        left join public.profiles p on p.id = r.requested_by
       where r.organization_id = p_org and r.status = 'pending' and r.requested_by is distinct from v_uid
       order by r.created_at desc, r.id desc
       limit 200
    loop
      v_may := false;
      for v_step in select s.value from jsonb_array_elements(v_row.steps) s loop
        if v_step ->> 'approved_by' is null and app.approval_may_decide(p_org, v_step, v_row.requested_by, v_uid) then
          v_may := true;
        end if;
      end loop;
      if v_may then
        v_waiting := v_waiting || jsonb_build_array(jsonb_build_object(
          'id', v_row.id,
          'quote_id', v_row.quote_id,
          'changed', v_row.quote_status <> 'draft' or v_row.current_fp <> v_row.fingerprint,
          'requester_name', v_row.requester_name,
          'created_at', v_row.created_at,
          'note', v_row.note,
          'discount_bp', v_row.discount_bp,
          'amount_agorot', v_row.amount_agorot,
          'steps', v_row.steps));
      end if;
    end loop;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'quote_id', x.quote_id,
           'status', x.status,
           'created_at', x.created_at,
           'decided_at', x.decided_at,
           'decision_note', x.decision_note,
           'discount_bp', x.discount_bp,
           'amount_agorot', x.amount_agorot) order by x.created_at desc, x.id desc), '[]'::jsonb)
    into v_mine
    from (select r.id, r.quote_id, r.status, r.created_at, r.decided_at, r.decision_note, r.discount_bp, r.amount_agorot
            from public.approval_requests r
           where r.organization_id = p_org and r.requested_by = v_uid and r.created_at > now() - interval '30 days'
           order by r.created_at desc, r.id desc
           limit 50) x;
  return jsonb_build_object('allowed', true, 'waiting', v_waiting, 'mine', v_mine);
end;
$$;
revoke all on function public.approval_inbox(uuid) from public, anon;
grant execute on function public.approval_inbox(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A privacy erasure of a deal or contact empties the notes of its quotes' approval requests (review M2)
-- ----------------------------------------------------------------------------
-- app.audit_erase_core ends with one `erase` audit entry of the record (the pattern of app.privacy_requests_erase, PRK-02);
-- this trigger answers it. By then the record is purged: its drafts went with it (cascade, their requests too) and its
-- sent quotes are detached (former_deal_id / former_contact_id); both kinds of link are matched. The requests keep their
-- status, amounts, steps and dates; note and decision_note are emptied and their own audit entries are erased.
create or replace function app.approval_requests_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with erased as (
    update public.approval_requests r
       set note = null, decision_note = null
      from public.quotes q
     where q.organization_id = new.organization_id and q.id = r.quote_id
       and r.organization_id = new.organization_id
       and ((new.entity_type = 'deals' and (q.deal_id = new.entity_id or q.former_deal_id = new.entity_id))
         or (new.entity_type = 'contacts' and (q.contact_id = new.entity_id or q.former_contact_id = new.entity_id)))
    returning r.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  if cardinality(v_ids) > 0 then
    -- the requests' own history (the notes as asked and decided, and the entry the update above just wrote)
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = new.organization_id and a.entity_type = 'approval_requests' and a.entity_id = any (v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.approval_requests_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_approval_requests_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('deals', 'contacts') and new.entity_id is not null)
  execute function app.approval_requests_erase();

-- ----------------------------------------------------------------------------
-- The menu badge (owner (571) ב): how many pending requests wait for the caller's decision, at most 100
-- ----------------------------------------------------------------------------
-- 0 for a non-member, a viewer, or a business with nothing pending (the partial index approval_requests_pending_idx).
create or replace function public.approval_waiting_count(p_org uuid) returns integer
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_count integer := 0;
  v_row record;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' then
    return 0;
  end if;
  for v_row in
    select r.steps, r.requested_by
      from public.approval_requests r
     where r.organization_id = p_org and r.status = 'pending' and r.requested_by is distinct from v_uid
     order by r.created_at desc, r.id desc
     limit 200
  loop
    if exists (select 1 from jsonb_array_elements(v_row.steps) s
                where s.value ->> 'approved_by' is null
                  and app.approval_may_decide(p_org, s.value, v_row.requested_by, v_uid)) then
      v_count := v_count + 1;
      exit when v_count >= 100;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.approval_waiting_count(uuid) from public, anon;
grant execute on function public.approval_waiting_count(uuid) to authenticated;
