-- =============================================================================
-- RVW-140: validate accounting_documents_company_shape (added NOT VALID by
-- 20261006021381_accounting_documents_company_only.sql). Before applying on a hosted project, count the rows it would refuse
-- (read only):
--   select count(*) from public.accounting_documents
--    where company_id is not null and (deal_id is not null or contact_id is not null);
-- a non-zero count stops the apply (ask the owner).
-- Safe to run twice.
-- =============================================================================
alter table public.accounting_documents validate constraint accounting_documents_company_shape;
