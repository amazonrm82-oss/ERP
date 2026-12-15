-- =============================================================================
-- PKG-03 on WhatsApp: the punch card notices go through approved Meta templates (owner's answer (773) ג, 15 December 2026)
-- =============================================================================
-- Until now PKG-03's chooser (app.punch_card_notice_template) could pick WhatsApp from a message template; such a job has no
-- send row, so the WhatsApp composer refused it 'whatsapp_unsupported' and told the owners every business day. Owner (773) ג:
-- two utility templates the business submits for Meta's approval (entries left, last day near); until they are approved the
-- notice goes to the next channel (SMS or email) as before, with no notice to the owners; WhatsApp stays offered.
-- * public.whatsapp_cloud_templates.punch_card_kind (null | 'low' | 'expiry'): owners and admins mark a template as the
--   business's punch card notice of that kind (column grant; the update policy of the table: owners/admins of a writable
--   business). The guard refuses a mark on a template that is not a utility template with exactly 3 variables
--   ({{1}} the customer's first name, {{2}} the card's name, {{3}} the entries left (low) or the last day (expiry); hint
--   whatsapp_template:punch_card), judged again on every change of the content; one marked template per business, kind and
--   language (unique index whatsapp_cloud_templates_punch_card_one, 23505). The mark is not content: a submitted or approved
--   template can be marked or unmarked.
-- * app.whatsapp_sends.automatic (null | 'punch_card') and notice_kind (low | expiry), server only: a send the server
--   queued, with no sender (whatsapp_sends_automatic_shape: a utility template to a contact, sent_by null, the kind set;
--   added not valid here and validated in _punch_card_whatsapp_validate.sql). The composer accepts a send with no sender
--   only with this mark, and refuses it when the template's mark no longer equals its kind.
-- * public.claim_jobs (021151's body plus one stamp): a message.send claim stamps the channels the worker asked for in
--   app.message_channels_asked (at most once a minute per channel); app.message_channel_asked(channel) = asked in the
--   last day. A deployment without a WhatsApp provider never asks for 'whatsapp', so no punch card notice goes there.
--   Pinned in test 284.
-- * app.punch_card_whatsapp_template(org, contact, kind) (definer, no grants): the approved, marked utility template with 3
--   variables, in the customer's language (app.template_locale_ok), only while the WhatsApp path can send: a worker asked
--   for the channel (app.message_channel_asked), the key whatsapp_inbox, a live verified connection with a token
--   (app.whatsapp_send_connection), a loaded wallet with a utility price and room for one utility charge (down to minus
--   app.whatsapp_service_overdraft()), and the live contact's phone and first name (a value Meta accepts). Else null.
-- * app.punch_card_notice_template (021467's body): now the SMS and email choice only (the preferred channel, then SMS,
--   then email, from the message templates as before; a message template on channel whatsapp is no longer chosen).
-- * app.punch_card_notice_choice(org, contact, kind, card) (definer, no grants): WhatsApp only when the contact PREFERS it,
--   the template above exists and the card's values can be filled (app.punch_card_whatsapp_values); then that Cloud
--   template's id with channel 'whatsapp'; else app.punch_card_notice_template. HEB-07 (685) ב: an English customer reaches
--   WhatsApp only through an English Cloud template, else the first of SMS and email as before. Read by
--   app.send_punch_card_alerts, app.punch_card_notice_targets (021183's body) and app.punch_card_customer_notices_english.
-- * app.punch_card_whatsapp_values(org, card, contact, kind, language) (definer, no grants): the three values from the card,
--   judged by app.whatsapp_variable_ok, put in English for an English template (app.message_values_english); null = cannot.
-- * app.punch_card_whatsapp_enqueue (definer, no grants): one message.send (payload {channel whatsapp, contact_id,
--   message_type punch_card_notice, punch_card_id, event_at}, ids only) and its send row (kind template, category utility,
--   sent_by null, automatic 'punch_card').
-- * app.send_punch_card_alerts (021183's body): a WhatsApp choice goes through the enqueue above, never through
--   app.message_template_sendable / app.message_send_refused (no owners' notice); an enqueue that makes no job falls back
--   to the SMS and email choice.
-- * public.whatsapp_job_compose (021498's body): the sender check holds for a person's send only; an automatic punch card send
--   is judged as PKG-03's FUTURE SENDER: the payload's type and card, the card re-read (active, held or paid for by the job's
--   contact, not past its last day), the punch_cards key, the business's customer-messages switch, the template still marked;
--   the values filled again from the card now (refusals card_changed, feature_off, messages_off, template_changed). Then the
--   template path as for a person (approval, consent as a service category, the wallet charge). Pinned in test 479.
-- * app.punch_card_customer_notices_english (021467's body): the English-template gap looks at SMS and email only.
-- * A WhatsApp job with no send row is still refused 'whatsapp_unsupported' with the owners' notice (legacy jobs).
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The mark on the business's WhatsApp templates
-- ----------------------------------------------------------------------------
alter table public.whatsapp_cloud_templates add column if not exists punch_card_kind text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_cloud_templates_punch_card_kind'
                  and conrelid = 'public.whatsapp_cloud_templates'::regclass) then
    alter table public.whatsapp_cloud_templates add constraint whatsapp_cloud_templates_punch_card_kind
      check (punch_card_kind is null or punch_card_kind in ('low', 'expiry')) not valid;
  end if;
end;
$$;
create unique index if not exists whatsapp_cloud_templates_punch_card_one
  on public.whatsapp_cloud_templates (organization_id, punch_card_kind, language) where punch_card_kind is not null;
grant select (punch_card_kind) on public.whatsapp_cloud_templates to authenticated;
grant update (punch_card_kind) on public.whatsapp_cloud_templates to authenticated;
comment on column public.whatsapp_cloud_templates.punch_card_kind is
  'PKG-03 (773) ג: the business''s punch card notice of this kind (low | expiry); a utility template with 3 variables';

-- ----------------------------------------------------------------------------
-- An automatic send has no sender, only a mark
-- ----------------------------------------------------------------------------
alter table app.whatsapp_sends add column if not exists automatic text;
-- review 4: the notice's kind (low | expiry), so the composer refuses when the template's mark no longer equals it
alter table app.whatsapp_sends add column if not exists notice_kind text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_sends_automatic_shape'
                  and conrelid = 'app.whatsapp_sends'::regclass) then
    alter table app.whatsapp_sends add constraint whatsapp_sends_automatic_shape
      check ((automatic is null and notice_kind is null)
             or (automatic = 'punch_card' and notice_kind in ('low', 'expiry') and kind = 'template' and category = 'utility'
                 and sent_by is null and contact_id is not null and lead_id is null)) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Review 3: the message channels a worker has a provider for. public.claim_jobs stamps the channels it was asked for
-- (p_channels of a message.send claim), at most once a minute per channel; a channel asked in the last day is "asked"
-- ----------------------------------------------------------------------------
create table if not exists app.message_channels_asked (
  channel       text primary key check (channel in ('email', 'sms', 'whatsapp')),
  last_asked_at timestamptz not null
);
alter table app.message_channels_asked enable row level security;
revoke all on app.message_channels_asked from public, anon, authenticated, service_role;
-- one row per channel, made here, so a claim only updates (never "asked" until a worker asks)
insert into app.message_channels_asked (channel, last_asked_at)
values ('email', 'epoch'), ('sms', 'epoch'), ('whatsapp', 'epoch')
on conflict (channel) do nothing;

create or replace function app.message_channel_asked(p_channel text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from app.message_channels_asked a
                  where a.channel = p_channel and a.last_asked_at > now() - interval '1 day')
$$;
revoke all on function app.message_channel_asked(text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.claim_jobs: 021151's body plus the channels stamp (review 3)
-- ----------------------------------------------------------------------------
create or replace function public.claim_jobs(p_kinds text[], p_limit integer default 20, p_lease_seconds integer default 120,
                                             p_channels text[] default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 900));
  v_result jsonb;
begin
  if p_kinds is null or cardinality(p_kinds) = 0 then
    return '[]'::jsonb;
  end if;

  -- a worker asked for these kinds now (app.job_wake_kinds wakes it every minute for them); at most once a minute
  -- per kind, and never waiting on another worker's open claim (skip locked)
  update app.job_kind_seen s set last_claimed_at = now()
   where s.kind in (select x.kind from app.job_kind_seen x
                     where x.kind = any (p_kinds)
                       and (x.last_claimed_at is null or x.last_claimed_at < now() - interval '1 minute')
                     for update skip locked);

  -- PKG-03 (773) ג review 3: the message channels this worker has a provider for, at most once a minute per channel
  if 'message.send' = any (p_kinds) and p_channels is not null then
    -- (the three rows exist; never waiting on another worker's open claim, as the kinds above)
    update app.message_channels_asked a set last_asked_at = now()
     where a.channel in (select x.channel from app.message_channels_asked x
                          where x.channel = any (p_channels) and x.last_asked_at < now() - interval '1 minute'
                          for update skip locked);
  end if;

  -- a lease that ran out on the last try: the job is dead
  update app.jobs j
     set status = 'dead', lease_id = null, locked_until = null, finished_at = now(),
         last_error = 'lease expired'
   where j.id in (select x.id from app.jobs x
                   where x.status = 'running' and x.locked_until < now()
                     and x.attempts >= app.job_max_attempts() and x.kind = any (p_kinds)
                     and app.job_channel_asked(x.kind, x.payload, p_channels)
                   for update skip locked);

  with orgs as (
    select j.organization_id, min(j.next_run_at) as first_at
      from app.jobs j
     where j.kind = any (p_kinds)
       and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
            or (j.status = 'running' and j.locked_until < now()))
       -- never past the last try (review L-b): such a job never takes a place another business's or job's turn needs
       and j.attempts < app.job_max_attempts()
       -- MSG-01: a message of a channel the worker has no provider for is not claimed; it waits, uncounted
       and app.job_channel_asked(j.kind, j.payload, p_channels)
     group by j.organization_id
     order by first_at
     limit 500
  ), cand as (
    select c.id, c.rn, c.next_run_at
      from orgs o
      cross join lateral (
        select j.id, j.next_run_at, row_number() over (order by j.next_run_at, j.id) as rn
          from app.jobs j
         where j.organization_id = o.organization_id
           and j.kind = any (p_kinds)
           and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
                or (j.status = 'running' and j.locked_until < now()))
           and j.attempts < app.job_max_attempts()
           and app.job_channel_asked(j.kind, j.payload, p_channels)
         order by j.next_run_at, j.id
         limit v_limit
      ) c
  ), picked as (
    select j.id, c.rn, c.next_run_at as due_at
      from app.jobs j
      join cand c on c.id = j.id
     where ((j.status in ('queued', 'failed') and j.next_run_at <= now())
            or (j.status = 'running' and j.locked_until < now()))
       -- never past the last try: a job the dead-on-last-try update skipped (locked) waits for the next claim
       and j.attempts < app.job_max_attempts()
       and app.job_channel_asked(j.kind, j.payload, p_channels)
     order by c.rn, c.next_run_at, c.id
     limit v_limit
     for update of j skip locked
  ), claimed as (
    update app.jobs j
       set status = 'running', attempts = j.attempts + 1, lease_id = gen_random_uuid(),
           locked_until = now() + v_lease, started_at = now()
      from picked p
     where j.id = p.id
    returning j.id, j.lease_id, j.kind, j.organization_id, j.payload, j.attempts, p.rn, p.due_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'lease', c.lease_id, 'kind', c.kind, 'organization_id', c.organization_id,
           'payload', c.payload, 'attempt', c.attempts) order by c.rn, c.due_at, c.id), '[]'::jsonb)
    into v_result
    from claimed c;
  return v_result;
end;
$$;
revoke all on function public.claim_jobs(text[], integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.claim_jobs(text[], integer, integer, text[]) to service_role;

-- ----------------------------------------------------------------------------
-- app.whatsapp_cloud_templates_guard: 021498's body plus the punch card mark's rule
-- ----------------------------------------------------------------------------
create or replace function app.whatsapp_cloud_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.meta_template_id := null;
    new.submitted_at := null;
    new.decided_at := null;
    new.created_by := auth.uid();
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('whatsapp_cloud_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.whatsapp_cloud_templates t where t.organization_id = new.organization_id) >= 100 then
      raise exception 'too many WhatsApp templates' using errcode = 'P0001', hint = 'whatsapp_cloud_templates:max';
    end if;
  elsif (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body) then
    -- a person's change of the content (the server changes only the status columns): a draft or a rejected template only
    if old.status not in ('draft', 'rejected') then
      raise exception 'a submitted template is not changed' using errcode = 'P0001', hint = 'whatsapp_template:locked';
    end if;
    if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'whatsapp_inbox'), false) then
      raise exception 'WhatsApp is not in the plan' using errcode = 'P0001', hint = 'feature:whatsapp_inbox';
    end if;
    new.status := 'draft';
    new.rejection_code := null;
    new.decided_at := null;
    new.submitted_at := null;
  end if;
  new.variables := app.whatsapp_template_variables(new.body);
  if new.variables < 0 then
    raise exception 'the template''s variables are not numbered 1, 2, 3' using errcode = 'P0001', hint = 'whatsapp_template:variables';
  end if;
  -- review (1): a marketing template carries the spam law's envelope, judged on every new or changed content
  if new.category = 'marketing'
     and (tg_op = 'INSERT' or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and app.whatsapp_marketing_envelope_problem(new.body) is not null then
    raise exception 'a marketing template needs its envelope' using errcode = 'P0001', hint = 'whatsapp_template:marketing_envelope';
  end if;
  -- PKG-03 (773) ג: a template marked as the business's punch card notice is a utility template with exactly 3 variables
  -- ({{1}} first name, {{2}} card name, {{3}} entries left or the last day), judged on a new mark and on every change of the
  -- content of a marked template
  if new.punch_card_kind is not null
     and (tg_op = 'INSERT' or new.punch_card_kind is distinct from old.punch_card_kind
          or (new.name, new.language, new.category, new.body) is distinct from (old.name, old.language, old.category, old.body))
     and (new.category <> 'utility' or new.variables <> 3) then
    raise exception 'a punch card template is a utility template with 3 variables' using errcode = 'P0001', hint = 'whatsapp_template:punch_card';
  end if;
  return new;
end;
$$;
revoke all on function app.whatsapp_cloud_templates_guard() from public, anon, authenticated;
create or replace trigger whatsapp_cloud_templates_guard before insert or update on public.whatsapp_cloud_templates
  for each row execute function app.whatsapp_cloud_templates_guard();

-- ----------------------------------------------------------------------------
-- The values {{1}} first name, {{2}} card name, {{3}} entries left (low) or the last day (expiry); null = cannot be filled
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_whatsapp_values(p_org uuid, p_card uuid, p_contact uuid, p_kind text, p_language text)
returns text[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_card public.punch_cards;
  v_first text;
  v_left integer;
  v_values jsonb;
  v_out text[];
begin
  if p_kind is null or p_kind not in ('low', 'expiry') then
    return null;
  end if;
  select * into v_card from public.punch_cards c where c.organization_id = p_org and c.id = p_card;
  if v_card.id is null or v_card.status <> 'active' or p_contact is null
     or (v_card.contact_id is distinct from p_contact and v_card.payer_contact_id is distinct from p_contact) then
    return null;
  end if;
  if p_kind = 'expiry' and v_card.expires_on is null then
    return null;
  end if;
  select btrim(c.first_name) into v_first from public.contacts c
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  select v_card.entries_total - count(*)::integer into v_left from public.punch_card_uses u
   where u.organization_id = p_org and u.card_id = v_card.id and u.returned_at is null;
  -- as the SMS composer fills {כניסות} and {תאריך}
  v_values := jsonb_build_object('כניסות', app.punch_card_entries_text(v_left),
                                 'תאריך', app.sms_hebrew_date(v_card.expires_on, false));
  if p_language = 'en' then
    v_values := app.message_values_english(v_values);
  end if;
  v_out := array[v_first, btrim(v_card.name),
                 case when p_kind = 'low' then v_values ->> 'כניסות' else v_values ->> 'תאריך' end];
  if exists (select 1 from unnest(v_out) x where x is null or not app.whatsapp_variable_ok(x)) then
    return null;
  end if;
  return v_out;
end;
$$;
revoke all on function app.punch_card_whatsapp_values(uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The business's approved punch card template of a kind for this contact, while WhatsApp can send to them
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_whatsapp_template(p_org uuid, p_contact uuid, p_kind text) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select t.id
    from public.contacts c
    join public.whatsapp_cloud_templates t
      on t.organization_id = c.organization_id and t.punch_card_kind = p_kind and t.status = 'approved'
     and t.category = 'utility' and t.variables = 3
     -- HEB-07: an English template only for a customer who prefers English, and only it for them
     and app.template_locale_ok(t.language, c.preferred_locale)
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
     and nullif(btrim(coalesce(c.phone_e164, '')), '') is not null
     and nullif(btrim(coalesce(c.first_name, '')), '') is not null
     and app.whatsapp_variable_ok(btrim(c.first_name))
     -- review 3: a worker has a WhatsApp provider (it asked for the channel in the last day)
     and app.message_channel_asked('whatsapp')
     and coalesce(app.org_has_feature(p_org, 'whatsapp_inbox'), false)
     and app.whatsapp_send_connection(p_org) is not null
     -- review 1: a loaded wallet with room for one utility charge (utility goes down to minus the service overdraft)
     and exists (select 1 from app.whatsapp_balances b
                   join app.whatsapp_prices p on p.category = 'utility' and p.price_agorot is not null
                  where b.organization_id = p_org and b.loaded_at is not null
                    and b.balance_agorot - p.price_agorot >= -app.whatsapp_service_overdraft())
   order by t.created_at, t.id
   limit 1
$$;
revoke all on function app.punch_card_whatsapp_template(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.punch_card_notice_template: 021467's body, the SMS and email choice only (a message template on WhatsApp is not sent:
-- Meta needs its own approval; app.punch_card_notice_choice adds the business's Cloud template)
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_notice_template(p_org uuid, p_contact uuid, p_kind text)
 RETURNS TABLE(template_id uuid, channel text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select t.id, t.channel
    from public.contacts c
    cross join lateral (
      select ch, ord from (values (c.preferred_channel, 0), ('sms', 1), ('email', 3)) v(ch, ord)
       where ch in ('sms', 'email')
    ) o
    join public.message_templates t
      on t.organization_id = c.organization_id and t.channel = o.ch and t.is_active
     and t.message_type = 'punch_card_notice' and t.notice_kind = 'punch_card_' || p_kind
     -- HEB-07: an English template only for a customer who prefers English, and first for them
     and app.template_locale_ok(t.locale, c.preferred_locale)
   where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
     and nullif(btrim(case when o.ch = 'email' then c.email else c.phone_e164 end), '') is not null
     -- SMS-06 follow-up (item 3): SMS only while the business's SMS channel is open (a balance loaded, not cleared)
     and (o.ch <> 'sms' or app.sms_channel_open(p_org))
     -- HEB-07 (685) ב: an English customer only on the first channel the chooser can reach them on
     and (c.preferred_locale is distinct from 'en' or o.ord = (
           select min(f.ord) from (values (c.preferred_channel, 0), ('sms', 1), ('email', 3)) f(ch, ord)
            where f.ch in ('sms', 'email')
              and nullif(btrim(case when f.ch = 'email' then c.email else c.phone_e164 end), '') is not null
              and (f.ch <> 'sms' or app.sms_channel_open(p_org))))
   order by o.ord, (t.locale = 'en') desc, t.created_at, t.id
   limit 1
$function$;
revoke all on function app.punch_card_notice_template(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The choice for one card and person: the business's approved WhatsApp template when the contact prefers WhatsApp and it
-- can be sent with the card's values now (review 2: the same values the enqueue fills), else SMS and email
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_notice_choice(p_org uuid, p_contact uuid, p_kind text, p_card uuid)
returns table(template_id uuid, channel text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_wa uuid;
  v_language text;
begin
  if exists (select 1 from public.contacts c
              where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
                and c.preferred_channel = 'whatsapp') then
    v_wa := app.punch_card_whatsapp_template(p_org, p_contact, p_kind);
    if v_wa is not null then
      select t.language into v_language from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = v_wa;
      if app.punch_card_whatsapp_values(p_org, p_card, p_contact, p_kind, v_language) is not null then
        return query select v_wa, 'whatsapp'::text;
        return;
      end if;
    end if;
  end if;
  return query select nt.template_id, nt.channel from app.punch_card_notice_template(p_org, p_contact, p_kind) nt;
end;
$$;
revoke all on function app.punch_card_notice_choice(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The automatic send: the job (ids only) and its send row
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_whatsapp_enqueue(p_org uuid, p_contact uuid, p_card uuid, p_kind text, p_template uuid,
                                                           p_event_at text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tpl public.whatsapp_cloud_templates;
  v_vars text[];
  v_job uuid;
begin
  select * into v_tpl from public.whatsapp_cloud_templates t
   where t.organization_id = p_org and t.id = p_template and t.punch_card_kind = p_kind
     and t.status = 'approved' and t.category = 'utility' and t.variables = 3;
  if v_tpl.id is null then
    return null;
  end if;
  v_vars := app.punch_card_whatsapp_values(p_org, p_card, p_contact, p_kind, v_tpl.language);
  if v_vars is null then
    return null;
  end if;
  -- THE SENDER (public.whatsapp_job_compose) re-reads the card by punch_card_id, scoped to the job's business and contact,
  -- and fills the values again from it
  v_job := app.enqueue_job(p_org, 'message.send',
                           jsonb_build_object('channel', 'whatsapp', 'contact_id', p_contact, 'message_type', 'punch_card_notice',
                                              'punch_card_id', p_card, 'event_at', p_event_at));
  insert into app.whatsapp_sends (job_id, organization_id, contact_id, kind, template_id, variables, category, sent_by, automatic,
                                  notice_kind)
  values (v_job, p_org, p_contact, 'template', v_tpl.id, v_vars, 'utility', null, 'punch_card', p_kind);
  return v_job;
end;
$$;
revoke all on function app.punch_card_whatsapp_enqueue(uuid, uuid, uuid, text, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.send_punch_card_alerts: 021183's body; a WhatsApp choice goes through app.punch_card_whatsapp_enqueue
-- ----------------------------------------------------------------------------
create or replace function app.send_punch_card_alerts(p_orgs uuid[] default null) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row record;
  v_org uuid;
  v_rep uuid;
  v_kind text;
  v_template uuid;
  v_channel text;
  v_problem text;
  v_job uuid;
  v_event_day date;
  -- PKG-06 (151): the contacts the customer's message goes to
  v_target uuid;
  v_first_job uuid;
  v_done integer := 0;
  v_served uuid[] := '{}'::uuid[];
begin
  -- (140) a business that lost the key starts afresh when it gains it again
  update app.punch_card_alert_orgs a set active = false
   where a.active and (p_orgs is null or a.organization_id = any (p_orgs))
     and not coalesce(app.org_has_feature(a.organization_id, 'punch_cards'), false);

  -- (140)/(141) a business seen with the key for the first time (release, an upgrade): its templates while it has none,
  -- and every card that already meets an alert marked done without a notice
  for v_org in
    select o.id from public.organizations o
     where (p_orgs is null or o.id = any (p_orgs))
       and o.deleted_at is null
       and app.org_has_feature(o.id, 'punch_cards')
       and not exists (select 1 from app.punch_card_alert_orgs a where a.organization_id = o.id and a.active)
     order by o.id
  loop
    begin
      perform app.seed_punch_card_message_templates(v_org);
    exception when others then
      raise warning 'crm-punch-card-alerts: templates not seeded for business % (SQLSTATE %)', v_org, sqlstate;
    end;
    begin
      perform app.punch_card_alert_baseline(v_org);
      insert into app.punch_card_alert_orgs (organization_id, active, started_at, seed_tried_on)
      values (v_org, true, now(), current_date)
      on conflict (organization_id) do update set active = true, started_at = excluded.started_at,
                                                  seed_tried_on = excluded.seed_tried_on;
    exception when others then
      raise warning 'crm-punch-card-alerts: business % not started (SQLSTATE %)', v_org, sqlstate;
    end;
  end loop;

  -- (141, review finding 5; re-review finding 4) a started business with a mark never seeded (the cap was in the way) is
  -- tried again, at most once a day
  for v_org in
    select a.organization_id from app.punch_card_alert_orgs a
     where a.active and (p_orgs is null or a.organization_id = any (p_orgs))
       and a.seed_tried_on is distinct from current_date
       and (select count(*) from app.punch_card_template_seeds s where s.organization_id = a.organization_id) < 2
       and app.org_has_feature(a.organization_id, 'punch_cards')
     order by a.seed_tried_on nulls first, a.organization_id
     limit 200
  loop
    update app.punch_card_alert_orgs a set seed_tried_on = current_date where a.organization_id = v_org;
    begin
      perform app.seed_punch_card_message_templates(v_org);
    exception when others then
      raise warning 'crm-punch-card-alerts: templates not seeded for business % (SQLSTATE %)', v_org, sqlstate;
    end;
  end loop;

  -- the rep's notices
  for v_row in
    select z.* from (
      select c.*, tn.served_at,
             -- a card that failed before goes after the fresh ones, so failing rows never starve the rest
             row_number() over (partition by c.organization_id order by c.last_attempt_at nulls first, c.expires_on nulls last, c.card_id, c.kind) as n
        from app.punch_card_alert_candidates(p_orgs) c
        join app.punch_card_alert_orgs a on a.organization_id = c.organization_id and a.active
        left join app.punch_card_alert_turns tn on tn.organization_id = c.organization_id
       where c.writable and c.after_eight
    ) z
     where z.n <= app.punch_card_alert_per_org()
     -- businesses take turns: every business's first card, then every business's second, ...; among businesses, the one
     -- served longest ago first, so a business with many cards never blocks another
     order by z.n, z.served_at nulls first, z.organization_id, z.last_attempt_at nulls first, z.card_id, z.kind
     limit app.punch_card_alert_limit()
  loop
    v_rep := null;
    if not (v_row.organization_id = any (v_served)) then
      v_served := v_served || v_row.organization_id;
    end if;
    begin
      -- the contact's owner while an active full-seat member who is not a viewer
      select m.user_id into v_rep
        from public.contacts ct
        join public.memberships m
          on m.organization_id = ct.organization_id and m.user_id = ct.owner_id
         and m.status = 'active' and m.role <> 'viewer' and m.seat_type = 'full'
       where ct.organization_id = v_row.organization_id and ct.id = v_row.contact_id;

      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_row.organization_id, r.user_id, 'punch_card',
             app.punch_card_alert_title(v_row.kind, v_row.remaining, v_row.expires_on - v_row.today),
             app.punch_card_alert_body(v_row.name, v_row.remaining, v_row.entries_total, v_row.expires_on),
             'contact', v_row.contact_id
        from (select v_rep as user_id where v_rep is not null
              union all
              -- else every active owner and admin
              select m.user_id from public.memberships m
               where v_rep is null and m.organization_id = v_row.organization_id and m.status = 'active'
                 and m.role in ('owner', 'admin')) r;

      -- PKG-03 (127)-(129): the customer's side waits beside it, while the business sends customer messages
      if v_row.customer_messages then
        insert into app.punch_card_customer_notices (organization_id, card_id, kind)
        values (v_row.organization_id, v_row.card_id, v_row.kind)
        on conflict (card_id, kind) do nothing;
      end if;

      insert into app.punch_card_alerts_sent (organization_id, card_id, kind, done_at)
      values (v_row.organization_id, v_row.card_id, v_row.kind, now())
      on conflict (card_id, kind) do update set done_at = excluded.done_at;
      v_done := v_done + 1;
    exception when others then
      -- tried again on a later run, after the fresh ones; skipped after 3 failures. One redacted line: card id and SQLSTATE
      insert into app.punch_card_alerts_sent (organization_id, card_id, kind, failures, last_attempt_at)
      values (v_row.organization_id, v_row.card_id, v_row.kind, 1, now())
      on conflict (card_id, kind)
        do update set failures = app.punch_card_alerts_sent.failures + 1, last_attempt_at = excluded.last_attempt_at;
      raise warning 'crm-punch-card-alerts: card % (%) failed (SQLSTATE %)%', v_row.card_id, v_row.kind, sqlstate,
        case when coalesce((select s.failures from app.punch_card_alerts_sent s
                             where s.card_id = v_row.card_id and s.kind = v_row.kind), 0) >= 3
             then ', skipped after 3 failures' else '' end;
    end;
  end loop;

  -- waiting customer rows that can never be sent are closed with a reason, no message (re-review finding 3)
  update app.punch_card_customer_notices w
     set done_at = now(),
         closed_reason = case
           when c.id is null or c.status <> 'active' then 'card_inactive'
           when c.expires_on is not null
                and c.expires_on < (now() at time zone app.intake_zone(o.timezone))::date then 'card_expired'
           when ct.id is null or ct.deleted_at is not null then 'contact_gone'
           else 'messages_off'
         end
    from public.organizations o
    left join public.punch_card_alert_settings st on st.organization_id = o.id
    left join public.punch_cards c on c.organization_id = o.id
    left join public.contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
   where o.id = w.organization_id and c.id = w.card_id
     and w.done_at is null
     and (p_orgs is null or w.organization_id = any (p_orgs))
     and (c.status <> 'active'
          or (c.expires_on is not null and c.expires_on < (now() at time zone app.intake_zone(o.timezone))::date)
          or ct.id is null or ct.deleted_at is not null
          or not coalesce(st.customer_messages, false));

  -- the customer's messages: one card at a time, the message its waiting rows call for now
  for v_row in
    with waiting as (
      select w.organization_id, w.card_id,
             bool_or(w.kind = 'expiry' and w.done_at is null and w.failures < 3) as expiry_waits,
             bool_or(w.kind = 'low' and w.done_at is null and w.failures < 3) as low_waits,
             max(w.last_attempt_at) as last_attempt_at
        from app.punch_card_customer_notices w
       where (p_orgs is null or w.organization_id = any (p_orgs))
         and w.done_at is null and w.failures < 3
       group by w.organization_id, w.card_id
    ),
    judged as (
      select w.*, c.contact_id, c.expires_on, s.low_entries, og.zone, og.today,
             c.entries_total - (select count(*) from public.punch_card_uses u
                                 where u.organization_id = c.organization_id and u.card_id = c.id
                                   and u.returned_at is null)::integer as remaining,
             (select count(*) from public.punch_card_uses u
               where u.organization_id = c.organization_id and u.card_id = c.id and u.returned_at is null)::integer as used
        from waiting w
        join app.punch_card_alert_orgs a on a.organization_id = w.organization_id and a.active
        join public.punch_card_alert_settings s on s.organization_id = w.organization_id and s.customer_messages
        join public.punch_cards c on c.organization_id = w.organization_id and c.id = w.card_id and c.status = 'active'
        join public.contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id and ct.deleted_at is null
        cross join lateral (
          select app.intake_zone(o.timezone) as zone, (now() at time zone app.intake_zone(o.timezone))::date as today,
                 (now() at time zone app.intake_zone(o.timezone))::time >= time '08:00' as after_eight
            from public.organizations o where o.id = w.organization_id
        ) og
       where og.after_eight and app.org_writable(w.organization_id) and app.org_has_feature(w.organization_id, 'punch_cards')
         and (c.expires_on is null or c.expires_on >= og.today)
    ),
    chosen as (
      select j.*,
             case
               when j.expiry_waits and j.remaining > 0 then 'expiry'
               -- (148) ב after the first use that leaves the card at or under the number
               when j.low_waits and j.used > 0 and j.low_entries > 0 and j.remaining <= j.low_entries then 'low'
             end as send_kind,
             row_number() over (partition by j.organization_id order by j.last_attempt_at nulls first, j.card_id) as n
        from judged j
    )
    select * from chosen
     where send_kind is not null and n <= app.punch_card_alert_per_org()
     order by n, organization_id, card_id
     limit app.punch_card_alert_limit()
  loop
    v_kind := v_row.send_kind;
    v_template := null;
    v_channel := null;
    v_problem := null;
    v_job := null;
    begin
      v_first_job := null;
      -- PKG-06 (151) ג: the holder (the service recipient) and the payer beside it, or the payer only
      foreach v_target in array app.punch_card_notice_targets(v_row.organization_id, v_row.card_id, v_kind) loop
      v_template := null;
      v_channel := null;
      v_problem := null;
      v_job := null;
      select nt.template_id, nt.channel into v_template, v_channel
        from app.punch_card_notice_choice(v_row.organization_id, v_target, v_kind, v_row.card_id) nt;
      if v_template is not null and v_channel = 'whatsapp' then
        -- (773) ג: the business's approved Cloud template (the choice picked it only when it can go): the job and its send
        -- row; nothing is told to the owners
        v_event_day := case when v_kind = 'expiry' then v_row.expires_on
                            else least(v_row.expires_on, v_row.today + 7) end;
        v_job := app.punch_card_whatsapp_enqueue(
          v_row.organization_id, v_target, v_row.card_id, v_kind, v_template,
          to_char(((v_event_day + 1)::timestamp at time zone v_row.zone) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
        -- review 2: no job made = the SMS and email choice, never a notice marked done with nothing queued
        v_template := null;
        v_channel := null;
        if v_job is null then
          select nt.template_id, nt.channel into v_template, v_channel
            from app.punch_card_notice_template(v_row.organization_id, v_target, v_kind) nt;
        end if;
      end if;
      if v_template is not null then
        v_problem := app.message_template_sendable(v_row.organization_id, v_template);
        if v_problem is null then
          -- review finding 1: every message ends; held past its event (no provider for the channel, a pause) it is
          -- cancelled instead of going out stale: the end of the card's last day, else of the day 7 days from today
          -- (re-review finding 2) a few-left message ends at least(the last day, today + 7); least() skips a null
          v_event_day := case when v_kind = 'expiry' then v_row.expires_on
                              else least(v_row.expires_on, v_row.today + 7) end;
          -- THE FUTURE SENDER of a punch_card_notice MUST re-read the card by punch_card_id, scoped to the job's
          -- business AND its contact_id, and send nothing unless the card is still active and held by that contact,
          -- or paid for by it (PKG-06: punch_cards.payer_contact_id)
          -- (a card cancelled, transferred or merged away since the job was queued says nothing true any more); it
          -- fills {כניסות} with app.punch_card_entries_text / punchEntriesText and {תאריך} with the card's expires_on
          v_job := app.enqueue_job(
            v_row.organization_id, 'message.send',
            jsonb_build_object('channel', v_channel, 'contact_id', v_target, 'message_type', 'punch_card_notice',
                               'template_id', v_template, 'punch_card_id', v_row.card_id,
                               'event_at', to_char(((v_event_day + 1)::timestamp at time zone v_row.zone) at time zone 'UTC',
                                                   'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
        else
          -- the template cannot be sent as it is: the owners and admins are told (once a template and reason a day)
          perform app.message_send_refused(v_row.organization_id, v_template, v_problem);
        end if;
      end if;
      v_first_job := coalesce(v_first_job, v_job);
      end loop;
      update app.punch_card_customer_notices w set done_at = now(), job_id = v_first_job
       where w.card_id = v_row.card_id and w.kind = v_kind;
      -- the expiry message covers a few-left one only while that one is due itself (re-review finding 1); one still
      -- waiting for its first use stays waiting
      if v_kind = 'expiry' and v_row.used > 0 and v_row.low_entries > 0 and v_row.remaining <= v_row.low_entries then
        update app.punch_card_customer_notices w set done_at = now(), covered = true
         where w.card_id = v_row.card_id and w.kind = 'low' and w.done_at is null;
      end if;
    exception when others then
      update app.punch_card_customer_notices w set failures = w.failures + 1, last_attempt_at = now()
       where w.card_id = v_row.card_id and w.kind = v_kind;
      raise warning 'crm-punch-card-alerts: customer message for card % (%) failed (SQLSTATE %)', v_row.card_id, v_kind, sqlstate;
    end;
  end loop;

  -- the businesses served in this run go to the back of the line
  insert into app.punch_card_alert_turns (organization_id, served_at)
  select o, clock_timestamp() from unnest(v_served) o
  on conflict (organization_id) do update set served_at = excluded.served_at;
  return v_done;
end;
$$;
revoke all on function app.send_punch_card_alerts(uuid[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.punch_card_notice_targets: 021183's body; the holder is reachable by app.punch_card_notice_choice
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_notice_targets(p_org uuid, p_card uuid, p_kind text) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_holder uuid;
  v_payer uuid;
  v_paid_by_other boolean;
  v_to text;
begin
  select c.contact_id,
         case when c.payer_contact_id is distinct from c.contact_id
                   and exists (select 1 from public.contacts p where p.organization_id = c.organization_id
                                  and p.id = c.payer_contact_id and p.deleted_at is null)
              then c.payer_contact_id end,
         (c.payer_contact_id is not null and c.payer_contact_id is distinct from c.contact_id) or c.payer_company_id is not null
    into v_holder, v_payer, v_paid_by_other
    from public.punch_cards c where c.organization_id = p_org and c.id = p_card;
  if v_holder is null then
    return '{}';
  end if;
  select s.notices_to into v_to from public.punch_card_alert_settings s where s.organization_id = p_org;
  -- review finding 3: "payer only" on a card someone else paid for never falls back to the holder: no live payer contact
  -- (a company paid, or the payer is gone) = no message
  if coalesce(v_to, 'both') = 'payer' and v_paid_by_other then
    return case when v_payer is null then '{}'::uuid[] else array[v_payer] end;
  end if;
  if v_payer is null then
    return array[v_holder];
  end if;
  -- (773) ג review 2: the same choice the job makes (WhatsApp only when it can be sent with this card's values)
  if exists (select 1 from app.punch_card_notice_choice(p_org, v_holder, p_kind, p_card)) then
    return array[v_holder, v_payer];
  end if;
  return array[v_payer];
end;
$$;
revoke all on function app.punch_card_notice_targets(uuid, uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- app.order_lines_check: the body of 020595, plus the recipient's set-null (like a price list's)

-- ----------------------------------------------------------------------------
-- public.whatsapp_job_compose: 021498's body; an automatic punch card send judged as PKG-03's sender
-- ----------------------------------------------------------------------------
create or replace function public.whatsapp_job_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_send app.whatsapp_sends;
  v_org public.organizations;
  v_lead uuid;
  v_contact uuid;
  v_phone text;
  v_raw_phone text;
  v_on boolean;
  v_deal_contact uuid;
  v_conn public.integrations;
  v_secret text;
  v_tpl public.whatsapp_cloud_templates;
  v_charge text;
  v_refusal text;
  v_answer jsonb;
  v_last_conn uuid;
  v_from text;
  v_card public.punch_cards;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  update app.jobs j set composed_lease = p_lease where j.id = p_job;
  if (v_job.payload ->> 'channel') is distinct from 'whatsapp' then
    -- review (2): every refusal gives the count back
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'not_whatsapp');
  end if;
  select * into v_send from app.whatsapp_sends s
   where s.job_id = p_job and s.organization_id = v_job.organization_id for update;
  if v_send.job_id is null then
    -- review (2): a message an automatic chooser queued on WhatsApp (PKG-03's punch card notice, from a message template):
    -- a Cloud message outside the window needs an approved Meta template, which such a template is not, so nothing is
    -- sent; the count back, and the owners told once a day per template (never silent)
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_send_refused(v_job.organization_id,
                                     case when (v_job.payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                          then (v_job.payload ->> 'template_id')::uuid end,
                                     'whatsapp_unsupported');
    return jsonb_build_object('refused', 'whatsapp_unsupported');
  end if;
  update app.whatsapp_sends s
     set counted_on = coalesce(s.counted_on, (select (now() at time zone app.intake_zone(o.timezone))::date
                                                from public.organizations o where o.id = s.organization_id))
   where s.job_id = p_job;
  select s.counted_on into v_send.counted_on from app.whatsapp_sends s where s.job_id = p_job;

  -- every refusal below (not the waits) gives the count and the job's charge back
  <<judge>>
  begin
    select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
    if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
      v_refusal := 'not_writable';
      exit judge;
    end if;
    if coalesce(app.customer_sending_paused(v_org.id), true) then
      v_refusal := 'paused';
      exit judge;
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'whatsapp_inbox'), false) then
      v_refusal := 'feature_off';
      exit judge;
    end if;
    -- review (8): the person who sent it is still an active member who writes (never a viewer); (773) ג an automatic punch
    -- card send has no sender and is judged below as PKG-03's sender
    if v_send.automatic is null and v_send.sent_by is null then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    if v_send.automatic is null and not exists (
         select 1 from public.memberships m
          where m.organization_id = v_org.id and m.user_id = v_send.sent_by and m.status = 'active' and m.role <> 'viewer') then
      v_refusal := 'whatsapp_sender_gone';
      exit judge;
    end if;
    -- the record, live, with its CURRENT phone; the send row and the payload name the same record
    v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'lead_id')::uuid end;
    v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then (v_job.payload ->> 'contact_id')::uuid end;
    if num_nonnulls(v_lead, v_contact) <> 1 or v_lead is distinct from v_send.lead_id or v_contact is distinct from v_send.contact_id then
      v_refusal := 'no_customer';
      exit judge;
    end if;
    if v_lead is not null then
      select l.phone_e164, l.phone into v_phone, v_raw_phone
        from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
    else
      select c.phone_e164, c.phone into v_phone, v_raw_phone
        from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
    end if;
    if not found then
      v_refusal := 'record_gone';
      exit judge;
    end if;
    if nullif(btrim(coalesce(v_phone, '')), '') is null then
      v_refusal := 'no_phone';
      exit judge;
    end if;
    -- the number the send check judged (the record's typed phone, normalized)
    if app.normalize_phone(v_raw_phone) is distinct from v_phone then
      v_refusal := 'address_changed';
      exit judge;
    end if;
    -- a message sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
    if v_job.payload ? 'deal_id' then
      select dl.contact_id into v_deal_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
      if v_deal_contact is null or v_deal_contact is distinct from v_contact then
        v_refusal := 'customer_changed';
        exit judge;
      end if;
    end if;
    -- owner (770) ב: the live verified connection the customer last wrote to, else the business's first; its token's ciphertext
    select * into v_conn from public.integrations i
     where i.organization_id = v_org.id and i.id = app.whatsapp_record_connection(v_org.id, v_lead, v_contact);
    select s.ciphertext into v_secret from app.integration_secrets s
     where s.organization_id = v_org.id and s.integration_id = v_conn.id;
    if v_conn.id is null or v_secret is null then
      v_refusal := 'no_number';
      exit judge;
    end if;
    if v_send.kind = 'text' then
      if v_send.body is null then
        v_refusal := 'unsupported';
        exit judge;
      end if;
      if coalesce(app.whatsapp_window_until(v_org.id, v_lead, v_contact) > now(), false) is not true then
        v_refusal := 'window_closed';
        exit judge;
      end if;
      -- (770) ב and the delta review: the customer's newest inbound message names the connection it came in on and the number
      -- it came from. Free text goes only from that connection (none recorded = refused, fail closed) and only to that
      -- number, while it is still one of the record's own numbers (its phone, or a contact's further phone); else refused
      select w.integration_id, w.from_e164 into v_last_conn, v_from
        from public.whatsapp_messages w
       where w.organization_id = v_org.id and w.direction = 'inbound'
         and ((v_lead is not null and w.lead_id = v_lead) or (v_contact is not null and w.contact_id = v_contact))
       order by w.occurred_at desc, w.id desc
       limit 1;
      if v_last_conn is null or v_last_conn is distinct from v_conn.id then
        v_refusal := 'window_other_connection';
        exit judge;
      end if;
      if v_from is null then
        v_refusal := 'window_other_number';
        exit judge;
      end if;
      if v_from is distinct from v_phone then
        if v_contact is not null and exists (
             select 1 from public.contact_channels ch
              where ch.organization_id = v_org.id and ch.contact_id = v_contact and ch.kind = 'phone' and ch.value_e164 = v_from) then
          v_phone := v_from;
        else
          v_refusal := 'window_other_number';
          exit judge;
        end if;
      end if;
    else
      select * into v_tpl from public.whatsapp_cloud_templates t
       where t.organization_id = v_org.id and t.id = v_send.template_id for share;
      if v_tpl.id is null or v_tpl.status <> 'approved' or v_tpl.category <> v_send.category then
        v_refusal := 'template_not_approved';
        exit judge;
      end if;
      if v_tpl.category = 'marketing' and app.whatsapp_marketing_envelope_problem(v_tpl.body) is not null then
        v_refusal := 'marketing_envelope';
        exit judge;
      end if;
      -- (773) ג: PKG-03's FUTURE SENDER: the card re-read by punch_card_id, scoped to the job's business and contact, active,
      -- held or paid for by that contact, not past its last day; the key and the business's switch; the template still
      -- marked; the values filled again from the card now
      if v_send.automatic = 'punch_card' then
        -- review 4: the template still carries the notice's own kind
        if (v_job.payload ->> 'message_type') is distinct from 'punch_card_notice'
           or v_contact is null or v_tpl.punch_card_kind is null
           or v_tpl.punch_card_kind is distinct from v_send.notice_kind then
          v_refusal := 'template_changed';
          exit judge;
        end if;
        -- review 6: by the primary key (the payload's id checked first)
        if (v_job.payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_card from public.punch_cards c
           where c.organization_id = v_org.id and c.id = (v_job.payload ->> 'punch_card_id')::uuid;
        end if;
        if v_card.id is null or v_card.status <> 'active'
           or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact)
           or (v_card.expires_on is not null
               and v_card.expires_on < (now() at time zone app.intake_zone(v_org.timezone))::date) then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
          v_refusal := 'feature_off';
          exit judge;
        end if;
        if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
          v_refusal := 'messages_off';
          exit judge;
        end if;
        v_send.variables := app.punch_card_whatsapp_values(v_org.id, v_card.id, v_contact, v_send.notice_kind, v_tpl.language);
        if v_send.variables is null then
          v_refusal := 'card_changed';
          exit judge;
        end if;
        update app.whatsapp_sends s set variables = v_send.variables where s.job_id = p_job;
      end if;
      if v_send.variables is null or cardinality(v_send.variables) <> v_tpl.variables then
        v_refusal := 'template_changed';
        exit judge;
      end if;
    end if;
    -- consent again on the number the message goes to (review of 15 December 2026: judged after the free text's number): a service category (free text the customer opened, utility, authentication) is refused
    -- only on the blocklist or an erasure block; marketing needs no opt-out and a recorded grant (cannot check = refused)
    if v_send.category <> 'marketing' then
      v_on := app.consent_service_blocked(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_blocked';
        exit judge;
      end if;
    else
      v_on := app.consent_suppressed(v_org.id, 'whatsapp', v_phone);
      if v_on is null then
        v_refusal := 'consent_unknown';
        exit judge;
      elsif v_on then
        v_refusal := 'consent_suppressed';
        exit judge;
      elsif app.consent_granted(v_org.id, 'whatsapp', v_phone) is not true then
        v_refusal := 'consent_missing';
        exit judge;
      end if;
    end if;
    -- 24 hours of waiting for the wallet: refused
    if v_send.balance_wait_since is not null and v_send.balance_wait_since < now() - interval '24 hours' then
      v_refusal := 'whatsapp_balance_expired';
      exit judge;
    end if;
  end judge;

  if v_refusal is not null then
    -- as SMS: every refusal but 'stale' gives the count back ('paused' too: the next try is counted again)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', v_refusal);
  end if;

  -- WA-06: the charge, idempotent per job (a later try of a charged job charges nothing again)
  v_charge := app.whatsapp_balance_charge(v_org.id, v_send.category, p_job);
  if v_charge in ('no_balance', 'no_room') then
    -- as SMS-06's balance wait: the count and the rate slot back, the attempt not counted, tried again in 15 minutes
    perform app.whatsapp_usage_give_back(p_job);
    perform app.message_rate_give_back(v_org.id, 'whatsapp', date_trunc('minute', now()));
    -- review (8): a cap waiter, so the owners' "cancel the waiting" (public.message_cancel_waiting) takes it
    update app.jobs j set status = 'queued', attempts = greatest(j.attempts - 1, 0), lease_id = null, locked_until = null,
                          next_run_at = now() + interval '15 minutes', last_error = 'waiting:whatsapp_balance',
                          cap_wait = 'whatsapp_balance'
     where j.id = p_job;
    update app.whatsapp_sends s set balance_wait_since = coalesce(s.balance_wait_since, now()) where s.job_id = p_job;
    return jsonb_build_object('refused', 'whatsapp_balance');
  elsif v_charge is not null then
    -- no customer price (or an unknown category): never sent (fail closed)
    perform app.whatsapp_usage_give_back(p_job);
    return jsonb_build_object('refused', 'no_price');
  end if;
  update app.whatsapp_sends s set balance_wait_since = null, charged_at = coalesce(s.charged_at, now()), refunded_at = null
   where s.job_id = p_job;

  v_answer := jsonb_build_object('to', v_phone, 'phone_number_id', v_conn.external_id, 'integration_id', v_conn.id,
                                 'secret', v_secret, 'kind', v_send.kind);
  if v_send.kind = 'text' then
    return v_answer || jsonb_build_object('text', v_send.body);
  end if;
  return v_answer || jsonb_build_object('template_name', v_tpl.name, 'language', v_tpl.language,
                                        'variables', to_jsonb(v_send.variables));
end;
$$;
revoke all on function public.whatsapp_job_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_job_compose(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- app.punch_card_customer_notices_english: 021467's body; the message templates' gap on SMS and email only (WhatsApp goes
-- through the business's Cloud templates now)
-- ----------------------------------------------------------------------------
create or replace function app.punch_card_customer_notices_english() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_card public.punch_cards;
  v_to text;
  v_target uuid;
begin
  select * into v_card from public.punch_cards c where c.organization_id = new.organization_id and c.id = new.card_id;
  if v_card.id is null then
    return null;
  end if;
  select s.notices_to into v_to from public.punch_card_alert_settings s where s.organization_id = new.organization_id;
  foreach v_target in array array[
    case when not (coalesce(v_to, 'both') = 'payer'
                   and ((v_card.payer_contact_id is not null and v_card.payer_contact_id is distinct from v_card.contact_id)
                        or v_card.payer_company_id is not null))
         then v_card.contact_id end,
    case when v_card.payer_contact_id is distinct from v_card.contact_id then v_card.payer_contact_id end]
  loop
    continue when v_target is null;
    continue when exists (select 1 from app.punch_card_notice_choice(new.organization_id, v_target, new.kind, new.card_id));
    perform app.english_template_tell(new.organization_id, array['punch_card_' || new.kind], 'punch_card_' || new.kind,
                                      array['sms', 'email'], app.sms_channel_open(new.organization_id),
                                      v_target, null, null, true);
  end loop;
  return null;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'punch_card_customer_notices_english: % (card %)', sqlstate, new.card_id;
    return null;
end;
$$;
revoke all on function app.punch_card_customer_notices_english() from public, anon, authenticated, service_role;
create or replace trigger punch_card_customer_notices_english after update of done_at on app.punch_card_customer_notices
  for each row when (old.done_at is null and new.done_at is not null and not new.covered and new.closed_reason is null)
  execute function app.punch_card_customer_notices_english();
