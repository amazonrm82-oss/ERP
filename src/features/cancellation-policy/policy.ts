import { z } from "zod";

/** PKG-04: what a late cancel or a no-show does (mirrors the check constraints of public.cancellation_policies). */
export const POLICY_ACTIONS = ["none", "use_entry", "fee"] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];

export const POLICY_ACTION_LABELS: Record<PolicyAction, string> = {
  none: "כלום",
  use_entry: "יורדת כניסה מהכרטיסייה",
  fee: "דמי ביטול",
};

export const LATE_HOURS_MIN = 1;
export const LATE_HOURS_MAX = 168;
export const FEE_MIN_AGOROT = 100;
export const FEE_MAX_AGOROT = 10_000_000;

export type CancellationPolicy = {
  enabled: boolean;
  lateHours: number;
  lateCancelAction: PolicyAction;
  noShowAction: PolicyAction;
  feeAgorot: number | null;
};

export const DEFAULT_POLICY: CancellationPolicy = { enabled: false, lateHours: 24, lateCancelAction: "none", noShowAction: "none", feeAgorot: null };

const action = z.enum(POLICY_ACTIONS);

/** Shekels typed by a person (commas allowed, at most two decimals) to agorot; empty = null; anything else = undefined. */
export function shekelsToAgorot(value: string): number | null | undefined {
  const text = value.trim().replace(/,/g, "");
  if (text === "") return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) return undefined;
  const [whole, part = ""] = text.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}

export const POLICY_FIELD_NAMES = ["enabled", "late_hours", "late_cancel_action", "no_show_action", "fee"] as const;

export const cancellationPolicySchema = z
  .object({
    enabled: z.string().optional().transform((v) => v === "on"),
    late_hours: z.coerce
      .number({ message: "מספר שעות בין 1 ל-168" })
      .int("מספר שעות שלם")
      .min(LATE_HOURS_MIN, "מספר שעות בין 1 ל-168")
      .max(LATE_HOURS_MAX, "מספר שעות בין 1 ל-168"),
    late_cancel_action: action,
    no_show_action: action,
    fee: z.string().optional().default(""),
  })
  .transform((v, ctx) => {
    const fee = shekelsToAgorot(v.fee);
    if (fee === undefined || (fee !== null && (fee < FEE_MIN_AGOROT || fee > FEE_MAX_AGOROT))) {
      ctx.addIssue({ code: "custom", path: ["fee"], message: "סכום בין 1 ל-100,000 ש״ח, עד שתי ספרות אחרי הנקודה" });
      return z.NEVER;
    }
    if (fee === null && (v.late_cancel_action === "fee" || v.no_show_action === "fee")) {
      ctx.addIssue({ code: "custom", path: ["fee"], message: "כשהפעולה היא דמי ביטול, צריך לכתוב את הסכום" });
      return z.NEVER;
    }
    return { enabled: v.enabled, late_hours: v.late_hours, late_cancel_action: v.late_cancel_action, no_show_action: v.no_show_action, fee_agorot: fee };
  });

/** The policy in words, for the settings page and the customer's booking pages (Hebrew). */
export function policyText(policy: Pick<CancellationPolicy, "lateHours" | "lateCancelAction" | "noShowAction" | "feeAgorot">, money: (agorot: number) => string): string[] {
  const fee = policy.feeAgorot != null ? money(policy.feeAgorot) : "";
  const what = (a: PolicyAction) => (a === "use_entry" ? "יורדת כניסה מהכרטיסייה" : a === "fee" ? `יש דמי ביטול של ${fee}` : null);
  const lines: string[] = [];
  const late = what(policy.lateCancelAction);
  const noShow = what(policy.noShowAction);
  if (late) lines.push(`ביטול פחות מ-${policy.lateHours} שעות לפני הפגישה: ${late}.`);
  if (noShow) lines.push(`אי-הגעה: ${noShow}.`);
  return lines;
}

/** What one policy event did (meeting_policy_events), for the meeting's card. */
export type PolicyEvent = {
  id: string;
  kind: "late_cancel" | "no_show" | "early_cancel" | "staff_cancel";
  action: "use_entry" | "fee" | "refund_deposit";
  feeAgorot: number | null;
  depositKept: boolean;
  /** A paid deposit given back on a late cancel or no-show that took no fee (agorot). */
  depositRefundAgorot?: number | null;
  note: "no_card" | "no_person" | null;
  waivedAt: string | null;
  waiveReason: string | null;
  endedAt: string | null;
};

export function policyEventText(event: PolicyEvent, money: (agorot: number) => string): string {
  const when =
    event.kind === "no_show" ? "אי-הגעה" : event.kind === "late_cancel" ? "ביטול מאוחר" : event.kind === "staff_cancel" ? "ביטול על ידי העסק" : "ביטול בזמן";
  if (event.action === "refund_deposit") return `${when}: להחזיר ללקוח את המקדמה (${money(event.feeAgorot ?? 0)}).`;
  if (event.action === "use_entry") {
    const refund = event.depositRefundAgorot ? ` המקדמה ששולמה (${money(event.depositRefundAgorot)}) מוחזרת ללקוח.` : "";
    if (event.note === "no_card") return `${when}: לפי מדיניות הביטול הייתה צריכה לרדת כניסה, אבל אין לאיש הקשר כרטיסייה מתאימה עם כניסות.${refund}`;
    if (event.note === "no_person") return `${when}: לפי מדיניות הביטול הייתה צריכה לרדת כניסה, אבל הפגישה לא קשורה לאיש קשר.${refund}`;
    return `${when}: ירדה כניסה מהכרטיסייה לפי מדיניות הביטול.${refund}`;
  }
  if (event.depositKept) return `${when}: המקדמה ששולמה (${money(event.feeAgorot ?? 0)}) נשארת כדמי ביטול.`;
  return `${when}: דמי ביטול של ${money(event.feeAgorot ?? 0)}. נוצרה משימה לגבייה.`;
}
