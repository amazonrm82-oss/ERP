-- =============================================================================
-- ANS-659 (owner (659) ג, 9 December 2026; RVW-171): the public API in a business in sensitive information mode
-- =============================================================================
-- (1) Every record the API hands back is logged. app.api_call (021458's body plus the marked lines) hands every record a
--     successful answer (status below 300) returns to app.api_view_log: the rows of a list, the record of a get, the record a
--     create, update or upsert re-read and returned (an upsert's match by phone or email included), and the record an
--     idempotent replay re-read; never a delete's answer (id and the bin mark only). app.api_view_log writes PRV-05's view log
--     (public.record_views) as the key's member: kind `api`, one row per member, record and UTC hour, ids and counts only,
--     under the same per-person hourly cap as the app's views (app.record_view_hour_cap(); past it the hour's single
--     over_cap row counts the rest). Only the four record types the log knows (lead, contact, company, deal); tasks, notes
--     and products are not records of the log (as in the app). public.personal_data_access_log reads record_views whole,
--     so the rows show there with action `api`. The ids were read inside the call under the member's own RLS, so the
--     helper does not judge readability again. A failure to log is raised again with hint api:view_log_failed inside the
--     call's block and answers 500 (log_code view_log_failed); the block rolls back, so a write is undone with it and
--     nothing is read without its log line. Outside the mode the helper returns at once.
-- (2) Turning the mode on revokes every live API key of the business (revoked_reason `sensitive_mode`, revoked_by the
--     person who turned it on) and tells each key's member, other than that person, one `system` notice (no key name or
--     prefix; entity_type api_key, entity_id the business). public.sensitive_mode_set is 021412's body plus the marked
--     lines; it also answers `api_keys_revoked` (a count). It takes the key-making lock (`api_keys:<org>`, as
--     api_key_create) first, before the business row (api_key_create holds that lock while its insert takes FOR KEY SHARE
--     on the business row, so the other order deadlocks), so a key made at the same moment is either revoked or judged
--     against the mode.
-- (3) While the mode is on, public.api_key_create needs the caller's own session at aal2 (hint api_key:sensitive_aal2),
--     judged for an active member before the role check, so the person learns why. The mode already sets require_mfa, so
--     app.membership_role refuses a session without the second step anyway; this is the explicit rule, judged again after
--     the key-making lock is taken (a mode turned on meanwhile is seen). 021445's body plus the marked lines.
-- The two widened checks are added NOT VALID here and validated in _api_sensitive_mode_validate.sql (RVW-136).
-- Every statement is safe to run twice; nothing is dropped but the two constraints being replaced, nothing is deleted.

alter table public.record_views drop constraint if exists record_views_kind,
  add constraint record_views_kind check (kind in ('card', 'file', 'over_cap', 'api')) not valid;

alter table public.api_keys drop constraint if exists api_keys_revoke_shape,
  add constraint api_keys_revoke_shape check (
    (revoked_at is null and revoked_by is null and revoked_reason is null)
    or (revoked_at is not null and revoked_reason in ('manual', 'member_inactive', 'member_viewer', 'sensitive_mode'))) not valid;

-- ----------------------------------------------------------------------------
-- (1) The API's view log
-- ----------------------------------------------------------------------------
-- The ids a list or get answered, as the key's member p_user (called only by app.api_call; no grants). Answers how many
-- records were counted (0 outside the mode).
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
  if p_org is null or p_user is null or p_object is null or p_object not in ('lead', 'contact', 'company', 'deal') then
    return 0;
  end if;
  if not app.org_sensitive_mode(p_org) then
    return 0;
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

