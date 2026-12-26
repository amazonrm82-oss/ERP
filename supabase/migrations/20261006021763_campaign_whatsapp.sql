-- =============================================================================
-- WA-07 (the bulk part): a WhatsApp campaign sends a template Meta approved to a segment through the same path
-- =============================================================================
-- Owner's answer (905) א: WhatsApp is included through the same queue, only with approved templates. The out-of-hours
-- auto-reply and the routing menu of WA-07 are not built here.
--
-- * app.campaign_enqueue_one (021762's body plus one branch): a WhatsApp recipient gets one `message.send` job (ids only:
--   {channel 'whatsapp', message_type 'marketing', lead_id | contact_id, campaign_id, campaign_recipient_id}) and one send row
--   in app.whatsapp_sends marked automatic 'campaign' with no sender: kind template, category marketing, the campaign's
--   template and its values filled now by app.whatsapp_automation_field_values from the campaign's field keys (WA's closed
--   list without the deal name). Skipped with a code when the business cannot send WhatsApp now (the key, a verified live
--   number, a loaded wallet: whatsapp_unavailable), the template is no longer an approved marketing template with a field per
--   variable and its envelope (template), or a value cannot be filled (variables).
-- * public.whatsapp_job_compose is NOT changed: a send row with an automatic mark it does not know has no extra branch, so it
--   is judged as every template send (the business, HEB-09, the key, the record and its current number, the template still
--   approved and of the row's category, the marketing envelope, the kept values against the template's variable count, the
--   marketing consent of the number: no opt-out and a recorded grant) and charged to the wallet at the marketing price
--   (WA-06). The campaign's own state is judged first by the send check (app.campaign_job_refusal, 021762).
-- * whatsapp_sends_automatic_shape takes the new kind (a marketing template, no notice kind, no sender); added not valid here
--   and validated in the next migration file.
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
         or (automatic = 'campaign' and notice_kind is null and kind = 'template' and category = 'marketing'
             and sent_by is null)) not valid;

-- ----------------------------------------------------------------------------
-- One recipient into the queue: 021762's body plus the WhatsApp branch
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
    -- WA-07: an approved marketing Cloud template of the campaign (no system mark), its values filled now from the closed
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
    values (v_job, v_org, p_recipient.lead_id, p_recipient.contact_id, 'template', v_tpl.id, v_vars, 'marketing', 'campaign');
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
