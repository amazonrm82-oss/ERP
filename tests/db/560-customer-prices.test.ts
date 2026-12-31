import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";
import { MIGRATIONS_DIR, migrationFile } from "./rerun";

afterAll(closePool);

type U = { id: string; email: string };

// PL-04: public.customer_prices, a special price for a customer (contact or company) on one product
describe("special customer prices (PL-04)", () => {
  let owner: U;
  let manager: U;
  let org: string;
  let other: string;
  let otherOwner: U;
  let product: string;
  let exempt: string;
  let archived: string;
  let otherProduct: string;

  const on = (orgId: string, value: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('customer_prices', $2::boolean) where organization_id = $1", [
        orgId,
        value,
      ]),
    );
  const insertAs = (u: U, orgId: string, table: string, fields: Record<string, unknown>) =>
    asUser(u.id, async (q) => {
      const keys = Object.keys(fields);
      const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
      return (await q<{ id: string }>(sql, [orgId, ...keys.map((k) => fields[k])])).rows[0].id;
    });
  const price = (fields: Record<string, unknown>, u = owner) => insertAs(u, org, "customer_prices", fields);

  beforeAll(async () => {
    owner = await createUser("cp-owner");
    org = await createOrg(owner.id);
    manager = await addMember(org, owner.id, "manager");
    otherOwner = await createUser("cp-other");
    other = await createOrg(otherOwner.id);
    product = await insertAs(owner, org, "products", { name: "מוצר", price_agorot: 10000 });
    exempt = await insertAs(owner, org, "products", { name: "פטור", price_agorot: 5000, vat_kind: "exempt" });
    archived = await insertAs(owner, org, "products", { name: "ישן", price_agorot: 5000 });
    await asUser(owner.id, (q) => q("update public.products set archived_at = now() where id = $1", [archived]));
    otherProduct = await insertAs(otherOwner, other, "products", { name: "של אחר", price_agorot: 100 });
  });

  it("the plan key is pro and up (owner (967) ג); a new or changed special price needs it, removing one does not", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'customer_prices' as v from public.plans")).rows);
    expect(plans.length).toBeGreaterThan(0);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: false, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
    expect(await asAdmin(async (q) => (await q<{ v: unknown }>("select app.plan_key_defaults() -> 'features' -> 'customer_prices' as v")).rows[0].v)).toBe(false);

    const contact = await insertAs(owner, org, "contacts", { first_name: "לקוח" });
    await on(org, false);
    // without the key: refused (the check trigger answers an owner; RLS's insert policy holds the key too)
    expect((await pgError(price({ product_id: product, contact_id: contact, price_agorot: 900 }))).hint).toBe("feature:customer_prices");
    await on(org, true);
    const id = await price({ product_id: product, contact_id: contact, price_agorot: 900 });
    await on(org, false);
    const changed = await pgError(asUser(owner.id, (q) => q("update public.customer_prices set price_agorot = 800 where id = $1", [id])));
    expect(changed.hint).toBe("feature:customer_prices");
    expect(await asUser(owner.id, async (q) => (await q("delete from public.customer_prices where id = $1", [id])).rowCount)).toBe(1);
    await on(org, true);
  });

  it("one per customer and product; the product must be offered and of the business; exempt products keep no VAT mode", async () => {
    await on(org, true);
    const contact = await insertAs(owner, org, "contacts", { first_name: "לקוח 2" });
    await price({ product_id: product, contact_id: contact, price_agorot: 900 });
    expect((await pgError(price({ product_id: product, contact_id: contact, price_agorot: 800 }))).code).toBe("23505");
    expect((await pgError(price({ product_id: archived, contact_id: contact, price_agorot: 800 }))).hint).toBe("customer_price:product");
    expect((await pgError(price({ product_id: otherProduct, contact_id: contact, price_agorot: 800 }))).code).toBe("23503");
    const e = await price({ product_id: exempt, contact_id: contact, price_agorot: 800, price_includes_vat: true });
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select price_includes_vat as v from public.customer_prices where id = $1", [e])).rows[0].v)).toBe(false);
    // exactly one customer, sane dates
    const plain = (sql: string, params: unknown[]) => pgError(asUser(owner.id, (q) => q(sql, params)));
    expect((await plain("insert into public.customer_prices (organization_id, product_id, price_agorot) values ($1, $2, 800)", [org, product])).code).toBe("23514");
    expect(
      (await plain("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot, valid_from, valid_to) values ($1, $2, $3, 1, '2026-02-01', '2026-01-01')", [org, exempt, contact])).code,
    ).toBe("23514");
    // the customer and product never change
    expect((await pgError(asUser(owner.id, (q) => q("update public.customer_prices set product_id = $2 where id = $1", [e, product])))).code).toBe("42501");
    // the creator is the server's
    expect(await asAdmin(async (q) => (await q<{ v: string }>("select created_by as v from public.customer_prices where id = $1", [e])).rows[0].v)).toBe(owner.id);
  });

  it("a manager without the catalog permission reads but does not write; another business sees nothing", async () => {
    await on(org, true);
    const company = await insertAs(owner, org, "companies", { name: "חברה" });
    const id = await price({ product_id: product, company_id: company, price_agorot: 700 });
    expect(await asUser(manager.id, (q) => count(q, "select 1 from public.customer_prices where id = $1", [id]))).toBe(1);
    expect((await pgError(price({ product_id: exempt, company_id: company, price_agorot: 1 }, manager))).code).toBe("42501");
    expect(await asUser(otherOwner.id, (q) => count(q, "select 1 from public.customer_prices where id = $1", [id]))).toBe(0);
    // an outsider learns nothing about the plan: RLS answers first
    await on(other, true);
    expect((await pgError(asUser(otherOwner.id, (q) => q("insert into public.customer_prices (organization_id, product_id, company_id, price_agorot) values ($1, $2, $3, 1)", [org, exempt, company])))).code).toBe("42501");
  });

  it("a merge moves the duplicate's special prices where the kept record has none for that product", async () => {
    await on(org, true);
    const keep = await insertAs(owner, org, "contacts", { first_name: "נשאר" });
    const dup = await insertAs(owner, org, "contacts", { first_name: "כפול" });
    await price({ product_id: product, contact_id: keep, price_agorot: 1000 });
    await price({ product_id: product, contact_id: dup, price_agorot: 2000 });
    await price({ product_id: exempt, contact_id: dup, price_agorot: 3000 });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    const rows = await asAdmin(async (q) =>
      (await q<{ product_id: string; price_agorot: string }>("select product_id, price_agorot::text from public.customer_prices where contact_id = $1 order by price_agorot", [keep])).rows,
    );
    expect(rows).toEqual([
      { product_id: product, price_agorot: "1000" },
      { product_id: exempt, price_agorot: "3000" },
    ]);
  });

  it("a customer purged takes its special prices; a product with one is archived, not removed", async () => {
    await on(org, true);
    const contact = await insertAs(owner, org, "contacts", { first_name: "יימחק" });
    const p2 = await insertAs(owner, org, "products", { name: "נוסף", price_agorot: 100 });
    const id = await price({ product_id: p2, contact_id: contact, price_agorot: 50 });
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.products where id = $1", [p2])))).code).toBe("23503");
    await asAdmin((q) => q("delete from public.contacts where id = $1", [contact]));
    expect(await asAdmin((q) => count(q, "select 1 from public.customer_prices where id = $1", [id]))).toBe(0);
  });

  it("review: erasure, sample data and import undo know special prices (021659)", async () => {
    await on(org, true);
    // a contact's and a company's privacy erasure erase the entries of their (cascaded) special prices
    const contact = await insertAs(owner, org, "contacts", { first_name: "מחוק" });
    const company = await insertAs(owner, org, "companies", { name: "חברה מחוקה" });
    const onContact = await price({ product_id: product, contact_id: contact, price_agorot: 777, note: "הערה אישית" });
    const onCompany = await price({ product_id: product, company_id: company, price_agorot: 888, note: "הערה לחברה" });
    for (const [table, kind, id] of [["contacts", "contacts", contact], ["companies", "companies", company]] as const) {
      await asUser(owner.id, (q) => q(`update public.${table} set deleted_at = now() where id = $1`, [id]));
      expect(await asUser(owner.id, async (q) => (await q(`delete from public.${table} where id = $1`, [id])).rowCount)).toBe(1);
      await asUser(owner.id, (q) => q("select public.audit_erase_record($1, $2, $3)", [org, kind, id]));
    }
    for (const id of [onContact, onCompany]) {
      expect(await asAdmin((q) => count(q, "select 1 from public.customer_prices where id = $1", [id]))).toBe(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'customer_prices' and entity_id = $1", [id]))).toBeGreaterThan(0);
      expect(
        await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'customer_prices' and entity_id = $1 and changes <> '{\"erased\": true}'::jsonb", [id])),
      ).toBe(0);
    }

    // import undo: a special price on an imported contact or company is work
    const worked = (kind: string, id: string) =>
      asAdmin(async (q) => (await q<{ w: boolean }>("select app.import_record_worked($1, $2, $3, now() - interval '1 hour', null) as w", [org, kind, id])).rows[0].w);
    const plainContact = await insertAs(owner, org, "contacts", { first_name: "מיובא" });
    const plainCompany = await insertAs(owner, org, "companies", { name: "חברה מיובאת" });
    expect(await worked("contact", plainContact)).toBe(false);
    expect(await worked("company", plainCompany)).toBe(false);
    await price({ product_id: product, contact_id: plainContact, price_agorot: 500 });
    await price({ product_id: product, company_id: plainCompany, price_agorot: 500 });
    expect(await worked("contact", plainContact)).toBe(true);
    expect(await worked("company", plainCompany)).toBe(true);

    // sample data: a special price on a sample contact or company keeps it
    const sampleOwner = await createUser("cp-sample");
    const sampleOrg = await createOrg(sampleOwner.id);
    await on(sampleOrg, true);
    await asUser(sampleOwner.id, (q) => q("select public.sample_data_add($1)", [sampleOrg]));
    const records = async () =>
      (await asUser(sampleOwner.id, async (q) => (await q<{ record_type: string; record_id: string; removable: boolean }>("select * from public.sample_data_records($1)", [sampleOrg])).rows));
    const before = await records();
    const sampleContact = before.find((r) => r.record_type === "contact" && r.removable);
    const sampleCompany = before.find((r) => r.record_type === "company" && r.removable);
    expect(sampleContact).toBeDefined();
    expect(sampleCompany).toBeDefined();
    const sampleProduct = await insertAs(sampleOwner, sampleOrg, "products", { name: "מוצר לדוגמה", price_agorot: 1000 });
    await insertAs(sampleOwner, sampleOrg, "customer_prices", { product_id: sampleProduct, contact_id: sampleContact!.record_id, price_agorot: 900 });
    await insertAs(sampleOwner, sampleOrg, "customer_prices", { product_id: sampleProduct, company_id: sampleCompany!.record_id, price_agorot: 900 });
    const after = await records();
    expect(after.find((r) => r.record_id === sampleContact!.record_id)?.removable).toBe(false);
    expect(after.find((r) => r.record_id === sampleCompany!.record_id)?.removable).toBe(false);
  });
});

