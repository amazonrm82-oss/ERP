-- GAP-12 (owner's answer (2) ג, built in wave 3 with the punch cards; the lead's decision "השלמות גל 3 מבדיקת השלמות"):
-- importing customers' punch card balances from the previous system. A contacts import may map the columns "כרטיסייה"
-- (a punch card product by SKU or name), "כניסות שנותרו", and optionally "סה"כ כניסות" and "תוקף עד". Each mapped row
-- opens ONE active card on its contact, the manual activation's way (no payment, activated_manually, counted as 'manual'
-- in PKG-07's report), through public.import_punch_cards, modelled on public.import_record_notes and
-- public.import_record_consents:
-- * the caller's own RUNNING contacts import (held FOR SHARE until the call commits), app.can_import, AND an owner or admin
--   (a card activated by hand is theirs: punch_card:activate_admin), AND the plan key punch_cards (feature:punch_cards);
-- * only a contact the job created, or one the caller may edit for an update-mode job; live;
-- * the product: an offerable punch card product of the business, found by SKU (ignoring case) first, else by its name
--   (trimmed, ignoring case); none = 'product', more than one = 'product_ambiguous' (never guessed);
-- * remaining 1..total, where total is the file's "סה"כ כניסות" (1..1000) or else the product's entries; the entries
--   already used (total - remaining) are written as punch_card_uses rows with `imported = true`, no meeting, used on the
--   import day, so every reader of "entries left" (cards, messages, alerts, the report) reads the file's number;
-- * the last day: the file's date, between the business's today and ten years ahead ('date' otherwise), else the product's
--   validity from today (as a manual activation);
-- * the same file imported again: a contact that already holds an active imported card of this product answers 'exists';
-- * no notice about an existing state (owner (140)): an imported card that already meets a punch card alert is marked done
--   (baseline), as app.punch_card_alert_baseline does for a business the job first sees.
-- The contact row is locked (for update) before the "exists" check. Imported entries are never given back
-- (public.punch_card_use_return, redefined below, hint punch_card_use:imported). The alert baseline reads only the cards
-- the call opened (app.punch_card_alert_candidates_of_cards).
-- At most 1,000 items and 20,000 imported entries a call (hint import_punch_card:too_many_entries); one answer per item: written | exists | refused | invalid | product | product_ambiguous |
-- entries | date. Cards carry `import_job_id` (server only: punch_cards has no client write). Undoing the import
-- (undo_import, undo_own_import, both copied from their latest bodies in 021078 with the GAP-12 card lines added) cancels
-- the job's cards that nobody used, moved or changed since ("בוטל עם ביטול הייבוא"; an owner's or admin's undo only, as the
-- opening balances), and reports the cards it kept. app.import_record_worked (copied from 021350) no longer counts the
-- job's own untouched card as work on the imported contact. Safe to run twice.

alter table public.punch_cards add column if not exists import_job_id uuid;
alter table public.punch_cards drop constraint if exists punch_cards_import_job_fk;
alter table public.punch_cards add constraint punch_cards_import_job_fk foreign key (organization_id, import_job_id)
  references public.import_jobs (organization_id, id) on delete set null (import_job_id);
create index if not exists punch_cards_import_job_idx on public.punch_cards (organization_id, import_job_id);

-- an entry the previous system had already used, written by public.import_punch_cards (never with a meeting)
alter table public.punch_card_uses add column if not exists imported boolean not null default false;

