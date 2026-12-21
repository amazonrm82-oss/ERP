// Owner (783) א: the fixed text of the email that forwards a customer's reply to the person's own mailbox. Pure. A staff
// message (no customer quota, consent or envelope); the header wording is a DRAFT until the owner approves it
// (FORWARD_EMAIL_WORDING names the version). The customer's text is sent as stored (plain, HTML already stripped), never
// as HTML; no attachments (kept files stay on the record). Owners (807) ב, (808) ג (forward-draft-2, DRAFT): the email says
// whether the reply was kept on the record (a business that cannot write keeps nothing), the person may answer the customer
// straight from it (the worker sets the customer's address as Reply-To), and a fixed last line says such an answer is not
// recorded in Mexuz unless the person's own BCC address is copied.

export const FORWARD_EMAIL_WORDING = "forward-draft-2";

export type ForwardEmailInput = {
  businessName: string;
  recordKind: "lead" | "contact";
  recordName: string;
  subject: string | null;
  text: string;
  senderVerified: boolean;
  /** the absolute link to the record's page */
  link: string;
  /** (807) ב: false when the business cannot write and nothing was kept on the record */
  stored: boolean;
  /** (808) ג: the person's own BCC address (local part @ the inbound domain), or null when they have none */
  bccAddress: string | null;
};

/** (808) ג: the fixed last line; the person's BCC address only when they have one */
export function forwardFooter(bccAddress: string | null): string {
  const first = "תשובה שתשלחו מהתיבה האישית לא תירשם במקסוז.";
  return bccAddress ? `${first} כדי שתירשם, הוסיפו בהעתק את כתובת ה-BCC שלכם: ${bccAddress}` : first;
}

const BCC_ADDRESS = /^bcc-[0-9a-f]{32}@[a-z0-9.-]{3,253}$/;

export type ForwardEmail = { subject: string; text: string; links: string[] };

// control characters, and bidi controls, become spaces in a one-line value
function oneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function buildForwardEmail(input: ForwardEmailInput): ForwardEmail | null {
  if (!/^https?:\/\/[^\s<>"']+$/.test(input.link)) return null;
  const kind = input.recordKind === "lead" ? "הליד" : "איש הקשר";
  const name = oneLine(input.recordName, 120);
  const business = oneLine(input.businessName, 80) || "העסק";
  const original = input.subject ? oneLine(input.subject, 200) : "";
  const subject = (original ? `תשובה מהלקוח: ${original}` : `תשובה מהלקוח ${name || ""}`.trim()).slice(0, 255);
  const body = input.text.replace(/\r\n?/g, "\n").slice(0, 20000);
  const text = [
    `התקבלה תשובה מהלקוח על ${kind}${name ? ` ${name}` : ""} (${business}).`,
    input.stored
      ? "התשובה נשמרה ברשומה במקסוז ומועברת אליך לידיעה."
      : "העסק במצב שבו אי אפשר לשמור נתונים, לכן התשובה לא נשמרה ברשומה במקסוז; היא מועברת אליך לידיעה.",
    ...(input.senderVerified ? [] : ["שימו לב: השולח לא אומת."]),
    `לרשומה: ${input.link}`,
    "אפשר לענות ללקוח ישירות מהאימייל הזה.",
    "",
    "—",
    body.trim() === "" ? "(אימייל בלי תוכן)" : body,
    "",
    "—",
    forwardFooter(input.bccAddress !== null && BCC_ADDRESS.test(input.bccAddress) ? input.bccAddress : null),
  ].join("\n");
  return { subject, text, links: [input.link] };
}
