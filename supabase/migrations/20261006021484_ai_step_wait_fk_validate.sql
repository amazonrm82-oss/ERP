-- =============================================================================
-- AUT-14 (719) ב: validate the AI step wait's foreign key (added `not valid` in 021483)
-- =============================================================================
-- In its own file so the scan of existing rows runs without 021483's lock held to its commit (RVW-136). Every stored wait
-- has no AI step (ai_step_key null), so nothing can fail. Safe to run twice.
alter table app.automation_waits validate constraint automation_waits_ai_step_fkey;
