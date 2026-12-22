-- RVW-100 (review of 13 November 2026): a consent written through a preference link whose active token a person on the
-- staff minted (source 'preferences_staff_link', owner (250) ב, (254) ב) names that person as its recorder, and the
-- link-own blocklist entries a re-subscribe through such a link marks 'resubscribed' name the same person as remover.
--
-- * The person is app.consent_preference_links.created_by, read when the consent is written: the token's maker while that
--   token is the link's active one (the very condition under which public.consent_preferences_submit picks the
--   'preferences_staff_link' source). A later mint overwrites created_by, so the consent row is now the place that keeps it.
-- * Only while that user still exists in auth.users (consents.recorded_by and consent_blocklist.removed_by reference it,
--   on delete set null; created_by is a plain uuid); else null, as before.
-- * A message link (no created_by, or an older token) keeps today's values: recorded_by and removed_by null.
-- * app.consent_prepare keeps a server writer's recorded_by on insert (it sets it only for authenticated/anon), and
--   app.consent_guard / app.consent_blocklist_guard only judge updates (removed_by may be set while removed_at is
--   being set), so no guard changes.
-- * public.consent_preferences_submit is redefined, so its statement_timeout of 021461 is set again below (test 452).
-- Nothing else changes: the bodies are 021221's (withdraw) and 021222's (submit) plus the recorder lines.

-- ----------------------------------------------------------------------------
-- An unsubscribe: 021221's body; a staff link's withdrawn consent names the link's maker
-- ----------------------------------------------------------------------------
create or replace function app.consent_preference_withdraw(p_org uuid, p_link uuid, p_channel text, p_hash text,
                                                           p_source text, p_method text)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.consent_preference_links;
  v_kind text := app.consent_address_kind(p_channel);
  v_current text;
  v_state text;
  v_wrote boolean := false;
  v_same text;
begin
  if p_hash is null or p_source not in ('unsubscribe', 'preferences', 'preferences_staff_link') then
    return false;
  end if;
  -- the blocklist's own business lock (consent_blocklist_add_noted and sms_inbound_optout take the same)
  perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || p_org::text, 0));
  -- delta review 2-1: the person's own unsubscribe is always kept, whatever else holds the address. One active entry per
  -- address and channel (consent_blocklist_active_key): an entry on 'all' leaves the link's own channel free, so the link's
  -- entry goes there; a stronger entry on the same channel gets the link's entry beside it already marked 'superseded', so
  -- public.consent_blocklist_remove brings it back when that entry is removed; a link entry already active = nothing new.
  select b.reason into v_same from public.consent_blocklist b
   where b.organization_id = p_org and b.removed_at is null and b.kind = v_kind and b.channel = p_channel
     and b.address_hash = p_hash
   limit 1;
  if v_same is null then
    insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason, added_by)
    values (p_org, v_kind, p_channel, p_hash, 'unsubscribe_link', null);
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, null, 'consent_blocklist_add', 'consent_blocklist', null,
            jsonb_build_object('channel', p_channel, 'reason', 'unsubscribe_link', 'added', 1, 'existing', 0));
    v_wrote := true;
  elsif v_same <> 'unsubscribe_link'
        and (select l.removed_reason is distinct from 'superseded' from public.consent_blocklist l
              where l.organization_id = p_org and l.reason = 'unsubscribe_link' and l.kind = v_kind
                and l.channel = p_channel and l.address_hash = p_hash
              order by l.created_at desc, l.id desc limit 1) is distinct from false then
    insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason, added_by,
                                          removed_at, removed_reason)
    values (p_org, v_kind, p_channel, p_hash, 'unsubscribe_link', null, now(), 'superseded');
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, null, 'consent_blocklist_add', 'consent_blocklist', null,
            jsonb_build_object('channel', p_channel, 'reason', 'unsubscribe_link', 'added', 0, 'existing', 1, 'superseded', 1));
    v_wrote := true;
  end if;

  select * into v_link from app.consent_preference_links l where l.id = p_link and l.organization_id = p_org;
  if num_nonnulls(v_link.lead_id, v_link.contact_id) = 1 then
    -- the record's current primary address for the channel must be this one (a consent entry is about it); recycle bin too
    v_current := app.consent_record_address(p_org, v_link.lead_id, v_link.contact_id, p_channel);
    if v_current is not null
       and app.consent_address_hash(p_org, v_kind, v_current, 1::smallint) is not distinct from p_hash then
      v_state := app.consent_state_of(p_org, p_channel, p_hash, v_link.lead_id, v_link.contact_id);
      if v_state is distinct from 'out' and v_state is distinct from 'blocked' then
        -- RVW-100: a staff link's entry names the person who minted its active token (while that user exists)
        insert into public.consents (organization_id, lead_id, contact_id, channel, state, source, method, recorded_by)
        values (p_org, v_link.lead_id, v_link.contact_id, p_channel, 'withdrawn', p_source, p_method,
                case when p_source = 'preferences_staff_link'
                     then (select u.id from auth.users u where u.id = v_link.created_by) end);
        v_wrote := true;
      end if;
    end if;
  end if;
  return v_wrote;
