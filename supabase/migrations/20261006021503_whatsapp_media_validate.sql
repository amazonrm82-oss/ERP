-- WA-05: validates what _whatsapp_media.sql added not valid (the media and location shapes of a WhatsApp text row and its
-- file's foreign key), in a migration of its own so the scans never run under the adds' locks (RVW-136). Safe to run twice.
alter table public.whatsapp_messages validate constraint whatsapp_messages_media_shape;
alter table public.whatsapp_messages validate constraint whatsapp_messages_location_shape;
alter table public.whatsapp_messages validate constraint whatsapp_messages_media_file_fk;
