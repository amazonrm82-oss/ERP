-- FLD-13: validates what 20261006022170_custom_objects adds not valid (RVW-136: a validate in the same file would scan
-- under the add's ACCESS EXCLUSIVE lock). Safe to run twice.
alter table public.field_definitions validate constraint field_definitions_object_type_check;
alter table public.field_definitions validate constraint field_definitions_custom_object_shape;
alter table public.field_definitions validate constraint field_definitions_custom_object_type_fkey;
