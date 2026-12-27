-- Validates the constraint 20261006021791_campaign_whatsapp_utility.sql added not valid (a separate file, so the scan never
-- runs under the ACCESS EXCLUSIVE lock the add took; RVW-136)
alter table app.whatsapp_sends validate constraint whatsapp_sends_automatic_shape;
