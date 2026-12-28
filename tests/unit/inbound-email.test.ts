import { describe, expect, it, vi } from "vitest";

import { createFakeInboundEmailProvider, FAKE_SIGNATURE_HEADER, fakeInboundSignature } from "@/features/inbound-email/providers/fake";
import { inboundEmailDomain, inboundEmailProvider } from "@/features/inbound-email/providers/select";
import type { InboundEmailProvider } from "@/features/inbound-email/providers/types";
import { asciiLower, htmlToText, MAX_TEXT, ourLocalParts, plainBody } from "@/features/inbound-email/text";
import { databaseEmail, foldMime, inboundEmailRoute, MAX_BODY_BYTES, uploadsOf, type AttachmentOutcome, type InboundEmailDb } from "@/features/inbound-email/webhook";
import { emailAttachmentLines, emailEntryText, notStoredCounts, UNVERIFIED_SENDER_TEXT } from "@/features/messaging/timeline-entry";

// CAP-14 / EML-03 / EML-04: the inbound email webhook's adapter, text and route. The route is refused before the database
// unless the signature over the exact raw body is valid; HTML never reaches the database.
const SECRET = "test-inbound-secret";
const DOMAIN = "in.mexuz.test";
const LOCAL = `bcc-${"a".repeat(32)}`;

const email = (over: Record<string, unknown> = {}) => ({
  id: "<m1@mail.example>",
  from: { address: "Rep@Biz.example", name: "הנציג" },
  to: ["customer@example.com"],
  cc: [],
  recipients: [`${LOCAL}@${DOMAIN}`],
  subject: "שלום",
  text: "גוף ההודעה",
  attachments: 1,
  auth: { spf: "pass", dkim: "pass", dmarc: "pass", aligned: true },
  ...over,
});

const signed = (body: string, secret = SECRET, extra: Record<string, string> = {}) =>
  new Request("https://app.test/api/email/inbound/fake", {
    method: "POST",
    headers: { "content-type": "application/json", [FAKE_SIGNATURE_HEADER]: fakeInboundSignature(body, secret), ...extra },
    body,
  });

function db(answer: Record<string, unknown> = { status: "stored" }, rate: Record<string, unknown> = { ok: true }) {
  const calls: string[] = [];
  const value: InboundEmailDb = {
    rateTake: vi.fn(async (local: string) => {
      calls.push(`rate:${local}`);
      return rate;
    }),
    inbound: vi.fn(async (_provider: string, local: string, _email: Record<string, unknown>, aligned: boolean) => {
      calls.push(`inbound:${local}:${aligned ? "aligned" : "unverified"}`);
      return answer;
    }),
    upload: vi.fn(async (path: string, bytes: Uint8Array, mime: string) => {
      calls.push(`upload:${path}:${bytes.byteLength}:${mime}`);
      return true;
    }),
    recordAttachment: vi.fn(async (id: string, outcome: AttachmentOutcome) => {
      calls.push(`record:${id}:${outcome.outcome === "uploaded" ? "uploaded" : outcome.code}`);
    }),
  };
  return { value, calls };
}

const provider = createFakeInboundEmailProvider({ secret: SECRET });

