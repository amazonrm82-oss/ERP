import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

// Owner answer (1043) ב: the first page load of a day in a business frame marks the person as seen that day
// (public.record_page_day, a sign_ins = 0 row in app.sign_in_days). Active users count it; sign-ins do not.

type Health = { active_users: number; sign_ins: number; sign_ins_prev: number; members: number };

let owner: { id: string };
let member: { id: string };
let outsider: { id: string };
let staff: { id: string };
let org: string;
let otherOrg: string;

const todayRow = (userId: string) =>
  asAdmin(async (q) =>
    (await q<{ n: number | null }>("select (select sign_ins from app.sign_in_days where user_id = $1 and day = (now() at time zone 'Asia/Jerusalem')::date) as n", [userId])).rows[0].n,
  );
const pageDay = (userId: string, orgId: string, claims: Record<string, unknown> = {}) =>
  asUser(userId, async (q) => (await q<{ r: boolean }>("select public.record_page_day($1) as r", [orgId])).rows[0].r, claims);
const facts = (orgId: string) => asAdmin(async (q) => (await q<{ h: Health }>("select app.org_health_facts($1) as h", [orgId])).rows[0].h);

beforeAll(async () => {
  owner = await createUser("pageday-owner");
  outsider = await createUser("pageday-outsider");
  staff = await createUser("pageday-staff");
  org = await createOrg(owner.id, "עסק נצפה");
  otherOrg = await createOrg(outsider.id, "עסק אחר");
  member = await addMember(org, owner.id, "member", "pageday-member");
});

afterAll(async () => {
  await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [staff.id]));
  await closePool();
});

describe("owner (1043) ב: the first page load of the day", () => {
  it("records only the caller, as an active member of the business, and never raises the sign-in count", async () => {
    expect(await pageDay(member.id, org)).toBe(true);
    expect(await todayRow(member.id)).toBe(0);
    // a repeat changes nothing
    expect(await pageDay(member.id, org)).toBe(true);
    expect(await todayRow(member.id)).toBe(0);
    // no argument names a person: the owner's day is untouched
    expect(await todayRow(owner.id)).toBeNull();
    // a business the caller is not a member of is refused, nothing written
    expect(await pageDay(member.id, otherOrg)).toBe(false);
    expect(await pageDay(outsider.id, org)).toBe(false);
    expect(await todayRow(outsider.id)).toBeNull();
    // a sign-in later the same day counts one sign-in on the same row; a page load after it keeps the count
    expect(await asUser(member.id, async (q) => (await q<{ r: boolean }>("select public.record_sign_in() as r")).rows[0].r)).toBe(true);
    expect(await todayRow(member.id)).toBe(1);
    expect(await pageDay(member.id, org)).toBe(true);
    expect(await todayRow(member.id)).toBe(1);
  });

  it("refuses anon, service_role, background and API tokens, an owed second step and a suspended member", async () => {
    expect((await pgError(asAnon((q) => q("select public.record_page_day($1)", [org]))))).toMatchObject({ code: "42501" });
    expect(await asAdmin(async (q) => (await q<{ a: boolean }>("select has_function_privilege('service_role', 'public.record_page_day(uuid)', 'execute') as a")).rows[0].a)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ a: boolean }>("select has_function_privilege('anon', 'public.record_page_day(uuid)', 'execute') as a")).rows[0].a)).toBe(false);
    const gil = await addMember(org, owner.id, "member", "pageday-gil");
    expect(await pageDay(gil.id, org, { crm_background: "x" })).toBe(false);
    expect(await pageDay(gil.id, org, { crm_api_key: "x" })).toBe(false);
    expect(await todayRow(gil.id)).toBeNull();
    // an account with a verified authenticator counts only at aal2
    await asAdmin((q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [gil.id]));
    expect(await pageDay(gil.id, org)).toBe(false);
    expect(await todayRow(gil.id)).toBeNull();
    expect(await asMfaUser(gil.id, async (q) => (await q<{ r: boolean }>("select public.record_page_day($1) as r", [org])).rows[0].r)).toBe(true);
    expect(await todayRow(gil.id)).toBe(0);
    const hila = await addMember(org, owner.id, "member", "pageday-hila");
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, hila.id]));
    expect(await pageDay(hila.id, org)).toBe(false);
    expect(await todayRow(hila.id)).toBeNull();
  });

  it("never in a support session, even for a staff member who is also a member", async () => {
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]);
      await q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'member', 'active')", [org, staff.id]);
      const grant = (await q<{ id: string }>("insert into public.support_access_grants (organization_id, granted_by, expires_at) values ($1, $2, now() + interval '1 day') returning id", [org, owner.id])).rows[0].id;
      await q("insert into app.support_sessions (organization_id, grant_id, staff_user_id) values ($1, $2, $3)", [org, grant, staff.id]);
    });
    expect(await asMfaUser(staff.id, async (q) => (await q<{ r: boolean }>("select public.record_page_day($1) as r", [org])).rows[0].r)).toBe(false);
    expect(await todayRow(staff.id)).toBeNull();
  });

  it("the health facts count a page-load-only day as active but not as a sign-in", async () => {
    const before = await facts(org);
    const ivy = await addMember(org, owner.id, "member", "pageday-ivy");
    // a day 10 days ago seen only by a page load
    await asAdmin((q) => q("insert into app.sign_in_days (user_id, day, sign_ins) values ($1, (now() at time zone 'Asia/Jerusalem')::date - 10, 0)", [ivy.id]));
    const after = await facts(org);
    expect(after.members).toBe(before.members + 1);
    expect(after.active_users).toBe(before.active_users + 1);
    expect(after.sign_ins).toBe(before.sign_ins);
    expect(after.sign_ins_prev).toBe(before.sign_ins_prev);
    // the count stays 0..50
    expect((await pgError(asAdmin((q) => q("update app.sign_in_days set sign_ins = -1 where user_id = $1", [ivy.id])))).code).toBe("23514");
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select convalidated as v from pg_constraint where conname = 'sign_in_days_sign_ins_range'")).rows[0].v)).toBe(true);
  });
});
