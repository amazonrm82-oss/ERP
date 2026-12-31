-- =============================================================================
-- ADS-02 / ADS-03 follow-ups found while reviewing 022010 (backlog "השלמות אחרי הבדיקה החוזרת", item 8)
-- =============================================================================
-- (a) Google's age rule. app.ad_event_refusal refuses a Google event as `stale_event` 60 days after the click, and took
--     the lead's created_at as the click. A lead's gclid is written only when the lead is made (intake, booking, ad
--     platform leads) or by a merge that picks the duplicate's campaign block (CAP-02 / ADS-01, 021997). After such a
--     pick the kept lead holds a click id that arrived with the DUPLICATE, so an older kept lead's events were refused
--     although the click was recent (and a newer kept lead's could be sent for an old click). Now the click is when the
--     lead's current gclid arrived: app.lead_gclid_arrivals (no grants, one row per lead, cascades) keeps it only when it
--     differs from the lead's own creation:
--       * leads_gclid_arrival (AFTER UPDATE OF gclid, a changed non-empty value): the row is (gclid, now());
--       * activities_merge_gclid_arrival (the `merged` entry of a lead merge, while the duplicate still exists): when the
--         kept lead holds the duplicate's gclid, its arrival becomes the earlier of the kept lead's and the duplicate's
--         (the duplicate's own row when it holds the same gclid, else the duplicate's created_at); a merge of two leads
--         with the same click keeps the earlier one, a picked click id takes the duplicate's arrival, nested merges carry.
--     app.lead_gclid_arrived_at(lead) = the row's time while it names the lead's current gclid, else the lead's created_at
--     (every lead made before this file, and every lead whose gclid never changed). No backfill: a lead merged before
--     this file keeps the old rule. The 60 days are unchanged. Meta's rule (7 days from the event) is unchanged.
-- (b) A converted duplicate whose identifier the kept lead does not hold. merge_records (022010) moves the duplicate's
--     queued or sent events only when the kept lead holds the same identifier after the merge; otherwise they go with the
--     duplicate. The kept lead then takes the duplicate's conversion (its deal), but app.ad_events_lead_converted queues
--     nothing for an older deal, and while the duplicate exists its deal rows hold the per-deal once-row anyway: the
--     deal's current stage (and won) was never reported for the kept lead's own identifier. Now leads_zz_ad_events_merge
--     (AFTER DELETE of a converted lead, named after the cascade's own trigger, so the duplicate's rows are already gone)
--     queues, when the deleted lead was merged in this transaction into the deal's first lead (its `merged` entry on that
--     lead), the deal's current stage and, when won, its won event, for that lead, through app.ad_event_queue (unchanged:
--     the kept lead's identifier, a live account, once per deal). A platform whose identifier the duplicate held too (the
--     same Meta lead id or gclid, read from the duplicate's row and from the merge's snapshot of it, since the merge clears a
--     Meta lead id it moves) is skipped: that identifier's event moved or was refused or failed (maybe after reaching the
--     platform), and is never queued again under a new id; also when the duplicate never had an event for it (the same
--     outcome as with no merge, the safe side). public.merge_records is unchanged.
--
-- app.ad_event_refusal (pinned by test 489) changes only in its age line. No statement starts with drop; no row is
-- removed. Safe to run twice.
-- =============================================================================

create table if not exists app.lead_gclid_arrivals (
  organization_id  uuid not null,
  lead_id          uuid not null,
  gclid            text,
  arrived_at       timestamptz not null,
  primary key (organization_id, lead_id),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade
);
alter table app.lead_gclid_arrivals enable row level security;
revoke all on app.lead_gclid_arrivals from public, anon, authenticated, service_role;

-- when the lead's current click id arrived (the click Google's 60 days count from)
create or replace function app.lead_gclid_arrived_at(p_lead public.leads) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select a.arrived_at from app.lead_gclid_arrivals a
                    where a.organization_id = p_lead.organization_id and a.lead_id = p_lead.id
                      and a.gclid = p_lead.gclid),
                  p_lead.created_at)
