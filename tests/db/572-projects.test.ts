import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * PRJ-01..PRJ-04 (owner (906) ב, (902) ב; migrations projects, project_card, time_entries): projects made from a won deal by
 * hand or automatically from a template, their timeline and progress, and time entries with a stopwatch. Both plan keys
 * are off in every plan, so each test business gets them through feature_overrides.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("projects and hours (PRJ-01..PRJ-04)", () => {
  let owner: U;
  let admin: U;
  let manager: U;
  let member: U;
  let other: U;
  let viewer: U;
  let org: string;
  let otherOwner: U;
  let otherOrg: string;
  let team: string;
  let pipe: { pipelineId: string; stages: { id: string; kind: string }[] };
  let wonStage: string;
  let openStage: string;
  let deal: string;
  let openDeal: string;
  let contact: string;
  let template: string;
  let doneStage: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true });

  beforeAll(async () => {
    owner = await createUser("prj-owner");
    org = await createOrg(owner.id, "עסק פרויקטים");
    admin = await addMember(org, owner.id, "admin", "prj-admin");
    manager = await addMember(org, owner.id, "manager", "prj-manager");
    member = await addMember(org, owner.id, "member", "prj-member");
    other = await addMember(org, owner.id, "member", "prj-other");
    viewer = await addMember(org, owner.id, "viewer", "prj-viewer");
    otherOwner = await createUser("prj-stranger");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], FEATURES]);
      // only own records are visible to members, so rights can be told apart
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'צוות ביצוע') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, manager.id, member.id]);
    });
    pipe = await defaultPipeline(org);
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    await asUser(member.id, async (q) => {
      contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'רונית') returning id", [org])).id;
      deal = (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, team_id) values ($1, 'שיפוץ מטבח', $2, $3, $4, $5) returning id", [org, pipe.pipelineId, wonStage, contact, team])).id;
      openDeal = (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה פתוחה', $2, $3) returning id", [org, pipe.pipelineId, openStage])).id;
    });
    template = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1", [org])).id);
    doneStage = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_stages where organization_id = $1 and kind = 'done'", [org])).id);
  });

  it("seeds four stages and one template for every new business; members read them, only owners and admins write", async () => {
    await asUser(member.id, async (q) => {
      expect(await count(q, "select 1 from public.project_stages where organization_id = $1", [org])).toBe(4);
      expect(await count(q, "select 1 from public.project_templates where organization_id = $1", [org])).toBe(1);
      expect(await count(q, "select 1 from public.project_stages where organization_id = $1", [otherOrg])).toBe(0);
    });
    for (const u of [member, manager, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.project_stages (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("insert into public.project_templates (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
      await asUser(u.id, async (q) => {
        expect((await q("update public.project_stages set name = 'נפרץ' where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("update public.project_templates set name = 'נפרץ' where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.project_stages where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.project_templates where organization_id = $1", [org])).rowCount).toBe(0);
      });
    }
    await asUser(admin.id, async (q) => {
      const t = await one<{ id: string }>(q, "insert into public.project_templates (organization_id, name, tasks) values ($1, 'תבנית של מנהל', $2) returning id",
        [org, JSON.stringify([{ title: "משימה", days: 1, owner: member.id, type: "todo" }])]);
      expect((await q("update public.project_templates set is_active = false where id = $1", [t.id])).rowCount).toBe(1);
      expect((await q("delete from public.project_templates where id = $1", [t.id])).rowCount).toBe(1);
      const s = await one<{ id: string }>(q, "insert into public.project_stages (organization_id, name, position) values ($1, 'שלב נוסף', 9) returning id", [org]);
      expect((await q("update public.project_stages set name = 'שלב אחר' where id = $1", [s.id])).rowCount).toBe(1);
      expect((await q("delete from public.project_stages where id = $1", [s.id])).rowCount).toBe(1);
    });
    // a bad task list, and a viewer as a task owner
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.project_templates (organization_id, name, tasks) values ($1, 'רע', '[{\"title\": \"x\", \"days\": 999, \"owner\": \"project\", \"type\": \"todo\"}]')", [org])))).code).toBe("23514");
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.project_templates (organization_id, name, tasks) values ($1, 'צופה', $2)", [org, JSON.stringify([{ title: "x", days: 1, owner: viewer.id, type: "todo" }])])))).hint).toBe("project_template:owner");
  });

  it("the plan key gates projects, templates and the module switch", async () => {
    // the trial's plan holds the key since (967) ג: the override takes it away
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"projects\": false}' where organization_id = $1", [org]));
    const e0 = await pgError(asUser(member.id, (q) => q("select public.project_create($1, 'בלי מפתח', $2)", [org, deal])));
    expect(e0.hint).toBe("feature:projects");
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.project_templates (organization_id, name) values ($1, 'בלי מפתח')", [org])))).hint).toBe("feature:projects");
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true)", [org])))).hint).toBe("feature:projects");
    // switching a template off never needs the key
    expect(await asUser(admin.id, async (q) => (await q("update public.project_templates set is_active = false where id = $1", [template])).rowCount)).toBe(1);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]);
      await q("update public.project_templates set is_active = true where id = $1", [template]);
    });
  });

  it("a project is made by hand from a won deal the person reads, with the template's tasks as the server", async () => {
    expect((await pgError(asUser(member.id, (q) => q("select public.project_create($1, null, $2, $3)", [org, openDeal, template])))).hint).toBe("project:deal_not_won");
    expect((await pgError(asUser(other.id, (q) => q("select public.project_create($1, null, $2, $3)", [org, deal, template])))).hint).toBe("project:link");
    expect((await pgError(asUser(viewer.id, (q) => q("select public.project_create($1, 'צופה', null)", [org])))).code).toBe("42501");
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, $3) as id", [org, deal, template])).id);
    const project = await asAdmin((q) => one<{ name: string; contact_id: string; owner_id: string; team_id: string; due_date: string; start_date: string; template_applied_at: string }>(q,
      "select name, contact_id, owner_id, team_id, due_date::text, start_date::text, template_applied_at::text from public.projects where id = $1", [id]));
    expect(project).toMatchObject({ name: "שיפוץ מטבח", contact_id: contact, owner_id: member.id, team_id: team });
    expect(project.template_applied_at).not.toBeNull();
    const tasks = await asAdmin((q) => q<{ title: string; owner_id: string; deal_id: string; created_by: string | null }>("select title, owner_id, deal_id, created_by from public.tasks where project_id = $1 order by due_at", [id]));
    expect(tasks.rows.map((t) => t.title)).toEqual(["שיחת פתיחה עם הלקוח", "תכנון העבודה", "בדיקה ומסירה ללקוח"]);
    expect(tasks.rows.every((t) => t.owner_id === member.id && t.deal_id === deal && t.created_by === null)).toBe(true);
    // the template is applied once only; a direct call is judged again
    expect((await pgError(asUser(member.id, (q) => q("select app.project_apply_template($1, $2, $3)", [org, id, template])))).hint).toBe("project:template_applied");
    expect((await pgError(asUser(other.id, (q) => q("select app.project_apply_template($1, $2, $3)", [org, id, template])))).code).toBe("42501");
    // progress counts every task, whatever the caller sees; the timeline starts with "created"
    await asUser(member.id, async (q) => {
      expect(await one(q, "select total, done from public.project_progress($1, $2)", [org, [id]])).toEqual({ total: 3, done: 0 });
      expect(await count(q, "select 1 from public.project_events where project_id = $1 and kind = 'created'", [id])).toBe(1);
    });
    await asUser(other.id, async (q) => {
      expect(await count(q, "select 1 from public.project_progress($1, $2)", [org, [id]])).toBe(0);
      expect(await count(q, "select 1 from public.project_events where project_id = $1", [id])).toBe(0);
    });
  });

  it("rights follow deals: read and edit by owner, team manager and admins; delete by managers and admins only", async () => {
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, team_id) values ($1, 'פרויקט של חבר', $2) returning id", [org, team])).id);
    await asUser(other.id, async (q) => {
      expect(await count(q, "select 1 from public.projects where id = $1", [id])).toBe(0);
      expect((await q("update public.projects set name = 'נפרץ' where id = $1", [id])).rowCount).toBe(0);
      expect((await q("delete from public.projects where id = $1", [id])).rowCount).toBe(0);
    });
    // a member cannot make a project for someone else
    expect((await pgError(asUser(other.id, (q) => q("insert into public.projects (organization_id, name, owner_id) values ($1, 'לאחר', $2)", [org, member.id])))).code).toBe("42501");
    await asUser(member.id, async (q) => {
      expect((await q("update public.projects set description = 'עדכון' where id = $1", [id])).rowCount).toBe(1);
      expect((await q("delete from public.projects where id = $1", [id])).rowCount).toBe(0);
    });
    await asUser(manager.id, async (q) => {
      expect(await count(q, "select 1 from public.projects where id = $1", [id])).toBe(1);
      expect((await q("update public.projects set description = 'מנהל' where id = $1", [id])).rowCount).toBe(1);
    });
    await asUser(viewer.id, async (q) => {
      expect((await q("update public.projects set name = 'צופה' where id = $1", [id])).rowCount).toBe(0);
    });
    // server-only columns
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set completed_at = now() where id = $1", [id])))).code).toBe("42501");
    // a person links only records they read
    const hidden = await asUser(other.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'סוד') returning id", [org])).id);
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set contact_id = $2 where id = $1", [id, hidden])))).hint).toBe("project:link");
    expect(await asUser(manager.id, async (q) => (await q("delete from public.projects where id = $1", [id])).rowCount)).toBe(1);
    const second = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'למחיקה') returning id", [org])).id);
    expect(await asUser(admin.id, async (q) => (await q("delete from public.projects where id = $1", [second])).rowCount)).toBe(1);
  });

  it("a done stage completes the project; the timeline keeps stage changes and done tasks; a stage in use stays", async () => {
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, 'שלבים', $2, $3) as id", [org, deal, template])).id);
    const task = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.tasks where project_id = $1 order by due_at limit 1", [id])).id);
    await asUser(member.id, async (q) => {
      await q("update public.tasks set status = 'done' where id = $1", [task]);
      await q("update public.projects set stage_id = $2 where id = $1", [id, doneStage]);
      expect((await one<{ c: boolean }>(q, "select completed_at is not null as c from public.projects where id = $1", [id])).c).toBe(true);
      expect((await q<{ kind: string }>("select kind from public.project_events where project_id = $1 order by created_at, kind", [id])).rows.map((r) => r.kind).sort())
        .toEqual(["completed", "created", "stage", "task_done"]);
      expect(await one(q, "select total, done from public.project_progress($1, $2)", [org, [id]])).toEqual({ total: 3, done: 1 });
    });
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.project_stages where id = $1", [doneStage])))).hint).toBe("project_stage:in_use");
    // a person links a task only to a project they read
    expect((await pgError(asUser(other.id, (q) => q("insert into public.tasks (organization_id, title, project_id) values ($1, 'x', $2)", [org, id])))).hint).toBe("task:project");
  });

  it("a deal that becomes won makes a project from an auto template while the module is on", async () => {
    await asUser(admin.id, async (q) => {
      await q("update public.project_templates set auto_on_won = true where id = $1", [template]);
    });
    const d = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'אוטומטי', $2, $3) returning id", [org, pipe.pipelineId, openStage])).id);
    // module off: nothing
    await asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [d, wonStage]));
    expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [d]))).toBe(0);
    await asUser(admin.id, (q) => q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [org]));
    const d2 = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'אוטומטי 2', $2, $3) returning id", [org, pipe.pipelineId, openStage])).id);
    await asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [d2, wonStage]));
    const made = await asAdmin((q) => q<{ id: string; owner_id: string; created_by: string | null }>("select id, owner_id, created_by from public.projects where deal_id = $1", [d2]));
    expect(made.rows).toHaveLength(1);
    expect(made.rows[0]).toMatchObject({ owner_id: member.id, created_by: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where project_id = $1", [made.rows[0].id]))).toBe(3);
    // moved out of won and back: still one project
    await asUser(member.id, async (q) => {
      await q("update public.deals set stage_id = $2 where id = $1", [d2, openStage]);
      await q("update public.deals set stage_id = $2 where id = $1", [d2, wonStage]);
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.projects where deal_id = $1", [d2]))).toBe(1);
    await asAdmin((q) => q("update public.project_templates set auto_on_won = false where id = $1", [template]));
  });

  it("another business sees and touches none of it", async () => {
    await asUser(otherOwner.id, async (q) => {
      for (const t of ["projects", "project_stages", "project_templates", "project_events", "time_entries"]) {
        expect(await count(q, `select 1 from public.${t} where organization_id = $1`, [org]), t).toBe(0);
      }
      expect(await count(q, "select 1 from public.project_progress($1, (select array_agg(id) from public.projects))", [org])).toBe(0);
    });
    expect((await pgError(asUser(otherOwner.id, (q) => q("select public.project_create($1, 'פולש')", [org])))).code).toBe("42501");
    // rows of the other business pointing at this one's records are refused (the link checks, else the composite FKs)
    const project = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.projects where organization_id = $1 limit 1", [org])).id);
    for (const [sql, params] of [
      ["insert into public.projects (organization_id, name, deal_id) values ($1, 'x', $2)", [otherOrg, deal]],
      ["insert into public.projects (organization_id, name, contact_id) values ($1, 'x', $2)", [otherOrg, contact]],
      ["insert into public.tasks (organization_id, title, project_id) values ($1, 'x', $2)", [otherOrg, project]],
      ["insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 5)", [otherOrg, otherOwner.id, project]],
      ["select public.project_create($1, 'x', $2)", [otherOrg, deal]],
    ] as [string, unknown[]][]) {
      expect(["P0001", "23503", "42501"], sql).toContain((await pgError(asUser(otherOwner.id, (q) => q(sql, params)))).code);
    }
    // and the server-side FK holds too, whoever writes
    expect((await pgError(asAdmin((q) => q("insert into public.projects (organization_id, name, deal_id) values ($1, 'x', $2)", [otherOrg, deal])))).code).toBe("23503");
    expect((await pgError(asAdmin((q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 5)", [otherOrg, otherOwner.id, project])))).code).toBe("23503");
  });

  it("time entries: a person writes their own; a team manager and admins see their people's; a stopwatch is counted by the database", async () => {
    const project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, team_id) values ($1, 'שעות', $2) returning id", [org, team])).id);
    const task = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, owner_id, project_id) values ($1, 'משימה עם שעות', $2, $3) returning id", [org, member.id, project])).id);
    const entry = await asUser(member.id, async (q) => (await one<{ id: string; project_id: string }>(q,
      "insert into public.time_entries (organization_id, user_id, task_id, minutes, description, billable) values ($1, $2, $3, 90, 'עבודה', true) returning id, project_id", [org, member.id, task])));
    // a task's entry names the task's project
    expect(entry.project_id).toBe(project);
    // someone else's entry: not written by a plain member; not seen by another member
    await asUser(other.id, async (q) => {
      expect(await count(q, "select 1 from public.time_entries where id = $1", [entry.id])).toBe(0);
      expect((await q("update public.time_entries set minutes = 1 where id = $1", [entry.id])).rowCount).toBe(0);
      expect((await q("delete from public.time_entries where id = $1", [entry.id])).rowCount).toBe(0);
    });
    // the team's manager and an admin see it and may correct it
    for (const u of [manager, admin]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.time_entries where id = $1", [entry.id])).toBe(1);
        expect((await q("update public.time_entries set minutes = 95 where id = $1", [entry.id])).rowCount).toBe(1);
      });
    }
    // a manager of no team of the person sees nothing of another's entries
    const otherEntry = await asUser(other.id, async (q) => {
      const p = await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'של אחר') returning id", [org]);
      return (await one<{ id: string }>(q, "insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 30) returning id", [org, other.id, p.id])).id;
    });
    const otherProject = await asAdmin(async (q) => (await one<{ project_id: string }>(q, "select project_id from public.time_entries where id = $1", [otherEntry])).project_id);
    expect((await pgError(asUser(other.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 10)", [org, member.id, otherProject])))).code).toBe("42501");
    await asUser(manager.id, async (q) => {
      expect(await count(q, "select 1 from public.time_entries where id = $1", [otherEntry])).toBe(0);
      expect((await q("delete from public.time_entries where id = $1", [otherEntry])).rowCount).toBe(0);
    });
    // a viewer writes nothing; a project the writer cannot read is refused
    expect((await pgError(asUser(viewer.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 10)", [org, viewer.id, project])))).code).toMatch(/42501|P0001/);
    expect((await pgError(asUser(other.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 10)", [org, other.id, project])))).hint).toBe("time_entry:link");
    // the stopwatch: started at the server's now, one at a time, stopped with the database's minutes
    const running = await asUser(member.id, async (q) => (await one<{ id: string; minutes: number | null }>(q,
      "insert into public.time_entries (organization_id, user_id, project_id, running_since) values ($1, $2, $3, now() - interval '5 days') returning id, minutes", [org, member.id, project])));
    expect(running.minutes).toBeNull();
    expect((await pgError(asUser(member.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, running_since) values ($1, $2, $3, now())", [org, member.id, project])))).code).toBe("23505");
    expect((await pgError(asUser(member.id, (q) => q("update public.time_entries set running_since = now() - interval '1 hour' where id = $1", [running.id])))).hint).toBe("time_entry:running");
    await asAdmin((q) => q("update public.time_entries set running_since = now() - interval '61 minutes' where id = $1", [running.id]));
    expect(await asUser(member.id, async (q) => (await one<{ m: number }>(q, "select public.time_entry_stop($1, $2) as m", [org, running.id])).m)).toBe(62);
    // the key gates every write but a delete
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"projects\": true, \"time_tracking\": false}' where organization_id = $1", [org]));
    expect((await pgError(asUser(member.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 10)", [org, member.id, project])))).hint).toBe("feature:time_tracking");
    expect(await asUser(member.id, async (q) => (await q("delete from public.time_entries where id = $1", [running.id])).rowCount)).toBe(1);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
  });
});
