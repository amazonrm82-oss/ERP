-- =============================================================================
-- CAP-14 / EML-03 follow-up, owner's answers (811) א and (812) ב (21 December 2026): BCC attachments on the timeline
-- =============================================================================
-- (811) א: "קובץ אחד פיזי, לא לשכפל אחסון ... מספיק שבשאר הרשומות ציר הזמן מציין שהמייל נקלט והקובץ ברשומה הראשונה." The files
-- of a BCC email (EML-03) stay stored once, as files of the FIRST entry (021557). public.email_inbound (021559's body; only
-- change: the first entry's record is remembered, and every OTHER entry of an email that carried attachments gets, in its
-- server-written metadata, `attachments_on` {activity_id, lead_id | contact_id} of the first entry). The timeline of those
-- records says "הקבצים המצורפים נשמרו ברשומה אחרת", with a link to that record only when the viewer reads it (the app resolves
-- it with the viewer's own session).
-- (812) ב: "גם נספר וגם נכתבת שורה בציר הזמן של הרשומה: 'קובץ מצורף לא נשמר: <סיבה>' מתוך רשימת סיבות סגורה ..., בלי שם הקובץ
-- ובלי תוכן. ללא התראה בפעמון." CAP-14 / EML-04 already count the codes on public.email_messages.attachments_not_stored. A BCC
-- entry had no such count: the AFTER trigger email_attachments_entry_not_stored on app.email_attachments (definer, no grants)
-- adds one to `attachments_not_stored` {code: count} in the first entry's metadata whenever an entry's attachment row is
-- made not stored or becomes not stored (the arrival judgment, the record call, the sweep). Codes are the table's closed
-- list (its check constraint); no file name, no content, no notice. Its own exception block (never fails the email or its
-- record call); 40P01/40001/55P03 are raised again, as app.email_attachments_note does.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (812) ב: a BCC entry's not-stored attachments, counted on the entry
-- ----------------------------------------------------------------------------
create or replace function app.email_attachment_entry_not_stored() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  if new.activity_id is null or new.state <> 'not_stored' or new.code is null then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if old.state = 'not_stored' then
      return null;
    end if;
  end if;
  begin
    update public.activities a
       set metadata = jsonb_set(case when jsonb_typeof(a.metadata) = 'object' then a.metadata else '{}'::jsonb end,
                                array['attachments_not_stored'],
                                (case when jsonb_typeof(a.metadata -> 'attachments_not_stored') = 'object'
                                      then a.metadata -> 'attachments_not_stored' else '{}'::jsonb end)
                                || jsonb_build_object(new.code,
                                     case when (a.metadata -> 'attachments_not_stored' ->> new.code) ~ '^[0-9]{1,6}$'
                                          then (a.metadata -> 'attachments_not_stored' ->> new.code)::integer else 0 end + 1))
     where a.organization_id = new.organization_id and a.id = new.activity_id;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'inbound email attachment not counted on its entry (%): %', new.organization_id, v_state;
  end;
  return null;
end;
$$;
revoke all on function app.email_attachment_entry_not_stored() from public, anon, authenticated, service_role;

create or replace trigger email_attachments_entry_not_stored
  after insert or update of state on app.email_attachments
  for each row
  when (new.activity_id is not null and new.state = 'not_stored')
  execute function app.email_attachment_entry_not_stored();

-- ----------------------------------------------------------------------------
-- (811) א: public.email_inbound, 021559's body plus the first entry named on the other entries
-- ----------------------------------------------------------------------------
create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
  -- the attachments (021550): the first BCC entry, and the uploads the webhook is handed
  v_activity uuid;
  v_first_activity uuid;
  -- owner (811) א: the record of the first BCC entry, named on every other entry of the same email
  v_first_lead uuid;
  v_first_contact uuid;
  v_uploads jsonb := '[]'::jsonb;
  -- owner (807) ב: a reply to a business that cannot write (read-only, suspended, waiting for deletion) is forwarded only
  v_unstored boolean := false;
  v_forwarded text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- owner (807) ב: a reply (reply+) to a business that still exists, is not cancelled and cannot write is NOT stored on the
  -- record (no messages row) but IS forwarded to the person; BCC and leads- mail there stay refused (not stored)
  v_unstored := v_route.kind = 'reply' and app.org_has_feature(v_route.organization_id, 'email_inbound')
                and not app.org_writable(v_route.organization_id) and app.email_reply_forward_open(v_route.organization_id);
  -- the plan key and the business's state
  if not v_unstored and (not app.org_has_feature(v_route.organization_id, 'email_inbound')
     or (v_route.kind = 'intake' and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind <> 'intake' and not app.org_writable(v_route.organization_id))) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind = 'intake' then
      -- CAP-14: the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      if v_unstored then
        -- (807) ב: nothing is kept on the record; the text waits server-only on the forward rows until their jobs end
        v_forwarded := app.email_reply_forward_send(v_route.organization_id, null, v_route.job_id,
                                                    encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                                    case when v_contact is null then v_lead end, v_contact, v_subject, v_text,
                                                    v_aligned, coalesce(v_reply, v_from));
        if v_forwarded = 'queued' then
          return jsonb_build_object('status', 'forwarded');
        end if;
        -- independent review: nobody got it, so nothing at all was kept (counted; the forward's own reason counted too)
        perform app.email_inbound_drop_note(v_route.organization_id, 'forward_none');
        return jsonb_build_object('status', 'not_kept');
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments)
                  -- owner (811) א: the files are kept once, on the first entry; every other entry of an email with attachments
                  -- names that entry and its record (server-written; the timeline links to it only for a reader of that record)
                  || case when v_first_activity is not null and coalesce(v_attachments, 0) > 0
                          then jsonb_build_object('attachments_on', jsonb_strip_nulls(jsonb_build_object(
                                 'activity_id', v_first_activity, 'lead_id', v_first_lead, 'contact_id', v_first_contact)))
                          else '{}'::jsonb end,
                v_at, v_route.user_id)
        returning id into v_activity;
        if v_first_activity is null then
          v_first_activity := v_activity;
          v_first_lead := v_rec.lead_id;
          v_first_contact := v_rec.contact_id;
        end if;
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      -- 021550: the attachments are kept once, as files of the first entry (the newest matching record), never per entry
      v_uploads := app.email_attachments_note(v_route.organization_id, null, v_first_activity, p_email -> 'attachment_files', true);
      if jsonb_array_length(v_uploads) > 0 then
        return jsonb_build_object('status', 'stored', 'entries', v_entries, 'uploads', v_uploads);
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    if v_route.kind = 'reply' then
      -- owner (783) א: the reply also goes to the person's own mailbox (its own exception block; counted when nobody)
      -- owners (806) א, (808) ג: the customer's address goes with it as the forward's Reply-To (judged at compose)
      perform app.email_reply_forward_send(v_route.organization_id, v_message, v_route.job_id,
                                           encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex'),
                                           null, null, null, null, v_aligned, coalesce(v_reply, v_from));
    end if;
    -- 021550: the attachments, as files of the record the message is kept on (the webhook uploads, then records each)
    -- delta review: a CAP-14 (leads-) email is never proven for the byte caps, whatever its alignment (any stranger's
    -- mailbox passes DMARC); an EML-04 reply is proven by the provider's raw DMARC verdict, since the reply token already
    -- limits who can write there
    v_uploads := app.email_attachments_note(v_route.organization_id, v_message, null, p_email -> 'attachment_files',
                                            v_route.kind = 'reply' and v_aligned);
    if jsonb_array_length(v_uploads) > 0 then
      return jsonb_build_object('status', 'stored', 'uploads', v_uploads);
    end if;
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';
