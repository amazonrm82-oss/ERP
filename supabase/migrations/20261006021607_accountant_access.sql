-- =============================================================================
-- CHN-03: the accountant's account (read-only access to documents, payments, the customer ledger and their export)
-- =============================================================================
-- Owner, 26 November 2026, answer (529) ב: build only the accountant's account in wave 4. The spec (CHN-03): read access to
-- documents, payments, the ledger and their export, without leads and without deals; mandatory two-step verification; one per
-- business, free, and it takes no seat. Plans (18.12): not in personal, basic and up -> a NEW plan key `accountant_access`
-- (flag; basic, pro and business on, personal and the hidden free plan off, app.plan_key_defaults off). Mirrored by
-- PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file) and listed by
-- public.plans_public after 'record_sharing' (a built capability of PLAN_CAPABILITIES; test 344's pin).
--
-- Design (lead's choices, recorded in DECISIONS.md):
-- * NOT a membership and NOT a custom role. Documents and payments are read through their deal or contact (RLS), and a custom
--   role (PRM-03) only narrows what RLS already allows, so read access without leads and deals cannot be a role. Nothing in
--   the business's tables is widened: no policy of accounting_documents, payments, contacts, companies or deals changes, and
--   no access helper (app.membership_role, app.can_read_record, ...) learns about the accountant.
-- * One grant record, public.accountant_access (the record_shares / support grant shape): one live row per business (pending
--   or accepted), made ONLY by the business's owner (public.accountant_access_invite, by the accountant's sign-in email; 14
--   days to accept), accepted by the person whose own sign-in email it names (public.accountant_access_answer, with an aal2
--   session: two-step verification is mandatory from the first step), revoked by owners and admins or by the accountant
--   (public.accountant_access_revoke). No client writes; owners and admins read every row of the business, the accountant
--   their own. Cascades with the business and with the accountant's account.
-- * Every read goes through a narrow security definer function granted to authenticated, which first asks app.accountant_gate:
--   a live accepted grant for auth.uid() in that business (so a revoke works at once), an aal2 session, the business neither
--   deleted nor closed (suspended or cancelled), the plan key, and the module's own keys (documents / payments, and balances
--   for the ledger, the keys the business's own screens need). It answers only accounting facts: documents (type, number,
--   dates, amounts, VAT split, allocation number, state and balance, lines, file names), payments (method, reference, cheque
--   details, refunds, allocations) and the BAL-01 ledger, each with the customer's display name and tax id as a document
--   shows them. Never a lead, a deal's details, a task, a note, a phone or an email; nothing is written but the grant's
--   last_used_at and the audit entry.
-- * The ledger is BAL-01's own rule: app.accountant_ledger_full holds the full branch of public.customer_ledger copied
--   verbatim (021358's text; test 521 fails when the two drift apart and compares the answers with an owner's call). It runs
--   in a security definer function, so it reads every row of the customer, as the owner does (never partial).
-- * Every list read is logged in the business's audit log (action accountant_view, or accountant_export for an export; ids,
--   the list, the period and the row count only), so the business sees each use. The grant keeps last_used_at (once a
--   minute at most).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: basic and up (18.12)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "accountant_access": false } },
  "basic": { "limits": {}, "features": { "accountant_access": true } },
  "pro": { "limits": {}, "features": { "accountant_access": true } },
  "business": { "limits": {}, "features": { "accountant_access": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('accountant_access', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'accountant_access');

-- app.plan_key_defaults: 021561's body plus "accountant_access": false
create or replace function app.plan_key_defaults() returns jsonb
language sql immutable
set search_path = ''
as $$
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
    "accountant_access": false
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
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- public.plans_public: 021561's body plus 'accountant_access' in the closed landing list after 'record_sharing'
-- (built, non-core, PLAN_CAPABILITIES; test 344's pin)
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- The grant: one live row per business (pending or accepted)
-- ----------------------------------------------------------------------------
create table if not exists public.accountant_access (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  -- the accountant's sign-in email, trimmed and in lower case (whom the invitation is for)
  email             text not null,
  -- set when the accountant accepts; their account's deletion removes the grant
  user_id           uuid references auth.users (id) on delete cascade,
  invited_by        uuid references auth.users (id) on delete set null,
  invited_at        timestamptz not null default now(),
  invite_expires_at timestamptz not null default now() + interval '14 days',
  accepted_at       timestamptz,
  -- review: the account that accepted, as it was then (its sign-in email and name), so the owner sees who holds the grant
  accepted_email    text,
  accepted_name     text,
  revoked_at        timestamptz,
  revoked_by        uuid references auth.users (id) on delete set null,
  revoked_reason    text,
  last_used_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint accountant_access_email_shape check (char_length(email) between 3 and 254 and email = lower(btrim(email))),
  constraint accountant_access_accept_shape check ((accepted_at is null) = (user_id is null)),
  constraint accountant_access_revoke_shape check (
    (revoked_at is null and revoked_by is null and revoked_reason is null)
    or (revoked_at is not null and revoked_reason in ('manual', 'left', 'declined', 'expired')))
);
-- one live grant per business (a pending invitation counts)
create unique index if not exists accountant_access_live_idx on public.accountant_access (organization_id) where revoked_at is null;
create index if not exists accountant_access_user_idx on public.accountant_access (user_id) where user_id is not null;
create index if not exists accountant_access_email_idx on public.accountant_access (email) where revoked_at is null and accepted_at is null;

comment on table public.accountant_access is
  'CHN-03: the business''s one accountant (read-only access to documents, payments and the ledger through definer functions); plan key accountant_access';

alter table public.accountant_access enable row level security;
revoke all on public.accountant_access from anon, authenticated;
grant select on public.accountant_access to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'accountant_access' and policyname = 'accountant_access_select') then
    create policy accountant_access_select on public.accountant_access for select to authenticated
      using (app.is_admin(organization_id) or user_id = (select auth.uid()));
  end if;
end;
$$;

create or replace trigger accountant_access_touch before update on public.accountant_access
  for each row execute function app.touch_row();
create or replace trigger accountant_access_audit after insert or delete or update of accepted_at, revoked_at on public.accountant_access
  for each row execute function app.audit_row();

-- Every writer: a grant's identity never changes; accepting and revoking happen once each
create or replace function app.accountant_access_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (new.id, new.organization_id, new.email, new.invited_by, new.invited_at, new.invite_expires_at, new.created_at)
     is distinct from (old.id, old.organization_id, old.email, old.invited_by, old.invited_at, old.invite_expires_at, old.created_at)
     -- the invited_by FK's own set-null passes
     and not (pg_trigger_depth() > 1 and new.invited_by is null
              and (new.id, new.organization_id, new.email, new.invited_at, new.invite_expires_at, new.created_at)
                  is not distinct from (old.id, old.organization_id, old.email, old.invited_at, old.invite_expires_at, old.created_at)) then
    raise exception 'a grant''s identity never changes' using errcode = 'P0001', hint = 'accountant:fixed';
  end if;
  if old.accepted_at is not null
     and (new.accepted_at, new.user_id, new.accepted_email, new.accepted_name) is distinct from (old.accepted_at, old.user_id, old.accepted_email, old.accepted_name) then
    raise exception 'an acceptance is final' using errcode = 'P0001', hint = 'accountant:fixed';
  end if;
  if old.revoked_at is not null and (new.revoked_at, new.revoked_reason) is distinct from (old.revoked_at, old.revoked_reason) then
    raise exception 'a revoke is final' using errcode = 'P0001', hint = 'accountant:fixed';
  end if;
  return new;
end;
$$;
revoke all on function app.accountant_access_guard() from public, anon, authenticated;
create or replace trigger accountant_access_guard before update on public.accountant_access
  for each row execute function app.accountant_access_guard();

-- ----------------------------------------------------------------------------
-- Inviting: the business's owner only, by the accountant's sign-in email
-- ----------------------------------------------------------------------------
create or replace function public.accountant_access_invite(p_org uuid, p_email text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id    uuid;
begin
  if p_org is null or app.membership_role(p_org) is distinct from 'owner' or not app.org_writable(p_org) then
    raise exception 'only the business''s owner invites an accountant' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'accountant_access'), false) then
    raise exception 'the accountant''s account is not in the plan' using errcode = 'P0001', hint = 'feature:accountant_access';
  end if;
  if not app.email_address_ok(v_email) then
    raise exception 'not an email address' using errcode = 'P0001', hint = 'accountant:email';
  end if;
  if v_email = (select lower(u.email) from auth.users u where u.id = auth.uid()) then
    raise exception 'the owner is not the accountant' using errcode = 'P0001', hint = 'accountant:self';
  end if;
  -- review: an active member of the business (any role) is not invited as its accountant, as accept_invitation refuses a member
  if exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
              where m.organization_id = p_org and m.status = 'active' and lower(u.email) = v_email) then
    raise exception 'an active member is not the accountant' using errcode = 'P0001', hint = 'accountant:member';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('accountant_access:' || p_org::text, 0));
  -- an invitation nobody accepted in time ends, so a new one can be made
  update public.accountant_access a
     set revoked_at = now(), revoked_by = null, revoked_reason = 'expired'
   where a.organization_id = p_org and a.revoked_at is null and a.accepted_at is null and a.invite_expires_at <= now();
  if exists (select 1 from public.accountant_access a where a.organization_id = p_org and a.revoked_at is null) then
    raise exception 'the business already has an accountant' using errcode = 'P0001', hint = 'accountant:exists';
  end if;
  insert into public.accountant_access (organization_id, email, invited_by)
  values (p_org, v_email, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.accountant_access_invite(uuid, text) from public, anon;
grant execute on function public.accountant_access_invite(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Revoking: owners and admins of the business, or the accountant themself; final; no plan key, any business state
-- ----------------------------------------------------------------------------
create or replace function public.accountant_access_revoke(p_org uuid, p_id uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row   public.accountant_access;
  v_admin boolean := app.is_admin(p_org);
begin
  if auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_row from public.accountant_access a where a.organization_id = p_org and a.id = p_id for update;
  if not found or not (v_admin or v_row.user_id is not distinct from auth.uid()) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_row.revoked_at is not null then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  update public.accountant_access a
     set revoked_at = now(), revoked_by = auth.uid(),
         revoked_reason = case when v_admin then 'manual' else 'left' end
   where a.organization_id = p_org and a.id = p_id;
  return jsonb_build_object('ok', true, 'already', false);
end;
$$;
revoke all on function public.accountant_access_revoke(uuid, uuid) from public, anon;
grant execute on function public.accountant_access_revoke(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The accountant's home: invitations to their sign-in email, and the businesses they hold a live grant in
-- ----------------------------------------------------------------------------
create or replace function public.accountant_home() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then
    return jsonb_build_object('invitations', '[]'::jsonb, 'businesses', '[]'::jsonb);
  end if;
  -- review: only a confirmed sign-in address sees invitations to it
  select lower(u.email) into v_email from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  return jsonb_build_object(
    'invitations', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'organization_id', a.organization_id, 'name', o.name,
                                          'invited_at', a.invited_at, 'expires_at', a.invite_expires_at)
                       order by a.invited_at desc)
        from public.accountant_access a
        join public.organizations o on o.id = a.organization_id
       where v_email is not null and a.email = v_email and a.revoked_at is null and a.accepted_at is null
         and a.invite_expires_at > now() and o.deleted_at is null), '[]'::jsonb),
    'businesses', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'organization_id', a.organization_id, 'name', o.name,
                                          'accepted_at', a.accepted_at,
                                          'reason', case when app.org_status_closed(o.status) then 'closed'
                                                         when not coalesce(app.org_has_feature(o.id, 'accountant_access'), false) then 'plan'
                                                    end)
                       order by o.name, o.id)
        from public.accountant_access a
        join public.organizations o on o.id = a.organization_id
       where a.user_id = v_uid and a.accepted_at is not null and a.revoked_at is null and o.deleted_at is null), '[]'::jsonb));
