-- CAP-13 (021609): validates the checks that _ad_platform_leads.sql added NOT VALID, in their own file (RVW-136: the add's
-- ACCESS EXCLUSIVE lock is held to that file's commit, so a validate in the same file would scan under it). Safe to run twice.
alter table public.leads validate constraint leads_ad_lead_ids_shape;
alter table public.integrations validate constraint integrations_provider_check;
alter table public.forms validate constraint forms_kind_check;
alter table public.forms validate constraint forms_ad_lead_shape;
