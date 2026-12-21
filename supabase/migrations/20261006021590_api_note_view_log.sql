-- =============================================================================
-- RVW-191 ז: in sensitive information mode a note read through the public API logs a view of its record
-- =============================================================================
-- ANS-659 (021459) logs every lead, contact, company and deal a successful API answer returns (public.record_views kind
-- `api`), but notes were not records of the log, so a note's text read through the API left no trace. app.api_call
-- already hands every successful non-delete answer's ids to app.api_view_log with p_object = the API object, so
-- app.api_call is unchanged; app.api_view_log (021459's body plus the marked lines) now takes p_object 'note' and logs a
-- view of every lead, contact, company and deal the returned notes name (each note read by id among the business's
-- activities of type note), as the key's member, kind `api`, under the same hourly cap. That covers a list, a get, the
-- note a create or an update returned and an idempotent replay's re-read; notes are never deleted through the API.
-- The note ids were read inside the call under the member's own RLS (a note is visible when ANY record it names is
-- readable, app.can_read_activity_subject), so the helper does not judge readability again; accepted: a note made in the
-- app that names two records logs both, though the member may read only one (the API answer shows both ids). A failure
-- is handled by app.api_call as before (500 view_log_failed, the block rolled back). Outside the mode nothing is read.
-- Safe to run twice; nothing is dropped or deleted.

create or replace function app.api_view_log(p_org uuid, p_user uuid, p_object text, p_ids uuid[]) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hour  timestamptz := date_trunc('hour', now(), 'UTC');
  v_ids   uuid[];
  v_new   uuid[];
  v_room  integer;
  v_over  integer;
begin
  if p_org is null or p_user is null or p_object is null or p_object not in ('lead', 'contact', 'company', 'deal', 'note') then
    return 0;
  end if;
  if not app.org_sensitive_mode(p_org) then
    return 0;
  end if;
  -- RVW-191 ז: a note read through the API is a view of the record it belongs to: every lead, contact, company and deal
  -- the returned notes name (activities of type note of this business, read by id), logged by the same rules below
  if p_object = 'note' then
    return app.api_view_log(p_org, p_user, 'lead',
             array(select distinct a.lead_id from public.activities a
                    where a.organization_id = p_org and a.id = any(coalesce(p_ids, '{}'::uuid[])) and a.type = 'note' and a.lead_id is not null))
         + app.api_view_log(p_org, p_user, 'contact',
             array(select distinct a.contact_id from public.activities a
                    where a.organization_id = p_org and a.id = any(coalesce(p_ids, '{}'::uuid[])) and a.type = 'note' and a.contact_id is not null))
         + app.api_view_log(p_org, p_user, 'company',
             array(select distinct a.company_id from public.activities a
                    where a.organization_id = p_org and a.id = any(coalesce(p_ids, '{}'::uuid[])) and a.type = 'note' and a.company_id is not null))
         + app.api_view_log(p_org, p_user, 'deal',
             array(select distinct a.deal_id from public.activities a
                    where a.organization_id = p_org and a.id = any(coalesce(p_ids, '{}'::uuid[])) and a.type = 'note' and a.deal_id is not null));
  end if;
  select coalesce(array_agg(distinct i), '{}'::uuid[]) into v_ids
    from unnest(coalesce(p_ids, '{}'::uuid[])) i where i is not null;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  -- records already counted this hour: one more view on their rows
  update public.record_views v
     set views = v.views + 1, last_at = now()
   where v.organization_id = p_org and v.user_id = p_user and v.hour = v_hour and v.kind = 'api'
     and v.entity_type = p_object and v.entity_id = any(v_ids);

  select coalesce(array_agg(i order by i), '{}'::uuid[]) into v_new
    from unnest(v_ids) i
   where not exists (select 1 from public.record_views v
                      where v.organization_id = p_org and v.user_id = p_user and v.hour = v_hour and v.kind = 'api'
                        and v.entity_type = p_object and v.entity_id = i);
  if cardinality(v_new) = 0 then
    return cardinality(v_ids);
  end if;

  -- the per-person hourly cap of app.record_view_write (021412): past it, the rest counts on the hour's over_cap row
  v_room := greatest(app.record_view_hour_cap()
                     - (select count(*)::integer from public.record_views v
                         where v.organization_id = p_org and v.user_id = p_user and v.hour = v_hour and v.kind <> 'over_cap'), 0);
  if v_room > 0 then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
    select p_org, p_user, p_object, i, 'api', v_hour, false
      from unnest(v_new[1:v_room]) i
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + 1, last_at = now();
  end if;
  v_over := cardinality(v_new) - least(v_room, cardinality(v_new));
  if v_over > 0 then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support, views)
    values (p_org, p_user, null, null, 'over_cap', v_hour, false, v_over)
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + excluded.views, last_at = now();
  end if;
  return cardinality(v_ids);
end;
$$;
revoke all on function app.api_view_log(uuid, uuid, text, uuid[]) from public, anon, authenticated, service_role;
