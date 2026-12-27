-- =============================================================================
-- CAL-16: a waitlist and a prepayment (deposit) for the public booking page
-- =============================================================================
-- "רשימת המתנה, ותשלום מראש בקביעת תור" (SPEC-ADDITIONS, wave 5). Two NEW plan keys, off in every plan and in
-- app.plan_key_defaults() until the owner assigns them (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts;
-- unit test plan-keys reads this file); NOT listed by public.plans_public (capabilities.ts marks them built: false):
-- `booking_waitlist` and `booking_deposits`.
--
-- No new public page, no new service-key function, no new job kind and no new customer message: the waitlist and the
-- deposit go through the EXISTING booking page functions (public.booking_submit, booking_page_public, booking_manage_public,
-- booking_manage_change, all service_role only and checking the token themselves) and the EXISTING payment-link machinery
-- (LNK-01/02: app.payment_links_check, the payment_link.create job, the fake provider only while app.settings
-- payment_links_fake is 'on'; LNK-04's webhook records the payment on the contact).
--
-- Waitlist (lead's choices, recorded in DECISIONS.md):
-- * booking_pages.waitlist_enabled (people write it through column grants; switching it on needs the key, hint
--   feature:booking_waitlist; switching off is always allowed). booking_page_public answers `waitlist: true` while it is on
--   and the key holds (app.booking_page_extras, appended to the found answer only).
-- * public.booking_waitlist_entries: one person (a lead or a contact, exactly one; composite FKs CASCADE, so a purge takes the
--   entry and nothing personal is kept on it: the name and phone live on the record) waiting for a day of one page.
--   status waiting | booked | removed. Made only by booking_submit (no client insert or delete grant); read by whoever reads
--   the page and the person (activities_select's rule); the page's managers (booking_pages_update's rule) close an entry (status only, column grant; waiting ->
--   booked | removed, judged by an invoker trigger for a person's write, which stamps closed_at / closed_by). Audited.
--   One waiting entry per person, page and day; at most 200 waiting entries a page and at most 30 new ones a page an hour
--   (app.booking_waitlist_hour_cap(), counted under the page lock; both answer 'waitlist_full', counted for the sender only).
-- * public.booking_submit takes `waitlist_on` (YYYY-MM-DD) in its payload with no time (p_starts_at null): the same token,
--   closure, sender limit (5 in 10 minutes; a waitlist request is kept as outcome 'invalid', which counts for the sender
--   only and never toward a page's closure, so the outcome check is unchanged), spam path, name/phone/email/answers checks
--   and the same person matching (a live lead, its contact, else a contact by any phone; else a new lead or, with leads off,
--   a contact) as a booking; the day must be today .. today + max_days_ahead in the business zone (else
--   'invalid_time', counted). Answers {status: 'waitlisted', wanted_on, time_zone} or {status: 'waitlist_closed'}.
--   A real booking of the same person on the page closes their waiting entries (status booked, meeting_id).
-- * When a planned meeting made through the page is cancelled, the page's rep (a team page: the meeting's owner), while an
--   active non-viewer, else the active owners and admins, get one `system` notice with the day and the number waiting
--   (trigger meetings_booking_waitlist_notice). The business offers the time itself (no message is sent to the customers).
-- * A lead conversion moves its waiting entries to the contact; a merge moves the duplicate's (a clash ends the
--   duplicate's entry 'removed'). app.sample_untouched: a waitlist entry keeps a sample lead or contact.
--
-- Deposit (lead's choices):
-- * booking_pages.currency (ILS only, TAX-06) beside booking_pages.deposit_agorot (null = none, 100 .. 10,000,000 agorot with VAT): setting or changing it needs the keys
--   booking_deposits, payments and payment_links (hints feature:<key>); clearing it is always allowed.
-- * A booking on such a page, while the keys hold and the fake provider is usable (app.payment_link_provider_usable), gets
--   ONE free-amount payment link on the booking's contact (a new person on a deposit page becomes a contact, as with leads
--   off; a matched lead is used with the contact it became), through LNK-02 unchanged (no maker, so its notices go to the
--   owners and admins), last day = the meeting's day in the business zone (today .. +90). The business's payment-link lock
--   is TRIED first (never waited on, QUO-19's rule); busy, an open lead with no contact, or any refusal = no link, the
--   meeting is still booked and its rep is told once ("collect the deposit by hand"). meetings.deposit_link_id (server
--   only; composite FK set null) names the link; a change through the personal link carries it to the new meeting and
--   clears it on the old one, and marks the old meeting in the transaction-local `app.booking_move_from` (honoured only
--   without a session), so the move is no cancel: no cancellation policy (021714), no closing of the link, no waitlist
--   "time freed" notice (review of 26 December 2026).
-- * booking_submit answers `deposit {amount_agorot, state}`; booking_manage_public answers `deposit {amount_agorot, state,
--   pay_url}` (state paid | pending | preparing | closed; pay_url = the provider's page only while the link is pending,
--   before its end and the meeting is planned) through app.booking_manage_extras, appended to the found answer only.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan keys: off everywhere
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "booking_waitlist": false, "booking_deposits": false } },
  "basic": { "limits": {}, "features": { "booking_waitlist": false, "booking_deposits": false } },
  "pro": { "limits": {}, "features": { "booking_waitlist": false, "booking_deposits": false } },
  "business": { "limits": {}, "features": { "booking_waitlist": false, "booking_deposits": false } }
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
   set features = jsonb_build_object('booking_waitlist', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'booking_waitlist');
update public.plans p
   set features = jsonb_build_object('booking_deposits', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'booking_deposits');

-- app.plan_key_defaults: 021710's body (group_balance) plus "booking_waitlist" and "booking_deposits": false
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
    "booking_deposits": false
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
-- The page's two settings
-- ----------------------------------------------------------------------------
alter table public.booking_pages add column if not exists waitlist_enabled boolean not null default false;
alter table public.booking_pages add column if not exists deposit_agorot integer;
alter table public.booking_pages drop constraint if exists booking_pages_deposit_range;
alter table public.booking_pages add constraint booking_pages_deposit_range
  check (deposit_agorot is null or deposit_agorot between 100 and 10000000) not valid;
-- TAX-06: a currency next to the amount, shekels only (validated in the next file)
alter table public.booking_pages add column if not exists currency text not null default 'ILS';
alter table public.booking_pages drop constraint if exists booking_pages_currency_ils;
alter table public.booking_pages add constraint booking_pages_currency_ils check (currency = 'ILS') not valid;
grant insert (waitlist_enabled, deposit_agorot), update (waitlist_enabled, deposit_agorot) on public.booking_pages to authenticated;

-- A person turning the waitlist on, or setting a deposit, needs the plan keys; turning off is always allowed. A server
-- write (no session) is never judged here.
create or replace function app.booking_pages_cal16_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  -- outsider guard: RLS answers a person who may not write here (42501), before any plan is revealed
  if tg_op = 'INSERT' and not app.can_write(new.organization_id) then
    return new;
  end if;
  if new.waitlist_enabled and (tg_op = 'INSERT' or not old.waitlist_enabled)
     and not coalesce(app.org_has_feature(new.organization_id, 'booking_waitlist'), false) then
    raise exception 'the booking waitlist is not in the plan' using errcode = 'P0001', hint = 'feature:booking_waitlist';
  end if;
  if new.deposit_agorot is not null and (tg_op = 'INSERT' or new.deposit_agorot is distinct from old.deposit_agorot) then
    if not coalesce(app.org_has_feature(new.organization_id, 'booking_deposits'), false) then
      raise exception 'booking deposits are not in the plan' using errcode = 'P0001', hint = 'feature:booking_deposits';
    end if;
    if not coalesce(app.org_has_feature(new.organization_id, 'payments'), false) then
      raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
    end if;
    if not coalesce(app.org_has_feature(new.organization_id, 'payment_links'), false) then
      raise exception 'payment links are not in the plan' using errcode = 'P0001', hint = 'feature:payment_links';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.booking_pages_cal16_check() from public, anon, authenticated;

create or replace trigger booking_pages_cal16_check before insert or update on public.booking_pages
  for each row execute function app.booking_pages_cal16_check();

-- ----------------------------------------------------------------------------
-- The deposit's link on the meeting (server only)
-- ----------------------------------------------------------------------------
alter table public.meetings add column if not exists deposit_link_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'meetings_deposit_link_fk') then
    alter table public.meetings add constraint meetings_deposit_link_fk foreign key (organization_id, deposit_link_id)
      references public.payment_links (organization_id, id) on delete set null (deposit_link_id) not valid;
  end if;
end;
$$;
create index if not exists meetings_deposit_link_idx on public.meetings (organization_id, deposit_link_id);

-- ----------------------------------------------------------------------------
-- The waitlist
-- ----------------------------------------------------------------------------
create table if not exists public.booking_waitlist_entries (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  page_id          uuid not null,
  wanted_on        date not null,
  lead_id          uuid,
  contact_id       uuid,
  status           text not null default 'waiting' check (status in ('waiting', 'booked', 'removed')),
  meeting_id       uuid,
  closed_at        timestamptz,
  closed_by        uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint booking_waitlist_entries_person check (num_nonnulls(lead_id, contact_id) = 1),
  constraint booking_waitlist_entries_page_fk foreign key (organization_id, page_id)
    references public.booking_pages (organization_id, id) on delete cascade,
  constraint booking_waitlist_entries_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint booking_waitlist_entries_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint booking_waitlist_entries_meeting_fk foreign key (organization_id, meeting_id)
    references public.meetings (organization_id, id) on delete set null (meeting_id)
);
create index if not exists booking_waitlist_entries_page_idx on public.booking_waitlist_entries (organization_id, page_id, wanted_on);
create index if not exists booking_waitlist_entries_lead_idx on public.booking_waitlist_entries (organization_id, lead_id);
create index if not exists booking_waitlist_entries_contact_idx on public.booking_waitlist_entries (organization_id, contact_id);
create index if not exists booking_waitlist_entries_meeting_idx on public.booking_waitlist_entries (organization_id, meeting_id);
create unique index if not exists booking_waitlist_entries_lead_one on public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id)
  where status = 'waiting' and lead_id is not null;
create unique index if not exists booking_waitlist_entries_contact_one on public.booking_waitlist_entries (organization_id, page_id, wanted_on, contact_id)
  where status = 'waiting' and contact_id is not null;

alter table public.booking_waitlist_entries enable row level security;
revoke all on public.booking_waitlist_entries from anon, authenticated;
grant select on public.booking_waitlist_entries to authenticated;
grant update (status) on public.booking_waitlist_entries to authenticated;

comment on table public.booking_waitlist_entries is
  'CAL-16: a lead or contact waiting for a day of a booking page; made by booking_submit only, closed by the page''s managers.';

do $$
begin
  -- whoever reads the page reads its waitlist (the page's own select policy decides)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_waitlist_entries' and policyname = 'booking_waitlist_entries_select') then
    create policy booking_waitlist_entries_select on public.booking_waitlist_entries for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.booking_pages b
                          where b.organization_id = booking_waitlist_entries.organization_id and b.id = booking_waitlist_entries.page_id)
             -- review (26 December 2026): and the person, by the rule of activities_select, so no unreadable id shows
             and app.can_read_activity_subject(lead_id, contact_id, null, null));
  end if;
  -- the page's managers (booking_pages_update's rule) close an entry
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_waitlist_entries' and policyname = 'booking_waitlist_entries_update') then
    create policy booking_waitlist_entries_update on public.booking_waitlist_entries for update to authenticated
      using (app.can_write(organization_id)
             and exists (select 1 from public.booking_pages b
                          where b.organization_id = booking_waitlist_entries.organization_id and b.id = booking_waitlist_entries.page_id
                            and (b.user_id = (select auth.uid()) or app.is_admin(b.organization_id)
                                 or app.booking_manages_rep(b.organization_id, b.user_id)
                                 or app.booking_manages_team_page(b.organization_id, b.team_id))))
      with check (app.can_write(organization_id)
             and exists (select 1 from public.booking_pages b
                          where b.organization_id = booking_waitlist_entries.organization_id and b.id = booking_waitlist_entries.page_id
                            and (b.user_id = (select auth.uid()) or app.is_admin(b.organization_id)
                                 or app.booking_manages_rep(b.organization_id, b.user_id)
                                 or app.booking_manages_team_page(b.organization_id, b.team_id))));
  end if;
