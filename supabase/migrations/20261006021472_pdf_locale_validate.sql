-- HEB-07 (690) ב: validates files_pdf_locale, added NOT VALID in 20261006021471_pdf_locale_stored.sql (RVW-136: a validate in
-- its own file, so the scan does not run under the add's lock). Every existing row has pdf_locale null. Safe to run twice.
alter table public.files validate constraint files_pdf_locale;
