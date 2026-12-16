import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ALLOWED_TYPES } from "@/features/files/types";
import type { ClaimedJob } from "@/features/jobs/registry";
import { whatsappEntryText, whatsappLocationUrl, WHATSAPP_MEDIA_NOT_STORED } from "@/features/messaging/timeline-entry";
import { createFakeCloudProvider } from "@/features/whatsapp/cloud/fake";
import { createWhatsAppMediaHandler, mediaMime, parseMediaClaim, type MediaRecordInput } from "@/features/whatsapp/cloud/media-handler";
import { whatsappWebhook } from "@/features/whatsapp/cloud/payload";

const ORG = "11111111-1111-4111-8111-111111111111";
const INTEGRATION = "22222222-2222-4222-8222-222222222222";
const NUMBER = "1234567890";
const job: ClaimedJob = { id: "j1", lease: "l1", kind: "whatsapp.media", organization_id: ORG, payload: { media_row_id: "x" }, attempt: 1 };
const claimAnswer = (mediaId: string) => ({
  media_id: mediaId,
  mime: "image/jpeg",
  phone_number_id: NUMBER,
  integration_id: INTEGRATION,
  secret: "ps1.sealed",
  path: `${ORG}/33333333-3333-4333-8333-333333333333`,
  max_bytes: 26214400,
});

function harness(claim: unknown, recordAnswer: (input: MediaRecordInput) => unknown = (i) => ({ status: i.outcome === "uploaded" ? "stored" : i.outcome === "retry" ? "retry" : "not_stored", code: "x" })) {
  const recorded: MediaRecordInput[] = [];
  const uploads: { path: string; size: number; mime: string }[] = [];
  const handler = createWhatsAppMediaHandler({
    provider: createFakeCloudProvider(),
    openToken: (sealed, org) => (sealed.secret === "ps1.sealed" && org === ORG ? `fake-${sealed.phoneNumberId}-t` : null),
    claim: async () => claim,
    record: async (_job, input) => {
      recorded.push(input);
      return recordAnswer(input);
    },
    upload: async (path, bytes, mime) => {
      uploads.push({ path, size: bytes.length, mime });
      return { ok: true };
    },
  });
  return { handler, recorded, uploads };
}

describe("WA-05: the webhook keeps a media item's id and a location's point", () => {
  const body = (messages: unknown[]) => ({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: NUMBER }, messages } }] }],
  });
  it("reads the id, the declared type, a document's name and the caption; a location's name, address and point", () => {
    const [batch] = whatsappWebhook(
      body([
        { from: "972501234567", id: "wamid.D", type: "document", document: { id: "M1", mime_type: "application/pdf", filename: "חוזה.pdf", caption: "החוזה", sha256: "x", url: "https://x" } },
        { from: "972501234567", id: "wamid.V", type: "audio", audio: { id: "M2", mime_type: "audio/ogg; codecs=opus", voice: true } },
        { from: "972501234567", id: "wamid.L", type: "location", location: { latitude: 32.08, longitude: 34.78, name: "המשרד", address: "הרצל 1" } },
        { from: "972501234567", id: "wamid.X", type: "location", location: { latitude: 120, longitude: 0 } },
        { from: "972501234567", id: "wamid.B", type: "image", image: { id: "bad id", mime_type: "image/jpeg" } },
      ]),
    ) ?? [];
    expect(batch.messages).toEqual([
      { id: "wamid.D", from: "972501234567", type: "document", body: "החוזה", media: { id: "M1", mime_type: "application/pdf", filename: "חוזה.pdf" } },
      { id: "wamid.V", from: "972501234567", type: "audio", media: { id: "M2", mime_type: "audio/ogg; codecs=opus" } },
      { id: "wamid.L", from: "972501234567", type: "location", body: "המשרד\nהרצל 1", location: { latitude: 32.08, longitude: 34.78 } },
      { id: "wamid.X", from: "972501234567", type: "location" },
      { id: "wamid.B", from: "972501234567", type: "image" },
    ]);
  });
});

describe("WA-05: the worker's handler", () => {
  it("parses only the claim's closed shape", () => {
    expect(parseMediaClaim(claimAnswer("M"))).toMatchObject({ mediaId: "M", phoneNumberId: NUMBER, maxBytes: 26214400 });
    expect(parseMediaClaim({ refused: "quota" })).toEqual({ refused: "quota" });
    expect(parseMediaClaim({ ...claimAnswer("M"), path: "../x" })).toBeNull();
    expect(parseMediaClaim({ ...claimAnswer("M"), phone_number_id: "abc" })).toBeNull();
    expect(mediaMime("Audio/OGG; codecs=opus")).toBe("audio/ogg");
  });

  it("downloads, uploads at the claimed path and records the size and type", async () => {
    const { handler, recorded, uploads } = harness(claimAnswer("M-png"));
    expect(await handler(job)).toEqual({ status: "done" });
    expect(uploads).toEqual([{ path: `${ORG}/33333333-3333-4333-8333-333333333333`, size: uploads[0].size, mime: "image/png" }]);
    expect(recorded).toEqual([{ outcome: "uploaded", size: uploads[0].size, mime: "image/png" }]);
  });

  it("owner (777) א: a voice note and a video are stored like any allowed file", async () => {
    for (const [id, mime] of [
      ["M-ogg", "audio/ogg"],
      ["M-mp4", "video/mp4"],
    ] as const) {
      expect(Object.hasOwn(ALLOWED_TYPES, mime)).toBe(true);
      const { handler, recorded, uploads } = harness(claimAnswer(id));
      expect(await handler(job)).toEqual({ status: "done" });
      expect(uploads).toEqual([{ path: `${ORG}/33333333-3333-4333-8333-333333333333`, size: uploads[0].size, mime }]);
      expect(recorded).toEqual([{ outcome: "uploaded", size: uploads[0].size, mime }]);
    }
  });

  it("never uploads a type outside ALLOWED_TYPES, a gone or too large file; tries again when Meta does not answer", async () => {
    expect(Object.hasOwn(ALLOWED_TYPES, "image/svg+xml")).toBe(false);
    for (const [id, input] of [
      ["M-svg", { outcome: "not_stored", code: "type" }],
      ["M404", { outcome: "not_stored", code: "gone" }],
      ["M413", { outcome: "not_stored", code: "size" }],
    ] as const) {
      const { handler, recorded, uploads } = harness(claimAnswer(id));
      expect(await handler(job)).toEqual({ status: "done" });
      expect(uploads).toEqual([]);
      expect(recorded).toEqual([input]);
    }
    const busy = harness(claimAnswer("M503"));
    expect(await busy.handler(job)).toEqual({ status: "failed", error: "media not downloaded yet" });
    expect(busy.recorded).toEqual([{ outcome: "retry" }]);
  });

  it("a refusal ends the job, a stale lease is a failed try, an unreadable token stores nothing", async () => {
    expect(await harness({ refused: "quota" }).handler(job)).toEqual({ status: "done" });
    expect(await harness({ refused: "stale" }).handler(job)).toEqual({ status: "failed", error: "stale lease" });
    expect(await harness({ nonsense: true }).handler(job)).toMatchObject({ status: "failed" });
    const sealed = harness({ ...claimAnswer("M"), secret: "ps1.other" });
    expect(await sealed.handler(job)).toEqual({ status: "done" });
    expect(sealed.recorded).toEqual([{ outcome: "not_stored", code: "provider" }]);
    expect(sealed.uploads).toEqual([]);
  });
});

