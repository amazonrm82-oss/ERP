// LNK-06 (owner (417) א): a pending payment link's page goes out from the staff card by WhatsApp (wa.me) or is copied. Pure
// helpers; wa.me itself is DOC-15's `documentWhatsappHref`.

/** The placeholder that replaces the payment page's address in the timeline entry: the address is never stored there. */
export const PAY_LINK_PLACEHOLDER = "[קישור לתשלום]";

/** The message with the link; a missing part is left out of the sentence, never shown as a placeholder. */
export function paymentLinkMessage(url: string, amountText: string, businessName: string | null, customerName: string | null): string {
  const greeting = customerName?.trim() ? `שלום ${customerName.trim()},` : "שלום,";
  const from = businessName?.trim() ? ` כאן ${businessName.trim()}.` : "";
  return `${greeting}${from} לתשלום של ${amountText} אפשר להיכנס לקישור הזה: ${url}`;
}

/** The same message as it goes on the record's timeline: the address replaced by a placeholder. */
export function paymentLinkLogText(url: string, amountText: string, businessName: string | null, customerName: string | null): string {
  return paymentLinkMessage(url, amountText, businessName, customerName).split(url).join(PAY_LINK_PLACEHOLDER);
}

/** Only a provider's https page is ever offered for sending. */
export function sendablePayUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !/\s/.test(url) ? url : null;
  } catch {
    return null;
  }
}
