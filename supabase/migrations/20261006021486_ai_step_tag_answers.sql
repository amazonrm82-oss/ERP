-- =============================================================================
-- AUT-14 follow-up, owner's answers (723) ג, (724) ג, (725) ב (12 December 2026): the classification's tag
-- =============================================================================
-- (723) ג: when a classification writes a tag, the step removes from the record the tags the AI step itself added earlier for
--   THE SAME FIELD. A tag a person put stays, even when it is named like an option. The tags the step added are kept in
--   app.ai_step_tags (ids and the field's key only; RLS on, no grants; cascades with the business, the tag and the record).
--   A row counts while released_at is null. At every write the rows whose tag is no longer on the record (a person removed
--   it, or this write removes it) are released, so a tag a person removed is the step's no more; a tag the step finds
--   already on the record is never recorded. Only ids still in tag_ids AND recorded for that field are removed, in the SAME
--   update that writes the field and adds the new tag, as the rule's change. Rows are never deleted (only released), except
--   by the cascades. Accepted: a person who removes the step's tag and puts it back between two runs is not seen (judged at
--   write time only), so the next classification into another option removes it.
-- (724) ג: a NEW or changed classify step (a person's save, trigger automations_ai_step_check) may not name a select/status
--   field with an option longer than 40 characters after trim (a tag's name limit): hint automation:ai_step_field. A stored
--   step whose field later gained such an option keeps 021485's run: the field and the note are written, code tag_too_long.
-- (725) ב: the classification note reads "נוצר ב-AI: <field> סווג כ-<option> ונוספה התגית <tag name>" when this write added
--   the tag to the record (the tag's stored name); unchanged otherwise.
-- public.ai_step_record is 021485's body plus the lines marked (723) ג / (725) ב; app.automations_ai_step_check is 021483's
-- body plus the lines marked (724) ג. Signatures and grants unchanged. No statement starts with drop; no row is removed.
-- Safe to run twice.

create table if not exists app.ai_step_tags (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  entity_type     text not null check (entity_type in ('lead', 'contact', 'deal')),
  record_id       uuid not null,
  lead_id         uuid,
  contact_id      uuid,
  deal_id         uuid,
  field_key       text not null check (char_length(field_key) between 1 and 100),
  tag_id          uuid not null,
  added_at        timestamptz not null default now(),
  released_at     timestamptz,
  primary key (organization_id, entity_type, record_id, field_key, tag_id),
  constraint ai_step_tags_record_shape check (
    (entity_type = 'lead' and lead_id = record_id and contact_id is null and deal_id is null)
    or (entity_type = 'contact' and contact_id = record_id and lead_id is null and deal_id is null)
    or (entity_type = 'deal' and deal_id = record_id and lead_id is null and contact_id is null)),
  foreign key (organization_id, tag_id) references public.tags (organization_id, id) on delete cascade,
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  foreign key (organization_id, deal_id) references public.deals (organization_id, id) on delete cascade
);
create index if not exists ai_step_tags_tag_idx on app.ai_step_tags (organization_id, tag_id);
create index if not exists ai_step_tags_lead_idx on app.ai_step_tags (organization_id, lead_id);
create index if not exists ai_step_tags_contact_idx on app.ai_step_tags (organization_id, contact_id);
create index if not exists ai_step_tags_deal_idx on app.ai_step_tags (organization_id, deal_id);
alter table app.ai_step_tags enable row level security;
revoke all on app.ai_step_tags from public, anon, authenticated, service_role;
comment on table app.ai_step_tags is
  'AUT-14 (723) ג: the tags an AI classification step added to a record, per field (ids and keys only); a row counts while released_at is null';

-- (724) ג: whether a classify step names a field with an option longer than a tag's name may be (40 after trim)
create or replace function app.ai_step_option_too_long(p_org uuid, p_entity text, p_step jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_step ->> 'mode' = 'classify' and coalesce(p_step ->> 'target', '') like 'cf:%' and exists (
    select 1 from public.field_definitions f, jsonb_array_elements_text(
             case when jsonb_typeof(f.options) = 'array' then f.options else '[]'::jsonb end) o(v)
     where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(p_step ->> 'target', 4)
       and char_length(btrim(o.v)) > 40), false)
$$;
revoke all on function app.ai_step_option_too_long(uuid, text, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automations_ai_step_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_step jsonb;
  v_problem text;
  v_cap numeric;
begin
  -- server writes pass; outsider guard: a session that may not write the rule is left to RLS (42501), learning nothing
  if auth.uid() is null or not coalesce(app.can_manage_automations(new.organization_id), false) then
    return new;
  end if;
  if jsonb_typeof(new.actions) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'ai_step') then
    return new;
  end if;
  for v_step in select a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'ai_step' loop
    -- a step the rule already held with the same record type is not judged again (a field hidden since keeps the rule
    -- editable; the run logs it)
    -- a step of another shape is refused by the table's check (app.automation_actions_ok)
    continue when not app.automation_ai_step_shape_ok(v_step);
    continue when tg_op = 'UPDATE' and new.entity_type = old.entity_type and jsonb_typeof(old.actions) = 'array'
                  and old.actions @> jsonb_build_array(v_step);
    v_problem := app.ai_step_target_problem(new.organization_id, new.entity_type, v_step);
    if v_problem = 'entity' then
      raise exception 'an AI step runs on a lead, a contact or a deal' using errcode = 'P0001', hint = 'automation:ai_step';
    elsif v_problem is not null then
      raise exception 'the AI step''s field does not fit' using errcode = 'P0001', hint = 'automation:ai_step_field';
    end if;
    -- AUT-14 (724) ג: a NEW or changed classification never names a field with an option a tag cannot be named by (over
    -- 40 characters, the tags' check); a stored step is not judged again above, so a field that gained such an option
    -- since keeps its rule (the run writes the field and the note, code tag_too_long)
    if app.ai_step_option_too_long(new.organization_id, new.entity_type, v_step) then
      raise exception 'the AI step''s field has an option longer than a tag''s name' using errcode = 'P0001', hint = 'automation:ai_step_field';
    end if;
    v_cap := app.ai_automation_cap(new.organization_id);
    if v_cap is not null and v_cap <= 0 then
      raise exception 'AI steps are not in the plan' using errcode = 'P0001', hint = 'feature:ai_automation';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.automations_ai_step_check() from public, anon, authenticated, service_role;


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
  v_tags uuid[];             -- AUT-14 (723) ג: the record's tags before the write
  v_remove uuid[] := '{}';   -- AUT-14 (723) ג: the step's own earlier tags of this field, still on the record
  v_new_tags uuid[];         -- AUT-14 (723) ג: the record's tags after the write
  v_tag_added boolean := false;  -- AUT-14 (725) ב: the classification's tag joined the record in this write
  v_tag_name text;           -- AUT-14 (725) ב: its stored name, for the note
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
      -- AUT-14 (723) ג: when the classification writes a tag, the tags this step added earlier for the SAME field and the
      -- record still holds leave it in the same update (app.ai_step_tags, rows not released; a tag a person put, or one the
      -- step found already on the record, was never recorded, so it stays). The row is locked above, so its tags are read
      -- as the update will see them.
      execute format('select coalesce(tag_ids, ''{}''::uuid[]) from public.%I where organization_id = $1 and id = $2', v_table)
        into v_tags using v_org, v_row.record_id;
      v_tags := coalesce(v_tags, '{}'::uuid[]);
      if v_tag is not null then
        select coalesce(array_agg(s.tag_id), '{}') into v_remove from app.ai_step_tags s
         where s.organization_id = v_org and s.entity_type = v_row.entity_type and s.record_id = v_row.record_id
           and s.field_key = v_def.key and s.released_at is null and s.tag_id <> v_tag and s.tag_id = any (v_tags);
      end if;
      v_new_tags := array(select t from unnest(v_tags) with ordinality u(t, i) where not (t = any (v_remove)) order by i);
      if v_tag is not null and not (v_tag = any (v_new_tags)) then
        v_new_tags := array_append(v_new_tags, v_tag);
        v_tag_added := true;
      end if;
      -- AUT-14 (721) ג: the tag joins the record in the same update as the field, never twice
      execute format(
        'update public.%I set custom_fields = coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($1, $2::text),
                tag_ids = $5::uuid[]
          where organization_id = $3 and id = $4 and deleted_at is null', v_table)
        using v_def.key, v_value, v_org, v_row.record_id, v_new_tags;
      get diagnostics v_written = row_count;
      -- AUT-14 (723) ג: the record of the step's tags follows the write: a tag no longer on the record (removed now, or by a
      -- person since) is the step's no more; the tag this write added is the step's
      if v_written = 1 and v_step ->> 'mode' = 'classify' then
        update app.ai_step_tags s set released_at = now()
         where s.organization_id = v_org and s.entity_type = v_row.entity_type and s.record_id = v_row.record_id
           and s.field_key = v_def.key and s.released_at is null and not (s.tag_id = any (v_new_tags));
        if v_tag_added then
          insert into app.ai_step_tags (organization_id, entity_type, record_id, lead_id, contact_id, deal_id, field_key, tag_id)
          values (v_org, v_row.entity_type, v_row.record_id,
                  case when v_row.entity_type = 'lead' then v_row.record_id end,
                  case when v_row.entity_type = 'contact' then v_row.record_id end,
                  case when v_row.entity_type = 'deal' then v_row.record_id end,
                  v_def.key, v_tag)
          on conflict (organization_id, entity_type, record_id, field_key, tag_id)
          do update set released_at = null, added_at = now();
          select t.name into v_tag_name from public.tags t where t.organization_id = v_org and t.id = v_tag;
        end if;
      end if;
    end if;
    -- a summary to a note is the note; a classification also leaves one visible note (review M3), so the field's value is
    -- marked "נוצר ב-AI" on the timeline; a summary to a field carries the mark in its value
    if v_step ->> 'target' = 'note' or (v_step ->> 'mode' = 'classify' and v_written = 1) then
      insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, deal_id, created_by)
      values (v_org, 'automation_note',
              case when v_step ->> 'target' = 'note' then 'נוצר ב-AI' || chr(10) || chr(10) || left(v_text, 4900)
                   else 'נוצר ב-AI: ' || left(v_def.label, 200) || ' סווג כ-' || left(v_value, 500)
                        -- AUT-14 (725) ב: the tag's stored name (trimmed) when this write added it to the record
                        || case when v_tag_added and v_tag_name is not null then ' ונוספה התגית ' || left(btrim(v_tag_name), 200) else '' end
                   end,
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
