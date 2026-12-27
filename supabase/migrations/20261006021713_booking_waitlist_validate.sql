-- CAL-16: validates the deposit range, the currency check and the deposit link's FK added not valid in 021712 (RVW-136: a
-- separate, later file, so the scan does not run under the ACCESS EXCLUSIVE lock of the add). Safe to run twice.
alter table public.booking_pages validate constraint booking_pages_deposit_range;
alter table public.booking_pages validate constraint booking_pages_currency_ils;
alter table public.meetings validate constraint meetings_deposit_link_fk;
