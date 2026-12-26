// RET-04: a customer's referral link is an existing public web form with two campaign parameters the form already keeps
// (utm_source=referral and CAP-02's extra key utm_id); the database matches the code (app.referral_link_of).

export const REFERRAL_SOURCE = "referral";
export const REFERRAL_CODE = /^[0-9a-f]{16}$/;

/** The address a customer shares: `<origin>/f/<form token>?utm_source=referral&utm_id=<code>`; null for a bad code. */
export function referralUrl(origin: string, formToken: string, code: string): string | null {
  if (!REFERRAL_CODE.test(code) || !/^[A-Za-z0-9_-]+$/.test(formToken)) return null;
  return `${origin.replace(/\/+$/, "")}/f/${formToken}?utm_source=${REFERRAL_SOURCE}&utm_id=${code}`;
}

export type ReferralSummary = { allowed: boolean; linkId: string | null; code: string | null; formId: string | null; leads: number; contacts: number };

/** public.referral_link_summary's answer, read defensively. */
export function parseReferralSummary(value: unknown): ReferralSummary {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const n = (x: unknown) => (typeof x === "number" ? x : 0);
  return {
    allowed: v.allowed === true,
    linkId: typeof v.link_id === "string" ? v.link_id : null,
    code: typeof v.code === "string" ? v.code : null,
    formId: typeof v.form_id === "string" ? v.form_id : null,
    leads: n(v.leads),
    contacts: n(v.contacts),
  };
}
