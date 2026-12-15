-- =============================================================================
-- PKG-03 on WhatsApp (owner (773) ג): validate the two checks _punch_card_whatsapp.sql added not valid (RVW-136: a validate
-- in its own file, so its scan never runs under the add's lock). Safe to run twice.
-- =============================================================================
alter table public.whatsapp_cloud_templates validate constraint whatsapp_cloud_templates_punch_card_kind;
alter table app.whatsapp_sends validate constraint whatsapp_sends_automatic_shape;
