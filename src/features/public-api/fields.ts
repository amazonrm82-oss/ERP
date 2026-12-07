// API-02 (migration public_api): the objects the public REST API serves and the fields of each. The database is the rule
// (app.api_objects, app.api_write_fields, app.api_read_fields, app.api_filter_fields); this mirror lets the route refuse a
// bad request before it reaches the database and documents the shape. tests/unit/public-api.test.ts compares the two.

/** The URL segment of each object the API serves (app.api_objects; API-01's closed list). */
export const API_OBJECT_PATHS = {
  leads: "lead",
  contacts: "contact",
  companies: "company",
  deals: "deal",
  tasks: "task",
  notes: "note",
  products: "product",
} as const;
export type ApiObjectPath = keyof typeof API_OBJECT_PATHS;
export type ApiObject = (typeof API_OBJECT_PATHS)[ApiObjectPath];

/** What a caller may write; anything else is refused with 422 unknown_field. */
export const API_WRITE_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: [
    "full_name", "email", "phone", "company_name", "job_title", "status_id", "source_id", "campaign", "message", "budget_agorot",
    "owner_id", "team_id", "tag_ids", "custom_fields", "preferred_channel", "preferred_locale", "gender", "requested_product_id",
    "disqualify_reason", "external_id",
  ],
  contact: [
    "first_name", "last_name", "email", "phone", "job_title", "contact_type", "company_id", "source_id", "type_id", "address_line",
    "city", "birth_date", "owner_id", "team_id", "tag_ids", "custom_fields", "preferred_channel", "preferred_locale", "gender",
    "external_id",
  ],
  company: [
    "name", "tax_id", "company_type", "type_id", "industry", "size", "website", "email", "phone", "address_line", "city", "postal_code",
    "country", "parent_company_id", "owner_id", "team_id", "tag_ids", "custom_fields", "billing_name", "billing_address",
    "shipping_address", "billing_email", "payment_terms", "payment_days", "price_list_id", "external_id",
  ],
  deal: [
    "name", "amount_agorot", "pipeline_id", "stage_id", "probability", "expected_close_date", "closed_at", "lost_reason", "lost_reason_id",
    "competitor", "contact_id", "company_id", "source_id", "owner_id", "team_id", "tag_ids", "custom_fields", "snoozed_until",
    "billing_kind", "recurring_amount_agorot", "recurring_start_date", "renewal_date", "branch_id", "external_id",
  ],
  task: [
    "title", "description", "task_type", "activity_type_id", "due_at", "remind_at", "priority", "status", "outcome", "owner_id",
    "team_id", "lead_id", "contact_id", "company_id", "deal_id", "parent_task_id", "recurrence",
  ],
  note: ["body", "occurred_at", "is_pinned", "lead_id", "contact_id", "company_id", "deal_id"],
  product: [
    "name", "description", "sku", "barcode", "category_id", "unit_id", "kind", "price_agorot", "price_includes_vat", "vat_kind",
    "billing", "duration_minutes", "is_active", "punch_entries", "punch_validity_count", "punch_validity_unit",
    "punch_meeting_type_ids", "external_id",
  ],
};

/** Fields written only when the record is made (a change answers 422 unknown_field): a note's record. */
export const API_CREATE_ONLY_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: [],
  contact: [],
  company: [],
  deal: [],
  task: [],
  note: ["lead_id", "contact_id", "company_id", "deal_id"],
  product: [],
};

/** What an upsert matches on, in the order chosen when match_on is not given; empty = the object has no upsert. */
export const API_MATCH_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: ["external_id", "phone", "email"],
  contact: ["external_id", "phone", "email"],
  company: ["external_id", "tax_id"],
  deal: ["external_id"],
  task: [],
  note: [],
  product: ["external_id", "sku"],
};

