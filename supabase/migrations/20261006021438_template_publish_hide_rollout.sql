-- =============================================================================
-- ADM-06, the owner's answers of 2 December 2026: drafts and publishing, hiding a template, and the first feature
-- under gradual rollout
-- =============================================================================
-- (615) א: as 021437 built it: only the platform owner writes; support, finance and readonly read.
-- (616) ב: a saved version is a DRAFT. It becomes current only through a separate publish step
--   (public.platform_publish_industry_template / platform_publish_automation_template, the platform owner, aal2, logged
--   in app.platform_log). "Current" (what businesses get: app.industry_template / industry_kit /
--   industry_template_products, public.apply_industry_template, industry_templates_current, automation_templates_current,
--   the setup and business screens, the automations page) is the newest PUBLISHED version. Server-only
--   published_at / published_by on both version tables. Every version saved before this migration was live the moment it
--   was saved, so all of them are marked published here (an update, safe to run twice): nothing a business sees changes.
--   Only a version newer than the current published one may be published; a restore makes a new draft.
-- (617) ב: the platform owner hides a key from new businesses (public.platform_set_industry_template_hidden /
--   platform_set_automation_template_hidden, logged; server-only hidden_at / hidden_by on the key tables). A hidden key is
--   not offered (left out of industry_templates_current / automation_templates_current) and is not applied:
--   apply_industry_template refuses it (P0001, hint template:hidden), also to a business that applied it before, which
--   keeps everything it got (applying only ever added; nothing is removed). A hidden automation template cannot be used
--   to create a rule; rules made from it stay. Unhiding offers it again.
-- (619) ב: QUO-19's automatic deposit link on quote acceptance is the first feature under gradual rollout. The flag
--   'quote_deposit_link' is created here when missing, off for everyone (enabled false, percent 0); the platform owner
--   turns it on for chosen businesses. app.quote_accept_deposit (021364's body) gains one line: no link ('off', as the
--   business switch) unless app.rollout_on(org, 'quote_deposit_link'). The settings card on /settings/quote-design shows
--   only while the flag is on for the business.
-- (618) ב waits for owner question 620 (how the landing page may read published templates): not built.
-- A future migration that seeds a new template key (or a new version) must set published_at itself (e.g. now()): a row
--   inserted without it is a draft, which no business sees until the platform owner publishes it.
-- The version freeze (app.template_versions_frozen) also lets through the publish stamp (published_at from null to a
-- time, with published_by) and the foreign key's set-null of published_by; nothing else of a version ever changes.
-- Every statement is safe to run twice. No drop statement, no row removal.

alter table app.industry_template_versions add column if not exists published_at timestamptz;
alter table app.industry_template_versions add column if not exists published_by uuid references auth.users (id) on delete set null;
alter table app.automation_template_versions add column if not exists published_at timestamptz;
alter table app.automation_template_versions add column if not exists published_by uuid references auth.users (id) on delete set null;
alter table app.industry_template_keys add column if not exists hidden_at timestamptz;
alter table app.industry_template_keys add column if not exists hidden_by uuid references auth.users (id) on delete set null;
alter table app.automation_template_keys add column if not exists hidden_at timestamptz;
alter table app.automation_template_keys add column if not exists hidden_by uuid references auth.users (id) on delete set null;

create index if not exists industry_template_versions_published_idx
  on app.industry_template_versions (key, version desc) where published_at is not null;
create index if not exists automation_template_versions_published_idx
  on app.automation_template_versions (key, version desc) where published_at is not null;

-- a version is never changed or removed, but for three server writes: the publish stamp (published_at null -> a time, with
-- its publisher) and the foreign keys' own set-null of created_by / published_by when an account is deleted
create or replace function app.template_versions_frozen() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and (to_jsonb(new) - 'created_by' - 'published_by' - 'published_at')
         = (to_jsonb(old) - 'created_by' - 'published_by' - 'published_at')
     and (new.created_by is not distinct from old.created_by or (old.created_by is not null and new.created_by is null))
     and (new.published_at is not distinct from old.published_at
          or (old.published_at is null and new.published_at is not null))
     and (new.published_by is not distinct from old.published_by
          or (old.published_by is not null and new.published_by is null)
          or (old.published_at is null and new.published_at is not null and old.published_by is null)) then
    return new;
  end if;
  raise exception 'a template version is never changed or removed; save a new version' using errcode = '22023', hint = 'platform_template:frozen';
end;
$$;
revoke all on function app.template_versions_frozen() from public, anon, authenticated;

-- every version saved before drafts existed was live when saved: published, by its saver. Only while no version of the
-- table is published yet (the first run), so a second run never publishes a draft saved after this migration.
update app.industry_template_versions v set published_at = v.created_at, published_by = v.created_by
 where v.published_at is null
   and not exists (select 1 from app.industry_template_versions x where x.published_at is not null);
update app.automation_template_versions v set published_at = v.created_at, published_by = v.created_by
 where v.published_at is null
   and not exists (select 1 from app.automation_template_versions x where x.published_at is not null);

