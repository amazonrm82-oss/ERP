-- =============================================================================
-- Retention (completions of waves 1-4, item 12): finished queue jobs and old privacy-request notice days
-- =============================================================================
-- OPS-04's queue (app.jobs) and PRK-02's per-day notice counters (app.privacy_request_notice_days) were never removed. The deletes
-- live in their own small file (_jobs_purge_rows.sql, pasted by hand by the owner: the connector refuses a delete). This file deletes
-- nothing. It adds:
--   * two partial indexes on app.jobs (finished_at, id) of finished jobs (done, dead, refused), one for message.send and one for every
--     other kind, so the nightly removal walks the oldest finished jobs of each stream without a table scan; and an index on
--     app.privacy_request_notice_days (day);
--   * app.job_reference_columns(): THE closed list of every column that holds an app.jobs id (three foreign keys that cascade:
--     whatsapp_sends, email_tracking_tokens, email_tracking_stats; the rest plain uuid columns). Test 534 fails when a column whose name
--     holds `job_id` (other than the `import_job_id` columns, which name public.import_jobs) or a foreign key to app.jobs is missing here;
--   * app.jobs_purge_cursors (one row per stream, RLS on, no grants) and app.jobs_purge_candidates(stream, examine): from the stream's
--     cursor it takes at most `examine` finished jobs, oldest first (finished_at, id), FOR UPDATE SKIP LOCKED, and keeps only those that NO
--     listed column names; the rows stay locked to the end of the transaction, so a new foreign-key reference cannot appear before the
--     delete. The cursor moves past what it examined; when fewer than `examine` were found it starts again from the oldest on the next
--     run, so a job a row still named is taken once that row is gone (each such table has its own retention);
--   * the windows: a message.send job 25 months after it finished (owner (846) ב: MNY-06's monthly summary, public.report_monthly_summary,
--     counts past months' automatic messages from app.jobs and compares a year with the year before), every other kind 30 days after it finished (the longest look-back of a reader is
--     30 days: the card email/SMS/quote/document queues and caps read at most the last 30 days; anomaly alerts a week); queued, running
--     and failed (retryable) jobs are never taken;
--   * app.run_jobs_purge() and app.run_privacy_request_notice_days_purge(), each a no-op until its pasted function exists, and two more
--     blocks in app.run_old_rows_purge() (021602's body plus those blocks, each in its own exception block), so both run from the
--     existing pg_cron crm-old-rows-purge (03:33 UTC) and no new cron start is added (test 438's bounds). Notice days are removed 13
--     months after their day (only today's row is ever read).
-- No statement starts with drop; safe to run twice.

create index if not exists jobs_finished_purge_idx on app.jobs (finished_at, id)
  where status in ('done', 'dead', 'refused') and finished_at is not null and kind <> 'message.send';
create index if not exists jobs_message_finished_purge_idx on app.jobs (finished_at, id)
  where status in ('done', 'dead', 'refused') and finished_at is not null and kind = 'message.send';
create index if not exists privacy_request_notice_days_day_idx on app.privacy_request_notice_days (day);

create table if not exists app.jobs_purge_cursors (
  stream      text primary key,
  after_at    timestamptz,
  after_id    uuid,
  updated_at  timestamptz not null default now(),
  constraint jobs_purge_cursors_stream check (stream in ('message', 'other')),
  constraint jobs_purge_cursors_shape check ((after_at is null) = (after_id is null))
);
alter table app.jobs_purge_cursors enable row level security;
revoke all on app.jobs_purge_cursors from public, anon, authenticated, service_role;

-- every column that holds an app.jobs id (keep in step: test 534 compares it with the catalogue)
create or replace function app.job_reference_columns()
returns table (table_name text, column_name text)
-- definer only because its text names app tables (test 01 refuses an invoker that does); it reads nothing
language sql immutable security definer
set search_path = ''
as $$
  values
    ('app.ad_events', 'job_id'),
    ('app.ad_spend_pulls', 'job_id'),
    ('app.ai_step_jobs', 'job_id'),
    ('app.billing_notice_sends', 'job_id'),
    ('app.billing_requests', 'job_id'),
    ('app.collection_reminders_sent', 'customer_job_id'),
    ('app.computed_numberings', 'job_id'),
    ('app.digest_sends', 'job_id'),
    ('app.digest_stop_tokens', 'job_id'),
    ('app.document_link_tokens', 'job_id'),
    ('app.document_messages', 'job_id'),
    ('app.email_reply_forwards', 'job_id'),
    ('app.email_reply_forwards', 'source_job_id'),
    ('app.email_reply_tokens', 'job_id'),
    ('app.email_tracking_stats', 'job_id'),
    ('app.email_tracking_tokens', 'job_id'),
    ('app.instant_replies', 'job_id'),
    ('app.invitation_email_sends', 'job_id'),
    ('app.invoice_document_pulls', 'job_id'),
    ('app.invoice_issue_requests', 'job_id'),
    ('app.landing_waitlist', 'job_id'),
    ('app.meeting_customer_messages', 'job_id'),
    ('app.payment_link_refund_requests', 'job_id'),
    ('app.punch_card_alerts_sent', 'message_job_id'),
    ('app.punch_card_customer_notices', 'job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'fallback_job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'job_id'),
    ('app.quote_link_tokens', 'job_id'),
    ('app.quote_reminders', 'job_id'),
    ('app.recurring_card_update_messages', 'job_id'),
    ('app.recurring_charge_setups', 'job_id'),
    ('app.report_schedule_sends', 'job_id'),
    ('app.review_requests', 'job_id'),
    ('app.signature_customer_reminders', 'job_id'),
    ('app.signup_email_sends', 'job_id'),
    ('app.sms_balance_movements', 'job_id'),
    ('app.whatsapp_media', 'job_id'),
    ('app.whatsapp_sends', 'job_id'),
    ('public.background_requests', 'queue_job_id'),
    ('public.computed_field_states', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id')
$$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- the finished jobs of a stream that may go now: locked, oldest first from the stream's cursor, and named by no listed column
create or replace function app.jobs_purge_candidates(p_stream text, p_examine integer)
returns uuid[]
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_message boolean := p_stream = 'message';
  v_cut timestamptz;
  v_after_at timestamptz;
  v_after_id uuid;
  v_ids uuid[] := '{}';
  v_seen integer := 0;
  v_last_at timestamptz;
  v_last_id uuid;
  v_ref record;
  r record;
begin
  if p_stream is null or p_stream not in ('message', 'other') then
    raise exception 'unknown stream' using errcode = '22023';
  end if;
  if coalesce(p_examine, 0) <= 0 then
    return '{}';
  end if;
  v_cut := now() - case when v_message then interval '25 months' else interval '30 days' end;
  insert into app.jobs_purge_cursors (stream) values (p_stream) on conflict (stream) do nothing;
  select c.after_at, c.after_id into v_after_at, v_after_id from app.jobs_purge_cursors c where c.stream = p_stream for update;

  if v_message then
    for r in
      select j.id, j.finished_at from app.jobs j
       where j.status in ('done', 'dead', 'refused') and j.finished_at is not null and j.kind = 'message.send'
         and j.finished_at < v_cut
         and (v_after_at is null or (j.finished_at, j.id) > (v_after_at, v_after_id))
       order by j.finished_at, j.id
       limit p_examine
       for update of j skip locked
    loop
      v_seen := v_seen + 1;
      v_ids := v_ids || r.id;
      v_last_at := r.finished_at;
      v_last_id := r.id;
    end loop;
  else
    for r in
      select j.id, j.finished_at from app.jobs j
       where j.status in ('done', 'dead', 'refused') and j.finished_at is not null and j.kind <> 'message.send'
         and j.finished_at < v_cut
         and (v_after_at is null or (j.finished_at, j.id) > (v_after_at, v_after_id))
       order by j.finished_at, j.id
       limit p_examine
       for update of j skip locked
    loop
      v_seen := v_seen + 1;
      v_ids := v_ids || r.id;
      v_last_at := r.finished_at;
      v_last_id := r.id;
    end loop;
  end if;

  -- the cursor: past what was examined, or back to the start when the stream's end was reached
  update app.jobs_purge_cursors c
     set after_at = case when v_seen >= p_examine then v_last_at end,
         after_id = case when v_seen >= p_examine then v_last_id end,
         updated_at = now()
   where c.stream = p_stream;

  -- keep only the jobs no listed column names
  for v_ref in select x.table_name, x.column_name from app.job_reference_columns() x loop
    exit when cardinality(v_ids) = 0;
    if to_regclass(v_ref.table_name) is null then
      continue;
    end if;
    execute format('select coalesce(array_agg(u.id), ''{}''::uuid[]) from unnest($1::uuid[]) u(id)'
                   ' where not exists (select 1 from %s t where t.%I = u.id)', v_ref.table_name, v_ref.column_name)
       into v_ids using v_ids;
  end loop;
  return v_ids;
end;
$$;
revoke all on function app.jobs_purge_candidates(text, integer) from public, anon, authenticated, service_role;

create or replace function app.run_jobs_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.jobs_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.jobs_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_jobs_purge() from public, anon, authenticated, service_role;

create or replace function app.run_privacy_request_notice_days_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.privacy_request_notice_days_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.privacy_request_notice_days_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_privacy_request_notice_days_purge() from public, anon, authenticated, service_role;

create or replace function app.run_old_rows_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  begin
    v_n := v_n + app.run_recurring_charge_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_billing_notices_purge();
  exception when others then
    raise warning 'old rows purge of recurring_billing_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_webhook_cap_notices_purge();
  exception when others then
    raise warning 'old rows purge of automation_webhook_cap_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forwards_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forwards failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forward_days_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forward_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_charge_setups_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_setups failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_waits_purge();
  exception when others then
    raise warning 'old rows purge of automation_waits failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