// Owner (914) א (migration customer_price_source): a special price is its own price source on a line, judged on the server,
// and the approval rules take it as the reference price while it applies
describe("a special price as a line's price source (PL-04, (914) א)", () => {
  it("a person's claim is judged: the customer's, for the product, in its dates, at its price, with the key; approvals use it", async () => {
    const owner = await createUser("cp914-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח");
    const member = await addMember(org, owner.id, "member", "cp914-member");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"approvals\": true}' where organization_id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    const ins = (u: { id: string }, table: string, fields: Record<string, unknown>) =>
      asUser(u.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const product = await ins(owner, "products", { name: "מוצר", price_agorot: 10000 });
    const mine = await ins(member, "contacts", { first_name: "לקוח" });
    const stranger = await ins(member, "contacts", { first_name: "אחר" });
    const special = await ins(owner, "customer_prices", { product_id: product, contact_id: mine, price_agorot: 8000 });
    const theirs = await ins(owner, "customer_prices", { product_id: product, contact_id: stranger, price_agorot: 7000 });
    const expired = await asAdmin(async (q) => {
      const p2 = (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'שני', 10000) returning id", [org])).rows[0].id;
      const id = (await q<{ id: string }>("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot, valid_to) values ($1, $2, $3, 8000, '2020-01-01') returning id", [org, p2, mine])).rows[0].id;
      return { id, product: p2 };
    });
    const quote = await ins(member, "quotes", { title: "הצעה", contact_id: mine });
    const line = (fields: Record<string, unknown>) =>
      ins(member, "quote_lines", { quote_id: quote, name: "שורה", quantity: 1, price_source: "customer_price", ...fields });

    // another customer's price, a wrong amount, an expired price, no reference: refused
    expect((await pgError(line({ product_id: product, unit_price_agorot: 7000, customer_price_id: theirs }))).hint).toBe("customer_price:claim");
    expect((await pgError(line({ product_id: product, unit_price_agorot: 7500, customer_price_id: special }))).hint).toBe("customer_price:claim");
    expect((await pgError(line({ product_id: expired.product, unit_price_agorot: 8000, customer_price_id: expired.id }))).hint).toBe("customer_price:claim");
    expect((await pgError(line({ product_id: product, unit_price_agorot: 8000 }))).hint).toBe("customer_price:claim");
    // a reference with another source breaks the shape
    expect((await pgError(ins(member, "quote_lines", { quote_id: quote, name: "x", quantity: 1, product_id: product, unit_price_agorot: 8000, price_source: "manual", customer_price_id: special }))).code).toBe("23514");
    // without the key
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"customer_prices\": false}' where organization_id = $1", [org]));
    expect((await pgError(line({ product_id: product, unit_price_agorot: 8000, customer_price_id: special }))).hint).toBe("feature:customer_prices");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"customer_prices\": true}' where organization_id = $1", [org]));
    // the right claim is kept, and a changed price must still match
    const ok = await line({ product_id: product, unit_price_agorot: 8000, customer_price_id: special });
    expect(await asAdmin(async (q) => (await q<{ s: string; r: string }>("select price_source as s, customer_price_id as r from public.quote_lines where id = $1", [ok])).rows[0])).toEqual({ s: "customer_price", r: special });
    expect((await pgError(asUser(member.id, (q) => q("update public.quote_lines set unit_price_agorot = 7900 where id = $1", [ok])))).hint).toBe("customer_price:claim");

    // deal and order lines judge the claim the same way
    const pipeline = await asAdmin(async (q) =>
      (await q<{ p: string; s: string }>("select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1", [org])).rows[0]);
    const deal = await ins(member, "deals", { name: "עסקה", pipeline_id: pipeline.p, stage_id: pipeline.s, contact_id: mine });
    expect((await pgError(ins(member, "deal_lines", { deal_id: deal, description: "x", quantity: 1, product_id: product, unit_price_agorot: 7000, price_source: "customer_price", customer_price_id: theirs }))).hint).toBe("customer_price:claim");
    await ins(member, "deal_lines", { deal_id: deal, description: "x", quantity: 1, product_id: product, unit_price_agorot: 8000, price_source: "customer_price", customer_price_id: special });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"orders\": true}' where organization_id = $1", [org]));
    const order = await ins(member, "orders", { contact_id: mine });
    expect((await pgError(ins(member, "order_lines", { order_id: order, name: "x", quantity: 1, product_id: product, unit_price_agorot: 9000, price_source: "customer_price", customer_price_id: special }))).hint).toBe("customer_price:claim");
    await ins(member, "order_lines", { order_id: order, name: "x", quantity: 1, product_id: product, unit_price_agorot: 8000, price_source: "customer_price", customer_price_id: special });

    // approvals: a 20% cut below the catalog is the customer's own price, so no approval is needed; typed by hand it is
    await asUser(owner.id, (q) =>
      q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind, approver_role) values ($1, 'quote_discount', 500, '{member}', 'role', 'admin')", [org]),
    );
    await asUser(member.id, (q) => q("select public.quote_send($1, $2)", [org, quote]));
    const manualQuote = await ins(member, "quotes", { title: "ידני", contact_id: mine });
    await ins(member, "quote_lines", { quote_id: manualQuote, name: "ידני", quantity: 1, product_id: product, unit_price_agorot: 8000, price_source: "manual" });
    expect((await pgError(asUser(member.id, (q) => q("select public.quote_send($1, $2)", [org, manualQuote])))).hint).toBe("approval:required");
    // the special price removed: the line keeps its source, the reference falls back to the catalog
    await asUser(owner.id, (q) => q("delete from public.customer_prices where id = $1", [special]));
    expect(await asAdmin(async (q) => (await q<{ s: string; r: string | null }>("select price_source as s, customer_price_id as r from public.quote_lines where id = $1", [ok])).rows[0])).toEqual({ s: "customer_price", r: null });
  });
});

