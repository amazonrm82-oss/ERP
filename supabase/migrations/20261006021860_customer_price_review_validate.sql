-- =============================================================================
-- Review of (914): validates the constraints 20261006021859_customer_price_review.sql added not valid
-- =============================================================================
-- Safe to run twice (validating a valid constraint is a no-op).

alter table public.customer_prices validate constraint customer_prices_written_by_role_known;
alter table public.recurring_billing_lines validate constraint recurring_billing_lines_customer_price_fk;
alter table public.recurring_billing_lines validate constraint recurring_billing_lines_customer_price_source;
