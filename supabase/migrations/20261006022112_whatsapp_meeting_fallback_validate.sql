-- Wave 4 completion, item 10 (a): validates the check the previous migration added NOT VALID (RVW-136: a separate file, so
-- the scan does not run under the add's lock). Safe to run twice.
alter table app.meeting_customer_messages validate constraint meeting_customer_messages_whatsapp_fallback;
