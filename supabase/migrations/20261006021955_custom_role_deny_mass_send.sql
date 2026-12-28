-- =============================================================================
-- PRM-03: a custom role may deny the PRM-01 key `mass_send` ("שליחה המונית")
-- =============================================================================
-- Owner's answer (1032) א, 28 December 2026: a custom role only narrows, and taking away mass sending narrows on the safe
-- side; a business that wants a rep to write to single customers but never run a campaign needs it.
--
-- * app.custom_role_denied_ok (021440's list plus 'mass_send'): a manager-, member- or viewer-based role may deny it. The
--   check constraint custom_roles_denied_check calls the function; the list only grows, so every stored row still passes
--   and nothing needs validating.
-- * An admin-based role still may NOT deny it (app.custom_roles_guard unchanged, hint custom_role:admin_denied; lead's
--   choice): owners and admins approve, cancel and start campaigns and sequences by app.is_admin, so denying the key to an
--   admin would only hide the drafts while every approval path still lets them through.
-- * app.campaigns_readable / app.campaigns_writable (021941's bodies plus `and not app.role_denies(p_org, 'mass_send')`, the
--   pattern of app.can_export, app.can_view_costs and the other system keys): a manager by role whose custom role denies
--   the key loses reading and drafting campaigns and sequences, as a member holding the grant already did through
--   app.has_grant. Owners never hold a custom role (app.role_denies skips them) and an admin-based role cannot deny it, so
--   owners and admins are unchanged.
-- Every statement is safe to run twice.

-- 021440's body plus 'mass_send'
create or replace function app.custom_role_denied_ok(p_denied text[]) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_denied is not null and cardinality(p_denied) <= 20
     and p_denied <@ array['issue_documents', 'issue_credits', 'record_payments', 'view_costs', 'export', 'import',
                           'edit_catalog', 'manage_automations', 'documents', 'mass_send']::text[]
$$;
revoke all on function app.custom_role_denied_ok(text[]) from public, anon;
grant execute on function app.custom_role_denied_ok(text[]) to authenticated, service_role;

-- 021941's body; a custom role that denies `mass_send` takes it away
create or replace function app.campaigns_readable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select (coalesce(app.membership_role(p_org)::text in ('owner', 'admin', 'manager'), false)
          or coalesce(app.has_grant(p_org, 'mass_send'), false))
     and not app.role_denies(p_org, 'mass_send')
$$;
revoke all on function app.campaigns_readable(uuid) from public, anon;
grant execute on function app.campaigns_readable(uuid) to authenticated, service_role;

create or replace function app.campaigns_writable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.can_write(p_org)
     and (app.is_admin(p_org)
          or coalesce(app.membership_role(p_org)::text = 'manager', false)
          or coalesce(app.has_grant(p_org, 'mass_send'), false))
     and not app.role_denies(p_org, 'mass_send')
$$;
revoke all on function app.campaigns_writable(uuid) from public, anon;
grant execute on function app.campaigns_writable(uuid) to authenticated, service_role;
