-- =============================================================================
-- QUO-21: a quote with several alternatives (package A, B, C), of which the customer picks one
-- =============================================================================
-- Spec (SPEC-ADDITIONS, QUO-21, wave 5). Owner question 902 is open: a NEW plan key `quote_alternatives` (flag), OFF in every
-- plan and in app.plan_key_defaults until the owner assigns it (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in
-- src/lib/plan-keys.ts; the unit test plan-keys reads this file). Not in public.plans_public (not on a plan card yet).
--
-- Design (lead's choices, recorded in DECISIONS.md):
-- * An alternative is a group of the quote's OPTIONAL item lines: quote_lines.alternative (1..3; null = a line counted in every
--   alternative, as today) and quotes.alternative_names (2..3 names, in order; null = a quote without alternatives). Picking
--   alternative k is QUO-08's optional-line choice with exactly the lines of k ticked (plus any optional lines outside the
--   alternatives the customer ticks). So every reader that already follows optional_selected (stored totals, the deal's lines
--   on acceptance (app.quote_deal_lines_replace), the order made from the quote, the invoice source, the PDF as accepted)
--   follows the picked alternative without a change.
-- * The rep's preselection is the FIRST alternative: while the quote is a draft, a line of alternative k is optional with
--   optional_selected = (k = 1) (trigger quote_lines_zz_alternative), so the stored totals and the PDF as sent show
--   alternative 1, and the page offers every alternative with its own total.
-- * A quote with alternatives is sent only whole: every alternative 1..n holds at least one item line, no line names an
--   alternative past n (trigger quotes_zz_alternatives on the move out of draft; hint quote_alternative:incomplete).
-- * The customer's acceptance (public.quote_public_answer) and the rep's in-person acceptance (public.quote_in_person_accept)
--   refuse a choice that is not exactly one whole alternative (app.quote_choice_alternative: 'invalid'); the decision row
--   keeps the picked alternative (quote_decisions.alternative, server only). The fingerprint (app.quote_fingerprint) covers the
--   names and each line's alternative only when present, so every quote without alternatives keeps its hash.
-- * Names and a line's alternative are frozen once the quote leaves draft (quote:frozen), and written only with the key
--   (feature:quote_alternatives); switching them off (clearing) needs no key. A version (public.quote_new_version) and a copy
--   (public.quote_duplicate) keep the alternatives while the plan holds the key.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere until the owner assigns it (902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "quote_alternatives": false } },
  "basic": { "limits": {}, "features": { "quote_alternatives": false } },
  "pro": { "limits": {}, "features": { "quote_alternatives": false } },
  "business": { "limits": {}, "features": { "quote_alternatives": false } }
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
   set features = jsonb_build_object('quote_alternatives', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'quote_alternatives');

-- app.plan_key_defaults: 021668's body (referral_links) plus "quote_alternatives": false (wave 5 merge: main's latest body, then this lane's key)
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
    "quote_alternatives": false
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
-- Columns
-- ----------------------------------------------------------------------------
alter table public.quotes add column if not exists alternative_names text[];
alter table public.quote_lines add column if not exists alternative smallint;
alter table public.quote_decisions add column if not exists alternative smallint;

alter table public.quotes drop constraint if exists quotes_alternative_names_shape;
alter table public.quotes add constraint quotes_alternative_names_shape
  check (alternative_names is null or (cardinality(alternative_names) between 2 and 3
                                       and array_position(alternative_names, null) is null)) not valid;
alter table public.quote_lines drop constraint if exists quote_lines_alternative_shape;
alter table public.quote_lines add constraint quote_lines_alternative_shape
  check (alternative is null or (alternative between 1 and 3 and kind = 'item' and is_optional)) not valid;
alter table public.quote_decisions drop constraint if exists quote_decisions_alternative_shape;
alter table public.quote_decisions add constraint quote_decisions_alternative_shape
  check (alternative is null or (alternative between 1 and 3 and decision = 'accepted')) not valid;

grant insert (alternative_names), update (alternative_names) on public.quotes to authenticated;
grant insert (alternative), update (alternative) on public.quote_lines to authenticated;

-- ----------------------------------------------------------------------------
-- The names: 2..3, trimmed, 1..60 characters, no control characters, distinct; frozen once sent; the whole quote at sending
-- ----------------------------------------------------------------------------
create or replace function app.quotes_alternatives() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_names text[];
  v_name text;
  v_count integer;
begin
  -- outsider guard: RLS refuses (42501) a person who may not edit the quote
  if auth.uid() is not null and not app.quote_editable(new.organization_id, new.deal_id, new.contact_id) then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.alternative_names is distinct from old.alternative_names then
    if old.status <> 'draft' then
      raise exception 'the alternatives of a quote that is no longer a draft cannot change' using errcode = 'P0001', hint = 'quote:frozen';
    end if;
  end if;

  if new.alternative_names is not null
     and (tg_op = 'INSERT' or new.alternative_names is distinct from old.alternative_names) then
    v_names := array[]::text[];
    foreach v_name in array new.alternative_names loop
      v_name := btrim(coalesce(v_name, ''));
      if char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]]' or v_name = any (v_names) then
        raise exception 'the alternatives need 2 or 3 different names' using errcode = 'P0001', hint = 'quote_alternative:names';
      end if;
      v_names := v_names || v_name;
    end loop;
    if cardinality(v_names) not between 2 and 3 then
      raise exception 'the alternatives need 2 or 3 different names' using errcode = 'P0001', hint = 'quote_alternative:names';
    end if;
    new.alternative_names := v_names;
    if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'quote_alternatives') then
      raise exception 'alternatives are not in this plan' using errcode = 'P0001', hint = 'feature:quote_alternatives';
    end if;
  end if;

  -- fewer names (or none) while a line names a later alternative
  if tg_op = 'UPDATE' and new.alternative_names is distinct from old.alternative_names
     and exists (select 1 from public.quote_lines l
                  where l.organization_id = new.organization_id and l.quote_id = new.id and l.alternative is not null
                    and l.alternative > coalesce(cardinality(new.alternative_names), 0)) then
    raise exception 'a line still belongs to that alternative' using errcode = 'P0001', hint = 'quote_alternative:in_use';
  end if;

  -- sending: the quote's alternatives are whole
  if tg_op = 'UPDATE' and old.status = 'draft' and new.status <> 'draft' then
    v_count := coalesce(cardinality(new.alternative_names), 0);
    if exists (select 1 from public.quote_lines l
                where l.organization_id = new.organization_id and l.quote_id = new.id and l.alternative is not null
                  and l.alternative > v_count)
       or (v_count > 0 and (select count(distinct l.alternative) from public.quote_lines l
                             where l.organization_id = new.organization_id and l.quote_id = new.id and l.kind = 'item'
                               and l.alternative between 1 and v_count) <> v_count) then
      raise exception 'every alternative needs at least one line' using errcode = 'P0001', hint = 'quote_alternative:incomplete';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.quotes_alternatives() from public, anon, authenticated, service_role;

