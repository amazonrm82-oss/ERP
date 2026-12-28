-- =============================================================================
-- PRM-03 follow-up (wave 4 completion round, backlog item 4): followers copied by a conversion or moved by a merge
-- =============================================================================
-- A custom role (PRM-03) and a sales process rule (PRM-04) only narrow. Two follower paths still judged only the built-in
-- read rule (app.user_can_read_record):
-- * app.convert_followers (011200's body; trigger leads_convert_followers): a lead's follower is added to the new contact
--   only while their custom role's view scope covers it, and to the new deal only while their view scope covers it and
--   the deal's sales process rule does not hide it from them (app.user_role_scope_covers, app.user_pipeline_hidden, as
--   app.notify_followers_of_change asks since 021636).
-- * app.merge_move_links (020655's body): a duplicate's follower moves to the kept lead, contact or company only while
--   their custom role's view scope covers the kept record; otherwise the row stays and goes with the duplicate (as an
--   unreadable one did). A merge has no deal type, so no pipeline rule applies.
-- Owners and admins are never narrowed (both helpers answer true / false for them). Every statement is safe to run twice.

create or replace function app.convert_followers() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_pipeline uuid;
begin
  if old.converted_at is not null or new.converted_at is null then
    return null;
  end if;
  -- most leads have no followers: nothing else to look up
  if not exists (select 1 from public.record_followers f
                  where f.organization_id = new.organization_id and f.lead_id = new.id) then
    return null;
  end if;

  if new.converted_contact_id is not null then
    select c.owner_id, c.team_id into v_owner, v_team
      from public.contacts c
     where c.organization_id = new.organization_id and c.id = new.converted_contact_id
       and c.deleted_at is null;
    if found then
      insert into public.record_followers (organization_id, user_id, contact_id)
      select f.organization_id, f.user_id, new.converted_contact_id
        from public.record_followers f
       where f.organization_id = new.organization_id and f.lead_id = new.id
         and app.user_can_read_record(new.organization_id, f.user_id, v_owner, v_team)
         -- PRM-03 (follow-up, 021991): nor a follower whose custom role's view scope hides the contact
         and app.user_role_scope_covers(new.organization_id, f.user_id, 'contact', 'view', v_owner, v_team, null)
      on conflict on constraint record_followers_once do nothing;
    end if;
  end if;

  if new.converted_deal_id is not null then
    select d.owner_id, d.team_id, d.pipeline_id into v_owner, v_team, v_pipeline
      from public.deals d
     where d.organization_id = new.organization_id and d.id = new.converted_deal_id
       and d.deleted_at is null;
    if found then
      insert into public.record_followers (organization_id, user_id, deal_id)
      select f.organization_id, f.user_id, new.converted_deal_id
        from public.record_followers f
       where f.organization_id = new.organization_id and f.lead_id = new.id
         and app.user_can_read_record(new.organization_id, f.user_id, v_owner, v_team)
         -- PRM-03 / PRM-04 (follow-up, 021991): nor one whose custom role or the deal's sales process rule hides it
         and app.user_role_scope_covers(new.organization_id, f.user_id, 'deal', 'view', v_owner, v_team, null)
         and not app.user_pipeline_hidden(new.organization_id, f.user_id, v_pipeline)
      on conflict on constraint record_followers_once do nothing;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function app.convert_followers() from public, anon, authenticated;

