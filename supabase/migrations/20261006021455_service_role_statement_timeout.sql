-- =============================================================================
-- ANS-645 (owner (645) ב, 7 December 2026): an 8-second statement timeout for the server role
-- =============================================================================
-- Owner: every server call to the database (the service_role key: the public API, the OPS-04 worker, the sweeps, the
-- public secret-link pages, billing and invoicing) stops after 8 seconds, set here and not by hand; the long background
-- work gets an explicit exception in its own function.
--
-- How the setting reaches a call. The app reaches the database as service_role only through PostgREST, which connects as
-- `authenticator` and switches role per request. A role's own settings (ALTER ROLE ... SET) are not applied by SET ROLE;
-- PostgREST applies the impersonated role's settings itself, as transaction-local settings before the call, and reads
-- them again on `notify pgrst, 'reload config'` (sent below). pg_cron jobs connect as the role that scheduled them (the
-- migration owner, postgres), and the import and export background jobs (IMP-04) call with the ordering person's token
-- (role authenticated): neither is touched by this setting.
--
-- The exception, tested on PostgreSQL 16 here: neither a function's own `SET statement_timeout` clause nor a
-- set_config()/SET LOCAL at the start of its body changes the timer of the statement already running (the call); only a
-- statement before the call, in the same transaction, does. PostgREST does exactly that for a function's
-- statement_timeout clause: it lifts it to the transaction before the call (its `db-hoisted-tx-settings`, default
-- statement_timeout among them, PostgREST 12 and later), and it wins over the role's value. So the exception is the
-- function's own `SET statement_timeout` clause, honoured on the PostgREST path; called in any other way (psql, a test)
-- the clause does not lengthen the call.
--
-- Exceptions (60 seconds; each works through a batch whose cost grows with the size of the business):
--   public.computed_refresh_run(uuid, uuid)        up to 200 records' formulas and rollups a call
--   public.computed_number_run(uuid, uuid)         up to 200 record updates a call (every trigger of each update)
--   public.invoice_documents_record(uuid, uuid, jsonb)  a page of up to 100 provider documents, each matched and recorded
--   public.digest_job_compose(uuid, uuid)          the daily summary's counts under the recipient's own read rules
-- Everything else the server role calls is a bounded single-row or capped read or write (the audit table in the report
-- of this change); the public API (API-02) is meant to stop at 8 seconds.
-- Every statement is safe to run twice; nothing is dropped or deleted.

alter role service_role set statement_timeout = '8s';

