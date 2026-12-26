-- DSC-03: validate the documents' coupon foreign keys added not valid in 20261006021657_coupons.sql (a separate file, so the
-- scan does not run under the add's lock). Safe to run twice.
alter table public.quotes validate constraint quotes_coupon_fk;
alter table public.orders validate constraint orders_coupon_fk;
