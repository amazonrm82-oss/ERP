// API-04 (owner (636) א, 2 December 2026): outgoing webhooks. Owners and admins manage destinations of their own business
// (plan key api_access); a lead, contact or deal event writes one compact row into app.webhook_events in the writer's
// transaction, and the per-minute pass (app.run_webhooks: the sweep, then app.webhook_drain) turns it into one delivery line
// and one OPS-04 job (webhook.deliver, payload {delivery_id} only) per subscribed live destination; the worker reaches the
// database only through two service_role functions on the job's live lease, pinned here by md5 (body, security definer,
// settings and arguments; a change needs a fresh independent review against answer (55)'s conditions, and only then is the
// md5 below updated with a line saying what was rechecked).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, defaultLeadStatus, defaultPipeline, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

// 8 December 2026, after the review of fbb6ea93: claim (job, destination, delivery lock order; busy and wait-for-retry
// hand-backs; attempts counted at record) and record (the same order; job ends done|dead|refused) rechecked.
// 8 December 2026, after the delta review of bdc34650: claim (at most app.webhook_in_flight_max() = 4 in flight, judged under
// the destination lock) and record (a 4xx other than 408/429 is final, no retry, the clock still moves) rechecked.
// 8 December 2026, after the second delta review of cad00b7f: record (401 and 403 are retryable too) rechecked.
// 8 December 2026, after the third delta review of 4814db30: webhook_drain (a rotating start in app.webhook_drain_turns,
// written at the end of a run; a failed turn's redo limited to 60 blocks a run with the turns, the rest waiting for the next
// run) rechecked; webhook_sweep (dead and refused jobs only, through jobs_webhook_unfinished_idx; its own cron job) and
// webhook_fanout_event (undo-import deletes skipped, `*.updated` coalesced into an untried line no worker holds) rechecked,
// their pins unchanged since 4814db30 (RVW-65).
// 9 December 2026, owner's answers (649) ג, (650) א, (654) ב (lane worker; reviewed by an independent
// review on 9 December 2026): claim (also answers the delivery's source and api_key_id), webhook_fanout
// (company and task events; the source judged in the writer's transaction from the outbox origin and the crm_api_key
// claim of a key of the business), webhook_fanout_event (coalescing only within one source and key), webhook_enqueue
// (source and key stored), webhook_undo_delete (company and task), webhook_drain (calls the new webhook_backlog_trim after
// a turn that queued deliveries), and the new webhook_backlog_trim / webhook_pending_max (the 10,000 cap) changed.
// 9 December 2026, second round (owner (656) ב, (657) ב, review findings 1 and 3; delta review 9 December 2026): webhook_delivery_record
// (401 and 403 final too; only 408 and 429 of the 4xx retry), webhook_fanout (source system when no person, run or key;
// automation only when app.automation_run_id names a run of the business), webhook_backlog_trim (jobs locked first,
// skip locked, then only those jobs' deliveries).
// 16 December 2026, AUT-09 (owner (779) א; reviewed 16 December 2026: an independent review and two delta reviews; md5 checked
// on the hosted project 17 December 2026): claim (also answers the delivery's
// automation_id and run_id, and cancels an automation.step delivery whose rule or run was removed, code automation_gone;
// every other line unchanged) changed; the 17 helpers unchanged (the step queues through webhook_enqueue as it is).
// 21 December 2026, RVW-189 / owner (816) ג (lane worker, independent review of the branch): run_webhooks changed: after the
// unchanged drain call it runs app.webhook_drop_notices(200) in its own block (a failure only warns) and still answers the
// drain's count; the drain, the fan-out and every other helper unchanged.
const REVIEWED_MD5: Record<string, string> = {
  "public.webhook_delivery_claim": "fe0ed7009e1b48611dfd6d2a079a4ae9",
  "public.webhook_delivery_record": "8e6a8d785cec96d3d442e81647ea4614",
};
const REVIEWED_HELPER_MD5: Record<string, string> = {
  "app.run_webhook_deliveries_purge": "8c98f0834a28d849b1a573140df266d3",
  "app.run_webhooks": "ce773bda044f3a7d80ff21f132d1905e",
  "app.run_webhook_sweep": "0a1cff1bf226ecfcb6ef854c00c6af76",
  "app.webhook_backlog_trim": "a6554b91ac989cc1d45ece88de6bb27f",
  "app.webhook_in_flight_max": "061beb113801ea245844209c6607c8d4",
  "app.webhook_disabled_notice": "c0b0a4da53ee89ef18a4bf683252dd13",
  "app.webhook_drain": "ce30d0a6a8c634689dff169e75fc3a37",
  "app.webhook_enqueue": "6673551b8da57a5be2d64083799040b1",
  // API-04 follow-up (20261006021964_api_key_race.sql, was 14e1064a…): 021456's body plus the event's key and each subscribing destination taken FOR KEY SHARE NOWAIT before a delivery names them, a key already gone sent as none (the coalescing compares that key); rechecked, no other line changed
  "app.webhook_fanout_event": "9341da2c3fce48d59c0eac8568b7c024",
  "app.webhook_failure_mark": "4d3bfa145bd3b9ddbc48b1a01a3625f5",
  // API-04 follow-up (20261006021964_api_key_race.sql, was 590bf377…): 021456's body plus the API key's row read FOR KEY SHARE, a key whose row is gone makes the event the member's ('user', no key id); rechecked, no other line changed
  "app.webhook_fanout": "4181d493c9d306a2761b71669b8363d5",
  "app.webhook_job_end": "ed53910334739400069c3c261576d249",
  "app.webhook_job_release": "c2cf96a3db5b3f14b06b36569a83e85e",
  "app.webhook_pending_max": "2ccd62b2114507daf3f8694b73374018",
  "app.webhook_retry_delay": "430d326681748f608c3a8fbd144dcb90",
  "app.webhook_sweep": "0ffb91356fdaa96ab4e3f694a80fdfc7",
  "app.webhook_undo_delete": "bad2ba4dcfa0c94fe771c5974e8d0dd4",
};

const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const HINT = "whsec_abcd";
const fixture = JSON.parse(readFileSync(path.resolve(__dirname, "../unit/fixtures/webhook-urls.json"), "utf8")) as { ok: string[]; bad: string[] };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const pinQuery = (schema: string, names: string[]) => `
  select n.nspname || '.' || p.proname as name,
         md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5,
         p.prosecdef as definer, p.proconfig as config,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
         has_function_privilege('service_role', p.oid, 'execute') as service
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = '${schema}' and p.proname = any(array[${names.map((x) => `'${x}'`).join(", ")}])
   order by 1`;

const setPlan = (org: string, on: boolean) =>
  asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('api_access', $2::boolean) where organization_id = $1", [org, on]));

const create = (user: string, org: string, over: Partial<{ id: string; name: string; url: string; events: string[]; secret: string; hint: string }> = {}) =>
  asUser(user, async (q) => {
    const id = over.id ?? randomUUID();
    await q("select public.webhook_create($1, $2, $3, $4, $5, $6, $7)", [
      org,
      id,
      over.name ?? "יעד",
      over.url ?? "https://hooks.example.co.il/in",
      over.events ?? ["lead.created"],
      over.secret ?? ENVELOPE,
      over.hint ?? HINT,
    ]);
    return id;
  });

// the per-minute pass's fan-out, run by hand: deliveries exist only after it
const drain = () => asAdmin((q) => q("select app.webhook_drain()"));
const deliveries = async (org: string, hook: string) => {
  await drain();
  return asAdmin(async (q) => (await q<{ id: string; event_type: string; record_id: string | null; status: string; attempts: number; last_error_code: string | null }>(
    "select id, event_type, record_id, status, attempts, last_error_code from public.webhook_deliveries where organization_id = $1 and webhook_id = $2 order by created_at, event_type, record_id", [org, hook])).rows);
};