end;
$$;

create or replace trigger booking_waitlist_entries_touch before insert or update on public.booking_waitlist_entries
  for each row execute function app.touch_row();
-- audited on insert, delete and a status change only: the FK's own set-null of meeting_id (a meeting removed, also inside the
-- business's own cascade, when no audit entry can be attached any more) writes no entry
create or replace trigger booking_waitlist_entries_audit after insert or delete or update of status on public.booking_waitlist_entries
  for each row execute function app.audit_row();

-- A person's write (invoker, so current_user tells it): only a waiting entry, only to booked or removed; stamped
create or replace function app.booking_waitlist_entries_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if old.status <> 'waiting' or new.status not in ('booked', 'removed') then
    raise exception 'only a waiting entry is closed, as booked or removed' using errcode = 'P0001', hint = 'booking_waitlist:status';
  end if;
  new.closed_at := now();
  new.closed_by := auth.uid();
  return new;
end;
$$;
revoke all on function app.booking_waitlist_entries_check() from public, anon;
grant execute on function app.booking_waitlist_entries_check() to authenticated;

create or replace trigger booking_waitlist_entries_check before update on public.booking_waitlist_entries
  for each row execute function app.booking_waitlist_entries_check();
-- ----------------------------------------------------------------------------
-- What the public pages add (appended to the found answers only; '{}' = nothing new)
-- ----------------------------------------------------------------------------
-- The booking page: the waitlist while it is on and the key holds; the deposit while it would be taken now
create or replace function app.booking_page_extras(p_page public.booking_pages) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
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
  return v_out;
