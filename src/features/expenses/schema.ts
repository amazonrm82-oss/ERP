import { z } from "zod";

import { moneyField, optionalDate, optionalId, optionalText } from "@/lib/validation";

// EXP-01: an expense as its form sends it. The database keeps the same rules (amount 1..1e11 agorot, VAT 0..amount,
// description up to 500, the supplier's document number up to 60, a free supplier name up to 120, at most one supplier
// record).

export const VAT_MODES = ["included", "none", "manual"] as const;
export type VatMode = (typeof VAT_MODES)[number];

export const EXPENSE_FIELDS = [
  "spent_on",
  "amount",
  "vat_mode",
  "vat",
  "category_id",
  "supplier_kind",
  "supplier_company_id",
  "supplier_contact_id",
  "supplier_name",
  "deal_id",
  "project_id",
  "description",
  "reference",
] as const;

const MAX_AGOROT = 100_000_000_000;

export const expenseSchema = z
  .object({
    spent_on: optionalDate.refine((value) => value !== null, { error: "יש לבחור תאריך." }),
    amount: moneyField.refine((value) => value >= 1 && value <= MAX_AGOROT, { error: "יש להזין סכום גדול מאפס." }),
    vat_mode: z.preprocess((value) => (value === null || value === "" ? "included" : value), z.enum(VAT_MODES, { error: "בחרו איך לרשום את המע\"מ." })),
    vat: moneyField,
    category_id: optionalId,
    supplier_kind: z.preprocess((value) => (value === null || value === "" ? "name" : value), z.enum(["company", "contact", "name"])),
    supplier_company_id: optionalId,
    supplier_contact_id: optionalId,
    supplier_name: optionalText(120, "שם הספק ארוך מדי (עד 120 תווים)."),
    deal_id: optionalId,
    project_id: optionalId,
    description: optionalText(500, "התיאור ארוך מדי (עד 500 תווים)."),
    reference: optionalText(60, "מספר המסמך ארוך מדי (עד 60 תווים)."),
  })
  .refine((value) => value.vat_mode !== "manual" || value.vat <= value.amount, { path: ["vat"], error: "המע\"מ לא יכול להיות גדול מהסכום." });

export type ExpenseInput = z.infer<typeof expenseSchema>;

/** The supplier columns: exactly the kind the form picked, the others empty. */
export function supplierColumns(input: ExpenseInput): { supplier_company_id: string | null; supplier_contact_id: string | null; supplier_name: string | null } {
  if (input.supplier_kind === "company") return { supplier_company_id: input.supplier_company_id, supplier_contact_id: null, supplier_name: null };
  if (input.supplier_kind === "contact") return { supplier_company_id: null, supplier_contact_id: input.supplier_contact_id, supplier_name: null };
  return { supplier_company_id: null, supplier_contact_id: null, supplier_name: input.supplier_name };
}

export const expenseCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "יש לתת שם לקטגוריה." })
    .max(60, { error: "השם ארוך מדי (עד 60 תווים)." }),
});
