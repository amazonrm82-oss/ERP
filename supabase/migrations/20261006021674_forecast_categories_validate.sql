-- =============================================================================
-- GOL-05: validates deals_forecast_category_check, added not valid by migration forecast_categories
-- =============================================================================
-- A separate file so the scan does not run under the add's ACCESS EXCLUSIVE lock (RVW-136). Safe to run twice.
alter table public.deals validate constraint deals_forecast_category_check;
