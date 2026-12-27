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

  it("tickets pro and up, the knowledge base basic and up (owner (967)), off in the fallback; a ticket, the module switch and an article need them", async () => {
    const plans = await asAdmin((q) => q<{ key: string; t: unknown; k: unknown }>("select key, features -> 'tickets' as t, features -> 'knowledge_base' as k from public.plans"));
    const pro: Record<string, boolean> = { free: false, personal: false, basic: false, pro: true, business: true };
    const basic: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const p of plans.rows) {
      expect(p.t, p.key).toBe(pro[p.key]);
      expect(p.k, p.key).toBe(basic[p.key]);
    }
    const fallback = await asAdmin((q) => q<{ d: { features: Record<string, boolean> } }>("select app.plan_key_defaults() as d"));
    expect(fallback.rows[0].d.features.tickets).toBe(false);
    expect(fallback.rows[0].d.features.knowledge_base).toBe(false);
    await grantKeys(org, { tickets: false, knowledge_base: false });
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
    // TKT review 2: a business that lost the key reads its tickets and changes or deletes none of them
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.tickets where organization_id = $1", [org]))).toBeGreaterThan(0);
    expect(await pgError(asUser(owner.id, (q) => q("update public.tickets set priority = 'high' where organization_id = $1", [org])))).toMatchObject({ hint: "feature:tickets" });
    expect(await pgError(asUser(owner.id, (q) => q("delete from public.tickets where organization_id = $1", [org])))).toMatchObject({ hint: "feature:tickets" });
    // an outsider gets the plain refusal (nothing seen, nothing about the plan)
    const outsider = await createUser("tk-outsider");
    expect(await asUser(outsider.id, async (q) => (await q("update public.tickets set priority = 'high' where organization_id = $1", [org])).rowCount)).toBe(0);
    await grantKeys(org, { tickets: true });
  });
});

