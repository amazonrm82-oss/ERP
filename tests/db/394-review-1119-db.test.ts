import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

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

  it("RVW-128 (review): a request names its customer too: a deal-kind request keeps the sample contact; a quote's request its company", async () => {
    const { pipelineId, stageId } = await asAdmin(async (q) => {
      const p = await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 and deleted_at is null order by position limit 1", [org]);
      const st = await one<{ id: string }>(q, "select id from public.stages where pipeline_id = $1 order by position limit 1", [p.id]);
      return { pipelineId: p.id, stageId: st.id };
    });
    const company = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברת דוגמה', $2) returning id", [org, owner.id])).id);
    const c = await contact("דוגמה ב");
    const d = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, pipeline_id, stage_id, name, owner_id, contact_id) values ($1, $2, $3, 'עסקת דוגמה', $4, $5) returning id", [org, pipelineId, stageId, owner.id, c])).id,
    );
    // the records as sample data (their snapshots are the rows as they are now)
    await asAdmin(async (q) => {
      for (const [type, id] of [["contact", c], ["deal", d], ["company", company]] as const) {
        await q(`insert into app.sample_records (organization_id, ${type}_id, snapshot) values ($1, $2, app.sample_row($1, '${type}', $2))`, [org, id]);
      }
    });
    const untouched = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ u: boolean }>(q, "select app.sample_untouched($1, $2, $3, app.sample_row($1, $2, $3)) as u", [org, type, id])).u);
    const worked = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ w: boolean }>(q, "select app.import_record_worked($1, $2, $3, now() - interval '1 hour', null) as w", [org, type, id])).w);
    expect(await untouched("contact", c)).toBe(true);
    const r = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload) values ($1, gen_random_uuid(), $2, 'fake', $3::jsonb, '{}'::jsonb) returning id",
          [org, owner.id, JSON.stringify({ kind: "deal", id: d, deal_id: d, contact_id: c, company_id: null })],
        )
      ).id,
    );
    expect(await untouched("deal", d)).toBe(false);
    expect(await untouched("contact", c)).toBe(false);
    expect(await worked("contact", c)).toBe(true);
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed' where id = $1", [r]));
    expect(await untouched("contact", c)).toBe(true);
    // a deal-kind request that does not name the contact still keeps it: the sample deal it hangs on is no longer untouched
    const r2 = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload) values ($1, gen_random_uuid(), $2, 'fake', $3::jsonb, '{}'::jsonb) returning id",
          [org, owner.id, JSON.stringify({ kind: "deal", id: d, deal_id: d, contact_id: null, company_id: null })],
        )
      ).id,
    );
    expect(await untouched("contact", c)).toBe(false);
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed' where id = $1", [r2]));
    expect(await untouched("contact", c)).toBe(true);
    // a quote's request names its company as the customer
    expect(await untouched("company", company)).toBe(true);
    expect(await worked("company", company)).toBe(false);
    await asAdmin((q) =>
      q(
        "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload) values ($1, gen_random_uuid(), $2, 'fake', $3::jsonb, '{}'::jsonb)",
        [org, owner.id, JSON.stringify({ kind: "quote", id: randomUUID(), deal_id: null, contact_id: null, company_id: company })],
      ),
    );
    expect(await untouched("company", company)).toBe(false);
    expect(await worked("company", company)).toBe(true);
  });
  it("RVW-121, owner (450) א: purging a contact keeps its paid link detached; a provider refund still starts; the erasure reaches it", async () => {
    const member = await addMember(org, owner.id, "member", "r1119-member");
    const c = await contact("ניקוי");
    const { link, payment } = await paidLink(c, 6000);
    const pending = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 500, current_date + 3, 'fake') returning id", [org, c])).id,
    );
    // the provider's page address, as a real provider would leave it (written past the triggers, as the server's worker)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = 'https://pay.example.test/p/abc' where id = $1", [link]);
      await q("set local session_replication_role = origin");
    });
    await asUser(owner.id, (q) => q("update public.contacts set deleted_at = now() where id = $1", [c]));
    await asUser(owner.id, (q) => q("delete from public.contacts where id = $1", [c]));
    const row = await asAdmin((q) =>
      one<{ contact_id: string | null; former: string | null; gone: boolean; status: string; ppid: string | null; url: string | null }>(
        q,
        "select contact_id, former_contact_id as former, customer_deleted_at is not null as gone, status, provider_payment_id as ppid, hosted_url as url from public.payment_links where id = $1",
        [link],
      ),
    );
    expect(row).toMatchObject({ contact_id: null, former: c, gone: true, status: "paid", url: "https://pay.example.test/p/abc" });
    expect(row.ppid).not.toBeNull();
    // a link that is not paid went with the contact
    expect(await asAdmin(async (q) => (await q("select 1 from public.payment_links where id = $1", [pending])).rowCount)).toBe(0);
    // owners and admins read the detached link; a member does not
    const reads = (u: U) => asUser(u.id, async (q) => (await q("select 1 from public.payment_links where id = $1", [link])).rowCount);
    expect(await reads(owner)).toBe(1);
    expect(await reads(admin)).toBe(1);
    expect(await reads(member)).toBe(0);
    // nobody changes it
    expect(await asUser(owner.id, async (q) => (await q("update public.payment_links set status = 'cancelled' where id = $1 returning id", [link])).rowCount)).toBe(0);
    // a refund through the provider still starts
    const r = await begin(admin, payment, 1000);
    expect(r).toMatchObject({ status: "pending" });
    expect((await asAdmin((q) => one<{ l: string }>(q, "select link_id as l from app.payment_link_refund_requests where id = $1", [r.request_id]))).l).toBe(link);
    const job = await claimJob(r.request_id as string);
    expect(await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_refund_claim($1, $2) as r", [job.id, job.lease])).r)).toMatchObject({
      request_id: r.request_id,
      amount_agorot: 1000,
    });
    await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [job.id, job.lease]));
    // the erasure of the purged contact empties the page address and erases the link's history
    expect(await asAdmin(async (q) => (await q("select 1 from public.audit_log where entity_type = 'payment_links' and entity_id = $1 and changes <> '{\"erased\": true}'::jsonb", [link])).rowCount)).toBeGreaterThan(0);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, c]));
    expect((await asAdmin((q) => one<{ url: string | null }>(q, "select hosted_url as url from public.payment_links where id = $1", [link]))).url).toBeNull();
    expect(await asAdmin(async (q) => (await q("select 1 from public.audit_log where entity_type = 'payment_links' and entity_id = $1 and changes <> '{\"erased\": true}'::jsonb", [link])).rowCount)).toBe(0);
  });

  it("RVW-121 (review): the detach and erase branches pass only from inside a trigger", async () => {
    const c = await contact("עומק");
    const { link } = await paidLink(c, 700);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = 'https://pay.example.test/p/depth' where id = $1", [link]);
      await q("set local session_replication_role = origin");
    });
    for (const [mode, sql] of [
      ["detach", "update public.payment_links set contact_id = null, former_contact_id = contact_id, customer_deleted_at = now() where id = $1"],
      ["erase", "update public.payment_links set hosted_url = null where id = $1"],
    ] as const) {
      const e = await pgError(
        asAdmin(async (q) => {
          await q("select set_config('app.payment_link_server', $1, true)", [mode]);
          await q(sql, [link]);
        }),
      );
      expect(e.hint, mode).toBe("payment_link:frozen");
    }
  });

  it("RVW-121: a request and a webhook event name their link through a composite FK that is set null", async () => {
    const fks = await asAdmin(async (q) =>
      (
        await q<{ name: string; del: string }>(
          "select conname as name, confdeltype::text as del from pg_constraint where conname in ('payment_link_refund_requests_link_fk', 'payment_webhook_events_link_fk') and convalidated order by 1",
        )
      ).rows,
    );
    expect(fks).toEqual([
      { name: "payment_link_refund_requests_link_fk", del: "n" },
      { name: "payment_webhook_events_link_fk", del: "n" },
    ]);
  });
});

