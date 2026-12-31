-- =============================================================================
-- Owner 1118: validate the check _mfa_reset_api_keys.sql widened NOT VALID (RVW-136: the validate lives in its own file,
-- so its scan does not run under the ACCESS EXCLUSIVE lock the add took). Safe to run twice.
-- =============================================================================
alter table public.api_keys validate constraint api_keys_revoke_shape;