end;
$$;
revoke all on function public.accountant_home() from public, anon;
grant execute on function public.accountant_home() to authenticated;

-- ----------------------------------------------------------------------------
-- Accepting or declining an invitation: only the person whose sign-in email it names; accepting needs an aal2 session
-- ----------------------------------------------------------------------------
create or replace function public.accountant_access_answer(p_id uuid, p_accept boolean) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_row   public.accountant_access;
  v_org   public.organizations;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  -- review: only a confirmed sign-in address answers an invitation to it
  select lower(u.email) into v_email from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  select * into v_row from public.accountant_access a where a.id = p_id for update;
  if not found or v_email is null or v_row.email is distinct from v_email or v_row.revoked_at is not null
     or v_row.accepted_at is not null or v_row.invite_expires_at <= now() then
    raise exception 'the invitation is invalid or has expired' using errcode = 'P0002', hint = 'accountant:invitation';
  end if;
  if not coalesce(p_accept, false) then
    update public.accountant_access a set revoked_at = now(), revoked_by = v_uid, revoked_reason = 'declined' where a.id = p_id;
    return v_row.organization_id;
  end if;
  if app.session_aal() is distinct from 'aal2' then
    raise exception 'two-step verification first' using errcode = 'P0001', hint = 'accountant:mfa';
  end if;
  select * into v_org from public.organizations o where o.id = v_row.organization_id;
  if v_org.deleted_at is not null or app.org_status_closed(v_org.status) then
    raise exception 'the business is closed' using errcode = 'P0001', hint = 'accountant:closed';
  end if;
  if not coalesce(app.org_has_feature(v_row.organization_id, 'accountant_access'), false) then
    raise exception 'the accountant''s account is not in the plan' using errcode = 'P0001', hint = 'feature:accountant_access';
  end if;
  update public.accountant_access a
     set user_id = v_uid, accepted_at = now(), accepted_email = v_email,
         accepted_name = (select left(coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '')), 120)
                            from auth.users u left join public.profiles pr on pr.id = u.id where u.id = v_uid)
   where a.id = p_id;
  return v_row.organization_id;
