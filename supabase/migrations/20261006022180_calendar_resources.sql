-- =============================================================================
-- CAL-17 (wave 6): resources, rooms and equipment that a meeting books (owner (902) ב: the plan key exists, off in every
-- plan until the owner assigns it)
-- =============================================================================
-- * Plan key `calendar_resources` (flag): off in every sold plan, in every other plan and in app.plan_key_defaults()
--   (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts). public.plans_public is NOT redefined: the
--   capability stays built: false in PLAN_CAPABILITIES until the owner assigns it to plans (then a migration adds it to the
--   landing list).
-- * public.calendar_resources: a managed list of the business's rooms and equipment (name 1..80 unique ignoring case, kind
--   room|equipment, is_active, position). Members read; owners and admins of a writable business write (column grants);
--   at most 50 per business (hint calendar_resources:max, under an advisory lock); audited. Definer check trigger
--   calendar_resources_check (outsider guard first): adding, changing or switching on needs the key (hint
--   feature:calendar_resources); switching off and removing never do. No defaults are seeded: rooms and equipment are
--   physical and particular to each business, and the key is off everywhere, so seeding every business would only add rows
--   nobody can use (lead's choice; the settings page shows an empty state that explains what a resource is).
-- * public.meeting_resources: one resource held by one meeting (unique per meeting and resource). Composite FKs cascade
--   with the meeting and with the resource (removing a resource frees its meetings; the audit keeps the history). Read by
--   whoever reads the meeting (the meetings policy, as meeting_participants); added and removed by whoever may edit the
--   meeting (app.can_edit_meeting, the meeting_participants rule). No update. Audited.
-- * One meeting at a time: a planned meeting (status 'planned', not a block) that holds a resource may not overlap another
--   planned meeting holding it. The overlap is CAL-05/CAL-08's rule (src/features/meetings/conflicts.ts): a meeting may
--   not fall into the other's time plus its own buffers, nor its own time plus its buffers on the other; two buffers may
--   overlap each other (the meeting's own buffer columns, CAL-10). Judged in the database under an advisory lock per
--   resource (app.meeting_resource_clash, definer, no grants), so two writers cannot both pass:
--     - trigger meeting_resources_check (before insert; a caller who may not edit the meeting gets RLS's answer first; the meeting row FOR SHARE, then the resource lock): the key (feature:calendar_resources), an
--       active resource (meeting_resource:inactive), never on a block (meeting_resource:block), the clash
--       (meeting_resource:taken, DETAIL = the clashing meeting's start, no title);
--     - trigger meetings_resources_recheck (after update of starts_at, ends_at, status, buffers or the meeting type, whose
--       buffers app.meetings_buffers copies; only while the meeting is
--       planned and one of them changed): every resource it holds, locked in id order, judged again (meeting_resource:taken).
--   A cancelled, held or no-show meeting and a block hold nothing, so they free the resource; a meeting that returns to
--   planned is judged again. Judged for every writer (server writes too): a booking can never double-book a room.
-- * public.calendar_resources_for_meeting(org, starts, ends, before, after, exclude): the form's picker (definer, members;
--   answers enabled (the key), and each active resource plus the resources the excluded meeting holds, with taken (a
--   boolean only: never which meeting holds it) and held).
-- * public.create_meeting_series: 021772's body plus one optional field, `resource_ids` in p_meeting (an array of ids),
--   inserted per meeting right after it is made, so every occurrence is judged by the same trigger and the series is all
--   or nothing. Still security invoker.
-- Accepted: the check reads other meetings in read committed (every statement sees what committed before the lock was
--   taken); under repeatable read or serializable two writers could both pass (no caller runs so).
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan until the owner assigns it
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "calendar_resources": false } },
  "basic": { "limits": {}, "features": { "calendar_resources": false } },
  "pro": { "limits": {}, "features": { "calendar_resources": false } },
  "business": { "limits": {}, "features": { "calendar_resources": false } }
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
   set features = jsonb_build_object('calendar_resources', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'calendar_resources');

-- app.plan_key_defaults: _custom_objects.sql's body plus "calendar_resources": false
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
    "calendar_resources": false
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
-- The resources (managed list)
-- ----------------------------------------------------------------------------
create table if not exists public.calendar_resources (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  kind             text not null default 'room' check (kind in ('room', 'equipment')),
  position         integer not null default 0,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id)
);

