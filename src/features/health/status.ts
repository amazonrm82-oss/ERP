import { formatDateTime } from "@/lib/format";

// WEB-06 (owner's answer (499) א): a simple public status page of our own, on OPS-05's health check. No history (that would
// need a table): only the latest check and when it ran. A good answer is cached a minute across instances (unstable_cache in
// status-server.ts); a failed one is never put in that cache and is held for 15 seconds in this server instance, so reloads
// during an outage do not call the database each time, and the page still says when it last looked.

export const STATUS_OK_SECONDS = 60;
export const STATUS_FAIL_SECONDS = 15;

export type SystemStatus = { ok: boolean; checkedAt: string };

/**
 * Reads the status through `read` (the cached good answer; it throws or answers ok:false on a failure). A failure is
 * remembered for `failSeconds` from the moment it was seen and answered again without a new read meanwhile.
 */
export function createStatusReader(
  read: () => Promise<SystemStatus>,
  now: () => number = Date.now,
  failSeconds: number = STATUS_FAIL_SECONDS,
): () => Promise<SystemStatus> {
  let failure: { status: SystemStatus; until: number } | null = null;
  return async () => {
    const at = now();
    if (failure && at < failure.until) return failure.status;
    failure = null;
    try {
      const status = await read();
      if (status?.ok === true && isIsoTime(status.checkedAt)) return { ok: true, checkedAt: status.checkedAt };
    } catch {
      // a failed check: answered as a fault below
    }
    const status: SystemStatus = { ok: false, checkedAt: new Date(at).toISOString() };
    failure = { status, until: at + failSeconds * 1000 };
    return status;
  };
}

function isIsoTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

export type StatusView = { tone: "ok" | "down"; title: string; text: string; checkedAt: string; checkedAtIso: string };

/** What the page says for a status: the headline, one line, and the check time in Israel time. */
export function statusView(status: SystemStatus): StatusView {
  const checkedAt = formatDateTime(status.checkedAt);
  const checkedAtIso = status.checkedAt;
  return status.ok
    ? { tone: "ok", title: "המערכת פועלת", text: "האתר והמערכת עונים כרגיל.", checkedAt, checkedAtIso }
    : {
        tone: "down",
        title: "יש תקלה כרגע",
        text: "המערכת לא עונה כרגיל, ואנחנו כבר מטפלים בזה. כדאי לנסות שוב בעוד כמה דקות.",
        checkedAt,
        checkedAtIso,
      };
}