end;
$$;
revoke all on function public.accountant_access_answer(uuid, boolean) from public, anon;
grant execute on function public.accountant_access_answer(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The gate every read asks first. Answers {grant_id} or {reason: none|mfa|closed|plan}. No grants: definers only.
-- ----------------------------------------------------------------------------
create or replace function app.accountant_gate(p_org uuid, p_keys text[]) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id  uuid;
  v_org public.organizations;
  v_key text;
begin
  if v_uid is null or p_org is null then
    return jsonb_build_object('reason', 'none');
  end if;
  select a.id into v_id from public.accountant_access a
   where a.organization_id = p_org and a.user_id = v_uid and a.accepted_at is not null and a.revoked_at is null;
  if v_id is null then
    return jsonb_build_object('reason', 'none');
  end if;
  if app.session_aal() is distinct from 'aal2' then
    return jsonb_build_object('reason', 'mfa');
  end if;
  select * into v_org from public.organizations o where o.id = p_org;
  if v_org.id is null or v_org.deleted_at is not null or app.org_status_closed(v_org.status) then
    return jsonb_build_object('reason', 'closed');
  end if;
  if not coalesce(app.org_has_feature(p_org, 'accountant_access'), false) then
    return jsonb_build_object('reason', 'plan');
  end if;
  foreach v_key in array coalesce(p_keys, '{}'::text[]) loop
    if not coalesce(app.org_has_feature(p_org, v_key), false) then
      return jsonb_build_object('reason', 'plan');
    end if;
  end loop;
  update public.accountant_access a set last_used_at = now()
   where a.id = v_id and (a.last_used_at is null or a.last_used_at < now() - interval '1 minute');
  return jsonb_build_object('grant_id', v_id);
end;
$$;
revoke all on function app.accountant_gate(uuid, text[]) from public, anon, authenticated, service_role;

-- One audit entry per read: ids, the list, the period and the row count only
create or replace function app.accountant_log(p_org uuid, p_grant uuid, p_export boolean, p_changes jsonb) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if coalesce(p_export, false) then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'accountant_export', 'accountant_access', p_grant, coalesce(p_changes, '{}'::jsonb));
  else
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'accountant_view', 'accountant_access', p_grant, coalesce(p_changes, '{}'::jsonb));
  end if;
