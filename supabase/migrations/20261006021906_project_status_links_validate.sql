-- PRJ-07: validates the customer note's check added not valid in 021905 (a separate file, RVW-136). Safe to run twice.
alter table public.projects validate constraint projects_customer_status_note_shape;
