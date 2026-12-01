import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Owner (593) ב (migration contact_company_price_list): when a company has a price list, only owners, admins and catalog
 * editors change a contact's link to it (add, move away, clear); companies without a list stay as before; server writes
 * pass. Merge picks, CON-09's automatic link and conversion follow the same right.
 */
describe("a contact's link to a company with a price list (owner 593 ב)", () => {
  let owner: U, admin: U, manager: U, member: U, editor: U;
  let org: string;
  let list: string, listed: string, plain: string, other: string;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[]) => (await q<T>(sql, params)).rows[0];
  const newContact = (u: U, company: string | null, email: string | null = null) =>
    run(u, async (q) =>
      (await one<{ id: string; company_id: string | null }>(q, "insert into public.contacts (organization_id, first_name, company_id, email) values ($1, 'איש', $2, $3) returning id, company_id", [org, company, email])),
    );
  const link = (u: U, contact: string, company: string | null) =>
    run(u, (q) => q("update public.contacts set company_id = $2 where id = $1", [contact, company]));
  const companyOf = (contact: string) => asAdmin(async (q) => (await one<{ company_id: string | null }>(q, "select company_id from public.contacts where id = $1", [contact])).company_id);
  const HINT = "contact:company_price_list";

  beforeAll(async () => {
    owner = await createUser("ccpl-owner");
    org = await createOrg(owner.id, "עסק מחירוני חברות");
    admin = await addMember(org, owner.id, "admin", "ccpl-admin");
    manager = await addMember(org, owner.id, "manager", "ccpl-manager");
    member = await addMember(org, owner.id, "member", "ccpl-member");
    editor = await addMember(org, owner.id, "member", "ccpl-editor");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ price_lists: true, granular_permissions: true })]);
      await q("insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}')", [org, editor.id]);
      const team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, member.id]);
    });
    list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון חברה') returning id", [org])).id);
    listed = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id, website) values ($1, 'חברה עם מחירון', $2, 'https://listed-price.co.il') returning id", [org, list])).id,
    );
    plain = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה בלי מחירון') returning id", [org])).id);
    other = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה שנייה') returning id", [org])).id);
  });

  it("a member cannot add a contact to a listed company, move one away from it or clear the link", async () => {
    expect((await pgError(newContact(member, listed))).hint).toBe(HINT);
    const mine = (await newContact(member, null)).id;
    expect((await pgError(link(member, mine, listed))).hint).toBe(HINT);
    // a contact of the listed company the member owns
    const held = (await newContact(owner, listed)).id;
    await run(owner, (q) => q("update public.contacts set owner_id = $2 where id = $1", [held, member.id]));
    expect((await pgError(link(member, held, other))).hint).toBe(HINT);
    expect((await pgError(link(member, held, null))).hint).toBe(HINT);
    expect(await companyOf(held)).toBe(listed);
    // other fields of the contact stay the member's to edit
    await run(member, (q) => q("update public.contacts set first_name = 'איש 2' where id = $1", [held]));
  });

  it("owners, admins and catalog editors may; a company without a list stays open to everyone; server writes pass", async () => {
    for (const u of [owner, admin, editor]) {
      const c = (await newContact(u, listed)).id;
      await link(u, c, other);
      await link(u, c, listed);
      await link(u, c, null);
      expect(await companyOf(c)).toBeNull();
    }
    const c = (await newContact(member, plain)).id;
    await link(member, c, other);
    await link(member, c, null);
    expect(await companyOf(c)).toBeNull();
    await asAdmin((q) => q("update public.contacts set company_id = $2 where id = $1", [c, listed]));
    expect(await companyOf(c)).toBe(listed);
  });

  it("a merge pick of the contact's company to or from a listed company needs the right", async () => {
    const keep = (await newContact(member, null)).id;
    const dup = (await newContact(owner, listed)).id;
    await run(owner, (q) => q("update public.contacts set owner_id = $2 where id = $1", [dup, member.id]));
    const merge = (u: U) => run(u, (q) => q("select public.merge_records($1, 'contact', $2, $3, $4)", [org, keep, dup, JSON.stringify({ company_id: "merge" })]));
    expect((await pgError(merge(manager))).hint).toBe(HINT);
    await merge(admin);
    expect(await companyOf(keep)).toBe(listed);
  });

  it("CON-09 links no listed company for a member, but does for an admin", async () => {
    const byMember = await newContact(member, null, "dana@listed-price.co.il");
    expect(byMember.company_id).toBeNull();
    // the same member is linked by domain to a company without a list (the match itself works for them)
    const open = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, website) values ($1, 'חברה פתוחה', 'https://open-price.co.il') returning id", [org])).id,
    );
    expect((await newContact(member, null, "dana@open-price.co.il")).company_id).toBe(open);
    const byAdmin = await newContact(admin, null, "yossi@listed-price.co.il");
    expect(byAdmin.company_id).toBe(listed);
  });

  it("converting a lead into a contact of a listed company passes with the link (owner (594) ג)", async () => {
    // an admin names the listed company on the member's lead (594 ג: only they may), the member converts
    const lead = await insertLead(admin.id, org, { full_name: "ליד חברה", company_name: "חברה עם מחירון", owner_id: member.id });
    // owner (594) ג (021424): the conversion passes with the link
    await run(member, (q) => q("select public.convert_lead($1)", [lead]));
    const contact = await asAdmin(async (q) => (await one<{ converted_contact_id: string }>(q, "select converted_contact_id from public.leads where id = $1", [lead])).converted_contact_id);
    expect(await companyOf(contact)).toBe(listed);
  });
  it("a company merge that moves contacts to or from a listed company needs the right (review of 021423, item 1)", async () => {
    const company = async (name: string, listedOne: boolean) => {
      const id = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, $2) returning id", [org, name])).id);
      if (listedOne) await run(owner, (q) => q("update public.companies set price_list_id = $2 where id = $1", [id, list]));
      return id;
    };
    const withContact = async (companyId: string) => {
      const c = (await newContact(owner, companyId)).id;
      await run(owner, (q) => q("update public.contacts set owner_id = $2 where id = $1", [c, member.id]));
      return c;
    };
    const merge = (u: U, keep: string, dup: string) => run(u, (q) => q("select public.merge_records($1, 'company', $2, $3, '{}')", [org, keep, dup]));
    // an unlisted duplicate with a contact into a listed company
    const keepListed = await company("נשארת עם מחירון", true);
    const dupPlain = await company("כפולה בלי מחירון", false);
    await withContact(dupPlain);
    expect((await pgError(merge(manager, keepListed, dupPlain))).hint).toBe(HINT);
    // a listed duplicate with a binned contact into an unlisted company
    const keepPlain = await company("נשארת בלי מחירון", false);
    const dupListed = await company("כפולה עם מחירון", true);
    const binned = await withContact(dupListed);
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [binned]));
    expect((await pgError(merge(manager, keepPlain, dupListed))).hint).toBe(HINT);
    // no contacts on the duplicate: the manager may
    const empty = await company("כפולה ריקה", false);
    await merge(manager, keepListed, empty);
    // an admin may, and the contact moves
    const moved = await withContact(dupPlain);
    await merge(admin, keepListed, dupPlain);
    expect(await companyOf(moved)).toBe(keepListed);
  });

  it("server paths pass: purging a listed company with a member's contact, and sample data (review of 021423, item 2)", async () => {
    const purge = async (how: "admin" | "job") => {
      const company = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, $2, $3) returning id", [org, `חברה למחיקה ${how}`, list])).id,
      );
      const c = (await newContact(owner, company)).id;
      await run(owner, (q) => q("update public.contacts set owner_id = $2 where id = $1", [c, member.id]));
      await run(admin, (q) => q("update public.companies set deleted_at = now() where id = $1", [company]));
      if (how === "admin") {
        await run(admin, (q) => q("delete from public.companies where id = $1", [company]));
      } else {
        await asAdmin(async (q) => {
          await q("update public.companies set deleted_at = now() - interval '31 days' where id = $1", [company]);
          await q("select app.purge_trash()");
        });
      }
      expect(await asAdmin(async (q) => (await q("select 1 from public.companies where id = $1", [company])).rowCount)).toBe(0);
      expect(await companyOf(c)).toBeNull();
    };
    await purge("admin");
    await purge("job");
    await run(owner, (q) => q("select public.sample_data_add($1)", [org]));
    await run(owner, (q) => q("select public.sample_data_remove($1)", [org]));
  });
});