-- The alert candidates of the given cards only (review): app.punch_card_alert_candidates' body (021178) for one business,
-- the business's stored numbers, binned contacts included (a baseline's reading), and the card filter pushed into the
-- pending step, so the import's baseline reads only the cards it just opened. Keep the two in step (test 415 compares them).
create or replace function app.punch_card_alert_candidates_of_cards(p_org uuid, p_cards uuid[])
returns table (
  organization_id uuid, card_id uuid, contact_id uuid, name text, entries_total integer, expires_on date,
  today date, zone text, remaining integer, used integer, kind text, customer_messages boolean,
  writable boolean, after_eight boolean, last_attempt_at timestamptz
)
language sql stable security definer
set search_path = ''
as $$
  with orgs as materialized (
    select o.id, app.intake_zone(o.timezone) as zone,
           (now() at time zone app.intake_zone(o.timezone))::date as today,
           coalesce(null::integer, s.low_entries, 2) as low_entries, coalesce(null::integer, s.expiry_days, 14) as expiry_days,
           coalesce(s.customer_messages, false) as customer_messages,
           app.org_writable(o.id) as writable,
           (now() at time zone app.intake_zone(o.timezone))::time >= time '08:00' as after_eight
      from public.organizations o
      left join public.punch_card_alert_settings s on s.organization_id = o.id
     where o.id = p_org
       and o.deleted_at is null
       and app.org_has_feature(o.id, 'punch_cards')
       and (coalesce(null::integer, s.low_entries, 2) > 0 or coalesce(null::integer, s.expiry_days, 14) > 0)
  ),
  pending as materialized (
    select c.organization_id, c.id, c.contact_id, c.name, c.entries_total, c.expires_on,
           (c.activated_at at time zone og.zone)::date as activated_on,
           og.today, og.zone, og.low_entries, og.expiry_days, og.customer_messages, og.writable, og.after_eight
      from orgs og
      join public.punch_cards c on c.organization_id = og.id
      join public.contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
                             and true
     where c.status = 'active' and c.id = any (p_cards)
       and (c.expires_on is null or c.expires_on >= og.today)
       -- both kinds done or given up: nothing to count
       and (select count(*) from app.punch_card_alerts_sent s
             where s.card_id = c.id and (s.done_at is not null or s.failures >= 3)) < 2
  ),
  cards as materialized (
    select p.*, (select count(*) from public.punch_card_uses u
                  where u.organization_id = p.organization_id and u.card_id = p.id and u.returned_at is null)::integer as used
      from pending p
  )
  select c.organization_id, c.id, c.contact_id, c.name, c.entries_total, c.expires_on, c.today, c.zone,
         greatest(c.entries_total - c.used, 0), c.used, k.kind, c.customer_messages, c.writable, c.after_eight, s.last_attempt_at
    from cards c
    cross join lateral (values ('low'), ('expiry')) k(kind)
    left join app.punch_card_alerts_sent s on s.card_id = c.id and s.kind = k.kind
   where (s.card_id is null or (s.done_at is null and s.failures < 3))
     and case k.kind
           -- (139) 0 left included
           when 'low' then c.low_entries > 0 and c.entries_total - c.used <= c.low_entries
           -- owner (131): the last day is near, an entry is left, and the card was activated before the window opened
           else c.entries_total - c.used > 0 and c.expiry_days > 0 and c.expires_on is not null
                and c.expires_on - c.today <= c.expiry_days
                and c.activated_on < c.expires_on - c.expiry_days
         end
$$;
revoke all on function app.punch_card_alert_candidates_of_cards(uuid, uuid[]) from public, anon, authenticated, service_role;

