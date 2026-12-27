-- Validates the constraints 021781 added NOT VALID (RET-03 follow-up, owner (977) א): the template mark, the template type and
-- their tie.
alter table public.message_templates validate constraint message_templates_notice_kind_check;
alter table public.message_templates validate constraint message_templates_message_type_check;
alter table public.message_templates validate constraint message_templates_nps_survey_mark;
