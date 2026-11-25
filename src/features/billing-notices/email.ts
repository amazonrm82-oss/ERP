// BIL-09 (owner (511) א): the fixed text of the email to a business's owners when a charge of Mexuz's own billing fails.
// Pure. A service text only (no offer, no unsubscribe); the business cannot edit it. DRAFT wording until the lawyer and
// the language editor go over it (BILLING_NOTICE_WORDING names the version). Never a card detail or an error code: the
// composer (public.billing_notice_compose) answers none.

import { greetingName, NEUTRAL_BUSINESS_NAME, signupBusinessName, trialEndLabel } from "@/features/signup-emails/email";
import { SUPPORT_PHONE } from "@/lib/support-phone";

export const BILLING_NOTICE_WORDING = "billing-notice-draft-1";

/** = the payload's kind in app.job_payload_ok('billing.notice', …) and app.billing_notice_kind(). */
export const BILLING_NOTICE_KINDS = ["charge_failed", "renewal_failed", "renewal_final"] as const;
export type BillingNoticeKind = (typeof BILLING_NOTICE_KINDS)[number];

export type BillingNoticeInput = {
  kind: BillingNoticeKind;
  firstName: string | null;
  businessName: string;
  /** the charge's total with VAT, in agorot */
  amountAgorot: number;
  /** the business day the try ended (YYYY-MM-DD) */
  day: string;
  /** the plan screen (absolute) */
  planLink: string;
};

export type BillingNoticeEmail = { subject: string; text: string; links: string[] };

/** "₪ 1,234.56" of agorot, plain text without direction marks (= app.billing_amount_text) */
export function billingAmountText(agorot: number): string {
  const whole = Math.floor(agorot / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `₪ ${whole}.${String(agorot % 100).padStart(2, "0")}`;
}

function footer(business: string): string {
  return `המייל נשלח לבעלי החשבון של ${business} במקסוז. זו הודעת שירות על החשבון, לא פרסומת. לשאלות אפשר לפנות אלינו: ${SUPPORT_PHONE} (גם ב-WhatsApp).`;
}

/** The email, or null for an input it cannot write (a day that is not real, an amount that is not a whole positive number). */
export function buildBillingNoticeEmail(input: BillingNoticeInput): BillingNoticeEmail | null {
  const day = trialEndLabel(input.day);
  if (!day || !Number.isInteger(input.amountAgorot) || input.amountAgorot <= 0) return null;
  if (!(BILLING_NOTICE_KINDS as readonly string[]).includes(input.kind)) return null;
  const business = signupBusinessName(input.businessName);
  const of = business === NEUTRAL_BUSINESS_NAME ? "העסק" : business;
  const name = greetingName(input.firstName);
  const hello = name ? `שלום ${name},` : "שלום,";
  const amount = billingAmountText(input.amountAgorot);
  const subject = (
    input.kind === "renewal_final"
      ? `החיוב לא עבר, ו${of} עבר למצב קריאה בלבד`
      : input.kind === "renewal_failed"
        ? `החיוב של המנוי של ${of} במקסוז לא עבר`
        : `חיוב בחשבון של ${of} במקסוז לא עבר`
  ).slice(0, 255);
  const body =
    input.kind === "charge_failed"
      ? [`החיוב של ${amount} בחשבון של ${of} במקסוז לא עבר (${day}). לא חויבתם.`, "אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה:"]
      : input.kind === "renewal_failed"
        ? [
            `החיוב החודשי של ${amount} על המנוי של ${of} במקסוז לא עבר (${day}).`,
            "ננסה לחייב שוב ביום העבודה הבא. כדי שהעסק לא יעבור למצב קריאה בלבד, עדכנו את אמצעי התשלום במסך החבילה:",
          ]
        : [
            `החיוב החודשי של ${amount} על המנוי של ${of} במקסוז לא עבר גם בניסיון השלישי (${day}), ולכן העסק עבר למצב קריאה בלבד.`,
            "אם המנוי לא ישולם בתוך 30 יום, הגישה לעסק תיסגר. כדי שהעסק ייפתח מיד, עדכנו את אמצעי התשלום ושלמו במסך החבילה:",
          ];
  const text = [hello, ...body, input.planLink, "", "—", footer(of)].join("\n");
  return { subject, text, links: [input.planLink] };
}
