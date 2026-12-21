-- =============================================================================
-- RVW-154 (ב): validates the end reason check of app.automation_waits added not valid in _merge_moves_waits.sql
-- =============================================================================
-- A separate file (RVW-136): the add's ACCESS EXCLUSIVE lock is released at that file's commit, and this scan runs under
-- the SHARE UPDATE EXCLUSIVE lock of validate only. Every stored row already holds (the list only grew). Safe to run twice.

alter table app.automation_waits validate constraint automation_waits_end_reason_check;
