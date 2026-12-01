import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../unit/fixtures/org-health.json";

import { addMember, asAdmin, asAnon, asMfaUser, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

// TRU-05 (021433): the health score per business from counts only, read only through platform_* functions at aal2.

type Health = {
  members: number; active_users: number; sign_ins: number; sign_ins_prev: number; leads: number; leads_prev: number;
  setup_done: number; setup_total: number; activated: boolean; age_days: number;
  score: number; band: string; weakening: boolean; reasons: string[];
};

const staffIds: string[] = [];
const makeStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};

let owner: { id: string };
let support: { id: string };
let finance: { id: string };
let readonly: { id: string };
let alice: { id: string };
let bob: { id: string };
let carol: { id: string };
let orgA: string;
let orgB: string;

const health = (userId: string, orgs: string[]) =>
  asMfaUser(userId, async (q) => (await q<{ h: Record<string, Health> }>("select public.platform_org_health($1::uuid[]) as h", [orgs])).rows[0].h);

beforeAll(async () => {
  owner = await createUser("tru05-owner");
  support = await createUser("tru05-support");
  finance = await createUser("tru05-finance");
  readonly = await createUser("tru05-readonly");
  await makeStaff(owner.id, "owner");
  await makeStaff(support.id, "support");
  await makeStaff(finance.id, "finance");
  await makeStaff(readonly.id, "readonly");
  alice = await createUser("tru05-alice");
  bob = await createUser("tru05-bob");
  orgA = await createOrg(alice.id, "עסק בריא");
  orgB = await createOrg(bob.id, "עסק שקט");
  carol = await addMember(orgA, alice.id, "member", "tru05-carol");
});

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

