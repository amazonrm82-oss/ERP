-- =============================================================================
-- QUO-21: a quote with alternatives has no preselected alternative (owner's answer (927) ב, 27 December 2026)
-- =============================================================================
-- "הלקוח בוחר במודע; סימון מראש מייצר אישור בטעות". 021671 preselected alternative 1 while the quote was a draft. Now:
-- * app.quote_lines_alternative (021671's body, one line changed): a line of an alternative is optional and NOT selected
--   while the quote is a draft, in every alternative. So the stored totals and the PDF as sent count only the lines outside
--   the alternatives; the document, the PDF and the page list each alternative with its own total and say that the summary
--   leaves them out (app texts), and the customer's page starts with no alternative picked: the acceptance needs a pick
--   (public.quote_public_answer and public.quote_in_person_accept already refuse a choice that is not exactly one whole
--   alternative, so an answer that sends no choice, an older page's, is 'invalid' for such a quote).
-- * A quote without alternatives is untouched: the trigger returns before this line for a line with no alternative, and
--   app.quote_fingerprint is unchanged, so every such quote keeps its hash.
-- * Existing rows are not rewritten. Until this answer the key was off in every plan, so a draft could hold alternatives only
--   through a hand override; such a draft line keeps its old tick until it is next written (any edit of the line clears it).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- the trigger function: 021671's body with the preselection removed
create or replace function app.quote_lines_alternative() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  select * into v_quote from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
  -- outsider guard: RLS refuses (42501) a person who may not edit the quote
  if auth.uid() is not null and (not found or not app.quote_editable(v_quote.organization_id, v_quote.deal_id, v_quote.contact_id)) then
    return new;
  end if;
  if not found then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.alternative is distinct from old.alternative and v_quote.status <> 'draft' then
    raise exception 'the alternatives of a quote that is no longer a draft cannot change' using errcode = 'P0001', hint = 'quote:frozen';
  end if;
  if new.alternative is null then
    return new;
  end if;

  if (tg_op = 'INSERT' or new.alternative is distinct from old.alternative) then
    if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'quote_alternatives') then
      raise exception 'alternatives are not in this plan' using errcode = 'P0001', hint = 'feature:quote_alternatives';
    end if;
    if new.kind <> 'item' or new.alternative not between 1 and coalesce(cardinality(v_quote.alternative_names), 0) then
      raise exception 'the line cannot belong to that alternative' using errcode = 'P0001', hint = 'quote_alternative:unknown';
    end if;
  end if;
  new.is_optional := true;
  -- owner (927) ב: no alternative is preselected while the quote is a draft (the customer picks one consciously);
  -- afterwards only the acceptance writes the choice
  if v_quote.status = 'draft' then
    new.optional_selected := false;
  end if;
  return new;
end;
$$;
revoke all on function app.quote_lines_alternative() from public, anon, authenticated, service_role;
