import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

const keys = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [org, JSON.stringify(features)]),
  );

/**
 * Weekly review of 27 December 2026 (migrations _review_1227_*): projects follow a handover and a merge (RVW-240, RVW-245),
 * an erasure reaches NPS scores, referral links and expenses (RVW-241), a project with hours is not deleted (RVW-244), a
 * ticket number is never reused (RVW-246), the referral forms need the key (RVW-248), the NPS helpers answer members only
 * and four tables stamp created_by (RVW-250), tickets and articles have a folded search text (RVW-251), and three
 * schema-app tables are purged after 13 months (RVW-252).
 */
describe("weekly review of 27 December 2026", () => {
  let owner: U, leaving: U, taking: U, stranger: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("r1227-owner");
    org = await createOrg(owner.id, "עסק הסקירה");
    leaving = await addMember(org, owner.id, "member", "r1227-leaving");
    taking = await addMember(org, owner.id, "member", "r1227-taking");
    stranger = await createUser("r1227-stranger");
    await createOrg(stranger.id, "עסק זר");
    await keys(org, { projects: true, time_tracking: true, tickets: true, nps_surveys: true, referral_links: true, expenses: true });
  });

  const contact = (name: string) =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).id);

  it("RVW-240: a handover moves the person's projects, also once the plan lost the key", async () => {
    const project = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, owner_id) values ($1, 'פרויקט עוזב', $2) returning id", [org, leaving.id])).id,
    );
    await keys(org, { projects: false });
    const moved = await asUser(owner.id, async (q) => (await one<{ r: Record<string, number> }>(q, "select public.transfer_records($1, $2, $3) as r", [org, leaving.id, taking.id])).r);
    expect(moved.projects).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ o: string }>(q, "select owner_id as o from public.projects where id = $1", [project])).o)).toBe(taking.id);
    const body = await asAdmin(async (q) => (await one<{ b: string }>(q, "select body as b from public.notifications where organization_id = $1 and user_id = $2 and type = 'assigned' order by created_at desc limit 1", [org, taking.id])).b);
    expect(body).toMatch(/ פרויקטים: 1\.$/);
    // a person's own write still needs the key
    expect((await pgError(asUser(owner.id, (q) => q("update public.projects set name = 'שינוי' where id = $1", [project])))).hint).toBe("feature:projects");
    await keys(org, { projects: true });
  });

  it("RVW-245: a contact merge moves the duplicate's projects; a project on an imported record is work", async () => {
    const keep = await contact("נשאר");
    const dup = await contact("כפול");
    const project = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id) values ($1, 'על הכפול', $2) returning id", [org, dup])).id,
    );
    await keys(org, { projects: false });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select contact_id as c from public.projects where id = $1", [project])).c)).toBe(keep);
    await keys(org, { projects: true });
    const worked = (kind: string, id: string) =>
      asAdmin(async (q) => (await one<{ w: boolean }>(q, "select app.import_record_worked($1, $2, $3, now() - interval '1 hour', null) as w", [org, kind, id])).w);
    const fresh = await contact("מיובא");
    expect(await worked("contact", fresh)).toBe(false);
    await asUser(owner.id, (q) => q("insert into public.projects (organization_id, name, contact_id) values ($1, 'עבודה', $2)", [org, fresh]));
    expect(await worked("contact", fresh)).toBe(true);
  });

  it("RVW-241: an erasure erases the entries of the person's NPS scores, referral links and expenses as supplier", async () => {
    const person = await contact("יימחק");
    const form = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.forms (organization_id, name) values ($1, 'טופס') returning id", [org])).id);
    const nps = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.nps_responses (organization_id, contact_id, score) values ($1, $2, 9) returning id", [org, person])).id);
    const link = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.referral_links (organization_id, contact_id, form_id) values ($1, $2, $3) returning id", [org, person, form])).id);
    const expense = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_contact_id, supplier_name) values ($1, '2026-12-01', 1000, 0, $2, 'יימחק') returning id", [org, person])).id,
    );
    const other = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name) values ($1, '2026-12-01', 500, 0, 'ספק אחר') returning id", [org])).id,
    );
    // a later change of the expense that does not name the supplier
    await asUser(owner.id, (q) => q("update public.expenses set amount_agorot = 1200 where id = $1", [expense]));
    await asUser(owner.id, (q) => q("update public.contacts set deleted_at = now() where id = $1", [person]));
    await asUser(owner.id, (q) => q("delete from public.contacts where id = $1", [person]));
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, person]));
    for (const [type, id] of [["nps_responses", nps], ["referral_links", link]] as const) {
      expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = $1 and entity_id = $2", [type, id])), type).toBeGreaterThan(0);
      expect(
        await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = $1 and entity_id = $2 and changes <> '{\"erased\": true}'::jsonb", [type, id])),
        type,
      ).toBe(0);
    }
    // the expense: only the entries that name the supplier (its insert) are erased; the change
    // of the amount stays, and the row keeps its supplier name (bookkeeping, owner (968) א)
    const entries = await asAdmin(async (q) =>
      (await q<{ erased: boolean; supplier: boolean }>(
        "select changes = '{\"erased\": true}'::jsonb as erased, changes::text like '%' || $2 || '%' as supplier from public.audit_log where entity_type = 'expenses' and entity_id = $1",
        [expense, person],
      )).rows,
    );
    expect(entries.filter((e) => e.erased).length).toBeGreaterThanOrEqual(1);
    expect(entries.filter((e) => !e.erased).length).toBeGreaterThan(0);
    expect(entries.filter((e) => !e.erased && e.supplier)).toHaveLength(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.expenses where id = $1 and supplier_name = 'יימחק'", [expense]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'expenses' and entity_id = $1 and changes <> '{\"erased\": true}'::jsonb", [other]))).toBeGreaterThan(0);
  });

  it("RVW-244: a project with hours logged on it is not deleted; hours on its tasks still are kept when it is", async () => {
    const withHours = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'עם שעות') returning id", [org])).id);
    await asUser(owner.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 30)", [org, owner.id, withHours]));
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.projects where id = $1", [withHours])))).hint).toBe("project:has_hours");
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where project_id = $1", [withHours]))).toBe(1);

    const onTask = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'שעות על משימה') returning id", [org])).id);
    const task = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'משימה', $2) returning id", [org, onTask])).id);
    await asUser(owner.id, (q) => q("insert into public.time_entries (organization_id, user_id, task_id, minutes) values ($1, $2, $3, 15)", [org, owner.id, task]));
    expect(await asUser(owner.id, async (q) => (await q("delete from public.projects where id = $1", [onTask])).rowCount)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where task_id = $1", [task]))).toBe(1);
  });

  it("RVW-246: a deleted ticket's number is never given again", async () => {
    const add = (subject: string) =>
      asUser(owner.id, async (q) => one<{ id: string; number: number }>(q, "insert into public.tickets (organization_id, subject) values ($1, $2) returning id, number::int as number", [org, subject]));
    const first = await add("ראשונה");
    const second = await add("שנייה");
    expect(second.number).toBe(first.number + 1);
    // owner (942) ב: a ticket is removed for good only from the recycle bin
    expect(
      await asUser(owner.id, async (q) => {
        await q("update public.tickets set deleted_at = now() where id = $1", [second.id]);
        return (await q("delete from public.tickets where id = $1", [second.id])).rowCount;
      }),
    ).toBe(1);
    expect((await add("שלישית")).number).toBe(second.number + 1);
  });

  it("RVW-248: the referral forms answer only a writer, while the business holds the key", async () => {
    const forms = () => asUser(owner.id, async (q) => count(q, "select 1 from public.referral_forms($1)", [org]));
    expect(await forms()).toBeGreaterThan(0);
    // never a viewer
    const viewer = await addMember(org, owner.id, "viewer", "r1227-viewer");
    expect(await asUser(viewer.id, async (q) => count(q, "select 1 from public.referral_forms($1)", [org]))).toBe(0);
    await keys(org, { referral_links: false });
    expect(await forms()).toBe(0);
    await keys(org, { referral_links: true });
  });

  it("RVW-250: the NPS helpers answer members and the server only; four tables stamp created_by on insert", async () => {
    const ask = (who: string) =>
      asUser(who, async (q) => one<{ m: number | null; t: string | null }>(q, "select app.nps_interval_months($1) as m, app.nps_today($1)::text as t", [org]));
    expect(await ask(owner.id)).toMatchObject({ m: 6 });
    expect((await ask(owner.id)).t).not.toBeNull();
    expect(await ask(stranger.id)).toEqual({ m: null, t: null });
    expect((await asAdmin(async (q) => one<{ m: number }>(q, "select app.nps_interval_months($1) as m", [org]))).m).toBe(6);
    const project = await asUser(owner.id, async (q) => one<{ c: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'חתום') returning created_by as c", [org]));
    expect(project.c).toBe(owner.id);
    const triggers = await asAdmin(async (q) =>
      (
        await q<{ t: string }>(
          `select c.relname || ':' || (t.tgtype & 4 <> 0)::text as t from pg_trigger t join pg_class c on c.oid = t.tgrelid
            where t.tgname = c.relname || '_touch' and c.relname in ('projects', 'commission_plans', 'commission_splits', 'time_entries') order by 1`,
        )
      ).rows.map((r) => r.t),
    );
    expect(triggers).toEqual(["commission_plans:true", "commission_splits:true", "projects:true", "time_entries:true"]);
  });

  it("RVW-251: tickets and articles carry a folded search text", async () => {
    await asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject) values ($1, 'בְּעָיָה בַּמַּדְפֶּסֶת')", [org]));
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.tickets t where t.organization_id = $1 and public.search_text(t) like '%' || app.search_norm('מדפסת') || '%'", [org]))).toBe(1);
  });

  it("RVW-252: the three schema-app tables lose rows older than 13 months; a live hold stays", async () => {
    await asAdmin(async (q) => {
      await q("insert into app.nps_reminder_months (organization_id, month) values ($1, (now() - interval '14 months')::date), ($1, date_trunc('month', now())::date) on conflict do nothing", [org]);
      await q("insert into app.platform_sending_holds (organization_id, held, reason, changed_at, released_at) values ($1, false, 'ישן', now() - interval '14 months', now() - interval '14 months') on conflict (organization_id) do update set held = false, released_at = excluded.released_at, changed_at = excluded.changed_at", [org]);
    });
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.nps_reminder_months where organization_id = $1", [org]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_sending_holds where organization_id = $1", [org]))).toBe(0);
    await asAdmin((q) => q("insert into app.platform_sending_holds (organization_id, held, reason, held_at, changed_at) values ($1, true, 'פעיל', now() - interval '14 months', now() - interval '14 months')", [org]));
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_sending_holds where organization_id = $1", [org]))).toBe(1);
    await asAdmin((q) => q("update app.platform_sending_holds set held = false, released_at = now() where organization_id = $1", [org]));
  });
});
