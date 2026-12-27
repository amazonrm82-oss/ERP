import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// PL-05: public.price_bulk_preview / price_bulk_apply (invoker) and the rule app.price_bulk_new
describe("bulk price update by percent (PL-05)", () => {
  let owner: U;
  let manager: U;
  let org: string;
  let otherOwner: U;
  let other: string;
  let top: string;
  let sub: string;
  let elsewhere: string;
  let list: string;
  const products: Record<string, string> = {};

  const on = (orgId: string, key: string, value: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object($2::text, $3::boolean) where organization_id = $1", [
        orgId,
        key,
        value,
      ]),
    );
  const one = async <T>(u: U, sql: string, params: unknown[]) => asUser(u.id, async (q) => (await q<{ v: T }>(sql, params)).rows[0].v);
  const preview = (u: U, target: string, id: string, bp: number, rounding = "agora") =>
    one<{ count: number; fingerprint: string; rows: Array<{ name: string; old_agorot: number; new_agorot: number }>; skipped_discount: number }>(
      u,
      "select public.price_bulk_preview($1, $2, $3, $4, $5) as v",
      [org, target, id, bp, rounding],
    );
  const apply = (u: U, target: string, id: string, bp: number, fingerprint: string, rounding = "agora") =>
    one<{ updated: number }>(u, "select public.price_bulk_apply($1, $2, $3, $4, $5, $6) as v", [org, target, id, bp, rounding, fingerprint]);
  const price = async (id: string) => asAdmin(async (q) => Number((await q<{ v: string }>("select price_agorot::text as v from public.products where id = $1", [id])).rows[0].v));

  beforeAll(async () => {
    owner = await createUser("bp-owner");
    org = await createOrg(owner.id);
    manager = await addMember(org, owner.id, "manager");
    otherOwner = await createUser("bp-other");
    other = await createOrg(otherOwner.id);
    await on(org, "bulk_price_update", true);
    await on(org, "price_lists", true);
    await asUser(owner.id, async (q) => {
      top = (await q<{ id: string }>("insert into public.product_categories (organization_id, name) values ($1, 'עליון') returning id", [org])).rows[0].id;
      sub = (await q<{ id: string }>("insert into public.product_categories (organization_id, name, parent_id) values ($1, 'תת', $2) returning id", [org, top])).rows[0].id;
      elsewhere = (await q<{ id: string }>("insert into public.product_categories (organization_id, name) values ($1, 'אחר') returning id", [org])).rows[0].id;
      const add = async (name: string, cat: string, agorot: number) =>
        (await q<{ id: string }>("insert into public.products (organization_id, name, category_id, price_agorot) values ($1, $2, $3, $4) returning id", [org, name, cat, agorot])).rows[0].id;
      products.a = await add("א", top, 10000);
      products.b = await add("ב", sub, 999);
      products.c = await add("ג", elsewhere, 5000);
      products.z = await add("ז", top, 2000);
      await q("update public.products set archived_at = now() where id = $1", [products.z]);
      list = (await q<{ id: string }>("insert into public.price_lists (organization_id, name) values ($1, 'מחירון') returning id", [org])).rows[0].id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 8000)", [org, list, products.a]);
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, discount_bp) values ($1, $2, $3, 1000)", [org, list, products.b]);
    });
  });

  it("the pure rule equals the shared fixture", async () => {
    const fixture = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/bulk-prices.json"), "utf8")) as Array<{ old: number; bp: number; rounding: string; new: number }>;
    for (const row of fixture) {
      const got = await asAdmin(async (q) => (await q<{ v: string }>("select app.price_bulk_new($1, $2, $3)::text as v", [row.old, row.bp, row.rounding])).rows[0].v);
      expect(Number(got), JSON.stringify(row)).toBe(row.new);
    }
  });

  it("the plan key is basic and up (owner (967) ב)", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'bulk_price_update' as v from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
  });

  it("a category and its sub-categories, never archived products or another category; preview then apply", async () => {
    const p = await preview(owner, "category", top, 1000);
    expect(p.count).toBe(2);
    expect(p.rows.map((r) => [r.name, r.old_agorot, r.new_agorot])).toEqual([
      ["א", 10000, 11000],
      ["ב", 999, 1099],
    ]);
    // a wrong fingerprint is refused
    expect((await pgError(apply(owner, "category", top, 1000, "0".repeat(32)))).hint).toBe("price_bulk:changed");
    // review: the fingerprint holds the new prices too, so another percent or rounding than the preview's is refused
    expect((await pgError(apply(owner, "category", top, 2000, p.fingerprint))).hint).toBe("price_bulk:changed");
    expect((await pgError(apply(owner, "category", top, 1000, p.fingerprint, "shekel"))).hint).toBe("price_bulk:changed");
    expect((await apply(owner, "category", top, 1000, p.fingerprint)).updated).toBe(2);
    expect(await price(products.a)).toBe(11000);
    expect(await price(products.b)).toBe(1099);
    expect(await price(products.c)).toBe(5000);
    expect(await price(products.z)).toBe(2000);
    // the old preview no longer holds
    expect((await pgError(apply(owner, "category", top, 1000, p.fingerprint))).hint).toBe("price_bulk:changed");
    // the product's price history: audit entries
    expect(await asAdmin(async (q) => (await q("select 1 from public.audit_log where entity_id = $1 and action = 'update'", [products.a])).rowCount)).toBeGreaterThan(0);
  });

  it("a price list's fixed prices only; whole shekels", async () => {
    const p = await preview(owner, "price_list", list, 250, "shekel");
    expect(p.skipped_discount).toBe(1);
    expect(p.rows.map((r) => [r.old_agorot, r.new_agorot])).toEqual([[8000, 8200]]);
    expect((await apply(owner, "price_list", list, 250, p.fingerprint, "shekel")).updated).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ v: string }>("select price_agorot::text as v from public.price_list_lines where price_list_id = $1 and price_agorot is not null", [list])).rows[0].v)).toBe("8200");
  });

  it("rights, plan key, range and another business", async () => {
    expect((await pgError(preview(manager, "category", top, 500))).code).toBe("42501");
    expect((await pgError(preview(owner, "category", top, 0))).hint).toBe("price_bulk:percent");
    expect((await pgError(preview(owner, "category", top, 10001))).hint).toBe("price_bulk:percent");
    expect((await pgError(preview(owner, "category", top, -5001))).hint).toBe("price_bulk:percent");
    expect((await pgError(preview(owner, "category", list, 500))).hint).toBe("price_bulk:target");
    // another business's owner learns nothing about this one
    expect((await pgError(asUser(otherOwner.id, (q) => q("select public.price_bulk_preview($1, 'category', $2, 500, 'agora')", [org, top])))).code).toBe("42501");
    // their own business, without the key (the plan holds it since (967) ב: the override takes it away)
    await on(other, "bulk_price_update", false);
    expect(
      (await pgError(asUser(otherOwner.id, (q) => q("select public.price_bulk_preview($1, 'category', $2, 500, 'agora')", [other, top])))).hint,
    ).toBe("feature:bulk_price_update");
    await on(org, "bulk_price_update", false);
    expect((await pgError(preview(owner, "category", top, 500))).hint).toBe("feature:bulk_price_update");
    await on(org, "bulk_price_update", true);
  });

  it("a catalog editor (PRM-01 edit_catalog) may update", async () => {
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, manager.id, ["edit_catalog"]]));
    const p = await preview(manager, "category", elsewhere, -1000);
    expect((await apply(manager, "category", elsewhere, -1000, p.fingerprint)).updated).toBe(1);
    expect(await price(products.c)).toBe(4500);
  });
});