// review of (914): removing a special price (its own delete, or a merge that drops the duplicate's) only clears the
// reference on a numbered order, a sent quote and a won deal; nothing else of the line changes
describe("a special price removed under a closed document (review of (914))", () => {
  it("delete and merge clear the reference on a numbered order, a sent quote and a won deal", async () => {
    const owner = await createUser("cp914r-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח 2");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"orders\": true}' where organization_id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    const ins = (table: string, fields: Record<string, unknown>) =>
      asUser(owner.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const product = await ins("products", { name: "מוצר", price_agorot: 10000 });
    const stages = await asAdmin(async (q) =>
      (await q<{ p: string; open: string; won: string }>(
        `select p.id as p,
                (select s.id from public.stages s where s.pipeline_id = p.id and s.kind = 'open' order by s.position limit 1) as open,
                (select s.id from public.stages s where s.pipeline_id = p.id and s.kind = 'won' order by s.position limit 1) as won
           from public.pipelines p where p.organization_id = $1 and p.is_default`, [org])).rows[0]);

    const setUp = async (name: string) => {
      const contact = await ins("contacts", { first_name: name });
      const special = await ins("customer_prices", { product_id: product, contact_id: contact, price_agorot: 8000 });
      const claim = { product_id: product, unit_price_agorot: 8000, price_source: "customer_price", customer_price_id: special, quantity: 1 };
      const order = await ins("orders", { contact_id: contact });
      const orderLine = await ins("order_lines", { order_id: order, name: "x", ...claim });
      await asUser(owner.id, (q) => q("select public.order_confirm($1, $2)", [org, order]));
      const quote = await ins("quotes", { title: "הצעה", contact_id: contact });
      const quoteLine = await ins("quote_lines", { quote_id: quote, name: "x", ...claim });
      await asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, quote]));
      const deal = await ins("deals", { name: "עסקה", pipeline_id: stages.p, stage_id: stages.open, contact_id: contact });
      const dealLine = await ins("deal_lines", { deal_id: deal, description: "x", ...claim });
      await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stages.won]));
      return { contact, special, orderLine, quoteLine, dealLine };
    };
    const lines = async (s: { orderLine: string; quoteLine: string; dealLine: string }) =>
      asAdmin(async (q) =>
        (await q<{ t: string; s: string; r: string | null; u: string }>(
          `select 'order' as t, price_source as s, customer_price_id as r, unit_price_agorot::text as u from public.order_lines where id = $1
           union all select 'quote', price_source, customer_price_id, unit_price_agorot::text from public.quote_lines where id = $2
           union all select 'deal', price_source, customer_price_id, unit_price_agorot::text from public.deal_lines where id = $3`,
          [s.orderLine, s.quoteLine, s.dealLine])).rows);
    const cleared = [
      { t: "order", s: "customer_price", r: null, u: "8000" },
      { t: "quote", s: "customer_price", r: null, u: "8000" },
      { t: "deal", s: "customer_price", r: null, u: "8000" },
    ];

    // the special price removed by an owner
    const a = await setUp("לקוח א");
    await asUser(owner.id, (q) => q("delete from public.customer_prices where id = $1", [a.special]));
    expect(await lines(a)).toEqual(cleared);

    // a merge whose kept contact has its own special price for the product: the duplicate's goes
    const b = await setUp("לקוח ב");
    const keep = await ins("contacts", { first_name: "נשאר" });
    await ins("customer_prices", { product_id: product, contact_id: keep, price_agorot: 9000 });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, b.contact]));
    expect(await asAdmin((q) => count(q, "select 1 from public.customer_prices where id = $1", [b.special]))).toBe(0);
    expect(await lines(b)).toEqual(cleared);

    // a person still cannot clear the reference alone on a numbered order's line (RLS keeps the row out of reach)
    const c = await setUp("לקוח ג");
    const touched = await asUser(owner.id, async (q) => (await q("update public.order_lines set customer_price_id = null where id = $1", [c.orderLine])).rowCount);
    expect(touched).toBe(0);
    expect((await lines(c))[0]).toEqual({ t: "order", s: "customer_price", r: c.special, u: "8000" });
  });
});