end;
$$;
revoke all on function app.accountant_log(uuid, uuid, boolean, jsonb) from public, anon, authenticated, service_role;

-- The customer as a document shows it: a company's (billing) name and tax id, else the contact's (billing) name and billing
-- tax id; a deal stands for its company, else its contact. Nothing else of the record.
create or replace function app.accountant_customer(p_org uuid, p_contact uuid, p_deal uuid, p_company uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_company uuid := p_company;
  v_contact uuid := p_contact;
  v_out     jsonb;
begin
  if v_company is null and v_contact is null and p_deal is not null then
    select d.company_id, d.contact_id into v_company, v_contact
      from public.deals d where d.organization_id = p_org and d.id = p_deal;
    if v_company is not null then
      v_contact := null;
    end if;
  end if;
  if v_company is not null then
    select jsonb_build_object('kind', 'company', 'id', c.id, 'name', coalesce(nullif(btrim(c.billing_name), ''), c.name), 'tax_id', c.tax_id)
      into v_out from public.companies c where c.organization_id = p_org and c.id = v_company;
  elsif v_contact is not null then
    select jsonb_build_object('kind', 'contact', 'id', c.id, 'name', coalesce(nullif(btrim(c.billing_name), ''), c.full_name), 'tax_id', c.billing_tax_id)
      into v_out from public.contacts c where c.organization_id = p_org and c.id = v_contact;
  end if;
  return v_out;
end;
$$;
revoke all on function app.accountant_customer(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- A period the accountant's lists accept: both ends, in order, at most ten years
create or replace function app.accountant_period_ok(p_from date, p_to date) returns boolean
language sql immutable
set search_path = ''
as $$ select p_from is not null and p_to is not null and p_from <= p_to and p_to - p_from <= 3660 $$;
revoke all on function app.accountant_period_ok(date, date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Documents of the business in a period (by document date), newest first; p_limit 1..5000
-- ----------------------------------------------------------------------------
create or replace function public.accountant_documents(p_org uuid, p_from date, p_to date, p_limit integer default 500, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate  jsonb := app.accountant_gate(p_org, array['documents']);
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 5000);
  v_ids   uuid[];
  v_more  boolean;
  v_out   jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a list needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  select coalesce(array_agg(x.id order by x.doc_date desc, x.created_at desc, x.id desc), '{}') into v_ids
    from (select d.id, d.doc_date, d.created_at from public.accounting_documents d
           where d.organization_id = p_org and d.doc_date between p_from and p_to
           order by d.doc_date desc, d.created_at desc, d.id desc
           limit v_limit + 1) x;
  v_more := cardinality(v_ids) > v_limit;
  v_ids := v_ids[1:v_limit];
  with state as (
    select (x ->> 'id')::uuid as id, x ->> 'state' as state, (x ->> 'balance')::bigint as balance
      from jsonb_array_elements(public.money_allocation_state(p_org, v_ids, '{}') -> 'documents') x
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'type', d.doc_type, 'number', d.number, 'date', d.doc_date, 'due_date', d.due_date,
           'amount', d.amount_agorot, 'net', d.net_agorot, 'vat', d.vat_agorot, 'vat_rate_bp', d.vat_rate_bp,
           'currency', d.currency, 'status', d.status, 'cancelled_at', d.cancelled_at, 'cancel_reason', d.cancel_reason,
           'allocation_number', d.allocation_number, 'provider', d.provider is not null, 'imported', d.imported_at is not null,
           'proforma_number', (select p.number from public.accounting_documents p where p.organization_id = d.organization_id and p.id = d.proforma_id),
           'original_number', (select o.number from public.accounting_documents o where o.organization_id = d.organization_id and o.id = d.original_document_id),
           'state', s.state, 'balance', s.balance,
           'files', (select count(*) from public.files f where f.organization_id = d.organization_id and f.accounting_document_id = d.id and f.unconfirmed_since is null),
           'customer', app.accountant_customer(d.organization_id, d.contact_id, d.deal_id, d.company_id))
           order by u.n), '[]'::jsonb)
    into v_out
    from unnest(v_ids) with ordinality u(id, n)
    join public.accounting_documents d on d.organization_id = p_org and d.id = u.id
    left join state s on s.id = d.id;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'documents', 'from', p_from, 'to', p_to, 'rows', cardinality(v_ids)));
  return jsonb_build_object('allowed', true, 'from', p_from, 'to', p_to, 'more', v_more, 'documents', v_out);
