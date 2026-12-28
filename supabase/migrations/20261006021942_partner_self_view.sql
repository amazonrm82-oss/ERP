-- =============================================================================
-- CHN-04, the owner's answer of 28 December 2026: (1005) ב
-- =============================================================================
-- (1005) ב: a partner who has a Mexuz account sees their own referral link and the businesses they referred, each with its
--   state: the business's name, status, plan and trial end (the fields staff see, (1007) א), and when it signed up.
-- * Which account is a partner's: app.partners.user_id (021908), set ONLY by platform staff: at creation
--   (public.platform_partner_add, by sign-in email) and now also later through public.platform_partner_set_user(partner,
--   email) (the platform owner only, aal2 through app.require_platform; an empty email clears it; logged `partner.user` with
--   the partner id and whether an account is set, never the email). A partner's own account is never counted as its referral
--   (021909, unchanged).
-- * public.partner_home() (security definer, authenticated): for the SIGNED-IN person only (auth.uid(); none = 28000), every
--   partner row linked to that account (normally one), each with its code (the link is built by the app), whether it is on,
--   its extra trial days, and the businesses that came through it (newest 500): name (null once the business is deleted),
--   status, deleted, subscription status, plan key and Hebrew plan name, trial end, extra trial days given, and the day it was
--   made. Never an id of a business, a person, an email, the staff label, or another partner's data. Read only; not logged (a
--   person reading their own referrals). No business membership is needed or given: nothing of a business's records, RLS or
--   access helpers changes.
-- No new public page, no service-key use. No destructive statement, no row removal, no escaped code point; every statement is
-- safe to run twice.

create or replace function public.partner_home() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'code', p.code, 'active', p.active, 'trial_extra_days', p.trial_extra_days, 'created_at', p.created_at,
             'orgs', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'name', case when x.deleted_at is null then x.name end, 'status', x.status, 'deleted', x.deleted_at is not null,
                        'subscription_status', x.sub_status, 'plan_key', x.plan_key, 'plan_name', x.plan_name,
                        'trial_ends_at', x.trial_ends_at, 'trial_extra_days', x.trial_extra_days, 'created_at', x.created_at)
                      order by x.created_at desc, x.id)
                 from (select o.id, o.name, o.status, o.deleted_at, sb.status as sub_status, sb.plan_key, pl.name_he as plan_name,
                              sb.trial_ends_at, s.trial_extra_days, o.created_at
                         from app.org_signup_origins s
                         join public.organizations o on o.id = s.organization_id
                         left join public.subscriptions sb on sb.organization_id = o.id
                         left join public.plans pl on pl.key = sb.plan_key
                        where s.partner_id = p.id
                        order by o.created_at desc, o.id
                        limit 500) x), '[]'::jsonb))
           order by p.created_at, p.id)
      from app.partners p
     where p.user_id = v_uid), '[]'::jsonb);
end;
$$;
revoke all on function public.partner_home() from public, anon;
grant execute on function public.partner_home() to authenticated;

-- Which Mexuz account is a partner's (the platform owner): by its sign-in email; empty = no account
create or replace function public.platform_partner_set_user(p_partner uuid, p_user_email text default null)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_id uuid;
begin
  perform app.require_platform(array[]::text[]);
  if nullif(btrim(coalesce(p_user_email, '')), '') is not null then
    select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(p_user_email));
    if v_user is null then
      raise exception 'no such account' using errcode = 'P0001', hint = 'partner:user';
    end if;
  end if;
  update app.partners p set user_id = v_user, updated_at = now() where p.id = p_partner returning p.id into v_id;
  if v_id is null then
    raise exception 'partner not found' using errcode = 'P0002';
  end if;
  perform app.log_platform('partner.user', null, jsonb_build_object('partner_id', p_partner, 'has_user', v_user is not null));
  return true;
end;
$$;
revoke all on function public.platform_partner_set_user(uuid, text) from public, anon;
grant execute on function public.platform_partner_set_user(uuid, text) to authenticated;
