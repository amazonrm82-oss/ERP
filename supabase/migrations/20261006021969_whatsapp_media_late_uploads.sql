-- =============================================================================
-- Wave 4 completion, item 10 (c): a WhatsApp media upload that lands after the cleanup handled its path is cleaned up
-- =============================================================================
-- WA-05's accepted gap: the worker's upload to a minted path is cut at 30 s but may keep running. When the path is released
-- (a later lease minted a new one, the row ended not stored or expired, or the row went) it goes to the orphan cleanup at
-- once (app.quote_pdf_abandon). If the nightly cleanup removes the path BEFORE the cut upload lands, its queue row is
-- deleted (public.finish_orphan_files) and the object that lands afterwards is never referenced and never removed.
--
-- * Every path a claim mints is kept in app.whatsapp_media_paths (business, path, the media row, when it was minted;
--   RLS on, no grants, cascades with the business; no job id): AFTER INSERT OR UPDATE OF upload_path trigger
--   whatsapp_media_paths_keep on app.whatsapp_media (app.whatsapp_media_paths_keep, definer, no grants; never fails the
--   claim: its own exception block, 40P01/40001/55P03 re-raised). Paths of rows that exist now are kept once by this file
--   (earlier leases' paths are not known any more).
-- * app.whatsapp_media_recheck_paths (definer, no grants), a step of app.sweep_whatsapp_media (021502's body plus one
--   call, in its own block; test 482's pin), looks once at each path minted more than 26 hours ago (a lease lasts at most
--   900 s and a cut upload ends long before; at least one nightly cleanup has run since) that is no longer the current path
--   of a pending row: when storage.objects holds an object of the bucket record-files at exactly that path and no files row
--   names it, the path goes to the orphan cleanup again through app.quote_pdf_abandon (the business's own `<org>/<uuid>`
--   path only, never one a file uses); the next nightly cleanup removes it. A stored media's path is its file's path and is
--   never queued. 500 paths a run, oldest first, rows skip locked; each path is looked at once (`rechecked_at`,
--   `requeued`). No new service-key use: the existing nightly cleanup (CLEANUP_BUCKETS, record-files) removes the object.
-- * Follow-up: rechecked rows are kept until a hand-pasted delete.
--
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

create table if not exists app.whatsapp_media_paths (
  path            text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  media_row_id    uuid not null,
  minted_at       timestamptz not null default now(),
  rechecked_at    timestamptz,
  requeued        boolean not null default false
);
create index if not exists whatsapp_media_paths_org_idx on app.whatsapp_media_paths (organization_id);
create index if not exists whatsapp_media_paths_due_idx on app.whatsapp_media_paths (minted_at) where rechecked_at is null;
alter table app.whatsapp_media_paths enable row level security;
revoke all on app.whatsapp_media_paths from public, anon, authenticated, service_role;

-- the recheck asks whether a path is still a pending row's current one
create index if not exists whatsapp_media_pending_path_idx on app.whatsapp_media (upload_path)
  where state = 'pending' and upload_path is not null;

create or replace function app.whatsapp_media_paths_keep() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  if new.upload_path is null or new.upload_path is not distinct from (case when tg_op = 'UPDATE' then old.upload_path end) then
    return null;
  end if;
  begin
    insert into app.whatsapp_media_paths (path, organization_id, media_row_id)
    values (new.upload_path, new.organization_id, new.id)
    on conflict (path) do nothing;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'whatsapp_media_paths_keep: the path of media row % was not kept (%)', new.id, v_state;
  end;
  return null;
end;
$$;
revoke all on function app.whatsapp_media_paths_keep() from public, anon, authenticated, service_role;

create or replace trigger whatsapp_media_paths_keep after insert or update of upload_path on app.whatsapp_media
  for each row execute function app.whatsapp_media_paths_keep();

-- the paths of rows that exist now (insert only)
insert into app.whatsapp_media_paths (path, organization_id, media_row_id, minted_at)
select m.upload_path, m.organization_id, m.id, m.created_at
  from app.whatsapp_media m
 where m.upload_path is not null
on conflict (path) do nothing;

create or replace function app.whatsapp_media_recheck_paths(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_path text;
  v_org uuid;
  v_requeue boolean;
  v_n integer := 0;
begin
  for v_path, v_org in
    select p.path, p.organization_id
      from app.whatsapp_media_paths p
     where p.rechecked_at is null
       and p.minted_at < now() - interval '26 hours'
       and not exists (select 1 from app.whatsapp_media m
                        where m.upload_path = p.path and m.state = 'pending' and m.upload_path is not null)
     order by p.minted_at, p.path
     limit least(greatest(coalesce(p_limit, 500), 1), 2000)
     for update of p skip locked
  loop
    v_requeue := exists (select 1 from storage.objects o where o.bucket_id = 'record-files' and o.name = v_path)
                 and not exists (select 1 from public.files f where f.storage_path = v_path);
    if v_requeue then
      perform app.quote_pdf_abandon(v_org, v_path);
      v_n := v_n + 1;
    end if;
    update app.whatsapp_media_paths p set rechecked_at = now(), requeued = v_requeue where p.path = v_path;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.whatsapp_media_recheck_paths(integer) from public, anon, authenticated, service_role;

-- 021502's body; then the recheck of released paths, in its own block (never fails the expiry)
create or replace function app.sweep_whatsapp_media() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_n integer := 0;
  v_state text;
begin
  for v_id in
    select m.id from app.whatsapp_media m
      left join app.jobs j on j.id = m.job_id
     where m.state = 'pending'
       and (j.id is null or j.status in ('done', 'dead', 'refused') or m.created_at < now() - interval '2 days')
     order by m.created_at
     limit 500
     for update of m skip locked
  loop
    perform app.whatsapp_media_end(v_id, 'expired');
    v_n := v_n + 1;
  end loop;
  -- item 10 (c): an upload that landed after the cleanup handled its path goes to the cleanup again
  begin
    perform app.whatsapp_media_recheck_paths(500);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    raise warning 'crm-whatsapp-media-sweep: the path recheck failed (%)', v_state;
  end;
  return v_n;
end;
$$;
revoke all on function app.sweep_whatsapp_media() from public, anon, authenticated, service_role;
