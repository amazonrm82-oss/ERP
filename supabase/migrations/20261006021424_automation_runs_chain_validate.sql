-- =============================================================================
-- RVW-148 (b), weekly review of 1 December 2026: validate automation_runs_chain_shape
-- =============================================================================
-- 021417 added the check `not valid` so the add did not scan automation_runs under ACCESS EXCLUSIVE. This file is
-- the second half of the rule (RVW-102/RVW-136/RVW-144): VALIDATE takes only SHARE UPDATE EXCLUSIVE, so writes go
-- on while the existing rows are checked. Safe to run twice (validating a valid constraint does nothing).
alter table public.automation_runs validate constraint automation_runs_chain_shape;
