-- Validates the constraints 20261006021646_whatsapp_automatic_answers.sql added not valid (a separate file, so the scan never
-- runs under the ACCESS EXCLUSIVE lock of the add; RVW-136). Safe to run twice.
alter table public.automation_runs validate constraint automation_runs_service_only_known;
alter table public.whatsapp_cloud_templates validate constraint whatsapp_cloud_templates_button_shape;
alter table app.whatsapp_sends validate constraint whatsapp_sends_variable_fields_shape;
