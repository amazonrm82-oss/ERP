-- =============================================================================
-- QUO-19 answers (owner (485) ב, (486) א, (487) ב, (488) ב, 23 November 2026): the deposit link's other cases
-- =============================================================================
-- * (485) ב: the rep's in-person acceptance (SGN-07, public.quote_in_person_accept) makes the deposit link too, under the same
--   conditions as the customer's page: the step runs while the rep's JWT claims are still set aside (auth.uid() is null), so the
--   link is the server's, with no maker, exactly as from the page.
-- * (486) א: unchanged (no second link beside a pending or paid link or a counted advance on any version of the chain).
-- * (487) ב: the link's last day is the quote's valid_until; with none, or fewer than 3 days left, 14 days as a manual link;
--   never past LNK-02's 90 days (lead's choice: app.payment_links_check refuses more).
-- * (488) ב: when the switch is on and the link should have been made but was not (no usable provider, a missing key, a business
--   not writable, the quote not open for a link, the payment-link lock busy, or a refusal or error while making it), the notice of
--   the acceptance gets the line "קישור המקדמה לא נוצר, אפשר ליצור אותו ידנית", never the error. Nothing is added when there was nothing to make (switch off, no
--   schedule or a first step of 0, a link or advance already there).
-- app.quote_accept_deposit (definer, no grants) is 021363's step answering made|off|none|not_made; app.quote_accept_deposit_link
-- keeps its signature as a wrapper (the link id when made); app.quote_deposit_note (definer, no grants) runs the step in its own
-- exception block and answers the line or null. public.quote_public_answer is 021363's body and public.quote_in_person_accept is
-- 021231's body, each with the marked lines. Every statement is safe to run twice. No drops, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- The step (021363's app.quote_accept_deposit_link, answering a status; (487) ב's last day)
-- ----------------------------------------------------------------------------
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

-- the old entry point, kept with its signature: the link id when made, else null
create or replace function app.quote_accept_deposit_link(p_quote public.quotes) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if app.quote_accept_deposit(p_quote) = 'made' then
    return (select d.link_id from app.quote_deposit_links d
             where d.organization_id = p_quote.organization_id and d.quote_id = p_quote.id);
  end if;
  return null;
end;
$$;
revoke all on function app.quote_accept_deposit_link(public.quotes) from public, anon, authenticated, service_role;

-- (488) ב: the step in its own block; the notice's line when it should have made a link and did not (never the error)
create or replace function app.quote_deposit_note(p_quote public.quotes) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  begin
    v_status := app.quote_accept_deposit(p_quote);
  exception when others then
    raise warning 'QUO-19: the deposit link of quote % was not made (%)', p_quote.id, sqlstate;
    -- only when the switch is on (an error before the switch is read tells nobody)
    v_status := case when coalesce((select s.quote_accept_deposit_link from public.org_document_settings s
                                     where s.organization_id = p_quote.organization_id), false)
                     then 'not_made' else 'off' end;
  end;
  if v_status = 'not_made' then
    return 'קישור המקדמה לא נוצר, אפשר ליצור אותו ידנית';
  end if;
  return null;
end;
$$;
revoke all on function app.quote_deposit_note(public.quotes) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.quote_public_answer: 021363's body, the deposit step through app.quote_deposit_note and its line in the notice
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
  v_deposit_note text;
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

  -- QUO-19 (owner (484) ב, (488) ב): the first schedule step's payment link, when the business switched it on; never fails the
  -- decision (app.quote_deposit_note catches everything); a line for the notice when it should have been made and was not
  if p_decision = 'accepted' then
    v_deposit_note := app.quote_deposit_note(v_quote);
  end if;

  -- the quote's owner hears of it (kind `quote`, coordinator 18 October 2026): number and title, no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_quote.organization_id, r.user_id, 'quote',
         left(case when p_decision = 'accepted' then 'הצעת מחיר אושרה: ' else 'הצעת מחיר נדחתה: ' end || v_quote.title, 200),
         nullif(concat_ws(' · ', case when v_quote.number_display is not null then 'הצעה ' || v_quote.number_display end, v_deal_note, v_deposit_note), ''),
         'quote', v_quote.id
    from app.quote_notice_recipients(v_quote) r(user_id);
  return jsonb_build_object('status', p_decision);
end;
$function$;

revoke all on function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint) from public, anon, authenticated;
grant execute on function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint) to service_role;


