-- =============================================================================
-- Backlog "השלמות אחרי הבדיקה החוזרת" item 9 L1 (review of 022001): app.merge_credit_approvals takes the credit scope locks
-- =============================================================================
-- 022001's app.merge_credit_approvals widens app.credit_scope_keys_kept rows that name the duplicate ('contact:<dup>' /
-- 'company:<dup>') with the kept record's key, so the kept customer's next credit counts the duplicate's credits of the last
-- 30 days. It did so without the scope lock app.credit_approval_take takes (app.credit_scope_lock, 021971): a credit of the
-- kept customer judged at the same moment could sum without the duplicate's credits and commit after the merge.
--
-- Now the function first takes app.credit_scope_lock(org, array['<type>:<dup>', '<type>:<keep>']) (one advisory lock per key,
-- in hash order, the helper's own order), BEFORE it locks any approval request row, and only then reads and moves the
-- requests and widens the kept keys. Lock order (checked against app.credit_approval_take, 021971): take locks the scope keys
-- first, then an approval request row `for update`; the merge now does the same (scope keys, then request rows, then the
-- requester's advisory lock as 022001), so the two never wait on each other in opposite orders. A credit of the kept or the
-- duplicate customer that holds a scope key makes the merge wait until it commits, so the widening update (a later
-- statement, a fresh snapshot) sees that credit's kept keys; a credit that comes after waits for the merge and sums with the
-- widened keys. Both keys are taken because a credit of the duplicate made in a still-open transaction keeps its row with
-- 'contact:<dup>' only.
-- Accepted (lead's check, review asked): a transaction that already holds a scope key from an earlier credit in the same
-- transaction and then waits for a row the merge holds (one of the two merged records) can meet the merge in 40P01; the
-- app runs each credit and each merge in its own call, so this needs a hand-written transaction; the merge is simply tried
-- again (nothing is lost).
--
-- Body: 022001's, changed only where marked L1. No statement starts with drop; nothing is deleted. Safe to run twice.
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
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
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
  v_old_key := v_type || ':' || v_merged::text;
  v_new_key := v_type || ':' || v_keep::text;
  -- L1: both customers' credit scope locks (app.credit_approval_take's), before any request row is locked
  perform app.credit_scope_lock(new.organization_id, array[v_old_key, v_new_key]);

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
      elsif v_row.status = 'pending' and v_row.requested_by is not null then
        -- the requester's lock of app.approval_credit_open, after the row lock, so a request being asked now is seen
        perform pg_advisory_xact_lock(hashtextextended(
          'approval_credit:' || new.organization_id::text || ':' || v_row.requested_by::text, 0));
        if exists (select 1 from public.approval_requests p
                    where p.organization_id = new.organization_id and p.subject_type = 'credit' and p.status = 'pending'
                      and p.requested_by = v_row.requested_by and p.fingerprint = v_fingerprint
                      and p.id <> v_row.id) then
          v_void := true;
        end if;
      end if;
    else
      v_fingerprint := v_row.fingerprint;
    end if;

    update public.approval_requests r
       set credit_contact_id = v_contact,
           credit_company_id = v_company,
           fingerprint = v_fingerprint,
           status = case when v_void then 'voided' else r.status end,
           decided_by = case when v_void then auth.uid() else r.decided_by end,
           decided_at = case when v_void then now() else r.decided_at end
     where r.organization_id = new.organization_id and r.id = v_row.id;
    insert into app.credit_request_former_customers (organization_id, request_id, kind, former_id)
    values (new.organization_id, v_row.id, v_type, v_merged)
    on conflict do nothing;

    if v_void and v_row.requested_by is not null then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (new.organization_id, v_row.requested_by, 'approval', 'הבקשה לאישור בוטלה',
              'הרשומה מוזגה עם רשומה כפולה. אפשר לבקש אישור מחדש.', 'approval_request', v_row.id);
    end if;
  end loop;

  -- owner (1062) ג: the kept customer's next credit counts the duplicate's credits of the last 30 days
  update app.credit_scope_keys_kept k
     set keys = k.keys || array[v_new_key]
   where k.organization_id = new.organization_id and k.created_at >= now() - interval '32 days'
     and k.keys @> array[v_old_key] and not (k.keys @> array[v_new_key]);
  return null;
end;
$$;
revoke all on function app.merge_credit_approvals() from public, anon, authenticated, service_role;
