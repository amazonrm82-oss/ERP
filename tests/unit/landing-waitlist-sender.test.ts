import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ClaimedJob } from "@/features/jobs/registry";
import {
  buildWaitlistEmail,
  parseWaitlistComposed,
  WAITLIST_EMAIL_WORDING,
  WAITLIST_STOP_TEXTS,
  waitlistPlanName,
  waitlistStopPagePath,
  waitlistStopSubmitPath,
} from "@/features/landing/waitlist-email";
import { createWaitlistHandler, parseWaitlistClaimed } from "@/features/landing/waitlist-send";
import type { OutgoingMessage, ProviderResult } from "@/features/messaging/providers/types";
import { createResendProvider } from "@/features/messaging/providers/resend";
import { NOT_EMBEDDABLE_PUBLIC_PREFIXES } from "@/lib/csp";

// LND-13's sender (owner (491) א): the one email to an address of the landing page's "notify me" list and its handler.

const TOKEN = "a".repeat(32) + "B".repeat(16) + "_-".repeat(8);
const JOB_ID = "11111111-2222-4333-8444-555555555555";
const LEASE = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const ROW = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const job: ClaimedJob = { id: JOB_ID, lease: LEASE, kind: "waitlist.send", organization_id: "", payload: { waitlist_id: ROW }, attempt: 1 };
const answer = { to: "dana@example.co", plan_key: "business", plan_name: "עסקי", unsubscribe_token: TOKEN };

describe("the fixed text (DRAFT, waitlist-draft-1)", () => {
  it("names the plan, links to the sign-up and the stop page, says it is the only message; nothing else", () => {
    const mail = buildWaitlistEmail({ origin: "https://mexuzsystem.com", planKey: "business", planName: "עסקי", stopToken: TOKEN });
    expect(WAITLIST_EMAIL_WORDING).toBe("waitlist-draft-1");
    expect(mail).not.toBeNull();
    expect(mail?.subject).toBe("פרסומת: המסלול עסקי פתוח עכשיו במקסוז");
    expect(mail?.text).toBe(
      [
        "שלום,",
        "",
        "ביקשתם שנודיע לכם כשהמסלול עסקי במקסוז ייפתח. הוא פתוח עכשיו להרשמה:",
        "https://mexuzsystem.com/signup?plan=business",
        "",
        "זו ההודעה היחידה שנשלח לכם בעניין הזה. אחרי השליחה הכתובת שלכם נמחקת מהרשימה.",
        "",
        "להסרה מהרשימה:",
        `https://mexuzsystem.com/f/waitlist-stop/${TOKEN}`,
        "",
        "מקסוז",
      ].join("\n"),
    );
    expect(mail?.links).toEqual(["https://mexuzsystem.com/signup?plan=business", `https://mexuzsystem.com/f/waitlist-stop/${TOKEN}`]);
    // RFC 8058: the one-click post goes to the route, the text links to the page
    expect(mail?.listUnsubscribe).toBe(`https://mexuzsystem.com/api/forms/waitlist-stop/${TOKEN}`);
    expect(waitlistStopPagePath(TOKEN)).toBe(`/f/waitlist-stop/${TOKEN}`);
    expect(waitlistStopSubmitPath(TOKEN)).toBe(`/api/forms/waitlist-stop/${TOKEN}`);
    expect(mail?.text).not.toContain("dana@example.co");
  });

  it("refuses a malformed origin, plan key or token; a plan name is cleaned and cut", () => {
    expect(buildWaitlistEmail({ origin: "mexuzsystem.com", planKey: "business", planName: "x", stopToken: TOKEN })).toBeNull();
    expect(buildWaitlistEmail({ origin: "https://mexuzsystem.com/", planKey: "business", planName: "x", stopToken: TOKEN })).toBeNull();
    // RVW-145: https only, http only for this machine (the database composers' rule)
    expect(buildWaitlistEmail({ origin: "http://mexuzsystem.com", planKey: "business", planName: "x", stopToken: TOKEN })).toBeNull();
    expect(buildWaitlistEmail({ origin: "http://127.0.0.1:3000", planKey: "business", planName: "x", stopToken: TOKEN })?.listUnsubscribe).toBe(
      `http://127.0.0.1:3000/api/forms/waitlist-stop/${TOKEN}`,
    );
    expect(buildWaitlistEmail({ origin: "https://mexuzsystem.com", planKey: "Bad Key", planName: "x", stopToken: TOKEN })).toBeNull();
    expect(buildWaitlistEmail({ origin: "https://mexuzsystem.com", planKey: "business", planName: "x", stopToken: "short" })).toBeNull();
    expect(waitlistPlanName("  עסקי\u200f\n  פלוס ")).toBe("עסקי פלוס");
    expect(waitlistPlanName("\u202e")).toBe("המסלול");
    expect(Array.from(waitlistPlanName("א".repeat(100)))).toHaveLength(60);
  });

  it("the stop page's texts never promise more than the database does", () => {
    expect(WAITLIST_STOP_TEXTS.intro("עסקי")).toContain("עסקי");
    expect(WAITLIST_STOP_TEXTS.removed).toBe("הכתובת הוסרה מהרשימה.");
    expect(NOT_EMBEDDABLE_PUBLIC_PREFIXES).toContain("/f/waitlist-stop/");
  });
});