// Review of lane/w5-g (migration tickets_review): the erasure reaches ticket text; a ticket with a customer is seen only by
// someone who reads that customer; tickets move with a handover; a reopened ticket gets a new resolution time; repeated
// escalation failures wait a day; the scheduled tickets report follows the module switch.
describe("support tickets: review fixes", () => {
  let owner: U;
  let member: U;
  let other: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("tkr-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "tkr-member");
    other = await addMember(org, owner.id, "member", "tkr-other");
    await grantKeys(org, { tickets: true, custom_roles: true });
  });

  const contactOf = (userId: string, name: string) =>
    asUser(userId, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, name, userId])).rows[0].id);

  it("purging a contact keeps the ticket's link to it; erasing it empties the ticket's text, entries and notices", async () => {
    const contact = await contactOf(owner.id, "דנה מחיקה");
    const ticket = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, description, contact_id, owner_id) values ($1, 'דנה מחיקה לא מצליחה', 'הטלפון של דנה 0501234567', $2, $3) returning id", [org, contact, member.id])).rows[0].id);
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [contact]);
      await q("delete from public.contacts where id = $1", [contact]);
    });
    const after = await asAdmin(async (q) => (await q<{ contact_id: string | null; former_contact_id: string; customer_deleted_at: string | null }>(
      "select contact_id, former_contact_id, customer_deleted_at from public.tickets where id = $1", [ticket])).rows[0]);
    expect(after.contact_id).toBeNull();
    expect(after.former_contact_id).toBe(contact);
    expect(after.customer_deleted_at).not.toBeNull();
    // a person cannot write the server's columns
    expect((await pgError(asUser(owner.id, (q) => q("update public.tickets set former_contact_id = null where id = $1", [ticket])))).code).toBe("42501");

    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, contact]));
    const row = await asAdmin(async (q) => (await q<{ subject: string; description: string | null }>("select subject, description from public.tickets where id = $1", [ticket])).rows[0]);
    expect(row).toEqual({ subject: "פנייה (פרטי הלקוח נמחקו)", description: null });
    const entries = await asAdmin(async (q) => (await q<{ t: string }>("select coalesce(string_agg(changes::text, ' '), '') as t from public.audit_log where entity_type = 'tickets' and entity_id = $1", [ticket])).rows[0].t);
    expect(entries).not.toContain("דנה");
    expect(entries).not.toContain("0501234567");
    const notices = await asAdmin(async (q) => (await q<{ title: string; body: string | null }>("select title, body from public.notifications where entity_type = 'ticket' and entity_id = $1", [ticket])).rows);
    expect(notices.length).toBeGreaterThan(0);
    for (const n of notices) {
      expect(n.body).toBeNull();
      expect(n.title).not.toContain("דנה");
    }
  });

  it("a ticket with a contact the member cannot read is hidden from them, unless they own it; owners and admins see it", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const hidden = await contactOf(owner.id, "לקוח של הבעלים");
    // the member's own team-less ticket (they created it) names a contact they do not read
    const ticket = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, owner_id) values ($1, 'פנייה', $2, $3) returning id", [org, hidden, owner.id])).rows[0].id);
    // a ticket the member created, owned by someone else: the creator rule lets them read it, the customer rule does not
    const created = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, owner_id, created_by) values ($1, 'פנייה 2', $2, $3, $4) returning id", [org, hidden, other.id, member.id])).rows[0].id;
      return id;
    });
    const sees = (u: U, id: string) => asUser(u.id, (q) => count(q, "select 1 from public.tickets where id = $1", [id]));
    expect(await sees(member, ticket)).toBe(0);
    expect(await sees(member, created)).toBe(0);
    expect(await asUser(member.id, async (q) => (await q("update public.tickets set priority = 'high' where id = $1", [created])).rowCount)).toBe(0);
    expect(await sees(owner, created)).toBe(1);
    // the owner of the ticket sees it even without reading its contact
    expect(await sees(other, created)).toBe(1);
    // the member reads it once the contact is theirs
    await asUser(owner.id, (q) => q("update public.contacts set owner_id = $2 where id = $1", [hidden, member.id]));
    expect(await sees(member, created)).toBe(1);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("a custom role without contacts does not see a ticket's contact, nor the ticket", async () => {
    const contact = await contactOf(owner.id, "לקוחה בתפקיד");
    const role = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'בלי אנשי קשר', 'member', '{\"contact\": {\"view\": \"none\"}}') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, member.id, role]));
    const ticket = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, owner_id) values ($1, 'פנייה', $2, $3) returning id", [org, contact, other.id])).rows[0].id);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.tickets where id = $1", [ticket]))).toBe(0);
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.tickets where id = $1", [ticket]))).toBe(1);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, member.id]));
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.tickets where id = $1", [ticket]))).toBe(1);
  });

  it("a handover moves the person's tickets, counts them and sends no per-ticket notice", async () => {
    const t1 = await asUser(other.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject) values ($1, 'להעברה') returning id", [org])).rows[0].id);
    const before = await asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'ticket'", [member.id]));
    const moved = await asUser(owner.id, async (q) => (await q<{ r: { tickets: number } }>("select public.transfer_records($1, $2, $3) as r", [org, other.id, member.id])).rows[0].r);
    expect(moved.tickets).toBeGreaterThanOrEqual(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and owner_id = $2", [t1, member.id]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'ticket'", [member.id]))).toBe(before);
    const summary = await asAdmin(async (q) => (await q<{ body: string }>("select body from public.notifications where user_id = $1 and type = 'assigned' order by created_at desc limit 1", [member.id])).rows[0].body);
    expect(summary).toMatch(/פניות שירות: \d+\.$/);
  });

  it("a ticket opened again gets a new resolution due time from the reopening, and may be escalated again", async () => {
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, priority) values ($1, 'חוזרת', 'urgent') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.tickets set resolve_escalated_at = now(), resolve_due_at = now() - interval '30 days' where id = $1", [id]));
    await asUser(owner.id, (q) => q("update public.tickets set status = 'resolved' where id = $1", [id]));
    const old = await asAdmin(async (q) => (await q<{ d: string }>("select resolve_due_at as d from public.tickets where id = $1", [id])).rows[0].d);
    await asUser(owner.id, (q) => q("update public.tickets set status = 'open' where id = $1", [id]));
    const row = await asAdmin(async (q) => (await q<{ d: string; e: string | null; ok: boolean }>(
      "select resolve_due_at as d, resolve_escalated_at as e, resolve_due_at >= now() as ok from public.tickets where id = $1", [id])).rows[0]);
    expect(row.e).toBeNull();
    expect(row.ok).toBe(true);
    expect(Date.parse(row.d)).toBeGreaterThan(Date.parse(old));
  });

  it("a ticket whose escalation failed 3 times today waits for the next day", async () => {
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject) values ($1, 'נכשלת') returning id", [org])).rows[0].id);
    await asAdmin(async (q) => {
      await q("update public.tickets set response_due_at = now() - interval '1 minute' where id = $1", [id]);
      await q("insert into app.ticket_escalation_failures (organization_id, ticket_id, day, failures) values ($1, $2, (now() at time zone 'UTC')::date, 3)", [org, id]);
      await q("select app.escalate_tickets()");
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and response_escalated_at is not null", [id]))).toBe(0);
    await asAdmin(async (q) => {
      await q("update app.ticket_escalation_failures set day = day - 1 where ticket_id = $1", [id]);
      await q("select app.escalate_tickets()");
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and response_escalated_at is not null", [id]))).toBe(1);
  });

  it("the scheduled tickets report is available only while the module is on", async () => {
    const available = () => asAdmin(async (q) => (await q<{ a: boolean }>("select app.scheduled_report_available($1, 'tickets') as a", [org])).rows[0].a);
    expect(await available()).toBe(false);
    await asUser(owner.id, (q) => q("insert into public.org_modules (organization_id, tickets_enabled) values ($1, true) on conflict (organization_id) do update set tickets_enabled = true", [org]));
    expect(await available()).toBe(true);
  });
});

// The customer rule also holds for an update or delete that names no row (no WHERE clause: only the write policies are
// asked), and a viewer who reads a ticket never changes it.
describe("support tickets: the write policies on their own", () => {
  let owner: U;
  let manager: U;
  let member: U;
  let viewer: U;
  let org: string;
  let team: string;

  beforeAll(async () => {
    owner = await createUser("tkw-owner");
    org = await createOrg(owner.id);
    manager = await addMember(org, owner.id, "manager", "tkw-manager");
    member = await addMember(org, owner.id, "member", "tkw-member");
    viewer = await addMember(org, owner.id, "viewer", "tkw-viewer");
    await grantKeys(org, { tickets: true });
    team = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, id, manager.id]);
      return id;
    });
  });

  it("a viewer who reads a ticket does not change it", async () => {
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject) values ($1, 'לצפייה') returning id", [org])).rows[0].id);
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.tickets where id = $1", [id]))).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.tickets set priority = 'high' where id = $1", [id])).rowCount)).toBe(0);
    await asUser(viewer.id, (q) => q("update public.tickets set priority = 'high'"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and priority = 'normal'", [id]))).toBe(1);
  });

  it("with no WHERE clause, a ticket whose contact the writer cannot read is neither changed nor deleted", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'פרטי', $2) returning id", [org, owner.id])).rows[0].id);
    // the member created it (the creator may edit), the team's manager may delete it; neither reads the contact
    const id = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, owner_id, team_id, created_by) values ($1, 'מוגבלת', $2, $3, $4, $5) returning id", [org, contact, owner.id, team, member.id])).rows[0].id);
    await asUser(member.id, (q) => q("update public.tickets set priority = 'low'"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and priority = 'normal'", [id]))).toBe(1);
    await asUser(manager.id, (q) => q("delete from public.tickets"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1", [id]))).toBe(1);
    // once the contact is the member's, the creator's change goes through
    await asUser(owner.id, (q) => q("update public.contacts set owner_id = $2 where id = $1", [contact, member.id]));
    await asUser(member.id, (q) => q("update public.tickets set priority = 'low'"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and priority = 'low'", [id]))).toBe(1);
  });
});

// Delta review (migration tickets_review_followups): a ticket a purge left without a customer is for owners, admins,
// managers and its owner; a reopening counts the resolution from the reopening; the erasure reaches a deleted ticket's
// entries and a company's tickets, also in a business without the key.
describe("support tickets: review follow-ups", () => {
  let owner: U;
  let manager: U;
  let member: U;
  let rep: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("tkf-owner");
    org = await createOrg(owner.id);
    manager = await addMember(org, owner.id, "manager", "tkf-manager");
    member = await addMember(org, owner.id, "member", "tkf-member");
    rep = await addMember(org, owner.id, "member", "tkf-rep");
    await grantKeys(org, { tickets: true });
  });

  const purge = (table: "contacts" | "companies", id: string) =>
    asUser(owner.id, async (q) => {
      await q(`update public.${table} set deleted_at = now() where id = $1`, [id]);
      await q(`delete from public.${table} where id = $1`, [id]);
    });

  it("a ticket left without a customer by a purge is read only by owners, admins, managers and its owner", async () => {
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'יוסי') returning id", [org])).rows[0].id);
    // the member created it (so may change it) and holds its team's manager flag while a member by role (deleting stays with
    // owners, admins and managers by role, tickets_delete)
    const team = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'תמיכה') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, id, member.id]);
      return id;
    });
    const ticket = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, owner_id, team_id) values ($1, 'של יוסי', $2, $3, $4) returning id", [org, contact, rep.id, team])).rows[0].id);
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.tickets where id = $1", [ticket]));
    expect(await sees(member)).toBe(1);
    await purge("contacts", contact);
    expect(await sees(member)).toBe(0);
    // with no WHERE clause only the write policies are asked: still nothing changed or deleted
    await asUser(member.id, (q) => q("update public.tickets set priority = 'low'"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and priority = 'normal'", [ticket]))).toBe(1);
    await asUser(member.id, (q) => q("delete from public.tickets"));
    expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1", [ticket]))).toBe(1);
    expect(await sees(rep)).toBe(1);
    expect(await sees(manager)).toBe(1);
    expect(await sees(owner)).toBe(1);
  });

  it("a reopening and a priority change in one write count the resolution from the reopening, and so does a later change", async () => {
    const id = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.tickets (organization_id, subject, priority) values ($1, 'חוזרת', 'low') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("update public.tickets set status = 'resolved' where id = $1", [id]));
    // the ticket is old and its resolution was escalated
    await asAdmin((q) => q("update public.tickets set created_at = now() - interval '60 days', resolve_escalated_at = now() where id = $1", [id]));
    await asUser(owner.id, (q) => q("update public.tickets set status = 'open', priority = 'urgent' where id = $1", [id]));
    const read = () =>
      asAdmin(async (q) => (await q<{ reopened: boolean; ok: boolean; esc: string | null }>(
        `select reopened_at is not null as reopened,
                resolve_due_at = app.response_deadline(organization_id, reopened_at, 480) as ok,
                resolve_escalated_at as esc
           from public.tickets where id = $1`, [id])).rows[0]);
    expect(await read()).toEqual({ reopened: true, ok: true, esc: null });
    await asAdmin((q) => q("update public.tickets set resolve_escalated_at = now() where id = $1", [id]));
    await asUser(owner.id, (q) => q("update public.tickets set priority = 'high' where id = $1", [id]));
    const later = await asAdmin(async (q) => (await q<{ ok: boolean; esc: string | null }>(
      "select resolve_due_at = app.response_deadline(organization_id, reopened_at, 1440) as ok, resolve_escalated_at as esc from public.tickets where id = $1", [id])).rows[0]);
    expect(later).toEqual({ ok: true, esc: null });
    // a person cannot write the reopening time
    expect((await pgError(asUser(owner.id, (q) => q("update public.tickets set reopened_at = null where id = $1", [id])))).code).toBe("42501");
  });

  it("erasing a contact reaches the entries of its ticket that was deleted before", async () => {
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'רונית') returning id", [org])).rows[0].id);
    const ticket = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id) values ($1, 'רונית לא מצליחה', $2) returning id", [org, contact])).rows[0].id);
    await asUser(owner.id, (q) => q("delete from public.tickets where id = $1", [ticket]));
    await purge("contacts", contact);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, contact]));
    const entries = await asAdmin(async (q) => (await q<{ t: string; n: number }>(
      "select coalesce(string_agg(changes::text, ' '), '') as t, count(*)::int as n from public.audit_log where entity_type = 'tickets' and entity_id = $1", [ticket])).rows[0]);
    expect(entries.n).toBeGreaterThan(0);
    expect(entries.t).not.toContain("רונית");
  });

  it("erasing a company empties its tickets, also in a business that lost the key", async () => {
    const company = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'מאפיית אבי') returning id", [org])).rows[0].id);
    const ticket = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, description, company_id, owner_id) values ($1, 'מאפיית אבי', 'הזמנה של מאפיית אבי', $2, $3) returning id", [org, company, member.id])).rows[0].id);
    await grantKeys(org, { tickets: false });
    await purge("companies", company);
    const detached = await asAdmin(async (q) => (await q<{ f: string; d: string | null }>("select former_company_id as f, customer_deleted_at as d from public.tickets where id = $1", [ticket])).rows[0]);
    expect(detached.f).toBe(company);
    expect(detached.d).not.toBeNull();
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'companies', $2)", [org, company]));
    const row = await asAdmin(async (q) => (await q<{ subject: string; description: string | null }>("select subject, description from public.tickets where id = $1", [ticket])).rows[0]);
    expect(row).toEqual({ subject: "פנייה (פרטי הלקוח נמחקו)", description: null });
    const entries = await asAdmin(async (q) => (await q<{ t: string }>("select coalesce(string_agg(changes::text, ' '), '') as t from public.audit_log where entity_type = 'tickets' and entity_id = $1", [ticket])).rows[0].t);
    expect(entries).not.toContain("אבי");
    const bodies = await asAdmin(async (q) => (await q<{ b: string | null }>("select body as b from public.notifications where entity_type = 'ticket' and entity_id = $1", [ticket])).rows);
    expect(bodies.length).toBeGreaterThan(0);
    for (const n of bodies) expect(n.b).toBeNull();
    await grantKeys(org, { tickets: true });
  });
});