const jobOf = (delivery: string) =>
  asAdmin(async (q) => one<{ id: string; status: string; payload: Answer; attempts: number; next_run_at: string }>(q,
    "select id, status, payload, attempts, next_run_at from app.jobs where kind = 'webhook.deliver' and payload ->> 'delivery_id' = $1", [delivery]));

const claim = async (jobId: string): Promise<Job> => {
  await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
  const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['webhook.deliver'], 100) as r")).r);
  for (const other of rows.filter((x) => x.id !== jobId)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
  const job = rows.find((x) => x.id === jobId);
  if (!job) throw new Error("not claimed");
  return job;
};
const claimAnswer = (job: Job) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.webhook_delivery_claim($1, $2) as r", [job.id, job.lease])).r);
const record = (job: Job, ok: boolean, http: number | null = null, code: string | null = null) =>
  asService(async (q) => (await one<{ r: Answer }>(q, "select public.webhook_delivery_record($1, $2, $3, $4, $5) as r", [job.id, job.lease, ok, http, code])).r);

async function business(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  const manager = await addMember(org, owner.id, "manager", `${label}-manager`);
  await setPlan(org, true);
  return { owner, admin, manager, org };
}

describe("API-04: the worker's functions are pinned (owner (636) א, answer (55)'s conditions)", () => {
  it("the two service_role functions are the reviewed ones, definer, search_path '' and service_role only", async () => {
    const rows = await asAdmin(async (q) => (await q<{ name: string; md5: string; definer: boolean; config: string[] | null; anon: boolean; authenticated: boolean; service: boolean }>(pinQuery("public", ["webhook_delivery_claim", "webhook_delivery_record"]))).rows);
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) expect(row, row.name).toMatchObject({ definer: true, config: ['search_path=""'], anon: false, authenticated: false, service: true });
  });
  it("their helpers are pinned and no API role may run them", async () => {
    const rows = await asAdmin(async (q) => (await q<{ name: string; md5: string; config: string[] | null; anon: boolean; authenticated: boolean; service: boolean }>(pinQuery("app", Object.keys(REVIEWED_HELPER_MD5).map((n) => n.slice(4))))).rows);
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_HELPER_MD5);
    // the fan-out waits at most 2 seconds for a lock (the business then sits out the run)
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ config: row.name === "app.webhook_drain" ? ['search_path=""', "lock_timeout=2s"] : ['search_path=""'], anon: false, authenticated: false, service: false });
    }
  });
  it("staff functions: authenticated only, never anon or the service role's sole use", async () => {
    const rows = await asAdmin(async (q) => (await q<{ name: string; definer: boolean; anon: boolean; authenticated: boolean }>(pinQuery("public", ["webhook_create", "webhook_update", "webhook_set_active", "webhook_secret_set", "webhook_test"]))).rows);
    expect(rows.map((r) => r.name)).toEqual(["public.webhook_create", "public.webhook_secret_set", "public.webhook_set_active", "public.webhook_test", "public.webhook_update"]);
    for (const row of rows) expect(row, row.name).toMatchObject({ definer: true, anon: false, authenticated: true });
  });
  it("the kind is registered with its payload rule: exactly {delivery_id}", async () => {
    const ok = (payload: Answer) => asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.job_payload_ok('webhook.deliver', $1) as v", [JSON.stringify(payload)])).v);
    expect(await ok({ delivery_id: randomUUID() })).toBe(true);
    expect(await ok({ delivery_id: "x" })).toBe(false);
    expect(await ok({ delivery_id: randomUUID(), url: "https://a.co" })).toBe(false);
    expect(await ok({})).toBe(false);
  });
  it("the address rule equals the app's (shared fixture)", async () => {
    const judge = (url: string) => asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.webhook_url_ok($1) as v", [url])).v);
    for (const url of fixture.ok) expect(await judge(url), url).toBe(true);
    for (const url of fixture.bad) expect(await judge(url), url).toBe(false);
  });
});

describe("API-04: who manages destinations", () => {
  let a: Awaited<ReturnType<typeof business>>;
  let b: Awaited<ReturnType<typeof business>>;
  beforeAll(async () => {
    a = await business("whk-a");
    b = await business("whk-b");
  });

  it("owners and admins make, change, switch and test; a manager, a member or another business cannot", async () => {
    const hook = await create(a.admin.id, a.org, { events: ["lead.updated", "lead.created", "lead.created"] });
    const row = await asUser(a.owner.id, async (q) => one<{ events: string[]; secret_hint: string; is_active: boolean; created_by: string }>(q, "select events, secret_hint, is_active, created_by from public.webhooks where id = $1", [hook]));
    expect(row).toEqual({ events: ["lead.created", "lead.updated"], secret_hint: HINT, is_active: true, created_by: a.admin.id });
    expect((await pgError(create(a.manager.id, a.org))).code).toBe("42501");
    expect((await pgError(create(b.owner.id, a.org))).code).toBe("42501");
    expect((await pgError(asUser(b.owner.id, (q) => q("select public.webhook_update($1, $2, 'x', 'https://hooks.example.co.il/x', array['lead.created'])", [b.org, hook])))).code).toBe("42501");
    expect((await pgError(asUser(b.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [b.org, hook])))).code).toBe("42501");
    expect((await pgError(asUser(b.owner.id, (q) => q("select public.webhook_test($1, $2)", [b.org, hook])))).code).toBe("42501");
    expect((await pgError(asUser(b.owner.id, (q) => q("select public.webhook_secret_set($1, $2, $3, $4)", [b.org, hook, ENVELOPE, HINT])))).code).toBe("42501");
    // reads: owners and admins of the business only
    const sees = (user: string) => asUser(user, async (q) => (await q("select id from public.webhooks where id = $1", [hook])).rowCount);
    expect(await sees(a.owner.id)).toBe(1);
    expect(await sees(a.manager.id)).toBe(0);
    expect(await sees(b.owner.id)).toBe(0);
    expect(await asAnon(async (q) => (await pgError(q("select id from public.webhooks"))).code)).toBe("42501");
    // no direct writes; the delete policy for admins only
    expect((await pgError(asUser(a.owner.id, (q) => q("update public.webhooks set url = 'https://evil.example.co.il' where id = $1", [hook])))).code).toBe("42501");
    expect((await pgError(asUser(a.owner.id, (q) => q("insert into public.webhooks (organization_id, name, url, events, secret_hint) values ($1, 'x', 'https://a.co.il', '{lead.created}', $2)", [a.org, HINT])))).code).toBe("42501");
    expect(await asUser(b.owner.id, async (q) => (await q("delete from public.webhooks where id = $1", [hook])).rowCount)).toBe(0);
    expect(await asUser(a.manager.id, async (q) => (await q("delete from public.webhooks where id = $1", [hook])).rowCount)).toBe(0);
    // the secret is never readable
    expect((await pgError(asUser(a.owner.id, (q) => q("select ciphertext from app.webhook_secrets")))).code).toBe("42501");
    expect(await asUser(a.owner.id, async (q) => (await q("delete from public.webhooks where id = $1", [hook])).rowCount)).toBe(1);
    expect(await asAdmin(async (q) => (await q("select 1 from app.webhook_secrets where webhook_id = $1", [hook])).rowCount)).toBe(0);
  });

  it("judges the values: name, address, events, secret, and the plan", async () => {
    const hint = async (over: Parameters<typeof create>[2]) => (await pgError(create(a.owner.id, a.org, over))).hint;
    expect(await hint({ name: "" })).toBe("webhook:name");
    expect(await hint({ name: "x".repeat(61) })).toBe("webhook:name");
    expect(await hint({ url: "http://hooks.example.co.il" })).toBe("webhook:url");
    expect(await hint({ url: "https://10.0.0.1/x" })).toBe("webhook:url");
    expect(await hint({ url: "https://nas.local/x" })).toBe("webhook:url");
    expect(await hint({ events: [] })).toBe("webhook:events");
    expect(await hint({ events: ["lead.purged"] })).toBe("webhook:events");
    expect(await hint({ secret: "plain-secret" })).toBe("webhook:secret");
    expect(await hint({ hint: "whsec_" })).toBe("webhook:secret");
    await setPlan(a.org, false);
    expect(await hint({})).toBe("feature:api_access");
    await setPlan(a.org, true);
  });

  it("at most 20 destinations a business", async () => {
    const org = (await business("whk-max")).org;
    const owner = await asAdmin(async (q) => (await one<{ u: string }>(q, "select user_id as u from public.memberships where organization_id = $1 and role = 'owner'", [org])).u);
    for (let i = 0; i < 20; i += 1) await create(owner, org, { name: `יעד ${i}` });
    expect((await pgError(create(owner, org))).hint).toBe("webhooks:max");
  });

  it("switching off is always allowed, switching on needs the plan; a test is 5 in 10 minutes", async () => {
    const hook = await create(a.owner.id, a.org);
    await setPlan(a.org, false);
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, hook]));
    expect((await pgError(asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, true)", [a.org, hook])))).hint).toBe("feature:api_access");
    await setPlan(a.org, true);
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, true)", [a.org, hook]));
    for (let i = 0; i < 5; i += 1) await asUser(a.owner.id, (q) => q("select public.webhook_test($1, $2)", [a.org, hook]));
    expect((await pgError(asUser(a.owner.id, (q) => q("select public.webhook_test($1, $2)", [a.org, hook])))).hint).toBe("webhook:test_rate");
    const lines = await deliveries(a.org, hook);
    expect(lines.map((d) => [d.event_type, d.record_id, d.status])).toEqual(Array(5).fill(["webhook.test", null, "queued"]));
    // only the delivery id in the queue
    const job = await jobOf(lines[0].id);
    expect(job.payload).toEqual({ delivery_id: lines[0].id });
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and organization_id = $1 and status = 'queued'", [a.org]));
  });
});

