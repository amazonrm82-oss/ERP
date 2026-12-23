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
  -- owner (829) ב: the invitation email, through the queue under the member invitations' caps; its answer never fails the
  -- invitation (the owner's screen shows the email's state and offers to send it again)
  perform app.accountant_invite_email_queue(p_org, v_id);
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
                                          'reason', case when not coalesce(app.org_has_feature(o.id, 'accountant_access'), false) then 'plan'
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
  -- owner (831) א: only a deleted business refuses (reading is all the grant gives)
  select * into v_org from public.organizations o where o.id = v_row.organization_id;
  if v_org.id is null or v_org.deleted_at is not null then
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
  -- owner (831) א: only a deleted business ends the read; a business waiting for deletion, suspended or cancelled stays
  -- readable (as its owner keeps the role there); nothing here writes the business's data
  select * into v_org from public.organizations o where o.id = p_org;
  if v_org.id is null or v_org.deleted_at is not null then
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
    -- owner (830) ב: a contact's empty billing field takes its live company's value, as effectiveBilling() shows it on
    -- documents (the company's billing name, then the contact's own name; the company's tax id)
    select jsonb_build_object('kind', 'contact', 'id', c.id,
                              'name', coalesce(nullif(btrim(c.billing_name), ''), nullif(btrim(co.billing_name), ''), c.full_name),
                              'tax_id', coalesce(nullif(btrim(c.billing_tax_id), ''), nullif(btrim(co.tax_id), '')))
      into v_out
      from public.contacts c
      left join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id and co.deleted_at is null
     where c.organization_id = p_org and c.id = v_contact;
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
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'created_at', f.created_at)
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

