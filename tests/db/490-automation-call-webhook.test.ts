// AUT-09 (owner's answer (779) א, 16 December 2026): an automation step that calls ONE of the business's existing outgoing
// webhook destinations (API-04): {type: 'call_webhook', webhook_id}. Saved only by owners and admins, with api_access,
// naming a live destination of the business; at run time one delivery (event automation.step, ids only) to that
// destination only, through API-04's own queue, so the signature, retries, switch-off and the log are API-04's.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };
type Step = { action: string; status: string; error?: string };

const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const setFeature = (org: string, key: string, on: boolean) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object($2::text, $3::boolean) where organization_id = $1", [org, key, on]),
  );

const createHook = (user: string, org: string, name = "יעד") =>
  asUser(user, async (q) => {
    const id = randomUUID();
    await q("select public.webhook_create($1, $2, $3, $4, $5, $6, $7)", [org, id, name, "https://hooks.example.co.il/in", ["lead.created"], ENVELOPE, "whsec_abcd"]);
    return id;
  });

const insertRule = (user: string, org: string, actions: unknown[], entity = "lead") =>
  asUser(user, async (q) =>
    (
      await one<{ id: string }>(
        q,
        `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
         values ($1, 'שליחה ל-webhook', $2, 'field_changed', '{"field": "status_id"}', '[]', $3, true) returning id`,
        [org, entity, JSON.stringify(actions)],
      )
    ).id,
  );

let n = 0;
const run = (rule: string, record: string) =>
  asAdmin(async (q) => {
    const key = `event:aut09-${++n}`;
    await q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [rule, record, key]);
    return one<{ id: string; status: string; steps: Step[]; next_retry_at: string | null }>(
      q,
      "select id, status, steps, next_retry_at from public.automation_runs where automation_id = $1 and run_key = $2",
      [rule, key],
    );
  });

const stepLines = (org: string) =>
  asAdmin(async (q) =>
    (
      await q<{ id: string; webhook_id: string; record_type: string; record_id: string; source: string; automation_id: string | null; run_id: string | null; status: string; job_id: string }>(
        "select id, webhook_id, record_type, record_id, source, automation_id, run_id, status, job_id from public.webhook_deliveries where organization_id = $1 and event_type = 'automation.step' order by created_at, id",
        [org],
      )
    ).rows,
  );

const claimJob = async (jobId: string): Promise<Job> => {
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
  const member = await addMember(org, owner.id, "member", `${label}-member`);
  await setFeature(org, "api_access", true);
  return { owner, admin, member, org };
}

