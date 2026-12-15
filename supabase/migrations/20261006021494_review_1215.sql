-- Weekly review 2026-12-15 (RVW-196). Safe to run twice: create or replace only, grants restated as they were.
--
-- RVW-196: a merge whose kept lead is converted (already, or by the duplicate's conversion copied in the same merge,
--   020560's order: conversion first, then the `merged` entry) sends the duplicate's messages and WhatsApp texts to the
--   kept lead's contact, as app.merge_library_links does (021268); else to the kept lead as before. Bodies: 021152's
--   app.merge_messages and 021490's app.merge_whatsapp_messages plus that branch.

-- ----------------------------------------------------------------------------
-- RVW-196: merges reach the kept lead's contact
-- ----------------------------------------------------------------------------
create or replace function app.merge_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_contact uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null and v_merged <> new.lead_id then
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.messages m set contact_id = v_contact, lead_id = null
       where m.organization_id = new.organization_id and m.lead_id = v_merged;
    else
      update public.messages m set lead_id = new.lead_id
       where m.organization_id = new.organization_id and m.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.messages m set contact_id = new.contact_id
     where m.organization_id = new.organization_id and m.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_messages() from public, anon, authenticated, service_role;

create or replace function app.merge_whatsapp_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_contact uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null and v_merged <> new.lead_id then
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.whatsapp_messages w set contact_id = v_contact, lead_id = null
       where w.organization_id = new.organization_id and w.lead_id = v_merged;
    else
      update public.whatsapp_messages w set lead_id = new.lead_id
       where w.organization_id = new.organization_id and w.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.whatsapp_messages w set contact_id = new.contact_id
     where w.organization_id = new.organization_id and w.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_whatsapp_messages() from public, anon, authenticated, service_role;

