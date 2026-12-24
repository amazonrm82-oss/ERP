-- =============================================================================
-- 021633 BIL-13: validates the checks 021632 added NOT VALID
-- =============================================================================
-- billing_requests_storage_addon_shape, billing_requests_purpose_check and billing_requests_charge_shape on
-- app.billing_requests (every row written before 021632 already holds them). In its own file so the add never waits on a full
-- scan under its lock. Safe to run twice.

alter table app.billing_requests validate constraint billing_requests_storage_addon_shape;
alter table app.billing_requests validate constraint billing_requests_purpose_check;
alter table app.billing_requests validate constraint billing_requests_charge_shape;