describe("RVW-124, owner (452) ב: caps on new invoice issue requests", () => {
  let owner: U, admin: U, staff: U, support: U;
  let org: string;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const lines = [{ description: "ייעוץ", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }];
  const begin = (u: U, contactId: string, key = randomUUID()) =>
    asUser(u.id, async (q) =>
      (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_begin($1, $2, 'contact', $3, $4) as r", [org, key, contactId, JSON.stringify({ doc_type: "receipt", lines })])).r,
    );
  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };
  let person: string;
  // a request that is no longer pending, so the next begin is not a reload of it
  const settle = () => asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed' where organization_id = $1 and status = 'pending'", [org]));
  const setCaps = (daily: number | null, hourly: number | null) =>
    asAdmin((q) =>
      q(
        "insert into app.invoice_issue_caps (organization_id, daily_cap, hourly_cap) values ($1, $2, $3) on conflict (organization_id) do update set daily_cap = excluded.daily_cap, hourly_cap = excluded.hourly_cap",
        [org, daily, hourly],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("cap-owner");
    org = await createOrg(owner.id, "עסק המכסות");
    admin = await addMember(org, owner.id, "admin", "cap-admin");
    staff = await createUser("cap-platform-owner");
    support = await createUser("cap-platform-support");
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = excluded.role", [staff.id]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]);
      await q("update public.subscriptions set feature_overrides = '{\"documents\": true}' where organization_id = $1", [org]);
      await q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value");
    });
    await asUser(owner.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    person = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'דנה', 'לוי', $2) returning id", [org, owner.id])).id,
    );
  });
  afterAll(() => asAdmin((q) => q("delete from app.platform_staff where user_id = any($1::uuid[])", [[staff.id, support.id]])));

  it("the defaults are 30 per person an hour and 200 per business a day", async () => {
    expect(await asAdmin(async (q) => one<{ h: number; d: number }>(q, "select hourly as h, daily as d from app.invoice_issue_caps_of($1)", [org]))).toEqual({ h: 30, d: 200 });
  });

  it("the person's hourly cap; a repeated key and a reload never count; another person still opens", async () => {
    await setCaps(null, 2);
    const key = randomUUID();
    expect((await begin(admin, person, key)).status).toBe("pending");
    // the same key again, and a reload of the pending request: the same request, not counted
    expect((await begin(admin, person, key)).status).toBe("pending");
    expect((await begin(admin, person)).reused).toBe(true);
    await settle();
    expect((await begin(admin, person)).status).toBe("pending");
    await settle();
    expect(await hint(begin(admin, person))).toBe("invoice_issue:rate");
    // the same key as a counted request still answers it
    expect((await begin(admin, person, key)).status).toBe("failed");
    expect((await begin(owner, person)).status).toBe("pending");
    await settle();
    // an hour later the person opens again
    await asAdmin((q) => q("update app.invoice_issue_requests set created_at = now() - interval '61 minutes' where organization_id = $1 and requested_by = $2", [org, admin.id]));
    expect((await begin(admin, person)).status).toBe("pending");
    await settle();
  });

  it("the business's daily cap, counted from the start of its day; a credit request counts in the same caps", async () => {
    await asAdmin((q) => q("update app.invoice_issue_requests set created_at = now() - interval '2 days' where organization_id = $1", [org]));
    await setCaps(2, null);
    expect((await begin(admin, person)).status).toBe("pending");
    await settle();
    expect((await begin(owner, person)).status).toBe("pending");
    await settle();
    expect(await hint(begin(admin, person))).toBe("invoice_issue:daily");
    const credit = await pgError(
      asUser(owner.id, (q) => q("select public.invoice_credit_begin($1, gen_random_uuid(), gen_random_uuid(), '{\"reason\": \"x\"}'::jsonb)", [org])),
    );
    // the credit's own checks run first (an unknown original); the cap is judged right before a new request is written
    expect(credit.hint).toBe("invoice_credit:original");
    const src = await asAdmin(async (q) => (await one<{ s: string }>(q, "select prosrc as s from pg_proc where oid = 'app.invoice_credit_open(uuid, uuid, uuid, jsonb)'::regprocedure")).s);
    expect(src.indexOf("app.invoice_issue_cap_take(p_org)")).toBeGreaterThan(0);
    expect(src.indexOf("app.invoice_issue_cap_take(p_org)")).toBeLessThan(src.indexOf("insert into app.invoice_issue_requests"));
    await setCaps(null, null);
    expect((await begin(admin, person)).status).toBe("pending");
    await settle();
  });

  it("the platform owner sets a business's caps at aal2, logged with numbers only; staff read them; nobody else", async () => {
    expect((await pgError(asUser(staff.id, (q) => q("select public.platform_set_invoice_issue_cap($1, 500, 40)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_set_invoice_issue_cap($1, 500, 40)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.platform_set_invoice_issue_cap($1, 500, 40)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_invoice_issue_cap($1, 0, null)", [org])))).hint).toBe("invoice_issue_cap:range");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_invoice_issue_cap($1, null, 10001)", [org])))).hint).toBe("invoice_issue_cap:range");
    const set = await asMfaUser(staff.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.platform_set_invoice_issue_cap($1, 500, 40) as r", [org])).r);
    expect(set).toMatchObject({ daily: 500, hourly: 40, daily_override: 500, hourly_override: 40, daily_default: 200, hourly_default: 30 });
    const read = await asMfaUser(support.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.platform_invoice_issue_cap($1) as r", [org])).r);
    expect(read).toMatchObject({ daily: 500, hourly: 40 });
    expect((await pgError(asUser(support.id, (q) => q("select public.platform_invoice_issue_cap($1)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.platform_invoice_issue_cap($1)", [org])))).code).toBe("42501");
    const logged = await asAdmin(async (q) =>
      (await q<{ details: unknown }>("select details from app.platform_log where action = 'invoice_issue.cap' and organization_id = $1 order by created_at desc limit 1", [org])).rows[0],
    );
    expect(logged.details).toEqual({ daily: 500, hourly: 40 });
    // back to the defaults (null)
    // both caps are always given: a call that leaves one out does not exist (no default resets an override by omission)
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_invoice_issue_cap($1, null)", [org])))).code).toBe("42883");
    await asMfaUser(staff.id, (q) => q("select public.platform_set_invoice_issue_cap($1, null, null)", [org]));
    expect(await asAdmin(async (q) => one<{ h: number; d: number }>(q, "select hourly as h, daily as d from app.invoice_issue_caps_of($1)", [org]))).toEqual({ h: 30, d: 200 });
    // the table is in schema app, RLS on, no grants
    const t = await asAdmin(async (q) => one<{ rls: boolean; grants: number }>(q, "select c.relrowsecurity as rls, (select count(*)::int from information_schema.role_table_grants g where g.table_schema = 'app' and g.table_name = 'invoice_issue_caps' and g.grantee in ('anon', 'authenticated', 'service_role')) as grants from pg_class c where c.oid = 'app.invoice_issue_caps'::regclass"));
    expect(t).toEqual({ rls: true, grants: 0 });
  });
});
