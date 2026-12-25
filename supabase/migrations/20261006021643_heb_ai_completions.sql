-- Backlog 17, small completions (lead's answers to the worker's questions (1) ב and (2) א, 25 December 2026).
--
-- (1) AI-05: public.record_edit_allowed(org, kind, id), a narrow INVOKER question "may I edit this lead, contact, company or
--     deal now?", asked by the field extraction on the server before a credit is taken (it replaces the UI hint
--     canEditRecordHint there). The row is read under the caller's own RLS (unreadable or in the bin = false), and the answer
--     mirrors the record's update policies: the base <table>_update policy (app.can_edit_record: owners/admins, the owner, a
--     manager of the record's team or a team above it, never a viewer, a writable business) OR the REC-12 permissive
--     <table>_shared_update policy (a live edit share, app.my_shares(kind, 'edit')), AND the restrictive PRM-03
--     <table>_role_limit_update and PRM-04 deals_pipeline_update policies (app.my_record_edit_ok; owners and admins are never
--     narrowed). A business that cannot write answers false on every path. Keep in step with those policies.
-- (2) HEB-07: public.link_preview_public answers 'locale': 'en' for a quote, order or meeting-link preview whose customer
--     prefers English, by the same rule the page functions use (app.customer_locale_kept: the live person, else the link's
--     kept language). Every other answer is exactly as before (021444's body plus the marked lines only).
--
-- No drop, no delete. Safe to run twice.

create or replace function public.record_edit_allowed(p_org uuid, p_kind text, p_id uuid) returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_pipeline uuid;
begin
  if p_kind = 'lead' then
    select r.owner_id, r.team_id, r.created_by into v_owner, v_team, v_creator
      from public.leads r where r.organization_id = p_org and r.id = p_id and r.deleted_at is null;
  elsif p_kind = 'contact' then
    select r.owner_id, r.team_id, r.created_by into v_owner, v_team, v_creator
      from public.contacts r where r.organization_id = p_org and r.id = p_id and r.deleted_at is null;
  elsif p_kind = 'company' then
    select r.owner_id, r.team_id, r.created_by into v_owner, v_team, v_creator
      from public.companies r where r.organization_id = p_org and r.id = p_id and r.deleted_at is null;
  elsif p_kind = 'deal' then
    select r.owner_id, r.team_id, r.created_by, r.pipeline_id into v_owner, v_team, v_creator, v_pipeline
      from public.deals r where r.organization_id = p_org and r.id = p_id and r.deleted_at is null;
  else
    raise exception 'unknown record kind' using errcode = '22023';
  end if;
  if not found then
    return false;
  end if;
  return app.org_writable(p_org)
     and (app.can_edit_record(p_org, v_owner, v_team)
          or (p_org, p_id) in (select s.organization_id, s.id from app.my_shares(p_kind, 'edit') s))
     and app.my_record_edit_ok(p_org, p_kind, v_owner, v_team, v_creator, v_pipeline);
end;
$$;
revoke all on function public.record_edit_allowed(uuid, text, uuid) from public, anon;
grant execute on function public.record_edit_allowed(uuid, text, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.link_preview_public: 021444's body plus the lines marked 021643
-- ----------------------------------------------------------------------------
create or replace function public.link_preview_public(p_kind text, p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_reads integer;
  v_bucket integer;
  v_views integer;
  v_org uuid;
  v_logo_shown boolean := true;
  v_rep uuid;
  v_quote_link app.quote_links;
  v_quote public.quotes;
  v_shown public.quotes;
  v_order_link app.order_links;
  v_order public.orders;
  v_page public.booking_pages;
  v_manage app.booking_manage_links;
  v_meeting public.meetings;
  v_card public.business_cards;
  v_form public.forms;
  v_business_page public.business_pages;
  v_result jsonb;
  -- HEB-07 (backlog 17, 021643): the customer's kept language of a quote, order or meeting link
  v_locale text := 'he';
begin
  if p_kind is null or p_kind not in ('form', 'quote', 'order', 'booking', 'booking_manage', 'card', 'page') then
    raise exception 'unknown preview kind' using errcode = '22023';
  end if;

  -- the limits, counted first: in total a minute (a late commit never moves the minute back), then per sender
  insert into app.link_preview_reads as r (id, minute, reads)
  values (1, v_minute, 1)
  on conflict (id) do update
     set minute = greatest(r.minute, excluded.minute),
         reads = case when r.minute >= excluded.minute then r.reads + 1 else 1 end
  returning r.reads into v_reads;
  if v_reads > app.link_preview_reads_per_minute() then
    return jsonb_build_object('refused', 'rate');
  end if;
  if p_ip_hash is not null then
    -- the sender across all links and kinds
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.link_preview_ip_counts as ic (bucket, window_start, views)
    values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when ic.window_start > now() - interval '10 minutes' then ic.window_start else now() end,
          views = case when ic.window_start > now() - interval '10 minutes' then ic.views + 1 else 1 end
    returning ic.views into v_views;
    if v_views > app.link_preview_ip_limit() then
      return jsonb_build_object('refused', 'rate');
    end if;
    -- the sender on this link
    v_bucket := ((hashtextextended(app.link_preview_sender(p_kind, p_token, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.link_preview_sender_counts as vc (bucket, window_start, views)
    values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > app.link_preview_sender_limit() then
      return jsonb_build_object('refused', 'rate');
    end if;
  end if;

  if p_kind = 'quote' then
    if coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{64}$' then
      -- owner (385) ב: one of the quote's live links
      select l.* into v_quote_link from app.quote_link_tokens t
        join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
       where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
         and l.token_hash is not null;
      if v_quote_link.quote_id is not null then
        select * into v_quote from public.quotes q
         where q.organization_id = v_quote_link.organization_id and q.id = v_quote_link.quote_id;
        if app.quote_link_usable(v_quote) then
          v_shown := app.quote_shown_version(v_quote);
          if v_shown.customer_deleted_at is null then
            v_org := v_quote.organization_id;
            select coalesce(d.show_logo, true) into v_logo_shown from public.quote_designs d where d.organization_id = v_org;
            v_logo_shown := coalesce(v_logo_shown, true);
            -- 021643: the language quote_public answers (the live person, else the link's kept language)
            v_locale := app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_quote_link.customer_locale);
          end if;
        end if;
      end if;
    end if;

  elsif p_kind = 'order' then
    if coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{64}$' then
      select * into v_order_link from app.order_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
      if v_order_link.order_id is not null then
        select * into v_order from public.orders o
         where o.organization_id = v_order_link.organization_id and o.id = v_order_link.order_id;
        if app.order_link_usable(v_order) then
          v_org := v_order.organization_id;
          select coalesce(d.show_logo, true) into v_logo_shown from public.quote_designs d where d.organization_id = v_org;
          v_logo_shown := coalesce(v_logo_shown, true);
          -- 021643: the language order_public answers
          v_locale := app.customer_locale_kept(v_order.organization_id, v_order.contact_id, null, v_order.deal_id, v_order_link.customer_locale);
        end if;
      end if;
    end if;

  elsif p_kind = 'booking' then
    select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
    if (app.booking_page_state(v_page) = 'open'
        and not exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()))
       -- CAL-15 (owner (631) ב): a team page with no rep shows its business, as its page does
       or (app.booking_team_page_no_reps(v_page) and app.org_writable(v_page.organization_id)) then
      v_org := v_page.organization_id;
    end if;

  elsif p_kind = 'booking_manage' then
    v_manage := app.booking_manage_link(p_token);
    select * into v_meeting from public.meetings m where m.organization_id = v_manage.organization_id and m.id = v_manage.meeting_id;
    if v_meeting.id is not null and app.org_public_pages_open(v_meeting.organization_id) and app.org_writable(v_meeting.organization_id) then
      v_org := v_meeting.organization_id;
      -- 021643: the language booking_manage_public answers
      v_locale := app.customer_locale_kept(v_meeting.organization_id, v_meeting.contact_id, v_meeting.lead_id, v_meeting.deal_id, v_manage.customer_locale);
    end if;

  elsif p_kind = 'card' then
    select * into v_card from public.business_cards c where c.token = coalesce(p_token, '');
    if app.business_card_open(v_card) then
      v_org := v_card.organization_id;
      v_rep := v_card.user_id;
    end if;

  -- BIZ-01 (021237): the business page, by its own rule
  elsif p_kind = 'page' then
    select * into v_business_page from public.business_pages b where b.token = coalesce(p_token, '');
    if coalesce(app.business_page_open(v_business_page), false) then
      v_org := v_business_page.organization_id;
    end if;

  else -- form
    select * into v_form from public.forms f where f.token = coalesce(p_token, '') and f.kind = 'form';
    if v_form.id is not null and v_form.is_active and app.org_public_pages_open(v_form.organization_id) then
      v_org := v_form.organization_id;
    end if;
  end if;

  if v_org is null then
    return jsonb_build_object('not_found', true);
  end if;

  -- the business's display name and logo only; for a card also the name the card always shows (the rep's, else the business's)
  select jsonb_build_object('kind', p_kind, 'business', o.name, 'logo', case when v_logo_shown then o.logo_path end)
         || case when p_kind = 'card'
                 then jsonb_build_object('rep', coalesce((select nullif(btrim(p.full_name), '') from public.profiles p where p.id = v_rep), o.name))
                 else '{}'::jsonb end
         -- 021643: 'locale' only for an English customer, so every other answer is exactly as before
         || case when v_locale = 'en' then jsonb_build_object('locale', 'en') else '{}'::jsonb end
    into v_result
    from public.organizations o
   where o.id = v_org;
  return coalesce(v_result, jsonb_build_object('not_found', true));
end;
$function$;
revoke all on function public.link_preview_public(text, text, text) from public, anon, authenticated;
grant execute on function public.link_preview_public(text, text, text) to service_role;

notify pgrst, 'reload schema';
