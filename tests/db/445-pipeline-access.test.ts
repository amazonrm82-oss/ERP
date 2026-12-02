import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRM-04 (migration 021438, owner (589) ב): per pipeline, who sees its deals and who edits them. Restrictive policies on
 * deals: a pipeline with no rule is open as before; with rules, only the members they name see it, and only 'edit'
 * changes it. Owners, admins and support sessions are never narrowed, and a rule never gives more than the role.
 */
describe("pipeline permissions (PRM-04)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, viewer: U, outsider: U, staff: U;
  let org: string, orgB: string;
  let open: { pipelineId: string; stage: string };
  let closed: { pipelineId: string; stage: string };
  const deals: Record<string, string> = {};

  const visible = (user: U) =>
    asUser(user.id, async (q) =>
      (await q<{ id: string }>("select id from public.deals where organization_id = $1", [org])).rows.map((r) => r.id).sort());
  const rule = (subject: Record<string, unknown>, level: string, as: U = owner) =>
    asUser(as.id, async (q) => {
      const cols = Object.keys(subject);
      return (await q<{ id: string }>(
        `insert into public.pipeline_access (organization_id, pipeline_id, level, ${cols.join(", ")}) values ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(", ")}) returning id`,
        [org, closed.pipelineId, level, ...Object.values(subject)],
      )).rows[0].id;
    });
  const clearRules = () =>
    asAdmin(async (q) => {
      await q("delete from public.pipeline_access where organization_id = $1", [org]);
      await q("update public.pipelines set access_restricted = false where organization_id = $1", [org]);
    });

  beforeAll(async () => {
    owner = await createUser("pa-owner");
    org = await createOrg(owner.id, "עסק תהליכים");
    admin = await addMember(org, owner.id, "admin", "pa-admin");
    manager = await addMember(org, owner.id, "manager", "pa-manager");
    m1 = await addMember(org, owner.id, "member", "pa-m1");
    m2 = await addMember(org, owner.id, "member", "pa-m2");
    viewer = await addMember(org, owner.id, "viewer", "pa-viewer");
    outsider = await createUser("pa-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    staff = await createUser("pa-staff");
    const first = await defaultPipeline(org);
    open = { pipelineId: first.pipelineId, stage: first.stages[0].id };
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"granular_permissions\": true, \"custom_roles\": true}' where organization_id = $1", [org]);
      const p = (await q<{ id: string }>("insert into public.pipelines (organization_id, name, position) values ($1, 'סגור', 5) returning id", [org])).rows[0].id;
      const s = (await q<{ id: string }>("insert into public.stages (organization_id, pipeline_id, name, position) values ($1, $2, 'שלב', 0) returning id", [org, p])).rows[0].id;
      closed = { pipelineId: p, stage: s };
      const deal = async (key: string, ownerId: string, pipe: { pipelineId: string; stage: string }) => {
        deals[key] = (await q<{ id: string }>(
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, $2, $3, $4, $5) returning id",
          [org, key, pipe.pipelineId, pipe.stage, ownerId])).rows[0].id;
      };
      await deal("open-m1", m1.id, open);
      await deal("closed-m1", m1.id, closed);
      await deal("closed-m2", m2.id, closed);
      await q("insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 'שורה', 1, 100, false)", [org, deals["closed-m1"]]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]);
      await q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '2 hours')", [org]);
    });
    await asMfaUser(staff.id, (q) => q("select public.platform_open_support($1)", [org]));
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [staff.id]));
  });

  it("a pipeline with no rule is open as before", async () => {
    expect(await visible(m1)).toHaveLength(3);
    expect(await visible(viewer)).toHaveLength(3);
  });

  it("a restricted pipeline: unnamed members see none of it; 'view' reads only; 'edit' as the role allows", async () => {
    await rule({ subject_kind: "role", role: "member" }, "view");
    try {
      // the manager is named by no rule
      expect(await visible(manager)).toEqual([deals["open-m1"]]);
      expect(await visible(viewer)).toEqual([deals["open-m1"]]);
      // children follow: the deal's lines are hidden too
      expect((await asUser(manager.id, (q) => q("select id from public.deal_lines where deal_id = $1", [deals["closed-m1"]]))).rowCount).toBe(0);
      expect((await asUser(owner.id, (q) => q("select id from public.deal_lines where deal_id = $1", [deals["closed-m1"]]))).rowCount).toBe(1);
      // members read it, change nothing, add nothing and move nothing into it
      expect(await visible(m1)).toHaveLength(3);
      expect((await asUser(m1.id, (q) => q("update public.deals set name = 'x' where id = $1 returning id", [deals["closed-m1"]]))).rowCount).toBe(0);
      expect((await pgError(asUser(m1.id, (q) => q("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'חדש', $2, $3)", [org, closed.pipelineId, closed.stage]))))).toMatchObject({ code: "42501" });
      expect((await pgError(asUser(m1.id, (q) => q("update public.deals set pipeline_id = $2, stage_id = $3 where id = $1", [deals["open-m1"], closed.pipelineId, closed.stage]))))).toMatchObject({ code: "42501" });
      // a user rule with 'edit' lets m1 edit (their own, as the member role allows)
      await rule({ subject_kind: "user", user_id: m1.id }, "edit");
      expect((await asUser(m1.id, (q) => q("update public.deals set name = 'שלי' where id = $1 returning id", [deals["closed-m1"]]))).rowCount).toBe(1);
      // never more than the role: m1 still cannot edit m2's deal
      expect((await asUser(m1.id, (q) => q("update public.deals set name = 'x' where id = $1 returning id", [deals["closed-m2"]]))).rowCount).toBe(0);
      // the owner, an admin and a support session are never narrowed
      expect(await visible(owner)).toHaveLength(3);
      expect(await visible(admin)).toHaveLength(3);
      expect((await asMfaUser(staff.id, (q) => q("select id from public.deals where organization_id = $1", [org]))).rowCount).toBe(3);
    } finally {
      await clearRules();
    }
  });

  it("an 'edit' rule for a viewer gives no write, and a custom role can be named", async () => {
    await rule({ subject_kind: "role", role: "viewer" }, "edit");
    try {
      expect(await visible(viewer)).toHaveLength(3);
      expect((await asUser(viewer.id, (q) => q("update public.deals set name = 'x' where id = $1 returning id", [deals["closed-m2"]]))).rowCount).toBe(0);
      // m2 holds a custom role the rule names; m1 does not
      const role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role) values ($1, 'צוות סגור', 'member') returning id", [org])).rows[0].id);
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m2.id, role]));
      await rule({ subject_kind: "custom_role", custom_role_id: role }, "edit");
      expect(await visible(m2)).toHaveLength(3);
      expect(await visible(m1)).toEqual([deals["open-m1"]]);
      expect((await asUser(m2.id, (q) => q("update public.deals set name = 'שלי' where id = $1 returning id", [deals["closed-m2"]]))).rowCount).toBe(1);
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, m2.id]));
    } finally {
      await clearRules();
    }
  });

  it("who writes rules, the plan key and another business", async () => {
    for (const who of [manager, m1, viewer]) {
      expect((await pgError(rule({ subject_kind: "role", role: "member" }, "view", who))).code).toBe("42501");
    }
    const id = await rule({ subject_kind: "role", role: "member" }, "view", admin);
    expect((await pgError(rule({ subject_kind: "role", role: "member" }, "edit", admin))).code).toBe("23505");
    // without the key: nothing new, the rule still applies, and it can be removed
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"granular_permissions\": false}' where organization_id = $1", [org]));
    try {
      expect((await pgError(rule({ subject_kind: "role", role: "viewer" }, "view"))).hint).toBe("feature:granular_permissions");
      expect(await visible(manager)).toEqual([deals["open-m1"]]);
      // another business reads nothing and changes nothing
      expect((await asUser(outsider.id, (q) => q("select id from public.pipeline_access where organization_id = $1", [org]))).rowCount).toBe(0);
      expect((await asUser(outsider.id, (q) => q("delete from public.pipeline_access where id = $1", [id]))).rowCount).toBe(0);
      expect((await pgError(asUser(outsider.id, (q) => q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'member', 'edit')", [org, closed.pipelineId]))))).toMatchObject({ code: "42501" });
      expect((await asUser(owner.id, (q) => q("delete from public.pipeline_access where id = $1", [id]))).rowCount).toBe(1);
      // (review H2) removing the last rule leaves the pipeline closed until an owner or admin opens it, needing no key
      expect(await visible(manager)).toEqual([deals["open-m1"]]);
      expect(await visible(m1)).toEqual([deals["open-m1"]]);
      expect((await pgError(asUser(m1.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, closed.pipelineId]))))).toMatchObject({ code: "42501" });
      await asUser(admin.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, closed.pipelineId]));
      expect(await visible(manager)).toHaveLength(3);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"granular_permissions\": true}' where organization_id = $1", [org]));
      await clearRules();
    }
    // a rule of A cannot name B's pipeline
    const pipeB = await defaultPipeline(orgB);
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'member', 'edit')", [org, pipeB.pipelineId]))))).toMatchObject({ code: "23503" });
  });
  it("(review H2) the restricted mark survives losing its rules; a named custom role cannot be removed; nobody writes the mark", async () => {
    const extra = await addMember(org, owner.id, "member", "pa-extra");
    await rule({ subject_kind: "user", user_id: extra.id }, "edit");
    try {
      expect(await visible(extra)).toHaveLength(3);
      expect(await visible(m1)).toEqual([deals["open-m1"]]);
      // the named member leaves: the rule goes by cascade, the pipeline stays closed to every member
      await asUser(owner.id, (q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, extra.id]));
      expect(await asAdmin(async (q) => (await q("select id from public.pipeline_access where organization_id = $1", [org])).rowCount)).toBe(0);
      expect(await visible(m1)).toEqual([deals["open-m1"]]);
      expect(await visible(manager)).toEqual([deals["open-m1"]]);
      // a custom role a rule names is kept
      const role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role) values ($1, 'נבחר', 'member') returning id", [org])).rows[0].id);
      await rule({ subject_kind: "custom_role", custom_role_id: role }, "view");
      expect((await pgError(asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [role])))).hint).toBe("custom_role:in_pipeline_rule");
      // opening needs no rule left
      expect((await pgError(asUser(owner.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, closed.pipelineId])))).hint).toBe("pipeline_access:has_rules");
      // the mark is the server's
      expect((await pgError(asUser(owner.id, (q) => q("update public.pipelines set access_restricted = false where id = $1", [closed.pipelineId])))).code).toBe("42501");
      await asAdmin((q) => q("delete from public.pipeline_access where organization_id = $1", [org]));
      await asUser(owner.id, (q) => q("delete from public.custom_roles where id = $1", [role]));
    } finally {
      await clearRules();
    }
  });
});