create or replace trigger quotes_zz_alternatives
  before insert or update on public.quotes
  for each row execute function app.quotes_alternatives();

-- ----------------------------------------------------------------------------
-- A line's alternative: an optional item line of a named alternative; preselected only in alternative 1 while a draft
-- ----------------------------------------------------------------------------
create or replace function app.quote_lines_alternative() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  select * into v_quote from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
  -- outsider guard: RLS refuses (42501) a person who may not edit the quote
  if auth.uid() is not null and (not found or not app.quote_editable(v_quote.organization_id, v_quote.deal_id, v_quote.contact_id)) then
    return new;
  end if;
  if not found then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.alternative is distinct from old.alternative and v_quote.status <> 'draft' then
    raise exception 'the alternatives of a quote that is no longer a draft cannot change' using errcode = 'P0001', hint = 'quote:frozen';
  end if;
  if new.alternative is null then
    return new;
  end if;

  if (tg_op = 'INSERT' or new.alternative is distinct from old.alternative) then
    if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'quote_alternatives') then
      raise exception 'alternatives are not in this plan' using errcode = 'P0001', hint = 'feature:quote_alternatives';
    end if;
    if new.kind <> 'item' or new.alternative not between 1 and coalesce(cardinality(v_quote.alternative_names), 0) then
      raise exception 'the line cannot belong to that alternative' using errcode = 'P0001', hint = 'quote_alternative:unknown';
    end if;
  end if;
  new.is_optional := true;
  -- the rep's preselection is alternative 1 while the quote is a draft; afterwards only the acceptance writes the choice
  if v_quote.status = 'draft' then
    new.optional_selected := new.alternative = 1;
  end if;
  return new;
end;
$$;
revoke all on function app.quote_lines_alternative() from public, anon, authenticated, service_role;

create or replace trigger quote_lines_zz_alternative
  before insert or update on public.quote_lines
  for each row execute function app.quote_lines_alternative();

-- ----------------------------------------------------------------------------
-- The alternative a choice of optional lines picks: 0 = the quote has no alternatives, -1 = not exactly one whole alternative
-- ----------------------------------------------------------------------------
create or replace function app.quote_choice_alternative(p_quote public.quotes, p_choice uuid[]) returns integer
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_picked integer[];
begin
  if p_quote.alternative_names is null then
    return 0;
  end if;
  select coalesce(array_agg(distinct l.alternative), '{}') into v_picked
    from public.quote_lines l
   where l.organization_id = p_quote.organization_id and l.quote_id = p_quote.id and l.kind = 'item'
     and l.alternative is not null and l.id = any (coalesce(p_choice, '{}'));
  if cardinality(v_picked) <> 1 then
    return -1;
  end if;
  if exists (select 1 from public.quote_lines l
              where l.organization_id = p_quote.organization_id and l.quote_id = p_quote.id and l.kind = 'item'
                and l.alternative = v_picked[1] and not (l.id = any (coalesce(p_choice, '{}')))) then
    return -1;
  end if;
  return v_picked[1];
