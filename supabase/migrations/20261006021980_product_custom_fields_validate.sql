-- PRD-01 / PRD-02 follow-up: validates what 20261006021978_product_custom_fields and 20261006021979_product_images add
-- not valid (RVW-136: a validate in the same file would scan under the add's ACCESS EXCLUSIVE lock). Safe to run twice.
alter table public.field_definitions validate constraint field_definitions_object_type_check;
alter table public.products validate constraint products_custom_fields_object;
alter table public.files validate constraint files_product_fk;
alter table public.files validate constraint files_one_subject;
alter table public.files validate constraint files_product_shape;
