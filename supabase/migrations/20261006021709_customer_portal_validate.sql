-- PTL-02..PTL-04 (customer_portal): validates the two "made by" checks 021708 added not valid, in their own file so the scan
-- never runs under the lock the add took (RVW-136). Safe to run twice.
alter table app.quote_link_tokens validate constraint quote_link_tokens_made_by_known;
alter table app.document_link_tokens validate constraint document_link_tokens_made_by_known;