end;
$$;
revoke all on function app.quote_choice_alternative(public.quotes, uuid[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.quote_fingerprint: 021136's body plus the alternatives, only when present (every other quote keeps its hash)
-- ----------------------------------------------------------------------------
create or replace function app.quote_fingerprint(p_quote public.quotes) returns text
language sql stable security definer
set search_path = ''
as $$
  select encode(sha256(convert_to((jsonb_build_object(
    'number', p_quote.number_display,
    'title', p_quote.title,
    'customer', jsonb_build_array(p_quote.customer_name, p_quote.customer_contact_name),
    'dates', jsonb_build_array(p_quote.quote_date, p_quote.valid_until, p_quote.sent_at),
    'vat', jsonb_build_array(p_quote.prices_include_vat, p_quote.no_vat_reason, p_quote.no_vat_note, p_quote.vat_rate_bp),
    'discount', jsonb_build_array(p_quote.discount_bp, p_quote.discount_agorot),
    'totals', jsonb_build_array(p_quote.subtotal_agorot, p_quote.discount_total_agorot, p_quote.net_total_agorot,
                                p_quote.vat_agorot, p_quote.total_agorot, p_quote.currency),
    'texts', jsonb_build_array(p_quote.notes, p_quote.terms),
    'lines', coalesce((select jsonb_agg(jsonb_build_array(l.position, l.kind, l.name, l.description, l.unit_name, l.quantity,
                                                          l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt,
                                                          l.billing, l.is_optional, l.optional_selected, l.total_agorot)
                                      -- PRD-09: a bundle line's choice and parts; nothing for any other line
                                      || case when l.bundle_display is not null
                                              then jsonb_build_array(l.bundle_display, l.bundle_items) else '[]'::jsonb end
                                      -- QUO-21: a line's alternative; nothing for a line outside the alternatives (021136's hash kept)
                                      || case when l.alternative is not null
                                              then jsonb_build_array('alternative', l.alternative) else '[]'::jsonb end
                                      order by l.position, l.id)
                         from public.quote_lines l
                        where l.organization_id = p_quote.organization_id and l.quote_id = p_quote.id), '[]'::jsonb),
    'schedule', coalesce((select jsonb_agg(jsonb_build_array(s.position, s.name, s.percent_bp, s.due_date, s.milestone)
                                         order by s.position, s.id)
                            from public.quote_payment_steps s
                           where s.organization_id = p_quote.organization_id and s.quote_id = p_quote.id), '[]'::jsonb)
  )
  -- QUO-21: the alternatives' names; a quote without them hashes as before (the object is unchanged)
  || case when p_quote.alternative_names is not null
          then jsonb_build_object('alternatives', to_jsonb(p_quote.alternative_names)) else '{}'::jsonb end
  )::text, 'UTF8')), 'hex');
$$;

-- ----------------------------------------------------------------------------
-- public.quote_public: 021466's body plus each line's `alternative` and the quote's `alternatives` (names) on the full page;
-- the status page and every not-found branch are unchanged
-- ----------------------------------------------------------------------------
create or replace function public.quote_public(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.quote_links;
  v_quote public.quotes;
  v_count integer;
  v_design public.quote_designs;
  v_settings public.org_document_settings;
  v_org public.organizations;
  v_show_details boolean;
  v_show_logo boolean;
  -- TAX-02: the bank details stored on the quote when it was sent, when the design shows them
  v_show_bank boolean;
  v_lines jsonb;
  v_built_with boolean;
  v_schedule jsonb;
  -- QUO-12: the quote the link was made for, when the page shows a newer version of it
  v_opened public.quotes;
  v_next public.quotes;
  -- OPS-02 (owner (41) ב): the per-sender view limit
  v_sender text;
  v_bucket integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- QUO-08 / owner (385) ב: the token is one of the quote's live links (app.quote_link_tokens); the counters stay on the quote's row
  select l.* into v_link from app.quote_link_tokens t
    join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null;
  if not found then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = v_link.organization_id and q.id = v_link.quote_id;

  -- owner, 19 October 2026: the link of a quote that was sent never answers not found. Not found only for a token that does
  -- not exist or was revoked (its hash cleared), a draft, a customer erased or purged (customer_deleted_at), a business whose
  -- public pages are closed, or one without quotes
  if not app.quote_link_usable(v_quote) then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;

  -- 120 views per link in 10 minutes; counted first, so the limit holds under parallel load
  update app.quote_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.quote_id = v_link.quote_id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- OPS-02 (owner, 2 November 2026, answer (41) ב): 60 views per sender in 10 minutes, as order_public and statement_public,
  -- counted after the token lookup and the link's window. The sender is the server's keyed IP hash (FXS-11 scope 'quote'),
  -- handed over in the request header x-crm-sender (app.public_sender_header, 021127) and scoped to the link's quote by
  -- app.quote_link_sender; no header = not counted (the signed PDF's own read, quote_public_answer, a page older than this file).
  -- Only a bucket number is kept, never the hash.
  v_sender := app.quote_link_sender(v_link.quote_id, app.public_sender_header());
  if v_sender is not null then
    v_bucket := ((hashtextextended(v_sender, 0) % 1024) + 1024) % 1024;
    insert into app.quote_link_view_counts as vc (organization_id, quote_id, bucket, window_start, views)
    values (v_link.organization_id, v_link.quote_id, v_bucket, now(), 1)
    on conflict (quote_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_count;
    if v_count > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  -- the newest version of the chain that was ever sent (QUO-12, the QUO-11 review rule), whether or not it has a link of its
  -- own; never an older one
  v_next := app.quote_shown_version(v_quote);
  if v_next.customer_deleted_at is not null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  if v_next.id is distinct from v_quote.id then
    v_opened := v_quote;
    v_quote := v_next;
  end if;

  -- declined, cancelled, or past its date: a status page with no prices, lines or a way to sign (owner, 19 October 2026: an
  -- accepted quote is shown in full, with the day it was accepted and no way to decide)
  if not app.quote_offer_open(v_quote) and v_quote.status <> 'accepted' then
    select * into v_org from public.organizations o where o.id = v_quote.organization_id;
    select * into v_design from public.quote_designs d where d.organization_id = v_quote.organization_id;
    select * into v_settings from public.org_document_settings s where s.organization_id = v_quote.organization_id;
    return jsonb_build_object('locale', app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_link.customer_locale), 'status_page', jsonb_build_object(
      'state', case when v_quote.status in ('rejected', 'cancelled') then v_quote.status else 'expired' end,
      'number', v_quote.number_display,
      'title', v_quote.title,
      'valid_until', v_quote.valid_until,
      -- documents use the registered name when set (owner)
      'business', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
      'color', coalesce(v_design.accent_color, v_org.brand_color),
      'phone', coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), '')),
      'replaced', case when v_opened.id is not null then jsonb_build_object('number', v_opened.number_display) end,
      -- a newer version is being prepared (QUO-12 answer 7)
      'draft_version', exists (select 1 from public.quotes d
                                where d.organization_id = v_quote.organization_id and d.previous_id = v_quote.id
                                  and d.status = 'draft')));
  end if;

  -- QUO-10: the customer opened the quote shown; count the view, and the first one marks it viewed and tells its owner
  if app.quote_mark_viewed(v_quote) then
    v_quote.status := 'viewed';
  end if;

  select * into v_org from public.organizations o where o.id = v_quote.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_quote.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_quote.organization_id;
  -- QUO-05: no design row = the defaults (logo and business details shown)
  v_show_details := coalesce(v_design.show_business_details, true);
  v_show_logo := coalesce(v_design.show_logo, true);
  v_show_bank := coalesce(v_design.show_bank_details_quote, true);

  select coalesce(jsonb_agg(jsonb_build_object(
           'position', l.position,
           'kind', l.kind,
           'name', l.name,
           'description', l.description,
           'unit_name', l.unit_name,
           'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot,
           'discount_bp', l.discount_bp,
           'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt,
           'billing', l.billing,
           'is_optional', l.is_optional,
           'optional_selected', l.optional_selected,
           'total_agorot', l.total_agorot,
           -- PRD-09: an itemised bundle lists its parts as kept on the line when it was added (names and quantities, no prices)
           'components', case when l.bundle_display = 'itemised' then l.bundle_items end,
           -- PKG-06 (owner (156) א): a punch card line's service recipient, the name as sent (null on every other line)
           'recipient', l.recipient_name,
           -- QUO-21: the alternative the line belongs to (1..3; null = a line counted in every alternative)
           'alternative', l.alternative) order by l.position, l.id), '[]'::jsonb)
    into v_lines
    from public.quote_lines l
   where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id;

  -- GAP-09: the payment schedule, with each row's share of the total (the shares add up to the total)
  v_schedule := app.quote_schedule(v_quote.organization_id, v_quote.id, v_quote.total_agorot);

  begin
    v_built_with := coalesce(app.show_built_with(v_quote.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'locale', app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_link.customer_locale),
    'quote', jsonb_build_object(
      'number', v_quote.number_display,
      'title', v_quote.title,
      'status', v_quote.status,
      'quote_date', v_quote.quote_date,
      'valid_until', v_quote.valid_until,
      'sent_at', v_quote.sent_at,
      'prices_include_vat', v_quote.prices_include_vat,
      'no_vat_reason', v_quote.no_vat_reason,
      'no_vat_note', v_quote.no_vat_note,
      'discount_bp', v_quote.discount_bp,
      'discount_agorot', v_quote.discount_agorot,
      'notes', v_quote.notes,
      'terms', v_quote.terms,
      'vat_rate_bp', v_quote.vat_rate_bp,
      'subtotal_agorot', v_quote.subtotal_agorot,
      'discount_total_agorot', v_quote.discount_total_agorot,
      'net_total_agorot', v_quote.net_total_agorot,
      'vat_agorot', v_quote.vat_agorot,
      'total_agorot', v_quote.total_agorot,
      'currency', v_quote.currency),
    -- the customer as printed when the quote was sent (QUO-07); never the live record
    'customer', jsonb_build_object('name', v_quote.customer_name, 'contact', v_quote.customer_contact_name),
    'lines', v_lines,
    -- QUO-21: the names of the quote's alternatives, in order (null = a quote without alternatives)
    'alternatives', case when v_quote.alternative_names is not null then to_jsonb(v_quote.alternative_names) end,
    'schedule', v_schedule,
    -- documents use the registered name when set (owner); the rest only when the design shows the details
    'business', jsonb_build_object(
      'name', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'tax_id', case when v_show_details then v_settings.tax_id end,
      'address_line', case when v_show_details then v_settings.address_line end,
      'city', case when v_show_details then v_settings.city end,
      'postal_code', case when v_show_details then v_settings.postal_code end,
      'phone', case when v_show_details then v_settings.phone end,
      'email', case when v_show_details then v_settings.email end),
    'design', jsonb_build_object(
      'header_text', v_design.header_text,
      'footer_text', v_design.footer_text,
      'show_logo', v_show_logo,
      'show_business_details', v_show_details,
      'show_bank_details_quote', v_show_bank,
      'accent_color', v_design.accent_color),
    'brand', jsonb_build_object('logo', case when v_show_logo then v_org.logo_path end, 'color', v_org.brand_color),
    'built_with', v_built_with,
    -- TAX-02: the business's bank details for a transfer, as stored on the quote when it was sent (never the live settings);
    -- only when the design shows them and the quote has them
    'bank', case when v_show_bank and v_quote.bank_details is not null then jsonb_build_object(
                   'bank_name', v_quote.bank_details ->> 'bank_name',
                   'bank_branch', v_quote.bank_details ->> 'bank_branch',
                   'bank_account', v_quote.bank_details ->> 'bank_account',
                   'bank_account_name', v_quote.bank_details ->> 'bank_account_name') end,
    -- QUO-12: the number the customer's link was made for, when this is a newer version of it (else null)
    'replaced', case when v_opened.id is not null then jsonb_build_object('number', v_opened.number_display) end,
    -- owner, 19 October 2026: the day an accepted quote was accepted, in the business's zone (null otherwise)
    'accepted_on', case when v_quote.status = 'accepted' then
                     (select (d.decided_at at time zone app.intake_zone(v_org.timezone))::date
                        from public.quote_decisions d
                       where d.organization_id = v_quote.organization_id and d.quote_id = v_quote.id and d.decision = 'accepted') end,
    -- QUO-12 (owner, 19 October 2026): a newer version is being prepared (a draft after the quote shown); no id or content
    'draft_version', exists (select 1 from public.quotes d
                              where d.organization_id = v_quote.organization_id and d.previous_id = v_quote.id
                                and d.status = 'draft'),
    -- GAP-10: the quote this one adds to (its number), and the accepted addenda of this one; numbers, titles and totals only
    'addendum', (select jsonb_build_object('number', o.number_display) from public.quotes o
                  where v_quote.addendum_of is not null and o.organization_id = v_quote.organization_id and o.id = v_quote.addendum_of),
    -- QUO-06 (owner's answer 1): the customer may download the stored PDF of the version shown
    'pdf', exists (select 1 from public.files f
                    where f.organization_id = v_quote.organization_id and f.quote_id = v_quote.id
                      and f.unconfirmed_since is null and f.sha256 is not null),
    -- LNK-06 (owner (417) א): the provider's page of the newest pending link someone in the business made for this quote
    'pay_url', app.payment_link_pay_url(v_quote.organization_id, v_quote.id, null, null),
    'addenda', coalesce((select jsonb_agg(jsonb_build_object('number', a.number_display, 'title', a.title, 'total_agorot', a.total_agorot)
                                          order by a.sent_at, a.number)
                           from public.quotes a
                          where a.organization_id = v_quote.organization_id and a.addendum_of = v_quote.id and a.status = 'accepted'),
                        '[]'::jsonb));
end;
$function$;


-- ----------------------------------------------------------------------------
-- public.quote_public_answer: 021364's body plus the one-alternative rule and the decision's `alternative`
-- ----------------------------------------------------------------------------
create or replace function public.quote_public_answer(p_token text, p_decision text, p_fingerprint text, p_signer_name text DEFAULT NULL::text, p_id_number text DEFAULT NULL::text, p_signature_kind text DEFAULT NULL::text, p_signature_image text DEFAULT NULL::text, p_wording_version text DEFAULT NULL::text, p_agreed boolean DEFAULT false, p_decline_reason text DEFAULT NULL::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_optional_keys integer[] DEFAULT NULL::integer[], p_accepted_total_agorot bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.quote_links;
  v_quote public.quotes;
  v_views integer;
  v_tries integer;
  v_shown public.quotes;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_reason text := nullif(btrim(coalesce(p_decline_reason, '')), '');
  v_deal_note text;
  v_deposit_note text;
  -- QUO-08: the ticked optional lines, and the totals of that choice
  v_choice uuid[];
  v_matched integer;
  v_totals jsonb;
  -- QUO-21: the alternative the customer picked (0 = the quote has none)
  v_alternative integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- QUO-08 / owner (385) ב: the token is one of the quote's live links (app.quote_link_tokens); the counters stay on the quote's row
  select l.* into v_link from app.quote_link_tokens t
    join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null;
  if not found then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = v_link.organization_id and q.id = v_link.quote_id;
  -- owner, 19 October 2026: the link of a sent quote never answers not found (app.quote_link_usable)
  if not found or not app.quote_link_usable(v_quote) then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;

  -- counted first, in the link's view window and in a window of its own (10 tries in 10 minutes)
  update app.quote_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end,
         decide_window_started_at = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_window_started_at else now() end,
         decide_count = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_count + 1 else 1 end
   where l.quote_id = v_link.quote_id
  returning l.window_count, l.decide_count into v_views, v_tries;
  if v_views > 120 or v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- the version the page shows: the newest that was ever sent (QUO-12, QUO-11 review), locked against a second decision in
  -- parallel; the superseded quote is never decided on
  v_shown := app.quote_shown_version(v_quote);
  select * into v_quote from public.quotes q where q.organization_id = v_shown.organization_id and q.id = v_shown.id for update;
  if v_quote.customer_deleted_at is not null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- re-read after the lock: a newer version sent while this call waited (its send held this quote FOR SHARE) means the page
  -- the customer answered is no longer the one shown
  if (app.quote_shown_version(v_quote)).id is distinct from v_quote.id then
    return jsonb_build_object('status', 'changed');
  end if;
  if v_quote.status in ('accepted', 'rejected') then
    return jsonb_build_object('status', 'already_decided', 'decision', v_quote.status);
  end if;
  -- owner, 19 October 2026: deciding only on an open newest version (a cancelled or expired one shows its status page)
  if not app.quote_offer_open(v_quote) then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from app.quote_fingerprint(v_quote) then
    return jsonb_build_object('status', 'changed');
  end if;

  if p_decision = 'accepted' then
    if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
       or coalesce(p_wording_version, '') !~ '^[a-z0-9-]{1,40}$'
       or p_signature_kind not in ('drawn', 'typed')
       or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                           or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
       or (v_id is not null and not app.valid_israeli_id(v_id)) then
      return jsonb_build_object('status', 'invalid');
    end if;

    -- QUO-08 (owner, 1 November 2026): the optional lines the customer ticked, by their place in the page's list (quote_public
    -- lists the lines by position, id and answers no ids). Every key names an optional item line of this version, once;
    -- anything else is refused. No keys sent (an older page): the rep's preselection, as before.
    if p_optional_keys is null then
      if p_accepted_total_agorot is not null then
        return jsonb_build_object('status', 'invalid');
      end if;
      select coalesce(array_agg(l.id order by l.position, l.id), '{}') into v_choice
        from public.quote_lines l
       where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
         and l.kind = 'item' and l.is_optional and l.optional_selected;
    else
      if p_accepted_total_agorot is null or cardinality(p_optional_keys) > 200 or array_position(p_optional_keys, null) is not null
         or cardinality(p_optional_keys) <> (select count(distinct k) from unnest(p_optional_keys) k) then
        return jsonb_build_object('status', 'invalid');
      end if;
      select coalesce(array_agg(o.id order by o.place), '{}'), count(*) into v_choice, v_matched
        from (select l.id, l.kind, l.is_optional, row_number() over (order by l.position, l.id) as place
                from public.quote_lines l
               where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id) o
       where o.place = any (p_optional_keys) and o.kind = 'item' and o.is_optional;
      if v_matched <> cardinality(p_optional_keys) then
        return jsonb_build_object('status', 'invalid');
      end if;
    end if;
    -- QUO-21: a quote with alternatives is accepted with exactly one whole alternative (and any optional lines outside them)
    v_alternative := app.quote_choice_alternative(v_quote, v_choice);
    if v_alternative < 0 then
      return jsonb_build_object('status', 'invalid');
    end if;
    begin
      v_totals := app.quote_counted_totals(v_quote, v_quote.vat_rate_bp, v_choice);
    exception when sqlstate '22023' then
      -- a fixed document discount larger than the chosen lines
      return jsonb_build_object('status', 'invalid');
    end;
    -- the total the page showed for that choice; another one means the page and the choice disagree
    if p_accepted_total_agorot is not null and p_accepted_total_agorot is distinct from (v_totals ->> 'total_agorot')::bigint then
      return jsonb_build_object('status', 'changed');
    end if;

    insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, signer_id_number, signature_kind,
                                        signature_image, wording_version, content_sha256, ip, user_agent,
                                        optional_line_ids, choice_sha256, sent_net_total_agorot, sent_total_agorot,
                                        accepted_subtotal_agorot, accepted_discount_total_agorot, accepted_net_total_agorot,
                                        accepted_vat_agorot, accepted_total_agorot, alternative)
    values (v_quote.organization_id, v_quote.id, 'accepted', v_name, v_id, p_signature_kind,
            case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500),
            v_choice, app.quote_choice_fingerprint(p_fingerprint, v_choice), v_quote.net_total_agorot, v_quote.total_agorot,
            (v_totals ->> 'subtotal_agorot')::bigint, (v_totals ->> 'document_discount_agorot')::bigint,
            (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
            nullif(v_alternative, 0));

    -- the choice becomes the accepted quote's: its lines say which optional ones count, and app.quotes_check works its totals
    -- out again from them (only while this setting names it), so every reader of an accepted quote reads what was accepted
    perform set_config('app.quote_accept_choice', v_quote.id::text, true);
    update public.quote_lines l
       set optional_selected = (l.id = any (v_choice))
     where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
       and l.kind = 'item' and l.is_optional and l.optional_selected is distinct from (l.id = any (v_choice));
  elsif p_decision = 'rejected' then
    if (v_reason is not null and char_length(v_reason) > 1000) or (v_name is not null and char_length(v_name) not between 2 and 120) then
      return jsonb_build_object('status', 'invalid');
    end if;
    insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, content_sha256, ip, user_agent, decline_reason)
    values (v_quote.organization_id, v_quote.id, 'rejected', v_name, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500), v_reason);
  else
    return jsonb_build_object('status', 'invalid');
  end if;

  update public.quotes q set status = p_decision
   where q.organization_id = v_quote.organization_id and q.id = v_quote.id;
  perform set_config('app.quote_accept_choice', '', true);
  -- QUO-08: the accepted figures, for the deal step below
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id;

  -- QUO-13: the deal of an accepted quote, by the business's setting. Never fails the decision: a failure is logged and
  -- said in the notice, and the quote page keeps offering the move while the deal is open.
  if p_decision = 'accepted' then
    begin
      v_deal_note := app.quote_accept_deal(v_quote);
    exception when others then
      raise warning 'QUO-13: the deal step of quote % failed: % (%)', v_quote.id, sqlerrm, sqlstate;
      v_deal_note := 'לא הצלחנו לטפל בעסקה של ההצעה. אפשר להעביר אותה לזכייה מדף ההצעה.';
    end;
  end if;

  -- QUO-19 (owner (484) ב, (488) ב): the first schedule step's payment link, when the business switched it on; never fails the
  -- decision (app.quote_deposit_note catches everything); a line for the notice when it should have been made and was not
  if p_decision = 'accepted' then
    v_deposit_note := app.quote_deposit_note(v_quote);
  end if;

  -- the quote's owner hears of it (kind `quote`, coordinator 18 October 2026): number and title, no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_quote.organization_id, r.user_id, 'quote',
         left(case when p_decision = 'accepted' then 'הצעת מחיר אושרה: ' else 'הצעת מחיר נדחתה: ' end || v_quote.title, 200),
         nullif(concat_ws(' · ', case when v_quote.number_display is not null then 'הצעה ' || v_quote.number_display end, v_deal_note, v_deposit_note), ''),
         'quote', v_quote.id
    from app.quote_notice_recipients(v_quote) r(user_id);
  return jsonb_build_object('status', p_decision);
