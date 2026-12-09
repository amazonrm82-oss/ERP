// API-06 (owner's answer (647) ב): the allowed values of every field of the public API that holds a closed list, so the
// developer page and /developers/openapi.json can list them. Each list is the app's existing mirror of the database's
// rule where one exists; tests/unit/developers-openapi.test.ts reads the migrations (check constraints, enum types, the
// automation step's task_type list) and fails when a list here and the database drift apart. Fields whose values are a
// business's own managed list (status_id, source_id, stage_id, type_id and the like) are ids, never closed lists.

import { TASK_TYPES } from "@/features/automations/definitions";
import { PAYMENT_TERMS } from "@/features/billing/terms";
import { CONTACT_CHANNELS, CONTACT_LOCALES } from "@/features/contacts/preferences";
import { STAGE_KINDS } from "@/features/customization/schema";
import { BILLING_KINDS } from "@/features/deals/recurring";
import { GENDERS } from "@/features/gender/gender";
import { BILLINGS, PRODUCT_KINDS, VAT_KINDS } from "@/features/products/schema";
import type { ApiObject } from "@/features/public-api/fields";
import { PUNCH_VALIDITY_UNITS } from "@/features/punch-cards/balance";
import type { TaskStatus } from "@/lib/database.types";

/** The task statuses (the enum public.task_status). */
export const API_TASK_STATUSES = ["open", "done", "cancelled"] as const satisfies readonly TaskStatus[];
/** Every amount's currency: shekels only until DEAL-12 (the *_currency_ils check constraints). */
export const API_CURRENCIES = ["ILS"] as const;

/** A deal's recurring billing: null = one-time; else monthly or yearly (constraint deals_billing_kind). */
const RECURRING_KINDS = BILLING_KINDS.filter((kind) => kind !== "one_time");

/** The closed lists, per object and field. */
export const API_CLOSED_LISTS: Record<ApiObject, Readonly<Record<string, readonly string[]>>> = {
  lead: {
    currency: API_CURRENCIES,
    preferred_channel: CONTACT_CHANNELS,
    preferred_locale: CONTACT_LOCALES,
    gender: GENDERS,
  },
  contact: {
    preferred_channel: CONTACT_CHANNELS,
    preferred_locale: CONTACT_LOCALES,
    gender: GENDERS,
  },
  company: {
    payment_terms: PAYMENT_TERMS,
  },
  deal: {
    currency: API_CURRENCIES,
    status: STAGE_KINDS,
    billing_kind: RECURRING_KINDS,
  },
  task: {
    task_type: TASK_TYPES.map((type) => type.value),
    status: API_TASK_STATUSES,
  },
  note: {},
  product: {
    currency: API_CURRENCIES,
    kind: PRODUCT_KINDS,
    vat_kind: VAT_KINDS,
    billing: BILLINGS,
    punch_validity_unit: PUNCH_VALIDITY_UNITS,
  },
};

/** The allowed values of one field of one object, or null when the field is not a closed list. */
export function closedListOf(object: ApiObject, field: string): readonly string[] | null {
  return API_CLOSED_LISTS[object][field] ?? null;
}
