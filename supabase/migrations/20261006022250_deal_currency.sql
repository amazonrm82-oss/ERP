-- DEAL-12 (owner's answer (1146) א, 1 January 2027): a currency per deal and the daily Bank of Israel rate; accounting
-- documents, quotes and orders stay in shekels.
--
-- The design keeps every money figure of the system in shekels:
--   * deals.amount_agorot stays the deal's value IN SHEKELS (deals.currency stays 'ILS', deals_currency_ils is kept), so
--     every report, total, forecast, goal and list that adds deal values (report_revenue and friends, the board's column
--     totals, money waiting, goals, the custom report builder, the public API) keeps adding shekels, unchanged.
--   * a deal may also hold its amount in a foreign currency: deals.foreign_currency (USD|EUR|GBP, the closed list
--     app.deal_foreign_currencies() = DEAL_FOREIGN_CURRENCIES in src/features/deal-currency/currencies.ts) and
--     deals.foreign_amount (whole cents). The server then works out amount_agorot = round(foreign_amount x rate), half up,
--     and keeps the rate it used (deals.fx_rate, shekels per one unit) and its day (deals.fx_rate_on), server only.
--   * the rate is the latest row of public.exchange_rates on or before "the day": the business's today when the foreign
--     amount is saved; for a deal in a won stage, the day it was won (closed_at in the business zone), and the value is
--     worked out again at that rate when a deal with a foreign amount enters a won stage (kept as it was when no rate is
--     known for that day). An open deal keeps the rate of the day its foreign amount was saved (no daily rewrite).
--     Accepted (review): editing closed_at of a deal that is already won does not work the value out again.
--   * a write that changes amount_agorot without touching the foreign pair (a person typing a shekel value, the public
--     API) turns the deal back into a shekel deal: the foreign pair and the rate are cleared.
--   * deal lines and quotes are in shekels: a deal with a foreign amount takes no line (trigger
--     deal_lines_zz_foreign_currency, the deal row taken FOR SHARE, hint deal_currency:lines) and a deal with lines gets
--     no foreign amount (same hint); a deal with a foreign amount takes no quote (trigger quotes_zz_deal_currency on every
--     insert: a new quote, a version, a duplicate, an addendum, an automation's create_quote step, whose step then fails
--     with 'a deal with a foreign amount takes no quote'; hint deal_currency:quote), and a deal with a live quote (any
--     status but cancelled, rejected or expired) gets no foreign amount (same hint), so quote_win_deal and
--     app.quote_accept_deal only ever meet shekel deals. Accepted (review): a transaction that inserts a quote on a deal
--     and then updates the same deal can rarely meet a concurrent one in 40P01;
--     a recurring deal gets no foreign amount (hint deal_currency:recurring; its recurring amount is in shekels).
--   * setting or changing a foreign amount needs the plan key deal_currency (hint feature:deal_currency), a NEW key off in
--     every plan and in app.plan_key_defaults() until the owner assigns it (owner (1133) א / (902) ב; false is added only
--     where a plan lacks the key, as 021910 did for shared_inbox; no value a plan holds is changed). Clearing it never
--     needs the key. No rate known at all for the currency = refused
--     (hint deal_currency:no_rate).
--
-- public.exchange_rates is a platform table (no organization_id, like vat_rates): every signed-in user reads it; no client
-- writes. Rates are written only by public.platform_set_exchange_rate (the platform owner, aal2, logged
-- 'exchange_rate.set' in app.platform_log). The Bank of Israel fetch is behind a provider layer in the app
-- (src/features/exchange-rates/providers/, a FAKE provider only, never on a Vercel production or preview deployment),
-- called by the platform owner's own session from /admin/exchange-rates; no route, cron, pg_net call or service key.
-- A correction of a past rate never rewrites the deals that used it (each keeps its fx_rate).
--
-- The shape check deals_foreign_amount_shape is added not valid here and validated in 022251 (RVW-136).

-- ----------------------------------------------------------------------------
-- The closed list of foreign currencies
-- ----------------------------------------------------------------------------
create or replace function app.deal_foreign_currencies() returns text[]
language sql immutable
set search_path = ''
as $$ select array['USD', 'EUR', 'GBP']::text[] $$;
revoke all on function app.deal_foreign_currencies() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Daily rates (platform table)
-- ----------------------------------------------------------------------------
create table if not exists public.exchange_rates (
  currency    text not null
              constraint exchange_rates_currency_check check (currency = any (array['USD', 'EUR', 'GBP'])),
  rate_on     date not null
              constraint exchange_rates_rate_on_check check (rate_on >= date '2000-01-01'),
  rate        numeric(12, 6) not null
              constraint exchange_rates_rate_check check (rate > 0 and rate < 10000),
  source      text not null default 'manual'
              constraint exchange_rates_source_check check (source in ('boi', 'manual')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (currency, rate_on)
);

comment on table public.exchange_rates is
  'DEAL-12: the representative rate of a foreign currency on a day, in shekels per one unit (platform table). Written only by public.platform_set_exchange_rate.';
comment on column public.exchange_rates.source is
  'DEAL-12: boi = taken through the Bank of Israel provider layer by the platform owner; manual = typed by the platform owner.';

create or replace trigger exchange_rates_touch before insert or update on public.exchange_rates
  for each row execute function app.touch_row();

alter table public.exchange_rates enable row level security;
revoke all on public.exchange_rates from anon, authenticated;
grant select on public.exchange_rates to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'exchange_rates' and policyname = 'exchange_rates_select') then
    create policy exchange_rates_select on public.exchange_rates for select to authenticated using (true);
  end if;
end;
$$;

-- The rate of a day: the latest row on or before it (the Bank of Israel publishes no rate on rest days and holidays).
create or replace function app.exchange_rate_on(p_currency text, p_day date)
returns table (rate numeric, rate_on date)
language sql stable security definer
set search_path = ''
as $$
  select r.rate, r.rate_on
    from public.exchange_rates r
   where r.currency = p_currency and r.rate_on <= p_day
   order by r.rate_on desc
   limit 1
$$;
revoke all on function app.exchange_rate_on(text, date) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The platform owner's writer
-- ----------------------------------------------------------------------------
create or replace function public.platform_set_exchange_rate(p_currency text, p_rate_on date, p_rate numeric, p_source text default 'manual')
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old public.exchange_rates%rowtype;
  v_rate numeric(12, 6);
begin
  perform app.require_platform(array[]::text[]);
  if p_currency is null or not (p_currency = any (app.deal_foreign_currencies()))
     or p_rate_on is null or p_rate_on < date '2000-01-01'
     or p_rate_on > (now() at time zone 'Asia/Jerusalem')::date
     or p_rate is null or p_rate <= 0 or p_rate >= 10000
     or p_source is null or p_source not in ('boi', 'manual') then
    raise exception 'invalid exchange rate' using errcode = '22023';
  end if;
  v_rate := round(p_rate, 6);
  select * into v_old from public.exchange_rates r where r.currency = p_currency and r.rate_on = p_rate_on for update;
  if found and v_old.rate = v_rate and v_old.source = p_source then
    return;
  end if;
  insert into public.exchange_rates (currency, rate_on, rate, source)
  values (p_currency, p_rate_on, v_rate, p_source)
  on conflict (currency, rate_on) do update set rate = excluded.rate, source = excluded.source;
  perform app.log_platform('exchange_rate.set', null,
    jsonb_build_object('currency', p_currency, 'rate_on', p_rate_on, 'rate', v_rate, 'source', p_source,
                       'old_rate', case when v_old.currency is null then null else v_old.rate end));
end;
$$;
revoke all on function public.platform_set_exchange_rate(text, date, numeric, text) from public, anon;
grant execute on function public.platform_set_exchange_rate(text, date, numeric, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The deal's foreign amount
-- ----------------------------------------------------------------------------
alter table public.deals add column if not exists foreign_currency text;
alter table public.deals add column if not exists foreign_amount bigint;
alter table public.deals add column if not exists fx_rate numeric(12, 6);
alter table public.deals add column if not exists fx_rate_on date;

comment on column public.deals.foreign_currency is
  'DEAL-12: the currency the deal''s amount was given in (USD|EUR|GBP), null = shekels. amount_agorot is always the shekel value.';
comment on column public.deals.foreign_amount is 'DEAL-12: the amount in the foreign currency, in whole cents.';
comment on column public.deals.fx_rate is 'DEAL-12: server only. The rate (shekels per one unit) amount_agorot was worked out at.';
comment on column public.deals.fx_rate_on is 'DEAL-12: server only. The day of that rate.';

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.deals'::regclass and conname = 'deals_foreign_currency_known') then
    alter table public.deals add constraint deals_foreign_currency_known
      check (foreign_currency is null or foreign_currency in ('USD', 'EUR', 'GBP')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.deals'::regclass and conname = 'deals_foreign_amount_shape') then
    alter table public.deals add constraint deals_foreign_amount_shape
      check ((foreign_currency is null and foreign_amount is null and fx_rate is null and fx_rate_on is null)
          or (foreign_currency is not null and foreign_amount is not null and foreign_amount between 0 and 100000000000000
              and fx_rate is not null and fx_rate > 0 and fx_rate_on is not null)) not valid;
  end if;
end;
$$;

-- a person writes the foreign pair (deals also keep a table-wide update grant: the trigger puts back the rate and its day)
grant insert (foreign_currency, foreign_amount), update (foreign_currency, foreign_amount) on public.deals to authenticated;

-- The rule, in one BEFORE trigger named to fire after deals_amount_auto, deals_amount_quote and deals_sync_stage_close
-- (status and closed_at are known) and before deals_zzzz_validation_rules.
create or replace function app.deal_foreign_amount() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_changed boolean;
  v_won_now boolean;
  v_zone text;
  v_day date;
  v_rate numeric;
  v_rate_on date;
begin
  -- an outsider learns nothing here: RLS answers
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- the rate and its day are the server's: a client's value is put back
    new.fx_rate := old.fx_rate;
    new.fx_rate_on := old.fx_rate_on;
    -- a shekel value written without the foreign pair turns the deal back into a shekel deal
    if old.foreign_currency is not null
       and new.amount_agorot is distinct from old.amount_agorot
       and new.foreign_currency is not distinct from old.foreign_currency
       and new.foreign_amount is not distinct from old.foreign_amount then
      new.foreign_currency := null;
      new.foreign_amount := null;
    end if;
    v_changed := (new.foreign_currency, new.foreign_amount) is distinct from (old.foreign_currency, old.foreign_amount);
    v_won_now := new.status = 'won' and old.status is distinct from 'won';
  else
    new.fx_rate := null;
    new.fx_rate_on := null;
    v_changed := new.foreign_currency is not null or new.foreign_amount is not null;
    v_won_now := new.status = 'won';
  end if;

  if new.foreign_currency is null and new.foreign_amount is null then
    new.fx_rate := null;
    new.fx_rate_on := null;
    return new;
  end if;
  if new.foreign_currency is null or new.foreign_amount is null then
    raise exception 'a foreign amount needs both its currency and its amount'
      using errcode = 'P0001', hint = 'deal_currency:pair';
  end if;
  if not (new.foreign_currency = any (app.deal_foreign_currencies())) then
    raise exception 'unknown deal currency' using errcode = 'P0001', hint = 'deal_currency:pair';
  end if;
  if new.billing_kind is not null then
    raise exception 'a recurring deal is kept in shekels' using errcode = 'P0001', hint = 'deal_currency:recurring';
  end if;
  if not v_changed and not v_won_now then
    return new;
  end if;

  if v_changed then
    if not app.org_has_feature(new.organization_id, 'deal_currency') then
      raise exception 'deal currencies are not in the plan' using errcode = 'P0001', hint = 'feature:deal_currency';
    end if;
    if tg_op = 'UPDATE' and exists (
         select 1 from public.deal_lines l where l.organization_id = new.organization_id and l.deal_id = new.id) then
      raise exception 'a deal with product lines is kept in shekels' using errcode = 'P0001', hint = 'deal_currency:lines';
    end if;
    if tg_op = 'UPDATE' and exists (
         select 1 from public.quotes q
          where q.organization_id = new.organization_id and q.deal_id = new.id
            and q.status not in ('cancelled', 'rejected', 'expired')) then
      raise exception 'a deal with a quote is kept in shekels' using errcode = 'P0001', hint = 'deal_currency:quote';
    end if;
  end if;

  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = new.organization_id;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  if new.status = 'won' and new.closed_at is not null then
    v_day := (new.closed_at at time zone v_zone)::date;
  else
    v_day := (now() at time zone v_zone)::date;
  end if;
  select x.rate, x.rate_on into v_rate, v_rate_on from app.exchange_rate_on(new.foreign_currency, v_day) x;

  if v_rate is null then
    if v_changed then
      raise exception 'no exchange rate is known for this currency' using errcode = 'P0001', hint = 'deal_currency:no_rate';
    end if;
    -- entering a won stage with no rate for that day: the value stays as it was
    return new;
  end if;

  new.fx_rate := v_rate;
  new.fx_rate_on := v_rate_on;
  if round(new.foreign_amount::numeric * v_rate) > 9007199254740991 then
    raise exception 'deal amount too big' using errcode = 'P0001', hint = 'deal_currency:too_big';
  end if;
  new.amount_agorot := round(new.foreign_amount::numeric * v_rate);
  -- the value is typed (not from lines or the first year) and no longer an accepted quote's total
  new.amount_auto := null;
  new.amount_source := null;
  new.amount_quote_id := null;
  return new;
end;
$$;
revoke all on function app.deal_foreign_amount() from public, anon, authenticated;

create or replace trigger deals_zz_foreign_amount before insert or update on public.deals
  for each row execute function app.deal_foreign_amount();

-- Deal lines are in shekels: none on a deal with a foreign amount (every writer; an outsider gets RLS's answer).
create or replace function app.deal_lines_foreign_currency() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: deal_lines_check's own predicate (021458): the deal's editors and the members it is shared with for editing;
  -- anyone else gets RLS's plain answer, with no hint and no lock on the deal
  if auth.uid() is not null and not exists (
       select 1 from public.deals d
        where d.organization_id = new.organization_id and d.id = new.deal_id
          and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
               or ((d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))) then
    return new;
  end if;
  -- the deal row FOR SHARE, so a line and a concurrent foreign amount on the deal cannot both pass
  perform 1 from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id for share;
  if exists (select 1 from public.deals d
              where d.organization_id = new.organization_id and d.id = new.deal_id and d.foreign_currency is not null) then
    raise exception 'a deal with a foreign amount takes no product lines' using errcode = 'P0001', hint = 'deal_currency:lines';
  end if;
  return new;
end;
$$;
revoke all on function app.deal_lines_foreign_currency() from public, anon, authenticated;

create or replace trigger deal_lines_zz_foreign_currency before insert on public.deal_lines
  for each row execute function app.deal_lines_foreign_currency();

-- Quotes are in shekels: none on a deal with a foreign amount, for every writer (a person, a version, a duplicate, an
-- addendum, an automation's step); an outsider gets RLS's answer. The deal row FOR SHARE serialises with the deal's update.
create or replace function app.quotes_deal_currency() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.deal_id is null then
    return new;
  end if;
  -- RVW-23: the table's own write rule first, so a person who may not make this quote gets RLS's plain answer (no
  -- deal_currency hint and no lock on the deal)
  if auth.uid() is not null and not coalesce(app.quote_editable(new.organization_id, new.deal_id, new.contact_id), false) then
    return new;
  end if;
  perform 1 from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id for share;
  if exists (select 1 from public.deals d
              where d.organization_id = new.organization_id and d.id = new.deal_id and d.foreign_currency is not null) then
    raise exception 'a deal with a foreign amount takes no quote' using errcode = 'P0001', hint = 'deal_currency:quote';
  end if;
  return new;
end;
$$;
revoke all on function app.quotes_deal_currency() from public, anon, authenticated;

create or replace trigger quotes_zz_deal_currency before insert on public.quotes
  for each row execute function app.quotes_deal_currency();

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan until the owner assigns it (the same shape as 021910's shared_inbox: false is written
-- only where a plan lacks the key, so the wave 2 seed finds nothing missing; no value of a plan is changed)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "deal_currency": false } },
  "basic": { "limits": {}, "features": { "deal_currency": false } },
  "pro": { "limits": {}, "features": { "deal_currency": false } },
  "business": { "limits": {}, "features": { "deal_currency": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set features = (d.v -> 'features') || p.features
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'deal_currency');

update public.plans p
   set features = jsonb_build_object('deal_currency', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'deal_currency');

-- app.plan_key_defaults: _sign_in_hours.sql's body (the latest) plus "deal_currency": false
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
    "cancellation_policy": false,
    "group_classes": false,
    "agency_reports": false,
    "shared_inbox": false,
    "custom_objects": false,
    "calendar_resources": false,
    "field_service": false,
    "access_restrictions": false,
    "deal_currency": false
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
