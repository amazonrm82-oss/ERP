-- =============================================================================
-- BACKLOG 17 (small completions): a company number with spaces; WhatsApp opt-out failures logged once a day; more
-- English opt-out words
-- =============================================================================
-- (1) A company number with spaces (API-02 follow-up "ח.פ. עם רווחים"). app.company_tax_id_norm (021452's body plus the
--     marked line): an Israeli number (country IL) is read without its spaces, tabs and dashes (owner (892) ב: ASCII
--     hyphen, maqaf, U+2010..U+2014, U+2212 minus, and the no-break space U+00A0; around it and inside it), so " 123-456 782 " is stored, matched and filtered as
--     "123456782" (padded to 9 as before); anything else is trimmed
--     as before (a foreign number keeps its inner spaces, which its rule allows). app.check_company_tax_id (021452's body
--     plus the marked lines) judges an Israeli number without those characters, so a person's or the API's write of a valid
--     number with spaces or dashes is stored in the normal form instead of being refused (tax_id:invalid). Stored rows are not
--     rewritten (an Israeli number was always stored as 9 digits). The API's upsert lock key follows in
--     _api_note_delete_paste.sql (it lives in app.api_as_write).
-- (2) WhatsApp: an opt-out that failed for another reason than a lock (hint whatsapp:optout_failed, owner (772) ב) wrote
--     one app.platform_log line per Meta try. Now public.whatsapp_inbound (021508's body plus the marked lines) counts them
--     in the post and adds the count, with the last SQLSTATE and Meta message id, to the business's UTC day row of
--     app.whatsapp_drop_days (three new columns) through app.whatsapp_optout_failed_note, taken right after
--     app.whatsapp_drop_note (the same row lock, last, before commit). app.flush_whatsapp_drops (021490's body plus the
--     marked lines, pg_cron crm-whatsapp-drops 00:53 UTC through app.run_whatsapp_drops_nightly, unchanged) writes ONE line
--     'whatsapp.optout_failed' {day, count, sqlstate, whatsapp_message_id} per business and ended day, and the
--     'whatsapp.dropped' line only when something was dropped (a day row may now hold opt-out failures alone). The pasted
--     021552 purge removes the rows as before (logged_at). The entry still fails, so Meta posts it again (never lose an
--     opt-out quietly).
-- (3) app.sms_optout_words (021203's list plus three words, = src/features/messaging/sms-optout-words.json): "stop
--     promotions" (Meta's marketing opt-out button text, now also when typed), "stop all" and "opt out". The one list serves
--     SMS (public.sms_inbound_optout) and WhatsApp (app.whatsapp_inbound_optout); the whole message must still equal a word.
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (1) A company number with spaces
-- ----------------------------------------------------------------------------
create or replace function app.company_tax_id_norm(p_value text, p_country text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_value is null then null
    when p_country is distinct from 'IL' then btrim(p_value, E' \t\r\n')
    -- BACKLOG 17, owner (892) ב: an Israeli number is read without its spaces (also U+00A0), tabs and dashes (ASCII
    -- hyphen, maqaf, U+2010..U+2014, U+2212), also inside it (= israeliIdNumber(), shared fixture israeli-id-strip.json)
    when regexp_replace(p_value, U&'[ \0009\000D\000A\00A0\2010\2011\2012\2013\2014\2212\05BE-]', '', 'g') ~ '^[0-9]{1,9}$' then lpad(regexp_replace(p_value, U&'[ \0009\000D\000A\00A0\2010\2011\2012\2013\2014\2212\05BE-]', '', 'g'), 9, '0')
    else btrim(p_value, E' \t\r\n')
  end
$$;
revoke all on function app.company_tax_id_norm(text, text) from public, anon, authenticated;
grant execute on function app.company_tax_id_norm(text, text) to authenticated;

create or replace function app.check_company_tax_id() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  -- security invoker on purpose: current_user tells a browser write from a server one
  if current_user not in ('authenticated', 'anon') or new.tax_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.tax_id is not distinct from old.tax_id and new.country is not distinct from old.country then
    return new;
  end if;
  if new.country is distinct from 'IL' then
    new.tax_id := app.company_tax_id_norm(new.tax_id, new.country);
    if new.tax_id !~ '^[A-Za-z0-9 ./-]{2,30}$' then
      raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid_foreign';
    end if;
    return new;
  end if;
  -- BACKLOG 17, owner (892) ב: judged without its spaces, tabs and dashes (the stored form app.company_tax_id_norm makes)
  if not app.valid_israeli_id(regexp_replace(new.tax_id, U&'[ \0009\000D\000A\00A0\2010\2011\2012\2013\2014\2212\05BE-]', '', 'g')) then
    raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid';
  end if;
  new.tax_id := app.company_tax_id_norm(new.tax_id, 'IL');
  return new;
end;
$$;
revoke all on function app.check_company_tax_id() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- (3) The opt-out words (= src/features/messaging/sms-optout-words.json)
-- ----------------------------------------------------------------------------
create or replace function app.sms_optout_words() returns text[]
language sql immutable set search_path = '' as $$
  select array['הסר', 'הסרה', 'להסרה', 'הסירו', 'תסירו', 'הסר אותי', 'הסירו אותי', 'תסירו אותי', 'הפסק', 'הפסיקו', 'תפסיקו', 'לא לשלוח', 'אל תשלחו', 'הסר מרשימת התפוצה', 'stop', 'unsubscribe', 'remove', 'stop promotions', 'stop all', 'opt out']::text[]
$$;
revoke all on function app.sms_optout_words() from public, anon, authenticated;

-- 021203's body, unchanged: defined again beside the list it reads (the unit test reads both from the latest file)
create or replace function app.sms_optout_reply(p_body text) returns boolean
language sql immutable set search_path = '' as $$
  select p_body is not null and char_length(p_body) <= 160 and app.sms_optout_fold(p_body) <> ''
     and app.sms_optout_fold(p_body) in (select app.sms_optout_fold(w) from unnest(app.sms_optout_words()) w)
$$;
revoke all on function app.sms_optout_reply(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- (2) WhatsApp opt-out failures: counted on the day row, logged once a day
-- ----------------------------------------------------------------------------
alter table app.whatsapp_drop_days add column if not exists optout_failed integer not null default 0;
alter table app.whatsapp_drop_days add column if not exists optout_failed_sqlstate text;
alter table app.whatsapp_drop_days add column if not exists optout_failed_message_id text;

-- adds p_n failed opt-outs (and the last SQLSTATE and Meta message id) to the business's UTC day row; called only by
-- public.whatsapp_inbound, last, right after app.whatsapp_drop_note (no grants)
create or replace function app.whatsapp_optout_failed_note(p_org uuid, p_n integer, p_sqlstate text, p_message_id text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if coalesce(p_n, 0) <= 0 then
    return;
  end if;
  insert into app.whatsapp_drop_days as d (organization_id, day, optout_failed, optout_failed_sqlstate, optout_failed_message_id)
  values (p_org, (now() at time zone 'UTC')::date, p_n,
          case when p_sqlstate ~ '^[0-9A-Z]{5}$' then p_sqlstate end,
          case when p_message_id ~ '^[!-~]{1,200}$' then p_message_id end)
  on conflict (organization_id, day) do update
    set optout_failed = d.optout_failed + excluded.optout_failed,
        optout_failed_sqlstate = coalesce(excluded.optout_failed_sqlstate, d.optout_failed_sqlstate),
        optout_failed_message_id = coalesce(excluded.optout_failed_message_id, d.optout_failed_message_id);
end;
$$;
revoke all on function app.whatsapp_optout_failed_note(uuid, integer, text, text) from public, anon, authenticated, service_role;

-- one line per business and ended day, ids and counts only; safe to run twice (logged_at); 021490's body plus the marked lines
create or replace function app.flush_whatsapp_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with taken as (
    select d.organization_id, d.day from app.whatsapp_drop_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  ), marked as (
    update app.whatsapp_drop_days d set logged_at = now()
      from taken t
     where d.organization_id = t.organization_id and d.day = t.day
    returning d.organization_id, d.day, d.not_taken, d.ignored, d.refused, d.failed,
              d.optout_failed, d.optout_failed_sqlstate, d.optout_failed_message_id
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'whatsapp.dropped', m.organization_id,
           jsonb_build_object('day', m.day, 'not_taken', m.not_taken, 'ignored', m.ignored, 'refused', m.refused,
                              'failed', m.failed, 'total', m.not_taken + m.ignored + m.refused + m.failed)
      from marked m
     -- BACKLOG 17: a day row may hold opt-out failures alone
     where m.not_taken + m.ignored + m.refused + m.failed > 0
    returning 1
  ), optout_logged as (
    -- BACKLOG 17: one line per business and day for the opt-outs that failed (Meta tried them again)
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'whatsapp.optout_failed', m.organization_id,
           jsonb_build_object('day', m.day, 'count', m.optout_failed, 'sqlstate', m.optout_failed_sqlstate,
                              'whatsapp_message_id', m.optout_failed_message_id)
      from marked m
     where m.optout_failed > 0
    returning 1
  )
  select (select count(*) from logged) + (select count(*) from optout_logged) into v_n;
  return v_n;
end;
$$;
revoke all on function app.flush_whatsapp_drops() from public, anon, authenticated, service_role;

-- 021508's body plus the marked lines (BACKLOG 17)
create or replace function public.whatsapp_inbound(p_phone_number_id text, p_messages jsonb, p_statuses jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_messages jsonb := case when jsonb_typeof(p_messages) = 'array' then p_messages else '[]'::jsonb end;
  v_statuses jsonb := case when jsonb_typeof(p_statuses) = 'array' then p_statuses else '[]'::jsonb end;
  v_n integer;
  v_org uuid;
  v_integration uuid;
  v_leads_on boolean;
  v_item jsonb;
  v_id text;
  v_from text;
  v_e164 text;
  v_type text;
  v_body text;
  v_name text;
  v_at timestamptz;
  v_ref jsonb;
  v_utm jsonb;
  v_attr jsonb;
  v_headline text;
  v_contact uuid;
  v_lead uuid;
  v_previous uuid;
  v_previous_contact uuid;
  v_running text;
  v_message uuid;
  -- WA-05: the text row's id, for the media and location step
  v_wm uuid;
  v_token text;
  v_result jsonb;
  v_state text;
  v_hint text;
  v_detail text;
  v_received integer := 0;
  v_duplicates integer := 0;
  v_ignored integer := 0;
  v_retry integer := 0;
  v_failed integer := 0;
  v_refused integer := 0;
  v_settled integer := 0;
  -- owner (778) ב: opt-outs from a number the business does not know, recorded as a block only
  v_optouts integer := 0;
  v_optout_body text;
  v_answer jsonb;
  -- BACKLOG 17: opt-outs that failed for another reason, counted for the day (one log line per business and day)
  v_optout_failed integer := 0;
  v_optout_failed_state text;
  v_optout_failed_id text;
begin
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{1,40}$' then
    return jsonb_build_object('refused', 'number');
  end if;
  v_n := jsonb_array_length(v_messages) + jsonb_array_length(v_statuses);
  if v_n > 500 then
    return jsonb_build_object('refused', 'items');
  end if;
  if v_n = 0 then
    return jsonb_build_object('status', 'ok', 'received', 0);
  end if;
  -- the limits are taken before this call by public.whatsapp_inbound_rate_take, in its own short transaction (H1)

  -- only a live AND verified connection takes a number's messages (fail closed, question 752)
  select i.organization_id, i.id into v_org, v_integration from public.integrations i
   where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')
     and i.verified_at is not null;
  if v_org is null then
    if exists (select 1 from public.integrations i
                where i.provider = 'whatsapp_cloud' and i.external_id = p_phone_number_id and i.status in ('connected', 'error')) then
      return jsonb_build_object('status', 'not_taken');
    end if;
    return jsonb_build_object('status', 'unknown_number');
  end if;
  -- (750) א the plan key; a cancelled or deleted business (or one waiting for deletion) takes nothing
  if not app.org_has_feature(v_org, 'whatsapp_inbox') or not app.org_takes_leads(v_org) then
    perform app.whatsapp_drop_note(v_org, jsonb_array_length(v_messages), 0, 0, 0);
    return jsonb_build_object('status', 'not_taken');
  end if;
  v_leads_on := app.org_leads_enabled(v_org);

  -- statuses of messages the business sent: forward only (sent -> delivered -> read; failed only from sent)
  with items as (
    select distinct on (x ->> 'id') x ->> 'id' as id, x ->> 'status' as status,
           case when (x ->> 'code') ~ '^[A-Za-z0-9_.:-]{1,64}$' then x ->> 'code' end as code
      from jsonb_array_elements(v_statuses) x
     where jsonb_typeof(x) = 'object' and (x ->> 'id') ~ '^[!-~]{1,200}$'
       and (x ->> 'status') in ('sent', 'delivered', 'read', 'failed')
     order by x ->> 'id', case x ->> 'status' when 'read' then 0 when 'delivered' then 1 when 'sent' then 2 else 3 end
  ),
  done as (
    update public.messages m
       set status = i.status,
           delivered_at = case when i.status in ('delivered', 'read') then coalesce(m.delivered_at, now()) else m.delivered_at end,
           provider_error_code = case when i.status = 'failed' then coalesce(i.code, 'undelivered') else m.provider_error_code end,
           updated_at = now()
      from items i
     where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.channel = 'whatsapp'
       and m.direction = 'outbound' and m.provider_message_id = i.id
       and ((i.status = 'failed' and m.status = 'sent')
            or (i.status <> 'failed' and m.status in ('sent', 'delivered', 'read')
                and (case i.status when 'read' then 3 when 'delivered' then 2 else 1 end)
                    > (case m.status when 'read' then 3 when 'delivered' then 2 else 1 end)))
    returning 1
  )
  select count(*) into v_settled from done;

  for v_item in select x from jsonb_array_elements(v_messages) x loop
    begin
      v_contact := null;
      v_lead := null;
      v_previous := null;
      v_previous_contact := null;
      if jsonb_typeof(v_item) <> 'object' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_id := btrim(coalesce(v_item ->> 'id', ''));
      v_from := btrim(coalesce(v_item ->> 'from', ''));
      if v_id !~ '^[!-~]{1,200}$' or v_from !~ '^[1-9][0-9]{7,14}$' then
        v_failed := v_failed + 1;
        continue;
      end if;
      v_e164 := '+' || v_from;
      v_type := case when v_item ->> 'type' in ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                                                'contacts', 'interactive', 'button', 'reaction', 'order', 'system',
                                                'unsupported')
                     then v_item ->> 'type' else 'other' end;
      v_body := app.whatsapp_body(v_item -> 'body');
      v_name := app.whatsapp_text(v_item -> 'name', 200);
      v_at := case when (v_item ->> 'timestamp') ~ '^[0-9]{1,12}$'
                   then least(now(), greatest(now() - interval '7 days', to_timestamp((v_item ->> 'timestamp')::bigint)))
                   else now() end;
      v_ref := case when jsonb_typeof(v_item -> 'referral') = 'object' then v_item -> 'referral' end;

      -- one sender at a time per business: two posts never make two leads for one new number
      perform pg_advisory_xact_lock(hashtextextended('whatsapp_sender:' || v_org::text || ':' || v_e164, 0));
      if exists (select 1 from public.messages m
                  where m.organization_id = v_org and m.provider = 'whatsapp_cloud' and m.provider_message_id = v_id) then
        v_duplicates := v_duplicates + 1;
        continue;
      end if;

      -- WAB-04: the ad the conversation started from
      v_headline := app.whatsapp_text(v_ref -> 'headline', 200);
      v_utm := case when v_ref is not null then jsonb_strip_nulls(jsonb_build_object(
                 'utm_source', 'whatsapp', 'utm_medium', 'ctwa',
                 'utm_campaign', v_headline,
                 'utm_content', app.whatsapp_text(v_ref -> 'source_id', 200))) end;

      -- (749) ב an open lead first (leads module on), then a contact (its primary phone or a further one)
      if v_leads_on then
        select l.id into v_lead from public.leads l
          join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
         where l.organization_id = v_org and l.deleted_at is null and l.converted_at is null
           and s.kind = 'open' and l.phone_e164 = v_e164
         order by l.created_at desc, l.id
         limit 1;
      end if;
      if v_lead is null then
        select c.id into v_contact from public.contacts c
         where c.organization_id = v_org and c.deleted_at is null
           and (c.phone_e164 = v_e164
                or c.id in (select ch.contact_id from public.contact_channels ch
                             where ch.organization_id = v_org and ch.value_e164 = v_e164))
         order by c.created_at desc, c.id
         limit 1;
      end if;
      -- (753) ב a lead with the number that is not open (a closed status, or converted): the most recent one. Converted
      -- into a live contact: the message goes to that contact (as intake's repeat inquiry would). Otherwise it stays
      -- closed and untouched, and the message makes a NEW lead below that points back to it.
      -- review L3: among the number's live leads, one converted into a LIVE contact comes first (its contact takes the
      -- message), before the newest lead is treated as closed
      if v_leads_on and v_lead is null and v_contact is null then
        select l.converted_contact_id into v_previous_contact from public.leads l
          join public.contacts c on c.organization_id = l.organization_id and c.id = l.converted_contact_id
         where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164 and c.deleted_at is null
         order by l.created_at desc, l.id
         limit 1;
        if v_previous_contact is not null then
          v_contact := v_previous_contact;
        else
          select l.id into v_previous from public.leads l
           where l.organization_id = v_org and l.deleted_at is null and l.phone_e164 = v_e164
           order by l.created_at desc, l.id
           limit 1;
        end if;
      end if;

      if v_contact is null and v_lead is null then
        -- a reaction or a system notice from an unknown number makes no lead
        if v_type in ('reaction', 'system') then
          v_ignored := v_ignored + 1;
          continue;
        end if;
        -- owner (778) ב: an opt-out reply from a number the business does not know (also beside a closed lead) records
        -- only the block: no lead, no message row; failures as app.whatsapp_inbound_extras' (the entry fails, Meta retries)
        v_optout_body := case when v_type = 'button' and app.sms_optout_fold(v_body) = 'stoppromotions' then 'stop' else v_body end;
        if v_type in ('text', 'button', 'interactive') and v_body is not null and app.sms_optout_reply(v_optout_body) then
          begin
            v_answer := app.whatsapp_inbound_optout(v_org, v_e164, v_optout_body);
          exception when others then
            get stacked diagnostics v_state = returned_sqlstate;
            if v_state in ('40P01', '40001', '55P03') then
              raise;
            end if;
            raise warning 'whatsapp opt-out not judged (%): %', v_org, v_state;
            raise exception 'whatsapp opt-out not judged' using errcode = 'P0001', hint = 'whatsapp:optout_failed', detail = v_state;
          end;
          if v_answer ->> 'status' = 'rate_limited' then
            raise exception 'whatsapp opt-out rate limited' using errcode = 'P0001', hint = 'rate_limited';
          end if;
          if v_answer ->> 'status' = 'invalid' then
            insert into app.platform_log (actor_id, action, organization_id, details)
            values (null, 'whatsapp.optout_invalid', v_org, '{}'::jsonb);
          end if;
          v_optouts := v_optouts + 1;
          continue;
        end if;
        -- (748) א through the intake: distribution, notices, source and the leads-off path are intake_submit's own
        v_attr := case when v_ref is not null then jsonb_strip_nulls(v_utm || jsonb_build_object(
                    'ctwa_clid', app.whatsapp_text(v_ref -> 'ctwa_clid', 500),
                    'referrer_url', app.whatsapp_text(v_ref -> 'source_url', 2000))) end;
        v_token := app.whatsapp_intake_form(v_org);
        -- (753) ב: with a closed lead on the number, intake is given the sender WITHOUT the number, so its repeat-inquiry
        -- match (by phone) cannot attach the message to the closed lead; every other rule of intake holds (distribution,
        -- notices, source, limits). The number is written on the new lead right after (below). Intake needs a name, a
        -- phone or an email: a neutral 'WhatsApp' stands in for a missing name and stays the lead's name (RVW-197: the
        -- notice, the inquiry and the intake's events already carry it; review M-a: never the number, so the inquiry's
        -- history holds no stand-in phone).
        v_result := public.intake_submit(v_token, 'whatsapp',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', case when v_previous is null then v_name else coalesce(v_name, 'WhatsApp') end,
                        'phone', case when v_previous is null then v_e164 end,
                        'message', v_body, 'attribution', v_attr)),
                      null, 'whatsapp-cloud', false);
        if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
          v_contact := (v_result ->> 'contact_id')::uuid;
        elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
          v_lead := (v_result ->> 'lead_id')::uuid;
        end if;
        -- review M-b: every "store nothing" answer below raises, so this entry's subtransaction rolls back what intake
        -- wrote; the handler counts it
        if v_contact is null and v_lead is null then
          raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
        end if;
        -- review M2 (a): intake may answer a record in the bin; nothing is stored on it
        if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_org
                                                 and c.id = v_contact and c.deleted_at is not null))
           or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_org
                                                and l.id = v_lead and l.deleted_at is not null)) then
          raise exception 'whatsapp entry refused' using errcode = 'P0001', hint = 'whatsapp:refused';
        end if;
        if v_previous is not null then
          if v_lead is null or v_contact is not null then
            -- not a new lead of this business (never expected with leads on): nothing is stored
            raise exception 'whatsapp entry not stored' using errcode = 'P0001', hint = 'whatsapp:failed';
          end if;
          -- review M-a: the number is the intake's own data, not a change: the write is marked as an
          -- automation's for its one statement (as transfer_records does), so it starts no automation, then the
          -- previous value comes back
          v_running := current_setting('app.automation_running', true);
          perform set_config('app.automation_running', 'on', true);
          -- RVW-197: only the number; the name stays the one intake made (the sender's, else 'WhatsApp')
          update public.leads l set phone = v_e164
           where l.organization_id = v_org and l.id = v_lead;
          perform set_config('app.automation_running', coalesce(v_running, ''), true);
          -- one server entry with no author on the new lead: the closed lead it follows (its id only, never its name, so
          -- an erasure of the old lead leaves nothing of it here); neither contact nor activity
          insert into public.activities (organization_id, type, lead_id, body, metadata, created_by)
          values (v_org, 'system', v_lead, 'פנייה חדשה ממספר של ליד קודם שנסגר.',
                  jsonb_build_object('kind', 'whatsapp_previous_lead', 'previous_lead_id', v_previous), null);
        end if;
      elsif v_ref is not null then
        -- WAB-04 / SEG-02: a known record moves its last source only (the first source is filled only while empty, DQL-04)
        perform app.attribution_touch(case when v_contact is not null then 'contact' else 'lead' end, v_org,
                                      coalesce(v_contact, v_lead), app.whatsapp_lead_source(v_org), v_headline, v_utm);
      end if;

      insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                   provider_message_id, occurred_at)
      values (v_org, v_lead, v_contact, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', v_id, v_at)
      returning id into v_message;
      -- owner (770) ב: the number (connection) the customer wrote to, and the number they wrote from, so a reply goes from
      -- the one to the other
      insert into public.whatsapp_messages (organization_id, message_id, lead_id, contact_id, direction, message_type, body, occurred_at,
                                            integration_id, from_e164)
      values (v_org, v_message, v_lead, v_contact, 'inbound', v_type, v_body, v_at, v_integration, v_e164)
      returning id into v_wm;
      -- WA-05 (owner (769) א): a media item waits for the worker's download, a location keeps its point (never fails the
      -- entry); owner (772) ב: an opt-out reply that cannot be judged now fails the entry, so Meta posts it again
      perform app.whatsapp_inbound_extras(v_org, v_integration, v_wm, v_type, v_item);
      v_received := v_received + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
      if v_hint = 'whatsapp:optout_failed' then
        -- owner (772) ב, the lead's review: the opt-out failed for another reason than a lock; Meta sends the post again.
        -- BACKLOG 17: counted (with the last SQLSTATE and message id) and logged as ONE app.platform_log line per business
        -- and UTC day by app.flush_whatsapp_drops after the day ended, never one line per Meta try (ids and codes only)
        v_retry := v_retry + 1;
        v_optout_failed := v_optout_failed + 1;
        v_optout_failed_state := case when v_detail ~ '^[0-9A-Z]{5}$' then v_detail end;
        v_optout_failed_id := v_id;
      elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03', '23505') then
        -- Meta sends the post again; what was stored is not stored twice
        v_retry := v_retry + 1;
      elsif v_hint = 'whatsapp:refused' then
        v_refused := v_refused + 1;
      elsif v_hint = 'whatsapp:failed' then
        v_failed := v_failed + 1;
      else
        v_failed := v_failed + 1;
        raise warning 'whatsapp message not stored (%): %', v_org, v_state;
      end if;
    end;
  end loop;

  -- review L2: what the business never got, counted for the day (a short row lock taken last, right before commit)
  perform app.whatsapp_drop_note(v_org, 0, v_ignored, v_refused, v_failed);
  -- BACKLOG 17: the opt-outs that failed, on the same day row
  perform app.whatsapp_optout_failed_note(v_org, v_optout_failed, v_optout_failed_state, v_optout_failed_id);
  return jsonb_build_object('status', 'ok', 'received', v_received, 'duplicates', v_duplicates, 'ignored', v_ignored,
                            'retry', v_retry, 'failed', v_failed, 'refused', v_refused, 'statuses', v_settled,
                            'optouts', v_optouts);
end;
$$;
revoke all on function public.whatsapp_inbound(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whatsapp_inbound(text, jsonb, jsonb) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א; a post can make up to 500 records through intake)
alter function public.whatsapp_inbound(text, jsonb, jsonb) set statement_timeout = '60s';