// Delta review 3 (migration tickets_review_recipients): an escalation goes only to people who may read the ticket under its
// customer rules; when none of the chosen ones may, to the owners and admins.
describe("support tickets: escalation recipients follow the customer rules", () => {
  let owner: U;
  let lead: U;
  let org: string;
  let team: string;

  beforeAll(async () => {
    owner = await createUser("tke-owner");
    org = await createOrg(owner.id);
    // a member by role who holds the team's manager flag
    lead = await addMember(org, owner.id, "member", "tke-lead");
    await grantKeys(org, { tickets: true });
    team = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'מוקד') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, id, lead.id]);
      return id;
    });
  });

  const lateTicket = async (contact: string) => {
    const id = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, team_id, owner_id) values ($1, 'פרטי מאוד', $2, $3, $4) returning id", [org, contact, team, owner.id])).rows[0].id);
    return id;
  };
  const escalate = (id: string) =>
    asAdmin(async (q) => {
      await q("update public.tickets set response_due_at = now() - interval '1 minute' where id = $1", [id]);
      await q("select app.escalate_tickets()");
    });
  const told = (id: string, user: U) => asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and user_id = $2 and title = 'פנייה לא נענתה בזמן'", [id, user.id]));

  it("a team manager who reads the customer is told", async () => {
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, 'של הצוות', $2) returning id", [org, team])).rows[0].id);
    const id = await lateTicket(contact);
    await escalate(id);
    expect(await told(id, lead)).toBe(1);
  });

  it("a team manager who cannot read the ticket's contact is not told; the owners are", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'של הבעלים', $2) returning id", [org, owner.id])).rows[0].id);
    const id = await lateTicket(contact);
    // the ticket is the owner's, so the owner is passed over first and still told as the last resort
    await escalate(id);
    expect(await told(id, lead)).toBe(0);
    expect(await told(id, owner)).toBe(1);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("a ticket a purge left without a customer is not told to a member-role team manager", async () => {
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, 'יימחק', $2) returning id", [org, team])).rows[0].id);
    const id = await lateTicket(contact);
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [contact]);
      await q("delete from public.contacts where id = $1", [contact]);
    });
    await escalate(id);
    expect(await told(id, lead)).toBe(0);
    expect(await told(id, owner)).toBe(1);
  });
});