comment on table public.calendar_resources is
  'CAL-17: the business''s rooms and equipment that a meeting books (managed list; one planned meeting at a time)';

create unique index if not exists calendar_resources_name_idx on public.calendar_resources (organization_id, lower(name));
create index if not exists calendar_resources_org_idx on public.calendar_resources (organization_id, position);

alter table public.calendar_resources enable row level security;
revoke all on public.calendar_resources from anon, authenticated;
grant select, delete on public.calendar_resources to authenticated;
grant insert (organization_id, name, kind, position, is_active) on public.calendar_resources to authenticated;
grant update (name, kind, position, is_active) on public.calendar_resources to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'calendar_resources' and policyname = 'calendar_resources_select') then
    create policy calendar_resources_select on public.calendar_resources for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'calendar_resources' and policyname = 'calendar_resources_insert') then
    create policy calendar_resources_insert on public.calendar_resources for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'calendar_resources' and policyname = 'calendar_resources_update') then
    create policy calendar_resources_update on public.calendar_resources for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'calendar_resources' and policyname = 'calendar_resources_delete') then
    create policy calendar_resources_delete on public.calendar_resources for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger calendar_resources_touch before insert or update on public.calendar_resources
  for each row execute function app.touch_row();
create or replace trigger calendar_resources_audit after insert or update or delete on public.calendar_resources
  for each row execute function app.audit_row();

-- The key (never for switching off) and the cap of 50 (outsider guard first: a non-admin gets RLS's plain answer)
create or replace function app.calendar_resources_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null
     and not (tg_op = 'UPDATE' and new.is_active = false
              and (new.name, new.kind, new.position) is not distinct from (old.name, old.kind, old.position))
     and not coalesce(app.org_has_feature(new.organization_id, 'calendar_resources'), false) then
    raise exception 'resources are not in the plan' using errcode = 'P0001', hint = 'feature:calendar_resources';
  end if;
  if tg_op = 'INSERT' then
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('calendar_resources:' || new.organization_id::text, 0));
    if (select count(*) from public.calendar_resources r where r.organization_id = new.organization_id) >= 50 then
      raise exception 'too many resources' using errcode = 'P0001', hint = 'calendar_resources:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.calendar_resources_check() from public, anon, authenticated, service_role;
create or replace trigger calendar_resources_check before insert or update on public.calendar_resources
  for each row execute function app.calendar_resources_check();

-- ----------------------------------------------------------------------------
-- The meeting's resources
-- ----------------------------------------------------------------------------
create table if not exists public.meeting_resources (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  meeting_id       uuid not null,
  resource_id      uuid not null,
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint meeting_resources_once unique (meeting_id, resource_id),
  constraint meeting_resources_meeting_fk foreign key (organization_id, meeting_id)
    references public.meetings (organization_id, id) on delete cascade,
  constraint meeting_resources_resource_fk foreign key (organization_id, resource_id)
    references public.calendar_resources (organization_id, id) on delete cascade
);

comment on table public.meeting_resources is
  'CAL-17: a resource (room or equipment) a meeting holds; a planned meeting holds it alone for its time and buffers';

create index if not exists meeting_resources_meeting_idx on public.meeting_resources (organization_id, meeting_id);
create index if not exists meeting_resources_resource_idx on public.meeting_resources (organization_id, resource_id);

alter table public.meeting_resources enable row level security;
revoke all on public.meeting_resources from anon, authenticated;
grant select, delete on public.meeting_resources to authenticated;
grant insert (organization_id, meeting_id, resource_id) on public.meeting_resources to authenticated;

