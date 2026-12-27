-- PRJ-01 (933) ב / PRJ-02 (936) ב: validates what 20261006021741_project_template_stages and 20261006021742_project_files
-- add not valid (RVW-136: a validate in the same file would scan under the add's ACCESS EXCLUSIVE lock). Every stage's
-- template is null or a template of its business; every file has one subject and a project's file is no note, version or
-- field file. Safe to run twice.
alter table public.project_stages validate constraint project_stages_template_fkey;
alter table public.files validate constraint files_project_fk;
alter table public.files validate constraint files_one_subject;
alter table public.files validate constraint files_project_shape;
