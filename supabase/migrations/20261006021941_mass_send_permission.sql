-- =============================================================================
-- PRM-01: the personal key `mass_send` ("שליחה המונית") is built
-- =============================================================================
-- The key was declared with PRM-01 (migration member_permissions) and left out of app.member_permission_built_keys()
-- until a module read it. Campaigns (CMP-01..CMP-05, WA-07) and sequences (CMP-04) now exist, so the key is read here:
-- a manager or member who holds it (app.has_grant: the `granular_permissions` capability, an active manager/member
-- membership, not denied by a custom role) may do what the module lets a manager do: read campaigns and sequences, prepare
-- and change a draft campaign or sequence, choose its recipients and enroll records in a sequence (each id judged as
-- before: a record the caller reads, the PRM-03 view scope). Never beyond that: approving or cancelling a campaign, and
-- starting, pausing or archiving a sequence, stay with owners and admins (app.is_admin, unchanged); every write still
-- needs app.can_write (so never a viewer or a read-only business), and every message still goes through the queue's own
-- consent, blocklist, sending-hours and cap checks (app.consent_suppressed / app.consent_granted, unchanged).
-- A custom role still cannot deny the key (app.custom_role_denied_ok unchanged; owner question).
-- Every statement is safe to run twice.

-- 021314's body plus 'mass_send'
create or replace function app.member_permission_built_keys() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['export', 'import', 'edit_catalog', 'manage_automations', 'view_costs', 'documents', 'record_payments', 'issue_documents',
               'issue_credits', 'mass_send']::text[]
$$;

-- 021696's body plus a manager or member holding `mass_send`
create or replace function app.campaigns_readable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.membership_role(p_org)::text in ('owner', 'admin', 'manager'), false)
      or coalesce(app.has_grant(p_org, 'mass_send'), false)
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
$$;
revoke all on function app.campaigns_writable(uuid) from public, anon;
grant execute on function app.campaigns_writable(uuid) to authenticated, service_role;
