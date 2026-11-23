-- =============================================================================
-- DOC-15 part 3, first half (owner, 18 November 2026, answers (413) ג and (414) א): several live customer links per accounting
-- document, so the link our email carries (the next migration, document_message_send) never ends a link a person already
-- sent by WhatsApp. Lead's choice, by analogy with the owner's answer (385) ב for quotes (20261006021285_quote_links_many.sql).
-- =============================================================================
-- * app.document_link_tokens (schema app, RLS on, no grants, so a token's hash is never selectable): one row per link issued,
--   the SHA-256 of the token only, how it was made (made_by: 'screen' = the documents card's button, 'message' = an email of
--   our system, 'migrated' = the one live link a document had before), the job of a message, who made it and when, and
--   revoked_at. It goes with its document (cascade).
-- * app.document_links stays ONE row per document: its token_hash is the newest live link's hash and is null exactly while the
--   document has no live link (app.document_link_usable, public.document_link_status and public.document_links_existing read it
--   unchanged), and its 120 views per 10 minutes are counted per DOCUMENT across all its links. The per-sender limit is
--   unchanged (scoped to the document's row).
-- * app.document_link_token_issue (no grants) issues a link for public.document_link_create (the card) and for the email
--   composer (app.document_message_link_issue, next migration): it ADDS a link, one per send; up to 10 links work at once.
--   Issuing an 11th revokes the OLDEST live link, whoever made it, and never the link just issued (owner (456) א, 23 November
--   2026). Lock order everywhere: the document's app.document_links row, then its tokens.
-- * public.document_link_revoke ends every live link of the document; public.document_link_status also answers `live` (the
--   count). A privacy erasure (trigger audit_log_document_link_erase) ends every live link too.
-- * The token lookup (app.document_link_take, shared by public.document_public and public.document_public_file) finds the token
--   among the document's live links, then reads the document's row as before; the "not found" rule is identical.
--   public.link_preview_public reads no document link, so it is unchanged.
-- * Existing rows: the one live link of each document is copied into app.document_link_tokens (made_by 'migrated'); nothing is
--   removed or rewritten.
-- Every statement is safe to run twice. No drops, no row removal.

create table if not exists app.document_link_tokens (
  id              uuid primary key default gen_random_uuid(),
  -- the order links were issued in, never tied (two issues in one transaction share now())
  seq             bigint generated always as identity,
  organization_id uuid not null,
  document_id     uuid not null,
  token_hash      text not null unique,
  made_by         text not null check (made_by in ('screen', 'message', 'migrated')),
  job_id          uuid,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  constraint document_link_tokens_document_fk foreign key (organization_id, document_id)
    references public.accounting_documents (organization_id, id) on delete cascade
);
create index if not exists document_link_tokens_live_idx on app.document_link_tokens (organization_id, document_id) where revoked_at is null;
create index if not exists document_link_tokens_org_document_idx on app.document_link_tokens (organization_id, document_id);
alter table app.document_link_tokens enable row level security;
revoke all on app.document_link_tokens from public, anon, authenticated, service_role;

-- the one live link each document had keeps working
insert into app.document_link_tokens (organization_id, document_id, token_hash, made_by, created_by, created_at)
select l.organization_id, l.document_id, l.token_hash, 'migrated', l.created_by, coalesce(l.created_at, now())
  from app.document_links l
 where l.token_hash is not null
on conflict (token_hash) do nothing;

create or replace function app.document_link_max_live() returns integer
language sql immutable set search_path = '' as $$ select 10 $$;
revoke all on function app.document_link_max_live() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- One more live link of a document (the callers check the rights and the document first); the token is answered once
-- ----------------------------------------------------------------------------
create or replace function app.document_link_token_issue(p_org uuid, p_document uuid, p_user uuid, p_made_by text, p_job uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token text;
  v_hash text;
begin
  -- 48 random bytes from three UUIDs, base64url: 64 characters (021324's token)
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');
  -- the document's row first (its counters are kept; it names the newest live link), so two issues of the same document
  -- count the live links one after the other
  insert into app.document_links as l (organization_id, document_id, token_hash, created_by, created_at, window_started_at, window_count)
  values (p_org, p_document, v_hash, p_user, now(), null, 0)
  on conflict (organization_id, document_id) do update
    set token_hash = excluded.token_hash,
        created_by = excluded.created_by,
        created_at = excluded.created_at;
  insert into app.document_link_tokens (organization_id, document_id, token_hash, made_by, job_id, created_by)
  values (p_org, p_document, v_hash, p_made_by, p_job, p_user);
  -- at most 10 live links (owner (456) א): only the 11th revokes one, the OLDEST, never the link just issued
  update app.document_link_tokens t
     set revoked_at = now()
   where t.id in (select x.id from app.document_link_tokens x
                   where x.organization_id = p_org and x.document_id = p_document and x.revoked_at is null
                   order by (x.token_hash = v_hash) desc, x.seq desc
                  offset app.document_link_max_live());
  return v_token;
end;
$$;
revoke all on function app.document_link_token_issue(uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.document_link_create: 021324's body; the link is ADDED beside the document's earlier ones
-- ----------------------------------------------------------------------------
create or replace function public.document_link_create(p_org uuid, p_document uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_token text;
begin
  v_doc := app.document_link_check(p_org, p_document);
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'documents'), false) then
    raise exception 'documents are not in this plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not (v_doc.doc_type = any (app.document_link_types())) then
    raise exception 'this document type has no customer link' using errcode = 'P0001', hint = 'document_link:type';
  end if;
  if v_doc.status <> 'active' then
    raise exception 'the document is cancelled' using errcode = 'P0001', hint = 'document_link:cancelled';
  end if;
  if not app.document_link_record_live(v_doc) then
    raise exception 'the document''s record is not live' using errcode = 'P0001', hint = 'document_link:deleted';
  end if;

  -- one more live link; the earlier ones keep working (at most 10 live)
  v_token := app.document_link_token_issue(p_org, p_document, auth.uid(), 'screen', null);

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'document_link', 'accounting_documents', p_document,
          jsonb_build_object('link', 'created', 'contact_id', v_doc.contact_id, 'deal_id', v_doc.deal_id, 'company_id', v_doc.company_id));
  return v_token;
end;
$$;
revoke all on function public.document_link_create(uuid, uuid) from public, anon;
grant execute on function public.document_link_create(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.document_link_revoke: 021324's body; ends every live link of the document
-- ----------------------------------------------------------------------------
create or replace function public.document_link_revoke(p_org uuid, p_document uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_count integer;
begin
  v_doc := app.document_link_check(p_org, p_document);
  -- the document's row first, the lock order of app.document_link_token_issue, so a revoke racing an issue never leaves a
  -- live link behind a row that says none
  perform 1 from app.document_links l where l.organization_id = p_org and l.document_id = p_document for update;
  update app.document_link_tokens t set revoked_at = now()
   where t.organization_id = p_org and t.document_id = p_document and t.revoked_at is null;
  update app.document_links l
     set token_hash = null, created_at = null, window_started_at = null, window_count = 0
   where l.organization_id = p_org and l.document_id = p_document and l.token_hash is not null;
  get diagnostics v_count = row_count;
  if v_count > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'document_link', 'accounting_documents', p_document,
            jsonb_build_object('link', 'revoked', 'contact_id', v_doc.contact_id, 'deal_id', v_doc.deal_id, 'company_id', v_doc.company_id));
  end if;
  return v_count > 0;
end;
$$;
revoke all on function public.document_link_revoke(uuid, uuid) from public, anon;
grant execute on function public.document_link_revoke(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.document_link_status: 021324's body, plus `live` (how many links work now); created_at is the newest one's
-- ----------------------------------------------------------------------------
create or replace function public.document_link_status(p_org uuid, p_document uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_doc public.accounting_documents;
  v_link app.document_links;
  v_usable boolean;
  v_reason text;
begin
  v_doc := app.document_link_check(p_org, p_document);
  select * into v_link from app.document_links l
   where l.organization_id = p_org and l.document_id = p_document and l.token_hash is not null;
  v_usable := v_link.id is not null and app.document_link_usable(v_link, v_doc);
  -- why an existing link does not open now, when it can be told (021324's rule)
  if v_link.id is not null and not v_usable then
    v_reason := case
      when not coalesce(app.org_public_pages_open(p_org), false) then 'pages_closed'
      when not coalesce(app.org_has_feature(p_org, 'documents'), false) then 'feature_off'
      when not app.document_link_record_live(v_doc) then 'record_gone'
    end;
  end if;
  return jsonb_build_object('exists', v_link.id is not null, 'usable', v_usable, 'reason', v_reason,
                            'created_at', v_link.created_at,
                            'live', (select count(*) from app.document_link_tokens t
                                      where t.organization_id = p_org and t.document_id = p_document and t.revoked_at is null));
end;
$$;
revoke all on function public.document_link_status(uuid, uuid) from public, anon;
grant execute on function public.document_link_status(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- app.document_link_take: 021324's body; the token is looked up among the document's live links
-- ----------------------------------------------------------------------------
create or replace function app.document_link_take(p_token text, p_ip_hash text) returns app.document_links
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.document_links;
  v_doc public.accounting_documents;
  v_count integer;
  v_bucket integer;
  v_views integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  -- the token is one of the document's live links (app.document_link_tokens); the counters stay on the document's row
  select l.* into v_link from app.document_link_tokens t
    join app.document_links l on l.organization_id = t.organization_id and l.document_id = t.document_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null;
  if not found then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = v_link.organization_id and d.id = v_link.document_id;
  if not app.document_link_usable(v_link, v_doc) then
    raise exception 'document not found' using errcode = 'P0002';
  end if;

  -- 120 views per document in 10 minutes; counted (one row update) before the page's data is read
  update app.document_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.id = v_link.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return null;
  end if;
  -- FXS-11: 60 views per sender in 10 minutes, by the server's keyed IP hash scoped to this document's row
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.document_link_sender(v_link.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.document_link_view_counts as vc (link_id, bucket, window_start, views)
    values (v_link.id, v_bucket, now(), 1)
    on conflict (link_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return null;
    end if;
  end if;
  return v_link;
end;
$$;
revoke all on function app.document_link_take(text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Privacy erasure ends every live link of the document (021324's trigger function, plus the tokens)
-- ----------------------------------------------------------------------------
create or replace function app.audit_log_document_link_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform 1 from app.document_links l
   where l.organization_id = new.organization_id and l.document_id = new.entity_id for update;
  update app.document_link_tokens t set revoked_at = now()
   where t.organization_id = new.organization_id and t.document_id = new.entity_id and t.revoked_at is null;
  update app.document_links l
     set token_hash = null, created_at = null, window_started_at = null, window_count = 0
   where l.organization_id = new.organization_id and l.document_id = new.entity_id and l.token_hash is not null;
  return null;
end;
$$;
revoke all on function app.audit_log_document_link_erase() from public, anon, authenticated, service_role;
