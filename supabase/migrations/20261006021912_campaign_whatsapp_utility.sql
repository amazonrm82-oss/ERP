-- =============================================================================
-- WA-07 (the bulk part, continued): a WhatsApp campaign may send an approved UTILITY template too, charged at its category
-- =============================================================================
-- 021698 sent only marketing templates. This file lets a campaign take any template Meta approved as marketing or utility,
-- with the same path and every existing check (estimate, owner/admin approval, the campaign queue at half the channel's
-- rate (946) ב, each recipient judged again against its segment when queued and sent (969) ב, the composer and its wallet
-- charge, the refusals):
--
-- * The consent stays the CAMPAIGN's: a campaign is a marketing message to a segment (905) א, so whatever the template's
--   category every recipient needs a recorded WhatsApp grant and no opt-out, when queued (app.campaign_consent_ok) and when
--   sent (the job keeps message_type 'marketing', so public.job_message_may_send applies app.consent_suppressed and
--   app.consent_granted to the number; lead's choice, owner question). The composer, unchanged, judges a utility send row by
--   its service rule (app.consent_service_blocked) on top.
-- * The "פרסומת" / "הסר" envelope (WA-04, app.whatsapp_marketing_envelope_problem) is Meta's marketing rule: judged for a
--   marketing template only (app.campaign_template_problem; the composer judges it again for marketing rows).
-- * app.campaign_template_problem (021696's body): category marketing or utility; the envelope for marketing only.
-- * app.campaign_enqueue_one (021762's body): the send row carries the template's own category, so the composer charges the
--   wallet at that category's price (WA-06) and refuses a row whose template changed category.
-- * app.campaign_job_refusal (021762's body): a WhatsApp campaign's template must still be a marketing or utility template
--   with no system mark.
-- * app.campaign_estimate_of (021701's body): the price per message is the template's category's (app.whatsapp_prices), and
--   the cost names the category.
-- * whatsapp_sends_automatic_shape (021698's): a campaign row is a template of category marketing or utility, no notice kind,
--   no sender; added not valid here and validated in the next file (RVW-136).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

alter table app.whatsapp_sends drop constraint if exists whatsapp_sends_automatic_shape;
alter table app.whatsapp_sends add constraint whatsapp_sends_automatic_shape
  check ((automatic is null and notice_kind is null)
         or (automatic = 'punch_card' and notice_kind in ('low', 'expiry') and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'meeting' and notice_kind in ('meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour')
             and kind = 'template' and category = 'utility' and sent_by is null)
         or (automatic = 'collection' and notice_kind = 'collection_reminder' and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'automation' and notice_kind is null and kind = 'template' and category in ('utility', 'marketing')
             and sent_by is null)
         or (automatic = 'campaign' and notice_kind is null and kind = 'template' and category in ('utility', 'marketing')
             and sent_by is null)) not valid;

-- ----------------------------------------------------------------------------
-- The template rule: 021696's body, a utility template too, the envelope for marketing only
-- ----------------------------------------------------------------------------
create or replace function app.campaign_template_problem(p_org uuid, p_channel text, p_message_template uuid,
                                                         p_whatsapp_template uuid, p_fields text[], p_strict boolean)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_tpl public.message_templates;
  v_wa public.whatsapp_cloud_templates;
begin
  if p_channel in ('email', 'sms') then
    if p_message_template is null then
      return 'no_template';
    end if;
    select * into v_tpl from public.message_templates t where t.organization_id = p_org and t.id = p_message_template;
    if v_tpl.id is null then
      return 'no_template';
    end if;
    if v_tpl.channel <> p_channel or v_tpl.message_type <> 'marketing' or v_tpl.notice_kind is not null then
      return 'template_kind';
    end if;
    if p_strict then
      if not v_tpl.is_active then
        return 'inactive';
      end if;
      return app.message_template_sendable(p_org, v_tpl.id);
    end if;
    return null;
  elsif p_channel = 'whatsapp' then
    if p_whatsapp_template is null then
      return 'no_template';
    end if;
    select * into v_wa from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_whatsapp_template;
    if v_wa.id is null then
      return 'no_template';
    end if;
    -- WA-07: a marketing or a utility template, as Meta approved it (the category the wallet charges)
    if v_wa.category not in ('marketing', 'utility') or v_wa.punch_card_kind is not null or v_wa.automatic_kind is not null
       or v_wa.meeting_link_button then
      return 'template_kind';
    end if;
    if p_strict then
      if v_wa.status <> 'approved' then
        return 'template_not_approved';
      end if;
      if coalesce(cardinality(p_fields), 0) <> v_wa.variables then
        return 'template_fields';
      end if;
      if v_wa.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_wa.body) is not null then
        return 'marketing_envelope';
      end if;
    end if;
    return null;
  end if;
  return 'channel';
end;
$$;
revoke all on function app.campaign_template_problem(uuid, text, uuid, uuid, text[], boolean) from public, anon, authenticated, service_role;
-- the person's (invoker) trigger reads it: it answers a code for the caller's own business only
grant execute on function app.campaign_template_problem(uuid, text, uuid, uuid, text[], boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The estimate: 021701's body, the price of the template's category
-- ----------------------------------------------------------------------------
create or replace function app.campaign_estimate_of(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
-- the rule of the large set-based readers (money_allocation_state, 021094): with unanalyzed estimates the planner joins the
-- recipients' addresses to the register in a nested loop (10,000 x 5,000 comparisons, about 5 s); hash joins take 0.1 s
set jit = off
set enable_nestloop = off
as $$
declare
  v_c public.campaigns;
  v_recipients integer := 0;
  v_eligible integer := 0;
  v_no_address integer := 0;
  v_no_consent integer := 0;
  v_key boolean;
  v_waiting boolean;
  v_kind text;
  v_hashes text[];
  v_in text[];
  v_cur text;
  v_state text;
  v_own boolean;
  v_block boolean;
  v_own_entry boolean;
  v_entry record;
  v_cost jsonb := '{}'::jsonb;
  v_body text;
  v_segments integer;
  v_balance numeric;
  v_loaded boolean;
  v_price numeric;
  v_cap integer;
  v_used integer;
  v_zone text;
  v_today date;
begin
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign;
  if v_c.id is null then
    return null;
  end if;
  -- finding 3: set-based. The queue's rule (app.consent_suppressed false and app.consent_granted true) is: the key, no
  -- opt-out of the channel still waiting for its hash, and the address's business-wide state 'in' (app.consent_state_of:
  -- not listed, and app.consent_register_walk_full's fold ending 'in'). Asking app.consent_state_of per address reads the
  -- business's whole register each time (its hash condition sits inside a CASE), about 1.4 ms an address at 5,000 entries,
  -- so here the fold runs once over the entries of the recipients' addresses, in the walk's order. KEEP IN STEP with
  -- app.consent_register_walk_full (021222) and app.consent_state_of (021210); test 557 compares them address by address.
  v_key := app.consent_key_present();
  v_waiting := exists (select 1 from public.consents c
                        where c.organization_id = p_org and c.channel = v_c.channel and c.address_hash is null
                          and c.hash_version = 1 and c.state in ('withdrawn', 'denied')
                          and not exists (select 1 from public.consents cx where cx.organization_id = c.organization_id and cx.cancels = c.id));
  v_kind := app.consent_address_kind(v_c.channel);
  with addr as (
    select nullif(btrim(case when v_c.channel = 'email' then coalesce(l.email, ct.email) else coalesce(l.phone, ct.phone) end), '') as address
      from public.campaign_recipients x
      left join public.leads l on x.lead_id is not null and l.organization_id = p_org and l.id = x.lead_id and l.deleted_at is null
      left join public.contacts ct on x.contact_id is not null and ct.organization_id = p_org and ct.id = x.contact_id and ct.deleted_at is null
     where x.organization_id = p_org and x.campaign_id = p_campaign and x.status = 'pending'
  )
  select count(*)::integer,
         count(*) filter (where a.address is null)::integer,
         coalesce(array_agg(case when a.address is not null and v_key and not v_waiting then
                                   app.consent_address_hash(p_org, v_kind,
                                                            case when v_kind = 'email' then nullif(lower(a.address), '')
                                                                 else app.normalize_phone(a.address) end)
                                 end), '{}'::text[])
    into v_recipients, v_no_address, v_hashes
    from addr a;
  v_in := '{}'::text[];
  v_cur := null;
  for v_entry in
    select h.hash, c.state, c.source, c.method, c.lift_method
      from (select distinct x.hash from unnest(v_hashes) x(hash) where x.hash is not null) h
      join public.consents c
        on c.organization_id = p_org and c.address_hash = h.hash and c.hash_version = 1 and c.channel = v_c.channel
       and c.state in ('granted', 'withdrawn', 'denied')
       and not exists (select 1 from public.consents cx where cx.organization_id = c.organization_id and cx.cancels = c.id)
     order by h.hash, c.created_at, c.seq
  loop
    if v_cur is distinct from v_entry.hash then
      if v_cur is not null and v_state = 'in' and not app.consent_listed(p_org, v_c.channel, v_cur, null) then
        v_in := v_in || v_cur;
      end if;
      v_cur := v_entry.hash;
      v_state := null;
      v_own := false;
      v_block := false;
    end if;
    -- app.consent_register_walk_full's step, unchanged
    if v_entry.state in ('withdrawn', 'denied') then
      v_own_entry := v_entry.source in ('preferences', 'preferences_staff_link') or (v_entry.source = 'unsubscribe' and v_entry.method = 'קישור הסרה');
      v_own := case when v_state = 'out' then v_own and v_own_entry else v_own_entry end;
      v_state := 'out';
      if v_entry.source = 'erasure' then
        v_block := true;
      end if;
    elsif v_state is null or v_state = 'in' then
      v_state := 'in';
    elsif v_entry.source = 'form' then
      v_state := 'in';
      v_block := false;
    elsif not v_block and v_entry.lift_method is not null then
      v_state := 'in';
    elsif not v_block and v_entry.source in ('preferences', 'preferences_staff_link') and v_own then
      v_state := 'in';
    end if;
  end loop;
  if v_cur is not null and v_state = 'in' and not app.consent_listed(p_org, v_c.channel, v_cur, null) then
    v_in := v_in || v_cur;
  end if;
  select count(*)::integer into v_eligible
    from unnest(v_hashes) x(hash) join unnest(v_in) y(hash) on y.hash = x.hash;
  v_no_consent := v_recipients - v_no_address - v_eligible;

  if v_c.channel = 'sms' then
    select t.body into v_body from public.message_templates t where t.organization_id = p_org and t.id = v_c.message_template_id;
    -- the marketing envelope added, the unsubscribe link counted at its length (about 45) and every other field at 12
    -- characters: an estimate; the composer charges the real count of each filled text
    v_body := app.sms_marketing_envelope(coalesce(v_body, ''));
    v_body := replace(v_body, '{קישור הסרה}', repeat('x', 45));
    v_body := regexp_replace(v_body, '[{][^{}]{1,40}[}]', repeat('x', 12), 'g');
    v_segments := greatest(app.sms_segments(v_body), 1);
    select b.balance, b.loaded_at is not null and b.cleared_at is null into v_balance, v_loaded
      from app.sms_balances b where b.organization_id = p_org;
    v_cost := jsonb_build_object('unit', 'sms_segments', 'per_message', v_segments, 'total', v_segments * v_eligible,
                                 'balance', case when coalesce(v_loaded, false) then v_balance end,
                                 'enough', coalesce(v_loaded, false) and v_balance >= v_segments * v_eligible);
  elsif v_c.channel = 'whatsapp' then
    -- WA-07: the price of the template's own category (marketing or utility), the one the composer charges
    select p.price_agorot into v_price from app.whatsapp_prices p
     where p.category = coalesce((select t.category from public.whatsapp_cloud_templates t
                                   where t.organization_id = p_org and t.id = v_c.whatsapp_template_id), 'marketing');
    select b.balance_agorot, b.loaded_at is not null and b.cleared_at is null into v_balance, v_loaded
      from app.whatsapp_balances b where b.organization_id = p_org;
    v_cost := jsonb_build_object('unit', 'agorot', 'per_message', v_price,
                                 'category', coalesce((select t.category from public.whatsapp_cloud_templates t
                                                        where t.organization_id = p_org and t.id = v_c.whatsapp_template_id), 'marketing'),
                                 'total', case when v_price is not null then ceil(v_price * v_eligible) end,
                                 'balance', case when coalesce(v_loaded, false) then floor(v_balance) end,
                                 'enough', v_price is not null and coalesce(v_loaded, false) and v_balance >= v_price * v_eligible);
  else
    -- email: the month's marketing cap in force (the business's, or the plan's quota) less what was counted this month
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
    v_today := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
    v_cap := least(app.message_business_cap(p_org, 'email'), app.message_plan_cap(p_org, 'email', 'month'));
    select coalesce(sum(u.marketing), 0)::integer into v_used from app.message_usage_days u
     where u.organization_id = p_org and u.channel = 'email'
       and u.day >= date_trunc('month', v_today)::date and u.day <= v_today;
    v_cost := jsonb_build_object('unit', 'emails', 'per_message', 1, 'total', v_eligible, 'cap', v_cap, 'used', v_used,
                                 'left', case when v_cap is not null then greatest(v_cap - v_used, 0) end,
                                 'day_cap', app.message_plan_cap(p_org, 'email', 'day'),
                                 'enough', v_cap is null or v_cap - v_used >= v_eligible);
  end if;
  return jsonb_build_object('recipients', v_recipients, 'eligible', v_eligible, 'no_address', v_no_address,
                            'no_consent', v_no_consent, 'channel', v_c.channel, 'cost', v_cost,
                            'paused', coalesce(app.customer_sending_paused(p_org), false), 'at', now());
end;
$$;
revoke all on function app.campaign_estimate_of(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The campaign's refusal at send time: 021762's body, a utility template too
-- ----------------------------------------------------------------------------
create or replace function app.campaign_job_refusal(p_job app.jobs) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_r public.campaign_recipients;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if not (p_job.payload ? 'campaign_id') then
    return null;
  end if;
  if coalesce(p_job.payload ->> 'campaign_id', '') !~ v_uuid or coalesce(p_job.payload ->> 'campaign_recipient_id', '') !~ v_uuid then
    return 'campaign_gone';
  end if;
  select * into v_c from public.campaigns c
   where c.organization_id = p_job.organization_id and c.id = (p_job.payload ->> 'campaign_id')::uuid;
  if v_c.id is null then
    return 'campaign_gone';
  end if;
  if v_c.status = 'cancelled' then
    return 'campaign_cancelled';
  end if;
  if v_c.status not in ('sending', 'done') then
    return 'campaign_changed';
  end if;
  if not coalesce(app.org_has_feature(p_job.organization_id, 'campaigns'), false) then
    return 'feature_off';
  end if;
  if (p_job.payload ->> 'channel') is distinct from v_c.channel
     or (v_c.channel in ('email', 'sms') and (p_job.payload ->> 'template_id') is distinct from v_c.message_template_id::text) then
    return 'campaign_changed';
  end if;
  -- finding 8: the template is still a marketing template without a system mark
  if v_c.channel in ('email', 'sms') and not exists (
       select 1 from public.message_templates t
        where t.organization_id = v_c.organization_id and t.id = v_c.message_template_id
          and t.channel = v_c.channel and t.message_type = 'marketing' and t.notice_kind is null) then
    return 'template_changed';
  end if;
  if v_c.channel = 'whatsapp' and not exists (
       select 1 from public.whatsapp_cloud_templates t
        where t.organization_id = v_c.organization_id and t.id = v_c.whatsapp_template_id
          and t.category in ('marketing', 'utility') and t.punch_card_kind is null and t.automatic_kind is null) then
    return 'template_changed';
  end if;
  select * into v_r from public.campaign_recipients r
   where r.organization_id = p_job.organization_id and r.id = (p_job.payload ->> 'campaign_recipient_id')::uuid;
  if v_r.id is null or v_r.campaign_id <> v_c.id or v_r.status <> 'queued' or v_r.job_id is distinct from p_job.id then
    return 'campaign_recipient_gone';
  end if;
  -- RVW-247 (ב) (021723): the job still names the recipient's own record, or the recipient is a lead converted since into
  -- the contact the job now names (app.convert_waiting_messages moves a waiting message to the lead's contact only when the
  -- address for its channel is the same, so it is the same agreed address); anything else (a merge, another record) stays
  -- refused
  if v_r.lead_id::text is not distinct from (p_job.payload ->> 'lead_id')
     and v_r.contact_id::text is not distinct from (p_job.payload ->> 'contact_id') then
    -- owner (969) ב: still in the campaign's segment (a static segment: still a member; a dynamic one: its filter holds
    -- for the recipient row's record, the converted lead itself on the converted path; cannot judge = refused)
    return app.campaign_segment_refusal(v_c, v_r);
  end if;
  if v_r.lead_id is not null and not (p_job.payload ? 'lead_id')
     and coalesce(p_job.payload ->> 'contact_id', '') ~ v_uuid
     and exists (select 1 from public.leads l
                  where l.organization_id = p_job.organization_id and l.id = v_r.lead_id
                    and l.converted_contact_id = (p_job.payload ->> 'contact_id')::uuid) then
    -- owner (969) ב: still in the campaign's segment (a static segment: still a member; a dynamic one: its filter holds
    -- for the recipient row's record, the converted lead itself on the converted path; cannot judge = refused)
    return app.campaign_segment_refusal(v_c, v_r);
  end if;
  return 'campaign_recipient_gone';
end;
$$;
revoke all on function app.campaign_job_refusal(app.jobs) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- One recipient into the queue: 021762's body, the send row in the template's own category
-- ----------------------------------------------------------------------------
create or replace function app.campaign_enqueue_one(p_campaign public.campaigns, p_recipient public.campaign_recipients)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_campaign.organization_id;
  v_live boolean;
  v_address text;
  v_payload jsonb;
  v_job uuid;
  v_tpl public.whatsapp_cloud_templates;
  v_vars text[];
  v_segment text;
begin
  select true into v_live
    from (select 1 from public.leads l
           where p_recipient.lead_id is not null and l.organization_id = v_org and l.id = p_recipient.lead_id and l.deleted_at is null
          union all
          select 1 from public.contacts c
           where p_recipient.contact_id is not null and c.organization_id = v_org and c.id = p_recipient.contact_id and c.deleted_at is null) x
   limit 1;
  if not coalesce(v_live, false) then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'record_gone' where r.id = p_recipient.id;
    return 'record_gone';
  end if;
  -- owner (969) ב: a recipient no longer in the campaign's segment is skipped (segment_left | segment_gone |
  -- segment_unjudged); the send check judges it again when its message goes
  v_segment := app.campaign_segment_refusal(p_campaign, p_recipient);
  if v_segment is not null then
    update public.campaign_recipients r set status = 'skipped', skip_reason = replace(v_segment, 'campaign_', '') where r.id = p_recipient.id;
    return replace(v_segment, 'campaign_', '');
  end if;
  v_address := app.campaign_recipient_address(v_org, p_campaign.channel, p_recipient.lead_id, p_recipient.contact_id);
  if v_address is null then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'no_address' where r.id = p_recipient.id;
    return 'no_address';
  end if;
  if not app.campaign_consent_ok(v_org, p_campaign.channel, v_address) then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'consent' where r.id = p_recipient.id;
    return 'consent';
  end if;
  if p_campaign.channel = 'whatsapp' then
    -- WA-07: an approved marketing or utility Cloud template of the campaign (no system mark), its values filled now from the closed
    -- field list (as an automation step's, 021644), the business able to send WhatsApp (the key, a verified live number,
    -- a loaded wallet); the composer judges all of it again at send time and charges the wallet
    if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) or app.whatsapp_send_connection(v_org) is null
       or not exists (select 1 from app.whatsapp_balances b
                       where b.organization_id = v_org and b.loaded_at is not null and b.cleared_at is null) then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'whatsapp_unavailable' where r.id = p_recipient.id;
      return 'whatsapp_unavailable';
    end if;
    if app.campaign_template_problem(v_org, 'whatsapp', null, p_campaign.whatsapp_template_id, p_campaign.whatsapp_fields, true) is not null then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'template' where r.id = p_recipient.id;
      return 'template';
    end if;
    select * into v_tpl from public.whatsapp_cloud_templates t
     where t.organization_id = v_org and t.id = p_campaign.whatsapp_template_id;
    v_vars := app.whatsapp_automation_field_values(v_org, p_recipient.contact_id, p_recipient.lead_id, null, v_tpl.variables,
                                                   case when v_tpl.variables > 0 then p_campaign.whatsapp_fields end, v_tpl.language);
    if v_vars is null then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'variables' where r.id = p_recipient.id;
      return 'variables';
    end if;
    v_payload := jsonb_build_object('channel', 'whatsapp', 'message_type', 'marketing',
                                    'campaign_id', p_campaign.id, 'campaign_recipient_id', p_recipient.id)
                 || case when p_recipient.lead_id is not null then jsonb_build_object('lead_id', p_recipient.lead_id)
                         else jsonb_build_object('contact_id', p_recipient.contact_id) end;
    v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
    -- a send row marked automatic 'campaign' (no sender: the campaign is the business's, approved by an owner or admin);
    -- the composer treats it as a template send with the values kept here
    insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, kind, template_id, variables, category, automatic)
    values (v_job, v_org, p_recipient.lead_id, p_recipient.contact_id, 'template', v_tpl.id, v_vars, v_tpl.category, 'campaign');
    update public.campaign_recipients r set status = 'queued', job_id = v_job, queued_at = now(), skip_reason = null
     where r.id = p_recipient.id;
    return 'queued';
  end if;
  if p_campaign.channel not in ('email', 'sms') then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'channel_unavailable' where r.id = p_recipient.id;
    return 'channel_unavailable';
  end if;
  v_payload := jsonb_build_object('channel', p_campaign.channel, 'message_type', 'marketing',
                                  'template_id', p_campaign.message_template_id,
                                  'campaign_id', p_campaign.id, 'campaign_recipient_id', p_recipient.id)
               || case when p_recipient.lead_id is not null then jsonb_build_object('lead_id', p_recipient.lead_id)
                       else jsonb_build_object('contact_id', p_recipient.contact_id) end;
  v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
  update public.campaign_recipients r set status = 'queued', job_id = v_job, queued_at = now(), skip_reason = null
   where r.id = p_recipient.id;
  return 'queued';
end;
$$;
revoke all on function app.campaign_enqueue_one(public.campaigns, public.campaign_recipients) from public, anon, authenticated, service_role;
