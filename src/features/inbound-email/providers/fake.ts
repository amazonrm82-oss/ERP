import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import type { InboundEmail, InboundEmailProvider } from "./types";

/**
 * The fake inbound email provider (development and tests only; select.ts refuses it on a Vercel production or preview
 * deployment). Its webhook is signed with header `x-fake-inbound-signature: sha256=<hex HMAC-SHA256 of the raw body>` under
 * FAKE_INBOUND_EMAIL_SECRET; without a secret it accepts nothing.
 */
export const FAKE_SIGNATURE_HEADER = "x-fake-inbound-signature";
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;

export function fakeInboundSignature(rawBody: Uint8Array | string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

const address = z.object({ address: z.string().max(320), name: z.string().max(500).nullish() });
const authResult = z.enum(["pass", "fail", "softfail", "neutral", "none", "temperror", "permerror"]).default("none");
const auth = z
  .object({ spf: authResult, dkim: authResult, dmarc: authResult, aligned: z.boolean().default(false) })
  .default({ spf: "none", dkim: "none", dmarc: "none", aligned: false });
const list = z.array(z.string().max(320)).max(100).default([]);
const payload = z.object({
  id: z.string().regex(/^[!-~]{1,200}$/),
  from: address.nullish(),
  reply_to: address.nullish(),
  to: list,
  cc: list,
  recipients: list,
  subject: z.string().max(5000).nullish(),
  text: z.string().max(1_000_000).nullish(),
  html: z.string().max(1_000_000).nullish(),
  date: z.string().max(64).nullish(),
  attachments: z.number().int().min(0).max(10_000).default(0),
  auth,
});

const lower = (value: string) => value.trim().toLowerCase();

export function createFakeInboundEmailProvider(options: { secret?: string }): InboundEmailProvider {
  const secret = options.secret?.trim() ?? "";
  return {
    code: "fake",
    verify(rawBody, headers) {
      const match = SIGNATURE.exec((headers.get(FAKE_SIGNATURE_HEADER) ?? "").trim().toLowerCase());
      if (secret === "" || !match) return false;
      const expected = createHmac("sha256", secret).update(rawBody).digest();
      const given = Buffer.from(match[1], "hex");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
    parse(json) {
      const parsed = payload.safeParse(json);
      if (!parsed.success) return null;
      const p = parsed.data;
      const email: InboundEmail = {
        id: p.id,
        from: p.from ? { address: lower(p.from.address), name: p.from.name ?? null } : null,
        replyTo: p.reply_to ? { address: lower(p.reply_to.address), name: p.reply_to.name ?? null } : null,
        to: p.to.map(lower),
        cc: p.cc.map(lower),
        recipients: p.recipients.map(lower),
        subject: p.subject ?? null,
        text: p.text ?? null,
        html: p.html ?? null,
        date: p.date ?? null,
        attachments: p.attachments,
        // aligned only together with a DMARC pass, whatever else the payload claims
        auth: { spf: p.auth.spf, dkim: p.auth.dkim, dmarc: p.auth.dmarc, aligned: p.auth.aligned && p.auth.dmarc === "pass" },
      };
      return email;
    },
  };
}
