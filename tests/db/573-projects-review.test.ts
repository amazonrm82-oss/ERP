import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * Review fixes of PRJ-01..PRJ-04 (migrations projects_purge_links, projects_review, projects_erase): purging a deal keeps
 * its project's tasks and hours (M1), no automatic project for imported or sample deals (M3), PRM-03 / PRM-04 narrowing
 * of a project's deal (M4), a person's erasure reaches a deleted project's audit entries (M5), the task's project on
 * time entries (L2), a manager never reaches an owner's or admin's hours (L3), a done task's event keeps its id only
 * (L4), a sub-task follows its parent's project (L5), the template's tasks link only records the caller reads (L6), a
 * stage's kind moves completed_at (L8) and the stages' order in one call (L1).
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("projects review fixes", () => {
  let owner: U;
  let admin: U;
  let manager: U;
  let member: U;
  let other: U;
  let org: string;
  let team: string;
  let pipe: { pipelineId: string; stages: { id: string; kind: string }[] };
  let wonStage: string;
  let openStage: string;
  let template: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true, granular_permissions: true, custom_roles: true, record_sharing: true });

  const wonDeal = (u: U, name: string, extra: Record<string, unknown> = {}) =>
    asUser(u.id, async (q) => {
      const cols = ["organization_id", "name", "pipeline_id", "stage_id", ...Object.keys(extra)];
      const vals = [org, name, pipe.pipelineId, wonStage, ...Object.values(extra)];
      return (await one<{ id: string }>(q, `insert into public.deals (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals)).id;
    });

  beforeAll(async () => {
    owner = await createUser("prv-owner");
    org = await createOrg(owner.id, "עסק בדיקת פרויקטים");
    admin = await addMember(org, owner.id, "admin", "prv-admin");
    manager = await addMember(org, owner.id, "manager", "prv-manager");
    member = await addMember(org, owner.id, "member", "prv-member");
    other = await addMember(org, owner.id, "member", "prv-other");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false), ($1, $2, $5, false)",
        [org, team, manager.id, member.id, admin.id]);
    });
    pipe = await defaultPipeline(org);
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    template = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1", [org])).id);
  });

  it("M1: purging the deal keeps the project's tasks and their hours", async () => {
    const deal = await wonDeal(member, "לניקוי");
    const project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, $3) as id", [org, deal, template])).id);
    const task = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.tasks where project_id = $1 order by due_at limit 1", [project])).id);
    await asUser(member.id, (q) => q("insert into public.time_entries (organization_id, user_id, task_id, minutes) values ($1, $2, $3, 30)", [org, member.id, task]));
    // a plain task of the deal alone still goes with it
    const plain = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, deal_id) values ($1, 'רגילה', $2) returning id", [org, deal])).id);
    await asAdmin((q) => q("delete from public.deals where id = $1", [deal]));
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.tasks where project_id = $1 and deal_id is null", [project])).toBe(3);
      expect(await count(q, "select 1 from public.time_entries where task_id = $1", [task])).toBe(1);
      expect(await count(q, "select 1 from public.tasks where id = $1", [plain])).toBe(0);
      expect(await count(q, "select 1 from public.projects where id = $1 and deal_id is null", [project])).toBe(1);
    });
  });

  it("M3: no automatic project for an imported deal, a deal inserted by sample data or an automation, or a sample deal", async () => {
    await asUser(admin.id, async (q) => {
      await q("update public.project_templates set auto_on_won = true where id = $1", [template]);
      await q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [org]);
    });
    try {
      // control: a person's won deal opens one
      const made = await wonDeal(member, "רגיל");
      expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [made]))).toBe(1);
      // an import's own insert
      const imported = await asUser(admin.id, async (q) => {
        const job = await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'deal', 'deals.csv', 'skip') returning id", [org]);
        return (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, import_job_id) values ($1, 'מיובא', $2, $3, $4) returning id",
          [org, pipe.pipelineId, wonStage, job.id])).id;
      });
      expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [imported]))).toBe(0);
      // inserted while app.automation_running is on (sample data inserts so)
      const quiet = await asUser(member.id, async (q) => {
        await q("select set_config('app.automation_running', 'on', true)");
        return (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'דוגמה', $2, $3) returning id", [org, pipe.pipelineId, wonStage])).id;
      });
      expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [quiet]))).toBe(0);
      // a noted sample deal moved into won later by a person
      const sample = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'דוגמה 2', $2, $3) returning id", [org, pipe.pipelineId, openStage])).id);
      await asAdmin((q) => q("insert into app.sample_records (organization_id, deal_id, snapshot) values ($1, $2, '{}')", [org, sample]));
      await asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [sample, wonStage]));
      expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [sample]))).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.project_templates set auto_on_won = false where id = $1", [template]));
    }
  });

  it("M4: a project follows its deal's custom-role and pipeline narrowing, not plain record visibility", async () => {
    // the deal is other's; member owns the project: plain visibility ('own') does not hide the project from its owner
    const deal = await wonDeal(other, "של אחר");
    const project = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'פרויקט', $2, $3) returning id", [org, deal, member.id])).id);
    await asUser(member.id, async (q) => {
      expect(await count(q, "select 1 from public.deals where id = $1", [deal])).toBe(0);
      expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(1);
    });
    // a custom role whose deal view is none hides it, its timeline and its progress
    const role = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'בלי עסקאות', 'member', $2, '{}') returning id",
        [org, JSON.stringify({ deal: { view: "none" } })])).id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, member.id, role]));
    const free = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'בלי עסקה') returning id", [org])).id);
    await asUser(member.id, async (q) => {
      expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(0);
      expect(await count(q, "select 1 from public.project_events where project_id = $1", [project])).toBe(0);
      expect(await count(q, "select 1 from public.project_progress($1, $2)", [org, [project]])).toBe(0);
      expect((await q("update public.projects set description = 'x' where id = $1", [project])).rowCount).toBe(0);
      expect((await q("delete from public.projects where id = $1", [project])).rowCount).toBe(0);
      // a project without a deal is not narrowed
      expect(await count(q, "select 1 from public.projects where id = $1", [free])).toBe(1);
    });
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, member.id]));
    // a pipeline restricted to another member hides the deal's project from an unnamed member
    await asUser(owner.id, (q) =>
      q("insert into public.pipeline_access (organization_id, pipeline_id, level, subject_kind, user_id) values ($1, $2, 'view', 'user', $3)", [org, pipe.pipelineId, other.id]));
    try {
      await asUser(member.id, async (q) => {
        expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(0);
        expect(await count(q, "select 1 from public.projects where id = $1", [free])).toBe(1);
      });
      // owners and admins are never narrowed
      await asUser(admin.id, async (q) => expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(1));
      // a 'view' rule: the team manager reads the deal's project but neither changes nor deletes it
      const teamProject = await asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, deal_id, owner_id, team_id) values ($1, 'צוות', $2, $3, $4) returning id", [org, deal, member.id, team])).id);
      await asUser(owner.id, (q) =>
        q("insert into public.pipeline_access (organization_id, pipeline_id, level, subject_kind, user_id) values ($1, $2, 'view', 'user', $3)", [org, pipe.pipelineId, manager.id]));
      await asUser(manager.id, async (q) => {
        expect(await count(q, "select 1 from public.projects where id = $1", [teamProject])).toBe(1);
        expect((await q("update public.projects set description = 'x' where id = $1", [teamProject])).rowCount).toBe(0);
        expect((await q("delete from public.projects where id = $1", [teamProject])).rowCount).toBe(0);
      });
      // delta 2: nor makes a new project on a deal of that pipeline that the manager reads
      const teamDeal = await asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'של הצוות', $2, $3, $4, $5) returning id",
          [org, pipe.pipelineId, wonStage, member.id, team])).id);
      await asUser(manager.id, async (q) => expect(await count(q, "select 1 from public.deals where id = $1", [teamDeal])).toBe(1));
      expect((await pgError(asUser(manager.id, (q) =>
        q("insert into public.projects (organization_id, name, deal_id, team_id) values ($1, 'חדש', $2, $3)", [org, teamDeal, team])))).code).toBe("42501");
      await asUser(owner.id, (q) => q("update public.pipeline_access set level = 'edit' where organization_id = $1 and user_id = $2", [org, manager.id]));
      await asUser(manager.id, async (q) => {
        expect((await q("update public.projects set description = 'x' where id = $1", [teamProject])).rowCount).toBe(1);
        expect((await q("delete from public.projects where id = $1", [teamProject])).rowCount).toBe(1);
      });
    } finally {
      await asAdmin(async (q) => {
        await q("delete from public.pipeline_access where organization_id = $1", [org]);
        await q("update public.pipelines set access_restricted = false where organization_id = $1", [org]);
      });
    }
    await asUser(member.id, async (q) => expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(1));
  });

  it("M5: the erasure of a purged contact erases the audit entries of its deleted project", async () => {
    const contact = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'ישראלה') returning id", [org])).id);
    const project = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id) values ($1, 'פרויקט ישראלה', $2) returning id", [org, contact])).id);
    await asAdmin(async (q) => {
      await q("delete from public.projects where id = $1", [project]);
      await q("delete from public.contacts where id = $1", [contact]);
      await q("select app.audit_erase_core($1, 'contacts', $2, null)", [org, contact]);
      const rows = await q<{ erased: boolean }>("select changes = '{\"erased\": true}'::jsonb as erased from public.audit_log where entity_type = 'projects' and entity_id = $1", [project]);
      expect(rows.rows.length).toBeGreaterThan(0);
      expect(rows.rows.every((r) => r.erased)).toBe(true);
    });
  });

  it("L2 and L5: a task's project on its sub-tasks and hours; a different project is refused", async () => {
    const [p1, p2] = await asUser(member.id, async (q) => [
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'א') returning id", [org])).id,
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'ב') returning id", [org])).id,
    ]);
    const parent = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'ראשית', $2) returning id", [org, p1])).id);
    const sub = await asUser(member.id, async (q) =>
      (await one<{ id: string; project_id: string }>(q, "insert into public.tasks (organization_id, title, parent_task_id) values ($1, 'משנה', $2) returning id, project_id", [org, parent])));
    expect(sub.project_id).toBe(p1);
    expect((await pgError(asUser(member.id, (q) => q("update public.tasks set project_id = $2 where id = $1", [sub.id, p2])))).hint).toBe("task:subtask_project");
    expect((await pgError(asUser(member.id, (q) => q("insert into public.tasks (organization_id, title, parent_task_id, project_id) values ($1, 'x', $2, $3)", [org, parent, p2])))).hint).toBe("task:subtask_project");
    // hours: an explicit other project is refused; the task's project is taken
    expect((await pgError(asUser(member.id, (q) =>
      q("insert into public.time_entries (organization_id, user_id, task_id, project_id, minutes) values ($1, $2, $3, $4, 10)", [org, member.id, sub.id, p2])))).hint).toBe("time_entry:project");
    const entry = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, task_id, minutes) values ($1, $2, $3, 10) returning id", [org, member.id, sub.id])).id);
    // the parent moves: its sub-task and the hours on it follow
    await asUser(member.id, (q) => q("update public.tasks set project_id = $2 where id = $1", [parent, p2]));
    await asAdmin(async (q) => {
      expect((await one<{ project_id: string }>(q, "select project_id from public.tasks where id = $1", [sub.id])).project_id).toBe(p2);
      expect((await one<{ project_id: string }>(q, "select project_id from public.time_entries where id = $1", [entry])).project_id).toBe(p2);
    });
  });

  it("L3: a team manager never reaches an owner's or an admin's hours", async () => {
    const project = await asUser(admin.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'של מנהל מערכת') returning id", [org])).id);
    const entry = await asUser(admin.id, async (q) => (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 20) returning id", [org, admin.id, project])).id);
    const memberProject = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, team_id) values ($1, 'של חבר', $2) returning id", [org, team])).id);
    const memberEntry = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 20) returning id", [org, member.id, memberProject])).id);
    await asUser(manager.id, async (q) => {
      expect(await count(q, "select 1 from public.time_entries where id = $1", [entry])).toBe(0);
      expect(await count(q, "select 1 from public.time_entries where id = $1", [memberEntry])).toBe(1);
    });
  });

  it("L4: a done task's event keeps the task id only", async () => {
    const project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'אירועים') returning id", [org])).id);
    const task = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'כותרת פרטית', $2) returning id", [org, project])).id);
    await asUser(member.id, (q) => q("update public.tasks set status = 'done' where id = $1", [task]));
    const event = await asAdmin((q) => one<{ detail: Record<string, unknown> }>(q, "select detail from public.project_events where project_id = $1 and kind = 'task_done'", [project]));
    expect(event.detail).toEqual({ task_id: task });
  });

  it("L6: a template's tasks are written only when the caller reads the project's contact; project_create drops a hidden contact", async () => {
    const hidden = await asUser(other.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'נסתר') returning id", [org])).id);
    const project = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id, owner_id) values ($1, 'עם איש קשר נסתר', $2, $3) returning id", [org, hidden, member.id])).id);
    expect((await pgError(asUser(member.id, (q) => q("select app.project_apply_template($1, $2, $3)", [org, project, template])))).code).toBe("42501");
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where project_id = $1", [project]))).toBe(0);
    // a won deal of member's with other's contact: the project is made without the contact
    const deal = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'עם נסתר', $2, $3, $4, $5) returning id",
        [org, pipe.pipelineId, wonStage, member.id, hidden])).id);
    const made = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, $3) as id", [org, deal, template])).id);
    expect(await asAdmin((q) => one<{ contact_id: string | null }>(q, "select contact_id from public.projects where id = $1", [made]))).toEqual({ contact_id: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where project_id = $1", [made]))).toBe(3);
  });

  it("L8 and L1: a stage's kind moves completed_at; the stages' order is saved in one call by owners and admins", async () => {
    const stage = await asUser(admin.id, async (q) => (await one<{ id: string }>(q, "insert into public.project_stages (organization_id, name, position) values ($1, 'שלב בדיקה', 20) returning id", [org])).id);
    const project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, stage_id) values ($1, 'שלב', $2) returning id", [org, stage])).id);
    await asUser(admin.id, (q) => q("update public.project_stages set kind = 'done' where id = $1", [stage]));
    expect((await asAdmin((q) => one<{ c: boolean }>(q, "select completed_at is not null as c from public.projects where id = $1", [project]))).c).toBe(true);
    await asUser(admin.id, (q) => q("update public.project_stages set kind = 'open' where id = $1", [stage]));
    expect((await asAdmin((q) => one<{ c: boolean }>(q, "select completed_at is null as c from public.projects where id = $1", [project]))).c).toBe(true);
    const kinds = await asAdmin((q) => q<{ kind: string }>("select kind from public.project_events where project_id = $1 order by created_at", [project]));
    expect(kinds.rows.map((r) => r.kind)).toEqual(["created", "completed", "reopened"]);
    const ids = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.project_stages where organization_id = $1 order by position, name", [org])).rows.map((r) => r.id));
    const reversed = [...ids].reverse();
    expect((await pgError(asUser(member.id, (q) => q("select public.reorder_positions('project_stages', $1, $2)", [org, reversed])))).code).toBe("42501");
    await asUser(admin.id, (q) => q("select public.reorder_positions('project_stages', $1, $2)", [org, reversed]));
    const after = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.project_stages where organization_id = $1 order by position", [org])).rows.map((r) => r.id));
    expect(after).toEqual(reversed);
  });

  it("delta 1 and 5: deleting a project keeps its tasks (sub-tasks reached first too) and the hours on them", async () => {
    const project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'למחיקה') returning id", [org])).id);
    const parent = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'ראשית', $2) returning id", [org, project])).id);
    const sub = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, parent_task_id) values ($1, 'משנה', $2) returning id", [org, parent])).id);
    // the parent's row is updated after the sub-task's, so its heap tuple comes later
    await asUser(member.id, (q) => q("update public.tasks set due_at = now() + interval '1 day' where id = $1", [parent]));
    const loose = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title) values ($1, 'בלי פרויקט') returning id", [org])).id);
    const [onSub, onLoose, projectOnly] = await asUser(member.id, async (q) => [
      (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, task_id, minutes) values ($1, $2, $3, 15) returning id", [org, member.id, sub])).id,
      // delta 3: a task with no project keeps the project the entry names
      (await one<{ id: string; project_id: string }>(q, "insert into public.time_entries (organization_id, user_id, task_id, project_id, minutes) values ($1, $2, $3, $4, 15) returning id, project_id",
        [org, member.id, loose, project])),
      (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 15) returning id", [org, member.id, project])).id,
    ]);
    expect((onLoose as { project_id: string }).project_id).toBe(project);
    expect(await asUser(manager.id, async (q) => (await q("delete from public.projects where id = $1", [project])).rowCount)).toBe(0);
    // RVW-244 (_review_1227_project_hours.sql): hours logged on the project itself keep it from being deleted
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.projects where id = $1", [project])))).hint).toBe("project:has_hours");
    expect(await asAdmin((q) => count(q, "select 1 from public.time_entries where id = $1", [projectOnly]))).toBe(1);
    await asUser(member.id, (q) => q("delete from public.time_entries where id = $1", [projectOnly]));
    expect(await asUser(admin.id, async (q) => (await q("delete from public.projects where id = $1", [project])).rowCount)).toBe(1);
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.tasks where id = any($1) and project_id is null", [[parent, sub]])).toBe(2);
      expect(await count(q, "select 1 from public.time_entries where id = any($1) and project_id is null", [[onSub, (onLoose as { id: string }).id]])).toBe(2);
    });
    // and the FK's own set-null on a sub-task reached first is not refused
    const p2 = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'שני') returning id", [org])).id);
    const parent2 = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'ראשית 2', $2) returning id", [org, p2])).id);
    await asUser(member.id, (q) => q("insert into public.tasks (organization_id, title, parent_task_id) values ($1, 'משנה 2', $2)", [org, parent2]));
    await asUser(member.id, (q) => q("update public.tasks set due_at = now() + interval '1 day' where id = $1", [parent2]));
    await asAdmin(async (q) => {
      // the scenario holds: the parent's row comes after the sub-task's in the heap
      expect((await one<{ later: boolean }>(q,
        "select (select ctid from public.tasks where id = $1) > (select ctid from public.tasks where parent_task_id = $1) as later", [parent2])).later).toBe(true);
      await q("alter table public.projects disable trigger projects_release_tasks");
      try {
        expect((await q("delete from public.projects where id = $1", [p2])).rowCount).toBe(1);
      } finally {
        await q("alter table public.projects enable trigger projects_release_tasks");
      }
    });
  });

  it("delta 4: a live share of the project's contact counts as reading it for the template's tasks", async () => {
    const shared = await asUser(other.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'משותף') returning id", [org])).id);
    const project = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id, owner_id) values ($1, 'עם שיתוף', $2, $3) returning id", [org, shared, member.id])).id);
    expect((await pgError(asUser(member.id, (q) => q("select app.project_apply_template($1, $2, $3)", [org, project, template])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, contact_id, user_id, level) values ($1, $2, $3, 'view')", [org, shared, member.id]));
    expect(await asUser(member.id, async (q) => (await one<{ n: number }>(q, "select app.project_apply_template($1, $2, $3) as n", [org, project, template])).n)).toBe(3);
  });
});
