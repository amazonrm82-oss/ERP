-- =============================================================================
-- CHN-04, independent review of lane/w5-q2: a person is referred by a partner at most once
-- =============================================================================
-- public.create_organization honours sign-up metadata for the person's FIRST own business (no owner membership yet). That can
-- come back: the person transfers ownership away, or the business is purged (ADM-03, BIL-11). For the partner referral that
-- would give a second referral and a second set of extra trial days. So:
-- * app.partner_referral_users (one row per person; RLS on, no grants; cascades with auth.users; the partner and business set
--   null if removed) is written when a referral is first honoured, and a person who has a row is never referred again (the
--   code is ignored silently: today's 14-day trial, no partner on the business).
-- * signup_plan / signup_source keep today's behaviour unchanged (WEB-02): a plan honoured twice gives nothing a person could
--   not get by choosing it from the price list.
-- * The partner on a business (app.org_signup_origins.partner_id) is the visitor's OWN claim: self-reported sign-up metadata
--   like WEB-02's source (anyone may type ?ref=<code>). It is never proof for paying a commission: BIL-15 must add its own
--   checks (a paid subscription, a waiting period, the partner's own account kept apart, and the like).
-- public.create_organization is redefined from 021892 with every line kept but the marker read and write. Same signature
-- and grants. No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create table if not exists app.partner_referral_users (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  partner_id      uuid references app.partners (id) on delete set null,
  organization_id uuid references public.organizations (id) on delete set null,
  referred_at     timestamptz not null default now()
);
alter table app.partner_referral_users enable row level security;
revoke all on app.partner_referral_users from public, anon, authenticated, service_role;
-- FXD-06: every foreign key has a covering index (test 130)
create index if not exists partner_referral_users_partner_idx on app.partner_referral_users (partner_id);
create index if not exists partner_referral_users_org_idx on app.partner_referral_users (organization_id);

-- ----------------------------------------------------------------------------
-- The business is made: 021892's body plus the once-per-person marker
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
        -- (review) a person is referred at most once: "first own business" can come back after an ownership transfer or
        -- a purge, so a person already referred is never referred again
        if v_partner is not null and exists (select 1 from app.partner_referral_users r where r.user_id = v_uid) then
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

  if v_partner is not null then
    insert into app.partner_referral_users (user_id, partner_id, organization_id)
    values (v_uid, v_partner, v_org)
    on conflict (user_id) do nothing;
  end if;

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
