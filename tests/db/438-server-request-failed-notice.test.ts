import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-146: a SERVER issue request (SUB-02 recurring cycle, LNK-04 payment link) that ends `failed` on its first try (a claim
 * refusal, a final provider refusal, or a job the queue refused) tells someone, once: the cycle's history gets
 * `document_not_made`, its open task (while it still holds the "requested" text) says to issue by hand, and a `system` notice
 * goes to the person the request names and the owners/admins (a link: its maker, else the owners/admins). No notice where no
 * document is owed (a cancelled payment) or the business chose it (cycle documents off). A person's own request is unchanged.
 */
describe("a failed server issue request is told (RVW-146)", () => {
  let owner: U, member: U;
  let org: string;
  let contact: string;
  let zone: string;
  const TITLE = "המסמך לא הופק, יש להפיק אותו ידנית";
  // the one manual text (021392's sweep writes the same for the same state)
  // 021391's text while the provider was asked
  const REQUESTED = "המסמך למחזור יופק דרך ספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.";
  const MANUAL = "המסמך למחזור לא הופק דרך ספק החשבוניות. יש להפיק אותו ידנית, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.";
  const FEATURES = { recurring_billing: true, products: true, documents: true, payments: true, payment_links: true, discounts: true, orders: true, quotes: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: zone });
  const told = (user: string) =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = $3", [org, user, TITLE]));

  // claims only this request's job (other jobs are handed back uncounted), so this is its first try
  const claimOwn = async (jobId: string) => {
    const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string; attempt: number }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 200) as r")).r);
    for (const other of jobs.filter((j) => j.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = jobs.find((j) => j.id === jobId)!;
    expect(job).toBeDefined();
    expect(await asAdmin(async (q) => (await one<{ a: number }>(q, "select attempts as a from app.jobs where id = $1", [jobId])).a)).toBe(1);
    return job;
  };
  const claim = (job: { id: string; lease: string }) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: { id: string; lease: string }, result: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify(result)])).r);
  const finish = (job: { id: string; lease: string }) => asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));

  const cycleRequest = async () => {
    const id = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day) values ($1, $2, 'ריטיינר', 'monthly', $3, 5) returning id",
          [org, contact, today()],
        )
      ).id,
    );
    await run(owner, (q) => q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שירות', 5000)", [org, id]));
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
    await asAdmin((q) => q("select app.run_recurring_billings($1)", [[org]]));
    const cycle = await asAdmin((q) => one<{ id: string; task_id: string }>(q, "select id, task_id from public.recurring_billing_cycles where billing_id = $1", [id]));
    const request = await asAdmin((q) =>
      one<{ id: string; job_id: string; status: string }>(q, "select id, job_id, status from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle.id]),
    );
    return { billing: id, cycle, request };
  };
  const notMade = (billing: string) =>
    asAdmin((q) => count(q, "select 1 from public.recurring_billing_events where billing_id = $1 and kind = 'document_not_made'", [billing]));
  const taskText = async (task: string) => (await asAdmin((q) => one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [task]))).d;

  beforeAll(async () => {
    const zones = ["Asia/Jerusalem", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland"];
    zone = zones.find((z) => {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hour12: false }).format(new Date()));
      return hour >= 9 && hour <= 22;
    })!;
    owner = await createUser("rvw146-owner");
    org = await createOrg(owner.id, "עסק ההודעות על כישלון");
    member = await addMember(org, owner.id, "member", "rvw146-member");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]);
      await q("update public.organizations set timezone = $2 where id = $1", [org, zone]);
      await q("update app.settings set value = 'on' where key = 'invoice_provider_fake'");
      await q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value");
    });
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status, recurring_cycle_document, payment_link_document) values ($1, 'licensed', 'tax_invoice', 'receipt')", [org]));
    await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    contact = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'מנוי', 'קבוע', $2) returning id", [org, member.id])).id,
    );
  });

  it("a cycle request the provider refuses finally on its first try: the event, the task, the notice", async () => {
    const { billing, cycle, request } = await cycleRequest();
    expect(request.status).toBe("pending");
    expect(await taskText(cycle.task_id)).toContain("יופק דרך ספק החשבוניות");
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    const job = await claimOwn(request.job_id);
    expect((await claim(job)).refused).toBeUndefined();
    expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "failed", code: "customer_invalid" });
    await finish(job);
    expect(await notMade(billing)).toBe(1);
    expect(await taskText(cycle.task_id)).toBe(MANUAL);
    // the rep the request names and the owner
    expect(await told(member.id)).toBe(memberBefore + 1);
    expect(await told(owner.id)).toBe(ownerBefore + 1);
  });

  it("a job the queue refused on its first try: the stale sweep fails the request and tells once; a second sweep does nothing", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    await asAdmin((q) => q("update app.jobs set status = 'refused', attempts = 1 where id = $1", [request.job_id]));
    await asAdmin((q) => q("select app.invoice_issue_mark_stale()"));
    const after = await asAdmin((q) => one<{ status: string; error_code: string }>(q, "select status, error_code from app.invoice_issue_requests where id = $1", [request.id]));
    expect(after).toEqual({ status: "failed", error_code: "job_refused" });
    expect(await notMade(billing)).toBe(1);
    expect(await taskText(cycle.task_id)).toBe(MANUAL);
    expect(await told(owner.id)).toBe(ownerBefore + 1);
    expect(await told(member.id)).toBe(memberBefore + 1);
    await asAdmin((q) => q("select app.invoice_issue_mark_stale()"));
    expect(await told(owner.id)).toBe(ownerBefore + 1);
    expect(await told(member.id)).toBe(memberBefore + 1);
    expect(await notMade(billing)).toBe(1);
  });

  it("a task a person wrote in is left alone; the notice still goes", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const mine = "התקשרתי ללקוח, הוא ביקש שהמסמך יופק בסוף החודש.";
    await run(owner, (q) => q("update public.tasks set description = $2 where id = $1", [cycle.task_id, mine]));
    const before = await told(owner.id);
    const job = await claimOwn(request.job_id);
    expect((await claim(job)).refused).toBeUndefined();
    expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "failed", code: "customer_invalid" });
    await finish(job);
    expect(await taskText(cycle.task_id)).toBe(mine);
    expect(await notMade(billing)).toBe(1);
    expect(await told(owner.id)).toBe(before + 1);
  });

  it("a business that stopped asking for cycle documents (recurring_cycle:closed, cycle still due): the task only, nobody told", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    await run(owner, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    try {
      const job = await claimOwn(request.job_id);
      expect(await claim(job)).toEqual({ refused: "recurring_cycle:closed" });
      await finish(job);
    } finally {
      await run(owner, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
    }
    expect(await taskText(cycle.task_id)).toBe(MANUAL);
    expect(await notMade(billing)).toBe(0);
    expect(await told(owner.id)).toBe(ownerBefore);
    expect(await told(member.id)).toBe(memberBefore);
  });

  it("a cycle request the claim refuses on its first try (business not writable) is told too", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const before = await told(owner.id);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      const job = await claimOwn(request.job_id);
      expect(await claim(job)).toEqual({ refused: "org_not_writable" });
      await finish(job);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    expect(await notMade(billing)).toBe(1);
    expect(await taskText(cycle.task_id)).toBe(MANUAL);
    expect(await told(owner.id)).toBe(before + 1);
  });

  it("a billing paused before the claim (recurring_cycle:closed): no event, no notice, the task left alone", async () => {
    const { billing, cycle, request } = await cycleRequest();
    expect(await taskText(cycle.task_id)).toBe(REQUESTED);
    const before = await told(owner.id);
    await run(owner, (q) => q("update public.recurring_billings set status = 'paused' where id = $1", [billing]));
    const job = await claimOwn(request.job_id);
    expect(await claim(job)).toEqual({ refused: "recurring_cycle:closed" });
    await finish(job);
    expect(await notMade(billing)).toBe(0);
    expect(await told(owner.id)).toBe(before);
    expect(await taskText(cycle.task_id)).toBe(REQUESTED);
  });

  it("an erased customer's cycle request: nothing happens", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    await asAdmin((q) => q("update app.invoice_issue_requests set customer_erased_at = now() where id = $1", [request.id]));
    const job = await claimOwn(request.job_id);
    expect(await claim(job)).toEqual({ refused: "customer_erased" });
    await finish(job);
    expect(await notMade(billing)).toBe(0);
    expect(await taskText(cycle.task_id)).toBe(REQUESTED);
    expect(await told(owner.id)).toBe(ownerBefore);
    expect(await told(member.id)).toBe(memberBefore);
  });

  it("the notice still goes when the event write raises (task and event rolled back to the inner block)", async () => {
    const { billing, cycle, request } = await cycleRequest();
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    // test only: a trigger that refuses this business's document_not_made events, removed again below
    await asAdmin(async (q) => {
      await q(`create or replace function app.rvw146_test_refuse_event() returns trigger language plpgsql as $f$
               begin raise exception 'rvw146 test refusal'; end; $f$`);
      await q(`create trigger rvw146_test_refuse_event before insert on public.recurring_billing_events for each row
               when (new.organization_id = '${org}'::uuid and new.kind = 'document_not_made')
               execute function app.rvw146_test_refuse_event()`);
    });
    try {
      const job = await claimOwn(request.job_id);
      expect((await claim(job)).refused).toBeUndefined();
      expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "failed", code: "customer_invalid" });
      await finish(job);
    } finally {
      await asAdmin(async (q) => {
        await q("drop trigger if exists rvw146_test_refuse_event on public.recurring_billing_events");
        await q("drop function if exists app.rvw146_test_refuse_event()");
      });
    }
    expect(await notMade(billing)).toBe(0);
    expect(await taskText(cycle.task_id)).toBe(REQUESTED);
    expect(await told(owner.id)).toBe(ownerBefore + 1);
    expect(await told(member.id)).toBe(memberBefore + 1);
  });

  it("a late failure (attempts > 1) keeps its own check-at-provider notice only", async () => {
    const { billing, request } = await cycleRequest();
    const before = await told(owner.id);
    const job = await claimOwn(request.job_id);
    await asAdmin((q) => q("update app.jobs set attempts = 2 where id = $1", [job.id]));
    expect((await claim(job)).refused).toBeUndefined();
    expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "unrecorded", code: "customer_invalid" });
    await finish(job);
    expect(await told(owner.id)).toBe(before);
    expect(await notMade(billing)).toBe(0);
  });

  const paidLink = async (by: U = owner) => {
    const c = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'לקוח', 'משלם', $2) returning id", [org, owner.id])).id,
    );
    const l = await run(by, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payment_links (organization_id, contact_id, amount_agorot, max_installments, expires_on, provider)
           values ($1, $2, 2500, 3, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id`,
          [org, c],
        )
      ).id,
    );
    const answer = await asService(async (q) =>
      (
        await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_webhook('fake', $1) as r", [
          JSON.stringify({ event_id: `ev_${randomUUID()}`, provider_link_id: `fake_${l}`, status: "paid", paid_agorot: 2500, currency: "ILS", provider_payment_id: `fp_${randomUUID().slice(0, 8)}`, installments: 1 }),
        ])
      ).r,
    );
    expect(answer).toEqual({ status: "recorded" });
    return asAdmin((q) =>
      one<{ id: string; job_id: string; notify_user_id: string; title: string; payment_ids: string[] | null }>(
        q,
        "select r.id, r.job_id, r.notify_user_id, l.title, r.payload -> 'payment_ids' as payment_ids from app.invoice_issue_requests r join public.payment_links l on l.id::text = r.source ->> 'id' where r.source ->> 'kind' = 'payment_link' and r.source ->> 'id' = $1",
        [l],
      ),
    );
  };

  it("a payment-link request refused finally on its first try tells the link's maker only", async () => {
    const request = await paidLink();
    expect(request.notify_user_id).toBe(owner.id);
    const [ownerBefore, memberBefore] = [await told(owner.id), await told(member.id)];
    const job = await claimOwn(request.job_id);
    expect((await claim(job)).refused).toBeUndefined();
    expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "failed", code: "customer_invalid" });
    await finish(job);
    expect(await told(owner.id)).toBe(ownerBefore + 1);
    expect(await told(member.id)).toBe(memberBefore);
    const body = await asAdmin((q) => one<{ b: string }>(q, "select body as b from public.notifications where organization_id = $1 and user_id = $2 and title = $3 order by created_at desc limit 1", [org, owner.id, TITLE]));
    expect(body.b).toContain(request.title);
  });

  it("a payment-link request the claim refuses (not connected) on its first try tells the owners/admins when the maker left", async () => {
    const request = await paidLink();
    const admin = await addMember(org, owner.id, "admin", "rvw146-admin");
    // the maker is gone: owners and admins are told
    await asAdmin((q) => q("update app.invoice_issue_requests set notify_user_id = $2 where id = $1", [request.id, member.id]));
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    const [ownerBefore, adminBefore] = [await told(owner.id), await told(admin.id)];
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    try {
      const job = await claimOwn(request.job_id);
      expect(await claim(job)).toEqual({ refused: "invoice:not_connected" });
      await finish(job);
    } finally {
      await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
      await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    }
    expect(await told(owner.id)).toBe(ownerBefore + 1);
    expect(await told(admin.id)).toBe(adminBefore + 1);
  });

  it("a payment-link request refused because its payment was cancelled (invoice:payment_changed) tells nobody", async () => {
    const request = await paidLink();
    expect(request.payment_ids?.length).toBeGreaterThan(0);
    const before = await told(owner.id);
    await run(owner, (q) => q("update public.payments set status = 'cancelled', cancel_reason = 'בוטל' where id = $1", [request.payment_ids![0]]));
    const job = await claimOwn(request.job_id);
    expect(await claim(job)).toEqual({ refused: "invoice:payment_changed" });
    await finish(job);
    expect(await told(owner.id)).toBe(before);
  });

  it("a payment-link request of an erased customer tells nobody", async () => {
    const request = await paidLink();
    const before = await told(owner.id);
    await asAdmin((q) => q("update app.invoice_issue_requests set customer_erased_at = now() where id = $1", [request.id]));
    const job = await claimOwn(request.job_id);
    expect(await claim(job)).toEqual({ refused: "customer_erased" });
    await finish(job);
    expect(await told(owner.id)).toBe(before);
  });

  it("a payment-link request ending failed with invoice:order_cancelled tells nobody", async () => {
    // the trigger's condition only: the request is moved into failed with the claim's code directly
    const request = await paidLink();
    const before = await told(owner.id);
    await asAdmin((q) =>
      q("update app.invoice_issue_requests set status = 'failed', error_code = 'invoice:order_cancelled', finished_at = now() where id = $1", [request.id]),
    );
    expect(await told(owner.id)).toBe(before);
    // and the same move with another code does tell (the condition is what keeps it quiet)
    const other = await paidLink();
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', error_code = 'org_not_writable', finished_at = now() where id = $1", [other.id]));
    expect(await told(owner.id)).toBe(before + 1);
  });

  it("a person's own request that fails tells nobody, as before", async () => {
    const before = await told(owner.id);
    const out = await run(owner, async (q) =>
      (
        await one<{ r: { status: string; request_id: string } }>(q, "select public.invoice_issue_begin($1, gen_random_uuid(), 'contact', $2, $3) as r", [
          org,
          contact,
          JSON.stringify({ doc_type: "proforma", prices_include_vat: false, lines: [{ description: "x", quantity: 1, unit_price_agorot: 100, discount_agorot: 0, vat_exempt: false }] }),
        ])
      ).r,
    );
    expect(out.status).toBe("pending");
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_issue_requests where id = $1", [out.request_id]))).j;
    const job = await claimOwn(jobId);
    expect((await claim(job)).refused).toBeUndefined();
    expect(await record(job, { ok: false, code: "customer_invalid", final: true })).toEqual({ status: "failed", code: "customer_invalid" });
    await finish(job);
    expect(await told(owner.id)).toBe(before);
  });
});