create or replace function app.merge_move_links(p_org uuid, p_type text, p_keep uuid, p_merge uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_col text := p_type || '_id';
  v_owner uuid;
  v_team uuid;
  v_server text;
begin
  execute format('update public.activities set %1$I = $1 where organization_id = $2 and %1$I = $3', v_col) using p_keep, p_org, p_merge;
  execute format('update public.tasks set %1$I = $1 where organization_id = $2 and %1$I = $3', v_col) using p_keep, p_org, p_merge;
  execute format('update public.files set %1$I = $1 where organization_id = $2 and %1$I = $3', v_col) using p_keep, p_org, p_merge;
  execute format('update public.meetings set %1$I = $1 where organization_id = $2 and %1$I = $3', v_col) using p_keep, p_org, p_merge;
  update public.notifications set entity_id = p_keep where organization_id = p_org and entity_id = p_merge;
  -- CNS-01: the duplicate's consent history goes to the kept record (time and seq kept;
  -- the guard lets the link move and subject_id follows)
  if p_type in ('lead', 'contact') then
    execute format('update public.consents set %1$I = $1 where organization_id = $2 and %1$I = $3', v_col) using p_keep, p_org, p_merge;
  end if;
  -- followers who may read the kept record, one row per user; a row that would
  -- clash, or whose user may not read the kept record, stays and goes with the duplicate
  -- PRM-03 (follow-up, 021991): nor a follower whose custom role's view scope hides the kept record
  execute format('select owner_id, team_id from public.%I where organization_id = $1 and id = $2',
                 case p_type when 'lead' then 'leads' when 'contact' then 'contacts' else 'companies' end)
    into v_owner, v_team using p_org, p_keep;
  execute format(
    'update public.record_followers f set %1$I = $1
      where f.organization_id = $2 and f.%1$I = $3
        and app.user_can_read_record($2, f.user_id, $4, $5)
        and app.user_role_scope_covers($2, f.user_id, $6, ''view'', $4, $5, null)
        and not exists (select 1 from public.record_followers k
                         where k.organization_id = $2 and k.user_id = f.user_id and k.%1$I = $1)', v_col)
    using p_keep, p_org, p_merge, v_owner, v_team, p_type;

  if p_type = 'lead' then
    update public.form_submissions set lead_id = p_keep where organization_id = p_org and lead_id = p_merge;
    -- LEAD-05: a call-back the duplicate asked for counts for the kept lead (one mark,
    -- the earliest time); the duplicate's own mark goes with it by cascade
    insert into app.lead_callback_requests as k (organization_id, lead_id, requested_at)
    select c.organization_id, p_keep, c.requested_at
      from app.lead_callback_requests c
     where c.organization_id = p_org and c.lead_id = p_merge
    on conflict (organization_id, lead_id) do update
      set requested_at = least(k.requested_at, excluded.requested_at);
    perform app.lead_score_write(p_org, p_keep);
  elsif p_type = 'contact' then
    update public.deals set contact_id = p_keep where organization_id = p_org and contact_id = p_merge;
    -- one row per deal: a row that would clash stays and goes with the duplicate
    update public.deal_contacts dc set contact_id = p_keep
     where dc.organization_id = p_org and dc.contact_id = p_merge
       and not exists (select 1 from public.deal_contacts k where k.deal_id = dc.deal_id and k.contact_id = p_keep);
    update public.leads set converted_contact_id = p_keep where organization_id = p_org and converted_contact_id = p_merge;
    perform app.merge_contact_channels_move(p_org, p_keep, p_merge);
    -- QUO-01: its quotes (they would go with the duplicate by cascade)
    update public.quotes set contact_id = p_keep where organization_id = p_org and contact_id = p_merge;
  elsif p_type = 'company' then
    update public.contacts set company_id = p_keep where organization_id = p_org and company_id = p_merge;
    update public.deals set company_id = p_keep where organization_id = p_org and company_id = p_merge;
    update public.leads set converted_company_id = p_keep where organization_id = p_org and converted_company_id = p_merge;
    update public.companies set parent_company_id = case when id = p_keep then null else p_keep end
     where organization_id = p_org and parent_company_id = p_merge;
    -- QUO-01: its quotes
    update public.quotes set company_id = p_keep where organization_id = p_org and company_id = p_merge;
  end if;

  -- ORD-01: its orders (moved here from the `merged` entry's trigger app.merge_orders, 020570). A numbered order is
  -- frozen for a person; this is a server move, so app.order_server is on for these updates only and then put back.
  -- A lead has no orders.
  if p_type in ('contact', 'company') then
    v_server := current_setting('app.order_server', true);
    perform set_config('app.order_server', 'on', true);
    if p_type = 'contact' then
      update public.orders set contact_id = p_keep where organization_id = p_org and contact_id = p_merge;
      update public.orders set delivery_contact_id = p_keep where organization_id = p_org and delivery_contact_id = p_merge;
    else
      update public.orders set company_id = p_keep where organization_id = p_org and company_id = p_merge;
    end if;
    perform set_config('app.order_server', coalesce(v_server, ''), true);
  end if;

  -- DOC-01 / PAY-01: a contact's accounting documents and payments (moved here from the `merged` entry's triggers
  -- app.merge_accounting_documents, 020630, and app.merge_payments, 020635). Their facts are frozen for a person; this is
  -- a server move of the contact link alone, so each table's server switch is on for its update only and then put back.
  -- A document or payment belongs to a deal and/or a contact, so a lead or company merge moves none; their files follow
  -- them (a file's subject is the document or payment itself).
  if p_type = 'contact' then
    v_server := current_setting('app.document_server', true);
    perform set_config('app.document_server', 'on', true);
    update public.accounting_documents set contact_id = p_keep where organization_id = p_org and contact_id = p_merge;
    perform set_config('app.document_server', coalesce(v_server, ''), true);
    v_server := current_setting('app.payment_server', true);
    perform set_config('app.payment_server', 'on', true);
    update public.payments set contact_id = p_keep where organization_id = p_org and contact_id = p_merge;
    perform set_config('app.payment_server', coalesce(v_server, ''), true);
  end if;
end;
$$;
revoke all on function app.merge_move_links(uuid, text, uuid, uuid) from public, anon, authenticated;
