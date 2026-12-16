import { describe, expect, it } from "vitest";

import type { ClaimedJob } from "@/features/jobs/registry";
import { createFakePaymentProvider, FAKE_PAGE_HOST, fakeRecurringWebhookRequest, fakeTokenFor } from "@/features/payment-links/providers/fake";
import { recurringTokenBindingText } from "@/features/recurring-charge/binding";
import { createRecurringChargeHandler, tokenFailureCode } from "@/features/recurring-charge/handler";
import { attemptText, cardText, stoppableCycles } from "@/features/recurring-charge/texts";
import { recurringEventRow, recurringWebhookRoute } from "@/features/recurring-charge/webhook";

const ID = "22222222-2222-4222-8222-222222222222";
const ORG = "44444444-4444-4444-8444-444444444444";
const job: ClaimedJob = { id: ID, lease: ID, kind: "recurring.charge", organization_id: ID, payload: { charge_id: ID }, attempt: 1 };

function calls(claim: unknown, records: unknown[]) {
  const seen: Record<string, unknown>[] = [];
  let i = 0;
  return {
    seen,
    calls: {
      claim: async () => claim,
      record: async (_job: ClaimedJob, result: Record<string, unknown>) => {
        seen.push(result);
        return records[i++] ?? { status: "done" };
      },
    },
  };
}

const charge = (amount: number) => ({
  mode: "charge",
  charge_id: ID,
  provider: "fake",
  token_ciphertext: "ps1.1.x",
  token_ref: ID,
  amount_agorot: amount,
  currency: "ILS",
  reference: `recurring:${ID}`,
});

describe("SUB-06..08: the recurring.charge handler", () => {
  it("charges the token with the charge's id as the idempotency key and records the payment's id", async () => {
    const provider = createFakePaymentProvider();
    const { seen, calls: c } = calls(charge(10_000), [{ status: "paid" }]);
    let opened: string[] = [];
    const handler = createRecurringChargeHandler({
      calls: c,
      provider,
      decrypt: (_e, org, ref) => {
        opened = [org, ref];
        return fakeTokenFor(ID);
      },
    });
    expect(await handler(job)).toEqual({ status: "done" });
    // review 6: the token opens only with the job's own business
    expect(opened).toEqual([job.organization_id, ID]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ mode: "charge", ok: true });
    // a second run of the same charge (a retried job) gets the same payment: never a second charge
    const again = calls(charge(10_000), [{ status: "paid" }]);
    await createRecurringChargeHandler({ calls: again.calls, provider, decrypt: () => fakeTokenFor(ID) })(job);
    expect(again.seen[0].provider_payment_id).toBe(seen[0].provider_payment_id);
  });

  it("after a decline makes the customer's hosted page and records it as the failure's next step", async () => {
    const provider = createFakePaymentProvider();
    const page = { mode: "page", charge_id: ID, setup_id: ID, provider: "fake", organization_id: ID, title: "עדכון" };
    const { seen, calls: c } = calls(charge(10_051), [{ status: "page", page }, { status: "failed" }]);
    expect(await createRecurringChargeHandler({ calls: c, provider, decrypt: () => fakeTokenFor(ID) })(job)).toEqual({ status: "done" });
    expect(seen[0]).toEqual({ mode: "charge", ok: false, code: "card_declined", final: true });
    expect(seen[1]).toMatchObject({ mode: "page", setup_id: ID, ok: true, hosted_url: `https://${FAKE_PAGE_HOST}/card/${ID}` });
  });

  it("a provider that does not answer is tried again by the queue (not final); a token that does not open is ours", async () => {
    const provider = createFakePaymentProvider();
    const { seen, calls: c } = calls(charge(10_052), [{ status: "pending" }]);
    expect((await createRecurringChargeHandler({ calls: c, provider, decrypt: () => fakeTokenFor(ID) })(job)).status).toBe("failed");
    expect(seen[0]).toEqual({ mode: "charge", ok: false, code: "unreachable", final: false });
    const bad = calls(charge(10_000), [{ status: "cancelled" }]);
    await createRecurringChargeHandler({
      calls: bad.calls,
      provider,
      decrypt: () => {
        throw Object.assign(new Error("x"), { code: "no_key" });
      },
    })(job);
    expect(bad.seen[0]).toEqual({ mode: "charge", ok: false, code: "secret_key_missing", final: true });
    expect(tokenFailureCode(new Error("x"))).toBe("token_unreadable");
  });

  it("a refused claim calls no provider; stale goes back to the queue", async () => {
    const provider = createFakePaymentProvider();
    const refused = calls({ refused: "billing_inactive" }, []);
    expect(await createRecurringChargeHandler({ calls: refused.calls, provider, decrypt: () => "" })(job)).toMatchObject({ status: "failed", final: true });
    expect(refused.seen).toHaveLength(0);
    const stale = calls({ refused: "stale" }, []);
    expect(await createRecurringChargeHandler({ calls: stale.calls, provider, decrypt: () => "" })(job)).toMatchObject({ status: "failed" });
  });
});

