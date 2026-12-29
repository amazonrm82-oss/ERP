// API-04 follow-ups (wave 4 completion round, migration _api_key_race.sql): two lock waits of the outgoing webhooks.
// (a) An API write racing the removal of its key (only through its membership's cascade) no longer fails on the foreign key
//     of the webhook event or of the drain's delivery: app.api_key_check holds the member's and the key's row FOR KEY SHARE
//     for a write, and app.webhook_fanout_event takes the event's key FOR KEY SHARE NOWAIT before a delivery names it.
// (b) app.webhook_fanout_event takes each subscribing destination FOR KEY SHARE NOWAIT: a person's removal of the destination
//     under way is a lock conflict at once (the drain leaves the business for its next run), never a wait.
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: Record<string, unknown> & { error?: { code: string } } };

const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until the backend `pid` waits for a lock (a row lock another open transaction holds). */
async function waitsForLock(pid: number) {
  for (let i = 0; i < 100; i++) {
    const n = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from pg_locks where pid = $1 and not granted", [pid])).rows[0].n);
    if (n > 0) return;
    await sleep(50);
  }
  throw new Error(`backend ${pid} never waited for a lock`);
}

describe("API-04 follow-ups: a key or a destination removed during a write or a drain", () => {
  let owner: U;
  let org: string;
  let hook: string;

  const makeMember = async (label: string) => {
    const m = await addMember(org, owner.id, "member", label);
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const key = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'race', $3, false, '{lead}', $2) returning id",
        [org, m.id, token.slice(0, 13)],
      )).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [id, org, sha(token)]);
      return id;
    });
    return { m, token, key };
  };
  const createLead = (q: Query, token: string, name: string) =>
    q<{ r: Answer }>("select public.api_create($1, 'lead', $2, null) as r", [sha(token), JSON.stringify({ full_name: name })]).then((r) => r.rows[0].r);
  // a member who owns records cannot leave (their records' foreign keys): the lead the write made goes to the owner first
  const handOver = (leadId: string) => asAdmin((q) => q("update public.leads set owner_id = $2 where organization_id = $1 and id = $3", [org, owner.id, leadId]));
  const removeMembership = (q: Query, user: string) =>
    q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, user]);

  beforeAll(async () => {
    owner = await createUser("race-owner");
    org = await createOrg(owner.id, "עסק מרוץ");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}' where organization_id = $1", [org]));
    hook = randomUUID();
    await asUser(owner.id, (q) => q("select public.webhook_create($1, $2, 'יעד', 'https://hooks.example.co.il/in', array['lead.created'], $3, 'whsec_abcd')", [org, hook, ENVELOPE]));
  });

  it("(a) a write that meets a removal of its membership under way answers 401, never a foreign-key error", async () => {
    const { m, token } = await makeMember("race-a1");
    const pid = deferred<number>();
    const { pending } = await asAdmin(async (a) => {
      await removeMembership(a, m.id);
      // the removal is open: the API write starts now, waits for it, and then finds no key
      const pending = asService(async (q) => {
        pid.resolve((await q<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid);
        return createLead(q, token, "ליד במרוץ");
      });
      await waitsForLock(await pid.promise);
      return { pending };
    });
    const answer = await pending;
    expect(answer.status, JSON.stringify(answer.body)).toBe(401);
    expect(await asAdmin(async (q) => (await q("select 1 from public.leads where organization_id = $1 and full_name = 'ליד במרוץ'", [org])).rowCount)).toBe(0);
  });

  it("(a) a removal of the membership that starts during a write waits for it; the event keeps the key until the removal clears it", async () => {
    const { m, token, key } = await makeMember("race-a2");
    const answer = await asService(async (q) => {
      const r = await createLead(q, token, "ליד לפני ההסרה");
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      // the write is still open: a removal cannot take the key's row (it waits) until the write commits
      const err = await pgError(asAdmin(async (a) => {
        await a("set local lock_timeout = '300ms'");
        await removeMembership(a, m.id);
      }));
      expect(err.code).toBe("55P03");
      return r;
    });
    expect(answer.status).toBe(201);
    const leadId = (answer.body.data as { id: string }).id;
    expect(await asAdmin(async (q) => (await q<{ source: string; api_key_id: string | null }>(
      "select source, api_key_id from app.webhook_events where organization_id = $1 and record_id = $2 and event_type = 'lead.created'", [org, leadId])).rows)).toEqual([{ source: "api", api_key_id: key }]);
    await handOver(leadId);
    await asAdmin((a) => removeMembership(a, m.id));
    expect(await asAdmin(async (q) => (await q<{ source: string; api_key_id: string | null }>(
      "select source, api_key_id from app.webhook_events where organization_id = $1 and record_id = $2", [org, leadId])).rows)).toEqual([{ source: "api", api_key_id: null }]);
    // the drain still sends it, with no key id
    await asAdmin((q) => q("select app.webhook_drain()"));
    expect(await asAdmin(async (q) => (await q<{ source: string; api_key_id: string | null }>(
      "select source, api_key_id from public.webhook_deliveries where organization_id = $1 and record_id = $2", [org, leadId])).rows)).toEqual([{ source: "api", api_key_id: null }]);
  });

  it("(a) the drain meeting a key removal under way is a lock conflict at once, never a foreign-key error or a deadlock", async () => {
    const { m, token, key } = await makeMember("race-a3");
    const r = await asService((q) => createLead(q, token, "ליד של הניקוז"));
    expect(r.status).toBe(201);
    const leadId = (r.body.data as { id: string }).id;
    await handOver(leadId);
    const pid = deferred<number>();
    const { started } = await asAdmin(async (d) => {
      // the drain's turn holds the event row (as app.webhook_drain does), then the removal starts and waits on it
      const ev = (await d<{ id: string }>("select id from app.webhook_events where organization_id = $1 and record_id = $2 for update", [org, leadId])).rows[0];
      expect(ev).toBeDefined();
      const started = asAdmin(async (a) => {
        pid.resolve((await a<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid);
        await removeMembership(a, m.id);
      });
      await waitsForLock(await pid.promise);
      const t0 = Date.now();
      const err = await pgError(d("select app.webhook_fanout_event($1, e, true) from app.webhook_events e where e.id = $2", [org, ev.id]));
      expect(err.code).toBe("55P03");
      expect(Date.now() - t0).toBeLessThan(1500);
      // the transaction is aborted by the error: its commit rolls back, and the removal goes on
      return { started };
    });
    const removal = started;
    await removal;
    expect(await asAdmin(async (q) => (await q("select 1 from public.api_keys where id = $1", [key])).rowCount)).toBe(0);
    // the next drain sends the event, with no key id
    await asAdmin((q) => q("select app.webhook_drain()"));
    expect(await asAdmin(async (q) => (await q<{ api_key_id: string | null }>(
      "select api_key_id from public.webhook_deliveries where organization_id = $1 and record_id = $2", [org, leadId])).rows)).toEqual([{ api_key_id: null }]);
  });

  it("(b) a person's removal of a destination under way makes the drain skip the business at once; the event waits for the next run", async () => {
    const lead = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, s.id, 'ליד ליעד', $2 from public.lead_statuses s where s.organization_id = $1 order by s.position limit 1 returning id",
      [org, owner.id])).rows[0].id);
    const second = randomUUID();
    await asUser(owner.id, (q) => q("select public.webhook_create($1, $2, 'יעד שני', 'https://hooks2.example.co.il/in', array['lead.created'], $3, 'whsec_abcd')", [org, second, ENVELOPE]));
    const lead2 = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, s.id, 'ליד ליעד 2', $2 from public.lead_statuses s where s.organization_id = $1 order by s.position limit 1 returning id",
      [org, owner.id])).rows[0].id);
    await asUser(owner.id, async (p) => {
      // the person's removal is open
      expect((await p("delete from public.webhooks where organization_id = $1 and id = $2 returning id", [org, second])).rowCount).toBe(1);
      const t0 = Date.now();
      await asAdmin((q) => q("select app.webhook_drain()"));
      expect(Date.now() - t0).toBeLessThan(1500);
      // nothing of the business was fanned out: its events wait
      expect(await asAdmin(async (q) => (await q("select 1 from app.webhook_events where organization_id = $1 and record_id = $2 and processed_at is null", [org, lead2])).rowCount)).toBe(1);
      throw new RollbackMarker();
    }).catch((e: unknown) => {
      if (!(e instanceof RollbackMarker)) throw e;
    });
    // the removal rolled back: the next run sends both events to both destinations
    await asAdmin((q) => q("select app.webhook_drain()"));
    const rows = await asAdmin(async (q) => (await q<{ webhook_id: string; record_id: string }>(
      "select webhook_id, record_id from public.webhook_deliveries where organization_id = $1 and record_id = any($2::uuid[]) order by webhook_id, record_id", [org, [lead, lead2]])).rows);
    expect(rows.filter((x) => x.record_id === lead2).map((x) => x.webhook_id).sort()).toEqual([hook, second].sort());
    expect(rows.some((x) => x.record_id === lead && x.webhook_id === hook)).toBe(true);
  });
});

class RollbackMarker extends Error {}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
