// EML-06: the sending person's own signature (profiles.signature) at the end of an email they send from the system. The
// database appends it (app.email_compose_core, migration email_signature); this is the same cleaning, for the preview the
// card's send window shows. Kept equal to app.email_signature_text by the shared fixture
// tests/unit/fixtures/email-signatures.json (unit test and database test 500).

/** = app.email_signature_text: plain text, at most 500 characters, no control, direction or zero-width character. */
export const EMAIL_SIGNATURE_MAX = 500;

// = app.document_invisible_class(): U+200B..U+200F, U+202A..U+202E, U+2066..U+2069, U+2028, U+2029
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029]/g;
// C0 controls but the line end, DEL and C1 (a tab became a space first)
const CONTROL = /[\u0001-\u0008\u000B-\u001F\u007F-\u009F]/g;

/** The signature as the email carries it; null = none. */
export function emailSignatureText(text: string | null | undefined): string | null {
  // left(…, 500) counts characters (code points), as the database does
  const cut = [...(text ?? "")].slice(0, EMAIL_SIGNATURE_MAX).join("");
  const cleaned = cut
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\t/g, " ")
    .replace(INVISIBLE, "")
    .replace(CONTROL, "")
    .replace(/\u0000/g, "")
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
  return cleaned === "" ? null : cleaned;
}

/**
 * = the composer's mark (chr(1) || 'mexuz-signature' || chr(1)): it holds the signature's place after the template's text and
 * before the marketing envelope's lines, and is replaced by the signature after the merge fields are filled.
 */
export const SIGNATURE_MARK = "\u0001mexuz-signature\u0001";

/** A template's body with the signature's place marked (the body unchanged without a signature). */
export function bodyWithSignatureMark(body: string, signature: string | null): string {
  return signature ? `${body.replace(/\s+$/, "")}\n\n${SIGNATURE_MARK}` : body;
}
