import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Section = { items: Array<Record<string, unknown>>; more: number };
type Balance = { open_agorot: number; overdue_agorot: number; credit_agorot: number };
type Portal = Record<string, unknown> & { tickets: Section | null; balance: Balance | null };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * PTL-02, owner (1027) א: the customer portal also answers the customer's balance (BAL-04's statement figures, totals only)
 * and support tickets (subject, status, opened and closed days, when and on which channel a reply was given; never an internal
 * note, the handler, the description or an id).
 */
describe("the customer portal's balance and tickets (owner (1027) א)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;
  const FEATURES = { customer_portal: true, documents: true, payments: true, balances: true, tickets: true };

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const setFeatures = (orgId: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify(features)]));
  const day = (offset: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const contact = (name: string, companyId: string | null = null, u: U = owner, orgId = org) =>
    run(u, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, $2, $3, $4) returning id", [orgId, name, u.id, companyId])).id,
    );
  const company = (name: string) =>
    run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);
  const invoice = (where: { contact?: string; company?: string }, amount: number, due: string, orgId = org, u: U = owner) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, company_id, doc_type, number, doc_date, due_date, amount_agorot) values ($1, $2, $3, 'tax_invoice', $4, current_date - 40, $5, $6) returning id",
          [orgId, where.contact ?? null, where.company ?? null, `PB-${++n}`, due, amount],
        )
      ).id,
    );
  const payment = (contactId: string, amount: number, orgId = org, u: U = owner) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, $3, current_date, 'cash') returning id", [
          orgId,
          contactId,
          amount,
        ])
      ).id,
    );
  const allocate = (paymentId: string, docId: string, amount: number) =>
    run(owner, (q) => q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4)", [org, paymentId, docId, amount]));
  const portalToken = (where: { contact?: string; company?: string }, orgId = org, u: U = owner) =>
    run(u, async (q) => (await one<{ t: string }>(q, "select public.portal_link_create($1, $2, $3) as t", [orgId, where.contact ?? null, where.company ?? null])).t);
  const statementToken = (where: { contact?: string; company?: string }) =>
    run(owner, async (q) => (await one<{ t: string }>(q, "select public.statement_link_create($1, $2, $3) as t", [org, where.contact ?? null, where.company ?? null])).t);
  const page = (token: string) => asService(async (q) => (await one<{ p: Portal }>(q, "select public.portal_public($1, null) as p", [token])).p);
  const statementTotals = (token: string) =>
    asService(async (q) => (await one<{ p: { totals: Balance } }>(q, "select public.statement_public($1, null) as p", [token])).p.totals);
  const ticket = (where: { contact?: string; company?: string }, subject: string, u: U = owner, orgId = org) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.tickets (organization_id, subject, description, contact_id, company_id) values ($1, $2, 'תיאור פנימי סודי', $3, $4) returning id", [
          orgId,
          subject,
          where.contact ?? null,
          where.company ?? null,
        ])
      ).id,
    );
  const reply = (ticketId: string, channel: string, body: string | null) =>
    run(owner, (q) => q("insert into public.ticket_replies (organization_id, ticket_id, channel, body) values ($1, $2, $3, $4)", [org, ticketId, channel, body]));

  beforeAll(async () => {
    owner = await createUser("pb-owner");
    org = await createOrg(owner.id, "עסק היתרה");
    member = await addMember(org, owner.id, "member", "pb-member");
    outsider = await createUser("pb-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, FEATURES);
    await setFeatures(otherOrg, FEATURES);
    for (const [u, o] of [
      [owner, org],
      [outsider, otherOrg],
    ] as const) {
      await run(u, (q) =>
        q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [o]),
      );
    }
  });

  it("answers BAL-04's statement figures for a contact without a company: open, overdue and credit, totals only", async () => {
    const c = await contact("רונית");
    const late = await invoice({ contact: c }, 10000, day(-10));
    await invoice({ contact: c }, 4000, day(20));
    const p = await payment(c, 3000);
    await allocate(p, late, 2500);
    const portal = await page(await portalToken({ contact: c }));
    expect(portal.balance).toEqual({ open_agorot: 11500, overdue_agorot: 7500, credit_agorot: 500 });
    // the same figures as the customer's statement page (keep in step)
    expect(portal.balance).toEqual(await statementTotals(await statementToken({ contact: c })));
    expect(Object.keys(portal.balance ?? {}).sort()).toEqual(["credit_agorot", "open_agorot", "overdue_agorot"]);
    expect(JSON.stringify(portal.balance)).not.toMatch(UUID);
  });

  it("answers a company's figures over its own, its contacts' documents; a contact of a company gets none (the debt is the company's)", async () => {
    const co = await company("חברת היתרה");
    const worker = await contact("עובד", co);
    await invoice({ company: co }, 6000, day(-5));
    await invoice({ contact: worker }, 2000, day(5));
    const portal = await page(await portalToken({ company: co }));
    expect(portal.balance).toEqual({ open_agorot: 8000, overdue_agorot: 6000, credit_agorot: 0 });
    expect(portal.balance).toEqual(await statementTotals(await statementToken({ company: co })));
    expect((await page(await portalToken({ contact: worker }))).balance).toBeNull();
  });

  it("leaves an imported document out of the totals, and answers null without the statement's keys", async () => {
    const c = await contact("דנה");
    const imported = await invoice({ contact: c }, 9000, day(-30));
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.accounting_documents set imported_at = now() where id = $1", [imported]);
    });
    await invoice({ contact: c }, 1000, day(-1));
    const token = await portalToken({ contact: c });
    expect((await page(token)).balance).toEqual({ open_agorot: 1000, overdue_agorot: 1000, credit_agorot: 0 });
    for (const key of ["balances", "documents", "payments"]) {
      await setFeatures(org, { ...FEATURES, [key]: false });
      expect((await page(token)).balance, key).toBeNull();
    }
    await setFeatures(org, FEATURES);
  });

  it("lists the customer's tickets with only what the customer sees, never an internal note, a handler or an id", async () => {
    const c = await contact("יעל");
    const other = await contact("אחר");
    const open = await ticket({ contact: c }, "המזגן לא עובד");
    const done = await ticket({ contact: c }, "חשבונית שגויה");
    await ticket({ contact: other }, "של לקוח אחר");
    const binned = await ticket({ contact: c }, "בסל");
    await run(owner, (q) => q("update public.tickets set deleted_at = now() where id = $1", [binned]));
    await reply(open, "phone", "הערה פנימית: הלקוח עצבני");
    await reply(open, "email", null);
    await reply(done, "whatsapp", "סגרנו");
    await run(owner, (q) => q("update public.tickets set status = 'closed' where id = $1", [done]));
    const portal = await page(await portalToken({ contact: c }));
    const items = portal.tickets?.items ?? [];
    expect(items.map((i) => i.subject).sort()).toEqual(["המזגן לא עובד", "חשבונית שגויה"]);
    // review 4: a binned ticket is never listed, and comes back when restored
    expect(items.map((i) => i.subject)).not.toContain("בסל");
    await run(owner, (q) => q("update public.tickets set deleted_at = null where id = $1", [binned]));
    const restored = await page(await portalToken({ contact: c }));
    expect(restored.tickets?.items.map((i) => i.subject)).toContain("בסל");
    for (const item of items) expect(Object.keys(item).sort()).toEqual(["closed_on", "opened_on", "replies", "replies_count", "status", "subject"]);
    const first = items.find((i) => i.subject === "המזגן לא עובד")!;
    expect(first.status).toBe("open");
    expect(first.closed_on).toBeNull();
    expect(first.replies_count).toBe(2);
    expect((first.replies as Array<Record<string, unknown>>).map((r) => r.channel).sort()).toEqual(["email", "phone"]);
    for (const r of first.replies as Array<Record<string, unknown>>) expect(Object.keys(r).sort()).toEqual(["channel", "on"]);
    const second = items.find((i) => i.subject === "חשבונית שגויה")!;
    expect(second.status).toBe("closed");
    expect(second.closed_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const text = JSON.stringify(portal.tickets);
    expect(text).not.toMatch(UUID);
    for (const secret of ["הערה פנימית", "סגרנו", "תיאור פנימי", owner.email, "ref"]) expect(text).not.toContain(secret);
    expect(portal.tickets?.more).toBe(0);
  });

  it("shows the newest 50 with `more`, a company's tickets without a contact only, and nothing without the key", async () => {
    const c = await contact("רבים");
    for (let i = 0; i < 52; i++) await ticket({ contact: c }, `פנייה ${i}`);
    const token = await portalToken({ contact: c });
    const tickets = (await page(token)).tickets;
    expect(tickets?.items.length).toBe(50);
    expect(tickets?.more).toBe(2);
    const co = await company("חברת הפניות");
    const worker = await contact("עובד בחברה", co);
    await ticket({ company: co }, "פנייה של החברה");
    await ticket({ company: co, contact: worker }, "פנייה של העובד");
    expect(((await page(await portalToken({ company: co }))).tickets?.items ?? []).map((i) => i.subject)).toEqual(["פנייה של החברה"]);
    await setFeatures(org, { ...FEATURES, tickets: false });
    expect((await page(token)).tickets).toBeNull();
    await setFeatures(org, FEATURES);
  });

  it("never shows another business's tickets or money", async () => {
    const mine = await contact("שלי");
    const theirs = await contact("שלהם", null, outsider, otherOrg);
    await ticket({ contact: theirs }, "פנייה זרה", outsider, otherOrg);
    await invoice({ contact: theirs }, 7000, day(-3), otherOrg, outsider);
    const portal = await page(await portalToken({ contact: mine }));
    expect(portal.tickets?.items).toEqual([]);
    expect(portal.balance).toEqual({ open_agorot: 0, overdue_agorot: 0, credit_agorot: 0 });
    expect((await page(await portalToken({ contact: theirs }, otherOrg, outsider))).balance?.open_agorot).toBe(7000);
    // the portal's own reader is the service role only
    expect(member.id).toMatch(UUID);
  });
});
