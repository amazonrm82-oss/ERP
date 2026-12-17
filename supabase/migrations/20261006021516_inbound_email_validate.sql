-- CAP-14 (021515): validate the forms kind check added NOT VALID there, in its own file (RVW-136: the ACCESS EXCLUSIVE lock
-- of the add is held to that file's commit, so a validate in the same file would scan under it). Safe to run twice.
alter table public.forms validate constraint forms_kind_check;
