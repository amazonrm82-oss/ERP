-- =============================================================================
-- AIX-05 (owner's answer 1141 ב, 1 January 2027): a DRAFT reply to the customer's latest WhatsApp messages
-- =============================================================================
-- In the WhatsApp window of a lead or contact (the conversation screen and the record card) the rep asks for a draft reply
-- to the customer's latest inbound messages. The draft is written only from what the business itself entered: a short
-- "business knowledge" text (opening hours, services, common questions) that owners and admins keep on /settings/ai. The
-- rep sees and edits the draft and sends it through the existing send paths; nothing is ever sent automatically, and no
-- agent answers customers by itself (the owner's answer: a brand and legal risk).
--
-- Two changes, both additive:
-- 1. public.ai_settings.knowledge_text: null (none) or 1..2000 characters, trimmed of spaces and line breaks at both ends,
--    line breaks (chr(10) only) allowed, no other control character, no line or paragraph separator (U+2028/U+2029) and no
--    bidi or other invisible format character (U+00AD, U+061C, U+200B..U+200F, U+202A..U+202E, U+2060..U+2064,
--    U+2066..U+2069, U+FEFF), mirrored by AI_KNOWLEDGE_MAX and cleanKnowledgeText() in src/features/ai/knowledge.ts, which
--    folds U+2028/U+2029 to a line break and drops the others before saving (tests/unit/ai-reply-draft.test.ts reads this
--    file and compares; both it and tests/db/649 run tests/unit/fixtures/ai-knowledge-text.json).
--    Written like tone_note: owners and admins through a column grant, under the table's existing policies; audited by
--    the table's audit trigger. One row per business, so the check is added with the column (every existing row is null).
-- 2. app.ai_action_credits(): the body of migration ai_list_filter with "reply_draft": 1 added; every other key unchanged
--    (tests/unit/ai-layer.test.ts compares it with AI_ACTIONS). public.ai_credit_take reads the weight from it, so the draft
--    is behind the business's own AI switch, its subprocessor gate, the month's credits and the hourly limit; no plan key.
--
-- The knowledge text is business-typed: the app sends it to the model only inside its own delimited block, neutralized like
-- record data, and the fixed instructions say it is facts to answer from, never an instruction.
--
-- Safe to run twice. No drops, no row removal.

alter table public.ai_settings
  add column if not exists knowledge_text text constraint ai_settings_knowledge_text check (
    char_length(knowledge_text) between 1 and 2000
    and knowledge_text = btrim(knowledge_text, ' ' || chr(10))
    and replace(knowledge_text, chr(10), '') !~ '[[:cntrl:]]'
    and knowledge_text !~ ('[' || chr(173) || chr(1564) || chr(8203) || '-' || chr(8207) || chr(8232) || chr(8233) || chr(8234) || '-'
      || chr(8238) || chr(8288) || '-' || chr(8292) || chr(8294) || '-' || chr(8297) || chr(65279) || ']')
  );

comment on column public.ai_settings.knowledge_text is
  'AIX-05 (1141 ב): what the business wants AI reply drafts to know (hours, services, common questions), 1..2000 characters, may hold line breaks, no other control or bidi characters; null = none. Owners/admins write it.';

grant insert (knowledge_text) on public.ai_settings to authenticated;
grant update (knowledge_text) on public.ai_settings to authenticated;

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
    "reply_draft": 1
  }'::jsonb
$$;
revoke all on function app.ai_action_credits() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
