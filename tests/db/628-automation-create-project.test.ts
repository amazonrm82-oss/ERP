import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

/**
 * AUT-02 (rest), migration automation_create_project: the automation step create_project makes a project on the deal or the
 * contact a rule runs on, plain or from a project template through the template path a won deal's automatic project uses
 * (app.project_apply_template_core); the record's owner, else the step's fallback, else none with a warning; once per rule
 * and record while that project exists (app.automation_projects, never the run log); a deal rule only for a won deal
 * without a project (as the manual path); refused without the projects key, with the module off, in a business that cannot
 * write, and for a template of another business (the step fails; an automatic run plans an AUT-06 retry).
 */
type U = { id: string; email: string };
type Step = { action: string; status: string; error?: string; warning?: string; project_id?: string };
type Project = {
  id: string;
  name: string;
  deal_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  template_id: string | null;
  template_applied: boolean;
  created_by: string | null;
  due_days: number | null;
};

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("automations create a project (AUT-02)", () => {
  let owner: U, member: U, viewer: U, stranger: U;
  let org: string, otherOrg: string;
  let pipe: { pipelineId: string; stages: { id: string; kind: string }[] };
  let openStage: string;
  let wonStage: string;
  let company: string, contact: string, deal: string, team: string;
  let template: string, foreignTemplate: string, offTemplate: string;
  let n = 0;

  const FEATURES = JSON.stringify({ projects: true });
  const features = (o: string, value: string) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [o, value]));

  const rule = (entity: string, actions: Array<Record<string, unknown>>) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
           values ($1, 'פרויקט אוטומטי', $2, 'created', '{}', '[]', $3, false) returning id`,
          [org, entity, JSON.stringify(actions)],
        )
      ).id,
    );
  // a person runs the rule now (a manual run: never counted, never retried)
  const runNow = async (ruleId: string, record: string) => {
    await asUser(owner.id, (q) => q("select public.run_automation_now($1, $2)", [ruleId, record]));
    return asAdmin(async (q) =>
      (await q<{ steps: Step[] }>("select steps from public.automation_runs where automation_id = $1 order by created_at desc, id desc limit 1", [ruleId]))
        .rows[0].steps,
    );
  };
  // the engine itself, as the cron runs it (no session): one automatic run with its own key
  const runAuto = async (ruleId: string, record: string) =>
    asAdmin(async (q) => {
      await q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [ruleId, record, `event:aut02-project-${++n}`]);
      return one<{ status: string; steps: Step[]; next_retry_at: string | null }>(
        q,
        "select status, steps, next_retry_at from public.automation_runs where automation_id = $1 order by created_at desc, id desc limit 1",
        [ruleId],
      );
    });
  // a won deal of the business, with no project yet
  const wonDeal = (name: string) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, $2, $3, $4, $5, $6) returning id", [
          org,
          name,
          pipe.pipelineId,
          wonStage,
          contact,
          member.id,
        ])
      ).id,
    );
  const projectsOf = (column: "deal_id" | "contact_id", id: string) =>
    asAdmin(async (q) =>
      (
        await q<Project>(
          `select id, name, deal_id, contact_id, company_id, owner_id, team_id, template_id, template_applied_at is not null as template_applied,
                  created_by, (due_date - start_date) as due_days
             from public.projects where ${column} = $1 order by created_at, id`,
          [id],
        )
      ).rows,
    );

  beforeAll(async () => {
    owner = await createUser("aprj-owner");
    org = await createOrg(owner.id, "עסק פרויקטים אוטומטיים");
    member = await addMember(org, owner.id, "member", "aprj-member");
    viewer = await addMember(org, owner.id, "viewer", "aprj-viewer");
    stranger = await createUser("aprj-stranger");
    otherOrg = await createOrg(stranger.id, "עסק אחר");
    await features(org, FEATURES);
    await features(otherOrg, FEATURES);
    pipe = await defaultPipeline(org);
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    await asAdmin(async (q) => {
      await q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [org]);
      team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'צוות ביצוע') returning id", [org])).id;
      company = (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברת הלקוח') returning id", [org])).id;
      contact = (
        await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, company_id, owner_id) values ($1, 'רונית', 'לוי', $2, $3) returning id", [
          org,
          company,
          member.id,
        ])
      ).id;
      deal = (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, company_id, owner_id, team_id) values ($1, 'שיפוץ מטבח', $2, $3, $4, $5, $6, $7) returning id",
          [org, pipe.pipelineId, wonStage, contact, company, member.id, team],
        )
      ).id;
      // the seeded DRAFT template (three tasks), given a due date
      template = (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1 order by created_at, id limit 1", [org])).id;
      await q("update public.project_templates set due_days = 30 where id = $1", [template]);
      offTemplate = (
        await one<{ id: string }>(q, "insert into public.project_templates (organization_id, name, is_active) values ($1, 'תבנית כבויה', false) returning id", [org])
      ).id;
      foreignTemplate = (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1 order by created_at, id limit 1", [otherOrg])).id;
    });
  });

  it("a deal rule makes the project from a template through the template path, as the server", async () => {
    const id = await rule("deal", [{ type: "create_project", template_id: template }]);
    const steps = await runNow(id, deal);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ action: "create_project", status: "ok" });
    expect(steps[0].warning).toBeUndefined();
    const made = await projectsOf("deal_id", deal);
    expect(made).toHaveLength(1);
    expect(steps[0].project_id).toBe(made[0].id);
    expect(made[0]).toMatchObject({
      name: "שיפוץ מטבח",
      deal_id: deal,
      contact_id: contact,
      company_id: company,
      owner_id: member.id,
      team_id: team,
      template_id: template,
      template_applied: true,
      // written as the server, though a person pressed "run now"
      created_by: null,
      due_days: 30,
    });
    // the template's tasks, by app.project_apply_template_core
    const tasks = await asAdmin((q) => q<{ project_id: string; deal_id: string }>("select project_id, deal_id from public.tasks where project_id = $1", [made[0].id]));
    expect(tasks.rows.length).toBe(3);
    expect(tasks.rows.every((t) => t.deal_id === deal)).toBe(true);
  });

  it("once per rule and record while that project exists, also after the run log is gone; removing it frees the record", async () => {
    const id = await rule("contact", [{ type: "create_project", name: "פרויקט: {{name}}" }]);
    const first = await runNow(id, contact);
    expect(first[0]).toMatchObject({ status: "ok" });
    expect(first[0].warning).toBeUndefined();
    const named = () => projectsOf("contact_id", contact).then((list) => list.filter((p) => p.name === "פרויקט: רונית לוי"));
    expect(await named()).toHaveLength(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_projects where automation_id = $1 and entity_id = $2", [id, contact]))).toBe(1);
    const second = await runNow(id, contact);
    expect(second[0]).toMatchObject({ action: "create_project", status: "ok", warning: "a project from this rule already exists for this record" });
    expect(second[0].project_id).toBeUndefined();
    // the run log is purged after 90 days: the mark does not depend on it
    await asAdmin((q) => q("delete from public.automation_runs where automation_id = $1", [id]));
    expect((await runNow(id, contact))[0].warning).toBe("a project from this rule already exists for this record");
    expect(await named()).toHaveLength(1);
    // another rule on the same record makes its own
    const other = await rule("contact", [{ type: "create_project", name: "שני" }]);
    expect((await runNow(other, contact))[0].warning).toBeUndefined();
    // the project removed: the mark goes with it and the rule may make a new one
    const gone = (await named())[0];
    expect(gone).toMatchObject({ template_id: null, template_applied: false });
    await asAdmin((q) => q("delete from public.projects where id = $1", [gone.id]));
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_projects where project_id = $1", [gone.id]))).toBe(0);
    expect((await runNow(id, contact))[0].warning).toBeUndefined();
    expect(await named()).toHaveLength(1);
  });

  it("a deal rule makes a project only for a won deal that has none, as the manual path", async () => {
    const id = await rule("deal", [{ type: "create_project", name: "עסקה: {{name}}" }]);
    const open = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'פתוחה', $2, $3, $4) returning id", [
          org,
          pipe.pipelineId,
          openStage,
          member.id,
        ])
      ).id,
    );
    expect((await runNow(id, open))[0]).toMatchObject({ status: "ok", warning: "the deal is not won, no project was made" });
    expect(await projectsOf("deal_id", open)).toHaveLength(0);
    // a deal that already has a project (of any source: by hand here) gets no second one
    const held = await wonDeal("עם פרויקט");
    await asAdmin((q) => q("insert into public.projects (organization_id, name, deal_id) values ($1, 'ידני', $2)", [org, held]));
    expect((await runNow(id, held))[0]).toMatchObject({ status: "ok", warning: "the deal already has a project" });
    expect(await projectsOf("deal_id", held)).toHaveLength(1);
    // neither is a failure, so an automatic run is not retried
    const auto = await runAuto(id, open);
    expect(auto.status).toBe("success");
    expect(auto.next_retry_at).toBeNull();
  });

  it("a contact rule makes a plain project named by the contact, with its company", async () => {
    const id = await rule("contact", [{ type: "create_project" }]);
    const steps = await runNow(id, contact);
    expect(steps[0]).toMatchObject({ action: "create_project", status: "ok" });
    const made = (await projectsOf("contact_id", contact)).filter((p) => p.name === "רונית לוי");
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ name: "רונית לוי", contact_id: contact, company_id: company, owner_id: member.id, template_id: null });
    // a contact rule from a template too
    const fromTemplate = await rule("contact", [{ type: "create_project", template_id: template, name: "קליטה" }]);
    expect((await runNow(fromTemplate, contact))[0].status).toBe("ok");
    const kept = (await projectsOf("contact_id", contact)).find((p) => p.name === "קליטה")!;
    expect(kept).toMatchObject({ template_id: template, template_applied: true, deal_id: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where project_id = $1", [kept.id]))).toBe(3);
  });

  it("the owner: the record's, else the step's fallback, else none with a warning", async () => {
    const lonely = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'צופה', $2) returning id", [org, viewer.id])).id,
    );
    // a viewer is not a usable owner: the step's fallback takes it
    const withFallback = await rule("contact", [{ type: "create_project", name: "גיבוי", owner_id: owner.id }]);
    expect((await runNow(withFallback, lonely))[0].warning).toBeUndefined();
    expect((await projectsOf("contact_id", lonely)).find((p) => p.name === "גיבוי")!.owner_id).toBe(owner.id);
    // a fallback that is not usable either (a viewer, or a person of another business): no owner and the warning
    for (const fallback of [viewer.id, stranger.id]) {
      const name = `בלי אחראי ${fallback.slice(0, 4)}`;
      const none = await rule("contact", [{ type: "create_project", name, owner_id: fallback }]);
      expect((await runNow(none, lonely))[0]).toMatchObject({ status: "ok", warning: "the record owner is not usable, the project has no owner" });
      expect((await projectsOf("contact_id", lonely)).find((p) => p.name === name)!.owner_id).toBeNull();
    }
  });

  it("refuses a template of another business or a switched-off template, another record type and a binned record", async () => {
    for (const t of [foreignTemplate, offTemplate]) {
      const id = await rule("deal", [{ type: "create_project", template_id: t, name: `זר ${t.slice(0, 4)}` }]);
      expect((await runNow(id, deal))[0]).toMatchObject({ status: "error", error: "the project template no longer exists" });
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.projects where name like 'זר %'"))).toBe(0);
    // nothing in the other business either
    expect(await asAdmin((q) => count(q, "select 1 from public.projects where organization_id = $1", [otherOrg]))).toBe(0);
    // another record type (the engine refuses it whatever a stored rule says)
    const companyRule = await rule("company", [{ type: "create_project" }]);
    expect((await runNow(companyRule, company))[0]).toMatchObject({ status: "error", error: "a project is made on a deal or a contact" });
    const binned = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, deleted_at) values ($1, 'בסל', now()) returning id", [org])).id,
    );
    const binRule = await rule("contact", [{ type: "create_project" }]);
    const binnedRun = await asAdmin(async (q) => (await one<{ s: Step[] }>(q, "select app.run_automation_actions(a, 'contact', $2) as s from public.automations a where a.id = $1", [binRule, binned])).s);
    expect(binnedRun[0]).toMatchObject({ status: "error", error: "the record is in the recycle bin" });
  });

  it("refuses without the projects key, with the module off and in a business that cannot write; an automatic run retries", async () => {
    const id = await rule("deal", [{ type: "create_project", name: "נדחה" }]);
    const made = () => asAdmin((q) => count(q, "select 1 from public.projects where name = 'נדחה'"));
    try {
      await features(org, JSON.stringify({ projects: false }));
      const off = await runAuto(id, deal);
      expect(off.steps[0]).toMatchObject({ action: "create_project", status: "error", error: "projects are not in the plan" });
      // AUT-06: a failed automatic run is tried again
      expect(off.status).toBe("failed");
      expect(off.next_retry_at).not.toBeNull();
      await features(org, FEATURES);

      await asAdmin((q) => q("update public.org_modules set projects_enabled = false where organization_id = $1", [org]));
      expect((await runAuto(id, deal)).steps[0]).toMatchObject({ status: "error", error: "the projects module is off" });
      await asAdmin((q) => q("update public.org_modules set projects_enabled = true where organization_id = $1", [org]));

      await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
      const readOnly = await asAdmin(async (q) => (await one<{ s: Step[] }>(q, "select app.run_automation_actions(a, 'deal', $2) as s from public.automations a where a.id = $1", [id, deal])).s);
      expect(readOnly[0]).toMatchObject({ status: "error", error: "the business cannot write" });
      expect(await made()).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
      await features(org, FEATURES);
      await asAdmin((q) => q("update public.org_modules set projects_enabled = true where organization_id = $1", [org]));
    }
    // back to normal: the automatic run makes it (on a won deal with no project yet)
    const fresh = await wonDeal("נדחה");
    const ok = await runAuto(id, fresh);
    expect(ok.steps[0]).toMatchObject({ status: "ok" });
    expect(await made()).toBe(1);
  });

  it("the helper has no grants", async () => {
    const grants = await asAdmin((q) =>
      q<{ r: string }>(
        `select r from unnest(array['anon', 'authenticated', 'service_role']) r
          where has_function_privilege(r, 'app.automation_create_project(public.automations, text, uuid, jsonb)', 'execute')`,
      ),
    );
    expect(grants.rows).toEqual([]);
  });
});