describe("the fake adapter", () => {
  it("accepts only its own signature over the exact body, never without a secret", () => {
    const body = new TextEncoder().encode(JSON.stringify(email()));
    const good = new Headers({ [FAKE_SIGNATURE_HEADER]: fakeInboundSignature(body, SECRET) });
    expect(provider.verify(body, good)).toBe(true);
    expect(provider.verify(new TextEncoder().encode(JSON.stringify(email({ subject: "x" }))), good)).toBe(false);
    expect(provider.verify(body, new Headers({ [FAKE_SIGNATURE_HEADER]: fakeInboundSignature(body, "other") }))).toBe(false);
    expect(provider.verify(body, new Headers())).toBe(false);
    expect(provider.verify(body, new Headers({ [FAKE_SIGNATURE_HEADER]: "sha256=zz" }))).toBe(false);
    expect(createFakeInboundEmailProvider({}).verify(body, good)).toBe(false);
  });

  it("reads the payload into one shape, addresses in lower case; anything else is null", () => {
    const parsed = provider.parse(email({ reply_to: { address: " Cust@Example.COM ", name: "לקוח" } }));
    expect(parsed).toMatchObject({ id: "<m1@mail.example>", from: { address: "rep@biz.example", name: "הנציג" }, replyTo: { address: "cust@example.com" }, attachments: 1 });
    expect(provider.parse({ ...email(), id: "has space" })).toBeNull();
    // the verdict: none and not aligned by default; "aligned" holds only together with a DMARC pass
    const bare: Record<string, unknown> = { ...email() };
    delete bare.auth;
    expect(provider.parse(bare)?.auth).toEqual({ spf: "none", dkim: "none", dmarc: "none", aligned: false });
    expect(provider.parse(email({ auth: { spf: "pass", dkim: "fail", dmarc: "fail", aligned: true } }))?.auth.aligned).toBe(false);
    expect(provider.parse(email())?.auth).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass", aligned: true });
    expect(provider.parse(email({ auth: { spf: "maybe" } }))).toBeNull();
    expect(provider.parse("x")).toBeNull();
  });

  it("is refused on a Vercel production or preview deployment, and unknown providers are none", () => {
    expect(inboundEmailProvider({ INBOUND_EMAIL_PROVIDER: "fake" })?.code).toBe("fake");
    expect(inboundEmailProvider({ INBOUND_EMAIL_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(inboundEmailProvider({ INBOUND_EMAIL_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(inboundEmailProvider({ INBOUND_EMAIL_PROVIDER: "resend" })).toBeNull();
    expect(inboundEmailProvider({})).toBeNull();
    expect(inboundEmailDomain({ INBOUND_EMAIL_DOMAIN: " In.Mexuz.TEST " })).toBe("in.mexuz.test");
    expect(inboundEmailDomain({ INBOUND_EMAIL_DOMAIN: "not a domain" })).toBeNull();
  });
});

describe("plain text only", () => {
  it("turns HTML into text: scripts and styles gone, breaks kept, tags dropped, entities decoded", () => {
    const html = '<html><head><title>x</title><style>p{color:red}</style></head><body><p>שלום&nbsp;רב</p><script>alert(1)</script><div>שורה<br>שנייה</div><ul><li>א</li><li>ב</li></ul><p>&lt;b&gt; &amp; &#1488; &#x5D1; &bogus;</p><!-- note --><img src="x" onerror="y"></body></html>';
    expect(htmlToText(html)).toBe("שלום רב\nשורה\nשנייה\n- א\n- ב\n\n<b> & א ב &bogus;");
  });

  it("lower-cases ASCII only, so a capital İ before a script block cannot shift the indexes", () => {
    expect(asciiLower("İ<SCRIPT>")).toBe("İ<script>");
    expect(asciiLower("İ").length).toBe(1);
    expect(htmlToText("İ<script>alert(1)</script>שלום")).toBe("İ שלום");
    expect(htmlToText("İİİİ<SCRIPT>x</SCRIPT>b")).toBe("İİİİ b");
    expect(htmlToText("İ<p>א</p><style>p{}</style>ב")).toBe("İא\nב");
  });

  it("prefers the text part, folds CRLF, cuts to the limit, and stays linear on hostile input", () => {
    expect(plainBody({ text: "a\r\n\r\n\r\n\r\nb  c", html: "<p>x</p>" })).toBe("a\n\nb c");
    expect(plainBody({ text: "   ", html: "<p>x</p>" })).toBe("x");
    expect(plainBody({ text: null, html: null })).toBeNull();
    expect(plainBody({ text: "x".repeat(MAX_TEXT + 50), html: null })?.length).toBe(MAX_TEXT);
    const started = Date.now();
    htmlToText("<".repeat(200_000) + "a".repeat(200_000));
    htmlToText("<script>" + "<".repeat(100_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("finds only our addresses on our domain, each once, at most five", () => {
    const ours = ourLocalParts([`LEADS-${"b".repeat(32)}@${DOMAIN}`, `${LOCAL}@other.test`, `bcc-short@${DOMAIN}`, `${LOCAL}@${DOMAIN}`, `${LOCAL}@${DOMAIN}`, `reply+${"c".repeat(32)}@${DOMAIN}`], DOMAIN);
    expect(ours).toEqual([`leads-${"b".repeat(32)}`, LOCAL, `reply+${"c".repeat(32)}`]);
    const many = Array.from({ length: 8 }, (_, i) => `bcc-${String(i).repeat(32)}@${DOMAIN}`);
    expect(ourLocalParts(many, DOMAIN)).toHaveLength(5);
  });

  it("EML-07: a shared inbox address (inbox-<32 hex>) is one of ours; a short or other prefix is not", () => {
    const inbox = `inbox-${"d".repeat(32)}`;
    expect(ourLocalParts([`${inbox}@${DOMAIN}`, `inbox-${"d".repeat(31)}@${DOMAIN}`, `info-${"d".repeat(32)}@${DOMAIN}`], DOMAIN)).toEqual([inbox]);
  });

  it("the database is given the plain text, never the HTML", () => {
    const parsed = provider.parse(email({ text: null, html: "<p>שלום <b>לך</b></p>" }));
    expect(parsed).not.toBeNull();
    const payload = databaseEmail(parsed!);
    expect(payload.text).toBe("שלום לך");
    expect(payload).not.toHaveProperty("html");
    expect(payload).not.toHaveProperty("recipients");
  });
});

describe("the route", () => {
  const deps = (d: InboundEmailDb | null) => ({ provider, domain: DOMAIN, db: () => d });

  it("404 for another or no provider; 503 without a domain", async () => {
    const { value } = db();
    expect((await inboundEmailRoute(signed("{}"), "resend", deps(value))).status).toBe(404);
    expect((await inboundEmailRoute(signed("{}"), "fake", { provider: null, domain: DOMAIN, db: () => value })).status).toBe(404);
    expect((await inboundEmailRoute(signed("{}"), "fake", { provider, domain: null, db: () => value })).status).toBe(503);
  });

  it("413 over 1 MB and 401 on a bad signature, both before the database is made", async () => {
    const made = vi.fn(() => db().value);
    const big = "x".repeat(MAX_BODY_BYTES + 1);
    expect((await inboundEmailRoute(signed(big), "fake", { provider, domain: DOMAIN, db: made })).status).toBe(413);
    const body = JSON.stringify(email());
    expect((await inboundEmailRoute(signed(body, "wrong"), "fake", { provider, domain: DOMAIN, db: made })).status).toBe(401);
    expect(made).not.toHaveBeenCalled();
  });

  it("400 on a body that is not an email; 200 with nothing called when none of the recipients is ours", async () => {
    const { value, calls } = db();
    expect((await inboundEmailRoute(signed("not json"), "fake", deps(value))).status).toBe(400);
    expect((await inboundEmailRoute(signed(JSON.stringify({ id: "x y" })), "fake", deps(value))).status).toBe(400);
    expect((await inboundEmailRoute(signed(JSON.stringify(email({ recipients: ["a@b.test"] }))), "fake", deps(value))).status).toBe(200);
    // routing reads the envelope only: one of our addresses in the To or Cc headers routes nothing
    const headersOnly = email({ recipients: ["someone@else.test"], to: [`${LOCAL}@${DOMAIN}`], cc: [`reply+${"c".repeat(32)}@${DOMAIN}`] });
    expect((await inboundEmailRoute(signed(JSON.stringify(headersOnly)), "fake", deps(value))).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("takes the rate first, then hands the email to the database; a limit or a retry answers 429", async () => {
    const ok = db();
    const res = await inboundEmailRoute(signed(JSON.stringify(email())), "fake", deps(ok.value));
    expect(res.status).toBe(200);
    expect(ok.calls).toEqual([`rate:${LOCAL}`, `inbound:${LOCAL}:aligned`]);
    // the provider's verdict travels as a separate argument
    const weak = db();
    await inboundEmailRoute(signed(JSON.stringify(email({ auth: { spf: "pass", dkim: "none", dmarc: "fail", aligned: false } }))), "fake", deps(weak.value));
    expect(weak.calls).toEqual([`rate:${LOCAL}`, `inbound:${LOCAL}:unverified`]);
    const limited = db({ status: "stored" }, { rate_limited: true });
    expect((await inboundEmailRoute(signed(JSON.stringify(email())), "fake", deps(limited.value))).status).toBe(429);
    expect(limited.calls).toEqual([`rate:${LOCAL}`]);
    const retry = db({ status: "retry" });
    expect((await inboundEmailRoute(signed(JSON.stringify(email())), "fake", deps(retry.value))).status).toBe(429);
    const failing: InboundEmailDb = {
      rateTake: async () => ({ ok: true }),
      inbound: async () => {
        throw new Error("db");
      },
      upload: async () => true,
      recordAttachment: async () => undefined,
    };
    expect((await inboundEmailRoute(signed(JSON.stringify(email())), "fake", deps(failing))).status).toBe(500);
    expect((await inboundEmailRoute(signed(JSON.stringify(email())), "fake", deps(null))).status).toBe(503);
  });
});

describe("the timeline line of an inbound email", () => {
  it("shows the subject, the text and the attachment count; an outbound email adds its status", () => {
    const inbound = { channel: "email", direction: "inbound", status: "received" };
    expect(emailEntryText(inbound, { subject: "שאלה", body: "מתי?", attachmentCount: 2 })).toBe("נושא: שאלה\nמתי?\n(2 קבצים מצורפים לא נשמרו במערכת)");
    expect(emailEntryText(inbound, { subject: null, body: "מתי?", attachmentCount: 1 })).toBe("מתי?\n(קובץ מצורף אחד לא נשמר במערכת)");
    expect(emailEntryText(inbound, undefined)).toBe("התקבלה.");
    // a sender the provider did not prove is marked
    expect(emailEntryText(inbound, { subject: "שאלה", body: "מתי?", attachmentCount: 0, senderVerified: false })).toBe(`(${UNVERIFIED_SENDER_TEXT})\nנושא: שאלה\nמתי?`);
    expect(emailEntryText(inbound, { subject: "שאלה", body: null, attachmentCount: 0, senderVerified: true })).toBe("נושא: שאלה");
    expect(emailEntryText({ channel: "email", direction: "outbound", status: "sent" }, { subject: "x", body: null, attachmentCount: 0 })).toBe("נושא: x\nנשלחה.");
  });
});

// owner (784) א: the attachments of an inbound email are kept as record files
const B64 = (text: string) => Buffer.from(text).toString("base64");
const UP = (index: number, n: number) => ({ index, id: `00000000-0000-4000-8000-00000000000${n}`, path: `11111111-1111-4111-8111-111111111111/00000000-0000-4000-8000-00000000010${n}` });

describe("attachments (owner (784) א)", () => {
  const deps = (d: InboundEmailDb | null, p: InboundEmailProvider = provider) => ({ provider: p, domain: DOMAIN, db: () => d });
  it("the fake carries the files: name, type and bytes; a count alone lists none", async () => {
    const parsed = provider.parse(email({ attachments: [{ filename: "a.pdf", content_type: "application/pdf", content: B64("%PDF-1") }, { content: "" }] }));
    expect(parsed?.attachments).toBe(2);
    expect(parsed?.attachmentFiles.map((a) => [a.filename, a.contentType, a.size])).toEqual([["a.pdf", "application/pdf", 6], [null, null, 0]]);
    expect(await parsed?.attachmentFiles[0].read()).toEqual(new Uint8Array(Buffer.from("%PDF-1")));
    expect(provider.parse(email({ attachments: 3 }))?.attachmentFiles).toEqual([]);
    expect(provider.parse(email({ attachments: [{ content: "not base64!" }] }))).toBeNull();
  });

  it("the database gets each file's name, type and size, never its bytes", () => {
    const parsed = provider.parse(email({ attachments: [{ filename: "a.pdf", content_type: "application/pdf", content: B64("abc") }] }))!;
    const payload = databaseEmail(parsed);
    expect(payload.attachments).toBe(1);
    expect(payload.attachment_files).toEqual([{ filename: "a.pdf", content_type: "application/pdf", size: 3 }]);
    expect(JSON.stringify(payload)).not.toContain(B64("abc"));
  });

  it("folds a declared type as the database does, and reads only well-formed uploads", () => {
    expect(foldMime(" Image/JPEG ; charset=binary")).toBe("image/jpeg");
    expect(foldMime("not a type")).toBeNull();
    expect(foldMime(null)).toBeNull();
    expect(uploadsOf({ uploads: [UP(0, 1), { index: -1, id: "x", path: "y" }, { index: 1, id: UP(1, 2).id, path: "../etc" }, "x"] })).toEqual([UP(0, 1)]);
    expect(uploadsOf({ status: "stored" })).toEqual([]);
  });

  it("uploads each accepted file to its path and records it; a size that differs or no bytes is recorded without an upload", async () => {
    const files = [
      { filename: "a.pdf", content_type: "application/pdf; x=1", content: B64("1234") },
      { filename: "b.pdf", content_type: "application/pdf", content: B64("12") },
    ];
    const parsed = email({ attachments: files });
    const ok = db({ status: "stored", uploads: [UP(0, 1), UP(1, 2), UP(5, 3)] });
    // an index past the adapter's list: nothing to read (unavailable)
    const res = await inboundEmailRoute(signed(JSON.stringify(parsed)), "fake", deps(ok.value));
    expect(res.status).toBe(200);
    expect(ok.calls).toEqual([
      `rate:${LOCAL}`,
      `inbound:${LOCAL}:aligned`,
      `upload:${UP(0, 1).path}:4:application/pdf`,
      `record:${UP(0, 1).id}:uploaded`,
      `upload:${UP(1, 2).path}:2:application/pdf`,
      `record:${UP(1, 2).id}:uploaded`,
      `record:${UP(5, 3).id}:unavailable`,
    ]);
    // bytes that differ from the size the database was told, or a read that fails, are never uploaded
    const lying: InboundEmailProvider = {
      ...provider,
      parse: (json) => {
        const e = provider.parse(json);
        if (!e) return null;
        return { ...e, attachmentFiles: [{ ...e.attachmentFiles[0], size: 99 }, { ...e.attachmentFiles[1], read: async () => { throw new Error("x"); } }] };
      },
    };
    const odd = db({ status: "stored", uploads: [UP(0, 1), UP(1, 2)] });
    await inboundEmailRoute(signed(JSON.stringify(parsed)), "fake", deps(odd.value, lying));
    expect(odd.calls.slice(2)).toEqual([`record:${UP(0, 1).id}:size`, `record:${UP(1, 2).id}:provider`]);
    // a failed upload is recorded as the provider's; a failing record never fails the webhook (the email is stored)
    const failing = db({ status: "stored", uploads: [UP(0, 1)] });
    failing.value.upload = vi.fn(async () => false);
    await inboundEmailRoute(signed(JSON.stringify(parsed)), "fake", deps(failing.value));
    expect(failing.calls).toContain(`record:${UP(0, 1).id}:provider`);
    const throwing = db({ status: "stored", uploads: [UP(0, 1)] });
    throwing.value.recordAttachment = vi.fn(async () => {
      throw new Error("db");
    });
    expect((await inboundEmailRoute(signed(JSON.stringify(parsed)), "fake", deps(throwing.value))).status).toBe(200);
    // nothing is uploaded for an email that was not stored
    const dup = db({ status: "duplicate", uploads: [UP(0, 1)] });
    await inboundEmailRoute(signed(JSON.stringify(parsed)), "fake", deps(dup.value));
    expect(dup.calls).toEqual([`rate:${LOCAL}`, `inbound:${LOCAL}:aligned`]);
  });

  it("the timeline says how many are kept and why others were not", () => {
    expect(emailAttachmentLines({ subject: null, body: null, attachmentCount: 0 })).toEqual([]);
    expect(emailAttachmentLines({ subject: null, body: null, attachmentCount: 3, storedFiles: 2, notStored: { type: 1 } })).toEqual([
      "קבצים מצורפים: 2",
      "קובץ מצורף לא נשמר: סוג הקובץ לא נתמך",
    ]);
    expect(emailAttachmentLines({ subject: null, body: null, attachmentCount: 5, storedFiles: 1, notStored: { quota: 2, size: 1 } })).toEqual([
      "קבצים מצורפים: 1",
      "2 קבצים מצורפים לא נשמרו: נגמר נפח האחסון של החבילה",
      "קובץ מצורף לא נשמר: הקובץ ריק או גדול מ-25MB",
      "(עוד קובץ אחד לא זמין)",
    ]);
    expect(notStoredCounts({ type: 2, size: 0, bad: "x", n: 1.5 })).toEqual({ type: 2 });
    expect(notStoredCounts(null)).toEqual({});
    expect(notStoredCounts([1])).toEqual({});
  });
});
