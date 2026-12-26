-- =============================================================================
-- CMP-01..CMP-03 review fixes (the independent review of lane/w5-i)
-- =============================================================================
-- * Finding 2: app.campaign_job_refusal looks the campaign and the recipient up by uuid (the primary keys), after the shape
--   check app.job_payload_ok already made (and again here); finding 8: it also refuses a job whose template is no longer a
--   marketing template without a system mark ('template_changed').
-- * Finding 3: app.campaign_estimate_of counts the eligible recipients set-based: one read of the addresses, the
--   business-wide checks (the key, an opt-out still waiting for its hash) once, and one pass of the register walk's fold
--   over the entries of the recipients' addresses (a copy of app.consent_register_walk_full's step, KEEP IN STEP). Eligible = what the queue sends: app.consent_suppressed false and app.consent_granted
--   true, i.e. the key, no hashless opt-out of the channel waiting, and the address's state 'in' (which is never out,
--   blocked or listed). 10,000 recipients: test 557's speed bound.
-- * Finding 4: public.campaign_approve (same signature) refuses unless the approver prepared the current list
--   (recipients_prepared_by = auth.uid(); hint campaign:list_changed): someone else preparing it again between the
--   approver's preparation and the approval is refused. The app's approval prepares the list again with the approver's
--   session right before, and the approval still refuses more eligible recipients than the approver saw.
-- * Finding 5: the report's revenue reads the two ways a deal belongs to a recipient as two semi-joins with union.
-- * Finding 6: campaign_recipients_select: owners and admins read every row; a manager only rows whose lead or contact the
--   manager reads (the record's own select policy decides).
-- * Finding 7: public.campaign_estimate keeps the estimate on the draft only for a person who may write campaigns.
-- * Finding 9 (no change): a merge, sample removal or purge that removes a recipient's lead or contact removes its recipient
--   row by cascade; a message of that row still waiting in the queue is then refused 'campaign_recipient_gone' at its send
--   check (or the composer refuses a gone record), so nothing is sent to the removed record and the kept record gets no
--   campaign message through the duplicate.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

alter policy campaign_recipients_select on public.campaign_recipients
  using (app.campaigns_readable(organization_id)
         and (app.is_admin(organization_id)
              or (lead_id is not null and exists (select 1 from public.leads l
                                                   where l.organization_id = campaign_recipients.organization_id and l.id = campaign_recipients.lead_id))
              or (contact_id is not null and exists (select 1 from public.contacts c
                                                      where c.organization_id = campaign_recipients.organization_id and c.id = campaign_recipients.contact_id))));

-- ----------------------------------------------------------------------------
-- The campaign's own refusal at send time: 021697's body, by uuid, plus the template's kind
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
          and t.category = 'marketing' and t.punch_card_kind is null and t.automatic_kind is null) then
    return 'template_changed';
  end if;
  select * into v_r from public.campaign_recipients r
   where r.organization_id = p_job.organization_id and r.id = (p_job.payload ->> 'campaign_recipient_id')::uuid;
  if v_r.id is null or v_r.campaign_id <> v_c.id or v_r.status <> 'queued' or v_r.job_id is distinct from p_job.id
     or v_r.lead_id::text is distinct from (p_job.payload ->> 'lead_id')
     or v_r.contact_id::text is distinct from (p_job.payload ->> 'contact_id') then
    return 'campaign_recipient_gone';
  end if;
  return null;
end;
$$;
revoke all on function app.campaign_job_refusal(app.jobs) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The estimate: set-based (finding 3); the public reader stores it only for a writer (finding 7)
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
    select p.price_agorot into v_price from app.whatsapp_prices p where p.category = 'marketing';
    select b.balance_agorot, b.loaded_at is not null and b.cleared_at is null into v_balance, v_loaded
      from app.whatsapp_balances b where b.organization_id = p_org;
    v_cost := jsonb_build_object('unit', 'agorot', 'per_message', v_price,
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
create or replace function public.campaign_estimate(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_answer := app.campaign_estimate_of(p_org, p_campaign);
  if v_answer is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  -- a prepared draft keeps its latest estimate, so the page shows it again (counts and amounts only); finding 7: only a
  -- person who may write campaigns stores it
  if app.campaigns_writable(p_org) then
    update public.campaigns c set estimate = v_answer
     where c.organization_id = p_org and c.id = p_campaign and c.status = 'draft' and c.recipients_prepared_at is not null;
  end if;
  return v_answer;
end;
$$;
revoke all on function public.campaign_estimate(uuid, uuid) from public, anon;
grant execute on function public.campaign_estimate(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The approval: only the list the approver prepared (finding 4)
-- ----------------------------------------------------------------------------
create or replace function public.campaign_approve(p_org uuid, p_campaign uuid, p_seen_eligible integer) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_problem text;
  v_estimate jsonb;
begin
  if p_org is null or p_campaign is null or not app.is_admin(p_org) or not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign for update;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.status <> 'draft' then
    raise exception 'the campaign is not a draft' using errcode = 'P0001', hint = 'campaign:not_draft';
  end if;
  if v_c.recipients_prepared_at is null then
    raise exception 'the recipients were not prepared' using errcode = 'P0001', hint = 'campaign:not_prepared';
  end if;
  -- finding 4: the list the approver prepared (the approval prepares it again with the approver's own session right
  -- before), never one prepared again by someone else in between
  if v_c.recipients_prepared_by is distinct from auth.uid() then
    raise exception 'the recipient list changed' using errcode = 'P0001', hint = 'campaign:list_changed';
  end if;
  if v_c.scheduled_at is not null and v_c.scheduled_at < now() - interval '5 minutes' then
    raise exception 'the send time passed' using errcode = 'P0001', hint = 'campaign:scheduled_at';
  end if;
  v_problem := app.campaign_template_problem(p_org, v_c.channel, v_c.message_template_id, v_c.whatsapp_template_id,
                                             v_c.whatsapp_fields, true);
  if v_problem is not null then
    raise exception 'the template cannot be sent' using errcode = 'P0001', hint = 'campaign:template', detail = v_problem;
  end if;
  v_estimate := app.campaign_estimate_of(p_org, p_campaign);
  if coalesce((v_estimate ->> 'eligible')::integer, 0) = 0 then
    raise exception 'no recipient may get the message' using errcode = 'P0001', hint = 'campaign:no_recipients';
  end if;
  if p_seen_eligible is null or (v_estimate ->> 'eligible')::integer > p_seen_eligible then
    raise exception 'the estimate changed' using errcode = 'P0001', hint = 'campaign:estimate_changed';
  end if;
  update public.campaigns c
     set status = 'approved', approved_by = auth.uid(), approved_at = now(), estimate = v_estimate
   where c.id = p_campaign;
  return v_estimate;
end;
$$;
revoke all on function public.campaign_approve(uuid, uuid, integer) from public, anon;
grant execute on function public.campaign_approve(uuid, uuid, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- The report: 021700's body, the revenue as two semi-joins (finding 5)
-- ----------------------------------------------------------------------------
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

  -- review finding 5: two semi-joins (the recipient's contact, or a lead's converted deal) joined by union, each deal once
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
                    where d.contact_id = rr.contact_id
                      and d.closed_at >= rr.queued_at
                      and d.closed_at < rr.queued_at + make_interval(days => v_c.attribution_days))
    union
    select d.id, coalesce(d.amount_agorot, 0) as amount
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won' and d.closed_at is not null
       and exists (select 1 from rr
                    where d.id = rr.deal_id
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
