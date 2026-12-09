-- =============================================================================
-- ANS-659: validate the two checks _api_sensitive_mode.sql widened NOT VALID (RVW-136: the validate lives in its own file,
-- so its scan does not run under the ACCESS EXCLUSIVE lock the add took). Safe to run twice.
-- =============================================================================
alter table public.record_views validate constraint record_views_kind;
alter table public.api_keys validate constraint api_keys_revoke_shape;
