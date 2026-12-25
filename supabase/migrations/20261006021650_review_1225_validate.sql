-- RVW-232: validates the accountant grants' revoke-shape check, added not valid by _review_1225.sql (its own file, so the
-- scan does not run under the add's lock). Safe to run twice.
alter table public.accountant_access validate constraint accountant_access_revoke_shape;
