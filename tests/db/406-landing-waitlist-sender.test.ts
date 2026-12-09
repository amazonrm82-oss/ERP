import { createHash, randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

// LND-13's sender (owner (491) א; migrations _landing_waitlist_sender.sql and _landing_waitlist_remove_done.sql): when a plan
// is available, each address left for it on the landing page gets ONE email with an unsubscribe link, and its row is removed
// after it. The queue holds the row's id only; the job names no business (the only kind that does not), claim_jobs never
// takes it; the worker's functions are service_role only and work on the job's live lease.

const VERSION = "waitlist-draft-1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const ipHash = () => (randomUUID() + randomUUID()).replaceAll("-", "").slice(0, 64);

class Rollback extends Error {
  constructor(readonly value: unknown) {
    super("rollback");
  }
}

/** Runs inside one superuser transaction and rolls everything back (plans' availability is shared with other tests). */
async function rolledBack<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  try {
    await asAdmin(async (q) => {
      throw new Rollback(await fn(q));
    });
  } catch (error) {
    if (error instanceof Rollback) return error.value as T;
    throw error;
  }
  throw new Error("unreachable");
}

/** One call as the service role inside the open transaction, then back to the superuser. */
async function svc<R>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
  await q("set local role service_role");
  try {
    return (await q<{ r: R }>(sql, params)).rows[0].r;
  } finally {
    await q("reset role");
  }
}

type Claimed = { id: string; lease: string; kind: string; payload: Record<string, unknown>; attempt: number };
const claim = (q: Query, limit = 10) => svc<Claimed[]>(q, "select public.waitlist_claim_jobs($1) as r", [limit]);
const compose = (q: Query, job: string, lease: string) => svc<Record<string, unknown>>(q, "select public.waitlist_job_compose($1, $2) as r", [job, lease]);
const sent = (q: Query, job: string, lease: string, ok = true, code: string | null = null) =>
  svc<string>(q, "select public.waitlist_job_sent($1, $2, $3, $4) as r", [job, lease, ok, code]);
const finish = (q: Query, job: string, lease: string, ok: boolean, final = false) =>
  svc<string>(q, "select public.finish_job($1, $2, $3, null, $4) as r", [job, lease, ok, final]);
const queue = (q: Query) => q<{ n: number }>("select app.queue_landing_waitlist_emails() as n").then((r) => r.rows[0].n);
const stop = (q: Query, token: string, hash: string | null, doStop: boolean) =>
  svc<Record<string, unknown>>(q, "select public.landing_waitlist_stop($1, $2, $3) as r", [token, hash, doStop]);

async function arrange(q: Query, opts: { available?: boolean; asked?: boolean } = {}) {
  await q("update public.plans set availability = $1 where key = 'business'", [opts.available === false ? "coming_soon" : "available"]);
  // a worker asked for the kind (claim stamps it); or never did
  await q("update app.job_kind_seen set last_claimed_at = $1 where kind = 'waitlist.send'", [opts.asked === false ? null : new Date().toISOString()]);
}

async function addRow(q: Query, email: string, plan = "business", version = VERSION): Promise<string> {
  return (
    await q<{ id: string }>(
      "insert into app.landing_waitlist (email, plan_key, consent, consent_wording_version) values ($1, $2, true, $3) returning id",
      [email, plan, version],
    )
  ).rows[0].id;
}

const row = (q: Query, id: string) => q("select * from app.landing_waitlist where id = $1", [id]).then((r) => r.rows[0] as Record<string, unknown> | undefined);
const jobsOf = (q: Query) => q<{ id: string; organization_id: string | null; payload: Record<string, unknown>; status: string }>(
  "select id, organization_id, payload, status from app.jobs where kind = 'waitlist.send' order by created_at, id",
).then((r) => r.rows);

