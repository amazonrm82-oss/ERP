// ECM-03: the chat box's words that depend on what the visitor left. Pure, so they are unit-tested.

/** How the business will answer, by what the visitor left: a phone (a call or WhatsApp), an email, or both. */
export function chatReplyChannel(phone: string, email: string): string {
  const hasPhone = phone.trim() !== "";
  const hasEmail = email.trim() !== "";
  if (hasPhone && hasEmail) return "בטלפון או באימייל שהשארתם";
  if (hasPhone) return "בטלפון שהשארתם";
  return "באימייל שהשארתם";
}