-- ----------------------------------------------------------------------------
-- The readers: the newest PUBLISHED version
-- ----------------------------------------------------------------------------
create or replace function app.industry_template(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.body
    from app.industry_template_keys k
    join lateral (select x.body from app.industry_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'template'
$$;
revoke all on function app.industry_template(text) from public, anon, authenticated;

create or replace function app.industry_kit(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.body
    from app.industry_template_keys k
    join lateral (select x.body from app.industry_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'kit'
$$;
revoke all on function app.industry_kit(text) from public, anon, authenticated;

create or replace function app.industry_template_products(p_industry text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select v.products
    from app.industry_template_keys k
    join lateral (select x.products from app.industry_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where k.key = p_industry and k.kind = 'template'
$$;
revoke all on function app.industry_template_products(text) from public, anon, authenticated;

-- offered to businesses: published and not hidden
create or replace function public.industry_templates_current() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', k.key, 'kind', k.kind, 'version', v.version, 'body', v.body, 'products', v.products)
           order by case k.kind when 'kit' then 0 else 1 end, k.position, k.key), '[]'::jsonb)
    from app.industry_template_keys k
    join lateral (select x.version, x.body, x.products from app.industry_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where auth.uid() is not null and k.hidden_at is null
$$;
revoke all on function public.industry_templates_current() from public, anon;
grant execute on function public.industry_templates_current() to authenticated;

create or replace function public.automation_templates_current() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', k.key, 'version', v.version, 'title', v.title, 'description', v.description,
           'missing', v.missing, 'rule', v.rule)
           order by k.position, k.key), '[]'::jsonb)
    from app.automation_template_keys k
    join lateral (select x.* from app.automation_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where auth.uid() is not null and k.hidden_at is null
$$;
revoke all on function public.automation_templates_current() from public, anon;
grant execute on function public.automation_templates_current() to authenticated;

-- ----------------------------------------------------------------------------
-- Platform reads: the published version, the newest version (a draft when newer), hidden
-- ----------------------------------------------------------------------------
create or replace function public.platform_list_templates() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  return jsonb_build_object(
    'industry', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', k.key, 'kind', k.kind,
               'title', coalesce(case k.kind when 'kit' then p.body -> 'template' ->> 'title' else p.body ->> 'title' end,
                                 case k.kind when 'kit' then n.body -> 'template' ->> 'title' else n.body ->> 'title' end),
               'version', p.version, 'latest', n.version, 'hidden', k.hidden_at is not null,
               'updated_at', n.created_at,
               'businesses', (select count(distinct a.organization_id) from app.industry_template_applications a where a.key = k.key))
             order by case k.kind when 'kit' then 0 else 1 end, k.position, k.key)
        from app.industry_template_keys k
        join lateral (select x.version, x.body, x.created_at from app.industry_template_versions x
                       where x.key = k.key order by x.version desc limit 1) n on true
        left join lateral (select x.version, x.body from app.industry_template_versions x
                            where x.key = k.key and x.published_at is not null order by x.version desc limit 1) p on true), '[]'::jsonb),
    'automation', coalesce((
      select jsonb_agg(jsonb_build_object('key', k.key, 'title', coalesce(p.title, n.title), 'version', p.version,
                                          'latest', n.version, 'hidden', k.hidden_at is not null, 'updated_at', n.created_at)
             order by k.position, k.key)
        from app.automation_template_keys k
        join lateral (select x.version, x.title, x.created_at from app.automation_template_versions x
                       where x.key = k.key order by x.version desc limit 1) n on true
        left join lateral (select x.version, x.title from app.automation_template_versions x
                            where x.key = k.key and x.published_at is not null order by x.version desc limit 1) p on true), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_list_templates() from public, anon;
grant execute on function public.platform_list_templates() to authenticated;

create or replace function public.platform_industry_template(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_hidden timestamptz;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select k.kind, k.hidden_at into v_kind, v_hidden from app.industry_template_keys k where k.key = p_key;
  if v_kind is null then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'key', p_key, 'kind', v_kind, 'hidden', v_hidden is not null,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object('version', x.version, 'body', x.body, 'products', x.products, 'note', x.note,
                                          'created_at', x.created_at, 'published_at', x.published_at) order by x.version desc)
        from (select * from app.industry_template_versions v where v.key = p_key order by v.version desc limit 50) x), '[]'::jsonb),
    'applied', coalesce((
      select jsonb_agg(jsonb_build_object('version', a.version, 'businesses', a.n) order by a.version desc nulls last)
        from (select version, count(distinct organization_id) as n from app.industry_template_applications
               where key = p_key group by version) a), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_industry_template(text) from public, anon;
grant execute on function public.platform_industry_template(text) to authenticated;

create or replace function public.platform_automation_template(p_key text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_hidden timestamptz;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select k.hidden_at into v_hidden from app.automation_template_keys k where k.key = p_key;
  if not found then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'key', p_key, 'hidden', v_hidden is not null,
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object('version', x.version, 'title', x.title, 'description', x.description,
                                          'missing', x.missing, 'rule', x.rule, 'note', x.note, 'created_at', x.created_at,
                                          'published_at', x.published_at)
                       order by x.version desc)
        from (select * from app.automation_template_versions v where v.key = p_key order by v.version desc limit 50) x), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_automation_template(text) from public, anon;
