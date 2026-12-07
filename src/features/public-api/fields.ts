// API-02 (migration public_api): the objects the public REST API serves and the fields of each. The database is the rule
// (app.api_objects, app.api_write_fields, app.api_read_fields, app.api_filter_fields); this mirror lets the route refuse a
// bad request before it reaches the database and documents the shape. tests/unit/public-api.test.ts compares the two.

/** The URL segment of each object this slice serves (companies, deals, tasks, notes and products follow). */
export const API_OBJECT_PATHS = { leads: "lead", contacts: "contact" } as const;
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
};

/** The list filters (equality; email folded, phone by its E.164 form). */
export const API_FILTER_FIELDS: Record<ApiObject, readonly string[]> = {
  lead: ["owner_id", "team_id", "status_id", "source_id", "external_id", "email", "phone"],
  contact: ["owner_id", "team_id", "company_id", "source_id", "type_id", "external_id", "email", "phone"],
};

/** List parameters that are not filters. */
export const API_LIST_PARAMS = ["limit", "cursor", "sort", "created_after", "created_before", "updated_after", "updated_before"] as const;
export const API_SORTS = ["created_at", "-created_at", "updated_at", "-updated_at"] as const;
export const API_MAX_LIMIT = 100;