-- ----------------------------------------------------------------------------
-- public.quote_in_person_accept: 021231's body plus the deposit step and its line ((485) ב)
-- ----------------------------------------------------------------------------
create or replace function public.quote_in_person_accept(
  p_org uuid, p_quote uuid, p_fingerprint text,
  p_signer_name text default null, p_id_number text default null,
  p_signature_kind text default null, p_signature_image text default null,
  p_wording_version text default null, p_agreed boolean default false, p_user_agent text default null,
  p_optional_keys integer[] default null, p_accepted_total_agorot bigint default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_quote public.quotes := app.quote_in_person_quote(p_org, p_quote);
  v_rep uuid := auth.uid();
  v_tries integer;
  v_state text;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_deal_note text;
  v_deposit_note text;
  v_choice uuid[];
  v_matched integer;
  v_totals jsonb;
  v_claims text;
  v_claim_sub text;
begin
  -- the decide window of the quote's live link (10 tries in 10 minutes, shared with the customer's page); review (low): no
  -- live link, no counter, so nothing is accepted without one
  update app.quote_links l
     set decide_window_started_at = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_window_started_at else now() end,
         decide_count = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_count + 1 else 1 end
   where l.quote_id = v_quote.id and l.organization_id = v_quote.organization_id and l.token_hash is not null
  returning l.decide_count into v_tries;
  if v_tries is null then
    return jsonb_build_object('status', 'closed');
  end if;
  if v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- locked against a second decision in parallel; then the same states as the customer's page
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id for update;
  v_state := app.quote_in_person_state(v_quote);
  if v_state = 'decided' then
    return jsonb_build_object('status', 'already_decided', 'decision', v_quote.status);
  end if;
  if v_state = 'superseded' then
    return jsonb_build_object('status', 'changed');
  end if;
  if v_state <> 'open' then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from app.quote_fingerprint(v_quote) then
    return jsonb_build_object('status', 'changed');
  end if;

  if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
     or coalesce(p_wording_version, '') !~ '^[a-z0-9-]{1,40}$'
     or p_signature_kind is null or p_signature_kind not in ('drawn', 'typed')
     or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                         or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
     or (v_id is not null and not app.valid_israeli_id(v_id)) then
    return jsonb_build_object('status', 'invalid');
  end if;

  -- QUO-08: the optional lines ticked, by their place in the page's list (as public.quote_public_answer)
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
    return jsonb_build_object('status', 'invalid');
  end;
  if p_accepted_total_agorot is not null and p_accepted_total_agorot is distinct from (v_totals ->> 'total_agorot')::bigint then
    return jsonb_build_object('status', 'changed');
  end if;

  -- the writes below are the server's, as the customer's acceptance (the quote triggers judge a write with no person)
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  if v_claims is not null then
    perform set_config('request.jwt.claims', '', true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', '', true);
  end if;

  -- the rep's identity and device (the user agent and, since (287) ב, the device's IP address from the server request)
  insert into public.quote_decisions (organization_id, quote_id, decision, signer_name, signer_id_number, signature_kind,
                                      signature_image, wording_version, content_sha256, ip, user_agent,
                                      optional_line_ids, choice_sha256, sent_net_total_agorot, sent_total_agorot,
                                      accepted_subtotal_agorot, accepted_discount_total_agorot, accepted_net_total_agorot,
                                      accepted_vat_agorot, accepted_total_agorot, in_person, in_person_by)
  values (v_quote.organization_id, v_quote.id, 'accepted', v_name, v_id, p_signature_kind,
          case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, p_fingerprint,
          app.in_person_device_ip(), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500),
          v_choice, app.quote_choice_fingerprint(p_fingerprint, v_choice), v_quote.net_total_agorot, v_quote.total_agorot,
          (v_totals ->> 'subtotal_agorot')::bigint, (v_totals ->> 'document_discount_agorot')::bigint,
          (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
          true, v_rep);

  perform set_config('app.quote_accept_choice', v_quote.id::text, true);
  update public.quote_lines l
     set optional_selected = (l.id = any (v_choice))
   where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id
     and l.kind = 'item' and l.is_optional and l.optional_selected is distinct from (l.id = any (v_choice));
  update public.quotes q set status = 'accepted'
   where q.organization_id = v_quote.organization_id and q.id = v_quote.id;
  perform set_config('app.quote_accept_choice', '', true);
  select * into v_quote from public.quotes q where q.organization_id = v_quote.organization_id and q.id = v_quote.id;

  -- QUO-13: the deal of an accepted quote, by the business's setting; never fails the decision
  begin
    v_deal_note := app.quote_accept_deal(v_quote);
  exception when others then
    raise warning 'QUO-13: the deal step of quote % failed: % (%)', v_quote.id, sqlerrm, sqlstate;
    v_deal_note := 'לא הצלחנו לטפל בעסקה של ההצעה. אפשר להעביר אותה לזכייה מדף ההצעה.';
  end;

  -- QUO-19 (owner (485) ב, (488) ב): the deposit link as on the customer's page, still without the rep's claims (the link is the
  -- server's, no maker); never fails the decision
  v_deposit_note := app.quote_deposit_note(v_quote);

  if v_claims is not null then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  if v_claim_sub is not null then
    perform set_config('request.jwt.claim.sub', v_claim_sub, true);
  end if;

  -- the quote's owner hears of it, never the rep who was there: number and title, no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_quote.organization_id, r.user_id, 'quote',
         left('הצעת מחיר אושרה במקום: ' || v_quote.title, 200),
         nullif(concat_ws(' · ', case when v_quote.number_display is not null then 'הצעה ' || v_quote.number_display end, v_deal_note, v_deposit_note), ''),
         'quote', v_quote.id
    -- (289) ב: when the rep would be the only one, the active owners and admins instead (never the rep)
    from app.in_person_notice_targets(v_quote.organization_id, v_rep,
                                      array(select n.user_id from app.quote_notice_recipients(v_quote) n(user_id))) r(user_id);

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_quote.organization_id, v_rep, 'in_person_signature', 'quotes', v_quote.id,
          jsonb_build_object('status', 'accepted', 'in_person', true));
  return jsonb_build_object('status', 'accepted');
end;
$$;
revoke all on function public.quote_in_person_accept(uuid, uuid, text, text, text, text, text, text, boolean, text, integer[], bigint) from public, anon;
grant execute on function public.quote_in_person_accept(uuid, uuid, text, text, text, text, text, text, boolean, text, integer[], bigint) to authenticated;

