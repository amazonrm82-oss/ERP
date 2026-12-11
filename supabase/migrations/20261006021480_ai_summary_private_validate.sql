-- =============================================================================
-- AI-03 (702) ב: validate activities_private_types (added NOT VALID in 20261006021478_ai_summary_note_type.sql)
-- =============================================================================
-- Its own file (RVW-136): apply_migration runs a file as one transaction, so a validate in the file that added the
-- constraint would scan under the add's ACCESS EXCLUSIVE lock. Every existing row already holds (only notes were private).
-- Safe to run twice.

alter table public.activities validate constraint activities_private_types;
