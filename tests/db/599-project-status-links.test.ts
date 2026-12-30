import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * PRJ-07 (owner (906) ב; hard rule 5's secret-link pattern; migration project_status_links): a project's status for the
 * customer by a secret link. Only public fields; one not-found rule; limits after the lookup; staff who may edit the project
 * make and revoke it; nothing reaches another business.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("a project's status link for the customer (PRJ-07)", () => {
  let owner: U;
  let member: U;
  let other: U;
  let org: string;
  let stranger: U;
  let otherOrg: string;
  let project: string;

  const FEATURES = JSON.stringify({ projects: true });
  const page = (token: string, ip: string | null = null) =>
    asService(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select public.project_status_public($1, $2) as p", [token, ip])).p);
  const create = (userId: string, proj = project) =>
    asUser(userId, async (q) => (await one<{ t: string }>(q, "select public.project_status_link_create($1, $2) as t", [org, proj])).t);

  beforeAll(async () => {
    owner = await createUser("prjst-owner");
    org = await createOrg(owner.id, "סטודיו שיפוצים");
    member = await addMember(org, owner.id, "member", "prjst-member");
    other = await addMember(org, owner.id, "member", "prjst-other");
    stranger = await createUser("prjst-stranger");
    otherOrg = await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], FEATURES]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
    });
    project = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, description, start_date, due_date) values ($1, 'שיפוץ מטבח', 'פנימי: הלקוח קשה', '2026-12-01', '2027-01-31') returning id", [org])).id,
    );
    await asUser(member.id, async (q) => {
      await q("insert into public.tasks (organization_id, title, project_id) values ($1, 'הריסה', $2)", [org, project]);
      const t = await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, project_id) values ($1, 'חשמל', $2) returning id", [org, project]);
      await q("update public.tasks set status = 'done' where id = $1", [t.id]);
    });
  });

  it("staff who may edit the project write the customer note; its time is the server's", async () => {
    await asUser(member.id, (q) => q("update public.projects set customer_status_note = 'סיימנו את החשמל, מתחילים ריצוף' where id = $1", [project]));
    const row = await asAdmin((q) => one<{ at: string | null }>(q, "select customer_status_note_at as at from public.projects where id = $1", [project]));
    expect(row.at).not.toBeNull();
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set customer_status_note_at = now() where id = $1", [project])))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set customer_status_note = 'שורה' || chr(7) where id = $1", [project])))).code).toBe("23514");
    // bidi, zero-width, BOM and C1 controls are refused too; a line break is fine
    for (const code of [8207, 8203, 8238, 8297, 65279, 133, 155]) {
      expect((await pgError(asUser(member.id, (q) => q("update public.projects set customer_status_note = 'עדכון' || chr($2::int) where id = $1", [project, code])))).code).toBe("23514");
    }
    expect(await asUser(member.id, async (q) => (await q("update public.projects set customer_status_note = 'שורה' || chr(10) || 'שנייה' where id = $1", [project])).rowCount)).toBe(1);
    await asUser(member.id, (q) => q("update public.projects set customer_status_note = 'סיימנו את החשמל, מתחילים ריצוף' where id = $1", [project]));
  });

  it("a link answers only the project's public fields", async () => {
    // someone who may not edit the project cannot make a link (an outsider neither)
    expect((await pgError(create(other.id))).code).toBe("42501");
    expect((await pgError(asUser(stranger.id, (q) => q("select public.project_status_link_create($1, $2)", [org, project])))).code).toBe("42501");
    const token = await create(member.id);
    expect(token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const p = await page(token);
    expect(p).toEqual({
      business: { name: "סטודיו שיפוצים" },
      brand: { logo: null, color: null },
      project: {
        name: "שיפוץ מטבח",
        stage: expect.any(String),
        stage_done: false,
        tasks_total: 2,
        tasks_done: 1,
        start_date: "2026-12-01",
        due_date: "2027-01-31",
        completed_on: null,
        note: "סיימנו את החשמל, מתחילים ריצוף",
        note_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      },
      built_with: expect.any(Boolean),
    });
    const text = JSON.stringify(p);
    for (const secret of [project, org, member.id, "פנימי"]) expect(text).not.toContain(secret);
    // the audit entry carries neither the token nor its hash
    const audit = await asAdmin((q) => q<{ changes: unknown }>("select changes from public.audit_log where organization_id = $1 and action = 'project_status_link'", [org]));
    expect(audit.rows.map((r) => r.changes)).toEqual([{ link: "created" }]);
    expect(JSON.stringify(audit.rows)).not.toContain(token);
    // status for an editor; a non-editor gets 42501
    expect(await asUser(member.id, async (q) => (await one<{ s: { active: boolean } }>(q, "select public.project_status_link_status($1, $2) as s", [org, project])).s.active)).toBe(true);
    expect((await pgError(asUser(other.id, (q) => q("select public.project_status_link_status($1, $2)", [org, project])))).code).toBe("42501");
  });

  it("only service_role calls the page's function", async () => {
    expect((await pgError(asUser(member.id, (q) => q("select public.project_status_public('x')")))).code).toBe("42501");
  });

  it("not found for an unknown, replaced or revoked token, closed pages, no key, or a project gone", async () => {
    const first = await create(member.id);
    const second = await create(member.id);
    expect((await pgError(page(first))).code).toBe("P0002");
    expect((await pgError(page("A".repeat(64)))).code).toBe("P0002");
    expect((await pgError(page("short"))).code).toBe("P0002");
    expect(await page(second)).toHaveProperty("project");
    // no key (the owner's answer (967) puts projects in the plan, so the override takes it away)
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: false })]));
    expect((await pgError(page(second))).code).toBe("P0002");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    // closed public pages
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    expect((await pgError(page(second))).code).toBe("P0002");
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    expect(await page(second)).toHaveProperty("project");
    // revoked
    expect(await asUser(member.id, async (q) => (await one<{ r: boolean }>(q, "select public.project_status_link_revoke($1, $2) as r", [org, project])).r)).toBe(true);
    expect((await pgError(page(second))).code).toBe("P0002");
    // a project gone takes its link with it
    const temp = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'זמני') returning id", [org])).id);
    const tempToken = await create(member.id, temp);
    await asAdmin((q) => q("delete from public.projects where id = $1", [temp]));
    expect((await pgError(page(tempToken))).code).toBe("P0002");
  });

  it("counts 120 views per link and 60 per sender in 10 minutes, after the lookup", async () => {
    const token = await create(member.id);
    const hashA = "a".repeat(64);
    for (let i = 0; i < 60; i++) await page(token, hashA);
    expect(await page(token, hashA)).toEqual({ rate_limited: true });
    // another sender still passes, until the link's own 120. Senders share 1,024 buckets per link, so pick 59 whose bucket
    // is not sender A's (else a 1-in-1,024 collision per sender made this test fail now and then, RVW-258)
    const others = await asAdmin(async (q) =>
      (
        await q<{ h: string }>(
          `with l as (select id from app.project_status_links where organization_id = $1 and project_id = $2),
                b as (select h, ((hashtextextended(app.project_status_sender(l.id, h), 0) % 1024) + 1024) % 1024 as bucket
                        from l, generate_series(0, 199) g, lpad(g::text, 64, 'b') h)
           select h from b where bucket <> (select ((hashtextextended(app.project_status_sender(l.id, $3), 0) % 1024) + 1024) % 1024 from l)
           order by h limit 59`,
          [org, project, hashA],
        )
      ).rows.map((r) => r.h),
    );
    expect(others).toHaveLength(59);
    for (const h of others) expect(await page(token, h)).toHaveProperty("project");
    expect(await page(token, "c".repeat(64))).toEqual({ rate_limited: true });
  });

  it("a contact's privacy erasure turns off the links of the projects that named it", async () => {
    const contact = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוחה למחיקה') returning id", [org])).id);
    const withContact = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, contact_id) values ($1, 'פרויקט של הלקוחה', $2) returning id", [org, contact])).id,
    );
    const token = await create(member.id, withContact);
    const untouched = await create(member.id);
    expect(await page(token)).toHaveProperty("project");
    await asMfaUser(owner.id, (q) =>
      q("select public.privacy_erase_person($1, 'contacts', $2, '[]'::jsonb, 'בקשת הלקוחה', '{}'::jsonb, true, '[]'::jsonb)", [org, contact]),
    );
    expect((await pgError(page(token))).code).toBe("P0002");
    expect(await page(untouched)).toHaveProperty("project");
    const audit = await asAdmin((q) =>
      q<{ changes: unknown }>("select changes from public.audit_log where organization_id = $1 and action = 'project_status_link' and entity_id = $2 order by created_at desc limit 1", [org, withContact]),
    );
    expect(audit.rows[0].changes).toEqual({ link: "revoked", erase: true });
  });
});
