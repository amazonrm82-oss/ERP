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
--
-- Erasure (review): a moved request keeps the duplicate's id in app.credit_request_former_customers (ids only; RLS on, no
-- grants; cascades with the request), and app.approval_requests_erase (021971's body plus the marked branch) also reaches a
-- request moved from the erased record: its notes are emptied and its audit entries (the update entries naming the old id
-- included) become {"erased": true}, as for a request that still names it.
--
-- A void here writes what approval_decide's void writes: status 'voided', decided_by = the person merging (auth.uid(), null
-- without a session), decided_at now().
--
-- Locks: merge_records holds both records; the requests are taken `for update` (not skip locked: a skipped row would still
-- go with the duplicate's cascade), in id order; for a pending request without an original, then the requester's
-- advisory lock that app.approval_credit_open takes ('approval_credit:<org>:<user>'), before the clash check, so a request
-- being asked at that moment is seen. Accepted (review): two rare deadlocks end in 40P01 and the merge is simply tried again
-- (nothing is lost): an approval_credit_open that holds the advisory lock and inserts a request naming the duplicate (its
-- FK waits for the merge's lock on the duplicate), and a hand credit insert of the duplicate whose app.credit_approval_take
-- holds a request row the merge wants.
-- The kept-keys update reads only rows made in the last 32 days: app.credit_recent_total counts credits made in the last 30
-- days of the business zone (a kept row is written when its credit is made), so an older row can never count again; keys are
-- only ever added.
-- A person writes no `system` activity, so only the server's merge entry fires this. Neither app.merge_move_links nor
-- public.merge_records is redefined. No statement starts with drop; nothing is deleted. Safe to run twice.
-- =============================================================================

-- the customer ids a credit request was moved from by a merge (for erasure)
create table if not exists app.credit_request_former_customers (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  request_id       uuid not null,
  kind             text not null check (kind in ('contact', 'company')),
  former_id        uuid not null,
  created_at       timestamptz not null default now(),
  primary key (organization_id, request_id, kind, former_id),
  constraint credit_request_former_customers_request_fk foreign key (organization_id, request_id)
    references public.approval_requests (organization_id, id) on delete cascade
);
create index if not exists credit_request_former_customers_former_idx
  on app.credit_request_former_customers (organization_id, kind, former_id);
alter table app.credit_request_former_customers enable row level security;
revoke all on app.credit_request_former_customers from public, anon, authenticated, service_role;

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
  v_old_key := v_type || ':' || v_merged::text;
  v_new_key := v_type || ':' || v_keep::text;
  update app.credit_scope_keys_kept k
     set keys = k.keys || array[v_new_key]
   where k.organization_id = new.organization_id and k.created_at >= now() - interval '32 days'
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

-- ----------------------------------------------------------------------------
-- Erasure: app.approval_requests_erase, 021971's body plus the marked branch (RVW-266)
-- ----------------------------------------------------------------------------
create or replace function app.approval_requests_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with erased as (
    update public.approval_requests r
       set note = null, decision_note = null
     where r.organization_id = new.organization_id
       and (exists (select 1 from public.quotes q
                     where q.organization_id = r.organization_id and q.id = r.quote_id
                       and ((new.entity_type = 'deals' and (q.deal_id = new.entity_id or q.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (q.contact_id = new.entity_id or q.former_contact_id = new.entity_id))))
         -- review F3: a deal request whose deal was the contact's (now, or unlinked: by the purge's FK set-null or by hand,
         -- found by the deal's audit entries, as RVW-45 does for documents and payments)
         -- (second review, item 4) only a request made while the deal was still the contact's: at or before the entry that
         -- unlinked the contact. A contact is purged before it is erased, so no deal still names it (that branch is dead).
         or (new.entity_type = 'contacts' and r.deal_id is not null
             and exists (select 1 from public.audit_log a
                          where a.organization_id = r.organization_id and a.entity_type = 'deals' and a.entity_id = r.deal_id
                            and a.action = 'update' and a.changes -> 'contact_id' ->> 'old' = new.entity_id::text
                            and r.created_at <= a.created_at))
         or exists (select 1 from public.orders o
                     where o.organization_id = r.organization_id and o.id = r.order_id
                       and ((new.entity_type = 'deals' and (o.deal_id = new.entity_id or o.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (o.contact_id = new.entity_id or o.former_contact_id = new.entity_id))
                         or (new.entity_type = 'companies' and (o.company_id = new.entity_id or o.former_company_id = new.entity_id))))
         -- review of 3077dfa5, item 4(b): a credit request whose customer is the erased record (now: the request's own
         -- customer, its original's or its deal's; or unlinked: the original's or the deal's audit entry that took the contact
         -- off, made at or after the request). A purged customer's own requests went with it (cascade).
         or (r.subject_type = 'credit'
             and ((new.entity_type = 'contacts' and r.credit_contact_id = new.entity_id)
                  or (new.entity_type = 'companies' and r.credit_company_id = new.entity_id)
                  or (new.entity_type = 'deals' and r.credit_deal_id = new.entity_id)
                  or exists (select 1 from public.accounting_documents d
                              where d.organization_id = r.organization_id and d.id = r.credit_document_id
                                and ((new.entity_type = 'contacts' and d.contact_id = new.entity_id)
                                     or (new.entity_type = 'companies' and d.company_id = new.entity_id)
                                     or (new.entity_type = 'deals' and d.deal_id = new.entity_id)))
                  or (new.entity_type = 'contacts'
                      and exists (select 1 from public.deals d
                                   where d.organization_id = r.organization_id and d.id = r.credit_deal_id
                                     and d.contact_id = new.entity_id))
                  or (new.entity_type = 'contacts'
                      and exists (select 1 from public.audit_log a
                                   where a.organization_id = r.organization_id
                                     and ((a.entity_type = 'accounting_documents' and a.entity_id = r.credit_document_id)
                                          or (a.entity_type = 'deals' and a.entity_id = r.credit_deal_id))
                                     and a.action = 'update' and a.changes -> 'contact_id' ->> 'old' = new.entity_id::text
                                     and r.created_at <= a.created_at))
                  -- RVW-266: a request a merge moved from the erased contact or company
                  or exists (select 1 from app.credit_request_former_customers f
                               where f.organization_id = r.organization_id and f.request_id = r.id
                                 and ((new.entity_type = 'contacts' and f.kind = 'contact')
                                      or (new.entity_type = 'companies' and f.kind = 'company'))
                                 and f.former_id = new.entity_id))))
    returning r.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  if cardinality(v_ids) > 0 then
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = new.organization_id and a.entity_type = 'approval_requests' and a.entity_id = any (v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.approval_requests_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_approval_requests_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('deals', 'contacts', 'companies') and new.entity_id is not null)
  execute function app.approval_requests_erase();
