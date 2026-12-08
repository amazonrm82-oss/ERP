// API-04 (owner (636) א, 2 December 2026): outgoing webhooks. Owners and admins manage destinations of their own business
// (plan key api_access); a lead, contact or deal event queues one delivery line and one OPS-04 job (webhook.deliver,
// payload {delivery_id} only); the worker reaches the database only through two service_role functions on the job's live
// lease, pinned here by md5 (body, security definer, settings and arguments; a change needs a fresh independent review
// against answer (55)'s conditions, and only then is the md5 below updated with a line saying what was rechecked).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, defaultPipeline, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

const REVIEWED_MD5: Record<string, string> = {
  "public.webhook_delivery_claim": "e7dfb70154ad7e4953dd5cf8c46c9759",
  "public.webhook_delivery_record": "a41e315dc93e85130aca7a40f7cd727d",
};
const REVIEWED_HELPER_MD5: Record<string, string> = {
  "app.webhook_enqueue": "9fa41f96b8f49b71ad14770b4342aa52",
  "app.webhook_fanout": "b0d87bfd8d536338d6ed4f466fee943d",
  "app.webhook_job_end": "daf64197b3baf54ec04857f4e33c7483",
  "app.webhook_disabled_notice": "c0b0a4da53ee89ef18a4bf683252dd13",
  "app.webhook_retry_delay": "4390aabb15d361db3cf3493846b60344",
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

const deliveries = (org: string, hook: string) =>
  asAdmin(async (q) => (await q<{ id: string; event_type: string; record_id: string | null; status: string; attempts: number; last_error_code: string | null }>(
    "select id, event_type, record_id, status, attempts, last_error_code from public.webhook_deliveries where organization_id = $1 and webhook_id = $2 order by created_at, event_type", [org, hook])).rows);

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
    const rows = await asAdmin(async (q) => (await q<{ name: string; md5: string; config: string[] | null; anon: boolean; authenticated: boolean; service: boolean }>(pinQuery("app", ["webhook_enqueue", "webhook_fanout", "webhook_job_end", "webhook_disabled_notice", "webhook_retry_delay"]))).rows);
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_HELPER_MD5);
    for (const row of rows) expect(row, row.name).toMatchObject({ config: ['search_path=""'], anon: false, authenticated: false, service: false });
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
  });

  it("a delivery is claimed with what to send and recorded as delivered", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["contact.created"], url: "https://hooks.example.co.il/c?x=1" });
    const contact = await asUser(a.owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש קשר') returning id", [a.org])).id);
    const [line] = await deliveries(a.org, hook);
    const job = await claim((await jobOf(line.id)).id);
    expect(job.payload).toEqual({ delivery_id: line.id });
    const answer = await claimAnswer(job);
    expect(answer).toMatchObject({ status: "send", delivery_id: line.id, webhook_id: hook, organization_id: a.org, url: "https://hooks.example.co.il/c?x=1", secret: ENVELOPE, event_type: "contact.created", record_type: "contact", record_id: contact, attempt: 1 });
    expect(Object.keys(answer).sort()).toEqual(["attempt", "delivery_id", "event_type", "occurred_at", "organization_id", "record_id", "record_type", "secret", "status", "url", "webhook_id"]);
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
        expect(after.status).toBe("done");
      }
    }
    expect(waits).toEqual([5, 30, 120, 360, 900]);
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
    expect((await jobOf(line.id)).status).toBe("done");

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
  });

  it("an import's records are not sent", async () => {
    const hook = await create(a.owner.id, a.org, { events: ["lead.created"] });
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.created', 'lead', $2, '{\"origin\": \"import\"}')", [a.org, randomUUID()]));
    expect(await deliveries(a.org, hook)).toEqual([]);
    await asAdmin((q) => q("insert into public.outbox_events (organization_id, event_type, entity_type, entity_id, payload) values ($1, 'lead.created', 'lead', $2, '{\"origin\": \"automation\"}')", [a.org, randomUUID()]));
    expect((await deliveries(a.org, hook)).length).toBe(1);
  });
});
