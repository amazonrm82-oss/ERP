-- PRJ-06: validates the expense's project foreign key and the projects' currency check added not valid in 021873 (a separate file, RVW-136). Safe to run
-- twice.
alter table public.expenses validate constraint expenses_project_fk;
alter table public.projects validate constraint projects_currency_ils;
