-- =============================================================================
-- recurring_charge_failed (AUT-04 follow-up, RVW-136): validate the trigger-type constraint 20261006021614 added NOT VALID, in
-- its own transaction, so the scan takes only SHARE UPDATE EXCLUSIVE. Safe to run twice.
-- =============================================================================
alter table public.automations validate constraint automations_trigger_type_check;
