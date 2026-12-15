-- WA-03 outbound, review (8): validates the cap-wait list _whatsapp_outbound.sql added not valid (its 'whatsapp_balance'), in a
-- migration of its own so the scan never runs under the add's lock (RVW-136). Safe to run twice.
alter table app.jobs validate constraint jobs_cap_wait_known;
