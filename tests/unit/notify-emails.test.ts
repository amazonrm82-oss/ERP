import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildNotifyEmail, NOTIFY_EMAIL_KINDS } from "@/features/notify-emails/email";
import { createNotifyEmailHandler, parseNotifyEmailComposed } from "@/features/notify-emails/send-handler";
import { notifyEmailKindsFromForm, notifyEmailKindsFromRow } from "@/features/notify-emails/settings";
import type { MessagingProvider } from "@/features/messaging/providers/types";

const org = "11111111-2222-4333-8444-555555555555";
const rec = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const user = "99999999-7777-4888-8999-aaaaaaaaaaaa";
const composed = {
  to: "a@example.test",
  business_name: "עסק",
  kind: "lead_new",
  record_type: "lead",
  link_path: `/o/${org}/leads/${rec}`,
};

describe("USR-02: the kinds", () => {
  it("mirror app.notify_email_kinds() of the migration", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const file = readdirSync(dir).find((f) => f.endsWith("_notification_emails.sql"))!;
    const sql = readFileSync(join(dir, file), "utf8");
    const m = sql.match(/function app\.notify_email_kinds\(\)[\s\S]*?array\[([^\]]*)\]/)!;
    expect([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])).toEqual([...NOTIFY_EMAIL_KINDS]);
  });

  it("reads the form and the stored row; anything else is off", () => {
    const form = new Map([["notify_email_mention", "on"], ["notify_email_follow", "on"], ["notify_email_lead_new", "x"]]);
    expect(notifyEmailKindsFromForm((n) => form.get(n))).toEqual(["mention"]);
    expect(notifyEmailKindsFromRow(["assigned", "lead_new", "bad"])).toEqual(["lead_new", "assigned"]);
    expect(notifyEmailKindsFromRow(null)).toEqual([]);
  });
});

describe("USR-02: the email", () => {
  it("says what happened and links into the app; never a customer's name or a task's title", () => {
    const e = buildNotifyEmail({ kind: "lead_new", businessName: "עסק", recordType: "lead", link: "https://x.co/o/a" })!;
    expect(e.subject).toBe("ליד חדש בעסק");
    expect(e.text).toContain("https://x.co/o/a");
    expect(e.links).toEqual(["https://x.co/o/a"]);
    expect(buildNotifyEmail({ kind: "mention", businessName: "עסק", recordType: "deal", link: "https://x.co/o/a" })!.text).toContain("עסקה");
    expect(buildNotifyEmail({ kind: "assigned", businessName: "www.evil.com", recordType: "task", link: "https://x.co/o/a" })!.subject).toBe("הוקצתה לכם משימה בהעסק");
    expect(buildNotifyEmail({ kind: "lead_new", businessName: "עסק", recordType: "lead", link: "javascript:x" })).toBeNull();
  });
});

describe("USR-02: the composer's answer and the handler", () => {
  it("accepts only the listed shape and paths of this kind", () => {
    expect(parseNotifyEmailComposed(composed)).toMatchObject({ ok: true, kind: "lead_new" });
    expect(parseNotifyEmailComposed({ refused: "read" })).toEqual({ ok: false, code: "read" });
    expect(parseNotifyEmailComposed({ waiting: "quiet_hours" })).toEqual({ ok: false, waiting: "quiet_hours" });
    expect(parseNotifyEmailComposed({ waiting: "other" })).toBeNull();
    expect(parseNotifyEmailComposed({ ...composed, link_path: "https://evil.com" })).toBeNull();
    expect(parseNotifyEmailComposed({ ...composed, kind: "follow" })).toBeNull();
    expect(parseNotifyEmailComposed({ ...composed, link_path: `/o/${org}/tasks` })).toMatchObject({ ok: true });
  });

  const sent: unknown[] = [];
  const provider = {
    name: "fake",
    send: async (m: unknown) => {
      sent.push(m);
      return { ok: true as const, providerId: "p1" };
    },
  } as unknown as MessagingProvider;
  const job = { id: "j1", lease: "l", kind: "notify.email" as const, organization_id: org, payload: { notification_id: rec, user_id: user }, attempt: 1 };

  it("sends a service email from מקסוז with no reply-to", async () => {
    const handler = createNotifyEmailHandler({ provider, siteOrigin: () => "https://app.test", compose: async () => composed });
    expect(await handler(job)).toMatchObject({ status: "done" });
    expect(sent[0]).toMatchObject({ purpose: "service", emailContent: { to: "a@example.test", fromName: "מקסוז", replyTo: null, listUnsubscribe: null } });
  });

  it("a quiet-hours wait ends the try without a send or a count (the composer handed the job back)", async () => {
    sent.length = 0;
    const waiting = createNotifyEmailHandler({ provider, siteOrigin: () => "https://app.test", compose: async () => ({ waiting: "quiet_hours" }) });
    expect(await waiting(job)).toEqual({ status: "ended", reason: "waiting quiet_hours" });
    expect(sent).toEqual([]);
  });

  it("a refusal is final and sends nothing; a link to another business is refused", async () => {
    sent.length = 0;
    const refused = createNotifyEmailHandler({ provider, siteOrigin: () => "https://app.test", compose: async () => ({ refused: "switch_off" }) });
    expect(await refused(job)).toMatchObject({ status: "failed", final: true });
    const other = createNotifyEmailHandler({
      provider,
      siteOrigin: () => "https://app.test",
      compose: async () => ({ ...composed, link_path: `/o/${rec}/leads/${rec}` }),
    });
    expect(await other(job)).toMatchObject({ status: "failed", final: true });
    expect(sent).toEqual([]);
  });
});
