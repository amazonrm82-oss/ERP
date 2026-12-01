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
-- * recurring_cycle: only while its cycle still waits with no document (a cycle closed meanwhile, the claim's
--   'recurring_cycle:closed', needs nothing): the billing's history gets `document_not_made` (the event the cycle writes when
--   no request could be opened, 021391), the cycle's open task gets the manual text of that same path, and a `system` notice
--   "המסמך לא הופק, יש להפיק אותו ידנית" goes to the person the request names (the cycle's rep, notify_user_id) while an
--   active member, and to the active owners and admins. Nothing of the customer is in it.
-- * payment_link: the same notice through app.payment_link_notice (021315, the rule of 021392's refusal at opening): the
--   link's maker while an active member, else the active owners and admins; the link's title only.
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
  v_title constant text := 'המסמך לא הופק, יש להפיק אותו ידנית';
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    if new.requested_by_server = 'recurring_cycle' and new.source ->> 'kind' = 'recurring_cycle'
       and coalesce(new.error_code, '') <> 'recurring_cycle:closed' then
      select * into v_cycle from public.recurring_billing_cycles c
       where c.organization_id = new.organization_id and c.id::text = new.source ->> 'id'
       for update;
      if v_cycle.id is not null and v_cycle.status = 'due' and v_cycle.accounting_document_id is null then
        insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
        values (new.organization_id, v_cycle.billing_id, 'document_not_made', v_cycle.cycle_on);
        if v_cycle.task_id is not null then
          update public.tasks t
             set description = 'ספק החשבוניות לא הפיק את המסמך למחזור. '
                               || 'להפיק מסמך ללקוח במערכת החשבונות, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. '
                               || 'אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.'
           where t.organization_id = new.organization_id and t.id = v_cycle.task_id and t.status = 'open';
        end if;
        insert into public.notifications (organization_id, user_id, type, title, body)
        select m.organization_id, m.user_id, 'system', v_title,
               'מסמך למחזור של חיוב חוזר לא הופק אצל ספק החשבוניות. הפיקו אותו ידנית לפי המשימה של המחזור.'
          from public.memberships m
         where m.organization_id = new.organization_id and m.status = 'active'
           and (m.role::text in ('owner', 'admin') or m.user_id = new.notify_user_id);
      end if;
    elsif new.requested_by_server = 'payment_link' then
      select l.title into v_title_link from public.payment_links l
       where l.organization_id = new.organization_id and l.id::text = new.source ->> 'id';
      perform app.payment_link_notice(new.organization_id, new.notify_user_id, v_title,
        left('הלקוח שילם בקישור' || coalesce(' "' || left(nullif(btrim(regexp_replace(v_title_link, '[[:cntrl:]]', ' ', 'g')), ''), 120) || '"', '')
             || ' והתשלום נרשם, אבל ספק החשבוניות לא הפיק את המסמך. הפיקו אותו ידנית.', 1000));
    end if;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'invoice_issue: failed server request % not told (SQLSTATE %)', new.id, sqlstate;
  end;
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
