-- TKT-01: validates the notification kinds constraints 021721 re-added NOT VALID (a separate file, so the scan never runs
-- under the lock of the add; RVW-136). Safe to run twice.
alter table public.notifications validate constraint notifications_kinds;
alter table public.notification_settings validate constraint notification_settings_kinds;
