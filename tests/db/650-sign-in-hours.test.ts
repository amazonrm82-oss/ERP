import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/**
 * USR-15 (owner's answers (1151) ג, (1153) א; migration 022240): the business's sign-in hours. Outside them a manager,
 * member or viewer gets no role (app.membership_role), so every RLS rule shows them nothing; owners, admins and a background
 * session (crm_background) are exempt; the rule holds only while the business holds the plan key `access_restrictions`.
 */
describe("sign-in hours (USR-15)", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let allWeek: string, notToday: string;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const setHours = (who: U, hours: string | null) =>
    asUser(who.id, async (q) => {
      const updated = await q("update public.org_sign_in_hours set hours = $2::jsonb where organization_id = $1", [org, hours]);
      if (updated.rowCount === 0) await q("insert into public.org_sign_in_hours (organization_id, hours) values ($1, $2::jsonb)", [org, hours]);
    });
  const roleOf = (who: U, claims: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) => (await q<{ r: string | null }>("select app.membership_role($1)::text as r", [org])).rows[0].r, claims);
  const leadsSeen = (who: U, claims: Record<string, unknown> = {}) =>
    asUser(who.id, (q) => count(q, "select 1 from public.leads where organization_id = $1", [org]), claims);
  const blocked = (who: U) =>
    asUser(who.id, async (q) => (await q<{ r: { id: string; name: string; hours: unknown; time_zone: string }[] }>("select public.sign_in_hours_blocked_orgs() as r")).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("sh-owner");
    org = await createOrg(owner.id, "עסק השעות");
    admin = await addMember(org, owner.id, "admin", "sh-admin");
    manager = await addMember(org, owner.id, "manager", "sh-manager");
    member = await addMember(org, owner.id, "member", "sh-member");
    viewer = await addMember(org, owner.id, "viewer", "sh-viewer");
    outsider = await createUser("sh-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    await insertLead(owner.id, org, { full_name: "ליד לבדיקה" });
    const dow = await asAdmin(async (q) => (await q<{ d: number }>("select extract(dow from now() at time zone 'Asia/Jerusalem')::int as d")).rows[0].d);
    allWeek = JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, [{ start: "00:00", end: "23:59" }]])));
    // only the day after today, all day: now is outside
    notToday = JSON.stringify({ [DAYS[(dow + 1) % 7]]: [{ start: "00:00", end: "23:59" }] });
  });

  it("the plan key `access_restrictions` is off in every plan and in the fallback", async () => {
    const flags = await asAdmin(async (q) => (await q<{ key: string; f: boolean | null }>(
      "select key, (features ->> 'access_restrictions')::boolean as f from public.plans order by key")).rows);
    expect(flags.length).toBeGreaterThan(0);
    for (const row of flags) expect(row.f, row.key).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ f: string }>("select app.plan_key_defaults() -> 'features' ->> 'access_restrictions' as f")).rows[0].f)).toBe("false");
  });

  it("without the key hours cannot be set (clearing always can); outsiders and non-admins get a plain refusal", async () => {
    expect(await pgError(setHours(owner, notToday))).toMatchObject({ code: "P0001", hint: "feature:access_restrictions" });
    await setHours(admin, null);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.org_sign_in_hours (organization_id, hours) values ($1, $2::jsonb)", [org, allWeek]))))).toMatchObject({ code: "42501" });
    expect(await asUser(member.id, async (q) => (await q("update public.org_sign_in_hours set hours = $2::jsonb where organization_id = $1", [org, allWeek])).rowCount)).toBe(0);
    // the outsider sees nothing of another business's row
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.org_sign_in_hours where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.org_sign_in_hours where organization_id = $1", [otherOrg]))).toBe(0);
  });

  it("a week must be valid and not empty", async () => {
    await setFeatures(org, { access_restrictions: true });
    for (const bad of ["{}", '{"sun": [{"start": "10:00", "end": "09:00"}]}', '{"xyz": [{"start": "08:00", "end": "09:00"}]}', "[]"]) {
      const e = await pgError(setHours(owner, bad));
      expect(["P0001", "23514"], bad).toContain(e.code);
    }
    expect(await pgError(setHours(owner, "{}"))).toMatchObject({ hint: "sign_in_hours:invalid" });
  });

  it("outside the hours managers, members and viewers get no role and see nothing; owners and admins keep theirs", async () => {
    await setFeatures(org, { access_restrictions: true });
    await setHours(owner, notToday);
    expect(await roleOf(owner)).toBe("owner");
    expect(await roleOf(admin)).toBe("admin");
    for (const u of [manager, member, viewer]) {
      expect(await roleOf(u), u.email).toBeNull();
      expect(await leadsSeen(u), u.email).toBe(0);
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.organizations where id = $1", [org])), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q<{ r: unknown }>("select app.completeness_keys($1, 'lead') as r", [org])).rows[0].r), u.email).toBeNull();
      expect((await blocked(u)).map((b) => b.id), u.email).toEqual([org]);
    }
    expect(await leadsSeen(admin)).toBe(1);
    expect(await leadsSeen(owner)).toBe(1);
    expect(await blocked(owner)).toEqual([]);
    expect(await blocked(admin)).toEqual([]);
    expect(await blocked(outsider)).toEqual([]);
    const row = (await blocked(member))[0];
    expect(row).toMatchObject({ name: "עסק השעות", time_zone: "Asia/Jerusalem" });
    expect(row.hours).toEqual(JSON.parse(notToday));
    // a member cannot write either
    expect((await pgError(insertLeadAs(member, org))).code).toBe("42501");
  });

  it("a background session of IMP-04 (crm_background) is not cut", async () => {
    await setFeatures(org, { access_restrictions: true });
    await setHours(owner, notToday);
    const claims = { crm_background: "00000000-0000-0000-0000-000000000001" };
    expect(await roleOf(member, claims)).toBe("member");
    expect(await leadsSeen(member, claims)).toBe(1);
  });

  it("inside the hours everyone works; without the key the hours stop counting; clearing lifts them", async () => {
    await setFeatures(org, { access_restrictions: true });
    await setHours(admin, allWeek);
    for (const u of [manager, member, viewer]) {
      expect(await roleOf(u), u.email).toBe(u === manager ? "manager" : u === member ? "member" : "viewer");
      expect(await leadsSeen(u), u.email).toBe(1);
    }
    expect(await blocked(member)).toEqual([]);
    await setHours(owner, notToday);
    expect(await roleOf(member)).toBeNull();
    // the plan loses the key: the rule stops, nobody is locked out; clearing still works without it
    await setFeatures(org, { access_restrictions: false });
    expect(await roleOf(member)).toBe("member");
    expect(await blocked(member)).toEqual([]);
    await setHours(owner, null);
    await setFeatures(org, { access_restrictions: true });
    expect(await roleOf(member)).toBe("member");
  });

  it("each change is audited; the server and job workers (no person) are unaffected", async () => {
    await setFeatures(org, { access_restrictions: true });
    await setHours(owner, notToday);
    const audited = await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'org_sign_in_hours'", [org]));
    expect(audited).toBeGreaterThan(0);
    const updatedBy = await asAdmin(async (q) => (await q<{ by: string }>("select updated_by as by from public.org_sign_in_hours where organization_id = $1", [org])).rows[0].by);
    expect(updatedBy).toBe(owner.id);
    // service_role has no person, so no role anywhere, as before
    expect(await asService(async (q) => (await q<{ r: string | null }>("select app.membership_role($1)::text as r", [org])).rows[0].r)).toBeNull();
    // the internal checks are not callable by clients
    expect((await pgError(asUser(owner.id, (q) => q("select app.sign_in_hours_allowed($1, '{}'::jsonb, 'Asia/Jerusalem')", [org])))).code).toBe("42501");
    await setHours(owner, null);
  });
});

function insertLeadAs(who: U, org: string) {
  return insertLead(who.id, org, { full_name: "ליד חדש" });
}