-- 021410's body; ANS-645 adds only the statement_timeout clause (marked)
create or replace function public.computed_refresh_run(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
-- ANS-645: the exception to service_role's 8 seconds (PostgREST lifts it to the transaction before the call)
set statement_timeout = '60s'
as $$
declare
  v_job app.jobs;
  v_state public.computed_field_states;
  v_org uuid;
  v_type text;
  v_table text;
  v_col text;
  v_today date;
  v_made integer := 0;
  v_rows integer;
  v_inserted integer;
  v_ids uuid[];
  v_formula_ids uuid[];
  v_rollup_ids uuid[];
  v_values jsonb;
  v_formula_keys text[];
  v_rollup_keys text[];
  v_batch constant integer := 200;
  v_make constant integer := 500;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'computed.refresh' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('computed.refresh', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_org := v_job.organization_id;
  v_type := v_job.payload ->> 'object_type';
  if not app.org_exists(v_org) then
    return jsonb_build_object('refused', 'gone');
  end if;
  select * into v_state from public.computed_field_states s where s.organization_id = v_org and s.object_type = v_type for update;
  if v_state.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_state.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'replaced');
  end if;
  v_today := app.computed_today(v_org);
  -- no formula or roll-up field left: nothing is current (the generation moved on), nothing to work out
  if not (v_state.has_formulas or v_state.has_rollups) then
    update public.computed_field_states s
       set rows_generation = s.generation, refreshed_generation = s.generation, refreshed_on = v_today, updated_at = now()
     where s.id = v_state.id;
    return jsonb_build_object('status', 'done');
  end if;
  if not app.computed_take_work(v_org, 0) then
    update app.jobs j set next_run_at = date_trunc('minute', now()) + interval '1 minute' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  v_table := app.computed_record_table(v_type);
  v_col := app.computed_record_column(v_type);

  -- (1) the rows of records that have none (records older than the first formula or roll-up field). Review 5: a keyset
  -- walk by id (the cursor kept in the state row), so each batch is one index range of (organization_id, id)
  if v_state.rows_generation < v_state.generation then
    execute format('select array_agg(q.id order by q.id) from (select r.id from public.%I r
                     where r.organization_id = $1 and ($2::uuid is null or r.id > $2) order by r.id limit $3) q', v_table)
      into v_ids using v_org, v_state.rows_cursor, v_make;
    v_made := coalesce(cardinality(v_ids), 0);
    -- delta review A: the cap counts only the rows really made, never the ids walked past
    v_rows := 0;
    if v_made > 0 then
      execute format('insert into public.stored_formula_values (organization_id, object_type, %1$I, stale_since)
                      select $1, $2, x, now() from unnest($3::uuid[]) x on conflict do nothing', v_col)
        using v_org, v_type, v_ids;
      get diagnostics v_rows = row_count;
      execute format('insert into public.stored_rollup_values (organization_id, object_type, %1$I, stale_since)
                      select $1, $2, x, now() from unnest($3::uuid[]) x on conflict do nothing', v_col)
        using v_org, v_type, v_ids;
      get diagnostics v_inserted = row_count;
      v_rows := greatest(v_rows, v_inserted);
    end if;
    if v_made < v_make and v_state.rows_pass = 1 then
      -- delta review B: one more walk from the start
      update public.computed_field_states s set rows_pass = 2, rows_cursor = null, updated_at = now() where s.id = v_state.id;
    elsif v_made < v_make then
      update public.computed_field_states s
         set rows_generation = v_state.generation, rows_cursor = null, rows_pass = 1, updated_at = now() where s.id = v_state.id;
    else
      update public.computed_field_states s set rows_cursor = v_ids[cardinality(v_ids)], updated_at = now() where s.id = v_state.id;
    end if;
    -- third delta review: a tenth of the ids walked counts too, so one business's walk cannot take every minute's pass
    perform app.computed_take_work(v_org, greatest(v_rows, v_made / 10));
    update app.jobs j set next_run_at = now() where j.id = v_job.id;
    return jsonb_build_object('status', 'more');
  end if;

  -- (2) up to 200 records whose stored values are not current; rows another transaction holds wait for the next batch
  select array_agg(s.record_id) into v_formula_ids from (
    select s.record_id from public.stored_formula_values s
     where s.organization_id = v_org and s.object_type = v_type
       and (s.stale_since is not null or s.generation <> v_state.generation
            or (v_state.uses_today and s.computed_on is distinct from v_today))
     order by s.record_id
     limit v_batch
     for update skip locked) s;
  select array_agg(s.record_id) into v_rollup_ids from (
    select s.record_id from public.stored_rollup_values s
     where s.organization_id = v_org and s.object_type = v_type
       and (s.stale_since is not null or s.generation <> v_state.generation
            or s.record_id = any (coalesce(v_formula_ids, '{}')))
     order by s.record_id
     limit v_batch
     for update skip locked) s;
  select array_agg(distinct x) into v_ids
    from (select x from (select unnest(coalesce(v_formula_ids, '{}')) as x
                         union select unnest(coalesce(v_rollup_ids, '{}'))) u order by x limit v_batch) q;

  if v_ids is null then
    -- done only when nothing is left, held rows included
    if exists (select 1 from public.stored_formula_values s
                where s.organization_id = v_org and s.object_type = v_type
                  and (s.stale_since is not null or s.generation <> v_state.generation
                       or (v_state.uses_today and s.computed_on is distinct from v_today)))
       or exists (select 1 from public.stored_rollup_values s
                   where s.organization_id = v_org and s.object_type = v_type
                     and (s.stale_since is not null or s.generation <> v_state.generation)) then
      update app.jobs j set next_run_at = now() + interval '30 seconds' where j.id = v_job.id;
      return jsonb_build_object('status', 'wait');
    end if;
    update public.computed_field_states s
       set refreshed_generation = v_state.generation, refreshed_on = v_today, updated_at = now()
     where s.id = v_state.id;
    return jsonb_build_object('status', 'done');
  end if;

  -- the very values the cards read; run as the definer's owner, so a roll-up counts every linked row of the business
  v_values := public.computed_field_values(v_org, v_type, v_ids);
  select coalesce(array_agg(d.key) filter (where d.field_type = 'formula'), '{}'),
         coalesce(array_agg(d.key) filter (where d.field_type = 'rollup'), '{}')
    into v_formula_keys, v_rollup_keys
    from public.field_definitions d
   where d.organization_id = v_org and d.object_type = v_type and d.is_active and d.field_type in ('formula', 'rollup');

  update public.stored_formula_values s
     set fields = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(v_values -> s.record_id::text, '{}'::jsonb)) e
                             where e.key = any (v_formula_keys)), '{}'::jsonb),
         generation = v_state.generation, computed_on = v_today, stale_since = null, refreshed_at = now()
   where s.organization_id = v_org and s.object_type = v_type and s.record_id = any (coalesce(v_formula_ids, '{}'))
     and s.record_id = any (v_ids);
  update public.stored_rollup_values s
     set fields = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(v_values -> s.record_id::text, '{}'::jsonb)) e
                             where e.key = any (v_rollup_keys)), '{}'::jsonb),
         generation = v_state.generation, stale_since = null, refreshed_at = now()
   where s.organization_id = v_org and s.object_type = v_type and s.record_id = any (coalesce(v_rollup_ids, '{}'))
     and s.record_id = any (v_ids);
  perform app.computed_take_work(v_org, cardinality(v_ids));
  update app.jobs j set next_run_at = now() where j.id = v_job.id;
  return jsonb_build_object('status', 'more');
