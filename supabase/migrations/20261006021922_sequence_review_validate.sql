-- Validates the constraint 20261006021810_sequence_review.sql added not valid (a separate file, so the scan never runs under the
-- ACCESS EXCLUSIVE lock the add took; RVW-136)
alter table public.sequence_enrollments validate constraint sequence_enrollments_resend_steps_max;
