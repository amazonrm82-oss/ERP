-- =============================================================================
-- Support tickets: owner (983) ב, the first response the old rule stamped is cleared where no reply was logged
-- =============================================================================
-- Before 021751 a ticket got its first_response_at when it left 'new' (the lead's interim choice); owner (938) ב made it
-- the first reply logged. Owner (983) ב: on every existing ticket that has no row in public.ticket_replies, the derived
-- stamp is cleared, so the response report and the escalation follow the new rule. A ticket with a reply logged keeps its
-- first response. An update, not a delete: written as the server (no session) under the transaction setting
-- app.ticket_first_response_clear, which app.tickets_check (021751) honours only without a session and only for a ticket
-- with no reply. Due times and escalation marks are left as they are (a cleared ticket that is still open and past its
-- response due time may be escalated for it on the next run, as any unanswered ticket). In batches of 5,000, at most
-- 200,000 tickets; every statement is safe to run twice (a second run finds nothing).

do $$
declare
  v_done integer;
  v_round integer := 0;
begin
  perform set_config('app.ticket_first_response_clear', 'on', true);
  loop
    update public.tickets t
       set first_response_at = null
     where t.id in (select x.id from public.tickets x
                     where x.first_response_at is not null
                       and not exists (select 1 from public.ticket_replies r
                                        where r.organization_id = x.organization_id and r.ticket_id = x.id)
                     order by x.id
                     limit 5000);
    get diagnostics v_done = row_count;
    v_round := v_round + 1;
    exit when v_done = 0 or v_round >= 40;
  end loop;
  perform set_config('app.ticket_first_response_clear', '', true);
end;
$$;