describe("API-04: events, deliveries and retries", () => {
  let a: Awaited<ReturnType<typeof business>>;
  let b: Awaited<ReturnType<typeof business>>;
  beforeAll(async () => {
    a = await business("whk-ev-a");
    b = await business("whk-ev-b");
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'webhook.deliver'"));
  });
  afterAll(async () => {
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running')"));
  });

  it("a record event queues one line per subscribed live destination of that business only", async () => {
    const hookA = await create(a.owner.id, a.org, { events: ["lead.created", "deal.won"] });
    const other = await create(a.owner.id, a.org, { events: ["contact.created"] });
    const hookB = await create(b.owner.id, b.org, { events: ["lead.created"] });
    const off = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, off]));
    const lead = await insertLead(a.manager.id, a.org);
    expect((await deliveries(a.org, hookA)).map((d) => [d.event_type, d.record_id, d.status, d.attempts])).toEqual([["lead.created", lead, "queued", 0]]);
    expect(await deliveries(a.org, other)).toEqual([]);
    expect(await deliveries(a.org, off)).toEqual([]);
    expect(await deliveries(b.org, hookB)).toEqual([]);
    // a member never reads the log; the other business never does
    const seen = (user: string) => asUser(user, async (q) => (await q("select id from public.webhook_deliveries where webhook_id = $1", [hookA])).rowCount);
    expect(await seen(a.admin.id)).toBe(1);
    expect(await seen(a.manager.id)).toBe(0);
    expect(await seen(b.owner.id)).toBe(0);
    // without the plan nothing is queued
    await setPlan(a.org, false);
    await insertLead(a.manager.id, a.org);
    expect((await deliveries(a.org, hookA)).length).toBe(1);
    await setPlan(a.org, true);
  });

  it("deal.won: a deal moved into a won stage", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["deal.won"] });
    const { pipelineId, stages } = await defaultPipeline(a.org);
    const open = stages.find((s) => s.kind === "open");
    const won = stages.find((s) => s.kind === "won");
    const deal = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [a.org, pipelineId, open?.id])).id);
    expect(await deliveries(a.org, hook)).toEqual([]);
    await asUser(a.owner.id, (q) => q("update public.deals set name = 'עסקה 2' where id = $1", [deal]));
    expect(await deliveries(a.org, hook)).toEqual([]);
    await asUser(a.owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, won?.id]));
    expect((await deliveries(a.org, hook)).map((d) => [d.event_type, d.record_id])).toEqual([["deal.won", deal]]);
    // a deal made directly in a won stage is won too
    const born = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה זכויה', $2, $3) returning id", [a.org, pipelineId, won?.id])).id);
    expect((await deliveries(a.org, hook)).map((d) => d.record_id)).toContain(born);
  });

  it("the trigger takes only <record type>.<verb> from the closed lists", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    const waiting = () => asAdmin((q) => count(q, "select 1 from app.webhook_events where organization_id = $1", [a.org]));
    const before = await waiting();
    for (const [event, entity] of [["lead.created", "contact"], ["lead.created.x", "lead"], ["deal.created", "lead"]]) {
      await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, $2, $3, $4, '{}')", [a.org, event, entity, randomUUID()]));
    }
    expect(await waiting()).toBe(before);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("a delivery is claimed with what to send and recorded as delivered", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["contact.created"], url: "https://hooks.example.co.il/c?x=1" });
    const contact = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש קשר') returning id", [a.org])).id);
    const [line] = await deliveries(a.org, hook);
    const job = await claim((await jobOf(line.id)).id);
    expect(job.payload).toEqual({ delivery_id: line.id });
    const answer = await claimAnswer(job);
    expect(answer).toMatchObject({ status: "send", delivery_id: line.id, webhook_id: hook, organization_id: a.org, url: "https://hooks.example.co.il/c?x=1", secret: ENVELOPE, event_type: "contact.created", record_type: "contact", record_id: contact, attempt: 1 });
    expect(Object.keys(answer).sort()).toEqual(["api_key_id", "attempt", "automation_id", "delivery_id", "event_type", "occurred_at", "organization_id", "record_id", "record_type", "run_id", "secret", "source", "status", "url", "webhook_id"]);
    // AUT-09: the rule and run ids are an automation step's only (test 490)
    expect(answer).toMatchObject({ source: "user", api_key_id: null, automation_id: null, run_id: null });
    // a wrong lease is stale
    expect(await asService(async (q) => (await one<{ r: Answer }>(q, "select public.webhook_delivery_claim($1, $2) as r", [job.id, randomUUID()])).r)).toEqual({ refused: "stale" });
    expect(await asService(async (q) => (await one<{ r: Answer }>(q, "select public.webhook_delivery_record($1, $2, true, 200, null) as r", [job.id, randomUUID()])).r)).toEqual({ refused: "stale" });
    expect(await record(job, true, 204)).toEqual({ status: "delivered" });
    expect((await deliveries(a.org, hook))[0]).toMatchObject({ status: "delivered", attempts: 1, last_error_code: null });
    expect((await jobOf(line.id)).status).toBe("done");
    expect(await asAdmin(async (q) => (await one<{ s: string | null }>(q, "select last_success_at::text as s from public.webhooks where id = $1", [hook])).s)).not.toBeNull();
  });

  it("a failure is tried again up to 5 times with growing waits, then ends failed", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await insertLead(a.owner.id, a.org);
    const [line] = (await deliveries(a.org, hook)).filter((d) => d.event_type === "lead.created");
    const waits: number[] = [];
    for (let i = 1; i <= 6; i += 1) {
      const job = await claim((await jobOf(line.id)).id);
      expect((await claimAnswer(job)).attempt).toBe(i);
      const answer = await record(job, false, 500, "http_status");
      expect(answer).toEqual({ status: i < 6 ? "retry" : "failed" });
      const after = await jobOf(line.id);
      if (i < 6) {
        expect(after.status).toBe("queued");
        expect(after.attempts).toBe(0);
        waits.push(await asAdmin(async (q) => (await one<{ m: number }>(q, "select round(extract(epoch from (next_run_at - now())) / 60)::int as m from app.jobs where id = $1", [after.id])).m));
      } else {
        expect(after.status).toBe("dead");
      }
    }
    expect(waits).toEqual([5, 30, 120, 360, 960]);
    expect((await deliveries(a.org, hook))[0]).toMatchObject({ status: "failed", attempts: 6, last_error_code: "http_status" });
    // the failing clock started; the destination is still on (less than 24 hours)
    expect(await asAdmin(async (q) => one<{ on: boolean; failing: boolean }>(q, "select is_active as on, failing_since is not null as failing from public.webhooks where id = $1", [hook]))).toEqual({ on: true, failing: true });
  });

  it("after 24 hours of failures the destination is switched off and owners and admins are told", async () => {
    const hook = await create(a.owner.id, a.org, { name: "יעד נופל", events: ["lead.created"] });
    await asAdmin((q) => q("update public.webhooks set failing_since = now() - interval '25 hours' where id = $1", [hook]));
    await insertLead(a.owner.id, a.org);
    const [line] = await deliveries(a.org, hook);
    // a test delivery never moves the clock or switches off
    const test = await asUser(a.owner.id, async (q) => (await one<{ r: { delivery_id: string } }>(q, "select public.webhook_test($1, $2) as r", [a.org, hook])).r.delivery_id);
    expect(await record(await claim((await jobOf(test)).id).then(async (j) => (await claimAnswer(j), j)), false, null, "timeout")).toEqual({ status: "failed" });
    expect(await asAdmin(async (q) => (await one<{ on: boolean }>(q, "select is_active as on from public.webhooks where id = $1", [hook])).on)).toBe(true);
    const job = await claim((await jobOf(line.id)).id);
    await claimAnswer(job);
    expect(await record(job, false, null, "Weird Code!")).toEqual({ status: "failed" });
    const state = await asAdmin(async (q) => one<{ on: boolean; reason: string }>(q, "select is_active as on, disabled_reason as reason from public.webhooks where id = $1", [hook]));
    expect(state).toEqual({ on: false, reason: "failing" });
    expect((await deliveries(a.org, hook)).find((d) => d.id === line.id)?.last_error_code).toBe("error");
    const told = await asAdmin(async (q) => (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and entity_type = 'webhook' and entity_id = $2 order by user_id", [a.org, hook])).rows.map((r) => r.user_id));
    expect(told.sort()).toEqual([a.owner.id, a.admin.id].sort());
    // switched back on: the clock starts afresh
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, true)", [a.org, hook]));
    expect(await asAdmin(async (q) => (await one<{ f: string | null }>(q, "select failing_since::text as f from public.webhooks where id = $1", [hook])).f)).toBeNull();
  });

  it("a delivery whose destination was switched off, lost the plan or was deleted is cancelled, not sent", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await insertLead(a.owner.id, a.org);
    const [line] = await deliveries(a.org, hook);
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, hook]));
    const job = await claim((await jobOf(line.id)).id);
    expect(await claimAnswer(job)).toEqual({ status: "cancelled" });
    expect((await deliveries(a.org, hook))[0]).toMatchObject({ status: "cancelled", last_error_code: "webhook_off", attempts: 0 });
    // a cancelled delivery's job is refused, never done
    expect((await jobOf(line.id)).status).toBe("refused");

    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, true)", [a.org, hook]));
    await insertLead(a.owner.id, a.org);
    const second = (await deliveries(a.org, hook)).find((d) => d.status === "queued");
    await setPlan(a.org, false);
    const job2 = await claim((await jobOf(second?.id ?? "")).id);
    expect(await claimAnswer(job2)).toEqual({ status: "cancelled" });
    await setPlan(a.org, true);
    expect((await deliveries(a.org, hook)).find((d) => d.id === second?.id)?.last_error_code).toBe("plan");

    await insertLead(a.owner.id, a.org);
    const third = (await deliveries(a.org, hook)).find((d) => d.status === "queued");
    const third_job = (await jobOf(third?.id ?? "")).id;
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
    const job3 = await claim(third_job);
    expect(await claimAnswer(job3)).toEqual({ status: "cancelled" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from app.jobs where id = $1", [third_job])).s)).toBe("refused");
  });

  it("an import's records are not sent", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.created', 'lead', $2, '{\"origin\": \"import\"}')", [a.org, randomUUID()]));
    expect(await deliveries(a.org, hook)).toEqual([]);
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.created', 'lead', $2, '{\"origin\": \"automation\"}')", [a.org, randomUUID()]));
    expect((await deliveries(a.org, hook)).length).toBe(1);
  });
});