end;
$function$;

-- (660) א: 021461's setting again (create or replace takes the function's settings from its definition)
alter function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint)
  set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- public.quote_in_person_accept: 021364's body plus the same rule and the decision's `alternative`
-- ----------------------------------------------------------------------------
create or replace function public.quote_in_person_accept(
  p_org uuid, p_quote uuid, p_fingerprint text,
  p_signer_name text default null, p_id_number text default null,
  p_signature_kind text default null, p_signature_image text default null,
  p_wording_version text default null, p_agreed boolean default false, p_user_agent text default null,
  p_optional_keys integer[] default null, p_accepted_total_agorot bigint default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes := app.quote_in_person_quote(p_org, p_quote);
  v_rep uuid := auth.uid();
  v_tries integer;
  v_state text;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_deal_note text;
  v_deposit_note text;
  v_choice uuid[];
  v_matched integer;
  v_totals jsonb;
  v_claims text;
  v_claim_sub text;
  -- QUO-21: the alternative picked (0 = the quote has none)
  v_alternative integer;
begin
  -- the decide window of the quote's live link (10 tries in 10 minutes, shared with the customer's page); review (low): no
  -- live link, no counter, so nothing is accepted without one
  update app.quote_links l
     set decide_window_started_at = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_window_started_at else now() end,
         decide_count = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_count + 1 else 1 end
   where l.quote_id = v_quote.id and l.organization_id = v_quote.organization_id and l.token_hash is not null
  returning l.decide_count into v_tries;
  if v_tries is null then
    return jsonb_build_object('status', 'closed');
  end if;
  if v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- locked against a second decision in parallel; then the same states as the customer's page
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id for update;
  v_state := app.quote_in_person_state(v_quote);
  if v_state = 'decided' then
    return jsonb_build_object('status', 'already_decided', 'decision', v_quote.status);
  end if;
  if v_state = 'superseded' then
    return jsonb_build_object('status', 'changed');
  end if;
  if v_state <> 'open' then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from app.quote_fingerprint(v_quote) then
    return jsonb_build_object('status', 'changed');
  end if;

  if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
     or coalesce(p_wording_version, '') !~ '^[a-z0-9-]{1,40}$'
     or p_signature_kind is null or p_signature_kind not in ('drawn', 'typed')
     or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                         or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
     or (v_id is not null and not app.valid_israeli_id(v_id)) then
    return jsonb_build_object('status', 'invalid');
  end if;

  -- QUO-08: the optional lines ticked, by their place in the page's list (as public.quote_public_answer)
  if p_optional_keys is null then
    if p_accepted_total_agorot is not null then
      return jsonb_build_object('status', 'invalid');
    end if;
    select coalesce(array_agg(l.id order by l.position, l.id), '{}') into v_choice
      from public.quote_lines l
     where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
       and l.kind = 'item' and l.is_optional and l.optional_selected;
  else
    if p_accepted_total_agorot is null or cardinality(p_optional_keys) > 200 or array_position(p_optional_keys, null) is not null
       or cardinality(p_optional_keys) <> (select count(distinct k) from unnest(p_optional_keys) k) then
      return jsonb_build_object('status', 'invalid');
    end if;
    select coalesce(array_agg(o.id order by o.place), '{}'), count(*) into v_choice, v_matched
      from (select l.id, l.kind, l.is_optional, row_number() over (order by l.position, l.id) as place
              from public.quote_lines l
             where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id) o
     where o.place = any (p_optional_keys) and o.kind = 'item' and o.is_optional;
    if v_matched <> cardinality(p_optional_keys) then
      return jsonb_build_object('status', 'invalid');
    end if;
  end if;
  -- QUO-21: exactly one whole alternative, as on the customer's page
  v_alternative := app.quote_choice_alternative(v_quote, v_choice);
  if v_alternative < 0 then
    return jsonb_build_object('status', 'invalid');
  end if;
  begin
    v_totals := app.quote_counted_totals(v_quote, v_quote.vat_rate_bp, v_choice);
  exception when sqlstate '22023' then
    return jsonb_build_object('status', 'invalid');
  end;
  if p_accepted_total_agorot is not null and p_accepted_total_agorot is distinct from (v_totals ->> 'total_agorot')::bigint then
    return jsonb_build_object('status', 'changed');
  end if;

  -- the writes below are the server's, as the customer's acceptance (the quote triggers judge a write with no person)
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  if v_claims is not null then
    perform set_config('request.jwt.claims', '', true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', '', true);
  end if;

  -- the rep's identity and device (the user agent and, since (287) ב, the device's IP address from the server request)
  insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, signer_id_number, signature_kind,
                                      signature_image, wording_version, content_sha256, ip, user_agent,
                                      optional_line_ids, choice_sha256, sent_net_total_agorot, sent_total_agorot,
                                      accepted_subtotal_agorot, accepted_discount_total_agorot, accepted_net_total_agorot,
                                      accepted_vat_agorot, accepted_total_agorot, in_person, in_person_by, alternative)
  values (v_quote.organization_id, v_quote.id, 'accepted', v_name, v_id, p_signature_kind,
          case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, p_fingerprint,
          app.in_person_device_ip(), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500),
          v_choice, app.quote_choice_fingerprint(p_fingerprint, v_choice), v_quote.net_total_agorot, v_quote.total_agorot,
          (v_totals ->> 'subtotal_agorot')::bigint, (v_totals ->> 'document_discount_agorot')::bigint,
          (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
          true, v_rep, nullif(v_alternative, 0));

  perform set_config('app.quote_accept_choice', v_quote.id::text, true);
  update public.quote_lines l
     set optional_selected = (l.id = any (v_choice))
   where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
     and l.kind = 'item' and l.is_optional and l.optional_selected is distinct from (l.id = any (v_choice));
  update public.quotes q set status = 'accepted'
   where q.organization_id = v_quote.organization_id and q.id = v_quote.id;
  perform set_config('app.quote_accept_choice', '', true);
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id;

  -- QUO-13: the deal of an accepted quote, by the business's setting; never fails the decision
  begin
    v_deal_note := app.quote_accept_deal(v_quote);
  exception when others then
    raise warning 'QUO-13: the deal step of quote % failed: % (%)', v_quote.id, sqlerrm, sqlstate;
    v_deal_note := 'לא הצלחנו לטפל בעסקה של ההצעה. אפשר להעביר אותה לזכייה מדף ההצעה.';
  end;

  -- QUO-19 (owner (485) ב, (488) ב): the deposit link as on the customer's page, still without the rep's claims (the link is the
  -- server's, no maker); never fails the decision
  v_deposit_note := app.quote_deposit_note(v_quote);

  if v_claims is not null then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', v_claim_sub, true);
  end if;

  -- the quote's owner hears of it, never the rep who was there: number and title, no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_quote.organization_id, r.user_id, 'quote',
         left('הצעת מחיר אושרה במקום: ' || v_quote.title, 200),
         nullif(concat_ws(' · ', case when v_quote.number_display is not null then 'הצעה ' || v_quote.number_display end, v_deal_note, v_deposit_note), ''),
         'quote', v_quote.id
    -- (289) ב: when the rep would be the only one, the active owners and admins instead (never the rep)
    from app.in_person_notice_targets(v_quote.organization_id, v_rep,
                                      array(select n.user_id from app.quote_notice_recipients(v_quote) n(user_id))) r(user_id);

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_quote.organization_id, v_rep, 'in_person_signature', 'quotes', v_quote.id,
          jsonb_build_object('status', 'accepted', 'in_person', true));
  return jsonb_build_object('status', 'accepted');