end;
$$;
revoke all on function public.accountant_documents(uuid, date, date, integer, boolean) from public, anon;
grant execute on function public.accountant_documents(uuid, date, date, integer, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- One document: its lines, its files' names (never a path) and the payments allocated to it
-- ----------------------------------------------------------------------------
create or replace function public.accountant_document(p_org uuid, p_document uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_gate jsonb := app.accountant_gate(p_org, array['documents']);
  v_doc  public.accounting_documents;
  v_out  jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document;
  if v_doc.id is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  select jsonb_build_object(
    'allowed', true, 'found', true,
    'document', jsonb_build_object(
      'id', v_doc.id, 'type', v_doc.doc_type, 'number', v_doc.number, 'date', v_doc.doc_date, 'due_date', v_doc.due_date,
      'amount', v_doc.amount_agorot, 'net', v_doc.net_agorot, 'vat', v_doc.vat_agorot, 'vat_rate_bp', v_doc.vat_rate_bp,
      'currency', v_doc.currency, 'status', v_doc.status, 'cancelled_at', v_doc.cancelled_at, 'cancel_reason', v_doc.cancel_reason,
      'credit_reason', v_doc.credit_reason, 'allocation_number', v_doc.allocation_number, 'provider', v_doc.provider is not null,
      'imported', v_doc.imported_at is not null,
      'proforma_number', (select p.number from public.accounting_documents p where p.organization_id = p_org and p.id = v_doc.proforma_id),
      'original_number', (select o.number from public.accounting_documents o where o.organization_id = p_org and o.id = v_doc.original_document_id),
      'customer', app.accountant_customer(p_org, v_doc.contact_id, v_doc.deal_id, v_doc.company_id)),
    'state', (select x from jsonb_array_elements(public.money_allocation_state(p_org, array[v_doc.id], '{}') -> 'documents') x limit 1),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('position', l.position, 'description', l.description, 'quantity', l.quantity,
                                                           'unit_price', l.unit_price_agorot, 'discount', l.discount_agorot,
                                                           'vat_exempt', l.vat_exempt, 'total', l.total_agorot)
                                        order by l.position, l.id)
                         from public.accounting_document_lines l where l.organization_id = p_org and l.document_id = v_doc.id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('name', f.name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'created_at', f.created_at)
                                        order by f.created_at, f.id)
                         from public.files f
                        where f.organization_id = p_org and f.accounting_document_id = v_doc.id and f.unconfirmed_since is null), '[]'::jsonb),
    'allocations', coalesce((select jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'method', p.method, 'reference', p.reference,
                                                                 'amount', a.amount_agorot)
                                              order by p.paid_on, a.created_at, a.id)
                               from public.payment_allocations a
                               join public.payments p on p.organization_id = a.organization_id and p.id = a.payment_id
                              where a.organization_id = p_org and a.document_id = v_doc.id and a.removed_at is null and a.released_at is null), '[]'::jsonb))
    into v_out;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, false, jsonb_build_object('list', 'document', 'document_id', v_doc.id, 'rows', 1));
  return v_out;
