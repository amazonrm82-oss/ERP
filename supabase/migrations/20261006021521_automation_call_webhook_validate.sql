-- AUT-09: validates what 021520 added NOT VALID on public.webhook_deliveries (its own transaction, so the scan does not run
-- under 021520's ACCESS EXCLUSIVE lock, RVW-136). Safe to run twice.
alter table public.webhook_deliveries validate constraint webhook_deliveries_event_known;
alter table public.webhook_deliveries validate constraint webhook_deliveries_record_shape;
alter table public.webhook_deliveries validate constraint webhook_deliveries_source_shape;
alter table public.webhook_deliveries validate constraint webhook_deliveries_automation_shape;
alter table public.webhook_deliveries validate constraint webhook_deliveries_automation_fk;
alter table public.webhook_deliveries validate constraint webhook_deliveries_run_fk;
