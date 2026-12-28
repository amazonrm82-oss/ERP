-- =============================================================================
-- EML-07 (997) ב: validates 021961's foreign key of the shared inbox's own lead source
-- =============================================================================
-- Its own file (RVW-136): 021961 added it not valid, so this scan runs outside 021961's transaction. Safe to run twice.
alter table app.shared_inboxes validate constraint shared_inboxes_source_fk;
