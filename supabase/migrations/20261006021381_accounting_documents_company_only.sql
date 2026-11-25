-- =============================================================================
-- RVW-140 (weekly review 25 November 2026): 021355 widened accounting_documents_company_shape to
-- `company_id is null or deal_id is null`, so a person holding app.can_record_documents could insert (through PostgREST:
-- authenticated has insert on company_id since 021076) a document on contact A AND an unrelated company B, and PAY-02's
-- "one customer per document" broke (debt, allocations and promises counted under B). The documented rule is restored: a
-- document on a company is on neither a deal nor a contact (owner (473) ג: a document may be recorded on a company with no
-- contact; an opening balance's own rule, accounting_documents_opening_shape, already says contact or company).
-- Every server writer writes one of them only (app.invoice_document_insert: a contact OR a company; invoice_issue_record
-- and quick_sale: deal/contact, no company). The constraint keeps its name (rerunClosure follows `add constraint` by name,
-- so a re-run of 021076 or 021355 brings this one back) and is added NOT VALID here; the next file validates it
-- (RVW-136: never under this file's lock).
-- Safe to run twice. No drops, no row removal.
-- =============================================================================
alter table public.accounting_documents drop constraint if exists accounting_documents_company_shape;
alter table public.accounting_documents add constraint accounting_documents_company_shape
  check (company_id is null or (deal_id is null and contact_id is null)) not valid;
