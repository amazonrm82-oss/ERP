-- PKG-05: validates the constraints 021716 added NOT VALID (a separate file, so the scan never runs under the add's lock)
alter table public.meetings validate constraint meetings_capacity_range;
alter table public.meetings validate constraint meetings_class_shape;
alter table public.punch_card_uses validate constraint punch_card_uses_enrollment_fk;
alter table public.meeting_policy_events validate constraint meeting_policy_events_enrollment_fk;
