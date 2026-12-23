// CHN-03 (owner (829) ב): the fixed text of the accountant invitation email. Pure. A service text the business cannot edit;
// the wording is a DRAFT until the owner approves it (ACCOUNTANT_INVITE_EMAIL_WORDING names the version). No token: the
// invitation is answered from the accountant's area by the signed-in, confirmed address it names.

import { invitationExpiryLabel, NEUTRAL_BUSINESS_NAME } from "@/features/invitations/email";

export const ACCOUNTANT_INVITE_EMAIL_WORDING = "accountant-invite-draft-1";

export type AccountantInviteEmailInput = {
  businessName: string;
  /** when the invitation ends (ISO) */
  expiresAt: string;
  /** the absolute link to the accountant's area */
  link: string;
};

export type AccountantInviteEmail = { subject: string; text: string; links: string[] };

function cleanName(name: string): string {
  const flat = name.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  return (flat || NEUTRAL_BUSINESS_NAME).slice(0, 80);
}

export function buildAccountantInviteEmail(input: AccountantInviteEmailInput): AccountantInviteEmail | null {
  const until = invitationExpiryLabel(input.expiresAt);
  if (!until || !/^https?:\/\/[^\s]+$/.test(input.link)) return null;
  const business = cleanName(input.businessName);
  const neutral = business === NEUTRAL_BUSINESS_NAME;
  const subject = (neutral ? "הזמנה לגישת רואה חשבון במקסוז" : `הזמנה לגישת רואה חשבון ל${business} במקסוז`).slice(0, 255);
  const text = [
    "שלום,",
    neutral
      ? "הוזמנת לגישת רואה חשבון לעסק במערכת מקסוז: צפייה במסמכים, בתשלומים ובכרטסת הלקוחות, וייצוא שלהם."
      : `הוזמנת לגישת רואה חשבון לעסק ${business} במערכת מקסוז: צפייה במסמכים, בתשלומים ובכרטסת הלקוחות, וייצוא שלהם.`,
    "",
    `לאישור ההזמנה: ${input.link}`,
    "יש להיכנס או להירשם עם כתובת המייל הזו, לאשר אותה ולהפעיל אימות דו-שלבי.",
    `ההזמנה בתוקף עד ${until}.`,
    "",
    "אם לא ציפית להזמנה הזו, אפשר להתעלם מהמייל.",
    "—",
    neutral ? "המייל נשלח ממקסוז לבקשת העסק. אין להשיב למייל הזה." : `המייל נשלח ממקסוז לבקשת ${business}. אין להשיב למייל הזה.`,
  ].join("\n");
  return { subject, text, links: [input.link] };
}