describe("the composer's answer and the claim", () => {
  it("parses the composer's two shapes and refuses anything else", () => {
    expect(parseWaitlistComposed(answer)).toEqual({ ok: true, to: "dana@example.co", planKey: "business", planName: "עסקי", stopToken: TOKEN });
    expect(parseWaitlistComposed({ refused: "unsubscribed" })).toEqual({ ok: false, code: "unsubscribed" });
    expect(parseWaitlistComposed({ refused: "Bad Code!" })).toBeNull();
    expect(parseWaitlistComposed({ ...answer, unsubscribe_token: "x" })).toBeNull();
    expect(parseWaitlistComposed({ ...answer, plan_key: "Bad" })).toBeNull();
    expect(parseWaitlistComposed([answer])).toBeNull();
  });

  it("parses the claim's answer (no business) and leaves out anything malformed", () => {
    const good = { id: JOB_ID, lease: LEASE, kind: "waitlist.send", payload: { waitlist_id: ROW }, attempt: 2 };
    expect(parseWaitlistClaimed([good])).toEqual([{ ...good, organization_id: "" }]);
    expect(parseWaitlistClaimed([{ ...good, kind: "message.send" }])).toEqual([]);
    expect(parseWaitlistClaimed([{ ...good, payload: { waitlist_id: ROW, email: "a@b.co" } }])).toEqual([]);
    expect(parseWaitlistClaimed([{ ...good, id: "nope" }])).toEqual([]);
    expect(parseWaitlistClaimed({})).toEqual([]);
  });
});

