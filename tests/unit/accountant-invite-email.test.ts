import { describe, expect, it } from "vitest";

import { buildAccountantInviteEmail } from "@/features/accountant/invite-email";
import { createAccountantInviteHandler, parseAccountantInviteComposed } from "@/features/accountant/invite-send-handler";
import { parseAccountantFileAnswer, parseAccountantFileTicket } from "@/features/accountant/model";

// CHN-03 (owner (828) ב, (829) ב): the invitation email's fixed text and handler, and the file download's two answers.

const ORG = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";

describe("the accountant invitation email", () => {
  it("names the business, the end day and the link to the accountant's area; no token", () => {
    const email = buildAccountantInviteEmail({ businessName: "חשבונות בע\"מ", expiresAt: "2026-12-31T10:00:00Z", link: "https://mexuzsystem.com/accountant" });
    expect(email?.subject).toBe("הזמנה לגישת רואה חשבון לחשבונות בע\"מ במקסוז");
    expect(email?.text).toContain("https://mexuzsystem.com/accountant");
    expect(email?.text).toContain("31 בדצמבר 2026");
    expect(email?.text).toContain("אימות דו-שלבי");
    expect(email?.links).toEqual(["https://mexuzsystem.com/accountant"]);
    expect(buildAccountantInviteEmail({ businessName: "העסק", expiresAt: "2026-12-31T10:00:00Z", link: "https://x.test/accountant" })?.subject).toBe("הזמנה לגישת רואה חשבון במקסוז");
    expect(buildAccountantInviteEmail({ businessName: "x", expiresAt: "not a day", link: "https://x.test/accountant" })).toBeNull();
  });

  it("reads only the composer's three fields, or a refusal", () => {
    expect(parseAccountantInviteComposed({ to: "a@b.co", business_name: "x", expires_at: "2026-12-31T00:00:00Z" })).toEqual({ ok: true, to: "a@b.co", businessName: "x", expiresAt: "2026-12-31T00:00:00Z" });
    expect(parseAccountantInviteComposed({ refused: "not_pending" })).toEqual({ ok: false, code: "not_pending" });
    expect(parseAccountantInviteComposed({ refused: "Bad Code!" })).toBeNull();
    expect(parseAccountantInviteComposed({ to: "a@b.co" })).toBeNull();
  });

  it("a refusal sends nothing and ends the job; a stale lease is tried again", async () => {
    const sent: unknown[] = [];
    const provider = { name: "fake", send: async (m: unknown) => (sent.push(m), { ok: true as const, providerId: "p1" }) };
    const job = { id: "j", lease: "l", kind: "accountant.invite", organization_id: ORG, payload: { access_id: FILE, requested_by: FILE }, attempt: 1 };
    const make = (answer: unknown) => createAccountantInviteHandler({ compose: async () => answer, provider: provider as never, siteOrigin: () => "https://mexuzsystem.com" });
    expect(await make({ refused: "inviter_gone" })(job as never)).toMatchObject({ status: "failed", final: true });
    expect(await make({ refused: "stale" })(job as never)).toMatchObject({ status: "failed", error: "stale lease" });
    expect(sent).toHaveLength(0);
    expect(await make({ to: "a@b.co", business_name: "עסק", expires_at: "2026-12-31T00:00:00Z" })(job as never)).toMatchObject({ status: "done" });
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).toContain("https://mexuzsystem.com/accountant");
  });
});

describe("the accountant's file download answers", () => {
  it("a ticket, a refusal or not found", () => {
    expect(parseAccountantFileTicket({ allowed: false, reason: "mfa" })).toEqual({ kind: "refused", reason: "mfa" });
    expect(parseAccountantFileTicket({ allowed: true, found: false })).toEqual({ kind: "not_found" });
    expect(parseAccountantFileTicket({ allowed: true, found: true, ticket: "a".repeat(64) })).toEqual({ kind: "ticket", ticket: "a".repeat(64) });
    expect(parseAccountantFileTicket({ allowed: true, found: true, ticket: "short" })).toBeNull();
  });

  it("only a path of this business is signed", () => {
    const good = { path: `${ORG}/${FILE}`, name: "a.pdf", mime_type: "application/pdf", sha256: null };
    expect(parseAccountantFileAnswer(good, ORG)).toEqual({ path: `${ORG}/${FILE}`, name: "a.pdf", mimeType: "application/pdf", sha256: null });
    expect(parseAccountantFileAnswer({ ...good, path: `${FILE}/${FILE}` }, ORG)).toBeNull();
    expect(parseAccountantFileAnswer({ ...good, path: `${ORG}/../x` }, ORG)).toBeNull();
    expect(parseAccountantFileAnswer(null, ORG)).toBeNull();
  });
});
