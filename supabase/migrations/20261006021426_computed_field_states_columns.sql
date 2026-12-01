-- =============================================================================
-- RVW-151, weekly review of 1 December 2026: members read the state flags of computed fields, not the job's ids
-- =============================================================================
-- 021410 granted select on the whole of public.computed_field_states, so every member read `rows_cursor` (the id of the
-- last record the rows walk passed, possibly a record the member does not read) and `job_id` (the refresh job). The
-- screens need the flags and generations only; every function that reads the two columns is security definer
-- (app.computed_*, app.stored_*), so nothing a client runs needs them. The table-level grant becomes column grants
-- without those two columns. The select policy is unchanged. Safe to run twice.
revoke select on public.computed_field_states from authenticated;
grant select (id, organization_id, object_type, generation, rows_generation, refreshed_generation, refreshed_on,
              has_formulas, has_rollups, uses_today, rows_pass, created_at, updated_at)
  on public.computed_field_states to authenticated;
