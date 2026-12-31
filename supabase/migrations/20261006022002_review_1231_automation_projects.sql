-- =============================================================================
-- Weekly review of 31 December 2026: RVW-267 (the create_project step's mark follows its record)
-- =============================================================================
-- app.automation_projects (AUT-02 rest, 021984) kept the record as entity_type + entity_id only, with no foreign key, so a
-- merge that moved the duplicate contact's project to the kept contact (app.merge_projects, 021718) left the mark on the
-- duplicate's id: the same rule firing again on the kept contact made a second project. A record purged for good left its
-- mark (ids only) until the project itself went.
-- * Two server-only columns, contact_id and deal_id, each with a composite foreign key to its record ON DELETE CASCADE (a
--   purged record frees its marks) and a full index. They are filled from entity_type + entity_id by the BEFORE trigger
--   automation_projects_links (app.automation_projects_links, no grants) on every insert and every change of the entity, so
--   app.automation_create_project (021984) is unchanged. Existing rows are filled once here, only where the record exists
--   (an orphan mark of a record purged before this file keeps both columns empty and still goes with its project).
-- * Constraint automation_projects_record_shape: contact_id only on a contact mark and equal to entity_id, deal_id only on a
--   deal mark and equal to entity_id (empty allowed for the orphans above).
-- * A merge moves the mark (app.merge_automation_projects, trigger activities_merge_automation_projects AFTER INSERT on the
--   `merged` entry of a contact, the pattern of app.merge_projects): each of the duplicate's marks moves to the kept contact
--   under the step's own advisory lock of the rule and the kept record (021984's key), unless the kept contact already has a
--   mark of that rule; such a mark stays on the duplicate and cascades with it. Deals are never merged. Never fails the merge:
--   its own exception block, 40P01/40001/55P03 re-raised.
-- The foreign keys and the check are added NOT VALID here and validated in the next file (RVW-136).
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

alter table app.automation_projects add column if not exists contact_id uuid;
alter table app.automation_projects add column if not exists deal_id uuid;

create index if not exists automation_projects_contact_idx on app.automation_projects (organization_id, contact_id);
create index if not exists automation_projects_deal_idx on app.automation_projects (organization_id, deal_id);

-- the existing marks, only where the record still exists (filled before the constraints are added; orphans keep null columns)
update app.automation_projects a set contact_id = a.entity_id
 where a.entity_type = 'contact' and a.contact_id is null
   and exists (select 1 from public.contacts c where c.organization_id = a.organization_id and c.id = a.entity_id);
update app.automation_projects a set deal_id = a.entity_id
 where a.entity_type = 'deal' and a.deal_id is null
   and exists (select 1 from public.deals d where d.organization_id = a.organization_id and d.id = a.entity_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'automation_projects_contact_fk') then
    alter table app.automation_projects add constraint automation_projects_contact_fk foreign key (organization_id, contact_id)
      references public.contacts (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'automation_projects_deal_fk') then
    alter table app.automation_projects add constraint automation_projects_deal_fk foreign key (organization_id, deal_id)
      references public.deals (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'automation_projects_record_shape') then
    alter table app.automation_projects add constraint automation_projects_record_shape check (
      (entity_type = 'contact' and deal_id is null and (contact_id is null or contact_id = entity_id))
      or (entity_type = 'deal' and contact_id is null and (deal_id is null or deal_id = entity_id))) not valid;
  end if;
end;
$$;

-- the record columns follow the entity on every write (021984's insert is unchanged)
create or replace function app.automation_projects_links() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.contact_id := case when new.entity_type = 'contact' then new.entity_id end;
  new.deal_id := case when new.entity_type = 'deal' then new.entity_id end;
  return new;
end;
$$;
revoke all on function app.automation_projects_links() from public, anon, authenticated, service_role;

create or replace trigger automation_projects_links before insert or update of entity_type, entity_id on app.automation_projects
  for each row execute function app.automation_projects_links();

-- a merge moves the duplicate contact's marks to the kept contact (no grants)
create or replace function app.merge_automation_projects() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_mark record;
  v_state text;
begin
  if coalesce(new.metadata ->> 'merged_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.contact_id is null or v_merged = new.contact_id then
    return null;
  end if;
  begin
    for v_mark in
      select a.automation_id from app.automation_projects a
       where a.organization_id = new.organization_id and a.entity_type = 'contact' and a.entity_id = v_merged
       order by a.automation_id
    loop
      -- the step's own lock of the rule and the record (021984), so a run on the kept contact cannot make a second mark
      perform pg_advisory_xact_lock(hashtextextended('automation_create_project:' || v_mark.automation_id::text || ':'
                                                     || new.contact_id::text, 0));
      update app.automation_projects a set entity_id = new.contact_id
       where a.organization_id = new.organization_id and a.automation_id = v_mark.automation_id
         and a.entity_type = 'contact' and a.entity_id = v_merged
         and not exists (select 1 from app.automation_projects k
                          where k.organization_id = new.organization_id and k.automation_id = v_mark.automation_id
                            and k.entity_type = 'contact' and k.entity_id = new.contact_id);
    end loop;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'merge_automation_projects: the marks of business % were not moved (%)', new.organization_id, v_state;
  end;
  return null;
end;
$$;
revoke all on function app.merge_automation_projects() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_automation_projects after insert on public.activities
  for each row
  when (new.type = 'system' and new.contact_id is not null and new.metadata ? 'merged_id')
  execute function app.merge_automation_projects();