// review of (914): a special price is the approval reference only while an owner or admin wrote it last
describe("who wrote a special price decides whether approvals take it (review of (914))", () => {
  it("a price a catalog-permission member set is judged like a typed one; an owner's save makes it the reference", async () => {
    const owner = await createUser("cp914s-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח 3");
    const keeper = await addMember(org, owner.id, "member", "cp914s-keeper");
    const seller = await addMember(org, owner.id, "member", "cp914s-seller");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"approvals\": true, \"granular_permissions\": true}' where organization_id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{edit_catalog}')", [org, keeper.id]));
    const ins = (u: { id: string }, table: string, fields: Record<string, unknown>) =>
      asUser(u.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const stamp = async (id: string) =>
      asAdmin(async (q) => (await q<{ r: string | null; set: boolean }>("select written_by_role as r, written_at is not null as set from public.customer_prices where id = $1", [id])).rows[0]);
    const product = await ins(owner, "products", { name: "מוצר", price_agorot: 10000 });
    const contact = await ins(seller, "contacts", { first_name: "לקוח" });
    const special = await ins(keeper, "customer_prices", { product_id: product, contact_id: contact, price_agorot: 8000 });
    expect(await stamp(special)).toEqual({ r: "member", set: true });
    // the stamp is the server's: no client writes it
    expect((await pgError(asUser(owner.id, (q) => q("update public.customer_prices set written_by_role = 'owner' where id = $1", [special])))).code).toBe("42501");

    await asUser(owner.id, (q) =>
      q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind, approver_role) values ($1, 'quote_discount', 500, '{member}', 'role', 'admin')", [org]),
    );
    const quoteWith = async () => {
      const quote = await ins(seller, "quotes", { title: "הצעה", contact_id: contact });
      await ins(seller, "quote_lines", { quote_id: quote, name: "x", quantity: 1, product_id: product, unit_price_agorot: 8000, price_source: "customer_price", customer_price_id: special });
      return quote;
    };
    // the member's price is not a reference: a 20% cut below the catalog needs approval
    const first = await quoteWith();
    expect((await pgError(asUser(seller.id, (q) => q("select public.quote_send($1, $2)", [org, first])))).hint).toBe("approval:required");
    // a note-only change by the owner keeps the member's stamp
    await asUser(owner.id, (q) => q("update public.customer_prices set note = 'הערה' where id = $1", [special]));
    expect(await stamp(special)).toEqual({ r: "member", set: true });
    // the owner saves the price again: now it is the reference and the quote goes without approval
    await asUser(owner.id, (q) => q("update public.customer_prices set valid_to = '2099-12-31' where id = $1", [special]));
    expect(await stamp(special)).toEqual({ r: "owner", set: true });
    const second = await quoteWith();
    await asUser(seller.id, (q) => q("select public.quote_send($1, $2)", [org, second]));
    // the member changes the price: the stamp goes back to the member
    await asUser(keeper.id, (q) => q("update public.customer_prices set price_agorot = 7000 where id = $1", [special]));
    expect(await stamp(special)).toEqual({ r: "member", set: true });
  });
});