end;
$$;

-- ----------------------------------------------------------------------------
-- public.quote_new_version: 020550's body plus the alternatives (while the plan holds the key)
-- ----------------------------------------------------------------------------
create or replace function public.quote_new_version(p_org uuid, p_quote uuid) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_new uuid;
  v_today date;
  v_valid date;
  -- QUO-21: the alternatives are copied while the plan holds the key (else the version's lines are plain optional lines)
  v_alts boolean;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote for update;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;
  if v_quote.status = 'draft' then
    raise exception 'a draft is edited, not versioned' using errcode = 'P0001', hint = 'quote_version:draft';
  end if;
  -- QUO-12 (owner, 19 October 2026): also from a declined or expired quote; never from an accepted or cancelled one
  if v_quote.status not in ('sent', 'viewed', 'rejected', 'expired') then
    raise exception 'a decided or closed quote is locked' using errcode = 'P0001', hint = 'quote_version:closed';
  end if;
  if exists (select 1 from public.quotes q where q.organization_id = p_org and q.previous_id = p_quote) then
    raise exception 'the quote already has a newer version' using errcode = 'P0001', hint = 'quote_version:exists';
  end if;

  v_alts := v_quote.alternative_names is not null and app.org_has_feature(p_org, 'quote_alternatives');
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;
  v_valid := case
    when v_quote.valid_until is null then null
    when v_quote.valid_until >= v_today then v_quote.valid_until
    else v_today + (v_quote.valid_until - v_quote.quote_date) end;

  -- GAP-10: a version of an addendum stays an addendum of the same original
  insert into public.quotes (organization_id, title, deal_id, contact_id, company_id, valid_until, prices_include_vat,
                             no_vat_reason, no_vat_note, discount_bp, discount_agorot, notes, terms, currency, previous_id,
                             addendum_of, alternative_names)
  values (p_org, v_quote.title, v_quote.deal_id, v_quote.contact_id, v_quote.company_id, v_valid, v_quote.prices_include_vat,
          v_quote.no_vat_reason, v_quote.no_vat_note, v_quote.discount_bp, v_quote.discount_agorot, v_quote.notes,
          v_quote.terms, v_quote.currency, p_quote, v_quote.addendum_of,
          case when v_alts then v_quote.alternative_names end)
  returning id into v_new;
  -- a new quote takes the business's VAT mode; the version keeps the original's, before any line is added
  update public.quotes q set prices_include_vat = v_quote.prices_include_vat
   where q.organization_id = p_org and q.id = v_new and q.prices_include_vat is distinct from v_quote.prices_include_vat;

  -- QUO-12: the lines are copied as they are, a product that left the catalog included (app.quote_lines_check)
  perform set_config('app.quote_version_copy', v_new::text, true);
  insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                  unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                  optional_selected, price_source, price_list_id, price_list_name, currency, alternative)
  select l.organization_id, v_new, l.position, l.kind, l.product_id, l.name, l.description, l.quantity,
         l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt, l.billing, l.is_optional,
         l.optional_selected, l.price_source, l.price_list_id, l.price_list_name, l.currency,
         case when v_alts then l.alternative end
    from public.quote_lines l
   where l.organization_id = p_org and l.quote_id = p_quote
   order by l.position, l.id;
  perform set_config('app.quote_version_copy', '', true);

  insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, due_date, milestone)
  select s.organization_id, v_new, s.position, s.name, s.percent_bp, s.due_date, s.milestone
    from public.quote_payment_steps s
   where s.organization_id = p_org and s.quote_id = p_quote
   order by s.position, s.id;

  return v_new;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.quote_duplicate: 021183's body plus the alternatives (while the plan holds the key)
