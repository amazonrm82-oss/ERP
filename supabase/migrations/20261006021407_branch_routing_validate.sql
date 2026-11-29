-- =============================================================================
-- BRN-02: validate the widened condition of distribution rules (added NOT VALID in branch_routing_booking)
-- =============================================================================
-- Every stored rule already held the narrower check (a source, a product, a language or a field), so it holds the wider
-- one. Safe to run twice.
alter table public.lead_routing_rules validate constraint lead_routing_rules_condition;