// review of (914): the claim converts a VAT-inclusive special price at the document's own day's rate
describe("a special price on a document dated before a VAT change (review of (914))", () => {
  it("is carried at the rate of the quote's date, not today's", async () => {
    const owner = await createUser("cp914v-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח 4");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true}' where organization_id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    const ins = (table: string, fields: Record<string, unknown>) =>
      asUser(owner.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const product = await ins("products", { name: "מוצר", price_agorot: 20000 });
    const contact = await ins("contacts", { first_name: "לקוח" });
    // 117.00 with VAT: 100.00 before VAT at 17% (2024), 99.15 at 18% (from 2025)
    const special = await ins("customer_prices", { product_id: product, contact_id: contact, price_agorot: 11700, price_includes_vat: true });
    const quote = await ins("quotes", { title: "הצעה ישנה", contact_id: contact });
    // the quote's date is the server's (a draft made in 2024)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.quotes set quote_date = '2024-06-01' where id = $1", [quote]);
    });
    const claim = (unit: number) =>
      ins("quote_lines", { quote_id: quote, name: "x", quantity: 1, product_id: product, unit_price_agorot: unit, price_source: "customer_price", customer_price_id: special });
    expect((await pgError(claim(9915))).hint).toBe("customer_price:claim");
    await claim(10000);
  });
});

