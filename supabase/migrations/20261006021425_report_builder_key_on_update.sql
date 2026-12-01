-- =============================================================================
-- RVW-150, weekly review of 1 December 2026: editing a saved report or a dashboard needs the plan key
-- =============================================================================
-- 021411 asked the keys `custom_reports` / `dashboards` on INSERT only (custom_reports_quota, dashboards_quota,
-- dashboard_widgets_check), so an admin of a business that lost the key could still change a report's spec and roles,
-- or a dashboard and its widgets. The wave-4 rule (FLD-11, BRN-01, SGN-01, answer 541 א): adding, editing and
-- switching on need the key; switching off and deleting never do. These tables have no on/off column, so:
--   * custom_reports: a change of `spec` or `shared_roles` needs `custom_reports` (a rename stays allowed);
--   * dashboards: a change of `name` or `shared_roles` needs `dashboards`;
--   * dashboard_widgets: a change of `position` or `width` needs `dashboards`;
--   * deleting any of them is untouched (no delete trigger).
-- Every writer, like the insert triggers; the outsider guard comes first (a person who may not write these rows is
-- answered by RLS, so the plan state is not told). An update that changes none of those columns passes (no-op
-- updates, touch_row). Definer: app.org_has_feature reads the subscription. Safe to run twice.

create or replace function app.custom_reports_key_on_update() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if (new.spec is distinct from old.spec or new.shared_roles is distinct from old.shared_roles)
     and not app.org_has_feature(new.organization_id, 'custom_reports') then
    raise exception 'custom reports are not in this plan' using errcode = 'P0001', hint = 'feature:custom_reports';
  end if;
  return new;
end;
$$;
revoke all on function app.custom_reports_key_on_update() from public, anon, authenticated;

create or replace function app.dashboards_key_on_update() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if (new.name is distinct from old.name or new.shared_roles is distinct from old.shared_roles)
     and not app.org_has_feature(new.organization_id, 'dashboards') then
    raise exception 'dashboards are not in this plan' using errcode = 'P0001', hint = 'feature:dashboards';
  end if;
  return new;
end;
$$;
revoke all on function app.dashboards_key_on_update() from public, anon, authenticated;

create or replace function app.dashboard_widgets_key_on_update() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  if (new.position is distinct from old.position or new.width is distinct from old.width)
     and not app.org_has_feature(new.organization_id, 'dashboards') then
    raise exception 'dashboards are not in this plan' using errcode = 'P0001', hint = 'feature:dashboards';
  end if;
  return new;
end;
$$;
revoke all on function app.dashboard_widgets_key_on_update() from public, anon, authenticated;

-- named to fire before custom_reports_spec_check (the key is refused before the spec is compiled)
create or replace trigger custom_reports_key before update on public.custom_reports
  for each row execute function app.custom_reports_key_on_update();
create or replace trigger dashboards_key before update on public.dashboards
  for each row execute function app.dashboards_key_on_update();
create or replace trigger dashboard_widgets_key before update on public.dashboard_widgets
  for each row execute function app.dashboard_widgets_key_on_update();
