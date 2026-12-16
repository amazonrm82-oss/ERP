-- ADS-02 .. ADS-04: validates the provider check that 021517 added NOT VALID (RVW-136: the add and the validate in separate
-- files, so the scan never runs under the add's lock). Safe to run twice.
alter table public.integrations validate constraint integrations_provider_check;
