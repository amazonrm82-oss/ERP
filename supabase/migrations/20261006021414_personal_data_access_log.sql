-- =============================================================================
-- PRK-03: one screen of who viewed, exported and deleted personal information ("יומן גישה למידע אישי")
-- =============================================================================
-- Spec (SPEC-ADDITIONS 18.9, PRK-03, wave 4): one screen, from the export log (IMP-02, audit action export / person_export),
-- the view log (PRV-05, public.record_views) and the audit log (deletes and erasures). Privacy, so every plan, no plan key.
--
-- * public.personal_data_access_log(org, from, to, user, type, kind, offset, limit): SECURITY INVOKER on purpose, like the
--   reports: the caller's own RLS decides, and both sources are read by owners and admins only (audit_log_select,
--   record_views_select). Anyone else gets {allowed:false} (a plain check first, so nothing is read).
-- * One list, newest first, of:
--     view   - a row of public.record_views (a record's page or side panel, a file of it, or the hour's count past the cap),
--              and the audit entry of a platform support session being opened (action support_open);
--     export - audit actions export (lists, reports, the full export, IMP-02) and person_export (PRV-02), with the number
--              of rows the entry recorded;
--     delete - audit actions trash and delete of a lead, contact, company or deal, erase (a person's details erased from
--              the log), person_erase (PRV-03), retention and retention_purge (PRV-01).
--   Each item carries ids, times, the action, the record type and the count only; the screen reads names separately with
--   the user's session. Erased audit entries keep their ids (app.audit_erase_core empties contents, not ids), so a deleted
--   person shows as a record that no longer exists.
-- * Filters: a person (the viewer or the actor), a record type (lead|contact|company|deal), a kind (view|export|delete),
--   and a period of at most 366 days (hint access_log:range). Paged by offset, at most 100 a page, `more` when there is a
--   next page. The plan's audit window (PRV-04's audit_log_days) does not hide anything here: privacy is never locked.
-- * Index audit_log_access_idx: the audit entries this screen reads, by business and time (partial on the actions, so the
--   index stays small; the function repeats the same action list so the planner can use it).
-- Every statement is safe to run twice. No drops, no row removal.

create index if not exists audit_log_access_idx on public.audit_log (organization_id, created_at desc)
  where action in ('export', 'person_export', 'trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge', 'support_open');

create or replace function public.personal_data_access_log(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_user uuid default null,
  p_type text default null,
  p_kind text default null,
  p_offset integer default 0,
  p_limit integer default 50
) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_items jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '366 days' then
    raise exception 'the period must be up to 366 days' using errcode = 'P0001', hint = 'access_log:range';
  end if;
  if p_type is not null and p_type not in ('lead', 'contact', 'company', 'deal') then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  if p_kind is not null and p_kind not in ('view', 'export', 'delete') then
    raise exception 'unknown kind' using errcode = '22023';
  end if;

  with views as (
    select 'view'::text as kind, v.kind as action, v.first_at as at, v.last_at, v.user_id,
           v.entity_type, v.entity_id, v.views, v.support, null::bigint as rows
      from public.record_views v
     where v.organization_id = p_org
       and v.first_at >= p_from and v.first_at < p_to
       and (p_user is null or v.user_id = p_user)
       and (p_type is null or v.entity_type = p_type)
       and (p_kind is null or p_kind = 'view')
  ),
  audit as (
    select case when a.action in ('export', 'person_export') then 'export'
                when a.action = 'support_open' then 'view'
                else 'delete' end as kind,
           a.action, a.created_at as at, a.created_at as last_at, a.actor_id as user_id,
           case a.entity_type when 'leads' then 'lead' when 'contacts' then 'contact'
                              when 'companies' then 'company' when 'deals' then 'deal' else a.entity_type end as entity_type,
           a.entity_id, null::integer as views, a.action = 'support_open' as support,
           case when jsonb_typeof(a.changes -> 'rows') = 'number' then (a.changes ->> 'rows')::bigint
                when jsonb_typeof(a.changes -> 'count') = 'number' then (a.changes ->> 'count')::bigint end as rows
      from public.audit_log a
     where a.organization_id = p_org
       and a.created_at >= p_from and a.created_at < p_to
       -- the index's predicate, repeated so the planner proves it
       and a.action in ('export', 'person_export', 'trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge', 'support_open')
       and (a.action not in ('trash', 'delete') or a.entity_type in ('leads', 'contacts', 'companies', 'deals'))
       and (p_user is null or a.actor_id = p_user)
  ),
  audit_filtered as (
    select * from audit x
     where (p_kind is null or x.kind = p_kind)
       and (p_type is null or x.entity_type = p_type)
  ),
  everything as (
    select * from views
    union all
    select * from audit_filtered
  ),
  page as (
    select * from everything e
     order by e.at desc, e.kind, e.entity_id nulls last, e.user_id nulls last
     offset v_offset limit v_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', p.kind, 'action', p.action, 'at', p.at, 'last_at', p.last_at, 'user_id', p.user_id,
           'entity_type', p.entity_type, 'entity_id', p.entity_id, 'views', p.views, 'support', p.support, 'rows', p.rows)
           order by p.at desc, p.kind, p.entity_id nulls last, p.user_id nulls last), '[]'::jsonb)
    into v_items
    from page p;

  return jsonb_build_object(
    'allowed', true,
    'items', case when jsonb_array_length(v_items) > v_limit
                  then (select jsonb_agg(x.value order by x.ordinality) from jsonb_array_elements(v_items) with ordinality x
                         where x.ordinality <= v_limit)
                  else v_items end,
    'more', jsonb_array_length(v_items) > v_limit);
end;
$$;
revoke all on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) from public, anon;
grant execute on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) to authenticated;

notify pgrst, 'reload schema';
