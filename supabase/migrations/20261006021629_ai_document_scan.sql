-- =============================================================================
-- BIZ-06 completion: scanning a document (lead's choices; owner questions in DECISIONS.md)
-- =============================================================================
-- Beside the business card scan (021489), a photo of a document (an order form, a letter, a filled inquiry form) becomes
-- proposed fields of a NEW lead or contact for the person to confirm, including the inquiry's text for a lead's message
-- field. Same path as the card scan: runAiAction with the person's own session, the image in memory only, never stored,
-- logged or written to public.ai_usage_log; nothing is saved until the person saves the create form.
--
-- This migration only adds one key to the closed table of action kinds: app.ai_action_credits() is 021489's body with
-- "document_scan": 1 added (every kind still weighs 1, so "one credit = one AI action" of 021627 holds); every other key is
-- unchanged (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS). public.ai_usage_log.action is checked only by its
-- shape ('^[a-z_]{1,40}$'), which document_scan meets, so no constraint changes. public.ai_credit_take (last redefined in
-- 021627) reads the table at call time and is not redefined.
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
    "card_scan": 1,
    "document_scan": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;