end;
$$;
revoke all on function public.accountant_document(uuid, uuid) from public, anon;
grant execute on function public.accountant_document(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Payments of the business in a period (by payment date), newest first, with their refunds and allocations
-- ----------------------------------------------------------------------------
create or replace function public.accountant_payments(p_org uuid, p_from date, p_to date, p_limit integer default 500, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate  jsonb := app.accountant_gate(p_org, array['payments']);
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 5000);
  v_ids   uuid[];
  v_more  boolean;
  v_out   jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a list needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  select coalesce(array_agg(x.id order by x.paid_on desc, x.created_at desc, x.id desc), '{}') into v_ids
    from (select p.id, p.paid_on, p.created_at from public.payments p
           where p.organization_id = p_org and p.paid_on between p_from and p_to
           order by p.paid_on desc, p.created_at desc, p.id desc
           limit v_limit + 1) x;
  v_more := cardinality(v_ids) > v_limit;
  v_ids := v_ids[1:v_limit];
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'paid_on', p.paid_on, 'amount', p.amount_agorot, 'currency', p.currency, 'method', p.method,
           'installments', p.installments, 'reference', p.reference, 'status', p.status, 'cancelled_at', p.cancelled_at,
           'cancel_reason', p.cancel_reason, 'is_advance', p.is_advance,
           'cheque_number', p.cheque_number, 'cheque_bank', p.cheque_bank, 'cheque_bank_name', p.cheque_bank_name,
           'cheque_branch', p.cheque_branch, 'cheque_due_date', p.cheque_due_date, 'cheque_status', p.cheque_status,
           'refunded', coalesce((select sum(r.amount_agorot) from public.payment_refunds r
                                  where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0),
           'refunds', coalesce((select jsonb_agg(jsonb_build_object('refunded_on', r.refunded_on, 'amount', r.amount_agorot, 'method', r.method,
                                                                    'reference', r.reference, 'status', r.status)
                                                 order by r.refunded_on, r.created_at, r.id)
                                  from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id), '[]'::jsonb),
           'allocations', coalesce((select jsonb_agg(jsonb_build_object('document_type', d.doc_type, 'document_number', d.number, 'amount', a.amount_agorot)
                                                     order by d.doc_date, d.id)
                                      from public.payment_allocations a
                                      join public.accounting_documents d on d.organization_id = a.organization_id and d.id = a.document_id
                                     where a.organization_id = p.organization_id and a.payment_id = p.id
                                       and a.removed_at is null and a.released_at is null), '[]'::jsonb),
           'files', (select count(*) from public.files f where f.organization_id = p.organization_id and f.payment_id = p.id and f.unconfirmed_since is null),
           'customer', app.accountant_customer(p.organization_id, p.contact_id, p.deal_id, null))
           order by u.n), '[]'::jsonb)
    into v_out
    from unnest(v_ids) with ordinality u(id, n)
    join public.payments p on p.organization_id = p_org and p.id = u.id;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'payments', 'from', p_from, 'to', p_to, 'rows', cardinality(v_ids)));
  return jsonb_build_object('allowed', true, 'from', p_from, 'to', p_to, 'more', v_more, 'payments', v_out);
