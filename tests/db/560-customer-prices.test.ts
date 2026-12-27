import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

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
