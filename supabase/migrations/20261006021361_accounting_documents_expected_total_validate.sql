-- DOC-06 (RVW-136's rule): validates accounting_documents_expected_total_range, which the file before adds not valid, in a
-- file of its own, so the scan never runs under the add's lock. Safe to run twice.
alter table public.accounting_documents validate constraint accounting_documents_expected_total_range;
