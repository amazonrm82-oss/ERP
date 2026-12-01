-- =============================================================================
-- RVW-152, weekly review of 1 December 2026: spread the pg_cron jobs over the minutes
-- =============================================================================
-- On the hosted project 35 to 40 jobs started in the same minute (:00, :15, :30, :45: every-minute + */5 + */10 + */15)
-- and four runs failed with "job startup timeout" in a week. Each job below keeps its frequency (every 5, 10 or 15
-- minutes; the two night purges stay within 01:00-04:59) and its command, copied exactly from its latest definition
-- (the migration named after "was"); only the minutes move, so that no minute starts more than 14 jobs in daytime
-- hours (15 in six night minutes beside the daily purges), against 43 before. Nine jobs run every minute, so an
-- average minute starts about 13 whatever the spread; 12 everywhere is not reachable without changing a frequency.
-- Unchanged on purpose: the every-minute jobs, the hourly and daily jobs at chosen times, the jobs already on spread
-- lists (7,22,37,52 / 4,19,34,49 / 11,26,41,56), and `crm-daily-digests` / `crm-scheduled-reports` /
-- `crm-schedule-automations`, whose times are quarter hours (digest_settings / report_schedules `% 15 = 0`; the
-- automation builder's schedule times are 00/15/30/45, SCHEDULE_MINUTES), so they keep 0,15,30,45: a 09:00 rule must
-- run at 09:00, and a 20:00 rule must not slip past the sending window.
-- cron.schedule with an existing name replaces that job's schedule and command. Safe to run twice. Test 438 lists every
-- job's minutes from the migrations and bounds the per-minute count.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- was */5 * * * * (021420)
    perform cron.schedule('crm-automation-waits', '0,5,10,15,20,25,30,35,40,45,50,55 * * * *', 'select app.resume_automation_waits(100, 1000)');
    -- was */5 * * * * (021392)
    perform cron.schedule('crm-server-documents-retry', '0,5,10,15,20,25,30,35,40,45,50,55 * * * *', 'select app.retry_server_documents();');
    -- was */5 * * * * (021339)
    perform cron.schedule('crm-document-message-ends', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', 'select app.document_message_ends();');
    -- was */5 * * * * (021196)
    perform cron.schedule('crm-meeting-customer-reminders', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', 'select app.send_meeting_customer_reminders();');
    -- was */5 * * * * (021180)
    perform cron.schedule('crm-meta-leads-sweep', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', 'select app.wake_meta_lead_sweep();');
    -- was */5 * * * * (020755)
    perform cron.schedule('crm-automation-retries', '3,8,13,18,23,28,33,38,43,48,53,58 * * * *', 'select app.retry_automation_runs(500)');
    -- was */5 * * * * (021164)
    perform cron.schedule('crm-punch-card-retry', '3,8,13,18,23,28,33,38,43,48,53,58 * * * *', 'select app.retry_punch_card_openings();');
    -- was */5 * * * * (020255)
    perform cron.schedule('crm-file-confirm', '4,9,14,19,24,29,34,39,44,49,54,59 * * * *', 'select app.reconcile_pending_files();');
    -- was */5 * * * * (021270)
    perform cron.schedule('crm-login-attempts-purge', '4,9,14,19,24,29,34,39,44,49,54,59 * * * *', 'select app.run_login_attempts_purge();');
    -- was */5 * * * * (004500)
    perform cron.schedule('crm-stale-imports', '4,9,14,19,24,29,34,39,44,49,54,59 * * * *', 'select app.fail_stale_imports()');
    -- was */10 * * * * (021384)
    perform cron.schedule('crm-billing-notices', '2,12,22,32,42,52 * * * *', 'select app.queue_billing_notices();');
    -- was */10 * * * * (020495)
    perform cron.schedule('crm-form-ip-hashes', '2,12,22,32,42,52 * * * *', 'select app.clear_form_ip_hashes();');
    -- was */10 * * * * (020080)
    perform cron.schedule('crm-booking-ip-hashes', '4,14,24,34,44,54 * * * *', 'select app.clear_booking_ip_hashes();');
    -- was */10 * * * * (021367)
    perform cron.schedule('crm-landing-waitlist-emails', '8,18,28,38,48,58 * * * *', 'select app.queue_landing_waitlist_emails();');
    -- was */10 * * * * (021323)
    perform cron.schedule('crm-signup-emails', '8,18,28,38,48,58 * * * *', 'select app.queue_signup_emails();');
    -- was */15 1-4 * * * (020355)
    perform cron.schedule('crm-purge-trash', '1,16,31,46 1-4 * * *', 'select app.purge_trash();');
    -- was */15 * * * * (021257)
    perform cron.schedule('crm-recurring-billings', '1,16,31,46 * * * *', 'select app.run_recurring_billings();');
    -- was */15 * * * * (021101)
    perform cron.schedule('crm-collection-reminders', '2,17,32,47 * * * *', 'select app.send_collection_reminders();');
    -- was */15 * * * * (021294)
    perform cron.schedule('crm-payment-link-expiry', '2,17,32,47 * * * *', 'select app.close_payment_links();');
    -- was */15 * * * * (021139)
    perform cron.schedule('crm-dormant-automations', '3,18,33,48 * * * *', 'select app.run_dormant_automations();');
    -- was */15 * * * * (020415)
    perform cron.schedule('crm-quote-expiry', '5,20,35,50 * * * *', 'select app.expire_quotes();');
    -- was */15 * * * * (020815)
    perform cron.schedule('crm-cheque-reminders', '6,21,36,51 * * * *', 'select app.send_cheque_reminders();');
    -- was */15 1-4 * * * (020355)
    perform cron.schedule('crm-purge-notifications', '8,23,38,53 1-4 * * *', 'select app.purge_old_notifications();');
    -- was */15 * * * * (020245)
    perform cron.schedule('crm-date-automations', '9,24,39,54 * * * *', 'select app.run_date_automations();');
    -- was */15 * * * * (021184)
    perform cron.schedule('crm-background-requests', '10,25,40,55 * * * *', 'select app.background_requests_sweep();');
    -- was */15 * * * * (020805)
    perform cron.schedule('crm-debt-automations', '10,25,40,55 * * * *', 'select app.run_debt_automations();');
    -- was */15 * * * * (021176)
    perform cron.schedule('crm-punch-card-alerts', '12,27,42,57 * * * *', 'select app.send_punch_card_alerts();');
    -- was */15 * * * * (000900)
    perform cron.schedule('crm-scheduled-automations', '12,27,42,57 * * * *', 'select app.run_scheduled_automations()');
    -- was */15 * * * * (021218)
    perform cron.schedule('crm-signature-expiry', '12,27,42,57 * * * *', 'select app.expire_signature_documents();');
    -- was */15 * * * * (021099)
    perform cron.schedule('crm-promise-breaks', '13,28,43,58 * * * *', 'select app.send_promise_breaks();');
  end if;
end;
$$;
