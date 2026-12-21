-- =============================================================================
-- EML-04 / owners (806) א, (807) ב: validates the two foreign keys 021552 added NOT VALID (RVW-136: a separate file, so the
-- scan does not run under the add's lock). Safe to run twice.
-- =============================================================================
alter table app.email_reply_forwards validate constraint email_reply_forwards_lead_fk;
alter table app.email_reply_forwards validate constraint email_reply_forwards_contact_fk;
