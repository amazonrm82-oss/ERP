-- WA-03 outbound, review (8) and owner (770) ב: validates what _whatsapp_outbound.sql added not valid (the cap-wait list with
-- 'whatsapp_balance', the inbound message's connection and the number it came from), in a migration of its own so the scans never run under the adds'
-- locks (RVW-136). Safe to run twice.
alter table app.jobs validate constraint jobs_cap_wait_known;
alter table public.whatsapp_messages validate constraint whatsapp_messages_integration_fk;
alter table public.whatsapp_messages validate constraint whatsapp_messages_from_e164;
