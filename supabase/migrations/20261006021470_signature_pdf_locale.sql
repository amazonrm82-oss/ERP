-- HEB-07 (681) ב, review of lane/heb07-680-682 item 1: the language of the customer's signed-document PDF comes from the
-- database, never from the visitor. public.signature_pdf_public (the customer's route, right after signing; body of
-- 20261006021212_signature_documents.sql, unchanged) answers ONE more key, `locale`, by the same call
-- public.signature_public makes since 021466: the live person's language (the document's contact, else its deal's contact,
-- else its lead), else the language kept on the link, else Hebrew. Only on a source answer; {done} and {unavailable} are as
-- before. Grants unchanged: service_role only. Safe to run twice.

create or replace function public.signature_pdf_public(p_token text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_doc public.signature_documents := app.signature_token_document(p_token);
  v_source jsonb;
begin
  if app.signature_pdf_done(v_doc) then
    return jsonb_build_object('done', true);
  end if;
  v_source := app.signature_pdf_source(v_doc);
  if v_source is null then
    return jsonb_build_object('unavailable', true);
  end if;
  return v_source || jsonb_build_object('locale', app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, v_doc.lead_id,
    v_doc.deal_id, (select l.customer_locale from app.signature_links l where l.document_id = v_doc.id)));
end;
$$;
revoke all on function public.signature_pdf_public(text) from public, anon, authenticated;
grant execute on function public.signature_pdf_public(text) to service_role;