do $$
begin
  -- the sub-select runs under the caller's meetings policy: see the meeting, see what it holds
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'meeting_resources' and policyname = 'meeting_resources_select') then
    create policy meeting_resources_select on public.meeting_resources for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.meetings m
                         where m.organization_id = meeting_resources.organization_id
                           and m.id = meeting_resources.meeting_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'meeting_resources' and policyname = 'meeting_resources_insert') then
    create policy meeting_resources_insert on public.meeting_resources for insert to authenticated
      with check (app.is_member(organization_id) and app.org_writable(organization_id)
                  and app.can_edit_meeting(organization_id, meeting_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'meeting_resources' and policyname = 'meeting_resources_delete') then
    create policy meeting_resources_delete on public.meeting_resources for delete to authenticated
      using (app.is_member(organization_id) and app.org_writable(organization_id)
             and app.can_edit_meeting(organization_id, meeting_id));
  end if;
end;
$$;

create or replace trigger meeting_resources_touch before insert or update on public.meeting_resources
  for each row execute function app.touch_row();
create or replace trigger meeting_resources_audit after insert or update or delete on public.meeting_resources
  for each row execute function app.audit_row();

-- The first planned meeting (other than p_meeting) that holds the resource and overlaps the given time, by CAL-05's rule:
-- neither meeting's own time may fall into the other's time plus its buffers (two buffers may overlap). Null = free.
-- The caller holds the resource's advisory lock. No grants: called only by the triggers and the picker below.
create or replace function app.meeting_resource_clash(
  p_org uuid, p_resource uuid, p_meeting uuid,
  p_starts timestamptz, p_ends timestamptz, p_before integer, p_after integer
) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select m.starts_at
    from public.meeting_resources mr
    join public.meetings m on m.organization_id = mr.organization_id and m.id = mr.meeting_id
   where mr.organization_id = p_org
     and mr.resource_id = p_resource
     and (p_meeting is null or mr.meeting_id <> p_meeting)
     and m.status = 'planned'
     and not m.is_block
     -- a window the rule can never reach beyond (buffers are at most 240 minutes each). The lookup goes through
     -- meeting_resources_resource_idx and each meeting's primary key; the window is a filter that keeps the rule honest,
     -- not an index bound
     and m.starts_at < p_ends + interval '480 minutes'
     and m.ends_at > p_starts - interval '480 minutes'
     and (   (m.starts_at < p_ends + make_interval(mins => coalesce(p_after, 0))
              and m.ends_at > p_starts - make_interval(mins => coalesce(p_before, 0)))
          or (p_starts < m.ends_at + make_interval(mins => m.buffer_after_minutes)
              and p_ends > m.starts_at - make_interval(mins => m.buffer_before_minutes)))
   order by m.starts_at, m.id
   limit 1
$$;
revoke all on function app.meeting_resource_clash(uuid, uuid, uuid, timestamptz, timestamptz, integer, integer)
  from public, anon, authenticated, service_role;

create or replace function app.meeting_resource_lock(p_resource uuid) returns void
language sql volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('meeting_resource:' || p_resource::text, 0))
$$;
revoke all on function app.meeting_resource_lock(uuid) from public, anon, authenticated, service_role;

-- A new link: the key, an active resource, not a block, and free for the meeting's time (outsider guard first)
create or replace function app.meeting_resources_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_meeting record;
  v_active boolean;
  v_clash timestamptz;
