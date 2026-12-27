-- =============================================================================
-- CMP-02 follow-up, owner's answer (946) ב of 27 December 2026: campaigns go at half the channel's rate
-- =============================================================================
-- (946) ב: a campaign's messages go slower than the queue's own rate, so the business's meeting reminders and other service
-- messages are never stuck behind a campaign. claim_jobs already claims a business's due service messages first (RVW-76,
-- 021599: jobs_service_due_idx); this file makes sure a campaign never takes the business's whole minute either:
--
-- * app.campaign_send_rate (schema app, RLS on, no grants; one row per business and channel, as app.message_send_rate) counts
--   the business's campaign messages of the current minute; app.campaign_rate_per_minute(channel) is half the channel's rate
--   (email 30, SMS 15, WhatsApp 10 a minute; = CAMPAIGN_RATE_PER_MINUTE in src/features/campaigns/model.ts).
-- * public.job_message_may_send (021707's body, test 284's pin): a job naming a campaign (payload campaign_id), after every
--   earlier check and right before the business's own rate, takes the business's campaign row (after the business's rate
--   row, the same order on every path); over the campaign rate the job waits for the next minute, uncounted ('waiting:
--   campaign_rate'), and app.campaign_rate_wait moves the business's other due campaign messages of the channel with it
--   (at most 500, id order, skip locked; never a job a pause holds or marked, never one that waited through a finished
--   long pause or platform hold (app.message_move_waiting's 021707 exclusions), never a cap waiter), so they do not churn the
--   queue one claim at a time. A campaign message that passes counts in the business's rate (60/30/20) AND the campaign's,
--   so at least half of every minute is left for every other message. Every other line unchanged.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create table if not exists app.campaign_send_rate (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  channel          text not null,
  minute_start     timestamptz not null,
  sent             integer not null default 0 check (sent >= 0),
  primary key (organization_id, channel),
  constraint campaign_send_rate_channel check (channel in ('email', 'sms', 'whatsapp'))
);
alter table app.campaign_send_rate enable row level security;
revoke all on app.campaign_send_rate from public, anon, authenticated, service_role;
comment on table app.campaign_send_rate is
  'CMP-02 (946) ב: the business''s campaign messages of the current minute per channel (half the channel''s rate)';

-- half the channel's rate (app.message_rate_per_minute: 60/30/20)
create or replace function app.campaign_rate_per_minute(p_channel text) returns integer
language sql immutable
set search_path = ''
as $$ select case p_channel when 'email' then 30 when 'sms' then 15 when 'whatsapp' then 10 else 10 end $$;
revoke all on function app.campaign_rate_per_minute(text) from public, anon, authenticated, service_role;

-- The business's other due campaign messages of the channel wait for the next minute with the job that met the campaign rate
-- (uncounted: they were not claimed). Never a job a pause holds or marked (its due time is the pause's evidence, 021707),
-- never a cap waiter; at most 500 a call.
create or replace function app.campaign_rate_wait(p_org uuid, p_except uuid, p_channel text, p_until timestamptz) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_resumed timestamptz;
  v_released timestamptz;
  v_moved integer;
begin
  -- app.message_move_waiting's exclusions (021707): a finished pause or platform hold of more than 24 hours covers the jobs
  -- that waited through it (app.job_waited_through, the send check's rule); moving such a job would strip its evidence
  select p.resumed_at into v_resumed
    from public.org_sending_pauses p
   where p.organization_id = p_org and not p.paused and p.paused_at is not null and p.resumed_at is not null
     and p.resumed_at - p.paused_at > interval '24 hours';
  select h.released_at into v_released
    from app.platform_sending_holds h
   where h.organization_id = p_org and not h.held and h.held_at is not null and h.released_at is not null
     and h.released_at - h.held_at > interval '24 hours';
  with picked as (
    select j.id from app.jobs j
     where j.organization_id = p_org and j.next_run_at <= now() and j.id <> p_except
       and j.kind = 'message.send' and j.status in ('queued', 'failed')
       and j.payload ? 'campaign_id' and (j.payload ->> 'channel') = p_channel
       and j.pause_due_at is null and j.cap_wait is null
       and j.last_error is distinct from 'waiting:sending_paused'
       and (v_resumed is null or not app.job_waited_through(j.created_at, j.pause_due_at, j.next_run_at, j.last_error, v_resumed))
       and (v_released is null or not app.job_waited_through(j.created_at, j.pause_due_at, j.next_run_at, j.last_error, v_released))
     order by j.id
     limit 500
     for update skip locked
  )
  update app.jobs j set next_run_at = p_until, last_error = 'waiting:campaign_rate'
    from picked where j.id = picked.id;
  get diagnostics v_moved = row_count;
  return v_moved;
end;
$$;
revoke all on function app.campaign_rate_wait(uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- The send check: 021707's body plus the campaign rate (946) ב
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
  v_platform_hold app.platform_sending_holds%rowtype;
  v_waited_long boolean := false;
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
  -- owner (946) ב: a campaign's message passes the campaign's own rate too (half the channel's rate)
  v_campaign_rate app.campaign_send_rate%rowtype;
  v_is_campaign boolean := false;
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

  -- (52) ג after the resume / release (021707): the business's latest pause, or the platform's latest hold, lasted more than
  -- 24 hours, has ended, and this job waited through it: made by its end and due by its end. The due time is the one the job
  -- had when a pause first held it (app.jobs.pause_due_at, kept while it waits), else its current one, so a later short
  -- episode of either kind that moves it on never frees it, and a job made during a long episode for a time after it is
  -- never cancelled by it (app.job_waited_through). Only the latest pause and the latest hold are known: a re-pause of the
  -- same kind before an older long episode's backlog drained forgets it, and two overlapping episodes each under 24 hours
  -- are not summed (accepted). Even when no check happened during the pause (worker down, hourly wake).
  if not (v_job.payload ? 'sender_check_id') then
    select * into v_pause from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
    if found and not v_pause.paused and v_pause.paused_at is not null and v_pause.resumed_at is not null
       and v_pause.resumed_at - v_pause.paused_at > interval '24 hours'
       and app.job_waited_through(v_job.created_at, v_job.pause_due_at, v_job.next_run_at, v_job.last_error, v_pause.resumed_at) then
      v_waited_long := true;
    end if;
    select * into v_platform_hold from app.platform_sending_holds h where h.organization_id = v_job.organization_id;
    if found and not v_platform_hold.held and v_platform_hold.held_at is not null and v_platform_hold.released_at is not null
       and v_platform_hold.released_at - v_platform_hold.held_at > interval '24 hours'
       and app.job_waited_through(v_job.created_at, v_job.pause_due_at, v_job.next_run_at, v_job.last_error,
                                  v_platform_hold.released_at) then
      v_waited_long := true;
    end if;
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
  -- (52) ג after an episode: the job waited through the business's latest pause or the platform's latest hold that lasted
  -- more than 24 hours (021707: judged before the wait, so a later short episode of either kind never frees it)
  elsif not (v_job.payload ? 'sender_check_id') and v_waited_long then
    v_reason := 'pause_expired';
  -- SMS-01b review (6): a sender check's code goes to the business's own phone, not a customer: HEB-09's pause does not hold it
  elsif not (v_job.payload ? 'sender_check_id') and app.customer_sending_paused(v_job.organization_id) then
    -- CNS-11: the pause started when the business paused or the platform held its sending, whichever is earlier
    v_paused_at := app.customer_sending_paused_since(v_job.organization_id);
    if coalesce(v_paused_at, now()) < now() - interval '24 hours' then
      v_reason := 'pause_expired';
    else
      -- (52) ג: wait for the business to resume; not refused, the attempt not counted
      update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                            next_run_at = now() + interval '5 minutes', last_error = 'waiting:sending_paused',
                            pause_due_at = coalesce(j.pause_due_at, j.next_run_at)
       where j.id = p_job;
      -- the business's other message jobs already due wait with it, in one update (no attempt is counted: they were
      -- not claimed), so a paused business does not churn the queue one job at a time. Only jobs already due: a job
      -- due later is marked when its own time comes, so one due after the resume never carries the mark (review)
      -- (review 5) in id order, through the one batch move
      perform app.message_move_waiting(v_job.organization_id, p_job, now() + interval '5 minutes', 'sending_paused', null, 'pause');
      return jsonb_build_object('may_send', false, 'reason', 'sending_paused', 'retry', true);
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
    -- owner (946) ב: a campaign's message takes at most app.campaign_rate_per_minute(channel) a minute of the business's
    -- channel (half the channel's rate: 30/15/10), so the rest of the minute is left for every other message; the row is
    -- taken after the business's rate row (the same order on every path). Over it the job and the business's other due
    -- campaign messages of the channel wait for the next minute, uncounted (app.campaign_rate_wait)
    v_is_campaign := v_job.payload ? 'campaign_id';
    if v_is_campaign then
      insert into app.campaign_send_rate (organization_id, channel, minute_start, sent)
      values (v_job.organization_id, v_channel, v_minute, 0)
      on conflict (organization_id, channel) do nothing;
      select * into v_campaign_rate from app.campaign_send_rate r
       where r.organization_id = v_job.organization_id and r.channel = v_channel for update;
      if v_campaign_rate.minute_start = v_minute and v_campaign_rate.sent >= app.campaign_rate_per_minute(v_channel) then
        update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                              next_run_at = v_minute + interval '1 minute', last_error = 'waiting:campaign_rate'
         where j.id = p_job;
        perform app.campaign_rate_wait(v_job.organization_id, p_job, v_channel, v_minute + interval '1 minute');
        return jsonb_build_object('may_send', false, 'reason', 'campaign_rate', 'retry', true);
      end if;
    end if;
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
    if v_is_campaign then
      update app.campaign_send_rate r
         set minute_start = v_minute, sent = case when r.minute_start = v_minute then r.sent + 1 else 1 end
       where r.organization_id = v_job.organization_id and r.channel = v_channel;
    end if;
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

notify pgrst, 'reload schema';
