-- =============================================================================
-- PL-04 (owner (914) א): validates the constraints 20261006021857_customer_price_source.sql added not valid
-- =============================================================================
-- Safe to run twice (validating a valid constraint is a no-op).

alter table public.deal_lines validate constraint deal_lines_price_source_known;
alter table public.quote_lines validate constraint quote_lines_price_source_known;
alter table public.order_lines validate constraint order_lines_price_source_known;
alter table public.recurring_billing_lines validate constraint recurring_billing_lines_price_source_known;
alter table public.deal_lines validate constraint deal_lines_customer_price_fk;
alter table public.deal_lines validate constraint deal_lines_customer_price_source;
alter table public.quote_lines validate constraint quote_lines_customer_price_fk;
alter table public.quote_lines validate constraint quote_lines_customer_price_source;
alter table public.order_lines validate constraint order_lines_customer_price_fk;
alter table public.order_lines validate constraint order_lines_customer_price_source;
