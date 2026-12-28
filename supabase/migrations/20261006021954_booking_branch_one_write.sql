-- =============================================================================
-- BRN-01/02 follow-up (wave 4 completion round, backlog item 6): a booking writes the branch once
-- =============================================================================
-- 021406 gave a booking's meeting (and the lead the booking made) the page's branch through an AFTER INSERT trigger on
-- app.booking_manage_links (app.booking_links_branch), i.e. a second, audited update of each row. Now the branch is set
-- in the rows' own insert:
-- * public.booking_submit (021712's body) and public.booking_manage_change (021712's body; statement_timeout 60s kept, test
--   452) set the transaction-local app.booking_branch_page to the page's id right before the lead insert and the meeting
--   insert and clear it right after each, so it is on only around those two inserts. Every other line is unchanged (CAL-15 reps, HEB-07, QR source, CAL-16
--   waiting list and deposit). A waiting-list request leaves the setting unset, as before (no branch from the page).
-- * app.branch_default_fill (021406's body) reads it first, only on leads and meetings and only without a session
--   (auth.uid() null: these functions run as the server), and only for an active branch of a page of the row's own
--   business; otherwise the old order holds (web form, owner's default, writer's default).
-- * app.booking_links_branch is a no-op (the trigger stays; no statement drops).
-- Every statement is safe to run twice; no statement deletes.

create or replace function app.branch_default_fill() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_user uuid;
  v_branch uuid;
  v_form text;
  v_page text;
begin
  if new.branch_id is not null or not coalesce(app.org_has_feature(new.organization_id, 'branches'), false) then
    return new;
  end if;
  -- BRN-02 (one write, 021954): a lead or meeting public.booking_submit / public.booking_manage_change makes takes the
  -- booking page's active branch in its own insert; the page is named by the transaction-local app.booking_branch_page,
  -- honoured only without a session (those functions run as the server) and only for these two tables
  if tg_table_name in ('leads', 'meetings') and auth.uid() is null then
    v_page := nullif(current_setting('app.booking_branch_page', true), '');
    if v_page is not null and v_page ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select p.branch_id into v_branch
        from public.booking_pages p
        join public.branches b on b.organization_id = p.organization_id and b.id = p.branch_id and b.is_active
       where p.organization_id = new.organization_id and p.id = v_page::uuid;
      if v_branch is not null then
        new.branch_id := v_branch;
        return new;
      end if;
    end if;
  end if;
  -- BRN-02: a lead public.intake_submit creates takes its web form's active branch
  if tg_table_name = 'leads' and coalesce(current_setting('app.intake', true), '') = 'on' then
    v_form := nullif(current_setting('app.intake_form_id', true), '');
    if v_form is not null and v_form ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select f.branch_id into v_branch
        from public.forms f
        join public.branches b on b.organization_id = f.organization_id and b.id = f.branch_id and b.is_active
       where f.organization_id = new.organization_id and f.id = v_form::uuid;
      if v_branch is not null then
        new.branch_id := v_branch;
        return new;
      end if;
    end if;
  end if;
  v_row := to_jsonb(new);
  v_user := coalesce(nullif(v_row ->> 'owner_id', '')::uuid, auth.uid());
  if v_user is null then
    return new;
  end if;
  select d.branch_id into v_branch
    from public.member_default_branches d
    join public.branches b on b.organization_id = d.organization_id and b.id = d.branch_id
   where d.organization_id = new.organization_id and d.user_id = v_user and b.is_active;
  if v_branch is not null then
    new.branch_id := v_branch;
  end if;
  return new;
end;
$$;
revoke all on function app.branch_default_fill() from public, anon, authenticated;

create or replace function app.booking_links_branch() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- since 021954 the meeting and the new lead take the page's branch in their own insert (app.branch_default_fill, through
  -- app.booking_branch_page set by booking_submit / booking_manage_change): nothing is written here any more
  return new;
end;
$$;
revoke all on function app.booking_links_branch() from public, anon, authenticated;

