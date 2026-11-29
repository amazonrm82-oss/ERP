-- FLD-12: the widened field type check of 021401 (added NOT VALID) checked against the stored rows; every stored type
-- is one of the old list, so nothing fails. Safe to run twice.
alter table public.field_definitions validate constraint field_definitions_field_type_check;
