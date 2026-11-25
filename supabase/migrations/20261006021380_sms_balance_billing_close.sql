-- =============================================================================
-- RVW-139 (weekly review 25 November 2026): a business BIL-10's run closes ('cancelled' after the 30 read-only days) may pay
-- and reopen within 90 days (owner (505) ב), so its SMS-06 balance stays: app.organizations_sms_balance_clear (021326's
-- body) no longer clears the balance when the move to 'cancelled' is that run's own closing step (the transaction setting
-- app.billing_cancel_step names the business, set only by app.run_billing_cancellations around its update, 021371). The
-- balance is cleared when the business is deleted (deleted_at, this trigger's first branch; ADM-03 / BIL-11's deletion), and
-- every other move to 'cancelled' (staff, the suspension cancel) still clears it (owner (439) א). A reopen
-- (app.billing_reopen) finds the balance as it was. Lead's choice; the owner's question for RVW-139 (keep or clear) is open.
-- Safe to run twice. No drops, no row removal.
-- =============================================================================
create or replace function app.organizations_sms_balance_clear() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    perform app.sms_balance_clear(new.id, 'העסק נמחק');
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled'
        and coalesce(current_setting('app.billing_cancel_step', true), '') is distinct from new.id::text then
    perform app.sms_balance_clear(new.id, 'המנוי בוטל');
  end if;
  return null;
end;
$$;
revoke all on function app.organizations_sms_balance_clear() from public, anon, authenticated, service_role;
