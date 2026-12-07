-- =============================================================================
-- ANS-643 (owner (643) ב, 7 December 2026): shares copied by a lead's conversion go quietly, and are logged
-- =============================================================================
-- RVW-163 (021447) copies a converted lead's live shares onto the new contact and deal (app.convert_share_copy), and the
-- copy told the member like any new share (record_shared). Owner (643) ב: the copy is quiet, like followers, and logged.
--   * app.convert_share_copy (021447's body plus the marked lines) sets the transaction-local setting
--     app.share_convert_copy = the new record's id around each copy's insert, and clears it after (also after a refusal).
--   * app.record_shares_notify (021442's body plus the marked lines) sends nothing for such a copy: only when called from
--     inside another trigger (pg_trigger_depth() > 1, as the trusted settings of 021422) and only for the record the
--     setting names. A person's share (depth 1) always notifies, whatever the setting says.
--   * The audit: app.audit_row already writes one 'insert' entry per copy (trigger record_shares_audit, actor = the
--     converter, entity record_shares). The copy adds {"conversion": {"lead_id": <lead>}} to that entry's changes, so the
--     log says the share came from the conversion. Ids only.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

-- 021447's body plus the marked lines (ANS-643)
create or replace function app.convert_share_copy(p_org uuid, p_lead uuid, p_object text, p_record uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_pipeline uuid;
  v_found boolean := false;
  v_share record;
  v_today date := app.org_zone_today(p_org);
  -- ANS-643: the copy's id, to name the conversion in its audit entry
  v_copy uuid;
begin
  if p_record is null then
    return;
  end if;
  if p_object = 'contact' then
    select c.owner_id, c.team_id, c.created_by, true into v_owner, v_team, v_creator, v_found
      from public.contacts c where c.organization_id = p_org and c.id = p_record and c.deleted_at is null
       -- review F4: only a record this conversion made (a merge carrying an older conversion copies nothing)
       and c.created_at = now();
  else
    select d.owner_id, d.team_id, d.created_by, d.pipeline_id, true into v_owner, v_team, v_creator, v_pipeline, v_found
      from public.deals d where d.organization_id = p_org and d.id = p_record and d.deleted_at is null
       and d.created_at = now();
  end if;
  if not coalesce(v_found, false) then
    return;
  end if;
  for v_share in
    select s.user_id, s.level, s.ends_on, s.created_by, m.role as member_role
      from public.record_shares s
      join public.memberships m on m.organization_id = s.organization_id and m.user_id = s.user_id
     where s.organization_id = p_org and s.lead_id = p_lead
       and (s.ends_on is null or s.ends_on >= v_today)
       and m.status = 'active' and m.role not in ('owner', 'admin')
       and s.user_id is distinct from v_owner
       and s.user_id is distinct from auth.uid()
       and app.user_role_scope_covers(p_org, s.user_id, p_object, 'view', v_owner, v_team, v_creator)
       and (p_object <> 'deal' or not app.user_pipeline_hidden(p_org, s.user_id, v_pipeline))
     order by s.created_at, s.id
  loop
    -- review F3: the guard's caps (2,000 a business, 50 a record) under its own lock, also for a conversion by a plain
    -- member or without a session, where the guard returns early; a share over a cap is not copied
    perform pg_advisory_xact_lock(hashtextextended('record_shares:' || p_org::text, 0));
    continue when (select count(*) from public.record_shares s where s.organization_id = p_org) >= 2000
               or (select count(*) from public.record_shares s
                    where s.organization_id = p_org and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id) = p_record) >= 50;
    begin
      -- ANS-643 (owner (643) ב): the copy is quiet; app.record_shares_notify honours this inside a trigger only
      perform set_config('app.share_convert_copy', p_record::text, true);
      v_copy := null;
      insert into public.record_shares (organization_id, contact_id, deal_id, user_id, level, ends_on, created_by)
      values (p_org,
              case when p_object = 'contact' then p_record end,
              case when p_object = 'deal' then p_record end,
              v_share.user_id,
              case when v_share.level = 'edit' and v_share.member_role = 'viewer' then 'view' else v_share.level end,
              v_share.ends_on, v_share.created_by)
      on conflict (organization_id, user_id, coalesce(lead_id, contact_id, company_id, deal_id)) do nothing
      -- ANS-643
      returning id into v_copy;
      -- ANS-643: back to the ordinary path for any later share in this transaction
      perform set_config('app.share_convert_copy', '', true);
      -- ANS-643: the copy's own audit entry (app.audit_row, actor = the converter) names the conversion
      if v_copy is not null then
        update public.audit_log a
           set changes = a.changes || jsonb_build_object('conversion', jsonb_build_object('lead_id', p_lead))
         where a.organization_id = p_org and a.entity_type = 'record_shares' and a.entity_id = v_copy and a.action = 'insert';
      end if;
    exception when sqlstate 'P0001' then
      -- a cap (record_shares:max | record_max) or another guard refusal: this share is not copied
      -- ANS-643
      perform set_config('app.share_convert_copy', '', true);
    end;
  end loop;
end;
$$;
revoke all on function app.convert_share_copy(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- 021442's body plus the marked lines (ANS-643)
create or replace function app.record_shares_notify() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text;
  v_id uuid;
  v_name text;
  v_sharer text;
begin
  -- ANS-643 (owner (643) ב): a share app.convert_share_copy copies onto a converted lead's new record is quiet (logged
  -- in the audit, no bell); the setting is trusted only inside a trigger, and only for that very record
  if pg_trigger_depth() > 1
     and coalesce(current_setting('app.share_convert_copy', true), '') = coalesce(new.contact_id, new.deal_id)::text then
    return null;
  end if;
  if new.lead_id is not null then
    v_type := 'lead'; v_id := new.lead_id;
    select coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), l.email, l.phone, 'ליד') into v_name
      from public.leads l where l.organization_id = new.organization_id and l.id = new.lead_id;
  elsif new.contact_id is not null then
    v_type := 'contact'; v_id := new.contact_id;
    select coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, 'איש קשר') into v_name
      from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id;
  elsif new.company_id is not null then
    v_type := 'company'; v_id := new.company_id;
    select co.name into v_name from public.companies co where co.organization_id = new.organization_id and co.id = new.company_id;
  else
    v_type := 'deal'; v_id := new.deal_id;
    select d.name into v_name from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id;
  end if;
  select coalesce(nullif(btrim(p.full_name), ''), p.email) into v_sharer from public.profiles p where p.id = new.created_by;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  values (new.organization_id, new.user_id, 'record_shared', 'רשומה שותפה איתך',
          left(coalesce(v_name, ''), 200) || case when v_sharer is not null then ' · שיתף/ה: ' || left(v_sharer, 120) else '' end,
          v_type, v_id);
  return null;
end;
$$;
revoke all on function app.record_shares_notify() from public, anon, authenticated;

