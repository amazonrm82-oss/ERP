-- =============================================================================
-- CAP-14 / EML-03 / EML-04 follow-up, owner (784) א: validates the two checks 021550 added NOT VALID (RVW-136: a separate
-- file, so the scan does not run under the ACCESS EXCLUSIVE lock of the add). Safe to run twice.
-- =============================================================================
alter table public.email_messages validate constraint email_messages_attachment_files;
alter table public.email_messages validate constraint email_messages_attachments_not_stored;
