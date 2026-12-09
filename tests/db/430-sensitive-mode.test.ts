import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type View = { user_id: string; entity_type: string | null; entity_id: string | null; kind: string; views: number; support: boolean };

/**
 * PRV-05: a business in "sensitive information" mode requires two-step verification of everyone, and every view of a
 * record is logged (one row per person, record, kind and hour; ids and counts only), read by owners and admins.
 */
describe("sensitive information mode and the record view log (PRV-05)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string, lead: string, otherLead: string, contact: string;
  let extra: string[];

  const setMode = (who: U, on: boolean, o = org, mfa = true) =>
    (mfa ? asMfaUser : asUser)(who.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.sensitive_mode_set($1, $2) as r", [o, on])).rows[0].r);
  const logView = (who: U, type: string, id: string, kind = "card", o = org) =>
    asMfaUser(who.id, async (q) => (await q<{ r: boolean }>("select public.record_view_log($1, $2, $3, $4) as r", [o, type, id, kind])).rows[0].r);
  const viewsOf = (o = org) =>
    asAdmin(async (q) => (await q<View>("select user_id, entity_type, entity_id, kind, views, support from public.record_views where organization_id = $1 order by created_at, kind", [o])).rows);

  beforeAll(async () => {
    owner = await createUser("prv05-owner");
    org = await createOrg(owner.id, "קליניקה רגישה");
    admin = await addMember(org, owner.id, "admin", "prv05-admin");
    member = await addMember(org, owner.id, "member", "prv05-member");
    viewer = await addMember(org, owner.id, "viewer", "prv05-viewer");
    outsider = await createUser("prv05-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    lead = await insertLead(owner.id, org, { full_name: "מטופל לדוגמה" });
    otherLead = await insertLead(outsider.id, otherOrg, { full_name: "ליד של אחר" });
    extra = await Promise.all([1, 2, 3].map((n) => insertLead(owner.id, org, { full_name: `ליד ${n}` })));
    contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'איש') returning id", [org])).rows[0].id);
  });

  it("nothing is logged while the mode is off", async () => {
    expect(await logView(member, "lead", lead)).toBe(false);
    expect(await viewsOf()).toEqual([]);
  });

  it("only owners and admins switch it, and only from a session that passed two-step verification", async () => {
    for (const who of [member, viewer, outsider]) {
      expect((await pgError(setMode(who, true))).code).toBe("42501");
    }
    expect((await pgError(setMode(admin, true, org, false))).hint).toBe("mfa:self_first");
    expect(await asAdmin(async (q) => (await q<{ m: boolean }>("select require_mfa as m from public.organizations where id = $1", [org])).rows[0].m)).toBe(false);
  });

  it("turning it on also requires two-step verification, which cannot be turned off while the mode is on", async () => {
    expect(await setMode(admin, true)).toEqual({ sensitive_mode: true, require_mfa: true, api_keys_revoked: 0 });
    const row = await asAdmin(async (q) => (await q<{ on: boolean; by: string; at: string | null }>("select sensitive_mode as on, sensitive_mode_by as by, sensitive_mode_at as at from public.org_privacy_settings where organization_id = $1", [org])).rows[0]);
    expect(row.on).toBe(true);
    expect(row.by).toBe(admin.id);
    expect(row.at).not.toBeNull();
    // members read the switch (their views are logged)
    expect(await asMfaUser(member.id, (q) => count(q, "select 1 from public.org_privacy_settings where organization_id = $1 and sensitive_mode", [org]))).toBe(1);
    // nobody writes the columns directly
    expect((await pgError(asMfaUser(owner.id, (q) => q("update public.org_privacy_settings set sensitive_mode = false where organization_id = $1", [org])))).code).toBe("42501");
    // the requirement stays, for every writer
    expect((await pgError(asMfaUser(owner.id, (q) => q("update public.organizations set require_mfa = false where id = $1", [org])))).hint).toBe("sensitive_mode:mfa");
    expect((await pgError(asAdmin((q) => q("update public.organizations set require_mfa = false where id = $1", [org])))).hint).toBe("sensitive_mode:mfa");
    // the change is in the audit log
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'org_privacy_settings' and actor_id = $2", [org, admin.id]))).toBeGreaterThan(0);
  });

  it("a session without two-step verification has no role now, so it logs nothing and reads nothing", async () => {
    expect(await asUser(member.id, async (q) => (await q<{ r: boolean }>("select public.record_view_log($1, 'lead', $2) as r", [org, lead])).rows[0].r)).toBe(false);
  });

  it("logs one row per person, record and hour, counting repeated views; ids only", async () => {
    expect(await logView(member, "lead", lead)).toBe(true);
    expect(await logView(member, "lead", lead)).toBe(true);
    expect(await logView(member, "lead", lead, "file")).toBe(true);
    expect(await logView(viewer, "contact", contact)).toBe(true);
    const rows = await viewsOf();
    expect(rows).toEqual([
      { user_id: member.id, entity_type: "lead", entity_id: lead, kind: "card", views: 2, support: false },
      { user_id: member.id, entity_type: "lead", entity_id: lead, kind: "file", views: 1, support: false },
      { user_id: viewer.id, entity_type: "contact", entity_id: contact, kind: "card", views: 1, support: false },
    ]);
    const columns = await asAdmin(async (q) => (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'record_views' order by ordinal_position")).rows.map((r) => r.c));
    expect(columns).toEqual(["id", "organization_id", "user_id", "entity_type", "entity_id", "kind", "hour", "first_at", "last_at", "views", "support", "created_at"]);
  });

  it("logs nothing for a record the caller does not read, or of another business", async () => {
    expect(await logView(member, "lead", otherLead)).toBe(false);
    expect(await logView(member, "lead", otherLead, "card", otherOrg)).toBe(false);
    expect(await logView(outsider, "lead", lead)).toBe(false);
    expect(await asAnon(async (q) => (await pgError(q("select public.record_view_log($1, 'lead', $2)", [org, lead]))).code)).toBe("42501");
    expect((await pgError(logView(member, "task", lead))).code).toBe("22023");
    expect((await pgError(logView(member, "lead", lead, "over_cap"))).code).toBe("22023");
    expect((await viewsOf()).length).toBe(3);
  });

  it("the definer itself refuses a record the caller does not read (a raw SQL call plants nothing)", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const direct = (who: U) =>
        asMfaUser(who.id, async (q) => (await q<{ r: boolean }>("select app.record_view_write($1, 'lead', $2, 'card') as r", [org, lead])).rows[0].r);
      // the member owns nothing: neither the wrapper nor the helper logs the owner's lead
      expect(await logView(member, "lead", lead)).toBe(false);
      expect(await direct(member)).toBe(false);
      // a record id of another business, or no record at all
      expect(await asMfaUser(member.id, async (q) => (await q<{ r: boolean }>("select app.record_view_write($1, 'lead', $2, 'card') as r", [org, otherLead])).rows[0].r)).toBe(false);
      // the owner still reads it
      expect(await direct(owner)).toBe(true);
    } finally {
      await asAdmin(async (q) => {
        await q("update public.organizations set record_visibility = 'org' where id = $1", [org]);
        await q("delete from public.record_views where organization_id = $1 and user_id = $2", [org, owner.id]);
      });
    }
    expect((await viewsOf()).length).toBe(3);
  });

  it("past the hourly cap, further records are counted in one row without ids", async () => {
    await asMfaUser(admin.id, async (q) => {
      await q("select set_config('app.record_view_hour_cap', '2', true)");
      for (const id of extra) await q("select public.record_view_log($1, 'lead', $2)", [org, id]);
      // a record already logged this hour still counts on its own row
      await q("select public.record_view_log($1, 'lead', $2)", [org, extra[0]]);
    });
    const mine = (await viewsOf()).filter((r) => r.user_id === admin.id);
    // the rows of one transaction share their created_at: compared in any order
    expect(mine).toHaveLength(3);
    expect(mine).toEqual(expect.arrayContaining([
      { user_id: admin.id, entity_type: "lead", entity_id: extra[0], kind: "card", views: 2, support: false },
      { user_id: admin.id, entity_type: "lead", entity_id: extra[1], kind: "card", views: 1, support: false },
      { user_id: admin.id, entity_type: null, entity_id: null, kind: "over_cap", views: 1, support: false },
    ]));
  });

  it("owners and admins read the log; members, viewers and other businesses do not; nobody writes it", async () => {
    expect(await asMfaUser(owner.id, (q) => count(q, "select 1 from public.record_views where organization_id = $1", [org]))).toBe(6);
    expect(await asMfaUser(admin.id, (q) => count(q, "select 1 from public.record_views where organization_id = $1", [org]))).toBe(6);
    for (const who of [member, viewer, outsider]) {
      expect(await asMfaUser(who.id, (q) => count(q, "select 1 from public.record_views"))).toBe(0);
    }
    const write = [
      ["insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'card', now())", [org, owner.id, lead]],
      ["update public.record_views set views = 1 where organization_id = $1", [org]],
      ["delete from public.record_views where organization_id = $1", [org]],
    ] as const;
    for (const [sql, args] of write) {
      expect((await pgError(asMfaUser(owner.id, (q) => q(sql, [...args])))).code).toBe("42501");
    }
    expect((await pgError(asService((q) => q("select public.record_view_log($1, 'lead', $2)", [org, lead])))).code).toBe("42501");
  });

  it("a support session's views are logged and marked", async () => {
    const staff = await createUser("prv05-support");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]));
    try {
      await asMfaUser(admin.id, (q) => q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [org]));
      await asMfaUser(staff.id, (q) => q("select public.platform_open_support($1)", [org]));
      expect(await logView(staff, "contact", contact)).toBe(true);
      expect((await viewsOf()).filter((r) => r.user_id === staff.id)).toEqual([
        { user_id: staff.id, entity_type: "contact", entity_id: contact, kind: "card", views: 1, support: true },
      ]);
      // staff in a support session never read the log itself (a viewer)
      expect(await asMfaUser(staff.id, (q) => count(q, "select 1 from public.record_views"))).toBe(0);
    } finally {
      await asAdmin(async (q) => {
        await q("update public.support_access_grants set revoked_at = now() where organization_id = $1 and revoked_at is null", [org]);
        await q("delete from app.platform_staff where user_id = $1", [staff.id]);
        await q("delete from public.record_views where user_id = $1", [staff.id]);
      });
    }
  });

  it("the helper and the purge are not callable from the API; the purge removes only rows older than 24 months", async () => {
    for (const fn of ["app.record_views_purge_rows(integer)", "app.purge_old_record_views()", "app.org_sensitive_mode(uuid)"]) {
      expect(await asAdmin(async (q) => (await q<{ ok: boolean }>(`select has_function_privilege('authenticated', '${fn}', 'execute') as ok`)).rows[0].ok)).toBe(false);
    }
    const removed = await asAdmin(async (q) => {
      await q("update public.record_views set hour = now() - interval '25 months' where organization_id = $1 and user_id = $2", [org, viewer.id]);
      const n = (await q<{ n: number }>("select app.purge_old_record_views() as n")).rows[0].n;
      const left = await count(q, "select 1 from public.record_views where organization_id = $1", [org]);
      return { n, left };
    });
    expect(removed).toEqual({ n: 1, left: 5 });
  });

  it("turning it off needs a writable business and keeps two-step verification on", async () => {
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect((await pgError(setMode(owner, false))).hint).toBe("org:read_only");
    // turning it on is the safe side and stays allowed while read only
    expect((await setMode(owner, true)).sensitive_mode).toBe(true);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    expect(await setMode(owner, false)).toEqual({ sensitive_mode: false, require_mfa: true, api_keys_revoked: 0 });
    expect(await logView(member, "lead", lead)).toBe(false);
    await asMfaUser(owner.id, (q) => q("update public.organizations set require_mfa = false where id = $1", [org]));
  });
});
