import { z } from "zod";

import { israeliIdNumber } from "@/lib/israeli-id";

import type { DocumentRecordType } from "./fields";

// SGN-05: fields the signer fills in on the signing page (an ID number, an address, a date, checkboxes, a choice). A template
// declares them (document_templates.signer_fields); the document keeps them as sent; the database judges every value when
// signing (app.signer_field_values), keeps them with the signature, and fills only EMPTY fields of the record
// (app.signature_fields_write). This file mirrors the database's closed lists and checks for the screens; the database
// decides.

export const SIGNER_FIELD_KINDS = ["text", "id_number", "address", "date", "checkbox", "choice"] as const;
export type SignerFieldKind = (typeof SIGNER_FIELD_KINDS)[number];

export const SIGNER_FIELD_KIND_LABELS: Record<SignerFieldKind, string> = {
  text: "טקסט",
  id_number: "תעודת זהות",
  address: "כתובת",
  date: "תאריך",
  checkbox: "תיבת סימון",
  choice: "בחירה מרשימה",
};

export const SIGNER_FIELDS_MAX = 10;
export const SIGNER_LABEL_MAX = 80;
export const SIGNER_OPTIONS_MIN = 2;
export const SIGNER_OPTIONS_MAX = 20;
/** text and address values (app.signer_field_values) */
export const SIGNER_VALUE_MAX = 200;
/** and at most this many UTF-8 bytes, so ten fields always fit the header (200 Hebrew letters fit; 4-byte characters stop at 125) */
export const SIGNER_VALUE_BYTES = 500;

/** = app.signer_field_builtin_targets(record type, kind) */
export const SIGNER_BUILTIN_TARGETS: Record<DocumentRecordType, Partial<Record<SignerFieldKind, readonly string[]>>> = {
  // signer-targets:lead
  lead: { text: ["company_name", "job_title"] },
  // signer-targets:contact
  contact: {
    text: ["job_title", "address_line", "city", "billing_address", "shipping_address"],
    address: ["address_line", "billing_address", "shipping_address"],
    id_number: ["billing_tax_id"],
    date: ["birth_date"],
  },
  // signer-targets:company
  company: {
    text: ["billing_name", "address_line", "city", "billing_address", "shipping_address"],
    address: ["address_line", "billing_address", "shipping_address"],
  },
  deal: {},
};

/**
 * SGN-05 (537) ב: on a DEAL template, a target that starts with this names the deal's contact ("contact:billing_tax_id",
 * "contact:cf:<key>"), judged by the contact's targets. = the prefix of app.signer_fields_problem (021404).
 */
export const SIGNER_CONTACT_PREFIX = "contact:";

/** The record a target fills and the target on it: the deal's contact for a prefixed target of a deal template. */
export function signerTargetRecord(type: DocumentRecordType, target: string): { type: DocumentRecordType; target: string } {
  if (type === "deal" && target.startsWith(SIGNER_CONTACT_PREFIX)) return { type: "contact", target: target.slice(SIGNER_CONTACT_PREFIX.length) };
  return { type, target };
}

/** The built-in columns in Hebrew, for the template editor. */
export const SIGNER_BUILTIN_LABELS: Record<string, string> = {
  company_name: "שם החברה",
  job_title: "תפקיד",
  address_line: "כתובת",
  city: "עיר",
  billing_address: "כתובת לחיוב",
  shipping_address: "כתובת למשלוח",
  billing_tax_id: "תעודת זהות לחיוב",
  birth_date: "תאריך לידה",
  billing_name: "שם לחיוב",
};

/** = app.signer_field_cf_types(kind): the custom field types a kind may fill */
export const SIGNER_CF_TYPES: Record<SignerFieldKind, readonly string[]> = {
  text: ["text", "long_text"],
  address: ["address", "text", "long_text"],
  id_number: ["il_id", "text"],
  date: ["date"],
  checkbox: ["checkbox"],
  choice: ["select"],
};

export type SignerField = {
  key: string;
  kind: SignerFieldKind;
  label: string;
  required: boolean;
  options?: string[];
  /** where the value goes on the record (a built-in column or cf:<key>); absent = kept on the signed document only */
  target?: string | null;
};

/** A custom field a signer field may fill (read by the template page). */
export type SignerCustomField = { key: string; label: string; type: string; options: string[]; unique: boolean; sensitive: boolean };

// the class of app.document_invisible_class(): zero-width, direction marks and overrides, isolates, line/paragraph separators
const INVISIBLE = new RegExp(`[${[[0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("")}${String.fromCharCode(0x2028, 0x2029)}]`, "u");
const CONTROL = /\p{Cc}/u;

