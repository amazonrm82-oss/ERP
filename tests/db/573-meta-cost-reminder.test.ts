import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, asUser, closePool, createUser, pgError } from "./helpers";

// Backlog 24 (021842): a quarterly reminder on the admin panel to re-check Meta's WhatsApp cost, shown to the platform
// owner and finance (aal2) until one of them marks the current quarter; the mark is logged.

type Review = { quarter: string; checked: boolean; checked_at: string | null };

const staffIds: string[] = [];
const makeStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};
let owner: { id: string }, support: { id: string }, finance: { id: string }, readonly: { id: string }, stranger: { id: string };

const review = (userId: string) =>
  asMfaUser(userId, async (q) => (await q<{ r: Review }>("select public.platform_meta_cost_review() as r")).rows[0].r);
const mark = (userId: string, quarter: string) =>
  asMfaUser(userId, (q) => q("select public.platform_meta_cost_checked($1::date)", [quarter]));
const quarterNow = () =>
  asAdmin(async (q) => (await q<{ d: string }>("select date_trunc('quarter', (now() at time zone 'Asia/Jerusalem')::date)::date::text as d")).rows[0].d);

beforeAll(async () => {
  owner = await createUser("mcr-owner");
  support = await createUser("mcr-support");
  finance = await createUser("mcr-finance");
  readonly = await createUser("mcr-readonly");
  stranger = await createUser("mcr-stranger");
  await makeStaff(owner.id, "owner");
  await makeStaff(support.id, "support");
  await makeStaff(finance.id, "finance");
  await makeStaff(readonly.id, "readonly");
  await asAdmin((q) => q("delete from app.platform_cost_reviews"));
});

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from app.platform_cost_reviews");
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

describe("quarterly Meta cost reminder (backlog 24)", () => {
  it("shows the current quarter unchecked to the owner and finance only, at aal2", async () => {
    const quarter = await quarterNow();
    expect(quarter).toMatch(/^\d{4}-(01|04|07|10)-01$/);
    expect(await review(owner.id)).toEqual({ quarter, checked: false, checked_at: null });
    expect(await review(finance.id)).toMatchObject({ quarter, checked: false });
    for (const u of [support, readonly, stranger]) {
      expect((await pgError(review(u.id))).code).toBe("42501");
    }
    // a password-only session of the owner gets nothing
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_meta_cost_review()")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_meta_cost_checked($1::date)", [quarter])))).code).toBe("42501");
  });

  it("marks only the current quarter, once, and logs it", async () => {
    const quarter = await quarterNow();
    for (const u of [support, readonly]) expect((await pgError(mark(u.id, quarter))).code).toBe("42501");
    const previous = await asAdmin(async (q) => (await q<{ d: string }>("select ($1::date - interval '3 months')::date::text as d", [quarter])).rows[0].d);
    for (const wrong of [previous, "2030-01-01", "2026-02-01"]) {
      const err = await pgError(mark(finance.id, wrong));
      expect(err.code).toBe("22023");
      expect(err.hint).toBe("meta_cost:quarter");
    }
    await mark(finance.id, quarter);
    const r = await review(owner.id);
    expect(r.checked).toBe(true);
    expect(r.checked_at).not.toBeNull();
    // again: the first mark stays, one log line
    await mark(owner.id, quarter);
    const kept = await asAdmin(async (q) => (await q<{ by: string; n: string }>(
      "select (select checked_by::text from app.platform_cost_reviews where quarter = $1::date) as by, (select count(*) from app.platform_log where action = 'meta_cost.checked' and details ->> 'quarter' = $1::text) as n",
      [quarter])).rows[0]);
    expect(kept.by).toBe(finance.id);
    expect(Number(kept.n)).toBe(1);
  });

  it("the table is closed to every client role", async () => {
    const grants = await asAdmin(async (q) => (await q<{ n: string }>(
      "select count(*) as n from information_schema.role_table_grants where table_schema = 'app' and table_name = 'platform_cost_reviews' and grantee in ('anon', 'authenticated', 'service_role')")).rows[0].n);
    expect(Number(grants)).toBe(0);
    const rls = await asAdmin(async (q) => (await q<{ r: boolean }>("select relrowsecurity as r from pg_class where oid = 'app.platform_cost_reviews'::regclass")).rows[0].r);
    expect(rls).toBe(true);
  });
});
