-- =============================================================================
-- Weekly review of 29 December 2026: RVW-256, RVW-257, RVW-260 (a person's conversion or merge moves what waits for them)
-- =============================================================================
-- RVW-256: the CAL-16 deposit reminder's hold (app.booking_deposit_holds) keeps the customer it was decided for, and the
--   composers' rule (app.booking_deposit_refusal) refuses a job whose payload names another one ('customer_changed'). A
--   conversion (021612) and a merge (021598) rewrite a waiting message.send job to the contact or the kept record when the
--   address is the same, but nothing moved the hold, so the reminder was refused and the booking cancelled an hour later
--   without a word to the customer. Now a conversion moves the hold to the lead's contact (trigger
--   leads_booking_deposit_holds_convert) and a merge to the kept record (trigger activities_merge_booking_deposit_holds on the
--   `merged` entry), so the hold follows the person exactly as the job does. app.booking_deposit_refusal is unchanged.
-- RVW-257: the same for the TKT-05 survey request (app.ticket_survey_requests, app.ticket_survey_refusal unchanged):
--   triggers leads_tickets_zz_survey_requests_convert and activities_merge_ticket_survey_requests. The page's language
--   (app.ticket_survey_public_business reads the request's person) follows too.
-- RVW-260: a lead merged into a lead that is already converted (or converted by the merge itself, 020560's order) sent the
--   duplicate's tickets, waitlist entries, class enrollments and cancellation-policy events to the converted lead, where no
--   later conversion trigger reaches them. As RVW-196 (021494, app.merge_messages), they now go to the kept lead's contact
--   (leads.converted_contact_id) when it is converted, else to the kept lead as before; the waitlist and enrollments keep
--   their clash rule against that contact. Bodies: 021949's app.merge_tickets, 021712's app.merge_booking_waitlist, 021716's
--   app.merge_class_enrollments and 021714's app.merge_policy_events plus that branch (the two new merge functions take it
--   too).
-- Lock order: the conversion of a hold first locks the holds' meetings in id order, as the deposit sweep
-- (app.run_booking_deposit_sweep) takes a meeting before its hold, so the two never wait on each other the other way round;
-- the survey requests' conversion trigger is named leads_tickets_zz_survey_requests_convert so it fires after
-- leads_tickets_convert and the ticket's row lock orders it. Merges run on the `merged` entry like the existing movers.
-- No new grant; every function is definer, no grants. No statement starts with drop, no row is deleted, no escaped code
-- point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- RVW-256: the deposit reminder's hold
-- ----------------------------------------------------------------------------
create or replace function app.leads_booking_deposit_holds_convert() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- the sweep's order: the meetings first, by id, then the holds
  perform 1 from public.meetings m
   where m.organization_id = new.organization_id
     and m.id in (select h.meeting_id from app.booking_deposit_holds h
                   where h.organization_id = new.organization_id and h.lead_id = new.id)
   order by m.id
   for update;
  update app.booking_deposit_holds h set lead_id = null, contact_id = new.converted_contact_id, updated_at = now()
   where h.organization_id = new.organization_id and h.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.leads_booking_deposit_holds_convert() from public, anon, authenticated, service_role;

create or replace trigger leads_booking_deposit_holds_convert after update of converted_contact_id on public.leads
  for each row
  when (new.converted_contact_id is not null and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_booking_deposit_holds_convert();

create or replace function app.merge_booking_deposit_holds() returns trigger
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
    -- RVW-196's rule: a converted kept lead hands the duplicate's rows to its contact
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update app.booking_deposit_holds h set lead_id = null, contact_id = v_contact, updated_at = now()
       where h.organization_id = new.organization_id and h.lead_id = v_merged;
    else
      update app.booking_deposit_holds h set lead_id = new.lead_id, updated_at = now()
       where h.organization_id = new.organization_id and h.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update app.booking_deposit_holds h set contact_id = new.contact_id, updated_at = now()
     where h.organization_id = new.organization_id and h.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_booking_deposit_holds() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_booking_deposit_holds after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id')
  execute function app.merge_booking_deposit_holds();

-- ----------------------------------------------------------------------------
-- RVW-257: the ticket survey's request
-- ----------------------------------------------------------------------------
create or replace function app.leads_ticket_survey_requests_convert() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update app.ticket_survey_requests r set lead_id = null, contact_id = new.converted_contact_id
   where r.organization_id = new.organization_id and r.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.leads_ticket_survey_requests_convert() from public, anon, authenticated, service_role;

create or replace trigger leads_tickets_zz_survey_requests_convert after update of converted_contact_id on public.leads
  for each row
  when (new.converted_contact_id is not null and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_ticket_survey_requests_convert();

create or replace function app.merge_ticket_survey_requests() returns trigger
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
      update app.ticket_survey_requests r set lead_id = null, contact_id = v_contact
       where r.organization_id = new.organization_id and r.lead_id = v_merged;
    else
      update app.ticket_survey_requests r set lead_id = new.lead_id
       where r.organization_id = new.organization_id and r.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update app.ticket_survey_requests r set contact_id = new.contact_id
     where r.organization_id = new.organization_id and r.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_ticket_survey_requests() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_ticket_survey_requests after insert on public.activities
  for each row
  when (new.type = 'system' and new.metadata ? 'merged_id')
  execute function app.merge_ticket_survey_requests();

-- ----------------------------------------------------------------------------
-- RVW-260: 021949's app.merge_tickets plus RVW-196's branch
-- ----------------------------------------------------------------------------
create or replace function app.merge_tickets() returns trigger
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
  -- TKT-02 (021949): a lead's merge moves the duplicate's tickets to the kept lead
  if new.lead_id is not null and v_merged <> new.lead_id then
    -- RVW-260 (RVW-196's rule): a converted kept lead hands them to its contact, as its own conversion did
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      perform set_config('app.ticket_server', 'on', true);
      update public.tickets t
         set contact_id = coalesce(t.contact_id, v_contact), lead_id = null
       where t.organization_id = new.organization_id and t.lead_id = v_merged;
      perform set_config('app.ticket_server', '', true);
    else
      update public.tickets t set lead_id = new.lead_id
       where t.organization_id = new.organization_id and t.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.tickets t set contact_id = new.contact_id
     where t.organization_id = new.organization_id and t.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.tickets t set company_id = new.company_id
     where t.organization_id = new.organization_id and t.company_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_tickets() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- RVW-260: 021712's app.merge_booking_waitlist plus RVW-196's branch
-- ----------------------------------------------------------------------------
create or replace function app.merge_booking_waitlist() returns trigger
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
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
     where e.organization_id = new.organization_id and e.contact_id = v_merged and e.status = 'waiting'
       and exists (select 1 from public.booking_waitlist_entries c
                    where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                      and c.contact_id = new.contact_id and c.status = 'waiting');
    update public.booking_waitlist_entries e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    -- RVW-260 (RVW-196's rule): a converted kept lead hands the entries to its contact, under the conversion's clash rule
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
       where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status = 'waiting'
         and exists (select 1 from public.booking_waitlist_entries c
                      where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                        and c.contact_id = v_contact and c.status = 'waiting');
      update public.booking_waitlist_entries e set lead_id = null, contact_id = v_contact
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    else
      update public.booking_waitlist_entries e set status = 'removed', closed_at = now()
       where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status = 'waiting'
         and exists (select 1 from public.booking_waitlist_entries c
                      where c.organization_id = e.organization_id and c.page_id = e.page_id and c.wanted_on = e.wanted_on
                        and c.lead_id = new.lead_id and c.status = 'waiting');
      update public.booking_waitlist_entries e set lead_id = new.lead_id
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_booking_waitlist() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- RVW-260: 021716's app.merge_class_enrollments plus RVW-196's branch
-- ----------------------------------------------------------------------------
create or replace function app.merge_class_enrollments() returns trigger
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
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
     where e.organization_id = new.organization_id and e.contact_id = v_merged and e.status <> 'cancelled'
       and exists (select 1 from public.class_enrollments c
                    where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                      and c.contact_id = new.contact_id and c.status <> 'cancelled');
    update public.class_enrollments e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    -- RVW-260 (RVW-196's rule): a converted kept lead hands the enrollments to its contact, under the conversion's clash rule
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
       where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status <> 'cancelled'
         and exists (select 1 from public.class_enrollments c
                      where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                        and c.contact_id = v_contact and c.status <> 'cancelled');
      update public.class_enrollments e set lead_id = null, contact_id = v_contact
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    else
      update public.class_enrollments e set status = 'cancelled', cancelled_at = now(), attendance = null, attended_at = null
       where e.organization_id = new.organization_id and e.lead_id = v_merged and e.status <> 'cancelled'
         and exists (select 1 from public.class_enrollments c
                      where c.organization_id = e.organization_id and c.meeting_id = e.meeting_id
                        and c.lead_id = new.lead_id and c.status <> 'cancelled');
      update public.class_enrollments e set lead_id = new.lead_id
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_class_enrollments() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- RVW-260: 021714's app.merge_policy_events plus RVW-196's branch
-- ----------------------------------------------------------------------------
create or replace function app.merge_policy_events() returns trigger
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
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.meeting_policy_events e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  elsif new.contact_id is null and new.lead_id is not null and v_merged <> new.lead_id then
    -- RVW-260 (RVW-196's rule): a converted kept lead hands the events to its contact
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.meeting_policy_events e set lead_id = null, contact_id = v_contact
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    else
      update public.meeting_policy_events e set lead_id = new.lead_id
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_policy_events() from public, anon, authenticated, service_role;