create or replace function public.booking_submit(
  p_token      text,
  p_starts_at  timestamptz,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_type public.meeting_types;
  v_zone text;
  v_full_name text := nullif(left(btrim(coalesce(p_payload ->> 'full_name', '')), 200), '');
  v_phone text := nullif(left(btrim(coalesce(p_payload ->> 'phone', '')), 40), '');
  v_email text := nullif(lower(left(btrim(coalesce(p_payload ->> 'email', '')), 254)), '');
  v_answers_in jsonb := case when jsonb_typeof(p_payload -> 'answers') = 'object' then p_payload -> 'answers' else '{}'::jsonb end;
  v_attr jsonb := app.intake_attribution(p_payload -> 'attribution');
  v_phone_e164 text;
  v_question jsonb;
  v_answer text;
  v_lines text[] := '{}';
  v_lead uuid;
  v_contact uuid;
  v_status uuid;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  v_new_lead boolean := false;
  v_source uuid;
  v_refusal jsonb;
  -- CAL-15: the rep the meeting goes to (the page's rep, or on a team page the free rep whose turn it is)
  v_rep_id uuid;
  v_locked uuid[];
  -- LEAD-08: the business switched leads off; a new person becomes a contact
  v_leads_on boolean := true;
  v_name text;
  -- CAL-16: a request to wait for a day (no time), and a booking's deposit
  v_waitlist boolean := coalesce(p_payload ? 'waitlist_on', false);
  v_waitlist_on date;
  v_today date;
  v_deposit integer;
  v_deposit_link uuid;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    raise exception 'booking page not found' using errcode = 'P0002';
  end if;
  if v_state = 'unavailable' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;

  -- one attempt at a time per page, so a burst in parallel meets the counts (review of 15 October 2026)
  perform pg_advisory_xact_lock(hashtextextended('booking_submit:' || v_page.id::text, 0));
  -- closed for an hour after too many failed attempts (owner, 15 October 2026)
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;
  -- per sender 5 attempts in 10 minutes (spam included)
  if p_ip_hash is not null and (
    select count(*) from app.booking_requests r
     where r.page_id = v_page.id and r.ip_hash = p_ip_hash and r.created_at > now() - interval '10 minutes'
  ) >= 5 then
    raise exception 'too many attempts' using errcode = 'P0001', hint = 'rate_limited';
  end if;

  if p_is_spam then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'spam');
    return jsonb_build_object('status', 'spam');
  end if;

  -- the person and the answers
  v_phone_e164 := app.normalize_phone(v_phone);
  if v_full_name is null then
    raise exception 'a name is required' using errcode = '22023', hint = 'booking:full_name';
  end if;
  if v_phone_e164 is null then
    raise exception 'a valid phone is required' using errcode = '22023', hint = 'booking:phone';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023', hint = 'booking:email';
  end if;
  for v_question in select value from jsonb_array_elements(v_page.questions) loop
    v_answer := case when jsonb_typeof(v_answers_in -> (v_question ->> 'id')) = 'string'
                     then nullif(left(btrim(v_answers_in ->> (v_question ->> 'id')), 1000), '') end;
    if v_answer is null and (v_question -> 'required') = 'true'::jsonb then
      raise exception 'an answer is required' using errcode = '22023', hint = 'booking:answer';
    end if;
    if v_answer is not null then
      v_lines := v_lines || ((v_question ->> 'label') || ': ' || v_answer);
    end if;
  end loop;

  if v_waitlist then
    -- CAL-16: a day to wait for, no time: the page's waitlist must be on (and its key held), the day today .. the page's
    -- last day in the business zone, and the page under 200 waiting entries; each refusal is counted like an invalid time
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
    v_today := (now() at time zone v_zone)::date;
    begin
      v_waitlist_on := case when (p_payload ->> 'waitlist_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (p_payload ->> 'waitlist_on')::date end;
    exception when others then
      v_waitlist_on := null;
    end;
    if not v_page.waitlist_enabled or not coalesce(app.org_has_feature(v_page.organization_id, 'booking_waitlist'), false) then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_closed');
    end if;
    if v_waitlist_on is null or v_waitlist_on < v_today or v_waitlist_on > v_today + v_page.max_days_ahead then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'invalid_time');
    end if;
    if (select count(*) from public.booking_waitlist_entries e
         where e.organization_id = v_page.organization_id and e.page_id = v_page.id and e.status = 'waiting') >= 200 then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_full');
    end if;
    -- review (26 December 2026): at most app.booking_waitlist_hour_cap() new entries a page an hour, counted under the page
    -- lock; over it the answer counts for the sender only and never closes the page
    if (select count(*) from public.booking_waitlist_entries e
         where e.organization_id = v_page.organization_id and e.page_id = v_page.id
           and e.created_at > now() - interval '1 hour') >= app.booking_waitlist_hour_cap() then
      insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
      values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
      return jsonb_build_object('status', 'waitlist_full');
    end if;
    -- a new person's owner: the page's rep (a team page: none, the usual way of a lead with no owner)
    v_rep_id := v_page.user_id;
  else
  -- one booking at a time per rep (CAL-15: every rep of a team page, in one fixed order), then the slot must still be free
  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  -- invalid_time / slot_taken as in CAL-10 (app.booking_refusal; answered, not raised, so the attempt stays counted)
  v_refusal := app.booking_refusal(v_page, p_starts_at, p_ip_hash, v_zone, null);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: who takes it (a team page: round robin among the reps free at that time; the turn is recorded)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, null, null);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);
  -- CAL-16: the deposit the page takes now (null = none)
  v_deposit := app.booking_deposit_amount(v_page);
  end if;

  -- linked by phone: a live lead (and the contact it became), else a contact (CON-01: any of its phones)
  -- LEAD-08: with leads off only contacts are matched, and a new person becomes a contact
  v_leads_on := app.org_leads_enabled(v_page.organization_id);
  if v_leads_on then
    select l.id, l.converted_contact_id into v_lead, v_contact
      from public.leads l
     where l.organization_id = v_page.organization_id and l.deleted_at is null and l.phone_e164 = v_phone_e164
     order by l.created_at desc
     limit 1;
  end if;
  -- the contact the lead became, unless it is in the recycle bin
  if v_contact is not null and not exists (select 1 from public.contacts c
                                            where c.organization_id = v_page.organization_id and c.id = v_contact
                                              and c.deleted_at is null) then
    v_contact := null;
  end if;
  if v_lead is null then
    select c.id into v_contact
      from public.contacts c
     where c.organization_id = v_page.organization_id and c.deleted_at is null
       and c.id in (
         select c2.id from public.contacts c2
          where c2.organization_id = v_page.organization_id and c2.phone_e164 = v_phone_e164
         union
         select ch.contact_id from public.contact_channels ch
          where ch.organization_id = v_page.organization_id and ch.value_e164 = v_phone_e164)
     order by c.created_at desc
     limit 1;
  end if;

  if v_lead is null and v_contact is null then
    -- CAL-16: a new person on a deposit page becomes a contact (a payment needs a contact), as with leads off
    if v_leads_on and v_deposit is null then
      select s.id into v_status from public.lead_statuses s
       where s.organization_id = v_page.organization_id and s.kind = 'open'
       order by s.is_default desc, s.position
       limit 1;
      if v_status is null then
        raise exception 'the organization has no open lead status' using errcode = 'P0001';
      end if;
    end if;
    -- the page's source, else "קוד QR" for a QR-tagged visit (BIZ-03, 021093), else "דף קביעת תור" from the lead
    -- sources list (made once when missing)
    v_source := app.intake_qr_source(v_page.organization_id, 'booking', v_page.source_id, v_attr);
    if v_source is null then
      -- one find-or-create at a time per business, so two bookings never make the source twice
      perform pg_advisory_xact_lock(hashtextextended('booking_source:' || v_page.organization_id::text, 0));
      select s.id into v_source from public.lead_sources s
       where s.organization_id = v_page.organization_id
         and (s.kind = 'booking' or btrim(s.name) = 'דף קביעת תור')
       order by s.is_active desc, (s.kind = 'booking') desc, s.created_at
       limit 1;
      if v_source is null then
        insert into public.lead_sources (organization_id, name, kind)
        values (v_page.organization_id, 'דף קביעת תור', 'booking')
        returning id into v_source;
      end if;
    end if;
    if not v_leads_on or v_deposit is not null then
      -- LEAD-08: the rep's new contact, with the page's source; the meeting is its follow-up (no extra task)
      v_name := v_full_name;
      insert into public.contacts (organization_id, first_name, last_name, phone, email, source_id, owner_id)
      values (v_page.organization_id,
              case when position(' ' in v_name) > 0 then split_part(v_name, ' ', 1) else v_name end,
              case when position(' ' in v_name) > 0 then btrim(substr(v_name, position(' ' in v_name) + 1)) end,
              v_phone, v_email, v_source, v_rep_id)
      returning id into v_contact;
    else
    perform set_config('app.intake', 'on', true);
    -- BRN-02 (021954): the new lead takes the page's branch in its own insert (app.branch_default_fill); a waiting-list
    -- lead never did (021406 set it only through the booking's personal link) and still does not
    if not v_waitlist then
      perform set_config('app.booking_branch_page', v_page.id::text, true);
    end if;
    insert into public.leads (organization_id, status_id, source_id, owner_id,
                              full_name, phone, email,
                              campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid)
    values (v_page.organization_id, v_status, v_source, v_rep_id,
            v_full_name, v_phone, v_email,
            coalesce(v_attr ->> 'utm_campaign', v_page.title),
            jsonb_strip_nulls(jsonb_build_object(
              'utm_source', v_attr -> 'utm_source', 'utm_medium', v_attr -> 'utm_medium',
              'utm_campaign', v_attr -> 'utm_campaign', 'utm_term', v_attr -> 'utm_term',
              'utm_content', v_attr -> 'utm_content', 'extra', v_attr -> 'extra')),
            v_attr ->> 'referrer_url', v_attr ->> 'landing_url',
            v_attr ->> 'gclid', v_attr ->> 'fbclid', v_attr ->> 'ctwa_clid')
    returning id into v_lead;
    perform set_config('app.booking_branch_page', '', true);
    perform set_config('app.intake', '', true);
    end if;
    v_new_lead := true;
  end if;

  if v_waitlist then
    -- CAL-16: one waiting entry per person, page and day (the page's lock above keeps two requests apart); the contact a
    -- lead became is the person when there is one
    if not exists (select 1 from public.booking_waitlist_entries e
                    where e.organization_id = v_page.organization_id and e.page_id = v_page.id
                      and e.wanted_on = v_waitlist_on and e.status = 'waiting'
                      and (case when v_contact is not null then e.contact_id = v_contact else e.lead_id = v_lead end)) then
      insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id, contact_id)
      values (v_page.organization_id, v_page.id, v_waitlist_on,
              case when v_contact is null then v_lead end, v_contact);
    end if;
    if not v_new_lead then
      insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
      values (v_page.organization_id, 'inquiry', null, v_lead, v_contact,
              jsonb_build_object('booking_page_id', v_page.id, 'booking_page_title', v_page.title, 'waitlist_on', v_waitlist_on,
                                 'full_name', v_full_name, 'phone', v_phone, 'email', v_email));
    end if;
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, p_ip_hash, 'invalid');
    return jsonb_build_object('status', 'waitlisted', 'wanted_on', v_waitlist_on, 'time_zone', v_zone);
  end if;

  -- CAL-16: the deposit's link on the booking's contact (none made = the meeting is still booked, the rep is told)
  if v_deposit is not null then
    v_deposit_link := app.booking_deposit_link(v_page, v_contact, v_deposit, p_starts_at, v_zone, v_rep_id);
  end if;

  -- BRN-02 (021954): the meeting takes the page's branch in its own insert (app.branch_default_fill), cleared right after
  perform set_config('app.booking_branch_page', v_page.id::text, true);
  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id, deposit_link_id)
  values (v_page.organization_id,
          left(v_type.name || ': ' || v_full_name, 300),
          coalesce(v_type.meeting_format, 'in_person'),
          v_type.id, p_starts_at, v_ends_at,
          v_type.location,
          left(array_to_string(array['נקבעה בדף קביעת התור "' || v_page.title || '".'] || v_lines, chr(10)), 5000),
          v_rep_id, v_lead, v_contact, v_deposit_link)
  returning id into v_meeting;
  perform set_config('app.booking_branch_page', '', true);

  -- CAL-16: the person's waiting entries of this page end: they booked
  update public.booking_waitlist_entries e
     set status = 'booked', meeting_id = v_meeting, closed_at = now()
   where e.organization_id = v_page.organization_id and e.page_id = v_page.id and e.status = 'waiting'
     and ((v_lead is not null and e.lead_id = v_lead) or (v_contact is not null and e.contact_id = v_contact));

  -- an existing record: the booking on its timeline (a new lead's own row says it)
  if not v_new_lead then
    insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
    values (v_page.organization_id, 'inquiry', null, v_lead, v_contact,
            jsonb_build_object('booking_page_id', v_page.id, 'booking_page_title', v_page.title, 'meeting_id', v_meeting,
                               'full_name', v_full_name, 'phone', v_phone, 'email', v_email));
  end if;

  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, p_ip_hash, 'booked');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  -- only what the confirmation shows, and the personal link to cancel or change (CAL-10b; only its hash is kept)
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id))
    || case when v_deposit is null then '{}'::jsonb
            else jsonb_build_object('deposit', jsonb_build_object('amount_agorot', v_deposit,
                                                                  'state', case when v_deposit_link is null then 'not_made' else 'pending' end)) end;
