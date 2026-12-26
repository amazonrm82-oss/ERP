-- =============================================================================
-- CNS-11: consents and unsubscribes report, the platform's alert and its hold on a business's customer sending
-- =============================================================================
-- Spec (SPEC-ADDITIONS, CNS-11, wave 5): a consents and unsubscribes report; an abnormal unsubscribe or complaint rate
-- alerts in the platform panel, and the platform may suspend a business's sending. Privacy: every plan, no plan key.
-- * public.report_consents(org, from, to) (security INVOKER, owners and admins; anyone else {allowed:false}): in the
--   business's zone, at most 366 days (hint report:days): consents recorded by channel, state and source (cancelling
--   entries and the entries they cancel left out), blocklist entries by channel and reason, unsubscribes (blocklist
--   entries the customer made: unsubscribe_link, sms_reply, whatsapp_reply), complaints (reason complaint), outbound
--   messages that went out (sent, delivered, read, unknown) per channel, and the unsubscribe rate per channel and in total
--   (null with nothing sent). RLS decides every count (owners and admins read all of these tables).
-- * app.platform_sending_holds (schema app, RLS on, no grants): one row per business the platform held. While held,
--   app.customer_sending_paused (the one rule every automatic customer sender asks, 021134's body plus the hold) is true,
--   so the queue, the composers and every chooser treat the business as paused. The business cannot lift it: its own
--   resume only clears its own pause. public.job_message_may_send (021697's body, CMP-02's campaign check kept, one line) reads the pause's start
--   through app.customer_sending_paused_since (the earlier of the business's pause and the hold), so a job is cancelled
--   once the hold has lasted more than 24 hours, as for a business's own pause ((52) ג).
-- * public.platform_set_sending_hold(org, held, reason) (the platform OWNER only, aal2 by app.require_platform; logged
--   sending_hold.set / sending_hold.release with the reason), public.platform_sending_hold(org) (staff, read).
-- * public.sending_hold_for(org) (a member learns whether it is held and since when; anyone else null): the banner.
-- * public.platform_consent_alerts(days) (owner, support, readonly; aal2; logged consents.alerts_read with the days only):
--   per business with an unsubscribe or a complaint in the last 7..90 days, counts only: messages sent, unsubscribes,
--   complaints, both rates and whether held; flagged by app.consent_alert_thresholds() (at least 100 sent and 2%
--   unsubscribes or 0.1% complaints, or 3 complaints whatever was sent). Never an address, a record or a name but the
--   business's.
-- Safe to run twice.

create table if not exists app.platform_sending_holds (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  held            boolean not null,
  reason          text not null check (char_length(reason) between 1 and 500),
  held_at         timestamptz,
  changed_by      uuid,
  changed_at      timestamptz not null default now()
);
alter table app.platform_sending_holds enable row level security;
revoke all on app.platform_sending_holds from public, anon, authenticated, service_role;

create or replace function app.platform_sending_held(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select h.held from app.platform_sending_holds h where h.organization_id = p_org), false)
$$;
revoke all on function app.platform_sending_held(uuid) from public, anon, authenticated, service_role;

-- 021134's body plus the platform's hold
create or replace function app.customer_sending_paused(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select p.paused from public.org_sending_pauses p where p.organization_id = p_org), false)
         or app.platform_sending_held(p_org)
$$;
revoke all on function app.customer_sending_paused(uuid) from public, anon, authenticated;

comment on function app.customer_sending_paused(uuid) is
  'HEB-09 / CNS-11: true while the business paused automatic sending to customers or the platform held it; every automatic customer-facing sender asks it first and sends nothing while true';

-- when the current pause began: the earlier of the business's own pause (while paused) and the platform's hold (while
-- held); null when neither holds
create or replace function app.customer_sending_paused_since(p_org uuid) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select least(
    (select p.paused_at from public.org_sending_pauses p where p.organization_id = p_org and p.paused),
    (select h.held_at from app.platform_sending_holds h where h.organization_id = p_org and h.held))
