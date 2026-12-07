-- =============================================================================
-- Weekly review of 7 December 2026: RVW-158, RVW-159, RVW-162 (note), RVW-163, RVW-164 (record sharing and custom roles)
-- =============================================================================
-- RVW-158 (medium): a REC-12 share now reaches the record's child rows, as 021442's header promised. A view share reads
-- the deal's lines (deal_lines_select asked app.can_read_record itself, so a viewer through a share saw a card without
-- lines; deal_contacts, contact_channels and contact_companies read their record under RLS and already followed the
-- share). An edit share writes the deal's lines and contacts (deal_lines, deal_contacts), the contact's further phones
-- and emails (contact_channels) and company links (contact_companies), and makes quotes and orders on the shared deal,
-- contact or company (app.quote_editable, app.order_editable: their quotes, lines, payment steps and RPCs). Every policy
-- adds the share set behind the cheap first question, exactly as 021442's record policies do:
--   (select app.my_shares_any()) and (org, id) in (select ... from app.my_shares(object, level))
-- PRM-03's RESTRICTIVE *_role_limit policies on the child tables and PRM-04's pipeline rules still AND with them (the
-- deals and contacts read inside the policies are read under the caller's RLS, so a pipeline the caller may not see
-- hides its lines), and app.quote_editable / app.order_editable keep app.my_record_edit_ok; so a share still never passes
-- a custom role or a pipeline rule. Tasks are still not shared (021442).
-- Lead's decision (review F5): an edit share may also remove child rows (deal lines, deal contacts, further phones and
-- emails, company links, draft quotes and orders), because that is editing the record; deleting the record itself or
-- moving it to the bin stays refused (record_share_guard, the record's own delete policies). The share window says so.
-- RVW-159 (medium): app.record_view_write (021416's body) also logs a view through a share, judged by
-- app.my_record_scope_ok, so a custom role still hides what it hides.
-- RVW-162 (low, behaviour unchanged, pending an owner question): a VIEW share is not read-only. Like a custom role whose
-- edit is "none", the member may still add notes and log calls (activities_insert), upload files (files_insert) and open
-- tasks on the shared record, because those ask only app.can_write and that the record is read. The share window says so.
-- RVW-163 (low): a lead's shares follow its conversion (trigger leads_convert_shares, modelled on app.convert_followers):
-- each live share of an active member who may see the new contact or deal (not an owner or admin, not the record's owner,
-- not the converter; their custom role and, for a deal, its pipeline rule) is copied to it, same level and last day (an
-- edit share of a member who became a viewer is copied as a view share), named for the same sharer; nothing is copied
-- without the record_sharing key; a share over the guard's caps (2,000 a business, 50 a record, judged here under the
-- guard's lock, review F3) or one the guard refuses is skipped, and the conversion never fails. Only records this
-- conversion made (created in this transaction, the rule of app.convert_company_price_list) get copies, so a merge that
-- carries a duplicate's older conversion onto the kept lead copies nothing (review F4). The copy
-- tells the member like any new share (record_shared). A share also counts as work on an imported record
-- (app.import_record_worked, 021394's body), so undoing an import keeps a record someone shared.
-- RVW-164 (low): app.punch_card_contact_ok (021164's body) also asks the caller's custom-role view scope
-- (app.my_record_scope_ok), so punch_card_recipient_options names no contact the caller's role hides.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.


-- deal_lines: 018500's policies; the select rule adds the deal's view share, the write rules its edit share
alter policy deal_lines_select on public.deal_lines
  using (exists (select 1 from public.deals d
                 where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id
                   and (app.can_read_record(d.organization_id, d.owner_id, d.team_id)
                        or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'view') s)))));
alter policy deal_lines_insert on public.deal_lines
  with check (exists (select 1 from public.deals d
                 where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id
                   and d.deleted_at is null
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))));
alter policy deal_lines_update on public.deal_lines
  using (exists (select 1 from public.deals d
                 where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id
                   and d.deleted_at is null
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))))
  with check (exists (select 1 from public.deals d
                 where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id
                   and d.deleted_at is null
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))));
alter policy deal_lines_delete on public.deal_lines
  using (exists (select 1 from public.deals d
                 where d.organization_id = deal_lines.organization_id and d.id = deal_lines.deal_id
                   and d.deleted_at is null
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))));

