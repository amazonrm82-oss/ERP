-- Validates the two foreign keys 021548 added NOT VALID on app.email_reply_tokens (RVW-136: a separate file, so the scan never
-- runs under the add's lock). Safe to run twice.
alter table app.email_reply_tokens validate constraint email_reply_tokens_forward_user_fk;
alter table app.email_reply_tokens validate constraint email_reply_tokens_deal_fk;
