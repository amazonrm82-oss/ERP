-- =============================================================================
-- Weekly review of 29 December 2026: RVW-261 (two definer doors granted to authenticated judge the record's read rule)
-- =============================================================================
-- Both doors are schema app (not in the API) and are reached by invoker callers that already read the row under the caller's
-- RLS, so nothing leaked through PostgREST; a member's own direct SQL could still ask about any id of the business. Now each
-- door also judges the caller's read rule itself, and answers null when it does not hold:
-- * app.quote_alternatives_floor (021859's body): after the cheap early answers (no quote, no alternatives, accepted) the
--   quote's parent must be readable by the caller: its deal by the deals rule (app.can_read_record on the deal, the HEB-08
--   deputy rule or a live share; the RESTRICTIVE custom-role and pipeline limits through app.my_record_scope_ok 'view', the
--   pipeline's own), else its contact by the contacts rule (the same, without a pipeline), else (a quote with no parent)
--   owners, admins and managers by role, as quotes_select. app.quote_alternatives_floor_of (no grants; app.digest_counts runs
--   it without a session) is unchanged.
-- * app.ticket_survey_status_of (021951's body): the ticket by tickets_select (app.can_read_record on the ticket, or its
--   creator) and app.ticket_recipient_may_read for the caller (the customer limits of tickets_customer_limit_select and
--   tickets_detached_limit_select, by the person's own rules). The latter does not count a share or a deputy's reading of the
--   customer, so such a reader gets no survey line (the safe side; the ticket page still shows the ticket).
-- Grants restated as they were. No statement starts with drop, no row is deleted, no escaped code point; safe to run twice.

create or replace function app.quote_alternatives_floor(p_org uuid, p_quote uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quote record;
  v_row record;
begin
  if p_org is null or not app.is_member(p_org) then
    return null;
  end if;
  select q.deal_id, q.contact_id, q.alternative_names, q.status::text as status into v_quote
    from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found or v_quote.alternative_names is null or v_quote.status = 'accepted' then
    return null;
  end if;
  -- RVW-261: only for a quote the caller reads (quotes_select through its deal, else its contact)
  if v_quote.deal_id is not null then
    select d.id, d.owner_id, d.team_id, d.created_by, d.pipeline_id into v_row
      from public.deals d where d.organization_id = p_org and d.id = v_quote.deal_id;
    if not found
       or not (app.can_read_record(p_org, v_row.owner_id, v_row.team_id)
               or (p_org, v_row.id) in (select r.organization_id, r.id from app.deputy_readable('deal') r)
               or (p_org, v_row.id) in (select s.organization_id, s.id from app.my_shares('deal', 'view') s))
       or not app.my_record_scope_ok(p_org, 'deal', 'view', v_row.owner_id, v_row.team_id, v_row.created_by, v_row.pipeline_id) then
      return null;
    end if;
  elsif v_quote.contact_id is not null then
    select c.id, c.owner_id, c.team_id, c.created_by into v_row
      from public.contacts c where c.organization_id = p_org and c.id = v_quote.contact_id;
    if not found
       or not (app.can_read_record(p_org, v_row.owner_id, v_row.team_id)
               or (p_org, v_row.id) in (select r.organization_id, r.id from app.deputy_readable('contact') r)
               or (p_org, v_row.id) in (select s.organization_id, s.id from app.my_shares('contact', 'view') s))
       or not app.my_record_scope_ok(p_org, 'contact', 'view', v_row.owner_id, v_row.team_id, v_row.created_by, null) then
      return null;
    end if;
  elsif not coalesce(app.role_in(p_org) in ('owner', 'admin', 'manager'), false) then
    return null;
  end if;
  return app.quote_alternatives_floor_of(p_org, p_quote);
end;
$$;
revoke all on function app.quote_alternatives_floor(uuid, uuid) from public, anon, service_role;
grant execute on function app.quote_alternatives_floor(uuid, uuid) to authenticated;

create or replace function app.ticket_survey_status_of(p_org uuid, p_ticket uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_request app.ticket_survey_requests;
  v_job_status text;
begin
  if not app.is_member(p_org) then
    return null;
  end if;
  -- RVW-261: only for a ticket the caller reads (tickets_select and the customer limits, by the person's own rules)
  if not exists (select 1 from public.tickets t
                  where t.organization_id = p_org and t.id = p_ticket
                    and (app.can_read_record(p_org, t.owner_id, t.team_id) or t.created_by = auth.uid()))
     or not app.ticket_recipient_may_read(p_org, p_ticket, auth.uid()) then
    return null;
  end if;
  select * into v_request from app.ticket_survey_requests r where r.organization_id = p_org and r.ticket_id = p_ticket;
  if v_request.id is null then
    return jsonb_build_object('state', 'none');
  end if;
  if v_request.outcome = 'skipped' then
    return jsonb_build_object('state', 'skipped', 'reason', v_request.skip_reason, 'at', v_request.created_at);
  end if;
  if v_request.answered_at is not null then
    return jsonb_build_object('state', 'answered', 'channel', v_request.channel, 'at', v_request.answered_at);
  end if;
  select j.status::text into v_job_status from app.jobs j where j.id = v_request.job_id;
  return jsonb_build_object('state', case when v_job_status = 'done' then 'sent'
                                          when v_job_status in ('queued', 'running', 'failed') then 'queued'
                                          else 'not_sent' end,
                            'channel', v_request.channel, 'at', v_request.created_at);
end;
$$;
revoke all on function app.ticket_survey_status_of(uuid, uuid) from public, anon, authenticated, service_role;
-- for the invoker wrapper public.ticket_survey_status only (schema app is not in the API)
grant execute on function app.ticket_survey_status_of(uuid, uuid) to authenticated;
