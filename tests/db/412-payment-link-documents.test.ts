import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * LNK-04 (the document after a paid link): when the business asks for it, a payment recorded by the link webhook opens one
 * issue request for that payment through the person's own path, once per payment, only with a usable provider and the keys;
 * the webhook never fails because of it.
 */
describe("a provider document after a paid payment link (LNK-04)", () => {
  let owner: U, member: U;
  let org: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const setting = (value: string) =>
    run(owner, (q) => q("update public.org_document_settings set payment_link_document = $2 where organization_id = $1", [org, value]));
  const contact = () =>
    run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'לקוח', 'משלם', $2) returning id", [org, owner.id])).id,
    );
  const link = (column: string, id: string, amount: number, by: U = owner) =>
    run(by, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payment_links (organization_id, ${column}, amount_agorot, max_installments, expires_on, provider)
           values ($1, $2, $3, 3, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id`,
          [org, id, amount],
        )
      ).id,
    );
  const hook = (event: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  const paid = (linkId: string, amount: number) => ({
    event_id: `ev_${randomUUID()}`,
    provider_link_id: `fake_${linkId}`,
    status: "paid",
    paid_agorot: amount,
    currency: "ILS",
    provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`,
    installments: 1,
  });
  const requestsOf = (linkId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; requested_by: string | null; requested_by_server: string | null; notify_user_id: string | null; payload: { doc_type: string; payment_ids?: string[]; totals: Record<string, number> }; source: Record<string, string | null> }>(
          "select id, requested_by, requested_by_server, notify_user_id, payload, source from app.invoice_issue_requests where source ->> 'kind' = 'payment_link' and source ->> 'id' = $1",
          [linkId],
        )
      ).rows,
    );
  const paymentOf = async (linkId: string) => (await asAdmin((q) => one<{ p: string }>(q, "select payment_id as p from public.payment_links where id = $1", [linkId]))).p;

  beforeAll(async () => {
    owner = await createUser("lnk04-owner");
    org = await createOrg(owner.id, "עסק הקבלות");
    member = await addMember(org, owner.id, "member", "lnk04-member");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]);
      await q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("update app.settings set value = 'on' where key = 'invoice_provider_fake'");
    });
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
  });

  it("is off by default: a paid link records its payment only, as before", async () => {
    expect(await asAdmin(async (q) => (await one<{ v: string }>(q, "select payment_link_document as v from public.org_document_settings where organization_id = $1", [org])).v)).toBe("none");
    const l = await link("contact_id", await contact(), 4000);
    expect(await hook(paid(l, 4000))).toEqual({ status: "recorded" });
    expect(await requestsOf(l)).toHaveLength(0);
  });

  it("only owners and admins change the setting, to a closed list", async () => {
    expect(await run(member, async (q) => (await q("update public.org_document_settings set payment_link_document = 'receipt' where organization_id = $1", [org])).rowCount)).toBe(0);
    await expect(setting("tax_invoice")).rejects.toThrow();
  });

  it("an invoice-receipt for the payment, once per payment, totals by the database", async () => {
    await setting("invoice_receipt");
    const c = await contact();
    const l = await link("contact_id", c, 11700);
    const event = paid(l, 11700);
    expect(await hook(event)).toEqual({ status: "recorded" });
    const payment = await paymentOf(l);
    const requests = await requestsOf(l);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    // the server's request; the link's maker is only the person to tell
    expect(request).toMatchObject({ requested_by: null, requested_by_server: "payment_link", notify_user_id: owner.id });
    expect(request.payload.doc_type).toBe("tax_invoice_receipt");
    expect(request.payload.payment_ids).toEqual([payment]);
    expect(Number(request.payload.totals.total_agorot)).toBe(11700);
    expect(Number(request.payload.totals.net_agorot) + Number(request.payload.totals.vat_agorot)).toBe(11700);
    expect(request.source.contact_id).toBe(c);
    // the same event again, or the same payment in a new event: nothing more
    expect(await hook(event)).toEqual({ status: "duplicate" });
    expect(await hook({ ...event, event_id: `ev_${randomUUID()}` })).toEqual({ status: "duplicate" });
    expect(await requestsOf(l)).toHaveLength(1);
    // asked again directly, the payment's key answers the same request
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.payment_link_issue_document(l, true) as r from public.payment_links l where l.id = $1", [l])).r)).toBe("requested");
    expect(await requestsOf(l)).toHaveLength(1);
    // no claims are set for it, and the server's mark is cleared after the call
    expect(
      await asAdmin(async (q) => {
        await q("select app.payment_link_issue_document(l, true) from public.payment_links l where l.id = $1", [l]);
        return (await one<{ u: string | null; m: string | null }>(q, "select auth.uid() as u, nullif(current_setting('app.invoice_issue_server', true), '') as m"));
      }),
    ).toEqual({ u: null, m: null });
  });

  it("a link that paid an invoice gets a receipt, its maker the person to tell", async () => {
    const c = await contact();
    const invoice = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', $3, 5000) returning id", [org, c, `LNK04-${++n}`])).id,
    );
    const l = await link("accounting_document_id", invoice, 5000);
    expect(await hook(paid(l, 5000))).toEqual({ status: "recorded" });
    const [request] = await requestsOf(l);
    expect(request.payload.doc_type).toBe("receipt");
    expect(Number(request.payload.totals.total_agorot)).toBe(5000);
    expect(request.notify_user_id).toBe(owner.id);
  });

  it("a receipt when asked for one", async () => {
    await setting("receipt");
    const l = await link("contact_id", await contact(), 2500);
    expect(await hook(paid(l, 2500))).toEqual({ status: "recorded" });
    const [request] = await requestsOf(l);
    expect(request.payload.doc_type).toBe("receipt");
    // the worker's claim takes it: the payment still covers it, the requester is an active member
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_issue_requests where id = $1", [request.id]))).j;
    const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    for (const other of jobs.filter((j) => j.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = jobs.find((j) => j.id === jobId)!;
    const claim = await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
    expect(claim.refused).toBeUndefined();
    expect((claim.payments as unknown[]).length).toBe(1);
    await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [job.id, job.lease]));
  });

  it("asks nothing without a usable provider, the documents key, or a writable business; the payment is still recorded", async () => {
    await setting("invoice_receipt");
    // disconnected
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    try {
      const l = await link("contact_id", await contact(), 1000);
      expect(await hook(paid(l, 1000))).toEqual({ status: "recorded" });
      expect(await requestsOf(l)).toHaveLength(0);
    } finally {
      await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    }
    // a link made, then the documents key gone
    const noDocs = await link("contact_id", await contact(), 1000);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, documents: false })]));
    try {
      expect(await hook(paid(noDocs, 1000))).toEqual({ status: "recorded" });
      expect(await requestsOf(noDocs)).toHaveLength(0);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    }
    // a closed business: the webhook records the payment (LNK-04b), no document is asked
    const closed = await link("contact_id", await contact(), 1000);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await hook(paid(closed, 1000))).toEqual({ status: "recorded" });
      expect(await requestsOf(closed)).toHaveLength(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("a lock not taken in the webhook is kept for the sweep, which opens the request once", async () => {
    await setting("receipt");
    const l = await link("contact_id", await contact(), 1800);
    // another transaction holds the business's issue-cap lock; the webhook's transaction waits at most 200 ms (55P03)
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = asAdmin(async (q) => {
      await q("select pg_advisory_xact_lock(hashtextextended('invoice_issue_cap:' || $1::text || ':payment_link', 0))", [org]);
      locked();
      await held;
    });
    await lockTaken;
    let answer: Record<string, unknown>;
    try {
      answer = await asService(async (q) => {
        await q("set local lock_timeout = '200ms'");
        return (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_webhook('fake', $1) as r", [JSON.stringify(paid(l, 1800))])).r;
      });
    } finally {
      release();
      await holder;
    }
    expect(answer).toEqual({ status: "recorded" });
    expect(await requestsOf(l)).toHaveLength(0);
    const payment = await paymentOf(l);
    const waiting = () =>
      asAdmin((q) => one<{ tries: number; done: boolean; outcome: string | null }>(q, "select tries, done_at is not null as done, outcome from app.payment_link_document_retries where payment_id = $1", [payment]));
    expect(await waiting()).toEqual({ tries: 0, done: false, outcome: null });
    // not due yet: the sweep leaves it
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect((await waiting()).done).toBe(false);
    // due: the sweep opens the request, once
    await asAdmin((q) => q("update app.payment_link_document_retries set next_at = now() - interval '1 minute' where payment_id = $1", [payment]));
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await waiting()).toEqual({ tries: 1, done: true, outcome: "requested" });
    expect(await requestsOf(l)).toHaveLength(1);
    await asAdmin((q) => q("update app.payment_link_document_retries set next_at = now() - interval '1 minute', done_at = null where payment_id = $1", [payment]));
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await requestsOf(l)).toHaveLength(1);
    await setting("invoice_receipt");
  });

  it("the sweep stops for a cancelled payment or a cancelled business and waits while the business cannot write (rows kept, marked done)", async () => {
    await setting("receipt");
    const keep = async (linkId: string) => {
      const payment = await paymentOf(linkId);
      await asAdmin((q) =>
        q("insert into app.payment_link_document_retries (organization_id, payment_id, link_id, next_at) values ($1, $2, $3, now() - interval '1 minute')", [org, payment, linkId]),
      );
      return payment;
    };
    const row = (payment: string) =>
      asAdmin((q) => one<{ done: boolean; outcome: string | null }>(q, "select done_at is not null as done, outcome from app.payment_link_document_retries where payment_id = $1", [payment]));
    // made while the provider was disconnected (no request), then the payment cancelled
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    const cancelled = await link("contact_id", await contact(), 1200);
    const closed = await link("contact_id", await contact(), 1300);
    try {
      await hook(paid(cancelled, 1200));
      await hook(paid(closed, 1300));
    } finally {
      await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    }

    const p1 = await keep(cancelled);
    expect(await run(owner, async (q) => (await q("update public.payments set status = 'cancelled', cancel_reason = 'בדיקה' where id = $1", [p1])).rowCount)).toBe(1);
    expect(await asAdmin((q) => one<{ s: string }>(q, "select status as s from public.payments where id = $1", [p1]))).toEqual({ s: 'cancelled' });
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await row(p1)).toEqual({ done: true, outcome: "off" });
    expect(await requestsOf(cancelled)).toHaveLength(0);
    // a business that cannot write for now: the row keeps waiting
    const p2 = await keep(closed);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      await asAdmin((q) => q("select app.retry_server_documents()"));
      expect(await row(p2)).toEqual({ done: false, outcome: null });
      // a cancelled business: it ends
      await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
      await asAdmin((q) => q("update app.payment_link_document_retries set next_at = now() - interval '1 minute' where payment_id = $1", [p2]));
      await asAdmin((q) => q("select app.retry_server_documents()"));
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    expect(await row(p2)).toEqual({ done: true, outcome: "off" });
    expect(await requestsOf(closed)).toHaveLength(0);
    // done rows are not tried again
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await requestsOf(closed)).toHaveLength(0);
    await setting("invoice_receipt");
  });

  it("a cap refusal waits, then the sweep opens the request; a refusal found by the sweep goes into one summary", async () => {
    await setting("receipt");
    await asAdmin((q) =>
      q(
        "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, requested_by_server, provider, source, payload, status) select $1, gen_random_uuid(), null, 'payment_link', 'fake', '{}'::jsonb, '{}'::jsonb, 'failed' from generate_series(1, app.invoice_issue_server_hourly_cap('payment_link'))",
        [org],
      ),
    );
    const l = await link("contact_id", await contact(), 2200);
    const exempt = await link("contact_id", await contact(), 2300);
    expect(await hook(paid(l, 2200))).toEqual({ status: "recorded" });
    expect(await hook(paid(exempt, 2300))).toEqual({ status: "recorded" });
    expect(await requestsOf(l)).toHaveLength(0);
    const payment = await paymentOf(l);
    const exemptPayment = await paymentOf(exempt);
    const row = (p: string) => asAdmin((q) => one<{ done: boolean; outcome: string | null }>(q, "select done_at is not null as done, outcome from app.payment_link_document_retries where payment_id = $1", [p]));
    expect(await row(payment)).toEqual({ done: false, outcome: null });
    await asAdmin((q) => q("update app.invoice_issue_requests set created_at = now() - interval '2 days' where organization_id = $1 and source = '{}'::jsonb", [org]));
    await asAdmin((q) => q("update app.payment_link_document_retries set next_at = now() - interval '1 minute' where payment_id = any($1::uuid[])", [[payment, exemptPayment]]));
    // the second one meets a refusal at the sweep (an invoice-receipt in a business that charges no VAT): no notice of its own
    await setting("invoice_receipt");
    await run(owner, (q) => q("update public.org_document_settings set vat_status = 'exempt' where organization_id = $1", [org]));
    const summaries = () => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'לא נפתחו בקשות להפקת מסמכים לתשלומים בקישור'", [org, owner.id]));
    const perPayment = () => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'לא נפתחה בקשה להפקת מסמך לתשלום בקישור'", [org]));
    const [s0, p0] = [await summaries(), await perPayment()];
    try {
      await asAdmin((q) => q("select app.retry_server_documents()"));
    } finally {
      await run(owner, (q) => q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org]));
    }
    expect(await row(exemptPayment)).toEqual({ done: true, outcome: "not_made" });
    expect(await summaries()).toBe(s0 + 1);
    expect(await perPayment()).toBe(p0);
    // the first, asked again with the receipt setting: opened
    await setting("receipt");
    await asAdmin((q) => q("update app.payment_link_document_retries set done_at = null, outcome = null, next_at = now() - interval '1 minute' where payment_id = $1", [payment]));
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await row(payment)).toEqual({ done: true, outcome: "requested" });
    expect(await requestsOf(l)).toHaveLength(1);
    await setting("invoice_receipt");
  });

  it("a request that cannot be opened never fails the webhook and tells the maker", async () => {
    // a business that charges no VAT issues no tax invoice-receipt
    await run(owner, (q) => q("update public.org_document_settings set vat_status = 'exempt' where organization_id = $1", [org]));
    try {
      const l = await link("contact_id", await contact(), 3000);
      expect(await hook(paid(l, 3000))).toEqual({ status: "recorded" });
      expect(await requestsOf(l)).toHaveLength(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.payments where id = (select payment_id from public.payment_links where id = $1) and status = 'confirmed'", [l]))).toBe(1);
      expect(
        await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'לא נפתחה בקשה להפקת מסמך לתשלום בקישור'", [org, owner.id])),
      ).toBeGreaterThanOrEqual(1);
    } finally {
      await run(owner, (q) => q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org]));
    }
  });
});