describe("the handler", () => {
  const provider = (result: ProviderResult, sent: OutgoingMessage[] = []) => ({
    name: "fake",
    channel: "email" as const,
    send: async (m: OutgoingMessage) => (sent.push(m), result),
  });

  it("sends once from Mexuz, without a reply-to, with the one-click unsubscribe; records sent after the provider answered", async () => {
    const sent: OutgoingMessage[] = [];
    const records: unknown[] = [];
    const done = await createWaitlistHandler({
      provider: provider({ ok: true, providerId: "p1" }, sent),
      siteOrigin: () => "https://mexuzsystem.com",
      compose: async () => answer,
      record: async (_job, ok, code) => records.push([ok, code]),
    })(job);
    expect(done).toEqual({ status: "done", receipt: { provider: "fake", providerMessageId: "p1" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ jobId: JOB_ID, organizationId: "", channel: "email", recordType: "waitlist", recordId: ROW });
    expect(sent[0].emailContent).toMatchObject({
      to: "dana@example.co",
      fromName: "מקסוז",
      replyTo: null,
      listUnsubscribe: `https://mexuzsystem.com/api/forms/waitlist-stop/${TOKEN}`,
      attachments: [],
    });
    expect(records).toEqual([[true, null]]);
  });

  it("a refusal or a stale lease sends nothing; a final failure ends the row with its code; a passing one does not", async () => {
    const sent: OutgoingMessage[] = [];
    const records: unknown[] = [];
    const base = { siteOrigin: () => "https://mexuzsystem.com", record: async (_j: ClaimedJob, ok: boolean, code: string | null) => records.push([ok, code]) };
    for (const code of ["unsubscribed", "not_available", "gone", "sent"]) {
      const out = await createWaitlistHandler({ ...base, provider: provider({ ok: true, providerId: "p" }, sent), compose: async () => ({ refused: code }) })(job);
      expect(out).toMatchObject({ status: "failed", final: true, receipt: { provider: null, errorCode: code } });
    }
    const stale = await createWaitlistHandler({ ...base, provider: provider({ ok: true, providerId: "p" }, sent), compose: async () => ({ refused: "stale" }) })(job);
    expect(stale).toEqual({ status: "failed", error: "stale lease" });
    const noSite = await createWaitlistHandler({ ...base, siteOrigin: () => "", provider: provider({ ok: true, providerId: "p" }, sent), compose: async () => answer })(job);
    expect(noSite).toMatchObject({ status: "failed" });
    // RVW-145: an http site address (other than this machine) sends nothing and is tried again
    const insecure = await createWaitlistHandler({ ...base, siteOrigin: () => "http://mexuzsystem.com", provider: provider({ ok: true, providerId: "p" }, sent), compose: async () => answer })(job);
    expect(insecure).toEqual({ status: "failed", error: "site url missing" });
    expect(sent).toHaveLength(0);
    expect(records).toEqual([]);
    const final = await createWaitlistHandler({ ...base, provider: provider({ ok: false, error: "resend http_400", code: "http_400", final: true }), compose: async () => answer })(job);
    expect(final).toMatchObject({ status: "failed", final: true, receipt: { provider: "fake", errorCode: "http_400" } });
    const again = await createWaitlistHandler({ ...base, provider: provider({ ok: false, error: "resend http_429", code: "http_429", final: false }), compose: async () => answer })(job);
    expect(again).toMatchObject({ status: "failed", final: false });
    expect(records).toEqual([[false, "http_400"]]);
  });

  it("through Resend: the List-Unsubscribe and List-Unsubscribe-Post headers, from \"מקסוז\", no reply_to", async () => {
    const bodies: Record<string, unknown>[] = [];
    const resend = createResendProvider(
      { RESEND_API_KEY: "re_test_key", RESEND_FROM: "hello@mexuzsystem.com", NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv,
      {
        fetch: async (_url, init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(JSON.stringify({ id: "re_1" }), { status: 200, headers: { "Content-Type": "application/json" } });
        },
        log: () => undefined,
      },
    );
    expect(resend).not.toBeNull();
    if (!resend) return;
    const out = await createWaitlistHandler({ provider: resend, siteOrigin: () => "https://mexuzsystem.com", compose: async () => answer, record: async () => "sent" })(job);
    expect(out).toMatchObject({ status: "done" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].from).toBe('"מקסוז" <hello@mexuzsystem.com>');
    expect(bodies[0].reply_to).toBeUndefined();
    expect(bodies[0].headers).toEqual({
      "List-Unsubscribe": `<https://mexuzsystem.com/api/forms/waitlist-stop/${TOKEN}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});

describe("the wiring", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
  it("the stop link is a service-key file in the allow-list, never framed, with its path redacted from error lines", () => {
    expect(read("eslint.config.mjs")).toContain('"src/features/landing/waitlist-stop-server.ts"');
    expect(read("next.config.ts")).toContain("waitlist-stop");
    expect(read("src/lib/request-error-log.ts")).toContain('"/f/waitlist-stop/"');
    const server = read("src/features/landing/waitlist-stop-server.ts");
    expect([...server.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual(["landing_waitlist_stop"]);
    expect(server).not.toMatch(/\.from\(|\.storage\b|\.schema\(/);
  });
});
