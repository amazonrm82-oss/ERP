-- =============================================================================
-- 021623 BIL-13: validates the checks 021622 added NOT VALID
-- =============================================================================
-- billing_requests_ai_pack_known, billing_requests_purpose_check and billing_requests_charge_shape on app.billing_requests and
-- ai_usage_log_paid_from_check on public.ai_usage_log (every row written before 021622 already holds them). In its own file
-- so the add never waits on a full scan under its lock. Safe to run twice.

alter table app.billing_requests validate constraint billing_requests_ai_pack_known;
alter table app.billing_requests validate constraint billing_requests_purpose_check;
alter table app.billing_requests validate constraint billing_requests_charge_shape;
alter table public.ai_usage_log validate constraint ai_usage_log_paid_from_check;