end;
$$;
revoke all on function app.booking_page_extras(public.booking_pages) from public, anon, authenticated, service_role;

-- The deposit a booking on the page takes now: the page's amount while the three keys hold and the provider is usable
create or replace function app.booking_deposit_amount(p_page public.booking_pages) returns integer
language sql stable security definer
set search_path = ''
as $$
  select p_page.deposit_agorot
   where p_page.deposit_agorot is not null
     and coalesce(app.org_has_feature(p_page.organization_id, 'booking_deposits'), false)
     and coalesce(app.org_has_feature(p_page.organization_id, 'payments'), false)
     and coalesce(app.org_has_feature(p_page.organization_id, 'payment_links'), false)
     and app.payment_link_provider_usable('fake')
$$;
revoke all on function app.booking_deposit_amount(public.booking_pages) from public, anon, authenticated, service_role;

-- The personal page of a meeting: its deposit (amount, state and, while it may be paid, the provider's page)
create or replace function app.booking_manage_extras(p_meeting public.meetings) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_link public.payment_links;
  v_state text;
begin
  if p_meeting.deposit_link_id is null then
    return '{}'::jsonb;
  end if;
  select * into v_link from public.payment_links l
   where l.organization_id = p_meeting.organization_id and l.id = p_meeting.deposit_link_id;
  if v_link.id is null then
    return '{}'::jsonb;
  end if;
  v_state := case when v_link.status = 'paid' then 'paid'
                  when v_link.status = 'pending' and v_link.expires_at > now() and v_link.hosted_url is not null then 'pending'
                  when v_link.status = 'pending' and v_link.expires_at > now() then 'preparing'
                  else 'closed' end;
  return jsonb_build_object('deposit', jsonb_build_object(
    'amount_agorot', v_link.amount_agorot,
    'state', v_state,
    'pay_url', case when v_state = 'pending' and p_meeting.status = 'planned' and p_meeting.ends_at > now() then v_link.hosted_url end));
end;
$$;
revoke all on function app.booking_manage_extras(public.meetings) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The deposit's link: one free-amount link on the booking's contact (LNK-02's own rules); never fails the booking
-- ----------------------------------------------------------------------------
-- Answers the link's id, or null when none was made (the rep is told once, with the reason in plain words).
create or replace function app.booking_deposit_link(
  p_page public.booking_pages, p_contact uuid, p_amount integer, p_starts_at timestamptz, p_zone text, p_rep uuid
) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_today date;
  v_day date;
  v_link uuid;
  v_tell uuid[];
begin
  if p_amount is null or auth.uid() is not null then
    return null;
  end if;
  if p_contact is not null and app.org_writable(p_page.organization_id)
     -- QUO-19's rule: the business's payment-link lock (app.payment_links_check's exact key) is tried, never waited on
     and pg_try_advisory_xact_lock(hashtextextended('payment_links:' || p_page.organization_id::text, 0)) then
    v_today := (now() at time zone p_zone)::date;
    v_day := least(greatest((p_starts_at at time zone p_zone)::date, v_today), v_today + 90);
    begin
      insert into public.payment_links (organization_id, contact_id, amount_agorot, max_installments, expires_on, provider)
      values (p_page.organization_id, p_contact, p_amount, 1, v_day, 'fake')
      returning id into v_link;
    exception
      when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
        raise;
      when others then
        v_link := null;
    end;
  end if;
  if v_link is null then
    -- the rep, while an active non-viewer; else the active owners and admins
    select array_agg(m.user_id) into v_tell from public.memberships m
     where m.organization_id = p_page.organization_id and m.status = 'active'
       and ((p_rep is not null and m.user_id = p_rep and m.role <> 'viewer')
            or (not exists (select 1 from public.memberships r
                             where r.organization_id = p_page.organization_id and r.user_id = p_rep
                               and r.status = 'active' and r.role <> 'viewer')
                and m.role in ('owner', 'admin')));
    insert into public.notifications (organization_id, user_id, type, title, body)
    select p_page.organization_id, u, 'system', 'מקדמה לתור לא נגבתה אוטומטית',
           left('נקבע תור בדף "' || p_page.title || '" ל-' || to_char(p_starts_at at time zone p_zone, 'DD.MM.YYYY HH24:MI')
                || ', אבל לא נוצר קישור לתשלום המקדמה. אפשר לגבות אותה ידנית.', 1000)
      from unnest(coalesce(v_tell, '{}'::uuid[])) u;
  end if;
  return v_link;
end;
$$;
revoke all on function app.booking_deposit_link(public.booking_pages, uuid, integer, timestamptz, text, uuid) from public, anon, authenticated, service_role;
-- public.booking_submit: 021436's body (021461's statement_timeout kept) plus the CAL-16 lines (waitlist mode, deposit)
-- The waitlist's page-wide cap of new entries an hour (30). A transaction may only lower it (tests), through the setting
-- app.booking_waitlist_hour_cap; never raised above 30.
create or replace function app.booking_waitlist_hour_cap() returns integer
language sql stable
set search_path = ''
as $$
  select least(30, greatest(0, coalesce(nullif(current_setting('app.booking_waitlist_hour_cap', true), '')::integer, 30)))
$$;
revoke all on function app.booking_waitlist_hour_cap() from public, anon, authenticated, service_role;

create or replace function public.booking_submit(
  p_token      text,
  p_starts_at  timestamptz,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_type public.meeting_types;
  v_zone text;
  v_full_name text := nullif(left(btrim(coalesce(p_payload ->> 'full_name', '')), 200), '');
  v_phone text := nullif(left(btrim(coalesce(p_payload ->> 'phone', '')), 40), '');
  v_email text := nullif(lower(left(btrim(coalesce(p_payload ->> 'email', '')), 254)), '');
  v_answers_in jsonb := case when jsonb_typeof(p_payload -> 'answers') = 'object' then p_payload -> 'answers' else '{}'::jsonb end;
  v_attr jsonb := app.intake_attribution(p_payload -> 'attribution');
  v_phone_e164 text;
  v_question jsonb;
  v_answer text;
  v_lines text[] := '{}';
  v_lead uuid;
  v_contact uuid;
  v_status uuid;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  v_new_lead boolean := false;
  v_source uuid;
  v_refusal jsonb;
  -- CAL-15: the rep the meeting goes to (the page's rep, or on a team page the free rep whose turn it is)
  v_rep_id uuid;
  v_locked uuid[];
  -- LEAD-08: the business switched leads off; a new person becomes a contact
  v_leads_on boolean := true;
  v_name text;
  -- CAL-16: a request to wait for a day (no time), and a booking's deposit
  v_waitlist boolean := coalesce(p_payload ? 'waitlist_on', false);
  v_waitlist_on date;
  v_today date;
  v_deposit integer;
  v_deposit_link uuid;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    raise exception 'booking page not found' using errcode = 'P0002';
  end if;
  if v_state = 'unavailable' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;

  -- one attempt at a time per page, so a burst in parallel meets the counts (review of 15 October 2026)
  perform pg_advisory_xact_lock(hashtextextended('booking_submit:' || v_page.id::text, 0));
  -- closed for an hour after too many failed attempts (owner, 15 October 2026)
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;
  -- per sender 5 attempts in 10 minutes (spam included)
  if p_ip_hash is not null and (
    select count(*) from app.booking_requests r
     where r.page_id = v_page.id and r.ip_hash = p_ip_hash and r.created_at > now() - interval '10 minutes'
  ) >= 5 then
    raise exception 'too many attempts' using errcode = 'P0001', hint = 'rate_limited';
  end if;

  if p_is_spam then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'spam');
    return jsonb_build_object('status', 'spam');
  end if;

  -- the person and the answers
  v_phone_e164 := app.normalize_phone(v_phone);
  if v_full_name is null then
    raise exception 'a name is required' using errcode = '22023', hint = 'booking:full_name';
  end if;
  if v_phone_e164 is null then
    raise exception 'a valid phone is required' using errcode = '22023', hint = 'booking:phone';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023', hint = 'booking:email';
  end if;
  for v_question in select value from jsonb_array_elements(v_page.questions) loop
    v_answer := case when jsonb_typeof(v_answers_in -> (v_question ->> 'id')) = 'string'
                     then nullif(left(btrim(v_answers_in ->> (v_question ->> 'id')), 1000), '') end;
    if v_answer is null and (v_question -> 'required') = 'true'::jsonb then
      raise exception 'an answer is required' using errcode = '22023', hint = 'booking:answer';
    end if;
    if v_answer is not null then
      v_lines := v_lines || ((v_question ->> 'label') || ': ' || v_answer);
    end if;
  end loop;

  if v_waitlist then
    -- CAL-16: a day to wait for, no time: the page's waitlist must be on (and its key held), the day today .. the page's
    -- last day in the business zone, and the page under 200 waiting entries; each refusal is counted like an invalid time
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
    v_today := (now() at time zone v_zone)::date;
    begin
      v_waitlist_on := case when (p_payload ->> 'waitlist_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (p_payload ->> 'waitlist_on')::date end;
    exception when others then
      v_waitlist_on := null;
    end;
    if not v_page.waitlist_enabled or not coalesce(app.org_has_feature(v_page.organization_id, 'booking_waitlist'), false) then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_closed');
    end if;
    if v_waitlist_on is null or v_waitlist_on < v_today or v_waitlist_on > v_today + v_page.max_days_ahead then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'invalid_time');
    end if;
    if (select count(*) from public.booking_waitlist_entries e
         where e.organization_id = v_page.organization_id and e.page_id = v_page.id and e.status = 'waiting') >= 200 then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_full');
    end if;
    -- review (26 December 2026): at most app.booking_waitlist_hour_cap() new entries a page an hour, counted under the page
    -- lock; over it the answer counts for the sender only and never closes the page
    if (select count(*) from public.booking_waitlist_entries e
         where e.organization_id = v_page.organization_id and e.page_id = v_page.id
           and e.created_at > now() - interval '1 hour') >= app.booking_waitlist_hour_cap() then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_full');
    end if;
    -- a new person's owner: the page's rep (a team page: none, the usual way of a lead with no owner)
    v_rep_id := v_page.user_id;
  else
  -- one booking at a time per rep (CAL-15: every rep of a team page, in one fixed order), then the slot must still be free
  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  -- invalid_time / slot_taken as in CAL-10 (app.booking_refusal; answered, not raised, so the attempt stays counted)
  v_refusal := app.booking_refusal(v_page, p_starts_at, p_ip_hash, v_zone, null);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: who takes it (a team page: round robin among the reps free at that time; the turn is recorded)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, null, null);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);
  -- CAL-16: the deposit the page takes now (null = none)
  v_deposit := app.booking_deposit_amount(v_page);
  end if;

  -- linked by phone: a live lead (and the contact it became), else a contact (CON-01: any of its phones)
  -- LEAD-08: with leads off only contacts are matched, and a new person becomes a contact
  v_leads_on := app.org_leads_enabled(v_page.organization_id);
  if v_leads_on then
    select l.id, l.converted_contact_id into v_lead, v_contact
      from public.leads l
     where l.organization_id = v_page.organization_id and l.deleted_at is null and l.phone_e164 = v_phone_e164
     order by l.created_at desc
     limit 1;
  end if;
  -- the contact the lead became, unless it is in the recycle bin
  if v_contact is not null and not exists (select 1 from public.contacts c
                                            where c.organization_id = v_page.organization_id and c.id = v_contact
                                              and c.deleted_at is null) then
    v_contact := null;
  end if;
  if v_lead is null then
    select c.id into v_contact
      from public.contacts c
     where c.organization_id = v_page.organization_id and c.deleted_at is null
       and c.id in (
         select c2.id from public.contacts c2
          where c2.organization_id = v_page.organization_id and c2.phone_e164 = v_phone_e164
         union
         select ch.contact_id from public.contact_channels ch
          where ch.organization_id = v_page.organization_id and ch.value_e164 = v_phone_e164)
     order by c.created_at desc
     limit 1;
  end if;

  if v_lead is null and v_contact is null then
    -- CAL-16: a new person on a deposit page becomes a contact (a payment needs a contact), as with leads off
    if v_leads_on and v_deposit is null then
      select s.id into v_status from public.lead_statuses s
       where s.organization_id = v_page.organization_id and s.kind = 'open'
       order by s.is_default desc, s.position
       limit 1;
      if v_status is null then
        raise exception 'the organization has no open lead status' using errcode = 'P0001';
      end if;
    end if;
    -- the page's source, else "קוד QR" for a QR-tagged visit (BIZ-03, 021093), else "דף קביעת תור" from the lead
    -- sources list (made once when missing)
    v_source := app.intake_qr_source(v_page.organization_id, 'booking', v_page.source_id, v_attr);
    if v_source is null then
      -- one find-or-create at a time per business, so two bookings never make the source twice
      perform pg_advisory_xact_lock(hashtextextended('booking_source:' || v_page.organization_id::text, 0));
      select s.id into v_source from public.lead_sources s
       where s.organization_id = v_page.organization_id
         and (s.kind = 'booking' or btrim(s.name) = 'דף קביעת תור')
       order by s.is_active desc, (s.kind = 'booking') desc, s.created_at
       limit 1;
      if v_source is null then
        insert into public.lead_sources (organization_id, name, kind)
        values (v_page.organization_id, 'דף קביעת תור', 'booking')
        returning id into v_source;
      end if;
    end if;
    if not v_leads_on or v_deposit is not null then
      -- LEAD-08: the rep's new contact, with the page's source; the meeting is its follow-up (no extra task)
      v_name := v_full_name;
      insert into public.contacts (organization_id, first_name, last_name, phone, email, source_id, owner_id)
      values (v_page.organization_id,
              case when position(' ' in v_name) > 0 then split_part(v_name, ' ', 1) else v_name end,
              case when position(' ' in v_name) > 0 then btrim(substr(v_name, position(' ' in v_name) + 1)) end,
              v_phone, v_email, v_source, v_rep_id)
      returning id into v_contact;
    else
    perform set_config('app.intake', 'on', true);
    insert into public.leads (organization_id, status_id, source_id, owner_id,
                              full_name, phone, email,
                              campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid)
    values (v_page.organization_id, v_status, v_source, v_rep_id,
            v_full_name, v_phone, v_email,
            coalesce(v_attr ->> 'utm_campaign', v_page.title),
            jsonb_strip_nulls(jsonb_build_object(
              'utm_source', v_attr -> 'utm_source', 'utm_medium', v_attr -> 'utm_medium',
              'utm_campaign', v_attr -> 'utm_campaign', 'utm_term', v_attr -> 'utm_term',
              'utm_content', v_attr -> 'utm_content', 'extra', v_attr -> 'extra')),
            v_attr ->> 'referrer_url', v_attr ->> 'landing_url',
            v_attr ->> 'gclid', v_attr ->> 'fbclid', v_attr ->> 'ctwa_clid')
    returning id into v_lead;
    perform set_config('app.intake', '', true);
    end if;
    v_new_lead := true;
  end if;

  if v_waitlist then
    -- CAL-16: one waiting entry per person, page and day (the page's lock above keeps two requests apart); the contact a
    -- lead became is the person when there is one
    if not exists (select 1 from public.booking_waitlist_entries e
                    where e.organization_id = v_page.organization_id and e.page_id = v_page.id
                      and e.wanted_on = v_waitlist_on and e.status = 'waiting'
                      and (case when v_contact is not null then e.contact_id = v_contact else e.lead_id = v_lead end)) then
      insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id, contact_id)
      values (v_page.organization_id, v_page.id, v_waitlist_on,
              case when v_contact is null then v_lead end, v_contact);
    end if;
    if not v_new_lead then
      insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
      values (v_page.organization_id, 'inquiry', null, v_lead, v_contact,
              jsonb_build_object('booking_page_id', v_page.id, 'booking_page_title', v_page.title, 'waitlist_on', v_waitlist_on,
                                 'full_name', v_full_name, 'phone', v_phone, 'email', v_email));
    end if;
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
    return jsonb_build_object('status', 'waitlisted', 'wanted_on', v_waitlist_on, 'time_zone', v_zone);
  end if;

  -- CAL-16: the deposit's link on the booking's contact (none made = the meeting is still booked, the rep is told)
  if v_deposit is not null then
    v_deposit_link := app.booking_deposit_link(v_page, v_contact, v_deposit, p_starts_at, v_zone, v_rep_id);
  end if;

  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id, deposit_link_id)
  values (v_page.organization_id,
          left(v_type.name || ': ' || v_full_name, 300),
          coalesce(v_type.meeting_format, 'in_person'),
          v_type.id, p_starts_at, v_ends_at,
          v_type.location,
          left(array_to_string(array['נקבעה בדף קביעת התור "' || v_page.title || '".'] || v_lines, chr(10)), 5000),
          v_rep_id, v_lead, v_contact, v_deposit_link)
  returning id into v_meeting;

  -- CAL-16: the person's waiting entries of this page end: they booked
  update public.booking_waitlist_entries e
     set status = 'booked', meeting_id = v_meeting, closed_at = now()
   where e.organization_id = v_page.organization_id and e.page_id = v_page.id and e.status = 'waiting'
     and ((v_lead is not null and e.lead_id = v_lead) or (v_contact is not null and e.contact_id = v_contact));

  -- an existing record: the booking on its timeline (a new lead's own row says it)
  if not v_new_lead then
    insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
    values (v_page.organization_id, 'inquiry', null, v_lead, v_contact,
            jsonb_build_object('booking_page_id', v_page.id, 'booking_page_title', v_page.title, 'meeting_id', v_meeting,
                               'full_name', v_full_name, 'phone', v_phone, 'email', v_email));
  end if;

  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, p_ip_hash, 'booked');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  -- only what the confirmation shows, and the personal link to cancel or change (CAL-10b; only its hash is kept)
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id))
    || case when v_deposit is null then '{}'::jsonb
            else jsonb_build_object('deposit', jsonb_build_object('amount_agorot', v_deposit,
                                                                  'state', case when v_deposit_link is null then 'not_made' else 'pending' end)) end;