$$;
revoke all on function app.customer_sending_paused_since(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The send check (021697's body, the latest, with CMP-02's campaign check; only the pause's start changed)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_message_may_send(p_job uuid, p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs%rowtype;
  v_channel text;
  v_type text;
  v_record uuid;
  v_found boolean := false;
  v_email text;
  v_phone text;
  v_address text;
  v_suppressed boolean;
  v_blocked boolean;
  v_reason text;
  v_event_at timestamptz;
  v_paused_at timestamptz;
  v_pause public.org_sending_pauses%rowtype;
  v_open timestamptz;
  v_minute timestamptz;
  v_rate app.message_send_rate%rowtype;
  v_zone text;
  v_today date;
  v_marketing boolean;
  v_used_month integer;
  v_used_day integer;
  v_cap integer;
  v_cap_business integer;
  v_cap_plan integer;
  v_cap_day integer;
  v_wait timestamptz;
  v_hold app.message_cap_holds%rowtype;
  v_held boolean := false;
  -- SMS (owner (210) ב, scope (א2)): the plan's flag and month quota over every SMS to a customer
  v_sms_cap integer;
  v_sms_used integer;
  v_sms_counted boolean := false;
  -- SMS-06: the prepaid balance
  v_balance app.sms_balances;
  v_need integer;
  v_room boolean;
  -- CMP-02: a campaign's own refusal (app.campaign_job_refusal), judged before the counts
  v_campaign_refusal text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if not found or v_job.kind <> 'message.send' or v_job.status <> 'running'
     or p_lease is null or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('may_send', false, 'reason', 'stale');
  end if;

  v_channel := v_job.payload ->> 'channel';
  v_type := v_job.payload ->> 'message_type';
  if v_job.payload ? 'sender_check_id' then
    -- SMS-01b (owner (211) א): a sender-number check's code goes to the business's own phone the check holds, while the
    -- check is open (not verified, not expired, not dead)
    select true, null, k.phone into v_found, v_email, v_phone
      from app.sms_sender_checks k
     where k.organization_id = v_job.organization_id and k.id = (v_job.payload ->> 'sender_check_id')::uuid
       and k.verified_at is null and k.attempts < app.sms_sender_max_attempts() and k.created_at > now() - interval '1 hour';
  elsif v_job.payload ? 'lead_id' then
    v_record := (v_job.payload ->> 'lead_id')::uuid;
    select true, l.email, l.phone into v_found, v_email, v_phone
      from public.leads l
     where l.organization_id = v_job.organization_id and l.id = v_record and l.deleted_at is null;
  else
    v_record := (v_job.payload ->> 'contact_id')::uuid;
    select true, c.email, c.phone into v_found, v_email, v_phone
      from public.contacts c
     where c.organization_id = v_job.organization_id and c.id = v_record and c.deleted_at is null;
  end if;

  if v_job.payload ? 'event_at' then
    begin
      v_event_at := (v_job.payload ->> 'event_at')::timestamptz;
    exception when others then
      v_event_at := '-infinity';
    end;
  end if;

  -- RVW-105, owner (399) א: during ADM-03's 30-day deletion wait (and only then: deleted, suspended, cancelled and read-only
  -- are refused as before) the business is not writable, yet the message waits like HEB-09's pause instead of being refused
  if not app.org_writable(v_job.organization_id) and not app.org_deletion_waiting(v_job.organization_id) then
    v_reason := 'business_closed';
  elsif v_event_at is not null and v_event_at < now() then
    v_reason := 'event_passed';
  elsif app.org_deletion_waiting(v_job.organization_id) then
    -- uncounted, checked again in 15 minutes (sooner when the deletion is cancelled: trigger org_deletions_release_jobs);
    -- if the business is purged at the end of the 30 days the job goes with it (app.jobs cascades with the business)
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:org_deletion'
     where j.id = p_job;
    return jsonb_build_object('may_send', false, 'reason', 'org_deletion', 'retry', true);
  -- SMS-01b review (6): a sender check's code goes to the business's own phone, not a customer: HEB-09's pause does not hold it
  elsif not (v_job.payload ? 'sender_check_id') and app.customer_sending_paused(v_job.organization_id) then
    -- CNS-11: the pause started when the business paused or the platform held its sending, whichever is earlier
    v_paused_at := app.customer_sending_paused_since(v_job.organization_id);
    if coalesce(v_paused_at, now()) < now() - interval '24 hours' then
      v_reason := 'pause_expired';
    else
      -- (52) ג: wait for the business to resume; not refused, the attempt not counted
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = now() + interval '5 minutes', last_error = 'waiting:sending_paused'
       where j.id = p_job;
      -- the business's other message jobs already due wait with it, in one update (no attempt is counted: they were
      -- not claimed), so a paused business does not churn the queue one job at a time. Only jobs already due: a job
      -- due later is marked when its own time comes, so one due after the resume never carries the mark (review)
      -- (review 5) in id order, through the one batch move
      perform app.message_move_waiting(v_job.organization_id, p_job, now() + interval '5 minutes', 'sending_paused', null, 'pause');
      return jsonb_build_object('may_send', false, 'reason', 'sending_paused', 'retry', true);
    end if;
  end if;

  -- (52) ג after the resume: the business's latest pause lasted more than 24 hours and this job waited through it
  -- (it was told to wait, or it was made before the resume and due by its end) = cancelled, even when no check
  -- happened during the pause (worker down, hourly wake). A job made during the pause for a time after the resume
  -- never waited and is sent (review M-1). Only the latest pause is known: a re-pause before an older long pause's
  -- backlog drained forgets it (review L-a, accepted)
  if v_reason is null and not (v_job.payload ? 'sender_check_id') then
    select * into v_pause from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
    if found and not v_pause.paused and v_pause.paused_at is not null and v_pause.resumed_at is not null
       and v_pause.resumed_at - v_pause.paused_at > interval '24 hours'
       and (v_job.last_error = 'waiting:sending_paused'
            or (v_job.created_at <= v_pause.resumed_at and v_job.next_run_at <= v_pause.resumed_at)) then
      v_reason := 'pause_expired';
    end if;
  end if;

  -- CMP-02: a campaign's message goes only while its campaign is sending (or done), the key holds and its recipient row
  -- still names this job and this record
  if v_reason is null and v_job.payload ? 'campaign_id' then
    v_campaign_refusal := app.campaign_job_refusal(v_job);
  end if;

  if v_reason is not null then
    null;
  elsif not coalesce(v_found, false) then
    v_reason := 'record_gone';
  elsif v_campaign_refusal is not null then
    v_reason := v_campaign_refusal;
  else
    v_address := nullif(btrim(case when v_channel = 'email' then v_email else v_phone end), '');
    if v_address is null then
      v_reason := 'no_address';
    else
      if v_type = any (app.service_message_types()) then
        -- CNS-07, owner (73) א: a service message goes after an ordinary opt-out from marketing, never to an address on
        -- the blocklist or blocked by a privacy erasure (the address, business-wide; cannot check = refused)
        v_blocked := app.consent_service_blocked(v_job.organization_id, v_channel, v_address);
        if v_blocked is null then
          v_reason := 'consent_unknown';
        elsif v_blocked then
          v_reason := 'consent_blocked';
        end if;
      else
        -- marketing (every type not in the service list, or none): no opt-out, and a recorded grant for the channel
        v_suppressed := app.consent_suppressed(v_job.organization_id, v_channel, v_address);
        if v_suppressed is null then
          v_reason := 'consent_unknown';
        elsif v_suppressed then
          v_reason := 'consent_suppressed';
        elsif app.consent_granted(v_job.organization_id, v_channel, v_address) is not true then
          v_reason := 'consent_missing';
        end if;
      end if;
    end if;
  end if;

  if v_reason is null then
    -- MSG-06 (119)-(120): outside the business's sending hours the message waits for the window, uncounted; a verification
    -- code always goes, and a meeting reminder goes when its meeting starts before the window opens
    -- SPD-04 (120) ג: the window exemption is app.message_window_exempt (verification_code, instant_reply); the rates below
    -- keep app.message_always_sends (verification_code only, (136) ב)
    -- owner (768) ב: a WhatsApp free-text reply inside the customer's 24-hour window goes at once too
    if not app.message_window_exempt(v_type) and not app.whatsapp_reply_exempt(p_job) then
      v_open := app.message_window_open_at(v_job.organization_id, now());
      if v_open > now() and not (v_type = 'meeting_reminder' and v_event_at is not null and v_event_at < v_open) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = v_open, last_error = 'waiting:sending_hours'
         where j.id = p_job;
        -- the business's other due message jobs that would wait too (app.message_move_waiting 'hours': never a pause-marked
        -- one or one still covered by the latest long pause, never one that always goes, a meeting reminder or a cap waiter)
        perform app.message_move_waiting(v_job.organization_id, p_job, v_open, 'sending_hours', null, 'hours');
        return jsonb_build_object('may_send', false, 'reason', 'sending_hours', 'retry', true);
      end if;
    end if;

    -- MSG-06 (121) א: at most app.message_rate_per_minute(channel) a minute per business and channel; the row is the
    -- business's lock for the channel, so two workers never pass the limit together
    v_minute := date_trunc('minute', now());
    insert into app.message_send_rate (organization_id, channel, minute_start, sent)
    values (v_job.organization_id, v_channel, v_minute, 0)
    on conflict (organization_id, channel) do nothing;
    select * into v_rate from app.message_send_rate r
     where r.organization_id = v_job.organization_id and r.channel = v_channel for update;

    -- MSG-05 (122) ג, (123) ב, (125) ב: a marketing message over the month's cap (the business's, or the plan's email quota)
    -- or over the plan's daily email quota waits, uncounted; a service message is never held by them. A job counted on an
    -- earlier attempt (the provider failed, it is tried again) already holds its place
    v_marketing := not coalesce(v_type = any (app.service_message_types()), false);
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_job.organization_id;
    v_zone := coalesce(v_zone, 'Asia/Jerusalem');
    v_today := (now() at time zone v_zone)::date;
    if v_marketing then
      v_cap_business := app.message_business_cap(v_job.organization_id, v_channel);
      v_cap_plan := app.message_plan_cap(v_job.organization_id, v_channel, 'month');
      v_cap_day := app.message_plan_cap(v_job.organization_id, v_channel, 'day');
      v_cap := least(v_cap_business, v_cap_plan);
      select coalesce(sum(u.marketing), 0)::integer,
             coalesce(sum(u.marketing) filter (where u.day = v_today), 0)::integer
        into v_used_month, v_used_day
        from app.message_usage_days u
       where u.organization_id = v_job.organization_id and u.channel = v_channel
         and u.day >= date_trunc('month', v_today)::date and u.day <= v_today;
    end if;
    -- (135) ב: a full month's cap holds the business's channel until the cap is raised, also across a new month; the hold
    -- keeps the cap it filled at and is lifted only by a higher cap (or none)
    if v_marketing and not v_job.usage_counted then
      select * into v_hold from app.message_cap_holds h
       where h.organization_id = v_job.organization_id and h.channel = v_channel;
      v_held := found and v_hold.cleared_at is null;
      if v_held and (v_cap is null or v_cap > v_hold.held_cap) then
        update app.message_cap_holds h set cleared_at = now()
         where h.organization_id = v_job.organization_id and h.channel = v_channel;
        v_held := false;
      end if;
      if not v_held and v_cap is not null and v_used_month >= v_cap then
        insert into app.message_cap_holds (organization_id, channel, held_cap, held_at, cleared_at)
        values (v_job.organization_id, v_channel, v_cap, now(), null)
        on conflict (organization_id, channel) do update
          set held_cap = excluded.held_cap, held_at = excluded.held_at, cleared_at = null;
        v_held := true;
      end if;
    end if;
    if v_marketing and not v_job.usage_counted and (v_held or (v_cap_day is not null and v_used_day >= v_cap_day)) then
      if v_held then
        -- the cap is full: checked again every 15 minutes, so a raised cap lets it go (a new month does not)
        v_wait := now() + interval '15 minutes';
        v_reason := 'over_cap';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                       v_cap_plan is not null and v_cap_plan = v_cap, v_today);
      else
        -- the plan's daily email quota: the next day in the business's zone
        v_wait := greatest((v_today + 1)::timestamp at time zone v_zone, now() + interval '1 minute');
        v_reason := 'day_quota';
        perform app.message_cap_notify(v_job.organization_id, v_channel, 'day', v_used_day, v_cap_day, true, v_today);
      end if;
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_wait, last_error = 'waiting:' || v_reason, cap_wait = v_reason
       where j.id = p_job;
      -- the channel's other due marketing messages wait with it (app.message_move_waiting 'cap': never a pause-marked one,
      -- one still covered by the latest long pause, a service type or one already counted)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_wait, v_reason, v_channel, 'cap');
      return jsonb_build_object('may_send', false, 'reason', v_reason, 'retry', true);
    end if;
    -- SMS-06 (owner 18 November 2026, answers (437) א, (438) א): an SMS is paid from the business's prepaid balance of segments
    -- (app.sms_balances), never from a monthly plan quota any more. Every SMS to a customer (never the sender-number code)
    -- needs the plan's `sms` flag (the channel offered at all) and a balance loaded once and not cleared (else the channel is
    -- off). A marketing SMS goes only while the balance holds its segments; a service SMS (app.service_message_types) down to
    -- minus app.sms_service_overdraft() (50), which the next pack covers. The segments are the ones the composer counted on an
    -- earlier try (app.jobs.sms_segments), else 1: the composer charges the real count of the final text. Without room the job
    -- waits uncounted (15 minutes, cap_wait 'sms_balance', so the owners' cancel takes it too), and a job that has waited for
    -- the balance more than 24 hours is cancelled ('sms_balance_expired'). Read under the channel's rate row lock taken above.
    if v_channel = 'sms' and v_type is distinct from 'verification_code' and not v_job.usage_counted then
      if not coalesce(app.org_has_feature(v_job.organization_id, 'sms'), false) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '1 hour', last_error = 'waiting:sms_off', cap_wait = 'sms_off'
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_off', 'retry', true);
      end if;
      v_need := greatest(coalesce(v_job.sms_segments, 1), 1);
      select * into v_balance from app.sms_balances b where b.organization_id = v_job.organization_id;
      v_room := v_balance.organization_id is not null and v_balance.loaded_at is not null
                and v_balance.balance - v_need >= case when v_marketing then 0 else -app.sms_service_overdraft() end;
      if not v_room then
        if v_job.sms_balance_wait_since is not null and v_job.sms_balance_wait_since < now() - interval '24 hours' then
          update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                                last_error = 'refused:sms_balance_expired'
           where j.id = p_job;
          insert into app.job_cancel_counts (organization_id, reason, pending)
          values (v_job.organization_id, 'sms_balance_expired', 1)
          on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
          return jsonb_build_object('may_send', false, 'reason', 'sms_balance_expired');
        end if;
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = now() + interval '15 minutes', last_error = 'waiting:sms_balance',
                              cap_wait = 'sms_balance', sms_balance_wait_since = coalesce(j.sms_balance_wait_since, now())
         where j.id = p_job;
        return jsonb_build_object('may_send', false, 'reason', 'sms_balance', 'retry', true);
      end if;
      v_sms_counted := true;
    end if;
    -- (review 6) the cap no longer holds this job: it is not a cap waiter any more
    if v_job.cap_wait is not null then
      update app.jobs j set cap_wait = null where j.id = p_job;
    end if;
    -- (136) ב: a verification code never waits for a rate and uses none; every other message passes the business's rate,
    -- then (133) ג the system-wide rate of the channel
    if not app.message_always_sends(v_type) then
    if v_rate.minute_start = v_minute and v_rate.sent >= app.message_rate_per_minute(v_channel) then
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:rate'
       where j.id = p_job;
      -- the channel's other due marketing messages (app.message_move_waiting 'rate': never a service type, a pause-marked
      -- one, one still covered by the latest long pause or a cap waiter)
      perform app.message_move_waiting(v_job.organization_id, p_job, v_minute + interval '1 minute', 'rate', v_channel, 'rate');
      return jsonb_build_object('may_send', false, 'reason', 'rate', 'retry', true);
    end if;
    if not app.message_take_system_rate(v_channel, v_minute) then
      -- the whole system's minute is full for the channel: this job waits for the next minute, uncounted (other businesses'
      -- jobs are never moved from here)
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = v_minute + interval '1 minute', last_error = 'waiting:system_rate'
       where j.id = p_job;
      return jsonb_build_object('may_send', false, 'reason', 'system_rate', 'retry', true);
    end if;
    update app.message_send_rate r
       set minute_start = v_minute, sent = case when r.minute_start = v_minute then r.sent + 1 else 1 end
     where r.organization_id = v_job.organization_id and r.channel = v_channel;
    end if;

    -- MSG-05: the message is counted once, marketing or service, on the business's day; then the notices of the month's cap
    if not v_job.usage_counted then
      insert into app.message_usage_days (organization_id, channel, day, marketing, service)
      values (v_job.organization_id, v_channel, v_today, case when v_marketing then 1 else 0 end, case when v_marketing then 0 else 1 end)
      on conflict (organization_id, channel, day) do update
        set marketing = app.message_usage_days.marketing + excluded.marketing,
            service = app.message_usage_days.service + excluded.service;
      update app.jobs j set usage_counted = true where j.id = p_job;
      -- SMS-06: no monthly quota counter any more (app.sms_quota_months keeps its history); the composer charges the job's
      -- segments from the balance, only for a job this check passed (sms_metered). SMS-06 follow-up (item 4): the wait for
      -- the balance is NOT ended here: the composer may still find no room for the final text, and its wait then goes on
      -- from when it began; app.sms_balance_charge ends it when the charge is taken
      if v_sms_counted then
        update app.jobs j set sms_metered = true where j.id = p_job;
      end if;
      if v_marketing and v_cap is not null and v_cap > 0 then
        v_used_month := v_used_month + 1;
        if v_used_month >= v_cap then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'full', v_used_month, v_cap,
                                         v_cap_plan is not null and v_cap_plan = v_cap, v_today);
        elsif v_used_month::bigint * 5 >= v_cap::bigint * 4 then
          perform app.message_cap_notify(v_job.organization_id, v_channel, 'warn', v_used_month, v_cap, false, v_today);
        end if;
      end if;
    end if;

    -- MSG-03: this lease passed the check; finish_job records the message only for such an attempt
    update app.jobs j set send_checked_lease = p_lease where j.id = p_job;
    return jsonb_build_object('may_send', true);
  end if;
  update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                        last_error = 'refused:' || v_reason
   where j.id = p_job;
  insert into app.job_cancel_counts (organization_id, reason, pending)
  values (v_job.organization_id, v_reason, 1)
  on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
  return jsonb_build_object('may_send', false, 'reason', v_reason);
