import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { awayFromMidnight, MIDNIGHT_WAIT_TIMEOUT_MS } from "./clock";
import { addMember, asAdmin, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

// dates relative to today in Israel and the database's own today must be one day (as test 262)
beforeEach(() => awayFromMidnight(), MIDNIGHT_WAIT_TIMEOUT_MS);
afterAll(closePool);

type U = { id: string; email: string };
type Row = { id: string; name: string; parent_id: string | null; open_debt?: number; overdue_debt?: number; credit?: number };
type Group = {
  allowed: boolean;
  feature?: boolean;
  partial?: boolean;
  too_many?: boolean;
  companies_count?: number;
  open_debt?: number;
  overdue_debt?: number;
  open_documents?: number;
  overdue_documents?: number;
  credit?: number;
  aging?: Record<string, number>;
  companies?: Row[];
};

/**
 * BAL-05: a company's combined balance with every company under it (CON-07's tree). BAL-02's debt and PAY-03's credit over
 * the union of the companies' BAL-01 scopes, each row once, shown under one company of the group; BAL-01's rights, keys
 * and partial rule; plan key `group_balance`, off by default.
 */
describe("combined balance of a company group (BAL-05)", () => {
  let owner: U, keyHolder: U, member: U, viewer: U;
  let org: string;
  let pipelineId: string, stageId: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, balances: true, granular_permissions: true, group_balance: true, custom_roles: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const day = (offset: number) =>
    new Date(Date.parse(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" })}T00:00:00Z`) + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const company = (name: string, parent: string | null = null, ownerId: string = owner.id) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.companies (organization_id, name, parent_company_id, owner_id) values ($1, $2, $3, $4) returning id",
      [org, name, parent, ownerId])).id);
  const contact = (name: string, companyId: string | null, ownerId: string = owner.id) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.contacts (organization_id, first_name, company_id, owner_id) values ($1, $2, $3, $4) returning id",
      [org, name, companyId, ownerId])).id);
  const deal = (contactId: string | null, companyId: string | null, ownerId: string = owner.id) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, company_id, owner_id) values ($1, 'עבודה', $2, $3, $4, $5, $6) returning id",
      [org, pipelineId, stageId, contactId, companyId, ownerId])).id);
  const doc = (type: string, amount: number, due: string | null, on: { deal?: string | null; contact?: string | null }) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
      [org, on.deal ?? null, on.contact ?? null, type, `GB-${++n}`, day(-120), amount, due])).id);
  const docWith = (type: string, amount: number, due: string | null, on: { contact?: string | null }, proforma: string | null) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date, proforma_id) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
      [org, on.contact ?? null, type, `GB-${++n}`, day(-120), amount, due, proforma])).id);
  const openingSet = (on: { contact?: string; company?: string }, amount: number) =>
    run(owner, (q) => q("select public.opening_balance_set($1, $2, $3, $4, $5, $6, $7)",
      [org, on.contact ?? null, on.company ?? null, amount, day(-200), amount > 0 ? day(-150) : null, null]));
  const pay = (amount: number, on: { deal?: string | null; contact?: string | null }) =>
    run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.payments (organization_id, deal_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, $3, $4, $5, 'transfer') returning id",
      [org, on.deal ?? null, on.contact ?? null, amount, day(-1)])).id);
  const allocate = (payment: string, document: string, amount: number) =>
    run(owner, (q) => q(
      "insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4)",
      [org, payment, document, amount]));
  const group = (u: U, id: string) =>
    run(u, async (q) => (await one<{ g: Group }>(q, "select public.company_group_balance($1, $2) as g", [org, id])).g);
  const single = (u: U, id: string) =>
    run(u, async (q) => (await one<{ s: { open_debt: number; overdue_debt: number } }>(q,
      "select public.customer_debt_summary($1, null, $2) as s", [org, id])).s);
  const setFeatures = (f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(f)]));
  const visibility = (v: "org" | "own") =>
    asAdmin((q) => q("update public.organizations set record_visibility = $2 where id = $1", [org, v]));

  beforeAll(async () => {
    owner = await createUser("gb-owner");
    org = await createOrg(owner.id, "עסק הקבוצה");
    keyHolder = await addMember(org, owner.id, "member", "gb-key");
    member = await addMember(org, owner.id, "member", "gb-member");
    viewer = await addMember(org, owner.id, "viewer", "gb-viewer");
    await setFeatures(FEATURES);
    const pipe = await asAdmin((q) => one<{ p: string; s: string }>(q,
      "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1",
      [org]));
    pipelineId = pipe.p;
    stageId = pipe.s;
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, '{record_payments}')", [org, keyHolder.id]));
  });

  it("adds the group once: debt, overdue, aging and credit, under one company each", async () => {
    const root = await company("קבוצת אלון");
    const branch = await company("אלון סניף צפון", root);
    const sub = await company("אלון בת", branch);
    const binned = await company("אלון סגורה", root);
    const outside = await company("חברה אחרת");

    const rootContact = await contact("רות", root);
    const branchContact = await contact("בני", branch);
    const subContact = await contact("שגיא", sub);
    const branchDeal = await deal(null, branch);
    // a deal of the branch whose contact belongs to the subsidiary: the document counts once, under the contact's company
    const mixedDeal = await deal(subContact, branch);

    await doc("tax_invoice", 10000, day(-40), { contact: rootContact });
    await doc("tax_invoice", 5000, day(10), { deal: branchDeal });
    const subInvoice = await doc("tax_invoice", 2000, day(-100), { contact: subContact });
    await doc("tax_invoice", 300, day(-5), { deal: mixedDeal, contact: subContact });
    const paid = await pay(1500, { contact: subContact });
    await allocate(paid, subInvoice, 1500);
    // credit: an unallocated payment of the branch
    await pay(700, { contact: branchContact });
    // the binned company and a company outside the group stay out
    const binnedContact = await contact("דנה", binned);
    await doc("tax_invoice", 99000, day(-10), { contact: binnedContact });
    await doc("tax_invoice", 88000, day(-10), { contact: await contact("זאב", outside) });
    await run(owner, (q) => q("update public.companies set deleted_at = now() where id = $1", [binned]));

    const g = await group(owner, root);
    expect(g).toMatchObject({ allowed: true, partial: false, companies_count: 3 });
    expect(Number(g.open_debt)).toBe(10000 + 5000 + 500 + 300);
    expect(Number(g.overdue_debt)).toBe(10000 + 500 + 300);
    expect(Number(g.open_documents)).toBe(4);
    expect(Number(g.overdue_documents)).toBe(3);
    expect(Number(g.credit)).toBe(700);
    expect(g.aging).toMatchObject({ current: 5000, d1_30: 300, d31_60: 10000, d61_90: 0, d91_plus: 500 });

    const rows = new Map((g.companies ?? []).map((r) => [r.id, r]));
    expect([...rows.keys()].sort()).toEqual([root, branch, sub].sort());
    expect(g.companies?.[0].id).toBe(root);
    expect(Number(rows.get(root)?.open_debt)).toBe(10000);
    expect(Number(rows.get(branch)?.open_debt)).toBe(5000);
    expect(Number(rows.get(branch)?.credit)).toBe(700);
    expect(Number(rows.get(sub)?.open_debt)).toBe(800);
    expect(rows.get(sub)?.parent_id).toBe(branch);
    const sum = (k: "open_debt" | "overdue_debt" | "credit") => (g.companies ?? []).reduce((s, r) => s + Number(r[k]), 0);
    expect(sum("open_debt")).toBe(Number(g.open_debt));
    expect(sum("overdue_debt")).toBe(Number(g.overdue_debt));
    expect(sum("credit")).toBe(Number(g.credit));

    // a company with nothing under it is its own group: the same debt as its card (BAL-02)
    const leaf = await group(owner, sub);
    const card = await single(owner, sub);
    expect(Number(leaf.open_debt)).toBe(Number(card.open_debt));
    expect(Number(leaf.overdue_debt)).toBe(Number(card.overdue_debt));
    // the key holder (record_payments) sees the same figures
    expect(Number((await group(keyHolder, root)).open_debt)).toBe(Number(g.open_debt));
  });

  it("partial: a hidden company or a hidden money row gives names only, no figure", async () => {
    const root = await company("קבוצת ברוש", null, keyHolder.id);
    const child = await company("ברוש בת", root, keyHolder.id);
    const hiddenChild = await company("ברוש נסתרת", root, owner.id);
    await doc("tax_invoice", 4000, day(-3), { contact: await contact("גל", child, keyHolder.id) });
    await doc("tax_invoice", 6000, day(-3), { contact: await contact("גיל", hiddenChild, owner.id) });
    await visibility("own");
    try {
      const g = await group(keyHolder, root);
      expect(g).toMatchObject({ allowed: true, partial: true });
      expect(g.open_debt).toBeUndefined();
      expect(g.credit).toBeUndefined();
      expect((g.companies ?? []).map((r) => r.id).sort()).toEqual([root, child].sort());
      expect(Number((await group(owner, root)).open_debt)).toBe(10000);
    } finally {
      await visibility("org");
    }

    // every company read, but a deal of the child owned by someone else
    const root2 = await company("קבוצת דקל", null, keyHolder.id);
    const child2 = await company("דקל בת", root2, keyHolder.id);
    await doc("tax_invoice", 1000, day(-3), { deal: await deal(null, child2, owner.id) });
    await visibility("own");
    try {
      expect(await group(keyHolder, root2)).toMatchObject({ allowed: true, partial: true });
    } finally {
      await visibility("org");
    }
  });

  it("closed without the rights, the key, or the ledger's keys; a hidden root answers nothing", async () => {
    const root = await company("קבוצת זית");
    for (const u of [member, viewer]) expect(await group(u, root)).toEqual({ allowed: false });
    await setFeatures({ ...FEATURES, group_balance: false });
    try {
      expect(await group(owner, root)).toEqual({ allowed: false, feature: false });
    } finally {
      await setFeatures(FEATURES);
    }
    for (const key of ["balances", "documents", "payments"]) {
      await setFeatures({ ...FEATURES, [key]: false });
      try {
        expect(await group(owner, root)).toEqual({ allowed: false });
      } finally {
        await setFeatures(FEATURES);
      }
    }
    const theirs = await company("זית פרטית", null, owner.id);
    await visibility("own");
    try {
      expect(await group(keyHolder, theirs)).toEqual({ allowed: false });
    } finally {
      await visibility("org");
    }
    // the plan key is pro and up (owner (967) ג) and off in the fallback
    const off = await asAdmin((q) => one<{ d: boolean; n: string[] }>(q,
      "select (app.plan_key_defaults() -> 'features' ->> 'group_balance')::boolean as d, (select array_agg(p.key order by p.key) from public.plans p where coalesce((p.features ->> 'group_balance')::boolean, true)) as n"));
    expect(off.d).toBe(false);
    expect(off.n).toEqual(["business", "pro"]);
  });

  it("the counter is internal: no client runs it directly outside the invoker report's path, and outsiders get nothing", async () => {
    const root = await company("קבוצת תמר");
    const stranger = await createUser("gb-stranger");
    expect(await run(stranger, async (q) => (await one<{ g: Group }>(q, "select public.company_group_balance($1, $2) as g", [org, root])).g)).toEqual({ allowed: false });
    expect(await run(stranger, async (q) => (await one<{ c: unknown }>(q, "select app.company_group_counts($1, $2) as c", [org, root])).c)).toBeNull();
    const anonGrant = await asAdmin((q) => one<{ a: boolean }>(q,
      "select has_function_privilege('anon', 'public.company_group_balance(uuid, uuid)', 'execute') as a"));
    expect(anonGrant.a).toBe(false);
  });

  it("walks through a company in the bin: the live companies under it count, its own rows stay out", async () => {
    const root = await company("קבוצת אורן");
    const middle = await company("אורן ביניים", root);
    const below = await company("אורן למטה", middle);
    await doc("tax_invoice", 2500, day(-2), { contact: await contact("מאיה", below) });
    await doc("tax_invoice", 9900, day(-2), { contact: await contact("מתן", middle) });
    await run(owner, (q) => q("update public.companies set deleted_at = now() where id = $1", [middle]));
    const g = await group(owner, root);
    expect(g).toMatchObject({ allowed: true, partial: false, companies_count: 2 });
    expect(Number(g.open_debt)).toBe(2500);
    expect((g.companies ?? []).map((r) => r.id).sort()).toEqual([root, below].sort());
    // the live company under the binned one is nested under its nearest live ancestor (review L1)
    expect(g.companies?.find((r) => r.id === below)?.parent_id).toBe(root);
    // two levels in the bin: still the nearest live ancestor
    const deep = await company("אורן עמוק", below);
    const deeper = await company("אורן עמוק יותר", deep);
    await run(owner, (q) => q("update public.companies set deleted_at = now() where id = $1", [deep]));
    const again = await group(owner, root);
    expect(again.companies?.find((r) => r.id === deeper)?.parent_id).toBe(below);
    expect(again.companies?.find((r) => r.id === root)?.parent_id).toBeNull();
  });

  it("a custom role whose company view scope leaves the root out gets nothing, and the counter answers null (review L2)", async () => {
    const root = await company("קבוצת ערבה", null, owner.id);
    const counts = (u: U) => run(u, async (q) => (await one<{ c: unknown }>(q, "select app.company_group_counts($1, $2) as c", [org, root])).c);
    expect(await counts(keyHolder)).toEqual({ companies: 1, rows: 0 });
    const role = await run(owner, async (q) => (await one<{ id: string }>(q,
      "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'חברות שלי', 'member', $2, '{}') returning id",
      [org, JSON.stringify({ company: { view: "own" } })])).id);
    await run(owner, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, keyHolder.id, role]));
    try {
      expect(await counts(keyHolder)).toBeNull();
      expect(await group(keyHolder, root)).toEqual({ allowed: false });
      // a root of their own still answers
      const own = await company("ערבה שלי", null, keyHolder.id);
      expect((await group(keyHolder, own)).allowed).toBe(true);
    } finally {
      await run(owner, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, keyHolder.id]));
    }
  });

  it("opening balances, a billed proforma, imported documents, credit invoices and invoice-receipts", async () => {
    const root = await company("קבוצת שקד");
    const child = await company("שקד בת", root);
    const k = await contact("שרה", child);
    // a positive opening balance on the root company is debt, a negative one on the child is credit
    await openingSet({ company: root }, 4000);
    await openingSet({ company: child }, -1200);
    // a proforma billed by an active invoice counts once, on the invoice
    const proforma = await docWith("proforma", 3000, day(-10), { contact: k }, null);
    await docWith("tax_invoice", 3000, day(-5), { contact: k }, proforma);
    // credit invoices and invoice-receipts are never debt
    await doc("credit_invoice", 700, null, { contact: k });
    await doc("tax_invoice_receipt", 800, null, { contact: k });
    // a document of the history import stays out
    const imported = await doc("tax_invoice", 50000, day(-5), { contact: k });
    await asAdmin((q) => q("update public.accounting_documents set imported_at = now() where id = $1", [imported]));

    const g = await group(owner, root);
    expect(Number(g.open_debt)).toBe(4000 + 3000);
    expect(Number(g.open_documents)).toBe(2);
    expect(Number(g.credit)).toBe(1200);
    const rows = new Map((g.companies ?? []).map((r) => [r.id, r]));
    expect(Number(rows.get(root)?.open_debt)).toBe(4000);
    expect(Number(rows.get(child)?.open_debt)).toBe(3000);
    expect(Number(rows.get(child)?.credit)).toBe(1200);
  });

  it("too many companies: the number only to a caller who reads them all", async () => {
    const root = await company("קבוצת ענק", null, keyHolder.id);
    await asAdmin((q) => q(
      "insert into public.companies (organization_id, name, owner_id, parent_company_id) select $1, 'ענק ' || g, $2, $3 from generate_series(1, 200) g",
      [org, owner.id, root]));
    expect(await group(owner, root)).toEqual({ allowed: true, partial: false, too_many: true, companies_count: 201 });
    await visibility("own");
    try {
      expect(await group(keyHolder, root)).toEqual({ allowed: true, partial: false, too_many: true });
    } finally {
      await visibility("org");
    }
  });

  it("the counter answers only for a root the caller reads; another business's company answers nothing", async () => {
    const theirs = await company("רימון פרטית", null, owner.id);
    const mine = await company("רימון שלי", null, keyHolder.id);
    const counts = (u: U, id: string, orgId = org) =>
      run(u, async (q) => (await one<{ c: unknown }>(q, "select app.company_group_counts($1, $2) as c", [orgId, id])).c);
    await visibility("own");
    try {
      expect(await counts(keyHolder, theirs)).toBeNull();
      expect(await counts(keyHolder, mine)).toEqual({ companies: 1, rows: 0 });
    } finally {
      await visibility("org");
    }
    // a member of business B passing business A's company, with p_org = B or p_org = A
    const other = await createUser("gb-other");
    const orgB = await createOrg(other.id, "עסק אחר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgB, JSON.stringify(FEATURES)]));
    const asOther = (orgId: string) =>
      run(other, async (q) => (await one<{ g: Group }>(q, "select public.company_group_balance($1, $2) as g", [orgId, mine])).g);
    expect(await asOther(orgB)).toEqual({ allowed: false });
    expect(await asOther(org)).toEqual({ allowed: false });
    expect(await counts(other, mine, orgB)).toBeNull();
    expect(await counts(other, mine, org)).toBeNull();
  });
});
