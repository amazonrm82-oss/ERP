-- =============================================================================
-- BRN-02: validate the widened condition of distribution rules (added NOT VALID in branch_routing_booking)
-- =============================================================================
-- Every stored rule already held the narrower check (a source, a product, a language or a field), so it holds the wider
-- one. Safe to run twice.
alter table public.lead_routing_rules validate constraint lead_routing_rules_condition;

-- BRN-01: the branch FKs on the big tables were added NOT VALID in branches (independent review, no long lock in one file)
alter table public.leads validate constraint leads_branch_fkey;
alter table public.deals validate constraint deals_branch_fkey;
alter table public.meetings validate constraint meetings_branch_fkey;
alter table public.accounting_documents validate constraint accounting_documents_branch_fkey;
