// RVW-189 (migration _webhook_drops.sql): an outgoing-webhook event of a business that cannot send (not writable, or without
// plan key api_access) is still never sent, but it is counted per business, UTC day and reason in app.webhook_drop_days, and
// the nightly job writes one app.platform_log line 'webhooks.dropped' per business and ended day, counts only. The drain
// itself is unchanged (test 456's pins); a statement trigger on app.webhook_events does the counting.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const HINT = "whsec_abcd";

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const setPlan = (org: string, on: boolean) =>
  asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('api_access', $2::boolean) where organization_id = $1", [org, on]));

async function business(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  await setPlan(org, true);
  const hook = await asUser(owner.id, async (q) => {
    const id = randomUUID();
    await q("select public.webhook_create($1, $2, 'יעד', 'https://hooks.example.co.il/in', array['lead.created'], $3, $4)", [org, id, ENVELOPE, HINT]);
    return id;
  });
  return { owner, org, hook };
}

const addEvent = (org: string) =>
  asAdmin(async (q) =>
    (await one<{ id: string }>(q, "insert into app.webhook_events (organization_id, event_type, record_type, record_id) values ($1, 'lead.created', 'lead', $2) returning id", [org, randomUUID()])).id,
  );
const drain = () => asAdmin((q) => q("select app.webhook_drain()"));
const deliveries = (org: string) =>
  asAdmin(async (q) => (await one<{ n: number }>(q, "select count(*)::int as n from public.webhook_deliveries where organization_id = $1", [org])).n);
const counters = (org: string) =>
  asAdmin(async (q) =>
    (await q<{ day: string; not_writable: number; no_api_access: number; logged: boolean }>(
      "select day::text, not_writable, no_api_access, logged_at is not null as logged from app.webhook_drop_days where organization_id = $1 order by day", [org])).rows,
  );
const today = () => asAdmin(async (q) => (await one<{ d: string }>(q, "select ((now() at time zone 'UTC')::date)::text as d")).d);
const waiting = (org: string) =>
  asAdmin(async (q) => (await one<{ n: number }>(q, "select count(*)::int as n from app.webhook_events where organization_id = $1 and processed_at is null", [org])).n);

