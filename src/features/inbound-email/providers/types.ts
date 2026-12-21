/**
 * CAP-14 / EML-03 / EML-04: the inbound email provider layer. An adapter checks the provider's signature over the exact raw
 * body (before anything is parsed or logged) and reads the provider's JSON into one shape. Only the fake exists; the real
 * Resend inbound adapter is one more file here and one line in select.ts.
 */
export type InboundEmailProviderCode = "fake";

export type InboundEmailAddress = { address: string; name: string | null };

/** one check's result as the provider reports it */
export type InboundAuthResult = "pass" | "fail" | "softfail" | "neutral" | "none" | "temperror" | "permerror";

/**
 * The provider's authentication verdict on the From address. `aligned` is true only when DMARC passed, that is SPF or DKIM
 * passed for a domain aligned with the From address's domain; a From header alone proves nothing (it is forgeable).
 * Alignment proves the From DOMAIN, not the mailbox: anyone able to send from that domain passes. `aligned` must be the
 * provider's DMARC result for the SAME header From that the adapter returns as `from`, and an adapter never defaults it to
 * true (unknown or missing = false).
 */
export type InboundEmailAuth = { spf: InboundAuthResult; dkim: InboundAuthResult; dmarc: InboundAuthResult; aligned: boolean };

export type InboundEmail = {
  /**
   * the PROVIDER-assigned id of this delivery (printable ASCII, at most 200); never the Message-ID header, which the sender
   * chooses (it keys "taken once", so a sender-chosen value could suppress or replay deliveries)
   */
  id: string;
  from: InboundEmailAddress | null;
  replyTo: InboundEmailAddress | null;
  /** the To and Cc header addresses (lower case) */
  to: string[];
  cc: string[];
  /** the envelope recipients: where the provider delivered it (our inbound addresses are among them) */
  recipients: string[];
  subject: string | null;
  text: string | null;
  html: string | null;
  /** ISO time the email says it was sent, if any */
  date: string | null;
  /** how many attachments the email carried */
  attachments: number;
  /**
   * owner (784) א: the attachments the adapter can hand over (their name, declared type and size, and a way to read the
   * bytes); the database judges each and keeps the allowed ones as record files. Fewer than `attachments` when the provider
   * lists only some; the rest are counted as not stored.
   */
  attachmentFiles: InboundEmailAttachment[];
  /** the provider's SPF / DKIM / DMARC verdict; the fake carries what it is given (none and not aligned by default) */
  auth: InboundEmailAuth;
};

/**
 * One attachment: the sender's file name and declared type (both only claims; the database cleans the name and keeps the
 * file only when the uploaded object is exactly the declared allowed type and size), its size in bytes, and `read()`, which
 * gives the bytes or null when the provider cannot (the fake carries them in the payload; a real adapter fetches them from
 * the provider's API by the attachment's id). Never logged.
 */
export type InboundEmailAttachment = {
  filename: string | null;
  contentType: string | null;
  size: number;
  read(): Promise<Uint8Array | null>;
};

export type InboundEmailProvider = {
  code: InboundEmailProviderCode;
  /** the signature over the exact raw body; false whenever it cannot be checked */
  verify(rawBody: Uint8Array, headers: Headers): boolean;
  /** the provider's JSON as one inbound email, or null when it is not one */
  parse(json: unknown): InboundEmail | null;
};
