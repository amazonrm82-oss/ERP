-- PKG-04: validates the check 021714 added NOT VALID on punch_card_uses (a separate file, so the scan never runs under the
-- add's lock)
alter table public.punch_card_uses validate constraint punch_card_uses_policy_kind;