end;
$$;
revoke all on function app.consent_preference_withdraw(uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The page's ONE write: 021222's body; a staff link's grant and 'resubscribed' marks name the link's maker
-- ----------------------------------------------------------------------------
create or replace function public.consent_preferences_submit(p_token text, p_mode text, p_choices jsonb default null,
                                                             p_ip_hash text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token app.consent_preference_tokens;
  v_link app.consent_preference_links;
  v_item jsonb;
  v_on boolean;
  v_ch text;
  v_row record;
  v_results jsonb := '[]'::jsonb;
  v_result text;
  v_seen text[] := '{}';
  v_removed integer;
  v_source text;
  v_staff uuid;
begin
  v_token := app.consent_preference_find(p_token);
  if p_mode is null or p_mode not in ('unsubscribe', 'unsubscribe_all', 'preferences') then
    raise exception 'unknown mode' using errcode = '22023';
  end if;
  if p_mode = 'preferences' and (p_choices is null or jsonb_typeof(p_choices) <> 'array'
                                 or jsonb_array_length(p_choices) not between 1 and 3) then
    raise exception 'bad choices' using errcode = '22023';
  end if;
  -- lock order (review 5, the purge's order): the link read without a lock, then the record FOR KEY SHARE, then the
  -- link's counter row (the limit), then the blocklist's business lock (in withdraw), then the consent insert
  select * into v_link from app.consent_preference_links l where l.id = v_token.link_id;
  perform app.consent_preference_lock_record(v_token.organization_id, v_link.lead_id, v_link.contact_id);
  if not app.consent_preference_count(v_token.link_id, p_ip_hash) then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- owner (250) ב: every consent written through the active token of a link a person on the staff copied carries source
  -- 'preferences_staff_link' (who copied it and when is the link's 'consent_link' audit entry); every other token keeps
  -- its sources
  v_source := case when v_link.token_hash = v_token.token_hash and v_link.created_by is not null then 'preferences_staff_link' end;
  -- RVW-100: that person is named on what the link writes (the consent's recorder, the 'resubscribed' mark's remover),
  -- while the user exists; a message link names no one
  v_staff := case when v_source is not null then (select u.id from auth.users u where u.id = v_link.created_by) end;

  if p_mode = 'unsubscribe' then
    -- the token's own channel and address, whatever the record holds now (an opt-out is always recorded)
    perform app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_token.channel, v_token.address_hash,
                                            coalesce(v_source, 'unsubscribe'), 'קישור הסרה');
    return jsonb_build_object('status', 'done');
  end if;

  if p_mode = 'unsubscribe_all' then
    -- the token's own channel on the token's address; for the active token of a live record also every other channel on the
    -- record's current address (app.consent_preference_channels gives the other rows only then). Removal is the safe side.
    for v_row in select * from app.consent_preference_channels(v_token) loop
      perform app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_row.channel, v_row.address_hash,
                                              coalesce(v_source, 'preferences'), 'דף העדפות: הסרה מכל הערוצים');
    end loop;
    return jsonb_build_object('status', 'done');
  end if;

  for v_item in select * from jsonb_array_elements(p_choices) loop
    if jsonb_typeof(v_item) <> 'object' or jsonb_typeof(v_item -> 'on') <> 'boolean'
       or jsonb_typeof(v_item -> 'channel') <> 'string' then
      raise exception 'bad choices' using errcode = '22023';
    end if;
    v_ch := v_item ->> 'channel';
    v_on := (v_item ->> 'on')::boolean;
    if v_ch = any (v_seen) then
      raise exception 'bad choices' using errcode = '22023';
    end if;
    v_seen := v_seen || v_ch;
    -- judged again now: only the token's own channel (review 1)
    select * into v_row from app.consent_preference_channels(v_token) c where c.channel = v_ch and c.own;
    if not found then
      v_result := 'refused';
    elsif not v_on then
      if app.consent_preference_withdraw(v_token.organization_id, v_token.link_id, v_ch, v_row.address_hash,
                                         coalesce(v_source, 'preferences'), 'דף העדפות') then
        v_result := 'saved';
      else
        v_result := 'unchanged';
      end if;
    elsif v_row.state = 'in' then
      v_result := 'unchanged';
    elsif not v_row.can_turn_on then
      -- an opt-out, an erasure block, the blocklist, a replaced link, a record gone or a read-only business: one answer
      v_result := 'refused';
    else
      begin
        if v_row.state = 'out' then
          -- owner (231) ב: the person's own unsubscribe-link entries of this address and channel are marked removed (never
          -- deleted; any other entry made app.consent_preference_relist_ok answer no), under the blocklist's business lock
          perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || v_token.organization_id::text, 0));
          if not coalesce(app.consent_preference_relist_ok(v_token.organization_id, v_ch, v_row.address_hash), false) then
            raise exception 'not the person''s own unsubscribe' using errcode = 'P0001', hint = 'consent:address_blocked';
          end if;
          with removed as (
            update public.consent_blocklist b
               set removed_at = now(), removed_reason = 'resubscribed', removed_by = v_staff
             where b.organization_id = v_token.organization_id and b.removed_at is null and b.reason = 'unsubscribe_link'
               and b.channel = v_ch and b.kind = app.consent_address_kind(v_ch) and b.address_hash = v_row.address_hash
            returning b.id)
          select count(*) into v_removed from removed;
          if v_removed > 0 then
            insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
            values (v_token.organization_id, null, 'consent_blocklist_remove', 'consent_blocklist', null,
                    jsonb_build_object('channel', v_ch, 'reason', 'resubscribed', 'removed', v_removed));
          end if;
        else
          -- owner (254) ב: a first consent ('unknown'; app.consent_preference_channels gives it only to a staff link within its
          -- 7 days). Judged again under the blocklist's business lock by the rule can_turn_on read: no opt-out, erasure block or
          -- blocklist entry of the address across the business (app.consent_address_locked), and marketing not suppressed
          -- (app.consent_suppressed false only; null = cannot check = refused). An entry committed meanwhile is seen here
          perform pg_advisory_xact_lock(hashtextextended('consent_blocklist:' || v_token.organization_id::text, 0));
          if v_source is null or v_row.address is null
             or coalesce(app.consent_address_locked(v_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch, v_row.address), true)
             or app.consent_suppressed(v_token.organization_id, v_ch, v_row.address) is distinct from false then
            raise exception 'the address is not free' using errcode = 'P0001', hint = 'consent:address_blocked';
          end if;
        end if;
        insert into public.consents (organization_id, lead_id, contact_id, channel, state, source, method, wording, wording_version,
                                     recorded_by)
        values (v_token.organization_id, v_link.lead_id, v_link.contact_id, v_ch, 'granted', coalesce(v_source, 'preferences'), 'דף העדפות',
                app.preference_consent_wording(), app.preference_consent_version(), v_staff);
        v_result := 'saved';
      exception when sqlstate 'P0001' then
        -- app.consent_prepare refused it (a lock that appeared meanwhile): the same neutral answer
        v_result := 'refused';
      end;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_build_object('channel', v_ch, 'result', v_result));
  end loop;
  return jsonb_build_object('status', 'saved', 'results', v_results);
end;
$$;
revoke all on function public.consent_preferences_submit(text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.consent_preferences_submit(text, text, jsonb, text) to service_role;
alter function public.consent_preferences_submit(text, text, jsonb, text) set statement_timeout = '60s';

notify pgrst, 'reload schema';
