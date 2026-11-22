-- RVW-125 (weekly review 19 November 2026): when the composer finds no room in the SMS balance (SQLSTATE 'SMS06'), the job
-- goes back to wait, and until now kept the rate slots public.job_message_may_send took for that try: one of the business's
-- per-minute SMS slots (app.message_send_rate) and one of the system's (app.message_system_rate).
--
-- The send check already judges the balance before it takes the slots (021326: the balance block runs before the rate block),
-- and after the first SMS06 it knows the job's real segments (app.jobs.sms_segments), so it refuses the next tries before the
-- rate. What leaked was the first try of each such job (segments not yet known, judged as 1). The fix gives the slots back on
-- the SMS06 path of public.sms_job_compose, through app.message_rate_give_back (definer, no grants): one of the business's sent
-- slots of the current minute, and one of a system shard of the current minute, never below 0, and only while the rows still
-- count the current minute. Accepted: when the check and the composer fall on two sides of a minute boundary, the slot given
-- back is the new minute's (one message more in that minute, never more).
-- public.sms_job_compose is 021326's body plus the give-back line (and the organization read for it). Safe to run twice.

create or replace function app.message_rate_give_back(p_org uuid, p_channel text, p_minute timestamptz) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_shard integer;
begin
  update app.message_send_rate r set sent = r.sent - 1
   where r.organization_id = p_org and r.channel = p_channel and r.minute_start = p_minute and r.sent > 0;
  select s.shard into v_shard
    from app.message_system_rate s
   where s.channel = p_channel and s.minute_start = p_minute and s.sent > 0
   order by s.sent desc, s.shard
   limit 1
   for update skip locked;
  if found then
    update app.message_system_rate s set sent = s.sent - 1
     where s.channel = p_channel and s.shard = v_shard and s.sent > 0;
  end if;
end;
$$;
revoke all on function app.message_rate_give_back(uuid, text, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.sms_job_compose(p_job uuid, p_lease uuid, p_site_url text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
  v_charge text;
  v_day date;
  v_segments integer;
  v_job_org uuid;
begin
  -- the business day the core stamps (coalesce(stamp, today in the business zone), the same now() as the core's)
  select coalesce(j.sms_counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                       from public.organizations o where o.id = j.organization_id))
    into v_day
    from app.jobs j where j.id = p_job;
  select j.organization_id into v_job_org from app.jobs j where j.id = p_job;
  begin
    v_answer := app.sms_compose_core(p_job, p_lease, p_site_url);
    if not (v_answer ? 'refused') then
      v_charge := app.sms_balance_charge(p_job, v_answer ->> 'text');
      if v_charge is not null then
        v_segments := greatest(app.sms_segments(v_answer ->> 'text'), 1);
        raise exception 'no room in the SMS balance' using errcode = 'SMS06';
      end if;
    end if;
  exception when sqlstate 'SMS06' then
    v_charge := 'sms_balance';
  end;
  if v_charge is null then
    if v_answer ? 'refused' and (v_answer ->> 'refused') is distinct from 'stale' then
      perform app.sms_usage_give_back(p_job);
    end if;
    return v_answer;
  end if;
  -- the core's writes are undone: the job is as the send check left it (counted, metered, no stamp). Its count goes back to
  -- the day read above, once (app.sms_usage_give_back resets usage_counted, so a second call gives nothing)
  update app.jobs j set sms_counted_on = v_day, sms_segments = v_segments where j.id = p_job and j.usage_counted;
  perform app.sms_usage_give_back(p_job);
  -- RVW-125: the rate slots the send check took for this try go back too (the business's minute and one shard of the system's
  -- minute), so a queue waiting for the balance does not use up the business's minute
  perform app.message_rate_give_back(v_job_org, 'sms', date_trunc('minute', now()));
  update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                        next_run_at = now() + interval '15 minutes', last_error = 'waiting:sms_balance',
                        cap_wait = 'sms_balance', sms_balance_wait_since = coalesce(j.sms_balance_wait_since, now()),
                        sms_segments = v_segments
   where j.id = p_job;
  return jsonb_build_object('refused', v_charge);
end;
$$;
revoke all on function public.sms_job_compose(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.sms_job_compose(uuid, uuid, text) to service_role;
