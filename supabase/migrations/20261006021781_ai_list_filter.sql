-- =============================================================================
-- AI-07: free-language filtering of a list
-- =============================================================================
-- A person types one sentence on a list ("לידים מפייסבוק שלא ענו השבוע"); the app sends the list's own field catalog as
-- short refs (never a record) and the sentence through runAiAction with the person's own session, and reads the answer
-- strictly into an ordinary LST-05 filter tree that the person sees and edits before applying it. The only database
-- change is the new action kind: app.ai_action_credits() is 021631's body with "list_filter": 1 added; every other key
-- is unchanged (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS). public.ai_credit_take reads the weight from this
-- function; public.ai_usage_log.action is checked only by its shape, so no constraint changes. AI stays behind the
-- business's own AI switch and its subprocessor gate; no plan key. Safe to run twice.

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
    "document_scan": 2,
    "list_filter": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