describe("RVW-189: webhook events a business cannot send leave a count", () => {
  beforeAll(async () => {
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'webhook.deliver'"));
  });
  afterAll(async () => {
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running')"));
  });

  it("a writable business with api_access still delivers, and nothing is counted", async () => {
    const a = await business("wdrop-open");
    await insertLead(a.owner.id, a.org);
    await drain();
    expect(await deliveries(a.org)).toBe(1);
    expect(await waiting(a.org)).toBe(0);
    expect(await counters(a.org)).toEqual([]);
  });

  it("a read-only business queues no delivery; its events are counted not_writable", async () => {
    const a = await business("wdrop-ro");
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [a.org]));
    await addEvent(a.org);
    await addEvent(a.org);
    await drain();
    expect(await waiting(a.org)).toBe(0);
    expect(await deliveries(a.org)).toBe(0);
    expect(await counters(a.org)).toEqual([{ day: await today(), not_writable: 2, no_api_access: 0, logged: false }]);
    // the next run adds to the same day's row
    await addEvent(a.org);
    await drain();
    expect(await counters(a.org)).toEqual([{ day: await today(), not_writable: 3, no_api_access: 0, logged: false }]);
  });

  it("a business without api_access queues no delivery; its events are counted no_api_access", async () => {
    const a = await business("wdrop-plan");
    await setPlan(a.org, false);
    await addEvent(a.org);
    await drain();
    expect(await deliveries(a.org)).toBe(0);
    expect(await counters(a.org)).toEqual([{ day: await today(), not_writable: 0, no_api_access: 1, logged: false }]);
    // a business that is both: the writable rule comes first, as in the drain
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [a.org]));
    await addEvent(a.org);
    await drain();
    expect(await counters(a.org)).toEqual([{ day: await today(), not_writable: 1, no_api_access: 1, logged: false }]);
  });

  it("an event the fan-out failed on (failed_code) is not counted, nor is any other update", async () => {
    const a = await business("wdrop-failed");
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [a.org]));
    const id = await addEvent(a.org);
    await asAdmin((q) => q("update app.webhook_events set processed_at = now(), failed_code = 'XX000' where id = $1", [id]));
    await asAdmin((q) => q("update app.webhook_events set occurred_at = occurred_at where id = $1", [id]));
    expect(await counters(a.org)).toEqual([]);
  });

  it("the counters hold ids and counts only, and no client role reads them or runs the functions", async () => {
    const cols = await asAdmin(async (q) =>
      (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'webhook_drop_days' order by ordinal_position")).rows.map((r) => r.c),
    );
    expect(cols).toEqual(["organization_id", "day", "not_writable", "no_api_access", "logged_at"]);
    expect((await pgError(asService((q) => q("select * from app.webhook_drop_days")))).code).toBe("42501");
    const fns = await asAdmin(async (q) =>
      (
        await q<{ name: string; definer: boolean; anon: boolean; authenticated: boolean; service: boolean }>(
          `select p.proname as name, p.prosecdef as definer,
                  has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                  has_function_privilege('service_role', p.oid, 'execute') as service
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname in ('webhook_drop_reason', 'webhook_events_drop_count', 'flush_webhook_drops',
                                                      'run_webhook_drop_days_purge', 'run_webhook_drops_nightly', 'webhook_drop_days_purge_rows')
            order by 1`,
        )
      ).rows,
    );
    expect(fns).toHaveLength(6);
    for (const row of fns) expect(row, row.name).toMatchObject({ definer: true, anon: false, authenticated: false, service: false });
  });

  it("the nightly job logs an ended day once, counts only, then removes logged rows older than 13 months", async () => {
    const a = await business("wdrop-night");
    await asAdmin(async (q) => {
      await q("insert into app.webhook_drop_days (organization_id, day, not_writable, no_api_access) values ($1, ((now() at time zone 'UTC') - interval '1 day')::date, 4, 1)", [a.org]);
      await q("insert into app.webhook_drop_days (organization_id, day, not_writable, logged_at) values ($1, ((now() at time zone 'UTC') - interval '14 months')::date, 2, now())", [a.org]);
      await q("insert into app.webhook_drop_days (organization_id, day, no_api_access) values ($1, (now() at time zone 'UTC')::date, 7)", [a.org]);
    });
    const n = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_webhook_drops_nightly() as n")).n);
    expect(n).toBeGreaterThanOrEqual(2);
    const left = await counters(a.org);
    // yesterday logged, today not yet (the day has not ended), the 14-month row removed
    expect(left.map((r) => r.logged)).toEqual([true, false]);
    const lines = await asAdmin(async (q) =>
      (await q<{ details: Record<string, unknown>; actor: string | null }>("select details, actor_id as actor from app.platform_log where action = 'webhooks.dropped' and organization_id = $1", [a.org])).rows,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].actor).toBeNull();
    expect(Object.keys(lines[0].details).sort()).toEqual(["day", "no_api_access", "not_writable", "total"]);
    expect(lines[0].details).toMatchObject({ not_writable: 4, no_api_access: 1, total: 5 });
    // a second run logs nothing new
    await asAdmin((q) => q("select app.run_webhook_drops_nightly()"));
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select count(*)::int as n from app.platform_log where action = 'webhooks.dropped' and organization_id = $1", [a.org])).n)).toBe(1);
  });

  it("without the pasted purge function the wrapper is a no-op", async () => {
    const n = await asAdmin(async (q) => {
      await q("alter function app.webhook_drop_days_purge_rows(integer) rename to webhook_drop_days_purge_rows_hidden");
      try {
        return (await one<{ n: number }>(q, "select app.run_webhook_drop_days_purge() as n")).n;
      } finally {
        await q("alter function app.webhook_drop_days_purge_rows_hidden(integer) rename to webhook_drop_days_purge_rows");
      }
    });
    expect(n).toBe(0);
  });

  it("the counters go with the business", async () => {
    const a = await business("wdrop-gone");
    await asAdmin((q) => q("insert into app.webhook_drop_days (organization_id, day, not_writable) values ($1, current_date, 1)", [a.org]));
    const fk = await asAdmin(async (q) =>
      (await one<{ del: string }>(q, "select confdeltype as del from pg_constraint where conrelid = 'app.webhook_drop_days'::regclass and contype = 'f'")).del,
    );
    expect(fk).toBe("c");
  });
});
