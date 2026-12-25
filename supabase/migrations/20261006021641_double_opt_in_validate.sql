-- =============================================================================
-- CAP-07 double opt-in: validate the template constraints added NOT VALID in 021640 (its own file, so the scan never runs
-- under the ACCESS EXCLUSIVE lock of the add; RVW-136)
-- =============================================================================
-- Safe to run twice (validating a valid constraint does nothing).
alter table public.message_templates validate constraint message_templates_notice_kind_check;
alter table public.message_templates validate constraint message_templates_message_type_check;
alter table public.message_templates validate constraint message_templates_consent_confirm_mark;
