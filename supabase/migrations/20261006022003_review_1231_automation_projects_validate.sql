-- =============================================================================
-- RVW-267, second part: validate the three constraints _review_1231_automation_projects.sql added NOT VALID (RVW-136)
-- =============================================================================
-- Every existing mark was filled there only where its record exists, so the checks hold. Safe to run twice.

alter table app.automation_projects validate constraint automation_projects_contact_fk;
alter table app.automation_projects validate constraint automation_projects_deal_fk;
alter table app.automation_projects validate constraint automation_projects_record_shape;
