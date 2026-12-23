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
--     whatsapp_sends, email_tracking_tokens, email_tracking_stats; the rest plain uuid columns, among them one not named *job_id*:
--     app.whatsapp_balance_movements.ref_id). Test 534 fails when a column whose name holds `job_id` (other than the `import_job_id`
--     columns, which name public.import_jobs) or a foreign key to app.jobs is missing here, and holds a hand-checked list of the
--     reference columns with other names, so a new one needs an edit there. Job ids also appear inside jsonb logs (audit_log changes,
--     automation run step logs, platform_log lines) only as history: no reader joins them to app.jobs, so they do not keep a job;
--   * partial indexes `(column) where column is not null` on the reference columns that had no index leading with them, so the check
--     below is an index probe per job, not a table scan;
--   * app.jobs_purge_cursors (one row per stream, RLS on, no grants), app.jobs_unreferenced(ids) (the ids no listed column names) and
--     app.jobs_purge_candidates(stream, limit): from the stream's cursor it reads finished jobs past the window, oldest first
--     (finished_at, id), in batches of 2,000 WITHOUT a lock, leaves out the referenced ones first, takes only the rest FOR UPDATE SKIP
--     LOCKED and judges them again under the lock (a new foreign-key reference cannot appear before the delete). It stops at `limit`,
--     at the stream's end (the cursor then starts again from the oldest on the next run, so a job a row still named is taken once that
--     row is gone; each such table has its own retention) or after 10 seconds a stream; the cursor keeps the last row walked, so jobs
--     that stay referenced for a long time are never locked and never stall the walk. A PLAIN (non foreign-key) reference written to an
--     already finished job past its window, between the check and the delete, would be left dangling; no writer does that today (a
--     reference is written when the job is queued or while it runs);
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
-- the reference columns without an index leading with them (the purge's check probes each by job id)
create index if not exists ad_events_job_id_purge_idx on app.ad_events (job_id) where job_id is not null;
create index if not exists ad_spend_pulls_job_id_purge_idx on app.ad_spend_pulls (job_id) where job_id is not null;
create index if not exists computed_numberings_job_id_purge_idx on app.computed_numberings (job_id) where job_id is not null;
create index if not exists digest_sends_job_id_purge_idx on app.digest_sends (job_id) where job_id is not null;
create index if not exists document_link_tokens_job_id_purge_idx on app.document_link_tokens (job_id) where job_id is not null;
create index if not exists email_reply_forwards_source_job_id_purge_idx on app.email_reply_forwards (source_job_id) where source_job_id is not null;
create index if not exists instant_replies_job_id_purge_idx on app.instant_replies (job_id) where job_id is not null;
create index if not exists meeting_customer_messages_job_id_purge_idx on app.meeting_customer_messages (job_id) where job_id is not null;
create index if not exists punch_card_alerts_sent_message_job_id_purge_idx on app.punch_card_alerts_sent (message_job_id) where message_job_id is not null;
create index if not exists punch_card_customer_notices_job_id_purge_idx on app.punch_card_customer_notices (job_id) where job_id is not null;
create index if not exists punch_card_whatsapp_fallbacks_fallback_job_id_purge_idx on app.punch_card_whatsapp_fallbacks (fallback_job_id) where fallback_job_id is not null;
create index if not exists quote_link_tokens_job_id_purge_idx on app.quote_link_tokens (job_id) where job_id is not null;
create index if not exists recurring_charge_setups_job_id_purge_idx on app.recurring_charge_setups (job_id) where job_id is not null;
create index if not exists report_schedule_sends_job_id_purge_idx on app.report_schedule_sends (job_id) where job_id is not null;
create index if not exists review_requests_job_id_purge_idx on app.review_requests (job_id) where job_id is not null;
create index if not exists whatsapp_media_job_id_purge_idx on app.whatsapp_media (job_id) where job_id is not null;
create index if not exists background_requests_queue_job_id_purge_idx on public.background_requests (queue_job_id) where queue_job_id is not null;
create index if not exists computed_field_states_job_id_purge_idx on public.computed_field_states (job_id) where job_id is not null;
create index if not exists recurring_charges_job_id_purge_idx on public.recurring_charges (job_id) where job_id is not null;
create index if not exists whatsapp_balance_movements_ref_id_purge_idx on app.whatsapp_balance_movements (ref_id) where ref_id is not null;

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
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id')
$$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- the ids of the given list that no listed column names (a read; the caller decides what to lock)
create or replace function app.jobs_unreferenced(p_ids uuid[])
returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_ids uuid[] := coalesce(p_ids, '{}');
  v_ref record;
begin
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
revoke all on function app.jobs_unreferenced(uuid[]) from public, anon, authenticated, service_role;

-- the finished jobs of a stream that may go now, at most p_limit: walked oldest first (finished_at, id) from the stream's cursor in
-- batches of 2,000 read WITHOUT a lock; a batch's referenced jobs are left out first (app.jobs_unreferenced), only the rest are taken
-- FOR UPDATE SKIP LOCKED and judged again under the lock, so a job a row still names is never locked. The walk stops at p_limit, at
-- the stream's end (the cursor then goes back to the start for the next run) or after 10 seconds; the cursor keeps the last row
-- walked, so a stream full of referenced jobs is still walked onward night after night and never stalls on the same rows.
create or replace function app.jobs_purge_candidates(p_stream text, p_limit integer)
returns uuid[]
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_message boolean := p_stream = 'message';
  v_batch constant integer := 2000;
  v_started timestamptz := clock_timestamp();
  v_cut timestamptz;
  v_after_at timestamptz;
  v_after_id uuid;
  v_ids uuid[];
  v_ats timestamptz[];
  v_free uuid[];
  v_ok uuid[];
  v_out uuid[] := '{}';
  v_end boolean := false;
  i integer;
begin
  if p_stream is null or p_stream not in ('message', 'other') then
    raise exception 'unknown stream' using errcode = '22023';
  end if;
  if coalesce(p_limit, 0) <= 0 then
    return '{}';
  end if;
  v_cut := now() - case when v_message then interval '25 months' else interval '30 days' end;
  insert into app.jobs_purge_cursors (stream) values (p_stream) on conflict (stream) do nothing;
  -- one walker per stream at a time
  select c.after_at, c.after_id into v_after_at, v_after_id from app.jobs_purge_cursors c where c.stream = p_stream for update;

  loop
    if v_message then
      select coalesce(array_agg(x.id order by x.finished_at, x.id), '{}'), coalesce(array_agg(x.finished_at order by x.finished_at, x.id), '{}')
        into v_ids, v_ats
        from (select j.id, j.finished_at from app.jobs j
               where j.status in ('done', 'dead', 'refused') and j.finished_at is not null and j.kind = 'message.send'
                 and j.finished_at < v_cut
                 and (v_after_at is null or (j.finished_at, j.id) > (v_after_at, v_after_id))
               order by j.finished_at, j.id
               limit v_batch) x;
    else
      select coalesce(array_agg(x.id order by x.finished_at, x.id), '{}'), coalesce(array_agg(x.finished_at order by x.finished_at, x.id), '{}')
        into v_ids, v_ats
        from (select j.id, j.finished_at from app.jobs j
               where j.status in ('done', 'dead', 'refused') and j.finished_at is not null and j.kind <> 'message.send'
                 and j.finished_at < v_cut
                 and (v_after_at is null or (j.finished_at, j.id) > (v_after_at, v_after_id))
               order by j.finished_at, j.id
               limit v_batch) x;
    end if;
    if cardinality(v_ids) = 0 then
      v_end := true;
      exit;
    end if;

    -- referenced jobs out first (no lock), then lock the rest and judge them again under the lock
    v_free := app.jobs_unreferenced(v_ids);
    v_ok := '{}';
    if cardinality(v_free) > 0 then
      select coalesce(array_agg(j.id), '{}') into v_ok
        from (select j2.id from app.jobs j2
               where j2.id = any (v_free) and j2.status in ('done', 'dead', 'refused') and j2.finished_at < v_cut
               for update skip locked) j;
      v_ok := app.jobs_unreferenced(v_ok);
    end if;

    -- in walk order: take the batch's free jobs up to the limit; the cursor stays on the last row walked
    for i in 1 .. cardinality(v_ids) loop
      v_after_at := v_ats[i];
      v_after_id := v_ids[i];
      if v_ids[i] = any (v_ok) then
        v_out := v_out || v_ids[i];
        exit when cardinality(v_out) >= p_limit;
      end if;
    end loop;

    exit when cardinality(v_out) >= p_limit;
    if cardinality(v_ids) < v_batch then
      v_end := true;
      exit;
    end if;
    exit when clock_timestamp() - v_started > interval '10 seconds';
  end loop;

  -- the cursor: past what was walked, or back to the start when the stream's end was reached
  update app.jobs_purge_cursors c
     set after_at = case when v_end then null else v_after_at end,
         after_id = case when v_end then null else v_after_id end,
         updated_at = now()
   where c.stream = p_stream;
  return v_out;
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
