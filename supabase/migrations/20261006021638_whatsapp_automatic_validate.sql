-- (821) א: validates the two constraints _whatsapp_automatic.sql added not valid (RVW-136: in a later file, so the scan is not
-- held under the add's lock). Safe to run twice.
alter table public.whatsapp_cloud_templates validate constraint whatsapp_cloud_templates_automatic_kind;
alter table app.whatsapp_sends validate constraint whatsapp_sends_automatic_shape;