const labelOk = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= SIGNER_LABEL_MAX && value === value.trim() && !CONTROL.test(value) && !INVISIBLE.test(value);

const fieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/),
    kind: z.enum(SIGNER_FIELD_KINDS),
    label: z.string().refine(labelOk),
    required: z.boolean(),
    options: z.array(z.string().refine(labelOk)).optional(),
    target: z.string().nullable().optional(),
  })
  .strict();

/** The stored fields, or [] for anything malformed (the database holds only good ones). */
export function signerFieldsFrom(raw: unknown): SignerField[] {
  const parsed = z.array(fieldSchema).max(SIGNER_FIELDS_MAX).safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export type SignerFieldsProblem = "shape" | "target";

/**
 * = app.signer_fields_problem() for the shape and the targets; a custom field target is judged against the business's
 * fields given here (the database judges it again against its own); custom = null leaves custom field targets to the database.
 * contactCustom: the contact's custom fields, for a deal template's `contact:cf:` targets ((537) ב; null = the database).
 */
export function signerFieldsProblem(
  fields: readonly unknown[],
  type: DocumentRecordType,
  custom: readonly SignerCustomField[] | null = [],
  contactCustom: readonly SignerCustomField[] | null = custom === null ? null : [],
): SignerFieldsProblem | null {
  if (fields.length > SIGNER_FIELDS_MAX) return "shape";
  const keys = new Set<string>();
  const targets = new Set<string>();
  for (const raw of fields) {
    const parsed = fieldSchema.safeParse(raw);
    if (!parsed.success) return "shape";
    const field = parsed.data;
    if (keys.has(field.key)) return "shape";
    keys.add(field.key);
    if (field.kind === "choice") {
      const options = field.options ?? [];
      if (options.length < SIGNER_OPTIONS_MIN || options.length > SIGNER_OPTIONS_MAX || new Set(options).size !== options.length) return "shape";
    } else if (field.options !== undefined) {
      return "shape";
    }
    const target = field.target ?? null;
    if (target === null) continue;
    if (targets.has(target)) return "target";
    targets.add(target);
    const on = signerTargetRecord(type, target);
    if ((SIGNER_BUILTIN_TARGETS[on.type][field.kind] ?? []).includes(on.target)) continue;
    if (!/^cf:[a-z][a-z0-9_]{0,39}$/.test(on.target)) return "target";
    const defs = on.type === type ? custom : contactCustom;
    if (defs === null) continue;
    const def = defs.find((c) => c.key === on.target.slice(3));
    if (!def || def.unique || def.sensitive || !SIGNER_CF_TYPES[field.kind].includes(def.type)) return "target";
    if (field.kind === "choice" && !(field.options ?? []).every((option) => def.options.includes(option))) return "target";
  }
  return null;
}

/** Review 6: a health declaration collects no signer fields until PRV-05 (sensitive data). */
export const SIGNER_FIELDS_HEALTH = "בהצהרת בריאות אי אפשר עדיין לבקש מהחותם למלא שדות, כי התשובות עלולות להכיל מידע רפואי רגיש.";

export const SIGNER_FIELDS_MESSAGES: Record<SignerFieldsProblem, string> = {
  shape: "יש לבדוק את השדות שהחותם ממלא: לכל שדה שם עד 80 תווים, ולבחירה מרשימה 2 עד 20 אפשרויות שונות.",
  target: "אחד השדות שהחותם ממלא לא יכול לעדכן את השדה שנבחר ברשומה. בחרו שדה אחר, או ״רק במסמך״.",
};

/** The custom fields a kind may fill, for the editor's list (active fields of the record type are given). */
export function targetCustomFields(kind: SignerFieldKind, custom: readonly SignerCustomField[]): SignerCustomField[] {
  return custom.filter((c) => !c.unique && !c.sensitive && SIGNER_CF_TYPES[kind].includes(c.type));
}

export type SignerValues = Record<string, string | boolean>;

const isoDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= "1900-01-01" && value <= "2100-12-31";
};

