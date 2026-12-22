import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-130 (ב): a quote's or an order's room for a new payment link also subtracts the money already paid on it outside links
 * (a recorded or confirmed payment naming the order, or an advance for the quote or the order, at its amount less active
 * refunds). A payment a link made is counted once, through its paid link.
 */
describe("payment link room on a quote or an order (RVW-130)", () => {
  let owner: U;
  let org: string;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const contact = () =>
    run(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, owner.id])).id);
  const link = (column: string, id: string, amount: number) =>
    run(async (q) =>
      one<{ id: string; status: string }>(
        q,
        `insert into public.payment_links (organization_id, ${column}, amount_agorot, expires_on, provider)
         values ($1, $2, $3, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id, status`,
        [org, id, amount],
      ),
    );
  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };
  const numberedOrder = async (contactId: string) =>
    run(async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, contactId])).id;
      await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'עבודה', 10000, 1)", [org, id]);
      await q("select public.order_confirm($1, $2)", [org, id]);
      return id;
    });
  const sentQuote = async (contactId: string) =>
    run(async (q) => {
      const id = (
        await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, contact_id, valid_until) values ($1, 'הצעה', $2, current_date + 14) returning id", [org, contactId])
      ).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [org, id]);
      await q("select public.quote_send($1, $2)", [org, id]);
      return id;
    });
  // a payment recorded by hand (cash, recorded)
  const payment = (contactId: string, amount: number, extra: Record<string, string | boolean>) =>
    run(async (q) => {
      const cols = Object.keys(extra);
      const vals = Object.values(extra);
      const sql = `insert into public.payments (organization_id, contact_id, amount_agorot, method${cols.map((c) => `, ${c}`).join("")})
                   values ($1, $2, $3, 'cash'${cols.map((_, i) => `, $${i + 4}`).join("")}) returning id`;
      return (await one<{ id: string }>(q, sql, [org, contactId, amount, ...vals])).id;
    });
  const refund = (paymentId: string, amount: number) =>
    run(async (q) => (await one<{ id: string }>(q, "insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, $3, 'cash') returning id", [org, paymentId, amount])).id);
  const hook = (linkId: string, amount: number) =>
    asService(async (q) =>
      (
        await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_webhook('fake', $1) as r", [
          JSON.stringify({
            event_id: `ev_${randomUUID()}`,
            provider_link_id: `fake_${linkId}`,
            status: "paid",
            paid_agorot: amount,
            currency: "ILS",
            provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`,
            installments: 1,
          }),
        ])
      ).r,
    );

  beforeAll(async () => {
    owner = await createUser("lnkroom-owner");
    org = await createOrg(owner.id, "עסק מקום בקישור");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
  });

  it("an order paid in part by hand takes a link only up to what remains", async () => {
    const c = await contact();
    const o = await numberedOrder(c); // 11800 with VAT
    await payment(c, 5000, { order_id: o });
    expect(await hint(link("order_id", o, 6801))).toBe("payment_link:over");
    expect((await link("order_id", o, 6800)).status).toBe("pending");
    expect(await hint(link("order_id", o, 1))).toBe("payment_link:over");
  });

  it("an advance for the order counts once, also when it names the order twice", async () => {
    const c = await contact();
    const o = await numberedOrder(c);
    await payment(c, 3000, { order_id: o, is_advance: true, advance_order_id: o });
    await payment(c, 1000, { is_advance: true, advance_order_id: o });
    expect(await hint(link("order_id", o, 7801))).toBe("payment_link:over");
    expect((await link("order_id", o, 7800)).status).toBe("pending");
  });

  it("a refund gives its part of the room back; a cancelled or failed payment counts nothing", async () => {
    const c = await contact();
    const o = await numberedOrder(c);
    const p = await payment(c, 5000, { order_id: o });
    await refund(p, 2000);
    expect(await hint(link("order_id", o, 8801))).toBe("payment_link:over");
    // a refund in full (status refunded) gives back everything
    const c2 = await contact();
    const o2 = await numberedOrder(c2);
    const p2 = await payment(c2, 4000, { order_id: o2 });
    await refund(p2, 4000);
    const failed = await payment(c2, 3000, { order_id: o2 });
    await run((q) => q("update public.payments set status = 'failed' where id = $1", [failed]));
    expect((await link("order_id", o2, 11800)).status).toBe("pending");
    // and the first order still takes exactly what remains
    expect((await link("order_id", o, 8800)).status).toBe("pending");
  });

  it("a payment a link made is counted once, through its paid link", async () => {
    const c = await contact();
    const o = await numberedOrder(c);
    const l = await link("order_id", o, 4000);
    expect(await hook(l.id, 4000)).toEqual({ status: "recorded" });
    const made = await asAdmin(async (q) =>
      one<{ n: number }>(q, "select count(*)::int as n from public.payments p join public.payment_links l on l.payment_id = p.id where l.id = $1 and p.order_id = $2", [l.id, o]),
    );
    expect(made.n).toBe(1);
    // 11800 - 4000 (the paid link) = 7800 left, not 3800
    expect(await hint(link("order_id", o, 7801))).toBe("payment_link:over");
    expect((await link("order_id", o, 7800)).status).toBe("pending");
  });

  it("a quote's advances recorded by hand count against its room", async () => {
    const c = await contact();
    const q = await sentQuote(c); // 11800 with VAT
    const p = await payment(c, 6000, { is_advance: true, advance_quote_id: q });
    expect(await hint(link("quote_id", q, 5801))).toBe("payment_link:over");
    await refund(p, 1000);
    expect(await hint(link("quote_id", q, 6801))).toBe("payment_link:over");
    expect((await link("quote_id", q, 6800)).status).toBe("pending");
    // a link-made advance on the quote is counted once too
    const c2 = await contact();
    const q2 = await sentQuote(c2);
    const l = await link("quote_id", q2, 2000);
    expect(await hook(l.id, 2000)).toEqual({ status: "recorded" });
    expect(await hint(link("quote_id", q2, 9801))).toBe("payment_link:over");
    expect((await link("quote_id", q2, 9800)).status).toBe("pending");
  });

  it("QUO-19: an order made from a quote subtracts the deposit paid on that quote, by a link and by hand, once each", async () => {
    const c = await contact();
    const q = await sentQuote(c); // 11800 with VAT
    const l = await link("quote_id", q, 2000);
    expect(await hook(l.id, 2000)).toEqual({ status: "recorded" });
    await payment(c, 1000, { is_advance: true, advance_quote_id: q, status: "confirmed" });
    await asAdmin((x) => x("update public.quotes set status = 'accepted' where id = $1", [q]));
    const o = await run(async (x) => (await one<{ id: string }>(x, "select public.order_from_quote($1, $2) as id", [org, q])).id);
    // a payment naming both the order and the quote counts once
    await payment(c, 500, { is_advance: true, advance_quote_id: q, order_id: o });
    // 11800 - 2000 (paid link) - 1000 - 500 = 8300
    expect(await hint(link("order_id", o, 8301))).toBe("payment_link:over");
    expect((await link("order_id", o, 8300)).status).toBe("pending");
  });

  it("a quote's other versions: their advances and paid links count against the newest version", async () => {
    const c = await contact();
    const q1 = await sentQuote(c);
    const l = await link("quote_id", q1, 1000);
    expect(await hook(l.id, 1000)).toEqual({ status: "recorded" });
    await payment(c, 3000, { is_advance: true, advance_quote_id: q1 });
    const q2 = await run(async (x) => (await one<{ id: string }>(x, "select public.quote_new_version($1, $2) as id", [org, q1])).id);
    await run((x) => x("select public.quote_send($1, $2)", [org, q2]));
    // 11800 - 1000 (q1's paid link) - 3000 (q1's advance) = 7800
    expect(await hint(link("quote_id", q2, 7801))).toBe("payment_link:over");
    expect((await link("quote_id", q2, 7800)).status).toBe("pending");
  });

  it("a payment of another business that names the same order id never counts", async () => {
    const c = await contact();
    const o = await numberedOrder(c);
    const stranger = await createUser("lnkroom-stranger");
    const org2 = await createOrg(stranger.id, "עסק אחר");
    await asAdmin(async (x) => {
      const c2 = (await one<{ id: string }>(x, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [org2])).id;
      // the composite FK would refuse it; written past the triggers to prove the business filter itself
      await x("set local session_replication_role = replica");
      await x("insert into public.payments (organization_id, contact_id, amount_agorot, method, status, order_id) values ($1, $2, 9000, 'cash', 'confirmed', $3)", [org2, c2, o]);
    });
    expect((await link("order_id", o, 11800)).status).toBe("pending");
  });
});
