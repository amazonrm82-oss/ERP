-- =============================================================================
-- RVW-187 (715) ב: validate the usage log's outcome check (added `not valid` in 021481, with 'expired')
-- =============================================================================
-- In its own file so the scan of existing rows runs without 021481's ACCESS EXCLUSIVE lock held to its commit (RVW-136).
-- Every stored outcome is one of the old six, all still allowed. Safe to run twice.
alter table public.ai_usage_log validate constraint ai_usage_log_outcome_check;