end;
$$;
revoke all on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) to service_role;

-- public.booking_manage_change: 021436's body (021461's statement_timeout kept); CAL-16: the deposit's link moves to the new meeting
-- (cleared on the old one) and the old meeting is marked as moved while it is cancelled
create or replace function public.booking_manage_change(p_token text, p_starts_at timestamptz, p_ip_hash text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_begin record;
  v_page public.booking_pages;
  v_old public.meetings;
  v_type public.meeting_types;
  v_zone text;
  v_refusal jsonb;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  -- CAL-15: the rep the new meeting goes to
  v_rep_id uuid;
  v_locked uuid[];
begin
  v_begin := app.booking_manage_begin(p_token, p_ip_hash);
  v_old := v_begin.meeting;
  v_page := v_begin.page;
  if v_old.status <> 'planned' then
    raise exception 'the meeting cannot be changed' using errcode = 'P0001', hint = 'booking:too_late';
  end if;
  -- the page must still take bookings, as booking_submit
  if v_page.id is null or app.booking_page_state(v_page) <> 'open' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;

  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_refusal := app.booking_refusal(v_page, p_starts_at, v_begin.sender, v_zone, v_old.id);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: the old meeting's rep when still a rep of the page and free then, else the same rule as a booking (the
  -- meeting being moved never blocks its own rep)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, v_old.id, v_old.owner_id);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, v_begin.sender, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);

  -- review (26 December 2026): a move is not a cancel; the cancellation policy, the deposit link's closing and the waitlist's
  -- "time freed" notice skip the old meeting while this transaction-local mark names it (honoured only without a session)
  perform set_config('app.booking_move_from', v_old.id::text, true);
  perform app.booking_manage_cancel_meeting(v_old, p_starts_at, v_rep_id);
  -- the "moved" notice above is the only one: no meeting_scheduled for the new meeting or its participants
  perform set_config('app.booking_moving', 'on', true);
  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id, deposit_link_id)
  values (v_page.organization_id, v_old.title, coalesce(v_type.meeting_format, 'in_person'), v_type.id,
          p_starts_at, v_ends_at, v_type.location,
          left(coalesce(v_old.description || chr(10), '') || 'הועברה בקישור האישי מ-'
               || to_char(v_old.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI') || '.', 5000),
          v_rep_id, v_old.lead_id, v_old.contact_id, v_old.deposit_link_id)
  returning id into v_meeting;
  -- the deposit link belongs to the new meeting only
  if v_old.deposit_link_id is not null then
    update public.meetings m set deposit_link_id = null where m.organization_id = v_old.organization_id and m.id = v_old.id;
  end if;
  -- the participants come along (the new organizer is not their own participant)
  insert into public.meeting_participants (organization_id, meeting_id, user_id, created_by)
  select mp.organization_id, v_meeting, mp.user_id, mp.created_by
    from public.meeting_participants mp
   where mp.organization_id = v_old.organization_id and mp.meeting_id = v_old.id and mp.user_id <> v_rep_id;
  perform set_config('app.booking_moving', '', true);
  perform set_config('app.booking_move_from', '', true);
  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, v_begin.sender, 'changed');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id));
