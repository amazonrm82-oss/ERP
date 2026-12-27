-- Validates the constraints 20261006021805_email_blocks_ab.sql added not valid (a separate file, so the scans never run
-- under the ACCESS EXCLUSIVE lock the adds took; RVW-136)
alter table public.campaigns validate constraint campaigns_ab_shape;
alter table public.campaign_recipients validate constraint campaign_recipients_variant;
