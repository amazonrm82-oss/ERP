import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Notice = { user_id: string; title: string; body: string; entity_type: string; entity_id: string };

/**
 * PRK-05: the monthly privacy report. The page is made with the owner's session; the only read without one is the last
 * sign-in time, through a narrow definer for owners and admins. The monthly notice carries counts only.
 */
describe("the periodic privacy report (PRK-05)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;

  const inactive = (who: U, days = 60, o = org) =>
    asMfaUser(who.id, async (q) => (await q<{ r: Array<{ user_id: string; last_sign_in_at: string | null }> }>("select public.privacy_report_inactive_members($1, $2) as r", [o, days])).rows[0].r);
  const notices = (o = org) =>
    asAdmin(async (q) => (await q<Notice>("select user_id, title, body, entity_type, entity_id from public.notifications where organization_id = $1 and entity_type = 'privacy_report' order by user_id", [o])).rows);
  // the job at a chosen moment of the business's day
  const runAt = (local: string, o = org) =>
    asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'Asia/Jerusalem' where id = $1", [o]);
      const due = (await q<{ d: string | null }>("select app.privacy_report_month_due($1::timestamp)::text as d", [local])).rows[0].d;
      return due;
    });

  beforeAll(async () => {
    owner = await createUser("prk05-owner");
    org = await createOrg(owner.id, "עסק הדוח");
    admin = await addMember(org, owner.id, "admin", "prk05-admin");
    member = await addMember(org, owner.id, "member", "prk05-member");
    viewer = await addMember(org, owner.id, "viewer", "prk05-viewer");
    outsider = await createUser("prk05-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await insertLead(owner.id, org, { full_name: "ליד" });
    await asAdmin(async (q) => {
      // the owner and the admin signed in today; the member 90 days ago; the viewer never
      await q("update auth.users set last_sign_in_at = now() where id = any($1)", [[owner.id, admin.id, outsider.id]]);
      await q("update auth.users set last_sign_in_at = now() - interval '90 days' where id = $1", [member.id]);
      await q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner.id]);
      await q("insert into auth.mfa_factors (user_id, status) values ($1, 'unverified')", [admin.id]);
    });
    await asMfaUser(owner.id, (q) => q("select public.log_list_export($1, 'lead', 'csv', 5, 'filtered', '{}'::jsonb)", [org]));
    await asAdmin((q) =>
      q("insert into public.privacy_requests (organization_id, request_type, requester_name, contact_kind, contact_value, target_date) values ($1, 'access', 'מבקש', 'email', 'a@example.test', current_date + 30)", [org]),
    );
  });

  it("lists the active members who have not signed in for the period, ids and times only, to owners and admins", async () => {
    for (const who of [owner, admin]) {
      const rows = await inactive(who);
      expect(rows.map((r) => r.user_id).sort()).toEqual([member.id, viewer.id].sort());
      // never signed in comes first
      expect(rows[0]).toEqual({ user_id: viewer.id, last_sign_in_at: null });
      expect(Object.keys(rows[1]).sort()).toEqual(["last_sign_in_at", "user_id"]);
    }
    expect((await inactive(owner, 120)).map((r) => r.user_id)).toEqual([viewer.id]);
    for (const who of [member, viewer, outsider]) {
      expect((await pgError(inactive(who))).code).toBe("42501");
    }
    expect((await pgError(inactive(owner, 3))).code).toBe("22023");
    expect(await asAnon(async (q) => (await pgError(q("select public.privacy_report_inactive_members($1, 60)", [org]))).code)).toBe("42501");
  });

  it("is due from 09:00 on the 1st through the 7th of the month in the business's zone", async () => {
    expect(await runAt("2026-12-01 08:59")).toBeNull();
    expect(await runAt("2026-12-01 09:00")).toBe("2026-12-01");
    expect(await runAt("2026-12-07 23:00")).toBe("2026-12-01");
    expect(await runAt("2026-12-08 09:00")).toBeNull();
  });

  it("the monthly notice goes once a month to the active owners and admins, with counts only", async () => {
    const counts = await asAdmin(async (q) => (await q<{ c: Record<string, number | null> }>("select app.privacy_report_counts($1) as c", [org])).rows[0].c);
    // the member (90 days) and the viewer (never); everyone but the owner has no verified factor; one export; retention
    // off; one open request
    expect(counts).toEqual({ inactive: 2, no_mfa: 3, exports: 1, retention_due: null, open_requests: 1 });
    const job = (at: string, o = [org, otherOrg]) =>
      asAdmin(async (q) => (await q<{ n: number }>("select app.send_privacy_reports($1::uuid[], $2::timestamptz) as n", [o, at])).rows[0].n);
    // 2027-01-01 08:00 in Jerusalem is not due yet; 10:00 is, once; the 9th is not
    expect(await job("2027-01-01T06:00:00Z")).toBe(0);
    expect(await job("2027-01-01T08:00:00Z")).toBe(2);
    expect(await job("2027-01-03T08:00:00Z")).toBe(0);
    const got = await notices();
    expect(got.map((n) => n.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(got[0].title).toBe("דוח פרטיות חודשי");
    expect(got[0].body).toBe("לא נכנסו 60 יום: 2 · בלי אימות דו-שלבי: 3 · ייצואים ב-30 יום: 1 · בקשות פרטיות פתוחות: 1");
    expect(got[0].entity_id).toBe(org);
    expect((await notices(otherOrg)).length).toBe(1);
    // a new month sends again; a suspended business is never served
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [otherOrg]));
    expect(await job("2027-02-01T08:00:00Z")).toBe(1);
    expect((await notices()).length).toBe(4);
    expect((await notices(otherOrg)).length).toBe(1);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [otherOrg]));
  });

  it("a month with nothing to report sends nothing and is still marked done (owner 558 ב)", async () => {
    const quiet = await createUser("prk05-quiet");
    const quietOrg = await createOrg(quiet.id, "עסק שקט");
    await asAdmin(async (q) => {
      await q("update auth.users set last_sign_in_at = now() where id = $1", [quiet.id]);
      await q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [quiet.id]);
    });
    const counts = await asAdmin(async (q) => (await q<{ c: Record<string, number | null> }>("select app.privacy_report_counts($1) as c", [quietOrg])).rows[0].c);
    expect(counts).toEqual({ inactive: 0, no_mfa: 0, exports: 0, retention_due: null, open_requests: 0 });
    const sent = await asAdmin(async (q) => (await q<{ n: number }>("select app.send_privacy_reports($1::uuid[], '2027-03-01T08:00:00Z') as n", [[quietOrg]])).rows[0].n);
    expect(sent).toBe(0);
    expect(await notices(quietOrg)).toEqual([]);
    const done = await asAdmin(async (q) => (await q<{ d: string | null }>("select done_at::text as d from app.privacy_report_months where organization_id = $1 and month = '2027-03-01'", [quietOrg])).rows[0]?.d ?? null);
    expect(done).not.toBeNull();
  });

  it("the notice's count of members without two-step verification equals what the users screen reads (org_members_mfa)", async () => {
    const withMfa = await asMfaUser(owner.id, async (q) => (await q<{ r: string[] }>("select public.org_members_mfa($1) as r", [org])).rows[0].r);
    const active = await asAdmin(async (q) => (await q<{ id: string }>("select user_id as id from public.memberships where organization_id = $1 and status = 'active'", [org])).rows.map((r) => r.id));
    const counts = await asAdmin(async (q) => (await q<{ c: Record<string, number | null> }>("select app.privacy_report_counts($1) as c", [org])).rows[0].c);
    expect(counts.no_mfa).toBe(active.filter((id) => !withMfa.includes(id)).length);
    expect(counts.no_mfa).toBeGreaterThan(0);
  });

  it("counts the leads past the retention period while the policy is on", async () => {
    await asAdmin((q) => q("insert into app.lead_retention_settings (organization_id, enabled, months) values ($1, true, 6) on conflict (organization_id) do update set enabled = true, months = 6", [org]));
    // an old lead (created_at is kept by a trigger, so the update skips triggers)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.leads set created_at = now() - interval '2 years' where organization_id = $1", [org]);
    });
    const counts = await asAdmin(async (q) => (await q<{ c: Record<string, number | null> }>("select app.privacy_report_counts($1) as c", [org])).rows[0].c);
    expect(counts.retention_due).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ b: string }>("select app.privacy_report_body(app.privacy_report_counts($1)) as b", [org])).rows[0].b)).toContain("עברו את תקופת השמירה: 1");
    await asAdmin((q) => q("update app.lead_retention_settings set enabled = false where organization_id = $1", [org]));
  });

  it("the counting functions are not callable from the API", async () => {
    for (const fn of ["app.privacy_report_counts(uuid)", "app.send_privacy_reports(uuid[], timestamptz)"]) {
      expect(await asAdmin(async (q) => (await q<{ ok: boolean }>(`select has_function_privilege('authenticated', '${fn}', 'execute') as ok`)).rows[0].ok)).toBe(false);
    }
  });
});
