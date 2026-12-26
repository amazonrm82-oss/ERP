-- PRJ-01: validates the tasks' project reference added `not valid` in 021701 (a separate file, so the scan never runs under
-- the ACCESS EXCLUSIVE lock of the add; RVW-136). Every task's project_id is null or names a project of its business.
-- Safe to run twice.
alter table public.tasks validate constraint tasks_project_fkey;