/** = app.signer_field_values(): the key of the first field whose value the database would refuse, or null. */
export function signerValuesProblem(fields: readonly SignerField[], values: Readonly<Record<string, unknown>>): string | null {
  for (const key of Object.keys(values)) if (!fields.some((field) => field.key === key)) return key;
  for (const field of fields) {
    const value = values[field.key];
    if (field.kind === "checkbox") {
      if (value !== undefined && value !== null && typeof value !== "boolean") return field.key;
      if (field.required && value !== true) return field.key;
      continue;
    }
    if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
      if (field.required) return field.key;
      continue;
    }
    if (typeof value !== "string") return field.key;
    const text = value.trim();
    if (CONTROL.test(text) || INVISIBLE.test(text)) return field.key;
    if (field.kind === "text" || field.kind === "address") {
      if ([...text].length > SIGNER_VALUE_MAX || new TextEncoder().encode(text).length > SIGNER_VALUE_BYTES) return field.key;
    } else if (field.kind === "id_number") {
      if (israeliIdNumber(text) === null) return field.key;
    } else if (field.kind === "date") {
      if (!isoDate(text)) return field.key;
    } else if (field.kind === "choice") {
      if (!(field.options ?? []).includes(text)) return field.key;
    }
  }
  return null;
}

/** The values as they are sent: trimmed, empty optional fields left out, checkboxes as true/false. */
export function signerValuesToSend(fields: readonly SignerField[], values: Readonly<Record<string, unknown>>): SignerValues {
  const out: SignerValues = {};
  for (const field of fields) {
    const value = values[field.key];
    if (field.kind === "checkbox") {
      out[field.key] = value === true;
    } else if (typeof value === "string" && value.trim() !== "") {
      out[field.key] = value.trim();
    }
  }
  return out;
}

/** The request header the server hands the database the values in (app.signer_field_input). */
export const SIGNER_FIELDS_HEADER = "x-crm-signer-fields";
export const SIGNER_HEADER_MAX = 8000;

/** A value as the PDF prints it (= app.signer_field_text). */
export function signerValueText(kind: SignerFieldKind, value: string | boolean | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (kind === "checkbox") return value === true ? "כן" : "לא";
  const text = String(value);
  if (kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text.slice(8, 10)}.${text.slice(5, 7)}.${text.slice(0, 4)}`;
  return text;
}

/** The PDF's line when an erasure removed what the signer filled in. */
export const SIGNER_FIELDS_ERASED_LINE = "הפרטים שהחותם מילא הוסרו מהמסמך (מחיקת פרטיות).";

/** A new field's key in the editor: f1, f2, ... (the first one not taken). */
export function nextSignerKey(fields: readonly { key: string }[]): string {
  for (let i = 1; i <= SIGNER_FIELDS_MAX + 1; i += 1) {
    const key = `f${i}`;
    if (!fields.some((field) => field.key === key)) return key;
  }
  return `f${Date.now() % 100000}`;
}

/** The target's name in the editor (a deal's contact target is named with the business's word for a contact). */
export function signerTargetLabel(
  target: string | null | undefined,
  custom: readonly SignerCustomField[],
  contact?: { word: string; custom: readonly SignerCustomField[] },
): string {
  if (!target) return "רק במסמך";
  if (contact && target.startsWith(SIGNER_CONTACT_PREFIX)) return `${contact.word}: ${signerTargetLabel(target.slice(SIGNER_CONTACT_PREFIX.length), contact.custom)}`;
  if (target.startsWith("cf:")) return custom.find((c) => c.key === target.slice(3))?.label ?? "שדה שכבר לא קיים";
  return SIGNER_BUILTIN_LABELS[target] ?? target;
}

/** SGN-05 (538) ב: how the card names a field's outcome after the signature (none = nothing to say). */
export const SIGNER_OUTCOME_LABELS: Record<string, string | null> = {
  written: "נשמר ברשומה",
  same: "זהה למה שברשומה",
  kept: "שונה ממה שברשומה (הרשומה לא שונתה)",
  skipped: "לא נשמר ברשומה",
  none: null,
};

/** One value the signer filled in, as public.signature_signer_values answers it. */
export type SignerFilledValue = { key: string; label: string; value: string | null; outcome: string };

/** The answer of public.signature_signer_values: per document, its values (anything malformed is left out). */
export function signerFilledValuesFrom(raw: unknown): Map<string, SignerFilledValue[]> {
  const out = new Map<string, SignerFilledValue[]>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [doc, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const values = list.flatMap((item): SignerFilledValue[] => {
      if (!item || typeof item !== "object") return [];
      const { key, label, value, outcome } = item as Record<string, unknown>;
      if (typeof key !== "string" || typeof label !== "string" || typeof outcome !== "string") return [];
      return [{ key, label, value: typeof value === "string" ? value : null, outcome }];
    });
    out.set(doc, values);
  }
  return out;
}
