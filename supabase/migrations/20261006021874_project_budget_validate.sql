-- PRJ-06: validates the expense's project foreign key added not valid in 021873 (a separate file, RVW-136). Safe to run
-- twice.
alter table public.expenses validate constraint expenses_project_fk;