/**
 * PRM-04: the pipeline rule is one set per statement, so a large board stays within test 371's bound. 30,000 deals in
 * three pipelines, one restricted; analyzed first.
 */
describe("pipeline permissions on a large business (PRM-04)", () => {
  let owner: U, member: U, manager: U;
  let org: string;
  const DEALS = 30000;
  const BOUND_MS = 3000;

  beforeAll(async () => {
    owner = await createUser("pas-owner");
    org = await createOrg(owner.id, "עסק גדול");
    member = await addMember(org, owner.id, "member", "pas-member");
    manager = await addMember(org, owner.id, "manager", "pas-manager");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"granular_permissions\": true}' where organization_id = $1", [org]);
      const pipes: string[] = [];
      const stages: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const p = (await q<{ id: string }>("insert into public.pipelines (organization_id, name, position) values ($1, $2, $3) returning id", [org, `ת${i}`, 10 + i])).rows[0].id;
        pipes.push(p);
        stages.push((await q<{ id: string }>("insert into public.stages (organization_id, pipeline_id, name, position) values ($1, $2, 'שלב', 0) returning id", [org, p])).rows[0].id);
      }
      await q("set local session_replication_role = replica");
      await q(
        `insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, created_at)
         select $1, 'עסקה ' || g, ($2::uuid[])[1 + g % 3], ($3::uuid[])[1 + g % 3], $4, now() - g * interval '1 minute'
           from generate_series(1, $5) g`,
        [org, pipes, stages, member.id, DEALS],
      );
      await q("set local session_replication_role = origin");
      await q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'member', 'view')", [org, pipes[0]]);
    });
    await asAdmin((q) => q("analyze public.deals, public.pipeline_access, public.memberships"));
  });

  it.each([
    ["member named with view", () => member, DEALS],
    ["manager not named", () => manager, DEALS - 10000],
  ])("%s: count and first page within the bound", async (name, who, expected) => {
    const time = async (sql: string) => {
      const started = Date.now();
      const rows = await asUser(who().id, async (q) => (await q<{ n: string }>(sql, [org])).rows, { aal: "aal1" });
      return { took: Date.now() - started, rows };
    };
    const count = await time("select count(*) as n from public.deals where organization_id = $1 and deleted_at is null");
    const page = await time("select id as n from public.deals where organization_id = $1 and deleted_at is null order by created_at desc, id desc limit 51");
    console.info(`PRM-04 ${name}: count ${count.took} ms, page ${page.took} ms`);
    expect(Number(count.rows[0].n)).toBe(expected);
    expect(count.took).toBeLessThan(BOUND_MS);
    expect(page.took).toBeLessThan(BOUND_MS);
  });
});