begin
  -- a writer who may not edit the meeting (an outsider too) is refused by RLS (plain 42501) right after; answering here would
  -- tell them about the business, or that the resource is taken and when. Server writes (no auth.uid()) are always judged.
  -- WARNING: a future definer path that inserts links while a user's JWT is set returns here unjudged: it must check the clash itself
  if auth.uid() is not null and not app.can_edit_meeting(new.organization_id, new.meeting_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'calendar_resources'), false) then
    raise exception 'resources are not in the plan' using errcode = 'P0001', hint = 'feature:calendar_resources';
  end if;
  select r.is_active into v_active
    from public.calendar_resources r where r.organization_id = new.organization_id and r.id = new.resource_id;
  if v_active is distinct from true then
    raise exception 'the resource is not available' using errcode = 'P0001', hint = 'meeting_resource:inactive';
  end if;
  -- lock order: the meeting row first (for share: a concurrent move or re-plan of this meeting waits for this link, and its
  -- recheck then sees it; this read sees the move once it committed), then the resource, as app.meetings_resources_recheck
  select m.status, m.is_block, m.starts_at, m.ends_at, m.buffer_before_minutes, m.buffer_after_minutes into v_meeting
    from public.meetings m where m.organization_id = new.organization_id and m.id = new.meeting_id
    for share;
  if not found then
    -- the composite foreign key answers
    return new;
  end if;
  if v_meeting.is_block then
    raise exception 'blocked time holds no resource' using errcode = 'P0001', hint = 'meeting_resource:block';
  end if;
  if v_meeting.status = 'planned' then
    perform app.meeting_resource_lock(new.resource_id);
    v_clash := app.meeting_resource_clash(new.organization_id, new.resource_id, new.meeting_id,
                                          v_meeting.starts_at, v_meeting.ends_at,
                                          v_meeting.buffer_before_minutes, v_meeting.buffer_after_minutes);
    if v_clash is not null then
      raise exception 'the resource is taken at that time' using errcode = 'P0001', hint = 'meeting_resource:taken',
        detail = to_char(v_clash at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"');
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.meeting_resources_check() from public, anon, authenticated, service_role;
create or replace trigger meeting_resources_check before insert on public.meeting_resources
  for each row execute function app.meeting_resources_check();

-- A moved, re-planned or re-buffered meeting: every resource it holds, judged again (for every writer)
create or replace function app.meetings_resources_recheck() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_resource uuid;
  v_clash timestamptz;
begin
  for v_resource in
    select mr.resource_id from public.meeting_resources mr
     where mr.organization_id = new.organization_id and mr.meeting_id = new.id
     order by mr.resource_id
  loop
    perform app.meeting_resource_lock(v_resource);
    v_clash := app.meeting_resource_clash(new.organization_id, v_resource, new.id, new.starts_at, new.ends_at,
                                          new.buffer_before_minutes, new.buffer_after_minutes);
    if v_clash is not null then
      raise exception 'the resource is taken at that time' using errcode = 'P0001', hint = 'meeting_resource:taken',
        detail = to_char(v_clash at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"');
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function app.meetings_resources_recheck() from public, anon, authenticated, service_role;
create or replace trigger meetings_resources_recheck
  after update of starts_at, ends_at, status, buffer_before_minutes, buffer_after_minutes, meeting_type_id on public.meetings
  for each row
  when (new.status = 'planned' and not new.is_block
        and (old.starts_at is distinct from new.starts_at or old.ends_at is distinct from new.ends_at
             or old.status is distinct from new.status
             or old.buffer_before_minutes is distinct from new.buffer_before_minutes
             or old.buffer_after_minutes is distinct from new.buffer_after_minutes))
  execute function app.meetings_resources_recheck();

-- ----------------------------------------------------------------------------
-- The form's picker: which resources are free for the asked time (a boolean only, never which meeting holds it)
-- ----------------------------------------------------------------------------
create or replace function public.calendar_resources_for_meeting(
  p_org uuid,
  p_starts timestamptz,
  p_ends timestamptz,
  p_before integer default 0,
  p_after integer default 0,
  p_exclude uuid default null
) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_starts is null or p_ends is null or p_ends <= p_starts or p_ends - p_starts > interval '14 days'
     or coalesce(p_before, 0) not between 0 and 240 or coalesce(p_after, 0) not between 0 and 240 then
    raise exception 'invalid time' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'enabled', coalesce(app.org_has_feature(p_org, 'calendar_resources'), false),
    'resources', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id, 'name', r.name, 'kind', r.kind, 'is_active', r.is_active,
               'held', h.resource_id is not null,
               'taken', app.meeting_resource_clash(p_org, r.id, p_exclude, p_starts, p_ends, p_before, p_after) is not null)
             order by r.position, lower(r.name), r.id)
        from public.calendar_resources r
        left join public.meeting_resources h
          on h.organization_id = r.organization_id and h.resource_id = r.id
         and p_exclude is not null and h.meeting_id = p_exclude
         -- the excluded meeting's own resources only when the caller reads that meeting
         and app.can_edit_meeting(p_org, p_exclude)
       where r.organization_id = p_org
         and (r.is_active or h.resource_id is not null)
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.calendar_resources_for_meeting(uuid, timestamptz, timestamptz, integer, integer, uuid) from public, anon;
grant execute on function public.calendar_resources_for_meeting(uuid, timestamptz, timestamptz, integer, integer, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.create_meeting_series: 021772's body plus `resource_ids` (each meeting's links, judged per occurrence)
-- ----------------------------------------------------------------------------
create or replace function public.create_meeting_series(
  p_org uuid,
  p_meeting jsonb,
  p_times jsonb,
  p_participants uuid[] default '{}'
) returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_series uuid := gen_random_uuid();
  v_ids uuid[] := '{}';
  v_id uuid;
  v_time jsonb;
  v_index integer := 0;
  v_start timestamptz;
  v_end timestamptz;
  v_prev timestamptz;
  v_user uuid;
  v_block boolean;
  v_owner uuid;
  v_capacity integer;
  v_resources uuid[] := '{}';
  v_resource uuid;
