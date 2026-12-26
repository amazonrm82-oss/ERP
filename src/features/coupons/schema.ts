import { z } from "zod";

import { checkbox, moneyField, optionalDate } from "@/lib/validation";

// DSC-03: a business's coupon (discount code). Mirrors the checks of public.coupons (migration coupons).

export const COUPON_CODE_RE = /^[A-Z0-9_-]{2,40}$/;
export const COUPON_NAME_MAX = 80;
export const COUPON_NOTE_MAX = 200;
export const COUPONS_PER_ORG = 500;
export const COUPON_MAX_USES = 1_000_000;

export const COUPONS_NOT_IN_PLAN = "קופונים אינם כלולים בחבילה הנוכחית. קופונים שכבר נוצרו נשארים לקריאה.";

const text = z.preprocess((value) => (typeof value === "string" ? value.trim() : ""), z.string());

/** "sale-10" -> "SALE-10"; letters A-Z, digits, - and _, 2..40. */
export function normalizeCouponCode(value: string): string {
  return value.trim().toUpperCase();
}

export const couponSchema = z
  .object({
    code: text.transform((value, ctx) => {
      const code = normalizeCouponCode(value);
      if (!COUPON_CODE_RE.test(code)) {
        ctx.addIssue({ code: "custom", message: "קוד של 2 עד 40 תווים: אותיות באנגלית, ספרות, מקף או קו תחתון." });
        return z.NEVER;
      }
      return code;
    }),
    name: text.pipe(z.string().min(1, { error: "יש להזין שם." }).max(COUPON_NAME_MAX, { error: `עד ${COUPON_NAME_MAX} תווים.` })),
    kind: z.preprocess((value) => (typeof value === "string" ? value : ""), z.enum(["percent", "amount"], { error: "יש לבחור סוג הנחה." })),
    value: text,
    valid_from: optionalDate,
    valid_to: optionalDate,
    max_uses: text.transform((value, ctx) => {
      if (value === "") return null;
      const n = Number(value.replace(/,/g, ""));
      if (!Number.isInteger(n) || n < 1 || n > COUPON_MAX_USES) {
        ctx.addIssue({ code: "custom", message: "מספר שלם, 1 ומעלה, או ריק בלי הגבלה." });
        return z.NEVER;
      }
      return n;
    }),
    is_active: checkbox,
    note: text.transform((value) => (value === "" ? null : value)).pipe(z.string().max(COUPON_NOTE_MAX).nullable()),
  })
  .transform((value, ctx) => {
    let discount_bp: number | null = null;
    let discount_agorot: number | null = null;
    if (value.kind === "percent") {
      const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.value.replace(/%/g, "").trim());
      const bp = match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : NaN;
      if (!match || bp < 1 || bp > 10000) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "אחוז בין 0.01 ל-100." });
        return z.NEVER;
      }
      discount_bp = bp;
    } else {
      const parsed = moneyField.safeParse(value.value);
      if (!parsed.success || parsed.data < 1 || parsed.data > 1_000_000_000_000) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "יש להזין סכום בשקלים, למשל 50." });
        return z.NEVER;
      }
      discount_agorot = parsed.data;
    }
    if (value.valid_from !== null && value.valid_to !== null && value.valid_to < value.valid_from) {
      ctx.addIssue({ code: "custom", path: ["valid_to"], message: "תאריך הסיום מוקדם מתאריך ההתחלה." });
      return z.NEVER;
    }
    return {
      code: value.code,
      name: value.name,
      discount_bp,
      discount_agorot,
      valid_from: value.valid_from,
      valid_to: value.valid_to,
      max_uses: value.max_uses,
      is_active: value.is_active,
      note: value.note,
    };
  });

export const COUPON_FIELD_NAMES = ["code", "name", "kind", "value", "valid_from", "valid_to", "max_uses", "is_active", "note"] as const;
export const documentKindSchema = z.enum(["quote", "order"]);
export type CouponDocumentKind = z.infer<typeof documentKindSchema>;
