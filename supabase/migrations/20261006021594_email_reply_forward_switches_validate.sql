-- EML-04 follow-up, owner (817) ב: validate the two kinds constraints 021593 re-added NOT VALID (its own file, so the scan does
-- not run under the ACCESS EXCLUSIVE lock 021593 held to its commit; RVW-136). Safe to run twice.
alter table public.notifications validate constraint notifications_kinds;
alter table public.notification_settings validate constraint notification_settings_kinds;
