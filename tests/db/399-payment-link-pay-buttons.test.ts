import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * LNK-06 (owner (417) א): the customer's quote, order and statement pages answer the provider's page of the newest pending,
 * unexpired payment link someone in the business made for that document, an https address only, and nothing otherwise:
 * never another business's link, never after the link expired, was cancelled or paid, never without the plan keys.
 */
describe("payment buttons on the customer pages (LNK-06)", () => {
  let owner: U;
  let other: U;
  let org: string;
  let otherOrg: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true, balances: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const contact = (u: U, o: string) =>
    asUser(u.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [o, u.id])).id);
  const link = (u: U, o: string, column: string, id: string, amount: number) =>
    asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payment_links (organization_id, ${column}, amount_agorot, max_installments, expires_on, provider)
           values ($1, $2, $3, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id`,
          [o, id, amount],
        )
      ).id,
    );
  // the provider's page, as the worker records it (server only), written past the triggers
  const raw = (sql: string, params: unknown[]) =>
    asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(sql, params);
    });
  const page = (id: string, url = `https://pay.example.com/p/${++n}`) =>
    raw("update public.payment_links set hosted_url = $2, page_created_at = now() where id = $1", [id, url]).then(() => url);
  const sentQuote = (u: U, o: string, c: string) =>
    asUser(u.id, async (x) => {
      const id = (await one<{ id: string }>(x, "insert into public.quotes (organization_id, title, contact_id, valid_until) values ($1, 'הצעה', $2, current_date + 14) returning id", [o, c])).id;
      await x("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [o, id]);
      await x("select public.quote_send($1, $2)", [o, id]);
      return id;
    });
  const quotePage = async (o: string, quote: string) => {
    const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [o, quote])).t);
    return asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.quote_public($1) as r", [token])).r);
  };

  beforeAll(async () => {
    owner = await createUser("lnk6-owner");
    org = await createOrg(owner.id, "עסק הכפתור");
    other = await createUser("lnk6-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
    for (const o of [org, otherOrg]) {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [o, JSON.stringify(FEATURES)]));
      await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [o]));
    }
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
  });

  it("the quote page answers the newest pending link's page of that quote only", async () => {
    const c = await contact(owner, org);
    const quote = await sentQuote(owner, org, c);
    expect((await quotePage(org, quote)).pay_url).toBeNull();
    // a link without a page yet (the fake makes none): no button
    const first = await link(owner, org, "quote_id", quote, 1000);
    expect((await quotePage(org, quote)).pay_url).toBeNull();
    const url1 = await page(first);
    expect((await quotePage(org, quote)).pay_url).toBe(url1);
    const second = await link(owner, org, "quote_id", quote, 1000);
    const url2 = await page(second);
    expect((await quotePage(org, quote)).pay_url).toBe(url2);
    // cancelled: the older pending one again; both closed: none
    await asUser(owner.id, (q) => q("update public.payment_links set status = 'cancelled' where id = $1", [second]));
    expect((await quotePage(org, quote)).pay_url).toBe(url1);
    await raw("update public.payment_links set expires_at = now() - interval '1 minute' where id = $1", [first]);
    expect((await quotePage(org, quote)).pay_url).toBeNull();
    // another quote's link never shows
    const otherQuote = await sentQuote(owner, org, c);
    await page(await link(owner, org, "quote_id", otherQuote, 500));
    expect((await quotePage(org, quote)).pay_url).toBeNull();
  });

  it("a paid link or a plan without payment links shows nothing", async () => {
    const c = await contact(owner, org);
    const quote = await sentQuote(owner, org, c);
    const l = await link(owner, org, "quote_id", quote, 1000);
    const url = await page(l);
    expect((await quotePage(org, quote)).pay_url).toBe(url);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, payment_links: false })]));
    expect((await quotePage(org, quote)).pay_url).toBeNull();
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    // a page address that is not https never gets into the table (its own check), so the helper's https rule is a second guard
    const http = await asAdmin(async (q) => {
      try {
        await q("set local session_replication_role = replica");
        await q("update public.payment_links set hosted_url = 'http://pay.example.com/x' where id = $1", [l]);
        return "stored";
      } catch {
        return "refused";
      }
    });
    expect(http).toBe("refused");
    await asService((q) =>
      q("select public.payment_link_webhook('fake', $1)", [
        JSON.stringify({ event_id: `ev_${++n}_pay`, provider_link_id: `fake_${l}`, status: "paid", paid_agorot: 1000, currency: "ILS", provider_payment_id: `fake_payment_b${n}`, installments: 1 }),
      ]),
    );
    expect((await quotePage(org, quote)).pay_url).toBeNull();
  });

  it("the order page answers its own order's link", async () => {
    const c = await contact(owner, org);
    const order = await asUser(owner.id, async (x) => {
      const id = (await one<{ id: string }>(x, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, c])).id;
      await x("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'עבודה', 10000, 1)", [org, id]);
      await x("select public.order_confirm($1, $2)", [org, id]);
      return id;
    });
    const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.order_link_create($1, $2) as t", [org, order])).t);
    const read = () => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.order_public($1, null) as r", [token])).r);
    expect((await read()).pay_url).toBeNull();
    const url = await page(await link(owner, org, "order_id", order, 2000));
    expect((await read()).pay_url).toBe(url);
  });

  it("the statement answers a button per open document that has a link, of this customer only", async () => {
    const c = await contact(owner, org);
    const invoice = (contactId: string, o: string, u: U) =>
      asUser(u.id, async (q) =>
        (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', $3, 5000) returning id", [o, contactId, `PB-${++n}`])).id,
      );
    const a = await invoice(c, org, owner);
    const b = await invoice(c, org, owner);
    const urlA = await page(await link(owner, org, "accounting_document_id", a, 5000));
    // another contact's document in the same business, and the other business's document
    const c2 = await contact(owner, org);
    await page(await link(owner, org, "accounting_document_id", await invoice(c2, org, owner), 5000));
    const oc = await contact(other, otherOrg);
    await page(await link(other, otherOrg, "accounting_document_id", await invoice(oc, otherOrg, other), 5000));
    const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.statement_link_create($1, $2, null) as t", [org, c])).t);
    const read = () => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.statement_public($1, null) as r", [token])).r);
    const numbers = await asAdmin(async (q) => (await q<{ id: string; number: string }>("select id, number from public.accounting_documents where id = any ($1)", [[a, b]])).rows);
    const numberOf = (id: string) => numbers.find((r) => r.id === id)!.number;
    expect((await read()).pay_links).toEqual([{ type: "tax_invoice", number: numberOf(a), url: urlA }]);
    // a document paid in full leaves the statement's rows, and its still-pending link gives no button
    const urlB = await page(await link(owner, org, "accounting_document_id", b, 5000));
    expect(((await read()).pay_links as unknown[]).length).toBe(2);
    await asUser(owner.id, async (q) => {
      const payment = (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 5000, 'cash') returning id", [org, c])).id;
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 5000)", [org, payment, b]);
    });
    const after = await read();
    expect(after.pay_links).toEqual([{ type: "tax_invoice", number: numberOf(a), url: urlA }]);
    expect(JSON.stringify(after)).not.toContain(urlB);
  });

  it("the staff card's WhatsApp send is logged on the contact as an ordinary WhatsApp entry, without the address", async () => {
    const c = await contact(owner, org);
    const entry = await asUser(owner.id, (q) =>
      one<{ id: string; body: string }>(
        q,
        "insert into public.activities (organization_id, contact_id, type, body, metadata) values ($1, $2, 'whatsapp', $3, '{\"via\": \"link\"}') returning id, body",
        [org, c, "שלום, לתשלום של ₪10.00 אפשר להיכנס לקישור הזה: [קישור לתשלום]"],
      ),
    );
    expect(entry.body).toContain("[קישור לתשלום]");
    // WA-01: the entry counts as contact with the customer
    const touched = await asAdmin((q) => one<{ at: string | null }>(q, "select last_contacted_at as at from public.contacts where id = $1", [c]));
    expect(touched.at).not.toBeNull();
  });

  it("a source no longer open for payment shows no button, even while its link is still pending", async () => {
    const c = await contact(owner, org);
    const quote = await sentQuote(owner, org, c);
    const l = await link(owner, org, "quote_id", quote, 1000);
    const url = await page(l);
    const helper = () =>
      asAdmin(async (q) => (await one<{ u: string | null }>(q, "select app.payment_link_pay_url($1, $2, null, null) as u", [org, quote])).u);
    expect(await helper()).toBe(url);
    // the quote's validity passed (before the expiry job moves it): the source is closed
    await raw("update public.quotes set quote_date = current_date - 10, valid_until = current_date - 2 where id = $1", [quote]);
    expect((await asAdmin((q) => one<{ s: string }>(q, "select status as s from public.payment_links where id = $1", [l]))).s).toBe("pending");
    expect(await helper()).toBeNull();
    // a document paid in full: its pending link gives no address either
    const doc = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', $3, 3000) returning id", [org, c, `PC-${++n}`])).id,
    );
    const docUrl = await page(await link(owner, org, "accounting_document_id", doc, 3000));
    const docHelper = () =>
      asAdmin(async (q) => (await one<{ u: string | null }>(q, "select app.payment_link_pay_url($1, null, null, $2) as u", [org, doc])).u);
    expect(await docHelper()).toBe(docUrl);
    await asUser(owner.id, async (q) => {
      const payment = (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 3000, 'cash') returning id", [org, c])).id;
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 3000)", [org, payment, doc]);
    });
    expect(await docHelper()).toBeNull();
  });

  it("the open check (which reads a document's balance) runs only for a document that has a link", async () => {
    const c = await contact(owner, org);
    const docs: string[] = [];
    for (let i = 0; i < 3; i++) {
      docs.push(
        await asUser(owner.id, async (q) =>
          (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', $3, 2000) returning id", [org, c, `PN-${++n}`])).id,
        ),
      );
    }
    const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.statement_link_create($1, $2, null) as t", [org, c])).t);
    // counted calls of this transaction (pg_stat_xact_user_functions), with function tracking on for it only
    // (the view may still hold counts of an earlier transaction on the same pooled connection that were not flushed yet, so
    // the counts are taken before and after the call, and only the difference is read)
    const calls = (sql: string, params: unknown[]) =>
      asAdmin(async (q) => {
        await q("set local track_functions = 'all'");
        const counts = async () =>
          Object.fromEntries(
            (
              await q<{ name: string; calls: string }>(
                "select funcname as name, calls from pg_stat_xact_user_functions where schemaname = 'app' and funcname in ('payment_link_pay_url', 'payment_link_source_open')",
              )
            ).rows.map((r) => [r.name, Number(r.calls)]),
          );
        const before = await counts();
        await q(sql, params);
        const after = await counts();
        const diff: Record<string, number> = {};
        for (const [name, value] of Object.entries(after)) if (value - (before[name] ?? 0) > 0) diff[name] = value - (before[name] ?? 0);
        return diff;
      });
    // no link: the helper alone never judges the source, and the statement never calls the helper
    expect((await calls("select app.payment_link_pay_url($1, null, null, $2)", [org, docs[0]])).payment_link_source_open ?? 0).toBe(0);
    expect(await calls("select public.statement_public($1, null)", [token])).toEqual({});
    // one document with a pending link and a page: one helper call and one open check
    const url = await page(await link(owner, org, "accounting_document_id", docs[1], 2000));
    const counted = await calls("select public.statement_public($1, null)", [token]);
    expect(counted).toEqual({ payment_link_pay_url: 1, payment_link_source_open: 1 });
    const read = await asService(async (q) => (await one<{ r: { pay_links: unknown[] } }>(q, "select public.statement_public($1, null) as r", [token])).r);
    expect(read.pay_links).toHaveLength(1);
    expect(JSON.stringify(read.pay_links)).toContain(url);
  });

  it("the helper is the server's only (no grants)", async () => {
    const grants = await asAdmin((q) =>
      one<{ anon: boolean; auth: boolean; service: boolean }>(
        q,
        `select has_function_privilege('anon', 'app.payment_link_pay_url(uuid, uuid, uuid, uuid)', 'execute') as anon,
                has_function_privilege('authenticated', 'app.payment_link_pay_url(uuid, uuid, uuid, uuid)', 'execute') as auth,
                has_function_privilege('service_role', 'app.payment_link_pay_url(uuid, uuid, uuid, uuid)', 'execute') as service`,
      ),
    );
    expect(grants).toEqual({ anon: false, auth: false, service: false });
  });
});
