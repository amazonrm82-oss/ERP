-- =============================================================================
-- WA-07 follow-up, owner (1039) ב (28 December 2026): the automatic out-of-hours reply is not an answer
-- =============================================================================
-- "מענה אוטומטי אינו תשובה; אם הוא 'סוגר' את השיחה בתיבה, פניות של הלילה ייעלמו מהמסך בבוקר."
--
-- Until now every new public.messages row fed the inbox state (app.messages_conversation_state, 021595): the WA-07 automatic
-- reply (021947) went out as an ordinary outbound WhatsApp message, so the conversation's last message became ours
-- (last_direction 'outbound', last_message_at moved) and the inbox showed a night inquiry as answered.
--
-- * app.messages_conversation_state (021595's body plus one check): an OUTBOUND message whose job is a WA-07 automatic reply
--   leaves public.conversation_states untouched: no app.conversation_touch (last_message_at, last_direction and channels stay
--   as the inbound message left them) and no app.conversation_reopen. The conversation's status is what the customer's inbound
--   message made it (an inbound message opens a closed or waiting conversation, 021495).
-- * The reply is recognized by its job (app.messages_conversation_auto_reply, definer, no grants): the job's send row in
--   app.whatsapp_sends is marked automatic = 'auto_reply' (kept while the job lives), or the WA-07 tracking row
--   app.whatsapp_auto_replies names the job (kept with the record; the jobs purge never removes a job it names, 021947). Both
--   lookups use an index on job_id; a message with no job (an inbound message, a site chat message) is never a reply.
-- * The message itself is unchanged: the row is kept, its text goes to public.whatsapp_messages and it shows in the record's
--   timeline and in the conversation's thread. Only the inbox's summary of the conversation ignores it.
-- * A person's reply, or any other automatic message, keeps 021595's rule (touch, and reopen a closed conversation).
-- * The message's write never fails: the check sits inside the existing exception block (a cancel, 57014, is not caught, as
--   before, RVW-210).
-- * Found while testing it (a bug of 021947): whatsapp_sends_automatic_shape required an 'auto_reply' row's body to stay set,
--   but the send row's copy of the text is emptied once the message is recorded (app.messages_whatsapp_outbound_text, 021498)
--   or ended (the crm-whatsapp-sends-sweep). The check failed inside messages_whatsapp_outbound_text's exception block, so the
--   reply's text never reached public.whatsapp_messages (the thread showed nothing) and the copy was never emptied. The
--   constraint is re-added with "body is not null or recorded_at is not null" (021947's otherwise): every path that empties
--   the copy also stamps recorded_at (app.messages_whatsapp_outbound_text and app.whatsapp_sends_sweep, 021498), so an
--   unsent automatic reply always keeps its text. Added not valid here and validated in the next file. Rows already sent
--   keep their copy until the sweep empties it.
-- No statement starts with drop; nothing is deleted or rewritten (a conversation an earlier reply already marked as answered
-- keeps its state until its next message). Every statement is safe to run twice.

create or replace function app.messages_conversation_auto_reply(p_job uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_job is not null
     and (exists (select 1 from app.whatsapp_sends ws where ws.job_id = p_job and ws.automatic = 'auto_reply')
          or exists (select 1 from app.whatsapp_auto_replies ar where ar.job_id = p_job))
$$;
revoke all on function app.messages_conversation_auto_reply(uuid) from public, anon, authenticated, service_role;

-- 021595's body plus the automatic-reply check
create or replace function app.messages_conversation_state() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    if new.direction = 'outbound' and new.channel = 'whatsapp' and app.messages_conversation_auto_reply(new.job_id) then
      return null;
    end if;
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

-- ----------------------------------------------------------------------------
-- whatsapp_sends_automatic_shape: 021947's, an 'auto_reply' row's copy of the text may be emptied once recorded or ended
-- (recorded_at set), never before
-- ----------------------------------------------------------------------------
alter table app.whatsapp_sends drop constraint if exists whatsapp_sends_automatic_shape;
alter table app.whatsapp_sends add constraint whatsapp_sends_automatic_shape
  check ((automatic is null and notice_kind is null)
         or (automatic = 'punch_card' and notice_kind in ('low', 'expiry') and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'meeting' and notice_kind in ('meeting_confirm', 'meeting_moved', 'meeting_day', 'meeting_hour')
             and kind = 'template' and category = 'utility' and sent_by is null)
         or (automatic = 'collection' and notice_kind = 'collection_reminder' and kind = 'template' and category = 'utility'
             and sent_by is null and contact_id is not null and lead_id is null)
         or (automatic = 'automation' and notice_kind is null and kind = 'template' and category in ('utility', 'marketing')
             and sent_by is null)
         or (automatic in ('campaign', 'sequence') and notice_kind is null and kind = 'template'
             and category in ('utility', 'marketing') and sent_by is null)
         or (automatic = 'auto_reply' and notice_kind is null and kind = 'text' and category = 'service'
             and sent_by is null and (body is not null or recorded_at is not null))) not valid;
