-- Owner answer (1043) ב: validate the check constraint _page_day_activity.sql re-added NOT VALID (its own file, so the scan
-- does not run under the ACCESS EXCLUSIVE lock that file held to its commit; RVW-136). Safe to run twice.
alter table app.sign_in_days validate constraint sign_in_days_sign_ins_range;
