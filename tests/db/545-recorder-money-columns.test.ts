import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { awayFromMidnight, MIDNIGHT_WAIT_TIMEOUT_MS } from "./clock";
import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

beforeEach(() => awayFromMidnight(), MIDNIGHT_WAIT_TIMEOUT_MS);
afterAll(closePool);

type U = { id: string; email: string };
type Row = { id: string; partial: boolean; debt: number | null; overdue_debt: number | null; credit: number | null };
type Answer = { allowed: boolean; rows?: Row[] };

/**
 * PAY-03 / BAL-02 follow-up (backlog 14): the credit and debt columns for payment recorders who are not owners or admins.
 * public.customer_money_columns answers, for one page of readable rows, exactly what each customer's cards answer to the
 * same person, under BAL-01's partial rule; never a figure that rows the caller does not read went into, never another
 * team's money. Owners and admins keep the kept totals; the kept computed fields stay null to everyone else.
 */
describe("recorder money columns (PAY-03 / BAL-02)", () => {
  let owner: U, admin: U, manager: U, keyHolder: U, plain: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let teamA: string, teamB: string;
  let pipelineId: string, stageId: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, balances: true, granular_permissions: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const day = (offset: number) =>
    new Date(Date.parse(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" })}T00:00:00Z`) + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);

  const company = (name: string, team: string) =>
    run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id, team_id) values ($1, $2, $3, $4) returning id", [org, name, owner.id, team])).id,
    );
  const contact = (name: string, team: string, companyId: string | null = null) =>
    run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, company_id, owner_id, team_id) values ($1, $2, $3, $4, $5) returning id",
          [org, name, companyId, owner.id, team],
        )
      ).id,
    );
  const deal = (companyId: string | null, team: string) =>
    run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, company_id, owner_id, team_id) values ($1, 'עבודה', $2, $3, $4, $5, $6) returning id",
          [org, pipelineId, stageId, companyId, owner.id, team],
        )
      ).id,
    );
  const doc = (amount: number, due: string, on: { deal?: string; contact?: string }, type = "tax_invoice") =>
    run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date) values ($1, $2, $3, $8, $4, $5, $6, $7) returning id",
          [org, on.deal ?? null, on.contact ?? null, `RM-${++n}`, day(-60), amount, due, type],
        )
      ).id,
    );
  const pay = (amount: number, on: { deal?: string; contact?: string }) =>
    run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.payments (organization_id, deal_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, $3, $4, $5, 'transfer') returning id",
          [org, on.deal ?? null, on.contact ?? null, amount, day(-1)],
        )
      ).id,
    );
  const allocate = (payment: string, document: string, amount: number) =>
    run(owner, (q) =>
      q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4)", [org, payment, document, amount]),
    );
  const columns = (u: U, kind: "contact" | "company", ids: string[], orgId = org) =>
    run(u, async (q) => (await one<{ a: Answer }>(q, "select public.customer_money_columns($1, $2, $3) as a", [orgId, kind, ids])).a);
  const byId = (a: Answer) => new Map((a.rows ?? []).map((r) => [r.id, r]));
  const kept = (u: U, table: "contacts" | "companies", id: string) =>
    run(u, (q) =>
      one<{ debt: string | null; overdue: string | null; credit: string | null; has_debt: boolean; has_credit: boolean }>(
        q,
        `select public.debt_balance(t) as debt, public.overdue_debt(t) as overdue, public.credit_balance(t) as credit,
                public.has_debt(t) as has_debt, public.has_credit(t) as has_credit
           from public.${table} t where t.id = $1`,
        [id],
      ),
    );
  const num = (v: string | number | null) => (v === null ? null : Number(v));

  // fixture: a contact of team A with debt and credit, a contact of team B, a company of team A whose deal sits in team B
  let cE: string, cA: string, cB: string, coMix: string, cMix: string, coA: string, cCoA1: string, cCoA2: string;

  beforeAll(async () => {
    owner = await createUser("rm-owner");
    org = await createOrg(owner.id, "עסק העמודות");
    admin = await addMember(org, owner.id, "admin", "rm-admin");
    manager = await addMember(org, owner.id, "manager", "rm-manager");
    keyHolder = await addMember(org, owner.id, "member", "rm-key");
    plain = await addMember(org, owner.id, "member", "rm-plain");
    viewer = await addMember(org, owner.id, "viewer", "rm-viewer");
    outsider = await createUser("rm-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]);
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [otherOrg, JSON.stringify(FEATURES)]);
      const team = async (name: string) =>
        (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, $2) returning id", [org, name])).rows[0].id;
      teamA = await team("A");
      teamB = await team("B");
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, teamA, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [
        org,
        teamA,
        keyHolder.id,
        plain.id,
        viewer.id,
      ]);
      const pipe = (
        await q<{ p: string; s: string }>(
          "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1",
          [org],
        )
      ).rows[0];
      pipelineId = pipe.p;
      stageId = pipe.s;
    });
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, '{record_payments}')", [org, keyHolder.id]));

    cA = await contact("אורי", teamA);
    const inv = await doc(5000, day(-30), { contact: cA });
    await doc(1200, day(20), { contact: cA });
    const p = await pay(2000, { contact: cA });
    await allocate(p, inv, 2000);
    await pay(1500, { contact: cA }); // unallocated: credit

    cB = await contact("בתיה", teamB);
    await doc(7000, day(-10), { contact: cB });
    await pay(900, { contact: cB });

    coMix = await company("חברה מעורבת", teamA);
    cMix = await contact("גיל", teamA, coMix);
    await doc(1000, day(-5), { contact: cMix });
    const hidden = await deal(coMix, teamB);
    await doc(9000, day(-5), { deal: hidden });
    await pay(300, { deal: hidden });

    coA = await company("חברה של A", teamA);
    cCoA1 = await contact("דנה", teamA, coA);
    cCoA2 = await contact("הדס", teamA, coA);
    await doc(4000, day(-3), { contact: cCoA1 });
    await pay(600, { contact: cCoA2 });
    // the cards' finer rules: a proforma billed by a tax invoice counts once (on the invoice), a document of the history import
    // is out of debt, a positive opening balance is debt, a refund lowers a payment's credit
    cE = await contact("עדי", teamA);
    const proforma = await doc(2000, day(-10), { contact: cE }, "proforma");
    await run(owner, async (q) => {
      await q(
        "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date, proforma_id) values ($1, $2, 'tax_invoice', $3, $4, 2000, $5, $6)",
        [org, cE, `RM-${++n}`, day(-5), day(-2), proforma],
      );
    });
    const imported = await doc(3000, day(-20), { contact: cE });
    // the pull writes imported_at when it inserts; here it is set afterwards, so the kept totals are refreshed as the server does
    await asAdmin(async (q) => {
      await q("update public.accounting_documents set imported_at = now() where id = $1", [imported]);
      await q("select app.debt_document_family_sync($1, $2)", [org, imported]);
    });
    await run(owner, (q) => q("select public.opening_balance_set($1, $2, null, 700, $3, $4)", [org, cE, day(-200), day(-40)]));
    const refunded = await pay(1000, { contact: cE });
    await run(owner, (q) => q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, 400, 'transfer')", [org, refunded]));

    // GAP-12: the company's opening credit counts in its credit
    await run(owner, (q) => q("select public.opening_balance_set($1, null, $2, -800, $3, null)", [org, coA, day(-200)]));

    await asAdmin((q) => q("update public.organizations set record_visibility = 'team' where id = $1", [org]));
  });

  it("a recorder (manager by role, PRM-01 key holder) sees exactly the cards' figures for readable customers", async () => {
    for (const u of [manager, keyHolder]) {
      const a = await columns(u, "contact", [cA, cB, cMix, cCoA1, cCoA2, cE]);
      expect(a.allowed).toBe(true);
      const rows = byId(a);
      // team A's own contact: 5000 - 2000 + 1200 open, 3000 overdue, 1500 credit
      expect(rows.get(cA)).toEqual({ id: cA, partial: false, debt: 4200, overdue_debt: 3000, credit: 1500 });
      // team B's contact is not read at all: no row, never its money
      expect(rows.has(cB)).toBe(false);
      // a company whose deal sits in team B: partial, no figure of any kind
      expect(rows.get(cMix)).toEqual({ id: cMix, partial: true, debt: null, overdue_debt: null, credit: null });
      // two contacts of one fully readable company carry the company's figures
      expect(rows.get(cCoA1)).toEqual({ id: cCoA1, partial: false, debt: 4000, overdue_debt: 4000, credit: 1400 });
      expect(rows.get(cCoA2)).toEqual({ ...rows.get(cCoA1), id: cCoA2 });
      // the billed proforma once (2000), not the imported invoice, the opening balance (700); 1000 paid less 400 refunded
      expect(rows.get(cE)).toEqual({ id: cE, partial: false, debt: 2700, overdue_debt: 2700, credit: 600 });

      const c = byId(await columns(u, "company", [coMix, coA]));
      expect(c.get(coMix)).toMatchObject({ partial: true, debt: null, credit: null });
      expect(c.get(coA)).toMatchObject({ partial: false, debt: 4000, overdue_debt: 4000, credit: 1400 });
    }
  });

  it("every figure equals the person's own card answers, called one by one", async () => {
    for (const u of [owner, admin, manager, keyHolder]) {
      for (const [kind, ids] of [
        ["contact", [cA, cB, cMix, cCoA1, cCoA2, cE]],
        ["company", [coMix, coA]],
      ] as const) {
        const rows = byId(await columns(u, kind, [...ids]));
        for (const id of ids) {
          const card = await run(u, (q) =>
            one<{ d: { partial?: boolean; open_debt?: number; overdue_debt?: number }; c: { total: number }; seen: boolean }>(
              q,
              `select public.customer_debt_summary($1, $2, $3) as d, public.money_customer_credit($1, null, $2, $3) as c,
                      exists (select 1 from public.${kind === "contact" ? "contacts" : "companies"} t where t.id = coalesce($2, $3)) as seen`,
              [org, kind === "contact" ? id : null, kind === "company" ? id : null],
            ),
          );
          const row = rows.get(id);
          if (!card.seen) {
            expect(row, `${u.email} ${id}`).toBeUndefined();
          } else if (card.d.partial) {
            expect(row, `${u.email} ${id}`).toEqual({ id, partial: true, debt: null, overdue_debt: null, credit: null });
          } else {
            expect(row, `${u.email} ${id}`).toEqual({ id, partial: false, debt: Number(card.d.open_debt), overdue_debt: Number(card.d.overdue_debt), credit: Number(card.c.total) });
          }
        }
      }
    }
  });

  it("owners and admins get the same figures as the kept totals; the kept fields stay null to recorders", async () => {
    for (const u of [owner, admin]) {
      for (const [table, kind, id] of [
        ["contacts", "contact", cA],
        ["contacts", "contact", cB],
        ["contacts", "contact", cMix],
        ["contacts", "contact", cE],
        ["companies", "company", coMix],
        ["companies", "company", coA],
      ] as const) {
        const k = await kept(u, table, id);
        const row = byId(await columns(u, kind, [id])).get(id);
        expect(row?.partial).toBe(false);
        expect([row?.debt, row?.overdue_debt, row?.credit], `${table} ${id}`).toEqual([num(k.debt), num(k.overdue), num(k.credit)]);
      }
    }
    // the business-wide totals still answer only to owners and admins
    for (const u of [manager, keyHolder]) {
      expect(await kept(u, "contacts", cA)).toEqual({ debt: null, overdue: null, credit: null, has_debt: false, has_credit: false });
    }
  });

  it("no right to record payments: nothing", async () => {
    for (const u of [plain, viewer]) {
      expect(await columns(u, "contact", [cA]), u.email).toEqual({ allowed: false });
    }
    expect(await columns(outsider, "contact", [cA])).toEqual({ allowed: false });
  });

  it("another business's ids answer no row", async () => {
    const theirs = await asUser(outsider.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg])).id,
    );
    const a = await columns(manager, "contact", [theirs, cA]);
    expect(byId(a).has(theirs)).toBe(false);
    // the owner of the other business, asking about this business, gets nothing either
    expect(await columns(outsider, "contact", [cA, theirs])).toEqual({ allowed: false });
  });

  it("refuses more than 200 ids and an unknown kind", async () => {
    const many = Array.from({ length: 201 }, () => cA);
    expect((await pgError(columns(manager, "contact", many))).hint).toBe("money_columns:too_many");
    expect((await pgError(run(manager, (q) => q("select public.customer_money_columns($1, 'deal', $2)", [org, [cA]]))))).toMatchObject({
      code: "22023",
      hint: "money_columns:kind",
    });
    expect(await columns(manager, "contact", [])).toEqual({ allowed: true, rows: [] });
  });

  it("follows the plan keys: no balances = credit only; no payments or documents = nothing", async () => {
    try {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, balances: false })]));
      expect(byId(await columns(manager, "contact", [cA])).get(cA)).toEqual({ id: cA, partial: false, debt: null, overdue_debt: null, credit: 1500 });
      // the partial rule still holds without the debt
      expect(byId(await columns(manager, "contact", [cMix])).get(cMix)).toMatchObject({ partial: true, credit: null });
      for (const key of ["payments", "documents"]) {
        await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, [key]: false })]));
        expect(await columns(manager, "contact", [cA]), key).toEqual({ allowed: false });
      }
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    }
  });
});
