-- =============================================================================
-- SMS-06 follow-ups (BACKLOG wave 3 item 9, all low; the reviews of 19 November 2026)
-- =============================================================================
-- * Item 2: two delivery reports in parallel, each failing messages of several businesses, could meet in 40P01 on the
--   balance rows (the row trigger refunded in the rows' order), and the refund's exception block swallowed the deadlock,
--   so the segments were never given back. The UPDATE path is now one statement trigger, messages_sms_failed_refund_batch,
--   over the statement's transition tables: it refunds in business order (then job), so two statements take the balance
--   rows in the same order and never wait on each other in a cycle. The INSERT path (a job that ends failed at the
--   provider writes one row) keeps the row trigger messages_sms_failed_refund and its function unchanged.
--   public.sms_delivery_status (pinned in test 353) is unchanged.
-- * Item 3: CAL-12 (app.meeting_customer_template), PKG-03 (app.punch_card_notice_template) and SGN-03
--   (app.signature_customer_template) choose SMS only while the business's SMS channel is open (app.sms_channel_open: the
--   plan's `sms` flag and a balance loaded and not cleared), else they go on to the next channel; the automation step
--   send_sms (app.automation_send_sms, 021336's body) fails with 'the business has no SMS balance' instead of queueing a job
--   that could only wait 24 hours and be cancelled. A loaded balance that is empty still queues and waits (owner (446) א,
--   (447) א). RET-02 (app.review_request_person) and COL-07 already choose SMS only with app.collection_sms_room.
-- * Item 4: the 24-hour wait for the balance no longer starts again when the send check passes and the composer then finds
--   no room: public.job_message_may_send (021326's body; one line, test 284's pin changed) no longer ends the wait, and
--   app.sms_balance_charge (021326's body plus one line) ends it when the charge is taken.
-- * Item 5: app.sms_segments (= smsSegments(), shared fixture sms-segments.json) packs a long text character by
--   character: an extension character or a surrogate pair is never split between two parts (153 septets / 67 units), as a
--   phone and the provider split it.
-- * Not changed: item 1 (a job charged on its last try whose lease runs out ends dead with its charge kept: whether the
--   provider got it is not known, and an unknown outcome stays charged, as SMS-05b's 'unknown'); item 6 (the 20% notice is
--   of the last pack loaded, the lead's choice).
-- No row is deleted. No statement starts with drop. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Whether a business's SMS channel is open: the plan's `sms` flag and a balance loaded and not cleared (the 'open' of
-- app.sms_channel_state, for the server's senders; no member check)
-- ----------------------------------------------------------------------------
create or replace function app.sms_channel_open(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.org_has_feature(p_org, 'sms'), false)
     and exists (select 1 from app.sms_balances b where b.organization_id = p_org and b.loaded_at is not null)
$$;
revoke all on function app.sms_channel_open(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Item 5: segments of a text = smsSegments() (src/features/messaging/sms-segments.ts; shared fixture sms-segments.json)
-- ----------------------------------------------------------------------------
create or replace function app.sms_segments(p_text text) returns integer
language plpgsql immutable
set search_path = ''
as $$
declare
  -- GSM 03.38 basic set (without the escape) and its extension table (each extension character is 2 septets)
  v_basic constant text := '@£$¥èéùìòÇ' || chr(10) || 'Øø' || chr(13) || 'ÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&''()*+,-./0123456789:;<=>?'
                           || '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
  v_ext constant text := chr(12) || '^{}\[~]|€';
  v_char text;
  v_septets integer := 0;
  v_units integer := 0;
  v_gsm boolean := true;
  v_unit_cost integer;
  v_septet_cost integer;
  -- a long text's parts, packed greedily: how many, and how much the last one holds
  v_gsm_parts integer := 1;
  v_gsm_used integer := 0;
  v_ucs_parts integer := 1;
  v_ucs_used integer := 0;
begin
  if p_text is null or p_text = '' then
    return 0;
  end if;
  foreach v_char in array regexp_split_to_array(p_text, '') loop
    v_unit_cost := case when ascii(v_char) > 65535 then 2 else 1 end;
    v_units := v_units + v_unit_cost;
    -- a surrogate pair is never split: it moves whole into the next part
    if v_ucs_used + v_unit_cost > 67 then
      v_ucs_parts := v_ucs_parts + 1;
      v_ucs_used := v_unit_cost;
    else
      v_ucs_used := v_ucs_used + v_unit_cost;
    end if;
    if v_gsm then
      if strpos(v_basic, v_char) > 0 then
        v_septet_cost := 1;
      elsif strpos(v_ext, v_char) > 0 then
        v_septet_cost := 2;
      else
        v_septet_cost := 0;
        v_gsm := false;
      end if;
      if v_gsm then
        v_septets := v_septets + v_septet_cost;
        -- an extension character (its escape and itself) is never split: it moves whole into the next part
        if v_gsm_used + v_septet_cost > 153 then
          v_gsm_parts := v_gsm_parts + 1;
          v_gsm_used := v_septet_cost;
        else
          v_gsm_used := v_gsm_used + v_septet_cost;
        end if;
      end if;
    end if;
  end loop;
  if v_gsm then
    return case when v_septets <= 160 then 1 else v_gsm_parts end;
  end if;
  return case when v_units <= 70 then 1 else v_ucs_parts end;
end;
$$;
revoke all on function app.sms_segments(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Item 2: a failed delivery reported for several businesses in one statement is refunded in business order
-- ----------------------------------------------------------------------------
create or replace function app.messages_sms_failed_refund_batch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_job uuid;
begin
  -- the rule of app.messages_sms_failed_refund (keep in step): an outbound SMS that became failed, not an unknown_* outcome;
  -- in business order, then job, so every statement takes the balance rows in one order
  for v_job in
    select n.job_id
      from new_rows n
      join old_rows o on o.id = n.id
     where n.channel = 'sms' and n.direction = 'outbound' and n.status = 'failed' and n.job_id is not null
       and o.status is distinct from 'failed'
       and coalesce(n.provider_error_code, '') not like 'unknown\_%'
     order by n.organization_id, n.job_id
  loop
    begin
      perform app.sms_balance_refund(v_job);
    exception when others then
      raise warning 'messages_sms_failed_refund_batch: job % (%)', v_job, sqlstate;
    end;
  end loop;
  return null;
end;
$$;
revoke all on function app.messages_sms_failed_refund_batch() from public, anon, authenticated, service_role;

-- the row trigger keeps the insert path only (one row per statement); the update path is the statement trigger
create or replace trigger messages_sms_failed_refund
  after insert on public.messages
  for each row execute function app.messages_sms_failed_refund();
create or replace trigger messages_sms_failed_refund_batch
  after update on public.messages
  referencing old table as old_rows new table as new_rows
  for each statement execute function app.messages_sms_failed_refund_batch();

-- ----------------------------------------------------------------------------
-- Item 3: no SMS is chosen or queued while the business's SMS channel is closed
-- ----------------------------------------------------------------------------
-- 021196's body; SMS only while the channel is open
create or replace function app.meeting_customer_template(p_org uuid, p_contact uuid, p_lead uuid, p_notice text)
returns table (template_id uuid, channel text, contact_id uuid, lead_id uuid)
language sql stable security definer
set search_path = ''
as $$
  with customer as (
    select c.id as contact_id, null::uuid as lead_id, c.preferred_channel, c.phone_e164, c.email
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select null::uuid, l.id, l.preferred_channel, l.phone_e164, l.email
      from public.leads l
     where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
       and not exists (select 1 from public.contacts c
                        where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
  )
  select t.id, t.channel, cu.contact_id, cu.lead_id
    from customer cu
    cross join lateral (
      select ch, ord from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) v(ch, ord)
       where ch in ('sms', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = p_org and t.channel = o.ch and t.is_active
     and t.message_type = 'meeting_reminder' and t.notice_kind = p_notice
   where nullif(btrim(case when o.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, t.created_at, t.id
   limit 1
$$;

revoke all on function app.meeting_customer_template(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- 021178's body; SMS only while the channel is open
create or replace function app.punch_card_notice_template(p_org uuid, p_contact uuid, p_kind text)
returns table (template_id uuid, channel text)
language sql stable security definer
set search_path = ''
as $$
  select t.id, t.channel
    from public.contacts c
    cross join lateral (
      select ch, ord from (values (c.preferred_channel, 0), ('sms', 1), ('whatsapp', 2), ('email', 3)) v(ch, ord)
       where ch in ('sms', 'whatsapp', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = c.organization_id and t.channel = o.ch and t.is_active
     and t.message_type = 'punch_card_notice' and t.notice_kind = 'punch_card_' || p_kind
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
     and nullif(btrim(case when o.ch = 'email' then c.email else c.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, t.created_at, t.id
   limit 1
$$;

revoke all on function app.punch_card_notice_template(uuid, uuid, text) from public, anon, authenticated, service_role;

-- 021218's body; SMS only while the channel is open
create or replace function app.signature_customer_template(p_org uuid, p_contact uuid, p_lead uuid)
returns table (template_id uuid, channel text)
language sql stable security definer
set search_path = ''
as $$
  with customer as (
    select c.preferred_channel, c.phone_e164, c.email
      from public.contacts c
     where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
    union all
    select l.preferred_channel, l.phone_e164, l.email
      from public.leads l
     where p_contact is null and p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
  )
  select t.id, t.channel
    from customer cu
    cross join lateral (
      select ch, ord from (values (cu.preferred_channel, 0), ('sms', 1), ('email', 2)) v(ch, ord)
       where ch in ('sms', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = p_org and t.channel = o.ch and t.is_active
     and t.message_type = 'requested_document' and t.notice_kind = 'signature_reminder'
   where nullif(btrim(case when o.ch = 'email' then cu.email else cu.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
   order by o.ord, t.created_at, t.id
   limit 1
$$;

revoke all on function app.signature_customer_template(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021336's body; a business whose SMS channel is closed queues nothing
create or replace function app.automation_send_sms(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_phone text;
  v_contact uuid;
  v_deleted timestamptz;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an SMS goes to a lead, a contact or a deal''s contact';
  end if;
  -- review F1: the plan's sms flag
  if not app.org_has_feature(v_org, 'sms') then
    raise exception 'SMS is not in the plan';
  end if;
  if p_template is null then
    raise exception 'the SMS template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(v_phone), '') is null then
    raise exception 'the record has no phone';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_sms_template_refusal(v_org, p_template, auth.uid() is not null);
  if v_refusal = 'template' then
    raise exception 'the SMS template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an SMS template';
  elsif v_refusal = 'feature:sms' then
    raise exception 'SMS is not in the plan';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    -- SGN-03 review M1
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the SMS template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the SMS template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a payment link rule sends a service template only';
  end if;

  -- review F4: one SMS per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_sms:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       -- AUT-08: only this rule's SMS (its email of the same record is counted by app.automation_send_email)
       and (j.payload ->> 'channel') = 'sms'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an SMS was already sent today by this rule';
  end if;
  -- review (7): a run with a session (a button press, an admin's test run) counts in that person's 30 an hour
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
    if app.record_sms_sent_last_hour(v_presser) >= app.record_sms_hourly_limit() then
      return 'too many SMS this hour by the person who pressed';
    end if;
  end if;

  -- SMS-06 follow-up (item 3): no SMS balance was ever loaded, or it was cleared: the channel is off, so nothing is queued
  -- (it would only wait 24 hours and be cancelled); judged after every other refusal and warning of the step, as the card's
  -- send (public.record_sms_send) does; the step fails and AUT-06 tries it again later
  if not app.sms_channel_open(v_org) then
    raise exception 'the business has no SMS balance';
  end if;
  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'sms', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;

revoke all on function app.automation_send_sms(public.automations, text, uuid, uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Item 4: the wait for the balance ends when the charge is taken, never when the send check passes
-- ----------------------------------------------------------------------------
-- 021326's body plus the line that ends the wait
create or replace function app.sms_balance_charge(p_job uuid, p_text text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_segments integer;
  v_marketing boolean;
  v_floor integer;
  v_row app.sms_balances;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or (v_job.payload ->> 'channel') is distinct from 'sms' then
    return null;
  end if;
  v_segments := greatest(app.sms_segments(p_text), 1);
  -- owner (438) א and (449) א: the sender-number code is never charged and never refused for the balance (even below -50, or
  -- with no balance at all: the row is made at 0, unloaded, so the channel stays off); it is recorded once per job as a
  -- 'verification' movement with its segments and a delta of 0
  if v_job.payload ? 'sender_check_id' then
    if not exists (select 1 from app.sms_balance_movements m
                    where m.job_id = p_job and m.organization_id = v_job.organization_id and m.kind = 'verification') then
      perform app.sms_balance_move(v_job.organization_id, 'verification', 0, p_job, null, null, null, v_segments);
    end if;
    return null;
  end if;
  if not v_job.sms_metered then
    return null;
  end if;
  update app.jobs j set sms_segments = v_segments where j.id = p_job;
  insert into app.sms_balances (organization_id) values (v_job.organization_id) on conflict (organization_id) do nothing;
  select * into v_row from app.sms_balances b where b.organization_id = v_job.organization_id for update;
  -- a later try of a job already charged (a provider throttle): not charged again
  if coalesce((select sum(m.segments) from app.sms_balance_movements m
                where m.job_id = p_job and m.organization_id = v_job.organization_id and m.kind in ('charge', 'refund')), 0) < 0 then
    return null;
  end if;
  v_marketing := not coalesce((v_job.payload ->> 'message_type') = any (app.service_message_types()), false);
  v_floor := case when v_marketing then 0 else -app.sms_service_overdraft() end;
  if v_row.loaded_at is null or v_row.balance - v_segments < v_floor then
    return 'sms_balance';
  end if;
  perform app.sms_balance_move(v_job.organization_id, 'charge', -v_segments, p_job, null, null, null, v_segments);
  -- SMS-06 follow-up (item 4): the job's wait for the balance ends only when its charge is taken
  update app.jobs j set sms_balance_wait_since = null where j.id = p_job and j.sms_balance_wait_since is not null;
  return null;
end;
$$;

revoke all on function app.sms_balance_charge(uuid, text) from public, anon, authenticated, service_role;

-- 021326's body; the check no longer ends the wait (one line)
create or replace function public.job_message_may_send(p_job uuid, p_lease uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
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
    select p.paused_at into v_paused_at from public.org_sending_pauses p where p.organization_id = v_job.organization_id;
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

  if v_reason is not null then
    null;
  elsif not coalesce(v_found, false) then
    v_reason := 'record_gone';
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
    if not app.message_window_exempt(v_type) then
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
$$;

revoke all on function public.job_message_may_send(uuid, uuid) from public, anon, authenticated;
grant execute on function public.job_message_may_send(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- Review of 021365 (medium): the automatic quote reminders (QUO-18, 021284) choose SMS only while the channel is open, as the
-- other choosers above; 021284's body with that one line
-- ----------------------------------------------------------------------------
create or replace function app.quote_reminder_template(p_quote public.quotes, p_contact uuid)
returns table (template_id uuid, channel text)
language sql stable security definer
set search_path = ''
as $$
  with last_sent as (
    select j.payload ->> 'channel' as ch
      from app.jobs j
     where j.organization_id = p_quote.organization_id and j.kind = 'message.send'
       and j.payload ->> 'quote_id' = p_quote.id::text
       and (j.payload ? 'reply_to_user_id' or j.payload ? 'sent_by_user_id')
     order by j.created_at desc, j.id desc
     limit 1
  ), customer as (
    select c.email, c.phone_e164 from public.contacts c
     where c.organization_id = p_quote.organization_id and c.id = p_contact and c.deleted_at is null
  )
  select t.id, t.channel
    from customer cu
    cross join lateral (
      select ch, ord from (values ((select ch from last_sent), 0), ('email', 1), ('sms', 2)) v(ch, ord) where ch in ('email', 'sms')
    ) o
    join public.message_templates t
      on t.organization_id = p_quote.organization_id and t.channel = o.ch and t.is_active
     and t.message_type = 'requested_document' and t.notice_kind = 'quote_reminder'
   where case when o.ch = 'email' then btrim(coalesce(cu.email, '')) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
              else nullif(btrim(coalesce(cu.phone_e164, '')), '') is not null
                   and app.sms_channel_open(p_quote.organization_id) end
   order by o.ord, t.created_at, t.id
   limit 1
$$;
revoke all on function app.quote_reminder_template(public.quotes, uuid) from public, anon, authenticated, service_role;
