-- =============================================================================
-- CHN-04: partner referrals ("מעקב הפניות: קישור אישי לשותף, רשימת הארגונים שהגיעו דרכו והסטטוס שלהם, והטבה לארגון שהופנה.
-- תשלום העמלה החוזרת נשאר ב-BIL-15"; SPEC-ADDITIONS, wave 5), at PLATFORM level: a partner is a person who refers other
-- businesses to Mexuz. The recurring commission stays in BIL-15 (not built).
-- =============================================================================
-- * app.partners (platform table; RLS on, no grants): a partner's code (16 lowercase hex, made by the server, unique, never
--   changed), a label staff choose (1..80 characters, one line: how staff tell partners apart), optionally the Mexuz account
--   the partner signs in with (auth.users, set null on delete; a referral never counts the partner's own account), the benefit
--   for a referred business (`trial_extra_days`, 0..60, default 0: extra days on the 14-day trial; lead's choice, owner
--   question) and a switch. Never removed (a partner is switched off), so the list of businesses that came through it stays.
-- * The link is `/go/signup?ref=<code>` (LND-14's sign-up redirect, which passes the code on in its closed shape). The sign-up
--   form (and Google sign-up, through the callback, for a brand-new account only) writes it into the person's OWN Auth metadata
--   as `signup_partner`, like WEB-02's plan and source: no cookie, no visitor id. Nothing is trusted: public.create_organization
--   (021312's body plus the partner lines) honours it only for the person's FIRST own business, only for an ACTIVE partner's
--   code, never for the partner's own account; the trial then ends 14 + trial_extra_days days later (never for a zero-price
--   plan, which starts active, 021312). The referral is kept on app.org_signup_origins.partner_id (set null if the partner row
--   were ever removed) with the days actually given (`trial_extra_days`; 0 for a zero-price plan).
-- * Platform staff only (app.require_platform, aal2 through app.platform_role): public.platform_partners (every platform role:
--   each partner with counts of its referred businesses by state), public.platform_partner_orgs(partner) (every platform role:
--   each referred business's id, name, status, subscription status, plan, trial end and when it was made; names and states
--   staff already read through platform_list_orgs; logged `partner.read`), public.platform_partner_add(label, days, user email)
--   and public.platform_partner_update(partner, label, days, active) (the platform owner only; logged `partner.add` /
--   `partner.update` with ids and values, never an email). A partner's own view is not built (owner question).
-- * The partner on a business is the visitor's OWN claim (self-reported sign-up metadata, like WEB-02's source): never
--   proof for paying a commission; BIL-15 must add its own checks. A person is referred at most once (021909).
-- * Only ids, codes and counts are stored about a referral; no new public page, no new service-key use.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create table if not exists app.partners (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[0-9a-f]{16}$'),
  label            text not null check (char_length(label) between 1 and 80 and label !~ '[[:cntrl:]]' and label = btrim(label)),
  user_id          uuid references auth.users (id) on delete set null,
  trial_extra_days integer not null default 0 check (trial_extra_days between 0 and 60),
  active           boolean not null default true,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
alter table app.partners enable row level security;
revoke all on app.partners from public, anon, authenticated, service_role;
-- FXD-06: every foreign key has a covering index (test 130)
create index if not exists partners_user_idx on app.partners (user_id) where user_id is not null;

alter table app.org_signup_origins add column if not exists partner_id uuid references app.partners (id) on delete set null;
-- the extra trial days the referred business got (0 for a zero-price plan); null = no partner
alter table app.org_signup_origins add column if not exists trial_extra_days integer
  check (trial_extra_days is null or trial_extra_days between 0 and 60);
create index if not exists org_signup_origins_partner_idx on app.org_signup_origins (partner_id) where partner_id is not null;

-- ----------------------------------------------------------------------------
-- The business is made: 021312's body plus the partner lines
-- ----------------------------------------------------------------------------
create or replace function public.create_organization(
  p_name      text,
  p_industry  text default null,
  p_team_size text default null,
  p_phone     text default null
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_pipeline uuid;
  -- WEB-02: what the person chose on the landing page's price list, from their own sign-up metadata
  v_owned integer;
  v_meta jsonb;
  v_plan text;
  v_source text;
  -- WEB-02 (402) ב: the honoured plan costs nothing (both prices 0): the business starts active, with no trial
  v_free boolean := false;
  -- CHN-04: the partner who referred the person (an active partner's code in the sign-up metadata), and its extra trial days
  v_partner uuid;
  v_partner_user uuid;
  v_extra integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'organization name is required' using errcode = '22023';
  end if;
  v_owned := (select count(*) from public.memberships m where m.user_id = v_uid and m.role = 'owner');
  if v_owned >= 5 then
    raise exception 'a user can own at most 5 organizations' using errcode = 'P0001', hint = 'limit:owned_organizations';
  end if;

  -- WEB-02: the plan and the source chosen at sign-up apply to the person's FIRST own business only. Never trusted: the
  -- plan counts only while it is available now (anything else = today's 'pro' trial, silently), the source is folded
  -- again by LND-14's rule. No choice = exactly today's trial.
  -- (read before the business is made since 021312, so a zero-price plan can make it 'active' from the start)
  if v_owned = 0 then
    select u.raw_user_meta_data into v_meta from auth.users u where u.id = v_uid;
    if jsonb_typeof(v_meta) = 'object' then
      if jsonb_typeof(v_meta -> 'signup_plan') = 'string' then
        select p.key into v_plan from public.plans p
         where p.key = (v_meta ->> 'signup_plan') and p.availability = 'available';
      end if;
      if jsonb_typeof(v_meta -> 'signup_source') = 'string' then
        v_source := app.landing_event_source(v_meta ->> 'signup_source');
      end if;
      -- CHN-04: an active partner's code in its closed shape; never the partner's own account
      if jsonb_typeof(v_meta -> 'signup_partner') = 'string' and (v_meta ->> 'signup_partner') ~ '^[0-9a-f]{16}$' then
        select p.id, p.user_id, p.trial_extra_days into v_partner, v_partner_user, v_extra
          from app.partners p
         where p.code = (v_meta ->> 'signup_partner') and p.active;
        if v_partner is not null and v_partner_user is not distinct from v_uid then
          v_partner := null;
        end if;
        if v_partner is null then
          v_extra := 0;
        end if;
      end if;
    end if;
  end if;

  -- WEB-02 (402) ב: judged from public.plans, never from the metadata; only for a plan honoured above
  if v_plan is not null then
    v_free := exists (select 1 from public.plans p
                       where p.key = v_plan
                         and coalesce(p.price_monthly_agorot, 0) = 0
                         and coalesce(p.price_annual_agorot, 0) = 0);
  end if;

  insert into public.organizations (name, slug, industry, team_size, phone, created_by, status)
  values (
    btrim(p_name),
    'org-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    nullif(btrim(p_industry), ''),
    nullif(btrim(p_team_size), ''),
    nullif(btrim(p_phone), ''),
    v_uid,
    case when v_free then 'active' else 'trial' end::public.org_status
  )
  returning id into v_org;

  insert into public.subscriptions (organization_id, plan_key, status, trial_ends_at)
  values (v_org, coalesce(v_plan, 'pro'),
          case when v_free then 'active' else 'trialing' end::public.subscription_status,
          case when v_free then null else now() + interval '14 days' + make_interval(days => coalesce(v_extra, 0)) end);

  if v_plan is not null or v_source is not null or v_partner is not null then
    insert into app.org_signup_origins (organization_id, source, plan_key, partner_id, trial_extra_days)
    values (v_org, v_source, v_plan, v_partner,
            case when v_partner is not null then (case when v_free then 0 else coalesce(v_extra, 0) end) end)
    on conflict (organization_id) do nothing;
  end if;

  insert into public.org_usage (organization_id) values (v_org);

  insert into public.memberships (organization_id, user_id, role, seat_type)
  values (v_org, v_uid, 'owner', 'full');

  insert into public.pipelines (organization_id, name, position, is_default)
  values (v_org, 'מכירות', 0, true)
  returning id into v_pipeline;

  insert into public.stages (organization_id, pipeline_id, name, position, kind, probability, rot_days) values
    (v_org, v_pipeline, 'פנייה ראשונית', 0, 'open', 10, 7),
    (v_org, v_pipeline, 'שיחת היכרות',   1, 'open', 25, 7),
    (v_org, v_pipeline, 'הצעת מחיר',     2, 'open', 50, 14),
    (v_org, v_pipeline, 'משא ומתן',      3, 'open', 75, 14),
    (v_org, v_pipeline, 'נסגר בהצלחה',   4, 'won', 100, null),
    (v_org, v_pipeline, 'אבוד',          5, 'lost', 0, null);

  insert into public.lead_statuses (organization_id, name, kind, position, is_default) values
    (v_org, 'חדש',         'open',         0, true),
    (v_org, 'נוצר קשר',    'open',         1, false),
    (v_org, 'בטיפול',      'open',         2, false),
    (v_org, 'לא ענה',      'open',         3, false),
    (v_org, 'מתאים',       'open',         4, false),
    (v_org, 'הומר',        'converted',    5, false),
    (v_org, 'לא רלוונטי',  'disqualified', 6, false);

  insert into public.lead_sources (organization_id, name, kind) values
    (v_org, 'הזנה ידנית', 'manual'),
    (v_org, 'טופס באתר',  'form'),
    (v_org, 'פייסבוק',    'facebook'),
    (v_org, 'WhatsApp',   'whatsapp'),
    (v_org, 'טלפון',      'phone'),
    (v_org, 'המלצה',      'other'),
    (v_org, 'ייבוא',      'import');

  -- contact types, company types and "not relevant" reasons (CON-02, LEAD-03)
  perform app.seed_list_defaults(v_org);

  return v_org;
end;
$$;
revoke all on function public.create_organization(text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Platform staff
-- ----------------------------------------------------------------------------
-- A label as staff may keep it: trimmed, one line, 1..80 characters
create or replace function app.partner_label_ok(p_label text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_label is not null and char_length(btrim(p_label)) between 1 and 80 and btrim(p_label) !~ '[[:cntrl:]]'
$$;
revoke all on function app.partner_label_ok(text) from public, anon, authenticated, service_role;

-- The partners, newest first, each with the counts of the businesses it referred by state (every platform role)
create or replace function public.platform_partners() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'code', p.code, 'label', p.label, 'has_user', p.user_id is not null,
             'trial_extra_days', p.trial_extra_days, 'active', p.active, 'created_at', p.created_at,
             'orgs', coalesce(c.total, 0), 'trial', coalesce(c.trial, 0), 'active_orgs', coalesce(c.active_orgs, 0),
             'closed', coalesce(c.closed, 0)) order by p.created_at desc, p.id)
      from app.partners p
      left join lateral (
        select count(*) as total,
               count(*) filter (where o.status = 'trial' and o.deleted_at is null) as trial,
               count(*) filter (where o.status in ('active', 'past_due', 'read_only') and o.deleted_at is null) as active_orgs,
               count(*) filter (where o.status in ('suspended', 'cancelled') or o.deleted_at is not null) as closed
          from app.org_signup_origins s
          join public.organizations o on o.id = s.organization_id
         where s.partner_id = p.id) c on true), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_partners() from public, anon;
grant execute on function public.platform_partners() to authenticated;

-- The businesses one partner referred, newest first (500 at most): id, name, state, plan, trial end and when made
create or replace function public.platform_partner_orgs(p_partner uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  if p_partner is null or not exists (select 1 from app.partners p where p.id = p_partner) then
    raise exception 'partner not found' using errcode = 'P0002';
  end if;
  perform app.log_platform('partner.read', null, jsonb_build_object('partner_id', p_partner));
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'name', x.name, 'status', x.status, 'deleted', x.deleted_at is not null,
             'subscription_status', x.sub_status, 'plan_key', x.plan_key, 'trial_ends_at', x.trial_ends_at,
             'trial_extra_days', x.trial_extra_days, 'created_at', x.created_at) order by x.created_at desc, x.id)
      from (select o.id, o.name, o.status, o.deleted_at, sb.status as sub_status, sb.plan_key, sb.trial_ends_at,
                   s.trial_extra_days, o.created_at
              from app.org_signup_origins s
              join public.organizations o on o.id = s.organization_id
              left join public.subscriptions sb on sb.organization_id = o.id
             where s.partner_id = p_partner
             order by o.created_at desc, o.id
             limit 500) x), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_partner_orgs(uuid) from public, anon;
grant execute on function public.platform_partner_orgs(uuid) to authenticated;

-- A new partner (the platform owner): the code is made by the server; an optional Mexuz account by its sign-in email
create or replace function public.platform_partner_add(p_label text, p_trial_extra_days integer default 0, p_user_email text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_id uuid;
  v_code text;
begin
  perform app.require_platform(array[]::text[]);
  if not app.partner_label_ok(p_label) then
    raise exception 'invalid label' using errcode = '22023', hint = 'partner:label';
  end if;
  if p_trial_extra_days is null or p_trial_extra_days not between 0 and 60 then
    raise exception 'invalid days' using errcode = '22023', hint = 'partner:days';
  end if;
  if nullif(btrim(coalesce(p_user_email, '')), '') is not null then
    select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(p_user_email));
    if v_user is null then
      raise exception 'no such account' using errcode = 'P0001', hint = 'partner:user';
    end if;
  end if;
  loop
    v_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
    exit when not exists (select 1 from app.partners p where p.code = v_code);
  end loop;
  insert into app.partners (code, label, user_id, trial_extra_days, created_by)
  values (v_code, btrim(p_label), v_user, p_trial_extra_days, auth.uid())
  returning id into v_id;
  perform app.log_platform('partner.add', null,
                           jsonb_build_object('partner_id', v_id, 'trial_extra_days', p_trial_extra_days, 'has_user', v_user is not null));
  return jsonb_build_object('id', v_id, 'code', v_code);
end;
$$;
revoke all on function public.platform_partner_add(text, integer, text) from public, anon;
grant execute on function public.platform_partner_add(text, integer, text) to authenticated;

-- A partner's label, benefit or switch (the platform owner). Businesses already referred keep what they got.
create or replace function public.platform_partner_update(p_partner uuid, p_label text, p_trial_extra_days integer, p_active boolean)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_before app.partners;
begin
  perform app.require_platform(array[]::text[]);
  if not app.partner_label_ok(p_label) then
    raise exception 'invalid label' using errcode = '22023', hint = 'partner:label';
  end if;
  if p_trial_extra_days is null or p_trial_extra_days not between 0 and 60 or p_active is null then
    raise exception 'invalid days' using errcode = '22023', hint = 'partner:days';
  end if;
  select * into v_before from app.partners p where p.id = p_partner for update;
  if v_before.id is null then
    raise exception 'partner not found' using errcode = 'P0002';
  end if;
  update app.partners p
     set label = btrim(p_label), trial_extra_days = p_trial_extra_days, active = p_active, updated_at = now()
   where p.id = p_partner;
  perform app.log_platform('partner.update', null,
                           jsonb_build_object('partner_id', p_partner,
                                              'before', jsonb_build_object('trial_extra_days', v_before.trial_extra_days, 'active', v_before.active),
                                              'after', jsonb_build_object('trial_extra_days', p_trial_extra_days, 'active', p_active)));
  return true;
end;
$$;
revoke all on function public.platform_partner_update(uuid, text, integer, boolean) from public, anon;
grant execute on function public.platform_partner_update(uuid, text, integer, boolean) to authenticated;
