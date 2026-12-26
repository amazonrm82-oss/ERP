import { z } from "zod";

import { LINE_PRICE_MAX_AGOROT } from "@/features/price-lists/schema";
import { checkbox, moneyField, optionalDate } from "@/lib/validation";

// PL-04: a special price for a customer on one product. Mirrors the checks of public.customer_prices
// (migration customer_prices).

export const CUSTOMER_PRICE_NOTE_MAX = 200;
// app.customer_prices_check
export const CUSTOMER_PRICES_PER_CUSTOMER = 2000;

export const CUSTOMER_PRICES_NOT_IN_PLAN = "מחיר מיוחד ללקוח אינו כלול בחבילה הנוכחית. מחירים שכבר נקבעו נשארים לקריאה.";

export const customerSubjectSchema = z.object({ kind: z.enum(["contact", "company"]), id: z.guid() });
export type CustomerSubject = z.infer<typeof customerSubjectSchema>;

const text = z.preprocess((value) => (typeof value === "string" ? value.trim() : ""), z.string());

const price = text.transform((value, ctx) => {
  if (value === "") {
    ctx.addIssue({ code: "custom", message: "יש להזין מחיר." });
    return z.NEVER;
  }
  const parsed = moneyField.safeParse(value);
  if (!parsed.success || parsed.data > LINE_PRICE_MAX_AGOROT) {
    ctx.addIssue({ code: "custom", message: parsed.success ? "המחיר גבוה מדי." : "יש להזין סכום בשקלים, למשל 12,500." });
    return z.NEVER;
  }
  return parsed.data;
});

// one line, no control characters (customer_prices.note)
const note = text.transform((value, ctx) => {
  if (value === "") return null;
  if (value.length > CUSTOMER_PRICE_NOTE_MAX || /[\u0000-\u001f\u007f]/.test(value)) {
    ctx.addIssue({ code: "custom", message: `הערה בשורה אחת, עד ${CUSTOMER_PRICE_NOTE_MAX} תווים.` });
    return z.NEVER;
  }
  return value;
});

export const customerPriceSchema = z
  .object({
    product_id: z.preprocess((value) => (typeof value === "string" ? value : ""), z.guid({ error: "יש לבחור מוצר." })),
    price_agorot: price,
    price_includes_vat: checkbox,
    valid_from: optionalDate,
    valid_to: optionalDate,
    note,
  })
  .refine((value) => value.valid_from === null || value.valid_to === null || value.valid_to >= value.valid_from, {
    path: ["valid_to"],
    error: "תאריך הסיום מוקדם מתאריך ההתחלה.",
  });

export const CUSTOMER_PRICE_FIELD_NAMES = ["product_id", "price_agorot", "price_includes_vat", "valid_from", "valid_to", "note"] as const;

export type CustomerPriceInput = z.infer<typeof customerPriceSchema>;
