-- WEB-05 review follow-ups (all low). (1) The first-name and business-name rules of public.signup_job_compose move into two
-- pure helpers shared with TypeScript (app.signup_first_name = greetingName(), app.signup_business_name =
-- signupBusinessName() in src/features/signup-emails/email.ts; shared fixture tests/unit/fixtures/signup-names.json): a bare
-- domain counts as a link on both sides (app.message_external_link = messageExternalLink()), and more invisible characters are
-- refused in a first name and taken out of a business name: C0/C1 controls, U+00AD, U+061C, U+180E, U+200B-200F,
-- U+2028-202E, U+2060-206F, U+FE00-FE0F, U+FEFF, U+E0000-E007F, U+E0100-E01EF (app.signup_invisible_class, written with chr()).
-- Words are split on one closed space class (app.signup_space_class: ASCII white space, U+00A0, U+1680, U+2000-200A, U+202F,
-- U+205F, U+3000). (2) app.queue_signup_emails runs the trial_ending loop BEFORE the welcome loop, so a flood of sign-ups cannot
-- push a trial ending out of the run's or the hour's cap. Both bodies are 021329's (the app.signup_welcome_window() lines kept)
-- with only these changes. Safe to run twice.

create or replace function app.signup_invisible_class() returns text
language sql immutable
set search_path = ''
as $$
  select '[' || chr(1) || '-' || chr(31) || chr(127) || '-' || chr(159) || chr(173) || chr(1564) || chr(6158)
         || chr(8203) || '-' || chr(8207) || chr(8232) || '-' || chr(8238) || chr(8288) || '-' || chr(8303)
         || chr(65024) || '-' || chr(65039) || chr(65279) || chr(917504) || '-' || chr(917631)
         || chr(917760) || '-' || chr(917999) || ']'
$$;
revoke all on function app.signup_invisible_class() from public, anon, authenticated, service_role;

create or replace function app.signup_space_class() returns text
language sql immutable
set search_path = ''
as $$
  select '[' || chr(9) || '-' || chr(13) || ' ' || chr(160) || chr(5760) || chr(8192) || '-' || chr(8202) || chr(8239)
         || chr(8287) || chr(12288) || ']'
$$;
revoke all on function app.signup_space_class() from public, anon, authenticated, service_role;

