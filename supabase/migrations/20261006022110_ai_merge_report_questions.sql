-- =============================================================================
-- AI-08 subset (owner's answer 1141 ב, 1 January 2027): questions about the reports in free language, and smart merge suggestions
-- =============================================================================
-- Two new AI action kinds, both through runAiAction with the person's own session:
-- * report_question: a question typed on the reports page is mapped ONLY to one of the built-in reports the person may open and
--   that report's own filters (period, owner, sales process, branch); the app then opens the report, which runs with the person's
--   session and RLS as always. The model never sees a report's numbers or a record and never writes SQL.
-- * merge_suggest: on the cleanup page, the duplicate pairs DQL-03's existing rules found (public.cleanup_suggestions, invoker) are
--   ranked and explained, with which side's value to keep per built-in field; never a custom field, so never one marked sensitive,
--   and values holding a medical word are hidden. The merge stays the existing merge screen, with the person's confirmation.
-- The only database change: app.ai_action_credits() is migration ai_reply_draft's body with "report_question": 1 and
-- "merge_suggest": 1 added; every other key unchanged (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS). public.ai_credit_take
-- reads the weight from it, so both stay behind the business's AI switch, its subprocessor gate, the month's credits and the hourly
-- limit; no plan key. Safe to run twice.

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
    "list_filter": 1,
    "reply_draft": 1,
    "report_question": 1,
    "merge_suggest": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
