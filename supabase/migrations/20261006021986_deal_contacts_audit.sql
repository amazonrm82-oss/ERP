-- =============================================================================
-- CON-03 follow-up: a contact added to, removed from or re-roled on a deal is audited
-- =============================================================================
-- public.deal_contacts had no audit trigger, so who added or removed a deal's contact (or
-- changed their role) left no trace. Now each change is written to the audit log as a change
-- of the DEAL (the CON-05 / CON-06 pattern: a link is logged as a change of the record it
-- belongs to):
--   added:          {deal_contact: {old: null, new: <contact id>}} (+ deal_contact_role new)
--   removed:        {deal_contact: {old: <contact id>, new: null}} (+ deal_contact_role old)
--   contact moved:  {deal_contact: {old: <id>, new: <id>}} (a merge moving the link)
--   role changed:   {deal_contact_role: {old: <role>, new: <role>}, deal_contact: {old: <id>, new: <id>}}
--                   (the same id on both sides, so the history names whose role changed; never the key
--                   contact_id, which erasure readers take as "the deal's contact changed")
-- Only ids and the business's role names are stored, never the contact's name: the history
-- screen resolves an id to a name when it is read, under the reader's own rights, so a
-- contact's privacy erasure leaves nothing of the person in the deal's entries (a purged
-- contact's id names nobody).
-- Nothing is written when the change comes with the business's, the deal's or the contact's
-- own removal (purge, merge cascade): their own entries cover it, and a cascade never fails here.
-- Every statement is safe to run twice.

-- the role's name as the business calls it: the list role, else the list role holding the old code
create or replace function app.deal_contact_role_phrase(p_org uuid, p_role_id uuid, p_role text) returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select r.name from public.deal_contact_roles r where r.organization_id = p_org and r.id = p_role_id),
    (select r.name from public.deal_contact_roles r where r.organization_id = p_org and p_role is not null and r.key = p_role));
$$;
revoke all on function app.deal_contact_role_phrase(uuid, uuid, text) from public, anon, authenticated;

create or replace function app.audit_deal_contact() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_deal uuid;
  v_old_role text;
  v_new_role text;
  v_changes jsonb := '{}'::jsonb;
begin
  if tg_op = 'DELETE' then
    v_org := old.organization_id; v_deal := old.deal_id;
  else
    v_org := new.organization_id; v_deal := new.deal_id;
  end if;
  -- gone together with the business, the deal or the contact: their own entries cover it
  if not app.org_exists(v_org)
     or not exists (select 1 from public.deals d where d.organization_id = v_org and d.id = v_deal) then
    return null;
  end if;
  if tg_op = 'DELETE'
     and not exists (select 1 from public.contacts c where c.organization_id = v_org and c.id = old.contact_id) then
    return null;
  end if;

  if tg_op <> 'INSERT' then
    v_old_role := app.deal_contact_role_phrase(v_org, old.role_id, old.role);
  end if;
  if tg_op <> 'DELETE' then
    v_new_role := app.deal_contact_role_phrase(v_org, new.role_id, new.role);
  end if;

  if tg_op = 'INSERT' then
    v_changes := jsonb_build_object('deal_contact', jsonb_build_object('old', null, 'new', new.contact_id));
  elsif tg_op = 'DELETE' then
    v_changes := jsonb_build_object('deal_contact', jsonb_build_object('old', old.contact_id, 'new', null));
  elsif new.contact_id is distinct from old.contact_id then
    v_changes := jsonb_build_object('deal_contact', jsonb_build_object('old', old.contact_id, 'new', new.contact_id));
  else
    v_changes := jsonb_build_object('deal_contact', jsonb_build_object('old', old.contact_id, 'new', new.contact_id));
  end if;
  if v_old_role is distinct from v_new_role then
    v_changes := v_changes || jsonb_build_object('deal_contact_role',
      jsonb_build_object('old', to_jsonb(v_old_role), 'new', to_jsonb(v_new_role)));
  end if;
  -- an update that changed neither the contact nor the role's name logs nothing
  if tg_op = 'UPDATE' and new.contact_id is not distinct from old.contact_id and not v_changes ? 'deal_contact_role' then
    return null;
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_org, auth.uid(), 'update', 'deals', v_deal, v_changes);
  return null;
end;
$$;
revoke all on function app.audit_deal_contact() from public, anon, authenticated;

create or replace trigger deal_contacts_audit after insert or update or delete on public.deal_contacts
  for each row execute function app.audit_deal_contact();
