-- =============================================================================
-- EML-07 (wave 5): a shared inbox of the business (like info@), received into the MSG-07 conversation inbox
-- =============================================================================
-- "תיבה משותפת (כמו info@) ורצפי אימיילים" (SPEC-ADDITIONS, wave 5). The sequences part is CMP-04's (built in another lane);
-- this file is the shared inbox only.
--
-- A NEW plan key `shared_inbox`, off in every plan and in app.plan_key_defaults() until the owner assigns it (owner (902) ב;
-- PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public.
--
-- No new service-key function and no new route: mail arrives through CAP-14's webhook (POST /api/email/inbound/<provider>) and
-- its two existing service_role functions. The address is a fourth local part on INBOUND_EMAIL_DOMAIN:
-- * inbox-<32 hex>   up to 3 per business (app.shared_inbox_max()), each with a label (1..40, e.g. "info", "שירות") and an
--                    assignment (none | round_robin, optionally within one team). Owners and admins of a writable business make,
--                    rename, switch on, switch off or replace one ("renew": a new address that replaces the old at once);
--                    making, editing, switching on and renewing need the key, switching off never does. Audited
--                    (`shared_inbox`, the inbox id, the label and the action; never the address). The plain local parts are
--                    kept server-only in app.shared_inboxes (RLS on, no grants), shown again only through
--                    public.shared_inboxes_list (owners/admins), like CAP-14's address.
-- * An email to it takes CAP-14's intake path exactly (public.email_inbound, 021562's body; only the lines marked EML-07
--   change): the sender is Reply-To when present, else From; a NEW sender becomes a lead through public.intake_submit with the
--   business's server-made email form (app.email_intake_form: source "אימייל", the usual distribution; with leads off the
--   contact path of intake); an EXISTING lead or contact gets the email only when the sender is proven (DMARC-aligned AND the
--   From: no Reply-To or one equal to From), else intake's repeat-inquiry path without the sender's text (RVW-206's rule).
--   The email is kept as an inbound public.messages row with public.email_messages, so the conversation inbox (MSG-07,
--   public.conversation_states) shows it. CAP-14's own switch (app.email_lead_intake_on) does not apply to inbox-; its key
--   `email_inbound` neither: inbox- needs `shared_inbox`. Business state: app.org_takes_leads (as intake).
-- * Assignment (app.shared_inbox_assign, definer, no grants, its own exception block: never fails the email): when the inbox
--   assigns round robin and the record's conversation has NO assignee, the next active non-viewer member (of the inbox's team
--   when one is set) after the inbox's last one, by user id, who may take the conversation (app.conversation_assignee_ok:
--   reads the record, live share, PRM-03 view scope) becomes the assignee, as the server, and gets MSG-07's bell notice of
--   kind `conversation_assigned` (the same title; never to nobody). A conversation that has an assignee keeps it.
-- * Replies go through the existing EML-02 card send from the inbox's conversation page (no new send path).
-- * Drops are CAP-14's counters (app.email_inbound_drop_days, logged nightly); the limits are CAP-14's (3,000 a minute, 120
--   per business; app.email_inbound_rate_take, redefined here only to accept the inbox- prefix).
-- * app.email_inbound_route (021515's body plus the inbox- branch, kind 'shared') and public.email_inbound_rate_take (021515's
--   body, the prefix only) are redefined here; public.email_inbound is 021562's body plus the EML-07 lines.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan until the owner assigns it
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "shared_inbox": false } },
  "basic": { "limits": {}, "features": { "shared_inbox": false } },
  "pro": { "limits": {}, "features": { "shared_inbox": false } },
  "business": { "limits": {}, "features": { "shared_inbox": false } }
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
   set features = jsonb_build_object('shared_inbox', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'shared_inbox');

