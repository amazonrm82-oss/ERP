import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addMember,
  asAdmin,
  asMfaUser,
  asUser,
  closePool,
  createOrg,
  createUser,
  defaultLeadStatus,
  defaultPipeline,
  pgError,
  type Query,
} from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRM-03 (migration 021437, owner (588) א): a custom role is cloned from a built-in role and only NARROWS it. Restrictive
 * policies on the five record tables, a guard for reassign and the recycle bin, and the system keys. The core proof: for
 * every base role and every scope, what a member with the custom role reads or changes is a subset of what the same member
 * reads or changes without it.
 */
describe("custom roles (PRM-03)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, m3: U, viewer: U, outsider: U, staff: U;
  let org: string, orgB: string;
  let teamT: string, teamSub: string, teamU: string;
  const leads: Record<string, string> = {};
  const roles: Record<string, string> = {};

  const fixture = JSON.parse(readFileSync(path.join(__dirname, "../unit/fixtures/custom-role-scopes.json"), "utf8")) as {
    scopes: unknown;
    ok: boolean;
  }[];

  async function makeRole(name: string, base: string, scopes: unknown, denied: string[] = []): Promise<string> {
    return asUser(owner.id, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, $2, $3, $4, $5) returning id",
        [org, name, base, JSON.stringify(scopes), denied],
      )).rows[0].id);
  }
  const assign = (user: U, role: string | null) =>
    asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));
  const visibleLeads = (user: U) =>
    asUser(user.id, async (q) =>
      (await q<{ id: string }>("select id from public.leads where organization_id = $1 and deleted_at is null", [org])).rows.map((r) => r.id).sort());
  const editableLeads = (user: U) =>
    asUser(user.id, async (q) =>
      (await q<{ id: string }>("update public.leads set full_name = full_name where organization_id = $1 and deleted_at is null returning id", [org]))
        .rows.map((r) => r.id).sort());

  beforeAll(async () => {
    owner = await createUser("cr-owner");
    org = await createOrg(owner.id, "עסק תפקידים");
    admin = await addMember(org, owner.id, "admin", "cr-admin");
    manager = await addMember(org, owner.id, "manager", "cr-manager");
    m1 = await addMember(org, owner.id, "member", "cr-m1");
    m2 = await addMember(org, owner.id, "member", "cr-m2");
    m3 = await addMember(org, owner.id, "member", "cr-m3");
    viewer = await addMember(org, owner.id, "viewer", "cr-viewer");
    outsider = await createUser("cr-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    staff = await createUser("cr-staff");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"granular_permissions\": true}' where organization_id = $1", [org]);
      const team = async (name: string, parent: string | null) =>
        (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, $2, $3) returning id", [org, name, parent])).rows[0].id;
      teamT = await team("T", null);
      teamSub = await team("T2", teamT);
      teamU = await team("U", null);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, teamT, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [org, teamT, m1.id, m2.id, viewer.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, teamU, m3.id]);
      const lead = async (key: string, ownerId: string | null, teamId: string | null) => {
        leads[key] = (await q<{ id: string }>(
          "insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, $2, $3, $4, $5) returning id",
          [org, status, key, ownerId, teamId])).rows[0].id;
      };
      await lead("m1", m1.id, teamT);
      await lead("m2", m2.id, teamT);
      await lead("mgr", manager.id, teamT);
      await lead("m3", m3.id, teamU);
      await lead("sub", m3.id, teamSub);
      await lead("none", null, null);
      await q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'הערה', $2)", [org, leads.m3]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]);
      await q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '2 hours')", [org]);
    });
    await asMfaUser(staff.id, (q) => q("select public.platform_open_support($1)", [org]));
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [staff.id]));
  });

  it("the matrix rule equals the app's (shared fixture)", async () => {
    await asAdmin(async (q) => {
      for (const c of fixture) {
        const ok = (await q<{ ok: boolean }>("select app.custom_role_scopes_ok($1::jsonb) as ok", [JSON.stringify(c.scopes)])).rows[0].ok;
        expect([JSON.stringify(c.scopes), ok === true]).toEqual([JSON.stringify(c.scopes), c.ok]);
      }
    });
  });

  it("view scopes: own, team, team and sub-teams, none", async () => {
    const before = await visibleLeads(m1);
    expect(before).toHaveLength(6);
    roles.own = await makeRole("צפייה שלי", "member", { lead: { view: "own" } });
    roles.team = await makeRole("צפייה צוות", "member", { lead: { view: "team" } });
    roles.sub = await makeRole("צפייה תתי-צוות", "member", { lead: { view: "team_sub" } });
    roles.none = await makeRole("בלי לידים", "member", { lead: { view: "none" } });
    await assign(m1, roles.own);
    expect(await visibleLeads(m1)).toEqual([leads.m1].sort());
    await assign(m1, roles.team);
    expect(await visibleLeads(m1)).toEqual([leads.m1, leads.m2, leads.mgr].sort());
    await assign(m1, roles.sub);
    expect(await visibleLeads(m1)).toEqual([leads.m1, leads.m2, leads.mgr, leads.sub].sort());
    await assign(m1, roles.none);
    expect(await visibleLeads(m1)).toEqual([]);
    // children follow: the note on a lead the role hides is hidden too
    expect((await asUser(m1.id, (q) => q("select id from public.activities where lead_id = $1", [leads.m3]))).rowCount).toBe(0);
    await assign(m1, null);
    expect(await visibleLeads(m1)).toEqual(before);
    expect((await asUser(m1.id, (q) => q("select id from public.activities where lead_id = $1", [leads.m3]))).rowCount).toBe(1);
  });

  it("never widens: every base role and scope reads and edits a subset of the built-in role", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'team' where id = $1", [org]));
    try {
      const people: [string, U][] = [["manager", manager], ["member", m1], ["viewer", viewer]];
      for (const [base, person] of people) {
        const baseRead = await visibleLeads(person);
        const baseEdit = await editableLeads(person);
        for (const view of ["none", "own", "team", "team_sub", "all"]) {
          for (const edit of ["none", "own", "team", "all"]) {
            const id = await makeRole(`w-${base}-${view}-${edit}`, base, { lead: { view, edit, reassign: edit, delete: edit } });
            await assign(person, id);
            const read = await visibleLeads(person);
            const changed = await editableLeads(person);
            expect(read.every((x) => baseRead.includes(x)), `${base} ${view}/${edit} read`).toBe(true);
            expect(changed.every((x) => baseEdit.includes(x)), `${base} ${view}/${edit} edit`).toBe(true);
            await assign(person, null);
            await asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [id]));
          }
        }
        expect(await visibleLeads(person)).toEqual(baseRead);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("the per-row rule of the triggers equals the policies' sets", async () => {
    const id = await makeRole("השוואה", "member", { lead: { view: "team_sub" } });
    await assign(m1, id);
    const rows = await asAdmin(async (q) => (await q<{ id: string; owner_id: string | null; team_id: string | null; created_by: string | null }>(
      "select id, owner_id, team_id, created_by from public.leads where organization_id = $1", [org])).rows);
    const visible = await visibleLeads(m1);
    await asUser(m1.id, async (q) => {
      for (const r of rows) {
        const covers = (await q<{ c: boolean }>("select app.role_scope_covers($1, 'lead', 'view', $2, $3, $4) as c", [org, r.owner_id, r.team_id, r.created_by])).rows[0].c;
        expect(covers).toBe(visible.includes(r.id));
      }
    });
    await assign(m1, null);
  });

  it("edit, create, reassign and the recycle bin", async () => {
    const id = await makeRole("מנהל מצומצם", "manager", { lead: { edit: "own", reassign: "none", delete: "own", create: false } });
    await assign(manager, id);
    await asUser(manager.id, async (q) => {
      // a team lead: readable, but not editable
      expect((await q("update public.leads set full_name = 'x' where id = $1 returning id", [leads.m1])).rowCount).toBe(0);
      expect((await q("update public.leads set full_name = 'שלי' where id = $1 returning id", [leads.mgr])).rowCount).toBe(1);
    });
    const handOver = await pgError(asUser(manager.id, (q) => q("update public.leads set owner_id = $2 where id = $1", [leads.mgr, m1.id])));
    expect(handOver.code).toBe("42501");
    const create = await pgError(asUser(manager.id, async (q) =>
      q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'חדש')", [org, await asAdmin(async (a) => (await a<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and is_default", [org])).rows[0].id)]),
    ));
    expect(create.code).toBe("42501");
    // contacts are not narrowed by this role
    await asUser(manager.id, (q) => q("insert into public.contacts (organization_id, first_name) values ($1, 'איש')", [org]));
    // the bin: own yes, a team lead no
    await asUser(manager.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [leads.mgr]));
    await asUser(manager.id, (q) => q("update public.leads set deleted_at = null where id = $1", [leads.mgr]));
    await assign(manager, null);
    const reassignTeam = await makeRole("מעביר בצוות", "manager", { lead: { reassign: "own", delete: "none" } });
    await assign(manager, reassignTeam);
    expect((await pgError(asUser(manager.id, (q) => q("update public.leads set owner_id = $2 where id = $1", [leads.m2, m1.id])))).hint).toBe("custom_role:reassign");
    await asUser(manager.id, (q) => q("update public.leads set owner_id = $2 where id = $1", [leads.mgr, m2.id]));
    expect((await pgError(asUser(manager.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [leads.m1])))).hint).toBe("custom_role:delete");
    await asAdmin((q) => q("update public.leads set owner_id = $2 where id = $1", [leads.mgr, manager.id]));
    await assign(manager, null);
  });

  it("an admin-based role narrows only the system keys, never records", async () => {
    expect((await pgError(makeRole("מנהל בלי לידים", "admin", { lead: { view: "own" } }))).hint).toBe("custom_role:admin_scopes");
    const id = await makeRole("מנהל עם ברירות מחדל", "admin", { lead: { view: "all", create: true } });
    await assign(admin, id);
    expect(await visibleLeads(admin)).toHaveLength(6);
    // the server cannot store one either
    expect((await pgError(asAdmin((q) => q("update public.custom_roles set scopes = '{\"lead\": {\"view\": \"none\"}}' where id = $1", [id])))).hint).toBe("custom_role:admin_scopes");
    await assign(admin, null);
  });

  it("the system keys: a denied key is off whatever the role or a PRM-01 grant says", async () => {
    const keys = async (user: U) =>
      asUser(user.id, async (q) => (await q<{ e: boolean; i: boolean; c: boolean; p: boolean }>(
        "select app.can_export($1) as e, app.can_import($1) as i, app.can_view_costs($1) as c, app.has_permission($1, 'export') as p", [org])).rows[0]);
    expect(await keys(manager)).toEqual({ e: true, i: true, c: true, p: false });
    const id = await makeRole("בלי ייצוא", "manager", {}, ["export", "import"]);
    await assign(manager, id);
    expect(await keys(manager)).toEqual({ e: false, i: false, c: true, p: false });
    await assign(manager, null);
    // a member's PRM-01 grant is taken away by the custom role
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, m2.id, ["export"]]));
    expect((await keys(m2)).e).toBe(true);
    const memberRole = await makeRole("בלי ייצוא למשתמש", "member", {}, ["export"]);
    await assign(m2, memberRole);
    expect((await keys(m2)).e).toBe(false);
    await assign(m2, null);
    // the admin: is_admin-based keys too
    const adminRole = await makeRole("מנהל בלי קטלוג", "admin", {}, ["edit_catalog", "manage_automations"]);
    await assign(admin, adminRole);
    expect((await asUser(admin.id, (q) => q<{ a: boolean; b: boolean }>("select app.can_edit_catalog($1) as a, app.can_manage_automations($1) as b", [org]))).rows[0]).toEqual({ a: false, b: false });
    await assign(admin, null);
  });

  it("who manages roles, the base, the owner and the plan", async () => {
    const memberRole = await makeRole("לבדיקת בסיס", "member", { lead: { view: "own" } });
    // the base must equal the member's role
    expect((await pgError(assign(manager, memberRole))).hint).toBe("custom_role:base_mismatch");
    expect((await pgError(assign(owner, memberRole))).hint).toBe("custom_role:owner");
    // a member, a manager or an outsider manage nothing
    expect((await pgError(asUser(m1.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m2.id, memberRole])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m2.id, memberRole])))).code).toBe("42501");
    expect((await asUser(m1.id, (q) => q("update public.custom_roles set name = 'x' where id = $1 returning id", [memberRole]))).rowCount).toBe(0);
    // an admin without a custom role manages; with one, not (they could lift their own limits)
    await asUser(admin.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m2.id, memberRole]));
    const adminRole = await makeRole("מנהל מוגבל", "admin", {}, ["export"]);
    await assign(admin, adminRole);
    expect((await pgError(asUser(admin.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, m2.id])))).code).toBe("42501");
    expect((await asUser(admin.id, (q) => q("update public.custom_roles set name = 'פתוח' where id = $1 returning id", [adminRole]))).rowCount).toBe(0);
    // nobody gives themselves one
    expect((await pgError(asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, owner.id, memberRole])))).code).toBeDefined();
    // a role held by a member cannot be removed
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [memberRole])))).hint).toBe("custom_role:in_use");
    // owner (627) ב: a role change to another base removes the custom role automatically, tells the person who made the
    // change and is audited; becoming the owner clears it too
    const held = async (user: U) =>
      (await asAdmin((q) => q<{ c: string | null }>("select custom_role_id as c from public.memberships where organization_id = $1 and user_id = $2", [org, user.id]))).rows[0].c;
    expect(await held(m2)).toBe(memberRole);
    await asUser(owner.id, (q) => q("update public.memberships set role = 'manager' where organization_id = $1 and user_id = $2", [org, m2.id]));
    expect(await held(m2)).toBeNull();
    const notice = await asAdmin((q) => q<{ body: string }>("select body from public.notifications where organization_id = $1 and user_id = $2 and type = 'system' and title = 'התפקיד המותאם הוסר' order by created_at desc limit 1", [org, owner.id]));
    expect(notice.rows[0]?.body).toContain("לבדיקת בסיס");
    const audited = await asAdmin((q) => q("select 1 from public.audit_log where organization_id = $1 and entity_type = 'memberships' and changes::text like '%custom_role_id%'", [org]));
    expect(audited.rowCount).toBeGreaterThan(0);
    await asUser(owner.id, (q) => q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, m2.id]));
    await assign(m2, memberRole);
    await asUser(owner.id, (q) => q("select public.transfer_ownership($1, $2)", [org, admin.id]));
    expect((await asAdmin((q) => q<{ c: string | null }>("select custom_role_id as c from public.memberships where organization_id = $1 and user_id = $2", [org, admin.id]))).rows[0].c).toBeNull();
    await asUser(admin.id, (q) => q("select public.transfer_ownership($1, $2)", [org, owner.id]));
    // without the key: nothing new, the existing role still applies, and it can be removed
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"custom_roles\": false}' where organization_id = $1", [org]));
    try {
      expect((await pgError(makeRole("בלי חבילה", "member", {}))).hint).toBe("feature:custom_roles");
      expect((await pgError(assign(m1, memberRole))).hint).toBe("feature:custom_roles");
      expect(await visibleLeads(m2)).toEqual([leads.m2]);
      await assign(m2, null);
      await asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [memberRole]));
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"custom_roles\": true}' where organization_id = $1", [org]));
    }
  });

  it("another business sees no role and cannot use one; a support session is not narrowed", async () => {
    const id = await makeRole("סודי", "member", { lead: { view: "none" } });
    expect((await asUser(outsider.id, (q) => q("select id from public.custom_roles where organization_id = $1", [org]))).rowCount).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.custom_roles (organization_id, name, base_role) values ($1, 'x', 'member')", [org])))).code).toBe("42501");
    expect((await asUser(outsider.id, (q) => q("delete from public.custom_roles where id = $1", [id]))).rowCount).toBe(0);
    // a role of business A cannot be given in business B
    const member = await addMember(orgB, outsider.id, "member", "cr-b-member");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [orgB, member.id, id])))).code).toBe("42501");
    // the support session reads every lead as before
    const seen = await asMfaUser(staff.id, async (q) => (await q("select id from public.leads where organization_id = $1 and deleted_at is null", [org])).rowCount);
    expect(seen).toBe(6);
  });

  it("a role on leads leaves deals alone (objects are separate)", async () => {
    const pipe = await defaultPipeline(org);
    await asUser(m1.id, (q) => q(
      "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'ע', $2, $3, $4)", [org, pipe.pipelineId, pipe.stages[0].id, m1.id]));
    const id = await makeRole("לידים בלבד", "member", { lead: { view: "none" } });
    await assign(m1, id);
    const deals = (q: Query) => q("select id from public.deals where organization_id = $1", [org]);
    expect((await asUser(m1.id, deals)).rowCount).toBe(1);
    expect(await visibleLeads(m1)).toEqual([]);
    await assign(m1, null);
  });
  it.each(["lead", "contact", "company", "deal", "task"] as const)("every policy holds on %s (a manager-based role)", async (obj) => {
    const table = { lead: "leads", contact: "contacts", company: "companies", deal: "deals", task: "tasks" }[obj];
    const pipe = await defaultPipeline(org);
    const status = await defaultLeadStatus(org);
    const insertSql = (ownerParam: string, teamParam: string) => ({
      lead: `insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, '${status}', 'x', ${ownerParam}, ${teamParam}) returning id`,
      contact: `insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'x', ${ownerParam}, ${teamParam}) returning id`,
      company: `insert into public.companies (organization_id, name, owner_id, team_id) values ($1, 'x', ${ownerParam}, ${teamParam}) returning id`,
      deal: `insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'x', '${pipe.pipelineId}', '${pipe.stages[0].id}', ${ownerParam}, ${teamParam}) returning id`,
      task: `insert into public.tasks (organization_id, title, owner_id, team_id) values ($1, 'x', ${ownerParam}, ${teamParam}) returning id`,
    })[obj];
    // m2's record in team T (the manager reads and edits it by the built-in rule) and the manager's own record
    const theirs = await asAdmin(async (q) => (await q<{ id: string }>(insertSql("$2", "$3"), [org, m2.id, teamT])).rows[0].id);
    const mine = await asAdmin(async (q) => (await q<{ id: string }>(insertSql("$2", "$3"), [org, manager.id, teamT])).rows[0].id);
    const sees = (id: string) => asUser(manager.id, async (q) => (await q(`select id from public.${table} where id = $1`, [id])).rowCount);
    const edits = (id: string) => asUser(manager.id, async (q) => (await q(`update public.${table} set owner_id = owner_id where id = $1 returning id`, [id])).rowCount);
    expect([await sees(theirs), await edits(theirs)]).toEqual([1, 1]);

    const view = await makeRole(`צפייה ${obj}`, "manager", { [obj]: { view: "own" } });
    await assign(manager, view);
    expect([await sees(theirs), await sees(mine)]).toEqual([0, 1]);
    await assign(manager, null);

    const edit = await makeRole(`עריכה ${obj}`, "manager", { [obj]: { edit: "own" } });
    await assign(manager, edit);
    expect([await sees(theirs), await edits(theirs), await edits(mine)]).toEqual([1, 0, 1]);
    await assign(manager, null);

    // edit 'team' and no reassign: moving m2's record out of the team leaves the edit scope (the policy's check)
    const team = await makeRole(`צוות ${obj}`, "manager", { [obj]: { edit: "team", reassign: "none" } });
    await assign(manager, team);
    expect(await edits(theirs)).toBe(1);
    expect((await pgError(asUser(manager.id, (q) => q(`update public.${table} set team_id = $2 where id = $1`, [theirs, teamU])))).code).toBe("42501");
    await assign(manager, null);

    const create = await makeRole(`יצירה ${obj}`, "manager", { [obj]: { create: false } });
    await assign(manager, create);
    expect((await pgError(asUser(manager.id, (q) => q(insertSql("$2", "null"), [org, manager.id])))).code).toBe("42501");
    await assign(manager, null);
    await asUser(manager.id, (q) => q(insertSql("$2", "null"), [org, manager.id]));
    await asUser(owner.id, (q) => q("delete from public.custom_roles where id = any($1::uuid[])", [[view, edit, team, create]]));
  });
});
