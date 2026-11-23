-- =============================================================================
-- DOC-06: Morning (Green Invoice), the first real invoice provider (owner, 23 November 2026)
-- =============================================================================
-- Morning is a per-business provider: every business connects its own Morning API key (id + secret). The key is never a
-- global env value; it is stored encrypted (INT-02, src/features/integrations/crypto.ts, PROVIDER_SECRETS_KEY) and the
-- database keeps the envelope only.
--
-- * app.invoice_provider_secrets: one row per business (no grants, RLS on, cascades with the business). `envelope` is the
--   INT-02 envelope of the key, made on our server only after Morning accepted the key and answered its business
--   (src/features/invoicing/actions.ts); its additional data binds it to the business and to `account_ref`, so it never
--   decrypts on another business or under another account ref. `account_ref` = SHA-256 of the Morning business id
--   (morningAccountRef, src/features/invoicing/providers/morning-api.ts): one live Morning account per business ACROSS
--   businesses (partial unique index), so one Morning account connected by two businesses never pulls the documents of
--   one into the other (DOC-11's binding rule). The worker re-checks the account Morning answers against it on every new
--   token. A disconnect, or a switch to another provider, empties the envelope (trigger, an update; nothing is removed).
-- * public.invoice_provider_secret_set(org, provider, ciphertext, key_version, account_ref): owners and admins of a
--   writable business with the `documents` key; only for 'morning'; stores the envelope and connects the business in one
--   transaction. A person calling it directly with an envelope our server did not make stores a value nothing can decrypt
--   (the worker then ends the request with `auth:secret_unreadable`); an account ref another business holds is refused
--   (hint invoice:account_taken), answering nothing about that business.
-- * app.invoice_provider_usable: 'morning' joins the closed list WITHOUT an app.settings switch (the fake's
--   `invoice_provider_fake` never gates a real provider). The gate for Morning is the deployment's env (INVOICE_PROVIDER,
--   MORNING_ENVIRONMENT, sandbox only for now) and a connection holds only an envelope our server made after Morning's check.
-- * The two worker claims (public.invoice_issue_claim, public.invoice_documents_claim; service_role, the live lease) also
--   answer `credentials` ({organization_id, envelope, account_ref}; the key is left out for the fake or when nothing is stored) for the
--   request's or the pull's provider, the way CAP-11's meta_lead_claim answers the page token's ciphertext. The bodies are
--   021332's and 021355's with that key added. Nothing else reads the envelope.
-- Every statement is safe to run twice. No drops, no row removal, no escaped code points.

create table if not exists app.invoice_provider_secrets (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  provider        text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  envelope        text check (envelope is null or app.secret_envelope_version(envelope) is not null),
  key_version     integer check (key_version between 1 and 9999),
  account_ref     text not null check (account_ref ~ '^[0-9a-f]{64}$'),
  set_at          timestamptz not null default now(),
  set_by          uuid references auth.users (id) on delete set null,
  constraint invoice_provider_secrets_shape check ((envelope is null) = (key_version is null))
);
comment on table app.invoice_provider_secrets is
  'DOC-06: a business''s invoice provider key, INT-02 envelope only; one live provider account per business across businesses.';
create unique index if not exists invoice_provider_secrets_account_live
  on app.invoice_provider_secrets (provider, account_ref) where envelope is not null;
alter table app.invoice_provider_secrets enable row level security;
revoke all on app.invoice_provider_secrets from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The closed list of providers: 021296's, plus 'morning' (no settings switch)
-- ----------------------------------------------------------------------------
create or replace function app.invoice_provider_usable(p_provider text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_provider = any (array['fake', 'morning']::text[]), false)
     and (p_provider <> 'fake'
          or coalesce((select s.value from app.settings s where s.key = 'invoice_provider_fake'), '') = 'on');