describe("API-04: the queue table, coalescing, imports, the sweep and one try per destination (review of fbb6ea93)", () => {
  let a: Awaited<ReturnType<typeof business>>;
  beforeAll(async () => {
    a = await business("whk-rv");
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'webhook.deliver'"));
  });
  afterAll(async () => {
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running')"));
  });
  const leadName = (lead: string, name: string, claims: Record<string, unknown> = {}, header?: string) =>
    asUser(a.owner.id, async (q) => {
      if (header) await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-import": header })]);
      await q("update public.leads set full_name = $2 where id = $1", [lead, name]);
    }, claims);

  it("app.webhook_events: RLS on and no API role reads or writes it; a business without a live destination writes nothing", async () => {
    const grants = await asAdmin(async (q) => one<{ rls: boolean; anon: boolean; auth: boolean; service: boolean }>(q, `
      select c.relrowsecurity as rls,
             has_table_privilege('anon', c.oid, 'select,insert,update,delete') as anon,
             has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') as auth,
             has_table_privilege('service_role', c.oid, 'select,insert,update,delete') as service
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relname = 'webhook_events'`));
    expect(grants).toEqual({ rls: true, anon: false, auth: false, service: false });
    const waiting = () => asAdmin((q) => count(q, "select 1 from app.webhook_events where organization_id = $1", [a.org]));
    const before = await waiting();
    await insertLead(a.owner.id, a.org);
    expect(await waiting()).toBe(before);
  });

  it("repeated updates of one record are coalesced while their delivery is untried; one in flight gets a new line", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.updated"] });
    const lead = await insertLead(a.owner.id, a.org);
    await leadName(lead, "שם 1");
    await leadName(lead, "שם 2");
    await leadName(lead, "שם 3");
    const lines = await deliveries(a.org, hook);
    expect(lines.map((d) => [d.event_type, d.record_id])).toEqual([["lead.updated", lead]]);
    // claimed (sending): the next change is a new delivery
    const job = await claim((await jobOf(lines[0].id)).id);
    expect((await claimAnswer(job)).status).toBe("send");
    await leadName(lead, "שם 4");
    expect((await deliveries(a.org, hook)).length).toBe(2);
    expect(await record(job, true, 200)).toEqual({ status: "delivered" });
    // processed queue rows are marked, not left waiting
    expect(await asAdmin((q) => count(q, "select 1 from app.webhook_events where organization_id = $1 and processed_at is null", [a.org]))).toBe(0);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("the caller's running update-mode import and a background import write no events", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.updated"] });
    const lead = await insertLead(a.owner.id, a.org);
    const job = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'l.csv', 'update') returning id", [a.org])).id);
    await leadName(lead, "בייבוא", {}, job);
    expect(await deliveries(a.org, hook)).toEqual([]);
    // a made-up job id is an ordinary change
    await leadName(lead, "לא בייבוא", {}, randomUUID());
    expect((await deliveries(a.org, hook)).length).toBe(1);
    await asAdmin((q) => q("update public.webhook_deliveries set status = 'cancelled' where webhook_id = $1", [hook]));
    // IMP-04: the worker's token names a running background import of this business
    const request = await asAdmin(async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: a.owner.id, role: "authenticated" })]);
      const id = (await one<{ id: string }>(q, "insert into public.background_requests (organization_id, kind, entity_type, duplicate_mode, file_name, total_rows) values ($1, 'import', 'lead', 'update', 'l.csv', 1) returning id", [a.org])).id;
      await q("select set_config('request.jwt.claims', '', true)");
      await q("update public.background_requests set status = 'running' where id = $1", [id]);
      return id;
    });
    await leadName(lead, "ברקע", { crm_background: request });
    expect((await deliveries(a.org, hook)).filter((d) => d.status === "queued")).toEqual([]);
    await asAdmin((q) => q("update public.background_requests set status = 'done' where id = $1", [request]));
    await leadName(lead, "אחרי", { crm_background: request });
    expect((await deliveries(a.org, hook)).filter((d) => d.status === "queued").length).toBe(1);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("undoing an import sends no deletes; a person's delete is sent", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.deleted"] });
    const status = await defaultLeadStatus(a.org);
    const imported = await asUser(a.owner.id, async (q) => {
      const job = (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'l.csv', 'skip') returning id", [a.org])).id;
      for (let i = 0; i < 2; i += 1) await q("insert into public.leads (organization_id, full_name, status_id, import_job_id) values ($1, $2, $3, $4)", [a.org, `מיובא ${i}`, status, job]);
      await q("update public.import_jobs set status = 'done' where id = $1", [job]);
      return job;
    });
    await asUser(a.owner.id, (q) => q("select public.undo_import($1, $2)", [a.org, imported]));
    expect(await deliveries(a.org, hook)).toEqual([]);
    const lead = await insertLead(a.owner.id, a.org);
    await asUser(a.owner.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    expect((await deliveries(a.org, hook)).map((d) => [d.event_type, d.record_id])).toEqual([["lead.deleted", lead]]);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("the sweep ends a delivery whose job ended outside the record call, counts the try and starts the failing clock", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await insertLead(a.owner.id, a.org);
    const [line] = await deliveries(a.org, hook);
    const job = await jobOf(line.id);
    await asAdmin((q) => q("update app.jobs set status = 'dead', finished_at = now() where id = $1", [job.id]));
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.webhook_sweep() as n")).n)).toBeGreaterThanOrEqual(1);
    expect((await deliveries(a.org, hook))[0]).toMatchObject({ status: "failed", attempts: 1, last_error_code: "job_ended" });
    expect(await asAdmin(async (q) => (await one<{ f: boolean }>(q, "select failing_since is not null as f from public.webhooks where id = $1", [hook])).f)).toBe(true);
    // the per-minute pass runs the sweep and the fan-out
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_webhooks() as n")).n)).toBeGreaterThanOrEqual(0);
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_webhook_sweep() as n")).n)).toBeGreaterThanOrEqual(0);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("at most 4 tries in flight per destination; a retryable failure holds the rest back until its retry", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    for (let i = 0; i < 5; i += 1) await insertLead(a.owner.id, a.org);
    const lines = await deliveries(a.org, hook);
    expect(lines.length).toBe(5);
    const jobs: Job[] = [];
    for (const line of lines.slice(0, 4)) {
      const job = await claim((await jobOf(line.id)).id);
      expect((await claimAnswer(job)).status).toBe("send");
      jobs.push(job);
    }
    const fifth = await jobOf(lines[4].id);
    expect(await claimAnswer(await claim(fifth.id))).toEqual({ status: "busy" });
    expect(await jobOf(lines[4].id)).toMatchObject({ status: "queued", attempts: 0 });
    for (const job of jobs.slice(1)) expect(await record(job, true, 200)).toEqual({ status: "delivered" });
    // the first fails with a 503 (retryable): it waits 5 minutes, and the fifth waits for it
    expect(await record(jobs[0], false, 503, "http_status")).toEqual({ status: "retry" });
    expect(await claimAnswer(await claim(fifth.id))).toEqual({ status: "busy" });
    const gap = await asAdmin(async (q) => (await one<{ s: number }>(q, `
      select abs(extract(epoch from (j.next_run_at - d.next_attempt_at)))::int as s
        from app.jobs j, public.webhook_deliveries d where j.id = $1 and d.id = $2`, [fifth.id, lines[0].id])).s);
    expect(gap).toBeLessThanOrEqual(1);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("a 4xx other than 408 and 429 is final at once (401 and 403 too, owner (656) ב): no retry, holds nothing back, still moves the failing clock", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await insertLead(a.owner.id, a.org);
    await insertLead(a.owner.id, a.org);
    const [first, second] = await deliveries(a.org, hook);
    const job1 = await claim((await jobOf(first.id)).id);
    await claimAnswer(job1);
    expect(await record(job1, false, 404, "http_status")).toEqual({ status: "failed" });
    expect((await deliveries(a.org, hook)).find((d) => d.id === first.id)).toMatchObject({ status: "failed", attempts: 1, last_error_code: "http_status" });
    expect((await jobOf(first.id)).status).toBe("dead");
    expect(await asAdmin(async (q) => (await one<{ f: boolean }>(q, "select failing_since is not null as f from public.webhooks where id = $1", [hook])).f)).toBe(true);
    // the next delivery is not held back, and a success clears the clock
    const job2 = await claim((await jobOf(second.id)).id);
    expect((await claimAnswer(job2)).status).toBe("send");
    expect(await record(job2, true, 200)).toEqual({ status: "delivered" });
    expect(await asAdmin(async (q) => (await one<{ f: boolean }>(q, "select failing_since is null as f from public.webhooks where id = $1", [hook])).f)).toBe(true);
    // owner (656) ב: only 408 and 429 are retried; 401 and 403 are final like any other 4xx; a 5xx is retried
    for (const [http, outcome] of [[401, "failed"], [403, "failed"], [408, "retry"], [429, "retry"], [503, "retry"]] as const) {
      await insertLead(a.owner.id, a.org);
      const line = (await deliveries(a.org, hook)).find((d) => d.status === "queued" && d.attempts === 0);
      const job = await claim((await jobOf(line?.id ?? "")).id);
      await claimAnswer(job);
      expect(await record(job, false, http, "http_status"), String(http)).toEqual({ status: outcome });
      expect((await jobOf(line?.id ?? "")).status, String(http)).toBe(outcome === "failed" ? "dead" : "queued");
      await asAdmin((q) => q("update public.webhook_deliveries set status = 'cancelled', next_attempt_at = null where id = $1 and status = 'queued'", [line?.id]));
    }
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("the fan-out handles each event on its own: one that fails is marked with its SQL state, the others go on", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.updated"] });
    const bad = randomUUID();
    const good = randomUUID();
    const rollback = new Error("rollback");
    const seen = await asAdmin(async (q) => {
      await q(`create function pg_temp.webhook_boom() returns trigger language plpgsql as $f$
               begin if new.record_id = '${bad}'::uuid then raise exception 'boom' using errcode = '22012'; end if; return new; end $f$`);
      await q("create trigger zz_webhook_boom before insert on public.webhook_deliveries for each row execute function pg_temp.webhook_boom()");
      await q("update app.webhook_events set processed_at = now() where processed_at is null");
      for (const id of [bad, good]) {
        await q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.updated', 'lead', $2, '{}')", [a.org, id]);
      }
      await q("select app.webhook_drain()");
      const events = (await q<{ record_id: string; processed: boolean; failed_code: string | null }>(
        "select record_id, processed_at is not null as processed, failed_code from app.webhook_events where record_id = any($1::uuid[]) order by record_id", [[bad, good]])).rows;
      const made = await count(q, "select 1 from public.webhook_deliveries where webhook_id = $1 and record_id = $2", [hook, good]);
      throw Object.assign(rollback, { result: { events, made } });
    }).catch((err: { result?: unknown }) => err.result);
    expect(seen).toEqual({
      events: [
        { record_id: bad, processed: true, failed_code: "22012" },
        { record_id: good, processed: true, failed_code: null },
      ].sort((x, y) => (x.record_id < y.record_id ? -1 : 1)),
      made: 1,
    });
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("a failed turn is redone up to the run's block limit; the rest wait for the next run, which goes on (third delta review)", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.updated"] });
    const ids = Array.from({ length: 70 }, () => randomUUID());
    const bad = ids[0];
    const rollback = new Error("rollback");
    const seen = await asAdmin(async (q) => {
      await q(`create function pg_temp.webhook_boom() returns trigger language plpgsql as $f$
               begin if new.record_id = '${bad}'::uuid then raise exception 'boom' using errcode = '22012'; end if; return new; end $f$`);
      await q("create trigger zz_webhook_boom before insert on public.webhook_deliveries for each row execute function pg_temp.webhook_boom()");
      await q("update app.webhook_events set processed_at = now() where processed_at is null");
      // the bad record's event comes first (lowest id), so the turn fails and is redone one by one
      for (const id of ids) {
        await q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.updated', 'lead', $2, '{}')", [a.org, id]);
      }
      const state = async () => one<{ done: number; failed: number; waiting: number; made: number }>(q, `
        select count(*) filter (where e.processed_at is not null)::int as done,
               count(*) filter (where e.failed_code is not null)::int as failed,
               count(*) filter (where e.processed_at is null)::int as waiting,
               (select count(*)::int from public.webhook_deliveries d where d.webhook_id = $2) as made
          from app.webhook_events e where e.organization_id = $1 and e.record_id = any($3::uuid[])`, [a.org, hook, ids]);
      await q("select app.webhook_drain()");
      const first = await state();
      await q("select app.webhook_drain()");
      const second = await state();
      throw Object.assign(rollback, { result: { first, second } });
    }).catch((err: { result?: unknown }) => err.result);
    // one turn block and one open block, then 58 events (60 blocks a run); the other 12 wait unmarked
    expect(seen).toEqual({
      first: { done: 58, failed: 1, waiting: 12, made: 57 },
      second: { done: 70, failed: 1, waiting: 0, made: 69 },
    });
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("the turns go on from where the last run stopped: 60 businesses, the high ids are served next (third delta review)", async () => {
    const orgs: { org: string; owner: string }[] = [];
    for (let i = 0; i < 60; i++) {
      const owner = await createUser(`whk-turn-${i}`);
      const org = await createOrg(owner.id, `עסק תור ${i}`);
      await setPlan(org, true);
      await create(owner.id, org, { events: ["lead.updated"] });
      orgs.push({ org, owner: owner.id });
    }
    orgs.sort((x, y) => (x.org < y.org ? -1 : 1));
    const all = orgs.map((x) => x.org);
    const event = (list: string[]) =>
      asAdmin(async (q) => {
        for (const org of list) {
          await q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.updated', 'lead', $2, '{}')", [org, randomUUID()]);
        }
      });
    const waitingOrgs = () => asAdmin(async (q) => (await q<{ organization_id: string }>(
      "select distinct organization_id from app.webhook_events where processed_at is null and organization_id = any($1::uuid[]) order by 1", [all])).rows.map((r) => r.organization_id));
    await asAdmin(async (q) => {
      await q("update app.webhook_events set processed_at = now() where processed_at is null");
      // start this run from the first business by id (the place earlier runs left is not this test's)
      await q(`insert into app.webhook_drain_turns (id, last_business) values (true, '00000000-0000-0000-0000-000000000000')
               on conflict (id) do update set last_business = excluded.last_business`);
    });
    await event(all);
    await drain();
    // the cap: 50 turns, by id
    expect(await waitingOrgs()).toEqual(all.slice(50));
    // the 50 served businesses get new events; the next run still starts with the 10 that waited
    await event(all.slice(0, 50));
    await drain();
    expect(await waitingOrgs()).toEqual(all.slice(40, 50));
    await drain();
    expect(await waitingOrgs()).toEqual([]);
    const turns = await asAdmin(async (q) => one<{ rls: boolean; anon: boolean; auth: boolean; service: boolean }>(q, `
      select c.relrowsecurity as rls,
             has_table_privilege('anon', c.oid, 'select,insert,update,delete') as anon,
             has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') as auth,
             has_table_privilege('service_role', c.oid, 'select,insert,update,delete') as service
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relname = 'webhook_drain_turns'`));
    expect(turns).toEqual({ rls: true, anon: false, auth: false, service: false });
    // the 60 businesses' deliveries are not this file's other tests' to claim
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running') and organization_id = any($1::uuid[])", [all]));
  }, 120_000);

  it("a person reads the delivery log but never the worker's columns", async () => {
    const hook = await create(a.owner.id, a.org);
    await asUser(a.owner.id, (q) => q("select public.webhook_test($1, $2)", [a.org, hook]));
    expect((await pgError(asUser(a.owner.id, (q) => q("select sending_lease from public.webhook_deliveries")))).code).toBe("42501");
    expect((await pgError(asUser(a.owner.id, (q) => q("select job_id from public.webhook_deliveries")))).code).toBe("42501");
    expect(await asUser(a.owner.id, async (q) => (await q("select id, status, attempts from public.webhook_deliveries where organization_id = $1", [a.org])).rowCount)).toBeGreaterThan(0);
  });

  it("a single event that keeps failing switches its destination off on its last try (5m, 30m, 2h, 6h, 16h)", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await insertLead(a.owner.id, a.org);
    const [line] = await deliveries(a.org, hook);
    const waits = [5, 30, 120, 360, 960];
    for (let i = 1; i <= 6; i += 1) {
      const job = await claim((await jobOf(line.id)).id);
      await claimAnswer(job);
      expect(await record(job, false, 503, "http_status")).toEqual({ status: i < 6 ? "retry" : "failed" });
      // the clock moves as if the wait had passed
      if (i < 6) await asAdmin((q) => q("update public.webhooks set failing_since = failing_since - make_interval(mins => $2) where id = $1", [hook, waits[i - 1]]));
      const on = await asAdmin(async (q) => (await one<{ on: boolean }>(q, "select is_active as on from public.webhooks where id = $1", [hook])).on);
      expect(on, `after try ${i}`).toBe(i < 6);
    }
    expect((await jobOf(line.id)).status).toBe("dead");
  });

  it("at most 20 tests a business in 10 minutes, beside 5 a destination", async () => {
    const c = await business("whk-tests");
    const hooks: string[] = [];
    for (let i = 0; i < 5; i += 1) hooks.push(await create(c.owner.id, c.org, { name: `יעד ${i}` }));
    for (const hook of hooks.slice(0, 4)) for (let i = 0; i < 5; i += 1) await asUser(c.owner.id, (q) => q("select public.webhook_test($1, $2)", [c.org, hook]));
    expect((await pgError(asUser(c.owner.id, (q) => q("select public.webhook_test($1, $2)", [c.org, hooks[4]])))).hint).toBe("webhooks:test_rate");
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and organization_id = $1 and status = 'queued'", [c.org]));
  });
});

describe("API-04 owner's answers of 9 December 2026: companies and tasks (649 ג), the source (650 א), the cap (654 ב), ports (655 ב)", () => {
  let a: Awaited<ReturnType<typeof business>>;
  let b: Awaited<ReturnType<typeof business>>;
  beforeAll(async () => {
    a = await business("whk-ans-a");
    b = await business("whk-ans-b");
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'webhook.deliver'"));
  });
  afterAll(async () => {
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running') and organization_id = any($1::uuid[])", [[a.org, b.org]]));
  });
  // by the time of the change (one fan-out makes many lines at the same moment), or as the cap orders them (line, then id)
  const lines = (hook: string, order: "event" | "line" = "event") =>
    deliveries(a.org, hook).then(async () =>
      asAdmin(async (q) => (await q<{ id: string; event_type: string; record_type: string; record_id: string; status: string; source: string | null; api_key_id: string | null; last_error_code: string | null }>(
        `select id, event_type, record_type, record_id, status, source, api_key_id, last_error_code from public.webhook_deliveries
          where webhook_id = $1 order by ${order === "event" ? "occurred_at, " : ""}created_at, id`, [hook])).rows),
    );
  const apiKey = (org: string, user: string) =>
    asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects) values ($1, $2, 'מפתח', 'mxz_live_abcd', false, '{lead,contact,company,deal,task}') returning id", [org, user])).id);

  it("company and task events: made, changed and moved to the bin; a subscription takes them", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["company.created", "company.updated", "company.deleted", "task.created", "task.updated", "task.deleted"] });
    const company = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה') returning id", [a.org])).id);
    await asUser(a.owner.id, (q) => q("update public.companies set name = 'חברה 2' where id = $1", [company]));
    await asUser(a.owner.id, (q) => q("update public.companies set deleted_at = now() where id = $1", [company]));
    const task = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title) values ($1, 'משימה') returning id", [a.org])).id);
    await asUser(a.owner.id, (q) => q("update public.tasks set title = 'משימה 2' where id = $1", [task]));
    await asUser(a.owner.id, (q) => q("update public.tasks set deleted_at = now() where id = $1", [task]));
    expect((await lines(hook)).map((d) => [d.event_type, d.record_type, d.record_id, d.source])).toEqual([
      ["company.created", "company", company, "user"],
      ["company.updated", "company", company, "user"],
      ["company.deleted", "company", company, "user"],
      ["task.created", "task", task, "user"],
      ["task.updated", "task", task, "user"],
      ["task.deleted", "task", task, "user"],
    ]);
    // a destination of leads only gets none of them
    const leadsOnly = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await asUser(a.owner.id, (q) => q("insert into public.tasks (organization_id, title) values ($1, 'עוד משימה')", [a.org]));
    expect(await lines(leadsOnly)).toEqual([]);
    for (const id of [hook, leadsOnly]) await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [id]));
  });

  it("an import's companies and tasks are not sent, nor the deletes of undoing it", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["company.created", "company.deleted", "task.created", "task.deleted"] });
    for (const [entity, table, column] of [["company", "companies", "name"], ["task", "tasks", "title"]] as const) {
      const job = await asUser(a.owner.id, async (q) => {
        const id = (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, $2, 'x.csv', 'skip') returning id", [a.org, entity])).id;
        await q(`insert into public.${table} (organization_id, ${column}, import_job_id) values ($1, 'מיובא', $2)`, [a.org, id]);
        await q("update public.import_jobs set status = 'done' where id = $1", [id]);
        return id;
      });
      await asUser(a.owner.id, (q) => q("select public.undo_import($1, $2)", [a.org, job]));
    }
    expect(await lines(hook)).toEqual([]);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("data.source: user, api with the key's id, or system; never a key of another business", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created", "lead.updated"] });
    const key = await apiKey(a.org, a.owner.id);
    const foreign = await apiKey(b.org, b.owner.id);
    const byUser = await insertLead(a.owner.id, a.org);
    const byApi = await asUser(a.owner.id, async (q) => {
      const status = await defaultLeadStatus(a.org);
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, status_id) values ($1, 'דרך API', $2) returning id", [a.org, status])).id;
    }, { crm_api_key: key });
    const byForeignClaim = await asUser(a.owner.id, async (q) => {
      const status = await defaultLeadStatus(a.org);
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, status_id) values ($1, 'מפתח זר', $2) returning id", [a.org, status])).id;
    }, { crm_api_key: foreign });
    // owner (657) ב: no session, no API claim, no automation run (a public form, a server job): system; an outbox event
    // marked 'automation' by a server path that is not a run of the engine is system too
    const bySystem = await asAdmin(async (q) => {
      const status = await defaultLeadStatus(a.org);
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, status_id) values ($1, 'טופס', $2) returning id", [a.org, status])).id;
    });
    const notARun = randomUUID();
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.created', 'lead', $2, '{\"origin\": \"automation\"}')", [a.org, notARun]));
    const seen = Object.fromEntries((await lines(hook)).map((d) => [d.record_id, [d.source, d.api_key_id]]));
    expect(seen[byUser]).toEqual(["user", null]);
    expect(seen[byApi]).toEqual(["api", key]);
    expect(seen[byForeignClaim]).toEqual(["user", null]);
    expect(seen[bySystem]).toEqual(["system", null]);
    expect(seen[notARun]).toEqual(["system", null]);
    // the worker is handed the source and the key with what to send
    const line = (await lines(hook)).find((d) => d.record_id === byApi);
    const job = await claim((await jobOf(line?.id ?? "")).id);
    expect(await claimAnswer(job)).toMatchObject({ status: "send", source: "api", api_key_id: key, record_id: byApi });
    expect(await record(job, true, 200)).toEqual({ status: "delivered" });
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("coalescing never merges changes of different sources or keys", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.updated"] });
    const key = await apiKey(a.org, a.owner.id);
    const other = await apiKey(a.org, a.admin.id);
    const lead = await insertLead(a.owner.id, a.org);
    const rename = (name: string, claims: Record<string, unknown> = {}) =>
      asUser(a.owner.id, (q) => q("update public.leads set full_name = $2 where id = $1", [lead, name]), claims);
    await rename("1");
    await rename("2");
    await rename("3", { crm_api_key: key });
    await rename("4", { crm_api_key: key });
    await rename("5", { crm_api_key: other });
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.updated', 'lead', $2, '{\"changed\": [\"full_name\"]}')", [a.org, lead]));
    expect((await lines(hook)).map((d) => [d.source, d.api_key_id])).toEqual([
      ["user", null],
      ["api", key],
      ["api", other],
      ["system", null],
    ]);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("at most the cap of waiting deliveries a destination: the oldest not held are dropped, one notice a business day", async () => {
    const hook = await create(a.owner.id, a.org, { name: "יעד עמוס", events: ["lead.created"] });
    for (let i = 0; i < 5; i += 1) await insertLead(a.owner.id, a.org);
    const first = await lines(hook, "line");
    expect(first.length).toBe(5);
    // the oldest is held by a worker (a try in flight)
    const held = await claim((await jobOf(first[0].id)).id);
    expect((await claimAnswer(held)).status).toBe("send");
    const capped = (cap: number) =>
      asAdmin(async (q) => {
        await q("select set_config('app.webhook_pending_max', $1, true)", [String(cap)]);
        expect(await one<{ v: number }>(q, "select app.webhook_pending_max() as v")).toEqual({ v: cap });
        await q("select app.webhook_drain()");
      });
    const told = () => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and entity_type = 'webhook' and entity_id = $2 and title = 'משלוחי webhook ישנים בוטלו'", [a.org, hook]));
    await insertLead(a.owner.id, a.org);
    await capped(3);
    let now = await lines(hook, "line");
    // 6 waiting, cap 3: the 3 oldest are past it, the held one stays
    expect(now.map((d) => [d.status, d.last_error_code])).toEqual([
      ["queued", null],
      ["cancelled", "dropped"],
      ["cancelled", "dropped"],
      ["queued", null],
      ["queued", null],
      ["queued", null],
    ]);
    for (const d of now.filter((x) => x.status === "cancelled")) expect((await jobOf(d.id)).status).toBe("refused");
    expect((await jobOf(now[0].id)).status).toBe("running");
    // the active owners and admins are told, once
    expect(await told()).toBe(2);
    await insertLead(a.owner.id, a.org);
    await capped(3);
    now = await lines(hook, "line");
    // 5 waiting (the held one and the 4 newest), cap 3: the two oldest are past it; the held one stays, the next is dropped
    expect(now.filter((d) => d.status === "queued").map((d) => d.id)).toEqual([now[0].id, now[4].id, now[5].id, now[6].id]);
    expect(now[3]).toMatchObject({ status: "cancelled", last_error_code: "dropped" });
    expect(await told()).toBe(2);
    // the next business day tells again
    await asAdmin((q) => q("update app.webhook_backlog_notices set noticed_on = noticed_on - 1 where webhook_id = $1", [hook]));
    await insertLead(a.owner.id, a.org);
    await capped(3);
    expect(await told()).toBe(4);
    // the held delivery still records its outcome
    expect(await record(held, true, 200)).toEqual({ status: "delivered" });
    // without the setting the cap is 10,000, and a transaction may only lower it
    expect(await asAdmin(async (q) => (await one<{ v: number }>(q, "select app.webhook_pending_max() as v")).v)).toBe(10000);
    expect(await asAdmin(async (q) => {
      await q("select set_config('app.webhook_pending_max', '50000', true)");
      return (await one<{ v: number }>(q, "select app.webhook_pending_max() as v")).v;
    })).toBe(10000);
    const notices = await asAdmin(async (q) => one<{ rls: boolean; auth: boolean; service: boolean }>(q, `
      select c.relrowsecurity as rls,
             has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') as auth,
             has_table_privilege('service_role', c.oid, 'select,insert,update,delete') as service
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relname = 'webhook_backlog_notices'`));
    expect(notices).toEqual({ rls: true, auth: false, service: false });
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("automation means a run of the engine; a person's handover (transfer_records) is the person's (review finding 3)", async () => {
    const c = await business("whk-ans-auto");
    const hook = await create(c.owner.id, c.org, { events: ["lead.updated"] });
    await asAdmin((q) => q(`insert into public.automations (organization_id, name, entity_type, trigger_type, actions, is_active)
                            values ($1, 'ערוץ', 'lead', 'created', '[{"type": "set_field", "field": "preferred_channel", "value": "sms"}]', true)`, [c.org]));
    const lead = await insertLead(c.owner.id, c.org, { owner_id: c.owner.id });
    await asAdmin((q) => q("select app.process_outbox()"));
    expect(await asAdmin(async (q) => (await one<{ p: string | null }>(q, "select preferred_channel as p from public.leads where id = $1", [lead])).p)).toBe("sms");
    // the handover sets app.automation_running too, but it is the person's change
    await asUser(c.owner.id, (q) => q("select public.transfer_records($1, $2, $3)", [c.org, c.owner.id, c.admin.id]));
    await deliveries(c.org, hook);
    const sources = await asAdmin(async (q) => (await q<{ source: string }>(
      "select source from public.webhook_deliveries where webhook_id = $1 and record_id = $2 order by occurred_at, id", [hook, lead])).rows.map((d) => d.source));
    expect(sources).toEqual(["automation", "user"]);
    await asAdmin((q) => q("update public.automations set is_active = false where organization_id = $1", [c.org]));
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and status in ('queued', 'running') and organization_id = $1", [c.org]));
  });

  it("a removed API key clears its id on events and deliveries (composite foreign key, set null)", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    const key = await apiKey(a.org, a.admin.id);
    const lead = await asUser(a.admin.id, async (q) => {
      const status = await defaultLeadStatus(a.org);
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, status_id) values ($1, 'מפתח שיוסר', $2) returning id", [a.org, status])).id;
    }, { crm_api_key: key });
    expect((await lines(hook)).find((d) => d.record_id === lead)).toMatchObject({ source: "api", api_key_id: key });
    await asAdmin((q) => q("delete from public.api_keys where id = $1", [key]));
    const after = await asAdmin(async (q) => ({
      delivery: await one<{ source: string; k: string | null }>(q, "select source, api_key_id as k from public.webhook_deliveries where webhook_id = $1 and record_id = $2", [hook, lead]),
      event: await one<{ source: string; k: string | null }>(q, "select source, api_key_id as k from app.webhook_events where record_id = $1", [lead]),
    }));
    expect(after).toEqual({ delivery: { source: "api", k: null }, event: { source: "api", k: null } });
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("the cap never locks or drops a delivery whose job another transaction holds (the worker's lock order, review finding 1)", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    for (let i = 0; i < 3; i += 1) await insertLead(a.owner.id, a.org);
    const before = await lines(hook, "line");
    expect(before.length).toBe(3);
    await insertLead(a.owner.id, a.org);
    const oldestJob = (await jobOf(before[0].id)).id;
    const seen = await asAdmin(async (q1) => {
      // a worker claiming the oldest delivery's job right now
      await q1("select 1 from app.jobs where id = $1 for update", [oldestJob]);
      return asAdmin(async (q2) => {
        await q2("select set_config('app.webhook_pending_max', '2', true)");
        await q2("select app.webhook_drain()");
        const states = (await q2<{ id: string; status: string; code: string | null }>(
          "select id, status, last_error_code as code from public.webhook_deliveries where webhook_id = $1 order by created_at, id", [hook])).rows;
        // the held job's delivery is not locked by the drain: the "worker" takes it at once
        const free = await q1("select id from public.webhook_deliveries where id = $1 for update nowait", [before[0].id]).then(() => true, () => false);
        return { states, free };
      });
    });
    expect(seen.free).toBe(true);
    // 4 waiting, cap 2: the two oldest are past it; the one whose job was held stays, the other is dropped
    expect(seen.states.find((d) => d.id === before[0].id)).toMatchObject({ status: "queued", code: null });
    expect(seen.states.find((d) => d.id === before[1].id)).toMatchObject({ status: "cancelled", code: "dropped" });
    expect(seen.states.filter((d) => d.status === "queued").length).toBe(3);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });

  it("only ports 443 and 8443", async () => {
    const hint = async (url: string) => (await pgError(create(a.owner.id, a.org, { url }))).hint;
    expect(await hint("https://hooks.example.co.il:8080/in")).toBe("webhook:url");
    expect(await hint("https://hooks.example.co.il:80/in")).toBe("webhook:url");
    for (const url of ["https://hooks.example.co.il:8443/in", "https://hooks.example.co.il:443/in"]) {
      const hook = await create(a.owner.id, a.org, { url });
      await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
    }
    // the table's own check refuses a stored address on another port too
    const hook = await create(a.owner.id, a.org);
    expect((await pgError(asAdmin((q) => q("update public.webhooks set url = 'https://hooks.example.co.il:9443/x' where id = $1", [hook])))).code).toBe("23514");
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook]));
  });
});