-- ANS-659: one call (021458's body plus the marked lines)
create or replace function app.api_call(
  p_token_sha256 text, p_object text, p_action text, p_id uuid, p_body jsonb, p_idem text
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_write      boolean := p_action in ('create', 'update', 'delete', 'upsert');
  v_take       jsonb;
  v_org        uuid;
  v_user       uuid;
  v_key        uuid;
  v_table      text := app.api_table(p_object);
  v_body       jsonb := p_body;
  v_match      text;
  v_keys       text[] := app.api_match_fields(p_object);
  v_bad        text;
  v_hash       text;
  v_idem       record;
  v_replay     boolean := false;
  v_kept       jsonb;
  v_kept_at    smallint;
  v_out        jsonb;
  v_inner      jsonb;
  v_claims     text;
  v_sub        text;
  v_lock       text;
  v_state      text;
  v_hint       text;
  v_constraint text;
  v_id         uuid;
  v_fn         regprocedure;
  v_stamp      text;
begin
  if p_action is null or p_action not in ('list', 'get', 'create', 'update', 'delete', 'upsert') then
    return app.api_error(400, 'invalid_request', 'Unknown action.');
  end if;
  v_take := app.api_key_check(p_token_sha256, p_object, v_write);
  if not (v_take ->> 'ok')::boolean then
    return v_take -> 'answer';
  end if;
  v_org := (v_take ->> 'org')::uuid;
  v_user := (v_take ->> 'user')::uuid;
  v_key := (v_take ->> 'key')::uuid;

  -- what the object offers: no upsert without match keys; a note is deleted only in the app
  if p_action = 'upsert' and coalesce(cardinality(v_keys), 0) = 0 then
    return app.api_error(405, 'method_not_allowed', 'This object has no upsert.');
  end if;
  if p_action = 'delete' and p_object = 'note' then
    return app.api_error(405, 'method_not_allowed', 'Notes are not deleted through the API.');
  end if;

  -- the request's own shape
  if p_action in ('get', 'update', 'delete') and p_id is null then
    return app.api_error(404, 'not_found', 'Not found.');
  end if;
  if p_action in ('create', 'update', 'upsert') then
    if v_body is null or jsonb_typeof(v_body) <> 'object' then
      return app.api_error(400, 'invalid_body', 'The body must be a JSON object.');
    end if;
    if p_action = 'upsert' then
      v_match := coalesce(v_body ->> 'match_on',
                          (select k from unnest(v_keys) with ordinality u(k, n) where v_body ? k order by n limit 1));
      v_body := v_body - 'match_on';
      if v_match is null or not v_match = any(v_keys) or nullif(btrim(v_body ->> v_match), '') is null then
        return app.api_error(422, 'match_missing', 'An upsert needs one of these to match on: ' || array_to_string(v_keys, ', ') || '.');
      end if;
    end if;
    select k into v_bad from jsonb_object_keys(v_body) k where not k = any(app.api_write_fields(p_object)) order by k limit 1;
    if v_bad is not null then
      return app.api_error(422, 'unknown_field', 'A field is unknown or cannot be written: ' || left(v_bad, 64));
    end if;
    if p_action = 'update' then
      select k into v_bad from jsonb_object_keys(v_body) k where k = any(app.api_create_only_fields(p_object)) order by k limit 1;
      if v_bad is not null then
        return app.api_error(422, 'unknown_field', 'A field is set only when the record is made: ' || left(v_bad, 64));
      end if;
    end if;
    if v_body ? 'custom_fields' and jsonb_typeof(v_body -> 'custom_fields') not in ('object') then
      return app.api_error(422, 'invalid_value', 'custom_fields must be an object.');
    end if;
    if v_body ? 'tag_ids' and jsonb_typeof(v_body -> 'tag_ids') not in ('array', 'null') then
      return app.api_error(422, 'invalid_value', 'tag_ids must be an array.');
    end if;
    if p_object = 'note' then
      if p_action = 'create'
         and (select count(*) from unnest(array['lead_id', 'contact_id', 'company_id', 'deal_id']) k
               where jsonb_typeof(v_body -> k) is distinct from 'null' and v_body ? k) <> 1 then
        return app.api_error(422, 'invalid_value', 'A note belongs to exactly one of lead_id, contact_id, company_id, deal_id.');
      end if;
      if (p_action = 'create' or v_body ? 'body')
         and (jsonb_typeof(v_body -> 'body') is distinct from 'string' or nullif(btrim(v_body ->> 'body'), '') is null) then
        return app.api_error(422, 'invalid_value', 'A note needs a body.');
      end if;
      -- REC-02: a mention notifies a colleague; an outside system never does that in the member's name
      if v_body ? 'body' and cardinality(app.mention_ids(v_body ->> 'body')) > 0 then
        return app.api_error(422, 'mention_not_allowed', 'A note from the API may not mention people.');
      end if;
    end if;
  end if;
  -- the lead's choice (DECISIONS, 7 December 2026): with the leads module off no lead is created (as a leads import,
  -- LEAD-08); reads, changes and the bin keep working
  if p_object = 'lead' and p_action in ('create', 'upsert') and not app.org_leads_enabled(v_org) then
    return app.api_error(403, 'module_off', 'The business has switched leads off.');
  end if;
  -- the lead's choice (DECISIONS, 7 December 2026, question 4 of the second slice): with the companies module off no
  -- company is created (as leads above); reads, changes and the bin keep working
  if p_object = 'company' and p_action in ('create', 'upsert')
     and exists (select 1 from public.org_modules m where m.organization_id = v_org and not m.companies_enabled) then
    return app.api_error(403, 'module_off', 'The business has switched companies off.');
  end if;

  -- Idempotency-Key (writes): one answer per key and request for 24 hours. M4: only the outcome is kept (the record's id
  -- and the result, or the error body, which holds no personal data); a replay reads the record again as the member.
  if v_write and p_idem is not null then
    if p_idem !~ '^[!-~]{1,255}$' then
      return app.api_error(400, 'invalid_idempotency_key', 'Idempotency-Key is 1 to 255 printable ASCII characters.');
    end if;
    v_hash := encode(sha256(convert_to(jsonb_build_array(p_action, p_object, p_id, p_body)::text, 'UTF8')), 'hex');
    insert into app.api_idempotency (api_key_id, idem_key, organization_id, request_sha256)
    values (v_key, p_idem, v_org, v_hash)
    on conflict (api_key_id, idem_key) do nothing;
    select * into v_idem from app.api_idempotency i where i.api_key_id = v_key and i.idem_key = p_idem for update;
    if v_idem.created_at > now() - interval '24 hours' and v_idem.status is not null then
      if v_idem.request_sha256 <> v_hash then
        return app.api_error(409, 'idempotency_mismatch', 'This Idempotency-Key was used with a different request.');
      end if;
      v_replay := true;
      v_kept := v_idem.response;
      v_kept_at := v_idem.status;
    elsif v_idem.created_at <= now() - interval '24 hours' or v_idem.request_sha256 <> v_hash then
      -- an expired row (or one never answered) is taken over in place
      update app.api_idempotency i set request_sha256 = v_hash, status = null, response = null, created_at = now()
       where i.api_key_id = v_key and i.idem_key = p_idem;
    end if;
  end if;

  -- the work, as the member; lock waits are bounded (L5: a statement timeout cannot be armed from inside a running call)
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_lock := current_setting('lock_timeout', true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', v_user, 'role', 'authenticated', 'aal', 'aal2', 'crm_api_key', v_key)::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('lock_timeout', '3000', true);
  -- D1: the inner function this call runs, checked (app.api_inner_stamp: its catalogue row passes app.api_inner_ok, and
  -- that row's xmin) before the call and again after it; a function changed in between raises, so the whole work rolls
  -- back and its answer is discarded
  v_fn := case when v_replay or p_action = 'get' then 'app.api_as_get(uuid, text, uuid, text[])'::regprocedure
               when p_action = 'list' then 'app.api_as_list(uuid, text, jsonb, text[], text[])'::regprocedure
               else 'app.api_as_write(uuid, text, text, uuid, jsonb, text[], text)'::regprocedure end;
  v_stamp := app.api_inner_stamp(v_fn);
  begin
    if app.membership_role(v_org) is null then
      v_out := app.api_error(403, 'forbidden', 'The key''s member has no access to the business now.');
    elsif v_replay and v_kept ? 'error' then
      v_out := jsonb_build_object('status', v_kept_at, 'body', v_kept);
    elsif v_replay then
      v_id := (v_kept ->> 'id')::uuid;
      if v_kept ->> 'result' = 'deleted' then
        v_inner := jsonb_build_object('id', v_id, 'in_recycle_bin', true);
      elsif v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := coalesce(app.api_as_get(v_org, v_table, v_id, app.api_read_fields(p_object)), jsonb_build_object('id', v_id));
      end if;
      if v_out is null then
        v_out := jsonb_build_object('status', v_kept_at,
                                    'body', jsonb_build_object('data', v_inner, 'result', v_kept ->> 'result'));
      end if;
    elsif p_action = 'list' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_list(v_org, v_table, p_body, app.api_read_fields(p_object), app.api_filter_fields(p_object));
        v_out := jsonb_build_object('status', 200, 'body', v_inner);
      end if;
    elsif p_action = 'get' then
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_get(v_org, v_table, p_id, app.api_read_fields(p_object));
        v_out := case when v_inner is null then app.api_error(404, 'not_found', 'Not found.')
                      else jsonb_build_object('status', 200, 'body', jsonb_build_object('data', v_inner)) end;
      end if;
    else
      if v_stamp is null then
        v_out := app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed');
      else
        v_inner := app.api_as_write(v_org, v_table, p_action, p_id, v_body, app.api_read_fields(p_object), v_match);
        v_out := jsonb_build_object('status', (v_inner ->> 'status')::integer,
                                    'body', jsonb_build_object('data', v_inner -> 'data', 'result', v_inner ->> 'result'));
      end if;
    end if;
    -- ANS-659 (owner (659) ג): in sensitive information mode every record a successful answer returns goes into the view
    -- log (kind api): a list's rows, a get's record, the record a create, update or upsert returned, a replay's re-read;
    -- never a delete's answer. A failure to log fails the call with 500 and rolls the block back, so nothing is read unlogged
    if (v_out ->> 'status')::integer < 300 and p_action <> 'delete'
       and coalesce(v_out -> 'body' ->> 'result', '') <> 'deleted' then
      begin
        perform app.api_view_log(v_org, v_user, p_object,
          case jsonb_typeof(v_out -> 'body' -> 'data')
            when 'array' then array(select (e ->> 'id')::uuid from jsonb_array_elements(v_out -> 'body' -> 'data') e)
            when 'object' then array[(v_out -> 'body' -> 'data' ->> 'id')::uuid]
            else '{}'::uuid[] end);
      exception
        -- a cancel, a lock wait, a deadlock or a serialization failure keeps its own state, so the caller gets the
        -- retryable 503 the outer handler answers for them
        when query_canceled or lock_not_available or deadlock_detected or serialization_failure then
          raise;
        when others then
          raise exception 'the view log could not be written' using errcode = 'P0001', hint = 'api:view_log_failed';
      end;
    end if;
    if v_stamp is not null and app.api_inner_stamp(v_fn) is distinct from v_stamp then
      raise exception 'an inner API function changed during the call' using errcode = 'P0001', hint = 'api:inner_changed';
    end if;
  exception
    when query_canceled then
      v_out := app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'));
    when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_constraint = constraint_name;
      v_hint := nullif(v_hint, '');
      v_out := case
        when v_hint = 'api:inner_changed' then
          app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'inner_changed')
        -- ANS-659: the view log of sensitive information mode could not be written; nothing is answered
        when v_hint = 'api:view_log_failed' then
          app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'view_log_failed')
        when v_hint = 'api:not_found' then app.api_error(404, 'not_found', 'Not found.')
        when v_hint = 'api:forbidden' or v_state = '42501' then
          app.api_error(403, 'forbidden', 'The key''s member may not do this.', nullif(v_hint, 'api:forbidden'))
        -- APR: an approval the change needs (deals_sync_stage_won_approval and the like); asked for in the app, never here
        when v_hint like 'approval:%' then
          app.api_error(403, 'approval_required', 'The change needs an approval; ask for it in the app.', v_hint)
        when v_hint = 'api:ambiguous_match' then app.api_error(409, 'ambiguous_match', 'More than one record matches.')
        when v_hint in ('api:invalid_sort', 'api:invalid_limit', 'api:invalid_filter', 'api:invalid_cursor') then
          app.api_error(400, substr(v_hint, 5), 'The request is not valid.')
        when v_state in ('55P03', '40P01', '40001') then
          app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5'))
        -- L3: a clash of external_id says nothing about the other record
        when v_state = '23505' and v_constraint in ('leads_external_id_key', 'contacts_external_id_key', 'companies_external_id_key',
                                                     'deals_external_id_key', 'products_external_id_key') then
          app.api_error(409, 'conflict', 'A value must be unique.')
        when v_state = '23505' then app.api_error(409, 'conflict', 'A value must be unique.', v_hint)
        when v_hint like 'limit:%' then app.api_error(403, 'plan_limit', 'A limit of the business''s plan was reached.', v_hint)
        when v_hint like 'feature:%' then app.api_error(403, 'feature_off', 'The business''s plan does not include this.', v_hint)
        when v_state = 'P0001' or (v_state = '22023' and v_hint is not null) then
          app.api_error(422, 'rule_violation', 'A rule of the business refused the change.', v_hint)
        when v_state like '22%' or v_state like '23%' or v_state in ('42804') then
          app.api_error(422, 'invalid_value', 'A value is not valid.')
        else app.api_error(500, 'internal', 'Something went wrong.') || jsonb_build_object('log_code', 'sqlstate_' || coalesce(v_state, 'none'))
      end;
  end;
  -- RVW-179: claims that were not set come back as an empty object, never '' (readers cast them to jsonb)
  perform set_config('request.jwt.claims', coalesce(nullif(v_claims, ''), '{}'), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('lock_timeout', coalesce(v_lock, '0'), true);

  if v_write and p_idem is not null and not v_replay then
    -- only the outcome: the id and result, or an error body; an internal error is not kept (the key may be tried again)
    update app.api_idempotency i
       set status = case when (v_out ->> 'status')::integer < 500 then (v_out ->> 'status')::smallint end,
           response = case
             when (v_out ->> 'status')::integer >= 500 then null
             when v_out -> 'body' ? 'error' then v_out -> 'body'
             else jsonb_build_object('id', v_out -> 'body' -> 'data' ->> 'id', 'result', v_out -> 'body' ->> 'result') end
     where i.api_key_id = v_key and i.idem_key = p_idem;
  end if;
  v_out := v_out || jsonb_build_object('headers', coalesce(v_out -> 'headers', '{}'::jsonb)
                                     || case when v_replay then jsonb_build_object('Idempotent-Replayed', 'true') else '{}'::jsonb end);
  return v_out;
end;
$$;
revoke all on function app.api_call(text, text, text, uuid, jsonb, text) from public, anon, authenticated;


-- ----------------------------------------------------------------------------
-- (2) Turning the mode on revokes the business's live API keys (021412's body plus the marked lines)
-- ----------------------------------------------------------------------------
create or replace function public.sensitive_mode_set(p_org uuid, p_on boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org public.organizations;
  -- ANS-659: was the mode off before this call, and how many keys were revoked
  v_was boolean;
  v_revoked integer := 0;
begin
  if auth.uid() is null or p_org is null or p_on is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  -- ANS-659: the key-making lock of public.api_key_create FIRST, before the business row: api_key_create takes this lock
  -- and then its insert takes FOR KEY SHARE on the business row (foreign key), so the other order would deadlock (40P01).
  -- Under it a key made at this moment is either revoked below or refused there (it judges the mode again under the lock).
  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || p_org::text, 0));
  select * into v_org from public.organizations o where o.id = p_org for update;
  if v_org.id is null or v_org.deleted_at is not null or app.org_status_closed(v_org.status) then
    raise exception 'the business is closed' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if p_on then
    -- the rule of app.guard_require_mfa: an admin whose own session has not passed two-step verification would lock
    -- themselves out
    if app.session_aal() <> 'aal2' then
      raise exception 'turn on two-step verification for yourself first' using errcode = 'P0001', hint = 'mfa:self_first';
    end if;
    if not v_org.require_mfa then
      update public.organizations set require_mfa = true where id = p_org;
    end if;
  elsif not app.org_writable(p_org) then
    raise exception 'the business is read only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  -- ANS-659
  v_was := app.org_sensitive_mode(p_org);

  insert into public.org_privacy_settings (organization_id, sensitive_mode, sensitive_mode_at, sensitive_mode_by, updated_by)
  values (p_org, p_on, now(), auth.uid(), auth.uid())
  on conflict (organization_id) do update
     set sensitive_mode = excluded.sensitive_mode,
         sensitive_mode_at = case when public.org_privacy_settings.sensitive_mode is distinct from excluded.sensitive_mode
                                  then excluded.sensitive_mode_at else public.org_privacy_settings.sensitive_mode_at end,
         sensitive_mode_by = case when public.org_privacy_settings.sensitive_mode is distinct from excluded.sensitive_mode
                                  then excluded.sensitive_mode_by else public.org_privacy_settings.sensitive_mode_by end,
         updated_by = excluded.updated_by;

  -- ANS-659 (owner (659) ג): turning the mode on revokes every live key of the business (made before the mode, maybe
  -- without a second step) and tells each key's member once, other than the person who turned it on
  if p_on and not v_was then
    -- (the key-making lock is held since the start of the call)
    with revoked as (
      update public.api_keys k
         set revoked_at = now(), revoked_by = auth.uid(), revoked_reason = 'sensitive_mode'
       where k.organization_id = p_org and k.revoked_at is null
      returning k.user_id
    ), told as (
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select p_org, r.user_id, 'system', 'מפתחות ה-API שלך בוטלו',
             'העסק עבר למצב "מידע רגיש", ולכן כל מפתחות ה-API שנוצרו לפני כן בוטלו. אפשר ליצור מפתח חדש אחרי כניסה עם אימות דו-שלבי, בהגדרות > מפתחות API.',
             'api_key', p_org
        from (select distinct user_id from revoked) r
        join public.memberships m on m.organization_id = p_org and m.user_id = r.user_id and m.status = 'active'
       where r.user_id is distinct from auth.uid()
      returning 1
    )
    select count(*)::integer into v_revoked from revoked;
  end if;
  return jsonb_build_object('sensitive_mode', p_on, 'require_mfa', (select o.require_mfa from public.organizations o where o.id = p_org),
                            'api_keys_revoked', v_revoked);
