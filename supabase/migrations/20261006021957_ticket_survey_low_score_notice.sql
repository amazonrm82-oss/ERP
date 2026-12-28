-- =============================================================================
-- TKT-05 follow-up, owner (1042) ב (28 December 2026): a low satisfaction score tells the ticket's handler
-- =============================================================================
-- "ציון 1–2 על פנייה הוא לקוח כועס עכשיו; המטפל צריך לדעת, כמו 984 ג."
--
-- * app.ticket_survey_low_score_notice(org, ticket, score) (definer, no grants), as RET-03's app.nps_low_score_notice (984 ג):
--   a score of 1 or 2 sends ONE `system` notice "סקר שביעות רצון: התקבל ציון נמוך" with the body "פנייה #<number>: ציון <n>
--   מתוך 5." (the ticket's number and the score only: never the comment, the subject or the customer's name), linking to the
--   ticket (entity_type 'ticket', entity_id the ticket). It goes to the ticket's owner (tickets.owner_id, its handler) while an
--   active non-viewer member who reads the ticket (app.user_can_read_record on the ticket's owner and team, the tickets_select
--   rule; tickets have no PRM-03 custom-role scope), else to the active owners and admins. Nothing for 3..5, for a ticket that
--   is gone, or with no one to tell.
-- * Once per ticket: public.ticket_survey_responses holds one answer per ticket (unique), and the notice is sent only by the
--   submit that inserted it.
-- * public.ticket_survey_public_submit (021951's body plus the call, in its own exception block after the answer is stored:
--   never fails the customer's answer; 40P01/40001/55P03 are raised so the answer is retried, as 984). Its grants and its 60 s
--   statement_timeout (test 452) are set again.
-- No statement starts with drop; nothing is deleted or rewritten; no new notification kind. Every statement is safe to run
-- twice.

create or replace function app.ticket_survey_low_score_notice(p_org uuid, p_ticket uuid, p_score integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ticket public.tickets;
  v_owner_ok boolean := false;
  v_count integer := 0;
begin
  if p_score is null or p_score > 2 then
    return 0;
  end if;
  select * into v_ticket from public.tickets t where t.organization_id = p_org and t.id = p_ticket;
  if v_ticket.id is null then
    return 0;
  end if;
  if v_ticket.owner_id is not null
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = v_ticket.owner_id and m.status = 'active' and m.role <> 'viewer')
     and coalesce(app.user_can_read_record(p_org, v_ticket.owner_id, v_ticket.owner_id, v_ticket.team_id), false) then
    v_owner_ok := true;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, u.user_id, 'system', 'סקר שביעות רצון: התקבל ציון נמוך',
         'פנייה #' || v_ticket.number || ': ציון ' || p_score || ' מתוך 5.', 'ticket', p_ticket
    from (select v_ticket.owner_id as user_id where v_owner_ok
          union
          select m.user_id from public.memberships m
           where not v_owner_ok and m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')) u;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.ticket_survey_low_score_notice(uuid, uuid, integer) from public, anon, authenticated, service_role;

-- 021951's body plus the low-score notice
create or replace function public.ticket_survey_public_submit(p_token text, p_ip_hash text default null, p_score integer default null,
                                                              p_comment text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
  v_request app.ticket_survey_requests;
  v_comment text;
  v_response uuid;
begin
  v_take := app.ticket_survey_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- one answer per link: the request taken under its lock, judged again
  select * into v_request from app.ticket_survey_requests r where r.id = (v_take.request).id for update;
  if not coalesce(app.ticket_survey_link_usable(v_request), false) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  if v_request.answered_at is not null then
    return jsonb_build_object('status', 'answered');
  end if;
  if p_score is null or p_score < 1 or p_score > 5 then
    return jsonb_build_object('status', 'invalid', 'field', 'score');
  end if;
  -- the comment: every control character (review, LOW) and the project's invisible class removed line by line (a line break
  -- kept), trimmed, empty = none
  v_comment := nullif(btrim(array_to_string(array(
    select regexp_replace(regexp_replace(u.l, '[[:cntrl:]]', '', 'g'), app.signup_invisible_class(), '', 'g')
      from unnest(string_to_array(replace(replace(coalesce(p_comment, ''), chr(13) || chr(10), chr(10)), chr(13), chr(10)), chr(10)))
           with ordinality as u(l, n)
     order by u.n), chr(10)), ' ' || chr(10)), '');
  if v_comment is not null and char_length(v_comment) > 500 then
    return jsonb_build_object('status', 'invalid', 'field', 'comment');
  end if;
  insert into public.ticket_survey_responses (organization_id, ticket_id, score)
  values (v_request.organization_id, v_request.ticket_id, p_score)
  on conflict (organization_id, ticket_id) do nothing
  returning id into v_response;
  if v_response is null then
    -- the ticket was answered through an earlier link (never twice)
    update app.ticket_survey_requests r set answered_at = now() where r.id = v_request.id;
    return jsonb_build_object('status', 'answered');
  end if;
  if v_comment is not null then
    insert into public.ticket_survey_comments (organization_id, response_id, comment)
    values (v_request.organization_id, v_response, v_comment);
  end if;
  update app.ticket_survey_requests r set answered_at = now(), response_id = v_response where r.id = v_request.id;
  -- owner (1042) ב: a score of 1..2 tells the ticket's handler; never fails the answer (a lock or serialization conflict is
  -- raised so it is retried)
  begin
    perform app.ticket_survey_low_score_notice(v_request.organization_id, v_request.ticket_id, p_score);
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then raise;
    when others then raise warning 'ticket survey low-score notice not sent (SQLSTATE %)', sqlstate;
  end;
  return jsonb_build_object('status', 'saved');
end;
$$;
revoke all on function public.ticket_survey_public_submit(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.ticket_survey_public_submit(text, text, integer, text) to service_role;
alter function public.ticket_survey_public_submit(text, text, integer, text) set statement_timeout = '60s';
