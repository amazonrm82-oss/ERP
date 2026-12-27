-- =============================================================================
-- PTL-02 follow-up, owner's answer (954) ב (27 December 2026): besides owners and admins, whoever records payments or
-- documents (app.can_record_payments / app.can_record_documents: owners, admins and managers by role, or the PRM-01 grants
-- record_payments / documents, minus a PRM-03 custom role's denial) makes, sees and turns off a customer's portal link, for a
-- customer they read. "The one who records payments and documents is the one who sends the customer the portal."
-- =============================================================================
-- app.portal_link_check: 021708's body with one changed condition (app.is_admin -> is_admin or either recording right). Those
-- helpers read app.role_in, which answers 'viewer' in a staff support session, so a support session still may not. The reader
-- check (app.portal_customer_readable) is unchanged; after it, a PRM-03 custom role's view scope of the customer
-- (app.my_record_scope_ok, as the definers since 021443) narrows it. public.portal_link_create / _revoke / _status are unchanged (they call it).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function app.portal_link_check(p_org uuid, p_contact uuid, p_company uuid) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (p_contact is null) = (p_company is null) then
    raise exception 'name a contact or a company' using errcode = '22023';
  end if;
  -- owner (954) ב: owners and admins, and whoever records payments or documents
  if not (coalesce(app.is_admin(p_org), false)
          or coalesce(app.can_record_payments(p_org), false)
          or coalesce(app.can_record_documents(p_org), false)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.portal_customer_readable(p_org, p_contact, p_company) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- PRM-03 (review): a custom role's view scope of the customer narrows it too, as in the definers since 021443
  if p_contact is not null and not exists (
       select 1 from public.contacts c
        where c.organization_id = p_org and c.id = p_contact
          and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_company is not null and not exists (
       select 1 from public.companies c
        where c.organization_id = p_org and c.id = p_company
          and app.my_record_scope_ok(p_org, 'company', 'view', c.owner_id, c.team_id, c.created_by, null)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app.portal_link_check(uuid, uuid, uuid) from public, anon, authenticated, service_role;
