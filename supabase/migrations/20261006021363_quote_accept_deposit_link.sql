-- =============================================================================
-- QUO-19 part two (owner's answer (484) ב, 23 November 2026): a deposit link when the customer accepts a quote
-- =============================================================================
-- When a customer ACCEPTS a quote on its public page (public.quote_public_answer; quote_public_decide is its wrapper) and the
-- quote has a payment schedule (GAP-09, public.quote_payment_steps), the server makes ONE payment link (LNK-02,
-- public.payment_links) for the schedule's FIRST step: the amount app.quote_schedule gives that step against the accepted
-- total (with VAT; = scheduleAmounts()). The owner's conditions:
-- * Off by default: org_document_settings.quote_accept_deposit_link (boolean, default false); owners/admins of a writable
--   business switch it on through column grants (the settings row is audited).
-- * Only the first step; only while the switch is on, a payment provider is usable here (app.payment_link_provider_usable, the
--   claim's own rule: the fake only while app.settings `payment_links_fake` is 'on'), the business is writable with the keys
--   `payments`, `payment_links` and `quotes`, and the quote is open for a link (app.payment_link_source_open). LNK-02's cap
--   holds: the link goes through app.payment_links_check like any other, so the quote's pending and paid links plus this one
--   never pass its total; any refusal there means no link.
-- * A failure never fails the acceptance: quote_public_answer calls app.quote_accept_deposit_link inside its own exception
--   block (QUO-13's pattern) after the decision is recorded; one warning with the quote id only (nothing personal).
-- * The amount only: no card data, no customer data; the link's title is LNK-02's own ("מקדמה להצעת מחיר <number>").
-- * At most once per quote: app.quote_deposit_links (one row per quote, ids only; RLS on, no grants) is written in the same
--   step as the link; the acceptance itself happens once (the quote row is locked and 'already_decided' answers a repeat).
--   A quote none of whose versions (the previous_id chain) has a pending or paid link or a counted advance payment (recorded
--   or confirmed, advance_quote_id) gets none (lead's choice, review 1: never ask the customer twice for the deposit).
-- * Lock order (review 3): the step takes the business's payment-link advisory lock with pg_try_advisory_xact_lock before
--   anything else and makes nothing when it is busy, so the customer's path never waits on a person's link insert.
-- * The link has no maker (created_by null): no person made it. LNK-02's own notices about it (a page the provider could not
--   make) therefore go to the active owners and admins (app.payment_link_notice's rule for a link without a maker), unchanged.
--   The OPS-04 worker picks it up exactly as a staff link: the after-insert trigger payment_links_queue_page queues its
--   `payment_link.create` job.
-- * Only the customer's own path: a call that carries a person's session (auth.uid() not null) makes nothing, so the rep's
--   in-person acceptance (SGN-07) and any other caller are left out; the server insert is judged by the existing server
--   branches of payment_links_a_readable / payment_links_check (auth.uid() is null), unchanged.
-- * The link's last day: 14 days ahead in the business zone (LNK-02's default); one instalment.
-- public.quote_public_answer is 021285's body plus the deposit step. Every statement is safe to run twice. No drops, no row
-- removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- The switch (off by default)
-- ----------------------------------------------------------------------------
alter table public.org_document_settings add column if not exists quote_accept_deposit_link boolean not null default false;
grant select (quote_accept_deposit_link) on public.org_document_settings to authenticated;
grant insert (quote_accept_deposit_link) on public.org_document_settings to authenticated;
grant update (quote_accept_deposit_link) on public.org_document_settings to authenticated;

-- ----------------------------------------------------------------------------
-- Once per quote: the automatic deposit link of an accepted quote (ids only)
-- ----------------------------------------------------------------------------
create table if not exists app.quote_deposit_links (
  organization_id uuid not null,
  quote_id        uuid not null,
  link_id         uuid not null,
  created_at      timestamptz not null default now(),
  primary key (organization_id, quote_id),
  constraint quote_deposit_links_quote_fk foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id) on delete cascade,
  constraint quote_deposit_links_link_fk foreign key (organization_id, link_id)
    references public.payment_links (organization_id, id) on delete cascade
);
create index if not exists quote_deposit_links_link_idx on app.quote_deposit_links (organization_id, link_id);
alter table app.quote_deposit_links enable row level security;
revoke all on app.quote_deposit_links from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The step: the first schedule step's link, or nothing (null). Raises only on a rule of the link itself (the caller catches it).
-- ----------------------------------------------------------------------------
create or replace function app.quote_accept_deposit_link(p_quote public.quotes) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_provider constant text := 'fake';
  v_amount bigint;
  v_today date;
  v_link uuid;
begin
  -- the customer's path only: no person's session
  if auth.uid() is not null or p_quote.id is null then
    return null;
  end if;
  select * into v_quote from public.quotes q where q.organization_id = p_quote.organization_id and q.id = p_quote.id;
  if not found or v_quote.status <> 'accepted' then
    return null;
  end if;
  -- the business's switch (off by default)
  if not coalesce((select s.quote_accept_deposit_link from public.org_document_settings s
                    where s.organization_id = v_quote.organization_id), false) then
    return null;
  end if;
  -- a usable provider, a writable business with the three keys, a quote open for a link
  if not app.payment_link_provider_usable(v_provider)
     or not app.org_writable(v_quote.organization_id)
     or not app.org_has_feature(v_quote.organization_id, 'payments')
     or not app.org_has_feature(v_quote.organization_id, 'payment_links')
     or not app.org_has_feature(v_quote.organization_id, 'quotes')
     or not coalesce(app.payment_link_source_open(v_quote.organization_id, v_quote.id, null, null, null), false) then
    return null;
  end if;
  -- review 3: the business's payment-link lock (the exact key app.payment_links_check takes) FIRST and without waiting. The
  -- customer already holds the quote FOR UPDATE, while a person's link insert takes this lock first and then reads the quote;
  -- waiting here could close a cycle (40P01) that might hit the rep. Busy = no link now (the business can make one by hand).
  if not pg_try_advisory_xact_lock(hashtextextended('payment_links:' || v_quote.organization_id::text, 0)) then
    return null;
  end if;
  -- once per quote, and never a second request for a deposit (review 1): no row for this quote, and across its whole version
  -- chain (previous_id both ways, this business only; an addendum is its own quote) no pending or paid link and no counted
  -- advance payment (recorded or confirmed) linked to any version
  if exists (select 1 from app.quote_deposit_links d where d.organization_id = v_quote.organization_id and d.quote_id = v_quote.id) then
    return null;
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
    return null;
  end if;
  -- the first step's amount against the accepted total (with VAT)
  v_amount := (app.quote_schedule(v_quote.organization_id, v_quote.id, v_quote.total_agorot) -> 0 ->> 'amount_agorot')::bigint;
  if v_amount is null or v_amount <= 0 then
    return null;
  end if;
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = v_quote.organization_id;

  -- LNK-02's own rules (app.payment_links_check: the cap, the title, the server columns) and its page job
  insert into public.payment_links (organization_id, quote_id, amount_agorot, max_installments, expires_on, provider)
  values (v_quote.organization_id, v_quote.id, v_amount, 1, v_today + 14, v_provider)
  returning id into v_link;
  insert into app.quote_deposit_links (organization_id, quote_id, link_id) values (v_quote.organization_id, v_quote.id, v_link);
  return v_link;
end;
$$;
revoke all on function app.quote_accept_deposit_link(public.quotes) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.quote_public_answer: 021285's body plus the deposit step after the deal step
-- ----------------------------------------------------------------------------
create or replace function public.quote_public_answer(p_token text, p_decision text, p_fingerprint text, p_signer_name text DEFAULT NULL::text, p_id_number text DEFAULT NULL::text, p_signature_kind text DEFAULT NULL::text, p_signature_image text DEFAULT NULL::text, p_wording_version text DEFAULT NULL::text, p_agreed boolean DEFAULT false, p_decline_reason text DEFAULT NULL::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_optional_keys integer[] DEFAULT NULL::integer[], p_accepted_total_agorot bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.quote_links;
  v_quote public.quotes;
  v_views integer;
  v_tries integer;
  v_shown public.quotes;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_reason text := nullif(btrim(coalesce(p_decline_reason, '')), '');
  v_deal_note text;
  -- QUO-08: the ticked optional lines, and the totals of that choice
  v_choice uuid[];
  v_matched integer;
  v_totals jsonb;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- QUO-08 / owner (385) ב: the token is one of the quote's live links (app.quote_link_tokens); the counters stay on the quote's row
  select l.* into v_link from app.quote_link_tokens t
    join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null;
  if not found then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = v_link.organization_id and q.id = v_link.quote_id;
  -- owner, 19 October 2026: the link of a sent quote never answers not found (app.quote_link_usable)
  if not found or not app.quote_link_usable(v_quote) then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;

  -- counted first, in the link's view window and in a window of its own (10 tries in 10 minutes)
  update app.quote_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end,
         decide_window_started_at = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_window_started_at else now() end,
         decide_count = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_count + 1 else 1 end
   where l.quote_id = v_link.quote_id
  returning l.window_count, l.decide_count into v_views, v_tries;
  if v_views > 120 or v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- the version the page shows: the newest that was ever sent (QUO-12, QUO-11 review), locked against a second decision in
  -- parallel; the superseded quote is never decided on
  v_shown := app.quote_shown_version(v_quote);
  select * into v_quote from public.quotes q where q.organization_id = v_shown.organization_id and q.id = v_shown.id for update;
  if v_quote.customer_deleted_at is not null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- re-read after the lock: a newer version sent while this call waited (its send held this quote FOR SHARE) means the page
  -- the customer answered is no longer the one shown
  if (app.quote_shown_version(v_quote)).id is distinct from v_quote.id then
    return jsonb_build_object('status', 'changed');
  end if;
  if v_quote.status in ('accepted', 'rejected') then
    return jsonb_build_object('status', 'already_decided', 'decision', v_quote.status);
  end if;
  -- owner, 19 October 2026: deciding only on an open newest version (a cancelled or expired one shows its status page)
  if not app.quote_offer_open(v_quote) then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from app.quote_fingerprint(v_quote) then
    return jsonb_build_object('status', 'changed');
  end if;

  if p_decision = 'accepted' then
    if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
       or coalesce(p_wording_version, '') !~ '^[a-z0-9-]{1,40}$'
       or p_signature_kind not in ('drawn', 'typed')
       or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                           or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
       or (v_id is not null and not app.valid_israeli_id(v_id)) then
      return jsonb_build_object('status', 'invalid');
    end if;

    -- QUO-08 (owner, 1 November 2026): the optional lines the customer ticked, by their place in the page's list (quote_public
    -- lists the lines by position, id and answers no ids). Every key names an optional item line of this version, once;
    -- anything else is refused. No keys sent (an older page): the rep's preselection, as before.
    if p_optional_keys is null then
      if p_accepted_total_agorot is not null then
        return jsonb_build_object('status', 'invalid');
      end if;
      select coalesce(array_agg(l.id order by l.position, l.id), '{}') into v_choice
        from public.quote_lines l
       where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
         and l.kind = 'item' and l.is_optional and l.optional_selected;
    else
      if p_accepted_total_agorot is null or cardinality(p_optional_keys) > 200 or array_position(p_optional_keys, null) is not null
         or cardinality(p_optional_keys) <> (select count(distinct k) from unnest(p_optional_keys) k) then
        return jsonb_build_object('status', 'invalid');
      end if;
      select coalesce(array_agg(o.id order by o.place), '{}'), count(*) into v_choice, v_matched
        from (select l.id, l.kind, l.is_optional, row_number() over (order by l.position, l.id) as place
                from public.quote_lines l
               where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id) o
       where o.place = any (p_optional_keys) and o.kind = 'item' and o.is_optional;
      if v_matched <> cardinality(p_optional_keys) then
        return jsonb_build_object('status', 'invalid');
      end if;
    end if;
    begin
      v_totals := app.quote_counted_totals(v_quote, v_quote.vat_rate_bp, v_choice);
    exception when sqlstate '22023' then
      -- a fixed document discount larger than the chosen lines
      return jsonb_build_object('status', 'invalid');
    end;
    -- the total the page showed for that choice; another one means the page and the choice disagree
    if p_accepted_total_agorot is not null and p_accepted_total_agorot is distinct from (v_totals ->> 'total_agorot')::bigint then
      return jsonb_build_object('status', 'changed');
    end if;

    insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, signer_id_number, signature_kind,
                                        signature_image, wording_version, content_sha256, ip, user_agent,
                                        optional_line_ids, choice_sha256, sent_net_total_agorot, sent_total_agorot,
                                        accepted_subtotal_agorot, accepted_discount_total_agorot, accepted_net_total_agorot,
                                        accepted_vat_agorot, accepted_total_agorot)
    values (v_quote.organization_id, v_quote.id, 'accepted', v_name, v_id, p_signature_kind,
            case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500),
            v_choice, app.quote_choice_fingerprint(p_fingerprint, v_choice), v_quote.net_total_agorot, v_quote.total_agorot,
            (v_totals ->> 'subtotal_agorot')::bigint, (v_totals ->> 'document_discount_agorot')::bigint,
            (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint);

    -- the choice becomes the accepted quote's: its lines say which optional ones count, and app.quotes_check works its totals
    -- out again from them (only while this setting names it), so every reader of an accepted quote reads what was accepted
    perform set_config('app.quote_accept_choice', v_quote.id::text, true);
    update public.quote_lines l
       set optional_selected = (l.id = any (v_choice))
     where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
       and l.kind = 'item' and l.is_optional and l.optional_selected is distinct from (l.id = any (v_choice));
  elsif p_decision = 'rejected' then
    if (v_reason is not null and char_length(v_reason) > 1000) or (v_name is not null and char_length(v_name) not between 2 and 120) then
      return jsonb_build_object('status', 'invalid');
    end if;
    insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, content_sha256, ip, user_agent, decline_reason)
    values (v_quote.organization_id, v_quote.id, 'rejected', v_name, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500), v_reason);
  else
    return jsonb_build_object('status', 'invalid');
  end if;

  update public.quotes q set status = p_decision
   where q.organization_id = v_quote.organization_id and q.id = v_quote.id;
  perform set_config('app.quote_accept_choice', '', true);
  -- QUO-08: the accepted figures, for the deal step below
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id;

  -- QUO-13: the deal of an accepted quote, by the business's setting. Never fails the decision: a failure is logged and
  -- said in the notice, and the quote page keeps offering the move while the deal is open.
  if p_decision = 'accepted' then
    begin
      v_deal_note := app.quote_accept_deal(v_quote);
    exception when others then
      raise warning 'QUO-13: the deal step of quote % failed: % (%)', v_quote.id, sqlerrm, sqlstate;
      v_deal_note := 'לא הצלחנו לטפל בעסקה של ההצעה. אפשר להעביר אותה לזכייה מדף ההצעה.';
    end;
  end if;

  -- QUO-19 (owner (484) ב): the first schedule step's payment link, when the business switched it on. Never fails the
  -- decision: its own block, one warning with the quote id only.
  if p_decision = 'accepted' then
    begin
      perform app.quote_accept_deposit_link(v_quote);
    exception when others then
      raise warning 'QUO-19: the deposit link of quote % was not made (%)', v_quote.id, sqlstate;
    end;
  end if;

  -- the quote's owner hears of it (kind `quote`, coordinator 18 October 2026): number and title, no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_quote.organization_id, r.user_id, 'quote',
         left(case when p_decision = 'accepted' then 'הצעת מחיר אושרה: ' else 'הצעת מחיר נדחתה: ' end || v_quote.title, 200),
         nullif(concat_ws(' · ', case when v_quote.number_display is not null then 'הצעה ' || v_quote.number_display end, v_deal_note), ''),
         'quote', v_quote.id
    from app.quote_notice_recipients(v_quote) r(user_id);
  return jsonb_build_object('status', p_decision);
end;
$function$;

revoke all on function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint) from public, anon, authenticated;
grant execute on function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint) to service_role;
