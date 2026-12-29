import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * The independent review of PRM-03 / PRM-04 / REC-12 (2 December 2026): the definer paths and child tables that judged
 * only the built-in role (H3, M1), admin-based roles (M3, M4), suspension (L2) and deleting a business (L4).
 */
describe("custom roles reach the definer paths (review of PRM-03 / PRM-04)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U;
  let org: string;
  let teamT: string, teamU: string;
  let status: string;
  let pipe: { pipelineId: string; stages: { id: string; kind: string }[] };

  async function makeRole(name: string, base: string, scopes: unknown, denied: string[] = [], as: U = owner): Promise<string> {
    return asUser(as.id, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, $2, $3, $4, $5) returning id",
        [org, name, base, JSON.stringify(scopes), denied],
      )).rows[0].id);
  }
  const assign = (user: U, role: string | null) => asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));
  const unownedLead = (team: string | null) =>
    asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, team_id) values ($1, $2, 'ללא אחראי', $3) returning id", [org, status, team])).rows[0].id);

  beforeAll(async () => {
    owner = await createUser("rf-owner");
    org = await createOrg(owner.id, "עסק בדיקה");
    admin = await addMember(org, owner.id, "admin", "rf-admin");
    manager = await addMember(org, owner.id, "manager", "rf-manager");
    m1 = await addMember(org, owner.id, "member", "rf-m1");
    m2 = await addMember(org, owner.id, "member", "rf-m2");
    status = await defaultLeadStatus(org);
    pipe = await defaultPipeline(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"granular_permissions\": true, \"quotes\": true}' where organization_id = $1", [org]);
      teamT = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'T') returning id", [org])).rows[0].id;
      teamU = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'U') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false), ($1, $2, $5, false)", [org, teamT, manager.id, m1.id, m2.id]);
    });
  });

  it("H3: unowned leads follow the lead view scope (offer, waiting list, take, push recipients)", async () => {
    const inT = await unownedLead(teamT);
    const inU = await unownedLead(teamU);
    const visible = (user: U, id: string) =>
      asUser(user.id, async (q) => (await q<{ v: unknown }>("select public.unowned_lead($1, $2) as v", [org, id])).rows[0].v !== null);
    const waiting = (user: U) => asUser(user.id, async (q) => (await q<{ id: string }>("select id from public.unowned_leads_waiting($1, 200)", [org])).rows.map((r) => r.id));
    expect(await visible(m1, inT)).toBe(true);
    expect(await waiting(m1)).toContain(inT);
    const own = await makeRole("שלי בלבד", "member", { lead: { view: "own" } });
    await assign(m1, own);
    expect(await visible(m1, inT)).toBe(false);
    expect(await waiting(m1)).not.toContain(inT);
    expect((await pgError(asUser(m1.id, (q) => q("select public.take_lead($1, $2)", [org, inT])))).code).toBe("42501");
    // the push recipients of the team's unowned lead leave m1 out, keep m2
    const recipients = async () => (await asAdmin((q) => q<{ user_id: string }>("select user_id from app.intake_unowned_recipients($1, $2)", [org, teamT]))).rows.map((r) => r.user_id);
    expect(await recipients()).not.toContain(m1.id);
    expect(await recipients()).toContain(m2.id);
    await assign(m1, null);
    // view the team but no hand-over: may see, may not take
    const noTake = await makeRole("רואה בלי לקחת", "member", { lead: { view: "team", reassign: "none" } });
    await assign(m1, noTake);
    expect(await visible(m1, inT)).toBe(true);
    expect((await pgError(asUser(m1.id, (q) => q("select public.take_lead($1, $2)", [org, inT])))).code).toBe("42501");
    await assign(m1, null);
    expect((await asUser(m1.id, (q) => q<{ r: { ok: boolean } }>("select public.take_lead($1, $2) as r", [org, inT]))).rows[0].r.ok).toBe(true);
    expect(inU).toBeDefined();
  });

  it("H3: the per-user rule equals the caller's rule (app.user_role_scope_covers = app.role_scope_covers)", async () => {
    const role = await makeRole("השוואה", "member", { lead: { view: "team" }, task: { edit: "own" } });
    await assign(m1, role);
    const cases: [string, string, string | null, string | null, string | null][] = [
      ["lead", "view", null, teamT, null], ["lead", "view", null, teamU, null], ["lead", "view", m1.id, null, null],
      ["lead", "view", m2.id, null, null], ["task", "edit", m2.id, teamT, m1.id], ["task", "edit", m2.id, teamT, m2.id],
      ["deal", "view", m2.id, teamU, null],
    ];
    for (const [obj, action, ownerId, team, creator] of cases) {
      const mine = (await asUser(m1.id, (q) => q<{ c: boolean }>("select app.role_scope_covers($1, $2, $3, $4, $5, $6) as c", [org, obj, action, ownerId, team, creator]))).rows[0].c;
      const theirs = (await asAdmin((q) => q<{ c: boolean }>("select app.user_role_scope_covers($1, $2, $3, $4, $5, $6, $7) as c", [org, m1.id, obj, action, ownerId, team, creator]))).rows[0].c;
      expect([obj, action, ownerId, team, creator, theirs]).toEqual([obj, action, ownerId, team, creator, mine]);
    }
    await assign(m1, null);
  });

  it("M1: convert, merge, quotes, child tables and manual automations follow the role", async () => {
    const lead = await asUser(m1.id, async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'להמרה') returning id", [org, status])).rows[0].id);
    const noDeal = await makeRole("בלי עסקאות חדשות", "member", { deal: { create: false } });
    await assign(m1, noDeal);
    expect((await pgError(asUser(m1.id, (q) => q("select public.convert_lead($1, true)", [lead])))).hint).toBe("custom_role:convert");
    // without a deal the conversion runs
    await asUser(m1.id, (q) => q("select public.convert_lead($1, false)", [lead]));
    await assign(m1, null);

    // a deal of m2 in team T: the manager edits it by role; with edit = own, not its lines, contacts or quotes
    const deal = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'ע', $2, $3, $4, $5) returning id",
      [org, pipe.pipelineId, pipe.stages[0].id, m2.id, teamT])).rows[0].id);
    const line = () => asUser(manager.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 'שורה', 1, 100, false)", [org, deal]));
    const quote = () => asUser(manager.id, (q) => q("insert into public.quotes (organization_id, deal_id, title) values ($1, $2, 'הצעה')", [org, deal]));
    await line();
    const narrow = await makeRole("מנהל שלו בלבד", "manager", { deal: { edit: "own" }, lead: { delete: "none" } });
    await assign(manager, narrow);
    expect((await pgError(line())).code).toBe("42501");
    expect((await asUser(manager.id, (q) => q("update public.deal_lines set description = description where deal_id = $1", [deal]))).rowCount).toBe(0);
    expect((await pgError(quote())).code).toBe("42501");
    expect((await asUser(manager.id, (q) => q("delete from public.deal_lines where deal_id = $1", [deal]))).rowCount).toBe(0);
    // merging two leads needs the duplicate in the delete scope
    const a = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, $2, 'א', $3, $4) returning id", [org, status, manager.id, teamT])).rows[0].id);
    const b = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, $2, 'ב', $3, $4) returning id", [org, status, m2.id, teamT])).rows[0].id);
    expect((await pgError(asUser(manager.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org, a, b])))).code).toBe("42501");
    await assign(manager, null);
    await quote();
    expect((await asUser(manager.id, (q) => q("delete from public.deal_lines where deal_id = $1", [deal]))).rowCount).toBe(1);
  });

  it("M1: the child tables (deal contacts, contact channels and companies, checklist steps) follow the edit scope", async () => {
    const ids = await asAdmin(async (q) => {
      const one = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      const contact = await one("insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'איש', $2, $3) returning id", [org, m2.id, teamT]);
      const other = await one("insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'אחר', $2, $3) returning id", [org, m2.id, teamT]);
      const company = await one("insert into public.companies (organization_id, name, owner_id, team_id) values ($1, 'חברה', $2, $3) returning id", [org, m2.id, teamT]);
      const company2 = await one("insert into public.companies (organization_id, name, owner_id, team_id) values ($1, 'חברה ב', $2, $3) returning id", [org, m2.id, teamT]);
      const deal = await one("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'ע', $2, $3, $4, $5) returning id", [org, pipe.pipelineId, pipe.stages[0].id, m2.id, teamT]);
      const task = await one("insert into public.tasks (organization_id, title, owner_id, team_id) values ($1, 'מ', $2, $3) returning id", [org, m2.id, teamT]);
      await q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, contact]);
      await q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'email', 'a@example.test')", [org, contact]);
      await q("insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, contact, company]);
      await q("insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'שלב')", [org, task]);
      return { contact, other, company2, deal, task };
    });
    type Child = { table: string; where: string; set: string; insert: [string, unknown[]] };
    const children: Child[] = [
      { table: "deal_contacts", where: `deal_id = '${ids.deal}'`, set: "role = role", insert: ["insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, ids.deal, ids.other]] },
      { table: "contact_channels", where: `contact_id = '${ids.contact}'`, set: "value = value", insert: ["insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'email', 'b@example.test')", [org, ids.contact]] },
      { table: "contact_companies", where: `contact_id = '${ids.contact}'`, set: "title = title", insert: ["insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, ids.contact, ids.company2]] },
      { table: "task_checklist_items", where: `task_id = '${ids.task}'`, set: "title = title", insert: ["insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'שני')", [org, ids.task]] },
    ];
    const narrow = await makeRole("מנהל בלי ילדים", "manager", { deal: { edit: "own" }, contact: { edit: "own" }, task: { edit: "own" } });
    await assign(manager, narrow);
    for (const c of children) {
      expect(await asUser(manager.id, (q) => q(`select 1 from public.${c.table} where ${c.where}`)).then((r) => r.rowCount), `${c.table} read`).toBe(1);
      expect((await pgError(asUser(manager.id, (q) => q(c.insert[0], c.insert[1])))).code, `${c.table} insert`).toBe("42501");
      expect(await asUser(manager.id, async (q) => (await q(`update public.${c.table} set ${c.set} where ${c.where}`)).rowCount), `${c.table} update`).toBe(0);
      expect(await asUser(manager.id, async (q) => (await q(`delete from public.${c.table} where ${c.where}`)).rowCount), `${c.table} delete`).toBe(0);
    }
    await assign(manager, null);
    for (const c of children) {
      await asUser(manager.id, (q) => q(c.insert[0], c.insert[1]));
      expect(await asUser(manager.id, async (q) => (await q(`update public.${c.table} set ${c.set} where ${c.where}`)).rowCount), `${c.table} update`).toBeGreaterThan(0);
    }
    expect(await asUser(manager.id, async (q) => (await q(`delete from public.task_checklist_items where task_id = $1`, [ids.task])).rowCount)).toBe(2);
    expect(await asUser(manager.id, async (q) => (await q(`delete from public.deal_contacts where deal_id = $1`, [ids.deal])).rowCount)).toBe(2);
    expect(await asUser(manager.id, async (q) => (await q(`delete from public.contact_channels where contact_id = $1`, [ids.contact])).rowCount)).toBe(2);
  });

  it("delta review MEDIUM-1: every definer path refuses a record the caller's role hides, and returns no data", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"signatures\": true, \"prefill_links\": true}' where organization_id = $1", [org]));
    const ids = await asAdmin(async (q) => {
      const one = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      const deal = await one("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id, amount_agorot) values ($1, 'עסקה סודית', $2, $3, $4, $5, 777700) returning id", [org, pipe.pipelineId, pipe.stages[0].id, m2.id, teamT]);
      const contact = await one("insert into public.contacts (organization_id, first_name, phone, email, owner_id, team_id) values ($1, 'סודי', '050-7654321', 'secret@example.test', $2, $3) returning id", [org, m2.id, teamT]);
      const lead = await one("insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, $2, 'ליד סודי', $3, $4) returning id", [org, status, m2.id, teamT]);
      const task = await one("insert into public.tasks (organization_id, title, owner_id, team_id) values ($1, 'משימה', $2, $3) returning id", [org, m2.id, teamT]);
      const tmpl = await one("insert into public.document_templates (organization_id, name, record_type, body) values ($1, 'הסכם בדיקה', 'deal', 'עסקה: {שם העסקה}') returning id", [org]);
      const form = await one("insert into public.prefill_forms (organization_id, name, record_type, title, intro, fields) values ($1, 'שאלון בדיקה', 'contact', 'פרטים', 'נא למלא', '{email}') returning id", [org]);
      const item = await one("insert into public.library_items (organization_id, kind, title, url) values ($1, 'link', 'מדריך', 'https://example.com/guide') returning id", [org]);
      return { deal, contact, lead, task, tmpl, form, item };
    });
    // the manager reads and edits all of these by the built-in rule (team T); the custom role hides them
    const probes = {
      draft: () => asUser(manager.id, (q) => q("select public.signature_document_draft($1, $2, 'deal', $3) as r", [org, ids.tmpl, ids.deal])),
      send: () => asUser(manager.id, (q) => q("select public.signature_document_send($1, $2, 'deal', $3, 'עסקה: x', null, 7)", [org, ids.tmpl, ids.deal])),
      prefill: () => asUser(manager.id, (q) => q("select public.prefill_link_create($1, $2, 'contact', $3)", [org, ids.form, ids.contact])),
      library: () => asUser(manager.id, (q) => q("select public.library_link_create($1, $2, 'deal', $3)", [org, ids.item, ids.deal])),
    };
    const helpers = (sql: string, params: unknown[]) =>
      asAdmin(async (q) => {
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: manager.id, role: "authenticated" })]);
        return (await q<{ v: boolean }>(sql, params)).rows[0].v;
      });
    const reads = () => Promise.all([
      helpers("select app.record_email_readable($1, 'contact', $2, $3, $4) as v", [org, ids.contact, m2.id, teamT]),
      helpers("select app.library_link_caller_reads($1, 'deal', $2) as v", [org, ids.deal]),
      helpers("select app.meeting_subject_ok($1, null, null, null, $2, false) as v", [org, ids.deal]),
      helpers("select app.meeting_subject_ok($1, $2, null, null, null, true) as v", [org, ids.lead]),
      helpers("select app.task_parent_writable($1, $2, $3, $4, null) as v", [org, ids.task, m2.id, teamT]),
    ]);
    // before: the built-in role lets the draft through (it returns the fill) and every helper says yes
    const draft = (await probes.draft()).rows[0].r;
    expect(JSON.stringify(draft)).toContain("עסקה סודית");
    expect(await reads()).toEqual([true, true, true, true, true]);
    const hide = await makeRole("מנהל רואה רק שלו", "manager", {
      lead: { view: "own", edit: "own" }, contact: { view: "own", edit: "own" }, deal: { view: "own", edit: "own" }, task: { edit: "own" },
    });
    await assign(manager, hide);
    try {
      for (const [name, probe] of Object.entries(probes)) {
        const error = await pgError(probe());
        expect([name, error.code]).toEqual([name, "42501"]);
        expect(error.message).not.toContain("סודית");
      }
      expect(await reads()).toEqual([false, false, false, false, false]);
      // prefill_links_for_record answers nothing the caller may change
      const links = (await asUser(manager.id, (q) => q<{ r: unknown }>("select public.prefill_links_for_record($1, 'contact', $2) as r", [org, ids.contact]))).rows[0].r;
      expect(JSON.stringify(links)).not.toContain('"can_revoke":true');
      // the import's notes in update mode: refused for the hidden lead
      const job = await asUser(manager.id, async (q) => (await q<{ id: string }>(
        "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows, consent_method, consent_note) values ($1, 'lead', 'x.csv', 'update', 1, 'website_form', 'רשימה') returning id", [org])).rows[0].id);
      expect((await asUser(manager.id, (q) => q<{ r: string[] }>("select public.import_record_notes($1, $2, $3) as r", [org, job, JSON.stringify([{ record_id: ids.lead, body: "הערה" }])]))).rows[0].r).toEqual(["refused"]);
      const consents = (await asUser(manager.id, (q) => q<{ r: string[] }>("select public.import_record_consents($1, $2, $3) as r", [org, job, JSON.stringify([{ record_id: ids.lead, channel: "email", state: "granted", address: "x@example.test" }])]))).rows[0].r;
      expect(consents).not.toContain("recorded");
      // a member in a closed pipeline gets nothing for their OWN deal either
      await assign(manager, null);
      const own = await asAdmin(async (q) => (await q<{ id: string }>(
        "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה של m1', $2, $3, $4) returning id", [org, pipe.pipelineId, pipe.stages[0].id, m1.id])).rows[0].id);
      await asUser(owner.id, (q) => q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'manager', 'edit')", [org, pipe.pipelineId]));
      const closed = await pgError(asUser(m1.id, (q) => q("select public.signature_document_draft($1, $2, 'deal', $3) as r", [org, ids.tmpl, own])));
      expect(closed.code).toBe("42501");
      expect(closed.message).not.toContain("m1");
    } finally {
      await assign(manager, null);
      await asAdmin(async (q) => {
        await q("delete from public.pipeline_access where organization_id = $1", [org]);
        await q("update public.pipelines set access_restricted = false where organization_id = $1", [org]);
      });
    }
  });

  it("re-review NEW-1: the draft on a visible deal leaves out a linked contact the caller's role hides", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"signatures\": true}' where organization_id = $1", [org]));
    const ids = await asAdmin(async (q) => {
      const one = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      const contact = await one("insert into public.contacts (organization_id, first_name, last_name, phone, email, owner_id, team_id) values ($1, 'נסתר', 'מאוד', '052-1112233', 'hidden-contact@example.test', $2, $3) returning id", [org, m2.id, teamT]);
      const deal = await one("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id, contact_id) values ($1, 'עסקה של המנהל', $2, $3, $4, $5, $6) returning id", [org, pipe.pipelineId, pipe.stages[0].id, manager.id, teamT, contact]);
      const tmpl = await one("insert into public.document_templates (organization_id, name, record_type, body) values ($1, 'הסכם איש קשר', 'deal', 'עסקה: {שם העסקה}. לקוח: {שם מלא}, {טלפון}, {אימייל}.') returning id", [org]);
      return { contact, deal, tmpl };
    });
    const draft = async () => JSON.stringify((await asUser(manager.id, (q) => q<{ r: unknown }>("select public.signature_document_draft($1, $2, 'deal', $3) as r", [org, ids.tmpl, ids.deal]))).rows[0].r);
    // the fill escapes "-" (app.document_literal), so the values are matched by their plain parts
    const before = await draft();
    for (const value of ["נסתר", "1112233", "hidden"]) expect(before).toContain(value);
    const role = await makeRole("מנהל בלי אנשי קשר של אחרים", "manager", { contact: { view: "own" } });
    await assign(manager, role);
    try {
      const after = await draft();
      expect(after).toContain("עסקה של המנהל");
      for (const value of ["נסתר", "1112233", "hidden"]) expect(after).not.toContain(value);
    } finally {
      await assign(manager, null);
    }
  });

  it("delta review LOW-2: an admin who holds a custom role cannot clear another member's one by changing their role", async () => {
    const memberRole = await makeRole("למשתמש", "member", { lead: { view: "own" } });
    const adminRole = await makeRole("מנהל מוגבל", "admin", {}, ["export"]);
    await assign(m2, memberRole);
    await assign(admin, adminRole);
    try {
      expect((await pgError(asUser(admin.id, (q) => q("update public.memberships set role = 'manager' where organization_id = $1 and user_id = $2", [org, m2.id])))).hint).toBe("custom_role:actor_limited");
      // re-review NEW-2: suspending them is refused the same way (a reactivation would come back without the role)
      expect((await pgError(asUser(admin.id, (q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, m2.id])))).hint).toBe("custom_role:actor_limited");
      const held = (await asAdmin((q) => q<{ c: string | null; s: string }>("select custom_role_id as c, status as s from public.memberships where organization_id = $1 and user_id = $2", [org, m2.id]))).rows[0];
      expect(held).toEqual({ c: memberRole, s: "active" });
    } finally {
      await assign(admin, null);
      await assign(m2, null);
    }
  });

  it("M3, M4: an admin-based role is the owner's, and denies only the keys every path asks", async () => {
    expect((await pgError(makeRole("מנהל בלי תשלומים", "admin", {}, ["record_payments"]))).hint).toBe("custom_role:admin_denied");
    // owner (1032) א: a manager-based role may deny mass_send now (test 617); an admin-based role still may not
    expect((await pgError(makeRole("מנהל בלי דיוור", "admin", {}, ["mass_send"]))).hint).toBe("custom_role:admin_denied");
    expect((await pgError(makeRole("מנהל צוות עם מפתח לא קיים", "manager", {}, ["no_such_key"]))).code).toBe("23514");
    expect((await pgError(makeRole("של מנהל", "admin", {}, ["export"], admin))).code).toBe("42501");
    const role = await makeRole("מנהל בלי ייצוא", "admin", {}, ["export"]);
    expect((await pgError(asUser(admin.id, (q) => q("update public.custom_roles set denied = '{}' where id = $1", [role])))).code).toBe("42501");
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.custom_roles where id = $1", [role])))).code).toBe("42501");
    // a manager-based role stays the admins' to manage
    const r = await makeRole("למנהלי צוות", "manager", {}, ["export"], admin);
    await asUser(admin.id, (q) => q("delete from public.custom_roles where id = $1", [r]));
    await asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [role]));
  });

  it("L2: a suspended member loses the custom role; L4: a business with roles in use can be deleted", async () => {
    const role = await makeRole("להשעיה", "member", { lead: { view: "own" } });
    await assign(m2, role);
    await asUser(owner.id, (q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, m2.id]));
    const held = async () => (await asAdmin((q) => q<{ c: string | null }>("select custom_role_id as c from public.memberships where organization_id = $1 and user_id = $2", [org, m2.id]))).rows[0].c;
    expect(await held()).toBeNull();
    await asUser(owner.id, (q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, m2.id]));
    expect(await held()).toBeNull();
    // another business whose member holds a role is deleted whole
    const o2 = await createUser("rf-o2");
    const org2 = await createOrg(o2.id, "עסק למחיקה");
    const mem = await addMember(org2, o2.id, "member", "rf-mem2");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true}' where organization_id = $1", [org2]));
    const r2 = await asUser(o2.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role) values ($1, 'x', 'member') returning id", [org2])).rows[0].id);
    await asUser(o2.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org2, mem.id, r2]));
    await asAdmin((q) => q("delete from public.organizations where id = $1", [org2]));
    expect((await asAdmin((q) => q("select id from public.custom_roles where organization_id = $1", [org2]))).rowCount).toBe(0);
  });
});
