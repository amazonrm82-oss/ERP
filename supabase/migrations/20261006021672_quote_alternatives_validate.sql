-- =============================================================================
-- QUO-21: validate the three checks 021671 added `not valid` (RVW-136: a separate file, so the scan runs without the add's
-- ACCESS EXCLUSIVE lock). Every existing row passes: the columns are new and empty.
-- =============================================================================
alter table public.quotes validate constraint quotes_alternative_names_shape;
alter table public.quote_lines validate constraint quote_lines_alternative_shape;
alter table public.quote_decisions validate constraint quote_decisions_alternative_shape;