-- deal_contacts: 011100's insert (the live contact kept) and 000400's update and delete, plus the deal's edit share
alter policy deal_contacts_insert on public.deal_contacts
  with check (
    exists (select 1 from public.deals d
                 where d.id = deal_contacts.deal_id
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s))))
    and exists (
      select 1 from public.contacts c
      where c.id = deal_contacts.contact_id
        and c.deleted_at is null));
alter policy deal_contacts_update on public.deal_contacts
  using (exists (select 1 from public.deals d
                 where d.id = deal_contacts.deal_id
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))))
  with check (exists (select 1 from public.deals d
                 where d.id = deal_contacts.deal_id
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))));
alter policy deal_contacts_delete on public.deal_contacts
  using (exists (select 1 from public.deals d
                 where d.id = deal_contacts.deal_id
                   and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
                  or ((select app.my_shares_any()) and (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))));

-- contact_channels: 010800's policies plus the contact's edit share
alter policy contact_channels_insert on public.contact_channels
  with check (app.can_write(organization_id)
              and exists (select 1 from public.contacts c
                 where c.organization_id = contact_channels.organization_id and c.id = contact_channels.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s)))));
alter policy contact_channels_update on public.contact_channels
  using (app.can_write(organization_id)
         and exists (select 1 from public.contacts c
                 where c.organization_id = contact_channels.organization_id and c.id = contact_channels.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s)))))
  with check (app.can_write(organization_id)
              and exists (select 1 from public.contacts c
                 where c.organization_id = contact_channels.organization_id and c.id = contact_channels.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s)))));
alter policy contact_channels_delete on public.contact_channels
  using (app.can_write(organization_id)
         and exists (select 1 from public.contacts c
                 where c.organization_id = contact_channels.organization_id and c.id = contact_channels.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s)))));

-- contact_companies: 020070's policies plus the contact's edit share (the company stays one the caller reads)
alter policy contact_companies_insert on public.contact_companies
  with check (app.can_write(organization_id)
              and exists (select 1 from public.contacts c
                 where c.organization_id = contact_companies.organization_id and c.id = contact_companies.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s))))
              and exists (select 1 from public.companies co
                 where co.organization_id = contact_companies.organization_id and co.id = contact_companies.company_id
                   and co.deleted_at is null));
alter policy contact_companies_update on public.contact_companies
  using (app.can_write(organization_id)
         and exists (select 1 from public.contacts c
                 where c.organization_id = contact_companies.organization_id and c.id = contact_companies.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s))))
         and exists (select 1 from public.companies co
                 where co.organization_id = contact_companies.organization_id and co.id = contact_companies.company_id))
  with check (app.can_write(organization_id)
              and exists (select 1 from public.contacts c
                 where c.organization_id = contact_companies.organization_id and c.id = contact_companies.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s)))));
alter policy contact_companies_delete on public.contact_companies
  using (app.can_write(organization_id)
         and exists (select 1 from public.contacts c
                 where c.organization_id = contact_companies.organization_id and c.id = contact_companies.contact_id
                   and c.deleted_at is null
                   and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
                  or ((select app.my_shares_any()) and (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('contact', 'edit') s))))
         and exists (select 1 from public.companies co
                 where co.organization_id = contact_companies.organization_id and co.id = contact_companies.company_id));


-- 021443's body; RVW-158: a deal or contact shared with the caller to edit (marked)
CREATE OR REPLACE FUNCTION app.quote_editable(p_org uuid, p_deal uuid, p_contact uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_deal is not null then exists (
      select 1 from public.deals d
       where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null
         -- RVW-158: or the deal is shared with the caller to edit (REC-12)
         and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
              or (app.my_shares_any()
                  and exists (select 1 from app.my_shares('deal', 'edit') s where s.organization_id = d.organization_id and s.id = d.id)))
         and app.my_record_edit_ok(d.organization_id, 'deal', d.owner_id, d.team_id, d.created_by, d.pipeline_id))
    when p_contact is not null then exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
         -- RVW-158: or the contact is shared with the caller to edit (REC-12)
         and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
              or (app.my_shares_any()
                  and exists (select 1 from app.my_shares('contact', 'edit') s where s.organization_id = c.organization_id and s.id = c.id)))
         and app.my_record_edit_ok(c.organization_id, 'contact', c.owner_id, c.team_id, c.created_by, null))
    else false
  end;