create or replace function public.import_punch_cards(p_org uuid, p_job uuid, p_items jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job record;
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
  v_result text;
  v_record uuid;
  v_text text;
  v_count integer;
  v_product record;
  v_remaining integer;
  v_total integer;
  v_date text;
  v_day date;
  v_today date;
  v_ok boolean;
  v_card uuid;
  v_cards uuid[] := '{}';
  v_used integer := 0;
begin
  if auth.uid() is null or p_org is null or p_job is null or not coalesce(app.can_import(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.is_admin(p_org), false) then
    raise exception 'only owners and admins activate a card by hand' using errcode = 'P0001', hint = 'punch_card:activate_admin';
  end if;
  -- the caller's own running contacts import in this business, held until this call commits
  select j.entity_type, j.duplicate_mode into v_job
    from public.import_jobs j
   where j.organization_id = p_org and j.id = p_job and j.created_by = auth.uid() and j.status = 'running'
     and j.entity_type = 'contact'
     for share;
  if not found then
    raise exception 'not a running import of this user' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'punch_cards') then
    raise exception 'punch cards are not in the plan' using errcode = 'P0001', hint = 'feature:punch_cards';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be an array' using errcode = '22023', hint = 'import_punch_card:items';
  end if;
  if jsonb_array_length(p_items) > 1000 then
    raise exception 'too many cards in one call' using errcode = 'P0001', hint = 'import_punch_card:too_many';
  end if;
  v_today := app.punch_card_today(p_org);

  for v_item in select e from jsonb_array_elements(p_items) as e loop
    v_result := null;
    v_record := null;
    v_remaining := null;
    v_total := null;
    v_day := null;
    v_ok := null;
    v_count := null;
    v_text := case when jsonb_typeof(v_item) = 'object' then btrim(v_item ->> 'product') end;
    v_date := case when jsonb_typeof(v_item) = 'object' then nullif(btrim(v_item ->> 'expires_on'), '') end;
    if jsonb_typeof(v_item) = 'object' then
      begin
        v_record := (v_item ->> 'record_id')::uuid;
      exception when others then
        v_record := null;
      end;
      if coalesce(v_item ->> 'remaining', '') ~ '^[0-9]{1,4}$' then
        v_remaining := (v_item ->> 'remaining')::integer;
      end if;
      if coalesce(v_item ->> 'total', '') ~ '^[0-9]{1,4}$' then
        v_total := (v_item ->> 'total')::integer;
      elsif nullif(v_item ->> 'total', '') is not null then
        v_result := 'entries';
      end if;
    end if;
    if v_record is null or v_text is null or v_text = '' or char_length(v_text) > 200
       or coalesce(v_item ->> 'remaining', '') = '' then
      v_result := 'invalid';
    end if;
    if v_result is null
       and (v_remaining is null or v_remaining < 1 or (v_total is not null and v_total not between 1 and 1000)) then
      v_result := 'entries';
    end if;
    if v_result is null and v_date is not null then
      if v_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        begin
          v_day := v_date::date;
        exception when others then
          v_day := null;
        end;
      end if;
      if v_day is null or v_day < v_today or v_day > v_today + 3660 then
        v_result := 'date';
      end if;
    end if;
    if v_result is null then
      -- the contact row is locked first, so two calls for the same contact cannot both pass the "exists" check below
      select true into v_ok from public.contacts t
       where t.organization_id = p_org and t.id = v_record and t.deleted_at is null
         and (t.import_job_id = p_job
              or (v_job.duplicate_mode = 'update' and app.can_edit_record(t.organization_id, t.owner_id, t.team_id)))
         for update;
      if not coalesce(v_ok, false) then
        v_result := 'refused';
      end if;
    end if;
    if v_result is null then
      -- by SKU first, then by name; exactly one offerable punch card product, never a guess
      select count(*)::integer into v_count from public.products p
       where p.organization_id = p_org and p.kind = 'punch_card' and p.is_active and p.archived_at is null
         and p.punch_entries is not null and p.sku is not null and lower(p.sku) = lower(v_text);
      if v_count = 1 then
        select p.id, p.name, p.punch_entries, p.punch_validity_count, p.punch_validity_unit into v_product
          from public.products p
         where p.organization_id = p_org and p.kind = 'punch_card' and p.is_active and p.archived_at is null
           and p.punch_entries is not null and p.sku is not null and lower(p.sku) = lower(v_text)
           for share;
      elsif v_count = 0 then
        select count(*)::integer into v_count from public.products p
         where p.organization_id = p_org and p.kind = 'punch_card' and p.is_active and p.archived_at is null
           and p.punch_entries is not null and lower(btrim(p.name)) = lower(v_text);
        if v_count = 1 then
          select p.id, p.name, p.punch_entries, p.punch_validity_count, p.punch_validity_unit into v_product
            from public.products p
           where p.organization_id = p_org and p.kind = 'punch_card' and p.is_active and p.archived_at is null
             and p.punch_entries is not null and lower(btrim(p.name)) = lower(v_text)
             for share;
        end if;
      end if;
      if v_count = 0 then
        v_result := 'product';
      elsif v_count > 1 then
        v_result := 'product_ambiguous';
      end if;
    end if;
    if v_result is null then
      v_total := coalesce(v_total, v_product.punch_entries);
      if v_remaining > v_total then
        v_result := 'entries';
      end if;
    end if;
    if v_result is null
       and exists (select 1 from public.punch_cards c
                    where c.organization_id = p_org and c.contact_id = v_record and c.product_id = v_product.id
                      and c.status = 'active' and c.import_job_id is not null) then
      v_result := 'exists';
    end if;
    if v_result is null then
      insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, validity_count, validity_unit,
                                      status, activated_at, activated_by, activated_manually, expires_on, price_agorot,
                                      import_job_id)
      values (p_org, v_record, v_product.id, v_product.name, v_total, v_product.punch_validity_count,
              v_product.punch_validity_unit, 'active', now(), auth.uid(), true,
              coalesce(v_day, app.punch_card_expires_on(v_today, v_product.punch_validity_count, v_product.punch_validity_unit)),
              app.punch_product_price(p_org, v_product.id), p_job)
      returning id into v_card;
      -- review: at most 20,000 imported entries a call (the app splits its calls to stay under it); the whole call fails
      v_used := v_used + (v_total - v_remaining);
      if v_used > 20000 then
        raise exception 'too many used entries in one call' using errcode = 'P0001', hint = 'import_punch_card:too_many_entries';
      end if;
      if v_total > v_remaining then
        insert into public.punch_card_uses (organization_id, card_id, meeting_id, used_on, imported)
        select p_org, v_card, null, v_today, true from generate_series(1, v_total - v_remaining);
      end if;
      v_cards := v_cards || v_card;
      v_result := 'written';
    end if;
    v_out := v_out || to_jsonb(v_result);
  end loop;

  -- no notice about an existing state (owner (140)): the cards this call opened that already meet an alert are done
  if cardinality(v_cards) > 0 then
    insert into app.punch_card_alerts_sent (organization_id, card_id, kind, done_at, baseline)
    select c.organization_id, c.card_id, c.kind, now(), true
      from app.punch_card_alert_candidates_of_cards(p_org, v_cards) c
    on conflict (card_id, kind) do update set done_at = excluded.done_at, baseline = true
      where app.punch_card_alerts_sent.done_at is null;
  end if;
  return v_out;
