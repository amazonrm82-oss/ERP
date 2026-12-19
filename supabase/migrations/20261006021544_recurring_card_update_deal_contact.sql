-- =============================================================================
-- SUB-08, owner's answer (801) ב (19 December 2026): the card-update notice of a billing with no contact goes to its deal's
-- contact; "ובלי איש קשר גם בעסקה: לא נשלחת, רק משימה לנציג"
-- =============================================================================
-- 021531 sent the notice only to the recurring billing's own contact, so a company's billing (no contact) recorded
-- `no_customer` and sent nothing. Now the person is app.recurring_card_update_contact: the billing's own contact when it has
-- one (a binned own contact is still no_customer: never moved to the deal's), else the contact of the billing's deal, read in
-- the same business and only while the deal is not in the bin. With neither, nothing is queued and the row is recorded
-- `no_customer`; the rep's collection task that app.recurring_charge_failure already makes stays the only action (nothing new
-- is added). app.recurring_card_update_queue picks the person by that rule (the contact itself must be live, as before), and
-- app.recurring_card_update_refusal, which both composers ask right before sending, refuses `customer_changed` unless the
-- queued contact is STILL that person (the deal's contact changed, the deal was binned, or the billing got a contact of its
-- own). Every other line of both bodies is 021531's, unchanged; the composers are not redefined. No new grant: all three are
-- definer functions no role may execute. No statement starts with drop; nothing is deleted; safe to run twice.