$$;
revoke all on function app.lead_gclid_arrived_at(public.leads) from public, anon, authenticated, service_role;

-- a lead's click id changed after it was made (a merge's pick of the campaign block): it arrived now. A cleared click id
-- keeps the row with no gclid (no row is removed), so no identifier lingers after the lead dropped it.
create or replace function app.lead_gclid_arrival_note() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into app.lead_gclid_arrivals (organization_id, lead_id, gclid, arrived_at)
  values (new.organization_id, new.id, new.gclid, now())
  on conflict (organization_id, lead_id) do update set gclid = excluded.gclid, arrived_at = excluded.arrived_at;
  return null;
end;
$$;
revoke all on function app.lead_gclid_arrival_note() from public, anon, authenticated, service_role;

create or replace trigger leads_gclid_arrival after update of gclid on public.leads
  for each row when (old.gclid is distinct from new.gclid)
  execute function app.lead_gclid_arrival_note();

-- the `merged` entry of a lead merge (inserted while the duplicate still exists): the kept lead holding the duplicate's
-- click id takes the earlier of the two arrivals
create or replace function app.merge_lead_gclid_arrival() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_keep public.leads;
  v_dup public.leads;
  v_keep_at timestamptz;
  v_dup_at timestamptz;
begin
  select * into v_keep from public.leads l where l.organization_id = new.organization_id and l.id = new.lead_id;
  select * into v_dup from public.leads m
   where m.organization_id = new.organization_id and m.id = (new.metadata ->> 'merged_id')::uuid;
  if v_keep.id is null or v_dup.id is null or v_keep.id = v_dup.id
     or v_keep.gclid is null or v_keep.gclid is distinct from v_dup.gclid then
    return null;
  end if;
  v_keep_at := app.lead_gclid_arrived_at(v_keep);
  v_dup_at := app.lead_gclid_arrived_at(v_dup);
  if v_dup_at < v_keep_at then
    insert into app.lead_gclid_arrivals (organization_id, lead_id, gclid, arrived_at)
    values (v_keep.organization_id, v_keep.id, v_keep.gclid, v_dup_at)
    on conflict (organization_id, lead_id) do update set gclid = excluded.gclid, arrived_at = excluded.arrived_at;
  end if;
  return null;
exception when others then
  if sqlstate in ('40P01', '40001', '55P03') then
    raise;
  end if;
  raise warning 'click arrival not carried by the merge into lead % (%)', new.lead_id, sqlstate;
  return null;
end;
$$;
revoke all on function app.merge_lead_gclid_arrival() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_gclid_arrival after insert on public.activities
  for each row
  when (new.type = 'system' and new.lead_id is not null and new.metadata ? 'merged_id')
  execute function app.merge_lead_gclid_arrival();

create or replace function app.ad_event_refusal(p_event app.ad_events) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_mapping public.ad_event_mappings;
  v_lead public.leads;
  v_email text;
  v_phone text;
  v_contact public.contacts;
