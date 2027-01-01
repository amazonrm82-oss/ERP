-- DEAL-12: validates the two deal checks 022250 added not valid (RVW-136: a separate file, so the scan does not run under
-- the add's lock). Every existing deal has no foreign amount.
alter table public.deals validate constraint deals_foreign_currency_known;
alter table public.deals validate constraint deals_foreign_amount_shape;
