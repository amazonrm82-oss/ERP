-- =============================================================================
-- RVW-248 and RVW-250 (weekly review of 27 December 2026): gates and stamps
-- =============================================================================
-- * RVW-248: public.referral_forms (021668's body plus two conditions) answers only a person who can write (app.can_write:
--   never a viewer or a support session) while the business holds the referral_links key, as public.referral_link_summary
--   beside it checks the key (no longer every member's list of the web forms' tokens).
-- * RVW-250 (א): app.nps_interval_months and app.nps_today (021667 / 021670 bodies) answer only a member of the business, or
--   a call with no session (the reminder job, the survey's server path, triggers fired without one); anyone else gets null.
-- * RVW-250 (ב): the touch triggers of projects, commission_plans, commission_splits and time_entries also run on insert,
--   so app.touch_row stamps created_by (and updated_by) with the signed-in person, as tickets and kb_articles do. Rows made
--   before keep created_by null (nothing reads it; the audit log names who made them).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- 021668's body plus the plan key
create or replace function public.referral_forms(p_org uuid)
returns table (id uuid, name text, token text)
language sql stable security definer
set search_path = ''
as $$
  select f.id, f.name, f.token
    from public.forms f
   where f.organization_id = p_org and f.kind = 'form' and f.is_active
     and app.is_member(p_org)
     -- RVW-248: only to a person who can write (never a viewer or a support session), while the business holds the capability
     and app.can_write(p_org)
     and coalesce(app.org_has_feature(p_org, 'referral_links'), false)
   order by f.name, f.id
   limit 100
$$;
revoke all on function public.referral_forms(uuid) from public, anon;
grant execute on function public.referral_forms(uuid) to authenticated;

-- 021667's body, answered only to a member or a call without a session
create or replace function app.nps_interval_months(p_org uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select case when auth.uid() is null or app.is_member(p_org) then
           coalesce((select s.interval_months from public.nps_settings s where s.organization_id = p_org), 6)
         end
$$;
revoke all on function app.nps_interval_months(uuid) from public, anon, authenticated;
grant execute on function app.nps_interval_months(uuid) to authenticated;

-- 021670's body, answered only to a member or a call without a session
create or replace function app.nps_today(p_org uuid) returns date
language sql stable security definer
set search_path = ''
as $$
  select case when auth.uid() is null or app.is_member(p_org) then
           (now() at time zone coalesce((select app.intake_zone(o.timezone) from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date
         end
$$;
revoke all on function app.nps_today(uuid) from public, anon, authenticated;
grant execute on function app.nps_today(uuid) to authenticated;

create or replace trigger projects_touch before insert or update on public.projects
  for each row execute function app.touch_row();
create or replace trigger commission_plans_touch before insert or update on public.commission_plans
  for each row execute function app.touch_row();
create or replace trigger commission_splits_touch before insert or update on public.commission_splits
  for each row execute function app.touch_row();
create or replace trigger time_entries_touch before insert or update on public.time_entries
  for each row execute function app.touch_row();