end;
$$;
revoke all on function public.import_punch_cards(uuid, uuid, jsonb) from public, anon;
grant execute on function public.import_punch_cards(uuid, uuid, jsonb) to authenticated;

-- definer: the caller's own undone job (the rule of app.import_opening_cancel). Cancels the job's active cards that nobody
-- used, moved or changed since (an imported entry is not a use); answers {cancelled, kept}. Only an owner or admin cancels
-- (punch_card_cancel's rule); anyone else's undo leaves every card alone and reports them kept.
create or replace function app.import_punch_cards_cancel(p_org uuid, p_job uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cancelled integer := 0;
  v_kept integer;
begin
  if auth.uid() is null or p_org is null or p_job is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform 1 from public.import_jobs j
   where j.organization_id = p_org and j.id = p_job and j.created_by = auth.uid() and j.status = 'undone';
  if not found then
    raise exception 'not an undone import of this user' using errcode = '42501';
  end if;
  if coalesce(app.is_admin(p_org), false) then
    update public.punch_cards c
       set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = 'בוטל עם ביטול הייבוא'
     where c.organization_id = p_org and c.import_job_id = p_job and c.status = 'active'
       and c.transferred_at is null and c.payment_id is null and c.updated_at = c.created_at
       and not exists (select 1 from public.punch_card_uses u
                        where u.organization_id = p_org and u.card_id = c.id and not u.imported);
    get diagnostics v_cancelled = row_count;
  end if;
  select count(*)::integer into v_kept from public.punch_cards c
   where c.organization_id = p_org and c.import_job_id = p_job and c.status = 'active';
  return jsonb_build_object('cancelled', v_cancelled, 'kept', v_kept);
end;
$$;
revoke all on function app.import_punch_cards_cancel(uuid, uuid) from public, anon;
grant execute on function app.import_punch_cards_cancel(uuid, uuid) to authenticated;

-- app.import_record_worked: 021350's body; only the PKG-01 punch card line of the contact branch changed (GAP-12)
CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id);
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$

;

revoke all on function app.import_record_worked(uuid, text, uuid, timestamptz, uuid) from public, anon, authenticated;

-- undo_import / undo_own_import: 021078's bodies; only the GAP-12 card lines added
create or replace function public.undo_import(p_org uuid, p_job uuid) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_job public.import_jobs;
  v_table text;
  v_done integer := 0;
  v_n integer;
  v_left integer;
  v_movable integer;
  v_consents integer;
  v_openings integer;
  v_cards jsonb;
begin
  -- the caller's own import (RLS: import_jobs_update), locked so two undos do not run together
  select * into v_job from public.import_jobs j
   where j.organization_id = p_org and j.id = p_job and j.created_by = auth.uid()
     for update;
  if not found then
    raise exception 'import not found' using errcode = 'P0002';
  end if;
  if v_job.status not in ('done', 'failed') then
    raise exception 'the import is not finished or already undone' using errcode = '22023', hint = 'import_undo:status';
  end if;
  v_table := case v_job.entity_type when 'lead' then 'leads' when 'contact' then 'contacts' when 'company' then 'companies'
                                    when 'deal' then 'deals' when 'task' then 'tasks' end;
  if v_table is null then
    raise exception 'this import cannot be undone here' using errcode = '22023', hint = 'import_undo:type';
  end if;
  if v_job.created_at < now() - interval '7 days' then
    raise exception 'an import can be undone only in its first 7 days' using errcode = '22023', hint = 'import_undo:expired';
  end if;

  -- first, whether every live record of the import is the caller's to move to the recycle bin (app.can_delete_record,
  -- the rule guard_soft_delete applies): one they may edit but not delete would otherwise stop the update with a
  -- plain 42501, and one they cannot see at all is counted by app.import_rows_left
  -- TASK-06 part B: an imported task with a live sub-task is worked on (app.import_record_worked); undoing it would take
  -- the sub-tasks a person made to the bin with it, so the undo is refused and says why
  if v_table = 'tasks' then
    v_n := app.import_tasks_with_subtasks(p_org, p_job);
    if v_n > 0 then
      raise exception 'some imported tasks have sub-tasks' using errcode = 'P0001',
        hint = 'import_undo:subtasks', detail = v_n::text;
    end if;
  end if;

  v_left := app.import_rows_left(p_org, p_job);
  execute format(
    'select count(*)::int from public.%I t
      where t.organization_id = $1 and t.import_job_id = $2 and t.deleted_at is null
        and app.can_delete_record(t.organization_id, t.owner_id, t.team_id)', v_table)
    into v_movable using p_org, p_job;
  if coalesce(v_left, 0) > v_movable then
    raise exception 'some records of this import can no longer be changed by you' using errcode = 'P0001',
      hint = 'import_undo:left', detail = (v_left - v_movable)::text;
  end if;

  execute format(
    'update public.%I t set deleted_at = now()
      where t.organization_id = $1 and t.import_job_id = $2 and t.deleted_at is null', v_table)
    using p_org, p_job;
  get diagnostics v_done = row_count;

  if v_job.entity_type = 'contact' then
    -- the companies it made that no live contact uses (one from outside this import keeps it)
    update public.companies c set deleted_at = now()
     where c.organization_id = p_org and c.import_job_id = p_job and c.deleted_at is null
       -- one the caller may not delete stays (a company is never counted as left)
       and app.can_delete_record(c.organization_id, c.owner_id, c.team_id)
       and not exists (select 1 from public.contacts k
                        where k.organization_id = p_org and k.company_id = c.id and k.deleted_at is null);
    get diagnostics v_n = row_count;
    v_done := v_done + v_n;
  end if;

  -- a record RLS still kept from the update (it answers no error) stays: then nothing is undone
  v_left := app.import_rows_left(p_org, p_job);
  if coalesce(v_left, 0) > 0 then
    raise exception 'some records of this import can no longer be changed by you' using errcode = 'P0001',
      hint = 'import_undo:left', detail = v_left::text;
  end if;

  update public.import_jobs j set status = 'undone', undone_at = now()
   where j.organization_id = p_org and j.id = p_job;
  -- CNS-05 (owner, 26 October 2026): the import's consents are cancelled by new entries (append-only); fail-safe until
  -- the owner answers: its 'granted' entries only
  v_consents := app.import_consents_cancel(p_org, p_job);
  -- GAP-12: the job's own opening balances are cancelled (a balance the import replaced is not restored)
  v_openings := app.import_opening_cancel(p_org, p_job);
  -- GAP-12: the job's own punch cards that nobody used, moved or changed are cancelled; the others are kept and counted
  v_cards := app.import_punch_cards_cancel(p_org, p_job);
  return jsonb_build_object('done', v_done)
         || case when v_consents > 0 then jsonb_build_object('consents', v_consents) else '{}'::jsonb end
         || case when v_openings > 0 then jsonb_build_object('opening_balances', v_openings) else '{}'::jsonb end
         || case when (v_cards ->> 'cancelled')::integer > 0 then jsonb_build_object('punch_cards', (v_cards ->> 'cancelled')::integer) else '{}'::jsonb end
         || case when (v_cards ->> 'kept')::integer > 0 then jsonb_build_object('punch_cards_kept', (v_cards ->> 'kept')::integer) else '{}'::jsonb end;
end;
$$;
revoke all on function public.undo_import(uuid, uuid) from public, anon;
grant execute on function public.undo_import(uuid, uuid) to authenticated;

create or replace function public.undo_own_import(p_org uuid, p_job uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
  v_table text;
  v_done integer := 0;
  v_kept integer := 0;
  v_openings integer;
  v_cards jsonb;
  v_n integer;
  v_consents integer;
begin
  select * into v_job from public.import_jobs j
   where j.organization_id = p_org and j.id = p_job
     for update;
  if not found or v_job.created_by is distinct from auth.uid() then
    raise exception 'import not found' using errcode = 'P0002';
  end if;
  if not app.has_grant(p_org, 'import') or not app.org_writable(p_org) then
    raise exception 'not allowed to undo this import' using errcode = '42501';
  end if;
  if v_job.status not in ('done', 'failed') then
    raise exception 'the import is not finished or already undone' using errcode = '22023', hint = 'import_undo:status';
  end if;
  v_table := case v_job.entity_type when 'lead' then 'leads' when 'contact' then 'contacts' when 'company' then 'companies'
                                    when 'deal' then 'deals' when 'task' then 'tasks' end;
  if v_table is null then
    raise exception 'this import cannot be undone here' using errcode = '22023', hint = 'import_undo:type';
  end if;
  if v_job.created_at < now() - interval '7 days' then
    raise exception 'an import can be undone only in its first 7 days' using errcode = '22023', hint = 'import_undo:expired';
  end if;

  execute format(
    'update public.%I t set deleted_at = now()
      where t.organization_id = $1 and t.import_job_id = $2 and t.deleted_at is null
        and t.updated_at = t.created_at
        and not app.import_record_worked($1, $3, t.id, t.created_at, $2)', v_table)
    using p_org, p_job, v_job.entity_type;
  get diagnostics v_done = row_count;
  execute format(
    'select count(*)::int from public.%I t
      where t.organization_id = $1 and t.import_job_id = $2 and t.deleted_at is null', v_table)
    into v_kept using p_org, p_job;

  if v_job.entity_type = 'contact' then
    update public.companies c set deleted_at = now()
     where c.organization_id = p_org and c.import_job_id = p_job and c.deleted_at is null
       and c.updated_at = c.created_at
       and not app.import_record_worked(p_org, 'company', c.id, c.created_at, p_job)
       -- no live contact points at it: one from outside this import, or one of this import that was
       -- kept above (changed or worked on); the contacts are decided first
       and not exists (select 1 from public.contacts k
                        where k.organization_id = p_org and k.company_id = c.id and k.deleted_at is null);
    get diagnostics v_n = row_count;
    v_done := v_done + v_n;
    select v_kept + count(*)::int into v_kept from public.companies c
     where c.organization_id = p_org and c.import_job_id = p_job and c.deleted_at is null;
  end if;

  update public.import_jobs j set status = 'undone', undone_at = now()
   where j.organization_id = p_org and j.id = p_job;
  -- CNS-05 (owner, 26 October 2026): the import's 'granted' entries are cancelled (fail-safe), also on a kept record
  v_consents := app.import_consents_cancel(p_org, p_job);
  -- GAP-12: the job's own opening balances are cancelled (a balance the import replaced is not restored)
  v_openings := app.import_opening_cancel(p_org, p_job);
  -- GAP-12: the job's own punch cards that nobody used, moved or changed are cancelled; the others are kept and counted
  v_cards := app.import_punch_cards_cancel(p_org, p_job);
  return jsonb_build_object('done', v_done, 'kept', v_kept)
         || case when v_consents > 0 then jsonb_build_object('consents', v_consents) else '{}'::jsonb end
         || case when v_openings > 0 then jsonb_build_object('opening_balances', v_openings) else '{}'::jsonb end
         || case when (v_cards ->> 'cancelled')::integer > 0 then jsonb_build_object('punch_cards', (v_cards ->> 'cancelled')::integer) else '{}'::jsonb end
         || case when (v_cards ->> 'kept')::integer > 0 then jsonb_build_object('punch_cards_kept', (v_cards ->> 'kept')::integer) else '{}'::jsonb end;
end;
$$;
revoke all on function public.undo_own_import(uuid, uuid) from public, anon;
grant execute on function public.undo_own_import(uuid, uuid) to authenticated;

-- public.punch_card_use_return: 021168's body; only the GAP-12 lines added. An entry the previous system had used (written
-- by the import) is never given back: it is not a visit in this system, and undo's "untouched card" rule reads it as
-- part of the import (review).
create or replace function public.punch_card_use_return(p_org uuid, p_use uuid, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_contact uuid;
  v_returned timestamptz;
  v_imported boolean;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not (coalesce(app.role_in(p_org)::text in ('owner', 'admin', 'manager'), false) and app.org_writable(p_org)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select c.contact_id, u.returned_at, u.imported into v_contact, v_returned, v_imported
    from public.punch_card_uses u
    join public.punch_cards c on c.organization_id = u.organization_id and c.id = u.card_id
   where u.organization_id = p_org and u.id = p_use
   for update of u;
  if not found or not app.punch_card_contact_ok(p_org, v_contact) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_returned is not null then
    raise exception 'the entry was given back already' using errcode = 'P0001', hint = 'punch_card_use:returned';
  end if;
  -- GAP-12: an entry imported from the previous system is not given back
  if v_imported then
    raise exception 'an imported entry is not given back' using errcode = 'P0001', hint = 'punch_card_use:imported';
  end if;
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'a reason of 1 to 500 characters' using errcode = 'P0001', hint = 'punch_card:reason';
  end if;
  update public.punch_card_uses u
     set returned_at = now(), returned_by = auth.uid(), return_kind = 'manual', return_reason = v_reason
   where u.organization_id = p_org and u.id = p_use;
end;
$$;
revoke all on function public.punch_card_use_return(uuid, uuid, text) from public, anon;
grant execute on function public.punch_card_use_return(uuid, uuid, text) to authenticated;
