-- =============================================================================
-- AI-04: the business's tone for AI message drafts (open question 698, built as (א) meanwhile)
-- =============================================================================
-- One closed-list setting on public.ai_settings: `tone` null (no tone given) | formal | friendly | brief, mirrored by
-- AI_TONES in src/features/ai/tone.ts (tests/unit/ai-record.test.ts reads this file and compares). Written like
-- `enabled`: owners and admins through a column grant, under the table's existing policies (a business that is not
-- writable may still switch AI off, but a row that is on is changed only while the business is writable). The value
-- goes to the model as one fixed sentence of ours, never as text a person typed. Audited by the table's audit trigger.
--
-- The action kinds AI-03..AI-05 use (record_summary, draft_message, extract_fields) are already in
-- app.ai_action_credits() (migration ai_foundation), so that function is not redefined here.
--
-- Safe to run twice. No drops, no row removal.

alter table public.ai_settings
  add column if not exists tone text constraint ai_settings_tone check (tone in ('formal', 'friendly', 'brief'));

comment on column public.ai_settings.tone is
  'AI-04: the tone of AI message drafts (formal | friendly | brief); null = none given. Owners/admins write it.';

grant insert (tone) on public.ai_settings to authenticated;
grant update (tone) on public.ai_settings to authenticated;

notify pgrst, 'reload schema';
