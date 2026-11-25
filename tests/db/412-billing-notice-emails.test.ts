import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

// An active paid business with its owner (and an admin)
async function paidOrg(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
  return { owner, admin, org };
}

// ---------------------------------------------------------------------------------------------------------------------
// BIL-09 (owner (511) א): an email to the active owners on each failed try (OPS-04 kind billing.notice, 021384)
// ---------------------------------------------------------------------------------------------------------------------
describe("BIL-09: billing.notice emails (021384)", () => {
  let planKey: string;
  beforeAll(async () => {
    planKey = await asAdmin(async (q) => (await one<{ k: string }>(q, "select key as k from public.plans order by position limit 1")).k);
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'billing.notice'"));
  });
  afterAll(async () => {
    await asAdmin((q) => q("update app.jobs set status = 'dead' where kind = 'billing.notice' and status in ('queued', 'running', 'failed')"));
  });

  const failed = (org: string, owner: string, over: Partial<{ purpose: string; code: string; status: string; start: string; attempt: number }> = {}) =>
    asAdmin(async (q) => {
      const r = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
                                           net_agorot, vat_rate_bp, vat_agorot, total_agorot, requested_by, error_code, finished_at, created_at)
         values ($1, 'charge', $3, $7, $4, $5, 'monthly', 1, $6::date, $6::date + 30, 10000, 1800, 1800, 11800,
                 case when $3 = 'renewal' then null else $2::uuid end, $8, clock_timestamp(), clock_timestamp())
         returning id`,
        [org, owner, over.purpose ?? "seats", over.status ?? "failed", planKey, over.start ?? "2026-11-01", over.attempt ?? 1, over.code ?? "card_declined"],
      );
      return r.id;
    });
  const queue = (limit: number | null = null) => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.queue_billing_notices($1) as n", [limit])).n);
  const sends = (org: string) =>
    asAdmin(async (q) => (await q<{ request_id: string; user_id: string; kind: string; job_id: string }>("select * from app.billing_notice_sends where organization_id = $1 order by queued_at, request_id", [org])).rows);
  const claimNotice = async (jobId: string): Promise<Job> => {
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
    const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['billing.notice'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== jobId)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    const job = rows.find((x) => x.id === jobId);
    if (!job) throw new Error("not claimed");
    return job;
  };
  const compose = (job: Job) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_notice_compose($1, $2) as r", [job.id, job.lease])).r);

  it("the kind is registered with its payload rule: exactly {request_id, user_id, kind}", async () => {
    const ok = (payload: Answer) => asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.job_payload_ok('billing.notice', $1) as v", [JSON.stringify(payload)])).v);
    const id = randomUUID();
    expect(await ok({ request_id: id, user_id: id, kind: "charge_failed" })).toBe(true);
    expect(await ok({ request_id: id, user_id: id, kind: "renewal_final" })).toBe(true);
    expect(await ok({ request_id: id, user_id: id, kind: "other" })).toBe(false);
    expect(await ok({ request_id: id, user_id: id, kind: "charge_failed", to: "a@b.co" })).toBe(false);
    expect(await ok({ request_id: id, kind: "charge_failed" })).toBe(false);
    expect(await ok({ request_id: "x", user_id: id, kind: "charge_failed" })).toBe(false);
  });

  it("queues one email per active owner for the customer's failed try, and the composer answers only what the text needs", async () => {
    const { owner, admin, org } = await paidOrg("bilnote-a");
    const req = await failed(org, owner.id);
    expect(await queue()).toBeGreaterThanOrEqual(1);
    const rows = await sends(org);
    expect(rows.map((r) => [r.request_id, r.user_id, r.kind])).toEqual([[req, owner.id, "charge_failed"]]);
    expect(rows.some((r) => r.user_id === admin.id)).toBe(false);
    // once ever
    await queue();
    expect((await sends(org)).length).toBe(1);
    const payload = await asAdmin(async (q) => (await one<{ p: Answer }>(q, "select payload as p from app.jobs where id = $1", [rows[0].job_id])).p);
    expect(payload).toEqual({ request_id: req, user_id: owner.id, kind: "charge_failed" });

    const job = await claimNotice(rows[0].job_id);
    const answer = await compose(job);
    expect(Object.keys(answer).sort()).toEqual(["amount_agorot", "business_name", "day", "first_name", "kind", "to"]);
    expect(answer).toMatchObject({ to: owner.email, kind: "charge_failed", amount_agorot: 11800, business_name: "עסק bilnote-a" });
    expect(String(answer.day)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // a stale lease learns nothing
    expect(await asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_notice_compose($1, $2) as r", [job.id, randomUUID()])).r)).toEqual({ refused: "stale" });
    await asService((q) => q("select public.finish_job($1, $2, true, null, false)", [job.id, job.lease]));
  });

  it("never for a failure on our side, a refusal because something changed, or a business being deleted", async () => {
    const { owner, org } = await paidOrg("bilnote-b");
    await failed(org, owner.id, { code: "secret_key_missing" });
    await failed(org, owner.id, { code: "changed", purpose: "upgrade" });
    await failed(org, owner.id, { code: "requester_gone", purpose: "purchase" });
    await queue();
    expect(await sends(org)).toEqual([]);
  });

  it("a renewal's first two tries are 'renewal_failed', the third 'renewal_final'", async () => {
    const { owner, org } = await paidOrg("bilnote-c");
    const r1 = await failed(org, owner.id, { purpose: "renewal", start: "2026-10-01", attempt: 1 });
    const r2 = await failed(org, owner.id, { purpose: "renewal", start: "2026-10-01", attempt: 2 });
    const r3 = await failed(org, owner.id, { purpose: "renewal", start: "2026-10-01", attempt: 3 });
    await queue();
    const kinds = Object.fromEntries((await sends(org)).map((r) => [r.request_id, r.kind]));
    expect(kinds).toEqual({ [r1]: "renewal_failed", [r2]: "renewal_failed", [r3]: "renewal_final" });
  });

  it("caps: a business in 24 hours (a transaction may only lower it), and nothing while no worker asks", async () => {
    const { owner, org } = await paidOrg("bilnote-d");
    await failed(org, owner.id);
    await failed(org, owner.id, { purpose: "upgrade" });
    await asAdmin(async (q) => {
      await q("set local app.billing_notice_per_business_day = '1'");
      await q("select app.queue_billing_notices()");
    });
    expect((await sends(org)).length).toBe(1);
    const limits = await asAdmin(async (q) => {
      await q("set local app.billing_notice_per_business_day = '999'");
      return one<{ b: number; p: number; r: number }>(q, "select per_business_day as b, per_person_day as p, per_run as r from app.billing_notice_limits()");
    });
    expect(limits).toEqual({ b: 10, p: 5, r: 500 });

    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'billing.notice'"));
    const other = await paidOrg("bilnote-e");
    await failed(other.org, other.owner.id);
    expect(await queue()).toBe(0);
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'billing.notice'"));
  });

  it("the composer refuses once the person is no longer the active owner", async () => {
    const { owner, org } = await paidOrg("bilnote-f");
    await failed(org, owner.id);
    await queue();
    const row = (await sends(org)).find((r) => r.user_id === owner.id);
    expect(row).toBeDefined();
    await asAdmin((q) => q("update public.memberships set role = 'admin' where organization_id = $1 and user_id = $2", [org, owner.id]));
    const job = await claimNotice(row!.job_id);
    expect(await compose(job)).toEqual({ refused: "not_owner" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, true)", [job.id, job.lease]));
  });

  it("review 1: no email once a later charge was paid; renewal_final only while billing's closure stands", async () => {
    const { owner, org } = await paidOrg("bilnote-h");
    const seats = await failed(org, owner.id, { purpose: "seats" });
    const renewal = await failed(org, owner.id, { purpose: "renewal", start: "2026-09-01", attempt: 1 });
    await failed(org, owner.id, { purpose: "renewal", start: "2026-09-01", attempt: 2 });
    const final = await failed(org, owner.id, { purpose: "renewal", start: "2026-09-01", attempt: 3 });
    await queue();
    const rows = await sends(org);
    expect(rows.find((r) => r.request_id === final)?.kind).toBe("renewal_final");
    // the business is not read-only by billing: the final email is not sent
    const finalJob = await claimNotice(rows.find((r) => r.request_id === final)!.job_id);
    expect(await compose(finalJob)).toEqual({ refused: "not_read_only" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, true)", [finalJob.id, finalJob.lease]));
    // a later paid charge of the same purpose answers charge_failed
    await failed(org, owner.id, { purpose: "seats", status: "paid", code: "none" });
    const seatsJob = await claimNotice(rows.find((r) => r.request_id === seats)!.job_id);
    expect(await compose(seatsJob)).toEqual({ refused: "paid_since" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, true)", [seatsJob.id, seatsJob.lease]));
    // delta review: seats or an SMS pack paid later never settle a failed renewal; a purchase does
    await asAdmin((q) =>
      q(
        `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, created_at)
         values ($1, 'charge', 'sms_pack', 'paid', 300, 3500, 1800, 630, 4130, 'fake', clock_timestamp())`,
        [org],
      ),
    );
    const renewalRow = rows.find((r) => r.request_id === renewal)!;
    let job = await claimNotice(renewalRow.job_id);
    expect(await compose(job)).toMatchObject({ kind: "renewal_failed", to: owner.email });
    // the composer answered; the send failed and the job is tried again: by then a purchase settled it
    await asService((q) => q("select public.finish_job($1, $2, false, null, false)", [job.id, job.lease]));
    await failed(org, owner.id, { purpose: "purchase", status: "paid", code: "none" });
    job = await claimNotice(renewalRow.job_id);
    expect(await compose(job)).toEqual({ refused: "paid_since" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, true)", [job.id, job.lease]));
  });

  it("delta review: a later paid renewal of the same cycle settles a renewal email; another cycle's does not", async () => {
    const { owner, org } = await paidOrg("bilnote-k");
    const r1 = await failed(org, owner.id, { purpose: "renewal", start: "2026-05-01", attempt: 1 });
    await queue();
    const row = (await sends(org)).find((r) => r.request_id === r1)!;
    await failed(org, owner.id, { purpose: "renewal", start: "2026-06-01", status: "paid", code: "none" });
    let job = await claimNotice(row.job_id);
    expect(await compose(job)).toMatchObject({ kind: "renewal_failed" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, false)", [job.id, job.lease]));
    await failed(org, owner.id, { purpose: "renewal", start: "2026-05-01", status: "paid", code: "none", attempt: 2 });
    job = await claimNotice(row.job_id);
    expect(await compose(job)).toEqual({ refused: "paid_since" });
    await asService((q) => q("select public.finish_job($1, $2, false, null, true)", [job.id, job.lease]));
  });

  it("review 1: renewal_final goes while billing made the business read-only", async () => {
    const { owner, org } = await paidOrg("bilnote-i");
    await failed(org, owner.id, { purpose: "renewal", start: "2026-08-01", attempt: 1 });
    await failed(org, owner.id, { purpose: "renewal", start: "2026-08-01", attempt: 2 });
    const final = await failed(org, owner.id, { purpose: "renewal", start: "2026-08-01", attempt: 3 });
    await asAdmin((q) => q("select app.billing_close_for_payment($1)", [org]));
    await queue();
    const row = (await sends(org)).find((r) => r.request_id === final)!;
    const job = await claimNotice(row.job_id);
    expect(await compose(job)).toMatchObject({ kind: "renewal_final", to: owner.email });
    await asService((q) => q("select public.finish_job($1, $2, true, null, false)", [job.id, job.lease]));
  });

  it("review 2: a released try is dated by when staff closed it, and the sweep can read through its index", async () => {
    const { owner, org } = await paidOrg("bilnote-j");
    const fresh = await failed(org, owner.id, { purpose: "renewal", start: "2026-07-01", status: "released", code: "none" });
    const old = await failed(org, owner.id, { purpose: "renewal", start: "2026-06-01", status: "released", code: "none" });
    await asAdmin(async (q) => {
      await q("update app.billing_requests set finished_at = now() - interval '10 days', closed_at = now() where id = $1", [fresh]);
      await q("update app.billing_requests set finished_at = now(), closed_at = now() - interval '3 days' where id = $1", [old]);
    });
    await queue();
    expect((await sends(org)).map((r) => r.request_id)).toEqual([fresh]);
    const plan = await asAdmin(async (q) => {
      await q("set local enable_seqscan = off");
      const rows = await q<{ "QUERY PLAN": string }>(
        `explain select r.id from app.billing_requests r
          where r.kind = 'charge' and r.status in ('failed', 'released')
            and app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at) > now() - interval '2 days'
            and app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at) <= now()`,
      );
      return rows.rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("billing_requests_notice_ended_idx");
    // the sweep's own text holds the same predicate
    const src = await asAdmin(async (q) => (await one<{ s: string }>(q, "select prosrc as s from pg_proc where oid = 'app.queue_billing_notices(integer, timestamptz)'::regprocedure")).s);
    expect(src).toContain("app.billing_notice_ended_at(r.closed_at, r.finished_at, r.created_at) > v_now - interval '2 days'");
    expect(src).toContain("r.kind = 'charge' and r.status in ('failed', 'released')");
  });

  it("only service_role composes", async () => {
    const { owner } = await paidOrg("bilnote-g");
    const e = await pgError(asUser(owner.id, (q) => q("select public.billing_notice_compose($1, $2)", [randomUUID(), randomUUID()])));
    expect(e.code).toBe("42501");
  });
});
