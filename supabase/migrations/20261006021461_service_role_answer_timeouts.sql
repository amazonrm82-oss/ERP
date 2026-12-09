-- =============================================================================
-- ANS-660 (owner (660) א, 9 December 2026; RVW-172): 60-second exceptions to service_role's 8 seconds
-- =============================================================================
-- Owner: keep the server role's 8-second limit (021455) and give 60 seconds to the composing of an email and an SMS, to the
-- intake of leads and to the customer's own answers (accepting a quote, signing). A cut call there is a failure the
-- business's customer sees (a lead not taken, a signature not kept), or a send that fails each try as the business grows.
-- The mechanism is 021455's: a function's own `SET statement_timeout` clause, which PostgREST (12 and later) lifts to the
-- transaction before the call; called any other way the clause does not lengthen the call. Added with ALTER FUNCTION ...
-- SET, so the bodies are untouched (a later `create or replace` of one of them must carry the clause again).
--
-- The service_role entry points the app calls (src, `.rpc(...)`), each its own exception:
--   composing:      public.email_job_compose, public.sms_job_compose (the OPS-04 worker; attachments, links, consent)
--   lead intake:    public.intake_submit (the hosted form, the landing contact form, webhook forms), and the public pages
--                   that call it inside their own call: public.site_widget_submit, public.business_card_submit,
--                   public.business_page_submit, public.booking_submit (a booking makes or links a lead), and the Meta
--                   Lead Ads finish public.meta_lead_finish (intake_submit's path)
--   customer answers: public.quote_public_answer (accept or decline a quote; quote_public_decide is its wrapper and no route
--                   calls it), public.order_public_decide, public.signature_public_sign, public.prefill_public_submit,
--                   public.booking_manage_change|cancel|confirm (the booking's own link), public.consent_preferences_submit
--                   (preferences and unsubscribe), public.quote_public_question, and the signed-PDF stores the sign and
--                   decide routes call after an answer, public.quote_signed_pdf_public_store, public.signature_pdf_public_store
-- Not here: the rep's in-person signing (public.signature_in_person_sign, public.quote_in_person_accept) runs with the
-- rep's own session (role authenticated), not service_role, so this answer does not reach it.
-- Every statement is safe to run twice.

alter function public.email_job_compose(uuid, uuid, text) set statement_timeout = '60s';
alter function public.sms_job_compose(uuid, uuid, text) set statement_timeout = '60s';
alter function public.intake_submit(text, text, jsonb, text, text, boolean) set statement_timeout = '60s';
alter function public.site_widget_submit(text, jsonb, text, text, boolean) set statement_timeout = '60s';
alter function public.business_card_submit(text, jsonb, text, text, boolean) set statement_timeout = '60s';
alter function public.business_page_submit(text, jsonb, text, text, boolean) set statement_timeout = '60s';
alter function public.booking_submit(text, timestamptz, jsonb, text, text, boolean) set statement_timeout = '60s';
alter function public.meta_lead_finish(uuid, uuid, jsonb, text) set statement_timeout = '60s';
alter function public.quote_public_answer(text, text, text, text, text, text, text, text, boolean, text, text, text, integer[], bigint)
  set statement_timeout = '60s';
alter function public.order_public_decide(text, text, text, text, text, text, text, text, boolean, text, text, text)
  set statement_timeout = '60s';
alter function public.signature_public_sign(text, text, text, text, text, text, text, boolean, text, text)
  set statement_timeout = '60s';
alter function public.prefill_public_submit(text, text, jsonb) set statement_timeout = '60s';
-- the other customer answers on a secret link (review of this change): the booking's own link (cancel, change, confirm),
-- the preferences and unsubscribe page, a question on a quote, and the signed PDFs the sign and decide routes store
alter function public.booking_manage_change(text, timestamptz, text) set statement_timeout = '60s';
alter function public.booking_manage_cancel(text, text) set statement_timeout = '60s';
alter function public.booking_manage_confirm(text, text) set statement_timeout = '60s';
alter function public.consent_preferences_submit(text, text, jsonb, text) set statement_timeout = '60s';
alter function public.quote_public_question(text, text, text) set statement_timeout = '60s';
alter function public.quote_signed_pdf_public_store(text, bigint, text, text, text, text) set statement_timeout = '60s';
alter function public.signature_pdf_public_store(text, bigint, text, text, text) set statement_timeout = '60s';

notify pgrst, 'reload config';
notify pgrst, 'reload schema';
