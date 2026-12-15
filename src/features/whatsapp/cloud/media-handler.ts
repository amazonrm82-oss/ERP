// WA-05 (owner (769) א; CLAUDE.md hard rule 5): the OPS-04 handler of whatsapp.media, one inbound media item kept as a file of
// the record its message belongs to. Pure of the database: it gets the two service_role calls (public.whatsapp_media_claim
// and public.whatsapp_media_record, on the job's live lease), an uploader bound to the record-files bucket at the path the
// claim answered (upsert off), the token opener (INT-02, in memory) and the Cloud provider. Every rule lives in the
// database (the row, the business, the plan key, the record, the connection, the quota, ALLOWED_TYPES, the object as
// stored); the handler judges the type and the size again only to skip an upload that could never be kept. The bytes,
// the token and Meta's address are never logged, kept or returned.

import { ALLOWED_TYPES } from "@/features/files/types";
import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import type { CloudMediaResult, WhatsAppCloudProvider } from "./types";

/** Every download ends within this (the lease is far longer). */
export const WHATSAPP_MEDIA_TIMEOUT_MS = 30_000;
/** Every upload too: past it nothing is recorded as kept, the job tries again with a new path. */
export const WHATSAPP_MEDIA_UPLOAD_TIMEOUT_MS = 30_000;

export type MediaClaim = {
  mediaId: string;
  mime: string;
  phoneNumberId: string;
  integrationId: string;
  secret: string;
  path: string;
  maxBytes: number;
};
export type MediaClaimAnswer = MediaClaim | { refused: string };
export type MediaRecordInput =
  | { outcome: "uploaded"; size: number; mime: string }
  | { outcome: "not_stored"; code: "type" | "size" | "gone" | "provider" }
  | { outcome: "retry" };
export type MediaRecordAnswer = { status: "stored" | "retry" | "finished" } | { status: "not_stored"; code: string } | { refused: string };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseMediaClaim(data: unknown): MediaClaimAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  const { media_id, mime, phone_number_id, integration_id, secret, path, max_bytes } = r;
  if (
    typeof media_id !== "string" ||
    typeof mime !== "string" ||
    typeof phone_number_id !== "string" ||
    !/^[0-9]{1,40}$/.test(phone_number_id) ||
    typeof integration_id !== "string" ||
    !UUID.test(integration_id) ||
    typeof secret !== "string" ||
    typeof path !== "string" ||
    !/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(path) ||
    typeof max_bytes !== "number" ||
    !Number.isSafeInteger(max_bytes) ||
    max_bytes < 1
  ) {
    return null;
  }
  return { mediaId: media_id, mime, phoneNumberId: phone_number_id, integrationId: integration_id, secret, path, maxBytes: max_bytes };
}

export function parseMediaRecorded(data: unknown): MediaRecordAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  if (r.status === "not_stored") return typeof r.code === "string" && CODE.test(r.code) ? { status: "not_stored", code: r.code } : null;
  if (r.status === "stored" || r.status === "retry" || r.status === "finished") return { status: r.status };
  return null;
}

/** A type as Meta or Storage writes it: lower case, without parameters. */
export function mediaMime(value: string): string {
  return value.split(";", 1)[0].trim().toLowerCase();
}

/** Runs `work` with an abort signal; past `ms` the signal aborts and the answer is null (review (7)). */
function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ms);
  });
  // a synchronous throw becomes a rejection, so the timer is always cleared below
  const running = Promise.resolve()
    .then(() => work(controller.signal))
    .catch((error: unknown) => {
    if (controller.signal.aborted) return null;
    throw error;
  });
  return Promise.race([running, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function createWhatsAppMediaHandler(deps: {
  provider: WhatsAppCloudProvider;
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, input: MediaRecordInput) => Promise<unknown>;
  upload: (path: string, bytes: Uint8Array, mime: string) => Promise<{ ok: boolean }>;
  openToken: (sealed: { secret: string; integrationId: string; phoneNumberId: string }, organizationId: string) => string | null;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
}): JobHandler {
  // what the record's answer means for the job: kept or ended = done; try again = a failed try; anything else = a failed try
  const finish = async (job: ClaimedJob, input: MediaRecordInput) => {
    const answer = parseMediaRecorded(await deps.record(job, input));
    if (!answer) return { status: "failed" as const, error: "record answered an unexpected shape" };
    if ("refused" in answer) return { status: "failed" as const, error: `refused ${answer.refused}` };
    if (answer.status === "retry") return { status: "failed" as const, error: "media not downloaded yet" };
    return { status: "done" as const };
  };

  return async (job) => {
    const claimed = parseMediaClaim(await deps.claim(job));
    if (!claimed) return { status: "failed", error: "claim answered an unexpected shape" };
    if ("refused" in claimed) {
      // a lease that ran out: the queue hands the job out again; every other refusal already ended the row
      if (claimed.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "done" };
    }

    const token = deps.openToken({ secret: claimed.secret, integrationId: claimed.integrationId, phoneNumberId: claimed.phoneNumberId }, job.organization_id);
    if (token === null) return finish(job, { outcome: "not_stored", code: "provider" });

    let result: CloudMediaResult | null;
    try {
      result = await withTimeout(
        (signal) => deps.provider.downloadMedia(claimed.phoneNumberId, token, claimed.mediaId, claimed.maxBytes, signal),
        deps.timeoutMs ?? WHATSAPP_MEDIA_TIMEOUT_MS,
      );
    } catch {
      result = { ok: false, code: "unavailable" };
    }
    if (result === null || (!result.ok && result.code === "unavailable")) return finish(job, { outcome: "retry" });
    if (!result.ok) {
      const code = result.code === "gone" ? "gone" : result.code === "too_large" ? "size" : "provider";
      return finish(job, { outcome: "not_stored", code });
    }

    const mime = mediaMime(result.mime);
    if (!Object.hasOwn(ALLOWED_TYPES, mime)) return finish(job, { outcome: "not_stored", code: "type" });
    if (result.bytes.length < 1 || result.bytes.length > claimed.maxBytes) return finish(job, { outcome: "not_stored", code: "size" });

    let uploaded: { ok: boolean };
    try {
      const bytes = result.bytes;
      uploaded = (await withTimeout(() => deps.upload(claimed.path, bytes, mime), deps.uploadTimeoutMs ?? WHATSAPP_MEDIA_UPLOAD_TIMEOUT_MS)) ?? { ok: false };
    } catch {
      uploaded = { ok: false };
    }
    // nothing kept at the path: try again (a new path next time; this one goes to the orphan cleanup)
    if (!uploaded.ok) return finish(job, { outcome: "retry" });
    return finish(job, { outcome: "uploaded", size: result.bytes.length, mime });
  };
}
