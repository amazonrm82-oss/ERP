-- =============================================================================
-- SUB-08, owner (789) ב: validates message_templates_notice_kind_check, re-added NOT VALID by 021531 with the mark
-- 'recurring_card_update' (RVW-136: validated in its own file, so the scan runs outside the ACCESS EXCLUSIVE lock of the add)
-- =============================================================================
alter table public.message_templates validate constraint message_templates_notice_kind_check;