-- app.plan_key_defaults: 021907's body (CHN-02's agency_reports, merged in after renumbering) plus "shared_inbox": false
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
    "shared_inbox": false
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
-- The inboxes (schema app, no grants; read only through the definers below)
-- ----------------------------------------------------------------------------
create table if not exists app.shared_inboxes (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  local_part       text not null unique,
  label            text not null,
  assign_mode      text not null default 'none',
  team_id          uuid,
  active           boolean not null default true,
  last_assigned_to uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint shared_inboxes_local_part check (local_part ~ '^inbox-[0-9a-f]{32}$'),
  constraint shared_inboxes_label check (char_length(btrim(label)) between 1 and 40 and label = btrim(label)
                                         and label !~ '[[:cntrl:]]'),
  constraint shared_inboxes_assign_mode check (assign_mode in ('none', 'round_robin')),
  constraint shared_inboxes_team_fk foreign key (organization_id, team_id)
    references public.teams (organization_id, id) on delete set null (team_id)
);
create index if not exists shared_inboxes_org_team_idx on app.shared_inboxes (organization_id, team_id);
alter table app.shared_inboxes enable row level security;
revoke all on app.shared_inboxes from public, anon, authenticated, service_role;

create or replace function app.shared_inbox_max() returns integer
language sql immutable
set search_path = ''
as $$ select 3 $$;
revoke all on function app.shared_inbox_max() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The screens (authenticated definers, owners and admins)
-- ----------------------------------------------------------------------------
-- {in_plan, max, items: [{id, label, active, local_part (only while active), assign_mode, team_id}]}
create or replace function public.shared_inboxes_list(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'in_plan', app.org_has_feature(p_org, 'shared_inbox'),
    'max', app.shared_inbox_max(),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'active', s.active,
                                          'local_part', case when s.active then s.local_part end,
                                          'assign_mode', s.assign_mode, 'team_id', s.team_id)
                       order by s.created_at, s.id)
        from app.shared_inboxes s where s.organization_id = p_org), '[]'::jsonb));
end;
$$;
revoke all on function public.shared_inboxes_list(uuid) from public, anon;
grant execute on function public.shared_inboxes_list(uuid) to authenticated;

-- Make an inbox (p_id null) or change its label and assignment. Owners and admins of a writable business with the key.
create or replace function public.shared_inbox_save(p_org uuid, p_id uuid, p_label text, p_assign_mode text, p_team uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_label text := btrim(coalesce(p_label, ''));
  v_id uuid;
  v_count integer;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not app.org_has_feature(p_org, 'shared_inbox') then
    raise exception 'the shared inbox is not included in this plan' using errcode = 'P0001', hint = 'feature:shared_inbox';
  end if;
  if char_length(v_label) not between 1 and 40 or v_label ~ '[[:cntrl:]]' then
    raise exception 'the inbox name is not valid' using errcode = 'P0001', hint = 'shared_inbox:label';
  end if;
  if p_assign_mode is null or p_assign_mode not in ('none', 'round_robin') then
    raise exception 'unknown assignment' using errcode = '22023';
  end if;
  if p_team is not null and not exists (select 1 from public.teams t where t.organization_id = p_org and t.id = p_team) then
    raise exception 'the team is not of this business' using errcode = 'P0001', hint = 'shared_inbox:team';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shared_inbox:' || p_org::text, 0));
  if p_id is null then
    select count(*) into v_count from app.shared_inboxes s where s.organization_id = p_org;
    if v_count >= app.shared_inbox_max() then
      raise exception 'the business has the most shared inboxes' using errcode = 'P0001', hint = 'shared_inbox:max';
    end if;
    insert into app.shared_inboxes (organization_id, local_part, label, assign_mode, team_id)
    values (p_org, 'inbox-' || encode(extensions.gen_random_bytes(16), 'hex'), v_label, p_assign_mode, p_team)
    returning id into v_id;
  else
    update app.shared_inboxes s
       set label = v_label, assign_mode = p_assign_mode, team_id = p_team, updated_at = now()
     where s.organization_id = p_org and s.id = p_id
    returning s.id into v_id;
    if v_id is null then
      raise exception 'no such inbox' using errcode = 'P0001', hint = 'shared_inbox:not_found';
    end if;
  end if;
  -- never the address in the audit log
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'shared_inbox', 'organizations', p_org,
          jsonb_build_object('action', case when p_id is null then 'created' else 'updated' end, 'inbox_id', v_id,
                             'label', v_label, 'assign_mode', p_assign_mode, 'team_id', p_team));
  return public.shared_inboxes_list(p_org);
end;
$$;
revoke all on function public.shared_inbox_save(uuid, uuid, text, text, uuid) from public, anon;
grant execute on function public.shared_inbox_save(uuid, uuid, text, text, uuid) to authenticated;