describe("WA-05 review (7): a download past the time limit is aborted", () => {
  it("aborts the provider's call through its signal and tries again later", async () => {
    let seen: AbortSignal | undefined;
    const recorded: MediaRecordInput[] = [];
    const handler = createWhatsAppMediaHandler({
      provider: {
        ...createFakeCloudProvider(),
        downloadMedia: (_n, _t, _m, _max, signal) =>
          new Promise((_resolve, reject) => {
            seen = signal;
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      },
      openToken: () => "fake-token",
      claim: async () => claimAnswer("M1"),
      record: async (_job, input) => {
        recorded.push(input);
        return { status: "retry" };
      },
      upload: async () => ({ ok: true }),
      timeoutMs: 20,
    });
    const result = await handler(job);
    expect(seen?.aborted).toBe(true);
    expect(recorded).toEqual([{ outcome: "retry" }]);
    expect(result).toEqual({ status: "failed", error: "media not downloaded yet" });
  });
});

describe("WA-05 delta review (4): a throwing download and a slow upload", () => {
  it("a download that throws at once is a try again, never left hanging", async () => {
    const recorded: MediaRecordInput[] = [];
    const handler = createWhatsAppMediaHandler({
      provider: {
        ...createFakeCloudProvider(),
        downloadMedia: () => {
          throw new Error("sync");
        },
      },
      openToken: () => "fake-token",
      claim: async () => claimAnswer("M1"),
      record: async (_job, input) => {
        recorded.push(input);
        return { status: "retry" };
      },
      upload: async () => ({ ok: true }),
    });
    expect(await handler(job)).toEqual({ status: "failed", error: "media not downloaded yet" });
    expect(recorded).toEqual([{ outcome: "retry" }]);
  });

  it("an upload past its time limit records nothing kept and tries again", async () => {
    const recorded: MediaRecordInput[] = [];
    const handler = createWhatsAppMediaHandler({
      provider: createFakeCloudProvider(),
      openToken: (sealed) => `fake-${sealed.phoneNumberId}-t`,
      claim: async () => claimAnswer("M1"),
      record: async (_job, input) => {
        recorded.push(input);
        return { status: "retry" };
      },
      upload: () => new Promise(() => undefined),
      uploadTimeoutMs: 20,
    });
    expect(await handler(job)).toEqual({ status: "failed", error: "media not downloaded yet" });
    expect(recorded).toEqual([{ outcome: "retry" }]);
  });
});

describe("WA-05: the message's line", () => {
  const inbound = { channel: "whatsapp", direction: "inbound", status: "received" };
  it("says where the file is, or why it was not kept; a location shows its point", () => {
    expect(whatsappEntryText(inbound, { type: "image", body: "הנה", mediaState: "stored", mediaFileId: "f" })).toBe("הנה\n(תמונה; נשמר בקבצי הרשומה)");
    expect(whatsappEntryText(inbound, { type: "image", body: null, mediaState: "pending" })).toBe("(תמונה; הקובץ נשמר בקרוב)");
    expect(whatsappEntryText(inbound, { type: "audio", body: null, mediaState: "not_stored", mediaCode: "type" })).toBe("(הודעה קולית; לא נשמר: סוג הקובץ לא נתמך)");
    expect(whatsappEntryText(inbound, { type: "location", body: "המשרד", latitude: 32.08, longitude: 34.78 })).toBe("המשרד\n(מיקום: 32.08, 34.78)");
    expect(whatsappLocationUrl({ latitude: 32.08, longitude: 34.78 })).toBe("https://www.google.com/maps?q=32.08,34.78");
    expect(whatsappLocationUrl({ latitude: null, longitude: 1 })).toBeNull();
  });

  it("names every code of the database's closed list", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021502_whatsapp_media.sql"), "utf8");
    const list = /media_code in \(([^)]*)\)/.exec(sql)?.[1] ?? "";
    const codes = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(5);
    expect(Object.keys(WHATSAPP_MEDIA_NOT_STORED).sort()).toEqual([...codes].sort());
  });
});
