-- =============================================================================
-- PKG-05 follow-up, owner's answer (964) ב (27 December 2026): a weekly series of a class copies the class's capacity to every
-- meeting; each meeting stays editable on its own ("אפשר לתקן מפגש בודד").
-- =============================================================================
-- public.create_meeting_series: 021065's body plus one optional field, `capacity` in p_meeting (a whole number; anything else
-- = 22023 meeting_series:invalid), written on every meeting it makes. Still security invoker: the meetings' own column grants,
-- RLS and triggers judge each row exactly as a single class (the capacity's key, its range 2..500, a class has no lead or
-- contact of its own: constraint meetings_class_shape). A later change of one meeting's capacity touches that meeting only.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function public.create_meeting_series(
  p_org uuid,
  p_meeting jsonb,
  p_times jsonb,
  p_participants uuid[] default '{}'
) returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_series uuid := gen_random_uuid();
  v_ids uuid[] := '{}';
  v_id uuid;
  v_time jsonb;
  v_index integer := 0;
  v_start timestamptz;
  v_end timestamptz;
  v_prev timestamptz;
  v_user uuid;
  v_block boolean;
  v_owner uuid;
  v_capacity integer;
begin
  -- invoker on purpose: RLS, column grants and the meetings triggers judge every row
  if p_org is null or p_meeting is null or jsonb_typeof(p_meeting) <> 'object'
     or p_times is null or jsonb_typeof(p_times) <> 'array'
     or jsonb_array_length(p_times) not between 2 and 52
     or cardinality(coalesce(p_participants, '{}')) > 50 then
    raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
  end if;
  -- GAP-07: a series of blocks, and an organizer named by the caller (both optional)
  begin
    v_block := coalesce((p_meeting ->> 'is_block')::boolean, false);
    v_owner := (p_meeting ->> 'owner_id')::uuid;
    -- PKG-05 (964) ב: a class's capacity, copied to every meeting of the series
    v_capacity := (p_meeting ->> 'capacity')::integer;
  exception when others then
    raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
  end;
  -- a block is one person's own time: nobody takes part in it
  if v_block and cardinality(coalesce(p_participants, '{}')) > 0 then
    raise exception 'a block has no participants' using errcode = '22023', hint = 'meeting_series:block_participants';
  end if;

  for v_time in select value from jsonb_array_elements(p_times) loop
    v_index := v_index + 1;
    begin
      v_start := (v_time ->> 'starts_at')::timestamptz;
      v_end := (v_time ->> 'ends_at')::timestamptz;
    exception when others then
      raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
    end;
    if v_start is null or v_end is null or (v_prev is not null and v_start <= v_prev) then
      raise exception 'invalid meeting series' using errcode = '22023', hint = 'meeting_series:invalid';
    end if;
    v_prev := v_start;

    insert into public.meetings (
      organization_id, title, meeting_type, meeting_type_id, starts_at, ends_at, location, video_url, description,
      reminder_minutes, lead_id, contact_id, company_id, deal_id, series_id, series_index,
      buffer_before_minutes, buffer_after_minutes, is_block, owner_id, capacity)
    values (
      p_org,
      p_meeting ->> 'title',
      coalesce(p_meeting ->> 'meeting_type', 'in_person'),
      (p_meeting ->> 'meeting_type_id')::uuid,
      v_start, v_end,
      p_meeting ->> 'location',
      p_meeting ->> 'video_url',
      p_meeting ->> 'description',
      (p_meeting ->> 'reminder_minutes')::integer,
      (p_meeting ->> 'lead_id')::uuid,
      (p_meeting ->> 'contact_id')::uuid,
      (p_meeting ->> 'company_id')::uuid,
      (p_meeting ->> 'deal_id')::uuid,
      v_series, v_index,
      -- CAL-10: absent = the type's (trigger meetings_buffers)
      (p_meeting ->> 'buffer_before_minutes')::integer,
      (p_meeting ->> 'buffer_after_minutes')::integer,
      v_block,
      -- null = the writer (app.default_owner); a named one is judged by meetings_check_owner
      v_owner,
      -- null = an ordinary meeting; a class's capacity is judged per meeting by the meetings' own rules (the key, the range)
      v_capacity)
    returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;

  -- participants after every meeting exists, so the one notice can say how many there are
  perform set_config('app.meeting_series_creating', v_series::text, true);
  foreach v_id in array v_ids loop
    foreach v_user in array coalesce(p_participants, '{}') loop
      insert into public.meeting_participants (organization_id, meeting_id, user_id)
      values (p_org, v_id, v_user)
      on conflict (meeting_id, user_id) do nothing;
    end loop;
  end loop;
  perform set_config('app.meeting_series_creating', '', true);

  return jsonb_build_object('series_id', v_series, 'ids', to_jsonb(v_ids));
end;
$$;
revoke all on function public.create_meeting_series(uuid, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function public.create_meeting_series(uuid, jsonb, jsonb, uuid[]) to authenticated;

notify pgrst, 'reload schema';
