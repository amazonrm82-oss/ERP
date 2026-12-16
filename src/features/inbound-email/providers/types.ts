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
  /** attachments are never stored: only counted */
  attachments: number;
  /** the provider's SPF / DKIM / DMARC verdict; the fake carries what it is given (none and not aligned by default) */
  auth: InboundEmailAuth;
};

export type InboundEmailProvider = {
  code: InboundEmailProviderCode;
  /** the signature over the exact raw body; false whenever it cannot be checked */
  verify(rawBody: Uint8Array, headers: Headers): boolean;
  /** the provider's JSON as one inbound email, or null when it is not one */
  parse(json: unknown): InboundEmail | null;
};