-- the first word of a person's name as the greeting may write it; null for anything that is not a plain short name
create or replace function app.signup_first_name(p_full text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_space text := app.signup_space_class();
  v_first text;
begin
  if p_full is null then
    return null;
  end if;
  v_first := (regexp_split_to_array(regexp_replace(p_full, '^' || v_space || '+|' || v_space || '+$', '', 'g'),
                                    v_space || '+'))[1];
  if v_first is null or v_first = '' or char_length(v_first) > 40
     or position('@' in v_first) > 0 or position('://' in v_first) > 0
     or v_first ~ app.signup_invisible_class()
     or coalesce(app.message_external_link(v_first, null, null), true) then
    return null;
  end if;
  return v_first;
end;
$$;
revoke all on function app.signup_first_name(text) from public, anon, authenticated, service_role;

-- a business name as the emails may write it: invisible characters become spaces, spaces fold into one, at most 80
-- characters; the neutral word for an empty name or one that holds a link, an "@" or a "://" (before, and after the clean and cut)
create or replace function app.signup_business_name(p_name text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_space text := app.signup_space_class();
  v_clean text;
begin
  if p_name is null or position('@' in p_name) > 0 or position('://' in p_name) > 0
     or coalesce(app.message_external_link(p_name, null, null), true) then
    return 'העסק';
  end if;
  v_clean := regexp_replace(p_name, app.signup_invisible_class(), ' ', 'g');
  v_clean := regexp_replace(v_clean, v_space || '+', ' ', 'g');
  v_clean := regexp_replace(v_clean, '^ | $', '', 'g');
  -- cut first, then judge the cut value, so the cut can never make a link
  v_clean := left(v_clean, 80);
  if v_clean = '' or coalesce(app.message_external_link(v_clean, null, null), true) then
    return 'העסק';
  end if;
  return v_clean;
end;
$$;
revoke all on function app.signup_business_name(text) from public, anon, authenticated, service_role;

create or replace function app.queue_signup_emails(p_limit integer default null, p_now timestamptz default null)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_limits record;
  v_limit integer;
  v_row record;
  v_target date;
  v_job uuid;
  v_queued integer := 0;
begin
  -- no worker sends this kind yet: queue nothing (a job nobody claims would only wait)
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'signup.send' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  -- one run at a time, so two runs never both pass the hour's cap
  if not pg_try_advisory_xact_lock(hashtextextended('signup_email_queue', 0)) then
    return 0;
  end if;
  select * into v_limits from app.signup_email_limits();
  v_limit := least(greatest(coalesce(p_limit, v_limits.per_run), 0), v_limits.per_run);

  -- WEB-05 review: trial_ending runs first, so a flood of new sign-ups (welcomes) can never use up the run or the hour
  -- before a trial that is about to end is told
  -- trial_ending: from 09:00 in the business's zone, from 3 days before the trial's last day, on a working day, while
  -- more than 12 hours are left; to the business's current active owner
  for v_row in
    select o.id as organization_id, m.user_id, z.zone, s.trial_ends_at,
           (v_now at time zone z.zone)::date as local_day,
           (v_now at time zone z.zone)::time as local_time
      from public.organizations o
      join public.subscriptions s on s.organization_id = o.id
      join public.memberships m on m.organization_id = o.id and m.role = 'owner' and m.status = 'active'
      cross join lateral (select app.intake_zone(o.timezone) as zone) z
     where o.deleted_at is null
       and o.status = 'trial'
       and s.status = 'trialing'
       and s.trial_ends_at is not null
       and s.trial_ends_at > v_now + interval '12 hours'
       and s.trial_ends_at <= v_now + interval '4 days'
       and not app.org_deletion_pending(o.id)
       and app.signup_trial_end_applies(o.id, s.trial_ends_at)
       and not exists (select 1 from app.signup_email_sends x where x.organization_id = o.id and x.kind = 'trial_ending')
     order by s.trial_ends_at, o.id
  loop
    exit when v_queued >= v_limit;
    exit when (select count(*) from app.signup_email_sends x where x.queued_at > v_now - interval '1 hour') >= v_limits.per_hour;
    v_target := app.signup_trial_last_day(v_row.trial_ends_at, v_row.zone) - 3;
    continue when v_row.local_day < v_target or v_row.local_time < time '09:00';
    begin
      continue when app.org_rest_day(v_row.organization_id, v_row.local_day);
      continue when (select count(*) from app.signup_email_sends x
                      where x.user_id = v_row.user_id and x.kind = 'trial_ending'
                        and x.queued_at > v_now - interval '1 day') >= v_limits.per_person_day;
      insert into app.signup_email_sends (organization_id, kind, user_id, queued_at)
      values (v_row.organization_id, 'trial_ending', v_row.user_id, v_now)
      on conflict do nothing;
      continue when not found;
      v_job := app.enqueue_job(v_row.organization_id, 'signup.send',
                 jsonb_build_object('organization_id', v_row.organization_id::text, 'user_id', v_row.user_id::text,
                                    'kind', 'trial_ending'),
                 app.digest_run_at(v_row.user_id, v_row.zone, v_now));
      update app.signup_email_sends x set job_id = v_job
       where x.organization_id = v_row.organization_id and x.kind = 'trial_ending';
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'signup trial_ending not queued (%): %', v_row.organization_id, sqlstate;
    end;
  end loop;

  -- welcome (owner (440) ב): a business made in the last 2 days, in any plan, open, whose creator is its active owner and
  -- made no business before it
  for v_row in
    select o.id as organization_id, o.created_by as user_id
      from public.organizations o
      join public.memberships m on m.organization_id = o.id and m.user_id = o.created_by
                               and m.role = 'owner' and m.status = 'active'
     where o.created_at > v_now - app.signup_welcome_window()  -- RVW-126: the one window
       and o.created_at <= v_now
       and o.created_by is not null
       and o.deleted_at is null
       and not app.org_status_closed(o.status)
       and not app.org_deletion_pending(o.id)
       and not exists (select 1 from public.organizations e
                        where e.created_by = o.created_by and e.id <> o.id
                          and (e.created_at, e.id) < (o.created_at, o.id))
       and not exists (select 1 from app.signup_email_sends x where x.organization_id = o.id and x.kind = 'welcome')
     order by o.created_at, o.id
  loop
    exit when v_queued >= v_limit;
    exit when (select count(*) from app.signup_email_sends x where x.queued_at > v_now - interval '1 hour') >= v_limits.per_hour;
    begin
      insert into app.signup_email_sends (organization_id, kind, user_id, queued_at)
      values (v_row.organization_id, 'welcome', v_row.user_id, v_now)
      on conflict do nothing;
      continue when not found;
      v_job := app.enqueue_job(v_row.organization_id, 'signup.send',
                 jsonb_build_object('organization_id', v_row.organization_id::text, 'user_id', v_row.user_id::text,
                                    'kind', 'welcome'),
                 v_now);
      update app.signup_email_sends x set job_id = v_job
       where x.organization_id = v_row.organization_id and x.kind = 'welcome';
      v_queued := v_queued + 1;
    exception when others then
      raise warning 'signup welcome not queued (%): %', v_row.organization_id, sqlstate;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_signup_emails(integer, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.signup_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_sub public.subscriptions;
  v_user uuid;
  v_kind text;
  v_email text;
  v_name text;
  v_first text;
  v_trial_end boolean;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'signup.send' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('signup.send', v_job.payload)
     or (v_job.payload ->> 'organization_id') is distinct from v_job.organization_id::text then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  v_kind := v_job.payload ->> 'kind';
  if not exists (select 1 from app.signup_email_sends x
                  where x.organization_id = v_job.organization_id and x.kind = v_kind
                    and x.job_id = v_job.id and x.user_id = v_user) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or v_org.deleted_at is not null or app.org_status_closed(v_org.status) or app.org_deletion_pending(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  -- RVW-126, owner (451) ב: a welcome only while the business is younger than the window (2 days), judged again at send time;
  -- a job that waited longer (a worker down, no email provider) ends 'expired', nothing sent
  if v_kind = 'welcome' and v_org.created_at <= now() - app.signup_welcome_window() then
    return jsonb_build_object('refused', 'expired');
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = v_org.id;
  -- owner (440) ב: a welcome in every plan; trial_ending only while the business is on its trial
  if v_kind = 'trial_ending'
     and (v_org.status <> 'trial' or v_sub.organization_id is null or v_sub.status <> 'trialing') then
    return jsonb_build_object('refused', 'not_trialing');
  end if;
  if v_kind = 'trial_ending' and (v_sub.trial_ends_at is null or v_sub.trial_ends_at <= now()) then
    return jsonb_build_object('refused', 'trial_over');
  end if;
  v_trial_end := v_org.status = 'trial' and v_sub.status is not distinct from 'trialing'
                 and app.signup_trial_end_applies(v_org.id, v_sub.trial_ends_at);
  if v_kind = 'trial_ending' and not v_trial_end then
    return jsonb_build_object('refused', 'trial_end_off');
  end if;
  if not exists (select 1 from public.memberships m
                  where m.organization_id = v_org.id and m.user_id = v_user and m.role = 'owner' and m.status = 'active')
     or (v_kind = 'welcome' and v_org.created_by is distinct from v_user) then
    return jsonb_build_object('refused', 'not_owner');
  end if;
  select u.email into v_email from auth.users u where u.id = v_user;
  if not app.email_address_ok(v_email) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  update app.signup_email_sends x set composed_at = now() where x.job_id = v_job.id;
  -- USR-09's rule: a name that holds a link, an address or a scheme is never sent: the neutral word instead (WEB-05 review:
  -- through app.signup_business_name, which also takes out invisible and direction characters = signupBusinessName())
  v_name := app.signup_business_name(v_org.name);
  -- owner (443) ב: the first word of the person's name, only when it is a plain name (app.signup_first_name = greetingName())
  select app.signup_first_name(p.full_name) into v_first
    from public.profiles p where p.id = v_user;
  return jsonb_build_object(
    'to', v_email,
    'first_name', v_first,
    'business_name', v_name,
    'kind', v_kind,
    'trial_end_day', case when v_trial_end
                          then to_char(app.signup_trial_last_day(v_sub.trial_ends_at, app.intake_zone(v_org.timezone)), 'YYYY-MM-DD') end);
end;
$$;
revoke all on function public.signup_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.signup_job_compose(uuid, uuid) to service_role;
