-- =============================================================================
-- RVW-219 ב: validate the kind check _email_forward_view_log.sql widened NOT VALID (RVW-136: the validate lives in its own
-- file, so its scan does not run under the ACCESS EXCLUSIVE lock the add took). Safe to run twice.
-- =============================================================================
alter table public.record_views validate constraint record_views_kind;
