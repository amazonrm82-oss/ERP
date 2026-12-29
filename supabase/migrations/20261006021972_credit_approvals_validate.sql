-- =============================================================================
-- APR-01 credits: validate the approval_requests constraints added NOT VALID in 021971 (RVW-136: a validate in the same
-- file as the add would scan under the add's ACCESS EXCLUSIVE lock). Safe to run twice.
-- =============================================================================
alter table public.approval_requests validate constraint approval_requests_subject_kinds;
alter table public.approval_requests validate constraint approval_requests_one_subject;
alter table public.approval_requests validate constraint approval_requests_credit_shape;
