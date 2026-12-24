import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Owner (826) ב (RVW-130 א): LNK-04's payment webhook events and LNK-07's ended refund requests are kept 7 years, then removed by
 * the pasted app.payment_webhook_events_purge_rows / app.payment_link_refund_requests_purge_rows through their no-op wrappers, run
 * from app.run_old_rows_purge (crm-old-rows-purge). Pending and unrecorded requests are never removed, nor a request whose refund
 * is still active (PAY-08's refund:provider_made guard reads it).
 */
describe("payment webhook events and refund requests are removed after 7 years (owner 826 ב)", () => {
  let owner: U;
  let org: string;
  let other: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

  const payment = async (business: string) => {
    const c = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [business, owner.id])).id,
    );
    return asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 10000, 'cash') returning id", [business, c])).id,
    );
  };
  const refund = async (business: string, p: string, cancelled = false) => {
    const id = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payment_refunds (organization_id, payment_id, amount_agorot, refunded_on, method) values ($1, $2, 1000, current_date + 1, 'cash') returning id", [business, p])).id,
    );
    if (cancelled) await asUser(owner.id, (q) => q("update public.payment_refunds set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [id]));
    return id;
  };
  // a request made `age` ago; ended (finished/closed) `endedAgo` ago, or null when still open
  const request = async (
    business: string,
    status: string,
    age: string,
    endedAgo: string | null,
    opts: { refundId?: string | null; closed?: boolean; paymentId?: string } = {},
  ) => {
    const p = opts.paymentId ?? (await payment(business));
    return asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into app.payment_link_refund_requests
             (organization_id, payment_id, idempotency_key, amount_agorot, provider, status, refund_id, created_at, finished_at, closed_at)
           values ($1, $2, $3, 1000, 'fake', $4, $5, now() - $6::interval,
                   case when $7::interval is null or $8 then null else now() - $7::interval end,
                   case when $7::interval is not null and $8 then now() - $7::interval end)
           returning id`,
          [business, p, randomUUID(), status, opts.refundId ?? null, age, endedAgo, opts.closed ?? false],
        )
      ).id,
    );
  };
  const event = (business: string, age: string) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into app.payment_webhook_events (provider, event_id, organization_id, status, outcome, received_at)
           values ('fake', $1, $2, 'paid', 'recorded', now() - $3::interval) returning event_id as id`,
          [`ev_${randomUUID()}`, business, age],
        )
      ).id,
    );
  const requestsLeft = (ids: string[]) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from app.payment_link_refund_requests where id = any ($1::uuid[])", [ids])).rows.map((r) => r.id).sort());
  const eventsLeft = (ids: string[]) =>
    asAdmin(async (q) => (await q<{ id: string }>("select event_id as id from app.payment_webhook_events where event_id = any ($1::text[])", [ids])).rows.map((r) => r.id).sort());

  beforeAll(async () => {
    owner = await createUser("pwr-owner");
    org = await createOrg(owner.id, "עסק שמירת תשלומים");
    other = await createOrg(owner.id, "עסק שמירת תשלומים 2");
    const features = JSON.stringify({ documents: true, payments: true, payment_links: true });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = any ($1::uuid[])", [[org, other], features]));
  });

  it("the runners are no-ops without the pasted functions", async () => {
    const ev = await event(org, "7 years 1 month");
    const req = await request(org, "failed", "7 years 2 months", "7 years 1 month");
    const n = await asAdmin(async (q) => {
      await q("alter function app.payment_webhook_events_purge_rows(integer) rename to payment_webhook_events_purge_rows_hidden");
      await q("alter function app.payment_link_refund_requests_purge_rows(integer) rename to payment_link_refund_requests_purge_rows_hidden");
      try {
        const a = (await one<{ n: number }>(q, "select app.run_payment_webhook_events_purge() as n")).n;
        const b = (await one<{ n: number }>(q, "select app.run_payment_link_refund_requests_purge() as n")).n;
        return a + b;
      } finally {
        await q("alter function app.payment_webhook_events_purge_rows_hidden(integer) rename to payment_webhook_events_purge_rows");
        await q("alter function app.payment_link_refund_requests_purge_rows_hidden(integer) rename to payment_link_refund_requests_purge_rows");
      }
    });
    expect(n).toBe(0);
    expect(await eventsLeft([ev])).toEqual([ev]);
    expect(await requestsLeft([req])).toEqual([req]);
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await eventsLeft([ev])).toEqual([]);
    expect(await requestsLeft([req])).toEqual([]);
  });

  it("removes webhook events received more than 7 years ago, in any business, never a newer one", async () => {
    const old = await event(org, "7 years 1 day");
    const oldOther = await event(other, "8 years");
    const recent = await event(org, "6 years 11 months");
    const today = await event(other, "1 minute");
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await eventsLeft([old, oldOther, recent, today])).toEqual([recent, today].sort());
  });

  it("removes ended requests 7 years after they ended, never a pending, unrecorded or recently ended one", async () => {
    const failed = await request(org, "failed", "7 years 3 months", "7 years 2 months");
    const released = await request(other, "released", "7 years 3 months", "7 years 1 month", { closed: true });
    const refundedNoRefund = await request(org, "refunded", "7 years 3 months", "7 years 1 month", { refundId: randomUUID() });
    // made long ago, but ended (closed after checking at the provider) only 6 years ago
    const closedLate = await request(org, "released", "9 years", "6 years", { closed: true });
    const pending = await request(org, "pending", "9 years", null);
    const unrecorded = await request(other, "unrecorded", "9 years", "8 years");
    const recent = await request(org, "failed", "6 years 11 months", "6 years 11 months");
    const all = [failed, released, refundedNoRefund, closedLate, pending, unrecorded, recent];
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await requestsLeft(all)).toEqual([closedLate, pending, unrecorded, recent].sort());
    // the payments stay
    const payments = await asAdmin(async (q) =>
      (await one<{ n: number }>(q, "select count(*)::int as n from public.payments where organization_id = any ($1::uuid[])", [[org, other]])).n,
    );
    expect(payments).toBeGreaterThanOrEqual(all.length);
  });

  it("keeps a request whose refund is still active (the provider-made guard reads it), removes one whose refund was cancelled", async () => {
    const p1 = await payment(org);
    const active = await refund(org, p1);
    const p2 = await payment(org);
    const cancelled = await refund(org, p2, true);
    const keep = await request(org, "refunded", "8 years", "8 years", { refundId: active, paymentId: p1 });
    const go = await request(org, "refunded", "8 years", "8 years", { refundId: cancelled, paymentId: p2 });
    await asAdmin((q) => q("select app.run_payment_link_refund_requests_purge()"));
    expect(await requestsLeft([keep, go])).toEqual([keep]);
    // the guard still holds for the kept request's refund
    const e = await asUser(owner.id, (q) => q("update public.payment_refunds set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [active])).catch(
      (err: { hint?: string }) => err,
    );
    expect((e as { hint?: string }).hint).toBe("refund:provider_made");
  });

  it("a request whose payment row is locked is left for a later night", async () => {
    const p = await payment(org);
    const req = await request(org, "failed", "8 years", "8 years", { paymentId: p });
    // another session holds the payment (as a refund path would); the purge skips it
    const n = await asAdmin(async (holder) => {
      await holder("select 1 from public.payments where id = $1 for update", [p]);
      return asAdmin(async (q) => (await one<{ n: number }>(q, "select app.payment_link_refund_requests_purge_rows(100) as n")).n);
    });
    expect(n).toBe(0);
    expect(await requestsLeft([req])).toEqual([req]);
    await asAdmin((q) => q("select app.run_payment_link_refund_requests_purge()"));
    expect(await requestsLeft([req])).toEqual([]);
  });

  it("the functions are executable by no client role, the service key included, and the indexes exist", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ proname: string; granted: boolean }>(
          `select p.proname, (has_function_privilege('service_role', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                   or has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute')) as granted
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname in ('run_payment_webhook_events_purge', 'payment_webhook_events_purge_rows',
                  'run_payment_link_refund_requests_purge', 'payment_link_refund_requests_purge_rows', 'run_old_rows_purge')
            order by p.proname`,
        )
      ).rows,
    );
    expect(rows).toEqual([
      { proname: "payment_link_refund_requests_purge_rows", granted: false },
      { proname: "payment_webhook_events_purge_rows", granted: false },
      { proname: "run_old_rows_purge", granted: false },
      { proname: "run_payment_link_refund_requests_purge", granted: false },
      { proname: "run_payment_webhook_events_purge", granted: false },
    ]);
    const idx = await asAdmin(async (q) =>
      (
        await one<{ n: number }>(
          q,
          "select count(*)::int as n from pg_indexes where schemaname = 'app' and indexname in ('payment_webhook_events_received_idx', 'payment_link_refund_requests_ended_idx')",
        )
      ).n,
    );
    expect(idx).toBe(2);
  });
});
