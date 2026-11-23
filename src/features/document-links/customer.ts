// DOC-15 part 3: the customer our email sends a document to, the database's rule app.document_customer_of (021339): the
// document's contact while live; only when the document names no contact, its deal's contact while the deal and the contact
// are live. The provider path judges the same person's email (021342), so the issue page and the card say the same.

export type CustomerLookup = {
  /** live deals the person reads: id -> its contact id */
  deals: ReadonlyMap<string, string | null>;
  /** live contacts the person reads: id -> email */
  contacts: ReadonlyMap<string, string | null>;
};

export function documentCustomerId(doc: { contactId: string | null; dealId: string | null }, lookup: CustomerLookup): string | null {
  if (doc.contactId) return lookup.contacts.has(doc.contactId) ? doc.contactId : null;
  if (!doc.dealId || !lookup.deals.has(doc.dealId)) return null;
  const contactId = lookup.deals.get(doc.dealId) ?? null;
  return contactId && lookup.contacts.has(contactId) ? contactId : null;
}

/** The customer's email our system would send to, or null (no customer, or no address). */
export function documentCustomerEmail(doc: { contactId: string | null; dealId: string | null }, lookup: CustomerLookup): string | null {
  const id = documentCustomerId(doc, lookup);
  const email = id ? (lookup.contacts.get(id) ?? null) : null;
  return email && email.trim() ? email.trim() : null;
}