$$;
revoke all on function app.invoice_provider_usable(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Storing the key and connecting (owners and admins)
-- ----------------------------------------------------------------------------
create or replace function public.invoice_provider_secret_set(p_org uuid, p_provider text, p_ciphertext text,
                                                              p_key_version integer, p_account_ref text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_admin(p_org) then
    raise exception 'only owners and admins connect an invoice provider' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if p_provider is distinct from 'morning' or not app.invoice_provider_usable(p_provider) then
    raise exception 'this provider is not offered' using errcode = 'P0001', hint = 'invoice:provider';
  end if;
  if p_key_version is null or app.secret_envelope_version(p_ciphertext) is distinct from p_key_version then
    raise exception 'not an encrypted value' using errcode = '22023', hint = 'integration:secret_format';
  end if;
  if p_account_ref is null or p_account_ref !~ '^[0-9a-f]{64}$' then
    raise exception 'not an account ref' using errcode = '22023';
  end if;
  -- one lock per provider account, so two businesses connecting the same account never both pass
  perform pg_advisory_xact_lock(hashtextextended('invoice_provider_account:' || p_provider || ':' || p_account_ref, 0));
  if exists (select 1 from app.invoice_provider_secrets s
              where s.provider = p_provider and s.account_ref = p_account_ref and s.envelope is not null
                and s.organization_id <> p_org) then
    raise exception 'this provider account is connected to another business' using errcode = 'P0001', hint = 'invoice:account_taken';
  end if;
  insert into app.invoice_provider_secrets (organization_id, provider, envelope, key_version, account_ref, set_at, set_by)
  values (p_org, p_provider, p_ciphertext, p_key_version, p_account_ref, now(), auth.uid())
  on conflict (organization_id) do update
    set provider = excluded.provider, envelope = excluded.envelope, key_version = excluded.key_version,
        account_ref = excluded.account_ref, set_at = now(), set_by = auth.uid();
  -- the settings row says only that the business is connected (audited without the key); Morning accepted the key on our
  -- server right before this call, so the check is recorded as passed
  insert into public.invoice_provider_settings
    (organization_id, provider, status, connected_at, connected_by, last_check_at, last_check_ok)
  values (p_org, p_provider, 'connected', now(), auth.uid(), now(), true)
  on conflict (organization_id) do update
    set provider = excluded.provider, status = 'connected', connected_at = now(), connected_by = auth.uid(),
        last_check_at = now(), last_check_ok = true;
  return 'connected';
end;
$$;
revoke all on function public.invoice_provider_secret_set(uuid, text, text, integer, text) from public, anon;
grant execute on function public.invoice_provider_secret_set(uuid, text, text, integer, text) to authenticated;

-- A disconnect, or a switch to another provider (the fake's connect included), empties the stored key: a business that
-- connects again enters its key again. An update, never a removal.
create or replace function app.invoice_provider_secrets_clear() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if new.status <> 'connected' or new.provider is distinct from old.provider then
    update app.invoice_provider_secrets s set envelope = null, key_version = null
     where s.organization_id = new.organization_id and s.envelope is not null
       and (new.status <> 'connected' or s.provider is distinct from new.provider);
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_provider_secrets_clear() from public, anon, authenticated, service_role;

create or replace trigger invoice_provider_settings_secret_clear after update of status, provider on public.invoice_provider_settings
  for each row execute function app.invoice_provider_secrets_clear();

-- What the worker gets to call the provider with, as a part of the claim's answer: {credentials: {organization_id, envelope,
-- account_ref}} for a provider that needs the business's own key and has one stored; {} otherwise (the fake's answer keeps
-- its shape; a Morning claim without a stored key makes the worker end the call `auth:no_key`)
create or replace function app.invoice_provider_credentials(p_org uuid, p_provider text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('credentials',
              jsonb_build_object('organization_id', s.organization_id, 'envelope', s.envelope, 'account_ref', s.account_ref))
       from app.invoice_provider_secrets s
      where s.organization_id = p_org and s.provider = p_provider and p_provider <> 'fake' and s.envelope is not null),
    '{}'::jsonb);
