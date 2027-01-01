import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const grantKeys = (org: string, keys: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [org, JSON.stringify(keys)]),
  );

/**
 * FSM-01 (migrations field_service, assets_work): the plan key, rights that follow the linked customer record, the links a
 * person may make, the privacy erasure, the merge and the sample / import work rules.
 */
describe("assets installed at a customer (FSM-01)", () => {
  let owner: U, member: U, other: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let contact: string, othersContact: string, company: string, deal: string, product: string, archived: string;

  const insertAsset = (who: U, values: Record<string, unknown>) =>
    asUser(who.id, async (q) => {
      const keys = Object.keys(values);
      const sql = `insert into public.assets (organization_id, name${keys.map((k) => `, ${k}`).join("")}) values ($1, 'מזגן'${keys.map((_, i) => `, $${i + 2}`).join("")}) returning id`;
      return (await q<{ id: string }>(sql, [org, ...Object.values(values)])).rows[0].id;
    });

  beforeAll(async () => {
    owner = await createUser("fsm-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "fsm-member");
    other = await addMember(org, owner.id, "member", "fsm-other");
    viewer = await addMember(org, owner.id, "viewer", "fsm-viewer");
    outsider = await createUser("fsm-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'משה', $2) returning id", [org, member.id])).rows[0].id;
      othersContact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רחל', $2) returning id", [org, other.id])).rows[0].id;
      company = (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה', $2) returning id", [org, member.id])).rows[0].id;
      const stage = (await q<{ id: string; pipeline_id: string }>("select s.id, s.pipeline_id from public.stages s join public.pipelines p on p.id = s.pipeline_id where p.organization_id = $1 and s.kind = 'open' order by s.position limit 1", [org])).rows[0];
      deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'התקנה', $2, $3, $4, $5) returning id", [org, stage.pipeline_id, stage.id, member.id, contact])).rows[0].id;
      product = (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מזגן 1.5 כ\"ס', 300000) returning id", [org])).rows[0].id;
      archived = (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot, archived_at) values ($1, 'ישן', 100, now()) returning id", [org])).rows[0].id;
    });
  });

  it("the key is off in every plan and in the fallback; a write needs it, reading and removing do not", async () => {
    const plans = await asAdmin((q) => q<{ key: string; f: unknown }>("select key, features -> 'field_service' as f from public.plans"));
    for (const p of plans.rows) expect(p.f, p.key).toBe(false);
    const fallback = await asAdmin((q) => q<{ d: { features: Record<string, boolean> } }>("select app.plan_key_defaults() as d"));
    expect(fallback.rows[0].d.features.field_service).toBe(false);
    expect(await pgError(insertAsset(member, { contact_id: contact }))).toMatchObject({ hint: "feature:field_service" });
    await grantKeys(org, { field_service: true });
    const id = await insertAsset(member, { contact_id: contact, product_id: product, serial_number: 'SN-1', installed_on: "2026-01-01", warranty_ends_on: "2027-01-01" });
    await grantKeys(org, { field_service: false });
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.assets where id = $1", [id]))).toBe(1);
    expect(await pgError(asUser(member.id, (q) => q("update public.assets set notes = 'x' where id = $1", [id])))).toMatchObject({ hint: "feature:field_service" });
    expect((await asUser(member.id, (q) => q("delete from public.assets where id = $1", [id]))).rowCount).toBe(1);
    await grantKeys(org, { field_service: true });
  });

  it("rights follow the contact, else the company, else the deal; a viewer reads, never writes", async () => {
    const id = await insertAsset(member, { contact_id: contact, deal_id: deal });
    // 'own' visibility: the other member neither reads nor writes the member's contact's asset
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.assets where id = $1", [id]))).toBe(0);
    expect((await asUser(other.id, (q) => q("update public.assets set notes = 'x' where id = $1", [id]))).rowCount).toBe(0);
    // a contact the person does not read is refused as a link (the BEFORE trigger answers before the policy)
    expect(await pgError(insertAsset(other, { contact_id: contact }))).toMatchObject({ hint: "asset:link" });
    // the owner reads and edits everything; a viewer never writes
    expect((await asUser(owner.id, (q) => q("update public.assets set notes = 'בדיקה' where id = $1", [id]))).rowCount).toBe(1);
    expect(["42501", "P0001"]).toContain((await pgError(insertAsset(viewer, { contact_id: contact }))).code);
    // a company asset follows the company
    const companyAsset = await insertAsset(member, { company_id: company });
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.assets where id = $1", [companyAsset]))).toBe(0);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.assets where id = $1", [companyAsset]))).toBe(1);
    // another business sees nothing and cannot write into this one
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.assets where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.assets (organization_id, name, contact_id) values ($1, 'x', $2)", [org, contact]))))).toMatchObject({ code: "42501" });
  });

  it("a person names a customer, links only records they read, and picks an offerable product", async () => {
    expect(await pgError(insertAsset(member, {}))).toMatchObject({ hint: "asset:customer" });
    expect(await pgError(insertAsset(member, { deal_id: deal }))).toMatchObject({ hint: "asset:customer" });
    // a contact the person cannot read is refused as a link (the member does not read the other member's contact)
    expect(await pgError(insertAsset(member, { company_id: company, contact_id: othersContact }))).toMatchObject({ hint: "asset:link" });
    expect(await pgError(insertAsset(member, { contact_id: contact, product_id: archived }))).toMatchObject({ hint: "asset:product" });
    const id = await insertAsset(member, { contact_id: contact });
    expect(await pgError(asUser(member.id, (q) => q("update public.assets set contact_id = null where id = $1", [id])))).toMatchObject({ hint: "asset:customer" });
    // a deal in the recycle bin cannot be linked
    const binned = await asAdmin(async (q) => {
      const d = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, deleted_at) select $1, 'בסל', pipeline_id, stage_id, $2, now() from public.deals where id = $3 returning id", [org, member.id, deal])).rows[0].id;
      return d;
    });
    expect(await pgError(asUser(member.id, (q) => q("update public.assets set deal_id = $2 where id = $1", [id, binned])))).toMatchObject({ hint: "asset:link" });
    // the former_* columns are the server's
    expect((await pgError(asUser(member.id, (q) => q("update public.assets set former_contact_id = $2 where id = $1", [id, contact])))).code).toBe("42501");
  });

  it("a purge keeps the former contact; its erasure renames the asset, empties its address and notes and erases its history", async () => {
    const victim = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'יוסי כהן', $2) returning id", [org, member.id])).rows[0].id);
    const id = await insertAsset(member, { contact_id: victim, address: "הרצל 1, חיפה", notes: "יוסי כהן, קומה 3" });
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [victim]);
      await q("delete from public.contacts where id = $1", [victim]);
    });
    const kept = await asAdmin(async (q) => (await q<{ contact_id: string | null; former_contact_id: string | null }>("select contact_id, former_contact_id from public.assets where id = $1", [id])).rows[0]);
    expect(kept).toEqual({ contact_id: null, former_contact_id: victim });
    // no record left: owners and admins (and managers) read it, the member no longer does
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.assets where id = $1", [id]))).toBe(0);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.assets where id = $1", [id]))).toBe(1);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, victim]));
    const row = await asAdmin(async (q) => (await q<{ name: string; address: string | null; notes: string | null }>("select name, address, notes from public.assets where id = $1", [id])).rows[0]);
    expect(row).toEqual({ name: "נכס (פרטי הלקוח נמחקו)", address: null, notes: null });
    const history = await asAdmin((q) => q<{ changes: unknown }>("select changes from public.audit_log where entity_type = 'assets' and entity_id = $1", [id]));
    expect(history.rows.length).toBeGreaterThan(0);
    for (const h of history.rows) expect(h.changes).toEqual({ erased: true });
  });

  it("a merge moves the duplicate contact's assets to the kept one", async () => {
    const [keep, dup] = await asAdmin(async (q) => [
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [org, member.id])).rows[0].id,
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה כפול', $2) returning id", [org, member.id])).rows[0].id,
    ]);
    const id = await insertAsset(member, { contact_id: dup });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await q<{ c: string }>("select contact_id as c from public.assets where id = $1", [id])).rows[0].c)).toBe(keep);
  });

  it("an asset keeps a sample record and counts as work on an imported one", async () => {
    const c = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לדוגמה', $2) returning id", [org, member.id])).rows[0].id);
    const before = await asAdmin(async (q) => (await q<{ u: boolean }>("select app.sample_untouched($1, 'contact', $2, app.sample_row($1, 'contact', $2)) as u", [org, c])).rows[0].u);
    expect(before).toBe(true);
    await insertAsset(member, { contact_id: c });
    const after = await asAdmin(async (q) => (await q<{ u: boolean }>("select app.sample_untouched($1, 'contact', $2, app.sample_row($1, 'contact', $2)) as u", [org, c])).rows[0].u);
    expect(after).toBe(false);
    const worked = await asAdmin(async (q) => (await q<{ w: boolean }>("select app.import_record_worked($1, 'contact', $2, now(), null) as w", [org, c])).rows[0].w);
    expect(worked).toBe(true);
  });

  it("the other business's rows stay apart", async () => {
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.assets"))).toBe(0);
    expect(otherOrg).toBeTruthy();
  });
});
