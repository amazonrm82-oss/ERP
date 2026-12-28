-- =============================================================================
-- PRJ-07 / PTL-02, owner's answer (1012) ב (28 December 2026): the project status for the customer also appears in the
-- customer portal
-- =============================================================================
-- Lead's choice of the narrowest honest rule: the portal lists a project of this customer only while the project has a LIVE
-- status link (PRJ-07's one rule, app.project_status_link_usable: a token hash, public pages open, the `projects` key, the
-- project present), so staff decide per project what the customer may see, by making or turning off its link; a contact's
-- erasure, which turns the links off (021905), takes the project out of the portal too. Scope: the portal's own rule
-- (app.portal_in_scope) on the project's contact, deal and company. Each item holds exactly the public fields the status page
-- answers (name, stage, done stage, task counts, start, due and completed days, the note for the customer and its day, in the
-- business zone); never an id, a person, a cost, a price, a task title or the description, and no ref: a project does not open
-- through the portal (its status page's token is kept only as a hash). The section `projects` is null without the `projects`
-- key, like the other sections; every other part of the answer is unchanged. Viewing the portal counts on the portal's own
-- limits and never on the status link's.
-- Redefined from 021774's bodies: app.portal_items (one more block), public.portal_public (one more section).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- app.portal_items: 021774's body plus one block
create or replace function app.portal_items(p_link app.portal_links)
returns table (kind text, item_id uuid, sort_at timestamptz, data jsonb)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org uuid := p_link.organization_id;
  v_deals uuid[];
begin
  -- the live deals through which an item without a contact (a contact's portal) or any item with a deal (a company's) belongs
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_deals
    from public.deals d
   where d.organization_id = v_org and d.deleted_at is null
     and ((p_link.contact_id is not null and d.contact_id = p_link.contact_id)
          or (p_link.company_id is not null and d.company_id = p_link.company_id));

  -- quotes: on offer, the newest sent version of their chain, links not turned off by hand
  if coalesce(app.org_has_feature(v_org, 'quotes'), false) then
    return query
      select 'quote'::text, q.id, coalesce(q.sent_at, q.created_at),
             jsonb_build_object('number', q.number_display, 'title', q.title, 'total_agorot', q.total_agorot,
                                'valid_until', q.valid_until)
        from public.quotes q
       where q.organization_id = v_org
         and q.status in ('sent', 'viewed')
         and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.quote_link_usable(q)
         and app.quote_offer_open(q)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft')
         and not app.portal_quote_revoked(q.organization_id, q.id);
  end if;

  -- owner (955) ב: accepted quotes, read-only (the newest sent version of their chain, links not turned off by hand)
  if coalesce(app.org_has_feature(v_org, 'quotes'), false) then
    return query
      select 'accepted_quote'::text, q.id,
             coalesce((select d.decided_at from public.quote_decisions d
                        where d.organization_id = q.organization_id and d.quote_id = q.id and d.decision = 'accepted'),
                      q.sent_at, q.created_at),
             jsonb_build_object('number', q.number_display, 'title', q.title, 'total_agorot', q.total_agorot,
                                'accepted_on', (select (d.decided_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date
                                                  from public.quote_decisions d
                                                  join public.organizations o on o.id = d.organization_id
                                                 where d.organization_id = q.organization_id and d.quote_id = q.id
                                                   and d.decision = 'accepted'))
        from public.quotes q
       where q.organization_id = v_org
         and q.status = 'accepted'
         and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.quote_link_usable(q)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft')
         and not app.portal_quote_revoked(q.organization_id, q.id);
  end if;

  -- owner (955) ב: numbered orders that are not cancelled, read-only (status, number, total, date)
  if coalesce(app.org_has_feature(v_org, 'orders'), false) then
    return query
      select 'order'::text, o.id, coalesce(o.confirmed_at, o.order_date::timestamp at time zone 'UTC'),
             jsonb_build_object('number', o.number_display, 'status', o.status, 'total_agorot', o.total_agorot,
                                'order_date', o.order_date)
        from public.orders o
       where o.organization_id = v_org
         and o.status in ('new', 'in_progress', 'partly_delivered', 'delivered')
         and o.customer_deleted_at is null
         and app.portal_in_scope(o.contact_id, o.deal_id, o.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.order_link_usable(o);
  end if;

  -- accounting documents: active, of DOC-15's types, records live, not of the provider's history import, links not turned off
  if coalesce(app.org_has_feature(v_org, 'documents'), false) then
    return query
      select 'document'::text, d.id, d.doc_date::timestamp at time zone 'UTC',
             jsonb_build_object('type', d.doc_type, 'number', d.number, 'doc_date', d.doc_date, 'amount_agorot', d.amount_agorot)
        from public.accounting_documents d
       where d.organization_id = v_org
         and d.status = 'active'
         and d.imported_at is null
         and d.doc_type = any (app.document_link_types())
         and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.document_link_record_live(d)
         and not app.portal_document_revoked(d.organization_id, d.id);
  end if;

  -- pending payment links: a free link of the customer contact, or one whose quote, order or document is the customer's
  if coalesce(app.org_has_feature(v_org, 'payments'), false) and coalesce(app.org_has_feature(v_org, 'payment_links'), false) then
    return query
      select 'payment_link'::text, l.id, l.created_at,
             jsonb_build_object('title', l.title, 'amount_agorot', l.amount_agorot, 'expires_on', l.expires_on, 'url', l.hosted_url)
        from public.payment_links l
       where l.organization_id = v_org
         and l.status = 'pending' and l.expires_at > now()
         and l.customer_deleted_at is null
         and l.hosted_url is not null and l.hosted_url ~ '^https://[^\s]+$' and char_length(l.hosted_url) <= 2000
         and (
           (l.contact_id is not null and l.quote_id is null and l.order_id is null and l.accounting_document_id is null
            and app.portal_in_scope(l.contact_id, null, null, p_link.contact_id, p_link.company_id, v_deals))
           or (l.quote_id is not null and exists (
                 select 1 from public.quotes q where q.organization_id = v_org and q.id = l.quote_id
                    and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)))
           or (l.order_id is not null and exists (
                 select 1 from public.orders o where o.organization_id = v_org and o.id = l.order_id
                    and app.portal_in_scope(o.contact_id, o.deal_id, o.company_id, p_link.contact_id, p_link.company_id, v_deals)))
           or (l.accounting_document_id is not null and exists (
                 select 1 from public.accounting_documents d where d.organization_id = v_org and d.id = l.accounting_document_id
                    and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, p_link.contact_id, p_link.company_id, v_deals))))
         and app.payment_link_source_open(v_org, l.quote_id, l.order_id, l.accounting_document_id, l.contact_id) is true;
  end if;
  -- owner (1012) ב: the business's projects of this customer that have a LIVE status link (PRJ-07's own rule,
  -- app.project_status_link_usable), with only the fields the status page shows; never an id, a person, a cost or a task title
  if coalesce(app.org_has_feature(v_org, 'projects'), false) then
    return query
      select 'project'::text, p.id, coalesce(p.customer_status_note_at, p.created_at),
             jsonb_build_object(
               'name', p.name,
               'stage', s.name,
               'stage_done', coalesce(s.kind = 'done', false),
               'tasks_total', (select count(*) filter (where t.status <> 'cancelled') from public.tasks t
                                where t.organization_id = v_org and t.project_id = p.id and t.deleted_at is null),
               'tasks_done', (select count(*) filter (where t.status = 'done') from public.tasks t
                               where t.organization_id = v_org and t.project_id = p.id and t.deleted_at is null),
               'start_date', to_char(p.start_date, 'YYYY-MM-DD'),
               'due_date', to_char(p.due_date, 'YYYY-MM-DD'),
               'completed_on', to_char((p.completed_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'),
               'note', p.customer_status_note,
               'note_on', to_char((p.customer_status_note_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'))
        from public.projects p
        join public.organizations o on o.id = p.organization_id
        join app.project_status_links l on l.organization_id = p.organization_id and l.project_id = p.id
        left join public.project_stages s on s.organization_id = p.organization_id and s.id = p.stage_id
       where p.organization_id = v_org
         and app.portal_in_scope(p.contact_id, p.deal_id, p.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.project_status_link_usable(l);
  end if;
end;
$$;
revoke all on function app.portal_items(app.portal_links) from public, anon, authenticated, service_role;

-- public.portal_public: 021774's body plus one section
create or replace function public.portal_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
  v_org public.organizations;
  v_design public.quote_designs;
  v_customer text;
  v_built_with boolean;
  v_sections jsonb := '{}'::jsonb;
  v_kind text;
begin
  v_link := app.portal_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;

  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  if v_link.contact_id is not null then
    select coalesce(nullif(btrim(c.billing_name), ''), c.full_name) into v_customer
      from public.contacts c where c.organization_id = v_link.organization_id and c.id = v_link.contact_id;
  else
    select coalesce(nullif(btrim(c.billing_name), ''), c.name) into v_customer
      from public.companies c where c.organization_id = v_link.organization_id and c.id = v_link.company_id;
  end if;

  -- each section: the newest 50 (an opaque ref on what opens through the portal), and how many more
  with ranked as (
    select t.kind, t.item_id, t.data,
           row_number() over (partition by t.kind order by t.sort_at desc, t.item_id) as n
      from app.portal_items(v_link) t
  ),
  grouped as (
    select r.kind,
           coalesce(jsonb_agg(case when r.kind in ('payment_link', 'project') then r.data
                                   -- owner (955) ב: an order opens only where the portal may make or reuse its one link
                                   when r.kind = 'order' and not app.portal_order_openable(v_link.organization_id, r.item_id,
                                          encode(sha256(convert_to(app.portal_item_token(p_token, 'order', r.item_id), 'UTF8')), 'hex'))
                                     then r.data
                                   else r.data || jsonb_build_object('ref', app.portal_item_ref(v_link.id, r.kind, r.item_id)) end
                              order by r.n) filter (where r.n <= 50), '[]'::jsonb) as items,
           count(*) filter (where r.n > 50) as more
      from ranked r
     group by r.kind
  )
  select coalesce(jsonb_object_agg(g.kind || 's', jsonb_build_object('items', g.items, 'more', g.more)), '{}'::jsonb)
    into v_sections
    from grouped g;
  foreach v_kind in array array['quotes', 'documents', 'payment_links', 'accepted_quotes', 'orders', 'projects'] loop
    if not (v_sections ? v_kind) then
      v_sections := v_sections || jsonb_build_object(v_kind, jsonb_build_object('items', '[]'::jsonb, 'more', 0));
    end if;
  end loop;

  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'business', jsonb_build_object('name', v_org.name),
    'brand', jsonb_build_object('logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color)),
    'customer', jsonb_build_object('name', v_customer),
    'currency', 'ILS',
    'quotes', case when coalesce(app.org_has_feature(v_link.organization_id, 'quotes'), false) then v_sections -> 'quotes' end,
    'documents', case when coalesce(app.org_has_feature(v_link.organization_id, 'documents'), false) then v_sections -> 'documents' end,
    'payment_links', case when coalesce(app.org_has_feature(v_link.organization_id, 'payments'), false)
                               and coalesce(app.org_has_feature(v_link.organization_id, 'payment_links'), false)
                          then v_sections -> 'payment_links' end,
    'accepted_quotes', case when coalesce(app.org_has_feature(v_link.organization_id, 'quotes'), false) then v_sections -> 'accepted_quotes' end,
    'orders', case when coalesce(app.org_has_feature(v_link.organization_id, 'orders'), false) then v_sections -> 'orders' end,
    -- owner (1012) ב: the customer's projects with a live status link (read-only, no ref)
    'projects', case when coalesce(app.org_has_feature(v_link.organization_id, 'projects'), false) then v_sections -> 'projects' end,
    'built_with', v_built_with);
end;
$$;
revoke all on function public.portal_public(text, text) from public, anon, authenticated;
grant execute on function public.portal_public(text, text) to service_role;

notify pgrst, 'reload schema';
