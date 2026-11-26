import { z } from "zod";

import { sanitizeNote } from "@/features/activities/markdown";
import { mentionIds } from "@/features/mentions/token";
import { templateVariantProblem, VARIANT_PROBLEM_MESSAGES } from "@/features/whatsapp/variants";
import { defaultValidityField } from "@/features/signatures/validity";
import { requiredText } from "@/lib/validation";

import { DOCUMENT_RECORD_TYPES, unknownDocumentFields, type DocumentRecordType } from "./fields";
import { LOCKED_PROBLEM_MESSAGES, lockedSegments } from "./locked";
import { SIGNER_FIELDS_HEALTH, SIGNER_FIELDS_MESSAGES, signerFieldsFrom, signerFieldsProblem } from "./signer-fields";
import { DOCUMENT_KINDS, DOCUMENT_TEMPLATE_BODY_MAX, DOCUMENT_TEMPLATE_NAME_MAX } from "./templates";

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * The body as stored: REC-04's cleaned Markdown (control characters and bidi overrides removed, a link to a forbidden
 * address reduced to its words, line ends unified), trimmed.
 */
export function cleanDocumentBody(value: string): string {
  return sanitizeNote(value).trim();
}

/** The same checks the database makes (trigger document_templates_check), plus no mention of a colleague. */
export function documentBodyProblem(body: string, type: DocumentRecordType): string | null {
  const problem = templateVariantProblem(body);
  if (problem) return VARIANT_PROBLEM_MESSAGES[problem];
  const unknown = unknownDocumentFields(body, type);
  if (unknown.length > 0) return `השדה ${unknown.join(", ")} לא קיים לסוג הרשומה הזה. אפשר להשתמש רק בשדות שברשימה, כתובים בדיוק כך.`;
  if (mentionIds(body).length > 0) return "אי אפשר לתייג אנשי צוות במסמך.";
  // (224) ב: "::: נעול" ... ":::" (app.document_locked_segments)
  const locked = lockedSegments(body);
  if (locked.problem) return LOCKED_PROBLEM_MESSAGES[locked.problem];
  return null;
}

export const documentTemplateSchema = z
  .object({
    name: requiredText(DOCUMENT_TEMPLATE_NAME_MAX, "יש להזין שם לתבנית.", `השם ארוך מדי (עד ${DOCUMENT_TEMPLATE_NAME_MAX} תווים).`).refine(
      (value) => !CONTROL_CHARACTER.test(value),
      { error: "אפשר לכתוב כאן שורה אחת בלבד, בלי תווים מיוחדים." },
    ),
    kind: z.enum(DOCUMENT_KINDS, { error: "יש לבחור סוג מסמך." }),
    record_type: z.enum(DOCUMENT_RECORD_TYPES, { error: "יש לבחור מאיזו רשומה המסמך מתמלא." }),
    body: z.preprocess(
      (value) => (typeof value === "string" ? cleanDocumentBody(value) : value),
      requiredText(
        DOCUMENT_TEMPLATE_BODY_MAX,
        "יש להזין את נוסח המסמך.",
        `הנוסח ארוך מדי (עד ${DOCUMENT_TEMPLATE_BODY_MAX.toLocaleString("he-IL")} תווים).`,
      ),
    ),
    is_active: z.preprocess((value) => value === "on" || value === "true", z.boolean()),
    // SGN-04: months a signed document is valid (fills its last day when signed); "" = none
    default_validity_months: defaultValidityField,
    // SGN-05: the fields the signer fills in, as the editor's JSON ("" = none); the database judges the targets again
    signer_fields: z.preprocess((value) => {
      if (value === undefined || value === null || value === "") return [];
      if (typeof value !== "string") return value;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return null;
      }
    }, z.array(z.unknown(), { error: SIGNER_FIELDS_MESSAGES.shape })),
  })
  .superRefine((value, ctx) => {
    const message = documentBodyProblem(value.body, value.record_type);
    if (message) ctx.addIssue({ code: "custom", path: ["body"], message });
    if (value.kind === "health_declaration" && value.signer_fields.length > 0) {
      ctx.addIssue({ code: "custom", path: ["signer_fields"], message: SIGNER_FIELDS_HEALTH });
      return;
    }
    const fields = signerFieldsProblem(value.signer_fields, value.record_type, null);
    if (fields) ctx.addIssue({ code: "custom", path: ["signer_fields"], message: SIGNER_FIELDS_MESSAGES[fields] });
  })
  // the checked fields, in the stored shape
  .transform((value) => ({ ...value, signer_fields: signerFieldsFrom(value.signer_fields) }));

export type DocumentTemplateInput = z.output<typeof documentTemplateSchema>;
