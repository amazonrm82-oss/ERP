import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * PRJ-05 (owner (906) ב; migration project_billing): billable hours of a project become one line in a DRAFT order of the
 * project's customer, with the person's own session; billed hours are marked on the entry (server only) and never billed
 * twice; deleting the draft line or order releases them.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("billing a project's hours into a draft order (PRJ-05)", () => {
  let owner: U;
  let member: U;
  let other: U;
  let org: string;
  let stranger: U;
  let otherOrg: string;
  let deal: string;
  let project: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true, orders: true });

  async function entry(userId: string, minutes: number, billable = true, proj = project, writer = userId): Promise<string> {
    return asUser(writer, async (q) =>
      (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes, billable) values ($1, $2, $3, $4, $5) returning id", [org, userId, proj, minutes, billable])).id,
    );
  }

  beforeAll(async () => {
    owner = await createUser("prjbill-owner");
    org = await createOrg(owner.id, "עסק חיוב שעות");
    member = await addMember(org, owner.id, "member", "prjbill-member");
    other = await addMember(org, owner.id, "member", "prjbill-other");
    stranger = await createUser("prjbill-stranger");
    otherOrg = await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], FEATURES]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
    });
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    deal = await asUser(member.id, async (q) => {
      const contact = await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'דנה לקוחה') returning id", [org]);
      return (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'אתר חדש', $2, $3, $4) returning id", [org, pipe.pipelineId, won, contact.id])).id;
    });
    project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, null) as id", [org, deal])).id);
  });

  it("makes a draft order on the project's deal with one line of the hours, and marks them", async () => {
    const a = await entry(member.id, 90);
    const b = await entry(member.id, 40);
    const result = await asUser(member.id, async (q) =>
      (await one<{ r: { order_id: string; line_id: string; entries: number; minutes: number } }>(q, "select public.project_bill_hours($1, $2, $3, 20000) as r", [org, project, [a, b]])).r,
    );
    expect(result.entries).toBe(2);
    expect(result.minutes).toBe(130);
    await asAdmin(async (q) => {
      const order = await one<{ status: string; deal_id: string; created_by: string }>(q, "select status, deal_id, created_by from public.orders where id = $1", [result.order_id]);
      expect(order).toEqual({ status: "draft", deal_id: deal, created_by: member.id });
      const line = await one<{ quantity: string; unit_price_agorot: string; name: string; price_source: string }>(q,
        "select quantity::text, unit_price_agorot::text, name, price_source from public.order_lines where id = $1", [result.line_id]);
      // owner (1010) ב: one line per employee, named after the person (the member has no profile name in this test)
      expect(line).toEqual({ quantity: "2.167", unit_price_agorot: "20000", name: expect.stringMatching(/^שעות עבודה: אתר חדש · /), price_source: "manual" });
      expect(await count(q, "select 1 from public.time_entries where billed_order_line_id = $1", [result.line_id])).toBe(2);
    });
    // the line keeps the quantity it billed (its price may still change)
    expect((await pgError(asUser(member.id, (q) => q("update public.order_lines set quantity = 5 where id = $1", [result.line_id])))).hint).toBe("order_line:billed_hours");
    expect(await asUser(member.id, async (q) => (await q("update public.order_lines set unit_price_agorot = 21000 where id = $1", [result.line_id])).rowCount)).toBe(1);
    // never billed twice
    expect((await pgError(asUser(member.id, (q) => q("select public.project_bill_hours($1, $2, $3, 20000)", [org, project, [a]])))).hint).toBe("project_bill:entries");
    // a billed entry is frozen: no change of minutes, no delete
    expect((await pgError(asUser(member.id, (q) => q("update public.time_entries set minutes = 10 where id = $1", [a])))).hint).toBe("time_entry:billed");
    expect((await pgError(asUser(member.id, (q) => q("delete from public.time_entries where id = $1", [a])))).hint).toBe("time_entry:billed");
    // its description may still change
    expect(await asUser(member.id, async (q) => (await q("update public.time_entries set description = 'תיקון' where id = $1", [a])).rowCount)).toBe(1);
    // deleting the draft line releases the hours; then they bill into the same draft order
    expect(await asUser(member.id, async (q) => (await q("delete from public.order_lines where id = $1", [result.line_id])).rowCount)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where id = any($1) and billed_order_line_id is null", [[a, b]]))).toBe(2);
    const again = await asUser(member.id, async (q) =>
      (await one<{ r: { order_id: string; line_id: string } }>(q, "select public.project_bill_hours($1, $2, $3, 15000, $4) as r", [org, project, [a, b], result.order_id])).r,
    );
    expect(again.order_id).toBe(result.order_id);
    // deleting the draft order releases them too, even without the hours' plan key
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: true, orders: true })]));
    expect(await asUser(member.id, async (q) => (await q("delete from public.orders where id = $1", [result.order_id])).rowCount)).toBe(1);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where id = any($1) and billed_order_line_id is null", [[a, b]]))).toBe(2);
  });

  it("refuses hours that are not billable, of another project, running or unread, and a foreign order", async () => {
    const free = await entry(member.id, 30, false);
    expect((await pgError(asUser(member.id, (q) => q("select public.project_bill_hours($1, $2, $3, 100)", [org, project, [free]])))).hint).toBe("project_bill:entries");
    // another person's hours the member does not read
    const theirs = await entry(other.id, 30, true, project, owner.id);
    expect((await pgError(asUser(member.id, (q) => q("select public.project_bill_hours($1, $2, $3, 100)", [org, project, [theirs]])))).hint).toBe("project_bill:entries");
    // the other member does not read the project (own visibility): refused before anything
    expect((await pgError(asUser(other.id, (q) => q("select public.project_bill_hours($1, $2, $3, 100)", [org, project, [theirs]])))).code).toBe("42501");
    // the owner reads both and bills them
    const mine = await entry(member.id, 60);
    const r = await asUser(owner.id, async (q) => (await one<{ r: { entries: number } }>(q, "select public.project_bill_hours($1, $2, $3, 100) as r", [org, project, [mine, theirs]])).r);
    expect(r.entries).toBe(2);
    // a price out of range
    const more = await entry(member.id, 60);
    expect((await pgError(asUser(member.id, (q) => q("select public.project_bill_hours($1, $2, $3, -1)", [org, project, [more]])))).hint).toBe("project_bill:price");
    // an order that is not a draft of the project's customer
    const strangerOrder = await asUser(stranger.id, async (q) => {
      const c = await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg]);
      return (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [otherOrg, c.id])).id;
    });
    expect((await pgError(asUser(member.id, (q) => q("select public.project_bill_hours($1, $2, $3, 100, $4)", [org, project, [more], strangerOrder])))).hint).toBe("project_bill:order");
    // an outsider learns nothing
    expect((await pgError(asUser(stranger.id, (q) => q("select public.project_bill_hours($1, $2, $3, 100)", [org, project, [more]])))).code).toBe("42501");
  });

  it("ten minutes bill as 0.167 hours (the line's three decimals)", async () => {
    const e = await entry(member.id, 10);
    const r = await asUser(member.id, async (q) => (await one<{ r: { line_id: string } }>(q, "select public.project_bill_hours($1, $2, $3, 6000) as r", [org, project, [e]])).r);
    expect(await asAdmin(async (q) => (await one<{ q: string }>(q, "select quantity::text as q from public.order_lines where id = $1", [r.line_id])).q)).toBe("0.167");
  });

  it("the marking helper refuses a line not made in this transaction", async () => {
    const e = await entry(member.id, 60);
    const order = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.orders (organization_id, deal_id) values ($1, $2) returning id", [org, deal])).id);
    const line = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.order_lines (organization_id, order_id, name, quantity, unit_price_agorot) values ($1, $2, 'ידני', 1, 100) returning id", [org, order])).id,
    );
    expect((await pgError(asUser(member.id, (q) => q("select app.project_hours_mark($1, $2, $3)", [org, line, [e]])))).code).toBe("42501");
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where id = $1 and billed_order_line_id is null", [e]))).toBe(1);
  });
});