end;
$$;
revoke all on function public.accountant_payments(uuid, date, date, integer, boolean) from public, anon;
grant execute on function public.accountant_payments(uuid, date, date, integer, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The customers that have money rows (a ledger is asked per customer): companies, and contacts without a company. At most
-- 2,000, by name.
-- ----------------------------------------------------------------------------
create or replace function public.accountant_customers(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate jsonb := app.accountant_gate(p_org, array['balances', 'documents', 'payments']);
  v_out  jsonb;
  v_more boolean;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  with refs as (
    select d.company_id, d.contact_id, d.deal_id from public.accounting_documents d where d.organization_id = p_org
    union
    select null::uuid, p.contact_id, p.deal_id from public.payments p where p.organization_id = p_org
  ),
  resolved as (
    select coalesce(r.company_id, c.company_id, dl.company_id) as company_id,
           case when coalesce(r.company_id, c.company_id, dl.company_id) is null then coalesce(r.contact_id, dl.contact_id) end as contact_id
      from refs r
      left join public.contacts c on c.organization_id = p_org and c.id = r.contact_id
      left join public.deals dl on dl.organization_id = p_org and dl.id = r.deal_id and r.contact_id is null
  ),
  customers as (
    select distinct 'company'::text as kind, x.company_id as id from resolved x where x.company_id is not null
    union
    select distinct 'contact'::text, x.contact_id from resolved x where x.company_id is null and x.contact_id is not null
  ),
  -- review: rank by the name accountant_customer gives (joined, not built per customer), then build only the first 2,000
  ranked as (
    select c.kind, c.id, row_number() over (order by lower(coalesce(n.name, '')), c.id) as rn
      from customers c
      left join public.companies co on c.kind = 'company' and co.organization_id = p_org and co.id = c.id
      left join public.contacts ct on c.kind = 'contact' and ct.organization_id = p_org and ct.id = c.id
      cross join lateral (select case when c.kind = 'company' then coalesce(nullif(btrim(co.billing_name), ''), co.name)
                                      else coalesce(nullif(btrim(ct.billing_name), ''), ct.full_name) end as name,
                                 coalesce(co.id, ct.id) is not null as found) n
     where n.found
  ),
  named as (
    select r.kind, r.id, r.rn, app.accountant_customer(p_org, case when r.kind = 'contact' then r.id end, null,
                                                       case when r.kind = 'company' then r.id end) as customer
      from ranked r
     where r.rn <= 2000
  )
  select coalesce((select jsonb_agg(jsonb_build_object('kind', n.kind, 'id', n.id, 'name', n.customer ->> 'name', 'tax_id', n.customer ->> 'tax_id')
                                    order by n.rn) from named n), '[]'::jsonb),
         exists (select 1 from ranked r where r.rn > 2000)
    into v_out, v_more;
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, false, jsonb_build_object('list', 'customers', 'rows', jsonb_array_length(v_out)));
  return jsonb_build_object('allowed', true, 'more', v_more, 'customers', v_out);
end;
$$;
revoke all on function public.accountant_customers(uuid) from public, anon;
grant execute on function public.accountant_customers(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The ledger: BAL-01's full view, verbatim (public.customer_ledger's last branch, 021358's text). Runs with the definer's
-- rights, so it reads every row of the customer, as an owner does. No grants: public.accountant_ledger only.
-- ----------------------------------------------------------------------------
create or replace function app.accountant_ledger_full(p_org uuid, p_contact uuid, p_company uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_out jsonb;
begin
  -- accountant-ledger: begin (public.customer_ledger's full branch, verbatim; test 521 compares)
  with origin_companies as (
    select p_company as company_id where p_company is not null
    union
    select c.company_id from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
  ),
  same_contacts as (
    select p_contact as id where p_contact is not null
    union
    select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
  ),
  same_deals as (
    select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
  ),
  docs as (
    select d.id, d.doc_type, d.number, d.doc_date, d.created_at, d.amount_agorot, d.status, d.proforma_id, d.imported_at
      from public.accounting_documents d
     where d.organization_id = p_org
       and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
             or d.company_id in (select company_id from origin_companies))
  ),
  doc_state as (
    select (x ->> 'id')::uuid as id, x ->> 'state' as state, x ->> 'invoice_number' as invoice_number,
           coalesce((x ->> 'balance')::bigint, 0) as balance,
           -- GAP-12 credit: a negative opening balance's credit left
           coalesce((x ->> 'credit')::bigint, 0) as credit
      from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}') from docs), '{}')
                                 -> 'documents') x
  ),
  pays as (
    select p.id, p.method, p.reference, p.paid_on, p.created_at, p.amount_agorot, p.status, public.payment_credit(p) as credit,
           case when p.status in ('recorded', 'confirmed') then greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) else 0 end::bigint as counted,
           -- review: the part allocated to an imported document (counted allocations), which moves no ledger figure
           coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                       join public.accounting_documents x on x.organization_id = a.organization_id and x.id = a.document_id
                      where a.organization_id = p.organization_id and a.payment_id = p.id
                        and a.removed_at is null and a.released_at is null and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null)), 0)::bigint as imported_alloc
      from public.payments p
     where p.organization_id = p_org
       and (p.contact_id in (select id from same_contacts) or p.deal_id in (select id from same_deals))
  ),
  lines as (
    -- a proforma is a debit on its own date; the active tax invoice that bills it takes over from the invoice's date: the
    -- invoice's line carries only the difference (BAL-01, lead's decision of 26 October 2026), so a period that ends before
    -- the invoice shows the debt as it stood then, and a later one the invoice's amount once
    select 'document'::text as kind, d.id, d.doc_date as on_date, d.created_at, d.doc_type as type, d.number as label,
           d.status, case when i.doc_date <= p_to then i.number end as invoice_number, f.number as proforma_number,
           case when d.status <> 'active' or d.imported_at is not null then 0
                when d.doc_type = 'tax_invoice' then greatest(d.amount_agorot - coalesce(f.amount_agorot, 0), 0)
                when d.doc_type = 'tax_invoice_receipt' then d.amount_agorot
                -- GAP-12: an opening balance is a debit when positive, a credit when negative
                when d.doc_type = 'opening_balance' then greatest(d.amount_agorot, 0)
                -- billed by an invoice of this ledger dated before it: billed from its own date
                -- review: billed by an imported invoice, the debt went with it out of every figure
                when d.doc_type = 'proforma' then case when i.imported or (i.in_ledger and i.doc_date < d.doc_date) then 0 else d.amount_agorot end
                else 0 end::bigint as debit,
           case when d.status <> 'active' or d.imported_at is not null then 0
                when d.doc_type in ('tax_invoice_receipt', 'credit_invoice') then d.amount_agorot
                when d.doc_type = 'opening_balance' then greatest(-d.amount_agorot - oc.amount, 0)
                when d.doc_type = 'tax_invoice' then greatest(coalesce(f.amount_agorot, 0) - d.amount_agorot, 0)
                else 0 end::bigint as credit,
           d.amount_agorot as amount, d.imported_at is not null as imported,
           case when d.status = 'active' then oc.amount else 0 end::bigint as imported_share
      from docs d
      left join lateral (
        select v.number, v.doc_date, v.id in (select x.id from docs x) as in_ledger, v.imported_at is not null as imported
          from public.accounting_documents v
         where v.organization_id = p_org and v.proforma_id = d.id and v.status = 'active' and v.doc_type = 'tax_invoice'
           and d.doc_type = 'proforma' and d.status = 'active'
         order by v.doc_date, v.id limit 1) i on true
      left join lateral (
        -- only a proforma that is itself a line of this ledger, dated on or before the invoice
        select v.number, v.amount_agorot from docs v
         where v.id = d.proforma_id and v.status = 'active' and v.doc_type = 'proforma' and v.doc_date <= d.doc_date
           -- review: an imported proforma moved no figure, so the invoice that bills it counts in full
           and v.imported_at is null
           and d.doc_type = 'tax_invoice' and d.status = 'active') f on true
      left join lateral (
        -- review: the part of an opening credit offset onto an imported document moves no figure, as the document
        select coalesce(sum(o.amount_agorot), 0)::bigint as amount from public.opening_credit_allocations o
          join public.accounting_documents x on x.organization_id = o.organization_id and x.id = o.document_id
         where o.organization_id = p_org and o.credit_document_id = d.id and o.removed_at is null and o.released_at is null
           and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null) and d.doc_type = 'opening_balance' and d.amount_agorot < 0) oc on true
    union all
    select 'payment'::text, p.id, p.paid_on, p.created_at, p.method, p.reference, p.status, null::text, null::text,
           0::bigint,
           -- PAY-08: a partly refunded payment counts its amount less its active refunds; review: less the part allocated to an
           -- imported document
           p.counted - least(p.counted, p.imported_alloc),
           p.amount_agorot, false, least(p.counted, p.imported_alloc)
      from pays p
  ),
  opening as (
    select coalesce(sum(l.debit - l.credit), 0)::bigint as v from lines l where l.on_date < p_from
  ),
  period as (
    select l.*,
           (select v from opening) + sum(l.debit - l.credit) over (order by l.on_date, l.created_at, l.id
                                                               rows between unbounded preceding and current row) as balance,
           row_number() over (order by l.on_date desc, l.created_at desc, l.id desc) as from_end
      from lines l
     where l.on_date between p_from and p_to
  ),
  shown as (
    select * from period where from_end <= 500
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'from', p_from,
    'to', p_to,
    'opening', (select v from opening),
    'shown_opening', coalesce((select s.balance - (s.debit - s.credit) from shown s order by s.from_end desc limit 1),
                              (select v from opening)),
    'truncated', exists (select 1 from period where from_end > 500),
    'debit', coalesce((select sum(debit) from period), 0)::bigint,
    'credit', coalesce((select sum(credit) from period), 0)::bigint,
    'closing', (select v from opening) + coalesce((select sum(debit - credit) from period), 0)::bigint,
    'open_debt', coalesce((select sum(s.balance) from doc_state s
                            where s.id not in (select x.id from docs x where x.imported_at is not null)), 0)::bigint,
    'credit_balance', (coalesce((select sum(p.credit) from pays p), 0) + coalesce((select sum(s.credit) from doc_state s), 0))::bigint,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', s.kind, 'id', s.id, 'date', s.on_date, 'type', s.type, 'label', s.label, 'status', s.status,
               'invoice_number', s.invoice_number, 'proforma_number', s.proforma_number, 'amount', s.amount, 'debit', s.debit, 'credit', s.credit,
               'balance', s.balance, 'imported', s.imported, 'imported_share', s.imported_share) order by s.on_date, s.created_at, s.id)
        from shown s), '[]'::jsonb)
  ) into v_out;

  -- accountant-ledger: end
  return v_out;
