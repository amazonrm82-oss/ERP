-- RVW-209 ד (MSG-07 follow-up): an outbound message that really went out reopens a closed conversation.
--
-- Until now only an inbound message reopened a conversation (app.conversation_touch, 021495). A rep who closed a
-- conversation and then wrote to the customer again left it closed, so the reply's follow-up fell out of the open list.
--
-- * An outbound message whose status is sent, delivered or read moves a CLOSED conversation of its record back to open
--   (status_changed_at = now()), as the server, exactly as the inbound reopen does (not audited: app.audit_row logs only a
--   person's change; app.conversation_states_person returns early for the server; the assignee is never touched, so
--   app.conversation_assigned_notify sends nothing).
-- * A failed or unknown outbound row reopens nothing (it may never have reached the customer). public.messages has no
--   queued or refused outbound status: a refused job is recorded as failed (constraint messages_status).
-- * WAITING is left as it is for an outbound message (lead's choice): waiting means "waiting for the customer's answer",
--   and our own new message does not end that wait; only the customer's answer (inbound) does.
-- * The insert path: app.messages_conversation_state (trigger messages_conversation_state, after insert) calls the new
--   app.conversation_reopen after app.conversation_touch, inside the same exception block. app.conversation_touch is
--   unchanged (same signature, same body).
-- * The update path: a row inserted as unknown (SMS-05b, a send that may have gone out) is settled later by an UPDATE
--   (public.sms_delivery_status, the WhatsApp status webhook). The insert trigger does not fire on update, so a new row
--   trigger messages_conversation_reopen (after update of status, only when the status moves INTO sent|delivered|read from
--   another status) calls app.conversation_reopen. sent -> delivered -> read moves do not fire it. It takes the state row's
--   lock only (a plain update of an existing row; no state row = nothing to do, the insert path makes it), so it adds no
--   advisory lock to a batch of delivery reports.
-- * Neither path ever fails the message's write: every error is caught with one warning (PL/pgSQL "when others" does not
--   catch a cancel, 57014, which is accepted as before, RVW-210). A deadlock between two batches reopening the same
--   records in a different order loses that reopen (the victim's block is rolled back with a warning; the next message
--   reopens it).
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
    if new.direction = 'outbound' and new.status in ('sent', 'delivered', 'read') then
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

create or replace function app.messages_conversation_reopen() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.conversation_reopen(new.organization_id, new.lead_id, new.contact_id);
  exception
    when others then
      raise warning 'conversation not reopened for message % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.messages_conversation_reopen() from public, anon, authenticated, service_role;

create or replace trigger messages_conversation_reopen after update of status on public.messages
  for each row
  when (new.direction = 'outbound' and new.status in ('sent', 'delivered', 'read')
        and old.status is distinct from new.status and old.status not in ('sent', 'delivered', 'read'))
  execute function app.messages_conversation_reopen();
