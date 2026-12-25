-- =============================================================================
-- CAP-07 double opt-in: validate the template mark added NOT VALID in 021640 (its own file, so the scan never runs under the
-- ACCESS EXCLUSIVE lock of the add; RVW-136)
-- =============================================================================
-- Safe to run twice (validating a valid constraint does nothing).
alter table public.message_templates validate constraint message_templates_notice_kind_check;
