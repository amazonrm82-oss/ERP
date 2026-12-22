import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-154 ד (weekly review of 1 December 2026), migration 021601: the server's price-list approval stamps
 * (pricing_changed_by / _role / _at on price_lists and price_list_lines, 021422) no longer reach the audit log on update.
 * A restamp alone writes no entry; an update that changes other columns too logs only them.
 *
 * And the "business reset does not keep approval_requests" follow-up, checked against the one reset there is (021195, the
 * one-off reset of one business, pasted 9 November 2026, before approval_requests existed): the script names no approval
 * table; a quote's, order's or deal's request goes with its record by the foreign key's cascade, and a price list's request
 * stays with its kept list (as the list's stamps and app.price_list_changers do), so the reset keeps the approval of every
 * price list it keeps and drops only requests whose subject it removes.
 */
describe("price-list approval stamps in the audit log (RVW-154 ד)", () => {
  let owner: U, member: U;
  let org: string;
  let product: string, list: string, line: string, second: string;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const entries = (table: "price_lists" | "price_list_lines", id: string) =>
    asAdmin(async (q) =>
      (
        await q<{ action: string; changes: Record<string, unknown> }>(
          "select action, changes from public.audit_log where organization_id = $1 and entity_type = $2 and entity_id = $3 order by created_at, id",
          [org, table, id],
        )
      ).rows,
    );
  const stampAt = (table: "price_lists" | "price_list_lines", id: string) =>
    asAdmin(async (q) => (await q<{ at: string | null; by: string | null }>(`select pricing_changed_at::text as at, pricing_changed_by as by from public.${table} where id = $1`, [id])).rows[0]);
  const STAMPS = ["pricing_changed_by", "pricing_changed_role", "pricing_changed_at"];

  beforeAll(async () => {
    owner = await createUser("psa-owner");
    org = await createOrg(owner.id, "עסק חותמות מחירון");
    member = await addMember(org, owner.id, "member", "psa-member");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [
        org,
        JSON.stringify({ products: true, price_lists: true, approvals: true, granular_permissions: true }),
      ]);
      await q("insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}')", [org, member.id]);
    });
    product = await run(owner, async (q) => (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר', 10000) returning id", [org])).rows[0].id);
    second = await run(owner, async (q) => (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר שני', 10000) returning id", [org])).rows[0].id);
    list = await run(member, async (q) => (await q<{ id: string }>("insert into public.price_lists (organization_id, name) values ($1, 'מחירון') returning id", [org])).rows[0].id);
    line = await run(member, async (q) =>
      (await q<{ id: string }>("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 9000) returning id", [org, list, product])).rows[0].id,
    );
    await run(member, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 8000)", [org, list, second]));
  });

  it("a catalog restamp of a line changes only its stamps and writes no audit entry", async () => {
    const before = await entries("price_list_lines", line);
    const stampBefore = await stampAt("price_list_lines", line);
    expect(stampBefore.by).toBe(member.id);
    // a non-admin's catalog price change restamps every line of the product (products_zz_price_list_restamp)
    await run(member, (q) => q("update public.products set price_agorot = 11000 where id = $1", [product]));
    const stampAfter = await stampAt("price_list_lines", line);
    expect(stampAfter.at).not.toBe(stampBefore.at);
    expect(await entries("price_list_lines", line)).toEqual(before);
  });

  it("a stamp-only update of a list writes no audit entry", async () => {
    const before = await entries("price_lists", list);
    // a non-admin's line removal stamps the list (its own pricing changed), nothing else of the list
    const listStampBefore = await stampAt("price_lists", list);
    await run(member, (q) => q("delete from public.price_list_lines where price_list_id = $1 and product_id = $2", [list, second]));
    expect((await stampAt("price_lists", list)).at).not.toBe(listStampBefore.at);
    expect(await entries("price_lists", list)).toEqual(before);
  });

  it("an update that also changes other columns logs them without the stamps", async () => {
    const before = await entries("price_list_lines", line);
    const stampBefore = await stampAt("price_list_lines", line);
    await run(member, (q) => q("update public.price_list_lines set price_agorot = 8500 where id = $1", [line]));
    expect((await stampAt("price_list_lines", line)).at).not.toBe(stampBefore.at);
    const after = await entries("price_list_lines", line);
    expect(after.length).toBe(before.length + 1);
    const entry = after[after.length - 1];
    expect(entry.action).toBe("update");
    expect(entry.changes).toMatchObject({ price_agorot: { old: 9000, new: 8500 } });
    for (const key of STAMPS) expect(Object.keys(entry.changes)).not.toContain(key);

    const listBefore = await entries("price_lists", list);
    await run(member, (q) => q("update public.price_lists set valid_to = current_date + 30 where id = $1", [list]));
    const listAfter = await entries("price_lists", list);
    expect(listAfter.length).toBe(listBefore.length + 1);
    const listEntry = listAfter[listAfter.length - 1];
    expect(Object.keys(listEntry.changes)).toContain("valid_to");
    for (const key of STAMPS) expect(Object.keys(listEntry.changes)).not.toContain(key);
  });

  it("every other table still logs its columns as before, and a deleted line's snapshot keeps its stamps", async () => {
    // a product's change is logged as always
    const productEntries = await asAdmin(async (q) =>
      (await q<{ changes: Record<string, unknown> }>("select changes from public.audit_log where entity_type = 'products' and entity_id = $1 and action = 'update'", [product])).rows,
    );
    expect(productEntries.some((e) => "price_agorot" in e.changes)).toBe(true);
    await run(owner, (q) => q("delete from public.price_list_lines where id = $1", [line]));
    const deleted = (await entries("price_list_lines", line)).filter((e) => e.action === "delete");
    expect(deleted).toHaveLength(1);
    expect(Object.keys(deleted[0].changes)).toEqual(expect.arrayContaining(STAMPS));
  });
});

describe("the business reset and approval_requests (RVW-154 ד)", () => {
  const SQL = readFileSync(path.join(__dirname, "../../supabase/migrations/20261006021195_org_reset_arizot.sql"), "utf8");
  const RESET_ID = "e3bcb98c-2cd7-47f9-ab61-e0f233a66305";

  it("a request of a removed record goes with it; a kept price list keeps its approval", async () => {
    const owner = await createUser("psa-reset-owner");
    const org = await createOrg(owner.id, "עסק לאיפוס אישורים");
    const pipe = await defaultPipeline(org);
    const { deal, list } = await asUser(owner.id, async (q) => {
      const d = (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [
          org,
          pipe.pipelineId,
          pipe.stages[0].id,
        ])
      ).rows[0].id;
      const l = (await q<{ id: string }>("insert into public.price_lists (organization_id, name) values ($1, 'מחירון שנשאר') returning id", [org])).rows[0].id;
      return { deal: d, list: l };
    });
    const fp = "a".repeat(64);
    await asAdmin(async (q) => {
      await q(
        "insert into public.approval_requests (organization_id, subject_type, deal_id, fingerprint, steps, status) values ($1, 'deal', $2, $3, '[]', 'approved')",
        [org, deal, fp],
      );
      await q(
        "insert into public.approval_requests (organization_id, subject_type, price_list_id, fingerprint, steps, status) values ($1, 'price_list', $2, $3, '[]', 'approved')",
        [org, list, fp],
      );
    });
    await asAdmin((q) => q(SQL.replaceAll(RESET_ID, org)));
    const left = await asAdmin(async (q) =>
      (await q<{ subject_type: string; price_list_id: string | null }>("select subject_type, price_list_id from public.approval_requests where organization_id = $1", [org])).rows,
    );
    expect(left).toEqual([{ subject_type: "price_list", price_list_id: list }]);
    expect(await asAdmin(async (q) => (await q("select 1 from public.deals where id = $1", [deal])).rowCount)).toBe(0);
  });
});
