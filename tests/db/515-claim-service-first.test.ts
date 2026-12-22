import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { asAdmin, asService, closePool, createOrg, createUser } from "./helpers";

type Claimed = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, unknown>; attempt: number };

// a message job of the named type, due at the named time (seconds ago); jobs are queued straight into app.jobs as the
// server does through app.enqueue_job, then backdated so their due order is fixed
const enqueue = async (org: string, type: string, agoSeconds: number) =>
  asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [
        org,
        JSON.stringify({ channel: "email", lead_id: randomUUID(), message_type: type }),
      ])
    ).rows[0].id;
    await q("update app.jobs set next_run_at = now() - make_interval(secs => $2) where id = $1", [id, agoSeconds]);
    return id;
  });
const claim = (limit = 20) =>
  asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], $1) as r", [limit])).rows[0].r);

/**
 * RVW-76 (MSG-05/MSG-06 follow-up): within a business the claim takes its due SERVICE messages (app.service_message_types())
 * before its marketing ones, so a meeting reminder never waits behind a marketing backlog for the minute's rate; the
 * fairness between businesses, the per-business limit and the order of everything else are unchanged.
 */
describe("claim_jobs takes service messages first (RVW-76)", () => {
  let owner: { id: string }, org: string, orgB: string;

  beforeAll(async () => {
    owner = await createUser("claim-service-owner");
    org = await createOrg(owner.id, "עסק שירות קודם");
    orgB = await createOrg(owner.id, "עסק שירות קודם ב");
  });
  // every test starts from an empty queue
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));
  afterAll(() => closePool());

  it("a due service message is claimed before older marketing messages of the same business, beyond the per-business limit", async () => {
    const marketing: string[] = [];
    for (let i = 0; i < 30; i++) marketing.push(await enqueue(org, "marketing", 3600 - i));
    const reminder = await enqueue(org, "meeting_reminder", 5);
    const document = await enqueue(org, "requested_document", 10);
    const got = await claim(5);
    expect(got.map((j) => j.id)).toEqual([document, reminder, ...marketing.slice(0, 3)]);
  });

  it("the claim's answer order puts the business's service messages first, so the worker handles them first", async () => {
    const m1 = await enqueue(org, "marketing", 300);
    const m2 = await enqueue(org, "marketing", 200);
    const s1 = await enqueue(org, "collection", 100);
    const got = await claim(20);
    expect(got.map((j) => j.id)).toEqual([s1, m1, m2]);
    expect(got[0]).toMatchObject({ kind: "message.send", organization_id: org, attempt: 1 });
    expect(Object.keys(got[0]).sort()).toEqual(["attempt", "id", "kind", "lease", "organization_id", "payload"]);
  });

  it("fairness across businesses is unchanged: each business's first job, then each one's second", async () => {
    for (let i = 0; i < 6; i++) await enqueue(org, "marketing", 600 - i);
    const service = await enqueue(org, "meeting_reminder", 1);
    const b1 = await enqueue(orgB, "marketing", 500);
    const b2 = await enqueue(orgB, "marketing", 400);
    const got = await claim(4);
    const per = (o: string) => got.filter((j) => j.organization_id === o).length;
    expect([per(org), per(orgB)]).toEqual([2, 2]);
    // rank 1 of each business first (org's is its service message), then rank 2
    expect(new Set(got.slice(0, 2).map((j) => j.organization_id)).size).toBe(2);
    expect(got.slice(0, 2).map((j) => j.id).sort()).toEqual([service, b1].sort());
    expect(got.slice(2).map((j) => j.id)).toContain(b2);
  });

  it("a business keeps its turn among businesses by its oldest due job, even when its service message is the newest", async () => {
    // the business's marketing backlog is the oldest in the queue; its service message is newer than the other business's job
    const old = await enqueue(org, "marketing", 900);
    const service = await enqueue(org, "meeting_reminder", 1);
    const other = await enqueue(orgB, "marketing", 600);
    // one place: as before, it goes to the business whose oldest due job is oldest, and that business's service message takes it
    expect((await claim(1)).map((j) => j.id)).toEqual([service]);
    // then each business's first remaining job, by its due time
    expect((await claim(2)).map((j) => j.id)).toEqual([old, other]);
  });

  it("a service message not yet due, or past its last try, is not claimed ahead", async () => {
    const m = await enqueue(org, "marketing", 100);
    const later = await enqueue(org, "meeting_reminder", -3600);
    const spent = await enqueue(org, "meeting_reminder", 50);
    await asAdmin((q) => q("update app.jobs set attempts = app.job_max_attempts() where id = $1", [spent]));
    const got = await claim(20);
    expect(got.map((j) => j.id)).toEqual([m]);
    expect(later).toBeTruthy();
  });

  it("a service message whose lease ran out is claimed again first; a service job is never claimed twice", async () => {
    const m = await enqueue(org, "marketing", 100);
    const s = await enqueue(org, "collection", 10);
    const first = await claim(1);
    expect(first.map((j) => j.id)).toEqual([s]);
    await asAdmin((q) => q("update app.jobs set locked_until = now() - interval '1 second' where id = $1", [s]));
    const again = await claim(20);
    expect(again.map((j) => j.id)).toEqual([s, m]);
    expect(again[0].attempt).toBe(2);
  });

  it("the partial index is over message.send jobs of the service list, queued, failed or running", async () => {
    const pred = await asAdmin(
      async (q) =>
        (
          await q<{ pred: string }>(
            `select pg_get_expr(i.indpred, i.indrelid) as pred
               from pg_index i join pg_class c on c.oid = i.indexrelid
              where c.relname = 'jobs_service_due_idx'`,
          )
        ).rows[0]?.pred,
    );
    expect(pred).toBe(
      "((kind = 'message.send'::text) AND ((payload ->> 'message_type'::text) = ANY (app.service_message_types())) AND (status = ANY (ARRAY['queued'::text, 'failed'::text, 'running'::text])))",
    );
  });

  it("the service read uses the partial index, never a sort of the business's backlog", async () => {
    const plan = await asAdmin(async (q) => {
      await q("set local enable_seqscan = off");
      return (
        await q<{ "QUERY PLAN": string }>(
          `explain select j.id from app.jobs j
            where j.organization_id = $1 and j.kind = 'message.send'
              and (j.payload ->> 'message_type') = any (app.service_message_types())
              and j.status in ('queued', 'failed', 'running')
              and ((j.status in ('queued', 'failed') and j.next_run_at <= now()) or (j.status = 'running' and j.locked_until < now()))
            order by j.next_run_at, j.id limit 20`,
          [org],
        )
      ).rows.map((r) => r["QUERY PLAN"]);
    });
    expect(plan.join("\n")).toContain("jobs_service_due_idx");
  });
});
