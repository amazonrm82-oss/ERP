-- RVW-136's rule (lead's review L3 of SUB-02 / LNK-04): 021390 adds invoice_issue_requests_requester_shape not valid; it is
-- validated here, in its own file, so the add's lock is not held through the validation. Safe to run twice.
alter table app.invoice_issue_requests validate constraint invoice_issue_requests_requester_shape;
