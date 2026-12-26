-- =============================================================================
-- PKG-05: classes and group sessions (a meeting with a capacity, a roster, a waitlist and attendance)
-- =============================================================================
-- "שיעורים וסשנים קבוצתיים: פגישה עם קיבולת, רשימת משתתפים, רשימת המתנה, וסימון נוכחות שמוריד כניסה מכרטיסייה"
-- (SPEC-ADDITIONS, wave 5). A NEW plan key `group_classes`, off in every plan and in app.plan_key_defaults() until the owner
-- assigns it (PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public.
--
-- No public page, no service-key function, no job kind and no customer message (lead's choices, DECISIONS.md): staff enrol
-- people; customers are not told automatically.
-- * meetings.capacity (2..500, null = an ordinary meeting; insert and update grants): a class is a planned, non-block meeting
--   with no lead or contact of its own (constraint meetings_class_shape, NOT VALID here, validated in the next file, 021826). A
--   person setting or raising a capacity needs the key (hint feature:group_classes); lowering it below the people enrolled
--   is refused (hint class:capacity_below); turning a meeting with enrollments back into an ordinary one is refused (hint
--   class:has_enrollments).
-- * public.class_enrollments: one person (a lead or a contact, exactly one; FKs cascade) on one class (cascade). Status
--   enrolled | waitlisted | cancelled; attendance null | attended | absent (enrolled only). Read by whoever reads the class
--   meeting; written by whoever may edit it (app.meeting_editable) in a writable business, for a person they read; no
--   delete (a cancel is kept). Audited on insert and on a status or attendance change.
--   The definer trigger class_enrollments_check (outsider guard first, the class row locked FOR UPDATE, so two writers never
--   pass the capacity together) decides the status of a new enrollment: enrolled while there is room, else waitlisted;
--   a person may only cancel (from enrolled or waitlisted), move a waiting one up while there is room, and mark attendance
--   (enrolled only, once the class has started). One live enrollment per person and class (partial unique index).
-- * An enrolled person who cancels frees the place for the first one waiting (oldest first), who becomes enrolled at once
--   (server); the class's owner gets one `system` notice per move ("מקום התפנה בשיעור ..."). Nobody else is told.
-- * Attendance: attended uses one entry of the contact's punch card by PKG-02's choice (app.punch_card_for_meeting, 021823)
--   as a punch_card_uses row with enrollment_id and no meeting_id (class uses never touch PKG-02's one-use-per-meeting
--   index); unmarking or changing it gives the entry back ('meeting'). absent runs PKG-04's no-show action for that person
--   (meeting_policy_events.enrollment_id); a cancel at or after starts_at - late_hours runs the late-cancel action. The
--   policy's live events per enrollment end when attendance or status moves on.
-- * Conversion moves a lead's enrollments to its contact; a merge moves the duplicate's to the kept record (a clash with a
--   live enrollment of the kept record on the same class cancels the duplicate's); app.sample_untouched counts them.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "group_classes": false } },
  "basic": { "limits": {}, "features": { "group_classes": false } },
  "pro": { "limits": {}, "features": { "group_classes": false } },
  "business": { "limits": {}, "features": { "group_classes": false } }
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
   set features = jsonb_build_object('group_classes', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'group_classes');

-- app.plan_key_defaults: 021823's body plus "group_classes": false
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
    "booking_waitlist": false,
    "booking_deposits": false,
    "cancellation_policy": false,
    "group_classes": false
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
-- A class is a meeting with a capacity
-- ----------------------------------------------------------------------------
alter table public.meetings add column if not exists capacity integer;
alter table public.meetings drop constraint if exists meetings_capacity_range;
alter table public.meetings add constraint meetings_capacity_range
  check (capacity is null or capacity between 2 and 500) not valid;
alter table public.meetings drop constraint if exists meetings_class_shape;
alter table public.meetings add constraint meetings_class_shape
  check (capacity is null or (lead_id is null and contact_id is null and not is_block)) not valid;
grant insert (capacity), update (capacity) on public.meetings to authenticated;

-- ----------------------------------------------------------------------------
-- The roster
-- ----------------------------------------------------------------------------
create table if not exists public.class_enrollments (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  meeting_id         uuid not null,
  lead_id            uuid,
  contact_id         uuid,
  status             text not null default 'enrolled' check (status in ('enrolled', 'waitlisted', 'cancelled')),
  attendance         text check (attendance is null or attendance in ('attended', 'absent')),
  attended_at        timestamptz,
  punch_card_use_id  uuid,
  enrolled_by        uuid references auth.users (id) on delete set null,
  cancelled_at       timestamptz,
  cancelled_by       uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (organization_id, id),
  constraint class_enrollments_one_person check ((lead_id is null) <> (contact_id is null)),
  constraint class_enrollments_attendance_shape check (attendance is null or status = 'enrolled'),
  constraint class_enrollments_meeting_fk foreign key (organization_id, meeting_id)
    references public.meetings (organization_id, id) on delete cascade,
  constraint class_enrollments_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint class_enrollments_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint class_enrollments_use_fk foreign key (organization_id, punch_card_use_id)
    references public.punch_card_uses (organization_id, id) on delete set null (punch_card_use_id)
);
create index if not exists class_enrollments_meeting_idx on public.class_enrollments (organization_id, meeting_id, status, created_at);
create index if not exists class_enrollments_lead_idx on public.class_enrollments (organization_id, lead_id);
create index if not exists class_enrollments_contact_idx on public.class_enrollments (organization_id, contact_id);
create index if not exists class_enrollments_use_idx on public.class_enrollments (organization_id, punch_card_use_id);
create unique index if not exists class_enrollments_live_lead on public.class_enrollments (organization_id, meeting_id, lead_id)
  where status <> 'cancelled' and lead_id is not null;
create unique index if not exists class_enrollments_live_contact on public.class_enrollments (organization_id, meeting_id, contact_id)
  where status <> 'cancelled' and contact_id is not null;

alter table public.class_enrollments enable row level security;
revoke all on public.class_enrollments from anon, authenticated;
grant select on public.class_enrollments to authenticated;
grant insert (organization_id, meeting_id, lead_id, contact_id) on public.class_enrollments to authenticated;
grant update (status, attendance) on public.class_enrollments to authenticated;

comment on table public.class_enrollments is
  'PKG-05: a lead or contact on a class (a meeting with a capacity): enrolled, waitlisted or cancelled, and attendance.';

do $$
begin
  -- whoever reads the class reads its roster (the meeting's own select policy decides)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'class_enrollments' and policyname = 'class_enrollments_select') then
    create policy class_enrollments_select on public.class_enrollments for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.meetings m
                          where m.organization_id = class_enrollments.organization_id and m.id = class_enrollments.meeting_id));
  end if;
  -- whoever may edit the class enrols a person they read, in a writable business
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'class_enrollments' and policyname = 'class_enrollments_insert') then
    create policy class_enrollments_insert on public.class_enrollments for insert to authenticated
      with check (app.can_write(organization_id)
                  and exists (select 1 from public.meetings m
                               where m.organization_id = class_enrollments.organization_id and m.id = class_enrollments.meeting_id
                                 and app.meeting_editable(m.organization_id, m.id, m.owner_id, m.created_by, m.lead_id, m.contact_id, m.company_id, m.deal_id))
                  and (lead_id is null or exists (select 1 from public.leads l
                                                   where l.organization_id = class_enrollments.organization_id and l.id = class_enrollments.lead_id
                                                     and l.deleted_at is null))
                  and (contact_id is null or exists (select 1 from public.contacts c
                                                      where c.organization_id = class_enrollments.organization_id and c.id = class_enrollments.contact_id
                                                        and c.deleted_at is null)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'class_enrollments' and policyname = 'class_enrollments_update') then
    create policy class_enrollments_update on public.class_enrollments for update to authenticated
      using (app.can_write(organization_id)
             and exists (select 1 from public.meetings m
                          where m.organization_id = class_enrollments.organization_id and m.id = class_enrollments.meeting_id
                            and app.meeting_editable(m.organization_id, m.id, m.owner_id, m.created_by, m.lead_id, m.contact_id, m.company_id, m.deal_id)))
      with check (app.can_write(organization_id));
  end if;
end;
$$;

create or replace trigger class_enrollments_touch before insert or update on public.class_enrollments
  for each row execute function app.touch_row();
-- audited on insert, delete and a status or attendance change only: the FK's own set-null (an entry removed, also inside the
-- business's own cascade) writes no entry
create or replace trigger class_enrollments_audit after insert or delete or update of status, attendance on public.class_enrollments
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- An entry a class used, and a policy event about one enrollment
-- ----------------------------------------------------------------------------
alter table public.punch_card_uses add column if not exists enrollment_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'punch_card_uses_enrollment_fk') then
    alter table public.punch_card_uses add constraint punch_card_uses_enrollment_fk foreign key (organization_id, enrollment_id)
      references public.class_enrollments (organization_id, id) on delete set null (enrollment_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'meeting_policy_events_enrollment_fk') then
    alter table public.meeting_policy_events add constraint meeting_policy_events_enrollment_fk foreign key (organization_id, enrollment_id)
      references public.class_enrollments (organization_id, id) on delete cascade not valid;
  end if;
end;
$$;
create index if not exists punch_card_uses_enrollment_idx on public.punch_card_uses (organization_id, enrollment_id);
create unique index if not exists punch_card_uses_live_enrollment_idx on public.punch_card_uses (organization_id, enrollment_id)
  where returned_at is null and enrollment_id is not null;
create index if not exists meeting_policy_events_enrollment_idx on public.meeting_policy_events (organization_id, enrollment_id);
create unique index if not exists meeting_policy_events_live_enrollment on public.meeting_policy_events (organization_id, enrollment_id)
  where enrollment_id is not null and waived_at is null and ended_at is null;
-- ----------------------------------------------------------------------------
-- The capacity: the key to set or raise it; never below the people enrolled
-- ----------------------------------------------------------------------------
create or replace function app.meetings_class_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_enrolled integer;
begin
  if auth.uid() is null then
    return new;
  end if;
  -- outsider guard: RLS answers a person who may not write here (42501), before any plan is revealed
  if tg_op = 'INSERT' and not app.can_write(new.organization_id) then
    return new;
  end if;
  if new.capacity is not null and (tg_op = 'INSERT' or old.capacity is null or new.capacity > old.capacity)
     and not coalesce(app.org_has_feature(new.organization_id, 'group_classes'), false) then
    raise exception 'group classes are not in the plan' using errcode = 'P0001', hint = 'feature:group_classes';
  end if;
  if tg_op = 'UPDATE' and old.capacity is not null and new.capacity is distinct from old.capacity then
    if new.capacity is null and exists (select 1 from public.class_enrollments e
                                         where e.organization_id = new.organization_id and e.meeting_id = new.id
                                           and e.status <> 'cancelled') then
      raise exception 'the class has people on it' using errcode = 'P0001', hint = 'class:has_enrollments';
    end if;
    select count(*) into v_enrolled from public.class_enrollments e
     where e.organization_id = new.organization_id and e.meeting_id = new.id and e.status = 'enrolled';
    if new.capacity is not null and new.capacity < v_enrolled then
      raise exception 'the capacity is below the people enrolled' using errcode = 'P0001', hint = 'class:capacity_below', detail = v_enrolled::text;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.meetings_class_check() from public, anon, authenticated, service_role;

create or replace trigger meetings_class_check before insert or update of capacity on public.meetings
  for each row execute function app.meetings_class_check();

-- ----------------------------------------------------------------------------
-- An enrollment: the status a new one gets, and what a person may change
-- ----------------------------------------------------------------------------
create or replace function app.class_enrollments_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_meeting public.meetings;
  v_enrolled integer;
begin
  if tg_op = 'INSERT' then
    -- outsider guard: RLS answers a person who may not write here (42501)
    if auth.uid() is not null and not app.can_write(new.organization_id) then
      return new;
    end if;
    select * into v_meeting from public.meetings m
     where m.organization_id = new.organization_id and m.id = new.meeting_id for update;
    if v_meeting.id is null or v_meeting.capacity is null then
      raise exception 'not a class' using errcode = 'P0001', hint = 'class:not_class';
    end if;
    if not coalesce(app.org_has_feature(new.organization_id, 'group_classes'), false) then
      raise exception 'group classes are not in the plan' using errcode = 'P0001', hint = 'feature:group_classes';
    end if;
    if v_meeting.status <> 'planned' or v_meeting.ends_at <= now() then
      raise exception 'the class is closed' using errcode = 'P0001', hint = 'class:closed';
    end if;
    select count(*) into v_enrolled from public.class_enrollments e
     where e.organization_id = new.organization_id and e.meeting_id = new.meeting_id and e.status = 'enrolled';
    new.status := case when v_enrolled < v_meeting.capacity then 'enrolled' else 'waitlisted' end;
    new.attendance := null;
    new.attended_at := null;
    new.punch_card_use_id := null;
    new.cancelled_at := null;
    new.cancelled_by := null;
    new.enrolled_by := auth.uid();
    return new;
  end if;

  -- a server write (conversion, merge, a place handed to the next one waiting) is never judged here
  if auth.uid() is null or pg_trigger_depth() > 1 then
    return new;
  end if;
  if old.status = 'cancelled' and (new.status, new.attendance) is distinct from (old.status, old.attendance) then
    raise exception 'the enrollment was cancelled' using errcode = 'P0001', hint = 'class:cancelled';
  end if;
  select * into v_meeting from public.meetings m
   where m.organization_id = new.organization_id and m.id = new.meeting_id for update;
  if new.status is distinct from old.status then
    if new.status = 'cancelled' then
      new.cancelled_at := now();
      new.cancelled_by := auth.uid();
      new.attendance := null;
      new.attended_at := null;
    elsif old.status = 'waitlisted' and new.status = 'enrolled' then
      select count(*) into v_enrolled from public.class_enrollments e
       where e.organization_id = new.organization_id and e.meeting_id = new.meeting_id and e.status = 'enrolled';
      if v_enrolled >= v_meeting.capacity then
        raise exception 'the class is full' using errcode = 'P0001', hint = 'class:full';
      end if;
    else
      raise exception 'not a status a person sets' using errcode = 'P0001', hint = 'class:status';
    end if;
  end if;
  if new.attendance is distinct from old.attendance and new.status <> 'cancelled' then
    if new.status <> 'enrolled' then
      raise exception 'attendance is for people enrolled' using errcode = 'P0001', hint = 'class:status';
    end if;
    if v_meeting.status = 'cancelled' or v_meeting.starts_at > now() then
      raise exception 'the class has not started' using errcode = 'P0001', hint = 'class:not_started';
    end if;
    new.attended_at := case when new.attendance is null then null else now() end;
  end if;
  return new;
end;
$$;
revoke all on function app.class_enrollments_check() from public, anon, authenticated, service_role;

create or replace trigger class_enrollments_check before insert or update on public.class_enrollments
  for each row execute function app.class_enrollments_check();

-- ----------------------------------------------------------------------------
-- PKG-04's policy for one enrollment (late cancel or no-show)
-- ----------------------------------------------------------------------------
create or replace function app.enrollment_cancellation_policy(p_enrollment public.class_enrollments, p_meeting public.meetings, p_kind text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_policy public.cancellation_policies := app.cancellation_policy_of(p_enrollment.organization_id);
  v_action text;
  v_card uuid;
  v_use uuid;
  v_task uuid;
  v_note text;
  v_zone text;
  v_when text;
begin
  if v_policy.id is null or not app.org_writable(p_enrollment.organization_id) then
    return;
  end if;
  v_action := case when p_kind = 'no_show' then v_policy.no_show_action else v_policy.late_cancel_action end;
  if v_action = 'none' or exists (select 1 from public.meeting_policy_events e
                                   where e.organization_id = p_enrollment.organization_id and e.enrollment_id = p_enrollment.id
                                     and e.waived_at is null and e.ended_at is null) then
    return;
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_enrollment.organization_id));
  v_when := to_char(p_meeting.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI');
  if v_action = 'use_entry' then
    v_card := app.punch_card_for_meeting(p_enrollment.organization_id, p_enrollment.contact_id, p_meeting.meeting_type_id, p_meeting.starts_at);
    if v_card is not null then
      insert into public.punch_card_uses (organization_id, card_id, meeting_id, enrollment_id, used_on, policy_kind)
      values (p_enrollment.organization_id, v_card, null, p_enrollment.id, (p_meeting.starts_at at time zone v_zone)::date, p_kind)
      returning id into v_use;
    else
      v_note := case when p_enrollment.contact_id is null then 'no_person' else 'no_card' end;
    end if;
  else
    v_task := app.cancellation_policy_task(p_enrollment.organization_id, p_meeting.owner_id, p_enrollment.contact_id, p_enrollment.lead_id,
                case when p_kind = 'no_show' then 'דמי אי-הגעה: ' else 'דמי ביטול מאוחר: ' end || app.policy_amount_text(v_policy.fee_agorot),
                'השיעור "' || left(p_meeting.title, 200) || '" מ-' || v_when
                  || case when p_kind = 'no_show' then ': הלקוח לא הגיע' else ': הלקוח ביטל מאוחר' end
                  || '. לפי מדיניות הביטול של העסק יש לגבות דמי ביטול.');
  end if;
  insert into public.meeting_policy_events (organization_id, meeting_id, enrollment_id, kind, action, contact_id, lead_id,
                                            punch_card_use_id, fee_agorot, task_id, note)
  values (p_enrollment.organization_id, p_meeting.id, p_enrollment.id, p_kind, v_action, p_enrollment.contact_id, p_enrollment.lead_id,
          v_use, case when v_action = 'fee' then v_policy.fee_agorot end, v_task, v_note);
end;
$$;
revoke all on function app.enrollment_cancellation_policy(public.class_enrollments, public.meetings, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- After a change: the entry an attendance used, the policy, and the next one waiting
-- ----------------------------------------------------------------------------
create or replace function app.class_enrollments_after() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_meeting public.meetings;
  v_event public.meeting_policy_events;
  v_policy public.cancellation_policies;
  v_card uuid;
  v_use uuid;
  v_next public.class_enrollments;
  v_zone text;
begin
  select * into v_meeting from public.meetings m where m.organization_id = new.organization_id and m.id = new.meeting_id;
  if v_meeting.id is null then
    return null;
  end if;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = new.organization_id));

  -- what the old attendance did ends first (the entry back, the live policy event over)
  if new.attendance is distinct from old.attendance or (new.status = 'cancelled' and old.status <> 'cancelled') then
    if old.attendance = 'attended' and old.punch_card_use_id is not null then
      update public.punch_card_uses u set returned_at = now(), returned_by = auth.uid(), return_kind = 'meeting'
       where u.organization_id = old.organization_id and u.id = old.punch_card_use_id and u.returned_at is null;
      if new.punch_card_use_id is not distinct from old.punch_card_use_id then
        update public.class_enrollments e set punch_card_use_id = null where e.organization_id = new.organization_id and e.id = new.id;
      end if;
    end if;
    for v_event in select * from public.meeting_policy_events e
                    where e.organization_id = new.organization_id and e.enrollment_id = new.id
                      and e.waived_at is null and e.ended_at is null loop
      perform app.meeting_policy_event_end(v_event, null);
    end loop;
  end if;

  -- attended: one entry of the contact's card (PKG-02's choice), while the business holds punch cards
  if new.attendance = 'attended' and old.attendance is distinct from 'attended' and new.contact_id is not null
     and coalesce(app.org_has_feature(new.organization_id, 'punch_cards'), false) then
    v_card := app.punch_card_for_meeting(new.organization_id, new.contact_id, v_meeting.meeting_type_id, v_meeting.starts_at);
    if v_card is not null then
      insert into public.punch_card_uses (organization_id, card_id, meeting_id, enrollment_id, used_on)
      values (new.organization_id, v_card, null, new.id, (v_meeting.starts_at at time zone v_zone)::date)
      returning id into v_use;
      update public.class_enrollments e set punch_card_use_id = v_use where e.organization_id = new.organization_id and e.id = new.id;
    end if;
  end if;

  -- a person's own change runs the cancellation policy (never a conversion or a merge)
  if pg_trigger_depth() = 1 then
    if new.attendance = 'absent' and old.attendance is distinct from 'absent' then
      perform app.enrollment_cancellation_policy(new, v_meeting, 'no_show');
    elsif new.status = 'cancelled' and old.status = 'enrolled' then
      v_policy := app.cancellation_policy_of(new.organization_id);
      if v_policy.id is not null and now() >= v_meeting.starts_at - make_interval(hours => v_policy.late_hours) then
        perform app.enrollment_cancellation_policy(new, v_meeting, 'late_cancel');
      end if;
    end if;
  end if;

  -- an enrolled place freed: the first one waiting (oldest first) takes it, while the class is still ahead
  if new.status = 'cancelled' and old.status = 'enrolled' and v_meeting.status = 'planned' and v_meeting.ends_at > now() then
    select * into v_next from public.class_enrollments e
     where e.organization_id = new.organization_id and e.meeting_id = new.meeting_id and e.status = 'waitlisted'
     order by e.created_at, e.id
     limit 1
     for update;
    if v_next.id is not null
       and (select count(*) from public.class_enrollments e
             where e.organization_id = new.organization_id and e.meeting_id = new.meeting_id and e.status = 'enrolled') < v_meeting.capacity then
      update public.class_enrollments e set status = 'enrolled' where e.organization_id = v_next.organization_id and e.id = v_next.id;
      if v_meeting.owner_id is not null and exists (select 1 from public.memberships m
                                                     where m.organization_id = new.organization_id and m.user_id = v_meeting.owner_id
                                                       and m.status = 'active') then
        insert into public.notifications (organization_id, user_id, type, title, body)
        values (new.organization_id, v_meeting.owner_id, 'system', 'מקום התפנה בשיעור',
                left('בשיעור "' || v_meeting.title || '" מ-' || to_char(v_meeting.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI')
                     || ' התפנה מקום, והממתין הראשון ברשימת ההמתנה נרשם במקומו. אפשר להודיע לו מהשיעור.', 1000));
      end if;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.class_enrollments_after() from public, anon, authenticated, service_role;

create or replace trigger class_enrollments_after after update of status, attendance on public.class_enrollments
  for each row execute function app.class_enrollments_after();

-- ----------------------------------------------------------------------------
-- Conversion and merge
-- ----------------------------------------------------------------------------
create or replace function app.leads_class_enrollments_convert() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- a clash (the contact is already on the same class) cancels the lead's enrollment
  update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
   where e.organization_id = new.organization_id and e.lead_id = new.id and e.status <> 'cancelled'
     and exists (select 1 from public.class_enrollments c
                  where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                    and c.contact_id = new.converted_contact_id and c.status <> 'cancelled');
  update public.class_enrollments e set lead_id = null, contact_id = new.converted_contact_id
   where e.organization_id = new.organization_id and e.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.leads_class_enrollments_convert() from public, anon, authenticated, service_role;

create or replace trigger leads_class_enrollments_convert after update of converted_contact_id on public.leads
  for each row
  when (new.converted_contact_id is not null and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_class_enrollments_convert();

create or replace function app.merge_class_enrollments() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
     where e.organization_id = new.organization_id and e.contact_id = v_merged and e.status <> 'cancelled'
       and exists (select 1 from public.class_enrollments c
                    where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                      and c.contact_id = new.contact_id and c.status <> 'cancelled');
    update public.class_enrollments e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
     where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status <> 'cancelled'
       and exists (select 1 from public.class_enrollments c
                    where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                      and c.lead_id = new.lead_id and c.status <> 'cancelled');
    update public.class_enrollments e set lead_id = new.lead_id
     where e.organization_id = new.organization_id and e.lead_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_class_enrollments() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_class_enrollments after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id')
  execute function app.merge_class_enrollments();

-- ----------------------------------------------------------------------------
-- Whether the caller may edit a class (the meetings_update rule, under the caller's own RLS); the screen asks it
-- ----------------------------------------------------------------------------
create or replace function public.class_editable(p_org uuid, p_meeting uuid) returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select coalesce((select app.meeting_editable(m.organization_id, m.id, m.owner_id, m.created_by, m.lead_id, m.contact_id, m.company_id, m.deal_id)
                     from public.meetings m
                    where m.organization_id = p_org and m.id = p_meeting and m.capacity is not null), false)
$$;
revoke all on function public.class_editable(uuid, uuid) from public, anon;
grant execute on function public.class_editable(uuid, uuid) to authenticated;

-- app.sample_untouched: 021821's body plus the PKG-05 enrollment lines
CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- PKG-05: a class enrollment of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;
notify pgrst, 'reload schema';