-- ----------------------------------------------------------------------------
create or replace function public.quote_duplicate(p_org uuid, p_quote uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_new uuid;
  v_today date;
  v_valid date;
  v_line public.quote_lines;
  v_skipped jsonb := '[]'::jsonb;
  v_skipped_lines jsonb := '[]'::jsonb;
  v_discounts boolean;
  v_dropped boolean := false;
  -- QUO-21: the alternatives are copied while the plan holds the key
  v_alts boolean;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;

  select (now() at time zone app.intake_zone(o.timezone))::date into v_today
    from public.organizations o where o.id = p_org;
  -- the original's validity span, from today
  v_valid := case when v_quote.valid_until is null then null else v_today + (v_quote.valid_until - v_quote.quote_date) end;

  v_discounts := app.org_has_feature(p_org, 'discounts');
  v_alts := v_quote.alternative_names is not null and app.org_has_feature(p_org, 'quote_alternatives');
  v_dropped := not v_discounts and (v_quote.discount_bp is not null or v_quote.discount_agorot is not null);

  insert into public.quotes (organization_id, title, deal_id, contact_id, company_id, valid_until, prices_include_vat,
                             no_vat_reason, no_vat_note, discount_bp, discount_agorot, notes, terms, currency, alternative_names)
  values (p_org, left('עותק של ' || v_quote.title, 200), v_quote.deal_id, v_quote.contact_id, v_quote.company_id, v_valid,
          v_quote.prices_include_vat, v_quote.no_vat_reason, v_quote.no_vat_note,
          case when v_discounts then v_quote.discount_bp end, case when v_discounts then v_quote.discount_agorot end,
          v_quote.notes, v_quote.terms, v_quote.currency, case when v_alts then v_quote.alternative_names end)
  returning id into v_new;
  -- a new quote takes the business's VAT mode; the copy keeps the original's, before any line is added
  update public.quotes q set prices_include_vat = v_quote.prices_include_vat
   where q.organization_id = p_org and q.id = v_new and q.prices_include_vat is distinct from v_quote.prices_include_vat;

  for v_line in
    select * from public.quote_lines l where l.organization_id = p_org and l.quote_id = p_quote order by l.position, l.id
  loop
    begin
      insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                      unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                      optional_selected, price_source, price_list_id, currency, bundle_display,
                                      recipient_contact_id, alternative)
      values (p_org, v_new, v_line.position, v_line.kind, v_line.product_id, v_line.name, v_line.description, v_line.quantity,
              v_line.unit_price_agorot, v_line.discount_bp, v_line.discount_agorot, v_line.vat_exempt, v_line.billing,
              v_line.is_optional, v_line.optional_selected, v_line.price_source, v_line.price_list_id, v_line.currency,
              -- PRD-09: a bundle keeps its display choice; its parts are taken from the catalog again (a new quote)
              v_line.bundle_display,
              -- PKG-06: the service recipient, while the person reads it and it is still linked to the payer
              case when v_line.recipient_contact_id is not null
                        and app.punch_recipient_ok(p_org, v_quote.contact_id, v_quote.company_id, v_line.recipient_contact_id, true)
                   then v_line.recipient_contact_id end,
              case when v_alts then v_line.alternative end);
    exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
      -- the rules refuse this line today (quote_lines_check: P0001; a constraint or a foreign key: class 23; RLS: 42501):
      -- leave it out and name it. Anything else is not a refusal and fails the whole copy.
      v_skipped := v_skipped || to_jsonb(v_line.name);
      -- QUO-15 (owner, 19 October 2026): the screen offers to add an item line as a free line, read again by its id
      v_skipped_lines := v_skipped_lines || jsonb_build_array(jsonb_build_object('id', v_line.id, 'name', v_line.name, 'kind', v_line.kind));
    end;
  end loop;

  insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, due_date, milestone)
  select s.organization_id, v_new, s.position, s.name, s.percent_bp, s.due_date, s.milestone
    from public.quote_payment_steps s
   where s.organization_id = p_org and s.quote_id = p_quote
   order by s.position, s.id;

  return jsonb_build_object('quote', v_new, 'skipped', v_skipped, 'skipped_lines', v_skipped_lines, 'discount_dropped', v_dropped);
end;
$$;
