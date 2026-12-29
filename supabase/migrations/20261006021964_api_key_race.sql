-- =============================================================================
-- API-04 follow-ups (wave 4 completion round): two lock waits of the outgoing webhooks
-- =============================================================================
-- (a) An API write racing the removal of its key (the key's row goes only with its membership, through the membership's
--     cascade) could fail with a foreign-key error: the write's webhook event (app.webhook_events.api_key_id) and, later,
--     the drain's delivery (public.webhook_deliveries.api_key_id) name the key, and their foreign keys check the key's row
--     FOR KEY SHARE only when the row is inserted, after the removal had already taken the key's row.
--     * app.api_key_check (021450's body; now volatile, since it locks) takes, for a write only, the member's row and then
--       the key's row FOR KEY SHARE (the order the cascade takes them) and judges the key again on the locked row: a
--       removal under way finishes first and the call answers 401; one that starts later (and a key revoke) waits for
--       the call to end, bounded by the call's own timeouts. The two lock waits run under lock_timeout 3 s (the previous
--       value put back); a lock wait or a deadlock answers app.api_call's retryable 503 (Retry-After 5). The idempotency
--       row and the event then always name a live key.
--     * app.webhook_fanout (021456's body) reads the key's row FOR KEY SHARE; a key whose row is gone is no key (the event
--       is then the member's, source 'user', no key id), so the event's insert can never fail on the foreign key.
--     * app.webhook_fanout_event (021456's body) takes the event's key FOR KEY SHARE NOWAIT before a delivery names it: a
--       removal under way is a lock conflict at once (the drain leaves the business for its next run, by the drain's own
--       handler), never a foreign-key error, a deadlock or a wait; a key already gone is sent as no key id.
--     No foreign key is changed or weakened.
-- (b) A new delivery's foreign-key KEY SHARE on its destination could make a person's removal of the destination wait.
--     app.webhook_fanout_event now takes each subscribing destination FOR KEY SHARE NOWAIT before queueing its delivery:
--     a removal already under way is a lock conflict at once (the business waits for the next run) instead of the drain's
--     turn waiting up to its lock timeout (2 s a turn) behind it and then failing the same way. A removal that starts after
--     the drain's turn queued a delivery for that destination still waits for the rest of that drain run (the drain is one
--     transaction; its budget is 10 s); every other change to a destination (an update, the worker's claim) never touched
--     the key, so it never conflicted with this lock. app.webhook_drain is unchanged.
-- Pinned by md5 in tests 449 (app.api_key_check) and 456 (app.webhook_fanout, app.webhook_fanout_event); test 625 proves
-- each case. Every statement is safe to run twice.
-- =============================================================================

create or replace function app.api_key_check(p_token_sha256 text, p_object text, p_write boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key    public.api_keys;
  v_member public.memberships;
  v_org    public.organizations;
  v_lock   text;
  v_found  boolean;
  v_unauth jsonb := app.api_error(401, 'unauthorized', 'A valid API key is required.', null,
                                  jsonb_build_object('WWW-Authenticate', 'Bearer'));
begin
  if p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  select k.* into v_key
    from app.api_key_secrets s
    join public.api_keys k on k.organization_id = s.organization_id and k.id = s.api_key_id
   where s.key_sha256 = p_token_sha256;
  if not found or v_key.revoked_at is not null or (v_key.expires_at is not null and v_key.expires_at <= now()) then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  -- API-04 follow-up: a write holds its member's row and then its key's row FOR KEY SHARE until the call ends (the order
  -- the membership's cascade takes them), so the key cannot vanish under the write: a removal of the membership already
  -- under way finishes first and the key then answers 401 here; one that starts later waits for the call (a few seconds
  -- at most), and the write's webhook event keeps a key id that is still there, never a foreign-key error
  -- (review) the two lock waits are bounded like the work's (lock_timeout 3 s, the previous value put back) and a lock wait
  -- or a deadlock answers app.api_call's retryable 503, never a raw error
  if p_write then
    v_lock := current_setting('lock_timeout', true);
    perform set_config('lock_timeout', '3000', true);
    begin
      perform 1 from public.memberships m where m.organization_id = v_key.organization_id and m.user_id = v_key.user_id
        for key share;
      select k.* into v_key from public.api_keys k where k.organization_id = v_key.organization_id and k.id = v_key.id
        for key share;
      v_found := found;
    exception
      when lock_not_available or deadlock_detected then
        perform set_config('lock_timeout', coalesce(v_lock, '0'), true);
        return jsonb_build_object('ok', false, 'answer',
          app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5')));
    end;
    perform set_config('lock_timeout', coalesce(v_lock, '0'), true);
    if not v_found or v_key.revoked_at is not null or (v_key.expires_at is not null and v_key.expires_at <= now()) then
      return jsonb_build_object('ok', false, 'answer', v_unauth);
    end if;
  end if;
  select * into v_member from public.memberships m where m.organization_id = v_key.organization_id and m.user_id = v_key.user_id;
  select * into v_org from public.organizations o where o.id = v_key.organization_id;
  -- a member who is not active (or left: the key went with the membership) or a deleted business stops the key at once
  if v_member.user_id is null or v_member.status <> 'active' or v_org.id is null or v_org.deleted_at is not null then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  if app.org_status_closed(v_org.status) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'business_closed', 'The business is closed; the API is not available.'));
  end if;
  if not coalesce(app.org_has_feature(v_org.id, 'api_access'), false) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'plan_without_api', 'The business''s plan does not include the API.', 'feature:api_access'));
  end if;
  if p_object is not null then
    if not p_object = any(app.api_objects()) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(404, 'unknown_object', 'This object is not served.'));
    end if;
    if not p_object = any(v_key.objects) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'object_not_allowed', 'This key does not cover this object.'));
    end if;
  end if;
  if p_write then
    if v_key.read_only then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'read_only_key', 'This key may only read.'));
    end if;
    if v_member.role = 'viewer' then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'forbidden', 'The key''s member may not write.'));
    end if;
    if not app.org_writable(v_org.id) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'business_read_only', 'The business cannot be changed now.'));
    end if;
  end if;
  return jsonb_build_object('ok', true, 'key', v_key.id, 'user', v_key.user_id, 'org', v_org.id,
                            'last_used_at', v_key.last_used_at);
