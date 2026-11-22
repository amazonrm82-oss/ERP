-- RVW-127 (weekly review 19 November 2026): app.payment_link_refund_requests.requested_by referenced auth.users with
-- on delete cascade, so deleting a sign-in account would delete the provider refund requests that person opened, an
-- 'unrecorded' one too (a refund that may have gone through at the provider and waits to be checked). Like every other money
-- row (payment_links.created_by, closed_by of this table), the person is now kept as a claim only: on delete set null, and the
-- column is nullable. No row changes. A request whose requester is gone is refused by the claim ('requester_gone', as for a
-- requester who left the business), and its notices go to the active owners and admins (app.payment_link_notice).
-- Safe to run twice.

alter table app.payment_link_refund_requests alter column requested_by drop not null;

do $$
begin
  if exists (select 1 from pg_constraint c
              where c.conrelid = 'app.payment_link_refund_requests'::regclass and c.contype = 'f'
                and c.conname = 'payment_link_refund_requests_requested_by_fkey' and c.confdeltype = 'c') then
    alter table app.payment_link_refund_requests drop constraint payment_link_refund_requests_requested_by_fkey;
  end if;
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'app.payment_link_refund_requests'::regclass and c.contype = 'f'
                    and c.conname = 'payment_link_refund_requests_requested_by_fkey') then
    alter table app.payment_link_refund_requests
      add constraint payment_link_refund_requests_requested_by_fkey
      foreign key (requested_by) references auth.users (id) on delete set null;
  end if;
end;
$$;
