-- Validates the constraints 021776 added NOT VALID (owner (960) ב): the template mark, the template type and their tie, and the
-- booking page's hours.
alter table public.message_templates validate constraint message_templates_notice_kind_check;
alter table public.message_templates validate constraint message_templates_message_type_check;
alter table public.message_templates validate constraint message_templates_booking_deposit_mark;
alter table public.booking_pages validate constraint booking_pages_deposit_cancel_hours_range;
