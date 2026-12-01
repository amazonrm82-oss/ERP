-- =============================================================================
-- RVW-146 (weekly review 2026-12-01): an issue request the SERVER opened (requested_by_server 'recurring_cycle' SUB-02,
-- 'payment_link' LNK-04; 021390-021392) that ends `failed` told nobody. public.invoice_issue_claim refuses a first try
-- ('failed', no notice) and public.invoice_issue_record's final provider refusal on a first try ends 'failed' too; only a
-- later try (attempts > 1) became 'unrecorded' with app.invoice_issue_late_notice. A person's own request is shown on the
-- issue page, but nobody watches a server request: the cycle's task kept saying the document would be made by itself.
-- =============================================================================
-- * One AFTER UPDATE trigger on app.invoice_issue_requests, on the move into 'failed' of a server request (any attempt, any
--   path), so the two pinned functions (test 381) stay as they are. 'failed' is final, and the trigger fires only on the
--   move into it, so a request is told once; a late try still ends 'unrecorded' with its own 'check_provider' notice and
--   never reaches this trigger (no double notice). A person's request (requested_by_server null) is untouched.
-- * recurring_cycle: only while its cycle still waits with no document and its customer is not erased: the billing's
--   history gets `document_not_made` (the event the cycle writes when no request could be opened, 021391; never a second
--   one for the same cycle), the cycle's open task gets the one manual text 021392's sweep writes for the same state (only
--   while the billing is still active and the task still holds 021391's "requested" text, so a stopped billing and a
--   person's own words are left to the person), and a `system` notice "המסמך לא הופק, יש להפיק אותו
--   ידנית" goes to the person the request names (the cycle's rep, notify_user_id) while an active member, and to the active
--   owners and admins. Nothing of the customer is in it. The notice is written in its own block, so a failed event or task
--   write never loses it. A claim's 'recurring_cycle:closed' on a cycle still due without a document tells nobody: while
--   the billing is still active (the business stopped asking for cycle documents or lost a key) the task is rewritten as
--   above; when the billing stopped (paused, cancelled, ended, failed) the task is left as it is.
-- * payment_link: the same notice through app.payment_link_notice (021315, the rule of 021392's refusal at opening): the
--   link's maker while an active member, else the active owners and admins; the link's title only. Not for an erased
--   customer, 'invoice:payment_changed' (the payment was cancelled, failed or refunded) or 'invoice:order_cancelled': no
--   document is owed there, so nobody is told to issue one.
-- * Written as the server: the person's claims are set aside around the writes and put back. Never fails the claim or the
--   record: every error is caught (one warning), except a deadlock, a serialization failure or a lock not taken, which go
--   back to the worker's call like the cycle's own trigger (021391).
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

create or replace function app.invoice_issue_requests_server_failed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_cycle public.recurring_billing_cycles;
  v_title_link text;
  v_tell boolean := false;
  v_billing_active boolean;
  v_erased boolean := new.customer_erased_at is not null or new.error_code = 'customer_erased';
  v_title constant text := 'המסמך לא הופק, יש להפיק אותו ידנית';
  -- 021391's text for a cycle whose document was requested from the provider; only that text is replaced
  v_requested constant text := 'המסמך למחזור יופק דרך ספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.';
  -- the one manual text, the same 021392's sweep writes for the same state
  v_manual constant text := 'המסמך למחזור לא הופק דרך ספק החשבוניות. יש להפיק אותו ידנית, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.';
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if new.requested_by_server = 'recurring_cycle' and new.source ->> 'kind' = 'recurring_cycle' and not v_erased then
    begin
      select * into v_cycle from public.recurring_billing_cycles c
       where c.organization_id = new.organization_id and c.id::text = new.source ->> 'id'
       for update;
      if v_cycle.id is not null and v_cycle.status = 'due' and v_cycle.accounting_document_id is null then
        -- recurring_cycle:closed on a cycle still due: the business no longer asks for cycle documents (or lost a key), or
        -- the billing stopped; nobody is told
        v_tell := coalesce(new.error_code, '') <> 'recurring_cycle:closed';
        select b.status = 'active' into v_billing_active from public.recurring_billings b
         where b.organization_id = new.organization_id and b.id = v_cycle.billing_id;
        if v_tell then
          -- one event per cycle, whoever wrote it first (021391's job, 021392's sweep)
          insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
          select new.organization_id, v_cycle.billing_id, 'document_not_made', v_cycle.cycle_on
           where not exists (select 1 from public.recurring_billing_events e
                              where e.organization_id = new.organization_id and e.billing_id = v_cycle.billing_id
                                and e.kind = 'document_not_made' and e.effective_on = v_cycle.cycle_on);
        end if;
        -- the task only while the billing is still active (a paused, cancelled or ended billing: the person decides)
        if v_cycle.task_id is not null and coalesce(v_billing_active, false) then
          update public.tasks t set description = v_manual
           where t.organization_id = new.organization_id and t.id = v_cycle.task_id and t.status = 'open'
             and t.description = v_requested;
        end if;
      end if;
    exception when others then
      if sqlstate in ('40P01', '40001', '55P03') then
        raise;
      end if;
      raise warning 'invoice_issue: failed server request % not written on its cycle (SQLSTATE %)', new.id, sqlstate;
    end;
    if v_tell then
      begin
        insert into public.notifications (organization_id, user_id, type, title, body)
        select m.organization_id, m.user_id, 'system', v_title,
               'מסמך למחזור של חיוב חוזר לא הופק אצל ספק החשבוניות. הפיקו אותו ידנית לפי המשימה של המחזור.'
          from public.memberships m
         where m.organization_id = new.organization_id and m.status = 'active'
           and (m.role::text in ('owner', 'admin') or m.user_id = new.notify_user_id);
      exception when others then
        if sqlstate in ('40P01', '40001', '55P03') then
          raise;
        end if;
        raise warning 'invoice_issue: failed server request % not told (SQLSTATE %)', new.id, sqlstate;
      end;
    end if;
  elsif new.requested_by_server = 'payment_link' and not v_erased
        and coalesce(new.error_code, '') not in ('invoice:payment_changed', 'invoice:order_cancelled') then
    -- a payment cancelled, failed or refunded since, an order cancelled, or an erased customer: no document is owed, so
    -- nobody is told to issue one
    begin
      select l.title into v_title_link from public.payment_links l
       where l.organization_id = new.organization_id and l.id::text = new.source ->> 'id';
      perform app.payment_link_notice(new.organization_id, new.notify_user_id, v_title,
        left('הלקוח שילם בקישור' || coalesce(' "' || left(nullif(btrim(regexp_replace(v_title_link, '[[:cntrl:]]', ' ', 'g')), ''), 120) || '"', '')
             || ' והתשלום נרשם, אבל ספק החשבוניות לא הפיק את המסמך. הפיקו אותו ידנית.', 1000));
    exception when others then
      if sqlstate in ('40P01', '40001', '55P03') then
        raise;
      end if;
      raise warning 'invoice_issue: failed server request % not told (SQLSTATE %)', new.id, sqlstate;
    end;
  end if;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return null;
end;
$$;
revoke all on function app.invoice_issue_requests_server_failed() from public, anon, authenticated, service_role;

create or replace trigger invoice_issue_requests_zz_server_failed after update of status on app.invoice_issue_requests
  for each row
  when (old.status is distinct from 'failed' and new.status = 'failed' and new.requested_by_server is not null)
  execute function app.invoice_issue_requests_server_failed();