$function$;


-- 021443's body; RVW-158: a company shared with the caller to edit (marked; a deal or contact goes through app.quote_editable)
CREATE OR REPLACE FUNCTION app.order_editable(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_deal is not null or p_contact is not null then app.quote_editable(p_org, p_deal, p_contact)
    when p_company is not null then exists (
      select 1 from public.companies c
       where c.organization_id = p_org and c.id = p_company and c.deleted_at is null
         -- RVW-158: or the company is shared with the caller to edit (REC-12)
         and (app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
              or (app.my_shares_any()
                  and exists (select 1 from app.my_shares('company', 'edit') s where s.organization_id = c.organization_id and s.id = c.id)))
         and app.my_record_edit_ok(c.organization_id, 'company', c.owner_id, c.team_id, c.created_by, null))
    else false
  end;
$function$;


-- 021416's body; RVW-159: a view through a share (marked)
create or replace function app.record_view_write(p_org uuid, p_type text, p_id uuid, p_kind text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_hour timestamptz := date_trunc('hour', now(), 'UTC');
  v_support boolean;
  v_owner uuid;
  v_team uuid;
  v_found boolean := false;
  -- RVW-159: the creator and the deal's pipeline, for the custom-role scope of a view through a share
  v_creator uuid;
  v_pipeline uuid;
begin
  if v_user is null or p_org is null or p_id is null
     or p_type not in ('lead', 'contact', 'company', 'deal') or p_kind not in ('card', 'file') then
    return false;
  end if;
  if app.role_in(p_org) is null or not app.org_sensitive_mode(p_org) then
    return false;
  end if;

  -- the caller reads the record: the rule of its select policy, on the row read by primary key
  if p_type = 'lead' then
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found from public.leads r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'contact' then
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found from public.contacts r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'company' then
    select r.owner_id, r.team_id, r.created_by, true into v_owner, v_team, v_creator, v_found from public.companies r where r.organization_id = p_org and r.id = p_id;
  else
    select r.owner_id, r.team_id, r.created_by, r.pipeline_id, true into v_owner, v_team, v_creator, v_pipeline, v_found from public.deals r where r.organization_id = p_org and r.id = p_id;
  end if;
  if not coalesce(v_found, false) then
    return false;
  end if;
  if not (coalesce(app.can_read_record(p_org, v_owner, v_team), false)
          or exists (select 1 from app.deputy_readable(p_type) d where d.organization_id = p_org and d.id = p_id)
          or (p_type = 'lead' and coalesce(app.unowned_lead_visible(p_org, p_id), false))
          -- RVW-159: a view through a share (REC-12), which never passes the caller's custom role or pipeline rule
          or (coalesce(app.my_shares_any(), false)
              and exists (select 1 from app.my_shares(p_type, 'view') s where s.organization_id = p_org and s.id = p_id)
              and coalesce(app.my_record_scope_ok(p_org, p_type, 'view', v_owner, v_team, v_creator, v_pipeline), false))) then
    return false;
  end if;

  v_support := app.membership_role(p_org) is null and coalesce(app.support_session(p_org), false);

  -- a record already counted this hour: one more view on its row
  update public.record_views v
     set views = v.views + 1, last_at = now()
   where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind = p_kind
     and v.entity_type = p_type and v.entity_id = p_id;
  if found then
    return true;
  end if;

  if (select count(*) from public.record_views v
       where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind <> 'over_cap')
     >= app.record_view_hour_cap() then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
    values (p_org, v_user, null, null, 'over_cap', v_hour, v_support)
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + 1, last_at = now();
    return true;
  end if;

  insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
  values (p_org, v_user, p_type, p_id, p_kind, v_hour, v_support)
  on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
    do update set views = v.views + 1, last_at = now();
  return true;
end;
$$;


-- 021164's body; RVW-164: the caller's custom-role view scope (marked)
create or replace function app.punch_card_contact_ok(p_org uuid, p_contact uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.contacts c
                  where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
                    and app.can_read_record(p_org, c.owner_id, c.team_id)
                    -- RVW-164: the caller's custom role must let them see the contact (PRM-03)
                    and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null))
$$;


-- 021394's body; RVW-163: a share is work (marked)
CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)
         -- RVW-163 (REC-12): shared with a member (an import shares nothing)
         or exists (select 1 from public.record_shares x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id);
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$

