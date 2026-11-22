import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Job = { id: string; lease: string };

/*
 * Weekly review of 19 November 2026, database findings (RVW-120 onward).
 */
describe("weekly review 2026-11-19: database fixes", () => {
  let owner: U, admin: U;
  let org: string;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const contact = (name = "לקוח") =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);
  // a contact's free link, paid through the webhook: link and payment ids
  const paidLink = async (c: string, amount = 10000): Promise<{ link: string; payment: string }> => {
    const l = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, $3, current_date + 3, 'fake') returning id", [org, c, amount])).id,
    );
    await asService((q) =>
      q("select public.payment_link_webhook('fake', $1)", [JSON.stringify({ event_id: `ev_${randomUUID()}`, provider_link_id: `fake_${l}`, status: "paid", paid_agorot: amount, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}` })]),
    );
    const p = (await asAdmin((q) => one<{ p: string }>(q, "select payment_id as p from public.payment_links where id = $1", [l]))).p;
    return { link: l, payment: p };
  };
  const begin = (u: U, payment: string, amount: number, note = "החזר לרפאל כהן") =>
    asUser(u.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_refund_begin($1, $2, $3, $4, $5) as r", [org, randomUUID(), payment, amount, note])).r);
  const claimJob = async (request: string): Promise<Job> => {
    const wanted = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.payment_link_refund_requests where id = $1", [request]))).j;
    const rows = await asService(async (q) => (await one<{ r: (Job & { id: string })[] }>(q, "select public.claim_jobs(array['payment_link.refund'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== wanted)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    const job = rows.find((x) => x.id === wanted);
    if (!job) throw new Error("the request's job was not claimed");
    return job;
  };
  const purgeAndErase = async (c: string) => {
    await asUser(owner.id, (q) => q("update public.contacts set deleted_at = now() where id = $1", [c]));
    await asUser(owner.id, (q) => q("delete from public.contacts where id = $1", [c]));
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, c]));
  };

  beforeAll(async () => {
    owner = await createUser("r1119-owner");
    org = await createOrg(owner.id, "עסק הסקירה");
    admin = await addMember(org, owner.id, "admin", "r1119-admin");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
  });

  it("RVW-120: a contact's erasure empties the note of its payment's provider refund requests", async () => {
    const c = await contact("רפאל");
    const { payment } = await paidLink(c);
    const r = await begin(admin, payment, 2000);
    const job = await claimJob(r.request_id as string);
    await asService((q) => q("select public.payment_link_refund_claim($1, $2)", [job.id, job.lease]));
    await asService((q) => q("select public.payment_link_refund_record($1, $2, $3)", [job.id, job.lease, JSON.stringify({ ok: true, provider_refund_id: "fake_refund_r120" })]));
    await asService((q) => q("select public.finish_job($1, $2, true, null, false)", [job.id, job.lease]));
    const other = await paidLink(await contact("אחר"));
    const kept = await begin(admin, other.payment, 1000, "הערה שנשארת");
    expect((await asAdmin((q) => one<{ n: string | null }>(q, "select note as n from app.payment_link_refund_requests where id = $1", [r.request_id]))).n).toBe("החזר לרפאל כהן");
    await purgeAndErase(c);
    const row = await asAdmin((q) => one<{ n: string | null; s: string; a: number }>(q, "select note as n, status as s, amount_agorot::int as a from app.payment_link_refund_requests where id = $1", [r.request_id]));
    expect(row).toEqual({ n: null, s: "refunded", a: 2000 });
    expect((await asAdmin((q) => one<{ n: string | null }>(q, "select note as n from public.payment_refunds where payment_id = $1", [payment]))).n).toBeNull();
    // another customer's request keeps its note
    expect((await asAdmin((q) => one<{ n: string | null }>(q, "select note as n from app.payment_link_refund_requests where id = $1", [kept.request_id]))).n).toBe("הערה שנשארת");
  });
  it("RVW-127: deleting the requester's account keeps the provider refund request; the claim refuses it, owners are told", async () => {
    const leaving = await addMember(org, owner.id, "admin", "r1119-leaving");
    const { payment } = await paidLink(await contact("עזיבה"));
    const r = await begin(leaving, payment, 1500);
    await asAdmin((q) => q("delete from auth.users where id = $1", [leaving.id]));
    const row = await asAdmin((q) => one<{ by: string | null; s: string }>(q, "select requested_by as by, status as s from app.payment_link_refund_requests where id = $1", [r.request_id]));
    expect(row).toEqual({ by: null, s: "pending" });
    const job = await claimJob(r.request_id as string);
    expect(await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_refund_claim($1, $2) as r", [job.id, job.lease])).r)).toEqual({ refused: "requester_gone" });
    expect((await asAdmin((q) => one<{ s: string }>(q, "select status as s from app.payment_link_refund_requests where id = $1", [r.request_id]))).s).toBe("failed");
    await asService((q) => q("select public.finish_job($1, $2, true, null, false)", [job.id, job.lease]));
  });
  it("RVW-128: a live invoice issue request on a contact or a deal is work for sample data and for an import's undo", async () => {
    const c = await contact("דוגמה");
    const { pipelineId, stages } = await asAdmin(async (q) => {
      const p = await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 and deleted_at is null order by position limit 1", [org]);
      const st = (await q<{ id: string; kind: string }>("select id, kind from public.stages where pipeline_id = $1 order by position", [p.id])).rows;
      return { pipelineId: p.id, stages: st };
    });
    const d = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, pipeline_id, stage_id, name, owner_id) values ($1, $2, $3, 'עסקה', $4) returning id", [org, pipelineId, stages[0].id, owner.id])).id,
    );
    const request = (kind: string, id: string) =>
      asAdmin(async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload) values ($1, gen_random_uuid(), $2, 'fake', $3::jsonb, '{}'::jsonb) returning id",
            [org, owner.id, JSON.stringify({ kind, id })],
          )
        ).id,
      );
    const untouched = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ u: boolean }>(q, "select app.sample_untouched($1, $2, $3, app.sample_row($1, $2, $3)) as u", [org, type, id])).u);
    const worked = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ w: boolean }>(q, "select app.import_record_worked($1, $2, $3, now() - interval '1 hour', null) as w", [org, type, id])).w);
    for (const [type, id] of [["contact", c], ["deal", d]] as const) {
      expect(await untouched(type, id), type).toBe(true);
      expect(await worked(type, id), type).toBe(false);
      const r = await request(type, id);
      expect(await untouched(type, id), type).toBe(false);
      expect(await worked(type, id), type).toBe(true);
      await asAdmin((q) => q("update app.invoice_issue_requests set status = 'unrecorded' where id = $1", [r]));
      expect(await untouched(type, id), type).toBe(false);
      // a failed request holds nothing that may exist at the provider
      await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed' where id = $1", [r]));
      expect(await untouched(type, id), type).toBe(true);
      expect(await worked(type, id), type).toBe(false);
    }
  });
});
