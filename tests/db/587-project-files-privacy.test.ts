import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type ProjectFile = { id: string; name: string; project_id: string; project_name: string; created_at: string };

/**
 * Owner, 27 December 2026: (975) ב in sensitive mode, opening a project's file is a view (kind 'file') of the project's
 * contact, else company, else deal, through public.record_view_log; (978) ב a person's removal (PRV-03) lists the files of the
 * person's projects, removes only the ticked ones (their objects to the orphan cleanup, their audit erased) and counts them.
 */
describe("project files and privacy (owner 975 ב, 978 ב)", () => {
  let owner: U, admin: U, member: U;
  let org: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const newContact = (name: string) =>
    asMfaUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).id);
  const newProject = (name: string, cols: Record<string, string | null>) =>
    asAdmin(async (q) =>
      (await one<{ id: string }>(q,
        "insert into public.projects (organization_id, name, contact_id, company_id, deal_id, owner_id) values ($1, $2, $3, $4, $5, $6) returning id",
        [org, name, cols.contact ?? null, cols.company ?? null, cols.deal ?? null, owner.id])).id,
    );
  const newFile = (project: string, name: string) =>
    asMfaUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.files (organization_id, project_id, name, mime_type, size_bytes) values ($1, $2, $3, 'application/pdf', 1) returning id", [org, project, name])).id,
    );

  beforeAll(async () => {
    owner = await createUser("pjf-owner");
    org = await createOrg(owner.id, "עסק פרויקטים פרטי");
    admin = await addMember(org, owner.id, "admin", "pjf-admin");
    member = await addMember(org, owner.id, "member", "pjf-member");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: true })]));
  });

  it("975 ב: a project file's view is logged on the first linked record the person reads", async () => {
    const contact = await newContact("לקוח פרויקט");
    const company = await asMfaUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה') returning id", [org])).id);
    const withContact = await newProject("עם איש קשר", { contact, company });
    const companyOnly = await newProject("רק חברה", { company });
    await asMfaUser(owner.id, (q) => q("select public.sensitive_mode_set($1, true)", [org]));
    try {
      // the app asks the project's contact first; the view lands on it as kind 'file'
      expect(await asMfaUser(member.id, async (q) => (await one<{ r: boolean }>(q, "select public.record_view_log($1, 'contact', $2, 'file') as r", [org, contact])).r)).toBe(true);
      expect(await asAdmin((q) => count(q, "select 1 from public.record_views where organization_id = $1 and user_id = $2 and entity_type = 'contact' and entity_id = $3 and kind = 'file'", [org, member.id, contact]))).toBe(1);
      // a project with no contact goes to its company
      expect(await asMfaUser(member.id, async (q) => (await one<{ r: boolean }>(q, "select public.record_view_log($1, 'company', $2, 'file') as r", [org, company])).r)).toBe(true);
      // the person reads the project and its links (what the route reads before it asks)
      await asMfaUser(member.id, async (q) => {
        expect(await count(q, "select 1 from public.projects where id = any($1)", [[withContact, companyOnly]])).toBe(2);
      });
    } finally {
      await asMfaUser(owner.id, (q) => q("select public.sensitive_mode_set($1, false)", [org]));
    }
    // outside the mode nothing is written (the route then writes nothing for any candidate)
    expect(await asMfaUser(member.id, async (q) => (await one<{ r: boolean }>(q, "select public.record_view_log($1, 'contact', $2, 'file') as r", [org, contact])).r)).toBe(false);
  });

  it("978 ב: the removal lists the person's project files and removes only the ticked ones", async () => {
    const contact = await newContact("אדם למחיקה");
    const project = await newProject("שיפוץ הבית", { contact });
    const other = await newProject("פרויקט של אחר", { contact: await newContact("אחר") });
    const contract = await newFile(project, "חוזה.pdf");
    const plan = await newFile(project, "תוכנית.pdf");
    const elsewhere = await newFile(other, "לא שלו.pdf");

    const preview = await asMfaUser(admin.id, async (q) =>
      (await one<{ p: { project_files: ProjectFile[]; counts: Record<string, number> } }>(q, "select public.privacy_erase_preview($1, 'contacts', $2) as p", [org, contact])).p,
    );
    expect(preview.project_files.map((f) => f.id).sort()).toEqual([contract, plan].sort());
    expect(preview.project_files.every((f) => f.project_id === project && f.project_name === "שיפוץ הבית")).toBe(true);
    expect(preview.counts.project_files).toBe(2);

    const erase = (files: string[]) =>
      asMfaUser(admin.id, async (q) =>
        (await one<{ r: Record<string, unknown> }>(q, "select public.privacy_erase_person($1, 'contacts', $2, '[]'::jsonb, 'בקשת הלקוח', '{}'::jsonb, true, $3) as r", [org, contact, JSON.stringify(files)])).r,
      );
    // a file of another person's project is refused, nothing removed
    expect((await erase([elsewhere]).catch((e: { hint?: string }) => e)) as { hint?: string }).toMatchObject({ hint: "person_erase:project_file" });
    expect(await asAdmin((q) => count(q, "select 1 from public.contacts where id = $1", [contact]))).toBe(1);

    const result = await erase([contract]);
    expect(result.project_files).toBe(1);
    await asAdmin(async (q) => {
      expect(await count(q, "select 1 from public.files where id = $1", [contract])).toBe(0);
      expect(await count(q, "select 1 from public.files where id = any($1)", [[plan, elsewhere]])).toBe(2);
      // the removed file's object waits for the nightly cleanup
      expect(await count(q, "select 1 from app.orphan_files where storage_path = $1", [`${org}/${contract}`])).toBe(1);
      // its audit entries are erased; the action itself holds counts only
      expect(await count(q, "select 1 from public.audit_log where entity_type = 'files' and entity_id = $1 and changes is distinct from '{\"erased\": true}'::jsonb", [contract])).toBe(0);
      const entry = await one<{ changes: { counts: Record<string, number> } }>(q,
        "select changes from public.audit_log where organization_id = $1 and action = 'person_erase' order by created_at desc limit 1", [org]);
      expect(entry.changes.counts.project_files).toBe(1);
      expect(JSON.stringify(entry.changes)).not.toContain("חוזה");
      // the unticked file stays in the project (which lost its contact)
      expect((await one<{ contact_id: string | null }>(q, "select contact_id from public.projects where id = $1", [project])).contact_id).toBeNull();
    });
  });

  it("978 ב: until the delete helper is pasted, ticked files are refused and nothing changes; without them the removal runs", async () => {
    const contact = await newContact("אדם בלי עוזר");
    const project = await newProject("פרויקט בלי עוזר", { contact });
    const file = await newFile(project, "מסמך.pdf");
    const sql = "select public.privacy_erase_person($1, 'contacts', $2, '[]'::jsonb, 'בקשה', '{}'::jsonb, true, $3) as r";
    const outcome = await asAdmin(async (q) => {
      await q("alter function app.person_erase_project_files_drop(uuid, uuid[]) rename to person_erase_project_files_drop_away");
      try {
        // the erasure runs as the admin in a second-step session, inside this transaction (claims set by hand)
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: admin.id, role: "authenticated", aal: "aal2" })]);
        await q("set local role authenticated");
        await q("savepoint try_files");
        let hint: string | undefined;
        try {
          await q(sql, [org, contact, JSON.stringify([file])]);
        } catch (e) {
          hint = (e as { hint?: string }).hint;
        }
        await q("rollback to savepoint try_files");
        const kept = (await one<{ c: number }>(q, "select (select count(*) from public.contacts where id = $1)::int + (select count(*) from public.files where id = $2)::int as c", [contact, file])).c;
        const without = (await one<{ r: { contacts: number; project_files: number } }>(q, sql, [org, contact, "[]"])).r;
        await q("reset role");
        const fileLeft = await count(q, "select 1 from public.files where id = $1", [file]);
        return { hint, kept, without, fileLeft };
      } finally {
        await q("reset role");
        await q("alter function app.person_erase_project_files_drop_away(uuid, uuid[]) rename to person_erase_project_files_drop");
      }
    });
    expect(outcome.hint).toBe("person_erase:files_unavailable");
    expect(outcome.kept).toBe(2);
    expect(outcome.without).toMatchObject({ contacts: 1, project_files: 0 });
    expect(outcome.fileLeft).toBe(1);
  });

  it("978 ב: only owners and admins in a second-step session reach the list, and no role runs the delete helper", async () => {
    const contact = await newContact("עוד אדם");
    await newFile(await newProject("פרויקט", { contact }), "x.pdf");
    expect(await asMfaUser(member.id, (q) => q("select public.privacy_erase_preview($1, 'contacts', $2)", [org, contact])).then(() => "ok", (e: { code?: string }) => e.code)).toBe("42501");
    for (const [fn, role] of [
      ["app.person_erase_project_files(uuid, uuid[])", "authenticated"],
      ["app.person_erase_project_files_drop(uuid, uuid[])", "authenticated"],
      ["app.person_erase_project_files_drop(uuid, uuid[])", "service_role"],
      ["app.privacy_erase_person_021745_retired(uuid, text, uuid, jsonb, text, jsonb, boolean)", "authenticated"],
    ] as const) {
      expect(await asAdmin(async (q) => (await one<{ c: boolean }>(q, "select has_function_privilege($1, $2, 'execute') as c", [role, fn])).c), `${fn} ${role}`).toBe(false);
    }
  });
});
