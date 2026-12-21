-- =============================================================================
-- EML-06 part three: open and click counts of customer emails, off by default
-- =============================================================================
-- Owner, 16 December 2026, answer (782) א: "מעקב פתיחות והקלקות נבנה כבוי כברירת מחדל, ספירות בלבד, בלי IP; עסק שמדליק צריך
-- לדעת שזה עיבוד מידע אישי (ולעדכן את מדיניות הפרטיות שלו)". Hard rule 5's secret-link pattern (a new public use, needs
-- its own "In use" line, database tests and an independent review before merge).
--
-- * The switch: org_message_settings.email_tracking (off by default; owners/admins of a writable business through column
--   grants, the table's own policies; audited by the table's trigger). The settings page shows the privacy warning (DRAFT).
-- * Minting: public.email_job_compose (the OPS-04 email composer's wrapper, 021548's body plus one call; test 367's pin) asks
--   app.email_tracking_mint after an email was composed, on the job's live lease. Only while the switch is on AT THAT MOMENT
--   and the site address is a plain origin (the core's rule) it mints one open token and one click token for each link the
--   composer already listed in `links` that leaves our own site (never a link into our own pages: the secret-link pages, the
--   unsubscribe link) and passes app.qr_target_url_ok (https, a DNS host), at most 10. Each token is 64 hex characters of
--   gen_random_bytes; only its SHA-256 is kept in app.email_tracking_tokens (no grants), bound to the job (the message), with
--   the click's stored target. The answer gains `tracking` {open: <site>/api/email/o/<token>, links: {<url>: <site>/api/email/c/<token>}};
--   the worker puts the pixel in the HTML part only and the redirect as the href of that link only (the text part keeps the
--   link itself).
-- * Counting: public.email_track(token, kind, ip_hash) (service_role only), called by the two public routes
--   (src/features/email-tracking/public-server.ts): looks the token up (its kind, at most 180 days old, a live business;
--   a click also not while the platform's outside-link switch app.qr_external_off holds the business), then limits it: 60 a
--   token and 300 a sender (keyed IP hash scope `email-track`, one of 4,096 bucket numbers kept in
--   app.email_tracking_counts, never the hash) in 10 minutes; then, only while the business's switch is still on, counts
--   first/last time and number of opens or clicks per message in app.email_tracking_stats (no grants). No IP, user agent,
--   visitor id or cookie is ever kept. A click answers only the stored target. Mail programs' image proxies and preview
--   bots also load the pixel and are counted (accepted; an "open" is a hint, not proof).
-- * Reading: public.record_email_queue (021551's body plus the counts; the card's list, readers of the record only).
-- Follow-ups: tokens and counts are never removed (a hand-pasted delete); the timeline entry does not show the counts yet.
-- No destructive statement, no escaped code point; every statement is safe to run twice.

alter table public.org_message_settings add column if not exists email_tracking boolean not null default false;
grant select (email_tracking), insert (email_tracking), update (email_tracking) on public.org_message_settings to authenticated;

create table if not exists app.email_tracking_tokens (
  token_sha256    text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  job_id          uuid not null references app.jobs (id) on delete cascade,
  lease_id        uuid not null,
  kind            text not null,
  target_url      text,
  window_start    timestamptz,
  window_hits     integer not null default 0,
  created_at      timestamptz not null default now(),
  constraint email_tracking_tokens_kind check (kind in ('open', 'click')),
  constraint email_tracking_tokens_shape check ((kind = 'open') = (target_url is null)),
  constraint email_tracking_tokens_url check (target_url is null or (char_length(target_url) <= 2048 and target_url like 'https://%')),
  constraint email_tracking_tokens_hash check (token_sha256 ~ '^[0-9a-f]{64}$')
);
create index if not exists email_tracking_tokens_job_idx on app.email_tracking_tokens (job_id);
create index if not exists email_tracking_tokens_org_idx on app.email_tracking_tokens (organization_id);
alter table app.email_tracking_tokens enable row level security;
revoke all on app.email_tracking_tokens from public, anon, authenticated, service_role;

create table if not exists app.email_tracking_stats (
  job_id          uuid primary key references app.jobs (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  opens           integer not null default 0 check (opens >= 0),
  first_open_at   timestamptz,
  last_open_at    timestamptz,
  clicks          integer not null default 0 check (clicks >= 0),
  first_click_at  timestamptz,
  last_click_at   timestamptz
);
create index if not exists email_tracking_stats_org_idx on app.email_tracking_stats (organization_id);
alter table app.email_tracking_stats enable row level security;
revoke all on app.email_tracking_stats from public, anon, authenticated, service_role;

create table if not exists app.email_tracking_counts (
  bucket       integer primary key check (bucket between 0 and 4095),
  window_start timestamptz not null,
  hits         integer not null default 0
);
alter table app.email_tracking_counts enable row level security;
revoke all on app.email_tracking_counts from public, anon, authenticated, service_role;

-- The tokens of one composed email (null = nothing to add: the switch is off, the lease is not live, no plain site)
create or replace function app.email_tracking_mint(p_job uuid, p_lease uuid, p_site text, p_links jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job record;
  v_site text;
  v_host text;
  v_token text;
  v_url text;
  v_links jsonb := '{}'::jsonb;
  v_open text;
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or coalesce(v_job.payload ->> 'channel', '') <> 'email' then
    return null;
  end if;
  if not coalesce((select s.email_tracking from public.org_message_settings s where s.organization_id = v_job.organization_id), false) then
    return null;
  end if;
  -- the core's rule for the site address (a plain https origin, or the local stack)
  v_site := case when p_site ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site end;
  if v_site is null then
    return null;
  end if;
  -- one set per lease (the composer answers once a lease)
  if exists (select 1 from app.email_tracking_tokens t where t.job_id = v_job.id and t.lease_id = p_lease) then
    return null;
  end if;
  v_host := lower(split_part(split_part(v_site, '://', 2), '/', 1));
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, kind)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, 'open');
  v_open := v_site || '/api/email/o/' || v_token;
  for v_url in
    select distinct u from jsonb_array_elements_text(case when jsonb_typeof(p_links) = 'array' then p_links else '[]'::jsonb end) u
     order by u limit 10
  loop
    -- never a link into our own site (the secret-link pages, the unsubscribe link)
    continue when lower(split_part(split_part(split_part(split_part(v_url, '://', 2), '/', 1), '?', 1), '#', 1)) = v_host;
    continue when char_length(v_url) > 2048 or v_url !~ '^https://[^[:space:]<>"'']+$' or not coalesce(app.qr_target_url_ok(v_url), false);
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, kind, target_url)
    values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, 'click', v_url);
    v_links := v_links || jsonb_build_object(v_url, v_site || '/api/email/c/' || v_token);
  end loop;
  return jsonb_build_object('open', v_open, 'links', v_links);
end;
$$;
revoke all on function app.email_tracking_mint(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- The public routes' one function: looks the token up, limits, counts (only while the switch is on), answers the target
create or replace function public.email_track(p_token text, p_kind text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tok app.email_tracking_tokens;
  v_hits integer;
  v_bucket integer;
  v_on boolean;
begin
  if p_kind is null or p_kind not in ('open', 'click') or coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'not_found');
  end if;
  select * into v_tok from app.email_tracking_tokens t
   where t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.kind = p_kind
     and t.created_at > now() - interval '180 days'
   for update;
  if v_tok.token_sha256 is null
     or not exists (select 1 from public.organizations o where o.id = v_tok.organization_id and o.deleted_at is null)
     or (p_kind = 'click' and app.qr_external_off(v_tok.organization_id)) then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- the limits, after the lookup: 60 a token, then 300 a sender, in 10 minutes
  update app.email_tracking_tokens t
     set window_start = case when t.window_start > now() - interval '10 minutes' then t.window_start else now() end,
         window_hits = case when t.window_start > now() - interval '10 minutes' then t.window_hits + 1 else 1 end
   where t.token_sha256 = v_tok.token_sha256
  returning t.window_hits into v_hits;
  if v_hits > 60 then
    return jsonb_build_object('rate_limited', true);
  end if;
  if p_ip_hash is not null and p_ip_hash ~ '^[0-9a-f]{64}$' then
    v_bucket := ((hashtextextended('email-track:' || p_ip_hash, 0) % 4096) + 4096) % 4096;
    insert into app.email_tracking_counts as c (bucket, window_start, hits) values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when c.window_start > now() - interval '10 minutes' then c.window_start else now() end,
          hits = case when c.window_start > now() - interval '10 minutes' then c.hits + 1 else 1 end
    returning c.hits into v_hits;
    if v_hits > 300 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;
  -- counted only while the business keeps the switch on (turning it off stops the counting of emails already sent)
  select s.email_tracking into v_on from public.org_message_settings s where s.organization_id = v_tok.organization_id;
  if coalesce(v_on, false) then
    insert into app.email_tracking_stats as s (job_id, organization_id, opens, first_open_at, last_open_at, clicks, first_click_at, last_click_at)
    values (v_tok.job_id, v_tok.organization_id,
            case when p_kind = 'open' then 1 else 0 end, case when p_kind = 'open' then now() end, case when p_kind = 'open' then now() end,
            case when p_kind = 'click' then 1 else 0 end, case when p_kind = 'click' then now() end, case when p_kind = 'click' then now() end)
    on conflict (job_id) do update
      set opens = s.opens + case when p_kind = 'open' then 1 else 0 end,
          first_open_at = case when p_kind = 'open' then coalesce(s.first_open_at, now()) else s.first_open_at end,
          last_open_at = case when p_kind = 'open' then now() else s.last_open_at end,
          clicks = s.clicks + case when p_kind = 'click' then 1 else 0 end,
          first_click_at = case when p_kind = 'click' then coalesce(s.first_click_at, now()) else s.first_click_at end,
          last_click_at = case when p_kind = 'click' then now() else s.last_click_at end;
  end if;
  if p_kind = 'click' then
    return jsonb_build_object('status', 'ok', 'url', v_tok.target_url);
  end if;
  return jsonb_build_object('status', 'ok');
end;
$$;
revoke all on function public.email_track(text, text, text) from public, anon, authenticated;
grant execute on function public.email_track(text, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- The composer's wrapper: 021548's body plus the tracking tokens after an email
-- ----------------------------------------------------------------------------
create or replace function public.email_job_compose(p_job uuid, p_lease uuid, p_site_url text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
  v_org uuid;
  v_user uuid;
  v_local text;
  v_tracking jsonb;
begin
  v_answer := app.email_compose_core(p_job, p_lease, p_site_url);
  if v_answer ? 'refused' and (v_answer ->> 'refused') is distinct from 'stale' then
    perform app.email_usage_give_back(p_job);
  end if;
  if not (v_answer ? 'refused') and v_answer ? 'to' then
    -- owner (783) א: the person the email answered to, kept with the token so a reply can be forwarded to them: the card's
    -- sender (reply_to_user_id), else the ONE active member whose sign-in address the composer answered as reply_to (an
    -- automation's or a quote's owner, owner (8) ב's rule); two members on one address = nobody (the queue's fallback decides)
    select j.organization_id, case when (j.payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                   then (j.payload ->> 'reply_to_user_id')::uuid end
      into v_org, v_user
      from app.jobs j where j.id = p_job;
    if v_user is null and jsonb_typeof(v_answer -> 'reply_to') = 'string' then
      select case when count(*) = 1 then min(m.user_id::text)::uuid end into v_user
        from public.memberships m join auth.users u on u.id = m.user_id
       where m.organization_id = v_org and m.status = 'active'
         and lower(btrim(coalesce(u.email, ''))) = lower(btrim(v_answer ->> 'reply_to'));
    end if;
    v_local := app.email_reply_token_mint(p_job, p_lease, v_user);
    if v_local is not null then
      v_answer := v_answer || jsonb_build_object('reply_local_part', v_local);
    end if;
    -- EML-06, owner (782) א: open and click counts, only while the business switched them on (off by default)
    v_tracking := app.email_tracking_mint(p_job, p_lease, p_site_url, v_answer -> 'links');
    if v_tracking is not null then
      v_answer := v_answer || jsonb_build_object('tracking', v_tracking);
    end if;
  end if;
  return v_answer;
end;
$$;
revoke all on function public.email_job_compose(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.email_job_compose(uuid, uuid, text) to service_role;
-- 021461 (owner (660) א): the composer keeps its 60 seconds
alter function public.email_job_compose(uuid, uuid, text) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- public.record_email_queue: 021551's body plus the open and click counts
-- ----------------------------------------------------------------------------
create or replace function public.record_email_queue(p_org uuid, p_kind text, p_record uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
begin
  -- members who may send from a card (never a viewer; a support session has no membership role)
  if auth.uid() is null or p_org is null or p_record is null
     or coalesce(app.membership_role(p_org)::text, 'viewer') = 'viewer' then
    return '[]'::jsonb;
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id into v_owner, v_team from public.leads l where l.organization_id = p_org and l.id = p_record;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id into v_owner, v_team from public.contacts c where c.organization_id = p_org and c.id = p_record;
  elsif p_kind = 'deal' then
    select d.owner_id, d.team_id into v_owner, v_team from public.deals d where d.organization_id = p_org and d.id = p_record;
  else
    return '[]'::jsonb;
  end if;
  if not found or not app.record_email_readable(p_org, p_kind, p_record, v_owner, v_team) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'job_id', j.id,
             'created_at', j.created_at,
             'template_name', t.name,
             'sender_id', (j.payload ->> 'reply_to_user_id'),
             'files', coalesce(jsonb_array_length(j.payload -> 'file_ids'), 0)
                      + coalesce(jsonb_array_length(j.payload -> 'library_file_ids'), 0),
             -- EML-06: a scheduled email, its time and whether the caller may still cancel it
             'scheduled_at', j.scheduled_at,
             'cancellable', j.scheduled_at is not null and j.status in ('queued', 'failed')
                            and ((j.payload ->> 'reply_to_user_id') = auth.uid()::text or app.is_admin(p_org)),
             -- EML-06, owner (782) א: open and click counts (counts and times only; none while the business never switched them on)
             'opens', coalesce(s.opens, 0),
             'last_opened_at', s.last_open_at,
             'clicks', coalesce(s.clicks, 0),
             'last_clicked_at', s.last_click_at,
             'state', case when j.status = 'done' then 'sent'
                           when j.status = 'queued' and j.scheduled_at > now() then 'scheduled'
                           when j.status in ('queued', 'running', 'failed') then 'waiting'
                           else 'not_sent' end,
             'reason', case when j.status in ('refused', 'dead') then
                              case when j.last_error like 'refused:consent%' then 'consent'
                                   -- EML-06: cancelled by its sender or an owner or admin before it went
                                   when j.last_error = 'refused:scheduled_cancelled' then 'cancelled'
                                   -- EML-02 (15 November 2026): the composer found a field without a value
                                   when j.provider is null and j.provider_error_code = 'unfilled_field' then 'unfilled'
                                   when j.last_error = 'refused:pause_expired' then 'paused'
                                   else 'other' end
                       end)
           order by j.created_at desc, j.id)
      from (select * from app.jobs j
             where j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'reply_to_user_id'
               and j.created_at > now() - interval '30 days'
               -- only emails sent from this record's own card: a deal's email shows on the deal, not on its contact
               and case p_kind when 'lead' then j.payload ->> 'lead_id' = p_record::text
                               when 'contact' then j.payload ->> 'contact_id' = p_record::text and not (j.payload ? 'deal_id')
                               else j.payload ->> 'deal_id' = p_record::text end
             order by j.created_at desc, j.id
             limit 20) j
      left join public.message_templates t
        on t.organization_id = j.organization_id and t.id::text = j.payload ->> 'template_id'
      left join app.email_tracking_stats s on s.job_id = j.id and s.organization_id = j.organization_id), '[]'::jsonb);
end;
$$;
revoke all on function public.record_email_queue(uuid, text, uuid) from public, anon;
grant execute on function public.record_email_queue(uuid, text, uuid) to authenticated;
