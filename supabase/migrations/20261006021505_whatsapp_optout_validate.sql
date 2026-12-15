-- Owner (772) ב: validates the blocklist's reason list that _whatsapp_optout.sql re-added not valid ('whatsapp_reply'), in a
-- migration of its own so the scan never runs under the add's lock (RVW-136). Safe to run twice.
alter table public.consent_blocklist validate constraint consent_blocklist_reason;
