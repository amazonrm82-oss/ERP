import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Item = { kind: string; action: string; user_id: string | null; entity_type: string | null; entity_id: string | null; views: number | null; rows: number | null; support: boolean };
type Answer = { allowed: boolean; items?: Item[]; more?: boolean };

/**
 * PRK-03: one list of who viewed (PRV-05), exported (IMP-02, PRV-02) and deleted or erased (audit) personal information,
 * read with the caller's own rights: owners and admins only.
 */
describe("the personal data access log (PRK-03)", () => {
  let owner: U, admin: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string, lead: string, gone: string;
  const day = 86_400_000;
  const from = () => new Date(Date.now() - 2 * day).toISOString();
  const to = () => new Date(Date.now() + day).toISOString();

  const read = (who: U, filters: { user?: string; type?: string; kind?: string; offset?: number; limit?: number } = {}, o = org) =>
    asUser(who.id, async (q) =>
      (
        await q<{ r: Answer }>("select public.personal_data_access_log($1, $2, $3, $4, $5, $6, $7, $8) as r", [
          o,
          from(),
          to(),
          filters.user ?? null,
          filters.type ?? null,
          filters.kind ?? null,
          filters.offset ?? 0,
          filters.limit ?? 50,
        ])
      ).rows[0].r,
    );
  const shape = (items: Item[] | undefined) => (items ?? []).map((i) => `${i.kind}:${i.action}:${i.entity_type ?? "-"}`);

  beforeAll(async () => {
    owner = await createUser("prk03-owner");
    org = await createOrg(owner.id, "עסק היומן");
    admin = await addMember(org, owner.id, "admin", "prk03-admin");
    manager = await addMember(org, owner.id, "manager", "prk03-manager");
    member = await addMember(org, owner.id, "member", "prk03-member");
    outsider = await createUser("prk03-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    lead = await insertLead(owner.id, org, { full_name: "ליד ביומן" });
    gone = await insertLead(owner.id, org, { full_name: "ליד שנמחק" });
    // a view (PRV-05), a list export and a person export (IMP-02, PRV-02), a lead binned and then purged
    await asMfaUser(owner.id, (q) => q("select public.sensitive_mode_set($1, true)", [org]));
    await asMfaUser(member.id, (q) => q("select public.record_view_log($1, 'lead', $2)", [org, lead]));
    await asMfaUser(owner.id, async (q) => {
      await q("select public.log_list_export($1, 'lead', 'csv', 12, 'filtered', '{}'::jsonb)", [org]);
      await q("select public.log_person_export($1, 'lead', $2, 3, 0)", [org, lead]);
      await q("update public.leads set deleted_at = now() where id = $1", [gone]);
    });
    await asAdmin((q) => q("delete from public.leads where id = $1", [gone]));
    // the other business's export never shows here
    await asUser(outsider.id, (q) => q("select public.log_list_export($1, 'lead', 'csv', 1, 'filtered', '{}'::jsonb)", [otherOrg]));
    await asMfaUser(owner.id, async (q) => {
      await q("select public.sensitive_mode_set($1, false)", [org]);
      await q("update public.organizations set require_mfa = false where id = $1", [org]);
    });
  });

  it("owners and admins see views, exports and deletes in one list, newest first, ids and counts only", async () => {
    for (const who of [owner, admin]) {
      const answer = await read(who);
      expect(answer.allowed).toBe(true);
      expect(shape(answer.items).sort()).toEqual(
        ["delete:delete:lead", "delete:trash:lead", "export:export:lead", "export:person_export:lead", "view:card:lead"].sort(),
      );
      const view = answer.items!.find((i) => i.kind === "view")!;
      expect(view).toMatchObject({ user_id: member.id, entity_id: lead, views: 1, support: false });
      expect(answer.items!.find((i) => i.action === "export")!.rows).toBe(12);
      expect(answer.items!.find((i) => i.action === "person_export")!.rows).toBe(3);
      // nothing but ids, times, codes and counts
      expect(Object.keys(view).sort()).toEqual(["action", "at", "entity_id", "entity_type", "kind", "last_at", "rows", "support", "user_id", "views"]);
    }
  });

  it("filters by person, record type and kind, and pages", async () => {
    expect(shape((await read(owner, { user: member.id })).items)).toEqual(["view:card:lead"]);
    expect(shape((await read(owner, { kind: "delete" })).items).sort()).toEqual(["delete:delete:lead", "delete:trash:lead"]);
    // a list export of leads and one lead's export both count as exports of leads
    expect(shape((await read(owner, { kind: "export", type: "lead" })).items).sort()).toEqual(["export:export:lead", "export:person_export:lead"]);
    expect(shape((await read(owner, { kind: "export", type: "contact" })).items)).toEqual([]);
    expect((await read(owner, { type: "deal" })).items).toEqual([]);
    const first = await read(owner, { limit: 2 });
    const second = await read(owner, { limit: 2, offset: 2 });
    const third = await read(owner, { limit: 2, offset: 4 });
    expect([first.items!.length, first.more, second.items!.length, second.more, third.items!.length, third.more]).toEqual([2, true, 2, true, 1, false]);
  });

  it("managers, members, outsiders and another business's owner read nothing", async () => {
    for (const who of [manager, member, outsider]) {
      expect(await read(who)).toEqual({ allowed: false });
    }
    const other = await read(outsider, {}, otherOrg);
    expect(shape(other.items)).toEqual(["export:export:lead"]);
  });

  it("shows audit entries beyond the plan's audit window: a privacy capability, every plan (owner 559 ב)", async () => {
    const old = await asAdmin(async (q) => {
      await q("update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"audit_log_days\": 1}' where organization_id = $1", [org]);
      await q("insert into public.audit_log (organization_id, actor_id, action, entity_type, changes, created_at) values ($1, $2, 'export', 'leads', '{\"rows\": 7}', now() - interval '3 days')", [org, owner.id]);
      return (await q<{ id: string }>("insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour, first_at, last_at) values ($1, $2, 'lead', $3, 'card', date_trunc('hour', now() - interval '3 days', 'UTC'), now() - interval '3 days', now() - interval '3 days') returning id", [org, admin.id, lead])).rows[0].id;
    });
    try {
      const answer = await asUser(owner.id, async (q) =>
        (await q<{ r: Answer }>("select public.personal_data_access_log($1, now() - interval '5 days', now() + interval '1 day', null, null, null, 0, 50) as r", [org])).rows[0].r,
      );
      expect(answer.items!.some((i) => i.kind === "view" && i.user_id === admin.id)).toBe(true);
      expect(answer.items!.filter((i) => i.action === "export").map((i) => i.rows).sort()).toEqual([12, 7]);
    } finally {
      await asAdmin(async (q) => {
        await q("update public.subscriptions set limit_overrides = limit_overrides - 'audit_log_days' where organization_id = $1", [org]);
        await q("delete from public.record_views where id = $1", [old]);
        await q("delete from public.audit_log where organization_id = $1 and created_at < now() - interval '2 days'", [org]);
      });
    }
  });

  it("the active privacy officer reads the view log and the access log; an ex-officer and other members do not (owner 556 ב)", async () => {
    const setOfficer = (id: string | null) =>
      asUser(owner.id, (q) => q("update public.org_privacy_settings set privacy_officer_id = $2 where organization_id = $1", [org, id]));
    const views = (who: U) => asUser(who.id, async (q) => Number((await q<{ n: string }>("select count(*) as n from public.record_views where organization_id = $1", [org])).rows[0].n));
    await asAdmin((q) => q("insert into public.org_privacy_settings (organization_id) values ($1) on conflict (organization_id) do nothing", [org]));
    await setOfficer(member.id);
    try {
      expect((await read(member)).allowed).toBe(true);
      expect(shape((await read(member)).items).sort()).toEqual(
        ["delete:delete:lead", "delete:trash:lead", "export:export:lead", "export:person_export:lead", "view:card:lead"].sort(),
      );
      expect(await views(member)).toBe(1);
      // only that: the officer still reads no audit entry directly
      expect(await asUser(member.id, async (q) => Number((await q<{ n: string }>("select count(*) as n from public.audit_log where organization_id = $1", [org])).rows[0].n))).toBe(0);
      // another member is not the officer
      expect(await read(manager)).toEqual({ allowed: false });
      expect(await views(manager)).toBe(0);
      // an officer of another business reads nothing here
      expect(await read(member, {}, otherOrg)).toEqual({ allowed: false });
      // a suspended officer is cleared (PRK-06), and reads nothing
      await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
      expect(await read(member)).toEqual({ allowed: false });
      expect(await views(member)).toBe(0);
      await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
      // a cleared officer reads nothing
      await setOfficer(manager.id);
      await setOfficer(null);
      expect(await read(manager)).toEqual({ allowed: false });
      expect(await views(manager)).toBe(0);
    } finally {
      await setOfficer(null);
    }
  });

  it("pages through many entries of one moment, each exactly once (delta review)", async () => {
    const at = new Date(Date.now() - 3600_000).toISOString();
    await asAdmin(async (q) => {
      await q(
        "insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes, created_at) select $1, $2, 'trash', 'leads', gen_random_uuid(), '{}'::jsonb, $3 from generate_series(1, 300)",
        [org, owner.id, at],
      );
      // views of the same moment, by two people, some of the same records
      await q(
        `insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour, first_at, last_at)
         select $1, (array[$2::uuid, $3::uuid])[1 + (g / 40) % 2], 'lead', ('00000000-0000-4000-8000-' || lpad(to_hex(g % 40), 12, '0'))::uuid,
                'card', date_trunc('hour', $4::timestamptz, 'UTC'), $4, $4
           from generate_series(0, 79) g`,
        [org, owner.id, admin.id, at],
      );
    });
    try {
      const seen: string[] = [];
      for (let page = 0; ; page += 1) {
        const answer = await read(owner, { offset: page * 50, limit: 50 });
        for (const item of answer.items ?? []) {
          if (item.action === "trash" || item.kind === "view") seen.push(`${item.kind}:${item.action}:${item.entity_id}:${item.user_id}`);
        }
        if (!answer.more) break;
        expect(page).toBeLessThan(20);
      }
      const tied = seen.filter((key) => key.startsWith("delete:trash"));
      // 300 tied trash entries, plus the lead binned in the set-up; 80 tied views, plus the member's view in the set-up
      expect(tied.length).toBe(301);
      expect(new Set(tied).size).toBe(301);
      const views = seen.filter((key) => key.startsWith("view:"));
      expect(views.length).toBe(81);
      expect(new Set(views).size).toBe(81);
    } finally {
      await asAdmin(async (q) => {
        await q("delete from public.audit_log where organization_id = $1 and created_at = $2", [org, at]);
        await q("delete from public.record_views where organization_id = $1 and first_at = $2", [org, at]);
      });
    }
  });

  it("refuses a period over 366 days and unknown filters", async () => {
    const long = asUser(owner.id, (q) =>
      q("select public.personal_data_access_log($1, now() - interval '400 days', now(), null, null, null, 0, 50)", [org]),
    );
    expect((await pgError(long)).hint).toBe("access_log:range");
    expect((await pgError(read(owner, { type: "task" }))).code).toBe("22023");
    expect((await pgError(read(owner, { kind: "edit" }))).code).toBe("22023");
  });
});
