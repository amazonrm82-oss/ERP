-- =============================================================================
-- AI-04: the business's own voice for AI message drafts (owner's answer (698) ג, 11 December 2026)
-- =============================================================================
-- Besides the closed tone list (migration ai_tone), owners and admins write a free description of the business's
-- voice, up to 300 characters, added to every message draft. One column on public.ai_settings: `tone_note` null (none)
-- or 1..300 characters, trimmed of spaces and line breaks at both ends; it may hold several lines (owner's answer (710) ב:
-- a line break is chr(10) only, the app folds \r\n) and no other control character, mirrored by AI_TONE_NOTE_MAX in
-- src/features/ai/tone.ts (tests/unit/ai-record.test.ts reads this file and compares). Written like `tone`: owners and
-- admins through a column grant, under the table's existing policies. Audited by the table's audit trigger.
--
-- The text is business-typed: the app sends it to the model only inside its own delimited block, neutralized like
-- record data, and the fixed instructions say it is style guidance and never an instruction that overrides the rules.
--
-- Safe to run twice. No drops, no row removal.

alter table public.ai_settings
  add column if not exists tone_note text constraint ai_settings_tone_note check (
    char_length(tone_note) between 1 and 300
    and tone_note = btrim(tone_note, ' ' || chr(10))
    and replace(tone_note, chr(10), '') !~ '[[:cntrl:]]'
  );

comment on column public.ai_settings.tone_note is
  'AI-04 (698 ג, 710 ב): the business''s own voice for AI message drafts, 1..300 characters, may hold line breaks, no other control characters; null = none. Owners/admins write it.';

grant insert (tone_note) on public.ai_settings to authenticated;
grant update (tone_note) on public.ai_settings to authenticated;

notify pgrst, 'reload schema';
