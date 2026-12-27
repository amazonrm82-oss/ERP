-- =============================================================================
-- RVW-247 (weekly review of 27 December 2026): campaigns
-- =============================================================================
-- (ב) app.campaign_job_refusal (021701's body, the recipient lines only): a campaign message to a lead that was converted
--     between the queue and the send goes to the lead's contact. app.convert_waiting_messages (021612) moves such a job to
--     the contact only when the lead's address for the channel equals the contact's, and the recipient row still names the
--     lead; that job is no longer refused 'campaign_recipient_gone' (which lost an agreed message and counted it failed).
--     The send check judges consent again on the contact's address. A merge stays refused (finding 9 of the CMP review).
-- (א) no change (lead's choice): for a dynamic segment the database does not judge the segment's filter again;
--     public.campaign_set_recipients takes the ids the preparer's own session found through the list's filter (the app's
--     filterToPostgrest, under the preparer's RLS), and every id must be a live record of the segment's type the preparer
--     reads. Only the person who prepared the list may approve it (021701), an owner, admin or manager who could equally edit
--     the segment, so the segment is a label the approver vouches for; consent is judged per address at the estimate, the
--     queue and the send.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- 021701's body, the recipient lines only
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
          and t.category = 'marketing' and t.punch_card_kind is null and t.automatic_kind is null) then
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
    return null;
  end if;
  if v_r.lead_id is not null and not (p_job.payload ? 'lead_id')
     and coalesce(p_job.payload ->> 'contact_id', '') ~ v_uuid
     and exists (select 1 from public.leads l
                  where l.organization_id = p_job.organization_id and l.id = v_r.lead_id
                    and l.converted_contact_id = (p_job.payload ->> 'contact_id')::uuid) then
    return null;
  end if;
  return 'campaign_recipient_gone';
  return null;
end;
$$;
revoke all on function app.campaign_job_refusal(app.jobs) from public, anon, authenticated, service_role;
