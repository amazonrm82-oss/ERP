-- CMP-06 (022260): validates the two forms checks that _landing_pages.sql added NOT VALID, in their own file (RVW-136: the
-- add's ACCESS EXCLUSIVE lock is held to that file's commit, so a validate in the same file would scan under it).
-- Safe to run twice.
alter table public.forms validate constraint forms_kind_check;
alter table public.forms validate constraint forms_landing_shape;
