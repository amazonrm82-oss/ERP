-- =============================================================================
-- AUT-11: keep the newest 20 versions of each automation (owner's answer (580) א)
-- =============================================================================
-- TO BE PASTED BY HAND in the SQL Editor (the connector stops on a statement that removes rows; see CLAUDE.md,
-- "Migrations"). It only gives app.automation_versions_prune (a no-op since 021418) its body: after each new version of a
-- rule, the versions older than its newest 20 are removed. A waiting run (AUT-10) keeps its own copy of the steps, so it
-- never needs a removed version; a run keeps the number of the version it ran. Until this file runs, every version is
-- kept, which only costs space. Safe to run twice.
-- =============================================================================

create or replace function app.automation_versions_prune(p_org uuid, p_automation uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from app.automation_versions v
   where v.organization_id = p_org and v.automation_id = p_automation
     and v.version_no <= (select x.version_no from app.automation_versions x
                           where x.organization_id = p_org and x.automation_id = p_automation
                           order by x.version_no desc offset 20 limit 1);
end;
$$;
revoke all on function app.automation_versions_prune(uuid, uuid) from public, anon, authenticated, service_role;
