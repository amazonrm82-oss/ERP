-- =============================================================================
-- MSG-07 follow-up, owner answer (765) א (15 December 2026): when a PERSON gives a conversation of the inbox
-- (public.conversation_states, migration 021495) a new assignee, that member gets a bell notice of a new mutable kind
-- `conversation_assigned` (muted or made bell-only in the notification settings like the others).
-- =============================================================================
-- * Only a person's update (current_user = 'authenticated', as the audit trigger conversation_states_audit judges it):
--   never the server's fold on conversion or merge, nor the server's reopen. Only an update that changes the assignee
--   to someone; never to the person who assigned themselves.
-- * The notice names the record type and its name only (never a message's text): title
--   "<assigned to you> a conversation with <lead|contact>: <name>", no body. The record words are redrawn in the
--   business's terms by src/features/notifications/notification-text.ts (pattern conversation_assigned).
-- * entity_type 'conversation_lead' | 'conversation_contact', entity_id = the record; the app links it to
--   /o/[org]/inbox/[kind]/[recordId] (src/features/notifications/links.ts).
-- * The existing rules apply unchanged through the notifications triggers: a closed business stores only system notices
--   to the owner (notifications_closed_org), the person's muted / bell-only kinds and quiet hours
--   (notifications_apply_settings).
-- * The kinds constraints are 021442's lists plus 'conversation_assigned'. Re-added NOT VALID here (no scan under the
--   lock of this file's transaction) and validated in the next file (021497).
-- Every statement is safe to run twice.

alter table public.notifications
  drop constraint if exists notifications_kinds,
  add constraint notifications_kinds check (type in (
    'system', 'assigned', 'task_reminder', 'inquiry', 'automation',
    'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
    'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
    'library_viewed', 'approval', 'record_shared', 'conversation_assigned')) not valid;

alter table public.notification_settings
  drop constraint if exists notification_settings_kinds,
  add constraint notification_settings_kinds check (
    muted <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                   'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                   'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                   'library_viewed', 'approval', 'record_shared', 'conversation_assigned']
    and no_push <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                         'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                         'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                         'library_viewed', 'approval', 'record_shared', 'conversation_assigned']) not valid;

-- The notice (definer: writes public.notifications, reads the record's name). Fired only by the trigger below, whose
-- WHEN clause keeps it to a person's change of the assignee.
create or replace function app.conversation_assigned_notify() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_title text;
  v_type text;
  v_id uuid;
begin
  if new.assigned_to is null or new.assigned_to is not distinct from old.assigned_to
     or new.assigned_to is not distinct from auth.uid() then
    return null;
  end if;
  if new.lead_id is not null then
    v_type := 'conversation_lead';
    v_id := new.lead_id;
    select 'הוקצתה לך שיחה עם ליד: '
           || left(coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), 'ליד'), 200)
      into v_title
      from public.leads l where l.organization_id = new.organization_id and l.id = new.lead_id;
  elsif new.contact_id is not null then
    v_type := 'conversation_contact';
    v_id := new.contact_id;
    select 'הוקצתה לך שיחה עם איש קשר: '
           || left(coalesce(nullif(btrim(c.full_name), ''), 'איש קשר'), 200)
      into v_title
      from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id;
  end if;
  if v_title is null then
    return null;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
  values (new.organization_id, new.assigned_to, 'conversation_assigned', v_title, v_type, v_id);
  return null;
end;
$$;
revoke all on function app.conversation_assigned_notify() from public, anon, authenticated, service_role;

create or replace trigger conversation_states_assigned_notice after update of assigned_to on public.conversation_states
  for each row
  when (current_user = 'authenticated'
        and new.assigned_to is not null
        and old.assigned_to is distinct from new.assigned_to)
  execute function app.conversation_assigned_notify();
