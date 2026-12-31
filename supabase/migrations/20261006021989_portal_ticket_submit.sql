-- =============================================================================
-- TKT-02, portal tickets (owner 31 December 2026): the customer opens a support ticket from their portal (/f/portal/<token>)
-- =============================================================================
-- The owner's conditions (binding): "מאשר פתיחת פנייה מהפורטל, תחת תבנית הקישור הסודי של כלל 5: פונקציה אחת ל-service_role,
-- רק נושא וטקסט (ללא קבצים בשלב זה), 5 פניות לפורטל ב-10 דקות ו-20 ביום, honeypot, בלי עוגיות או מזהה מבקר, הפנייה נפתחת על
-- הלקוח של הפורטל בלבד, בדיקות מסד ובדיקה עצמאית לפני merge, שורת 'In use' משלה."
--
-- * ONE new service_role function, public.portal_ticket_submit(token, ip_hash, subject, body, honeypot) (security definer,
--   no other role): the token through app.portal_take (the portal page's own lookup: app.portal_link_usable, the row taken
--   FOR UPDATE, the token re-checked under the lock; the page's 120 per link and 60 per sender in 10 minutes, so a submission
--   is also one call of the page's counters, keyed IP hash scope `portal`, re-scoped per link, 1,024 buckets, no hash kept).
--   Without the plan key `tickets` the answer is "not found" (P0002), like a link that does not exist.
-- * A non-empty honeypot is answered {status:'received'} and nothing is stored (no ticket, no submission counted).
-- * Subject 1..120 (one line: every control character becomes a space), body 1..2,000 (line breaks kept); both cleaned of
--   control, bidi and invisible characters (app.signup_invisible_class, as the TKT-05 survey's comment), trimmed. Else
--   {status:'invalid', field:'subject'|'body'}, nothing counted.
-- * A business that cannot write now (read-only, suspended, ADM-03 waiting) answers {status:'unavailable'}; the portal page
--   shows the form only while public.portal_public answers ticket_form = true (the key and a writable business).
-- * Limits per portal link (app.portal_ticket_counts, one row per link, no grants): 5 opened tickets in 10 minutes and 20 a
--   calendar day in the business's zone (app.org_zone_today); over either = {rate_limited:true}. Only an opened ticket counts.
-- * The ticket opens ONLY on the portal's own customer: the link's contact, else its company (never a lead, never another
--   record, never another business), through app.portal_ticket_open: subject and body as cleaned, channel 'web', opened_via
--   'portal' (server only: app.tickets_check, 021949's body plus the portal branch, honoured only without a session while the
--   transaction setting app.ticket_auto names 'portal:<the customer>'), the customer's owner while an active non-viewer (else
--   none) with the customer's team, under TKT-02's per-business lock and its 200 automatic tickets a business in 24 hours
--   (shared with the web form and shared inbox paths; over it = {rate_limited:true}). Numbering, the owner's notice, the SLA
--   due times and the audit are the tickets table's own triggers, as for every ticket.
-- * Answers only {status:'received'|'invalid'|'unavailable', field?} or {rate_limited:true}; never an id or a ticket number.
-- * public.portal_public: 021945's body plus one key, ticket_form (boolean).
-- * tickets_opened_via_check is re-added NOT VALID with 'portal' here and validated in the next file.
-- No statement starts with drop; nothing is deleted; no escaped code point; every statement is safe to run twice.

alter table public.tickets
  drop constraint if exists tickets_opened_via_check,
  add constraint tickets_opened_via_check check (opened_via in ('manual', 'form', 'email', 'portal')) not valid;

-- ----------------------------------------------------------------------------
-- app.tickets_check: 021949's body plus the portal branch
-- ----------------------------------------------------------------------------
create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
  -- (938) ב: this write is the reply log's own (app.ticket_replies_log names the ticket, inside a trigger)
  v_reply  boolean := tg_op = 'UPDATE' and pg_trigger_depth() > 1
                      and coalesce(current_setting('app.ticket_reply', true), '') = new.id::text;
begin
  if tg_op = 'INSERT' then
    -- an outsider gets RLS's plain refusal next and learns nothing about the plan or the numbers
    if auth.uid() is not null and not app.is_member(new.organization_id) then
      new.number := 0;
      return new;
    end if;
    if not app.org_has_feature(new.organization_id, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tickets:' || new.organization_id::text, 0));
    -- RVW-246 (021722): a per-business counter, so a deleted ticket's number is never given again. A business that had
    -- tickets before starts from its highest number on its next ticket.
    insert into app.ticket_counters as c (organization_id, last_number)
    values (new.organization_id,
            coalesce((select max(t.number) from public.tickets t where t.organization_id = new.organization_id), 0) + 1)
    on conflict (organization_id) do update set last_number = greatest(c.last_number, excluded.last_number - 1) + 1
    returning c.last_number into new.number;
    -- TKT-02 (owner (1026) ב, 021949): a ticket opened by a web form or a shared inbox carries its path; only
    -- app.ticket_auto_open sets it (no session, the transaction setting naming the path and the record); every other insert
    -- is a person's ('manual') and names no lead (lead_id has no client grant; a server write without the setting neither)
    if auth.uid() is null
       and coalesce(current_setting('app.ticket_auto', true), '') in
           ('form:' || coalesce(new.contact_id, new.lead_id)::text, 'email:' || coalesce(new.contact_id, new.lead_id)::text) then
      new.opened_via := split_part(current_setting('app.ticket_auto', true), ':', 1);
    -- TKT-02 portal (021989): a ticket the customer opened from their portal (app.portal_ticket_open, no session, the
    -- transaction setting naming the portal's customer); never on a lead
    elsif auth.uid() is null and new.lead_id is null
          and coalesce(current_setting('app.ticket_auto', true), '') = 'portal:' || coalesce(new.contact_id, new.company_id)::text then
      new.opened_via := 'portal';
    else
      new.opened_via := 'manual';
      new.lead_id := null;
    end if;
    new.first_response_at := null;
    new.resolved_at := null;
    new.closed_at := null;
    -- TKT-01 review (021693): the detach columns are the server's
    new.former_contact_id := null;
    new.former_company_id := null;
    new.former_lead_id := null;
    new.customer_deleted_at := null;
    -- owner answers (021751): a new ticket is not binned and has no reply yet
    new.deleted_at := null;
    new.last_reply_at := null;
  else
    new.number := old.number;
    new.opened_via := old.opened_via;
    new.created_at := old.created_at;
    -- TKT-01 review (021693): only the purge's detach (app.tickets_detach_customer, which marks the transaction and runs
    -- inside a trigger) changes them
    if not (pg_trigger_depth() > 1 and current_setting('app.ticket_detach', true) = 'on') then
      new.former_contact_id := old.former_contact_id;
      new.former_company_id := old.former_company_id;
      new.former_lead_id := old.former_lead_id;
      new.customer_deleted_at := old.customer_deleted_at;
    end if;
    -- (942) ב: a person changes nothing on a binned ticket but taking it out of the bin (the server's own writes pass: a
    -- merge, a purge's detach, a handover, the erasure)
    if old.deleted_at is not null and new.deleted_at is not null
       and auth.uid() is not null and pg_trigger_depth() <= 1
       and coalesce(current_setting('app.bulk_transfer', true), '') <> 'on'
       and coalesce(current_setting('app.ticket_server', true), '') <> 'on' then
      raise exception 'this ticket is in the recycle bin' using errcode = 'P0001', hint = 'ticket:in_trash';
    end if;
    -- (938) ב: the last reply is the reply log's
    if v_reply then
      new.last_reply_at := now();
    else
      new.last_reply_at := old.last_reply_at;
    end if;
  end if;

  -- the owner: an active member who is not a viewer
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    select m.role, m.status::text into v_role, v_status
      from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.owner_id;
    if v_role is null or v_role = 'viewer' or v_status <> 'active' then
      raise exception 'this person cannot own a ticket' using errcode = 'P0001', hint = 'ticket:owner';
    end if;
  end if;

  -- a person picks only an active category (a hidden one stays on the tickets that have it)
  if new.category_id is not null and auth.uid() is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    select c.is_active into v_active from public.ticket_categories c
     where c.organization_id = new.organization_id and c.id = new.category_id;
    if not coalesce(v_active, false) then
      raise exception 'this category is not on the list' using errcode = 'P0001', hint = 'ticket:category';
    end if;
  end if;

  -- (938) ב: first response = the first reply logged (never cleared); a first reply on a 'new' ticket opens it
  if tg_op = 'UPDATE' then
    if v_reply and old.first_response_at is null then
      new.first_response_at := now();
      if old.status = 'new' and new.status = 'new' then
        new.status := 'open';
      end if;
    elsif auth.uid() is null and coalesce(current_setting('app.ticket_first_response_clear', true), '') = 'on'
          and new.first_response_at is null
          and not exists (select 1 from public.ticket_replies r
                           where r.organization_id = new.organization_id and r.ticket_id = new.id) then
      -- owner (983) ב: the server's one-off clear (021753, no session) of a stamp the old rule made on a ticket that has no
      -- reply logged
      new.first_response_at := null;
    else
      new.first_response_at := old.first_response_at;
    end if;
  end if;
  -- resolved: set when the ticket enters resolved or closed, cleared when it is opened again
  if new.status in ('resolved', 'closed') then
    if tg_op = 'INSERT' or old.status not in ('resolved', 'closed') then
      new.resolved_at := now();
    else
      new.resolved_at := old.resolved_at;
    end if;
  else
    new.resolved_at := null;
  end if;
  if new.status = 'closed' then
    if tg_op = 'INSERT' or old.status <> 'closed' then
      new.closed_at := now();
    else
      new.closed_at := old.closed_at;
    end if;
  else
    new.closed_at := null;
  end if;
  -- (944) ב: when the current wait for the customer began
  if new.status = 'waiting' then
    if tg_op = 'INSERT' or old.status <> 'waiting' or old.waiting_since is null then
      new.waiting_since := now();
    else
      new.waiting_since := old.waiting_since;
    end if;
  else
    new.waiting_since := null;
  end if;
  return new;
end;
$$;

revoke all on function app.tickets_check() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Submissions per portal link (schema app: RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.portal_ticket_counts (
  link_id       uuid primary key references app.portal_links (id) on delete cascade,
  window_start  timestamptz not null,
  window_count  integer not null default 0,
  day           date not null,
  day_count     integer not null default 0
);
alter table app.portal_ticket_counts enable row level security;
revoke all on app.portal_ticket_counts from public, anon, authenticated, service_role;

-- The cleaned text: control, bidi and invisible characters removed (line breaks kept when p_lines), trimmed; empty = null
create or replace function app.portal_ticket_text(p_text text, p_lines boolean) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_lines then
      nullif(btrim(array_to_string(array(
        select btrim(regexp_replace(regexp_replace(u.l, '[[:cntrl:]]', '', 'g'), app.signup_invisible_class(), '', 'g'), ' ')
          from unnest(string_to_array(replace(replace(coalesce(p_text, ''), chr(13) || chr(10), chr(10)), chr(13), chr(10)), chr(10)))
               with ordinality as u(l, n)
         order by u.n), chr(10)), ' ' || chr(10)), '')
    else
      nullif(btrim(regexp_replace(regexp_replace(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', ' ', 'g'),
                                                 app.signup_invisible_class(), '', 'g'), ' {2,}', ' ', 'g')), '')
    end
$$;
revoke all on function app.portal_ticket_text(text, boolean) from public, anon, authenticated, service_role;

-- Opens the ticket on the portal's own customer (the link's contact, else its company); null when the business's 200
-- automatic tickets in 24 hours are reached or the customer is gone. Never raises but its own errors' callers' (the submit).
create or replace function app.portal_ticket_open(p_link app.portal_links, p_subject text, p_body text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_id uuid;
begin
  if p_link.id is null or num_nonnulls(p_link.contact_id, p_link.company_id) <> 1 then
    return null;
  end if;
  if p_link.contact_id is not null then
    select c.owner_id, c.team_id into v_owner, v_team from public.contacts c
     where c.organization_id = p_link.organization_id and c.id = p_link.contact_id and c.deleted_at is null for key share;
  else
    select c.owner_id, c.team_id into v_owner, v_team from public.companies c
     where c.organization_id = p_link.organization_id and c.id = p_link.company_id and c.deleted_at is null for key share;
  end if;
  if not found then
    return null;
  end if;
  -- TKT-02's per-business lock and cap (shared with the web form and shared inbox paths)
  perform pg_advisory_xact_lock(hashtextextended('ticket_auto:' || p_link.organization_id::text, 0));
  if (select count(*) from public.tickets t
       where t.organization_id = p_link.organization_id and t.opened_via <> 'manual'
         and t.created_at > now() - interval '24 hours')
     >= app.ticket_auto_business_max() then
    return null;
  end if;
  if v_owner is not null and not exists (select 1 from public.memberships m
                                          where m.organization_id = p_link.organization_id and m.user_id = v_owner
                                            and m.status = 'active' and m.role <> 'viewer') then
    v_owner := null;
  end if;
  perform set_config('app.ticket_auto', 'portal:' || coalesce(p_link.contact_id, p_link.company_id)::text, true);
  insert into public.tickets (organization_id, subject, description, contact_id, company_id, channel, owner_id, team_id)
  values (p_link.organization_id, p_subject, p_body, p_link.contact_id, p_link.company_id, 'web', v_owner, v_team)
  returning id into v_id;
  perform set_config('app.ticket_auto', '', true);
  return v_id;
end;
$$;
revoke all on function app.portal_ticket_open(app.portal_links, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The one public function (service_role only)
-- ----------------------------------------------------------------------------
create or replace function public.portal_ticket_submit(p_token text, p_ip_hash text default null, p_subject text default null,
                                                       p_body text default null, p_honeypot text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
  v_subject text;
  v_body text;
  v_today date;
  v_counts app.portal_ticket_counts;
begin
  -- the portal page's own lookup and counters (not found raises P0002)
  v_link := app.portal_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;
  if not coalesce(app.org_has_feature(v_link.organization_id, 'tickets'), false) then
    raise exception 'portal not found' using errcode = 'P0002';
  end if;
  -- the honeypot: answered like a success, nothing stored
  if nullif(btrim(coalesce(p_honeypot, '')), '') is not null then
    return jsonb_build_object('status', 'received');
  end if;
  v_subject := app.portal_ticket_text(left(coalesce(p_subject, ''), 2000), false);
  if v_subject is null or char_length(v_subject) > 120 then
    return jsonb_build_object('status', 'invalid', 'field', 'subject');
  end if;
  v_body := app.portal_ticket_text(left(coalesce(p_body, ''), 20000), true);
  if v_body is null or char_length(v_body) > 2000 then
    return jsonb_build_object('status', 'invalid', 'field', 'body');
  end if;
  if not coalesce(app.org_writable(v_link.organization_id), false) then
    return jsonb_build_object('status', 'unavailable');
  end if;

  -- 5 opened tickets per portal link in 10 minutes and 20 a day in the business's zone (the link's row is already locked)
  v_today := app.org_zone_today(v_link.organization_id);
  insert into app.portal_ticket_counts (link_id, window_start, window_count, day, day_count)
  values (v_link.id, now(), 0, v_today, 0)
  on conflict (link_id) do nothing;
  select * into v_counts from app.portal_ticket_counts c where c.link_id = v_link.id for update;
  if v_counts.window_start <= now() - interval '10 minutes' then
    v_counts.window_start := now();
    v_counts.window_count := 0;
  end if;
  if v_counts.day is distinct from v_today then
    v_counts.day := v_today;
    v_counts.day_count := 0;
  end if;
  if v_counts.window_count >= 5 or v_counts.day_count >= 20 then
    return jsonb_build_object('rate_limited', true);
  end if;

  if app.portal_ticket_open(v_link, v_subject, v_body) is null then
    return jsonb_build_object('rate_limited', true);
  end if;
  update app.portal_ticket_counts c
     set window_start = v_counts.window_start, window_count = v_counts.window_count + 1,
         day = v_counts.day, day_count = v_counts.day_count + 1
   where c.link_id = v_link.id;
  return jsonb_build_object('status', 'received');
end;
$$;
revoke all on function public.portal_ticket_submit(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.portal_ticket_submit(text, text, text, text, text) to service_role;
-- the customer's own answer on a secret link ((660) א's rule; test 452)
alter function public.portal_ticket_submit(text, text, text, text, text) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- public.portal_public: 021945's body plus one key (ticket_form)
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
           coalesce(jsonb_agg(case when r.kind in ('payment_link', 'project', 'ticket') then r.data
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
  foreach v_kind in array array['quotes', 'documents', 'payment_links', 'accepted_quotes', 'orders', 'projects', 'tickets'] loop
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
    -- owner (1027) א: the customer's support tickets (read-only, no ref) and the balance (totals only)
    'tickets', case when coalesce(app.org_has_feature(v_link.organization_id, 'tickets'), false) then v_sections -> 'tickets' end,
    'balance', app.portal_balance(v_link),
    -- TKT-02 portal (021989): the page shows the form "פנייה חדשה" only while a ticket can be opened (the key and a writable
    -- business; public.portal_ticket_submit judges both again)
    'ticket_form', coalesce(app.org_has_feature(v_link.organization_id, 'tickets'), false)
                   and coalesce(app.org_writable(v_link.organization_id), false),
    'built_with', v_built_with);
end;
$$;
revoke all on function public.portal_public(text, text) from public, anon, authenticated;
grant execute on function public.portal_public(text, text) to service_role;

notify pgrst, 'reload schema';
