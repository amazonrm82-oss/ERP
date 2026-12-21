// Owner (783) א: the fixed text of the email that forwards a customer's reply to the person's own mailbox. Pure. A staff
// message (no customer quota, consent or envelope); the header wording is a DRAFT until the owner approves it
// (FORWARD_EMAIL_WORDING names the version). The customer's text is sent as stored (plain, HTML already stripped), never
// as HTML; no attachments (they are counted, never stored).

export const FORWARD_EMAIL_WORDING = "forward-draft-1";

export type ForwardEmailInput = {
  businessName: string;
  recordKind: "lead" | "contact";
  recordName: string;
  subject: string | null;
  text: string;
  senderVerified: boolean;
  /** the absolute link to the record's page */
  link: string;
};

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
    "התשובה נשמרה ברשומה במקסוז ומועברת אליך לידיעה.",
    ...(input.senderVerified ? [] : ["שימו לב: השולח לא אומת."]),
    `לרשומה: ${input.link}`,
    "כדי לענות ללקוח, ענו מתוך הרשומה במערכת.",
    "",
    "—",
    body.trim() === "" ? "(אימייל בלי תוכן)" : body,
  ].join("\n");
  return { subject, text, links: [input.link] };
}