end;
$$;
revoke all on function public.booking_manage_change(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.booking_manage_change(text, timestamptz, text) to service_role;

-- public.booking_page_public: 021444's body; the found answer also carries app.booking_page_extras (CAL-16)
create or replace function public.booking_page_public(p_token text, p_from date default null, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_zone text;
  v_today date;
  v_from date;
  v_result jsonb;
  v_bucket integer;
  v_views integer;
  v_no_reps boolean := false;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  -- the sender's hash, scoped to this page (CAL-10b review): the same visitor is a different sender on every page
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    -- CAL-15 (owner, 2 December 2026, (631) ב): a team page that is not found only because no rep has working hours says so,
    -- with its title and the business's display name, brand and phone (no times, rep or ids), counted as a view like a
    -- found page; in a business that cannot write it answers as an open page there does
    if not app.booking_team_page_no_reps(v_page) then
      raise exception 'booking page not found' using errcode = 'P0002';
    end if;
    if not app.org_writable(v_page.organization_id) then
      return jsonb_build_object('unavailable', true);
    end if;
    v_no_reps := true;
  end if;
  -- read only or suspended, or closed for an hour after too many failed attempts: "not available now"
  if not v_no_reps
     and (v_state = 'unavailable'
          or exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now())) then
    return jsonb_build_object('unavailable', true);
  end if;

  -- view limit (FXS-11 style): 60 per sender in 10 minutes, then "try again later" without working out any times.
  -- Views never close a page (owner, 15 October 2026). The view is counted first and the returned count decides, so
  -- the limit is exact under parallel load; the only lock is the bucket's row (one sender, or the rare senders that
  -- share its bucket). A view without a sender hash is not counted.
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.booking_view_counts as vc (page_id, bucket, window_start, views)
    values (v_page.id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  -- owner (631) ב: the page's title, the business's display name, logo, colour and phone; no times, rep or ids
  if v_no_reps then
    return (select jsonb_build_object(
              'no_reps', true,
              'title', v_page.title,
              'business', o.name,
              'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
              'built_with', app.show_built_with(o.id),
              'phone', nullif(btrim(o.phone), ''))
              from public.organizations o where o.id = v_page.organization_id);
  end if;

  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_today := (now() at time zone v_zone)::date;
  v_from := least(greatest(coalesce(p_from, v_today), v_today), v_today + v_page.max_days_ahead);

  -- only what the page shows: no ids, no contact details of the rep; the business's contact only inside `notice`, for
  -- the privacy notice under the booking form (LEGAL-2 (4), section 11 of the privacy law)
  select jsonb_build_object(
           'title', v_page.title,
           'intro', v_page.intro,
           'business', o.name,
           'rep', coalesce(nullif(btrim(p.full_name), ''), o.name),
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'time_zone', v_zone,
           'meeting', jsonb_build_object('name', t.name, 'duration_minutes', t.duration_minutes,
                                         'format', coalesce(t.meeting_format, 'in_person'), 'location', t.location),
           'questions', v_page.questions,
           'today', v_today,
           'last_day', v_today + v_page.max_days_ahead,
           'from', v_from,
           'slots', coalesce((select jsonb_agg(s order by s) from app.booking_slots(v_page.id, v_from, 7) s), '[]'::jsonb),
           'notice', app.privacy_notice_contact(o.id),
           -- BRN-02 (546 א): the page's branch, public fields only, while the key holds and the branch is active
           'branch', (select jsonb_build_object('name', b.name, 'address', b.address, 'working_hours', b.working_hours)
                        from public.branches b
                       where b.organization_id = v_page.organization_id and b.id = v_page.branch_id and b.is_active
                         and coalesce(app.org_has_feature(v_page.organization_id, 'branches'), false)))
    into v_result
    from public.organizations o
    join public.meeting_types t on t.organization_id = o.id and t.id = v_page.meeting_type_id
    left join public.profiles p on p.id = v_page.user_id
   where o.id = v_page.organization_id;

  -- CAL-16 (and later PKG-04): what the page adds, from app.booking_page_extras (the found answer only)
  return v_result || app.booking_page_extras(v_page);
end;
$$;
revoke all on function public.booking_page_public(text, date, text) from public, anon, authenticated;
grant execute on function public.booking_page_public(text, date, text) to service_role;

-- public.booking_manage_public: 021466's body; the found answer also carries app.booking_manage_extras (CAL-16)
create or replace function public.booking_manage_public(p_token text, p_from date DEFAULT NULL::date, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.booking_manage_links;
  v_meeting public.meetings;
  v_page public.booking_pages;
  v_zone text;
  v_today date;
  v_from date;
  v_hours integer;
  v_open boolean;
  v_change jsonb;
  v_status text;
  v_bucket integer;
  v_views integer;
  v_result jsonb;
begin
  v_link := app.booking_manage_link(p_token);
  p_ip_hash := app.booking_sender(v_link.page_id, p_ip_hash);
  select * into v_meeting from public.meetings m where m.organization_id = v_link.organization_id and m.id = v_link.meeting_id;
  if v_meeting.id is null or not app.org_public_pages_open(v_meeting.organization_id) then
    raise exception 'booking link not found' using errcode = 'P0002';
  end if;
  if not app.org_writable(v_meeting.organization_id) then
    return jsonb_build_object('unavailable', true);
  end if;
  -- the view limit of the page (CAL-10): 60 per sender in 10 minutes, counted first
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.booking_view_counts as vc (page_id, bucket, window_start, views)
    values (v_link.page_id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_page from public.booking_pages b where b.organization_id = v_meeting.organization_id and b.id = v_link.page_id;
  v_hours := coalesce(v_page.cancel_notice_hours, 24);
  v_open := app.booking_manage_open(v_meeting, v_hours);
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_meeting.organization_id;
  v_status := case when v_meeting.status = 'planned' and v_meeting.ends_at <= now() then 'past'
                   when v_meeting.status = 'planned' then 'planned'
                   when v_meeting.status = 'cancelled' then 'cancelled'
                   else 'past' end;

  -- a change: the page still open and not closed for the hour; a week of its times, the meeting itself not blocking
  if v_open and v_page.id is not null and app.booking_page_state(v_page) = 'open'
     and not exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    v_today := (now() at time zone v_zone)::date;
    v_from := least(greatest(coalesce(p_from, v_today), v_today), v_today + v_page.max_days_ahead);
    v_change := jsonb_build_object(
      'today', v_today,
      'last_day', v_today + v_page.max_days_ahead,
      'from', v_from,
      'slots', coalesce((select jsonb_agg(s order by s)
                           from app.booking_slots(v_page.id, v_from, 7, null, v_meeting.id) s
                          where s <> v_meeting.starts_at), '[]'::jsonb));
  end if;

  -- only what the page shows: no ids, no notes, nothing of the customer
  select jsonb_build_object(
           'status', v_status,
           'starts_at', v_meeting.starts_at,
           'ends_at', v_meeting.ends_at,
           'time_zone', v_zone,
           'meeting', jsonb_build_object('name', coalesce(t.name, 'פגישה'),
                                         'format', coalesce(v_meeting.meeting_type, 'in_person'),
                                         'location', v_meeting.location),
           'rep', coalesce(nullif(btrim(p.full_name), ''), o.name),
           'business', o.name,
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'notice_hours', v_hours,
           'can_cancel', v_open,
           -- too late to do it here: call the business, when its phone is set
           'call_phone', case when v_status = 'planned' and not v_open then nullif(btrim(o.phone), '') end,
           'change', v_change)
    into v_result
    from public.organizations o
    left join public.meeting_types t on t.organization_id = o.id and t.id = v_meeting.meeting_type_id
    left join public.profiles p on p.id = v_meeting.owner_id
   where o.id = v_meeting.organization_id;
  -- HEB-07: the customer's language (he or en only): the meeting's contact, else its deal's contact, else its lead
  return v_result || jsonb_build_object('locale', app.customer_locale_kept(v_meeting.organization_id, v_meeting.contact_id, v_meeting.lead_id, v_meeting.deal_id, v_link.customer_locale))
    -- CAL-16 (and later PKG-04): what the personal page adds (app.booking_manage_extras)
    || app.booking_manage_extras(v_meeting);
end;
$function$;

revoke all on function public.booking_manage_public(text, date, text) from public, anon, authenticated;
grant execute on function public.booking_manage_public(text, date, text) to service_role;

-- ----------------------------------------------------------------------------
-- A freed time: a planned meeting made through a page with a waitlist is cancelled
-- ----------------------------------------------------------------------------
create or replace function app.meetings_booking_waitlist_notice() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_zone text;
  v_day date;
  v_waiting integer;
  v_tell uuid[];
begin
  if old.status <> 'planned' or new.status <> 'cancelled' or new.is_block then
    return null;
  end if;
  -- a customer's move frees no time (the person takes another one): the move marks the old meeting, without a session only
  if auth.uid() is null and current_setting('app.booking_move_from', true) = new.id::text then
    return null;
  end if;
  select b.* into v_page
    from app.booking_manage_links l
    join public.booking_pages b on b.organization_id = l.organization_id and b.id = l.page_id
   where l.organization_id = new.organization_id and l.meeting_id = new.id;
  if v_page.id is null or not v_page.waitlist_enabled
     or not coalesce(app.org_has_feature(new.organization_id, 'booking_waitlist'), false) then
    return null;
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = new.organization_id;
  v_day := (new.starts_at at time zone v_zone)::date;
  -- a time that already passed frees nothing
  if new.starts_at <= now() then
    return null;
  end if;
  select count(*) into v_waiting from public.booking_waitlist_entries e
   where e.organization_id = new.organization_id and e.page_id = v_page.id and e.wanted_on = v_day and e.status = 'waiting';
  if v_waiting = 0 then
    return null;
  end if;
  -- the page's rep (a team page: the meeting's owner) while an active non-viewer; else the active owners and admins
  select array_agg(m.user_id) into v_tell from public.memberships m
   where m.organization_id = new.organization_id and m.status = 'active' and m.role <> 'viewer'
     and m.user_id = coalesce(v_page.user_id, new.owner_id);
  if v_tell is null then
    select array_agg(m.user_id) into v_tell from public.memberships m
     where m.organization_id = new.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select new.organization_id, u, 'system', 'התפנה זמן ויש ממתינים',
         left('בדף "' || v_page.title || '" התפנה זמן ב-' || to_char(new.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI')
              || '. ברשימת ההמתנה ליום הזה ' || case when v_waiting = 1 then 'ממתין אחד' else v_waiting || ' ממתינים' end
              || '. אפשר לפנות אליהם מהגדרות קביעת התור.', 1000)
    from unnest(coalesce(v_tell, '{}'::uuid[])) u;
  return null;
end;
$$;
revoke all on function app.meetings_booking_waitlist_notice() from public, anon, authenticated, service_role;

create or replace trigger meetings_booking_waitlist_notice after update of status on public.meetings
  for each row execute function app.meetings_booking_waitlist_notice();

-- ----------------------------------------------------------------------------
-- The person moves: a conversion (lead -> its contact) and a merge (duplicate -> kept)
-- ----------------------------------------------------------------------------
create or replace function app.leads_booking_waitlist_convert() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- a clash (the contact already waits for the same page and day) ends the lead's entry
  update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
   where e.organization_id = new.organization_id and e.lead_id = new.id and e.status = 'waiting'
     and exists (select 1 from public.booking_waitlist_entries c
                  where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                    and c.contact_id = new.converted_contact_id and c.status = 'waiting');
  update public.booking_waitlist_entries e set lead_id = null, contact_id = new.converted_contact_id
   where e.organization_id = new.organization_id and e.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.leads_booking_waitlist_convert() from public, anon, authenticated, service_role;

create or replace trigger leads_booking_waitlist_convert after update of converted_contact_id on public.leads
  for each row
  when (new.converted_contact_id is not null and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_booking_waitlist_convert();

create or replace function app.merge_booking_waitlist() returns trigger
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
    update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
     where e.organization_id = new.organization_id and e.contact_id = v_merged and e.status = 'waiting'
       and exists (select 1 from public.booking_waitlist_entries c
                    where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                      and c.contact_id = new.contact_id and c.status = 'waiting');
    update public.booking_waitlist_entries e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
     where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status = 'waiting'
       and exists (select 1 from public.booking_waitlist_entries c
                    where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                      and c.lead_id = new.lead_id and c.status = 'waiting');
    update public.booking_waitlist_entries e set lead_id = new.lead_id
     where e.organization_id = new.organization_id and e.lead_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_booking_waitlist() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_booking_waitlist after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id')
  execute function app.merge_booking_waitlist();
-- app.sample_untouched: 021688's body (tickets) plus the CAL-16 waitlist lines
CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- TKT-01: sample data opens no tickets; one opened is real work (it would lose its customer)
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- PRJ-01: sample data makes no projects; one made for the contact is real work
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- TKT-01: a ticket of the company
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- PRJ-01: a project of the company
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- PRJ-01: a project made from the deal
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;

notify pgrst, 'reload schema';
