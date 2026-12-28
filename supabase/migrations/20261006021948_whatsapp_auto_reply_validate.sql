-- WA-07 (rest): validates the two constraints 021961 added not valid (a separate file, so the scan never runs under the
-- add's lock; RVW-136)
alter table public.org_message_settings validate constraint org_message_settings_auto_reply_shape;
alter table app.whatsapp_sends validate constraint whatsapp_sends_automatic_shape;