end;
$$;
revoke all on function app.api_key_check(text, text, boolean) from public, anon, authenticated;

create or replace function app.webhook_fanout() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events text[];
  v_status text;
  v_claims jsonb;
  v_claim text;
  v_source text;
  v_key uuid;
  v_run text;
begin
  -- exactly <record type>.<verb>, both from closed lists
  if new.entity_id is null or new.entity_type is null
     or new.entity_type not in ('lead', 'contact', 'company', 'deal', 'task')
     or new.event_type is null
     or new.event_type not in (new.entity_type || '.created', new.entity_type || '.updated', new.entity_type || '.deleted')
     or coalesce(new.payload ->> 'origin', '') = 'import' then
    return null;
  end if;
  v_events := array[new.event_type];
  -- deal.won: a deal made in a won stage, or moved into one
  if new.event_type = 'deal.created'
     or (new.event_type = 'deal.updated' and coalesce(new.payload -> 'changed', '[]'::jsonb) ? 'status') then
    v_events := v_events || 'deal.won'::text;
  end if;
  if not exists (select 1 from public.webhooks w
                  where w.organization_id = new.organization_id and w.is_active and w.events && v_events) then
    return null;
  end if;
  -- deal.won: a deal whose status moved into won (the rule of the deal_won automation trigger), read only now
  if cardinality(v_events) = 2 then
    select d.status into v_status from public.deals d where d.organization_id = new.organization_id and d.id = new.entity_id;
    if v_status is distinct from 'won' then
      v_events := array[new.event_type];
      if not exists (select 1 from public.webhooks w
                      where w.organization_id = new.organization_id and w.is_active and w.events && v_events) then
        return null;
      end if;
    end if;
  end if;
  if app.import_write_running(new.organization_id, new.entity_type) then
    return null;
  end if;
  v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_claim := v_claims ->> 'crm_background';
  if v_claim ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.background_requests r
                  where r.id = v_claim::uuid and r.organization_id = new.organization_id
                    and r.kind = 'import' and r.status = 'running') then
    return null;
  end if;
  -- owner (650) א, (657) ב: who made the change.
  -- automation: the outbox origin 'automation' AND a real run of the engine: app.automation_run_id names a run of this
  --   business (set only by app.execute_automation, the retry and the wait's resume, around the run's steps). Other server
  --   paths that set app.automation_running (a person's handover, transfer_records; conversion; sample data) are not one.
  -- api: the public API's transaction-local claim crm_api_key (set by public.api_* around the inner call) names a key of
  --   this business.
  -- user: a person's session (auth.uid()); system: anything else (a public form, a booking, a server job).
  v_run := current_setting('app.automation_run_id', true);
  v_claim := v_claims ->> 'crm_api_key';
  if coalesce(new.payload ->> 'origin', '') = 'automation'
     and v_run ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.automation_runs r where r.id = v_run::uuid and r.organization_id = new.organization_id) then
    v_source := 'automation';
  else
    -- API-04 follow-up: the key's row is taken FOR KEY SHARE (the API's write already holds it, app.api_key_check); a key
    -- whose row is gone by now is no key: the event is then a person's (its member's), with no key id, so the insert
    -- below can never fail on the foreign key
    if v_claim ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select k.id into v_key from public.api_keys k
       where k.id = v_claim::uuid and k.organization_id = new.organization_id
         for key share;
    end if;
    if v_key is not null then
      v_source := 'api';
    elsif coalesce(new.actor_id, auth.uid()) is not null then
      v_source := 'user';
    else
      v_source := 'system';
    end if;
  end if;
  insert into app.webhook_events (organization_id, event_type, record_type, record_id, occurred_at, source, api_key_id)
  select new.organization_id, e, new.entity_type, new.entity_id, new.created_at, v_source, v_key from unnest(v_events) e;
  return null;