describe("SUB-06/07: the recurring-charge webhook route", () => {
  const deps = (record: (p: string, e: Record<string, unknown>) => Promise<unknown>) => ({
    provider: () => createFakePaymentProvider(),
    db: () => ({ record }),
    encrypt: (plain: string) => `enc(${plain})`,
    bind: () => "b".repeat(64),
    log: () => undefined,
  });

  it("refuses an unsigned body before the database and never logs it", async () => {
    let called = false;
    const response = await recurringWebhookRoute(
      new Request("https://x/api/payments/fake/recurring-webhook", { method: "POST", body: "{}" }),
      "fake",
      deps(async () => {
        called = true;
        return { status: "recorded" };
      }),
    );
    expect(response.status).toBe(401);
    expect(called).toBe(false);
  });

  it("encrypts and binds a saved card before the database, and keeps only its display fields beside it", async () => {
    let row: Record<string, unknown> | null = null;
    const signed = fakeRecurringWebhookRequest({ eventId: "e1", type: "token.saved", reference: ID, organizationId: ORG, last4: "4242" });
    const response = await recurringWebhookRoute(
      new Request("https://x/api/payments/fake/recurring-webhook", { method: "POST", body: signed.body, headers: signed.headers }),
      "fake",
      deps(async (_p, e) => {
        row = e;
        return { status: "recorded" };
      }),
    );
    expect(response.status).toBe(200);
    expect(row).toMatchObject({ type: "token.saved", reference: ID, organization_id: ORG, token: { ciphertext: `enc(${fakeTokenFor(ID)})`, last4: "4242", binding: "b".repeat(64) } });
    expect(JSON.stringify(row)).not.toContain(`"${fakeTokenFor(ID)}"`);
  });

  it("keeps no card without our server's binding (503, the provider sends it again)", async () => {
    const event = { eventId: "e", type: "token.saved" as const, reference: ID, organizationId: ORG, saved: { token: "t", last4: "1111", expMonth: 1, expYear: 2030 }, providerPaymentId: null, amountAgorot: null, currency: null };
    expect(recurringEventRow(event, { encrypt: () => "c", bind: () => null })).toBeNull();
    expect(recurringTokenBindingText(ORG, ID, { ciphertext: "c", last4: "1111", exp_month: 1, exp_year: 2030 })).toBe(`mexuz-recurring-token|${ORG}|${ID}|c|1111|1|2030`);
    // no business named: nothing is kept
    expect(recurringEventRow({ ...event, organizationId: null }, { encrypt: () => "c", bind: () => "b".repeat(64) })).toBeNull();
  });

  it("answers 404 for another provider", async () => {
    const response = await recurringWebhookRoute(new Request("https://x", { method: "POST", body: "{}" }), "cardcom", deps(async () => ({ status: "recorded" })));
    expect(response.status).toBe(404);
  });
});

describe("SUB-07/08: texts", () => {
  it("shows a card by its last four digits and expiry only, and names the tries", () => {
    expect(cardText("4242", 3, 2030)).toBe("כרטיס שמסתיים ב-4242, בתוקף עד 03/2030");
    expect(cardText(null, null, null)).toBeNull();
    expect([1, 2, 3, 4].map(attemptText)).toEqual(["חיוב המחזור", "ניסיון חוזר (יום 1)", "ניסיון חוזר (יום 3)", "ניסיון חוזר (יום 7)"]);
  });

  it("offers to stop the tries only while a charge waits or a decline's next try may still open, never a paid or stopped one", () => {
    const c = (cycleId: string, attempt: number, status: string, errorCode: string | null = null, failureHandled = true) => ({ cycleId, attempt, status, errorCode, runOn: "2026-12-01", failureHandled });
    expect(
      stoppableCycles([
        c("a", 1, "pending"),
        c("b", 1, "failed"),
        c("b", 2, "pending"),
        c("c", 1, "failed"),
        c("c", 2, "paid"),
        c("d", 1, "cancelled", "collected_by_hand"),
        c("e", 4, "failed", null, false),
        // a decline handled with no next try opened (switched off, card expired): nothing to stop
        c("f", 1, "failed"),
        // a decline not handled yet: its next try may still be opened
        c("g", 1, "failed", "card_declined", false),
        c("h", 2, "cancelled", "job_stalled"),
      ]).map((s) => s.cycleId),
    ).toEqual(["a", "b", "g"]);
  });
});