describe("TRU-05: health score", () => {
  it("the pure rule equals the shared fixture", async () => {
    await asAdmin(async (q) => {
      for (const c of fixture) {
        const f = c.facts;
        const r = (
          await q<{ r: unknown }>("select app.org_health_rule($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r", [
            f.sign_ins, f.sign_ins_prev, f.active_users, f.members, f.leads, f.leads_prev, f.setup_done, f.setup_total, f.activated, f.age_days,
          ])
        ).rows[0].r;
        expect(r, c.name).toEqual(c.expect);
      }
    });
  });

  it("every platform role reads it at aal2; nobody else does", async () => {
    for (const who of [owner.id, support.id, finance.id, readonly.id]) expect(Object.keys(await health(who, [orgA]))).toEqual([orgA]);
    const sql = "select public.platform_org_health(array[$1]::uuid[])";
    expect((await pgError(asUser(owner.id, (q) => q(sql, [orgA])))).code).toBe("42501");
    expect((await pgError(asMfaUser(alice.id, (q) => q(sql, [orgA])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q(sql, [orgA])))).code).toBe("42501");
    for (const fn of ["select public.platform_health_watch(10, 0)"]) {
      expect((await pgError(asMfaUser(alice.id, (q) => q(fn)))).code).toBe("42501");
      expect((await pgError(asUser(support.id, (q) => q(fn)))).code).toBe("42501");
    }
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.platform_org_health(array_fill(gen_random_uuid(), array[201]))"))))).toMatchObject({ code: "22023", hint: "platform_health:too_many" });
    // the inner functions are closed to every client role
    for (const role of ["authenticated", "service_role", "anon"]) {
      const can = await asAdmin(async (q) =>
        (await q<{ a: boolean; b: boolean }>(
          `select has_function_privilege($1, 'app.org_health_facts(uuid)', 'execute') as a,
                  has_function_privilege($1, 'app.org_health_rule(integer, integer, integer, integer, integer, integer, integer, integer, boolean, integer)', 'execute') as b`,
          [role],
        )).rows[0],
      );
      expect(can).toEqual({ a: false, b: false });
    }
  });

  it("counts sign-ins, active users, leads, setup and activation per business, counts only", async () => {
    // sessions: alice signed in now and 40 days ago; carol's last session was used 20 days ago; bob nothing
    await asAdmin(async (q) => {
      await q("insert into auth.sessions (user_id, created_at, updated_at) values ($1, now() - interval '1 day', now()), ($1, now() - interval '40 days', now() - interval '40 days')", [alice.id]);
      await q("insert into auth.sessions (user_id, created_at, updated_at) values ($1, now() - interval '20 days', now() - interval '20 days')", [carol.id]);
    });
    // leads: two real ones, one imported, sample data (not counted), one in another business
    await insertLead(alice.id, orgA, { full_name: "לקוח סודי מאוד", email: "secret@example.test" });
    await insertLead(carol.id, orgA, { full_name: "לקוח שני" });
    const job = await asUser(alice.id, async (q) =>
      (await q<{ id: string }>("insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'x.csv', 'skip') returning id", [orgA])).rows[0].id,
    );
    await insertLead(alice.id, orgA, { full_name: "מיובא", import_job_id: job });
    await asUser(alice.id, (q) => q("update public.import_jobs set status = 'done', created_count = 1 where id = $1", [job]));
    await asUser(alice.id, (q) => q("select public.sample_data_add($1)", [orgA]));
    await insertLead(bob.id, orgB, { full_name: "ליד של עסק אחר" });
    // a lead in the bin is not counted
    const binned = await insertLead(alice.id, orgA, { full_name: "בסל" });
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [binned]));
    // a suspended member is neither a member nor "a second member" for the setup checklist
    const dan = await addMember(orgB, bob.id, "member", "tru05-dan");
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [orgB, dan.id]));
    await asAdmin((q) => q("insert into app.org_activation (organization_id, activated_at, lead_created_at) values ($1, now(), now()) on conflict do nothing", [orgA]));

    const h = await health(support.id, [orgA, orgB]);
    expect(h[orgA]).toMatchObject({ members: 2, active_users: 1, sign_ins: 2, sign_ins_prev: 1, leads: 2, leads_prev: 0, setup_total: 7, activated: true });
    // done: a second active member, a real lead and a finished import; not done: business details, a form, a real deal
    // (sample deals do not count), notifications on
    expect(h[orgA].setup_done).toBe(3);
    expect(h[orgB]).toMatchObject({ members: 1, active_users: 0, sign_ins: 0, leads: 1, activated: false, setup_done: 1 });
    // score = 2 + floor(25 x 1/2) + floor(5 x 2 / 2) + floor(20 x 3/7) + 10
    expect(h[orgA].score).toBe(2 + 12 + 5 + 8 + 10);
    const text = JSON.stringify(h);
    for (const secret of ["לקוח סודי", "secret@", "ליד של עסק אחר", alice.id, carol.id]) expect(text).not.toContain(secret);
  });

  it("lists a weakening business for a call, page by page, with the share active after 60 days", async () => {
    // created_at is kept by a trigger; the test moves it back with triggers off for this transaction only
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.organizations set created_at = now() - interval '20 days' where id = $1", [orgB]);
      await q("update public.organizations set created_at = now() - interval '70 days' where id = $1", [orgA]);
    });
    type W = {
      summary: Record<string, number>; offset: number; limit: number; checked: number; next_offset: number | null;
      rows: (Health & { id: string; name: string })[];
    };
    const watch = (who: string, limit: number, offset: number) =>
      asMfaUser(who, async (q) => (await q<{ w: W }>("select public.platform_health_watch($1, $2) as w", [limit, offset])).rows[0].w);
    // every platform role reads it at aal2
    for (const who of [owner.id, support.id, finance.id, readonly.id]) {
      const w = await watch(who, 200, 0);
      const b = w.rows.find((r) => r.id === orgB);
      expect(b, who).toMatchObject({ name: "עסק שקט", weakening: true, reasons: ["no_active_users"], band: "weak" });
      expect(w.rows.find((r) => r.id === orgA)).toBeUndefined();
      expect(w.summary.businesses).toBeGreaterThanOrEqual(2);
      // orgA is older than 60 days and alice is active
      expect(w.summary.older_60).toBeGreaterThanOrEqual(1);
      expect(w.summary.active_older_60).toBeGreaterThanOrEqual(1);
      expect(w.summary.active_older_60).toBeLessThanOrEqual(w.summary.older_60);
      const firstCalm = w.rows.findIndex((r) => !r.weakening);
      if (firstCalm >= 0) expect(w.rows.slice(firstCalm).every((r) => !r.weakening)).toBe(true);
    }
    // one business a page: each page scores one, the next offset walks them all, and orgB is found on one page only
    let offset: number | null = 0;
    let pages = 0;
    let seenB = 0;
    while (offset !== null && pages < 1000) {
      const w = await watch(support.id, 1, offset);
      expect(w.checked).toBeLessThanOrEqual(1);
      seenB += w.rows.filter((r) => r.id === orgB).length;
      offset = w.next_offset;
      pages += 1;
    }
    expect(seenB).toBe(1);
    expect((await pgError(asMfaUser(alice.id, (q) => q("select public.platform_health_watch(10, 0)"))))).toMatchObject({ code: "42501" });
  });
});