end;
$$;
revoke all on function public.sensitive_mode_set(uuid, boolean) from public, anon;
grant execute on function public.sensitive_mode_set(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- (3) A key is made in a business in the mode only from a session at aal2 (021445's body plus the marked lines)
-- ----------------------------------------------------------------------------
create or replace function public.api_key_create(
  p_org uuid, p_user uuid, p_name text, p_read_only boolean, p_objects text[], p_expires_at timestamptz default null
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name    text := btrim(coalesce(p_name, ''));
  v_objects text[];
  v_member  public.memberships;
  v_token   text;
  v_prefix  text;
  v_id      uuid;
begin
  -- ANS-659 (owner (659) ג): in sensitive information mode a key is made only after the second step; told to an active
  -- member of the business only (anyone else gets the plain refusal below)
  if p_org is not null and auth.uid() is not null
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active')
     and app.org_sensitive_mode(p_org) and app.session_aal() is distinct from 'aal2' then
    raise exception 'a key is made only after two-step verification in sensitive information mode'
      using errcode = 'P0001', hint = 'api_key:sensitive_aal2';
  end if;
  if p_org is null or not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'api_access'), false) then
    raise exception 'API keys are not in the plan' using errcode = 'P0001', hint = 'feature:api_access';
  end if;
  -- owner question 639 is open: a key only for oneself (the safe side); p_user stays for a later answer
  if p_user is distinct from auth.uid() then
    raise exception 'a key is made only for oneself' using errcode = 'P0001', hint = 'api_key:self_only';
  end if;
  if char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]]' or v_name ~ app.document_invisible_class()
     or position(chr(65279) in v_name) > 0 then
    raise exception 'the name is 1 to 60 characters' using errcode = 'P0001', hint = 'api_key:name';
  end if;
  select array_agg(o order by array_position(app.api_key_objects(), o)) into v_objects
    from (select distinct o from unnest(coalesce(p_objects, '{}'::text[])) o) d;
  if not app.api_key_objects_ok(v_objects) then
    raise exception 'pick one or more known objects' using errcode = 'P0001', hint = 'api_key:objects';
  end if;
  if p_expires_at is not null and (p_expires_at <= now() or p_expires_at > now() + interval '2 years') then
    raise exception 'the expiry must be ahead and at most two years away' using errcode = 'P0001', hint = 'api_key:expires';
  end if;
  select * into v_member from public.memberships m where m.organization_id = p_org and m.user_id = p_user;
  if not found or v_member.status <> 'active' or v_member.role = 'viewer' then
    raise exception 'the key''s member must be active and not a viewer' using errcode = 'P0001', hint = 'api_key:member';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || p_org::text, 0));
  -- ANS-659: judged again under the lock public.sensitive_mode_set also takes (a mode turned on meanwhile is seen here)
  if app.org_sensitive_mode(p_org) and app.session_aal() is distinct from 'aal2' then
    raise exception 'a key is made only after two-step verification in sensitive information mode'
      using errcode = 'P0001', hint = 'api_key:sensitive_aal2';
  end if;
  if (select count(*) from public.api_keys k
       where k.organization_id = p_org and k.revoked_at is null
         and (k.expires_at is null or k.expires_at > now())) >= 20 then
    raise exception 'too many live keys' using errcode = 'P0001', hint = 'api_keys:max';
  end if;

  -- 32 random bytes, base64url (43 characters)
  v_token := 'mxz_live_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), E'+/=\n', '-_');
  v_prefix := left(v_token, 13);
  insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, expires_at, created_by)
  values (p_org, p_user, v_name, v_prefix, coalesce(p_read_only, true), v_objects, p_expires_at, auth.uid())
  returning id into v_id;
  insert into app.api_key_secrets (api_key_id, organization_id, key_sha256)
  values (v_id, p_org, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'));
  return jsonb_build_object('id', v_id, 'token', v_token, 'prefix', v_prefix);
end;
$$;
revoke all on function public.api_key_create(uuid, uuid, text, boolean, text[], timestamptz) from public, anon;
grant execute on function public.api_key_create(uuid, uuid, text, boolean, text[], timestamptz) to authenticated;

notify pgrst, 'reload schema';
