import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

/**
 * EXP-01 (owner, 26 December 2026, answer (903) ג; migration expenses): expenses with categories, a supplier, VAT, a
 * receipt and a deal; a module switch and the plan key `expenses`, basic and up (owner (967) ב).
 */
describe("expenses (EXP-01)", () => {
  let owner: { id: string };
  let manager: { id: string };
  let member: { id: string };
  let org: string;
  let deal: string;
  let company: string;
  let category: string;

  const setKey = (on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('expenses', $2::boolean) where organization_id = $1", [org, on]),
    );
  const addExpense = (userId: string, extra = "", params: unknown[] = []) =>
    asUser(userId, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot${extra ? `, ${extra}` : ""}) values ($1, '2026-12-01', 11800, 1800${params.map((_, i) => `, $${i + 2}`).join("")}) returning id`,
          [org, ...params],
        )
      ).rows[0].id,
    );

  beforeAll(async () => {
    owner = await createUser("exp-owner");
    org = await createOrg(owner.id, "עסק עם הוצאות");
    manager = await addMember(org, owner.id, "manager", "exp-manager");
    member = await addMember(org, owner.id, "member", "exp-member");
    const { pipelineId, stages } = await defaultPipeline(org);
    deal = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [org, pipelineId, stages[0].id])).rows[0].id,
    );
    company = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'ספק בע\"מ') returning id", [org])).rows[0].id);
    category = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.expense_categories where organization_id = $1 order by position limit 1", [org])).rows[0].id);
  });

  it("the plan key is basic and up (owner (967) ב), off in app.plan_key_defaults()", async () => {
    const plans = await asAdmin((q) => q<{ key: string; on: unknown }>("select key, features -> 'expenses' as on from public.plans"));
    expect(plans.rows.length).toBeGreaterThan(0);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const plan of plans.rows) expect(plan.on, plan.key).toBe(expected[plan.key]);
    const fallback = await asAdmin((q) => q<{ v: unknown }>("select app.plan_key_defaults() -> 'features' -> 'expenses' as v"));
    expect(fallback.rows[0].v).toBe(false);
  });

  it("seeds eight categories and caps the list at 50", async () => {
    expect(await asAdmin((q) => count(q, "select 1 from public.expense_categories where organization_id = $1", [org]))).toBe(8);
    await asAdmin((q) => q("insert into public.expense_categories (organization_id, name) select $1, 'קטגוריה ' || g from generate_series(1, 42) g", [org]));
    const error = await pgError(asUser(owner.id, (q) => q("insert into public.expense_categories (organization_id, name) values ($1, 'אחת יותר')", [org])));
    expect(error.hint).toBe("expense_categories:max");
    await asAdmin((q) => q("delete from public.expense_categories where organization_id = $1 and name like 'קטגוריה %'", [org]));
  });

  it("refuses a new or changed expense without the key; deleting stays allowed", async () => {
    await setKey(false);
    expect((await pgError(addExpense(owner.id))).hint).toBe("feature:expenses");
    await setKey(true);
    const id = await addExpense(owner.id);
    await setKey(false);
    const changed = await pgError(asUser(owner.id, (q) => q("update public.expenses set description = 'x' where id = $1", [id])));
    expect(changed.hint).toBe("feature:expenses");
    expect(await asUser(owner.id, async (q) => (await q("delete from public.expenses where id = $1", [id])).rowCount)).toBe(1);
    await setKey(true);
  });

  it("switching the module on needs the key", async () => {
    await setKey(false);
    const error = await pgError(asUser(owner.id, (q) => q("insert into public.org_modules (organization_id, expenses_enabled) values ($1, true)", [org])));
    expect(error.hint).toBe("feature:expenses");
    await setKey(true);
    await asUser(owner.id, (q) => q("insert into public.org_modules (organization_id, expenses_enabled) values ($1, true)", [org]));
    expect((await asAdmin((q) => q<{ on: boolean }>("select expenses_enabled as on from public.org_modules where organization_id = $1", [org]))).rows[0].on).toBe(true);
  });

  it("keeps the shape: VAT within the amount, one supplier record, server-kept author", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot) values ($1, '2026-12-01', 100, 101)", [org])))).code).toBe("23514");
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'רואה') returning id", [org])).rows[0].id);
    const both = await pgError(addExpense(owner.id, "supplier_company_id, supplier_contact_id", [company, contact]));
    expect(both.code).toBe("23514");
    const id = await addExpense(manager.id, "category_id, supplier_company_id, deal_id", [category, company, deal]);
    const row = (await asAdmin((q) => q<{ created_by: string; updated_by: string }>("select created_by, updated_by from public.expenses where id = $1", [id]))).rows[0];
    expect(row).toEqual({ created_by: manager.id, updated_by: manager.id });
    await asUser(owner.id, (q) => q("update public.expenses set description = 'שונה' where id = $1", [id]));
    const after = (await asAdmin((q) => q<{ created_by: string; updated_by: string }>("select created_by, updated_by from public.expenses where id = $1", [id]))).rows[0];
    expect(after).toEqual({ created_by: manager.id, updated_by: owner.id });
  });

  it("a person picks only an active category and links nothing in the recycle bin", async () => {
    await asAdmin((q) => q("update public.expense_categories set is_active = false where id = $1", [category]));
    expect((await pgError(addExpense(owner.id, "category_id", [category]))).hint).toBe("expense:category");
    await asAdmin((q) => q("update public.expense_categories set is_active = true where id = $1", [category]));
    await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [deal]));
    expect((await pgError(addExpense(owner.id, "deal_id", [deal]))).hint).toBe("expense:link");
    await asAdmin((q) => q("update public.deals set deleted_at = null where id = $1", [deal]));
  });

  it("a receipt is a PDF or an image, read and removed by whoever sees costs, and goes with its expense", async () => {
    const id = await addExpense(manager.id);
    const word = await pgError(
      asUser(manager.id, (q) =>
        q(
          "insert into public.files (organization_id, expense_id, name, mime_type, size_bytes) values ($1, $2, 'x.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 10)",
          [org, id],
        ),
      ),
    );
    expect(word.hint).toBe("file:document_type");
    const file = await asUser(manager.id, async (q) =>
      (await q<{ id: string }>("insert into public.files (organization_id, expense_id, name, mime_type, size_bytes) values ($1, $2, 'קבלה.pdf', 'application/pdf', 10) returning id", [org, id])).rows[0].id,
    );
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.files where id = $1", [file]))).toBe(1);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.files where id = $1", [file]))).toBe(0);
    const byMember = await pgError(
      asUser(member.id, (q) => q("insert into public.files (organization_id, expense_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 10)", [org, id])),
    );
    expect(byMember.code).toBe("42501");
    // never on a note or as a version; one subject
    const twoSubjects = await pgError(
      asAdmin((q) => q("insert into public.files (organization_id, expense_id, deal_id, name, mime_type, size_bytes) values ($1, $2, $3, 'x.pdf', 'application/pdf', 1)", [org, id, deal])),
    );
    expect(twoSubjects.code).toBe("23514");
    await asUser(owner.id, (q) => q("delete from public.expenses where id = $1", [id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1", [file]))).toBe(0);
  });

  it("a contact or company merge moves the duplicate's expenses to the kept record", async () => {
    const keep = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'ספק א') returning id", [org])).rows[0].id);
    const dup = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'ספק א כפול') returning id", [org])).rows[0].id);
    const id = await addExpense(owner.id, "supplier_company_id", [dup]);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'company', $2, $3)", [org, keep, dup]));
    const row = (await asAdmin((q) => q<{ s: string | null }>("select supplier_company_id as s from public.expenses where id = $1", [id]))).rows[0];
    expect(row.s).toBe(keep);
  });

  it("an expense naming a record is work: sample data keeps it and an import undo counts it", async () => {
    const supplier = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'ספק מיובא') returning id", [org])).rows[0].id);
    const before = await asAdmin(async (q) =>
      (await q<{ w: boolean }>("select app.import_record_worked($1, 'company', $2, now() - interval '1 hour', gen_random_uuid()) as w", [org, supplier])).rows[0].w,
    );
    expect(before).toBe(false);
    await addExpense(owner.id, "supplier_company_id", [supplier]);
    const after = await asAdmin(async (q) =>
      (await q<{ w: boolean }>("select app.import_record_worked($1, 'company', $2, now() - interval '1 hour', gen_random_uuid()) as w", [org, supplier])).rows[0].w,
    );
    expect(after).toBe(true);
    const untouched = await asAdmin(async (q) =>
      (await q<{ u: boolean }>("select app.sample_untouched($1, 'deal', $2, app.sample_row($1, 'deal', $2)) as u", [org, deal])).rows[0].u,
    );
    expect(untouched).toBe(false);
  });

  it("a read-only business keeps its expenses readable but not writable", async () => {
    const id = await addExpense(owner.id);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(owner.id, (q) => count(q, "select 1 from public.expenses where id = $1", [id]))).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("update public.expenses set description = 'x' where id = $1", [id])).rowCount)).toBe(0);
      expect(await asUser(owner.id, async (q) => (await q("delete from public.expenses where id = $1", [id])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("an outsider learns nothing: no read, no write, no quota or plan message", async () => {
    const outsider = await createUser("exp-outsider");
    await createOrg(outsider.id, "עסק אחר");
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.expenses where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(addExpense(outsider.id))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.expense_categories (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
  });
});
