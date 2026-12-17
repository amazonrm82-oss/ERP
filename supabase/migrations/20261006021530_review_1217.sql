-- Weekly review 2026-12-17 (RVW-204, RVW-205, RVW-212). Safe to run twice: create or replace only, grants restated as they
-- were, a comment and a trigger made with create or replace. No existing row is changed by this file.
--
-- RVW-204: a conversation assigned to a member who is suspended or becomes a viewer is no longer assigned to them
--   (trigger memberships_conversation_assignee_off, as memberships_business_page_owner_off), and public.transfer_records
--   (020875's body) also moves conversation_states.assigned_to from the person to the new owner, only where the new owner
--   may take that conversation (app.conversation_assignee_ok); others stay as they were. It answers 'conversations', and
--   the new owner's notice names them (" שיחות בתיבה: N." after the counts, only when N > 0) and is sent for them alone too.
--   Accepted (review):
--   * suspending a person BEFORE the handover clears their conversations to "unassigned" (the trigger runs first), so a
--     handover after it has none to move; hand over first, then suspend, to keep them assigned;
--   * transfer_records and the trigger update state rows without app.conversation_lock, so a rare 40P01 with a message
--     insert or a merge fold on the same row is possible (the message side swallows it with a warning; the transfer
--     answers an error and can be retried);
--   * the two clearings and the handover's move write no audit entry and send no "assigned to you" notice (the triggers
--     judge only a person's write), and a conversation on a record the new owner cannot read stays with the old owner.
-- RVW-205: app.merge_conversation_state (021495's body): when the kept lead is converted, the duplicate's state is folded
--   into the converted contact's row (as 021494 did for the messages), never into the hidden lead row.
-- RVW-212: (a) app.whatsapp_balances' floor `balance_agorot >= -500` must equal -app.whatsapp_service_overdraft(); a comment
--   on the constraint says so and test 474 compares them. (b) app.whatsapp_template_fill substitutes in one pass, so a value
--   holding "{{1}}" is never expanded again (= fillCloudTemplate()). (c) public.whatsapp_job_compose (021500's body) stamps
--   charged_at again when a charge is taken after a give-back.

-- ----------------------------------------------------------------------------
-- RVW-204: a suspended member or a viewer holds no conversation
-- ----------------------------------------------------------------------------
create or replace function app.memberships_conversation_assignee_off() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status <> 'active' or new.role = 'viewer' then
    update public.conversation_states s
       set assigned_to = null
     where s.organization_id = new.organization_id and s.assigned_to = new.user_id;
  end if;
  return null;
end;
$$;
revoke all on function app.memberships_conversation_assignee_off() from public, anon, authenticated, service_role;

create or replace trigger memberships_conversation_assignee_off after update of status, role on public.memberships
  for each row
  when (new.status <> 'active' or new.role = 'viewer')
  execute function app.memberships_conversation_assignee_off();

-- 020875's body, plus the conversations' assignee (update and count). Every other line unchanged.
create or replace function public.transfer_records(p_org uuid, p_from uuid, p_to uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_leads int; v_contacts int; v_companies int; v_deals int; v_tasks int; v_meetings int;
  v_quotes int; v_orders int; v_conversations int;
  v_from_name text;
begin
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_from = p_to then
    raise exception 'the same person' using errcode = '22023';
  end if;
  if not exists (select 1 from public.memberships m where m.organization_id = p_org and m.user_id = p_from) then
    raise exception 'not a member' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = p_to and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'the new owner must be an active user who can edit' using errcode = 'P0001', hint = 'transfer:target';
  end if;

  perform set_config('app.bulk_transfer', 'on', true);
  perform set_config('app.automation_running', 'on', true);

  update public.leads set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_leads = row_count;
  update public.contacts set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_contacts = row_count;
  update public.companies set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_companies = row_count;
  update public.deals set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_deals = row_count;
  update public.tasks set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_tasks = row_count;
  -- meetings have no recycle bin: every meeting they organize moves
  update public.meetings set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_meetings = row_count;

  -- quotes and orders keep their owner for every other writer (app.quotes_check, app.orders_check);
  -- app.document_owner_transfer moves it while these settings name this handover
  perform set_config('app.owner_transfer_org', p_org::text, true);
  perform set_config('app.owner_transfer_from', p_from::text, true);
  perform set_config('app.owner_transfer_to', p_to::text, true);
  update public.quotes set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_quotes = row_count;
  update public.orders set owner_id = p_to where organization_id = p_org and owner_id = p_from;
  get diagnostics v_orders = row_count;
  perform set_config('app.owner_transfer_org', '', true);
  perform set_config('app.owner_transfer_from', '', true);
  perform set_config('app.owner_transfer_to', '', true);

  -- RVW-204: the inbox's assignee moves too, only to a conversation the new owner may take (the records above moved first)
  update public.conversation_states s set assigned_to = p_to
   where s.organization_id = p_org and s.assigned_to = p_from
     and app.conversation_assignee_ok(p_org, s.lead_id, s.contact_id, p_to);
  get diagnostics v_conversations = row_count;

  perform set_config('app.bulk_transfer', 'off', true);
  perform set_config('app.automation_running', 'off', true);

  select coalesce(nullif(p.full_name, ''), p.email) into v_from_name from public.profiles p where p.id = p_from;
  -- RVW-204: the conversations count too, and are named in the body only when there are any (notification-text.ts
  -- reads the optional ending)
  if v_leads + v_contacts + v_companies + v_deals + v_tasks + v_meetings + v_quotes + v_orders + v_conversations > 0
     and p_to is distinct from auth.uid() then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_org, p_to, 'assigned', 'הועברו אליכם רשומות של ' || coalesce(v_from_name, 'משתמש'),
            format('%s לידים, %s אנשי קשר, %s חברות, %s עסקאות, %s משימות, %s פגישות, %s הצעות מחיר ו-%s הזמנות.',
                   v_leads, v_contacts, v_companies, v_deals, v_tasks, v_meetings, v_quotes, v_orders)
            || case when v_conversations > 0 then format(' שיחות בתיבה: %s.', v_conversations) else '' end);
  end if;

  return jsonb_build_object('leads', v_leads, 'contacts', v_contacts, 'companies', v_companies, 'deals', v_deals,
                            'tasks', v_tasks, 'meetings', v_meetings, 'quotes', v_quotes, 'orders', v_orders,
                            'conversations', v_conversations);
end;
$$;
revoke all on function public.transfer_records(uuid, uuid, uuid) from public, anon;
grant execute on function public.transfer_records(uuid, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- RVW-205: a merge into a converted lead folds into its contact
-- ----------------------------------------------------------------------------
create or replace function app.merge_conversation_state() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_contact uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null and v_merged <> new.lead_id then
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      perform app.conversation_fold_quietly(new.organization_id, v_merged, null, null, v_contact);
    else
      perform app.conversation_fold_quietly(new.organization_id, v_merged, null, new.lead_id, null);
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    perform app.conversation_fold_quietly(new.organization_id, null, v_merged, null, new.contact_id);
  end if;
  return null;
end;
$$;
revoke all on function app.merge_conversation_state() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- RVW-212 (a): the wallet's floor and the overdraft move together
-- ----------------------------------------------------------------------------
do $$
declare
  v_name text;
begin
  select c.conname into v_name
    from pg_constraint c
   where c.conrelid = 'app.whatsapp_balances'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%balance_agorot >=%';
  if v_name is not null then
    execute format('comment on constraint %I on app.whatsapp_balances is %L', v_name,
                   'RVW-212: the floor must equal -app.whatsapp_service_overdraft() (500 agorot); change both together (test 474 compares them)');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- RVW-212 (b): one pass, so a value is never read as a placeholder (= fillCloudTemplate())
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_template_fill(p_body text, p_values text[]) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_out text := '';
  v_rest text := p_body;
  v_m text[];
  v_token text;
  v_pos integer;
  v_n integer;
begin
  if p_body is null then
    return null;
  end if;
  loop
    v_m := regexp_match(v_rest, '[{][{]([1-9][0-9]{0,5})[}][}]');
    exit when v_m is null;
    v_token := '{{' || v_m[1] || '}}';
    v_pos := strpos(v_rest, v_token);
    v_n := v_m[1]::integer;
    v_out := v_out || left(v_rest, v_pos - 1)
             || case when v_n <= coalesce(cardinality(p_values), 0) then p_values[v_n] else v_token end;
    v_rest := substr(v_rest, v_pos + length(v_token));
  end loop;
  return v_out || v_rest;
end;
$$;
revoke all on function app.whatsapp_template_fill(text, text[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- RVW-212 (c): public.whatsapp_job_compose, 021500's body with only the charged_at stamp changed
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_org public.organizations;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_raw_phone text;
  v_on boolean;
  v_deal_contact uuid;
  v_conn public.integrations;
  v_secret text;
  v_tpl public.whatsapp_cloud_templates;
  v_charge text;
  v_refusal text;
  v_answer jsonb;
  v_last_conn uuid;
  v_from text;
  v_card public.punch_cards;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j set composed_lease = p_lease where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'whatsapp' then
    -- review (2): every refusal gives the count back
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'not_whatsapp');
  end if;
  select * into v_send from app.whatsapp_sends s
   where s.job_id = p_job and s.organization_id = v_job.organization_id for update;
  if v_send.job_id is null then
    -- review (2): a message an automatic chooser queued on WhatsApp (PKG-03's punch card notice, from a message template):
    -- a Cloud message outside the window needs an approved Meta template, which such a template is not, so nothing is
    -- sent; the count back, and the owners told once a day per template (never silent)
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_send_refused(v_job.organization_id,
                                     case when (v_job.payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (v_job.payload ->> 'template_id')::uuid end,
                                     'whatsapp_unsupported');
    return jsonb_build_object('refused', 'whatsapp_unsupported');
  end if;
  update app.whatsapp_sends s
     set counted_on = coalesce(s.counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                                from public.organizations o where o.id = s.organization_id))
   where s.job_id = p_job;
  select s.counted_on into v_send.counted_on from app.whatsapp_sends s where s.job_id = p_job;

  -- every refusal below (not the waits) gives the count and the job's charge back
  <<judge>>
  begin
    select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
    if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
      v_refusal := 'not_writable';
      exit judge;
    end if;
    if coalesce(app.customer_sending_paused(v_org.id), true) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'whatsapp_inbox'), false) then
      v_refusal := 'feature_off';
      exit judge;
    end if;
    -- review (8): the person who sent it is still an active member who writes (never a viewer); (773) ג an automatic punch
    -- card send has no sender and is judged below as PKG-03's sender
    if v_send.automatic is null and v_send.sent_by is null then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    if v_send.automatic is null and not exists (
         select 1 from public.memberships m
          where m.organization_id = v_org.id and m.user_id = v_send.sent_by and m.status = 'active' and m.role <> 'viewer') then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    -- the record, live, with its CURRENT phone; the send row and the payload name the same record
    v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'lead_id')::uuid end;
    v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then (v_job.payload ->> 'contact_id')::uuid end;
    if num_nonnulls(v_lead, v_contact) <> 1 or v_lead is distinct from v_send.lead_id or v_contact is distinct from v_send.contact_id then
      v_refusal := 'no_customer';
      exit judge;
    end if;
    if v_lead is not null then
      select l.phone_e164, l.phone into v_phone, v_raw_phone
        from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
    else
      select c.phone_e164, c.phone into v_phone, v_raw_phone
        from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
    end if;
    if not found then
      v_refusal := 'record_gone';
      exit judge;
    end if;
    if nullif(btrim(coalesce(v_phone, '')), '') is null then
      v_refusal := 'no_phone';
      exit judge;
    end if;
    -- the number the send check judged (the record's typed phone, normalized)
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      v_refusal := 'address_changed';
      exit judge;
    end if;
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- owner (770) ב: the live verified connection the customer last wrote to, else the business's first; its token's ciphertext
    select * into v_conn from public.integrations i
     where i.organization_id = v_org.id and i.id = app.whatsapp_record_connection(v_org.id, v_lead, v_contact);
    select s.ciphertext into v_secret from app.integration_secrets s
     where s.organization_id = v_org.id and s.integration_id = v_conn.id;
    if v_conn.id is null or v_secret is null then
      v_refusal := 'no_number';
      exit judge;
    end if;
    if v_send.kind = 'text' then
      if v_send.body is null then
        v_refusal := 'unsupported';
        exit judge;
      end if;
      if coalesce(app.whatsapp_window_until(v_org.id, v_lead, v_contact) > now(), false) is not true then
        v_refusal := 'window_closed';
        exit judge;
      end if;
      -- (770) ב and the delta review: the customer's newest inbound message names the connection it came in on and the number
      -- it came from. Free text goes only from that connection (none recorded = refused, fail closed) and only to that
      -- number, while it is still one of the record's own numbers (its phone, or a contact's further phone); else refused
      select w.integration_id, w.from_e164 into v_last_conn, v_from
        from public.whatsapp_messages w
       where w.organization_id = v_org.id and w.direction = 'inbound'
         and ((v_lead is not null and w.lead_id = v_lead) or (v_contact is not null and w.contact_id = v_contact))
       order by w.occurred_at desc, w.id desc
       limit 1;
      if v_last_conn is null or v_last_conn is distinct from v_conn.id then
        v_refusal := 'window_other_connection';
        exit judge;
      end if;
      if v_from is null then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
      if v_from is distinct from v_phone then
        if v_contact is not null and exists (
             select 1 from public.contact_channels ch
              where ch.organization_id = v_org.id and ch.contact_id = v_contact and ch.kind = 'phone' and ch.value_e164 = v_from) then
          v_phone := v_from;
        else
          v_refusal := 'window_other_number';
          exit judge;
        end if;
      end if;
    else
      select * into v_tpl from public.whatsapp_cloud_templates t
       where t.organization_id = v_org.id and t.id = v_send.template_id for share;
      if v_tpl.id is null or v_tpl.status <> 'approved' or v_tpl.category <> v_send.category then
        v_refusal := 'template_not_approved';
        exit judge;
      end if;
      if v_tpl.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_tpl.body) is not null then
        v_refusal := 'marketing_envelope';
        exit judge;
      end if;
      -- (773) ג: PKG-03's FUTURE SENDER: the card re-read by punch_card_id, scoped to the job's business and contact, active,
      -- held or paid for by that contact, not past its last day; the key and the business's switch; the template still
      -- marked; the values filled again from the card now
      if v_send.automatic = 'punch_card' then
        -- review 4: the template still carries the notice's own kind
        if (v_job.payload ->> 'message_type') is distinct from 'punch_card_notice'
           or v_contact is null or v_tpl.punch_card_kind is null
           or v_tpl.punch_card_kind is distinct from v_send.notice_kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- review 6: by the primary key (the payload's id checked first)
        if (v_job.payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_card from public.punch_cards c
           where c.organization_id = v_org.id and c.id = (v_job.payload ->> 'punch_card_id')::uuid;
        end if;
        if v_card.id is null or v_card.status <> 'active'
           or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact)
           or (v_card.expires_on is not null
               and v_card.expires_on < (now() at time zone app.intake_zone(v_org.timezone))::date) then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
          v_refusal := 'messages_off';
          exit judge;
        end if;
        v_send.variables := app.punch_card_whatsapp_values(v_org.id, v_card.id, v_contact, v_send.notice_kind, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables then
        v_refusal := 'template_changed';
        exit judge;
      end if;
    end if;
    -- consent again on the number the message goes to (review of 15 December 2026: judged after the free text's number): a service category (free text the customer opened, utility, authentication) is refused
    -- only on the blocklist or an erasure block; marketing needs no opt-out and a recorded grant (cannot check = refused)
    if v_send.category <> 'marketing' then
      v_on := app.consent_service_blocked(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_blocked';
        exit judge;
      end if;
    else
      v_on := app.consent_suppressed(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_suppressed';
        exit judge;
      elsif app.consent_granted(v_org.id, 'whatsapp', v_phone) is not true then
        v_refusal := 'consent_missing';
        exit judge;
      end if;
    end if;
    -- 24 hours of waiting for the wallet: refused
    if v_send.balance_wait_since is not null and v_send.balance_wait_since < now() - interval '24 hours' then
      v_refusal := 'whatsapp_balance_expired';
      exit judge;
    end if;
  end judge;

  if v_refusal is not null then
    -- as SMS: every refusal but 'stale' gives the count back ('paused' too: the next try is counted again)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', v_refusal);
  end if;

  -- WA-06: the charge, idempotent per job (a later try of a charged job charges nothing again)
  v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  if v_charge in ('no_balance', 'no_room') then
    -- as SMS-06's balance wait: the count and the rate slot back, the attempt not counted, tried again in 15 minutes
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_rate_give_back(v_org.id, 'whatsapp', date_trunc('minute', now()));
    -- review (8): a cap waiter, so the owners' "cancel the waiting" (public.message_cancel_waiting) takes it
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:whatsapp_balance',
                          cap_wait = 'whatsapp_balance'
     where j.id = p_job;
    update app.whatsapp_sends s set balance_wait_since = coalesce(s.balance_wait_since, now()) where s.job_id = p_job;
    return jsonb_build_object('refused', 'whatsapp_balance');
  elsif v_charge is not null then
    -- no customer price (or an unknown category): never sent (fail closed)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'no_price');
  end if;
  -- RVW-212 (c): a charge taken again after a give-back (refunded_at set) is stamped now; a later try of a job still
  -- charged (app.whatsapp_balance_charge charged nothing again) keeps the time of its charge
  update app.whatsapp_sends s
     set balance_wait_since = null,
         charged_at = case when s.charged_at is null or s.refunded_at is not null then now() else s.charged_at end,
         refunded_at = null
   where s.job_id = p_job;

  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables));
end;
$$;
revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;
