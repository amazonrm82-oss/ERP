import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";
import { staleConstraints, staleGrants, stalePolicies, staleRestores, staleTriggers } from "./rerun";

afterAll(closePool);

type U = { id: string; email: string };
type Row = { record_type: string; record_id: string; removable: boolean };

const TABLE: Record<string, string> = { lead: "leads", contact: "contacts", company: "companies", deal: "deals", task: "tasks" };

// one sample record by what it is (they are all created in one transaction, so their order is not fixed)
const sampleId = (orgId: string, table: string, where: string) =>
  asAdmin(async (q) => (await q<{ id: string }>(`select id from public.${table} where organization_id = $1 and ${where}`, [orgId])).rows[0].id);

// USR-04: the setup checklist can be closed; sample data is added in one call and noted in app.sample_records.
describe("setup checklist and sample data (USR-04)", () => {
  let owner: U, admin: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string;

  const add = (userId: string, orgId: string) => asUser(userId, (q) => q<{ r: { created: number } }>("select public.sample_data_add($1) as r", [orgId]));
  const records = (userId: string, orgId: string) =>
    asUser(userId, async (q) => (await q<Row>("select * from public.sample_data_records($1)", [orgId])).rows);

  beforeAll(async () => {
    owner = await createUser("owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin");
    manager = await addMember(org, owner.id, "manager");
    member = await addMember(org, owner.id, "member");
    outsider = await createUser("outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  describe("closing the checklist", () => {
    const hidden = (id: string) =>
      asAdmin(async (q) => (await q<{ h: string | null }>("select setup_checklist_hidden_at as h from public.organizations where id = $1", [id])).rows[0].h);
    const hide = (userId: string, id: string, value: string | null) =>
      asUser(userId, (q) => q("update public.organizations set setup_checklist_hidden_at = $2 where id = $1 returning id", [id, value]));

    it("starts shown; owners and admins close and reopen it", async () => {
      expect(await hidden(org)).toBeNull();
      expect((await hide(owner.id, org, new Date().toISOString())).rowCount).toBe(1);
      expect(await hidden(org)).not.toBeNull();
      expect((await hide(admin.id, org, null)).rowCount).toBe(1);
      expect(await hidden(org)).toBeNull();
    });

    it("a manager, a member, another business and anon cannot", async () => {
      const now = new Date().toISOString();
      expect((await hide(manager.id, org, now)).rowCount).toBe(0);
      expect((await hide(member.id, org, now)).rowCount).toBe(0);
      expect((await hide(outsider.id, org, now)).rowCount).toBe(0);
      expect(await hidden(org)).toBeNull();
      // without WHERE: only the caller's own business
      await asUser(outsider.id, (q) => q("update public.organizations set setup_checklist_hidden_at = now()"));
      expect(await hidden(org)).toBeNull();
      expect(await hidden(otherOrg)).not.toBeNull();
      const err = await pgError(asAnon((q) => q("update public.organizations set setup_checklist_hidden_at = now() where id = $1", [org])));
      expect(err.code).toBe("42501");
    });
  });

  describe("sample data", () => {
    it("only owners and admins of the business may add or list it; anon may not call it", async () => {
      for (const u of [manager, member, outsider]) {
        expect((await pgError(add(u.id, org))).code).toBe("42501");
        expect((await pgError(records(u.id, org))).code).toBe("42501");
      }
      expect((await pgError(asAnon((q) => q("select public.sample_data_add($1)", [org])))).code).toBe("42501");
      expect((await pgError(asAnon((q) => q("select * from public.sample_data_records($1)", [org])))).code).toBe("42501");
      expect(await records(owner.id, org)).toEqual([]);
    });

    it("adds a company, two contacts, three leads, a deal and two tasks, named and tagged as sample data", async () => {
      const res = await add(owner.id, org);
      expect(res.rows[0].r.created).toBe(9);
      const rows = await records(admin.id, org);
      const byType = (t: string) => rows.filter((r) => r.record_type === t).map((r) => r.record_id);
      expect(byType("company")).toHaveLength(1);
      expect(byType("contact")).toHaveLength(2);
      expect(byType("lead")).toHaveLength(3);
      expect(byType("deal")).toHaveLength(1);
      expect(byType("task")).toHaveLength(2);

      await asAdmin(async (q) => {
        const tag = (await q<{ id: string }>("select id from public.tags where organization_id = $1 and name = 'דוגמה'", [org])).rows[0].id;
        for (const r of rows) {
          const table = TABLE[r.record_type];
          const nameCol = table === "leads" ? "full_name" : table === "contacts" ? "full_name" : table === "tasks" ? "title" : "name";
          const row = (
            await q<{ n: string; owner_id: string; org: string }>(
              `select ${nameCol} as n, owner_id, organization_id as org from public.${table} where id = $1`,
              [r.record_id],
            )
          ).rows[0];
          expect(row.org).toBe(org);
          expect(row.n.endsWith("(דוגמה)")).toBe(true);
          expect(row.owner_id).toBe(owner.id);
          if (table !== "tasks") {
            expect(await count(q, `select 1 from public.${table} where id = $1 and $2 = any (tag_ids)`, [r.record_id, tag])).toBe(1);
          }
        }
        // automations do not react, and nobody is notified
        const ids = rows.map((r) => r.record_id);
        expect(await count(q, "select 1 from public.outbox_events where entity_id = any ($1) and coalesce(payload ->> 'origin', '') <> 'automation'", [ids])).toBe(0);
        expect(await count(q, "select 1 from public.notifications where entity_id = any ($1)", [ids])).toBe(0);
      });
    });

    it("cannot be added twice while it is there", async () => {
      const err = await pgError(add(admin.id, org));
      expect(err.code).toBe("P0001");
      expect(err.hint).toBe("sample:exists");
    });

    it("a read-only business cannot add it", async () => {
      await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [otherOrg]));
      expect((await pgError(add(outsider.id, otherOrg))).code).toBe("42501");
      await asAdmin((q) => q("update public.organizations set status = 'trial' where id = $1", [otherOrg]));
    });

    it("a real record tagged 'דוגמה' is not sample data", async () => {
      const real = await insertLead(owner.id, org, { full_name: "לקוח אמיתי" });
      await asUser(owner.id, (q) =>
        q("update public.leads set tag_ids = array(select id from public.tags where organization_id = $1 and name = 'דוגמה') where id = $2", [org, real]),
      );
      expect((await records(owner.id, org)).map((r) => r.record_id)).not.toContain(real);
    });

    it("one call removes it all, notes included; the real records stay", async () => {
      const rows = await records(owner.id, org);
      const res = await asUser(owner.id, (q) => q<{ r: { removed: number; kept: number } }>("select public.sample_data_remove($1) as r", [org]));
      expect(res.rows[0].r).toEqual({ removed: 9, kept: 0 });
      expect(await records(owner.id, org)).toEqual([]);
      await asAdmin(async (q) => {
        for (const r of rows) {
          expect(await count(q, `select 1 from public.${TABLE[r.record_type]} where id = $1`, [r.record_id])).toBe(0);
        }
        // the real lead stays
        expect(await count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'לקוח אמיתי'", [org])).toBe(1);
      });
      // and it can be added again
      expect((await add(owner.id, org)).rows[0].r.created).toBe(9);
    });

    it("only owners and admins of a writable business may remove it", async () => {
      for (const u of [manager, member, outsider]) {
        expect((await pgError(asUser(u.id, (q) => q("select public.sample_data_remove($1)", [org])))).code).toBe("42501");
      }
      expect((await pgError(asAnon((q) => q("select public.sample_data_remove($1)", [org])))).code).toBe("42501");
      await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
      expect((await pgError(asUser(owner.id, (q) => q("select public.sample_data_remove($1)", [org])))).code).toBe("42501");
      await asAdmin((q) => q("update public.organizations set status = 'trial' where id = $1", [org]));
      expect(await records(owner.id, org)).toHaveLength(9);
    });

    it("stays inside the business: another business gets its own and does not see these", async () => {
      expect((await add(outsider.id, otherOrg)).rows[0].r.created).toBe(9);
      const mine = (await records(owner.id, org)).map((r) => r.record_id);
      const theirs = (await records(outsider.id, otherOrg)).map((r) => r.record_id);
      expect(mine.filter((id) => theirs.includes(id))).toEqual([]);
      expect((await pgError(records(outsider.id, org))).code).toBe("42501");
    });

    it("clients cannot touch app.sample_records directly", async () => {
      const err = await pgError(asUser(owner.id, (q) => q("select * from app.sample_records")));
      expect(err.code).toBe("42501");
    });

    it("a plan limit still applies (the whole set or nothing)", async () => {
      const third = await createUser("third");
      const org3 = await createOrg(third.id, "עסק שלישי");
      await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"max_records": 2}'::jsonb where organization_id = $1`, [org3]));
      const err = await pgError(add(third.id, org3));
      expect(err.hint).toBe("limit:max_records");
      expect(await records(third.id, org3)).toEqual([]);
    });
  });

  describe("only untouched sample records are removable", () => {
    let o: U, org4: string;
    let rows: Row[];
    const ids = (type: string) => rows.filter((r) => r.record_type === type).map((r) => r.record_id);
    const removable = async () => new Map((await records(o.id, org4)).map((r) => [r.record_id, r.removable]));

    beforeAll(async () => {
      o = await createUser("owner4");
      org4 = await createOrg(o.id, "עסק רביעי");
      await add(o.id, org4);
      rows = await records(o.id, org4);
    });

    it("all start removable; moving one to the recycle bin keeps it removable", async () => {
      expect(rows.every((r) => r.removable)).toBe(true);
      const lead = ids("lead")[2];
      await asUser(o.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
      expect((await removable()).get(lead)).toBe(true);
      await asUser(o.id, (q) => q("update public.leads set deleted_at = null where id = $1", [lead]));
    });

    it("a real lead merged into a sample lead keeps that lead (not removable)", async () => {
      const real = await insertLead(o.id, org4, { full_name: "לקוחה אמיתית", email: "real@example.com" });
      const keep = ids("lead")[0];
      await asUser(o.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org4, keep, real]));
      expect((await removable()).get(keep)).toBe(false);
    });

    it("an edited sample contact is not removable", async () => {
      const contact = await sampleId(org4, "contacts", "company_id is null");
      await asUser(o.id, (q) => q("update public.contacts set job_title = 'מנהל רכש' where id = $1", [contact]));
      expect((await removable()).get(contact)).toBe(false);
    });

    it("a sample deal with a note is not removable", async () => {
      const deal = ids("deal")[0];
      await asUser(o.id, (q) => q("insert into public.activities (organization_id, type, body, deal_id) values ($1, 'note', 'שיחה עם הלקוח', $2)", [org4, deal]));
      expect((await removable()).get(deal)).toBe(false);
    });

    it("a sample lead with a real task is not removable", async () => {
      const lead = ids("lead")[1];
      await asUser(o.id, (q) => q("insert into public.tasks (organization_id, title, lead_id) values ($1, 'משימה אמיתית', $2)", [org4, lead]));
      expect((await removable()).get(lead)).toBe(false);
    });

    it("the untouched ones stay removable, and a new set can be added while only changed ones are left", async () => {
      const map = await removable();
      expect(map.get(ids("lead")[2])).toBe(true);
      // the deal is kept (it has a note), so the contact and the company it points at are kept too
      expect(map.get(await sampleId(org4, "contacts", "company_id is not null"))).toBe(false);
      expect(map.get(ids("company")[0])).toBe(false);
      expect(ids("task").every((id) => map.get(id))).toBe(true);
      expect((await pgError(add(o.id, org4))).hint).toBe("sample:exists");
    });
  });

  describe("removal keeps what someone changed", () => {
    const remove = (userId: string, orgId: string) =>
      asUser(userId, async (q) => (await q<{ r: { removed: number; kept: number } }>("select public.sample_data_remove($1) as r", [orgId])).rows[0].r);
    const fresh = async (label: string) => {
      const o = await createUser(label);
      const id = await createOrg(o.id, `עסק ${label}`);
      await add(o.id, id);
      const rows = await records(o.id, id);
      return { o, id, ids: (type: string) => rows.filter((r) => r.record_type === type).map((r) => r.record_id) };
    };
    const exists = (table: string, id: string) => asAdmin((q) => count(q, `select 1 from public.${table} where id = $1`, [id]));

    it("edited sample tasks stay, and so do the lead and the deal they belong to", async () => {
      const { o, id, ids } = await fresh("t1");
      const task1 = await sampleId(id, "tasks", "lead_id is not null");
      const task2 = await sampleId(id, "tasks", "deal_id is not null");
      const lead1 = await sampleId(id, "leads", "full_name like 'דנה%'");
      const otherLead = await sampleId(id, "leads", "full_name like 'מיכל%'");
      await asUser(o.id, (q) => q("update public.tasks set title = 'להתקשר למשה', description = 'פרטים אמיתיים' where id = $1", [task1]));
      await asUser(o.id, (q) => q("update public.tasks set status = 'done', completed_at = now(), outcome = 'נסגר' where id = $1", [task2]));
      const result = await remove(o.id, id);
      expect(await exists("tasks", task1)).toBe(1);
      expect(await exists("tasks", task2)).toBe(1);
      expect(await exists("leads", lead1)).toBe(1);
      expect(await exists("deals", ids("deal")[0])).toBe(1);
      expect(result.kept).toBeGreaterThanOrEqual(4);
      expect(await exists("leads", otherLead)).toBe(0);
    });

    it("an edited sample deal and contact keep their contact and company", async () => {
      const { o, id, ids } = await fresh("t2");
      const deal = ids("deal")[0];
      const withCompany = await sampleId(id, "contacts", "company_id is not null");
      const withoutCompany = await sampleId(id, "contacts", "company_id is null");
      await asUser(o.id, (q) => q("update public.deals set amount_agorot = 9900000, name = 'עסקה אמיתית' where id = $1", [deal]));
      await asUser(o.id, (q) => q("update public.contacts set first_name = 'לקוח אמיתי' where id = $1", [withCompany]));
      await remove(o.id, id);
      const after = await asAdmin(async (q) => ({
        deal: (await q<{ contact_id: string | null; company_id: string | null }>("select contact_id, company_id from public.deals where id = $1", [deal])).rows[0],
        contact: (await q<{ company_id: string | null }>("select company_id from public.contacts where id = $1", [withCompany])).rows[0],
      }));
      expect(after.deal.contact_id).toBe(withCompany);
      expect(after.deal.company_id).toBe(ids("company")[0]);
      expect(after.contact.company_id).toBe(ids("company")[0]);
      // the untouched second contact is gone
      expect(await exists("contacts", withoutCompany)).toBe(0);
    });

    it("a note on the sample deal keeps the deal, its contact and its company, links intact", async () => {
      const { o, id, ids } = await fresh("t5");
      const deal = ids("deal")[0];
      const contact = await sampleId(id, "contacts", "company_id is not null");
      const company = ids("company")[0];
      await asUser(o.id, (q) => q("insert into public.activities (organization_id, type, body, deal_id) values ($1, 'note', 'סיכום פגישה', $2)", [id, deal]));
      await remove(o.id, id);
      const after = await asAdmin(async (q) => ({
        deal: (await q<{ contact_id: string | null; company_id: string | null }>("select contact_id, company_id from public.deals where id = $1", [deal])).rows[0],
        contact: (await q<{ company_id: string | null }>("select company_id from public.contacts where id = $1", [contact])).rows[0],
      }));
      expect(after.deal).toEqual({ contact_id: contact, company_id: company });
      expect(after.contact.company_id).toBe(company);
      expect(await exists("companies", company)).toBe(1);
      expect(await asAdmin((q) => count(q, "select 1 from public.activities where deal_id = $1", [deal]))).toBe(1);
    });

    it("a real task on a sample contact keeps the contact and its company, link intact", async () => {
      const { o, id, ids } = await fresh("t6");
      const contact = await sampleId(id, "contacts", "company_id is not null");
      const company = ids("company")[0];
      await asUser(o.id, (q) => q("insert into public.tasks (organization_id, title, contact_id) values ($1, 'לחזור ללקוח', $2)", [id, contact]));
      await remove(o.id, id);
      const after = await asAdmin(async (q) => (await q<{ company_id: string | null }>("select company_id from public.contacts where id = $1", [contact])).rows[0]);
      expect(after.company_id).toBe(company);
      expect(await exists("companies", company)).toBe(1);
    });

    it("a sample contact with an added phone or email is real work: it stays, with its channel and its company", async () => {
      const { o, id, ids } = await fresh("t7");
      const contact = await sampleId(id, "contacts", "company_id is not null");
      const other = await sampleId(id, "contacts", "company_id is null");
      const company = ids("company")[0];
      // sample data itself adds no channels
      expect(await asAdmin((q) => count(q, "select 1 from public.contact_channels where organization_id = $1", [id]))).toBe(0);
      const channel = await asUser(o.id, async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', '050-1234567') returning id",
            [id, contact],
          )
        ).rows[0].id,
      );
      expect((await records(o.id, id)).find((r) => r.record_id === contact)?.removable).toBe(false);
      await remove(o.id, id);
      expect(await exists("contacts", contact)).toBe(1);
      expect(await exists("contact_channels", channel)).toBe(1);
      expect(await exists("companies", company)).toBe(1);
      // the untouched contact went
      expect(await exists("contacts", other)).toBe(0);
    });

    it("the snapshot does not depend on the session's time zone", async () => {
      const o = await createUser("tz");
      const id = await createOrg(o.id, "עסק אזור זמן");
      await asUser(o.id, async (q) => {
        await q("set local timezone = 'Asia/Jerusalem'");
        await q("select public.sample_data_add($1)", [id]);
      });
      const inJerusalem = await asUser(o.id, async (q) => {
        await q("set local timezone = 'Asia/Jerusalem'");
        return (await q<Row>("select * from public.sample_data_records($1)", [id])).rows;
      });
      const inTokyo = await asUser(o.id, async (q) => {
        await q("set local timezone = 'Asia/Tokyo'");
        return (await q<Row>("select * from public.sample_data_records($1)", [id])).rows;
      });
      expect(inJerusalem.filter((r) => r.removable)).toHaveLength(9);
      expect(inTokyo.filter((r) => r.removable)).toHaveLength(9);
    });

    it("a note written while the removal runs survives, and its record is kept", async () => {
      const { o, id } = await fresh("t3");
      const contact = await sampleId(id, "contacts", "company_id is null");
      let removal: Promise<{ removed: number; kept: number }> | undefined;
      // the colleague's transaction holds the note; the removal starts and waits for it
      await asUser(o.id, async (q) => {
        await q("insert into public.activities (organization_id, type, body, contact_id) values ($1, 'note', 'שיחה אמיתית', $2)", [id, contact]);
        removal = remove(o.id, id);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      const result = await removal;
      expect(result?.kept).toBe(1);
      expect(await exists("contacts", contact)).toBe(1);
      expect(await asAdmin((q) => count(q, "select 1 from public.activities where contact_id = $1 and body = 'שיחה אמיתית'", [contact]))).toBe(1);
    });

    it("during a removal the guard refuses to delete a changed sample record; a person's own purge is not affected", async () => {
      const { o, id } = await fresh("t4");
      const contact = await sampleId(id, "contacts", "company_id is null");
      await asUser(o.id, (q) => q("update public.contacts set job_title = 'מנהל', deleted_at = now() where id = $1", [contact]));
      const err = await pgError(
        asUser(o.id, async (q) => {
          await q("select set_config('app.sample_removal', 'on', true)");
          await q("delete from public.contacts where id = $1", [contact]);
        }),
      );
      expect(err.hint).toBe("sample:changed");
      expect(await exists("contacts", contact)).toBe(1);
      const purged = await asUser(o.id, (q) => q("delete from public.contacts where id = $1 returning id", [contact]));
      expect(purged.rowCount).toBe(1);
    });
  });

  describe("activation (GAP-06) ignores sample leads", () => {
    const activated = (orgId: string) => asAdmin((q) => count(q, "select 1 from app.org_activation where organization_id = $1", [orgId]));
    const call = (userId: string, orgId: string, lead: string) =>
      asUser(userId, (q) => q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'call', 'שיחה', $2)", [orgId, lead]));

    it("a call on a sample lead does not activate the business; a call on a real lead does", async () => {
      const o = await createUser("act-sample");
      const id = await createOrg(o.id, "עסק הפעלה");
      await add(o.id, id);
      const sampleLead = await sampleId(id, "leads", "full_name like 'דנה%'");
      await call(o.id, id, sampleLead);
      expect(await activated(id)).toBe(0);
      const real = await insertLead(o.id, id, { full_name: "לקוח אמיתי" });
      await call(o.id, id, real);
      expect(await activated(id)).toBe(1);
    });
  });

  it("two calls at the same time add one set", async () => {
    const o = await createUser("owner5");
    const org5 = await createOrg(o.id, "עסק חמישי");
    const results = await Promise.allSettled([add(o.id, org5), add(o.id, org5)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await records(o.id, org5)).toHaveLength(9);
  });

  it("running the migration again keeps every stored value", async () => {
    const before = await records(owner.id, org);
    const dir = path.resolve(__dirname, "../../supabase/migrations");
    // later ones redefine app.sample_row() (DEAL-03, TAX-06) and app.sample_untouched() (CNS-01, then DLI-01), so they
    // run again after the first, keeping the latest versions; deal_lines comes after consents_followups (both redefine
    // app.sample_untouched(), the later one wins); deal_lines revokes the table's client grants, so deal_line_billing
    // (DLI-04) runs after it to grant its column again
    const files = [
      "_setup_checklist.sql",
      "_sample_data_remove.sql",
      "_sample_data_followups.sql",
      "_deal_loss_reasons.sql",
      "_consents_followups.sql",
      "_money_currency.sql",
      "_deal_lines.sql",
      "_deal_line_billing.sql",
      // LEAD-05 redefines app.sample_row() last
      "_lead_score.sql",
      // lead_score also redefines app.audit_row(); PRM-01's later body (rule name) must stay the live one
      "_automation_permission_answer.sql",
      // automation_permission_answer redefines app.member_permission_built_keys(); PRM-04 adds 'view_costs' last
      "_product_costs.sql",
      // CON-05 redefines app.sample_untouched() last (links a person made keep the record), and with it
      // app.import_record_worked() of undo_own_import, which no file above touches
      "_contact_companies.sql",
      // CON-06 redefines app.sample_untouched() last (a relation keeps a sample contact), and with it
      // app.import_record_worked() and public.log_export(), whose latest bodies no file above puts back
      "_contact_relations.sql",
      // QUO-01 redefines app.sample_untouched(), app.import_record_worked() and app.merge_move_links() last
      "_quotes.sql",
      // SEG-01 redefines app.sample_untouched() last (a static segment keeps a sample lead or contact)
      "_segments.sql",
      // QUO-07 redefines app.quotes_check(), app.quotes_detach_contact() and app.audit_erase_core() of _quotes.sql last
      "_quote_send.sql",
      // RPT-01 redefines public.log_export() last (the 'products' report key)
      "_report_revenue_by_product.sql",
      // GAP-09 redefines public.quote_send() and app.audit_erase_core() of _quote_send.sql last
      "_quote_payment_schedule.sql",
      // TASK-06 redefines app.sample_untouched() last (steps keep a sample task)
      "_task_checklists.sql",
      // QUO-07 follow-ups redefine app.audit_erase_core() of _quote_payment_schedule.sql last
      "_quote_kept_followups.sql",
      // DLI-06 redefines public.log_export() last (the 'categories' and 'profit' report keys)
      "_report_categories_profit.sql",
      // QUO-12 redefines public.quote_public() of _quote_payment_schedule.sql last (a newer version on the old link)
      "_quote_versions.sql",
      // QUO-09 redefines public.quote_public() of _quote_versions.sql and app.audit_erase_core() of _quote_kept_followups.sql last
      "_quote_decisions.sql",
      // QUO-10 redefines public.quote_public() of _quote_versions.sql last (a customer's view is counted)
      "_quote_views.sql",
      // QUO-11 review redefines public.quote_public(), the decision functions and app.quotes_version_guard() last
      "_quote_superseded.sql",
      // QUO-17 redefines public.log_export() last (the 'quotes' report key)
      "_report_quotes.sql",
      // GAP-10 redefines public.quote_public() and public.quote_new_version() last (addenda)
      "_quote_addenda.sql",
      // RVW-23 redefines app.deal_loss_reasons_cap() of _deal_loss_reasons.sql last (the outsider guard)
      "_quota_outsider_guard.sql",
      // RVW-36 redefines app.import_record_worked() of _segments.sql last (checklist steps keep an imported task)
      "_import_task_checklist_worked.sql",
      // RVW-34 redefines public.quote_public_decide(), app.quote_mark_viewed() and app.expire_quotes() last (notice recipients)
      "_quote_notice_recipients.sql",
      // QUO-13 redefines public.quote_public_decide() last (the deal of an accepted quote)
      "_quote_accept_deal.sql",
      // QUO-13 (owner's answers) redefines app.quote_accept_deal() and public.quote_win_deal() last (the quote's amount)
      "_quote_deal_amount.sql",
      // QUO-11 (owner's answer) redefines public.quote_public() and app.quote_timeline_entry() last (a cancelled accepted quote)
      "_quote_cancel_accepted.sql",
      // QUO-07 (owner's answer) redefines app.audit_erase_core() of _quote_decisions.sql last (hand-edited line names)
      "_quote_erase_line_names.sql",
      // QUO-12 follow-ups (owner's answers) redefine app.quote_lines_check() of _quotes.sql, public.quote_public(),
      // public.quote_new_version() and app.quotes_version_guard() last
      "_quote_version_followups.sql",
      // the owner's answers to QUO-12b redefine public.quote_public(), quote_public_version(), quote_public_decide(),
      // app.quote_lines_check() and public.quote_new_version() last
      "_quote_link_expired_lists.sql",
      // ORD-01 redefines app.sample_untouched(), app.import_record_worked() and app.audit_erase_core() last (orders)
      "_orders.sql",
      // ORD-01 follow-up redefines app.order_lines_check() and public.order_from_deal() of _orders.sql last
      "_order_line_products.sql",
      // the ORD-01 merge follow-up redefines app.merge_move_links() of _quotes.sql and app.merge_orders() of _orders.sql last
      "_merge_orders_move.sql",
      // ORD-01 review low redefines app.order_lines_check() last (a list price names its list on update too)
      "_order_line_price_claim.sql",
      // ORD-04 redefines public.order_confirm(), public.order_from_quote() and app.audit_erase_core() of _orders.sql last
      "_order_payment_steps.sql",
      // ORD-05 redefines app.audit_erase_core() of _order_payment_steps.sql last (the answers on erased orders)
      "_order_links.sql",
      // DOC-01 redefines app.sample_untouched() and app.import_record_worked() of _orders.sql and app.audit_erase_core() of
      // _order_links.sql last (documents are work; erasure reaches them)
      "_accounting_documents.sql",
      // PAY-01 redefines app.sample_untouched(), app.import_record_worked(), app.audit_erase_core() and
      // app.member_permission_built_keys() of _accounting_documents.sql last (payments are work; erasure reaches them)
      "_payments.sql",
      // the DOC-01 files follow-up redefines app.files_before_insert() of _quota_outsider_guard.sql last (a document's file)
      "_document_files.sql",
      // the PAY-01 files follow-up redefines app.files_before_insert() of _document_files.sql and app.audit_erase_core() of
      // _payments.sql last (a payment's file; erasure reaches the files of documents and payments)
      "_payment_files.sql",
      // ORD-05b redefines app.audit_erase_core() of _payment_files.sql last (the customer's decline reason on the timeline and notices)
      "_order_answer_timeline.sql",
      // the DOC-01 / PAY-01 merge follow-up redefines app.merge_move_links() of _merge_orders_move.sql and
      // app.merge_accounting_documents() / app.merge_payments() last (documents and payments move with the links)
      "_merge_docs_payments_move.sql",
      // COL-05 redefines app.sample_untouched() and app.import_record_worked() of _payments.sql and app.audit_erase_core() of
      // _order_answer_timeline.sql last (holds are work; erasure erases their entries)
      "_customer_holds.sql",
      // the QUO-17 follow-up redefines public.report_quotes() of _report_quotes.sql last (the accepted entry through the deal
      // or the contact)
      "_report_quotes_lookup.sql",
      // RVW-41 redefines app.orders_check() of _orders.sql last (an order whose contact was purged stays workable)
      "_order_customer_gone.sql",
      // RVW-47 redefines app.orders_check() of _order_customer_gone.sql last (a cancelled order is not changed by a person)
      "_order_cancelled_frozen.sql",
      // RVW-42 redefines app.audit_erase_core() of _customer_holds.sql last (the notices about an erased customer's quotes)
      "_erase_quote_notices.sql",
      // RVW-45 redefines app.audit_erase_core() of _erase_quote_notices.sql last (documents and payments on the contact's deal)
      "_erase_deal_documents_payments.sql",
      // AUT-07 redefines app.execute_automation() of _automation_permission_answer.sql and public.org_plan_usage() last
      "_automation_run_quota.sql",
      // ORD-06 part two grants insert (order_id) again after _accounting_documents.sql and _payments.sql re-ran their grants
      "_order_documents_payments.sql",
      // DOC-04 redefines app.audit_erase_core() of _erase_deal_documents_payments.sql last (the cancel reason in the timeline entries)
      "_money_timeline.sql",
      // PAY-02 grants insert/update (proforma_id) and the due-date follow-up insert/update (due_date) on accounting_documents
      // again after _accounting_documents.sql re-ran its revoke all
      "_payment_allocations.sql",
      "_document_due_date.sql",
      // the DOC-04 follow-up redefines app.payments_timeline() and app.activities_money_entry_guard() of _money_timeline.sql last
      "_payment_timeline_states.sql",
      // PAY-04 redefines app.audit_erase_core() of _money_timeline.sql last (a cheque's number, foreign bank and unbounce reason)
      "_cheques.sql",
      // TASK-06 part B redefines app.sample_untouched() and app.import_record_worked() of _customer_holds.sql last (sub-tasks)
      "_task_subtasks.sql",
      // PAY-03 grants insert/update (is_advance, advance_quote_id, advance_order_id) again after _payments.sql re-ran its grants
      "_credit_advances_list.sql",
      // FLD-06 part B alters the storage policy record_files_delete of _payment_files.sql last (a field's current file keeps its
      // object); without it this re-run left the older policy for every later test file (seen as a flaky test 148)
      "_field_types_part_b.sql",
      // the pasted release gives app.custom_field_file_drop() of _field_types_part_b.sql its body (020905 keeps it; listed for staleRestores)
      "_field_file_release.sql",
      // its follow-up redefines app.record_links_clear_ids() of _field_types_part_b.sql last (the timeline entry)
      "_record_link_removed_entry.sql",
      // CAP-07 / CNS-04 redefines public.intake_form() and public.intake_submit() of _field_types_part_b.sql last (the consent box)
      "_form_marketing_consent.sql",
      // CNS-05 redefines app.intake_marketing_consent() of _form_marketing_consent.sql last (its check moved to a shared function)
      "_import_consent.sql",
      // QUO-06 redefines app.files_keep_attached() of _payment_files.sql last, and alters the files policies and the storage
      // policy record_files_delete after _field_types_part_b.sql (a quote's PDF is kept)
      "_quote_pdfs.sql",
      // the pasted erasure gives app.quote_pdf_drop() of _quote_pdfs.sql its body (020955 keeps it; listed for staleRestores)
      "_quote_pdf_erase.sql",
      // CNS-06 redefines app.consent_address_locked() of _import_consent.sql last (the blocklist)
      "_consent_blocklist.sql",
      // CAP-07 follow-up redefines app.intake_marketing_consent() of _import_consent.sql last (awaiting a double opt-in)
      "_consent_awaiting_confirmation.sql",
      // CNS-05 undo redefines the consent readers, undo_import, undo_own_import and app.import_record_worked last
      "_import_consent_undo.sql",
      // the QUO-06 follow-ups redefine public.quote_public() of _quote_link_expired_lists.sql last, and alter the files insert
      // policy and the storage policy record_files_insert after _quote_pdfs.sql (only the server writes a quote's PDF)
      "_quote_pdf_server.sql",
      // AUT-03 redefines app.emit_event() of the lead score and public.intake_submit() of _consent_awaiting_confirmation.sql
      // last (custom field keys in the changed list; the "form submitted" event)
      "_automation_more_triggers.sql",
      // the QUO-06 follow-up (answer 1 (ג)) redefines public.quote_pdf_store() of _quote_pdf_server.sql last (a PDF without a
      // fingerprint is made again once)
      "_quote_pdf_remake.sql",
      // the FLD-06 follow-up (answer (ב)) redefines app.files_field_check() and app.custom_field_files_release() of
      // _field_types_part_b.sql last (a replaced field file is kept as a version)
      "_field_file_versions.sql",
      // CNS-06 answer 3 redefines public.import_record_consents() of _import_consent_undo.sql last (the locked count)
      "_import_consent_locked_count.sql",
      // CNS-06 answer 4 redefines app.consent_blocklist_guard(), public.consent_blocklist_add() and _find() of
      // _consent_blocklist.sql and app.audit_erase_core() of _quote_pdfs.sql last (the note, emptied by an erasure)
      "_consent_blocklist_note.sql",
      // GAP-12 redefines app.import_record_worked() of _import_consent_undo.sql and app.automation_run_facts() /
      // app.automation_event_still_holds() of _automation_more_triggers.sql last (an import's notes are neither work nor activity)
      "_import_history.sql",
      // SEG-02 redefines public.log_export() of _report_quotes.sql last (the source_revenue report key)
      "_source_attribution.sql",
      // WAB-07 redefines app.import_record_worked() of _import_history.sql last (an imported chat is work on the record)
      "_whatsapp_chat_import.sql",
      // the PAY-02 fix redefines app.money_same_customer() of _payment_allocations.sql last (never NULL)
      "_money_same_customer_null.sql",
      // GAP-12 (opening balance) redefines the document checks, the allocation rules and the timeline functions of
      // _accounting_documents.sql, _money_timeline.sql, _payment_allocations.sql, _document_due_date.sql and
      // _credit_advances_list.sql last (the opening balance type)
      "_opening_balance.sql",
      // GAP-12 (opening credit) redefines the money state, the allocation check, the ledger and PAY-03's credit functions of
      // _opening_balance.sql and _credit_advances_list.sql last (an opening credit is customer credit)
      "_opening_credit.sql",
      // GAP-12 (import undo) redefines app.import_record_worked() of _whatsapp_chat_import.sql and public.undo_import() /
      // undo_own_import() of _import_consent_undo.sql last (an import's own opening balances)
      "_opening_import_undo.sql",
      // RVW-54 redefines app.payments_advance() of _credit_advances_list.sql last (the same-customer test is never NULL)
      "_payments_advance_null.sql",
      // the GAP-12 answers redefine public.opening_balance_set() of _opening_balance.sql and public.money_apply_credit() of
      // _opening_credit.sql last (no replace while allocated; credit oldest first across both sources)
      "_opening_balance_answers.sql",
      // TAX-02 redefines public.quote_public() of _quote_pdf_server.sql and public.order_public() of _order_links.sql last
      // (the stored bank details)
      "_quote_bank_details.sql",
      // WAB-06 redefines the activity rules of _import_history.sql, app.search_notes() of _whatsapp_chat_import.sql and
      // app.files_links_check() of _payment_files.sql last (a share note is a person's note, neither contact nor activity)
      "_share_note_rules.sql",
      // BIZ-03 redefines public.intake_submit() of _automation_more_triggers.sql and app.activities_inquiry_source() /
      // app.booking_links_source() of _source_attribution.sql last (a QR-tagged inquiry gets the "קוד QR" source)
      "_qr_lead_source.sql",
      // the shared-ground speed-up redefines public.money_allocation_state() of _opening_credit.sql last (one grouped pass,
      // jit off)
      "_money_allocation_state_speed.sql",
      // BAL-03 redefines public.log_export() of _source_attribution.sql last (the debt aging report key)
      "_debt_aging.sql",
      // COL-03 redefines app.audit_erase_core() of _opening_balance.sql last (a payment promise's note, emptied by an erasure)
      "_payment_promise_erasure.sql",
      // COL-04 redefines app.import_record_worked() of _opening_import_undo.sql last (a reminder task is not work)
      "_collection_reminder_import_undo.sql",
      // COL-06 redefines public.log_export() of _debt_aging.sql last (the collection report key)
      "_collection_report.sql",
      // DOC-02 redefines app.audit_erase_core() of _payment_promise_erasure.sql last (a document line's text, emptied by an
      // erasure) and grants on accounting_documents after _opening_balance.sql
      "_document_details.sql",
      // RPT-01 redefines public.log_export() of _collection_report.sql last (the recurring revenue report key)
      "_report_recurring_revenue.sql",
      // the COL-06 answers redefine public.report_collection() of _collection_report.sql last (a billed proforma's date)
      "_collection_report_answers.sql",
      // DSC-01 redefines public.report_revenue_by_product() of _report_revenue_by_product.sql and report_revenue_by_category() /
      // report_gross_profit() of _report_categories_profit.sql last (an accepted quote's document discount split between the lines)
      "_document_discount_split.sql",
      // QUO-08 redefines app.quotes_check() of _quote_send.sql, public.quote_public_decide() of _quote_link_expired_lists.sql and
      // app.audit_erase_core() of _document_details.sql last (the customer's choice of optional lines and question)
      "_quote_page_options_question.sql",
      // RPT-02 redefines public.log_export() of _report_recurring_revenue.sql last (a report's PDF, counted in the PDF quota)
      "_report_pdf_export.sql",
      // ORD-05 PDF redefines app.files_keep_attached() of _quote_pdfs.sql, app.reconcile_pending_files() of
      // _quote_pdf_server.sql, public.order_public() of _quote_bank_details.sql and app.audit_erase_core() of
      // _quote_page_options_question.sql last, and alters the files policies and the storage policies after _quote_pdf_server.sql
      "_order_pdfs.sql",
      // the pasted erasure gives app.order_pdf_drop() of _order_pdfs.sql its body (listed for staleRestores)
      "_order_pdf_erase.sql",
      // the ORD-05 PDF versions redefine app.files_order_pdf(), public.order_pdf_store() and public.order_public_pdf() of
      // _order_pdfs.sql last (a changed order makes a new version)
      "_order_pdf_versions.sql",
      // QUO-09 signed PDF redefines app.files_quote_pdf() of _quote_pdfs.sql, public.quote_pdf_store() of _quote_pdf_remake.sql,
      // public.quote_public_pdf() of _quote_pdf_server.sql, public.quote_public_version() of _quote_page_options_question.sql and
      // app.quote_mark_viewed() of _quote_notice_recipients.sql last (the signed version of an accepted quote's PDF)
      "_quote_signed_pdf.sql",
      // the pasted index file removes files_quote_pdf_one again, which a re-run of _quote_pdfs.sql brings back
      "_quote_signed_pdf_index.sql",
      // owner (38) ב redefines public.quote_signed_pdf_public() of _quote_signed_pdf.sql last (the customer's billing block)
      "_quote_signed_pdf_billing.sql",
      // OPS-02 redefines public.intake_form() of _form_marketing_consent.sql last (the hosted form's view limit)
      "_public_form_view_limit.sql",
      // OPS-02 (owner (41) ב) redefines public.quote_public() of _quote_bank_details.sql last (the per-sender view limit)
      "_public_sender_limit.sql",
      // PRD-09 redefines public.quote_duplicate() of _quote_link_expired_lists.sql, public.quote_public() of
      // _public_sender_limit.sql, public.order_public() of _order_pdfs.sql, app.quote_fingerprint() of _quote_decisions.sql
      // and app.order_fingerprint() of _order_links.sql last (a bundle line's choice and parts)
      "_product_bundles.sql",
      // CON-11 redefines app.export_choice_values() of _opening_balance.sql last (the customer status filter's codes)
      "_customer_status.sql",
      // RET-01 redefines app.automation_event_matches() of _automation_more_triggers.sql and app.automation_run_facts() /
      // app.automation_event_still_holds() of _share_note_rules.sql last (the customer_dormant trigger)
      "_dormant_customers.sql",
      // RET-01 (64) ג redefines app.scheduled_customer_dormant() of _dormant_customers.sql last (the rule's start point)
      "_dormant_activation.sql",
      // SEG-03 redefines public.log_export() of _report_pdf_export.sql last (the campaign_roi report key)
      "_campaign_costs.sql",
      // RVW-64 redefines app.import_record_worked() of _collection_reminder_import_undo.sql and app.sample_untouched() of
      // _task_subtasks.sql last (a payment promise is work)
      "_payment_promise_work.sql",
      // MSG-03 redefines app.sample_untouched() of _task_subtasks.sql last (a message keeps a sample lead or contact)
      "_messages.sql",
      // CNS-07 redefines public.job_message_may_send() of _messages.sql last (message types: marketing needs a grant)
      "_message_types.sql",
      // MSG-02 (103) redefines app.job_payload_ok() of _message_types.sql and app.jobs_record_message() of _messages.sql last
      "_service_message_send_rules.sql",
      // MSG-02 (110)/(111) redefines the link rule of _service_message_send_rules.sql last (closed endings, business email)
      "_message_link_tlds.sql",
      // MSG-02 (113)/(114) redefines app.message_template_problem() of _message_link_tlds.sql and
      // app.message_send_refusal_text() of _service_message_send_rules.sql last (glued addresses)
      "_glued_address.sql",
      // PAY-08 redefines public.payment_credit() of _credit_advances_list.sql, public.money_allocation_state() of
      // _money_allocation_state_speed.sql, app.payment_allocations_check() and public.customer_ledger() of _opening_credit.sql and
      // public.report_collection() of _collection_report_answers.sql last (a payment counts less its active refunds)
      "_payment_refunds.sql",
      // LIB-01 redefines app.files_before_insert() of _payment_files.sql last, and alters the files policies after
      // _quote_signed_pdf.sql (a library item's file)
      "_content_library.sql",
      // the PAY-08 answer (81) ב redefines public.report_collection() and public.report_goal_progress() of
      // _payment_refunds.sql last (a payment in full in its month, each refund negative in its own month)
      "_refunds_by_month.sql",
      // GOL-01 answer (83) א redefines public.report_goal_progress() of _refunds_by_month.sql last (a collection goal's refunds)
      "_goal_refunds.sql",
      // PKG-01 redefines app.sample_untouched() of _messages.sql, app.export_choice_values() of _customer_status.sql and
      // app.import_record_worked() of _payment_promise_work.sql last (a punch card keeps a sample or imported contact; the kind)
      "_punch_card_work.sql",
      // PKG-01 (owner (87) ב) redefines app.audit_erase_core() of _order_pdfs.sql last (punch cards in the erasure)
      "_punch_card_erase.sql",
      // PKG-02 redefines app.punch_cards_erase() of _punch_card_erase.sql last (the used entries in the erasure)
      "_punch_card_uses.sql",
      // PKG-07 redefines public.log_export() of _campaign_costs.sql last (the punch_cards report key)
      "_punch_card_report.sql",
      // MSG-06 redefines public.job_message_may_send() of _message_types.sql last (sending hours and the rate)
      "_message_sending_hours.sql",
      // MSG-05 redefines public.job_message_may_send() of _message_sending_hours.sql last (the caps and the counter)
      "_message_usage_caps.sql",
      // MSG-05/06 (133)-(136) redefines public.job_message_may_send() and public.message_usage() of _message_usage_caps.sql last
      "_message_rate_holds.sql",
      // the MSG-05/06 review redefines public.job_message_may_send(), public.message_usage(), public.message_cancel_waiting() of
      // _message_rate_holds.sql and app.message_plan_cap() of _message_usage_caps.sql last
      "_message_send_review_fixes.sql",
      // PKG-03 sets the notification kind constraints of _quote_views.sql last (the punch_card kind)
      "_punch_card_alerts.sql",
      // PKG-03 redefines app.message_types() / app.service_message_types() of _message_types.sql, app.job_payload_ok() of
      // _service_message_send_rules.sql and app.send_punch_card_alerts() of _punch_card_alerts.sql last (punch_card_notice)
      "_punch_card_notice_messages.sql",
      // PKG-03 (138)-(141) redefines app.seed_punch_card_message_templates(), app.punch_card_alert_title() and
      // app.send_punch_card_alerts() of _punch_card_notice_messages.sql / _punch_card_alerts.sql last
      "_punch_card_alert_answers.sql",
      // CAP-11 redefines app.guard_form() of _quota_outsider_guard.sql last (the Meta Lead Ads form kind)
      "_meta_lead_ads.sql",
      // PKG-06 redefines app.sample_untouched() and app.import_record_worked() of _punch_card_work.sql, app.punch_cards_erase()
      // of _punch_card_uses.sql, app.send_punch_card_alerts() of _punch_card_alert_answers.sql, public.quote_duplicate() of
      // _product_bundles.sql and app.order_lines_check() of _order_line_price_claim.sql last (the service recipient)
      "_punch_card_recipients.sql",
      // IMP-04 redefines app.job_kinds() of _jobs_queue.sql and app.job_payload_ok() of _punch_card_notice_messages.sql last
      "_background_jobs.sql",
      // PKG-06 (156) redefines public.quote_public() and public.order_public() of _product_bundles.sql and
      // app.punch_cards_erase() of _punch_card_recipients.sql last (the recipient's name as sent)
      "_punch_recipient_names.sql",
      // PKG-06 (167) ב redefines app.punch_cards_erase() of _punch_recipient_names.sql, app.files_quote_pdf() of
      // _quote_signed_pdf.sql, app.files_order_pdf() of _order_pdf_versions.sql and the two count returns last (only the PDF
      // as sent and the order's PDF go, with a credit for the PDF made again)
      "_recipient_erase_pdfs.sql",
      // the pasted removal gives app.recipient_pdf_drop() of _recipient_erase_pdfs.sql its body (listed for staleRestores)
      "_recipient_erase_pdfs_delete.sql",
      // PKG-06 (168) ב redefines app.merge_punch_recipients() of _punch_recipient_names.sql last (a merge into the payer
      // makes the recipient's holding the payer's own)
      "_recipient_merge_holding.sql",
      // FLD (184) ב redefines app.custom_field_files_release_field() of _field_types_part_b.sql last (a deleted file
      // field's files stay as plain files of their records)
      "_custom_field_delete.sql",
      // CAL-12 redefines app.job_payload_ok() of _background_jobs.sql, app.message_merge_fields() /
      // app.message_type_fields() of _punch_card_notice_messages.sql and app.seed_punch_card_message_templates() of
      // _punch_card_alert_answers.sql last (the meeting's id and location; the punch card seed reads its own marks only)
      "_meeting_customer_reminders.sql",
      // EML-02 redefines app.job_payload_ok() of _meeting_customer_reminders.sql last (an email from the record card)
      "_record_email.sql",
      // SGN-01 redefines app.plan_key_defaults() of _meeting_customer_reminders.sql last (signatures and its monthly cap)
      "_document_templates.sql",
      // SMS-01 adds org_message_settings.sms_sender_name and its column grants after _message_sending_hours.sql resets
      // that table's grants (re-run so the grant comes back)
      "_sms_a_sender.sql",
      // SMS-02 redefines app.job_payload_ok() of _record_email.sql and app.run_automation_actions() of _source_attribution.sql
      // last (an SMS from the record card or an automation)
      "_sms_b_send.sql",
      // SMS-03 review (5) redefines public.consent_blocklist_add_noted() of _consent_blocklist_note.sql last (SMS-reply
      // entries are left out of the 100,000 cap)
      "_sms_c_optout.sql",
      // SMS-01b redefines app.job_payload_ok() and public.job_message_may_send() of _sms_b_send.sql last (the sender check)
      "_sms_d_sender_check.sql",
      // SMS-01b review (8) replaces the table select grant of org_message_settings (_message_sending_hours.sql) by column grants
      "_sms_sender_approved_by_hidden.sql",
      // EML-02 (198) ב redefines app.record_email_enqueue() of _record_email.sql last (library files with a service template,
      // the attachments' audit entry)
      "_record_email_library_service.sql",
      // CNS-09/10 redefines public.consent_blocklist_add_noted() of _sms_c_optout.sql (link unsubscribes are left out of the
      // 100,000 cap too), app.consent_service_blocked() of _message_types.sql and app.consent_state_of() / app.consent_prepare()
      // of _import_consent_undo.sql last
      "_consent_preference_links.sql",
      // SGN-02 alters the files_select policy and the storage policy record_files_delete of _content_library.sql last (a
      // signed document's PDF: owners and admins read it, no person removes its object)
      "_signature_documents.sql",
      // the pasted erasure gives app.signature_pdf_drop() of _signature_documents.sql its body (listed for staleRestores)
      "_signature_pdf_erase.sql",
      // app.audit_erase_core() of _signature_documents.sql, defined again unchanged (a transport fix of the hosted copy)
      "_audit_erase_core_again.sql",
      // the CAP-11 race fix redefines public.meta_lead_finish() of _meta_lead_ads.sql last (a lost race answers 'refused')
      "_meta_lead_finish_race.sql",
      // SGN-02 (234) ב redefines app.audit_erase_core() and app.signature_documents_erase() last (named documents keep their
      // text but the person's values)
      "_signature_erase_named.sql",
      // SGN-03 grants select on signature_documents.expired_at, after _signature_documents.sql's revoke all
      "_signature_status_reminders.sql",
      // RVW-77 redefines app.document_record_values() of _signature_documents.sql last (linked rows judged for the person)
      "_signature_fill_reader.sql",
      // the weekly review of 11 November 2026 redefines app.jobs_record_message() of _service_message_send_rules.sql,
      // public.sms_sender_verify_start() of _sms_d_sender_check.sql and app.consent_preference_channels() /
      // public.consent_preferences_public() of _consent_preference_links.sql last (RVW-80, RVW-81, RVW-82)
      "_review_1111_messaging.sql",
      // CNS-10 (250) ב redefines app.consent_register_walk() / app.consent_prepare() / app.consent_preference_withdraw() /
      // public.consent_preferences_submit() of _consent_preference_links.sql and app.consent_preference_channels() /
      // public.consent_preferences_public() of _review_1111_messaging.sql last (a staff link turns on for 7 days)
      "_staff_preference_link.sql",
      // CNS-10 (254) ב redefines app.consent_register_walk_full() / app.consent_prepare() / app.consent_preference_channels() /
      // public.consent_preferences_submit() of _staff_preference_link.sql last (a staff link may give a first consent)
      "_staff_link_first_grant.sql",
      // SGN-04 redefines app.document_templates_guard() of _document_templates.sql last and grants select on
      // signature_documents.valid_until / renewal_on after _signature_documents.sql's revoke all
      "_contract_renewals.sql",
      // AUT-08 redefines app.job_payload_ok() and app.automation_send_sms() of _signature_status_reminders.sql and
      // app.run_automation_actions() / app.record_sms_sent_last_hour() / app.automations_sms_collection_check() of _sms_b_send.sql last
      "_automation_send_email.sql",
      // (AUT-08 also redefines app.record_email_enqueue() of _signature_status_reminders.sql)
      // SPD-04 redefines public.job_message_may_send() of _sms_d_sender_check.sql, app.message_move_waiting() of
      // _message_send_review_fixes.sql, app.job_payload_ok() of _automation_send_email.sql, app.message_types() / app.service_message_types() of
      // _punch_card_notice_messages.sql, app.message_type_fields() of _meeting_customer_reminders.sql and app.emit_form_submitted() of
      // _automation_more_triggers.sql last (it adds app.message_window_exempt; app.message_always_sends is not redefined)
      "_instant_reply.sql",
      // COL-07 redefines app.job_payload_ok() of _instant_reply.sql and app.send_collection_reminders() of
      // _collection_reminder_paused_line.sql last (a stage also queues the customer's message)
      "_collection_customer_reminders.sql",
      // SGN-07 redefines public.signature_pdf_store, public.quote_signed_pdf_store, app.signature_pdf_source and
      // app.quote_signature_block last (the in-person rep)
      "_in_person_signing.sql",
      // LIB-02 redefines app.sample_untouched() of _punch_card_recipients.sql last (a library link is real work) and sets the
      // notification kind constraints of _signature_status_reminders.sql last (the library_viewed kind)
      "_library_links.sql",
      // LIB-02's answers (292)-(296) redefine app.scheduled_no_activity() of _share_note_rules.sql and
      // app.automation_run_facts() / app.automation_event_still_holds() of _dormant_customers.sql last (library_viewed is not activity)
      "_library_link_answers.sql",
      // the owner's answers of 12 November 2026 redefine app.send_contract_renewals() of _contract_renewals.sql and
      // public.signature_in_person_sign / quote_in_person_accept, app.signature_in_person_rep / quote_in_person_rep of
      // _in_person_signing.sql last ((283), (287)-(290))
      "_signature_answers.sql",
      // SPD-04 (282) ב redefines app.message_notice_template_problem() of _signature_status_reminders.sql,
      // app.message_send_refusal_text() of _glued_address.sql and app.message_templates_fixed_notice() of _instant_reply.sql last
      "_instant_reply_editable.sql",
      // MNY-04 (285) ג, (286) ב redefines the anomaly detectors, app.anomaly_alert_notify() and app.send_anomaly_alerts() of
      // _anomaly_alerts.sql last
      "_anomaly_alert_settings.sql",
      // RET-02 redefines app.job_payload_ok() of _collection_customer_reminders.sql, app.message_types() /
      // app.service_message_types() / app.message_type_fields() of _instant_reply.sql, app.message_merge_fields() /
      // app.message_notice_template_problem() of _signature_status_reminders.sql and app.plan_key_defaults() of _sms_b_send.sql last
      "_review_requests.sql",
      // BIZ-01 redefines app.plan_key_defaults() of _review_requests.sql and app.guard_form() of _meta_lead_ads.sql last
      "_business_page.sql",
      // SPD-04 (305) ב redefines app.message_offer_words() / app.message_offer_not_words() / app.message_offer() of
      // _instant_reply_editable.sql last
      "_instant_reply_offer_words.sql",
      // RET-02 (307) ב redefines app.review_url_ok() of _review_requests.sql last (the QR link rule)
      "_review_url_any_https.sql",
      // RET-02 (309) ב redefines app.job_payload_ok(), app.merge_review_requests(), app.review_request_one() and
      // app.send_review_requests() of _review_requests.sql last
      "_review_requests_leads.sql",
      // LIB-02 (299) ב redefines app.library_link_mark_viewed() of _library_link_answers.sql last (the record's owner is told)
      "_library_link_notice_owner.sql",
      // BIZ-01 (314) ב redefines app.business_pages_check() / app.business_pages_make_form() of _business_page.sql last and
      // grants the routing columns after its revoke all
      "_business_page_routing.sql",
      // BIZ-01 (316) ב sets the business_pages_audit trigger of _business_page.sql last (the token never reaches the log)
      "_business_page_new_link.sql",
      // LEGAL-2 (4) redefines public.intake_form() of _public_form_view_limit.sql last (the privacy notice's business details)
      "_privacy_notice_public_pages.sql",
      // owner (330) א, (331) א redefine app.plan_key_defaults() of _business_page.sql and public.org_plan_usage() of
      // _automation_run_quota.sql last
      "_free_plan_quotes.sql",
      // SUB-01..05 (eight parts, in name order) redefine app.plan_key_defaults(), public.log_export(), app.audit_erase_core(),
      // app.sample_untouched(), app.import_record_worked() and public.plans_public() last
      "_recurring_billing.sql",
      "_recurring_billing_rules.sql",
      "_recurring_billing_lines.sql",
      "_recurring_billing_cycles.sql",
      "_recurring_billing_job.sql",
      "_recurring_billing_report.sql",
      "_recurring_billing_erase.sql",
      "_recurring_billing_links.sql",
      // VRT-03 redefines app.sample_untouched() last (the sample punch card) and public.sample_data_add() of _setup_checklist.sql
      "_sample_data_kits.sql",
      "_sample_data_kits_add.sql",
      // BIZ-05 redefines app.plan_key_defaults() and public.plans_public() (the key), then the three not-activity rules
      "_prefill_forms.sql",
      "_prefill_entry_rules.sql",
      // RVW-89 redefines app.jobs_record_message() of _review_1111_messaging.sql, app.message_send_refusal_text() of
      // _instant_reply_editable.sql and app.message_send_refused() of _service_message_send_rules.sql last
      "_composer_refusal_notices.sql",
      // review 2026-11-13 (RVW-91..95) redefines app.import_record_worked(), app.recurring_billing_cycles_check(),
      // app.recurring_billing_rep() and app.lead_retention_candidates() last
      "_review_1113_database.sql",
      // EML-02 (15 November 2026) redefines app.record_email_enqueue() of _automation_send_email.sql, app.record_sms_enqueue() and
      // app.record_sms_template_refusal() of _signature_status_reminders.sql and app.record_email_template_refusal() last
      "_card_email_fields.sql",
      // USR-11 / WAB-03 redefines app.job_kinds() of _background_jobs.sql, app.job_payload_ok() of _review_requests_leads.sql and
      // app.plan_key_defaults() of _prefill_forms.sql last
      "_daily_digest.sql",
      // QUO-18 redefines app.job_payload_ok() of _daily_digest.sql and the two composers of _card_email_fields.sql last
      "_quote_message_send.sql",
      // QUO-18 reminders redefine app.plan_key_defaults() and public.plans_public() of _daily_digest.sql and
      // app.quote_message_refusal() of _quote_message_send.sql last
      "_quote_reminders.sql",
      // owner (385) ב redefines the quote page functions, the link functions and app.quote_message_link_issue() last
      "_quote_links_many.sql",
      // RPT-03 redefines app.job_kinds() and app.job_payload_ok() of _daily_digest.sql last (report.send)
      "_scheduled_reports.sql",
      // USR-09 redefines app.job_kinds() and app.job_payload_ok() of _scheduled_reports.sql last (invite.send)
      "_staff_invite_email.sql",
      // LNK-02 redefines app.sample_untouched() of _sample_data_kits.sql and app.import_record_worked() of
      // _review_1113_database.sql last (a payment link is real work)
      "_payment_links_work.sql",
      // DOC-17 redefines app.member_permission_built_keys() of _payments.sql last (issue_documents)
      "_invoice_provider_settings.sql",
      // DOC-07 redefines app.job_kinds() and app.job_payload_ok() of _staff_invite_email.sql last (invoice.issue)
      "_invoice_issue.sql",
      // RVW-110 redefines app.email_compose_core() of _quote_message_send.sql last (no file once the sender left)
      "_email_sender_gone_files.sql",
      // owner (399) א redefines public.job_message_may_send() of _instant_reply.sql and the two composers of
      // _email_sender_gone_files.sql / _quote_message_send.sql last (the deletion wait waits)
      "_org_deletion_messages_wait.sql",
      // owner (400) א redefines the quote link and reminder functions of _quote_links_many.sql / _quote_reminders.sql /
      // _quote_message_send.sql last (a revoke stops the reminders)
      "_quote_revoke_stops_reminders.sql",
      // owner (401) א redefines app.merge_prefill_links() of _prefill_link_public.sql last (a converted lead's links move)
      "_prefill_links_convert.sql",
      // DOC-10 redefines public.invoice_issue_record() of _invoice_issue.sql last (the allocation outcome)
      "_allocation_failure.sql",
      // DOC-13 redefines public.invoice_issue_claim() and public.invoice_issue_record() of _allocation_failure.sql last
      "_invoice_provider_customers.sql",
      // DOC-14 redefines the claim and the record of _invoice_provider_customers.sql, app.invoice_issue_payload_erased() of
      // _invoice_issue.sql and app.member_permission_built_keys() of _invoice_provider_settings.sql last (issue_credits)
      "_invoice_credit.sql",
      // LNK-02 redefines app.job_kinds() and app.job_payload_ok() of _invoice_issue.sql and app.payment_links_check() of
      // _payment_links.sql last (payment_link.create)
      "_payment_link_pages.sql",
      // LNK-04 redefines app.payment_links_check() of _payment_link_pages.sql last (the provider's payment id)
      "_payment_link_webhook.sql",
      // LNK-07 redefines app.job_kinds() and app.job_payload_ok() of _payment_link_pages.sql and app.payment_refunds_check() and
      // app.payments_refund_guard() of _payment_refunds.sql last (payment_link.refund)
      "_payment_link_refunds.sql",
      // LNK-04b redefines public.payment_link_webhook() of _payment_link_webhook.sql last (the closed-business owner notice)
      "_payment_link_closed_notice.sql",
      // SMS-05b redefines app.jobs_record_message() of _composer_refusal_notices.sql last (the 'unknown' message status)
      "_sms_unknown_outcome.sql",
      // WEB-05 redefines app.job_kinds() and app.job_payload_ok() of _payment_link_refunds.sql last (signup.send)
      "_signup_service_emails.sql",
      // SMS-06 redefines public.job_message_may_send() of _org_deletion_messages_wait.sql, public.record_sms_send() of _sms_b_send.sql,
      // public.sms_sender_verify_start() of _review_1111_messaging.sql and app.collection_sms_room() of
      // _collection_customer_reminders.sql last (the prepaid SMS balance)
      "_sms_packs.sql",
      // RVW-120 redefines app.payments_refunds_erase() of _payment_refunds.sql last (the provider refund request's note)
      "_refund_request_note_erase.sql",
      // RVW-125 redefines public.sms_job_compose() of _sms_packs.sql last (the rate slots given back)
      "_sms_balance_rate_give_back.sql",
      // RVW-126 redefines app.queue_signup_emails() and public.signup_job_compose() of _signup_service_emails.sql last
      "_signup_welcome_window.sql",
      // RVW-128 redefines app.sample_untouched() and app.import_record_worked() of _payment_links_work.sql last (a live
      // invoice issue request is work)
      "_invoice_requests_work.sql",
      // RVW-123 redefines public.invoice_issue_claim() of _invoice_credit.sql last (the late answer holds ids only)
      "_invoice_claim_late_ids.sql",
      // RVW-124 redefines app.invoice_issue_open() of _invoice_provider_customers.sql and app.invoice_credit_open() of
      // _invoice_credit.sql last (the caps on new requests)
      "_invoice_issue_caps.sql",
      // RVW-121 redefines app.payment_links_check() of _payment_link_webhook.sql last (a paid link is detached, not purged)
      "_payment_link_detach.sql",
      // WEB-05 review redefines app.queue_signup_emails() and public.signup_job_compose() of _signup_welcome_window.sql last
      "_signup_email_review.sql",
      // LNK-05 redefines app.payment_links_check() of _payment_link_detach.sql, public.payment_link_webhook() of
      // _payment_link_closed_notice.sql and app.scheduled_no_activity(), app.automation_run_facts() and
      // app.automation_event_still_holds() of _prefill_entry_rules.sql last (the failed and abandoned links), and app.automation_send_email() /
      // app.automation_send_sms() of _card_email_fields.sql (the service-only check at send time)
      "_payment_link_outcomes.sql",
      // LNK-06 redefines public.quote_public(), public.order_public() and public.statement_public() last (the pay buttons)
      "_payment_link_pay_buttons.sql",
      // DOC-15 part 3 redefines app.message_merge_fields() of _review_requests.sql and app.message_notice_fields() of
      // _signature_status_reminders.sql, app.job_payload_ok() of _signup_service_emails.sql, app.email_compose_core() of
      // _org_deletion_messages_wait.sql and app.invoice_issue_open() / app.invoice_credit_open() of _invoice_issue_caps.sql last
      "_document_message_send.sql",
      "_document_message_payload.sql",
      "_document_message_compose.sql",
      "_document_delivery_provider.sql",
      // DOC-15 part 3 (review): public.invoice_issue_record() of _invoice_credit.sql last (names its request for the email trigger)
      "_document_message_record.sql",
      // DOC-15 (owner (453) ב): app.sms_compose_core() of _org_deletion_messages_wait.sql last (the document SMS)
      "_document_message_sms.sql",
      // BIL-04 redefines app.job_kinds() and app.job_payload_ok() of _signup_service_emails.sql last (billing.charge)
      "_billing_job_kind.sql",
      // RVW-133 redefines app.sample_untouched() and app.import_record_worked() of _invoice_requests_work.sql last (a closed or
      // checked invoice issue request is no longer work)
      "_invoice_requests_work_closed.sql",
      // RVW-134 redefines public.payment_link_refund_begin() of _payment_link_refunds.sql last (the key's owner when the
      // requester's account is gone)
      "_refund_begin_key_owner.sql",
      // DOC-18 redefines app.automation_trigger_feature(), app.automation_trigger_flags(), app.automation_event_matches(),
      // app.process_outbox(), app.automation_run_facts() and app.automation_event_still_holds() of _payment_link_outcomes.sql and
      // app.run_automation_actions() of _automation_send_email.sql last (the document triggers and the prepare_document step)
      "_document_automations.sql",
      // its two constraints are validated in their own file (RVW-136)
      "_document_automations_validate.sql",
      // DOC-11 / DOC-12 redefine app.job_kinds() and app.job_payload_ok() of _billing_job_kind.sql and
      // app.accounting_documents_due_date() last (documents.pull, documents.import; a pulled document's due date)
      "_invoice_documents_job_kinds.sql",
      "_invoice_document_pulls.sql",
      // RVW-136: validates accounting_documents_company_shape, which the file before adds not valid
      "_accounting_documents_company_shape_validate.sql",
      // DOC-12 (owner (472) ג) redefines the debt, aging, collection, promise, money-waiting and digest functions last
      "_invoice_imported_documents_out_of_debt.sql",
      // DOC-12 (owner (472) ג, review item 1) redefines the statement, the staff statement, the ledger and the pay state last
      "_invoice_imported_documents_statement.sql",
      // DOC-06 redefines app.invoice_provider_usable and the two worker claims last (Morning's credentials)
      "_invoice_provider_morning.sql",
      // DOC-06 (owner (478) ב, (480) ג) redefines app.invoice_issue_open, the two claims and the record last
      "_invoice_issue_payments.sql",
      // RVW-136: validates accounting_documents_expected_total_range, which the file before adds not valid
      "_accounting_documents_expected_total_validate.sql",
      // OPS-05 (436) א redefines app.check_custom_fields(), app.custom_fields_defined_recheck() and app.run_automation_actions()
      // last (the error messages without values)
      "_error_messages_without_values.sql",
      // QUO-19 part two redefines public.quote_public_answer() of _quote_links_many.sql last (the deposit link)
      "_quote_accept_deposit_link.sql",
      // QUO-19 answers redefine public.quote_public_answer() and public.quote_in_person_accept() last
      "_quote_deposit_link_answers.sql",
      // SMS-06 follow-ups redefine public.job_message_may_send(), app.sms_balance_charge() and app.sms_segments() of
      // _sms_packs.sql, app.automation_send_sms(), app.meeting_customer_template(), app.punch_card_notice_template() and
      // app.signature_customer_template() last
      "_sms_packs_followups.sql",
      // LND-13's sender (owner (491) א) redefines app.job_kinds() and app.job_payload_ok() of _invoice_documents_job_kinds.sql
      // last (waitlist.send, exactly {waitlist_id})
      "_landing_waitlist_sender.sql",
      // DOC-06 (owner (502)) redefines app.payments_cheque() of _cheques.sql, public.quick_sale() and
      // app.invoice_issue_payments_of() last (the cheque's account number)
      "_cheque_account.sql",
      // DOC-06 / DOC-11 (owner (477)) redefines app.invoice_document_take() of _invoice_document_pulls.sql last (short ref)
      "_invoice_pull_short_ref.sql",
      // DOC-06 (owner (477) ג) redefines public.invoice_issue_claim() of _invoice_issue_payments.sql, app.invoice_document_take()
      // of _invoice_pull_short_ref.sql and app.queue_invoice_document_pulls() of _invoice_document_pulls.sql last
      "_invoice_lookup_by_match.sql",
      // RVW-138 redefines app.document_delivery_send_email() of _document_delivery_provider.sql and public.invoice_issue_claim()
      // of _invoice_lookup_by_match.sql last (the provider's email judged against blocks and the sending pause)
      "_provider_email_consent.sql",
      // RVW-139 redefines app.organizations_sms_balance_clear() of _sms_packs.sql last (BIL-10's closure keeps the balance)
      "_sms_balance_billing_close.sql",
      // RVW-140 adds accounting_documents_company_shape of _invoice_document_pulls.sql again (a company alone), not valid,
      // and validates it in its own file (RVW-136)
      "_accounting_documents_company_only.sql",
      "_accounting_documents_company_only_validate.sql",
      // BIL-09 (owner (511) א) redefines app.job_kinds() and app.job_payload_ok() of _landing_waitlist_sender.sql last
      // (billing.notice, exactly {request_id, user_id, kind})
      "_billing_notice_emails.sql",
      // SUB-02 / LNK-04 server requests redefine app.invoice_issue_open(), app.invoice_customer(), app.invoice_issue_late_notice()
      // and public.invoice_issue_record() of _invoice_issue_payments.sql and earlier files, app.document_message_notice() and
      // public.invoice_issue_claim() of _invoice_lookup_by_match.sql last
      "_invoice_issue_server_requests.sql",
      // SUB-02 redefines app.recurring_billing_make_cycle() of _recurring_billing_job.sql last (the cycle's issue request)
      "_recurring_cycle_documents.sql",
      // GAP-12 redefines app.import_record_worked() of _invoice_requests_work_closed.sql and public.undo_import() /
      // undo_own_import() of _opening_import_undo.sql last (an imported punch card is part of the import)
      "_import_punch_cards.sql",
      // RVW-142 redefines app.document_paid_now() of _document_automations.sql last (an imported document is never paid now)
      "_imported_documents_no_paid_no_link.sql",
      // FLD-11 redefines app.plan_key_defaults() and public.plans_public() of _quote_reminders.sql last
      "_validation_rules.sql",
      // SGN-05 redefines app.signature_fingerprint(), public.signature_public() / signature_public_sign() of
      // _signature_documents.sql and _signature_erase_named.sql, public.signature_in_person_sign() of _signature_answers.sql,
      // app.signature_pdf_source() of _in_person_signing.sql and app.document_templates_guard() of _contract_renewals.sql last,
      // and gives the column grants on signer_fields after _signature_documents.sql's revoke all
      "_signature_signer_fields.sql",
      // FLD-12 redefines app.plan_key_defaults() and public.plans_public() of _validation_rules.sql, app.custom_value_ok() of
      // _field_types_part_b.sql and app.check_custom_fields() of _error_messages_without_values.sql last, and widens the field
      // type check (NOT VALID), validated by _computed_fields_validate.sql
      "_computed_fields.sql",
      "_computed_fields_validate.sql",
      // FLD-11 (534) ב redefines app.validation_rules_for_write() and app.validation_rules_enforce() of _validation_rules.sql
      // last (an import's rows are judged too) and takes the grant of app.validation_import_insert_running() away
      "_validation_rules_imports.sql",
      // SGN-05 (536)-(539) redefines app.signer_fields_problem(), app.signature_fields_write() and
      // app.activities_signature_entry_guard() of _signature_signer_fields.sql and _signature_documents.sql last
      "_signer_fields_answers.sql",
      // BRN-01 redefines app.plan_key_defaults(), public.plans_public() of _computed_fields.sql and
      // app.card_layout_builtin_keys() of _gender.sql last, and gives the branch_id column grants
      "_branches.sql",
      // BRN-02 redefines app.branch_default_fill() of _branches.sql and app.lead_rule_match() / lead_routing_context() /
      // lead_routing_rules_check() last; it widens lead_routing_rules_condition NOT VALID, which the next file validates
      "_branch_routing_booking.sql",
      "_branch_routing_validate.sql",
      // the owner's answers 544-546 redefine public.booking_page_public() of _privacy_notice_public_pages.sql last
      "_branch_answers.sql",
      // FLD-12 (540) ב, (542) ב redefines app.job_kinds() and app.job_payload_ok() of _billing_notice_emails.sql and
      // app.custom_fields_computed() of _computed_fields.sql last (computed.refresh, computed.number; the numbering write)
      "_computed_stored_values.sql",
      // RPT-04 / RPT-05 redefines public.plans_public() of _branches.sql last (custom_reports and dashboards on the landing list)
      "_report_builder.sql",
      // AUT-12 redefines app.plan_key_defaults() of _branches.sql and the automation engine (app.execute_automation,
      // app.process_outbox, app.retry_automation_run, app.automation_runs_retry_plan) last
      "_automation_chaining.sql",
      // AUT-10 redefines public.plans_public() of _report_builder.sql and app.automation_run_steps() /
      // app.automations_flow_check() of _automation_chaining.sql last
      "_automation_waits_branches.sql",
      // APR-01 redefines app.plan_key_defaults() of _automation_chaining.sql, public.plans_public() of _automation_waits_branches.sql and
      // public.quote_send() of _quote_payment_schedule.sql last (the approvals key; the approval check before sending)
      "_approvals.sql",
      // APR (owner (572) ב) redefines public.order_confirm() of _order_payment_steps.sql, public.order_from_deal() of
      // _order_line_products.sql, public.quote_win_deal() of _quote_deal_amount.sql and the approval functions of
      // _approvals.sql last
      "_approvals_orders_deals.sql",
      // owner (593) ב redefines app.merge_pick_check() of _approvals_orders_deals.sql and app.contacts_company_by_domain()
      // of _leads_off_intake.sql last
      "_contact_company_price_list.sql",
      // owner (596) ב redefines app.automation_resume_wait() and app.automation_wait_end() of _automation_waits_branches.sql last
      "_automation_wait_rejudge.sql",
      // owner (594) ג redefines app.merge_pick_check() and app.convert_company_price_list() of
      // _contact_company_price_list.sql last
      "_lead_company_price_list.sql",
      // RVW-148 validates automation_runs_chain_shape, which _automation_chaining.sql adds not valid
      "_automation_runs_chain_validate.sql",
      // RVW-151 replaces the select grant of _computed_stored_values.sql on public.computed_field_states with column grants
      "_computed_field_states_columns.sql",
      // RVW-153 alters the three write policies of public.member_default_branches of _branches.sql last
      "_member_default_branches_initplan.sql",
      // owner (597) ב, (598) ב redefines app.automation_resume_wait() of _automation_wait_rejudge.sql last
      "_automation_wait_disqualified_untimed.sql",
      // CAL-15 redefines public.plans_public() of _approvals.sql, public.booking_submit() of _qr_lead_source.sql,
      // app.booking_slots() / public.booking_manage_change() of _booking_manage.sql and the booking page checks last
      "_team_booking_pages.sql",
      // ADM-06 (619) ב redefines app.quote_accept_deposit() of _quote_deposit_link_answers.sql last (the rollout flag)
      "_template_publish_hide_rollout.sql",
      // PRM-03 redefines public.plans_public() of _team_booking_pages.sql and the PRM-01 key helpers (app.has_grant,
      // app.can_export, app.can_import ...) last (custom_roles on the landing list; a denied key is off)
      "_custom_roles.sql",
      // REC-12 redefines app.plan_key_defaults() of _approvals.sql and public.plans_public() of _custom_roles.sql last
      "_record_shares.sql",
      // API-01 redefines app.plan_key_defaults() of _record_shares.sql last
      "_api_keys.sql",
      // API-02 redefines app.plan_key_defaults() of _api_keys.sql and public.plans_public() of _record_shares.sql last
      "_public_api.sql",
      // API-02 second slice redefines the API lists, the three inner functions, app.api_inner_ok and app.api_call last
      "_public_api_objects.sql",
      // PRM-03 / PRM-04 review fixes redefine public.merge_records() of _lead_company_price_list.sql, public.convert_lead(),
      // public.take_lead(), app.quote_editable() and the other paths a custom role reaches, last
      "_access_review_fixes.sql",
      // CAL-15 (owner, 2 December 2026) redefines public.booking_page_public() of _branch_answers.sql and
      // public.link_preview_public() of _quote_links_many.sql last (the no-reps team page)
      "_team_page_no_reps.sql",
      // RVW-157 redefines app.quote_line_reference_price() and app.order_discount_parts() of _approvals_orders_deals.sql last
      "_approval_customer_pin.sql",
      // RVW-158 / RVW-163 redefine app.quote_editable(), app.order_editable() of _access_review_fixes.sql and
      // app.import_record_worked() of _import_punch_cards.sql last
      "_record_share_reach.sql",
      // RVW-167 redefines app.booking_page_close_check() of _team_booking_pages.sql last
      "_booking_close_notice.sql",
      // ANS-643 redefines app.convert_share_copy() of _record_share_reach.sql and app.record_shares_notify() of
      // _record_shares.sql last
      "_share_convert_quiet.sql",
      // ANS-644 redefines app.approval_valid(), public.approval_state(), public.approval_decide(), public.approval_inbox() of
      // _approvals_orders_deals.sql and app.deals_customer_approval() of _approval_customer_pin.sql last
      "_deal_customer_approval.sql",
      // ANS-645 redefines public.computed_refresh_run(), computed_number_run() of _computed_stored_values.sql,
      // digest_job_compose() of _daily_digest.sql and invoice_documents_record() of _invoice_document_pulls.sql last
      // (their statement_timeout)
      "_service_role_statement_timeout.sql",
      // API-04 (636) א redefines app.job_kinds() and app.job_payload_ok() of _computed_stored_values.sql last (webhook.deliver)
      "_outgoing_webhooks.sql",
      // RVW-170, RVW-176, RVW-179, RVW-180 redefine app.deal_lines_check() of _deal_lines.sql and app.api_as_write(),
      // app.api_inner_ok(), app.api_call() of _public_api_objects.sql last
      "_review_1209.sql",
      // ANS-659 redefines app.api_call() and public.api_key_create() last (and re-adds two checks, validated in the next file)
      "_api_sensitive_mode.sql",
      "_api_sensitive_mode_validate.sql",
      // ANS-660 sets the statement_timeout of the composers, lead intake and the customer answers last (ALTER FUNCTION … SET)
      "_service_role_answer_timeouts.sql",
      // owner (661) ב redefines public.quick_sale() of _cheque_account.sql and app.deal_won_refusal() of
      // _approval_customer_pin.sql last
      "_quick_sale_approval.sql",
      // owner (662) א redefines app.automation_resume_wait() of _automation_wait_disqualified_untimed.sql last
      "_automation_wait_deal_lost.sql",
      // HEB-07 redefines public.quote_public(), order_public(), signature_public(), statement_public(), document_public() and
      // booking_manage_public() last (the customer's locale)
      "_customer_locale_pages.sql",
      // HEB-07 part two redefines the template choosers (CAL-12, PKG-03, SGN-03, QUO-18, COL-07, RET-02, SPD-04, DOC-15),
      // app.email_compose_core() and app.sms_compose_core() last (the customer's language)
      "_customer_locale_templates.sql",
      // HEB-07 (675) ב redefines quote_public(), order_public(), signature_public(), document_public() and
      // booking_manage_public() of _customer_locale_pages.sql last (the language kept on the link)
      "_customer_locale_kept.sql",
      // HEB-07 (678) ב redefines app.template_locale_ok() of _customer_locale_templates.sql last (English only for English)
      "_customer_locale_strict_templates.sql",
      // HEB-07 (684) ב redefines app.email_compose_core() and app.sms_compose_core() of _customer_locale_templates.sql last
      // (the marketing envelope in the customer's language)
      "_marketing_envelope_customer_locale.sql",
      // HEB-07 (681) ב redefines public.signature_pdf_public() of _signature_documents.sql last (the signed PDF's language)
      "_signature_pdf_locale.sql",
      // HEB-07 (690) ב redefines the six PDF writers (public.quote_pdf_store() of _recipient_erase_pdfs.sql,
      // order_pdf_store() of _order_pdf_versions.sql, quote_signed_pdf_store() and signature_pdf_store() of
      // _in_person_signing.sql, quote_signed_pdf_public_store() of _quote_signed_pdf.sql and signature_pdf_public_store() of
      // _signature_documents.sql) last (the language kept with the file), and validates files_pdf_locale after it
      "_pdf_locale_stored.sql",
      "_pdf_locale_validate.sql",
      "_money_allocation_candidates_jit.sql",
      // AI-03 (702) ב redefines the activity rules, app.search_notes(), app.files_links_check(), app.notify_mentions() and
      // app.notify_followers_of_entry() last (an AI summary is a person's note, neither contact nor activity)
      "_ai_summary_note_rules.sql",
      // AUT-14 (707) א redefines app.job_kinds() and app.job_payload_ok() of _outgoing_webhooks.sql, the flow functions of
      // _automation_waits_branches.sql and app.ai_usage_expire() / public.ai_usage_summary() last (the automation AI step)
      "_ai_automation_step.sql",
      // and validates the AI step wait's foreign key after it
      "_ai_step_wait_fk_validate.sql",
      // AUT-14 (721) ג redefines public.ai_step_record() last (a classification is also written as a tag)
      "_ai_step_classify_tag.sql",
      // AUT-14 (723) ג, (724) ג, (725) ב redefine public.ai_step_record() and app.automations_ai_step_check() last
      "_ai_step_tag_answers.sql",
      // AUT-14 (730) ב redefines public.ai_step_record() last; (733) ב, (734) ב the answered condition's functions
      "_ai_tag_answered_answers.sql",
      // WA-03 redefines app.guard_form() of _public_api.sql and app.plan_key_defaults() last
      "_whatsapp_inbound.sql",
      // RVW-196, RVW-197 redefine app.merge_messages() of _messages.sql, app.merge_whatsapp_messages() and
      // public.whatsapp_inbound() of _whatsapp_inbound.sql last
      "_review_1215.sql",
      // MSG-07 (765) א re-adds the notification kinds constraints of _record_shares.sql last (conversation_assigned),
      // and validates them after it
      "_conversation_assigned_notice.sql",
      "_conversation_assigned_notice_validate.sql",
      // WA-03 outbound / WA-04 redefine app.job_payload_ok() last (deal_id and sent_by_user_id on WhatsApp)
      "_whatsapp_outbound.sql",
      // and validates the cap-wait list it added not valid
      "_whatsapp_outbound_validate.sql",
      // PKG-03 on WhatsApp (773) ג redefines app.send_punch_card_alerts(), app.punch_card_notice_template(),
      // public.whatsapp_job_compose() and the templates' guard last, and validates its two checks after it
      "_punch_card_whatsapp.sql",
      "_punch_card_whatsapp_validate.sql",
      // WA-05 (769) א redefines app.job_kinds(), app.job_payload_ok() and public.whatsapp_inbound() last (inbound media),
      // and validates the text row's media shapes after it
      "_whatsapp_media.sql",
      "_whatsapp_media_validate.sql",
      // owner (772) ב re-adds the blocklist reasons of _consent_preference_links.sql (whatsapp_reply) and redefines
      // public.consent_blocklist_add_noted() and app.whatsapp_inbound_extras() last, and validates the reasons after it
      "_whatsapp_optout.sql",
      "_whatsapp_optout_validate.sql",
      // the lead's review of WA-05 redefines app.whatsapp_inbound_extras() and app.whatsapp_media_file_name() last
      "_whatsapp_media_review.sql",
      // owner's answers 774-777 redefine app.file_allowed_types() last; (778) ב redefines public.whatsapp_inbound() last
      "_whatsapp_answers_774_777.sql",
      "_whatsapp_unknown_optout.sql",
      // AUT-15 redefines the answered condition's functions of _ai_tag_answered_answers.sql last (custom field conditions)
      "_automation_custom_field_conditions.sql",
      // CAP-14 / EML-03 / EML-04 redefine app.guard_form(), app.plan_key_defaults() and public.plans_public() last, and
      // validate the forms kind check after it
      "_inbound_email.sql",
      "_inbound_email_validate.sql",
      // AUT-09 redefines app.run_automation_actions(), app.automation_actions_ok() and public.webhook_delivery_claim() last
      // (the call_webhook step), and validates the delivery constraints it re-added after it
      "_automation_call_webhook.sql",
      "_automation_call_webhook_validate.sql",
      // ADS-02..ADS-04 redefine app.plan_key_defaults(), app.job_kinds(), app.job_payload_ok() and public.log_export() last
      "_ad_platforms.sql",
      "_ad_platforms_validate.sql",
      // the weekly review of 17 December 2026 redefines public.transfer_records(), app.merge_conversation_state(),
      // app.whatsapp_template_fill() and public.whatsapp_job_compose() last
      "_review_1217.sql",
      // SUB-06..09 redefine app.plan_key_defaults(), public.plans_public(), app.job_kinds(), app.job_payload_ok() and
      // app.recurring_billing_make_cycle() and app.recurring_cycle_issue_document() (the last two in _recurring_charge_upkeep.sql) last
      "_recurring_auto_charge.sql",
      "_recurring_auto_charge_worker.sql",
      "_recurring_charge_upkeep.sql",
      // owner (795) ג redefines app.automations_conditions_check() last (sensitive field conditions) and makes the
      // automation_runs select grant column by column (after 0009's table grant)
      "_automation_sensitive_conditions.sql",
      // owner (796) א redefines app.automations_ai_step_check() and app.ai_step_judge() last (no AI step on a sensitive field)
      "_ai_step_sensitive_target.sql",
      // owner (789) ב redefines app.job_payload_ok(), the merge fields, the notice fields, the English texts and both
      // composers last (the card-update notice after a failed automatic charge); its constraint is validated in the next file
      "_recurring_card_update_notice.sql",
      "_recurring_card_update_notice_validate.sql",
      // owner (801) ב redefines app.recurring_card_update_refusal() and app.recurring_card_update_queue() last (a billing
      // with no contact goes to its deal's contact)
      "_recurring_card_update_deal_contact.sql",
      // owner (803) ב redefines app.recurring_charge_payer() and app.recurring_cycle_issue_document() last (a company's
      // billing pays through its deal's contact)
      "_recurring_charge_company_payer.sql",
      // owner (804) ב, (805) ב redefine public.report_ad_performance() last (cost per platform) and the shared snapshot's
      // cost keys and snapshot after 021542
      "_ad_report_platform_costs.sql",
      // HEB-07's follow-up redefines public.consent_preferences_public() of _staff_preference_link.sql last (the customer's
      // language on the unsubscribe and preferences pages)
      "_prefs_pages_locale.sql",
      // owner (783) א redefines app.job_kinds(), app.job_payload_ok(), public.email_inbound(), public.email_job_compose() and
      // public.email_reply_token_issue() last (our Reply-To and the forward of a reply); its foreign keys are validated after it
      "_email_reply_to_ours.sql",
      "_email_reply_to_ours_validate.sql",
      // EML-06 redefines app.email_compose_core() last (the sending person's signature)
      "_email_signature.sql",
      // EML-06 redefines public.record_email_queue() last (a scheduled email)
      "_email_scheduled_send.sql",
      // EML-06 redefines public.email_job_compose() and public.record_email_queue() last (open and click counts)
      "_email_tracking.sql",
      // owner (784) א redefines public.email_inbound() last (inbound email attachments kept as record files); its checks on
      // email_messages are validated after it
      "_inbound_email_attachments.sql",
      "_inbound_email_attachments_validate.sql",
      // owners (806) א, (807) ב, (808) ג redefine app.job_payload_ok(), app.email_reply_forward_queue(),
      // public.email_forward_compose() and public.email_inbound() last (the forward's fallback, read-only forward, Reply-To)
      "_email_forward_answers.sql",
      "_email_forward_answers_validate.sql",
      // owners (809)-(812), (814) ב: the plan key email_tracking (plan_key_defaults, plans_public, the tracking mint and count),
      // the BCC entries' attachment lines (email_inbound) and never a viewer (the forward's send and compose) last
      "_email_tracking_plan.sql",
      "_email_bcc_attachment_lines.sql",
      "_email_forward_viewer.sql",
      // the weekly review of 21 December 2026 redefines app.automation_call_webhook() (RVW-213), app.audit_erase_core()
      // (RVW-214), app.recurring_charge_page_link_of() (RVW-216) and app.run_recurring_charge_upkeep() (RVW-216, RVW-217) last
      "_webhook_step_grantee.sql",
      "_recurring_card_erase.sql",
      "_recurring_page_expiry.sql",
      "_review_1221_schema_edges.sql",
      // RVW-189 / owner (816) ג redefines app.run_webhooks() (the notices step after the drain) last
      "_webhook_drops.sql",
      // RVW-190 redefines app.seed_english_notice_templates() of _customer_locale_templates.sql last (seeded as the server)
      "_english_seed_server.sql",
      // RVW-191 follow-up sets jit = off on five money and report functions last
      "_report_jit_off.sql",
      // RVW-154 (א) redefines app.merge_pick_check() of _lead_company_price_list.sql last (a lead's branch is a pick)
      "_merge_branch_pick.sql",
      // RVW-154 (ב) redefines app.automation_wait_end() of _automation_wait_rejudge.sql and its end reason check last
      "_merge_moves_waits.sql",
      "_merge_moves_waits_validate.sql",
      // RVW-191 ז redefines app.api_view_log() (021459's body: notes log their records) last
      "_api_note_view_log.sql",
      // RVW-219 ב widens record_views_kind (email_forward, validated after) and redefines public.email_forward_compose() last
      "_email_forward_view_log.sql",
      "_email_forward_view_log_validate.sql",
      // owner (817) ב re-adds the notification kinds constraints (email_reply, validated after) and redefines
      // app.email_reply_forward_send() and public.email_forward_compose() last (the two forward switches and the bell)
      "_email_reply_forward_switches.sql",
      "_email_reply_forward_switches_validate.sql",
      // RVW-130 (ב) redefines app.payment_links_check() last (a quote's or an order's payments outside links)
      "_payment_link_order_room.sql",
      // RPT-04 (RVW-154 ג) redefines public.org_plan_usage() of _free_plan_quotes.sql last (the custom-reports quota)
      "_custom_reports_usage.sql",
      // RVW-76 redefines public.claim_jobs() of _punch_card_whatsapp.sql last (a business's service messages first)
      "_claim_service_first.sql",
      // RVW-130 (ב) leftovers redefine app.payment_links_check() of _payment_link_order_room.sql last (the order's documents,
      // its invoice-receipts and a quote's orders)
      "_payment_link_room_allocations.sql",
      // RVW-154 ד redefines app.audit_row() of _order_pdf_versions.sql last (the price-list approval stamps are not logged)
      "_approval_stamp_audit.sql",
      // RVW-100 redefines app.consent_preference_withdraw() of _staff_preference_link.sql and public.consent_preferences_submit()
      // of _staff_link_first_grant.sql last (a staff link names its maker), and sets the 021461 statement timeout again
      "_preference_link_recorder.sql",
      // MSG-02 separators redefine app.message_offer() of _instant_reply_offer_words.sql last (the phrase separators)
      "_instant_reply_offer_separators.sql",
      "_instant_reply_offer_punctuation.sql",
      // MSG-02 glue follow-up redefines app.message_part_link() of _service_message_send_rules.sql and
      // app.message_domain_suffix() of _glued_address.sql last (an IPv4 address or a punycode ending glued to Hebrew)
      "_message_glue_ipv4_punycode.sql",
      // FLD-04 / DSN-17 redefines app.email_compose_core of _email_signature.sql last (the business's logo and colour)
      "_email_brand.sql",
      // CAP-13 redefines app.guard_form() of _inbound_email.sql last (Google Ads and TikTok forms)
      "_ad_platform_leads.sql",
      "_ad_platform_leads_validate.sql",
      // the teams quota redefines public.org_plan_usage() of _custom_reports_usage.sql last (the teams row)
      "_teams_quota.sql",
      // recurring_charge_failed redefines app.automation_event_matches() and app.automation_trigger_feature|flags() of
      // _document_automations.sql, app.process_outbox() of _automation_chaining.sql and app.automation_run_facts() /
      // app.automation_event_still_holds() of _whatsapp_inbound.sql last (the new trigger type), and validates its constraint
      "_recurring_charge_failed_trigger.sql",
      "_recurring_charge_failed_trigger_validate.sql",
      // CHN-03 redefines app.plan_key_defaults() and public.plans_public() last (the accountant_access key)
      "_accountant_access.sql",
      // BIL-01 redefines public.org_plan_usage() of _teams_quota.sql last (the PDF and customer email quotas)
      "_plan_usage_pdf_email.sql",
      // USR-02 redefines app.job_kinds() and app.job_payload_ok() of _accountant_access.sql last (notify.email)
      "_notification_emails.sql",
      // CAP-13 (819) redefines public.intake_submit() of _qr_lead_source.sql last (a webhook's custom fields), with
      // 021461's statement timeout in its own definition
      "_webhook_custom_fields.sql",
      // RPT-04 completions redefine app.report_builder_field() of _report_builder.sql last (formula and roll-up fields)
      "_report_builder_export_computed.sql",
      // owner (850) ב redefines app.payment_refunds_check() of _payment_link_refunds.sql last (the provider's mark)
      "_payment_webhook_retention.sql",
      // BIL-13 redefines app.ai_usage_expire() / public.ai_usage_summary() of _ai_automation_step.sql last (bought AI credits),
      // and validates its checks
      "_ai_credit_packs.sql",
      "_ai_credit_packs_validate.sql",
      // RPT-04 export (853) ב redefines public.custom_report_export_log() of _report_builder_export_computed.sql last (a wrapper)
      "_report_builder_export_records.sql",
      // GAP-07: app.job_kinds, app.job_payload_ok and app.booking_rep_slots last
      "_external_calendars.sql",
      // GAP-07 answers (873)-(876) redefine the external calendar functions of _external_calendars.sql last
      "_external_calendar_answers.sql",
      // BIZ-06 completion redefines app.ai_action_credits() of _ai_card_scan.sql last (document_scan)
      "_ai_document_scan.sql",
      // BIL-13 storage add-ons redefine app.billing_description() of _ai_credit_packs.sql last (the add-on on a renewal),
      // and validate their check
      "_storage_addons.sql",
      "_storage_addons_validate.sql",
      // PRM-03 follow-ups redefine app.sample_untouched() of _invoice_requests_work_closed.sql, app.email_compose_core() of
      // _email_brand.sql and app.notify_followers_of_entry() of _ai_summary_note_rules.sql last
      "_custom_role_narrowing.sql",
      // (821) א redefines the WhatsApp composer, the meeting and collection choosers, the SMS/email/run_automation steps and
      // app.job_payload_ok last, and validates its two checks
      "_whatsapp_automatic.sql",
      "_whatsapp_automatic_validate.sql",
      // backlog 15 redefines public.merge_records() of _access_review_fixes.sql last (the kept contact's old primary)
      "_merge_keep_old_primary.sql",
      // backlog 17 redefines app.run_email_inbound_nightly() of _inbound_email.sql last (the forward drop log)
      "_branches_forward_drops.sql",
      // backlog 17 redefines public.link_preview_public() of _team_page_no_reps.sql last (the customer's language)
      "_heb_ai_completions.sql",
      // CAP-07 double opt-in redefines app.job_payload_ok, both composers, the preference page's functions and
      // app.english_notice_texts last, and validates the template mark
      "_double_opt_in.sql",
      "_double_opt_in_validate.sql",
      // owner (881)-(884) ב redefine the engine, the WhatsApp composer, guard and card send, and meeting_reminder_link last, and
      // validate their three checks
      "_whatsapp_automatic_answers.sql",
      "_whatsapp_automatic_answers_validate.sql",
      // BACKLOG 17 redefines app.company_tax_id_norm / app.check_company_tax_id of _public_api_objects.sql,
      // app.sms_optout_words / app.sms_optout_reply of _sms_c_optout.sql, public.whatsapp_inbound of _whatsapp_unknown_optout.sql
      // and app.flush_whatsapp_drops last; its hand-pasted file redefines app.api_as_write / app.api_inner_ok of
      // _review_1209.sql and app.api_call of _api_sensitive_mode.sql last
      "_api_whatsapp_completions.sql",
      "_api_note_delete_paste.sql",
      // the weekly review of 25 December 2026 redefines the accountant's answers, external_calendar_busy,
      // app.run_old_rows_purge and the Google/TikTok lead functions last, and validates the grants' revoke check
      "_review_1225.sql",
      "_review_1225_validate.sql",
      // EXP-01 redefines app.sample_untouched(), app.import_record_worked(), app.files_before_insert(),
      // public.confirm_file_upload(), app.reconcile_pending_files(), app.plan_key_defaults() and public.plans_public() last
      "_expenses.sql",
      // and validates the two checks on public.files it adds not valid
      "_expenses_files_validate.sql",
      // PL-04 redefines app.plan_key_defaults() and public.plans_public() of _expenses.sql last (customer_prices)
      "_customer_prices.sql",
      // PL-05 redefines app.plan_key_defaults() and public.plans_public() of _customer_prices.sql last (bulk_price_update)
      "_bulk_price_update.sql",
      // DSC-03 redefines app.plan_key_defaults() and public.plans_public() of _bulk_price_update.sql last (coupons)
      "_coupons.sql",
      "_coupons_validate.sql",
      // PL-04 review follow-ups redefine app.audit_erase_core() of _recurring_card_erase.sql, app.sample_untouched() of
      // _custom_role_narrowing.sql and app.import_record_worked() of _record_share_reach.sql last (special prices)
      "_customer_prices_work.sql",
      // PL-05 review redefines app.price_bulk_new(), public.price_bulk_preview() and price_bulk_apply() of _bulk_price_update.sql last
      "_bulk_price_review.sql",
      // PLB-01, PLB-02, GOL-05 redefine app.plan_key_defaults() of _coupons.sql last (the three wave 5 keys)
      "_stage_checklists.sql",
      "_call_scripts.sql",
      "_forecast_categories.sql",
      // PLB-01 / PLB-02 review redefines app.stage_checklist_items_check() and app.call_scripts_check() last
      "_sales_playbook_switch_off.sql",
      // HEB-04 redefines app.plan_key_defaults() of _forecast_categories.sql / public.plans_public() of _coupons.sql,
      // app.automation_date_fields() and app.scheduled_date_reached() of _automation_date_triggers.sql last (the hebrew_dates key)
      "_hebrew_dates.sql",
      // RET-03 redefines app.plan_key_defaults() / public.plans_public() of _hebrew_dates.sql and app.sample_untouched() of
      // _customer_prices_work.sql last (the nps_surveys key; a score keeps a sample contact)
      "_nps_surveys.sql",
      // RET-04 redefines app.plan_key_defaults() / public.plans_public() and app.sample_untouched() of _nps_surveys.sql last
      // (the referral_links key; a link keeps a sample contact), and validates its two foreign keys
      "_referral_links.sql",
      "_referral_links_validate.sql",
      // the lane D review redefines app.import_record_worked() of _customer_prices_work.sql, app.retry_automation_run() of
      // _automation_chaining.sql and the HEB-04 / RET-03 / RET-04 functions last
      "_lane_d_review.sql",
      // QUO-21 redefines plan_key_defaults, quote_fingerprint, quote_public, quote_public_answer, quote_in_person_accept,
      // quote_new_version and quote_duplicate last, then validates its three checks
      "_quote_alternatives.sql",
      "_quote_alternatives_validate.sql",
      // ORD-07 redefines plan_key_defaults and order_public last
      "_order_deliveries.sql",
      // its review redefines order_public, app.order_delivery_writable and app.order_deliveries_check last
      "_order_deliveries_review.sql",
      // CMS-01 redefines app.plan_key_defaults() of _order_deliveries.sql and public.plans_public() of _referral_links.sql last (the commissions key)
      "_commissions.sql",
      // CMS review fixes redefine app.commission_splits_writable() of _commissions.sql last
      "_commission_review_fixes.sql",
      // the store's line set: app.commission_statement_store and public.commission_statement_approve last
      "_commission_store_lines.sql",
      // PRJ-01: app.sample_untouched (a project is real work) last
      "_projects_sample_work.sql",
      // PRJ-04: app.plan_key_defaults and public.plans_public (time_tracking) last
      "_time_entries.sql",
      // PRJ review: app.time_entry_access and app.time_entries_guard, then app.audit_erase_core (projects) last
      "_projects_review.sql",
      "_projects_erase.sql",
      // PRJ delta review: app.time_entries_guard last
      "_projects_delta.sql",
      // TKT-01 redefines app.sample_untouched() of _custom_role_narrowing.sql and app.import_record_worked() of
      // _record_share_reach.sql last (a ticket is work), and validates its constraints; TKT-04 redefines app.plan_key_defaults()
      // and public.plans_public() of _tickets.sql last (the knowledge_base key)
      "_tickets.sql",
      "_tickets_validate.sql",
      "_ticket_replies_knowledge_base.sql",
      // TKT-06 redefines public.log_export() of _ad_platforms.sql last (the tickets report key)
      "_report_tickets.sql",
      // the TKT review redefines app.audit_erase_core() of _recurring_card_erase.sql, public.transfer_records() of
      // _review_1217.sql, app.scheduled_report_available() of _scheduled_reports.sql, app.scheduled_report_catalog() of
      // _report_tickets.sql and app.tickets_check() / app.tickets_notify_owner() of _tickets.sql last
      "_tickets_review.sql",
      // its follow-ups redefine app.tickets_due(), app.tickets_erase() and app.escalate_tickets() of _tickets_review.sql last
      "_tickets_review_followups.sql",
      // review 3 redefines app.escalate_tickets() of _tickets_review_followups.sql last
      "_tickets_review_recipients.sql",
      // CMP-01..CMP-02, WA-07: app.plan_key_defaults and plans_public (campaigns), app.job_payload_ok and job_message_may_send
      // (campaign jobs) last, then the WhatsApp campaign send row's constraint and its validation
      "_campaigns.sql",
      "_campaign_sending.sql",
      "_campaign_whatsapp.sql",
      "_campaign_whatsapp_validate.sql",
      // the review of lane/w5-i redefines the refusal, the estimate, the approval and the report last
      "_campaign_review.sql",
      "_campaign_list_guard.sql",
      // AI-07 redefines app.ai_action_credits() of _ai_document_scan.sql last (list_filter)
      "_ai_list_filter.sql",
      // CNS-11 redefines app.customer_sending_paused() of _customer_sending_pause.sql and public.job_message_may_send() of
      // _whatsapp_outbound.sql last (the platform's hold)
      "_consent_report_sending_hold.sql",
      // CNS-11 review redefines platform_set_sending_hold, platform_consent_alerts and job_message_may_send last
      "_consent_hold_review.sql",
      // CNS-11 delta review redefines public.job_message_may_send last (the waiting mark tied to its episode)
      "_consent_hold_episode.sql",
      // CNS-11 second delta review redefines app.message_move_waiting (of _whatsapp_outbound.sql) and
      // public.job_message_may_send last (the first due time, app.jobs.pause_due_at)
      "_consent_hold_first_due.sql",
      // PTL-02..PTL-04 redefines app.plan_key_defaults() of _campaigns.sql last (the customer_portal key)
      "_customer_portal.sql",
      // BAL-05 redefines app.plan_key_defaults() of _customer_portal.sql last (the group_balance key)
      "_group_balance.sql",
      // CAL-16 redefines app.plan_key_defaults(), app.sample_untouched(), booking_submit, booking_manage_change,
      // booking_page_public and booking_manage_public last, then validates its constraints
      "_booking_waitlist_deposits.sql",
      "_booking_waitlist_validate.sql",
      // PKG-04 redefines app.plan_key_defaults(), app.booking_page_extras() and app.booking_manage_extras() last
      "_cancellation_policy.sql",
      "_cancellation_policy_validate.sql",
      // PKG-05 redefines app.plan_key_defaults(), app.sample_untouched() and app.audit_erase_core() last, then validates its constraints
      "_group_classes.sql",
      "_group_classes_validate.sql",
      // the weekly review of 27 December 2026 redefines transfer_records, app.audit_erase_core, app.projects_release_tasks,
      // app.import_record_worked, app.tickets_check, app.campaign_job_refusal, referral_forms, the NPS helpers and
      // app.run_old_rows_purge last
      "_review_1227_projects.sql",
      "_review_1227_erasure.sql",
      "_review_1227_project_hours.sql",
      "_review_1227_import_work.sql",
      "_review_1227_ticket_numbers.sql",
      "_review_1227_campaigns.sql",
      "_review_1227_gates.sql",
      "_review_1227_retention.sql",
      // PRJ-01 (933) ב redefines app.deals_project_auto() and public.project_create() last; PRJ-02 (936) ב redefines
      // app.files_before_insert() and app.audit_erase_core() last (and the files policies), then validates their constraints
      "_project_template_stages.sql",
      "_project_files.sql",
      "_project_files_validate.sql",
      // the owner's answers on tickets (938, 940, 942, 944) redefine app.tickets_check(), app.tickets_due(),
      // app.tickets_erase(), app.escalate_tickets() and public.report_tickets() last, and grant the bin's columns
      "_tickets_owner_answers.sql",
      // (946) ב, (969) ב, (950) ב: job_message_may_send (campaign rate), the campaign refusal and enqueue (segment check)
      // and platform_set_sending_hold (support) last
      "_campaign_rate.sql",
      "_campaign_segment_judge.sql",
      "_sending_hold_support.sql",
      // PTL-02 (954) ב redefines app.portal_link_check() of _customer_portal.sql last
      "_portal_link_recorders.sql",
      // PTL-02 (955) ב redefines the portal's item list, item links, page and open last, then validates the item kind
      "_portal_accepted_orders.sql",
      "_portal_accepted_orders_validate.sql",
      // CAL-16 (960) ב redefines the message types, app.job_payload_ok(), app.job_reference_columns(), both composers, the
      // English texts and app.meetings_cancellation_policy() last, then validates its constraints
      "_booking_deposit_cancel.sql",
      "_booking_deposit_cancel_validate.sql",
      // RET-03 follow-up (977) א redefines the message types, app.job_payload_ok(), app.job_reference_columns(), both composers,
      // the English texts, app.message_notice_template_problem() and the NPS card and merge last, then validates its constraints
      "_nps_survey_page.sql",
      "_nps_survey_page_validate.sql",
      // owner's answers of 27 December 2026: (967) public.plans_public, (917) the coupon's uses, (931) the split writers,
      // (927) the alternatives' trigger, each last
      "_wave5_plan_keys.sql",
      "_coupon_uses_sent.sql",
      "_commission_splits_admins.sql",
      "_quote_alternatives_no_preselect.sql",
      // (915) app.coupon_use_take last
      "_coupon_judged_at_send.sql",
      // (914) the approval reference functions and app.deal_lines_json last, then the validation
      "_customer_price_source.sql",
      "_customer_price_source_validate.sql",
      // review of (914)/(927): app.order_lines_check, app.recurring_billing_lines_check, the line copies, the approval
      // reference and the two reports last, then the validation
      "_customer_price_review.sql",
      "_customer_price_review_validate.sql",
      // (987) ב / (988) ב: the stamp trigger, app.customer_prices_check and app.run_automation_actions last
      "_customer_price_stamp_backfill.sql",
      // PRJ-05 redefines app.time_entries_guard() of _projects_delta.sql last, then validates its foreign key
      "_project_billing.sql",
      "_project_billing_validate.sql",
      // PRJ-06 grants the expense's project column (expenses' grants are reset by _expenses.sql), then validates its key
      "_project_budget.sql",
      "_project_budget_validate.sql",
      // CHN-02 redefines app.plan_key_defaults() last (the agency_reports key)
      "_agency_reports.sql",
      // EML-07 redefines app.plan_key_defaults() of _group_classes.sql, app.email_inbound_route(), public.email_inbound_rate_take()
      // of _inbound_email.sql and public.email_inbound() of _email_bcc_attachment_lines.sql last
      "_shared_inbox.sql",
      // the EML-07 review redefines the shared inbox definers, public.email_attachment_record() of
      // _inbound_email_attachments.sql and public.email_inbound() of _shared_inbox.sql last
      "_shared_inbox_review.sql",
      // WA-07 (utility templates) redefines app.campaign_template_problem(), app.campaign_estimate_of(),
      // app.campaign_job_refusal() and app.campaign_enqueue_one() last, then validates its constraint
      "_campaign_whatsapp_utility.sql",
      "_campaign_whatsapp_utility_validate.sql",
      // CMP-04 redefines app.campaign_rate_wait(), app.job_payload_ok(), app.job_reference_columns(), app.jobs_unreferenced(),
      // public.job_message_may_send(), app.sample_untouched() and app.import_record_worked() last (sequences)
      "_message_sequences.sql",
      "_message_sequences_validate.sql",
      // CMP-05 redefines app.run_campaigns(), app.campaign_job_refusal(), app.campaign_enqueue_one(), app.job_payload_ok()
      // and app.email_compose_core() last (email blocks, the subject test), then validates its constraints
      "_email_blocks_ab.sql",
      "_email_blocks_ab_validate.sql",
      // owner (990) א redefines app.email_tracking_mint() of _email_tracking_plan.sql last (a campaign's email counts opens)
      "_campaign_email_opens.sql",
      // owner (991) ב redefines public.sequence_enroll() and public.sequence_unenroll() of _message_sequences.sql last (managers enroll)
      "_sequence_manager_enroll.sql",
      // owner (992) ב redefines app.sequence_stop_reason() of _message_sequences.sql last (a contact's deal closed won or lost)
      "_sequence_deal_closed_stop.sql",
      // the CMP-04 review redefines app.run_sequences(), app.sequence_stop_reason(), app.sequence_cancel_jobs(), app.sequence_stop(), app.sequence_job_refusal(), app.sequence_step_one(), public.sequence_set_status() and app.campaign_cancel_jobs() last
      "_sequence_review.sql",
      // then validates its constraint
      "_sequence_review_validate.sql",
      // the WA-07/CMP-05 review redefines public.whatsapp_job_compose(), app.run_campaigns(), public.campaign_ab_status() and app.email_compose_core() last
      "_campaign_ab_wallet_review.sql",
      // the delta review redefines app.sequence_step_one(), app.run_sequences(), public.sequence_set_status(), public.campaign_ab_status() and app.email_compose_core() last
      "_sequence_delta_review.sql",
      // owners (997) ב and (999) א redefine public.email_inbound() of _shared_inbox_review.sql, app.intake_qr_source() of
      // _qr_lead_source.sql and public.plans_public() of _wave5_plan_keys.sql last, then validate the inbox's source key
      "_shared_inbox_source_plans.sql",
      "_shared_inbox_source_validate.sql",
      // CHN-02 (1000) ב / (1002) ב redefines app.agency_report_store() and public.agency_report_create() of _agency_reports.sql
      // last; (1014) ב puts the agency_reports key back in pro and business (_agency_reports.sql sets it false) and
      // public.plans_public() of _wave5_plan_keys.sql last
      "_agency_report_own_numbers.sql",
      "_agency_reports_plan.sql",
      // ECM-03: public.site_widget_public and public.site_widget_submit last (re-run of the privacy notice and the
      // timeouts), and site_widgets' column grants (chat_mode), then the validation of the channel checks
      "_site_chat.sql",
      "_site_chat_validate.sql",
      // PRJ-05 (1009) ב: the cancelled order's release
      "_project_billing_answers.sql",
      // PRJ-07 (1012) ב redefines app.portal_items() and public.portal_public() of _portal_accepted_orders.sql last
      "_portal_project_status.sql",
      // PRJ-05 (1019) ב / (1020) ב redefines public.project_bill_hours() of _project_billing.sql last (employee rates)
      "_member_hourly_rates.sql",
      // PRM-01 redefines app.member_permission_built_keys() of _invoice_credit.sql and app.campaigns_readable|_writable() of _campaigns.sql last (mass_send)
      "_mass_send_permission.sql",
      // HEB-01 redefines app.merge_columns() of _merge_branch_pick.sql last (gender is a pick)
      "_merge_gender_pick.sql",
      // GAP-12 redefines app.scheduled_debt_overdue() of _invoice_imported_documents_out_of_debt.sql last (company rules)
      "_debt_overdue_company_rules.sql",
      // MNY-01 redefines public.report_money_waiting() of _customer_price_review.sql last (sample leads left out)
      "_money_waiting_no_sample_leads.sql",
      // PTL-02 (1027) א redefines app.portal_items() and public.portal_public() of _portal_project_status.sql last
      "_portal_balance_tickets.sql",
      // CMP-03 (1028) א redefines app.email_tracking_mint() of _campaign_email_opens.sql, app.campaign_ab_counts() and
      // public.campaign_report() last, and gives org_message_settings its two column grants back
      "_campaign_click_links.sql",
      // WA-07 (1025) א redefines app.whatsapp_inbound_extras() and public.whatsapp_job_compose() last, and validates the send
      // rows' shape after it
      "_whatsapp_auto_reply.sql",
      "_whatsapp_auto_reply_validate.sql",
      // TKT-02 (1026) ב redefines app.emit_form_submitted(), public.email_inbound(), app.tickets_check(), app.tickets_erase(),
      // app.merge_tickets() and public.shared_inboxes_list() last, then validates the ticket's opened_via check
      "_ticket_auto_open.sql",
      "_ticket_auto_open_validate.sql",
      // TKT-05 (1031) א redefines the message type lists, app.job_payload_ok(), app.job_reference_columns(), both composers,
      // app.english_notice_texts() and app.tickets_erase() last, then validates the template checks
      "_ticket_satisfaction_survey.sql",
      "_ticket_satisfaction_survey_validate.sql",
      // PRM-03 follow-up redefines app.convert_followers() of _convert_carries_followers.sql and app.merge_move_links() of
      // _merge_docs_payments_move.sql last (a custom role or a pipeline rule keeps a follower off a record it hides)
      "_follower_role_scope.sql",
      // BRN-01/02 follow-up redefines app.branch_default_fill() / app.booking_links_branch() of _branch_routing_booking.sql
      // and public.booking_submit() / public.booking_manage_change() of _booking_waitlist_deposits.sql last (one write)
      "_booking_branch_one_write.sql",
      // WA-07 follow-up (1039) ב re-adds whatsapp_sends_automatic_shape of _whatsapp_auto_reply.sql last (an auto reply's copy
      // of the text may be emptied), then validates it
      "_conversation_auto_reply_skip.sql",
      "_conversation_auto_reply_skip_validate.sql",
      // TKT-05 follow-up (1042) ב redefines public.ticket_survey_public_submit() of _ticket_satisfaction_survey.sql last
      "_ticket_survey_low_score_notice.sql",
      // PRM-03 (1032) א redefines app.custom_role_denied_ok() of _custom_roles.sql and app.campaigns_readable|_writable() of
      // _mass_send_permission.sql last (a custom role may deny mass_send)
      "_custom_role_deny_mass_send.sql",
      // item 12 (CHN-03): public.accountant_file and public.accountant_home of _accountant_access.sql last
      "_accountant_member_rule.sql",
      // item 15 (TRU-05): app.org_health_facts and public.platform_health_watch of _org_health_score.sql last
      "_org_health_sign_in_days.sql",
      // item 17 (AUT-14): public.ai_step_compose and app.automation_template_problem last
      "_ai_step_options_templates.sql",
      // API-04 follow-ups redefine app.api_key_check() of _public_api.sql, app.webhook_fanout() and app.webhook_fanout_event()
      // of _outgoing_webhooks.sql last (the key and destination locks)
      "_api_key_race.sql",
      // HEB-07 wave 4 completion item 16 redefines both composers (the customer's language at send time) and
      // app.pdf_kept_locale_of() of _pdf_locale_stored.sql last
      "_customer_locale_send_time.sql",
      // EML-06 owner (1058) ב redefines app.email_tracking_mint() of _campaign_click_links.sql last (card emails' clicks)
      "_card_email_click_links.sql",
      // Wave 4 completion item 10: app.whatsapp_meeting_fallback_one() / app.run_meeting_customer_upkeep() and the
      // meeting row's fallback columns (validated after), then app.sweep_whatsapp_media() of _whatsapp_media.sql last
      "_whatsapp_meeting_fallback.sql",
      "_whatsapp_meeting_fallback_validate.sql",
      "_whatsapp_media_late_uploads.sql",
      // RPT-04 completion redefines app.report_builder_builtin() / _object() / _compile() of _report_builder.sql and
      // public.custom_report_records() of _report_builder_export_records.sql last (the timeline object)
      "_report_builder_activities.sql",
      // APR-01 credits redefines app.quote_approval_needs() of _approvals.sql, app.approval_rule_steps() / app.approval_subject()
      // / app.approval_request_subject() of _approvals_orders_deals.sql, public.approval_decide() / public.approval_inbox() of
      // _deal_customer_approval.sql, app.approval_requests_erase() of _approvals_orders_deals.sql and the approval_requests_select
      // policy of _approval_customer_pin.sql last, then the validation
      "_credit_approvals.sql",
      "_credit_approvals_validate.sql",
      // weekly review of 29 December 2026: RVW-256/257/260 (the merge and conversion movers), RVW-261 (the two doors),
      // RVW-259 (app.run_old_rows_purge) and RVW-264 (ד) (nps_responses_delete, referral_links_update) last
      "_review_1229_customer_moves.sql",
      "_review_1229_definer_reads.sql",
      "_review_1229_retention.sql",
      "_review_1229_policy_initplan.sql",
      // PRD-01 follow-up: products' custom fields (app.custom_field_uses of _custom_field_delete.sql last), their images
      // (the files policies and app.files_before_insert of _project_files.sql, public.confirm_file_upload and
      // app.reconcile_pending_files of _expenses.sql last), then the validation
      "_product_custom_fields.sql",
      "_product_images.sql",
      "_product_custom_fields_validate.sql",
      // MSG-07 follow-ups: app.conversation_fold_quietly of _conversation_inbox.sql last
      "_merge_followups.sql",
      // AUT-02 (rest): app.run_automation_actions() of _customer_price_stamp_backfill.sql last (the create_project step)
      "_automation_create_project.sql",
      // MNY-01 dormant group: public.report_money_waiting() of _money_waiting_no_sample_leads.sql last
      "_money_waiting_dormant.sql",
      // TKT-02 portal tickets redefine app.tickets_check() of _ticket_auto_open.sql and public.portal_public() of
      // _portal_balance_tickets.sql last, then validate the ticket's opened_via check
      "_portal_ticket_submit.sql",
      "_portal_ticket_submit_validate.sql",
      // LST-05 completion: app.segment_condition of _campaign_segment_judge.sql last (multiple choice, date with time)
      "_segment_filter_multi_datetime.sql",
      // CAP-02 / ADS-01 redefines app.merge_columns() of _merge_gender_pick.sql, app.merge_pick_check() of
      // _merge_branch_pick.sql and public.merge_records() of _merge_keep_old_primary.sql last (the campaign block is one pick)
      "_merge_campaign_pick.sql",
      // owner 1118: api_keys_revoke_shape with mfa_reset after _api_sensitive_mode.sql's, then its validation
      "_mfa_reset_api_keys.sql",
      "_mfa_reset_api_keys_validate.sql",
      // RVW-266: app.approval_requests_erase() of _credit_approvals.sql last (requests a merge moved)
      "_merge_credit_approvals.sql",
      // RVW-268..RVW-271: app.ticket_survey_low_score_notice, app.whatsapp_meeting_fallback_one, app.conversation_fold_repair,
      // app.merge_held_message_notices and app.run_old_rows_purge last
      "_review_1231_fixes.sql",
      // CAP-02 / ADS-01 follow-up: public.merge_records() of _merge_campaign_pick.sql last (ad lead ids before the picks)
      "_merge_ad_ids_before_picks.sql",
      // DEAL-04 / AUT-02 follow-up: app.automation_create_project() of _automation_create_project.sql last (the per-deal lock)
      "_won_deal_project_one_lock.sql",
      // 022040: app.ad_event_refusal() of _ad_platforms.sql last (Google's age from the click id's arrival)
      "_ad_events_merge_gaps.sql",
      // backlog item 9 L1: app.merge_credit_approvals() of _merge_credit_approvals.sql last (the scope locks first)
      "_merge_credit_scope_lock.sql",
      // AIX-05 redefines app.ai_action_credits() of _ai_list_filter.sql last (reply_draft)
      "_ai_reply_draft.sql",
      // AI-08 redefines app.ai_action_credits() of _ai_reply_draft.sql last (report_question, merge_suggest)
      "_ai_merge_report_questions.sql",
      // FLD-13: app.sample_untouched(), app.import_record_worked() of _message_sequences.sql, app.plan_key_defaults() of
      // _shared_inbox.sql and the custom field functions (check, recheck, uses) last; then its validation
      "_custom_objects.sql",
      "_custom_objects_validate.sql",
      // CAL-17: app.plan_key_defaults() of _shared_inbox.sql and public.create_meeting_series() of _class_series_capacity.sql last
      "_calendar_resources.sql",
      // FSM-01: app.plan_key_defaults() of _shared_inbox.sql last, then app.sample_untouched() and app.import_record_worked() of
      // _message_sequences.sql last (an asset is work)
      "_field_service.sql",
      "_assets_work.sql",
      // FSM-02: app.sample_untouched() and app.import_record_worked() of _assets_work.sql last (a service call is work)
      // FSM-02 review L4: _service_calls.sql alters assets_select after _field_service.sql
      "_service_calls.sql",
      "_service_calls_work.sql",
      // USR-15: app.plan_key_defaults(), app.membership_role() and app.completeness_keys() last (the sign-in hours)
      "_sign_in_hours.sql",
      // DEAL-12 redefines app.plan_key_defaults() of _shared_inbox.sql last (deal_currency); then its validation
      "_deal_currency.sql",
      "_deal_currency_validate.sql",
      // CMP-06 redefines app.plan_key_defaults() of _shared_inbox.sql, app.guard_form() of _ad_platform_leads.sql and
      // public.link_preview_public() of _heb_ai_completions.sql last (landing pages), then validates its forms checks
      "_landing_pages.sql",
      "_landing_pages_validate.sql",
    ].map((suffix) => {
      const file = readdirSync(dir).find((f) => f.endsWith(suffix));
      expect(file, suffix).toBeDefined();
      return file as string;
    });
    // every function these files define must end at its latest body, or the teardown sees an old one; a newer
    // migration that redefines one of them is named here (add it to the list, in name order)
    expect(staleRestores(files, dir)).toEqual([]);
    // and every table whose grants a listed file resets (revoke all) gets back the later migrations' grants
    expect(staleGrants(files, dir)).toEqual([]);
    // and every policy a listed file alters (record_files_delete of _payment_files.sql) ends at its latest definition
    expect(stalePolicies(files, dir)).toEqual([]);
    // and every constraint and trigger a listed file adds or creates ends at its latest definition (and validation)
    expect(staleConstraints(files, dir)).toEqual([]);
    expect(staleTriggers(files, dir)).toEqual([]);
    for (const file of files) {
      await asAdmin((q) => q(readFileSync(path.join(dir, file), "utf8")));
    }
    expect(await records(owner.id, org)).toEqual(before);
  });
});
