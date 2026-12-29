import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * PRJ-01 owner (933) ב (migration project_template_stages): a template may have stages of its own, and its projects move on
 * its own board; a template with none, and a project with no template, stand on the business-wide board.
 * PRJ-02 owner (936) ב (migration project_files): a project has files of its own, through the one upload path; they follow
 * the project's read rule.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("project boards per template and project files (933 ב, 936 ב)", () => {
  let owner: U;
  let admin: U;
  let member: U;
  let other: U;
  let viewer: U;
  let org: string;
  let otherOwner: U;
  let otherOrg: string;
  let generalOpen: string;
  let generalDone: string;
  let deal: string;

  const FEATURES = JSON.stringify({ projects: true, custom_roles: true, granular_permissions: true });

  beforeAll(async () => {
    owner = await createUser("prjb-owner");
    org = await createOrg(owner.id, "עסק לוחות");
    admin = await addMember(org, owner.id, "admin", "prjb-admin");
    member = await addMember(org, owner.id, "member", "prjb-member");
    other = await addMember(org, owner.id, "member", "prjb-other");
    viewer = await addMember(org, owner.id, "viewer", "prjb-viewer");
    otherOwner = await createUser("prjb-stranger");
    otherOrg = await createOrg(otherOwner.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], FEATURES]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      generalOpen = (await one<{ id: string }>(q, "select id from public.project_stages where organization_id = $1 and kind = 'open' order by position limit 1", [org])).id;
      generalDone = (await one<{ id: string }>(q, "select id from public.project_stages where organization_id = $1 and kind = 'done'", [org])).id;
    });
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    deal = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'שיפוץ דירה', $2, $3) returning id", [org, pipe.pipelineId, won])).id,
    );
  });

  it("a template gets its own board, copied from the business-wide one; its start stage follows to the copy", async () => {
    const renovation = await asUser(admin.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.project_templates (organization_id, name, stage_id) values ($1, 'שיפוץ', $2) returning id", [org, generalOpen])).id,
    );
    // only owners and admins make a board; a non-admin's call is refused by RLS
    expect((await pgError(asUser(member.id, (q) => q("select public.project_template_stages_init($1, $2)", [org, renovation])))).code).toBe("42501");
    const copied = await asUser(admin.id, async (q) => (await one<{ n: number }>(q, "select public.project_template_stages_init($1, $2) as n", [org, renovation])).n);
    expect(copied).toBe(4);
    expect((await pgError(asUser(admin.id, (q) => q("select public.project_template_stages_init($1, $2)", [org, renovation])))).hint).toBe("project_template:has_stages");
    await asAdmin(async (q) => {
      const start = await one<{ template_id: string | null; name: string }>(q,
        "select s.template_id, s.name from public.project_templates t join public.project_stages s on s.id = t.stage_id where t.id = $1", [renovation]);
      expect(start).toEqual({ template_id: renovation, name: "לפני התחלה" });
      // the same names on two boards (unique per board), and 30 per board
      expect(await count(q, "select 1 from public.project_stages where organization_id = $1 and name = 'בביצוע'", [org])).toBe(2);
    });
    // a name already on that board is refused; another board's name is not
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.project_stages (organization_id, template_id, name) values ($1, $2, 'בביצוע')", [org, renovation])))).code).toBe("23505");
    await asUser(admin.id, (q) => q("insert into public.project_stages (organization_id, template_id, name, position) values ($1, $2, 'הריסה', 1)", [org, renovation]));
    // a stage cannot name a template of another business
    const strangerTemplate = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1 limit 1", [otherOrg])).id);
    expect((await pgError(asUser(admin.id, (q) => q("insert into public.project_stages (organization_id, template_id, name) values ($1, $2, 'זר')", [org, strangerTemplate])))).code).toBe("23503");
    // the template's start stage must be on its own board now
    expect((await pgError(asUser(admin.id, (q) => q("update public.project_templates set stage_id = $2 where id = $1", [renovation, generalOpen])))).hint).toBe("project_template:stage");
  });

  it("a project stands on its template's board; one with no template on the business-wide board", async () => {
    const renovation = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1 and name = 'שיפוץ'", [org])).id);
    const own = await asAdmin(async (q) =>
      (await q<{ id: string; name: string; kind: string }>("select id, name, kind from public.project_stages where template_id = $1 order by position, name", [renovation])).rows,
    );
    const ownDone = own.find((s) => s.kind === "done")!.id;
    // made from the template: on its board, at its start stage, with its tasks
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, $3) as id", [org, deal, renovation])).id);
    const made = await asAdmin((q) => one<{ stage_id: string; template_id: string }>(q, "select stage_id, template_id from public.projects where id = $1", [id]));
    expect(made.template_id).toBe(renovation);
    expect(own.map((s) => s.id)).toContain(made.stage_id);
    // a stage of the business-wide board is refused; a stage of its own board moves it and completes it
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set stage_id = $2 where id = $1", [id, generalDone])))).hint).toBe("project:stage_board");
    await asUser(member.id, async (q) => {
      expect((await q("update public.projects set stage_id = $2 where id = $1", [id, ownDone])).rowCount).toBe(1);
      expect((await one<{ c: boolean }>(q, "select completed_at is not null as c from public.projects where id = $1", [id])).c).toBe(true);
    });
    // a project with no template stands on the business-wide board
    expect((await pgError(asUser(member.id, (q) => q("insert into public.projects (organization_id, name, stage_id) values ($1, 'בלי תבנית', $2)", [org, ownDone])))).hint).toBe("project:stage_board");
    const plain = await asUser(member.id, async (q) => (await one<{ id: string; stage_id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'בלי תבנית') returning id, stage_id", [org])));
    expect(plain.stage_id).toBe(generalOpen);
    // applying the template later moves the project onto the template's board
    await asUser(member.id, (q) => q("select app.project_apply_template($1, $2, $3)", [org, plain.id, renovation]));
    const moved = await asAdmin((q) => one<{ stage_id: string; template_id: string }>(q, "select stage_id, template_id from public.projects where id = $1", [plain.id]));
    expect(moved.template_id).toBe(renovation);
    expect(own.map((s) => s.id)).toContain(moved.stage_id);
    // the template is not removed while a project stands on its board; switching it off still works
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.project_templates where id = $1", [renovation])))).hint).toBe("project_template:in_use");
    expect(await asUser(admin.id, async (q) => (await q("update public.project_templates set is_active = false where id = $1", [renovation])).rowCount)).toBe(1);
    // once its projects are gone, the template goes with its own stages
    await asAdmin((q) => q("delete from public.projects where template_id = $1", [renovation]));
    expect(await asUser(admin.id, async (q) => (await q("delete from public.project_templates where id = $1", [renovation])).rowCount)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.project_stages where template_id = $1", [renovation]))).toBe(0);
  });

  it("an existing template keeps its projects on the business-wide board until it gets its own stages", async () => {
    const plainTemplate = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.project_templates where organization_id = $1 and name = 'פרויקט בסיסי'", [org])).id);
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, 'ישן', null, $2) as id", [org, plainTemplate])).id);
    expect(await asAdmin(async (q) => (await one<{ stage_id: string }>(q, "select stage_id from public.projects where id = $1", [id])).stage_id)).toBe(generalOpen);
    await asUser(admin.id, (q) => q("select public.project_template_stages_init($1, $2)", [org, plainTemplate]));
    // the old project is not judged again until its stage changes; then only its template's board is offered
    await asUser(member.id, async (q) => {
      expect((await q("update public.projects set description = 'עדיין עובד' where id = $1", [id])).rowCount).toBe(1);
    });
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set stage_id = $2 where id = $1", [id, generalDone])))).hint).toBe("project:stage_board");
    // the board's cap is 30 per board, not per business
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.project_stages where organization_id = $1", [org])).toBeGreaterThan(4);
    });
  });

  it("a project's own files: read and added by whoever reads the project, removed by the uploader or an admin", async () => {
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'עם קבצים') returning id", [org])).id);
    const file = await asUser(member.id, async (q) =>
      (await one<{ id: string; storage_path: string; unconfirmed_since: string | null }>(q,
        "insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'תכנית.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 10) returning id, storage_path, unconfirmed_since",
        [org, id])),
    );
    // the one upload path: the server's path and the waiting mark
    expect(file.storage_path).toBe(`${org}/${file.id}`);
    expect(file.unconfirmed_since).not.toBeNull();
    // the project's read rule decides (record visibility 'own': another member does not read it)
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(0);
    expect(await asUser(admin.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(1);
    expect(await asUser(otherOwner.id, (q) => count(q, "select 1 from public.files where project_id = $1", [id]))).toBe(0);
    expect((await pgError(asUser(other.id, (q) => q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, id])))).code).toBe("42501");
    expect((await pgError(asUser(viewer.id, (q) => q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, id])))).code).toBe("42501");
    expect((await pgError(asUser(otherOwner.id, (q) => q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [otherOrg, id])))).code).toMatch(/^(42501|23503)$/);
    // one subject, never a version or a note's file
    expect((await pgError(asAdmin((q) => q("insert into public.files (organization_id, project_id, deal_id, name, mime_type, size_bytes) values ($1, $2, $3, 'x.pdf', 'application/pdf', 1)", [org, id, deal])))).code).toBe("23514");
    expect((await pgError(asAdmin((q) => q("insert into public.files (organization_id, project_id, previous_id, name, mime_type, size_bytes) values ($1, $2, $3, 'x.pdf', 'application/pdf', 1)", [org, id, file.id])))).code).toBe("23514");
    // the key: without it nothing is added
    // owner (967) puts projects in pro and up, so the key is turned off by an override, not by an empty one
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"projects\": false}' where organization_id = $1", [org]));
    expect((await pgError(asUser(member.id, (q) => q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, id])))).code).toMatch(/^(42501|P0001)$/);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    // removing: another member never; the uploader yes
    await asUser(other.id, async (q) => {
      expect((await q("delete from public.files where id = $1", [file.id])).rowCount).toBe(0);
    });
    await asUser(member.id, async (q) => {
      expect((await q("delete from public.files where id = $1", [file.id])).rowCount).toBe(1);
    });
    // deleting the project takes its files (and queues their objects for the cleanup)
    const kept = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'b.pdf', 'application/pdf', 1) returning id", [org, id])).id,
    );
    await asAdmin((q) => q("delete from public.projects where id = $1", [id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1", [kept]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1", [`${org}/${kept}`]))).toBe(1);
  });

  it("PRM-03: a project's files are added and removed only within the custom role's edit scope on the project's deal", async () => {
    // the deal is the owner's; the member owns the project and reads the deal (view all) but may not edit deals
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    const ownerDeal = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של בעלים', $2, $3) returning id", [org, pipe.pipelineId, won])).id,
    );
    const project = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'פרויקט מצומצם', $2, $3) returning id", [org, ownerDeal, member.id])).id,
    );
    const free = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'בלי עסקה') returning id", [org])).id);
    const before = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'לפני.pdf', 'application/pdf', 1) returning id", [org, project])).id,
    );
    const role = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'בלי עריכת עסקאות', 'member', $2, '{}') returning id",
        [org, JSON.stringify({ deal: { view: "all", edit: "none" } })])).id,
    );
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, member.id, role]));
    try {
      await asUser(member.id, async (q) => {
        expect(await count(q, "select 1 from public.projects where id = $1", [project])).toBe(1);
        expect(await count(q, "select 1 from public.files where id = $1", [before])).toBe(1);
        expect((await q("delete from public.files where id = $1", [before])).rowCount).toBe(0);
      });
      expect((await pgError(asUser(member.id, (q) => q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, project])))).code).toBe("42501");
      // a project with no deal is not narrowed
      expect(await asUser(member.id, async (q) => (await q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'y.pdf', 'application/pdf', 1)", [org, free])).rowCount)).toBe(1);
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, member.id]));
    }
    // without the role the same member adds and removes
    await asUser(member.id, async (q) => {
      await q("insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'z.pdf', 'application/pdf', 1)", [org, project]);
      expect((await q("delete from public.files where id = $1", [before])).rowCount).toBe(1);
    });
  });

  it("a person's erasure also erases the audit entries of the files of a gone project that named the erased contact", async () => {
    const contact = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'שרה כהן') returning id", [org])).id);
    const id = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id) values ($1, 'פרויקט של שרה כהן', $2) returning id", [org, contact])).id);
    const file = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, 'שרה כהן.pdf', 'application/pdf', 1) returning id", [org, id])).id,
    );
    await asAdmin(async (q) => {
      await q("delete from public.projects where id = $1", [id]);
      await q("delete from public.contacts where id = $1", [contact]);
    });
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, contact]));
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.audit_log where entity_type = 'files' and entity_id = $1 and changes::text like '%שרה%'", [file])).toBe(0);
      expect(await count(q, "select 1 from public.audit_log where entity_type = 'files' and entity_id = $1", [file])).toBeGreaterThan(0);
    });
  });
});
