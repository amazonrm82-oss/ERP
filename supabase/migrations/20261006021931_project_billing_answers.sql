-- =============================================================================
-- PRJ-05, owner's answers of 28 December 2026: (1009) ב hours billed into an order are released when that order is
-- cancelled
-- =============================================================================
-- (1009) ב: AFTER UPDATE OF status trigger orders_release_billed_hours (app.orders_release_billed_hours, definer, no grants):
--   when an order moves into 'cancelled' (from any other status, by any writer), every time entry its lines billed loses the
--   mark (time_entries.billed_order_line_id set null), so the hours can be billed again. The release is the server's: the
--   update runs inside the trigger (trigger depth > 1), so app.time_entries_guard's FK-release branch (021901) passes it
--   unchanged (only the mark cleared), and time_entries_audit records it as an update of the entry by the person who
--   cancelled, as the mark itself was. The cancelled order's lines are untouched (a numbered order stays frozen; its line
--   keeps the quantity it billed); a cancelled order never returns to another status (ORD-01), so nothing re-marks.
--   Lead's choice: the order's own rows only (its lines through order_lines.order_id); an addendum order is its own order.
-- (1010) ב (one line per employee) and (1019) ב / (1020) ב (the employee's rate and first name) are built in 021933.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (1009) ב: a cancelled order releases the hours its lines billed
-- ----------------------------------------------------------------------------
create or replace function app.orders_release_billed_hours() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.time_entries e
       set billed_order_line_id = null
     where e.organization_id = new.organization_id
       and e.billed_order_line_id in (select l.id from public.order_lines l
                                       where l.organization_id = new.organization_id and l.order_id = new.id);
  end if;
  return null;
end;
$$;
revoke all on function app.orders_release_billed_hours() from public, anon, authenticated, service_role;
create or replace trigger orders_release_billed_hours after update of status on public.orders
  for each row when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function app.orders_release_billed_hours();

notify pgrst, 'reload schema';
