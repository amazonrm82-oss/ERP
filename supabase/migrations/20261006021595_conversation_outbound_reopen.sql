-- RVW-209 ד (MSG-07 follow-up): an outbound message of ours reopens a closed conversation.
--
-- Until now only an inbound message reopened a conversation (app.conversation_touch, 021495). A rep who closed a
-- conversation and then wrote to the customer again left it closed, so the follow-up fell out of the open list.
--
-- Owner's answers of 22 December 2026 for RVW-209 ד:
-- (1) א: an outbound message leaves WAITING as it is ("waiting for the customer's answer"); only an inbound message or a
--     person's manual change ends a wait.
-- (2) ב: a CLOSED conversation reopens to open as soon as ANY outbound message of ours is recorded in it, whatever its
--     status (sent, delivered, read, unknown, failed; a person's send or an automation's), before any delivery report. A
--     message that later fails stays visible with its state, and the conversation stays open.
--
-- * The insert path only: app.messages_conversation_state (trigger messages_conversation_state, after insert) calls the new
--   app.conversation_reopen after app.conversation_touch, inside the same exception block, for every outbound row.
--   app.conversation_touch is unchanged (same signature, same body).
-- * No update path: a later status change of an existing row (a delivery report, app.jobs_record_message's
--   insert ... on conflict (job_id) do update) reopens nothing. The row's insert already reopened the conversation, and a
--   late report must not reopen a conversation a person closed after the message was recorded.
-- * The reopen is the server's: status open and status_changed_at = now(); not audited (app.audit_row logs only a person's
--   change; app.conversation_states_person returns early for the server); the assignee is never touched, so
--   app.conversation_assigned_notify sends nothing.
-- * The message's write never fails: every error is caught with one warning (PL/pgSQL "when others" does not catch a
--   cancel, 57014, accepted as before, RVW-210).
--
-- No statement starts with drop; no row is deleted or rewritten here (existing closed conversations stay closed until
-- their next message). Every statement is safe to run twice.

create or replace function app.conversation_reopen(p_org uuid, p_lead uuid, p_contact uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_lead is not null then
    update public.conversation_states s
       set status = 'open', status_changed_at = now()
     where s.organization_id = p_org and s.lead_id = p_lead and s.status = 'closed';
  elsif p_contact is not null then
    update public.conversation_states s
       set status = 'open', status_changed_at = now()
     where s.organization_id = p_org and s.contact_id = p_contact and s.status = 'closed';
  end if;
end;
$$;
revoke all on function app.conversation_reopen(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021495's body plus the outbound reopen
create or replace function app.messages_conversation_state() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.conversation_touch(new.organization_id, new.lead_id, new.contact_id, new.occurred_at, new.direction, new.channel);
    if new.direction = 'outbound' then
      perform app.conversation_reopen(new.organization_id, new.lead_id, new.contact_id);
    end if;
  exception
    when others then
      raise warning 'conversation state not kept for message % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_conversation_state() from public, anon, authenticated, service_role;