end;
$function$;
revoke all on function public.job_message_may_send(uuid, uuid) from public, anon, authenticated;
grant execute on function public.job_message_may_send(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The platform owner's hold, staff's read, a member's banner
-- ----------------------------------------------------------------------------
create or replace function public.platform_set_sending_hold(p_org uuid, p_held boolean, p_reason text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_current boolean;
begin
  -- the platform owner only (app.require_platform always lets the owner in)
  perform app.require_platform(array[]::text[]);
  if p_held is null or char_length(v_reason) not between 1 and 500 then
    raise exception 'a state and a reason (1..500) are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'organization not found' using errcode = 'P0002';
  end if;
  select h.held into v_current from app.platform_sending_holds h where h.organization_id = p_org for update;
  if v_current is null and p_held then
    insert into app.platform_sending_holds (organization_id, held, reason, held_at, changed_by)
    values (p_org, true, v_reason, now(), auth.uid())
    on conflict (organization_id) do nothing;
    if found then
      perform app.log_platform('sending_hold.set', p_org, jsonb_build_object('reason', v_reason));
      return jsonb_build_object('held', true, 'changed', true);
    end if;
    select h.held into v_current from app.platform_sending_holds h where h.organization_id = p_org for update;
  end if;
  if coalesce(v_current, false) = p_held then
    return jsonb_build_object('held', p_held, 'changed', false);
  end if;
  update app.platform_sending_holds
     set held = p_held, reason = v_reason, changed_by = auth.uid(), changed_at = now(),
         held_at = case when p_held then now() else held_at end
   where organization_id = p_org;
  perform app.log_platform(case when p_held then 'sending_hold.set' else 'sending_hold.release' end, p_org,
    jsonb_build_object('reason', v_reason));
  return jsonb_build_object('held', p_held, 'changed', true);
end;
$$;
revoke all on function public.platform_set_sending_hold(uuid, boolean, text) from public, anon;
grant execute on function public.platform_set_sending_hold(uuid, boolean, text) to authenticated;

create or replace function public.platform_sending_hold(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.platform_sending_holds;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select * into v_row from app.platform_sending_holds h where h.organization_id = p_org;
  if v_row.organization_id is null then
    return jsonb_build_object('held', false);
  end if;
  return jsonb_build_object('held', v_row.held, 'reason', v_row.reason, 'held_at', v_row.held_at, 'changed_at', v_row.changed_at);
end;
$$;
revoke all on function public.platform_sending_hold(uuid) from public, anon;
grant execute on function public.platform_sending_hold(uuid) to authenticated;

-- a member learns whether the platform holds the business's sending and since when (never the staff's reason or who);
-- anyone else gets null
create or replace function public.sending_hold_for(p_org uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case when app.is_member(p_org) then
    coalesce((select jsonb_build_object('held', true, 'since', h.held_at)
                from app.platform_sending_holds h where h.organization_id = p_org and h.held),
             jsonb_build_object('held', false))
  end
$$;
revoke all on function public.sending_hold_for(uuid) from public, anon;
grant execute on function public.sending_hold_for(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The business's report (security invoker: RLS decides every count)
-- ----------------------------------------------------------------------------
create or replace function public.report_consents(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_zone text;
  v_start timestamptz;
  v_end timestamptz;
  v_consents jsonb;
  v_blocklist jsonb;
  v_sent jsonb;
  v_channels jsonb;
  v_total_sent bigint;
  v_total_unsub bigint;
  v_total_complaints bigint;
begin
  if p_org is null or not app.is_admin(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'the period must be 1..367 days' using errcode = '22023', hint = 'report:days';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  v_start := p_from::timestamp at time zone v_zone;
  v_end := (p_to + 1)::timestamp at time zone v_zone;

  -- consents recorded in the period; a cancelling entry and an entry it cancelled are not counted
  select coalesce(jsonb_agg(jsonb_build_object('channel', x.channel, 'state', x.state, 'source', x.source, 'count', x.n)
                            order by x.channel, x.state, x.source), '[]'::jsonb)
    into v_consents
    from (select c.channel, c.state, c.source, count(*) as n
            from public.consents c
           where c.organization_id = p_org and c.created_at >= v_start and c.created_at < v_end
             and c.cancels is null
             and not exists (select 1 from public.consents x where x.organization_id = p_org and x.cancels = c.id)
           group by c.channel, c.state, c.source) x;

  select coalesce(jsonb_agg(jsonb_build_object('channel', x.channel, 'reason', x.reason, 'count', x.n)
                            order by x.channel, x.reason), '[]'::jsonb)
    into v_blocklist
    from (select b.channel, b.reason, count(*) as n
            from public.consent_blocklist b
           where b.organization_id = p_org and b.created_at >= v_start and b.created_at < v_end
           group by b.channel, b.reason) x;

  select coalesce(jsonb_object_agg(x.channel, x.n), '{}'::jsonb), coalesce(sum(x.n), 0)
    into v_sent, v_total_sent
    from (select m.channel, count(*) as n
            from public.messages m
           where m.organization_id = p_org and m.direction = 'outbound'
             and m.status in ('sent', 'delivered', 'read', 'unknown')
             and m.occurred_at >= v_start and m.occurred_at < v_end
           group by m.channel) x;

  select count(*) filter (where b.reason in ('unsubscribe_link', 'sms_reply', 'whatsapp_reply')),
         count(*) filter (where b.reason = 'complaint')
    into v_total_unsub, v_total_complaints
    from public.consent_blocklist b
   where b.organization_id = p_org and b.created_at >= v_start and b.created_at < v_end;

  -- per sending channel: what went out, the customers' unsubscribes on it (an email entry counts for email, a phone
  -- entry's channel as written; 'all' counts in the total only) and the rate
  select coalesce(jsonb_agg(jsonb_build_object(
           'channel', ch,
           'sent', coalesce((v_sent ->> ch)::bigint, 0),
           'unsubscribes', u.n,
           'complaints', u.c,
           'unsubscribe_rate', case when coalesce((v_sent ->> ch)::bigint, 0) > 0
                                    then round(u.n * 100.0 / (v_sent ->> ch)::bigint, 2) end) order by ch), '[]'::jsonb)
    into v_channels
    from unnest(array['email', 'sms', 'whatsapp']) as ch
    cross join lateral (
      select count(*) filter (where b.reason in ('unsubscribe_link', 'sms_reply', 'whatsapp_reply')) as n,
             count(*) filter (where b.reason = 'complaint') as c
        from public.consent_blocklist b
       where b.organization_id = p_org and b.created_at >= v_start and b.created_at < v_end and b.channel = ch) u;

  return jsonb_build_object(
    'allowed', true,
    'from', p_from,
    'to', p_to,
    'consents', v_consents,
    'blocklist', v_blocklist,
    'channels', v_channels,
    'totals', jsonb_build_object(
      'sent', v_total_sent,
      'unsubscribes', v_total_unsub,
      'complaints', v_total_complaints,
      'unsubscribe_rate', case when v_total_sent > 0 then round(v_total_unsub * 100.0 / v_total_sent, 2) end,
      'complaint_rate', case when v_total_sent > 0 then round(v_total_complaints * 100.0 / v_total_sent, 2) end));
end;
$$;
revoke all on function public.report_consents(uuid, date, date) from public, anon;
grant execute on function public.report_consents(uuid, date, date) to authenticated;

-- ----------------------------------------------------------------------------
-- The platform's alert
-- ----------------------------------------------------------------------------
-- the bar a business must pass to be flagged; percentages of the messages that went out
create or replace function app.consent_alert_thresholds() returns jsonb
language sql immutable
set search_path = ''
as $$
  select '{"min_sent": 100, "unsubscribe_rate": 2.0, "complaint_rate": 0.1, "min_complaints": 3}'::jsonb
$$;
revoke all on function app.consent_alert_thresholds() from public, anon, authenticated, service_role;

create or replace function public.platform_consent_alerts(p_days integer default 30) returns jsonb
language plpgsql stable security definer
set search_path = ''
set jit = off
as $$
declare
  v_days integer := coalesce(p_days, 30);
  v_since timestamptz;
  v_bar jsonb := app.consent_alert_thresholds();
  v_rows jsonb;
begin
  perform app.require_platform(array['support', 'readonly']);
  if v_days < 7 or v_days > 90 then
    raise exception 'days must be 7..90' using errcode = '22023';
  end if;
  v_since := now() - make_interval(days => v_days);
  perform app.log_platform('consents.alerts_read', null, jsonb_build_object('days', v_days));

  with drops as (
    select b.organization_id,
           count(*) filter (where b.reason in ('unsubscribe_link', 'sms_reply', 'whatsapp_reply')) as unsubscribes,
           count(*) filter (where b.reason = 'complaint') as complaints
      from public.consent_blocklist b
     where b.created_at >= v_since and b.reason in ('unsubscribe_link', 'sms_reply', 'whatsapp_reply', 'complaint')
     group by b.organization_id
  ), counted as (
    select d.organization_id, d.unsubscribes, d.complaints,
           (select count(*) from public.messages m
             where m.organization_id = d.organization_id and m.direction = 'outbound'
               and m.status in ('sent', 'delivered', 'read', 'unknown') and m.occurred_at >= v_since) as sent
      from drops d
  ), judged as (
    select c.*,
           case when c.sent > 0 then round(c.unsubscribes * 100.0 / c.sent, 2) end as unsubscribe_rate,
           case when c.sent > 0 then round(c.complaints * 100.0 / c.sent, 2) end as complaint_rate
      from counted c
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'organization_id', j.organization_id,
           'name', o.name,
           'sent', j.sent,
           'unsubscribes', j.unsubscribes,
           'complaints', j.complaints,
           'unsubscribe_rate', j.unsubscribe_rate,
           'complaint_rate', j.complaint_rate,
           'held', app.platform_sending_held(j.organization_id))
         order by j.complaints desc, j.unsubscribe_rate desc nulls last, j.organization_id), '[]'::jsonb)
    into v_rows
    from (select * from judged x
           where x.complaints >= (v_bar ->> 'min_complaints')::integer
              or (x.sent >= (v_bar ->> 'min_sent')::integer
                  and (x.unsubscribe_rate >= (v_bar ->> 'unsubscribe_rate')::numeric
                       or x.complaint_rate >= (v_bar ->> 'complaint_rate')::numeric))
           order by x.complaints desc, x.unsubscribe_rate desc nulls last
           limit 200) j
    join public.organizations o on o.id = j.organization_id;

  return jsonb_build_object('days', v_days, 'thresholds', v_bar, 'businesses', v_rows);
end;
$$;
revoke all on function public.platform_consent_alerts(integer) from public, anon;
grant execute on function public.platform_consent_alerts(integer) to authenticated;

notify pgrst, 'reload schema';
