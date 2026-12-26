import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const grantKeys = (org: string, keys: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [org, JSON.stringify(keys)]),
  );

/**
 * TKT-01 .. TKT-04, TKT-06 (migrations tickets, ticket_targets, ticket_replies_knowledge_base, report_tickets): the plan
 * keys, the server's part of a ticket (number, stamps, owner, category, customer, notices), the due times and the
 * escalation sweep, the merge, the knowledge base's key and the tickets report.
 */
describe("support tickets (TKT-01 .. TKT-06)", () => {
  let owner: U;
  let member: U;
  let manager: U;
  let viewer: U;
  let org: string;
  let team: string;

  beforeAll(async () => {
    owner = await createUser("tk-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "tk-member");
    manager = await addMember(org, owner.id, "manager", "tk-manager");
    viewer = await addMember(org, owner.id, "viewer", "tk-viewer");
    team = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'תמיכה') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, id, manager.id, member.id]);
      return id;
    });
  });

  it("the keys are off in every plan and in the fallback; a ticket, the module switch and an article need them", async () => {
    const plans = await asAdmin((q) => q<{ key: string; t: unknown; k: unknown }>("select key, features -> 'tickets' as t, features -> 'knowledge_base' as k from public.plans"));
    for (const p of plans.rows) {
      expect(p.t, p.key).toBe(false);
      expect(p.k, p.key).toBe(false);
    }
    const fallback = await asAdmin((q) => q<{ d: { features: Record<string, boolean> } }>("select app.plan_key_defaults() as d"));
    expect(fallback.rows[0].d.features.tickets).toBe(false);
    expect(fallback.rows[0].d.features.knowledge_base).toBe(false);
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject) values ($1, 'x')", [org])))).toMatchObject({ hint: "feature:tickets" });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.org_modules (organization_id, tickets_enabled) values ($1, true)", [org])))).toMatchObject({ hint: "feature:tickets" });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.kb_articles (organization_id, title, body) values ($1, 'x', 'y')", [org])))).toMatchObject({ hint: "feature:knowledge_base" });
    // the managed lists and the targets are seeded for every business, with or without the keys
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.ticket_categories where organization_id = $1", [org]))).toBe(4);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.ticket_targets where organization_id = $1", [org]))).toBe(4);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.ticket_canned_replies where organization_id = $1", [org]))).toBe(3);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.kb_categories where organization_id = $1", [org]))).toBe(3);
    await grantKeys(org, { tickets: true, knowledge_base: true });
    await asUser(owner.id, (q) => q("insert into public.org_modules (organization_id, tickets_enabled) values ($1, true) on conflict (organization_id) do update set tickets_enabled = true", [org]));
  });

  it("numbers run per business; the stamps follow the status; the server columns are not the client's", async () => {
    const [a, b] = await asUser(member.id, async (q) => {
      const first = (await q<{ id: string; number: number; owner_id: string; opened_via: string }>("insert into public.tickets (organization_id, subject) values ($1, 'ראשונה') returning id, number, owner_id, opened_via", [org])).rows[0];
      const second = (await q<{ id: string; number: number }>("insert into public.tickets (organization_id, subject) values ($1, 'שנייה') returning id, number", [org])).rows[0];
      expect(first.owner_id).toBe(member.id);
      expect(first.opened_via).toBe("manual");
      expect(Number(second.number)).toBe(Number(first.number) + 1);
      return [first, second];
    });
    expect((await pgError(asUser(member.id, (q) => q("update public.tickets set number = 99 where id = $1", [a.id])))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("update public.tickets set first_response_at = now() where id = $1", [a.id])))).code).toBe("42501");
    const read = (id: string) =>
      asAdmin(async (q) => (await q<{ status: string; first_response_at: string | null; resolved_at: string | null; closed_at: string | null }>("select status, first_response_at, resolved_at, closed_at from public.tickets where id = $1", [id])).rows[0]);
    expect((await read(a.id)).first_response_at).toBeNull();
    await asUser(member.id, (q) => q("update public.tickets set status = 'open' where id = $1", [a.id]));
    const opened = await read(a.id);
    expect(opened.first_response_at).not.toBeNull();
    await asUser(member.id, (q) => q("update public.tickets set status = 'closed' where id = $1", [a.id]));
    const closed = await read(a.id);
    expect(closed.resolved_at).not.toBeNull();
    expect(closed.closed_at).not.toBeNull();
    // reopened: no resolution, no close; the first response stays
    await asUser(member.id, (q) => q("update public.tickets set status = 'open' where id = $1", [a.id]));
    const reopened = await read(a.id);
    expect(reopened.resolved_at).toBeNull();
    expect(reopened.closed_at).toBeNull();
    expect(reopened.first_response_at).toEqual(opened.first_response_at);
    expect(Number(b.number)).toBeGreaterThan(0);
  });

  it("the owner is an active non-viewer; a person picks an active category and a customer they read", async () => {
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject, owner_id) values ($1, 'x', $2)", [org, viewer.id])))).toMatchObject({ hint: "ticket:owner" });
    const category = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("select id from public.ticket_categories where organization_id = $1 order by position limit 1", [org])).rows[0].id;
      await q("update public.ticket_categories set is_active = false where id = $1", [id]);
      return id;
    });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject, category_id) values ($1, 'x', $2)", [org, category])))).toMatchObject({ hint: "ticket:category" });
    await asAdmin((q) => q("update public.ticket_categories set is_active = true where id = $1", [category]));
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוחה') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("update public.contacts set deleted_at = now() where id = $1", [contact]));
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject, contact_id) values ($1, 'x', $2)", [org, contact])))).toMatchObject({ hint: "ticket:customer" });
  });

  it("a ticket given to someone else tells them once (kind 'ticket'); one opened for oneself tells no one", async () => {
    const before = await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'ticket'", [org]));
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, owner_id) values ($1, 'בשבילך', $2) returning id", [org, member.id])).rows[0].id);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'ticket' and user_id = $2 and entity_id = $3", [org, member.id, id]))).toBe(1);
    await asUser(owner.id, (q) => q("insert into public.tickets (organization_id, subject) values ($1, 'שלי')", [org]));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'ticket'", [org]))).toBe(before + 1);
  });

  it("due times come from the priority's targets in working time, and move with the priority", async () => {
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, priority) values ($1, 'דחוף', 'urgent') returning id", [org])).rows[0].id);
    const due = () =>
      asAdmin(async (q) => (await q<{ created_at: string; response_due_at: string | null; resolve_due_at: string | null; ok: boolean }>(
        "select created_at, response_due_at, resolve_due_at, response_due_at = app.response_deadline(organization_id, created_at, 60) as ok from public.tickets where id = $1", [id])).rows[0]);
    const urgent = await due();
    expect(urgent.ok).toBe(true);
    expect(Date.parse(urgent.resolve_due_at as string)).toBeGreaterThan(Date.parse(urgent.response_due_at as string));
    await asUser(owner.id, (q) => q("update public.tickets set priority = 'low' where id = $1", [id]));
    const low = await due();
    expect(Date.parse(low.response_due_at as string)).toBeGreaterThan(Date.parse(urgent.response_due_at as string));
    // no target = no due time
    await asUser(owner.id, (q) => q("update public.ticket_targets set response_minutes = null where organization_id = $1 and priority = 'normal'", [org]));
    await asUser(owner.id, (q) => q("update public.tickets set priority = 'normal' where id = $1", [id]));
    expect((await due()).response_due_at).toBeNull();
    await asUser(owner.id, (q) => q("update public.ticket_targets set response_minutes = 480 where organization_id = $1 and priority = 'normal'", [org]));
  });

  it("a late ticket is escalated once to its team's managers, else to owners and admins", async () => {
    const [teamTicket, loneTicket] = await asUser(member.id, async (q) => [
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, team_id) values ($1, 'צוותית', $2) returning id", [org, team])).rows[0].id,
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject) values ($1, 'בודדת') returning id", [org])).rows[0].id,
    ]);
    // the server moves the due times into the past (no session: tickets_due keeps a server write)
    await asAdmin((q) => q("update public.tickets set response_due_at = now() - interval '1 minute', resolve_due_at = now() + interval '1 day' where id = any($1)", [[teamTicket, loneTicket]]));
    const run = () => asAdmin(async (q) => (await q<{ n: number }>("select app.escalate_tickets() as n")).rows[0].n);
    expect(await run()).toBeGreaterThanOrEqual(2);
    const told = (id: string, user: string) => asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and user_id = $2 and type = 'ticket' and title = 'פנייה לא נענתה בזמן'", [id, user]));
    expect(await told(teamTicket, manager.id)).toBe(1);
    expect(await told(teamTicket, owner.id)).toBe(0);
    expect(await told(loneTicket, owner.id)).toBe(1);
    expect(await told(loneTicket, member.id)).toBe(0);
    // once
    await run();
    expect(await told(teamTicket, manager.id)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and response_escalated_at is not null", [teamTicket]))).toBe(1);
    // an answered ticket is never escalated for its response
    const answered = await asUser(member.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, status) values ($1, 'נענתה', 'open') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.tickets set response_due_at = now() - interval '1 minute', resolve_due_at = now() + interval '1 day' where id = $1", [answered]));
    await run();
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1", [answered]))).toBe(0);
  });

  it("a merge moves the duplicate's tickets to the kept contact", async () => {
    const [keep, dup] = await asUser(owner.id, async (q) => [
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'נשאר') returning id", [org])).rows[0].id,
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'כפול') returning id", [org])).rows[0].id,
    ]);
    const ticket = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id) values ($1, 'של הכפול', $2) returning id", [org, dup])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and contact_id = $2", [ticket, keep]))).toBe(1);
  });

  it("the knowledge base takes an active category only", async () => {
    const category = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("select id from public.kb_categories where organization_id = $1 order by position limit 1", [org])).rows[0].id;
      await q("update public.kb_categories set is_active = false where id = $1", [id]);
      return id;
    });
    expect(await pgError(asUser(manager.id, (q) => q("insert into public.kb_articles (organization_id, title, body, category_id) values ($1, 'x', 'y', $2)", [org, category])))).toMatchObject({ hint: "kb_article:category" });
    await asAdmin((q) => q("update public.kb_categories set is_active = true where id = $1", [category]));
    await asUser(manager.id, (q) => q("insert into public.kb_articles (organization_id, title, body, category_id) values ($1, 'נוהל', 'תוכן', $2)", [org, category]));
  });

  it("the tickets report counts what the caller reads, and its export needs the key", async () => {
    const report = await asUser(owner.id, async (q) =>
      (await q<{ r: { totals: { created: number; responded: number; resolved: number }; open: { total: number }; by_owner: Array<{ owner_id: string | null; created: number }> } }>(
        "select public.report_tickets($1, now() - interval '1 day', now() + interval '1 day') as r", [org])).rows[0].r);
    const all = await asAdmin((q) => count(q, "select 1 from public.tickets where organization_id = $1", [org]));
    expect(report.totals.created).toBe(all);
    expect(report.totals.responded).toBeGreaterThan(0);
    expect(report.open.total).toBeGreaterThan(0);
    // a member with 'org' visibility reads all; with 'own' only theirs
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const mine = await asUser(viewer.id, async (q) => (await q<{ r: { totals: { created: number } } }>("select public.report_tickets($1, now() - interval '1 day', now() + interval '1 day') as r", [org])).rows[0].r);
    expect(mine.totals.created).toBe(0);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    await asUser(owner.id, (q) => q("select public.log_export($1, 'report', 'tickets', 3)", [org]));
    await grantKeys(org, { tickets: false });
    expect(await pgError(asUser(owner.id, (q) => q("select public.log_export($1, 'report', 'tickets', 3)", [org])))).toMatchObject({ hint: "feature:tickets" });
    // a business that lost the key keeps working its tickets
    expect(await asUser(owner.id, async (q) => (await q("update public.tickets set priority = 'high' where organization_id = $1", [org])).rowCount)).toBeGreaterThan(0);
    await grantKeys(org, { tickets: true });
  });
});
