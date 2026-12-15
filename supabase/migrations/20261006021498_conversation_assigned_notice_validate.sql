-- MSG-07 follow-up, owner answer (765) א: validate the two kinds constraints 021497 re-added NOT VALID (its own file, so
-- the scan does not run under the ACCESS EXCLUSIVE lock 021497 held to its commit; RVW-136). Safe to run twice.
alter table public.notifications validate constraint notifications_kinds;
alter table public.notification_settings validate constraint notification_settings_kinds;