-- the person a card-update notice goes to (null = nobody): the billing's own contact, else its deal's live contact
create or replace function app.recurring_card_update_contact(p_org uuid, p_contact uuid, p_deal uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_contact is not null then p_contact
    when p_deal is null then null
    else (select d.contact_id from public.deals d
           where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null)
  end
$$;
revoke all on function app.recurring_card_update_contact(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.recurring_card_update_refusal(p_org uuid, p_job app.jobs, p_contact uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.recurring_card_update_messages;
  v_c public.recurring_charges;
  v_b public.recurring_billings;
  v_setup app.recurring_charge_setups;
  v_on boolean;
  v_saved timestamptz;
begin
  select * into v_row from app.recurring_card_update_messages r
   where r.organization_id = p_org and r.job_id = p_job.id
     and r.charge_id::text = (p_job.payload ->> 'recurring_charge_id');
  if v_row.cycle_id is null or v_row.outcome <> 'queued' then
    return 'charge_changed';
  end if;
  select * into v_c from public.recurring_charges r where r.organization_id = p_org and r.id = v_row.charge_id;
  if v_c.id is null or v_c.attempt <> 1 or v_c.status <> 'failed' or v_c.cycle_id <> v_row.cycle_id then
    return 'charge_changed';
  end if;
  if app.recurring_cycle_settled(p_org, v_c.cycle_id) then
    return 'cycle_settled';
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = v_c.billing_id;
  if v_b.id is null or v_b.status <> 'active' then
    return 'billing_changed';
  end if;
  -- owner (801) ב: the billing's own contact, else (none on the billing) its deal's live contact
  if p_contact is null or app.recurring_card_update_contact(p_org, v_b.contact_id, v_b.deal_id) is distinct from p_contact
     or not exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null) then
    return 'customer_changed';
  end if;
  if not coalesce(app.recurring_charge_keys_ok(p_org), false) then
    return 'feature_off';
  end if;
  select s.recurring_charge_customer_notice into v_on from public.org_document_settings s where s.organization_id = p_org;
  if not coalesce(v_on, true) then
    return 'notice_off';
  end if;
  select * into v_setup from app.recurring_charge_setups s where s.organization_id = p_org and s.charge_id = v_c.id;
  select m.card_saved_at into v_saved from public.recurring_charge_methods m
   where m.organization_id = p_org and m.billing_id = v_c.billing_id;
  if v_setup.status = 'saved' or v_saved > v_row.created_at then
    return 'card_saved';
  end if;
  if app.recurring_card_update_url(p_org, v_c.id) is null then
    return 'page_gone';
  end if;
  return null;
end;
$$;
revoke all on function app.recurring_card_update_refusal(uuid, app.jobs, uuid) from public, anon, authenticated, service_role;

create or replace function app.recurring_card_update_queue(p_charge uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_b public.recurring_billings;
  v_org uuid;
  v_zone text;
  v_on boolean;
  v_contact uuid;
  v_phone text;
  v_email text;
  v_preferred text;
  v_locale text;
  v_sms boolean;
  v_try text;
  v_template uuid;
  v_channel text;
  v_blocked boolean := false;
  v_problem text;
  v_outcome text;
  v_job uuid;
  v_event timestamptz;
begin
  select * into v_c from public.recurring_charges r where r.id = p_charge;
  if v_c.id is null or v_c.attempt <> 1 or v_c.status <> 'failed' then
    return null;
  end if;
  v_org := v_c.organization_id;
  if exists (select 1 from app.recurring_card_update_messages r where r.organization_id = v_org and r.cycle_id = v_c.cycle_id) then
    return null;
  end if;
  -- only with the provider's page made for this decline
  if app.recurring_card_update_url(v_org, v_c.id) is null then
    return null;
  end if;
  if app.recurring_cycle_settled(v_org, v_c.cycle_id) then
    return null;
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = v_org and b.id = v_c.billing_id;
  if v_b.id is null or v_b.status <> 'active' or not coalesce(app.recurring_charge_keys_ok(v_org), false) then
    return null;
  end if;

  begin
    select s.recurring_charge_customer_notice into v_on from public.org_document_settings s where s.organization_id = v_org;
    -- the person the cycle is charged to: the billing's own live contact; owner (801) ב: a billing with none (a company's)
    -- goes to its deal's live contact; with neither nothing is sent (the rep's collection task stays the only action)
    select c.id, nullif(btrim(coalesce(c.phone_e164, '')), ''), nullif(btrim(coalesce(c.email, '')), ''), c.preferred_channel
      into v_contact, v_phone, v_email, v_preferred
      from public.contacts c
     where c.organization_id = v_org and c.id = app.recurring_card_update_contact(v_org, v_b.contact_id, v_b.deal_id)
       and c.deleted_at is null;
    v_sms := coalesce(app.sms_channel_open(v_org), false);
    v_outcome := case
      when not coalesce(v_on, true) then 'off'
      when not coalesce(app.org_writable(v_org), false) then 'not_writable'
      when v_contact is null then 'no_customer'
      when not ((v_sms and v_phone is not null) or v_email is not null) then 'no_address'
    end;
    if v_outcome is null then
      perform app.seed_recurring_card_update_templates(v_org);
      v_locale := app.customer_locale(v_org, v_contact);
      -- the contact's preferred channel when it is SMS or email, else SMS, else email: the first with an address and an active
      -- template in the customer's language whose address is not service-blocked
      foreach v_try in array array[case when v_preferred in ('sms', 'email') then v_preferred end, 'sms', 'email'] loop
        continue when v_try is null or v_template is not null;
        continue when v_try = 'sms' and not (v_sms and v_phone is not null);
        continue when v_try = 'email' and v_email is null;
        -- HEB-07 (685) ב: an English customer is reached on this channel or not at all (a block still moves on)
        exit when v_locale = 'en'
              and not exists (select 1 from public.message_templates t
                               where t.organization_id = v_org and t.channel = v_try and t.is_active
                                 and t.message_type = 'collection' and t.notice_kind = 'recurring_card_update'
                                 and t.locale = 'en');
        continue when not exists (select 1 from public.message_templates t
                                   where t.organization_id = v_org and t.channel = v_try and t.is_active
                                     and t.message_type = 'collection' and t.notice_kind = 'recurring_card_update'
                                     and app.template_locale_ok(t.locale, v_locale));
        if coalesce(app.consent_service_blocked(v_org, v_try, case when v_try = 'email' then v_email else v_phone end), true) then
          v_blocked := true;
          continue;
        end if;
        select t.id, t.channel into v_template, v_channel
          from public.message_templates t
         where t.organization_id = v_org and t.channel = v_try and t.is_active
           and t.message_type = 'collection' and t.notice_kind = 'recurring_card_update'
           and app.template_locale_ok(t.locale, v_locale)
         order by (t.locale = 'en') desc, t.created_at, t.id
         limit 1;
      end loop;
      if v_template is null then
        v_outcome := case when v_blocked then 'blocked' else 'no_template' end;
      else
        v_problem := app.message_template_sendable(v_org, v_template);
        if v_problem is not null then
          perform app.message_send_refused(v_org, v_template, v_problem);
          v_outcome := 'template';
        end if;
      end if;
    end if;
    if v_outcome is null then
      -- valid to the end of the day of the last retry (day 7 after the first failure, the business's zone)
      v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = v_org));
      v_event := (app.recurring_today(v_org) + (app.recurring_retry_days())[3] + 1)::timestamp at time zone v_zone;
      v_job := app.enqueue_job(
        v_org, 'message.send',
        jsonb_build_object('channel', v_channel, 'message_type', 'collection', 'template_id', v_template,
                           'contact_id', v_contact, 'recurring_charge_id', v_c.id,
                           'event_at', to_char(v_event at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
      v_outcome := 'queued';
    end if;
  exception
    when deadlock_detected or serialization_failure or lock_not_available then
      raise;
    when others then
      raise warning 'recurring card update notice of charge % failed (SQLSTATE %)', v_c.id, sqlstate;
      v_outcome := 'failed';
      v_job := null;
      v_channel := null;
  end;
  insert into app.recurring_card_update_messages (organization_id, cycle_id, charge_id, billing_id, contact_id, job_id, channel, outcome)
  values (v_org, v_c.cycle_id, v_c.id, v_c.billing_id, v_contact, v_job, case when v_job is not null then v_channel end, v_outcome)
  on conflict (organization_id, cycle_id) do nothing;
  return v_outcome;
end;
$$;
revoke all on function app.recurring_card_update_queue(uuid) from public, anon, authenticated, service_role;
