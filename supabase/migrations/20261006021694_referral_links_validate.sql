-- =============================================================================
-- RET-04: validates the two referral-link foreign keys added not valid in 021693 (a separate file, so the scan never runs
-- under the add's lock)
-- =============================================================================
alter table public.leads validate constraint leads_referral_link_fk;
alter table public.contacts validate constraint contacts_referral_link_fk;
