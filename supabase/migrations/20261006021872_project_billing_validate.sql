-- PRJ-05: validates the billed-hours foreign key added not valid in 021871 (a separate file, so the scan never runs under
-- the add's ACCESS EXCLUSIVE lock). Safe to run twice.
alter table public.time_entries validate constraint time_entries_billed_line_fkey;