// review of (914): every copy of a line keeps the special price it names
describe("copies keep the special price a line names (review of (914))", () => {
  it("version, duplicate, order from a quote or a deal, the deal from an accepted quote and a recurring billing", async () => {
    const owner = await createUser("cp914c-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח 5");
    await asAdmin(async (q) => {
      await q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"orders\": true, \"recurring_billing\": true, \"payments\": true, \"documents\": true}' where organization_id = $1",
        [org],
      );
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    const ins = (table: string, fields: Record<string, unknown>) =>
      asUser(owner.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const call = <T>(sql: string, params: unknown[]) => asUser(owner.id, async (q) => (await q<{ r: T }>(sql, params)).rows[0].r);
    const refs = (table: string, column: string, id: string) =>
      asAdmin(async (q) => (await q<{ r: string | null }>(`select customer_price_id as r from public.${table} where ${column} = $1 and product_id is not null`, [id])).rows.map((r) => r.r));

    const product = await ins("products", { name: "מוצר", price_agorot: 10000, billing: "monthly" });
    const contact = await ins("contacts", { first_name: "לקוח" });
    const special = await ins("customer_prices", { product_id: product, contact_id: contact, price_agorot: 8000 });
    const claim = { product_id: product, unit_price_agorot: 8000, price_source: "customer_price", customer_price_id: special, quantity: 1 };
    const stages = await asAdmin(async (q) =>
      (await q<{ p: string; open: string; won: string }>(
        `select p.id as p,
                (select s.id from public.stages s where s.pipeline_id = p.id and s.kind = 'open' order by s.position limit 1) as open,
                (select s.id from public.stages s where s.pipeline_id = p.id and s.kind = 'won' order by s.position limit 1) as won
           from public.pipelines p where p.organization_id = $1 and p.is_default`, [org])).rows[0]);

    // a quote: a new version and a duplicate keep it
    const quoteDeal = await ins("deals", { name: "עסקה להצעה", pipeline_id: stages.p, stage_id: stages.open, contact_id: contact });
    const quote = await ins("quotes", { title: "הצעה", deal_id: quoteDeal, contact_id: contact });
    await ins("quote_lines", { quote_id: quote, name: "x", ...claim });
    await call("select public.quote_send($1, $2) as r", [org, quote]);
    const version = await call<string>("select public.quote_new_version($1, $2) as r", [org, quote]);
    expect(await refs("quote_lines", "quote_id", version)).toEqual([special]);
    const duplicate = await call<{ quote: string }>("select public.quote_duplicate($1, $2) as r", [org, quote]);
    expect(await refs("quote_lines", "quote_id", duplicate.quote)).toEqual([special]);
    // accepted: the order from the quote and the deal's lines from it keep it
    await asAdmin((q) => q("update public.quotes set status = 'accepted' where id = $1", [quote]));
    const fromQuote = await call<string>("select public.order_from_quote($1, $2) as r", [org, quote]);
    expect(await refs("order_lines", "order_id", fromQuote)).toEqual([special]);
    await asAdmin((q) => q("select app.quote_deal_lines_replace(q, $2) from public.quotes q where q.id = $1", [quote, quoteDeal]));
    expect(await refs("deal_lines", "deal_id", quoteDeal)).toEqual([special]);

    // a won deal: its order and its recurring billing (and each cycle's order) keep it
    const deal = await ins("deals", { name: "עסקה", pipeline_id: stages.p, stage_id: stages.open, contact_id: contact });
    await ins("deal_lines", { deal_id: deal, description: "x", ...claim });
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stages.won]));
    const fromDeal = await call<string>("select public.order_from_deal($1, $2) as r", [org, deal]);
    expect(await refs("order_lines", "order_id", fromDeal)).toEqual([special]);
    const billing = await call<{ id: string }>("select public.recurring_billing_from_deal($1, $2) as r", [org, deal]);
    expect(await refs("recurring_billing_lines", "billing_id", billing.id)).toEqual([special]);
    const cycleOrder = await asAdmin(async (q) => {
      await q("insert into public.org_modules (organization_id, orders_enabled) values ($1, true) on conflict (organization_id) do update set orders_enabled = true", [org]);
      return (await q<{ r: string }>("select app.recurring_cycle_order($1, $2, $3) as r", [org, billing.id, owner.id])).rows[0].r;
    });
    expect(await refs("order_lines", "order_id", cycleOrder)).toEqual([special]);
    // the special price removed clears it on a cancelled billing's line too
    await asUser(owner.id, (q) => q("update public.recurring_billings set status = 'cancelled', cancel_reason = 'בדיקה' where id = $1", [billing.id]));
    await asUser(owner.id, (q) => q("delete from public.customer_prices where id = $1", [special]));
    expect(await refs("recurring_billing_lines", "billing_id", billing.id)).toEqual([null]);
  });
});