-- Switch an inbox on or off, or give it a new address that replaces the old one at once ('renew'). Owners and admins of a
-- writable business; on and renew need the key, switching off never does. Audited without the address.
create or replace function public.shared_inbox_set(p_org uuid, p_id uuid, p_action text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('on', 'off', 'renew') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_action <> 'off' and not app.org_has_feature(p_org, 'shared_inbox') then
    raise exception 'the shared inbox is not included in this plan' using errcode = 'P0001', hint = 'feature:shared_inbox';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shared_inbox:' || p_org::text, 0));
  update app.shared_inboxes s
     set active = (p_action <> 'off'),
         local_part = case when p_action = 'renew' then 'inbox-' || encode(extensions.gen_random_bytes(16), 'hex')
                           else s.local_part end,
         updated_at = now()
   where s.organization_id = p_org and s.id = p_id
  returning s.id into v_id;
  if v_id is null then
    raise exception 'no such inbox' using errcode = 'P0001', hint = 'shared_inbox:not_found';
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'shared_inbox', 'organizations', p_org, jsonb_build_object('action', p_action, 'inbox_id', v_id));
  return public.shared_inboxes_list(p_org);
end;
$$;
revoke all on function public.shared_inbox_set(uuid, uuid, text) from public, anon;
grant execute on function public.shared_inbox_set(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Assignment of a conversation that arrived at a shared inbox (definer, no grants; called only by public.email_inbound)
-- ----------------------------------------------------------------------------
create or replace function app.shared_inbox_assign(p_org uuid, p_local text, p_lead uuid, p_contact uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_inbox record;
  v_state uuid;
  v_user uuid;
  v_title text;
  v_code text;
begin
  begin
    -- the inbox row is the round robin's lock (two emails of one inbox take turns one after the other)
    select s.id, s.assign_mode, s.team_id, s.last_assigned_to into v_inbox
      from app.shared_inboxes s
     where s.organization_id = p_org and s.local_part = p_local and s.active
       for update;
    if not found or v_inbox.assign_mode <> 'round_robin' then
      return;
    end if;
    select cs.id into v_state from public.conversation_states cs
     where cs.organization_id = p_org and cs.assigned_to is null
       and ((p_lead is not null and cs.lead_id = p_lead) or (p_lead is null and cs.contact_id = p_contact));
    if v_state is null then
      -- no conversation, or it already has an assignee (kept)
      return;
    end if;
    select m.user_id into v_user
      from public.memberships m
     where m.organization_id = p_org and m.status = 'active' and m.role <> 'viewer'
       and (v_inbox.team_id is null or exists (
             select 1 from public.team_members tm
              where tm.organization_id = p_org and tm.team_id = v_inbox.team_id and tm.user_id = m.user_id))
       and app.conversation_assignee_ok(p_org, p_lead, p_contact, m.user_id)
     -- the next one after the inbox's last assignee, by user id, then from the start
     order by (v_inbox.last_assigned_to is not null and m.user_id <= v_inbox.last_assigned_to), m.user_id
     limit 1;
    if v_user is null then
      return;
    end if;
    update public.conversation_states cs set assigned_to = v_user
     where cs.organization_id = p_org and cs.id = v_state and cs.assigned_to is null;
    if not found then
      return;
    end if;
    update app.shared_inboxes s set last_assigned_to = v_user, updated_at = now()
     where s.organization_id = p_org and s.id = v_inbox.id;
    -- MSG-07's notice (its trigger answers a person's change only; this is the server's), the same title
    if p_lead is not null then
      select 'הוקצתה לך שיחה עם ליד: '
             || left(coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד'), 200)
        into v_title
        from public.leads l where l.organization_id = p_org and l.id = p_lead;
    else
      select 'הוקצתה לך שיחה עם איש קשר: ' || left(coalesce(nullif(btrim(c.full_name), ''), 'איש קשר'), 200)
        into v_title
        from public.contacts c where c.organization_id = p_org and c.id = p_contact;
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
      values (p_org, v_user, 'conversation_assigned', v_title,
              case when p_lead is not null then 'conversation_lead' else 'conversation_contact' end, coalesce(p_lead, p_contact));
    end if;
  exception when others then
    -- never fails the email: the conversation stays unassigned and a person assigns it
    get stacked diagnostics v_code = returned_sqlstate;
    raise warning 'shared inbox conversation not assigned (%): %', p_org, v_code;
  end;
end;
$$;
revoke all on function app.shared_inbox_assign(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The webhook's routing and limits: 021515's bodies plus the inbox- prefix
-- ----------------------------------------------------------------------------
create or replace function app.email_inbound_route(p_local_part text)
returns table (kind text, organization_id uuid, user_id uuid, job_id uuid, active boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
begin
  if v_local ~ '^(leads|bcc)-[0-9a-f]{32}$' then
    return query
      select a.kind, a.organization_id, a.user_id, null::uuid, a.active
        from app.email_inbound_addresses a where a.local_part = v_local;
  elsif v_local ~ '^inbox-[0-9a-f]{32}$' then
    -- EML-07: a shared inbox
    return query
      select 'shared'::text, s.organization_id, null::uuid, null::uuid, s.active
        from app.shared_inboxes s where s.local_part = v_local;
  elsif v_local ~ '^reply[+][0-9a-f]{32}$' then
    return query
      select 'reply'::text, t.organization_id, null::uuid, t.job_id, true
        from app.email_reply_tokens t
       where t.token_sha256 = encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex')
         -- a reply token lives 180 days from when it was made
         and t.created_at > now() - app.email_reply_token_lifetime();
  end if;
end;
$$;
revoke all on function app.email_inbound_route(text) from public, anon, authenticated, service_role;

create or replace function public.email_inbound_rate_take(p_local_part text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if p_local_part is null or lower(btrim(p_local_part)) !~ '^(leads-|bcc-|inbox-|reply[+])[0-9a-f]{32}$' then
    return jsonb_build_object('refused', 'input');
  end if;
  if not app.email_inbound_take('all', 1, 3000) then
    return jsonb_build_object('rate_limited', true);
  end if;
  select r.organization_id into v_org from app.email_inbound_route(p_local_part) r limit 1;
  if v_org is not null and not app.email_inbound_take('org:' || v_org::text, 1, 120) then
    return jsonb_build_object('rate_limited', true);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.email_inbound_rate_take(text) from public, anon, authenticated;
grant execute on function public.email_inbound_rate_take(text) to service_role;

-- ----------------------------------------------------------------------------
-- public.email_inbound: 021562's body plus the lines marked EML-07
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  -- owner (811) א: the record of the first BCC entry, named on every other entry of the same email
  v_first_lead uuid;
  v_first_contact uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  v_unstored := v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'email_inbound')
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  -- EML-07: a shared inbox (inbox-) has its own plan key and takes mail like intake (app.org_takes_leads)
  if not v_unstored and (not app.org_has_feature(v_route.organization_id,
                                                case when v_route.kind = 'shared' then 'shared_inbox' else 'email_inbound' end)
     or (v_route.kind in ('intake', 'shared') and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind not in ('intake', 'shared') and not app.org_writable(v_route.organization_id))) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind in ('intake', 'shared') then
      -- CAP-14 and EML-07 (the same rules): the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments)
                  -- owner (811) א: the files are kept once, on the first entry; every other entry of an email with attachments
                  -- names that entry and its record (server-written; the timeline links to it only for a reader of that record)
                  || case when v_first_activity is not null and coalesce(v_attachments, 0) > 0
                          then jsonb_build_object('attachments_on', jsonb_strip_nulls(jsonb_build_object(
                                 'activity_id', v_first_activity, 'lead_id', v_first_lead, 'contact_id', v_first_contact)))
                          else '{}'::jsonb end,
                v_at, v_route.user_id)
        returning id into v_activity;
        if v_first_activity is null then
          v_first_activity := v_activity;
          v_first_lead := v_rec.lead_id;
          v_first_contact := v_rec.contact_id;
        end if;
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'shared' then
      -- EML-07: the conversation goes to a member by the inbox's own assignment (its own exception block: never fails the email)
      perform app.shared_inbox_assign(v_route.organization_id, v_local, case when v_contact is null then v_lead end, v_contact);
    end if;
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';

notify pgrst, 'reload schema';
