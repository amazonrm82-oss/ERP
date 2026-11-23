-- =============================================================================
-- DOC-11, owner (473) ג: validate accounting_documents_company_shape (added `not valid` by 20261006021355_invoice_document_pulls.sql)
-- =============================================================================
-- RVW-136: the ACCESS EXCLUSIVE lock of `add constraint … not valid` is held to the end of its file's transaction, so the
-- full-table scan of `validate constraint` runs in this separate, later file, under a SHARE UPDATE EXCLUSIVE lock only.
-- Safe to run twice (validating a valid constraint does nothing).
alter table public.accounting_documents validate constraint accounting_documents_company_shape;