// owner's answers (987) ב and (988) ב (migration _customer_price_stamp_backfill.sql)
describe("special prices made before the stamp, and follow-up deals ((987) ב, (988) ב)", () => {
  it("the one-time stamp takes the creator's current role; a follow-up deal keeps the special price", async () => {
    const owner = await createUser("cp987-owner");
    const org = await createOrg(owner.id, "עסק מחיר ללקוח 6");
    const keeper = await addMember(org, owner.id, "member", "cp987-keeper");
    const leaver = await addMember(org, owner.id, "admin", "cp987-leaver");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"granular_permissions\": true}' where organization_id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
    });
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{edit_catalog}')", [org, keeper.id]));
    const ins = (u: { id: string }, table: string, fields: Record<string, unknown>) =>
      asUser(u.id, async (q) => {
        const keys = Object.keys(fields);
        const sql = `insert into public.${table} (organization_id, ${keys.join(", ")}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) returning id`;
        return (await q<{ id: string }>(sql, [org, ...keys.map((k) => fields[k])])).rows[0].id;
      });
    const product = await ins(owner, "products", { name: "מוצר", price_agorot: 10000 });
    const price = async (u: { id: string }, name: string) => {
      const contact = await ins(owner, "contacts", { first_name: name });
      return { contact, id: await ins(u, "customer_prices", { product_id: product, contact_id: contact, price_agorot: 8000 }) };
    };
    const byOwner = await price(owner, "א");
    const byKeeper = await price(keeper, "ב");
    const byLeaver = await price(leaver, "ג");
    const ids = [byOwner.id, byKeeper.id, byLeaver.id];
    // rows as they were before 021859: no stamp; the admin who made one has since left the business
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.customer_prices set written_by_role = null, written_at = null where id = any ($1::uuid[])", [ids]);
      await q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, leaver.id]);
    });
    const stamps = () =>
      asAdmin(async (q) =>
        (await q<{ id: string; r: string | null; at: boolean }>(
          "select id, written_by_role as r, written_at is not null as at from public.customer_prices where id = any ($1::uuid[])", [ids])).rows);
    const notices: string[] = [];
    const sql = readFileSync(join(MIGRATIONS_DIR, migrationFile("_customer_price_stamp_backfill.sql")), "utf8");
    // AUT-02 (rest) redefines app.run_automation_actions() of _customer_price_stamp_backfill.sql last (the create_project step)
    const later = readFileSync(join(MIGRATIONS_DIR, migrationFile("_automation_create_project.sql")), "utf8");
    // and the per-deal lock of the DEAL-04 / AUT-02 follow-up redefines its app.automation_create_project() last
    const latest = readFileSync(join(MIGRATIONS_DIR, migrationFile("_won_deal_project_one_lock.sql")), "utf8");
    const runIt = () =>
      asAdmin(async (q) => {
        await q(sql);
        await q(later);
        await q(latest);
        const n = await q<{ c: string }>("select count(*)::text as c from public.customer_prices where id = any ($1::uuid[]) and written_by_role is null", [ids]);
        notices.push(n.rows[0].c);
      });
    await runIt();
    const after = new Map((await stamps()).map((r) => [r.id, r]));
    expect(after.get(byOwner.id)).toMatchObject({ r: "owner" });
    expect(after.get(byKeeper.id)).toMatchObject({ r: "member" });
    expect(after.get(byLeaver.id)).toMatchObject({ r: "member" });
    for (const id of ids) expect(after.get(id)?.at).toBe(true);
    // safe to run twice: nothing left, nothing re-stamped
    await asUser(owner.id, (q) => q("update public.customer_prices set price_agorot = 7900 where id = $1", [byKeeper.id]));
    await runIt();
    expect(notices).toEqual(["0", "0"]);
    expect((await stamps()).find((r) => r.id === byKeeper.id)?.r).toBe("owner");
    // the flag is never a person's: a person's write with it set stamps the person's role as usual
    await asUser(keeper.id, async (q) => {
      await q("select set_config('app.customer_price_stamp_backfill', 'on', true)");
      await q("update public.customer_prices set price_agorot = 7800 where id = $1", [byOwner.id]);
    });
    expect((await stamps()).find((r) => r.id === byOwner.id)?.r).toBe("member");

    // (988) ב: create_deal with copy_from_source keeps the special price on the copied line
    const pipeline = await asAdmin(async (q) =>
      (await q<{ p: string; s: string }>("select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1", [org])).rows[0]);
    const ref = byLeaver.id;
    const unit = 8000;
    const source = await ins(owner, "deals", { name: "מקור", pipeline_id: pipeline.p, stage_id: pipeline.s, contact_id: byLeaver.contact });
    await ins(owner, "deal_lines", { deal_id: source, description: "x", quantity: 1, product_id: product, unit_price_agorot: unit, price_source: "customer_price", customer_price_id: ref });
    const rule = await ins(owner, "automations", {
      name: "המשך",
      entity_type: "deal",
      trigger_type: "created",
      trigger_config: "{}",
      conditions: "[]",
      actions: JSON.stringify([{ type: "create_deal", pipeline_id: pipeline.p, copy_from_source: true }]),
      is_active: false,
    });
    await asUser(owner.id, (q) => q("select public.run_automation_now($1, $2)", [rule, source]));
    const copied = await asAdmin(async (q) =>
      (await q<{ s: string; r: string | null }>(
        "select l.price_source as s, l.customer_price_id as r from public.deal_lines l join public.deals d on d.id = l.deal_id where d.previous_deal_id = $1", [source])).rows);
    expect(copied).toEqual([{ s: "customer_price", r: ref }]);
  });
});
