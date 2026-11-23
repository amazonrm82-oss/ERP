-- =============================================================================
-- DOC-18 (review of 23 November 2026, RVW-136): validate the two constraints 20261006021352 added NOT VALID, in their own
-- transaction, so the scan takes only SHARE UPDATE EXCLUSIVE. Safe to run twice (validating a valid constraint is a no-op).
-- =============================================================================
alter table public.automations validate constraint automations_trigger_type_check;
alter table public.tasks validate constraint tasks_document_prepare_type_check;
