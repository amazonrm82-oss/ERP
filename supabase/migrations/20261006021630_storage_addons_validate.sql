-- =============================================================================
-- 021630 BIL-13: validates the check 021629 added NOT VALID
-- =============================================================================
-- billing_requests_storage_addon_shape on app.billing_requests (every row written before 021629 has neither column). In its
-- own file so the add never waits on a full scan under its lock. Safe to run twice.

alter table app.billing_requests validate constraint billing_requests_storage_addon_shape;
