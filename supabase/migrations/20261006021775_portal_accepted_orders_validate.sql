-- Validates the constraint 021774 added NOT VALID (owner (955) ב): app.portal_item_links.kind takes 'order'.
alter table app.portal_item_links validate constraint portal_item_links_kind_check;
alter table app.order_links validate constraint order_links_made_by_check;