grant execute on function public.platform_automation_template(text) to authenticated;

create or replace function public.platform_automation_template_version(p_key text, p_version integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select jsonb_build_object('version', x.version, 'title', x.title, 'description', x.description, 'missing', x.missing,
                            'rule', x.rule, 'note', x.note, 'created_at', x.created_at, 'published_at', x.published_at)
    into v from app.automation_template_versions x where x.key = p_key and x.version = p_version;
  if v is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;
revoke all on function public.platform_automation_template_version(text, integer) from public, anon;
grant execute on function public.platform_automation_template_version(text, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- Publishing (616) ב: the platform owner, a version newer than the published one; answers {version, published}
-- (published false = already published). Logged.
-- ----------------------------------------------------------------------------
create or replace function public.platform_publish_industry_template(p_key text, p_version integer) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_published timestamptz;
  v_current integer;
begin
  perform app.require_platform(array[]::text[]);
  perform pg_advisory_xact_lock(hashtextextended('industry_template:' || coalesce(p_key, ''), 0));
  select v.published_at into v_published from app.industry_template_versions v where v.key = p_key and v.version = p_version;
  if not found then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  if v_published is not null then
    return jsonb_build_object('version', p_version, 'published', false);
  end if;
  select max(v.version) into v_current from app.industry_template_versions v where v.key = p_key and v.published_at is not null;
  if v_current is not null and p_version < v_current then
    raise exception 'a newer version is already published' using errcode = '22023', hint = 'platform_template:older';
  end if;
  update app.industry_template_versions set published_at = now(), published_by = auth.uid()
   where key = p_key and version = p_version;
  perform app.log_platform('industry_template.publish', null, jsonb_build_object('key', p_key, 'version', p_version));
  return jsonb_build_object('version', p_version, 'published', true);
end;
$$;
revoke all on function public.platform_publish_industry_template(text, integer) from public, anon;
grant execute on function public.platform_publish_industry_template(text, integer) to authenticated;

create or replace function public.platform_publish_automation_template(p_key text, p_version integer) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_published timestamptz;
  v_current integer;
begin
  perform app.require_platform(array[]::text[]);
  perform pg_advisory_xact_lock(hashtextextended('automation_template:' || coalesce(p_key, ''), 0));
  select v.published_at into v_published from app.automation_template_versions v where v.key = p_key and v.version = p_version;
  if not found then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  if v_published is not null then
    return jsonb_build_object('version', p_version, 'published', false);
  end if;
  select max(v.version) into v_current from app.automation_template_versions v where v.key = p_key and v.published_at is not null;
  if v_current is not null and p_version < v_current then
    raise exception 'a newer version is already published' using errcode = '22023', hint = 'platform_template:older';
  end if;
  update app.automation_template_versions set published_at = now(), published_by = auth.uid()
   where key = p_key and version = p_version;
  perform app.log_platform('automation_template.publish', null, jsonb_build_object('key', p_key, 'version', p_version));
  return jsonb_build_object('version', p_version, 'published', true);
end;
$$;
revoke all on function public.platform_publish_automation_template(text, integer) from public, anon;
grant execute on function public.platform_publish_automation_template(text, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- Hiding (617) ב: the platform owner; answers whether anything changed. Logged.
-- ----------------------------------------------------------------------------
create or replace function public.platform_set_industry_template_hidden(p_key text, p_hidden boolean) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_was timestamptz;
begin
  perform app.require_platform(array[]::text[]);
  select k.hidden_at into v_was from app.industry_template_keys k where k.key = p_key for update;
  if not found then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  if coalesce(p_hidden, false) = (v_was is not null) then
    return false;
  end if;
  update app.industry_template_keys
     set hidden_at = case when p_hidden then now() end, hidden_by = case when p_hidden then auth.uid() end
   where key = p_key;
  perform app.log_platform(case when p_hidden then 'industry_template.hide' else 'industry_template.unhide' end, null,
                           jsonb_build_object('key', p_key));
  return true;
end;
$$;
revoke all on function public.platform_set_industry_template_hidden(text, boolean) from public, anon;
grant execute on function public.platform_set_industry_template_hidden(text, boolean) to authenticated;

create or replace function public.platform_set_automation_template_hidden(p_key text, p_hidden boolean) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_was timestamptz;
begin
  perform app.require_platform(array[]::text[]);
  select k.hidden_at into v_was from app.automation_template_keys k where k.key = p_key for update;
  if not found then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  if coalesce(p_hidden, false) = (v_was is not null) then
    return false;
  end if;
  update app.automation_template_keys
     set hidden_at = case when p_hidden then now() end, hidden_by = case when p_hidden then auth.uid() end
   where key = p_key;
  perform app.log_platform(case when p_hidden then 'automation_template.hide' else 'automation_template.unhide' end, null,
                           jsonb_build_object('key', p_key));
  return true;
end;
$$;
revoke all on function public.platform_set_automation_template_hidden(text, boolean) from public, anon;
grant execute on function public.platform_set_automation_template_hidden(text, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- (619) ב: the rollout flag of QUO-19's automatic deposit link, off for everyone until the platform owner turns it on
-- ----------------------------------------------------------------------------
insert into app.rollout_flags (key, description, percent, enabled)
values ('quote_deposit_link', 'קישור תשלום אוטומטי למקדמה כשהלקוח מאשר הצעת מחיר (QUO-19)', 0, false)
on conflict (key) do nothing;

create or replace function app.quote_accept_deposit(p_quote public.quotes) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_provider constant text := 'fake';
  v_amount bigint;
  v_today date;
  v_link uuid;
  v_until date;
begin
  -- the customer's path only: no person's session
  if auth.uid() is not null or p_quote.id is null then
    return 'off';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_quote.organization_id and q.id = p_quote.id;
  if not found or v_quote.status <> 'accepted' then
    return 'off';
  end if;
  -- the business's switch (off by default)
  if not coalesce((select s.quote_accept_deposit_link from public.org_document_settings s
                    where s.organization_id = v_quote.organization_id), false) then
    return 'off';
  end if;
  -- ADM-06 (619) ב: the automatic deposit link is under gradual rollout; off for a business outside the flag (as the switch)
  if not app.rollout_on(v_quote.organization_id, 'quote_deposit_link') then
    return 'off';
  end if;
  -- review of 021364: what needs no link is judged first ('none', no notice line): once per quote and never a second request
  -- for a deposit, then a first step above 0; the same 'once' reads are judged again under the lock below
  -- once per quote, and never a second request for a deposit (review 1): no row for this quote, and across its whole version
  -- chain (previous_id both ways, this business only; an addendum is its own quote) no pending or paid link and no counted
  -- advance payment (recorded or confirmed) linked to any version
  if exists (select 1 from app.quote_deposit_links d where d.organization_id = v_quote.organization_id and d.quote_id = v_quote.id) then
    return 'none';
  end if;
  if exists (
    with recursive older as (
      select q.id, q.previous_id from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id
      union
      select q.id, q.previous_id from public.quotes q join older o on q.id = o.previous_id
       where q.organization_id = v_quote.organization_id),
    newer as (
      select q.id from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id
      union
      select q.id from public.quotes q join newer n on q.previous_id = n.id
       where q.organization_id = v_quote.organization_id),
    chain as (select id from older union select id from newer)
    select 1 from chain c
     where exists (select 1 from public.payment_links l
                    where l.organization_id = v_quote.organization_id and l.quote_id = c.id and l.status in ('pending', 'paid'))
        or exists (select 1 from public.payments p
                    where p.organization_id = v_quote.organization_id and p.advance_quote_id = c.id
                      and p.status in ('recorded', 'confirmed'))) then
    return 'none';
  end if;
  -- the first step's amount against the accepted total (with VAT)
  v_amount := (app.quote_schedule(v_quote.organization_id, v_quote.id, v_quote.total_agorot) -> 0 ->> 'amount_agorot')::bigint;
  if v_amount is null or v_amount <= 0 then
    return 'none';
  end if;
  -- a usable provider, a writable business with the three keys, a quote open for a link
  if not app.payment_link_provider_usable(v_provider)
     or not app.org_writable(v_quote.organization_id)
     or not app.org_has_feature(v_quote.organization_id, 'payments')
     or not app.org_has_feature(v_quote.organization_id, 'payment_links')
     or not app.org_has_feature(v_quote.organization_id, 'quotes')
     or not coalesce(app.payment_link_source_open(v_quote.organization_id, v_quote.id, null, null, null), false) then
    return 'not_made';
  end if;
  -- review 3: the business's payment-link lock (the exact key app.payment_links_check takes) FIRST and without waiting. The
  -- customer already holds the quote FOR UPDATE, while a person's link insert takes this lock first and then reads the quote;
  -- waiting here could close a cycle (40P01) that might hit the rep. Busy = no link now (the business can make one by hand).
  if not pg_try_advisory_xact_lock(hashtextextended('payment_links:' || v_quote.organization_id::text, 0)) then
    return 'not_made';
  end if;
  -- judged again under the lock: a link or advance made meanwhile
  -- once per quote, and never a second request for a deposit (review 1): no row for this quote, and across its whole version
  -- chain (previous_id both ways, this business only; an addendum is its own quote) no pending or paid link and no counted
  -- advance payment (recorded or confirmed) linked to any version
  if exists (select 1 from app.quote_deposit_links d where d.organization_id = v_quote.organization_id and d.quote_id = v_quote.id) then
    return 'none';
  end if;
  if exists (
    with recursive older as (
      select q.id, q.previous_id from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id
      union
      select q.id, q.previous_id from public.quotes q join older o on q.id = o.previous_id
       where q.organization_id = v_quote.organization_id),
    newer as (
      select q.id from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id
      union
      select q.id from public.quotes q join newer n on q.previous_id = n.id
       where q.organization_id = v_quote.organization_id),
    chain as (select id from older union select id from newer)
    select 1 from chain c
     where exists (select 1 from public.payment_links l
                    where l.organization_id = v_quote.organization_id and l.quote_id = c.id and l.status in ('pending', 'paid'))
        or exists (select 1 from public.payments p
                    where p.organization_id = v_quote.organization_id and p.advance_quote_id = c.id
                      and p.status in ('recorded', 'confirmed'))) then
    return 'none';
  end if;
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = v_quote.organization_id;
  -- (487) ב: the quote's last valid day; none, or fewer than 3 days left, = 14 days as a manual link; never past LNK-02's 90
  v_until := case when v_quote.valid_until is null or v_quote.valid_until - v_today < 3 then v_today + 14
                  else least(v_quote.valid_until, v_today + 90) end;

  -- LNK-02's own rules (app.payment_links_check: the cap, the title, the server columns) and its page job
  insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
  values (v_quote.organization_id, v_quote.id, v_amount, 1, v_until, v_provider)
  returning id into v_link;
  insert into app.quote_deposit_links (organization_id, quote_id, link_id) values (v_quote.organization_id, v_quote.id, v_link);
  return 'made';
end;
$$;
revoke all on function app.quote_accept_deposit(public.quotes) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.apply_industry_template: 021437's body; the current version is the newest PUBLISHED one, and a hidden key is
-- refused (hint template:hidden)
-- ----------------------------------------------------------------------------
create or replace function public.apply_industry_template(p_org uuid, p_industry text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_kit jsonb;
  v_t jsonb;
  v_item jsonb;
  v_name text;
  v_pipeline uuid;
  v_pos integer;
  v_hint text;
  v_open jsonb;
  v_closed jsonb;
  v_names text[];
  v_limits text[] := '{}';
  v_pipelines integer := 0;
  v_stages integer := 0;
  v_statuses integer := 0;
  v_sources integer := 0;
  v_fields integer := 0;
  v_automations integer := 0;
  v_products integer := 0;
  v_meeting_types integer := 0;
  v_message_templates integer := 0;
  v_whatsapp_templates integer := 0;
  v_forms integer := 0;
  v_views integer := 0;
  v_has_products boolean;
  v_id uuid;
  v_fields_json jsonb;
  -- ADM-06: the stored version this call applies, read once
  v_version integer;
  v_kind text;
  v_body jsonb;
  v_tpl_products jsonb;
  -- ADM-06 (617) ב: a key hidden from new businesses
  v_hidden timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not app.is_admin(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- VRT-01: a kit carries its own template part
  -- ADM-06: the current stored version, the newest PUBLISHED one (616) ב (a draft is never applied), read once, so a
  -- version published meanwhile never mixes into this call
  select k.kind, k.hidden_at, v.version, v.body, v.products
    into v_kind, v_hidden, v_version, v_body, v_tpl_products
    from app.industry_template_keys k
    join lateral (select x.version, x.body, x.products from app.industry_template_versions x
                   where x.key = k.key and x.published_at is not null order by x.version desc limit 1) v on true
   where k.key = p_industry;
  v_kit := case when v_kind = 'kit' then v_body end;
  v_t := case when v_kind = 'kit' then v_body -> 'template' when v_kind = 'template' then v_body end;
  if v_t is null then
    raise exception 'unknown industry template' using errcode = 'P0001', hint = 'template:unknown';
  end if;
  -- (617) ב: a hidden key is not applied, also not again by a business that applied it before (what it got stays)
  if v_hidden is not null then
    raise exception 'the industry template is hidden' using errcode = 'P0001', hint = 'template:hidden';
  end if;

  -- one apply at a time per organization, so two at once cannot both add a name
  perform 1 from public.organizations o where o.id = p_org for no key update;

  -- pipeline and stages
  if jsonb_typeof(v_t -> 'pipeline') = 'object' then
    v_name := v_t -> 'pipeline' ->> 'name';
    select p.id into v_pipeline
      from public.pipelines p
     where p.organization_id = p_org and p.deleted_at is null
       and btrim(p.name) = btrim(v_name)
     order by p.position, p.created_at
     limit 1;
    if v_pipeline is null then
      begin
        insert into public.pipelines (organization_id, name, position, is_default, created_by)
        values (
          p_org, v_name,
          coalesce((select max(p.position) + 1 from public.pipelines p where p.organization_id = p_org), 0),
          false, v_uid)
        returning id into v_pipeline;
        v_pipelines := 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end if;

    if v_pipeline is not null then
      -- what is missing, in template order: open stages, then a won / lost stage of a kind the pipeline lacks
      select coalesce(jsonb_agg(e.value order by e.n) filter (where e.value ->> 'kind' = 'open'), '[]'::jsonb),
             coalesce(jsonb_agg(e.value order by e.n) filter (where e.value ->> 'kind' <> 'open'), '[]'::jsonb)
        into v_open, v_closed
        from jsonb_array_elements(v_t -> 'pipeline' -> 'stages') with ordinality as e(value, n)
       where not exists (
               select 1 from public.stages s
                where s.organization_id = p_org and s.pipeline_id = v_pipeline
                  and (btrim(s.name) = btrim(e.value ->> 'name')
                       or (e.value ->> 'kind' <> 'open' and s.kind::text = e.value ->> 'kind')));

      if jsonb_array_length(v_open) > 0 then
        select min(s.position) into v_pos from public.stages s
         where s.organization_id = p_org and s.pipeline_id = v_pipeline and s.kind <> 'open';
        if v_pos is not null then
          -- one update for all of them: the won / lost stages (and anything after) move down
          update public.stages s set position = s.position + jsonb_array_length(v_open)
           where s.organization_id = p_org and s.pipeline_id = v_pipeline and s.position >= v_pos;
        else
          select coalesce(max(s.position) + 1, 0) into v_pos from public.stages s
           where s.organization_id = p_org and s.pipeline_id = v_pipeline;
        end if;
        for v_item in select e.value from jsonb_array_elements(v_open) as e loop
          insert into public.stages (organization_id, pipeline_id, name, position, kind, probability, rot_days)
          values (p_org, v_pipeline, v_item ->> 'name', v_pos, 'open',
                  (v_item ->> 'probability')::smallint, (v_item ->> 'rot_days')::integer);
          v_pos := v_pos + 1;
          v_stages := v_stages + 1;
        end loop;
      end if;

      for v_item in select e.value from jsonb_array_elements(v_closed) as e loop
        insert into public.stages (organization_id, pipeline_id, name, position, kind, probability, rot_days)
        values (p_org, v_pipeline, v_item ->> 'name',
                coalesce((select max(s.position) + 1 from public.stages s
                           where s.organization_id = p_org and s.pipeline_id = v_pipeline), 0),
                (v_item ->> 'kind')::public.stage_kind,
                (v_item ->> 'probability')::smallint, (v_item ->> 'rot_days')::integer);
        v_stages := v_stages + 1;
      end loop;
    end if;
  end if;

  -- lead statuses (open), before the first converted / not relevant one
  select coalesce(array_agg(e.value order by e.n), '{}')
    into v_names
    from jsonb_array_elements_text(v_t -> 'statuses') with ordinality as e(value, n)
   where not exists (
           select 1 from public.lead_statuses s
            where s.organization_id = p_org and btrim(s.name) = btrim(e.value));
  if cardinality(v_names) > 0 then
    select min(s.position) into v_pos from public.lead_statuses s
     where s.organization_id = p_org and s.kind <> 'open';
    if v_pos is not null then
      update public.lead_statuses s set position = s.position + cardinality(v_names)
       where s.organization_id = p_org and s.position >= v_pos;
    else
      select coalesce(max(s.position) + 1, 0) into v_pos from public.lead_statuses s where s.organization_id = p_org;
    end if;
    foreach v_name in array v_names loop
      insert into public.lead_statuses (organization_id, name, kind, position, is_default)
      values (p_org, v_name, 'open', v_pos, false);
      v_pos := v_pos + 1;
      v_statuses := v_statuses + 1;
    end loop;
  end if;

  -- lead sources
  for v_name in select e.value from jsonb_array_elements_text(v_t -> 'sources') as e loop
    continue when exists (
      select 1 from public.lead_sources s
       where s.organization_id = p_org and btrim(s.name) = btrim(v_name));
    insert into public.lead_sources (organization_id, name, kind) values (p_org, v_name, 'other');
    v_sources := v_sources + 1;
  end loop;

  -- custom fields (the plan limit per object type is the table's trigger)
  for v_item in select e.value from jsonb_array_elements(v_t -> 'fields') as e loop
    continue when exists (
      select 1 from public.field_definitions f
       where f.organization_id = p_org and f.object_type = v_item ->> 'object_type'
         and (f.key = v_item ->> 'key' or btrim(f.label) = btrim(v_item ->> 'label')));
    begin
      insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, privacy_class, position, created_by)
      values (
        p_org, v_item ->> 'object_type', v_item ->> 'key', v_item ->> 'label', v_item ->> 'field_type',
        v_item -> 'options', v_item ->> 'privacy_class',
        coalesce((select max(f.position) + 1 from public.field_definitions f
                   where f.organization_id = p_org and f.object_type = v_item ->> 'object_type'), 0),
        v_uid);
      v_fields := v_fields + 1;
    exception when sqlstate 'P0001' then
      get stacked diagnostics v_hint = pg_exception_hint;
      if coalesce(v_hint, '') not like 'limit:%' then
        raise;
      end if;
      v_limits := v_limits || v_hint;
    end;
  end loop;

  -- automations, switched off: the business turns on what it wants
  for v_item in select e.value from jsonb_array_elements(v_t -> 'automations') as e loop
    continue when exists (
      select 1 from public.automations a
       where a.organization_id = p_org
         and (a.template_key = 'industry:' || p_industry || ':' || (v_item ->> 'key')
              or btrim(a.name) = btrim(v_item ->> 'name')));
    insert into public.automations
      (organization_id, name, template_key, is_active, entity_type, trigger_type, trigger_config, conditions, actions, created_by)
    values (
      p_org, v_item ->> 'name', 'industry:' || p_industry || ':' || (v_item ->> 'key'), false,
      v_item ->> 'entity_type', v_item ->> 'trigger_type', v_item -> 'trigger_config', '[]'::jsonb,
      v_item -> 'actions', v_uid);
    v_automations := v_automations + 1;
  end loop;

  -- FLD-05 (wave 2): sample products, only with the product catalog in the plan (otherwise none, and no limit is
  -- reported); a name any product of the business has, archived ones too, is skipped; max_products is the table's
  -- quota trigger (products_quota), reported like the other limits. VRT-01: a kit's own products, its punch cards
  -- left for after the meeting types.
  v_has_products := app.org_has_feature(p_org, 'products');
  if v_has_products then
    for v_item in
      select e.value
        from jsonb_array_elements(case when v_kit is not null then v_kit -> 'products'
                                       else v_tpl_products end) as e
       where e.value ->> 'kind' <> 'punch_card'
    loop
      continue when exists (
        select 1 from public.products pr
         where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'name'));
      begin
        insert into public.products (organization_id, name, kind, price_agorot, price_includes_vat, vat_kind, billing)
        values (p_org, v_item ->> 'name', v_item ->> 'kind', (v_item ->> 'price_agorot')::bigint, false, 'taxable', v_item ->> 'billing');
        v_products := v_products + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;
  end if;

  if v_kit is not null then
    -- VRT-01: meeting types (CAL-08, every plan); the product link only to an offerable product of the kit's name
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'meeting_types') as e loop
      continue when exists (
        select 1 from public.meeting_types t
         where t.organization_id = p_org and lower(btrim(t.name)) = lower(btrim(v_item ->> 'name')));
      v_id := null;
      if v_has_products and jsonb_typeof(v_item -> 'product') = 'string' then
        select pr.id into v_id from public.products pr
         where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'product')
           and pr.is_active and pr.archived_at is null
         order by pr.created_at, pr.id
         limit 1;
      end if;
      begin
        insert into public.meeting_types (organization_id, name, duration_minutes, meeting_format, product_id,
                                          buffer_before_minutes, buffer_after_minutes, color, position)
        values (p_org, v_item ->> 'name', (v_item ->> 'duration_minutes')::integer, v_item ->> 'meeting_format', v_id,
                (v_item ->> 'buffer_before_minutes')::integer, (v_item ->> 'buffer_after_minutes')::integer,
                v_item ->> 'color',
                coalesce((select max(t.position) + 1 from public.meeting_types t where t.organization_id = p_org), 0));
        v_meeting_types := v_meeting_types + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'meeting_types:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- punch card products (PKG-01): only with the products flag and the punch_cards key; none and nothing reported otherwise
    if v_has_products and app.org_has_feature(p_org, 'punch_cards') then
      for v_item in select e.value from jsonb_array_elements(v_kit -> 'products') as e where e.value ->> 'kind' = 'punch_card' loop
        continue when exists (
          select 1 from public.products pr
           where pr.organization_id = p_org and btrim(pr.name) = btrim(v_item ->> 'name'));
        v_id := null;
        if jsonb_typeof(v_item -> 'punch' -> 'meeting_type') = 'string' then
          select t.id into v_id from public.meeting_types t
           where t.organization_id = p_org and lower(btrim(t.name)) = lower(btrim(v_item -> 'punch' ->> 'meeting_type'));
        end if;
        begin
          insert into public.products (organization_id, name, kind, price_agorot, price_includes_vat, vat_kind, billing,
                                       punch_entries, punch_validity_count, punch_validity_unit, punch_meeting_type_ids)
          values (p_org, v_item ->> 'name', 'punch_card', (v_item ->> 'price_agorot')::bigint, false, 'taxable', v_item ->> 'billing',
                  (v_item -> 'punch' ->> 'entries')::integer, (v_item -> 'punch' ->> 'validity_count')::integer,
                  v_item -> 'punch' ->> 'validity_unit', case when v_id is null then null else array[v_id] end);
          v_products := v_products + 1;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if coalesce(v_hint, '') not like 'limit:%' then
            raise;
          end if;
          v_limits := v_limits || v_hint;
        end;
      end loop;
    end if;

    -- message templates (MSG-02, every plan): DRAFT wording with its marker
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'message_templates') as e loop
      continue when exists (
        select 1 from public.message_templates m
         where m.organization_id = p_org and lower(btrim(m.name)) = lower(btrim(v_item ->> 'name')));
      begin
        insert into public.message_templates (organization_id, name, channel, message_type, subject, body, wording_version)
        values (p_org, v_item ->> 'name', v_item ->> 'channel', v_item ->> 'message_type', v_item ->> 'subject',
                v_item ->> 'body', 'kit-v' || v_version);
        v_message_templates := v_message_templates + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'message_templates:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- WhatsApp templates (WA-01, every plan)
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'whatsapp_templates') as e loop
      continue when exists (
        select 1 from public.whatsapp_templates w
         where w.organization_id = p_org and lower(btrim(w.name)) = lower(btrim(v_item ->> 'name')));
      begin
        insert into public.whatsapp_templates (organization_id, name, body, position)
        values (p_org, v_item ->> 'name', v_item ->> 'body',
                coalesce((select max(w.position) + 1 from public.whatsapp_templates w where w.organization_id = p_org), 0));
        v_whatsapp_templates := v_whatsapp_templates + 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') <> 'whatsapp_templates:max' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end loop;

    -- one web form, switched off; a custom field the business lacks, has inactive, or of a type public forms never show
    -- (FORM_EXCLUDED_TYPES in src/features/intake/fields.ts) is left out
    if not exists (select 1 from public.forms f
                    where f.organization_id = p_org and btrim(f.name) = btrim(v_kit -> 'form' ->> 'name')) then
      select coalesce(jsonb_agg(jsonb_build_object('key', e.value ->> 'key', 'required', (e.value ->> 'required')::boolean)
                                order by e.n), '[]'::jsonb)
        into v_fields_json
        from jsonb_array_elements(v_kit -> 'form' -> 'fields') with ordinality as e(value, n)
       where e.value ->> 'key' not like 'cf:%'
          or exists (select 1 from public.field_definitions fd
                      where fd.organization_id = p_org and fd.object_type = 'lead' and fd.is_active
                        and fd.field_type not in ('user', 'rich_text', 'duration', 'status', 'record_link', 'file')
                        and 'cf:' || fd.key = e.value ->> 'key');
      begin
        insert into public.forms (organization_id, kind, name, title, intro, submit_label, success_message, fields,
                                  owner_id, is_active, created_by)
        values (p_org, 'form', v_kit -> 'form' ->> 'name', v_kit -> 'form' ->> 'title', v_kit -> 'form' ->> 'intro',
                v_kit -> 'form' ->> 'submit_label', v_kit -> 'form' ->> 'success_message', v_fields_json,
                v_uid, false, v_uid);
        v_forms := 1;
      exception when sqlstate 'P0001' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if coalesce(v_hint, '') not like 'limit:%' then
          raise;
        end if;
        v_limits := v_limits || v_hint;
      end;
    end if;

    -- organization-wide lead views by the kit's status (LST-04's shape: {filters, sort, columns})
    for v_item in select e.value from jsonb_array_elements(v_kit -> 'views') as e loop
      continue when exists (
        select 1 from public.saved_views v
         where v.organization_id = p_org and v.object_type = v_item ->> 'object_type' and v.scope = 'org'
           and btrim(v.name) = btrim(v_item ->> 'name'));
      select s.id into v_id from public.lead_statuses s
       where s.organization_id = p_org and btrim(s.name) = btrim(v_item ->> 'status')
       order by s.position, s.created_at
       limit 1;
      continue when v_id is null;
      insert into public.saved_views (organization_id, object_type, name, config, scope, owner_id)
      values (p_org, v_item ->> 'object_type', v_item ->> 'name',
              jsonb_build_object('filters', jsonb_build_object('status', v_id::text), 'sort', null, 'columns', null),
              'org', v_uid);
      v_views := v_views + 1;
    end loop;
  end if;

  -- ADM-06: which version this business got (every call, complete or cut short by a limit)
  insert into app.industry_template_applications (organization_id, key, version, applied_by, complete)
  values (p_org, p_industry, v_version, v_uid, cardinality(v_limits) = 0);

  -- recorded only when complete: a template that a limit cut short is still offered
  if cardinality(v_limits) = 0 then
    update public.organizations o
       set industry_templates = o.industry_templates || p_industry
     where o.id = p_org and not (p_industry = any (o.industry_templates));
  end if;

  return jsonb_build_object(
    'added', jsonb_build_object(
      'pipelines', v_pipelines, 'stages', v_stages, 'statuses', v_statuses,
      'sources', v_sources, 'fields', v_fields, 'automations', v_automations, 'products', v_products,
      'meeting_types', v_meeting_types, 'message_templates', v_message_templates,
      'whatsapp_templates', v_whatsapp_templates, 'forms', v_forms, 'views', v_views),
    'limits', (select coalesce(jsonb_agg(distinct l), '[]'::jsonb) from unnest(v_limits) as l));
end;
$$;
revoke all on function public.apply_industry_template(uuid, text) from public, anon;
grant execute on function public.apply_industry_template(uuid, text) to authenticated;