describe("AUT-09: the call_webhook step", () => {
  let a: Awaited<ReturnType<typeof business>>;
  let b: Awaited<ReturnType<typeof business>>;
  let hook: string;
  let other: string;
  let hookB: string;

  beforeAll(async () => {
    a = await business("aut09a");
    b = await business("aut09b");
    hook = await createHook(a.owner.id, a.org, "יעד נבחר");
    other = await createHook(a.owner.id, a.org, "יעד אחר");
    hookB = await createHook(b.owner.id, b.org, "יעד של עסק אחר");
  });

  it("the shape is closed: one uuid webhook_id and nothing else (every writer)", async () => {
    const ok = (actions: unknown) => asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.automation_actions_ok($1::jsonb) as r", [JSON.stringify(actions)])).r);
    expect(await ok([{ type: "call_webhook", webhook_id: hook }])).toBe(true);
    expect(await ok([{ type: "call_webhook" }])).toBe(false);
    expect(await ok([{ type: "call_webhook", webhook_id: "not-a-uuid" }])).toBe(false);
    expect(await ok([{ type: "call_webhook", webhook_id: hook, url: "https://evil.example" }])).toBe(false);
    expect(await ok([{ type: "call_webhook", webhook_id: hook.toUpperCase() }])).toBe(false);
  });

  it("is saved only naming a live destination of the rule's own business (hint automation:webhook)", async () => {
    expect((await pgError(insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hookB }]))).hint).toBe("automation:webhook");
    expect((await pgError(insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: randomUUID() }]))).hint).toBe("automation:webhook");
    const off = await createHook(a.owner.id, a.org, "יעד כבוי");
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, off]));
    expect((await pgError(insertRule(a.admin.id, a.org, [{ type: "call_webhook", webhook_id: off }]))).hint).toBe("automation:webhook");
    expect(await insertRule(a.admin.id, a.org, [{ type: "call_webhook", webhook_id: hook }])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("only owners and admins add the step; a manage_automations grantee keeps a held step but never adds one", async () => {
    await setFeature(a.org, "granular_permissions", true);
    await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, ["manage_automations"]]));
    expect((await pgError(insertRule(a.member.id, a.org, [{ type: "call_webhook", webhook_id: hook }]))).hint).toBe("automation:webhook_admin");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }, { type: "notify", to: "owner", title: "נשלח" }]);
    // the held step stays: a grantee renames the rule
    await asUser(a.member.id, (q) => q("update public.automations set name = 'שם אחר', actions = actions where id = $1", [rule]));
    // pointing the step at another destination is a new step
    expect(
      (await pgError(asUser(a.member.id, (q) => q("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([{ type: "call_webhook", webhook_id: other }])])))).hint,
    ).toBe("automation:webhook_admin");
    // a plain member without the grant is left to RLS
    await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, []]));
    expect((await pgError(insertRule(a.member.id, a.org, [{ type: "call_webhook", webhook_id: hook }]))).code).toBe("42501");
  });

  it("needs api_access to add the step (hint feature:api_access) and to run it", async () => {
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד בלי חבילה" });
    await setFeature(a.org, "api_access", false);
    try {
      expect((await pgError(insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }]))).hint).toBe("feature:api_access");
      const ran = await run(rule, lead);
      expect(ran.steps).toEqual([{ action: "call_webhook", status: "error", error: "outgoing webhooks are not in the plan" }]);
      // AUT-06 tries the failed step again later
      expect(ran.status).toBe("failed");
      expect(ran.next_retry_at).not.toBeNull();
    } finally {
      await setFeature(a.org, "api_access", true);
    }
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toEqual([]);
  });

  it("a run queues ONE delivery to the chosen destination only, ids only, source automation", async () => {
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד לשליחה" });
    const ran = await run(rule, lead);
    expect(ran.steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    const lines = (await stepLines(a.org)).filter((l) => l.record_id === lead);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ webhook_id: hook, record_type: "lead", source: "automation", automation_id: rule, run_id: ran.id, status: "queued" });
    // the other destination of the business (subscribed to lead.created) got nothing from the step
    expect((await stepLines(a.org)).some((l) => l.webhook_id === other)).toBe(false);
    // no other business got anything
    expect(await stepLines(b.org)).toEqual([]);

    const job = await claimJob(lines[0].job_id);
    expect(job.payload).toEqual({ delivery_id: lines[0].id });
    const answer = await claimAnswer(job);
    expect(answer).toMatchObject({
      status: "send",
      delivery_id: lines[0].id,
      webhook_id: hook,
      organization_id: a.org,
      event_type: "automation.step",
      record_type: "lead",
      record_id: lead,
      source: "automation",
      api_key_id: null,
      automation_id: rule,
      run_id: ran.id,
    });
    // ids, codes, the https address and the secret's ciphertext only: no name, phone or email of the record
    expect(Object.keys(answer).sort()).toEqual(
      ["api_key_id", "attempt", "automation_id", "delivery_id", "event_type", "occurred_at", "organization_id", "record_id", "record_type", "run_id", "secret", "source", "status", "url", "webhook_id"].sort(),
    );
    expect(JSON.stringify(answer)).not.toContain("ליד לשליחה");

    // the retries come through API-04's own path: a 500 waits 5 minutes
    expect(await record(job, false, 500, "http_status")).toEqual({ status: "retry" });
    const after = await asAdmin((q) =>
      one<{ attempts: number; minutes: number; status: string }>(
        q,
        "select attempts, round(extract(epoch from next_attempt_at - now()) / 60)::int as minutes, status from public.webhook_deliveries where id = $1",
        [lines[0].id],
      ),
    );
    expect(after).toEqual({ attempts: 1, minutes: 5, status: "queued" });
  });

  it("a rule of another record type sends its own record type", async () => {
    const contact = await asUser(a.owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [a.org, a.owner.id])).id,
    );
    const rule = await asUser(a.owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
           values ($1, 'איש קשר ל-webhook', 'contact', 'manual', '{}', '[]', $2, true) returning id`,
          [a.org, JSON.stringify([{ type: "call_webhook", webhook_id: other }])],
        )
      ).id,
    );
    expect((await run(rule, contact)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === contact)).toMatchObject([{ webhook_id: other, record_type: "contact", automation_id: rule }]);
  });

  it("a switched-off destination does not deliver: the run fails the step, and a delivery queued before is cancelled", async () => {
    const hook2 = await createHook(a.owner.id, a.org, "יעד שייכבה");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook2 }]);
    const first = await insertLead(a.owner.id, a.org, { full_name: "ליד לפני כיבוי" });
    expect((await run(rule, first)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    const [queued] = (await stepLines(a.org)).filter((l) => l.record_id === first);
    await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, hook2]));
    // the rule stays saveable (the held step is not judged again)
    await asUser(a.owner.id, (q) => q("update public.automations set name = 'שם חדש', actions = actions where id = $1", [rule]));
    const second = await insertLead(a.owner.id, a.org, { full_name: "ליד אחרי כיבוי" });
    const ran = await run(rule, second);
    expect(ran.steps).toEqual([{ action: "call_webhook", status: "error", error: "the webhook destination is switched off" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === second)).toEqual([]);
    const job = await claimJob(queued.job_id);
    expect(await claimAnswer(job)).toEqual({ status: "cancelled" });
    expect(await asAdmin((q) => one<{ status: string; last_error_code: string }>(q, "select status, last_error_code from public.webhook_deliveries where id = $1", [queued.id]))).toEqual({
      status: "cancelled",
      last_error_code: "webhook_off",
    });
  });

  it("a deleted destination fails the step; a removed rule's waiting delivery is cancelled (automation_gone)", async () => {
    const hook3 = await createHook(a.owner.id, a.org, "יעד שיימחק");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook3 }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד לכלל שיימחק" });
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    const [queued] = (await stepLines(a.org)).filter((l) => l.record_id === lead);
    await asUser(a.owner.id, (q) => q("delete from public.automations where id = $1", [rule]));
    expect(await asAdmin((q) => one<{ automation_id: string | null; run_id: string | null }>(q, "select automation_id, run_id from public.webhook_deliveries where id = $1", [queued.id]))).toEqual({
      automation_id: null,
      run_id: null,
    });
    const job = await claimJob(queued.job_id);
    expect(await claimAnswer(job)).toEqual({ status: "cancelled" });
    expect(await asAdmin((q) => one<{ last_error_code: string }>(q, "select last_error_code from public.webhook_deliveries where id = $1", [queued.id]))).toEqual({ last_error_code: "automation_gone" });

    const rule2 = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook3 }]);
    await asUser(a.owner.id, (q) => q("delete from public.webhooks where id = $1", [hook3]));
    const lead2 = await insertLead(a.owner.id, a.org, { full_name: "ליד ליעד שנמחק" });
    expect((await run(rule2, lead2)).steps).toEqual([{ action: "call_webhook", status: "error", error: "the webhook destination was deleted" }]);
  });

  it("the step never runs outside an engine run, and its function is the engine's alone", async () => {
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד בלי ריצה" });
    expect(
      (await pgError(asAdmin((q) => q("select app.automation_call_webhook(a, 'lead', $2, $3) from public.automations a where a.id = $1", [rule, lead, hook])))).message,
    ).toContain("only inside an automation run");
    for (const role of ["anon", "authenticated", "service_role"]) {
      const ok = await asAdmin(async (q) =>
        (await one<{ ok: boolean }>(q, "select has_function_privilege($1, 'app.automation_call_webhook(public.automations, text, uuid, uuid)', 'execute') as ok", [role])).ok,
      );
      expect(ok).toBe(false);
    }
    // the column readers: owners and admins only (the log's policy)
    const seen = (user: string) => asUser(user, async (q) => (await q("select automation_id, run_id from public.webhook_deliveries where organization_id = $1", [a.org])).rows.length);
    expect(await seen(a.admin.id)).toBeGreaterThan(0);
    expect(await seen(a.member.id)).toBe(0);
    expect(await seen(b.owner.id)).toBe(0);
  });

  it("a step inserted by a server write naming another business's destination fails at run time", async () => {
    // a server write (no session) skips the save check; the run still finds destinations of the rule's own business only
    const rule = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
           values ($1, 'כלל שרת', 'lead', 'created', '{}', '[]', $2, true) returning id`,
          [a.org, JSON.stringify([{ type: "call_webhook", webhook_id: hookB }])],
        )
      ).id,
    );
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד לכלל שרת" });
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "error", error: "the webhook destination was deleted" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toEqual([]);
    expect(await stepLines(b.org)).toEqual([]);
  });

  it("an AUT-06 retry after api_access comes back queues the delivery once", async () => {
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד לניסיון חוזר" });
    await setFeature(a.org, "api_access", false);
    let ran: Awaited<ReturnType<typeof run>>;
    try {
      ran = await run(rule, lead);
      expect(ran.status).toBe("failed");
    } finally {
      await setFeature(a.org, "api_access", true);
    }
    await asAdmin((q) => q("update public.automation_runs set next_retry_at = now() - interval '1 second' where id = $1", [ran.id]));
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.retry_automation_run($1) as r", [ran.id])).r)).toBe("success");
    // a second retry (none is due, the run succeeded) adds nothing
    await asAdmin((q) => q("update public.automation_runs set next_retry_at = now() - interval '1 second' where id = $1", [ran.id]));
    await asAdmin((q) => q("select app.retry_automation_run($1)", [ran.id]));
    const lines = (await stepLines(a.org)).filter((l) => l.record_id === lead);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ webhook_id: hook, automation_id: rule, run_id: ran.id });
  });

  it("the loop guard: an untried call of the same rule, record and destination makes the step ok with a warning", async () => {
    const hook4 = await createHook(a.owner.id, a.org, "יעד לולאה");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook4 }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד לולאה" });
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok", warning: "a call to this destination is already waiting" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toHaveLength(1);
    // once it was tried, the next event calls again
    await asAdmin((q) => q("update public.webhook_deliveries set attempts = 1 where record_id = $1 and event_type = 'automation.step'", [lead]));
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toHaveLength(2);
    // a waiting call a worker already holds (its try in flight) does not count either: the guard is the fan-out's own
    // coalescing condition (no sending lease, the job queued or failed)
    const lead2 = await insertLead(a.owner.id, a.org, { full_name: "ליד לולאה בשליחה" });
    expect((await run(rule, lead2)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    const [held] = (await stepLines(a.org)).filter((l) => l.record_id === lead2);
    const job = await claimJob(held.job_id);
    expect(await claimAnswer(job)).toMatchObject({ status: "send", delivery_id: held.id });
    expect((await run(rule, lead2)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead2)).toHaveLength(2);
  });

  it("a busy lock of the rule and record fails the step (AUT-06 retries it), never waits", async () => {
    const hook7 = await createHook(a.owner.id, a.org, "יעד נעילה");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook7 }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד נעילה" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    const holder = asAdmin(async (q) => {
      await q("select pg_advisory_xact_lock(hashtextextended('aut09:' || $1 || ':' || $2, 0))", [rule, lead]);
      taken();
      await held;
    });
    await lockTaken;
    let ran: Awaited<ReturnType<typeof run>>;
    try {
      ran = await run(rule, lead);
    } finally {
      release();
      await holder;
    }
    expect(ran.steps).toEqual([{ action: "call_webhook", status: "error", error: "another call of this rule for this record is in progress" }]);
    expect(ran.next_retry_at).not.toBeNull();
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toEqual([]);
  });

  it("the cap: at most 10 calls an hour per rule and record, then the step fails", async () => {
    const hook5 = await createHook(a.owner.id, a.org, "יעד מכסה");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook5 }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד מכסה" });
    for (let i = 0; i < 10; i += 1) {
      expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
      await asAdmin((q) => q("update public.webhook_deliveries set status = 'delivered', finished_at = now() where record_id = $1 and event_type = 'automation.step'", [lead]));
    }
    const notices = () =>
      asAdmin(async (q) =>
        (
          await one<{ n: number }>(
            q,
            "select count(*)::int as n from public.notifications where organization_id = $1 and user_id = $2 and type = 'system' and entity_id = $3 and title = 'אוטומציה נעצרה זמנית: יותר מדי קריאות ל-webhook לאותה רשומה'",
            [a.org, a.owner.id, rule],
          )
        ).n,
      );
    // over the cap: nothing queued, the step ends ok with a warning (no failed run, no retry: the cap breaks the loop)
    const over = await run(rule, lead);
    expect(over.steps).toEqual([{ action: "call_webhook", status: "ok", warning: "too many calls for this record" }]);
    expect(over.status).toBe("success");
    expect(over.next_retry_at).toBeNull();
    expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toHaveLength(10);
    // the owners and admins hear once per rule and business day, the rule named in the body
    expect(await notices()).toBe(1);
    const body = await asAdmin(async (q) => (await one<{ body: string }>(q, "select body from public.notifications where entity_id = $1 and user_id = $2 and type = 'system' limit 1", [rule, a.owner.id])).body);
    expect(body).toContain("שליחה ל-webhook");
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok", warning: "too many calls for this record" }]);
    expect(await notices()).toBe(1);
    // another record of the same rule is not held back
    const other2 = await insertLead(a.owner.id, a.org, { full_name: "ליד מכסה אחר" });
    expect((await run(rule, other2)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
    // an hour later the record is called again
    await asAdmin((q) => q("update public.webhook_deliveries set created_at = created_at - interval '61 minutes' where record_id = $1 and event_type = 'automation.step'", [lead]));
    expect((await run(rule, lead)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
  });

  it("a manage_automations grantee neither copies a held step nor changes the trigger of a rule holding it", async () => {
    await setFeature(a.org, "granular_permissions", true);
    await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, ["manage_automations"]]));
    try {
      const step = { type: "call_webhook", webhook_id: hook };
      const rule = await insertRule(a.owner.id, a.org, [step]);
      const update = (sql: string, params: unknown[]) => asUser(a.member.id, (q) => q(sql, params));
      expect((await pgError(update("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([step, step])]))).hint).toBe("automation:webhook_admin");
      expect(
        (await pgError(update("update public.automations set trigger_config = '{\"field\": \"owner_id\"}' where id = $1", [rule]))).hint,
      ).toBe("automation:webhook_admin");
      expect((await pgError(update("update public.automations set trigger_type = 'created', trigger_config = '{}' where id = $1", [rule]))).hint).toBe(
        "automation:webhook_admin",
      );
      // the conditions, another step beside it, or switching it back on
      expect(
        (await pgError(update("update public.automations set conditions = '[{\"field\": \"email\", \"op\": \"not_empty\"}]' where id = $1", [rule]))).hint,
      ).toBe("automation:webhook_admin");
      expect(
        (await pgError(update("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([{ type: "notify", to: "owner", title: "קודם" }, step])]))).hint,
      ).toBe("automation:webhook_admin");
      await update("update public.automations set is_active = false where id = $1", [rule]);
      expect((await pgError(update("update public.automations set is_active = true where id = $1", [rule]))).hint).toBe("automation:webhook_admin");
      await asUser(a.owner.id, (q) => q("update public.automations set is_active = true where id = $1", [rule]));
      // a rename and keeping the held step stay open to the grantee
      await update("update public.automations set name = 'שם של מורשה' where id = $1", [rule]);
      // an owner may copy it
      await asUser(a.owner.id, (q) => q("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([step, step])]));
      // and the grantee may then remove a copy
      await update("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([step])]);
    } finally {
      await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, []]));
    }
  });

  it("a version restore holding the step is an owner's or an admin's, and only to a live destination", async () => {
    await setFeature(a.org, "granular_permissions", true);
    await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, ["manage_automations"]]));
    try {
      const hook6 = await createHook(a.owner.id, a.org, "יעד לשחזור");
      const step = { type: "call_webhook", webhook_id: hook6 };
      const note = { type: "notify", to: "owner", title: "בלי webhook" };
      const rule = await insertRule(a.owner.id, a.org, [step]);
      const restore = (user: string, version: number) =>
        asUser(user, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.automation_version_restore($1, $2, $3) as r", [a.org, rule, version])).r);
      const versionNo = () =>
        asAdmin(async (q) => (await one<{ v: number }>(q, "select max(version_no)::int as v from app.automation_versions where automation_id = $1", [rule])).v);
      const actionsNow = () => asAdmin(async (q) => (await one<{ actions: unknown }>(q, "select actions from public.automations where id = $1", [rule])).actions);
      const first = await versionNo();
      // the grantee takes the step out (allowed)
      await asUser(a.member.id, (q) => q("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify([note])]));
      const withoutStep = await versionNo();
      // restoring a version that holds the step: owners and admins only (it could bring back an older, wider trigger)
      expect((await pgError(restore(a.member.id, first))).hint).toBe("automation:webhook_admin");
      expect(await actionsNow()).toEqual([note]);
      expect(await restore(a.admin.id, first)).toMatchObject({ ok: true, unchanged: false });
      expect(await actionsNow()).toEqual([step]);
      // a version without the step: the grantee may restore it
      expect(await restore(a.member.id, withoutStep)).toMatchObject({ ok: true, unchanged: false });
      expect(await actionsNow()).toEqual([note]);
      // a forged restore setting only makes a grantee's write fail, whatever the steps (the version's own or others)
      const forged = (actions: unknown[]) =>
        asUser(a.member.id, async (q) => {
          await q("select set_config('app.automation_version_restored', $1, true)", [String(first)]);
          await q("update public.automations set actions = $2 where id = $1", [rule, JSON.stringify(actions)]);
        });
      expect((await pgError(forged([step]))).hint).toBe("automation:webhook_admin");
      expect((await pgError(forged([step, note]))).hint).toBe("automation:webhook_admin");
      expect(await actionsNow()).toEqual([note]);
      // a destination switched off since: an admin's restore is refused as a whole, with the restore's own hint
      await asUser(a.owner.id, (q) => q("select public.webhook_set_active($1, $2, false)", [a.org, hook6]));
      expect((await pgError(restore(a.owner.id, first))).hint).toBe("automation:webhook_restore");
      expect(await actionsNow()).toEqual([note]);
    } finally {
      await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, []]));
    }
  });

  it("a busy lock on a run AUT-06 never retries (a button press) says so without promising a retry", async () => {
    const hook9 = await createHook(a.owner.id, a.org, "יעד נעילה בכפתור");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook9 }]);
    const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד נעילה בכפתור" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    const holder = asAdmin(async (q) => {
      await q("select pg_advisory_xact_lock(hashtextextended('aut09:' || $1 || ':' || $2, 0))", [rule, lead]);
      taken();
      await held;
    });
    await lockTaken;
    const key = `button:${randomUUID()}`;
    let steps: Step[];
    try {
      steps = await asAdmin(async (q) => {
        await q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [rule, lead, key]);
        return (await one<{ steps: Step[] }>(q, "select steps from public.automation_runs where automation_id = $1 and run_key = $2", [rule, key])).steps;
      });
    } finally {
      release();
      await holder;
    }
    expect(steps).toEqual([{ action: "call_webhook", status: "error", error: "another call of this rule for this record is in progress, try again" }]);
  });

  it("the step probes its destination's cap on the first call in a transaction and trims when passed", async () => {
    const hook8 = await createHook(a.owner.id, a.org, "יעד מכסת המתנה");
    const rule = await insertRule(a.owner.id, a.org, [{ type: "call_webhook", webhook_id: hook8 }]);
    const leads: string[] = [];
    for (let i = 0; i < 4; i += 1) leads.push(await insertLead(a.owner.id, a.org, { full_name: `ליד המתנה ${i}` }));
    const runIn = (q: Query, lead: string) => q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [rule, lead, `event:aut09-probe-${++n}`]);
    const queued = () =>
      asAdmin(async (q) =>
        (await q<{ record_id: string; status: string; last_error_code: string | null }>(
          "select record_id, status, last_error_code from public.webhook_deliveries where webhook_id = $1 order by created_at, id",
          [hook8],
        )).rows,
      );
    // one transaction: three calls with the cap lowered to 2; only the first call probes (1 waiting, not past the cap), so
    // the transaction ends with 3 waiting and the count kept in one setting's JSON map
    const probe = await asAdmin(async (q) => {
      await q("select set_config('app.webhook_pending_max', '2', true)");
      for (const lead of leads.slice(0, 3)) await runIn(q, lead);
      return (await one<{ p: string }>(q, "select current_setting('app.webhook_step_probe', true) as p")).p;
    });
    expect(JSON.parse(probe)).toEqual({ [hook8]: 3 });
    expect((await queued()).filter((d) => d.status === "queued")).toHaveLength(3);
    // the next transaction's first call probes, finds the cap passed and runs the pass's own trim: the oldest are dropped
    await asAdmin(async (q) => {
      await q("select set_config('app.webhook_pending_max', '2', true)");
      await runIn(q, leads[3]);
    });
    const after = await queued();
    // the first three share one transaction's now(), so which two of them are the oldest is decided by id; the newest stays
    const waiting = after.filter((d) => d.status === "queued").map((d) => d.record_id);
    expect(waiting).toHaveLength(2);
    expect(waiting).toContain(leads[3]);
    const dropped = after.filter((d) => d.status === "cancelled");
    expect(dropped).toHaveLength(2);
    for (const d of dropped) {
      expect(d.last_error_code).toBe("dropped");
      expect(leads.slice(0, 3)).toContain(d.record_id);
    }
  });

  // RVW-213 (weekly review 2026-12-21): a grantee never fires the step by hand, nor through a rule that runs a rule holding it
  it("a manage_automations grantee neither runs the step by hand nor builds a rule that runs a rule holding it", async () => {
    await setFeature(a.org, "granular_permissions", true);
    await setFeature(a.org, "automation_flows", true);
    await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, ["manage_automations"]]));
    try {
      const step = { type: "call_webhook", webhook_id: hook };
      const target = await insertRule(a.owner.id, a.org, [step]);
      const lead = await insertLead(a.owner.id, a.org, { full_name: "ליד ידני" });
      const runNow = (user: string, rule: string) =>
        asUser(user, async (q) => (await one<{ r: { status: string } }>(q, "select public.run_automation_now($1, $2) as r", [rule, lead])).r);
      const lastRun = (rule: string) =>
        asAdmin((q) => one<{ steps: Step[] }>(q, "select steps from public.automation_runs where automation_id = $1 order by created_at desc limit 1", [rule]));

      // (a) a grantee's test run of the rule: the step fails, nothing queued
      await runNow(a.member.id, target);
      expect((await lastRun(target)).steps).toEqual([{ action: "call_webhook", status: "error", error: "only owners and admins run a webhook step by hand" }]);
      expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toEqual([]);
      // an owner's test run sends
      await runNow(a.owner.id, target);
      expect((await lastRun(target)).steps).toEqual([{ action: "call_webhook", status: "ok" }]);
      expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toHaveLength(1);

      // (b) a grantee's own rule with a run_automation step naming it (directly, or through another rule) is refused
      const runIt = { type: "run_automation", automation_id: target };
      expect((await pgError(insertRule(a.member.id, a.org, [runIt]))).hint).toBe("automation:webhook_chain_admin");
      const middle = await insertRule(a.owner.id, a.org, [runIt]);
      expect((await pgError(insertRule(a.member.id, a.org, [{ type: "run_automation", automation_id: middle }]))).hint).toBe("automation:webhook_chain_admin");
      const plain = await insertRule(a.member.id, a.org, [{ type: "notify", to: "owner", title: "רגיל" }]);
      expect(
        (await pgError(asUser(a.member.id, (q) => q("update public.automations set actions = $2 where id = $1", [plain, JSON.stringify([runIt])])))).hint,
      ).toBe("automation:webhook_chain_admin");
      // an admin's rule that runs it: the grantee neither re-times nor widens it, but renames it, switches it off or takes the step out
      expect(
        (await pgError(asUser(a.member.id, (q) => q("update public.automations set trigger_type = 'created', trigger_config = '{}' where id = $1", [middle])))).hint,
      ).toBe("automation:webhook_chain_admin");
      expect(
        (await pgError(asUser(a.member.id, (q) => q("update public.automations set conditions = '[{\"field\": \"email\", \"op\": \"not_empty\"}]' where id = $1", [middle])))).hint,
      ).toBe("automation:webhook_chain_admin");
      await asUser(a.member.id, (q) => q("update public.automations set name = 'שם אחר', is_active = false where id = $1", [middle]));
      expect((await pgError(asUser(a.member.id, (q) => q("update public.automations set is_active = true where id = $1", [middle])))).hint).toBe(
        "automation:webhook_chain_admin",
      );
      await asUser(a.owner.id, (q) => q("update public.automations set is_active = true where id = $1", [middle]));

      // a grantee's test run of the admin's rule: the chained run of the target fails its step
      const before = (await stepLines(a.org)).filter((l) => l.record_id === lead).length;
      await runNow(a.member.id, middle);
      expect((await lastRun(target)).steps).toEqual([{ action: "call_webhook", status: "error", error: "only owners and admins run a webhook step by hand" }]);
      expect((await stepLines(a.org)).filter((l) => l.record_id === lead)).toHaveLength(before);
      // the owner's test run of it reaches the target (the call the owner made above still waits, so nothing more is queued)
      await runNow(a.owner.id, middle);
      expect((await lastRun(target)).steps).toEqual([{ action: "call_webhook", status: "ok", warning: "a call to this destination is already waiting" }]);

      // replacing the step is a change; taking it out of a rule (other steps unchanged) is not
      expect(
        (await pgError(asUser(a.member.id, (q) => q("update public.automations set actions = $2 where id = $1", [middle, JSON.stringify([{ type: "notify", to: "owner", title: "בלי" }])])))).hint,
      ).toBe("automation:webhook_chain_admin");
      const two = await insertRule(a.owner.id, a.org, [runIt, { type: "notify", to: "owner", title: "אחרי" }]);
      await asUser(a.member.id, (q) => q("update public.automations set actions = $2 where id = $1", [two, JSON.stringify([{ type: "notify", to: "owner", title: "אחרי" }])]));
    } finally {
      await asUser(a.owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [a.org, a.member.id, []]));
    }
  });
});
