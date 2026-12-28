-- =============================================================================
-- HEB-01 follow-up: a lead's or contact's gender is a merge pick
-- =============================================================================
-- Gender (null|male|female|unknown, migration 021133) was left out of the merge picks (a shared-ground follow-up). It joins
-- app.merge_columns() for leads and contacts (mirrored by MERGE_FIELDS in src/features/merge/fields.ts; test 61 compares
-- them). No extra judgment is needed: the columns' check constraints refuse any other value, and a person sets it like
-- any other field of a record they may edit. 021587's body plus 'gender'. Safe to run twice.

create or replace function app.merge_columns(p_type text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then array['full_name', 'email', 'phone', 'company_name', 'job_title', 'status_id', 'disqualify_reason',
                           'source_id', 'campaign', 'message', 'budget_agorot', 'owner_id',
                           'preferred_locale', 'preferred_channel', 'preferred_channel_source', 'requested_product_id',
                           'branch_id', 'gender']
    when 'contact' then array['first_name', 'last_name', 'email', 'email_type', 'phone', 'phone_type', 'job_title', 'company_id',
                              'source_id', 'address_line', 'city', 'birth_date', 'owner_id', 'type_id',
                              'preferred_locale', 'preferred_channel', 'preferred_channel_source',
                              'billing_name', 'billing_tax_id', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id', 'gender']
    when 'company' then array['name', 'tax_id', 'country', 'industry', 'website', 'email', 'phone', 'address_line', 'city',
                              'owner_id', 'type_id', 'billing_name', 'billing_address', 'shipping_address', 'billing_email',
                              'payment_terms', 'payment_days', 'price_list_id']
  end;
$$;
revoke all on function app.merge_columns(text) from public, anon;
grant execute on function app.merge_columns(text) to authenticated;