begin
  -- invoker on purpose: RLS, column grants and the meetings triggers judge every row
  if p_org is null or p_meeting is null or jsonb_typeof(p_meeting) <> 'object'
     or p_times is null or jsonb_typeof(p_times) <> 'array'
     or jsonb_array_length(p_times) not between 2 and 52
     or cardinality(coalesce(p_participants, '{}')) > 50 then
    raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
  end if;
  -- GAP-07: a series of blocks, and an organizer named by the caller (both optional)
  begin
    v_block := coalesce((p_meeting ->> 'is_block')::boolean, false);
    v_owner := (p_meeting ->> 'owner_id')::uuid;
    -- PKG-05 (964) ב: a class's capacity, copied to every meeting of the series
    v_capacity := (p_meeting ->> 'capacity')::integer;
    -- CAL-17: the resources every meeting of the series books (optional; at most 50)
    if p_meeting ? 'resource_ids' and jsonb_typeof(p_meeting -> 'resource_ids') <> 'null' then
      select coalesce(array_agg(distinct value::uuid), '{}') into v_resources
        from jsonb_array_elements_text(p_meeting -> 'resource_ids');
    end if;
  exception when others then
    raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
  end;
  if cardinality(v_resources) > 50 then
    raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
  end if;
  -- a block is one person's own time: nobody takes part in it
  if v_block and cardinality(coalesce(p_participants, '{}')) > 0 then
    raise exception 'a block has no participants' using errcode = '22023', hint = 'meeting_series:block_participants';
  end if;

  for v_time in select value from jsonb_array_elements(p_times) loop
    v_index := v_index + 1;
    begin
      v_start := (v_time ->> 'starts_at')::timestamptz;
      v_end := (v_time ->> 'ends_at')::timestamptz;
    exception when others then
      raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
    end;
    if v_start is null or v_end is null or (v_prev is not null and v_start <= v_prev) then
      raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
    end if;
    v_prev := v_start;

    insert into public.meetings (
      organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at, location, video_url, description,
      reminder_minutes, lead_id, contact_id, company_id, deal_id, series_id, series_index,
      buffer_before_minutes, buffer_after_minutes, is_block, owner_id, capacity)
    values (
      p_org,
      p_meeting ->> 'title',
      coalesce(p_meeting ->> 'meeting_type', 'in_person'),
      (p_meeting ->> 'meeting_type_id')::uuid,
      v_start, v_end,
      p_meeting ->> 'location',
      p_meeting ->> 'video_url',
      p_meeting ->> 'description',
      (p_meeting ->> 'reminder_minutes')::integer,
      (p_meeting ->> 'lead_id')::uuid,
      (p_meeting ->> 'contact_id')::uuid,
      (p_meeting ->> 'company_id')::uuid,
      (p_meeting ->> 'deal_id')::uuid,
      v_series, v_index,
      -- CAL-10: absent = the type's (trigger meetings_buffers)
      (p_meeting ->> 'buffer_before_minutes')::integer,
      (p_meeting ->> 'buffer_after_minutes')::integer,
      v_block,
      -- null = the writer (app.default_owner); a named one is judged by meetings_check_owner
      v_owner,
      -- null = an ordinary meeting; a class's capacity is judged per meeting by the meetings' own rules (the key, the range)
      v_capacity)
    returning id into v_id;
    v_ids := v_ids || v_id;

    -- CAL-17: each occurrence books its resources, judged by meeting_resources_check (RLS, the key, the clash)
    foreach v_resource in array v_resources loop
      insert into public.meeting_resources (organization_id, meeting_id, resource_id)
      values (p_org, v_id, v_resource);
    end loop;
  end loop;

  -- participants after every meeting exists, so the one notice can say how many there are
  perform set_config('app.meeting_series_creating', v_series::text, true);
  foreach v_id in array v_ids loop
    foreach v_user in array coalesce(p_participants, '{}') loop
      insert into public.meeting_participants (organization_id, meeting_id, user_id)
      values (p_org, v_id, v_user)
      on conflict (meeting_id, user_id) do nothing;
    end loop;
  end loop;
  perform set_config('app.meeting_series_creating', '', true);

  return jsonb_build_object('series_id', v_series, 'ids', to_jsonb(v_ids));
end;
$$;
revoke all on function public.create_meeting_series(uuid, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function public.create_meeting_series(uuid, jsonb, jsonb, uuid[]) to authenticated;

notify pgrst, 'reload schema';
