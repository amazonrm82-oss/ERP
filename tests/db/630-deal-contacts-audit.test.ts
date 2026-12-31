import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline } from "./helpers";

afterAll(closePool);

type U = { id: string };
type Change = Record<string, unknown>;

/**
 * CON-03 follow-up: adding, removing or re-roling a contact on a deal is written to the audit
 * log as a change of the deal, with ids and role names only (never the contact's name). A
 * purge of the contact or the deal cascades without an entry and without failing; a merge
 * moving a link is logged; a privacy erasure leaves nothing of the person in the deal's entries.
 */
describe("contacts on a deal are audited (CON-03)", () => {
  let owner: U, member: U;
  let org: string;
  let pipe: { pipelineId: string; stages: Array<{ id: string }> };

  const newDeal = (name: string) =>
    asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, $2, $3, $4) returning id",
        [org, name, pipe.pipelineId, pipe.stages[0].id])).rows[0].id);
  const newContact = (first: string, last = "כהנוביץ") =>
    asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, last_name) values ($1, $2, $3) returning id", [org, first, last])).rows[0].id);
  const roleId = (key: string) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from public.deal_contact_roles where organization_id = $1 and key = $2", [org, key])).rows[0].id);
  const entries = (deal: string) =>
    asAdmin(async (q) =>
      (await q<{ c: Change; actor_id: string | null }>(
        "select changes as c, actor_id from public.audit_log where entity_type = 'deals' and entity_id = $1 and (changes ? 'deal_contact' or changes ? 'deal_contact_role') order by created_at, id",
        [deal],
      )).rows);

  beforeAll(async () => {
    owner = await createUser("dca-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member");
    pipe = await defaultPipeline(org);
  });

  it("logs an add, a role change and a removal on the deal, by the person, with ids and role names only", async () => {
    const deal = await newDeal("עסקה מבוקרת");
    const person = await newContact("שולמית");
    const decider = await roleId("decision_maker");
    const finance = await roleId("finance");
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id, role_id) values ($1, $2, $3, $4)", [org, deal, person, decider]));
    await asUser(member.id, (q) => q("update public.deal_contacts set role_id = $1 where deal_id = $2 and contact_id = $3", [finance, deal, person]));
    // an update that changes nothing logs nothing
    await asUser(member.id, (q) => q("update public.deal_contacts set role_id = $1 where deal_id = $2 and contact_id = $3", [finance, deal, person]));
    await asUser(member.id, (q) => q("delete from public.deal_contacts where deal_id = $1 and contact_id = $2", [deal, person]));

    const rows = await entries(deal);
    expect(rows.map((r) => r.c)).toEqual([
      { deal_contact: { old: null, new: person }, deal_contact_role: { old: null, new: "מקבל החלטה" } },
      { deal_contact: { old: person, new: person }, deal_contact_role: { old: "מקבל החלטה", new: "איש כספים" } },
      { deal_contact: { old: person, new: null }, deal_contact_role: { old: "איש כספים", new: null } },
    ]);
    expect(rows.every((r) => r.actor_id === member.id)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("שולמית");
  });

  it("a purge of the contact or of the deal cascades without an entry and without failing", async () => {
    const deal = await newDeal("עסקה למחיקה");
    const person = await newContact("רחל");
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, person]));
    expect(await entries(deal)).toHaveLength(1);
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [person]);
      expect((await q("delete from public.contacts where id = $1", [person])).rowCount).toBe(1);
    });
    expect(await entries(deal)).toHaveLength(1);

    const other = await newContact("לאה");
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, other]));
    await asUser(owner.id, async (q) => {
      await q("update public.deals set deleted_at = now() where id = $1", [deal]);
      expect((await q("delete from public.deals where id = $1", [deal])).rowCount).toBe(1);
    });
    const deleted = await asAdmin(async (q) =>
      (await q<{ n: number }>("select count(*)::int as n from public.deal_contacts where deal_id = $1", [deal])).rows[0].n);
    expect(deleted).toBe(0);
    // the deal's purge wrote no entry for the link that went with it: only the two adds stay
    expect((await entries(deal)).map((r) => r.c.deal_contact)).toEqual([{ old: null, new: person }, { old: null, new: other }]);
  });

  it("deleting the business cascades its links without an entry and without failing", async () => {
    const boss = await createUser("dca-gone-owner");
    const gone = await createOrg(boss.id);
    const gonePipe = await defaultPipeline(gone);
    const deal = await asUser(boss.id, async (q) => {
      const d = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה בעסק שנמחק', $2, $3) returning id",
        [gone, gonePipe.pipelineId, gonePipe.stages[0].id])).rows[0].id;
      const c = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'נועה') returning id", [gone])).rows[0].id;
      await q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [gone, d, c]);
      return d;
    });
    expect(await entries(deal)).toHaveLength(1);
    // audit_log rows cascade with the business, so watch what is written during the deletion itself;
    // the transaction is rolled back, leaving the schema as it was
    const written = await asAdmin(async (q) => {
      await q("create temp table seen_audit (changes jsonb) on commit drop");
      await q(`create function pg_temp.seen_audit() returns trigger language plpgsql as $$
               begin insert into seen_audit values (new.changes); return null; end $$`);
      await q("create trigger zz_seen_audit after insert on public.audit_log for each row execute function pg_temp.seen_audit()");
      expect((await q("delete from public.organizations where id = $1", [gone])).rowCount).toBe(1);
      const n = (await q<{ n: number }>("select count(*)::int as n from seen_audit where changes ? 'deal_contact'")).rows[0].n;
      throw new Error(`rollback:${n}`);
    }).catch((error: Error) => {
      if (!error.message.startsWith("rollback:")) throw error;
      return Number(error.message.slice("rollback:".length));
    });
    expect(written).toBe(0);
  });

  it("deleting a role in use clears it on the link without an entry", async () => {
    const deal = await newDeal("עסקה עם תפקיד שנמחק");
    const person = await newContact("אסנת");
    const role = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deal_contact_roles (organization_id, name) values ($1, 'יועצת') returning id", [org])).rows[0].id);
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id, role_id) values ($1, $2, $3, $4)", [org, deal, person, role]));
    expect(await entries(deal)).toHaveLength(1);
    await asUser(owner.id, (q) => q("delete from public.deal_contact_roles where id = $1", [role]));
    const link = await asAdmin(async (q) => (await q<{ role_id: string | null }>("select role_id from public.deal_contacts where deal_id = $1", [deal])).rows[0]);
    expect(link.role_id).toBeNull();
    expect(await entries(deal)).toHaveLength(1);
  });

  it("a contact merge that moves the link is logged as the contact replaced on the deal", async () => {
    const deal = await newDeal("עסקה למיזוג");
    const keep = await newContact("דינה");
    const dup = await newContact("דינה ב");
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, dup]));
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
    const changes = (await entries(deal)).map((r) => r.c.deal_contact);
    expect(changes[0]).toEqual({ old: null, new: dup });
    // the link now names the kept contact; the history shows the change of contact, never a name
    const now = await asAdmin(async (q) => (await q<{ contact_id: string }>("select contact_id from public.deal_contacts where deal_id = $1", [deal])).rows);
    expect(now).toEqual([{ contact_id: keep }]);
    expect(changes.slice(1)).toContainEqual({ old: dup, new: keep });
  });

  it("a clashing link that goes with the merged duplicate writes nothing", async () => {
    const deal = await newDeal("עסקה עם שניהם");
    const keep = await newContact("מירב");
    const dup = await newContact("מירב ב");
    for (const c of [keep, dup]) {
      await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, c]));
    }
    expect(await entries(deal)).toHaveLength(2);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
    const now = await asAdmin(async (q) => (await q<{ contact_id: string }>("select contact_id from public.deal_contacts where deal_id = $1", [deal])).rows);
    expect(now).toEqual([{ contact_id: keep }]);
    expect(await entries(deal)).toHaveLength(2);
  });

  it("a privacy erasure of the contact leaves nothing of the person in the deal's entries", async () => {
    const deal = await newDeal("עסקה לפרטיות");
    const person = await newContact("ציפורה", "פרטית");
    await asUser(member.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, person]));
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [person]);
      await q("delete from public.contacts where id = $1", [person]);
      await q("select public.audit_erase_record($1, 'contacts', $2)", [org, person]);
    });
    const rows = await entries(deal);
    expect(rows).toHaveLength(1);
    const roleNames = await asAdmin(async (q) =>
      (await q<{ name: string }>("select name from public.deal_contact_roles where organization_id = $1", [org])).rows.map((r) => r.name));
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    // every value the entries hold is a uuid, a role name of the business, or null: nothing of the person
    for (const { c } of rows) {
      expect(Object.keys(c).every((k) => k === "deal_contact" || k === "deal_contact_role")).toBe(true);
      const pair = c.deal_contact as { old: unknown; new: unknown };
      for (const v of [pair.old, pair.new]) expect(v === null || (typeof v === "string" && uuid.test(v))).toBe(true);
      const role = c.deal_contact_role as { old: unknown; new: unknown } | undefined;
      for (const v of role ? [role.old, role.new] : []) expect(v === null || (typeof v === "string" && roleNames.includes(v))).toBe(true);
    }
    expect(rows[0].c.deal_contact).toEqual({ old: null, new: person });
  });
});