/** What an answer holds for each record. */
export const API_READ_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: [
    "id", "full_name", "email", "phone", "phone_e164", "company_name", "job_title", "status_id", "source_id", "campaign", "message",
    "budget_agorot", "currency", "owner_id", "team_id", "tag_ids", "custom_fields", "preferred_channel", "preferred_locale", "gender",
    "requested_product_id", "disqualify_reason", "external_id", "converted_at", "converted_contact_id", "last_contacted_at",
    "created_at", "updated_at",
  ],
  contact: [
    "id", "first_name", "last_name", "full_name", "email", "phone", "phone_e164", "job_title", "contact_type", "company_id",
    "source_id", "type_id", "address_line", "city", "birth_date", "owner_id", "team_id", "tag_ids", "custom_fields",
    "preferred_channel", "preferred_locale", "gender", "external_id", "last_contacted_at", "created_at", "updated_at",
  ],
  company: [
    "id", "name", "tax_id", "company_type", "type_id", "industry", "size", "website", "email", "phone", "phone_e164", "address_line",
    "city", "postal_code", "country", "parent_company_id", "owner_id", "team_id", "tag_ids", "custom_fields", "billing_name",
    "billing_address", "shipping_address", "billing_email", "payment_terms", "payment_days", "price_list_id", "external_id",
    "created_at", "updated_at",
  ],
  deal: [
    "id", "name", "amount_agorot", "currency", "pipeline_id", "stage_id", "status", "probability", "expected_close_date",
    "stage_entered_at", "closed_at", "lost_reason", "lost_reason_id", "competitor", "contact_id", "company_id", "source_id",
    "owner_id", "team_id", "tag_ids", "custom_fields", "snoozed_until", "billing_kind", "recurring_amount_agorot",
    "recurring_start_date", "renewal_date", "branch_id", "external_id", "created_at", "updated_at",
  ],
  task: [
    "id", "title", "description", "task_type", "activity_type_id", "due_at", "remind_at", "priority", "status", "completed_at",
    "outcome", "owner_id", "team_id", "lead_id", "contact_id", "company_id", "deal_id", "parent_task_id", "recurrence", "created_by",
    "created_at", "updated_at",
  ],
  note: ["id", "body", "occurred_at", "is_pinned", "is_private", "lead_id", "contact_id", "company_id", "deal_id", "created_by", "created_at", "updated_at"],
  product: [
    "id", "name", "description", "sku", "barcode", "category_id", "unit_id", "kind", "price_agorot", "price_includes_vat", "currency",
    "vat_kind", "billing", "duration_minutes", "is_active", "archived_at", "punch_entries", "punch_validity_count",
    "punch_validity_unit", "punch_meeting_type_ids", "external_id", "created_at", "updated_at",
  ],
};

/** The list filters (equality; email folded, phone by its E.164 form, sku without case, ids as uuid, is_active true|false). */
export const API_FILTER_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: ["owner_id", "team_id", "status_id", "source_id", "external_id", "email", "phone"],
  contact: ["owner_id", "team_id", "company_id", "source_id", "type_id", "external_id", "email", "phone"],
  company: ["owner_id", "team_id", "type_id", "parent_company_id", "external_id", "tax_id", "email", "phone"],
  deal: ["owner_id", "team_id", "pipeline_id", "stage_id", "status", "contact_id", "company_id", "source_id", "external_id"],
  task: ["owner_id", "team_id", "status", "task_type", "lead_id", "contact_id", "company_id", "deal_id", "parent_task_id"],
  note: ["lead_id", "contact_id", "company_id", "deal_id", "created_by"],
  product: ["category_id", "unit_id", "kind", "is_active", "external_id", "sku"],
};

/** List parameters that are not filters. */
export const API_LIST_PARAMS = ["limit", "cursor", "sort", "created_after", "created_before", "updated_after", "updated_before"] as const;
export const API_SORTS = ["created_at", "-created_at", "updated_at", "-updated_at"] as const;
export const API_MAX_LIMIT = 100;
