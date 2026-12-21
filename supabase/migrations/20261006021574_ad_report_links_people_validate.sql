-- RVW-217 (b): validates the two foreign keys _review_1221_schema_edges.sql added not valid (its own file, so the scan runs
-- under validate's lighter lock, never the add's). Safe to run twice.
alter table app.ad_report_links validate constraint ad_report_links_created_by_fkey;
alter table app.ad_report_links validate constraint ad_report_links_revoked_by_fkey;
