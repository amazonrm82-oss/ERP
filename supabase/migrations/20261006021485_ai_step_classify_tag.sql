-- =============================================================================
-- AUT-14 follow-up, owner's answer (721) ג (12 December 2026): a classification is also written as a tag on the record
-- =============================================================================
-- When an AI step CLASSIFIES the record and the chosen option is written to its select / status field, the same option is
-- also added to the record's tags, so the existing automation condition "has tag" can act on it (e.g. classified urgent ->
-- notify the manager) and the tag shows in the lists and on the board. Custom field conditions in automations are AUT-15.
--
-- public.ai_step_record is 021483's body plus the lines marked "(721) ג":
--   - the tag is the business's tag whose name, trimmed, equals the option under lower() (the rule of the tags' unique index
--     tags_name_idx on (organization_id, lower(name))); the oldest one if spaces around stored names make two match; else
--     the server makes it (created_by null; insert ... on conflict do nothing, then read again, so a parallel maker is
--     taken). Tags have no plan quota or cap; the only check is the name's length (1..40 after trim).
--   - its id joins tag_ids in the SAME update that writes the field (never twice), inside the existing block, so the change
--     is the rule's (outbox origin automation, AUT-10's chain, the audit label slot, changes.ai_step) and a failed write takes
--     a tag it made back with it; 40P01 / 40001 / 55P03 still re-raise.
--   - a tag that cannot be found or made (a check violation = an option longer than 40 characters: tag_too_long; any other
--     error: tag_failed) never stops the field or the note: the step ends done with that code on the run's log
--     (app.ai_step_mark's ai_code) and the answer carries it.
--   - summaries never tag; earlier classification tags are left on the record (not removed when a later run picks another
--     option).
-- Signature, grants and every other line unchanged. No statement starts with drop; no row is removed. Safe to run twice.

create or replace function public.ai_step_record(
  p_job uuid, p_lease uuid, p_outcome text, p_text text default null, p_model text default null,
  p_input_tokens integer default null, p_output_tokens integer default null,
  p_input_trimmed boolean default false, p_output_cut boolean default false, p_code text default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.ai_step_jobs;
  v_usage public.ai_usage_log;
  v_org uuid;
  v_judge jsonb;
  v_step jsonb;
  v_text text;
  v_def public.field_definitions;
  v_value text;
  v_table text;
  v_chain jsonb;
  v_slot integer;
  v_labelled boolean := false;
  v_prev_rule uuid;
  v_written integer := 0;
  v_locked integer;
  v_tag uuid;                -- AUT-14 (721) ג
  v_tag_code text;           -- AUT-14 (721) ג
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'ai.step' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('ai.step', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if p_outcome is null or p_outcome not in ('ok', 'refused', 'provider_error', 'timeout', 'not_sent') then
    raise exception 'unknown outcome' using errcode = '22023', hint = 'ai:outcome';
  end if;
  -- delta N5: the one code the worker may name, with not_sent only: the record and the rule's text did not fit the model's input
  if p_code is not null and (p_code <> 'input_too_large' or p_outcome is distinct from 'not_sent') then
    raise exception 'unknown code' using errcode = '22023', hint = 'ai:outcome';
  end if;
  if p_model is not null and p_model !~ '^[A-Za-z0-9._:-]{1,64}$' then
    p_model := null;
  end if;
  if p_input_tokens is not null and (p_input_tokens < 0 or p_input_tokens > 100000000) then
    p_input_tokens := null;
  end if;
  if p_output_tokens is not null and (p_output_tokens < 0 or p_output_tokens > 100000000) then
    p_output_tokens := null;
  end if;
  v_org := v_job.organization_id;
  select * into v_row from app.ai_step_jobs s
   where s.run_id = (v_job.payload ->> 'run_id')::uuid and s.step_key = v_job.payload ->> 'step_key'
     and s.organization_id = v_org and s.job_id = v_job.id
   for update;
  if v_row.run_id is null or v_row.composed_lease is distinct from p_lease or v_row.usage_id is null then
    return jsonb_build_object('refused', 'not_composed');
  end if;
  if v_row.recorded_lease is not distinct from p_lease or v_row.state <> 'queued' then
    return jsonb_build_object('refused', 'recorded');
  end if;
  update app.ai_step_jobs set recorded_lease = p_lease where run_id = v_row.run_id and step_key = v_row.step_key;

  -- the usage row: once; an expired reservation (its credits went back) writes nothing
  select * into v_usage from public.ai_usage_log l where l.organization_id = v_org and l.id = v_row.usage_id for update;
  if v_usage.id is null or v_usage.outcome <> 'pending' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', 'expired');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'failed', 'code', 'expired');
  end if;
  update public.ai_usage_log
     set outcome = p_outcome, model = p_model, input_tokens = p_input_tokens, output_tokens = p_output_tokens,
         finished_at = now(), credits_returned = (p_outcome = 'not_sent' and credits > 0),
         input_trimmed = coalesce(p_input_trimmed, false),
         output_cut = (p_outcome = 'ok' and coalesce(p_output_cut, false))
   where id = v_usage.id;
  if p_outcome = 'not_sent' then
    -- surely nothing ran at the provider: the credits go back to the row's month; the job may be tried again
    if v_usage.credits > 0 then
      update app.ai_usage_months set automation_credits = greatest(automation_credits - v_usage.credits, 0)
       where organization_id = v_org and month = v_usage.month;
    end if;
    -- delta N5: an input too large never fits: final, nothing sent, the credit back
    if p_code = 'input_too_large' then
      perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', 'input_too_large');
      perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
      return jsonb_build_object('status', 'failed', 'code', 'input_too_large');
    end if;
    return jsonb_build_object('status', 'retry');
  end if;
  if p_outcome <> 'ok' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', p_outcome);
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'failed', 'code', p_outcome);
  end if;

  -- review L2: the record's row is locked before it is judged again, so nothing moves it into the bin between the judgement
  -- and the write; a row that is gone or binned is refused here
  v_table := app.automation_table(v_row.entity_type);
  execute format('select 1 from public.%I where organization_id = $1 and id = $2 and deleted_at is null for no key update',
                 v_table)
    using v_org, v_row.record_id;
  get diagnostics v_locked = row_count;
  if v_locked = 0 then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'record_gone');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'record_gone');
  end if;

  -- judged again before anything is written
  v_judge := app.ai_step_judge(v_row);
  if v_judge ? 'refused' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', v_judge ->> 'refused');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', v_judge ->> 'refused');
  end if;
  v_step := v_judge -> 'step';
  v_text := app.ai_step_mention_plain(app.ai_step_clean_text(p_text));
  if v_text = '' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'empty');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'empty');
  end if;
  if v_step ->> 'target' <> 'note' then
    select * into v_def from public.field_definitions f
     where f.organization_id = v_org and f.object_type = v_row.entity_type and f.key = substr(v_step ->> 'target', 4) and f.is_active;
    if v_step ->> 'mode' = 'classify' then
      -- exactly one of the field's CURRENT options (the first line, without wrapping quotes or a final full stop)
      v_value := btrim(split_part(v_text, chr(10), 1));
      v_value := btrim(regexp_replace(v_value, '^["''״`]+|["''״`.]+$', '', 'g'));
      if v_value = '' or not coalesce(v_def.options, '[]'::jsonb) @> jsonb_build_array(v_value) then
        perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'not_an_option');
        perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
        return jsonb_build_object('status', 'refused', 'code', 'not_an_option');
      end if;
    elsif v_def.field_type = 'text' then
      v_value := left('נוצר ב-AI: ' || regexp_replace(v_text, '\s+', ' ', 'g'), 500);
    else
      v_value := left('נוצר ב-AI' || chr(10) || chr(10) || v_text, 5000);
    end if;
    if not app.custom_value_ok(v_def.field_type, v_def.options, to_jsonb(v_value)) then
      perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'field_value');
      perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
      return jsonb_build_object('status', 'refused', 'code', 'field_value');
    end if;
  end if;

  -- written as the rule's change: the outbox origin is automation (AUT-10's chaining rules hold), the run is named, the
  -- audit names the rule (app.automation_rule_runs' slot, never waited for) and the field's audit entry is marked
  select r.chain into v_chain from public.automation_runs r where r.organization_id = v_org and r.id = v_row.run_id;
  perform set_config('app.automation_running', 'on', true);
  perform set_config('app.automation_chain', coalesce(v_chain, jsonb_build_array(v_row.automation_id::text))::text, true);
  perform set_config('app.automation_chain_parent', '', true);
  perform set_config('app.automation_run_id', v_row.run_id::text, true);
  perform set_config('app.ai_step_job', v_job.id::text, true);
  v_slot := (txid_current() % 65536)::integer;
  perform 1 from app.automation_rule_runs where slot = v_slot for update skip locked;
  v_labelled := found;
  if v_labelled then
    select case when r.txid = txid_current() then r.rule_id end into v_prev_rule from app.automation_rule_runs r where r.slot = v_slot;
    update app.automation_rule_runs set txid = txid_current(), organization_id = v_org, rule_id = v_row.automation_id
     where slot = v_slot;
  end if;
  begin
    -- AUT-14 (721) ג: a classification is also kept as a tag of the business named like the chosen option (found by the tags'
    -- own rule, lower(name), with the spaces around it trimmed; else made by the server), so the automations' "has tag"
    -- condition, the lists and the board can use it. A tag that cannot be found or made never stops the field and the note:
    -- the step ends done with the code tag_too_long (the tags' name check) or tag_failed. Made inside this block, so a write
    -- that fails takes the new tag back with it.
    if v_step ->> 'mode' = 'classify' then
      begin
        select t.id into v_tag from public.tags t
         where t.organization_id = v_org and lower(btrim(t.name)) = lower(v_value)
         order by t.created_at, t.id limit 1;
        if v_tag is null then
          insert into public.tags (organization_id, name, created_by) values (v_org, v_value, null)
          on conflict (organization_id, lower(name)) do nothing
          returning id into v_tag;
          if v_tag is null then
            select t.id into v_tag from public.tags t
             where t.organization_id = v_org and lower(t.name) = lower(v_value);
          end if;
        end if;
        if v_tag is null then
          v_tag_code := 'tag_failed';
        end if;
      exception
        when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
          raise;
        when check_violation then
          v_tag := null;
          v_tag_code := 'tag_too_long';
        when others then
          v_tag := null;
          v_tag_code := 'tag_failed';
      end;
    end if;
    if v_step ->> 'target' <> 'note' then
      -- AUT-14 (721) ג: the tag joins the record in the same update as the field, never twice
      execute format(
        'update public.%I set custom_fields = coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($1, $2::text),
                tag_ids = case when $5::uuid is null or $5::uuid = any (tag_ids) then tag_ids else array_append(tag_ids, $5::uuid) end
          where organization_id = $3 and id = $4 and deleted_at is null', v_table)
        using v_def.key, v_value, v_org, v_row.record_id, v_tag;
      get diagnostics v_written = row_count;
    end if;
    -- a summary to a note is the note; a classification also leaves one visible note (review M3), so the field's value is
    -- marked "נוצר ב-AI" on the timeline; a summary to a field carries the mark in its value
    if v_step ->> 'target' = 'note' or (v_step ->> 'mode' = 'classify' and v_written = 1) then
      insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, deal_id, created_by)
      values (v_org, 'automation_note',
              case when v_step ->> 'target' = 'note' then 'נוצר ב-AI' || chr(10) || chr(10) || left(v_text, 4900)
                   else 'נוצר ב-AI: ' || left(v_def.label, 200) || ' סווג כ-' || left(v_value, 500) end,
              jsonb_build_object('automation_id', v_row.automation_id, 'automation_name', v_judge ->> 'automation_name',
                                 'ai_step', true, 'run_id', v_row.run_id),
              case when v_row.entity_type = 'lead' then v_row.record_id end,
              case when v_row.entity_type = 'contact' then v_row.record_id end,
              case when v_row.entity_type = 'deal' then v_row.record_id end,
              null);
      if v_step ->> 'target' = 'note' then
        get diagnostics v_written = row_count;
      end if;
    end if;
  exception
    -- review L1: a lock conflict or a serialization failure is not this step's failure: the whole record is rolled back
    -- (the usage row included) and the job is tried again under a new lease (the composer ends this lease's reservation)
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
      raise;
    when others then
      v_text := null;
  end;
  if v_labelled then
    update app.automation_rule_runs set rule_id = v_prev_rule where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.ai_step_job', '', true);
  perform set_config('app.automation_running', 'off', true);
  perform set_config('app.automation_chain', '', true);
  perform set_config('app.automation_run_id', '', true);
  if v_text is null then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'write_failed');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'write_failed');
  end if;
  -- review L2: nothing written (the row left between the lock and the write cannot happen, but a write that changed no row
  -- is never reported done)
  if v_written <> 1 then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'record_gone');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'record_gone');
  end if;
  -- AUT-14 (721) ג: done; a tag that was not added is named on the run's log (the field and the note are written)
  perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'done', v_tag_code);
  perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
  return jsonb_build_object('status', 'done')
         || case when v_tag_code is null then '{}'::jsonb else jsonb_build_object('code', v_tag_code) end;
end;
$$;
revoke all on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) to service_role;
