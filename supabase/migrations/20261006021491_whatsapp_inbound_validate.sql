-- WA-02, WA-03 (021490): the two check constraints 021490 re-added NOT VALID are validated here, in a file of their own,
-- so the scan runs without the add's ACCESS EXCLUSIVE lock held to its commit (RVW-136). Safe to run twice: validating a
-- valid constraint is a no-op.
alter table public.integrations validate constraint integrations_provider_check;
alter table public.forms validate constraint forms_kind_check;
