import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, closePool, createUser } from "./helpers";

/**
 * OPS-11 review (read speed): the platform read of product usage on 2,200,000 kept counts (600 businesses, 10
 * capabilities, 366 days) stays well under the hosted statement timeout. Series and totals come from the kept sums
 * (app.product_usage_key_days); the per-business part reads at most 92 days of app.product_usage_days through its covering
 * index; one business reads its own rows by its key. The fixture is analyzed first: unanalyzed estimates hide plans that
 * real statistics pick (021144). The counts belong to made-up business ids (foreign keys off while loading) and are removed
 * at the end.
 */

const BOUND_MS = 2000;
const BUSINESSES = 600;
const KEYS = ["leads_created", "contacts_created", "deals_created", "tasks_created", "notes_logged", "quotes_created", "messages_email", "messages_sms", "ai_actions", "exports"];
const PREFIX = "00000000-0000-4000-8486-";

let staff: { id: string };

beforeAll(async () => {
  staff = await createUser("ops11-speed-staff");
  await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [staff.id]));
  await asAdmin(async (q) => {
    await q("set local session_replication_role = replica");
    await q(
      `insert into app.product_usage_days (organization_id, day, key, count)
       select ($1 || lpad(to_hex(b), 12, '0'))::uuid, (now() at time zone 'Asia/Jerusalem')::date - d, k, 1 + (b * 7 + d) % 23
         from generate_series(1, $2::integer) b
        cross join generate_series(1, 366) d
        cross join unnest($3::text[]) k
       on conflict do nothing`,
      [PREFIX, BUSINESSES, KEYS],
    );
  });
  await asAdmin((q) => q("select app.product_usage_key_days_refresh((now() at time zone 'Asia/Jerusalem')::date - 366, (now() at time zone 'Asia/Jerusalem')::date)"));
  await asAdmin((q) => q("analyze app.product_usage_days, app.product_usage_key_days"));
}, 600_000);

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from app.product_usage_days where organization_id::text like $1", [`${PREFIX}%`]);
    await q("delete from app.product_usage_key_days");
    await q("delete from app.platform_staff where user_id = $1", [staff.id]);
  });
  await closePool();
}, 120_000);

type Usage = { by_business: boolean; businesses: unknown[]; business_total: number | null; series: unknown[]; totals: Record<string, { count: number; businesses?: number }> };

const timed = async (from: number, to: number, grain: string, org: string | null, offset = 0) => {
  const started = Date.now();
  const u = await asMfaUser(staff.id, async (q) =>
    (await q<{ u: Usage }>(
      "select public.platform_product_usage((now() at time zone 'Asia/Jerusalem')::date - $1::integer, (now() at time zone 'Asia/Jerusalem')::date - $2::integer, $3, $4::uuid, 50, $5) as u",
      [from, to, grain, org, offset],
    )).rows[0].u,
  );
  return { ms: Date.now() - started, u };
};

describe("product usage reads on a large platform (OPS-11 review)", () => {
  it("340 days by month (the 2026-01-01 floor keeps a full year out today), from the kept sums", async () => {
    const { ms, u } = await timed(340, 1, "month", null);
    expect(u.by_business).toBe(false);
    expect(u.businesses).toEqual([]);
    expect(Object.keys(u.totals).sort()).toEqual([...KEYS].sort());
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it("90 days by day with distinct businesses and the business page, first and a later page", async () => {
    for (const offset of [0, 500]) {
      const { ms, u } = await timed(90, 1, "day", null, offset);
      expect(u.by_business).toBe(true);
      expect(u.business_total).toBe(BUSINESSES);
      expect(u.businesses).toHaveLength(50);
      expect(u.totals.leads_created.businesses).toBe(BUSINESSES);
      expect(ms, String(offset)).toBeLessThan(BOUND_MS);
    }
  });

  it("one business over 340 days", async () => {
    const { ms, u } = await timed(340, 1, "week", `${PREFIX}${(7).toString(16).padStart(12, "0")}`);
    expect(u.totals.leads_created.businesses).toBe(1);
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it("the job's refresh of the last week of sums", async () => {
    const started = Date.now();
    await asAdmin((q) => q("select app.product_usage_key_days_refresh((now() at time zone 'Asia/Jerusalem')::date - 7, (now() at time zone 'Asia/Jerusalem')::date)"));
    expect(Date.now() - started).toBeLessThan(BOUND_MS);
  });
});