describe("the landing waitlist's one email (LND-13 sender, owner (491) א)", () => {
  it("only the service role may call the worker's and the link's functions; the app ones have no API grant", async () => {
    const user = await createUser("waitlist-sender");
    const id = randomUUID();
    const calls = [
      "select public.waitlist_claim_jobs()",
      `select public.waitlist_job_compose('${id}', '${id}')`,
      `select public.waitlist_job_sent('${id}', '${id}')`,
      "select public.landing_waitlist_stop('x')",
    ];
    for (const sql of calls) {
      expect((await pgError(asAnon((q) => q(sql)))).code).toBe("42501");
      expect((await pgError(asUser(user.id, (q) => q(sql)))).code).toBe("42501");
    }
    for (const sql of ["select app.queue_landing_waitlist_emails()", "select app.run_landing_waitlist_cleanup()", "select app.landing_waitlist_remove_done()", "select * from app.landing_waitlist_send_limits()"]) {
      expect((await pgError(asService((q) => q(sql)))).code).toBe("42501");
    }
    expect((await pgError(asService((q) => q("select * from app.landing_waitlist_stop_counts")))).code).toBe("42501");
    const acl = await asAdmin(async (q) =>
      (
        await q<{ fn: string; grantee: string }>(`
          select p.proname as fn, coalesce(nullif(a.grantee::regrole::text, '-'), 'PUBLIC') as grantee
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(p.proacl) a
           where n.nspname = 'public' and p.proname in ('waitlist_claim_jobs', 'waitlist_job_compose', 'waitlist_job_sent', 'landing_waitlist_stop')
             and a.privilege_type = 'EXECUTE' and a.grantee::regrole::text <> 'postgres'
           order by 1, 2`)
      ).rows,
    );
    expect(acl).toEqual([
      { fn: "landing_waitlist_stop", grantee: "service_role" },
      { fn: "waitlist_claim_jobs", grantee: "service_role" },
      { fn: "waitlist_job_compose", grantee: "service_role" },
      { fn: "waitlist_job_sent", grantee: "service_role" },
    ]);
  });

  it("a job names no business only for waitlist.send; claim_jobs never takes one; enqueue_job refuses a null business", async () => {
    const owner = await createUser("waitlist-sender-org");
    const org = await createOrg(owner.id);
    const result = await rolledBack(async (q) => {
      const tryInsert = async (kind: string, orgId: string | null, payload: unknown) => {
        await q("savepoint s");
        try {
          await q("insert into app.jobs (organization_id, kind, payload) values ($1, $2, $3)", [orgId, kind, JSON.stringify(payload)]);
          await q("release savepoint s");
          return "ok";
        } catch (error) {
          await q("rollback to savepoint s");
          return (error as { code?: string }).code;
        }
      };
      const nullForOther = await tryInsert("message.send", null, { channel: "email", lead_id: randomUUID(), message_type: "meeting_reminder" });
      const orgForWaitlist = await tryInsert("waitlist.send", org, { waitlist_id: randomUUID() });
      const badPayload = await tryInsert("waitlist.send", null, { waitlist_id: randomUUID(), email: "a@b.co" });
      await q("savepoint e");
      let enqueue: string | undefined;
      try {
        await q("select app.enqueue_job(null, 'waitlist.send', $1)", [JSON.stringify({ waitlist_id: randomUUID() })]);
      } catch (error) {
        enqueue = (error as { code?: string }).code;
      }
      await q("rollback to savepoint e");
      await arrange(q);
      const id = await addRow(q, "claim@example.co");
      await queue(q);
      const byClaimJobs = await svc<unknown[]>(q, "select public.claim_jobs(array['waitlist.send']) as r");
      // a waitlist lease that ran out on the last try is not claim_jobs' to kill either
      await q("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() - interval '1 minute', attempts = 5 where kind = 'waitlist.send'");
      await svc<unknown[]>(q, "select public.claim_jobs(array['waitlist.send']) as r");
      const afterClaimJobs = (await jobsOf(q))[0].status;
      const own = await claim(q);
      const afterOwn = (await jobsOf(q))[0].status;
      return { nullForOther, orgForWaitlist, badPayload, enqueue, byClaimJobs, afterClaimJobs, own, afterOwn, id };
    });
    expect(result.nullForOther).toBe("23514");
    expect(result.orgForWaitlist).toBe("23514");
    expect(result.badPayload).toBe("23514");
    expect(result.enqueue).toBe("22023");
    expect(result.byClaimJobs).toEqual([]);
    expect(result.afterClaimJobs).toBe("running");
    expect(result.own).toEqual([]);
    expect(result.afterOwn).toBe("dead");
  });

  it("queues nothing while no worker asked, nothing before the plan is available, then one job per address with its id only", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q, { available: false, asked: false });
      const a = await addRow(q, "a@example.co");
      const b = await addRow(q, "b@example.co");
      const oldWording = await addRow(q, "c@example.co", "business", "other-1");
      const notAsked = await queue(q);
      await arrange(q, { available: false });
      const comingSoon = await queue(q);
      await arrange(q, { available: true });
      const first = await queue(q);
      const again = await queue(q);
      const jobs = await jobsOf(q);
      const rows = [await row(q, a), await row(q, b), await row(q, oldWording)];
      return { notAsked, comingSoon, first, again, jobs, rows, a, b };
    });
    expect(result.notAsked).toBe(0);
    expect(result.comingSoon).toBe(0);
    expect(result.first).toBe(2);
    expect(result.again).toBe(0);
    expect(result.jobs).toHaveLength(2);
    for (const job of result.jobs) {
      expect(job.organization_id).toBeNull();
      expect(Object.keys(job.payload)).toEqual(["waitlist_id"]);
      expect([result.a, result.b]).toContain(job.payload.waitlist_id);
    }
    expect(result.rows[0]?.queued_at).not.toBeNull();
    expect(result.rows[0]?.job_id).toBe(result.jobs.find((j) => j.payload.waitlist_id === result.a)?.id);
    expect(result.rows[2]?.queued_at).toBeNull();
  });

  it("the caps: a transaction may only lower them", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      for (let i = 0; i < 5; i++) await addRow(q, `cap${i}@example.co`);
      const raised = (await q<{ per_hour: number; per_run: number }>(
        "select set_config('app.landing_waitlist_send_per_run', '100000', true), * from app.landing_waitlist_send_limits()",
      )).rows[0];
      await q("select set_config('app.landing_waitlist_send_per_run', '2', true)");
      const run1 = await queue(q);
      await q("select set_config('app.landing_waitlist_send_per_run', '', true)");
      await q("select set_config('app.landing_waitlist_send_per_hour', '3', true)");
      const run2 = await queue(q);
      const run3 = await queue(q);
      return { raised, run1, run2, run3 };
    });
    expect(result.raised.per_run).toBe(200);
    expect(result.raised.per_hour).toBe(500);
    expect(result.run1).toBe(2);
    expect(result.run2).toBe(1);
    expect(result.run3).toBe(0);
  });

  it("one email per address: compose on the live lease, the same stop link on a retry, sent only after the provider answered", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      const id = await addRow(q, "dana@example.co");
      await queue(q);
      const [job] = await claim(q);
      const stale = await compose(q, job.id, randomUUID());
      const answer = await compose(q, job.id, job.lease);
      const stored = await row(q, id);
      // a failed try (not sent): the next try sends the same link
      expect(await finish(q, job.id, job.lease, false)).toBe("failed");
      await q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [job.id]);
      const [retry] = await claim(q);
      const again = await compose(q, retry.id, retry.lease);
      const staleSent = await sent(q, retry.id, job.lease);
      const marked = await sent(q, retry.id, retry.lease);
      const done = await finish(q, retry.id, retry.lease, true);
      const after = await row(q, id);
      const requeued = await queue(q);
      // expired lease: refused
      await q("update app.jobs set status = 'running', lease_id = $2, locked_until = now() - interval '1 second' where id = $1", [retry.id, retry.lease]);
      const expired = await compose(q, retry.id, retry.lease);
      return { job, stale, answer, stored, again, staleSent, marked, done, after, requeued, expired };
    });
    expect(result.job.kind).toBe("waitlist.send");
    expect(Object.keys(result.job).sort()).toEqual(["attempt", "id", "kind", "lease", "payload"]);
    expect(result.stale).toEqual({ refused: "stale" });
    expect(Object.keys(result.answer).sort()).toEqual(["plan_key", "plan_name", "to", "unsubscribe_token"]);
    expect(result.answer.to).toBe("dana@example.co");
    expect(result.answer.plan_key).toBe("business");
    expect(typeof result.answer.plan_name).toBe("string");
    const token = result.answer.unsubscribe_token as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(result.stored?.stop_token_hash).toBe(sha(token));
    expect(result.again.unsubscribe_token).toBe(token);
    expect(result.staleSent).toBe("stale");
    expect(result.marked).toBe("sent");
    expect(result.done).toBe("done");
    expect(result.after?.sent_at).not.toBeNull();
    expect(result.after?.stop_token_plain).toBeNull();
    expect(result.after?.stop_token_hash).toBe(sha(token));
    expect(result.requeued).toBe(0);
    expect(result.expired).toEqual({ refused: "stale" });
  });

  it("a plan that closed again hands the row back unsent; a final failure ends it; nothing is ever queued twice after a send", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      const a = await addRow(q, "closed@example.co");
      const b = await addRow(q, "bounce@example.co");
      await queue(q);
      const claimed = await claim(q);
      const jobA = claimed.find((j) => j.payload.waitlist_id === a) as Claimed;
      const jobB = claimed.find((j) => j.payload.waitlist_id === b) as Claimed;
      await q("update public.plans set availability = 'coming_soon' where key = 'business'");
      const closed = await compose(q, jobA.id, jobA.lease);
      const handedBack = await row(q, a);
      await finish(q, jobA.id, jobA.lease, false, true);
      await q("update public.plans set availability = 'available' where key = 'business'");
      const composedB = await compose(q, jobB.id, jobB.lease);
      const ended = await sent(q, jobB.id, jobB.lease, false, "HTTP_400");
      await finish(q, jobB.id, jobB.lease, false, true);
      const rowB = await row(q, b);
      const reopened = await queue(q);
      const rowA = await row(q, a);
      return { closed, handedBack, composedB, ended, rowB, reopened, rowA, jobA };
    });
    expect(result.closed).toEqual({ refused: "not_available" });
    expect(result.handedBack).toMatchObject({ queued_at: null, job_id: null, sent_at: null, ended_at: null });
    expect(result.composedB.to).toBe("bounce@example.co");
    expect(result.ended).toBe("ended");
    expect(result.rowB).toMatchObject({ sent_at: null, ended_reason: "http_400", stop_token_plain: null });
    // the closed plan's row is queued once more when the plan opens; the ended row never
    expect(result.reopened).toBe(1);
    expect(result.rowA?.job_id).not.toBe(result.jobA.id);
  });

  it("the stop link: reads on the page, removes once on a post, idempotent, never the address; limited per sender and per link", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      const id = await addRow(q, "stop@example.co");
      await queue(q);
      const [job] = await claim(q);
      const answer = await compose(q, job.id, job.lease);
      const token = answer.unsubscribe_token as string;
      const sender = ipHash();
      const read = await stop(q, token, sender, false);
      const afterRead = await row(q, id);
      const removed = await stop(q, token, sender, true);
      const removedAgain = await stop(q, token, sender, true);
      const unknown = await stop(q, "A".repeat(64), sender, true);
      const malformed = await stop(q, "short", sender, true);
      const refusedCompose = await compose(q, job.id, job.lease);
      const stored = await row(q, id);
      // per sender: 60 calls across links in 10 minutes
      const other = ipHash();
      let senderLimited: Record<string, unknown> = {};
      for (let i = 0; i < 61; i++) senderLimited = await stop(q, "B".repeat(64), other, false);
      // per link: 30 calls in 10 minutes, whoever calls. No sender hash here (RVW-173): a random sender could land in the
      // bucket `other` filled above (4,096 shared buckets), be refused by sender and never reach the link's counter.
      await q("update app.landing_waitlist set stop_window_count = 0, stop_window_started_at = null where id = $1", [id]);
      let linkLimited: Record<string, unknown> = {};
      for (let i = 0; i < 31; i++) linkLimited = await stop(q, token, null, false);
      const buckets = (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'landing_waitlist_stop_counts' order by 1")).rows.map((r) => r.c);
      return { read, afterRead, removed, removedAgain, unknown, malformed, refusedCompose, stored, senderLimited, linkLimited, buckets };
    });
    expect(result.read).toEqual({ status: "listed", plan: expect.any(String) });
    expect(result.afterRead?.unsubscribed_at).toBeNull();
    expect(result.removed).toEqual({ status: "removed", plan: expect.any(String) });
    expect(result.removedAgain).toEqual({ status: "removed", plan: expect.any(String) });
    expect(result.unknown).toEqual({ status: "not_found" });
    expect(result.malformed).toEqual({ status: "not_found" });
    expect(result.refusedCompose).toEqual({ refused: "unsubscribed" });
    expect(result.stored?.unsubscribed_at).not.toBeNull();
    expect(result.stored?.ended_reason).toBe("unsubscribed");
    expect(JSON.stringify([result.read, result.removed])).not.toContain("stop@example.co");
    expect(result.senderLimited).toEqual({ rate_limited: true });
    expect(result.linkLimited).toEqual({ rate_limited: true });
    expect(result.buckets).toEqual(["bucket", "hits", "window_start"]);
  });

  it("the cleanup ends rows whose job ended without a send and, with the pasted file, removes done rows only", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      const waiting = await addRow(q, "waiting@example.co");
      const deadOne = await addRow(q, "dead@example.co");
      const sentOne = await addRow(q, "sent@example.co");
      const fresh = await addRow(q, "fresh@example.co");
      // one transaction: give the four rows their order (the queue takes the oldest first)
      for (const [i, id] of [waiting, deadOne, sentOne, fresh].entries()) {
        await q("update app.landing_waitlist set created_at = now() - make_interval(mins => $2::integer) where id = $1", [id, 10 - i]);
      }
      await q("select set_config('app.landing_waitlist_send_per_run', '3', true)");
      await queue(q);
      const claimed = await claim(q);
      const byRow = (id: string) => claimed.find((j) => j.payload.waitlist_id === id) as Claimed;
      // sent
      const s = byRow(sentOne);
      const sentToken = (await compose(q, s.id, s.lease)).unsubscribe_token as string;
      await sent(q, s.id, s.lease);
      await finish(q, s.id, s.lease, true);
      // dead without a send (its lease ran out on the last try)
      const d = byRow(deadOne);
      await compose(q, d.id, d.lease);
      await q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where id = $1", [d.id]);
      // waiting: claimed, still running
      const removed = await q<{ n: number }>("select app.run_landing_waitlist_cleanup() as n").then((r) => r.rows[0].n);
      const states = {
        waiting: await row(q, waiting),
        dead: await row(q, deadOne),
        sent: await row(q, sentOne),
        fresh: await row(q, fresh),
      };
      // RVW-143: the email's link after the cleanup removed its row answers not_found (the route answers a mail program's
      // one-click post of it like a removal and counts no miss, tests/unit/waitlist-stop-oneclick.test.ts)
      const afterCleanup = await stop(q, sentToken, null, true);
      return { removed, states, afterCleanup };
    });
    expect(result.afterCleanup).toEqual({ status: "not_found" });
    expect(result.states.waiting).toMatchObject({ ended_at: null, sent_at: null });
    expect(result.states.fresh).toMatchObject({ queued_at: null });
    // the pasted remove file is part of the migrations here, so done rows are removed; waiting and never-queued rows stay
    expect(result.states.dead).toBeUndefined();
    expect(result.states.sent).toBeUndefined();
    expect(result.removed).toBe(2);
  });

  it("the remove file holds the only delete and touches only done rows", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      const keep = await addRow(q, "keep@example.co");
      const gone = await addRow(q, "gone@example.co");
      await q("update app.landing_waitlist set queued_at = now(), unsubscribed_at = now() where id = $1", [gone]);
      const n = await q<{ n: number }>("select app.landing_waitlist_remove_done() as n").then((r) => r.rows[0].n);
      return { n, keep: await row(q, keep), gone: await row(q, gone) };
    });
    expect(result.n).toBe(1);
    expect(result.keep).toBeDefined();
    expect(result.gone).toBeUndefined();
  });

  it("the hour's cap still counts the jobs of rows already removed", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      await q("select set_config('app.landing_waitlist_send_per_hour', '3', true)");
      for (let i = 0; i < 3; i++) await addRow(q, `gone${i}@example.co`);
      const first = await queue(q);
      // the three rows are done and removed; their jobs stay
      await q("update app.landing_waitlist set sent_at = now()");
      const removed = await q<{ n: number }>("select app.landing_waitlist_remove_done() as n").then((r) => r.rows[0].n);
      await addRow(q, "late@example.co");
      const afterRemoval = await queue(q);
      return { first, removed, afterRemoval };
    });
    expect(result.first).toBe(3);
    expect(result.removed).toBe(3);
    expect(result.afterRemoval).toBe(0);
  });

  it("the platform reads leave out sent, unsubscribed and ended rows: their addresses are never answered", async () => {
    const owner = await createUser("waitlist-sender-platform");
    const result = await rolledBack(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner')", [owner.id]);
      await arrange(q, { available: false });
      await addRow(q, "waiting@example.co");
      const sentRow = await addRow(q, "sent@example.co");
      const unsubRow = await addRow(q, "unsub@example.co");
      const endedRow = await addRow(q, "ended@example.co");
      await q("update app.landing_waitlist set queued_at = now(), sent_at = now() where id = $1", [sentRow]);
      await q("update app.landing_waitlist set unsubscribed_at = now() where id = $1", [unsubRow]);
      await q("update app.landing_waitlist set queued_at = now(), ended_at = now(), ended_reason = 'http_400' where id = $1", [endedRow]);
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner.id, role: "authenticated", aal: "aal2" })]);
      await q("set local role authenticated");
      const counts = (await q<{ r: Record<string, number> }>("select public.platform_landing_waitlist_counts() as r")).rows[0].r;
      const list = (await q<{ r: Array<Record<string, unknown>> }>("select public.platform_landing_waitlist('business') as r")).rows[0].r;
      await q("reset role");
      return { counts, list };
    });
    expect(result.counts.business).toBe(1);
    expect(result.list.map((r) => r.email)).toEqual(["waiting@example.co"]);
    expect(JSON.stringify(result.list)).not.toMatch(/sent@|unsub@|ended@/);
  });

  it("the job ids are uuids and the claim answer carries no business", async () => {
    const result = await rolledBack(async (q) => {
      await arrange(q);
      await addRow(q, "shape@example.co");
      await queue(q);
      return claim(q);
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toMatch(UUID);
    expect(result[0]).not.toHaveProperty("organization_id");
    expect(result[0].attempt).toBe(1);
  });
});
