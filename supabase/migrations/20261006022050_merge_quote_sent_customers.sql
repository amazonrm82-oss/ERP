-- =============================================================================
-- Owner answer (1132) ב: a merge carries the quote's sent-for customer when the price lists agree (RVW-157 follow-up)
-- =============================================================================
-- A quote keeps the customer it was sent for in app.quote_sent_customers (021446, RVW-157), and the accepted quote's win
-- exemption (app.quote_win, in app.deal_won_refusal and app.deal_lines_guard) and app.quote_accept_deal's automatic win
-- hold only while the deal still has that customer (app.quote_sent_customer_holds). A contact or company merge moves the
-- duplicate's deals and quotes to the kept record (app.merge_move_links), but the sent-for row kept naming the duplicate,
-- so the exemption was lost and a quote the customer had already accepted had to be approved again.
--
-- The owner (1132) ב: "the exemption goes over to the kept customer, provided the kept record's customer price list is the
-- same as the duplicate's (or neither has one); when the lists differ, the quote is judged again by the ordinary approval
-- rule. Record in the quote's audit log that the customer was replaced by a merge."
--
-- From the `merged` timeline entry (the pattern of app.merge_credit_approvals, 022001; app.merge_move_links and
-- public.merge_records, shared ground, are not redefined), app.merge_quote_sent_customers takes every row of the entry's
-- own business that names the duplicate (contact merge: contact_id; company merge: company_id), in quote order, and:
--   * when the customer price lists agree: moves the column to the kept id and writes ONE audit entry on the quote
--     (action 'customer_merged', entity 'quotes', changes {kind, from, to}: ids only); its actor is the person who
--     merged (the merge entry's created_by), else none;
--   * otherwise leaves the row alone: it names a record that no longer exists, so app.quote_sent_customer_holds is false
--     and the deal's win is judged by the ordinary approval rule (fail closed).
-- One row per quote (primary key (organization_id, quote_id)), so moving a column never clashes.
--
-- "Customer price list" is the approvals rule itself, app.approval_customer_list (021422), judged today in the business's
-- zone (as app.quote_line_reference_price): for a contact, (contact, no company) = its own list, else its live company's;
-- for a company, (no contact, company) = its own list; only an active list valid today counts, so an inactive or expired
-- list is "no list" on both sides. Both records are live at this point (merge_records refuses a binned one, and the
-- duplicate is deleted only after the entry). The duplicate is read as it stands (a merge never writes the duplicate's own
-- row; contacts moved off a duplicate company do not change the company's own list); the kept record is read as the merge
-- left it (after the picks: a picked price list or company is the list every later approval of that customer reads).
-- Comparing one record's list (not the quote's whole customer pair) is exact for a contact merge: the pair the deal carries
-- after the merge is the same pair with only the contact replaced, and app.approval_customer_list answers a pair by the
-- contact's own list, else its company's, so two contacts with the same (contact, no company) answer give every pair the
-- same answer. For a company merge it is stricter than needed (fails closed): the two companies' own lists are compared,
-- so a quote whose contact has a list of its own is still judged again when the companies' lists differ. (Rebuilding the
-- pair is not possible there: app.merge_move_links has already moved the duplicate's contacts to the kept company.)
-- Without the plan key `price_lists` both sides count as "no list" and the row moves: app.approval_reference_price then
-- uses the catalog price whatever list a customer holds.
--
-- Locks: merge_records holds both records; the rows are taken `for update` in quote order. Only rows of the entry's own
-- business are read or written (organization_id from the entry). A person writes no `system` activity, so only the
-- server's merge entry fires this. No statement starts with drop; nothing is deleted. Safe to run twice.
-- =============================================================================

create or replace function app.merge_quote_sent_customers() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_keep   uuid;
  v_type   text;
  v_day    date;
  v_same   boolean;
  v_quote  uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  -- a merge entry names exactly the kept record; only contacts and companies are a quote's customer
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
  if not exists (select 1 from app.quote_sent_customers s
                  where s.organization_id = new.organization_id
                    and ((v_type = 'contact' and s.contact_id = v_merged)
                         or (v_type = 'company' and s.company_id = v_merged))) then
    return null;
  end if;

  -- without price_lists the approvals' reference is always the catalog (app.approval_reference_price): no list on either side
  if not coalesce(app.org_has_feature(new.organization_id, 'price_lists'), false) then
    v_same := true;
  else
    -- the approvals' day: today in the business's zone
    v_day := (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                   where o.id = new.organization_id)))::date;
    if v_type = 'contact' then
      v_same := app.approval_customer_list(new.organization_id, v_merged, null, v_day)
                is not distinct from app.approval_customer_list(new.organization_id, v_keep, null, v_day);
    else
      v_same := app.approval_customer_list(new.organization_id, null, v_merged, v_day)
                is not distinct from app.approval_customer_list(new.organization_id, null, v_keep, v_day);
    end if;
  end if;
  if not v_same then
    -- the lists differ: the row keeps naming the duplicate, so the quote's win is judged again (fail closed)
    return null;
  end if;

  for v_quote in
    select s.quote_id from app.quote_sent_customers s
     where s.organization_id = new.organization_id
       and ((v_type = 'contact' and s.contact_id = v_merged)
            or (v_type = 'company' and s.company_id = v_merged))
     order by s.quote_id
     for update
  loop
    update app.quote_sent_customers s
       set contact_id = case when v_type = 'contact' then v_keep else s.contact_id end,
           company_id = case when v_type = 'company' then v_keep else s.company_id end
     where s.organization_id = new.organization_id and s.quote_id = v_quote;
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (new.organization_id, new.created_by, 'customer_merged', 'quotes', v_quote,
            jsonb_build_object('kind', v_type, 'from', v_merged, 'to', v_keep));
  end loop;
  return null;
end;
$$;
revoke all on function app.merge_quote_sent_customers() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_quote_sent_customers after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null)
        and new.metadata ? 'merged_id')
  execute function app.merge_quote_sent_customers();
