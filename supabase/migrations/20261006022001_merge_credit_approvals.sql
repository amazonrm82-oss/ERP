-- =============================================================================
-- RVW-266 (review of 31 December 2026): a merge keeps the duplicate's credit approval requests (APR-01, 021971)
-- =============================================================================
-- A credit request names its customer in public.approval_requests.credit_contact_id / credit_company_id (and
-- credit_deal_id / credit_document_id), each a composite FK `on delete cascade`. public.merge_records deletes the
-- duplicate contact or company, and nothing moved these columns, so a merge deleted the duplicate's pending requests, its
-- approved and unused approvals and the history of its used ones. Deals and accounting documents are never merged (a
-- contact's documents are moved by app.merge_move_links, the document itself stays), so only the contact and company
-- columns move.
--
-- From the `merged` timeline entry (the pattern of app.merge_automation_waits, 021588, and app.merge_ai_step_tags,
-- 021550; app.merge_move_links, shared ground, is not redefined), app.merge_credit_approvals takes every credit request
-- of the merge's own business that names the duplicate (contact merge: credit_contact_id; company merge:
-- credit_company_id), in id order, and:
--   * a request WITH an original document (credit_document_id): its customer column moves to the kept record. Its
--     fingerprint is the amount and the document only (app.credit_approval_fingerprint), so it is unchanged and the request
--     keeps its status: it still approves exactly that credit of exactly that document;
--   * a request with NO original: its fingerprint names the customer ids, so the customer column moves and the
--     fingerprint is computed again from the moved ids (app.approval_subject computes a credit request's fingerprint from
--     its own columns; a stale one would make approval_decide void it as changed). Then, by status:
--       - approved and not used: VOIDED (status 'voided', decided_at now). Moving it would let an approval given for a
--         credit to the duplicate be spent on the kept record, whose 30-day credits the approver never saw; the
--         requester asks again (lead's choice, the safe side). The requester is told (one `approval` notice, no record
--         name, as approval_decide's void);
--       - pending: stays pending on the kept record; whoever decides it sees the kept record and decides that. When the
--         requester already has a pending request of the moved fingerprint (approval_requests_one_pending_credit), the
--         moved one is voided instead and the requester is told;
--       - declined, withdrawn, voided, or approved and used: moved as history (status unchanged).
-- No row is removed; the duplicate's requests no longer cascade with it.
--
-- The 30-day sum (owner (1062) ג, app.credit_recent_total) matches a past credit by its current keys and by the keys it
-- kept when made (app.credit_scope_keys_kept). A kept row that names the duplicate ('contact:<dup>' / 'company:<dup>')
-- gains the kept record's key beside it, so the kept customer's next credit counts the duplicate's credits made before the
-- merge (more counted, never less; the duplicate's key stays too).
--
-- Only rows of the entry's own business are read or written (organization_id from the entry, never from the payload).
-- Locks: merge_records holds both records; the requests are taken `for update` (not skip locked: a skipped row would still
-- go with the duplicate's cascade), in id order. A person writes no `system` activity, so only the server's merge entry
-- fires this. No pinned function is redefined. No statement starts with drop; nothing is deleted. Safe to run twice.
-- =============================================================================

create or replace function app.merge_credit_approvals() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_keep   uuid;
  v_type   text;
  v_row    public.approval_requests%rowtype;
  v_contact uuid;
  v_company uuid;
  v_fingerprint text;
  v_void   boolean;
  v_old_key text;
  v_new_key text;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  -- a merge entry names exactly the kept record; only contacts and companies carry credit requests
  if num_nonnulls(new.lead_id, new.contact_id, new.company_id) <> 1 or new.lead_id is not null then
    return null;
  end if;
  if new.contact_id is not null then
    v_type := 'contact';
    v_keep := new.contact_id;
  else
    v_type := 'company';
    v_keep := new.company_id;
  end if;
  if v_merged = v_keep then
    return null;
  end if;

  for v_row in
    select r.* from public.approval_requests r
     where r.organization_id = new.organization_id and r.subject_type = 'credit'
       and ((v_type = 'contact' and r.credit_contact_id = v_merged)
            or (v_type = 'company' and r.credit_company_id = v_merged))
     order by r.id
     for update
  loop
    v_contact := case when v_type = 'contact' then v_keep else v_row.credit_contact_id end;
    v_company := case when v_type = 'company' then v_keep else v_row.credit_company_id end;
    v_void := false;
    if v_row.credit_document_id is null then
      v_fingerprint := app.credit_approval_fingerprint(v_row.amount_agorot, null, v_row.credit_deal_id, v_contact, v_company);
      if v_row.status = 'approved' and v_row.used_at is null then
        v_void := true;
      elsif v_row.status = 'pending'
            and exists (select 1 from public.approval_requests p
                         where p.organization_id = new.organization_id and p.subject_type = 'credit' and p.status = 'pending'
                           and p.requested_by is not distinct from v_row.requested_by and p.fingerprint = v_fingerprint
                           and p.id <> v_row.id) then
        v_void := true;
      end if;
    else
      v_fingerprint := v_row.fingerprint;
    end if;

    update public.approval_requests r
       set credit_contact_id = v_contact,
           credit_company_id = v_company,
           fingerprint = v_fingerprint,
           status = case when v_void then 'voided' else r.status end,
           decided_at = case when v_void then now() else r.decided_at end
     where r.organization_id = new.organization_id and r.id = v_row.id;

    if v_void and v_row.requested_by is not null then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (new.organization_id, v_row.requested_by, 'approval', 'הבקשה לאישור בוטלה',
              'הרשומה מוזגה עם רשומה כפולה. אפשר לבקש אישור מחדש.', 'approval_request', v_row.id);
    end if;
  end loop;

  -- owner (1062) ג: the kept customer's next credit counts the duplicate's credits of the last 30 days
  v_old_key := v_type || ':' || v_merged::text;
  v_new_key := v_type || ':' || v_keep::text;
  update app.credit_scope_keys_kept k
     set keys = k.keys || array[v_new_key]
   where k.organization_id = new.organization_id
     and k.keys @> array[v_old_key] and not (k.keys @> array[v_new_key]);
  return null;
end;
$$;
revoke all on function app.merge_credit_approvals() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_credit_approvals after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null)
        and new.metadata ? 'merged_id')
  execute function app.merge_credit_approvals();
