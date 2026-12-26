-- EXP-01: validates the two checks on public.files that 20261006021681_expenses adds not valid (RVW-136: a validate in
-- the same file would scan under the add's ACCESS EXCLUSIVE lock). Safe to run twice.
alter table public.files validate constraint files_one_subject;
alter table public.files validate constraint files_expense_shape;
