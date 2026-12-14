-- =============================================================================
-- BIZ-06: scanning a business card (lead's defaults, owner questions 744-746 built as (א))
-- =============================================================================
-- A photo of a business card or a document, taken on the phone or picked on a computer, becomes proposed fields of a NEW
-- lead or contact for the person to confirm; nothing is saved until the person saves the create form. The image goes to
-- the model once, inside runAiAction (src/features/ai/run-server.ts) with the person's own session, and is never stored,
-- logged or written to public.ai_usage_log (744 א). One new action kind, card_scan: 1 credit (745 א), the short tier.
--
-- This migration only adds the key to the closed table of action kinds. app.ai_action_credits() is 021473's body with
-- "card_scan": 1 added; every other key is unchanged (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS).
-- public.ai_usage_log.action is checked only by its shape ('^[a-z_]{1,40}$'), which card_scan already meets, so no
-- constraint changes. public.ai_credit_take (021481) reads the table at call time and is not redefined.
-- Safe to run twice.

create or replace function app.ai_action_credits() returns jsonb
language sql immutable
set search_path = ''
as $$
  select '{
    "record_summary": 1,
    "draft_message": 1,
    "extract_fields": 1,
    "voice_note": 1,
    "setup_suggest": 1,
    "import_suggest": 1,
    "next_actions": 1,
    "automation_draft": 1,
    "card_scan": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;