end;
$function$;
revoke all on function app.accountant_ledger_full(uuid, uuid, uuid, date, date) from public, anon, authenticated, service_role;

create or replace function public.accountant_ledger(p_org uuid, p_contact uuid, p_company uuid, p_from date, p_to date, p_export boolean default false)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_gate     jsonb := app.accountant_gate(p_org, array['balances', 'documents', 'payments']);
  v_customer jsonb;
  v_out      jsonb;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not app.accountant_period_ok(p_from, p_to) then
    raise exception 'a ledger needs a period of at most ten years' using errcode = '22023', hint = 'accountant:period';
  end if;
  -- exactly one customer of this business: a company, or a contact (whose ledger holds its company's rows, as BAL-01)
  if (p_contact is null) = (p_company is null) then
    raise exception 'one customer' using errcode = '22023', hint = 'accountant:customer';
  end if;
  v_customer := app.accountant_customer(p_org, p_contact, null, p_company);
  if v_customer is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  v_out := app.accountant_ledger_full(p_org, p_contact, p_company, p_from, p_to);
  perform app.accountant_log(p_org, (v_gate ->> 'grant_id')::uuid, p_export,
    jsonb_build_object('list', 'ledger', 'customer_kind', v_customer ->> 'kind', 'customer_id', v_customer ->> 'id',
                       'from', p_from, 'to', p_to, 'rows', jsonb_array_length(coalesce(v_out -> 'lines', '[]'::jsonb))));
  return v_out || jsonb_build_object('found', true, 'customer', v_customer);
end;
$$;
revoke all on function public.accountant_ledger(uuid, uuid, uuid, date, date, boolean) from public, anon;
grant execute on function public.accountant_ledger(uuid, uuid, uuid, date, date, boolean) to authenticated;
