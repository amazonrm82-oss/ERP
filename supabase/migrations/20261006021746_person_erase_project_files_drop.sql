-- =============================================================================
-- PRV-03, owner (978) ב: removes the project files a person's removal ticked. TO BE PASTED BY HAND (it deletes rows; the
-- connector stops on a delete statement, CLAUDE.md "Migrations").
-- =============================================================================
-- Called only by public.privacy_erase_person (20261006021745_person_erase_project_files.sql) after its checks and locks:
-- the ticked files are files of projects of the person's contacts that the caller reads. Deletes those files rows of the
-- business that belong to a project (never a record's, document's or other file); files_after_delete queues each object for
-- the nightly orphan cleanup. No role may run it. Answers the number of rows removed. Safe to paste twice.

create or replace function app.person_erase_project_files_drop(p_org uuid, p_files uuid[]) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  delete from public.files fi
   where fi.organization_id = p_org and fi.id = any (coalesce(p_files, '{}')) and fi.project_id is not null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.person_erase_project_files_drop(uuid, uuid[]) from public, anon, authenticated, service_role;