-- ============================================================================
-- Owner (829) ב: the invitation email. One OPS-04 job kind, accountant.invite, payload {access_id, requested_by} only,
-- under the member invitation emails' caps (app.invitation_email_limits, counted in the same app.invitation_email_sends:
-- the grant's id stands in its invitation_id column, which has no foreign key, so an accountant invitation and a member
-- invitation to one address share its day). The composer re-checks everything on the job's live lease. No token: the
-- invitation is answered from /accountant by the signed-in, confirmed address it names.
-- ============================================================================
-- job_kinds: 021548's body plus accountant.invite; every other kind unchanged
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend', 'recurring.charge', 'email.forward', 'accountant.invite']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- job_payload_ok: 021559's body plus the accountant.invite branch; every other kind unchanged
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id',
                               'recurring_charge_id'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      -- SUB-08, owner (789) ב: the failed automatic charge a card-update notice to the customer is about (the sender re-reads it
      -- and fills the provider's stored page); collection only, to a contact, by email or SMS, with no files, rule, button, deal,
      -- sender check or other subject
      and (not (p_payload ? 'recurring_charge_id')
           or (jsonb_typeof(p_payload -> 'recurring_charge_id') = 'string'
               and (p_payload ->> 'recurring_charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id', 'signature_document_id',
                                           'collection_document_id', 'form_submission_id', 'review_request_id', 'punch_card_id',
                                           'meeting_id', 'quote_id', 'document_id'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      -- WA-03 outbound: a person's WhatsApp from a deal's card names the deal too
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      -- WA-03 outbound (owner (761) א): sent_by_user_id also names the person who sent a WhatsApp from a card
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') in ('sms', 'whatsapp'))
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WA-05 (owner (769) א): one inbound media item to download (its media row's id), nothing else
    when p_kind = 'whatsapp.media' then
      coalesce(
        coalesce((select bool_and(k = 'media_row_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'media_row_id') = 'string'
        and (p_payload ->> 'media_row_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-02 .. ADS-05 (owner (781) א): one conversion event to an ad platform (its row id), nothing else
    when p_kind = 'ads.event' then
      coalesce(
        coalesce((select bool_and(k = 'event_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'event_id') = 'string'
        and (p_payload ->> 'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-04 (owner (781) א): one day's spend pull of an ad account (its pull row id), nothing else
    when p_kind = 'ads.spend' then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- SUB-06 / SUB-07 (owner (780) א): one automatic charge of a recurring billing cycle (its charge row's id), or one hosted
    -- card page a person asked for (its setup request's id); exactly one of the two, nothing else
    when p_kind = 'recurring.charge' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and ((jsonb_typeof(p_payload -> 'charge_id') = 'string'
              and (p_payload ->> 'charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'setup_id') = 'string'
                 and (p_payload ->> 'setup_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    -- owner (783) א: a customer's stored reply (its public.messages id) and the person it is forwarded to, nothing else;
    -- owners (806) א, (807) ב: or the forward row's id and the person, exactly one of the two ids
    when p_kind = 'email.forward' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and ((jsonb_typeof(p_payload -> 'message_id') = 'string'
              and (p_payload ->> 'message_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'forward_id') = 'string'
                 and (p_payload ->> 'forward_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    -- CHN-03 (owner (829) ב): the accountant grant and the owner who invited, nothing else
    when p_kind = 'accountant.invite' then
      coalesce(
        coalesce((select bool_and(k in ('access_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'access_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'access_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- Queues one accountant.invite job for a pending grant. Answers queued | not_pending | unavailable (no worker sends the kind:
-- nothing queued) | rate (3 to this address in this business today, or 5 across businesses in 24 hours) | rate_business (100
-- for the business today) | rate_requester (100 by this person in 24 hours). Called only by the owner's invite and resend
-- (both check the owner first). Lock order: invitation_email_queue's: the requesting person, the address, the business's
-- sends, then the grant row.
create or replace function app.accountant_invite_email_queue(p_org uuid, p_id uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_row    public.accountant_access;
  v_day    date;
  v_limits record;
  v_job    uuid;
begin
  if v_uid is null or p_org is null or p_id is null then
    return 'not_pending';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invitation_email_requester:' || v_uid::text, 0));
  select a.email into v_email from public.accountant_access a where a.organization_id = p_org and a.id = p_id;
  if v_email is not null then
    perform pg_advisory_xact_lock(hashtextextended('invitation_email_address:' || lower(v_email), 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invitation_email_sends:' || p_org::text, 0));
  select * into v_row from public.accountant_access a where a.organization_id = p_org and a.id = p_id for update;
  if v_row.id is null or v_row.accepted_at is not null or v_row.revoked_at is not null or v_row.invite_expires_at <= now()
     or v_row.email is distinct from v_email then
    return 'not_pending';
  end if;
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'accountant.invite' and s.last_claimed_at > now() - interval '1 day') then
    return 'unavailable';
  end if;
  v_day := (now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))::date;
  select * into v_limits from app.invitation_email_limits();
  if (select count(*) from app.invitation_email_sends s
       where s.organization_id = p_org and s.email = v_row.email and s.day = v_day) >= v_limits.per_address then
    return 'rate';
  end if;
  if (select count(*) from app.invitation_email_sends s
       where s.email = v_row.email and s.requested_at > now() - interval '1 day') >= v_limits.per_address_all then
    return 'rate';
  end if;
  if (select count(*) from app.invitation_email_sends s where s.organization_id = p_org and s.day = v_day) >= v_limits.per_business then
    return 'rate_business';
  end if;
  if (select count(*) from app.invitation_email_sends s
       where s.requested_by = v_uid and s.requested_at > now() - interval '1 day') >= v_limits.per_requester then
    return 'rate_requester';
  end if;
  v_job := app.enqueue_job(p_org, 'accountant.invite',
             jsonb_build_object('access_id', v_row.id::text, 'requested_by', v_uid::text), now());
  insert into app.invitation_email_sends (organization_id, invitation_id, email, requested_by, day, job_id)
  values (p_org, v_row.id, v_row.email, v_uid, v_day, v_job);
  return 'queued';
end;
$$;
revoke all on function app.accountant_invite_email_queue(uuid, uuid) from public, anon, authenticated, service_role;

-- Sending the invitation email again: the business's owner, a writable business, a pending grant. {ok: true} or
-- {ok: false, reason: not_pending|unavailable|rate|rate_business|rate_requester}
create or replace function public.accountant_access_email(p_org uuid, p_id uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer text;
begin
  if p_org is null or app.membership_role(p_org) is distinct from 'owner' or not app.org_writable(p_org) then
    raise exception 'only the business''s owner invites an accountant' using errcode = '42501';
  end if;
  v_answer := app.accountant_invite_email_queue(p_org, p_id);
  if v_answer = 'queued' then
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', false, 'reason', v_answer);
end;
$$;
revoke all on function public.accountant_access_email(uuid, uuid) from public, anon;
grant execute on function public.accountant_access_email(uuid, uuid) to authenticated;

-- The pending grants' latest email, for the owner's screen (owners and admins): [{access_id, state, last_requested_at}],
-- state waiting | sent | failed (the latest send's job), none when no email was queued
create or replace function public.accountant_invite_email_status(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'access_id', a.id,
             'last_requested_at', l.requested_at,
             'state', case
                        when l.requested_at is null then 'none'
                        when j.status = 'done' then 'sent'
                        when j.status in ('dead', 'refused') or j.id is null then 'failed'
                        else 'waiting'
                      end)
             order by a.invited_at, a.id)
      from public.accountant_access a
      left join lateral (select s.requested_at, s.job_id from app.invitation_email_sends s
                          where s.organization_id = p_org and s.invitation_id = a.id
                          order by s.requested_at desc, s.id desc limit 1) l on true
      left join app.jobs j on j.id = l.job_id
     where a.organization_id = p_org and a.accepted_at is null and a.revoked_at is null and a.invite_expires_at > now()), '[]'::jsonb);
end;
$$;
revoke all on function public.accountant_invite_email_status(uuid) from public, anon;
grant execute on function public.accountant_invite_email_status(uuid) to authenticated;

-- The worker's composer: one function, service_role only, on the job's live lease. {refused: stale} on a lease that is not
-- this job's live one; {refused: <code>} when nothing may be sent (invalid, not_pending: accepted, revoked or gone; expired;
-- business_closed: not writable; inviter_gone: the person who asked is no longer the business's active owner; no_address).
-- Else {to, business_name, expires_at}: the invited address, the business's display name (the neutral "העסק" when it holds
-- a link, an "@" or a "://", as invitation_job_compose) and when the invitation ends.
create or replace function public.accountant_invite_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job  app.jobs;
  v_row  public.accountant_access;
  v_org  public.organizations;
  v_name text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'accountant.invite' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('accountant.invite', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_row from public.accountant_access a
   where a.organization_id = v_job.organization_id and a.id = (v_job.payload ->> 'access_id')::uuid
   for update;
  if v_row.id is null or v_row.accepted_at is not null or v_row.revoked_at is not null then
    return jsonb_build_object('refused', 'not_pending');
  end if;
  if v_row.invite_expires_at <= now() then
    return jsonb_build_object('refused', 'expired');
  end if;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or not app.org_writable(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = v_org.id and m.user_id = (v_job.payload ->> 'requested_by')::uuid
                    and m.status = 'active' and m.role = 'owner') then
    return jsonb_build_object('refused', 'inviter_gone');
  end if;
  if not app.email_address_ok(v_row.email) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  update app.invitation_email_sends s set composed_at = now() where s.job_id = v_job.id;
  v_name := case
              when v_org.name is null or btrim(v_org.name) = '' or position('@' in v_org.name) > 0 or position('://' in v_org.name) > 0
                   or coalesce(app.message_external_link(v_org.name, null, null), true) then 'העסק'
              else v_org.name
            end;
  return jsonb_build_object(
    'to', v_row.email,
    'business_name', v_name,
    'expires_at', to_char(v_row.invite_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
end;
$$;
revoke all on function public.accountant_invite_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.accountant_invite_compose(uuid, uuid) to service_role;

-- ============================================================================
-- Owner (828) ב: the accountant downloads a file attached to an accounting document. Two steps, so the database judges the
-- person's own session (aal2 included) and the service key only signs a path the database answered:
--   public.accountant_file_ticket(org, file), with the person's session: the gate, a confirmed file of a document of that
--     business; answers a one-time ticket good for 60 seconds (one per person, only its SHA-256 kept);
--   public.accountant_file(ticket, user), service_role only: takes the ticket once, judges the grant and the file again,
--     logs the download and answers only that file's path, name, type and SHA-256 (when the row has one).
-- ============================================================================
create table if not exists app.accountant_file_tickets (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  file_id         uuid not null,
  token_sha256    text not null,
  expires_at      timestamptz not null,
  used_at         timestamptz
);
create index if not exists accountant_file_tickets_org_idx on app.accountant_file_tickets (organization_id);
alter table app.accountant_file_tickets enable row level security;
revoke all on app.accountant_file_tickets from public, anon, authenticated, service_role;

create or replace function public.accountant_file_ticket(p_org uuid, p_file uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_gate  jsonb := app.accountant_gate(p_org, array['documents']);
  v_token text;
begin
  if v_gate ? 'reason' then
    return jsonb_build_object('allowed', false, 'reason', v_gate ->> 'reason');
  end if;
  if not exists (select 1 from public.files f
                   join public.accounting_documents d on d.organization_id = f.organization_id and d.id = f.accounting_document_id
                  where f.organization_id = p_org and f.id = p_file and f.unconfirmed_since is null) then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into app.accountant_file_tickets as t (user_id, organization_id, file_id, token_sha256, expires_at, used_at)
  values (auth.uid(), p_org, p_file, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now() + interval '60 seconds', null)
  on conflict (user_id) do update
    set organization_id = excluded.organization_id, file_id = excluded.file_id, token_sha256 = excluded.token_sha256,
        expires_at = excluded.expires_at, used_at = null;
  return jsonb_build_object('allowed', true, 'found', true, 'ticket', v_token);
end;
$$;
revoke all on function public.accountant_file_ticket(uuid, uuid) from public, anon;
grant execute on function public.accountant_file_ticket(uuid, uuid) to authenticated;

-- Answers null for anything but a live ticket of that person whose grant and file still hold. The download is logged as a
-- view of the document's customer record (record_views kind 'file', PRV-05's hourly cap; shown in personal_data_access_log),
-- or, for a document without one, as one accountant_view audit entry (ids only).
create or replace function public.accountant_file(p_ticket text, p_user uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ticket app.accountant_file_tickets;
  v_grant  uuid;
  v_file   public.files;
  v_doc    public.accounting_documents;
  v_type   text;
  v_id     uuid;
  v_hour   timestamptz := date_trunc('hour', now(), 'UTC');
begin
  if p_user is null or p_ticket is null or p_ticket !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  select * into v_ticket from app.accountant_file_tickets t
   where t.user_id = p_user and t.token_sha256 = encode(sha256(convert_to(p_ticket, 'UTF8')), 'hex')
   for update;
  if v_ticket.user_id is null or v_ticket.used_at is not null or v_ticket.expires_at <= now() then
    return null;
  end if;
  update app.accountant_file_tickets t set used_at = now() where t.user_id = p_user;
  -- the grant again: accepted, not revoked, a business not deleted, the plan keys
  select a.id into v_grant from public.accountant_access a
    join public.organizations o on o.id = a.organization_id and o.deleted_at is null
   where a.organization_id = v_ticket.organization_id and a.user_id = p_user and a.accepted_at is not null and a.revoked_at is null;
  if v_grant is null or not coalesce(app.org_has_feature(v_ticket.organization_id, 'accountant_access'), false)
     or not coalesce(app.org_has_feature(v_ticket.organization_id, 'documents'), false) then
    return null;
  end if;
  select * into v_file from public.files f
   where f.organization_id = v_ticket.organization_id and f.id = v_ticket.file_id and f.unconfirmed_since is null
     and f.accounting_document_id is not null;
  if v_file.id is null then
    return null;
  end if;
  select * into v_doc from public.accounting_documents d
   where d.organization_id = v_file.organization_id and d.id = v_file.accounting_document_id;
  if v_doc.id is null then
    return null;
  end if;
  if v_doc.contact_id is not null then
    v_type := 'contact'; v_id := v_doc.contact_id;
  elsif v_doc.deal_id is not null then
    v_type := 'deal'; v_id := v_doc.deal_id;
  elsif v_doc.company_id is not null then
    v_type := 'company'; v_id := v_doc.company_id;
  end if;
  if v_type is null then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (v_file.organization_id, p_user, 'accountant_view', 'accountant_access', v_grant,
            jsonb_build_object('list', 'file', 'file_id', v_file.id, 'document_id', v_doc.id, 'rows', 1));
  else
    update public.record_views v
       set views = v.views + 1, last_at = now()
     where v.organization_id = v_file.organization_id and v.user_id = p_user and v.hour = v_hour and v.kind = 'file'
       and v.entity_type = v_type and v.entity_id = v_id;
    if not found then
      if (select count(*) from public.record_views v
           where v.organization_id = v_file.organization_id and v.user_id = p_user and v.hour = v_hour and v.kind <> 'over_cap')
         >= app.record_view_hour_cap() then
        insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
        values (v_file.organization_id, p_user, null, null, 'over_cap', v_hour, false)
        on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
          do update set views = v.views + 1, last_at = now();
      else
        insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
        values (v_file.organization_id, p_user, v_type, v_id, 'file', v_hour, false)
        on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
          do update set views = v.views + 1, last_at = now();
      end if;
    end if;
  end if;
  update public.accountant_access a set last_used_at = now()
   where a.id = v_grant and (a.last_used_at is null or a.last_used_at < now() - interval '1 minute');
  return jsonb_build_object('path', v_file.storage_path, 'name', v_file.name, 'mime_type', v_file.mime_type, 'sha256', v_file.sha256);
end;
$$;
revoke all on function public.accountant_file(text, uuid) from public, anon, authenticated;
grant execute on function public.accountant_file(text, uuid) to service_role;

-- ============================================================================
-- Review of CHN-03 (finding 4): the privacy officer's access log (PRK-03) lists the accountant's reads and exports.
-- public.personal_data_access_log: 021416's body; only the closed audit action list gains accountant_view (kind view) and
-- accountant_export (kind export), entity accountant_access (a type filter, which names a record type, leaves them out).
-- A wider partial index carries the new list (the old audit_log_access_idx stays, unused by it).
-- ============================================================================
create index if not exists audit_log_access_v2_idx on public.audit_log (organization_id, created_at desc)
  where action in ('export', 'person_export', 'trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge', 'support_open',
                   'accountant_view', 'accountant_export');

create or replace function public.personal_data_access_log(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_user uuid default null,
  p_type text default null,
  p_kind text default null,
  p_offset integer default 0,
  p_limit integer default 50
) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 20000);
  v_take integer;
  v_items jsonb;
begin
  if auth.uid() is null or p_org is null
     or not (coalesce(app.is_admin(p_org), false) or coalesce(app.is_privacy_officer(p_org), false)) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '366 days' then
    raise exception 'the period must be up to 366 days' using errcode = 'P0001', hint = 'access_log:range';
  end if;
  if p_type is not null and p_type not in ('lead', 'contact', 'company', 'deal') then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  if p_kind is not null and p_kind not in ('view', 'export', 'delete') then
    raise exception 'unknown kind' using errcode = '22023';
  end if;
  v_take := v_offset + v_limit + 1;

  with views as (
    select x.* from (
      select 'view'::text as kind, v.kind as action, v.first_at as at, v.last_at, v.user_id,
             v.entity_type, v.entity_id, v.views, v.support, null::bigint as rows, v.id::text as tie
        from public.record_views v
       where v.organization_id = p_org
         -- the indexed hour bounds the read; first_at (within the row's hour) is the exact filter
         and v.hour >= date_trunc('hour', p_from, 'UTC') and v.hour < p_to
         and v.first_at >= p_from and v.first_at < p_to
         and (p_user is null or v.user_id = p_user)
         and (p_type is null or v.entity_type = p_type)
         and (p_kind is null or p_kind = 'view')
       -- the final key ('view' is the part's one kind); the hour leads so the index is read in order
       order by v.hour desc, v.first_at desc, v.entity_id nulls last, v.user_id nulls last, v.id::text
       limit v_take) x
  ),
  audit as (
    select y.* from (
      select case when a.action in ('export', 'person_export', 'accountant_export') then 'export'
                  when a.action in ('support_open', 'accountant_view') then 'view'
                  else 'delete' end as kind,
             a.action, a.created_at as at, a.created_at as last_at, a.actor_id as user_id,
             case a.entity_type when 'leads' then 'lead' when 'contacts' then 'contact'
                                when 'companies' then 'company' when 'deals' then 'deal' else a.entity_type end as entity_type,
             a.entity_id, null::integer as views, a.action = 'support_open' as support,
             case when jsonb_typeof(a.changes -> 'rows') = 'number' then (a.changes ->> 'rows')::bigint
                  when jsonb_typeof(a.changes -> 'count') = 'number' then (a.changes ->> 'count')::bigint end as rows,
             a.id::text as tie
        from public.audit_log a
       where a.organization_id = p_org
         and a.created_at >= p_from and a.created_at < p_to
         -- the index's predicate (audit_log_access_v2_idx, CHN-03), repeated so the planner proves it
         and a.action in ('export', 'person_export', 'trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge', 'support_open',
                          'accountant_view', 'accountant_export')
         and (a.action not in ('trash', 'delete') or a.entity_type in ('leads', 'contacts', 'companies', 'deals'))
         and (p_user is null or a.actor_id = p_user)
         and (p_kind is null
              or (p_kind = 'export' and a.action in ('export', 'person_export', 'accountant_export'))
              or (p_kind = 'view' and a.action in ('support_open', 'accountant_view'))
              or (p_kind = 'delete' and a.action in ('trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge')))
         and (p_type is null
              or a.entity_type = case p_type when 'lead' then 'leads' when 'contact' then 'contacts'
                                             when 'company' then 'companies' else 'deals' end)
       -- the final key: time, kind, record, person, then the entry's own id
       order by a.created_at desc,
                case when a.action in ('export', 'person_export', 'accountant_export') then 'export'
                     when a.action in ('support_open', 'accountant_view') then 'view' else 'delete' end,
                a.entity_id nulls last, a.actor_id nulls last, a.id::text
       limit v_take) y
  ),
  everything as (
    select * from views
    union all
    select * from audit
  ),
  page as (
    select * from everything e
     order by e.at desc, e.kind, e.entity_id nulls last, e.user_id nulls last, e.tie
     offset v_offset limit v_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', p.kind, 'action', p.action, 'at', p.at, 'last_at', p.last_at, 'user_id', p.user_id,
           'entity_type', p.entity_type, 'entity_id', p.entity_id, 'views', p.views, 'support', p.support, 'rows', p.rows)
           order by p.at desc, p.kind, p.entity_id nulls last, p.user_id nulls last, p.tie), '[]'::jsonb)
    into v_items
    from page p;

  return jsonb_build_object(
    'allowed', true,
    'items', case when jsonb_array_length(v_items) > v_limit
                  then (select jsonb_agg(x.value order by x.ordinality) from jsonb_array_elements(v_items) with ordinality x
                         where x.ordinality <= v_limit)
                  else v_items end,
    'more', jsonb_array_length(v_items) > v_limit);
end;
$$;
revoke all on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) from public, anon;
grant execute on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) to authenticated;
