-- Validates the constraints 021951 added NOT VALID (TKT-05, owner (1031) א): the template mark, the template type and their
-- tie, each in its own transaction after 021951 committed (RVW-136).
alter table public.message_templates validate constraint message_templates_notice_kind_check;
alter table public.message_templates validate constraint message_templates_message_type_check;
alter table public.message_templates validate constraint message_templates_ticket_survey_mark;
