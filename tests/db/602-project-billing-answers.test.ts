import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * Owner's answers of 28 December 2026 on PRJ-05..PRJ-07 (migrations project_billing_answers, portal_project_status):
 * (1009) ב hours billed into an order are released when the order is cancelled; (1010) ב one billing line per employee;
 * (1012) ב the project's status also appears in the customer portal, only for a project with a live status link, with only
 * the status page's public fields.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("project billing and portal answers (1009, 1010, 1012)", () => {
  let owner: U;
  let member: U;
  let second: U;
  let org: string;
  let stranger: U;
  let otherOrg: string;
  let contact: string;
  let deal: string;
  let project: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true, orders: true, customer_portal: true });

  async function entry(userId: string, minutes: number, day: string | null = null): Promise<string> {
    return asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes, billable, entry_date) values ($1, $2, $3, $4, true, coalesce($5::date, current_date)) returning id", [org, userId, project, minutes, day])).id,
    );
  }
  const bill = (entries: string[], order: string | null = null, price: number | null = 25000, by: U = owner) =>
    asUser(by.id, async (q) =>
      (await one<{ r: { order_id: string; line_id: string; line_ids: string[]; lines: number; entries: number; minutes: number } }>(
        q, "select public.project_bill_hours($1, $2, $3, $5, $4) as r", [org, project, entries, order, price])).r,
    );

  beforeAll(async () => {
    owner = await createUser("prjans-owner");
    org = await createOrg(owner.id, "סוכנות שעות");
    member = await addMember(org, owner.id, "member", "prjans-a");
    second = await addMember(org, owner.id, "member", "prjans-b");
    stranger = await createUser("prjans-stranger");
    otherOrg = await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], FEATURES]);
      await q("insert into public.org_document_settings (organization_id, vat_status, prices_include_vat) values ($1, 'licensed', false) on conflict (organization_id) do update set vat_status = 'licensed', prices_include_vat = false", [org]);
      await q("update public.profiles set full_name = 'אבי כהן' where id = $1", [member.id]);
      await q("update public.profiles set full_name = 'בתיה לוי' where id = $1", [second.id]);
    });
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    ({ contact, deal } = await asUser(owner.id, async (q) => {
      const c = await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'רונית לקוחה') returning id", [org]);
      const d = await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'מיתוג', $2, $3, $4) returning id", [org, pipe.pipelineId, won, c.id]);
      return { contact: c.id, deal: d.id };
    }));
    project = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, null) as id", [org, deal])).id);
  });

  it("(1010) ב / (1020) ב makes one line per employee, named by the first name, each with its own hours at the price given", async () => {
    const a1 = await entry(member.id, 90);
    const a2 = await entry(member.id, 10);
    const b1 = await entry(second.id, 50);
    const r = await bill([a1, a2, b1]);
    expect(r.lines).toBe(2);
    expect(r.entries).toBe(3);
    expect(r.minutes).toBe(150);
    expect(r.line_id).toBe(r.line_ids[0]);
    await asAdmin(async (q) => {
      const lines = (await q<{ id: string; name: string; quantity: string; unit_price_agorot: string; position: number }>(
        "select id, name, quantity::text, unit_price_agorot::text, position from public.order_lines where order_id = $1 order by position", [r.order_id])).rows;
      expect(lines.map((l) => [l.name, l.quantity, l.unit_price_agorot])).toEqual([
        ["שעות עבודה: מיתוג · אבי", "1.667", "25000"],
        ["שעות עבודה: מיתוג · בתיה", "0.833", "25000"],
      ]);
      expect(lines.map((l) => l.id)).toEqual(r.line_ids);
      // each person's entries are marked on that person's line
      expect(await count(q, "select 1 from public.time_entries where id = any($1) and billed_order_line_id = $2", [[a1, a2], lines[0].id])).toBe(2);
      expect(await count(q, "select 1 from public.time_entries where id = $1 and billed_order_line_id = $2", [b1, lines[1].id])).toBe(1);
    });
    // clean up: deleting the draft releases them
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [r.order_id]));
  });

  it("(1019) ב rates per employee: owners and admins only; a line per employee and rate of the day", async () => {
    // only owners and admins read or write rates
    const admin = await addMember(org, owner.id, "admin", "prjans-admin");
    const manager = await addMember(org, owner.id, "manager", "prjans-mgr");
    await asUser(admin.id, (q) =>
      q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 30000, '2026-01-01'), ($1, $2, 35000, '2026-06-01')", [org, member.id]),
    );
    for (const u of [member, manager, second]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.member_hourly_rates where organization_id = $1", [org]))).toBe(0);
      expect((await pgError(asUser(u.id, (q) => q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 1, '2026-01-01')", [org, u.id])))).code).toBe("42501");
    }
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.member_hourly_rates where organization_id = $1", [org]))).toBe(2);
    expect(await asUser(stranger.id, (q) => count(q, "select 1 from public.member_hourly_rates where organization_id = $1", [org]))).toBe(0);
    // a day more than a year ahead is refused
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 1, current_date + 400)", [org, second.id])))).hint).toBe("hourly_rate:day");
    // the key gates adding a rate, never removing one
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ time_tracking: true, orders: true, projects: false })]));
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 1, '2026-01-01')", [org, second.id])))).hint).toBe("feature:projects");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    // audited
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'member_hourly_rates'", [org]))).toBeGreaterThanOrEqual(2);

    // hours on three days: two before June (30000), one after (35000); the second employee has no rate (the typed price)
    const a1 = await entry(member.id, 60, "2026-03-01");
    const a2 = await entry(member.id, 30, "2026-07-01");
    const b1 = await entry(second.id, 60, "2026-07-01");
    const r = await bill([a1, a2, b1], null, 12000);
    expect(r.lines).toBe(3);
    const lines = await asAdmin(async (q) =>
      (await q<{ name: string; quantity: string; unit_price_agorot: string }>("select name, quantity::text, unit_price_agorot::text from public.order_lines where order_id = $1 order by position", [r.order_id])).rows,
    );
    expect(lines.map((l) => [l.name, l.quantity, l.unit_price_agorot])).toEqual([
      ["שעות עבודה: מיתוג · אבי", "1.000", "30000"],
      ["שעות עבודה: מיתוג · אבי", "0.500", "35000"],
      ["שעות עבודה: מיתוג · בתיה", "1.000", "12000"],
    ]);
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [r.order_id]));

    // no typed price and no project rate: the hours without an employee rate are refused, nothing is written
    expect((await pgError(bill([b1], null, null))).hint).toBe("project_bill:no_rate");
    // the project's hourly rate fills when nothing is typed
    await asUser(owner.id, (q) => q("update public.projects set hourly_rate_agorot = 18000 where id = $1", [project]));
    const filled = await bill([b1], null, null);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select unit_price_agorot::text as p from public.order_lines where id = $1", [filled.line_id])).p)).toBe("18000");
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [filled.order_id]));
    await asUser(owner.id, (q) => q("update public.projects set hourly_rate_agorot = null where id = $1", [project]));

    // an admin who bills gets the employee's rate on the line (the line's price is what readers of the order see)
    const m = await bill([a1], null, null, admin);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select unit_price_agorot::text as p from public.order_lines where id = $1", [m.line_id])).p)).toBe("30000");
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [m.order_id]));
    // a member never learns another employee's rate: the helper refuses hours beyond the caller's reach
    expect((await pgError(asUser(second.id, (q) => q("select * from app.project_bill_groups($1, $2, $3)", [org, project, [a1]])))).hint).toBe("project_bill:entries");
    // the rate helper answers nothing to someone who cannot bill those hours
    expect((await pgError(asUser(stranger.id, (q) => q("select * from app.project_bill_groups($1, $2, $3)", [org, project, [a1]])))).code).toBe("42501");
  });

  it("(1020) ב a name that is not a safe first name reads עובד/ת", async () => {
    const odd = await addMember(org, owner.id, "member", "prjans-odd");
    await asAdmin((q) => q("update public.profiles set full_name = 'www.example.com כהן' where id = $1", [odd.id]));
    const e = await entry(odd.id, 30);
    const r = await bill([e]);
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select name as n from public.order_lines where id = $1", [r.line_id])).n)).toBe("שעות עבודה: מיתוג · עובד/ת");
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [r.order_id]));
  });

  it("(1009) ב cancelling an order releases its billed hours, and they bill again", async () => {
    const e1 = await entry(member.id, 60);
    const e2 = await entry(second.id, 30);
    const r = await bill([e1, e2]);
    // numbered, then cancelled
    await asUser(owner.id, (q) => q("select public.order_confirm($1, $2)", [org, r.order_id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where id = any($1) and billed_order_line_id is not null", [[e1, e2]]))).toBe(2);
    // a numbered order's billed entry stays frozen
    expect((await pgError(asUser(owner.id, (q) => q("update public.time_entries set minutes = 5 where id = $1", [e1])))).hint).toBe("time_entry:billed");
    await asUser(owner.id, (q) => q("update public.orders set status = 'cancelled' where id = $1", [r.order_id]));
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.time_entries where id = any($1) and billed_order_line_id is null", [[e1, e2]])).toBe(2);
      // the cancelled order's lines are untouched
      expect(await count(q, "select 1 from public.order_lines where order_id = $1", [r.order_id])).toBe(2);
      // the release is audited on the entries
      expect(await count(q, "select 1 from public.audit_log where entity_type = 'time_entries' and entity_id = any($1) and action = 'update'", [[e1, e2]])).toBeGreaterThanOrEqual(2);
    });
    const again = await bill([e1, e2]);
    expect(again.order_id).not.toBe(r.order_id);
    expect(again.lines).toBe(2);
    await asUser(owner.id, (q) => q("delete from public.orders where id = $1", [again.order_id]));
  });

  it("(1012) ב the portal lists the customer's projects with a live status link, public fields only", async () => {
    const portal = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.portal_link_create($1, $2, null) as t", [org, contact])).t);
    const page = () => asService(async (q) => (await one<{ p: Record<string, { items: Record<string, unknown>[]; more: number } | null> }>(q, "select public.portal_public($1, null) as p", [portal])).p);
    // no live status link: not listed
    expect((await page()).projects).toEqual({ items: [], more: 0 });
    await asUser(owner.id, (q) => q("update public.projects set customer_status_note = 'מתחילים עיצוב לוגו', description = 'פנימי בלבד' where id = $1", [project]));
    await asUser(owner.id, (q) => q("select public.project_status_link_create($1, $2)", [org, project]));
    // a project of another customer with a live link is not in this portal
    const foreign = await asUser(owner.id, async (q) => {
      const c = await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח אחר') returning id", [org]);
      return (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id) values ($1, 'פרויקט אחר', $2) returning id", [org, c.id])).id;
    });
    await asUser(owner.id, (q) => q("select public.project_status_link_create($1, $2)", [org, foreign]));
    const p = await page();
    expect(p.projects?.items).toHaveLength(1);
    const item = p.projects!.items[0];
    expect(Object.keys(item).sort()).toEqual(["completed_on", "due_date", "name", "note", "note_on", "stage", "stage_done", "start_date", "tasks_done", "tasks_total"]);
    expect(item.name).toBe("מיתוג");
    expect(item.note).toBe("מתחילים עיצוב לוגו");
    expect(JSON.stringify(p)).not.toContain("פנימי בלבד");
    expect(JSON.stringify(p)).not.toContain(project);
    // the other sections are unchanged in shape (TKT-02 portal tickets adds ticket_form, a boolean)
    expect(Object.keys(p).sort()).toEqual(["accepted_quotes", "balance", "brand", "built_with", "business", "currency", "customer", "documents", "orders", "payment_links", "projects", "quotes", "ticket_form", "tickets"]);
    // turning the link off takes it out
    await asUser(owner.id, (q) => q("select public.project_status_link_revoke($1, $2)", [org, project]));
    expect((await page()).projects).toEqual({ items: [], more: 0 });
    // without the projects key the section is null
    await asUser(owner.id, (q) => q("select public.project_status_link_create($1, $2)", [org, project]));
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ customer_portal: true, orders: true, projects: false })]));
    expect((await page()).projects).toBeNull();
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    expect((await page()).projects?.items).toHaveLength(1);
  });
});