;


-- ----------------------------------------------------------------------------
-- RVW-163: a lead's shares follow its conversion (app.convert_followers' pattern)
-- ----------------------------------------------------------------------------
-- Copies the lead's live shares onto one new record (p_object contact | deal). Never raises over a share.
create or replace function app.convert_share_copy(p_org uuid, p_lead uuid, p_object text, p_record uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_pipeline uuid;
  v_found boolean := false;
  v_share record;
  v_today date := app.org_zone_today(p_org);
begin
  if p_record is null then
    return;
  end if;
  if p_object = 'contact' then
    select c.owner_id, c.team_id, c.created_by, true into v_owner, v_team, v_creator, v_found
      from public.contacts c where c.organization_id = p_org and c.id = p_record and c.deleted_at is null
       -- review F4: only a record this conversion made (a merge carrying an older conversion copies nothing)
       and c.created_at = now();
  else
    select d.owner_id, d.team_id, d.created_by, d.pipeline_id, true into v_owner, v_team, v_creator, v_pipeline, v_found
      from public.deals d where d.organization_id = p_org and d.id = p_record and d.deleted_at is null
       and d.created_at = now();
  end if;
  if not coalesce(v_found, false) then
    return;
  end if;
  for v_share in
    select s.user_id, s.level, s.ends_on, s.created_by, m.role as member_role
      from public.record_shares s
      join public.memberships m on m.organization_id = s.organization_id and m.user_id = s.user_id
     where s.organization_id = p_org and s.lead_id = p_lead
       and (s.ends_on is null or s.ends_on >= v_today)
       and m.status = 'active' and m.role not in ('owner', 'admin')
       and s.user_id is distinct from v_owner
       and s.user_id is distinct from auth.uid()
       and app.user_role_scope_covers(p_org, s.user_id, p_object, 'view', v_owner, v_team, v_creator)
       and (p_object <> 'deal' or not app.user_pipeline_hidden(p_org, s.user_id, v_pipeline))
     order by s.created_at, s.id
  loop
    -- review F3: the guard's caps (2,000 a business, 50 a record) under its own lock, also for a conversion by a plain
    -- member or without a session, where the guard returns early; a share over a cap is not copied
    perform pg_advisory_xact_lock(hashtextextended('record_shares:' || p_org::text, 0));
    continue when (select count(*) from public.record_shares s where s.organization_id = p_org) >= 2000
               or (select count(*) from public.record_shares s
                    where s.organization_id = p_org and coalesce(s.lead_id, s.contact_id, s.company_id, s.deal_id) = p_record) >= 50;
    begin
      insert into public.record_shares (organization_id, contact_id, deal_id, user_id, level, ends_on, created_by)
      values (p_org,
              case when p_object = 'contact' then p_record end,
              case when p_object = 'deal' then p_record end,
              v_share.user_id,
              case when v_share.level = 'edit' and v_share.member_role = 'viewer' then 'view' else v_share.level end,
              v_share.ends_on, v_share.created_by)
      on conflict (organization_id, user_id, coalesce(lead_id, contact_id, company_id, deal_id)) do nothing;
    exception when sqlstate 'P0001' then
      -- a cap (record_shares:max | record_max) or another guard refusal: this share is not copied
      null;
    end;
  end loop;
end;
$$;
revoke all on function app.convert_share_copy(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

create or replace function app.convert_shares() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.converted_at is not null or new.converted_at is null then
    return null;
  end if;
  -- most leads are shared with nobody: nothing else to look up
  if not exists (select 1 from public.record_shares s where s.organization_id = new.organization_id and s.lead_id = new.id) then
    return null;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'record_sharing'), false) then
    return null;
  end if;
  perform app.convert_share_copy(new.organization_id, new.id, 'contact', new.converted_contact_id);
  perform app.convert_share_copy(new.organization_id, new.id, 'deal', new.converted_deal_id);
  return null;
end;
$$;
revoke all on function app.convert_shares() from public, anon, authenticated, service_role;

create or replace trigger leads_convert_shares after update of converted_at on public.leads
  for each row
  when (old.converted_at is null and new.converted_at is not null)
  execute function app.convert_shares();