$$;
revoke all on function app.invoice_provider_credentials(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's claims: 021332's and 021355's bodies, each answer with `credentials` added
-- ----------------------------------------------------------------------------
create or replace function public.invoice_issue_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_req app.invoice_issue_requests;
  v_code text;
  v_late boolean;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'invoice.issue' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('invoice.issue', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_req from app.invoice_issue_requests r
   where r.organization_id = v_job.organization_id and r.id = (v_job.payload ->> 'request_id')::uuid and r.job_id = v_job.id
   for update;
  if v_req.id is null then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_late := v_req.status in ('unrecorded', 'stale') and v_req.error_code in ('closed', 'stale')
            and v_req.provider_document_id is null and v_req.document_id is null and v_job.attempts > 1;
  if v_req.status <> 'pending' and not v_late then
    -- DOC-14: closed or marked stale before its first try: never sent to the provider (a credit stops reserving)
    if v_req.status in ('unrecorded', 'stale') and v_req.error_code in ('closed', 'stale') and v_job.attempts <= 1
       and v_req.provider_document_id is null and v_req.document_id is null and v_req.provider_absent_at is null then
      update app.invoice_issue_requests r set provider_absent_at = now() where r.id = v_req.id;
    end if;
    return jsonb_build_object('refused', 'finished', 'status', v_req.status);
  end if;
  if v_late then
    -- the worker only LOOKS UP what an earlier try may have issued with this key (never issues); nothing is looked up
    -- while the business could not record it anyway
    v_code := case
      when v_req.customer_erased_at is not null then 'customer_erased'
      when not app.invoice_provider_usable(v_req.provider) then 'invoice:provider'
      when app.invoice_provider_of(v_req.organization_id) is distinct from v_req.provider then 'invoice:not_connected'
      when not app.org_writable(v_req.organization_id) then 'org_not_writable'
      when not app.org_has_feature(v_req.organization_id, 'documents') then 'feature:documents'
    end;
    if v_code is not null then
      -- the lookup cannot be made: an earlier try may have issued it, so the people are told to check at the provider (the
      -- request leaves the late state, final, and is listed until someone closes it)
      update app.invoice_issue_requests r set status = 'unrecorded', error_code = 'check_provider', finished_at = now()
       where r.id = v_req.id;
      perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
      return jsonb_build_object('refused', v_code);
    end if;
    -- RVW-123: the lookup needs the request's id (the provider's idempotency key) and the provider only, never the stored
    -- request with its customer block and lines; DOC-06: and the business's key for a provider that needs one
    return jsonb_build_object('request_id', v_req.id, 'provider', v_req.provider, 'late', true)
           || app.invoice_provider_credentials(v_req.organization_id, v_req.provider);
  end if;
  v_code := case
    when v_req.customer_erased_at is not null then 'customer_erased'
    when not exists (select 1 from public.memberships m
                      where m.organization_id = v_req.organization_id and m.user_id = v_req.requested_by and m.status = 'active')
      then 'requester_gone'
    -- an order cancelled after begin is billed by nothing (the rule of app.invoice_source)
    when v_req.source ->> 'order_id' is not null
         and exists (select 1 from public.orders o
                      where o.organization_id = v_req.organization_id and o.id = (v_req.source ->> 'order_id')::uuid
                        and o.status = 'cancelled') then 'invoice:order_cancelled'
    -- DOC-14: a credit goes against its original only while that is still active and the provider's own document
    when v_req.payload ->> 'doc_type' = 'credit_invoice'
         and not exists (select 1 from public.accounting_documents d
                          where d.organization_id = v_req.organization_id
                            and d.id::text = v_req.payload ->> 'original_document_id'
                            and d.status = 'active' and d.doc_type in ('tax_invoice', 'tax_invoice_receipt')
                            and d.provider = v_req.provider
                            and d.provider_document_id = v_req.payload ->> 'original_provider_document_id')
      then 'invoice_credit:original'
    when not app.invoice_provider_usable(v_req.provider) then 'invoice:provider'
    when app.invoice_provider_of(v_req.organization_id) is distinct from v_req.provider then 'invoice:not_connected'
    when not app.org_writable(v_req.organization_id) then 'org_not_writable'
    when not app.org_has_feature(v_req.organization_id, 'documents') then 'feature:documents'
  end;
  if v_code is not null then
    -- the first try cannot have reached the provider; a later one may have
    update app.invoice_issue_requests r
       set status = case when v_job.attempts > 1 then 'unrecorded' else 'failed' end, error_code = v_code, finished_at = now()
     where r.id = v_req.id;
    if v_job.attempts > 1 then
      perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
    end if;
    return jsonb_build_object('refused', v_code);
  end if;
  -- DOC-13: the provider's customer id kept for this customer, and whether the details it was made with are the ones sent now
  return jsonb_build_object('request_id', v_req.id, 'provider', v_req.provider, 'request', v_req.payload,
                            'provider_customer', app.invoice_provider_customer_of(v_req),
                            -- owner (410) ב: the products the lines name, our details, and the provider's kept ids
                            'provider_products', app.invoice_provider_products_of(v_req))
         -- DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
         || app.invoice_provider_credentials(v_req.organization_id, v_req.provider);
end;
$$;
revoke all on function public.invoice_issue_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_issue_claim(uuid, uuid) to service_role;

create or replace function public.invoice_documents_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.invoice_document_pulls;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind not in ('documents.pull', 'documents.import') or v_job.status <> 'running'
     or v_job.lease_id is distinct from p_lease or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok(v_job.kind, v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_pull from app.invoice_document_pulls p
   where p.organization_id = v_job.organization_id and p.id = (v_job.payload ->> 'pull_id')::uuid
   for update;
  if v_pull.id is null or v_pull.kind <> (case v_job.kind when 'documents.import' then 'import' else 'pull' end) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_pull.status <> 'open' or v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'finished');
  end if;
  v_code := app.invoice_document_pull_refusal(v_pull);
  if v_code is not null then
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('pull_id', v_pull.id, 'kind', v_pull.kind, 'provider', v_pull.provider,
                            'from', v_pull.from_date, 'to', v_pull.to_date, 'cursor', v_pull.cursor, 'page_size', 100)
         -- DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
         || app.invoice_provider_credentials(v_pull.organization_id, v_pull.provider);
end;
$$;
revoke all on function public.invoice_documents_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_documents_claim(uuid, uuid) to service_role;