end;
$$;

revoke all on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) to service_role;

create or replace function public.booking_manage_change(p_token text, p_starts_at timestamptz, p_ip_hash text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_begin record;
  v_page public.booking_pages;
  v_old public.meetings;
  v_type public.meeting_types;
  v_zone text;
  v_refusal jsonb;
  v_meeting uuid;
  v_ends_at timestamptz;
  v_rep text;
  -- CAL-15: the rep the new meeting goes to
  v_rep_id uuid;
  v_locked uuid[];
begin
  v_begin := app.booking_manage_begin(p_token, p_ip_hash);
  v_old := v_begin.meeting;
  v_page := v_begin.page;
  if v_old.status <> 'planned' then
    raise exception 'the meeting cannot be changed' using errcode = 'P0001', hint = 'booking:too_late';
  end if;
  -- the page must still take bookings, as booking_submit
  if v_page.id is null or app.booking_page_state(v_page) <> 'open' then
    raise exception 'booking is not available' using errcode = 'P0001', hint = 'booking:unavailable';
  end if;
  if exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    raise exception 'the page is closed for now' using errcode = 'P0001', hint = 'booking:closed';
  end if;

  v_locked := app.booking_lock_reps(v_page);
  select * into v_type from public.meeting_types t where t.organization_id = v_page.organization_id and t.id = v_page.meeting_type_id;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_refusal := app.booking_refusal(v_page, p_starts_at, v_begin.sender, v_zone, v_old.id);
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- CAL-15: the old meeting's rep when still a rep of the page and free then, else the same rule as a booking (the
  -- meeting being moved never blocks its own rep)
  v_rep_id := app.booking_pick_rep(v_page, v_locked, p_starts_at, v_zone, v_old.id, v_old.owner_id);
  if v_rep_id is null then
    insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
    values (v_page.id, v_page.organization_id, v_begin.sender, 'invalid');
    return jsonb_build_object('status', 'slot_taken');
  end if;
  v_ends_at := p_starts_at + make_interval(mins => v_type.duration_minutes);

  -- review (26 December 2026): a move is not a cancel; the cancellation policy, the deposit link's closing and the waitlist's
  -- "time freed" notice skip the old meeting while this transaction-local mark names it (honoured only without a session)
  perform set_config('app.booking_move_from', v_old.id::text, true);
  perform app.booking_manage_cancel_meeting(v_old, p_starts_at, v_rep_id);
  -- the "moved" notice above is the only one: no meeting_scheduled for the new meeting or its participants
  perform set_config('app.booking_moving', 'on', true);
  -- BRN-02 (021954): the new meeting takes the page's branch in its own insert (app.branch_default_fill)
  perform set_config('app.booking_branch_page', v_page.id::text, true);
  insert into public.meetings (organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at,
                               location, description, owner_id, lead_id, contact_id, deposit_link_id)
  values (v_page.organization_id, v_old.title, coalesce(v_type.meeting_format, 'in_person'), v_type.id,
          p_starts_at, v_ends_at, v_type.location,
          left(coalesce(v_old.description || chr(10), '') || 'הועברה בקישור האישי מ-'
               || to_char(v_old.starts_at at time zone v_zone, 'DD.MM.YYYY HH24:MI') || '.', 5000),
          v_rep_id, v_old.lead_id, v_old.contact_id, v_old.deposit_link_id)
  returning id into v_meeting;
  perform set_config('app.booking_branch_page', '', true);
  -- the deposit link belongs to the new meeting only
  if v_old.deposit_link_id is not null then
    update public.meetings m set deposit_link_id = null where m.organization_id = v_old.organization_id and m.id = v_old.id;
  end if;
  -- the participants come along (the new organizer is not their own participant)
  insert into public.meeting_participants (organization_id, meeting_id, user_id, created_by)
  select mp.organization_id, v_meeting, mp.user_id, mp.created_by
    from public.meeting_participants mp
   where mp.organization_id = v_old.organization_id and mp.meeting_id = v_old.id and mp.user_id <> v_rep_id;
  perform set_config('app.booking_moving', '', true);
  perform set_config('app.booking_move_from', '', true);
  insert into app.booking_requests (page_id, organization_id, ip_hash, outcome)
  values (v_page.id, v_page.organization_id, v_begin.sender, 'changed');

  select coalesce(nullif(btrim(p.full_name), ''), o.name) into v_rep
    from public.organizations o left join public.profiles p on p.id = v_rep_id
   where o.id = v_page.organization_id;
  return jsonb_build_object(
    'status', 'booked',
    'starts_at', p_starts_at,
    'ends_at', v_ends_at,
    'time_zone', v_zone,
    'meeting', jsonb_build_object('name', v_type.name, 'format', coalesce(v_type.meeting_format, 'in_person'), 'location', v_type.location),
    'rep', v_rep,
    'manage_token', app.booking_manage_issue(v_page.organization_id, v_meeting, v_page.id));
end;
$$;

revoke all on function public.booking_manage_change(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.booking_manage_change(text, timestamptz, text) to service_role;