begin
  if not app.org_writable(p_event.organization_id) then
    return 'business_off';
  end if;
  if not app.org_has_feature(p_event.organization_id, 'ad_platforms') then
    return 'feature_off';
  end if;
  -- PRV-05: sending pauses while the business is in sensitive mode
  if app.org_sensitive_mode(p_event.organization_id) then
    return 'sensitive_mode';
  end if;
  if not app.ad_conversions_on(p_event.organization_id) then
    return 'off';
  end if;
  if not app.ad_provider_usable() then
    return 'no_provider';
  end if;
  select * into v_mapping from public.ad_event_mappings m where m.organization_id = p_event.organization_id and m.id = p_event.mapping_id;
  if v_mapping.id is null or not v_mapping.is_active or v_mapping.platform <> p_event.platform
     or v_mapping.trigger_kind <> p_event.trigger_kind
     or coalesce(v_mapping.status_id, v_mapping.stage_id) is distinct from p_event.target_id then
    return 'mapping_off';
  end if;
  select * into v_lead from public.leads l where l.organization_id = p_event.organization_id and l.id = p_event.lead_id;
  if v_lead.id is null or v_lead.deleted_at is not null then
    return 'record_gone';
  end if;
  if p_event.deal_id is not null
     and not exists (select 1 from public.deals d where d.organization_id = p_event.organization_id and d.id = p_event.deal_id
                        and d.deleted_at is null) then
    return 'record_gone';
  end if;
  if (p_event.platform = 'meta' and v_lead.meta_lead_id is null) or (p_event.platform = 'google' and v_lead.gclid is null) then
    return 'no_identifier';
  end if;
  -- Meta takes CRM events up to 7 days late; Google offline conversions up to 60 days after the click. 022040: the click
  -- is when the lead's current click id arrived (app.lead_gclid_arrived_at), not the lead's own creation, so a click id a
  -- merge brought from a newer duplicate is not judged by the older kept lead's age (nor an older one by a newer lead's)
  if (p_event.platform = 'meta' and p_event.occurred_at < now() - interval '7 days')
     or (p_event.platform = 'google' and app.lead_gclid_arrived_at(v_lead) < now() - interval '60 days') then
    return 'stale_event';
  end if;
  if app.ad_account(p_event.organization_id, p_event.platform) is null then
    return 'connection';
  end if;
  -- an address the business blocked, or that opted out, on any channel: the person is never reported (null = cannot check).
  -- app.consent_suppressed reads the blocklist's 'all' entries beside the channel's own.
  v_email := nullif(lower(btrim(v_lead.email)), '');
  v_phone := nullif(v_lead.phone_e164, '');
  if v_email is not null and coalesce(app.consent_suppressed(p_event.organization_id, 'email', v_email), true) then
    return 'consent';
  end if;
  if v_phone is not null
     and (coalesce(app.consent_suppressed(p_event.organization_id, 'sms', v_phone), true)
          or coalesce(app.consent_suppressed(p_event.organization_id, 'whatsapp', v_phone), true)
          or coalesce(app.consent_suppressed(p_event.organization_id, 'phone', v_phone), true)) then
    return 'consent';
  end if;
  -- the lead's own record, on any channel (also a lead with no address, which goes with its platform identifier only)
  if exists (select 1 from unnest(array['email', 'sms', 'whatsapp', 'phone']) c(channel)
              where app.consent_state_of(p_event.organization_id, c.channel, null, v_lead.id, null) in ('out', 'blocked')) then
    return 'consent';
  end if;
  -- the customer the lead became: the converted contact's record and its current addresses, on every event (an opt-out
  -- written on the contact after the conversion holds); for a deal's event also the deal's own contact (opt-outs only:
  -- the safe side)
  if v_lead.converted_contact_id is not null or p_event.deal_id is not null then
    for v_contact in
      select c.* from public.contacts c
       where c.organization_id = p_event.organization_id
         and c.id in (v_lead.converted_contact_id,
                      (select d.contact_id from public.deals d
                        where p_event.deal_id is not null
                          and d.organization_id = p_event.organization_id and d.id = p_event.deal_id))
    loop
      if exists (select 1 from unnest(array['email', 'sms', 'whatsapp', 'phone']) c(channel)
                  where app.consent_state_of(p_event.organization_id, c.channel, null, null, v_contact.id) in ('out', 'blocked')) then
        return 'consent';
      end if;
      v_email := nullif(lower(btrim(v_contact.email)), '');
      v_phone := nullif(v_contact.phone_e164, '');
      if v_email is not null and coalesce(app.consent_suppressed(p_event.organization_id, 'email', v_email), true) then
        return 'consent';
      end if;
      if v_phone is not null
         and (coalesce(app.consent_suppressed(p_event.organization_id, 'sms', v_phone), true)
              or coalesce(app.consent_suppressed(p_event.organization_id, 'whatsapp', v_phone), true)
              or coalesce(app.consent_suppressed(p_event.organization_id, 'phone', v_phone), true)) then
        return 'consent';
      end if;
    end loop;
  end if;
  -- owner (792) ב: only with a recorded marketing grant of the SAME person whose identifier is sent: the lead itself or
  -- the contact it was converted into (the deal's contact counts only when it is that contact); any channel; a null
  -- (cannot check) is not a grant
  if not exists (
    select 1
      from (select v_lead.email as email, v_lead.phone_e164 as phone
            union all
            select c.email, c.phone_e164 from public.contacts c
             where c.organization_id = p_event.organization_id and c.id = v_lead.converted_contact_id) a

     cross join lateral (values ('email', a.email), ('sms', a.phone), ('whatsapp', a.phone), ('phone', a.phone)) ch(channel, address)
     where nullif(btrim(ch.address), '') is not null
       and app.consent_granted(p_event.organization_id, ch.channel, ch.address) is true) then
    return 'no_consent';
  end if;
  return null;
end;
$$;
revoke all on function app.ad_event_refusal(app.ad_events) from public, anon, authenticated, service_role;

-- AFTER a converted lead is deleted: when it was merged in this transaction into the lead that now holds its conversion
-- (the deal's first lead with an identifier, the rule of app.ad_events_deal), the deal's current stage and, when won, its
-- won event are queued for that lead. Runs after the foreign-key cascade (trigger names sort after "RI_"), so the
-- duplicate's own deal rows no longer hold the once-row; a row that moved to the kept lead (the same identifier) does.
-- Never fails the delete (a deadlock, a serialization failure or a lock wait is raised again so the merge retries).
create or replace function app.ad_events_merge_requeue() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deal public.deals;
  v_first public.leads;
  v_snap jsonb;
  v_mapping public.ad_event_mappings;
begin
  if not exists (select 1 from public.ad_event_mappings m
                  where m.organization_id = old.organization_id and m.is_active
                    and m.trigger_kind in ('deal_stage', 'deal_won')) then
    return null;
  end if;
  begin
    if not app.ad_conversions_on(old.organization_id) then
      return null;
    end if;
    select * into v_deal from public.deals d where d.organization_id = old.organization_id and d.id = old.converted_deal_id;
    if v_deal.id is null or v_deal.deleted_at is not null then
      return null;
    end if;
    select l.* into v_first from public.leads l
     where l.organization_id = old.organization_id and l.converted_deal_id = v_deal.id
       and (l.meta_lead_id is not null or l.gclid is not null)
     order by l.converted_at nulls last, l.id
     limit 1;
    if v_first.id is null then
      return null;
    end if;
    -- the merge's own entry on that lead (this transaction), with its snapshot of the duplicate taken before the merge
    select a.metadata -> 'merged' into v_snap from public.activities a
     where a.organization_id = old.organization_id and a.lead_id = v_first.id and a.type = 'system'
       and a.metadata ->> 'merged_id' = old.id::text and a.created_at = now()
     order by a.id
     limit 1;
    if not found then
      return null;
    end if;
    for v_mapping in
      select * from public.ad_event_mappings m
       where m.organization_id = old.organization_id and m.is_active
         and ((m.trigger_kind = 'deal_stage' and m.stage_id = v_deal.stage_id)
              or (m.trigger_kind = 'deal_won' and v_deal.status = 'won'))
       order by m.platform, m.id
    loop
      -- the duplicate held the kept lead's identifier for this platform: its event moved, or was refused or failed and
      -- may have reached the platform; never a second event under a new id
      continue when v_mapping.platform = 'meta' and v_first.meta_lead_id is not null
                    and v_first.meta_lead_id in (old.meta_lead_id, v_snap ->> 'meta_lead_id');
      continue when v_mapping.platform = 'google' and v_first.gclid is not null
                    and v_first.gclid in (old.gclid, v_snap ->> 'gclid');
      perform app.ad_event_queue(old.organization_id, v_mapping, v_first.id, v_deal.id);
    end loop;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'ad event not queued after the merge of lead % (%)', old.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.ad_events_merge_requeue() from public, anon, authenticated, service_role;

create or replace trigger leads_zz_ad_events_merge after delete on public.leads
  for each row when (old.converted_deal_id is not null)
  execute function app.ad_events_merge_requeue();
