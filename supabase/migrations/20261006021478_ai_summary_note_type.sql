-- =============================================================================
-- AI-03 (owner's answer (702) ב): an AI summary saved as a note is its own type, 'ai_summary'
-- =============================================================================
-- A record's AI summary is saved only when the person presses "שמירה כהערה" (src/features/ai/record-actions.ts). It is a
-- timeline entry of type 'ai_summary' ("סיכום AI"), written by the person (created_by = the session's user), whose first
-- line is "סיכום AI". It follows the 'share_note' pattern (20261006021090 / 021091 / 021095) exactly:
-- * NOT contact: 'ai_summary' is not in app.contact_types() (unchanged), so last/first contact (app.stamp_last_contact),
--   activation, waiting leads (SQL rules and src/features/leads/waiting.ts CONTACT_TYPES), response time, the response
--   target and pass-on job, money waiting's unhandled leads, retention and the lead score's timeline rules leave it out.
--   Saving a summary never marks a waiting lead answered.
-- * NOT activity: no-activity automations, a deal's last activity and stuck-deal idle skip it (the bodies are in
--   20261006021479_ai_summary_note_rules.sql).
-- * A person's note otherwise: search, files, mentions and followers treat it as a note (same file).
-- * Who writes it: a writer who reads every record the entry is on, like a note (activities_insert, altered in place;
--   everything else it checks stays). The author edits or deletes it for 24 hours, owners and admins always, a team
--   manager pins it (activities_update / activities_delete, one type wider).
-- * Trigger activities_zz_ai_summary (every writer, insert and every change of body or type) asks for an author and the
--   first line "סיכום AI" (hint ai_summary:mark), so the type is never a disguised entry of another kind and an edit never
--   removes the mark.
-- * Unlike a share note, an AI summary may be PRIVATE (review H2: the summary may hold the person's own private notes,
--   tasks or meetings others do not read): constraint activities_private_types = only a note or an AI summary may be
--   private. It is added NOT VALID here and validated in a later file (RVW-136); the old activities_private_note (note
--   only) is then dropped from the table in this file, after the new one exists. It cannot carry a type of the business's
--   list (activities_activity_type, unchanged).
-- Every statement is safe to run twice. No row is changed.

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.activities'::regclass and conname = 'activities_private_types') then
    alter table public.activities
      add constraint activities_private_types check (not is_private or type in ('note', 'ai_summary')) not valid;
  end if;
end;
$$;

alter table public.activities drop constraint if exists activities_private_note;

-- altered in place: everything they checked before stays, one type wider
alter policy activities_insert on public.activities
  with check (app.can_write(organization_id)
              and (type = any (app.contact_types())
                   or type in ('share_note', 'ai_summary'))
              and app.can_read_every_activity_subject(lead_id, contact_id, company_id, deal_id));

alter policy activities_update on public.activities
  using (app.can_write(organization_id)
         and (not is_private
              or created_by = (select auth.uid())
              or app.is_admin(organization_id))
         and (app.is_admin(organization_id)
              or (type in ('note', 'call', 'meeting', 'email', 'whatsapp', 'sms', 'share_note', 'ai_summary')
                  and (created_by = (select auth.uid())
                       or app.manages_activity_subject(organization_id, lead_id, contact_id, company_id, deal_id)))))
  with check (app.can_write(organization_id));

alter policy activities_delete on public.activities
  using (app.can_write(organization_id)
         and (not is_private
              or created_by = (select auth.uid())
              or app.is_admin(organization_id))
         and (app.is_admin(organization_id)
              or (created_by = (select auth.uid())
                  and created_at > now() - interval '24 hours'
                  and type in ('note', 'call', 'meeting', 'email', 'whatsapp', 'sms', 'share_note', 'ai_summary'))));

-- an AI summary has an author and starts with its mark, on insert and on every edit of its text (named to run after
-- activities_touch, which sets the author)
create or replace function app.activities_ai_summary_check() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.created_by is null then
    raise exception 'an AI summary has an author' using errcode = 'P0001', hint = 'ai_summary:mark';
  end if;
  if new.body is null or split_part(new.body, chr(10), 1) <> 'סיכום AI' then
    raise exception 'an AI summary starts with its mark' using errcode = 'P0001', hint = 'ai_summary:mark';
  end if;
  return new;
end;
$$;

revoke all on function app.activities_ai_summary_check() from public, anon, authenticated;

create or replace trigger activities_zz_ai_summary before insert or update of body, type on public.activities
  for each row when (new.type = 'ai_summary') execute function app.activities_ai_summary_check();

notify pgrst, 'reload schema';