end;
$$;
revoke all on function public.computed_refresh_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.computed_refresh_run(uuid, uuid) to service_role;

-- 021410's body; ANS-645 adds only the statement_timeout clause (marked)
create or replace function public.computed_number_run(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
-- ANS-645: the exception to service_role's 8 seconds (PostgREST lifts it to the transaction before the call)
set statement_timeout = '60s'
as $$
declare
  v_job app.jobs;
  v_run app.computed_numberings;
  v_field public.field_definitions;
  v_table text;
  v_batch constant integer := 200;
  v_rec record;
  v_number bigint;
  v_rows integer;
  v_seen integer := 0;
  v_given integer := 0;
  v_skipped integer := 0;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'computed.number' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('computed.number', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_run from app.computed_numberings n
   where n.id = (v_job.payload ->> 'numbering_id')::uuid and n.organization_id = v_job.organization_id for update;
  if v_run.id is null then
    return jsonb_build_object('refused', 'gone');
  end if;
  if v_run.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'replaced');
  end if;
  if v_run.status = 'done' then
    return jsonb_build_object('status', 'done');
  end if;
  select * into v_field from public.field_definitions d
   where d.organization_id = v_run.organization_id and d.id = v_run.field_id and d.field_type = 'autonumber';
  if v_field.id is null or not app.org_exists(v_run.organization_id) then
    return jsonb_build_object('refused', 'gone');
  end if;
  -- a business that cannot write (deleted, suspended, cancelled, read-only), or a field switched off (review 10), waits;
  -- nothing is numbered meanwhile
  if not app.org_writable(v_run.organization_id) or not v_field.is_active then
    update app.jobs j set next_run_at = now() + interval '1 hour' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  if not app.computed_take_work(v_run.organization_id, 0) then
    update app.jobs j set next_run_at = date_trunc('minute', now()) + interval '1 minute' where j.id = v_job.id;
    return jsonb_build_object('status', 'wait');
  end if;
  update app.computed_numberings n set status = 'running', started_at = coalesce(n.started_at, now()) where n.id = v_run.id;

  v_table := app.computed_record_table(v_run.object_type);
  -- the server's own write (as the server: no session); the outbox marks it as an automation's, so no automation runs on it
  perform set_config('app.automation_running', 'on', true);
  for v_rec in execute format(
    'select r.id, r.created_at from public.%I r
      where r.organization_id = $1 and r.created_at <= $2 and not (coalesce(r.custom_fields, ''{}''::jsonb) ? $3)
        and ($4::timestamptz is null or (r.created_at, r.id) > ($4, $5))
        -- review 2: never a sample record (USR-04 removes only untouched ones)
        and not exists (select 1 from app.sample_records x where x.organization_id = $1 and x.%I = r.id)
      order by r.created_at, r.id
      limit $6
      for update skip locked', v_table, app.computed_record_column(v_run.object_type))
    using v_run.organization_id, v_run.cutoff_at, v_field.key, v_run.cursor_created_at, v_run.cursor_id, v_batch
  loop
    v_seen := v_seen + 1;
    v_run.cursor_created_at := v_rec.created_at;
    v_run.cursor_id := v_rec.id;
    -- review 4: one record's failure skips that record only (its own savepoint); it is counted in the second walk
    begin
      -- the reserved numbers first, then (a record the count at creation did not see) the counter
      if v_run.next_number <= v_run.reserved_last then
        v_number := v_run.next_number;
        v_run.next_number := v_run.next_number + 1;
      else
        v_number := null;
        update app.custom_field_numbers c set last_number = c.last_number + 1
         where c.organization_id = v_run.organization_id and c.field_id = v_run.field_id and c.last_number < 999999999999
        returning c.last_number into v_number;
      end if;
      if v_number is not null then
        perform set_config('app.computed_number', v_run.field_id::text || ':' || v_rec.id::text, true);
        execute format('update public.%I r set custom_fields = coalesce(r.custom_fields, ''{}''::jsonb) || jsonb_build_object($3::text, $4::bigint)
                         where r.organization_id = $1 and r.id = $2 and not (coalesce(r.custom_fields, ''{}''::jsonb) ? $3)', v_table)
          using v_run.organization_id, v_rec.id, v_field.key, v_number;
        get diagnostics v_rows = row_count;
        v_given := v_given + v_rows;
      end if;
    exception when others then
      if v_run.phase = 2 then
        v_skipped := v_skipped + 1;
      end if;
      raise warning 'computed numbering skipped a record (%): %', v_run.organization_id, sqlstate;
    end;
  end loop;
  perform set_config('app.computed_number', '', true);
  perform set_config('app.automation_running', '', true);
  perform app.computed_take_work(v_run.organization_id, v_seen);

  update app.computed_numberings n
     set next_number = v_run.next_number, done = n.done + v_given, skipped = n.skipped + v_skipped,
         cursor_created_at = v_run.cursor_created_at, cursor_id = v_run.cursor_id
   where n.id = v_run.id;
  if v_seen < v_batch then
    if v_run.phase = 1 then
      -- one more walk from the start: a record a person's write held, or one committed after the cursor passed it
      update app.computed_numberings n set phase = 2, cursor_created_at = null, cursor_id = null where n.id = v_run.id;
    else
      update app.computed_numberings n set status = 'done', finished_at = now() where n.id = v_run.id;
      return jsonb_build_object('status', 'done');
    end if;
  end if;
  -- the next batch after other businesses' turns
  update app.jobs j set next_run_at = now() where j.id = v_job.id;
  return jsonb_build_object('status', 'more');
end;
$$;
revoke all on function public.computed_number_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.computed_number_run(uuid, uuid) to service_role;

-- 021355's body; ANS-645 adds only the statement_timeout clause (marked)
create or replace function public.invoice_documents_record(p_job uuid, p_lease uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
-- ANS-645: the exception to service_role's 8 seconds (PostgREST lifts it to the transaction before the call)
set statement_timeout = '60s'
as $$
declare
  v_job app.jobs;
  v_pull app.invoice_document_pulls;
  v_code text;
  v_doc jsonb;
  v_outcome text;
  v_cursor text;
  v_recorded integer := 0;
  v_assign integer := 0;
  v_skipped integer := 0;
  v_invalid integer := 0;
  v_count integer := 0;
  v_full boolean := false;
  v_invalid_docs jsonb := '[]'::jsonb;
  v_taken text[] := '{}';
  v_id text;
  v_claims text;
  v_sub text;
  v_auto text;
  v_next uuid;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind not in ('documents.pull', 'documents.import') or v_job.status <> 'running'
     or v_job.lease_id is distinct from p_lease or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('status', 'stale');
  end if;
  if not app.job_payload_ok(v_job.kind, v_job.payload) then
    return jsonb_build_object('status', 'stale');
  end if;
  select * into v_pull from app.invoice_document_pulls p
   where p.organization_id = v_job.organization_id and p.id = (v_job.payload ->> 'pull_id')::uuid
   for update;
  if v_pull.id is null or v_pull.status <> 'open' or v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('status', 'stale');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result -> 'ok') <> 'boolean' then
    raise exception 'a result is {ok, ...}' using errcode = '22023';
  end if;

  if not (p_result ->> 'ok')::boolean then
    v_code := coalesce(substring(p_result ->> 'code' from '^[a-z][a-z0-9_:]{0,63}$'), 'other');
    if coalesce((p_result ->> 'final')::boolean, false) is false and v_job.attempts < app.job_max_attempts() then
      update app.invoice_document_pulls p set progress_at = now() where p.id = v_pull.id;
      return jsonb_build_object('status', 'pending');
    end if;
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;

  if jsonb_typeof(p_result -> 'documents') <> 'array' or jsonb_array_length(p_result -> 'documents') > 100 then
    raise exception 'a page holds at most 100 documents' using errcode = '22023';
  end if;
  if p_result ? 'next_cursor' and jsonb_typeof(p_result -> 'next_cursor') not in ('string', 'null') then
    raise exception 'a cursor is text' using errcode = '22023';
  end if;
  v_cursor := nullif(p_result ->> 'next_cursor', '');
  if v_cursor is not null and char_length(v_cursor) > 500 then
    raise exception 'a cursor is at most 500 characters' using errcode = '22023';
  end if;
  -- the business may have closed since the claim: nothing is recorded
  v_code := app.invoice_document_pull_refusal(v_pull);
  if v_code is not null then
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('status', 'failed', 'code', v_code);
  end if;

  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_auto := current_setting('app.automation_running', true);
  begin
    -- DOC-02's triggers see the server: no person's claims during the inserts
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    -- DOC-12: a history import runs no "document recorded" automation (12 months of old documents)
    if v_pull.kind = 'import' then
      perform set_config('app.automation_running', 'on', true);
    end if;
    for v_doc in select x from jsonb_array_elements(p_result -> 'documents') x loop
      v_outcome := app.invoice_document_take(v_pull.organization_id, v_pull.provider, v_pull.id, v_doc,
                                             case when v_pull.kind = 'import' then v_pull.requested_by end,
                                             case when v_pull.kind = 'import' then v_pull.to_date end);
      -- review item 3: the list is full: stop here; the cursor stays on this page, which is read again after the pause
      -- (what it took already answers `known`)
      if v_outcome = 'inbox_full' then
        v_full := true;
        exit;
      end if;
      v_count := v_count + 1;
      v_id := app.invoice_document_shape(v_doc) ->> 'provider_document_id';
      if v_outcome = 'recorded' then
        v_recorded := v_recorded + 1;
        v_taken := v_taken || v_id;
      elsif v_outcome = 'to_assign' then
        v_assign := v_assign + 1;
        v_taken := v_taken || v_id;
      elsif v_outcome = 'known' and v_id = any (coalesce(v_pull.paused_taken, '{}')) then
        -- this pull took it before its pause: counted then, not again
        null;
      elsif v_outcome = 'invalid' then
        v_invalid := v_invalid + 1;
        v_invalid_docs := v_invalid_docs || jsonb_build_array(v_doc);
      else
        -- known, issued_here, number_taken: skipped on purpose, never a second copy
        v_skipped := v_skipped + 1;
      end if;
    end loop;
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  exception when others then
    perform set_config('app.automation_running', coalesce(v_auto, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    raise;
  end;

  if v_full then
    -- the page is read again after the pause: only what it really took counts now (recorded, to assign); fetched, skipped
    -- and invalid count once, when the page is read in full (its recorded documents then answer `known` and count as skipped)
    update app.invoice_document_pulls p
       set recorded = p.recorded + v_recorded, to_assign = p.to_assign + v_assign, progress_at = now(),
           paused_taken = coalesce(p.paused_taken, '{}') || v_taken
     where p.id = v_pull.id;
    perform app.invoice_document_pull_pause(v_pull.id);
    return jsonb_build_object('status', 'paused', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                              'invalid', v_invalid);
  end if;
  for v_doc in select x from jsonb_array_elements(v_invalid_docs) x loop
    perform app.invoice_document_invalid_log(v_pull.organization_id, v_pull.id, v_doc);
  end loop;
  update app.invoice_document_pulls p
     set pages = p.pages + 1, run_pages = p.run_pages + 1, fetched = p.fetched + v_count, recorded = p.recorded + v_recorded,
         to_assign = p.to_assign + v_assign, skipped = p.skipped + v_skipped, invalid = p.invalid + v_invalid, cursor = v_cursor,
         progress_at = now(), paused_taken = null
   where p.id = v_pull.id
   returning * into v_pull;

  if v_cursor is not null then
    if v_pull.run_pages < app.invoice_document_pull_pages(v_pull.kind) then
      -- the next page: a new job of the same kind, ids only
      v_next := app.enqueue_job(v_pull.organization_id, v_job.kind, jsonb_build_object('pull_id', v_pull.id));
      update app.invoice_document_pulls p set job_id = v_next where p.id = v_pull.id;
      return jsonb_build_object('status', 'more', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                                'invalid', v_invalid);
    end if;
    -- the run's page limit: the pull keeps its range and cursor and waits for the next pg_cron run (no gap)
    update app.invoice_document_pulls p set job_id = null where p.id = v_pull.id;
    return jsonb_build_object('status', 'waiting', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                              'invalid', v_invalid);
  end if;
  update app.invoice_document_pulls p set status = 'done', finished_at = now(), job_id = null where p.id = v_pull.id;
  perform app.invoice_document_inbox_remind(v_pull.organization_id);
  return jsonb_build_object('status', 'done', 'recorded', v_recorded, 'to_assign', v_assign, 'skipped', v_skipped,
                            'invalid', v_invalid);
end;
$$;
revoke all on function public.invoice_documents_record(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.invoice_documents_record(uuid, uuid, jsonb) to service_role;

-- 021281's body; ANS-645 adds only the statement_timeout clause (marked)
create or replace function public.digest_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
-- ANS-645: the exception to service_role's 8 seconds (PostgREST lifts it to the transaction before the call)
set statement_timeout = '60s'
as $$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_user uuid;
  v_role public.membership_role;
  v_enabled boolean;
  v_zone text;
  v_kind text;
  v_email text;
  v_counts jsonb;
  v_token text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'digest.send' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if (v_job.payload ->> 'organization_id') is distinct from v_job.organization_id::text then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_user := (v_job.payload ->> 'user_id')::uuid;
  select * into v_org from public.organizations o where o.id = v_job.organization_id;
  if v_org.id is null or v_org.deleted_at is not null or app.org_status_closed(v_org.status) or app.org_deletion_pending(v_org.id) then
    return jsonb_build_object('refused', 'business_closed');
  end if;
  if not app.org_has_feature(v_org.id, 'daily_digest') then
    return jsonb_build_object('refused', 'feature_off');
  end if;
  select m.role into v_role from public.memberships m
   where m.organization_id = v_org.id and m.user_id = v_user and m.status = 'active';
  if v_role is null then
    return jsonb_build_object('refused', 'not_member');
  end if;
  select d.enabled into v_enabled from public.digest_settings d where d.organization_id = v_org.id and d.user_id = v_user;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('refused', 'switched_off');
  end if;
  v_zone := app.intake_zone(v_org.timezone);
  if (v_job.payload ->> 'day') is distinct from to_char((now() at time zone v_zone)::date, 'YYYY-MM-DD') then
    return jsonb_build_object('refused', 'expired');
  end if;
  select u.email into v_email from auth.users u where u.id = v_user;
  if not app.email_address_ok(v_email) then
    return jsonb_build_object('refused', 'no_address');
  end if;
  v_kind := app.digest_kind_for(v_role::text);
  v_token := app.digest_stop_token_issue(v_org.id, v_user, v_job.id);
  if v_token is null then
    return jsonb_build_object('refused', 'token_gone');
  end if;
  v_counts := app.digest_counts(v_org.id, v_user, v_kind, now());
  return jsonb_build_object(
    'to', v_email,
    'business_name', v_org.name,
    'day', v_job.payload ->> 'day',
    'kind', v_kind,
    'counts', case when coalesce((v_counts ->> 'reads_anything')::boolean, false) then v_counts end,
    'stop_token', v_token);
end;
$$;
revoke all on function public.digest_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.digest_job_compose(uuid, uuid) to service_role;

-- PostgREST reads role settings when it loads its configuration
notify pgrst, 'reload config';
-- review L1: and its schema cache (the four functions were redefined)
notify pgrst, 'reload schema';
