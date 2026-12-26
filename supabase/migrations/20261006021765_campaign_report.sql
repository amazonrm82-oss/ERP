-- =============================================================================
-- CMP-03: the campaign report (counts only)
-- =============================================================================
-- "דוח קמפיין: נשלחו, נמסרו, נפתחו, הקליקו, הסירו, נכשלו, והכנסה מיוחסת". Read by owners, admins and managers (the campaign's
-- readers). Lead's choices, recorded in DECISIONS.md:
-- * public.campaign_report(org, campaign) is security INVOKER: the campaign, its recipient rows, the consents and the deals are
--   read under the caller's own RLS. What only the server reads (the queue's jobs) comes from app.campaign_send_counts
--   (definer, granted to authenticated for the report; it answers null unless the caller reads campaigns of the business, and
--   counts only). A manager who does not read every lead or deal gets the counts of what they read (the screen says so).
-- * Recipients: prepared, pending (not queued yet), skipped (with the code: no_address | consent | record_gone |
--   whatsapp_unavailable | template | variables | error), cancelled, queued. Of the queued: waiting (the job still queued,
--   retrying or running), sent (a message row sent, delivered, read, or unknown: it may have gone out), delivered (delivered
--   or read), failed (a message row failed, or the job ended dead or refused with no message; refusal codes counted).
-- * Opened / clicked: EML-06 counts only a person's card email (owner (782) א), so a campaign email is not tracked; the report
--   answers null with `tracked: false` (owner question).
-- * Unsubscribed: queued recipients whose record got an opt-out on the campaign's channel AFTER the message was queued from
--   the person's own act (source unsubscribe: the unsubscribe link and an SMS or WhatsApp "הסר" reply; preferences;
--   preferences_staff_link).
-- * Attributed revenue: won deals (report_revenue's rule: status won, not in the bin) whose close falls within the campaign's
--   attribution_days after the recipient's message was queued, of the recipient's contact (a lead recipient: its converted
--   contact, or its converted deal); each deal counted once, at its amount (amount_agorot, before VAT as stored).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function app.campaign_send_counts(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
  v_skipped jsonb;
  v_refused jsonb;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    return null;
  end if;
  with r as (
    select x.status, x.skip_reason, j.status as job_status, j.last_error, m.status as message_status
      from public.campaign_recipients x
      left join app.jobs j on j.id = x.job_id and j.organization_id = x.organization_id
      left join public.messages m on m.organization_id = x.organization_id and m.job_id = x.job_id
     where x.organization_id = p_org and x.campaign_id = p_campaign and x.status <> 'removed'
  )
  select jsonb_build_object(
           'recipients', count(*),
           'pending', count(*) filter (where status = 'pending'),
           'skipped', count(*) filter (where status = 'skipped'),
           'cancelled', count(*) filter (where status = 'cancelled'),
           'queued', count(*) filter (where status = 'queued'),
           'waiting', count(*) filter (where status = 'queued' and message_status is null and job_status in ('queued', 'failed', 'running')),
           'sent', count(*) filter (where status = 'queued' and message_status in ('sent', 'delivered', 'read', 'unknown')),
           'delivered', count(*) filter (where status = 'queued' and message_status in ('delivered', 'read')),
           'failed', count(*) filter (where status = 'queued'
                                        and (message_status = 'failed'
                                             or (message_status is null and (job_status is null or job_status in ('dead', 'refused'))))))
    into v_answer
    from r;
  select coalesce(jsonb_object_agg(k.reason, k.n), '{}'::jsonb) into v_skipped
    from (select coalesce(x.skip_reason, 'other') as reason, count(*) as n
            from public.campaign_recipients x
           where x.organization_id = p_org and x.campaign_id = p_campaign and x.status = 'skipped'
           group by 1) k;
  -- the queue's refusal codes (refused:<code>), a code only
  select coalesce(jsonb_object_agg(k.code, k.n), '{}'::jsonb) into v_refused
    from (select case when j.last_error ~ '^refused:[a-z_]{1,40}$' then substr(j.last_error, 9) else 'other' end as code, count(*) as n
            from public.campaign_recipients x
            join app.jobs j on j.id = x.job_id and j.organization_id = x.organization_id
           where x.organization_id = p_org and x.campaign_id = p_campaign and x.status = 'queued'
             and j.status in ('dead', 'refused')
             and not exists (select 1 from public.messages m where m.organization_id = x.organization_id and m.job_id = x.job_id
                                and m.status <> 'failed')
           group by 1) k;
  return v_answer || jsonb_build_object('skipped_by', v_skipped, 'refused_by', v_refused);
end;
$$;
revoke all on function app.campaign_send_counts(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.campaign_send_counts(uuid, uuid) to authenticated;

create or replace function public.campaign_report(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_counts jsonb;
  v_unsubscribed integer;
  v_deals integer;
  v_revenue bigint;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign;
  if v_c.id is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  v_counts := app.campaign_send_counts(p_org, p_campaign);

  select count(*)::integer into v_unsubscribed
    from public.campaign_recipients r
   where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
     and exists (select 1 from public.consents k
                  where k.organization_id = r.organization_id
                    and k.channel = v_c.channel
                    and k.state in ('withdrawn', 'denied')
                    and k.source in ('unsubscribe', 'preferences', 'preferences_staff_link')
                    and k.created_at >= r.queued_at
                    and ((r.lead_id is not null and k.lead_id = r.lead_id)
                         or (r.contact_id is not null and k.contact_id = r.contact_id)));

  with rr as (
    select r.queued_at, coalesce(r.contact_id, l.converted_contact_id) as contact_id, l.converted_deal_id as deal_id
      from public.campaign_recipients r
      left join public.leads l on l.organization_id = r.organization_id and l.id = r.lead_id
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
  ), won as (
    select d.id, coalesce(d.amount_agorot, 0) as amount
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won' and d.closed_at is not null
       and exists (select 1 from rr
                    where (d.contact_id = rr.contact_id or d.id = rr.deal_id)
                      and d.closed_at >= rr.queued_at
                      and d.closed_at < rr.queued_at + make_interval(days => v_c.attribution_days))
  )
  select count(*)::integer, coalesce(sum(amount), 0)::bigint into v_deals, v_revenue from won;

  return jsonb_build_object(
    'allowed', true,
    'found', true,
    'status', v_c.status,
    'channel', v_c.channel,
    'counts', coalesce(v_counts, '{}'::jsonb),
    'tracked', false,
    'opened', null,
    'clicked', null,
    'unsubscribed', v_unsubscribed,
    'won_deals', v_deals,
    'revenue_agorot', v_revenue,
    'attribution_days', v_c.attribution_days);
end;
$$;
revoke all on function public.campaign_report(uuid, uuid) from public, anon;
grant execute on function public.campaign_report(uuid, uuid) to authenticated;
