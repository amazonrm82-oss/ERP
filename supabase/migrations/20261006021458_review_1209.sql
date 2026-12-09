-- =============================================================================
-- Weekly review of 9 December 2026: RVW-170, RVW-175, RVW-176, RVW-179, RVW-180
-- =============================================================================
-- RVW-170 (high): app.deal_lines_check (018500's body, only its outsider guard changed) asks the same rule as the
-- deal_lines policies since 021447: app.can_edit_record on the deal, or an edit share of the deal (app.my_shares). Before,
-- a REC-12 shared editor passed RLS but the trigger returned early, so their line skipped the cap, the one VAT mode, the
-- plan flags, the offerable-product rule, the price list's name and the stored line total (left 0, or the old amount).
-- A real outsider still gets RLS's plain 42501 and learns nothing from the trigger.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

-- RVW-170
create or replace function app.deal_lines_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_mode boolean;
  v_kind text;
  v_active boolean;
  v_archived timestamptz;
  v_name text;
  v_totals jsonb;
begin
  -- A person who may not edit this deal is refused by RLS (42501) right after this
  -- trigger; answering here would tell them about the plan or the catalog.
  -- auth.uid(), not current_user: inside a definer current_user is the owner.
  -- RVW-170: the same rule as the deal_lines policies (021447): the deal's editors and the members it is shared with
  -- for editing (REC-12), so a shared editor's line is judged and totalled like anyone else's
  if auth.uid() is not null and not exists (
       select 1 from public.deals d
        where d.organization_id = new.organization_id and d.id = new.deal_id
          and (app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
               or ((d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'edit') s)))) then
    new.price_includes_vat := coalesce(new.price_includes_vat, false);
    return new;
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('deal_lines:' || new.deal_id::text, 0));
    if (select count(*) from public.deal_lines l
         where l.organization_id = new.organization_id and l.deal_id = new.deal_id) >= 200 then
      raise exception 'at most 200 lines in a deal' using errcode = 'P0001', hint = 'deal_lines:max';
    end if;
    -- one VAT mode per deal: its lines', else the business's setting
    select l.price_includes_vat into v_mode
      from public.deal_lines l
     where l.organization_id = new.organization_id and l.deal_id = new.deal_id
     order by l.created_at, l.id
     limit 1;
    if not found then
      v_mode := coalesce((select s.prices_include_vat from public.org_document_settings s
                           where s.organization_id = new.organization_id), false);
    end if;
    if new.price_includes_vat is null then
      new.price_includes_vat := v_mode;
    elsif new.price_includes_vat <> v_mode then
      raise exception 'the line is priced in another VAT mode than the deal' using errcode = 'P0001', hint = 'deal_lines:vat_mode';
    end if;

    if new.product_id is not null then
      if not app.org_has_feature(new.organization_id, 'products') then
        raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
      end if;
      select p.vat_kind, p.is_active, p.archived_at into v_kind, v_active, v_archived
        from public.products p
       where p.organization_id = new.organization_id and p.id = new.product_id;
      if found then
        -- a person adds only an offerable product (PRD-02); a server copy keeps what it copies
        if auth.uid() is not null and (not v_active or v_archived is not null) then
          raise exception 'the product cannot be offered' using errcode = 'P0001', hint = 'deal_lines:product';
        end if;
        new.vat_exempt := v_kind <> 'taxable';
      end if;
      -- not found: the foreign key refuses the row (23503)
    else
      -- a free line: the person's choice
      new.vat_exempt := coalesce(new.vat_exempt, false);
    end if;
  else
    -- the deal, the product and the mode never change on a line; a product line's
    -- exemption is the product's, a free line's is the person's
    new.organization_id := old.organization_id;
    new.deal_id := old.deal_id;
    new.product_id := old.product_id;
    new.price_includes_vat := old.price_includes_vat;
    if old.product_id is not null then
      new.vat_exempt := old.vat_exempt;
    else
      new.vat_exempt := coalesce(new.vat_exempt, old.vat_exempt);
    end if;
  end if;

  if (new.discount_bp is not null or new.discount_agorot is not null)
     and (tg_op = 'INSERT' or new.discount_bp is distinct from old.discount_bp
          or new.discount_agorot is distinct from old.discount_agorot)
     and not app.org_has_feature(new.organization_id, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;

  -- which price list set the price; its name is kept with the line. The source is a
  -- person's claim (informational), held to its shape here for a person's write.
  if new.price_source <> 'price_list' then
    if new.price_list_id is not null and auth.uid() is not null then
      raise exception 'only a price from a price list names a list' using errcode = 'P0001', hint = 'deal_lines:price_list';
    end if;
    new.price_list_id := null;
    new.price_list_name := null;
  elsif new.price_list_id is not null
        and (tg_op = 'INSERT' or new.price_list_id is distinct from old.price_list_id) then
    if not app.org_has_feature(new.organization_id, 'price_lists') then
      raise exception 'price lists are not in this plan' using errcode = 'P0001', hint = 'feature:price_lists';
    end if;
    select l.name into v_name
      from public.price_lists l
     where l.organization_id = new.organization_id and l.id = new.price_list_id;
    new.price_list_name := v_name;
  elsif tg_op = 'INSERT' then
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'deal_lines:price_list';
  elsif old.price_list_id is not null and new.price_list_id is null
        and not exists (select 1 from public.price_lists l
                         where l.organization_id = old.organization_id and l.id = old.price_list_id) then
    -- the list was removed (on delete set null): the name stays, as it was used
    new.price_list_name := old.price_list_name;
  elsif new.price_list_id is null and old.price_source = 'price_list' and old.price_list_id is null then
    -- its list was removed earlier: the line keeps the name it was priced by
    new.price_list_name := old.price_list_name;
  elsif new.price_list_id is null then
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'deal_lines:price_list';
  else
    new.price_list_name := old.price_list_name;
  end if;

  -- the line's amount by the one totals rule (TAX-05), as typed in the line's mode
  v_totals := app.document_totals(
    jsonb_build_array(jsonb_build_object(
      'quantity', new.quantity,
      'unit_price_agorot', new.unit_price_agorot,
      'discount_bp', new.discount_bp,
      'discount_agorot', new.discount_agorot,
      'vat_exempt', new.vat_exempt)),
    0, new.price_includes_vat);
  new.total_agorot := (v_totals #>> '{lines,0,total_agorot}')::bigint;
  return new;
end;
$$;
revoke all on function app.deal_lines_check() from public, anon, authenticated;

