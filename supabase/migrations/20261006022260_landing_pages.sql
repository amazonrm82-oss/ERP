-- =============================================================================
-- 022260 Landing pages from templates (CMP-06)
-- =============================================================================
-- "דפי נחיתה עם תבניות ודומיין מותאם" (SPEC-ADDITIONS, wave 6). Owner's answer (1139) ב, 1 January 2027: the landing pages
-- are built under our own domain (mexuzsystem.com/f/lp/<token>), WITHOUT a custom domain per business (no Vercel domain work).
-- A NEW plan key `landing_pages` and quota `max_landing_pages`, off / 0 in every plan through app.plan_key_defaults() until
-- the owner assigns them (owner (1133) א, (902) ב). The plan rows only gain the two keys with those same values (false / 0),
-- as every key since wave 2 (test 89: every plan holds every key of app.plan_key_defaults); no value a plan holds is changed.
--
-- Built under BIZ-01's conditions exactly (hard rule 5's approved secret-link pattern; the owner approved building CMP-06,
-- (1139) ב): one security definer function per need, granted to service_role only, which checks the token and answers only
-- public fields; no table is reached directly; the form goes through intake_submit; rate limits after the lookup; no
-- cookies and no visitor id; published like the business page, so left out of OPS-02's shared not-found limit.
--
-- * public.landing_pages: several per business (up to the quota). Owners and admins of a writable business create, edit,
--   switch on or off and delete them; members do not see them. A page has an internal name, a template from a closed list
--   (classic | benefits | offer | event, mirrored by LANDING_TEMPLATES in src/features/landing-pages/templates.ts; the
--   template only arranges the page, its wording is a DRAFT the person edits), a headline, an optional sub-headline, up to
--   6 text blocks ({title?, body}; app.landing_page_blocks_ok = landingBlocksProblem()), the form's button label and
--   thank-you line, and whether the business phone, a WhatsApp button and the lead form show. Logo, colour and the
--   display name come from the business's own branding (FLD-04); no images of their own. Who gets the form's leads is
--   the site widget's choice (assign_mode owner | round_robin, owner_id, team_id). The secret `token` is made by the server
--   (no client grant on it). Audited.
--   app.landing_pages_check (definer; the outsider guard first, so a person outside the business gets RLS's plain
--   refusal): a new page needs the key (hint feature:landing_pages) and room in max_landing_pages (advisory lock per
--   business; hint limit:max_landing_pages); switching a page on needs the key; the lead owner is an active member who is
--   not a viewer (hint landing_page:owner), and is cleared when that member is suspended or becomes a viewer
--   (app.memberships_landing_page_owner_off, as BIZ-01's 021242). Switching off, editing and deleting never need the key.
--   Every text (headline, sub-headline, block titles and bodies, button label, thank-you line) holds no control, format,
--   direction or zero-width character (app.landing_page_text_ok over WEB-05's app.signup_invisible_class).
-- * Its form: a row of public.forms of the new kind 'landing' (forms.landing_page_id, cascades with the page), made and
--   kept in step by the page's triggers (owner, team, assignment, name), source "דף נחיתה" (kind landing_page, made once per
--   business). A landing form is made and changed only by those triggers (hint form:landing; app.guard_form = 021609's
--   body plus the 'landing' branch; app.forms_landing_lock). Kind 'landing' is not a web form: it does not count against
--   max_forms, is not served by intake_form() or the form routes, and intake_submit skips the field rules of 'form'.
-- * public.landing_page_public(token, ip_hash) and public.landing_page_submit(token, payload, ip_hash, user_agent,
--   is_spam): security definer, service_role only. One not-found rule app.landing_page_open: the page is on, the plan holds
--   `landing_pages` and the business's public pages are open (app.org_public_pages_open). The page answers only public
--   fields: the display name (organizations.name), logo, colour, built-with, the template and the page's own texts, and,
--   as switched on, the business phone and its WhatsApp digits; whether the form shows (and the business takes leads);
--   never an id, a person, a count or anything of a customer.
--   Limit, counted after the token lookup: 60 views per sender in 10 minutes (the server's keyed IP hash, scope `lpage`,
--   scoped again per page by app.landing_page_sender; 1,024 reused buckets per page in app.landing_page_view_counts, no
--   hash kept); no page-wide cap (like the business page). The submit passes only name, phone, email, message and the
--   campaign keys to intake_submit (its limits: 10 per sender in 10 minutes and 500 an hour per form) and answers its status.
-- * public.link_preview_public (021641's body): the closed kind list gains 'landing' (a listed preview bot gets the display
--   name and logo only, by app.landing_page_open); nothing else changes.
-- * app.plan_key_defaults: _deal_currency.sql's body (the latest) plus "landing_pages": false and "max_landing_pages": 0.
-- * Owner answers (1155) א - (1159) א (1 January 2027):
--   (1155) CAP-12's flood CAPTCHA: public.public_form_captcha_needed (021386's body) gains kind 'landing' (the page by
--   token, its own form, the sender scoped by app.landing_page_sender as intake_submit sees it); nothing else changes.
--   (1156) one image per page: landing_pages.image_path, an object in the PUBLIC bucket org-logos in the business's own
--   folder, '<org id>/<uuid>' (the logo's shape, so the bucket's existing storage policies, size cap and types hold; no new
--   bucket and no storage policy change; like the logo it is not counted in storage_gb). Written by owners/admins through a
--   column grant, checked like organizations.logo_path: app.landing_pages_image_check (invoker; the writer must see the
--   object; hint landing_page:image). A replaced or cleared image, and a deleted page's image, go to app.orphan_files
--   (bucket org-logos) like a replaced logo (app.landing_pages_image_orphans, definer; app.org_logo_path_shared skips a
--   path a record file holds); app.orphan_claimable (021184's body) never claims a path a business's logo or any landing
--   page still uses. landing_page_public answers `image` only when it lies in the page's own business folder.
--   (1157) public.landing_page_link_create(org, page) (definer; owners/admins of a writable business): a new token, the
--   old one answers not found at once; audited landing_page_link without the token. The row's audit trigger is split
--   (landing_pages_audit insert or delete; landing_pages_audit_update only while the token is unchanged), as 021243.
--   (1159) the platform's emergency switch, as QR's 021088: app.landing_page_blocks (no grants),
--   public.platform_set_landing_page_block(org, blocked, reason) (owner/support, aal2; logged landing_pages.block|unblock;
--   switching on tells the business's active owners once with a fixed line, never the reason),
--   public.platform_landing_page_block(org) (every platform role, the admin card) and public.landing_pages_blocked(org) (a
--   member's boolean). While on, app.landing_page_open answers false, so every page, submit and preview is "not found".
-- The two forms checks are added NOT VALID here and validated in _landing_pages_validate.sql (RVW-136).
--
-- Every statement is safe to run twice. No drop statement, no delete, no escaped code point.

-- ----------------------------------------------------------------------------
-- The plan key (owner (1133) א: off everywhere until assigned)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": { "max_landing_pages": 0 }, "features": { "landing_pages": false } },
  "basic": { "limits": { "max_landing_pages": 0 }, "features": { "landing_pages": false } },
  "pro": { "limits": { "max_landing_pages": 0 }, "features": { "landing_pages": false } },
  "business": { "limits": { "max_landing_pages": 0 }, "features": { "landing_pages": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = (d.v -> 'limits') || p.limits,
       features = (d.v -> 'features') || p.features
  from delta d
 where p.key = d.key
   and (not (coalesce(p.features, '{}'::jsonb) ? 'landing_pages') or not (coalesce(p.limits, '{}'::jsonb) ? 'max_landing_pages'));

-- every other plan (the hidden free plan, a plan added in the panel) holds them too, off; a value already held is kept
update public.plans p
   set features = jsonb_build_object('landing_pages', false) || coalesce(p.features, '{}'::jsonb),
       limits = jsonb_build_object('max_landing_pages', 0) || coalesce(p.limits, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'landing_pages') or not (coalesce(p.limits, '{}'::jsonb) ? 'max_landing_pages');

-- app.plan_key_defaults: _deal_currency.sql's body (the latest) plus "landing_pages": false, "max_landing_pages": 0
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
    "deal_currency": false,
    "landing_pages": false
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
    "max_api_requests_per_day": 0,
    "max_landing_pages": 0
  }
}
$json$::jsonb
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- A page text holds no control, format, direction or zero-width character (review L3): the WEB-05 class
-- app.signup_invisible_class (control characters, soft hyphen, Arabic letter mark, zero-width and direction marks, word
-- joiners, variation selectors, BOM, tag characters); a line break only where p_lines (block bodies). Definer so the
-- table's checks, which run with the writer's rights, reach the class (which has no grants). Pure; mirrored by
-- landingTextOk() in src/features/landing-pages/model.ts.
-- ----------------------------------------------------------------------------
create or replace function app.landing_page_text_ok(p_text text, p_lines boolean) returns boolean
language sql immutable security definer
set search_path = ''
as $$
  select p_text is null
      or (case when p_lines then replace(p_text, chr(10), '') else p_text end) !~ app.signup_invisible_class()
$$;
revoke all on function app.landing_page_text_ok(text, boolean) from public, anon;
grant execute on function app.landing_page_text_ok(text, boolean) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The text blocks: 0..6 objects {title?, body}. Pure; mirrored by landingBlocksProblem() (src/features/landing-pages/model.ts)
-- ----------------------------------------------------------------------------
create or replace function app.landing_page_blocks_ok(p_blocks jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_blocks is not null
     and jsonb_typeof(p_blocks) = 'array'
     and jsonb_array_length(p_blocks) <= 6
     and not exists (
       select 1 from jsonb_array_elements(p_blocks) b
        where jsonb_typeof(b) <> 'object'
           or exists (select 1 from jsonb_object_keys(b) k where k not in ('title', 'body'))
           or jsonb_typeof(b -> 'body') is distinct from 'string'
           or char_length(b ->> 'body') not between 1 and 1000
           or (b ->> 'body') <> btrim(b ->> 'body', ' ' || chr(10))
           or replace(b ->> 'body', chr(10), '') ~ '[[:cntrl:]]'
           or not app.landing_page_text_ok(b ->> 'body', true)
           or (b ? 'title' and (jsonb_typeof(b -> 'title') <> 'string'
                                or char_length(b ->> 'title') not between 1 and 80
                                or (b ->> 'title') <> btrim(b ->> 'title')
                                or (b ->> 'title') ~ '[[:cntrl:]]'
                                or not app.landing_page_text_ok(b ->> 'title', false)))
     )
$$;
-- the table's check runs with the writer's rights: a pure function, executable by the roles that write the table
revoke all on function app.landing_page_blocks_ok(jsonb) from public, anon;
grant execute on function app.landing_page_blocks_ok(jsonb) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The landing pages
-- ----------------------------------------------------------------------------
create table if not exists public.landing_pages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  token           text not null unique default replace(gen_random_uuid()::text, '-', ''),
  name            text not null check (char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  template        text not null default 'classic' check (template in ('classic', 'benefits', 'offer', 'event')),
  is_active       boolean not null default false,
  headline        text not null check (char_length(headline) between 1 and 120 and headline = btrim(headline) and headline !~ '[[:cntrl:]]'
                  and app.landing_page_text_ok(headline, false)),
  subheadline     text check (char_length(subheadline) between 1 and 300 and subheadline = btrim(subheadline) and subheadline !~ '[[:cntrl:]]'
                  and app.landing_page_text_ok(subheadline, false)),
  blocks          jsonb not null default '[]'::jsonb check (app.landing_page_blocks_ok(blocks)),
  button_label    text not null default 'שלחו פרטים'
                  check (char_length(button_label) between 1 and 40 and button_label = btrim(button_label) and button_label !~ '[[:cntrl:]]'
                  and app.landing_page_text_ok(button_label, false)),
  thanks_text     text check (char_length(thanks_text) between 1 and 300 and thanks_text = btrim(thanks_text) and thanks_text !~ '[[:cntrl:]]'
                  and app.landing_page_text_ok(thanks_text, false)),
  show_phone      boolean not null default true,
  show_whatsapp   boolean not null default true,
  show_form       boolean not null default true,
  -- (1156) ב: '<org id>/<uuid>' in the public bucket org-logos (the logo's shape); checked by app.landing_pages_image_check
  image_path      text check (image_path is null or app.org_logo_org(image_path) = organization_id),
  assign_mode     text not null default 'round_robin' check (assign_mode in ('owner', 'round_robin')),
  owner_id        uuid,
  team_id         uuid,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint landing_pages_owner_fk foreign key (organization_id, owner_id)
    references public.memberships (organization_id, user_id) on delete set null (owner_id),
  constraint landing_pages_team_fk foreign key (organization_id, team_id)
    references public.teams (organization_id, id) on delete set null (team_id)
);
create index if not exists landing_pages_org_idx on public.landing_pages (organization_id, created_at);
create index if not exists landing_pages_owner_idx on public.landing_pages (organization_id, owner_id);
create index if not exists landing_pages_team_idx on public.landing_pages (organization_id, team_id);

comment on table public.landing_pages is
  'CMP-06 (owner (1139) ב): landing pages from fixed templates under our own domain (/f/lp/<token>), with a lead form through intake_submit; owners/admins only.';

alter table public.landing_pages enable row level security;
revoke all on public.landing_pages from anon, authenticated;
grant select, delete on public.landing_pages to authenticated;
grant insert (organization_id, name, template, is_active, headline, subheadline, blocks, button_label, thanks_text,
              show_phone, show_whatsapp, show_form, assign_mode, owner_id, team_id) on public.landing_pages to authenticated;
grant update (name, template, is_active, headline, subheadline, blocks, button_label, thanks_text,
              show_phone, show_whatsapp, show_form, assign_mode, owner_id, team_id, image_path) on public.landing_pages to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'landing_pages' and policyname = 'landing_pages_select') then
    create policy landing_pages_select on public.landing_pages for select to authenticated
      using (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'landing_pages' and policyname = 'landing_pages_insert') then
    create policy landing_pages_insert on public.landing_pages for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'landing_pages' and policyname = 'landing_pages_update') then
    create policy landing_pages_update on public.landing_pages for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'landing_pages' and policyname = 'landing_pages_delete') then
    create policy landing_pages_delete on public.landing_pages for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger landing_pages_touch before update on public.landing_pages
  for each row execute function app.touch_row();
-- (1157) א: the row's audit never carries a new token (only landing_page_link_create changes it; no client grant on it)
create or replace trigger landing_pages_audit after insert or delete on public.landing_pages
  for each row execute function app.audit_row();
create or replace trigger landing_pages_audit_update after update on public.landing_pages
  for each row when (old.token is not distinct from new.token) execute function app.audit_row();

-- (1156) ב: the image must be an uploaded object of this business in org-logos. Security invoker: the writer must be able
-- to see the object it points at (as app.organizations_branding_check).
create or replace function app.landing_pages_image_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.image_path is not null
     and (tg_op = 'INSERT' or new.image_path is distinct from old.image_path)
     and (app.org_logo_org(new.image_path) is distinct from new.organization_id
          or not exists (select 1 from storage.objects o where o.bucket_id = 'org-logos' and o.name = new.image_path)) then
    raise exception 'the image must be an uploaded image of this business' using errcode = 'P0001', hint = 'landing_page:image';
  end if;
  return new;
end;
$$;
revoke all on function app.landing_pages_image_check() from public, anon;
grant execute on function app.landing_pages_image_check() to authenticated, service_role;

create or replace trigger landing_pages_image_check before insert or update of image_path on public.landing_pages
  for each row execute function app.landing_pages_image_check();

-- (1156) ב: a replaced or cleared image, and a deleted page's image, go to the nightly cleanup like a replaced logo
-- (019920's organizations_logo_orphans); app.orphan_claimable never claims a path still in use.
create or replace function app.landing_pages_image_orphans() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.image_path is not null and app.org_logo_org(old.image_path) = old.organization_id
     and (tg_op = 'DELETE' or new.image_path is distinct from old.image_path)
     and not app.org_logo_path_shared(old.image_path) then
    insert into app.orphan_files (storage_path, bucket) values (old.image_path, 'org-logos') on conflict do nothing;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function app.landing_pages_image_orphans() from public, anon, authenticated;

create or replace trigger landing_pages_image_orphans after update of image_path or delete on public.landing_pages
  for each row execute function app.landing_pages_image_orphans();

-- The plan (key and quota) and the lead owner. The outsider guard first, so a person outside the business gets RLS's plain
-- refusal and learns nothing about its plan or its people.
create or replace function app.landing_pages_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if not app.org_has_feature(new.organization_id, 'landing_pages') then
      raise exception 'landing pages are not in the plan' using errcode = 'P0001', hint = 'feature:landing_pages';
    end if;
    v_limit := app.org_limit(new.organization_id, 'max_landing_pages');
    if v_limit is not null then
      perform pg_advisory_xact_lock(hashtextextended('landing_pages:' || new.organization_id::text, 0));
      if (select count(*) from public.landing_pages l where l.organization_id = new.organization_id) >= v_limit then
        raise exception 'landing page limit reached' using errcode = 'P0001', hint = 'limit:max_landing_pages';
      end if;
    end if;
  elsif new.is_active and not old.is_active and not app.org_has_feature(new.organization_id, 'landing_pages') then
    raise exception 'landing pages are not in the plan' using errcode = 'P0001', hint = 'feature:landing_pages';
  end if;
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id)
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.owner_id
                        and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the page''s leads go to an active member' using errcode = 'P0001', hint = 'landing_page:owner';
  end if;
  return new;
end;
$$;
revoke all on function app.landing_pages_check() from public, anon, authenticated;

create or replace trigger landing_pages_check before insert or update on public.landing_pages
  for each row execute function app.landing_pages_check();

-- A chosen lead owner who is no longer an active, non-viewer member (review L2, as BIZ-01's 021242): the page's owner_id is
-- cleared, so its leads go back to the business's distribution (assign_mode owner without a person = no owner, the SPD-01
-- notices); the form follows through app.landing_pages_sync_form. The foreign key clears it when the membership is removed.
create or replace function app.memberships_landing_page_owner_off() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' or new.role = 'viewer' then
    update public.landing_pages l
       set owner_id = null
     where l.organization_id = new.organization_id and l.owner_id = new.user_id;
  end if;
  return null;
end;
$$;
revoke all on function app.memberships_landing_page_owner_off() from public, anon, authenticated, service_role;

create or replace trigger memberships_landing_page_owner_off after update of status, role on public.memberships
  for each row execute function app.memberships_landing_page_owner_off();

-- ----------------------------------------------------------------------------
-- The page's form: a forms row of kind 'landing'
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_kind_check'
                  and pg_get_constraintdef(oid) like '%''landing''%') then
    alter table public.forms drop constraint if exists forms_kind_check;
    alter table public.forms add constraint forms_kind_check
      check (kind in ('form', 'webhook', 'card', 'widget', 'meta', 'page', 'whatsapp', 'email', 'google_ads', 'tiktok', 'landing')) not valid;
  end if;
end;
$$;

alter table public.forms add column if not exists landing_page_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_landing_page_fk') then
    alter table public.forms add constraint forms_landing_page_fk foreign key (organization_id, landing_page_id)
      references public.landing_pages (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_landing_shape') then
    alter table public.forms add constraint forms_landing_shape check ((kind = 'landing') = (landing_page_id is not null)) not valid;
  end if;
end;
$$;
create unique index if not exists forms_landing_page_idx on public.forms (organization_id, landing_page_id)
  where landing_page_id is not null;

-- app.guard_form: 021609's body (the latest) plus the 'landing' branch (a landing form is made only with its page)
create or replace function app.guard_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
  v_count bigint;
begin
  if new.kind = 'card' then
    if coalesce(current_setting('app.card_form', true), '') <> 'on' then
      raise exception 'a card form is made with its card' using errcode = 'P0001', hint = 'form:card';
    end if;
    return new;
  end if;
  if new.kind = 'widget' then
    if coalesce(current_setting('app.widget_form', true), '') <> 'on' then
      raise exception 'a widget form is made with its widget' using errcode = 'P0001', hint = 'form:widget';
    end if;
    return new;
  end if;
  -- CAP-11 (021180): a Meta Lead Ads form is made and changed with its meta_lead_forms row
  if new.kind = 'meta' then
    if coalesce(current_setting('app.meta_form', true), '') <> 'on' then
      raise exception 'a Meta form is made with its page settings' using errcode = 'P0001', hint = 'form:meta';
    end if;
    return new;
  end if;
  -- CAP-13: a Google Ads or TikTok form is made and changed with its connection
  if new.kind in ('google_ads', 'tiktok') then
    if coalesce(current_setting('app.ad_lead_form', true), '') <> 'on' then
      raise exception 'an ad platform form is made with its connection' using errcode = 'P0001', hint = 'form:ad_leads';
    end if;
    return new;
  end if;
  -- BIZ-01 (021237): the business page's contact form is made with the page
  if new.kind = 'page' then
    if coalesce(current_setting('app.page_form', true), '') <> 'on' then
      raise exception 'a business page form is made with its page' using errcode = 'P0001', hint = 'form:page';
    end if;
    return new;
  end if;
  -- CMP-06 (022260): a landing page's form is made and changed with its landing page
  if new.kind = 'landing' then
    if coalesce(current_setting('app.landing_form', true), '') <> 'on' then
      raise exception 'a landing page form is made with its landing page' using errcode = 'P0001', hint = 'form:landing';
    end if;
    return new;
  end if;
  -- WA-03 (021490): the WhatsApp intake form is made by the server when a new number writes
  if new.kind = 'whatsapp' then
    if coalesce(current_setting('app.whatsapp_form', true), '') <> 'on' then
      raise exception 'a WhatsApp form is made by the system' using errcode = 'P0001', hint = 'form:whatsapp';
    end if;
    return new;
  end if;
  -- CAP-14 (021515): the email intake form is made by the server (app.email_intake_form)
  if new.kind = 'email' then
    if coalesce(current_setting('app.email_form', true), '') <> 'on' then
      raise exception 'an email intake form is made by the system' using errcode = 'P0001', hint = 'form:email';
    end if;
    return new;
  end if;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.kind = 'webhook' then
    if not app.org_has_feature(new.organization_id, 'webhook_intake') then
      raise exception 'webhooks are not included in this plan' using errcode = 'P0001', hint = 'feature:webhook_intake';
    end if;
    return new;
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_forms');
  if v_limit is not null then
    select count(*) into v_count from public.forms f
      where f.organization_id = new.organization_id and f.kind = 'form' and f.id <> new.id;
    if v_count + 1 > v_limit then
      raise exception 'plan limit reached (max_forms = %)', v_limit using errcode = 'P0001', hint = 'limit:max_forms';
    end if;
  end if;
  return new;
end;
$$;

-- whether a landing page still exists (for the lock below, which runs with the caller's rights)
create or replace function app.landing_page_exists(p_org uuid, p_page uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.landing_pages l where l.organization_id = p_org and l.id = p_page)
$$;
revoke all on function app.landing_page_exists(uuid, uuid) from public, anon;
grant execute on function app.landing_page_exists(uuid, uuid) to authenticated, service_role;

-- A person never changes a landing form, and deletes it only with its page (the cascade, once the page is gone).
-- Security invoker on purpose: current_user tells a person's write from the page's own triggers.
create or replace function app.forms_landing_lock() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and old.kind = 'landing' then
    if tg_op = 'UPDATE' or app.landing_page_exists(old.organization_id, old.landing_page_id) then
      raise exception 'a landing page form changes with its page' using errcode = 'P0001', hint = 'form:landing';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function app.forms_landing_lock() from public, anon, authenticated;

create or replace trigger forms_landing_lock before update or delete on public.forms
  for each row execute function app.forms_landing_lock();

-- The page's form, made with it and kept in step: source "דף נחיתה" (made once per business), the page's assignment,
-- owner, team and name
create or replace function app.landing_pages_sync_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_source uuid;
begin
  if tg_op = 'UPDATE' and new.name is not distinct from old.name and new.owner_id is not distinct from old.owner_id
     and new.team_id is not distinct from old.team_id and new.assign_mode is not distinct from old.assign_mode then
    return null;
  end if;
  perform set_config('app.landing_form', 'on', true);
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('landing_page_source:' || new.organization_id::text, 0));
    select s.id into v_source from public.lead_sources s
     where s.organization_id = new.organization_id
       and (s.kind = 'landing_page' or btrim(s.name) = 'דף נחיתה')
     order by s.is_active desc, (s.kind = 'landing_page') desc, s.created_at
     limit 1;
    if v_source is null then
      insert into public.lead_sources (organization_id, name, kind)
      values (new.organization_id, 'דף נחיתה', 'landing_page')
      returning id into v_source;
    end if;
    insert into public.forms (organization_id, kind, name, title, owner_id, team_id, assign_mode, source_id, is_active, landing_page_id)
    values (new.organization_id, 'landing', left('דף נחיתה: ' || new.name, 120), 'השאירו פרטים',
            new.owner_id, new.team_id, new.assign_mode, v_source, true, new.id);
  else
    update public.forms f
       set name = left('דף נחיתה: ' || new.name, 120), owner_id = new.owner_id, team_id = new.team_id,
           assign_mode = new.assign_mode
     where f.organization_id = new.organization_id and f.landing_page_id = new.id;
  end if;
  perform set_config('app.landing_form', '', true);
  return null;
end;
$$;
revoke all on function app.landing_pages_sync_form() from public, anon, authenticated;

create or replace trigger landing_pages_sync_form after insert or update of name, owner_id, team_id, assign_mode on public.landing_pages
  for each row execute function app.landing_pages_sync_form();

-- ----------------------------------------------------------------------------
-- The public page
-- ----------------------------------------------------------------------------
-- Views per sender: no row per view. A fixed set of counters per page (1,024 buckets picked by the scoped sender), each
-- counting its 10-minute window and reused by the next one (an update, never a delete). No hash is stored.
create table if not exists app.landing_page_view_counts (
  page_id      uuid not null references public.landing_pages (id) on delete cascade,
  bucket       integer not null check (bucket between 0 and 1023),
  window_start timestamptz not null,
  views        integer not null,
  primary key (page_id, bucket)
);
alter table app.landing_page_view_counts enable row level security;
revoke all on app.landing_page_view_counts from public, anon, authenticated, service_role;

create or replace function app.landing_page_sender_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 60 $$;
revoke all on function app.landing_page_sender_limit() from public, anon, authenticated, service_role;

-- The sender, scoped to one page: SHA-256 of the page id and the server's keyed IP hash, so the same visitor is a
-- different sender on every page and nothing matches across pages or businesses.
create or replace function app.landing_page_sender(p_page uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_page is null then null
              else encode(sha256(convert_to('lpage:' || p_page::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.landing_page_sender(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (1159) א: the platform's emergency switch (as QR's 021088)
-- ----------------------------------------------------------------------------
create table if not exists app.landing_page_blocks (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  blocked         boolean not null,
  reason          text not null check (char_length(reason) between 1 and 500),
  changed_by      uuid,
  changed_at      timestamptz not null default now()
);
alter table app.landing_page_blocks enable row level security;
revoke all on app.landing_page_blocks from public, anon, authenticated, service_role;

-- true while the platform has switched off the business's landing pages (internal helper, no grants)
create or replace function app.landing_pages_off(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select b.blocked from app.landing_page_blocks b where b.organization_id = p_org), false)
$$;
revoke all on function app.landing_pages_off(uuid) from public, anon, authenticated, service_role;

-- The one not-found rule: the page is on, the plan holds the key, the business's public pages are open and the platform
-- has not switched its landing pages off
create or replace function app.landing_page_open(p_page public.landing_pages) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_page.id is not null and p_page.is_active
     and app.org_public_pages_open(p_page.organization_id)
     and app.org_has_feature(p_page.organization_id, 'landing_pages')
     and not app.landing_pages_off(p_page.organization_id)
$$;
revoke all on function app.landing_page_open(public.landing_pages) from public, anon, authenticated;

create or replace function public.landing_page_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page public.landing_pages;
  v_bucket integer;
  v_views integer;
  v_phone_e164 text;
  v_result jsonb;
begin
  select * into v_page from public.landing_pages l where l.token = coalesce(p_token, '');
  if not coalesce(app.landing_page_open(v_page), false) then
    raise exception 'landing page not found' using errcode = 'P0002';
  end if;

  -- after the lookup: 60 views per sender in 10 minutes (no page-wide cap)
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.landing_page_sender(v_page.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.landing_page_view_counts as vc (page_id, bucket, window_start, views)
    values (v_page.id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > app.landing_page_sender_limit() then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  -- only public fields: no ids, no people, no counts
  select app.normalize_phone(o.phone) into v_phone_e164 from public.organizations o where o.id = v_page.organization_id;
  select jsonb_build_object(
           'business', o.name,
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'template', v_page.template,
           'headline', v_page.headline,
           'subheadline', v_page.subheadline,
           'blocks', v_page.blocks,
           'button_label', v_page.button_label,
           'thanks', v_page.thanks_text,
           'phone', case when v_page.show_phone then nullif(btrim(o.phone), '') end,
           'whatsapp', case when v_page.show_whatsapp and v_phone_e164 ~ '^\+[1-9][0-9]{7,14}$' then substr(v_phone_e164, 2) end,
           -- the lead form: a business that takes leads (a read-only or suspended one does)
           'form', v_page.show_form and app.org_takes_leads(o.id),
           -- (1156) ב: the page's own image, only in its own business's folder of org-logos
           'image', case when app.org_logo_org(v_page.image_path) = v_page.organization_id then v_page.image_path end)
    into v_result
    from public.organizations o
   where o.id = v_page.organization_id;
  return jsonb_strip_nulls(v_result);
end;
$$;
revoke all on function public.landing_page_public(text, text) from public, anon, authenticated;
grant execute on function public.landing_page_public(text, text) to service_role;

-- The lead form: the existing intake_submit with the page's form (its limits, repeat inquiries, the business's
-- distribution and absence rules), fed only the fields the page asks; the answer carries the status only.
create or replace function public.landing_page_submit(
  p_token      text,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page public.landing_pages;
  v_form_token text;
  v_result jsonb;
begin
  select * into v_page from public.landing_pages l where l.token = coalesce(p_token, '');
  if not coalesce(app.landing_page_open(v_page), false) or not v_page.show_form then
    raise exception 'landing page not found' using errcode = 'P0002';
  end if;
  select f.token into v_form_token from public.forms f
   where f.organization_id = v_page.organization_id and f.landing_page_id = v_page.id and f.kind = 'landing';
  if v_form_token is null then
    raise exception 'landing page not found' using errcode = 'P0002';
  end if;
  v_result := public.intake_submit(
    v_form_token, 'landing',
    jsonb_strip_nulls(jsonb_build_object(
      'full_name', p_payload -> 'full_name', 'phone', p_payload -> 'phone', 'email', p_payload -> 'email',
      'message', p_payload -> 'message', 'attribution', p_payload -> 'attribution')),
    app.landing_page_sender(v_page.id, p_ip_hash), p_user_agent, coalesce(p_is_spam, false));
  return jsonb_build_object('status', case when v_result ->> 'status' in ('accepted', 'duplicate') then 'accepted' else 'spam' end);
end;
$$;
revoke all on function public.landing_page_submit(text, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.landing_page_submit(text, jsonb, text, text, boolean) to service_role;
-- 660 א: a customer's answer on a public page carries its own 60 s statement timeout (service_role's 8 s is too short for
-- intake_submit's work under load), as business_page_submit
alter function public.landing_page_submit(text, jsonb, text, text, boolean) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- Link previews (021641's body; the closed kind list gains 'landing', judged by app.landing_page_open)
-- ----------------------------------------------------------------------------
create or replace function public.link_preview_public(p_kind text, p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_reads integer;
  v_bucket integer;
  v_views integer;
  v_org uuid;
  v_logo_shown boolean := true;
  v_rep uuid;
  v_quote_link app.quote_links;
  v_quote public.quotes;
  v_shown public.quotes;
  v_order_link app.order_links;
  v_order public.orders;
  v_page public.booking_pages;
  v_manage app.booking_manage_links;
  v_meeting public.meetings;
  v_card public.business_cards;
  v_form public.forms;
  v_business_page public.business_pages;
  -- CMP-06 (022260): a landing page
  v_landing public.landing_pages;
  v_result jsonb;
  -- HEB-07 (backlog 17, 021641): the customer's kept language of a quote, order or meeting link
  v_locale text := 'he';
begin
  if p_kind is null or p_kind not in ('form', 'quote', 'order', 'booking', 'booking_manage', 'card', 'page', 'landing') then
    raise exception 'unknown preview kind' using errcode = '22023';
  end if;

  -- the limits, counted first: in total a minute (a late commit never moves the minute back), then per sender
  insert into app.link_preview_reads as r (id, minute, reads)
  values (1, v_minute, 1)
  on conflict (id) do update
     set minute = greatest(r.minute, excluded.minute),
         reads = case when r.minute >= excluded.minute then r.reads + 1 else 1 end
  returning r.reads into v_reads;
  if v_reads > app.link_preview_reads_per_minute() then
    return jsonb_build_object('refused', 'rate');
  end if;
  if p_ip_hash is not null then
    -- the sender across all links and kinds
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.link_preview_ip_counts as ic (bucket, window_start, views)
    values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when ic.window_start > now() - interval '10 minutes' then ic.window_start else now() end,
          views = case when ic.window_start > now() - interval '10 minutes' then ic.views + 1 else 1 end
    returning ic.views into v_views;
    if v_views > app.link_preview_ip_limit() then
      return jsonb_build_object('refused', 'rate');
    end if;
    -- the sender on this link
    v_bucket := ((hashtextextended(app.link_preview_sender(p_kind, p_token, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.link_preview_sender_counts as vc (bucket, window_start, views)
    values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > app.link_preview_sender_limit() then
      return jsonb_build_object('refused', 'rate');
    end if;
  end if;

  if p_kind = 'quote' then
    if coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{64}$' then
      -- owner (385) ב: one of the quote's live links
      select l.* into v_quote_link from app.quote_link_tokens t
        join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
       where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
         and l.token_hash is not null;
      if v_quote_link.quote_id is not null then
        select * into v_quote from public.quotes q
         where q.organization_id = v_quote_link.organization_id and q.id = v_quote_link.quote_id;
        if app.quote_link_usable(v_quote) then
          v_shown := app.quote_shown_version(v_quote);
          if v_shown.customer_deleted_at is null then
            v_org := v_quote.organization_id;
            select coalesce(d.show_logo, true) into v_logo_shown from public.quote_designs d where d.organization_id = v_org;
            v_logo_shown := coalesce(v_logo_shown, true);
            -- 021641: the language quote_public answers (the live person, else the link's kept language)
            v_locale := app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_quote_link.customer_locale);
          end if;
        end if;
      end if;
    end if;

  elsif p_kind = 'order' then
    if coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{64}$' then
      select * into v_order_link from app.order_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
      if v_order_link.order_id is not null then
        select * into v_order from public.orders o
         where o.organization_id = v_order_link.organization_id and o.id = v_order_link.order_id;
        if app.order_link_usable(v_order) then
          v_org := v_order.organization_id;
          select coalesce(d.show_logo, true) into v_logo_shown from public.quote_designs d where d.organization_id = v_org;
          v_logo_shown := coalesce(v_logo_shown, true);
          -- 021641: the language order_public answers
          v_locale := app.customer_locale_kept(v_order.organization_id, v_order.contact_id, null, v_order.deal_id, v_order_link.customer_locale);
        end if;
      end if;
    end if;

  elsif p_kind = 'booking' then
    select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
    if (app.booking_page_state(v_page) = 'open'
        and not exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()))
       -- CAL-15 (owner (631) ב): a team page with no rep shows its business, as its page does
       or (app.booking_team_page_no_reps(v_page) and app.org_writable(v_page.organization_id)) then
      v_org := v_page.organization_id;
    end if;

  elsif p_kind = 'booking_manage' then
    v_manage := app.booking_manage_link(p_token);
    select * into v_meeting from public.meetings m where m.organization_id = v_manage.organization_id and m.id = v_manage.meeting_id;
    if v_meeting.id is not null and app.org_public_pages_open(v_meeting.organization_id) and app.org_writable(v_meeting.organization_id) then
      v_org := v_meeting.organization_id;
      -- 021641: the language booking_manage_public answers
      v_locale := app.customer_locale_kept(v_meeting.organization_id, v_meeting.contact_id, v_meeting.lead_id, v_meeting.deal_id, v_manage.customer_locale);
    end if;

  elsif p_kind = 'card' then
    select * into v_card from public.business_cards c where c.token = coalesce(p_token, '');
    if app.business_card_open(v_card) then
      v_org := v_card.organization_id;
      v_rep := v_card.user_id;
    end if;

  -- BIZ-01 (021237): the business page, by its own rule
  elsif p_kind = 'page' then
    select * into v_business_page from public.business_pages b where b.token = coalesce(p_token, '');
    if coalesce(app.business_page_open(v_business_page), false) then
      v_org := v_business_page.organization_id;
    end if;

  -- CMP-06 (022260): a landing page, by its own rule
  elsif p_kind = 'landing' then
    select * into v_landing from public.landing_pages l where l.token = coalesce(p_token, '');
    if coalesce(app.landing_page_open(v_landing), false) then
      v_org := v_landing.organization_id;
    end if;

  else -- form
    select * into v_form from public.forms f where f.token = coalesce(p_token, '') and f.kind = 'form';
    if v_form.id is not null and v_form.is_active and app.org_public_pages_open(v_form.organization_id) then
      v_org := v_form.organization_id;
    end if;
  end if;

  if v_org is null then
    return jsonb_build_object('not_found', true);
  end if;

  -- the business's display name and logo only; for a card also the name the card always shows (the rep's, else the business's)
  select jsonb_build_object('kind', p_kind, 'business', o.name, 'logo', case when v_logo_shown then o.logo_path end)
         || case when p_kind = 'card'
                 then jsonb_build_object('rep', coalesce((select nullif(btrim(p.full_name), '') from public.profiles p where p.id = v_rep), o.name))
                 else '{}'::jsonb end
         -- 021641: 'locale' only for an English customer, so every other answer is exactly as before
         || case when v_locale = 'en' then jsonb_build_object('locale', 'en') else '{}'::jsonb end
    into v_result
    from public.organizations o
   where o.id = v_org;
  return coalesce(v_result, jsonb_build_object('not_found', true));
end;
$function$;
revoke all on function public.link_preview_public(text, text, text) from public, anon, authenticated;
grant execute on function public.link_preview_public(text, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- (1156) ב: the cleanup never claims an image still in use (021184's body plus the landing pages line)
-- ----------------------------------------------------------------------------
create or replace function app.orphan_claimable(p_bucket text, p_path text) returns boolean
language sql stable
set search_path = ''
as $$
  select p_bucket = 'record-files'
      or (p_bucket = 'avatars' and not exists (select 1 from public.profiles p where p.avatar_url = p_path))
      or (p_bucket = 'org-logos' and app.org_logo_org(p_path) is not null
          and not exists (select 1 from public.organizations o where o.logo_path = p_path)
          and not exists (select 1 from public.landing_pages l where l.image_path = p_path))
      or (p_bucket = 'job-files'
          and not exists (select 1 from public.background_requests r where r.source_path = p_path or r.file_path = p_path))
$$;
revoke all on function app.orphan_claimable(text, text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- (1155) א: CAP-12's flood CAPTCHA on the landing page's form (021386's body plus the 'landing' branch)
-- ----------------------------------------------------------------------------
create or replace function public.public_form_captcha_needed(p_kind text, p_token text, p_ip_hash text default null)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_form   uuid;
  v_sender text;
  v_owner  uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then
    return false;
  end if;
  if p_kind = 'form' then
    select f.id into v_form from public.forms f where f.token = p_token and f.kind = 'form';
    v_sender := p_ip_hash;
  elsif p_kind = 'widget' then
    select w.id into v_owner from public.site_widgets w where w.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.site_widget_id = v_owner and f.kind = 'widget';
    v_sender := app.site_widget_sender(v_owner, p_ip_hash);
  elsif p_kind = 'card' then
    select c.id into v_owner from public.business_cards c where c.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.business_card_id = v_owner and f.kind = 'card';
    v_sender := app.business_card_sender(v_owner, p_ip_hash);
  elsif p_kind = 'page' then
    select b.id into v_owner from public.business_pages b where b.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.business_page_id = v_owner and f.kind = 'page';
    v_sender := app.business_page_sender(v_owner, p_ip_hash);
  elsif p_kind = 'landing' then
    select l.id into v_owner from public.landing_pages l where l.token = p_token;
    select f.id into v_form from public.forms f
     where v_owner is not null and f.landing_page_id = v_owner and f.kind = 'landing';
    v_sender := app.landing_page_sender(v_owner, p_ip_hash);
  else
    return false;
  end if;
  if v_form is null then
    return false;
  end if;
  if v_sender is not null and (
    select count(*) from (
      select 1 from public.form_submissions s
       where s.form_id = v_form and s.ip_hash = v_sender and s.created_at > now() - interval '10 minutes'
       limit app.public_form_captcha_sender_at()
    ) x
  ) >= app.public_form_captcha_sender_at() then
    return true;
  end if;
  return (
    select count(*) from (
      select 1 from public.form_submissions s
       where s.form_id = v_form and s.created_at > now() - interval '10 minutes'
       limit app.public_form_captcha_form_at()
    ) x
  ) >= app.public_form_captcha_form_at();
end;
$$;
revoke all on function public.public_form_captcha_needed(text, text, text) from public, anon, authenticated;
grant execute on function public.public_form_captcha_needed(text, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- (1157) א: a new link for a landing page (as BIZ-01's business_page_link_create, 021243)
-- ----------------------------------------------------------------------------
create or replace function public.landing_page_link_create(p_org uuid, p_page uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page uuid;
  v_token text;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '');
  update public.landing_pages l set token = v_token
   where l.organization_id = p_org and l.id = p_page
  returning l.id into v_page;
  if v_page is null then
    raise exception 'landing page not found' using errcode = 'P0002';
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'landing_page_link', 'landing_pages', v_page, jsonb_build_object('link', 'created'));
  return v_token;
end;
$$;
revoke all on function public.landing_page_link_create(uuid, uuid) from public, anon;
grant execute on function public.landing_page_link_create(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- (1159) א: the switch's platform functions and the member's boolean
-- ----------------------------------------------------------------------------
create or replace function public.platform_set_landing_page_block(p_org uuid, p_blocked boolean, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_current boolean;
  v_changed boolean := false;
begin
  perform app.require_platform(array['support']);
  if p_blocked is null or char_length(v_reason) not between 1 and 500 then
    raise exception 'a state and a reason (1..500) are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'organization not found' using errcode = 'P0002';
  end if;
  -- one change at a time per business: the row is taken first; a business never switched has no row (= pages on)
  select b.blocked into v_current from app.landing_page_blocks b where b.organization_id = p_org for update;
  if v_current is null and p_blocked then
    insert into app.landing_page_blocks (organization_id, blocked, reason, changed_by)
    values (p_org, true, v_reason, auth.uid())
    on conflict (organization_id) do nothing;
    if found then
      v_changed := true;
    else
      -- a parallel first switch won the insert: judge against its row
      select b.blocked into v_current from app.landing_page_blocks b where b.organization_id = p_org for update;
    end if;
  end if;
  if not v_changed then
    if coalesce(v_current, false) = p_blocked then
      return jsonb_build_object('blocked', p_blocked, 'changed', false);
    end if;
    update app.landing_page_blocks
       set blocked = p_blocked, reason = v_reason, changed_by = auth.uid(), changed_at = now()
     where organization_id = p_org;
  end if;
  perform app.log_platform(case when p_blocked then 'landing_pages.block' else 'landing_pages.unblock' end, p_org,
    jsonb_build_object('reason', v_reason));
  -- switching on tells the business's active owners once, with a fixed line (never the reason)
  if p_blocked then
    insert into public.notifications (organization_id, user_id, type, title, body)
    select p_org, m.user_id, 'system', 'דפי הנחיתה של העסק הושבתו',
           'צוות מקסוז השבית זמנית את דפי הנחיתה של העסק. לפרטים פנו לתמיכה.'
      from public.memberships m
     where m.organization_id = p_org and m.role = 'owner' and m.status = 'active';
  end if;
  return jsonb_build_object('blocked', p_blocked, 'changed', true);
end;
$$;
revoke all on function public.platform_set_landing_page_block(uuid, boolean, text) from public, anon;
grant execute on function public.platform_set_landing_page_block(uuid, boolean, text) to authenticated;

create or replace function public.platform_landing_page_block(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.landing_page_blocks;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select * into v_row from app.landing_page_blocks b where b.organization_id = p_org;
  if v_row.organization_id is null then
    return jsonb_build_object('blocked', false);
  end if;
  return jsonb_build_object('blocked', v_row.blocked, 'reason', v_row.reason, 'changed_at', v_row.changed_at);
end;
$$;
revoke all on function public.platform_landing_page_block(uuid) from public, anon;
grant execute on function public.platform_landing_page_block(uuid) to authenticated;

-- a member of the business learns one boolean; anyone else gets null
create or replace function public.landing_pages_blocked(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case when app.is_member(p_org) then app.landing_pages_off(p_org) end
$$;
revoke all on function public.landing_pages_blocked(uuid) from public, anon;
grant execute on function public.landing_pages_blocked(uuid) to authenticated;

notify pgrst, 'reload schema';
