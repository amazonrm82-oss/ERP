-- =============================================================================
-- 021493 WA-06: validates the three checks 021492 added NOT VALID on app.billing_requests
-- =============================================================================
-- billing_requests_whatsapp_pack_known, billing_requests_purpose_check and billing_requests_charge_shape (every row written
-- before 021492 already holds them). In its own file so the add never waits on a full scan under its lock. Safe to run twice.

alter table app.billing_requests validate constraint billing_requests_whatsapp_pack_known;
alter table app.billing_requests validate constraint billing_requests_purpose_check;
alter table app.billing_requests validate constraint billing_requests_charge_shape;