describe("API-04: a live destination barely slows a writer", () => {
  it("the same 3,000-row update with a live destination stays within 1.5x of the run without one", async () => {
    const c = await business("whk-perf");
    const status = await defaultLeadStatus(c.org);
    await asAdmin((q) => q("insert into public.leads (organization_id, full_name, status_id, owner_id) select $1, 'ליד ' || g, $2, $3 from generate_series(1, 3000) g", [c.org, status, c.owner.id]));
    let round = 0;
    const timed = async () => {
      round += 1;
      return asUser(c.owner.id, async (q) => {
        const started = process.hrtime.bigint();
        const n = (await q("update public.leads set full_name = 'ליד ' || $2 || ' ' || id where organization_id = $1", [c.org, round])).rowCount;
        expect(n).toBe(3000);
        return Number(process.hrtime.bigint() - started) / 1e6;
      });
    };
    const best = async () => Math.min(await timed(), await timed(), await timed());
    await timed();
    const without = await best();
    await create(c.owner.id, c.org, { events: ["lead.updated"] });
    const withHook = await best();
    expect(withHook / without, `${withHook.toFixed(0)} ms against ${without.toFixed(0)} ms`).toBeLessThanOrEqual(1.5);
    // the events wait in the queue table, one row each, and the fan-out makes one delivery a record
    expect(await asAdmin((q) => count(q, "select 1 from app.webhook_events where organization_id = $1 and processed_at is null", [c.org]))).toBe(9000);
  }, 180_000);
});