end;
$$;
revoke all on function app.webhook_fanout() from public, anon, authenticated, service_role;

create or replace function app.webhook_fanout_event(p_org uuid, p_event app.webhook_events, p_open boolean) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hook record;
  v_k integer := 0;
  v_key uuid;
begin
  if not p_open or (p_event.event_type like '%.deleted' and app.webhook_undo_delete(p_org, p_event.record_type, p_event.record_id)) then
    return 0;
  end if;
  -- API-04 follow-up: the event's API key is taken FOR KEY SHARE NOWAIT before any delivery names it: a key whose row is
  -- being removed right now (its membership's cascade) makes the turn a lock conflict at once (the business waits for the
  -- next run, never a foreign-key error or a deadlock), and a key already gone is sent as no key id
  if p_event.api_key_id is not null then
    select k.id into v_key from public.api_keys k
     where k.organization_id = p_org and k.id = p_event.api_key_id
       for key share nowait;
  end if;
  -- API-04 follow-up: each subscribing destination is taken FOR KEY SHARE NOWAIT before its delivery is queued: a person's
  -- removal of the destination under way makes the turn a lock conflict at once (the business waits for the next run)
  -- instead of the turn waiting on it up to the lock timeout; nothing else a person or the worker does to a destination
  -- (its updates never touch the key) conflicts with this lock
  for v_hook in select w.id from public.webhooks w
                 where w.organization_id = p_org and w.is_active and p_event.event_type = any (w.events)
                 order by w.id
                   for key share nowait loop
    continue when p_event.event_type like '%.updated'
      and exists (select 1 from public.webhook_deliveries d join app.jobs j on j.id = d.job_id
                   where d.organization_id = p_org and d.webhook_id = v_hook.id and d.record_id = p_event.record_id
                     and d.event_type = p_event.event_type and d.status = 'queued' and d.attempts = 0
                     -- never across sources or API keys (owner (650) א: a receiver may ignore its own key's changes)
                     and d.source = p_event.source and d.api_key_id is not distinct from v_key
                     and d.sending_lease is null and j.status in ('queued', 'failed'));
    perform app.webhook_enqueue(p_org, v_hook.id, p_event.event_type, p_event.record_type, p_event.record_id, p_event.occurred_at,
                                p_event.source, v_key);
    v_k := v_k + 1;
  end loop;
  return v_k;
end;
$$;
revoke all on function app.webhook_fanout_event(uuid, app.webhook_events, boolean) from public, anon, authenticated, service_role;
