import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * SUB-02 (owner (352) ב, the rest): each recurring billing cycle also opens an issue request for the business's chosen
 * document through the person's own path (app.invoice_issue_open), once per cycle, only with the setting on, the keys and a
 * usable provider; the recorded document becomes the cycle's record.
 */
describe("a document for each recurring billing cycle (SUB-02)", () => {
  let owner: U, member: U;
  let org: string;
  let contact: string;
  let zone: string;
  const FEATURES = { recurring_billing: true, products: true, documents: true, payments: true, discounts: true, orders: true, granular_permissions: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: zone });

  const setting = (value: string) =>
    run(owner, (q) => q("update public.org_document_settings set recurring_cycle_document = $2 where organization_id = $1", [org, value]));
  const billing = async (values: { contact?: string | null; company?: string | null; name?: string } = {}) => {
    const id = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, company_id, name, cycle, start_date, billing_day) values ($1, $2, $3, $4, 'monthly', $5, 5) returning id",
          [org, values.contact === undefined ? contact : values.contact, values.company ?? null, values.name ?? "ריטיינר", today()],
        )
      ).id,
    );
    await run(owner, (q) =>
      q("insert into public.recurring_billing_lines (organization_id, billing_id, description, quantity, unit_price_agorot, discount_bp) values ($1, $2, 'דמי ניהול', 3, 3333, 1250)", [org, id]),
    );
    await run(owner, (q) => q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שירות', 5000)", [org, id]));
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
    return id;
  };
  const cycleOf = (id: string) =>
    asAdmin((q) => one<{ id: string; task_id: string; net_agorot: string; vat_agorot: string; total_agorot: string; status: string; accounting_document_id: string | null }>(
      q, "select id, task_id, net_agorot, vat_agorot, total_agorot, status, accounting_document_id from public.recurring_billing_cycles where billing_id = $1", [id]));
  const requestsOf = (cycle: string) =>
    asAdmin(async (q) => (await q<{ id: string; requested_by: string | null; requested_by_server: string | null; notify_user_id: string | null; payload: Record<string, unknown>; job_id: string; status: string }>(
      "select id, requested_by, requested_by_server, notify_user_id, payload, job_id, status from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle])).rows);
  const events = (id: string) =>
    asAdmin(async (q) => (await q<{ kind: string }>("select kind from public.recurring_billing_events where billing_id = $1 order by created_at, kind", [id])).rows.map((r) => r.kind));
  const runJob = () => asAdmin((q) => q("select app.run_recurring_billings($1)", [[org]]));

  beforeAll(async () => {
    const zones = ["Asia/Jerusalem", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland"];
    zone = zones.find((z) => {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hour12: false }).format(new Date()));
      return hour >= 9 && hour <= 22;
    })!;
    owner = await createUser("sub02-owner");
    org = await createOrg(owner.id, "עסק המנויים והמסמכים");
    member = await addMember(org, owner.id, "member", "sub02-member");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]);
      await q("update public.organizations set timezone = $2 where id = $1", [org, zone]);
      await q("update app.settings set value = 'on' where key = 'invoice_provider_fake'");
    });
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    contact = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'מנוי', 'קבוע', $2) returning id", [org, member.id])).id,
    );
  });

  it("is off by default: a cycle makes its task and order only, as before", async () => {
    expect(await asAdmin(async (q) => (await one<{ v: string }>(q, "select recurring_cycle_document as v from public.org_document_settings where organization_id = $1", [org])).v)).toBe("none");
    const id = await billing();
    await runJob();
    const cycle = await cycleOf(id);
    expect(cycle).toBeDefined();
    expect(await requestsOf(cycle.id)).toHaveLength(0);
    expect(await events(id)).not.toContain("document_requested");
    const task = await asAdmin((q) => one<{ description: string }>(q, "select description from public.tasks where id = $1", [cycle.task_id]));
    expect(task.description).toContain("להפיק מסמך ללקוח במערכת החשבונות");
  });

  it("only owners and admins change the setting, to a closed list", async () => {
    expect(await run(member, async (q) => (await q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org])).rowCount)).toBe(0);
    await expect(setting("tax_invoice_receipt")).rejects.toThrow();
  });

  it("opens one request per cycle through the person's path, totals by the database, and links the recorded document", async () => {
    await setting("tax_invoice");
    const id = await billing();
    await runJob();
    const cycle = await cycleOf(id);
    const requests = await requestsOf(cycle.id);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    // the server's request: no person is its actor; the rep (the contact's owner) is only the person to tell
    expect(request).toMatchObject({ requested_by: null, requested_by_server: "recurring_cycle", notify_user_id: member.id });
    expect(request.status).toBe("pending");
    const payload = request.payload as { doc_type: string; totals: Record<string, number>; lines: unknown[]; delivery: string };
    expect(payload.doc_type).toBe("tax_invoice");
    expect(payload.lines).toHaveLength(2);
    // the same totals as the cycle (made today, at today's rate)
    expect(Number(payload.totals.net_agorot)).toBe(Number(cycle.net_agorot));
    expect(Number(payload.totals.total_agorot)).toBe(Number(cycle.total_agorot));
    expect(payload.delivery).toBe("system");
    expect(await asAdmin((q) => count(q, "select 1 from app.jobs where id = $1 and kind = 'invoice.issue'", [request.job_id]))).toBe(1);
    expect(await events(id)).toContain("document_requested");
    const task = await asAdmin((q) => one<{ description: string }>(q, "select description from public.tasks where id = $1", [cycle.task_id]));
    expect(task.description).toContain("יופק דרך ספק החשבוניות");

    // once per cycle: asked again, the cycle's key answers the same request
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.recurring_cycle_issue_document($1, $2, $3) as r", [org, cycle.id, member.id])).r)).toBe("requested");
    expect(await requestsOf(cycle.id)).toHaveLength(1);
    // no claims are ever set for it, and the server's mark is cleared after the call
    expect(
      await asAdmin(async (q) => {
        await q("select app.recurring_cycle_issue_document($1, $2, $3)", [org, cycle.id, member.id]);
        return (await one<{ u: string | null; m: string | null }>(q, "select auth.uid() as u, nullif(current_setting('app.invoice_issue_server', true), '') as m"));
      }),
    ).toEqual({ u: null, m: null });

    // the worker issues it: the document is recorded and becomes the cycle's record (the task closes with it)
    const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    const job = jobs.find((j) => j.id === request.job_id)!;
    for (const other of jobs.filter((j) => j.id !== request.job_id)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const claim = await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
    expect(claim.refused).toBeUndefined();
    const recorded = await asService(async (q) =>
      (await one<{ r: { status: string; document_id: string } }>(q, "select public.invoice_issue_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify({ ok: true, provider_document_id: "sub02_doc_1", number: "70001" })])).r,
    );
    expect(recorded.status).toBe("issued");
    // recorded as the server: no maker on the document, none named in its audit
    expect(await asAdmin((q) => one<{ created_by: string | null }>(q, "select created_by from public.accounting_documents where id = $1", [recorded.document_id]))).toEqual({ created_by: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_id = $1 and actor_id is not null", [recorded.document_id]))).toBe(0);
    await asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
    const after = await cycleOf(id);
    expect(after).toMatchObject({ status: "documented", accounting_document_id: recorded.document_id });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.tasks where id = $1", [cycle.task_id])).s)).toBe("done");
  });

  it("a server request's notices go to the person it names", async () => {
    const id = await billing();
    await runJob();
    const [request] = await requestsOf((await cycleOf(id)).id);
    const told = () =>
      asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'בדקו בקשת הפקה אצל ספק החשבוניות'", [org, member.id]));
    const before = await told();
    await asAdmin((q) => q("select app.invoice_issue_late_notice(r, null, 'check_provider') from app.invoice_issue_requests r where r.id = $1", [request.id]));
    expect(await told()).toBe(before + 1);
  });

  it("server requests have their own caps: 40 cycles on one day all get a request, and the staff's daily cap is untouched", async () => {
    // the staff's daily cap at 1: the server's requests neither use it nor are stopped by it
    await asAdmin((q) => q("insert into app.invoice_issue_caps (organization_id, daily_cap, hourly_cap) values ($1, 1, null) on conflict (organization_id) do update set daily_cap = 1, hourly_cap = null", [org]));
    try {
      const ids: string[] = [];
      for (let i = 0; i < 40; i++) ids.push(await billing({ name: `מנוי ${i}` }));
      await runJob();
      for (const id of ids) {
        expect(await requestsOf((await cycleOf(id)).id), id).toHaveLength(1);
      }
      expect(
        await asAdmin((q) =>
          one<{ d: number; h: number; pd: number; ph: number }>(
            q,
            "select app.invoice_issue_server_daily_cap('recurring_cycle') as d, app.invoice_issue_server_hourly_cap('recurring_cycle') as h, app.invoice_issue_server_daily_cap('payment_link') as pd, app.invoice_issue_server_hourly_cap('payment_link') as ph",
          ),
        ),
      ).toEqual({ d: 1500, h: 600, pd: 500, ph: 200 });
      // a person may still issue today (the staff's daily count leaves the server's requests out)
      const out = await run(owner, async (q) =>
        (await one<{ r: { status: string } }>(q, "select public.invoice_issue_begin($1, gen_random_uuid(), 'contact', $2, $3) as r", [org, contact, JSON.stringify({ doc_type: "proforma", prices_include_vat: false, lines: [{ description: "x", quantity: 1, unit_price_agorot: 100, discount_agorot: 0, vat_exempt: false }] })])).r,
      );
      expect(out.status).toBe("pending");
    } finally {
      await asAdmin((q) => q("update app.invoice_issue_caps set hourly_cap = null, daily_cap = null where organization_id = $1", [org]));
    }
  });

  it("the claim refuses a cycle's request that no longer stands, before the provider is asked", async () => {
    const claimFor = async (request: { id: string; job_id: string }) => {
      const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
      for (const other of jobs.filter((j) => j.id !== request.job_id)) {
        await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
      }
      const job = jobs.find((j) => j.id === request.job_id)!;
      const claim = await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
      await asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
      return claim;
    };
    const fresh = async () => {
      const id = await billing();
      await runJob();
      const [request] = await requestsOf((await cycleOf(id)).id);
      return { id, request };
    };
    // the billing paused
    const a = await fresh();
    await run(owner, (q) => q("update public.recurring_billings set status = 'paused' where id = $1", [a.id]));
    expect(await claimFor(a.request)).toEqual({ refused: "recurring_cycle:closed" });
    expect((await requestsOf((await cycleOf(a.id)).id))[0].status).toBe("failed");
    // the cycle skipped by hand
    const b = await fresh();
    await run(owner, (q) => q("update public.recurring_billing_cycles set status = 'skipped' where billing_id = $1", [b.id]));
    expect(await claimFor(b.request)).toEqual({ refused: "recurring_cycle:closed" });
    // the business switched the setting off
    const c = await fresh();
    await setting("none");
    try {
      expect(await claimFor(c.request)).toEqual({ refused: "recurring_cycle:closed" });
    } finally {
      await setting("tax_invoice");
    }
    // the business lost the recurring_billing key
    const d = await fresh();
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, recurring_billing: false })]));
    try {
      expect(await claimFor(d.request)).toEqual({ refused: "recurring_cycle:closed" });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    }
  });

  it("the server's entry point: no role may run it, a session is refused, a person never sees its mark", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const fn of ["app.invoice_issue_open_server(uuid, uuid, jsonb, jsonb, text, uuid)", "app.invoice_issue_server_marker(uuid, uuid)", "app.invoice_issue_cap_take_server(uuid, text)"]) {
        expect(await asAdmin(async (q) => (await one<{ ok: boolean }>(q, `select has_function_privilege($1, '${fn}', 'execute') as ok`, [role])).ok), `${role} ${fn}`).toBe(false);
      }
    }
    const cycle = (await asAdmin((q) => q<{ id: string }>("select c.id from public.recurring_billing_cycles c where c.organization_id = $1 limit 1", [org]))).rows[0].id;
    const key = "11111111-2222-4333-8444-555555555555";
    // with a session set, the entry point refuses, and the mark set by hand is ignored: the person's own rules apply
    const refused = await asAdmin(async (q) => {
      await q("select set_config('request.jwt.claim.sub', $1, true)", [member.id]);
      try {
        await q("savepoint s");
        await q("select app.invoice_issue_open_server($1, $2, '{}'::jsonb, '{}'::jsonb, 'recurring_cycle', null)", [org, key]);
        return null;
      } catch (e) {
        await q("rollback to savepoint s");
        return (e as { code?: string }).code;
      }
    });
    expect(refused).toBe("42501");
    const marked = await asAdmin(async (q) => {
      await q("select set_config('app.invoice_issue_server', $1, true)", [JSON.stringify({ org, key, kind: "recurring_cycle" })]);
      await q("select set_config('request.jwt.claim.sub', $1, true)", [member.id]);
      return (await one<{ m: unknown }>(q, "select app.invoice_issue_server_marker($1, $2) as m", [org, key])).m;
    });
    expect(marked).toBeNull();
    expect(cycle).toBeTruthy();
  });

  it("asks nothing without a usable provider, the documents key, or a writable business", async () => {
    // disconnected
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    try {
      const id = await billing();
      await runJob();
      expect(await requestsOf((await cycleOf(id)).id)).toHaveLength(0);
    } finally {
      await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    }
    // no documents key
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, documents: false })]));
    try {
      const id = await billing();
      await runJob();
      expect(await requestsOf((await cycleOf(id)).id)).toHaveLength(0);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    }
    // a business that cannot write (the job itself skips it; the step judges it again)
    const id = await billing();
    await runJob();
    const cycle = await cycleOf(id);
    const before = (await requestsOf(cycle.id)).length;
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      const fresh = await asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date - 400, current_date - 370, 1, 0, 1) returning id", [org, id])).id,
      );
      expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.recurring_cycle_issue_document($1, $2, null) as r", [org, fresh])).r)).toBe("unavailable");
      expect(await requestsOf(fresh)).toHaveLength(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    expect((await requestsOf(cycle.id)).length).toBe(before);
  });

  it("a request that cannot be opened leaves the cycle, records why, and the run sends one summary notice", async () => {
    // a company customer without a tax id or address: the customer block is missing details
    const company = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה בלי פרטים', $2) returning id", [org, member.id])).id);
    const id = await billing({ contact: null, company, name: "חיוב חברה" });
    const second = await billing({ contact: null, company, name: "חיוב חברה 2" });
    const summaries = () =>
      asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'לא נפתחו בקשות להפקת מסמכים למחזורי חיוב'", [org, owner.id]));
    const before = await summaries();
    await runJob();
    for (const b of [id, second]) {
      const cycle = await cycleOf(b);
      expect(cycle.task_id).not.toBeNull();
      expect(await requestsOf(cycle.id)).toHaveLength(0);
      expect(await events(b)).toContain("document_not_made");
    }
    // one summary for the run, counting both; nothing per billing
    expect(await summaries()).toBe(before + 1);
    expect(
      await asAdmin(async (q) => (await one<{ body: string }>(q, "select body from public.notifications where organization_id = $1 and user_id = $2 and title = 'לא נפתחו בקשות להפקת מסמכים למחזורי חיוב' order by created_at desc limit 1", [org, owner.id])).body),
    ).toContain("ל-2 מחזורים");
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like '%חיוב חברה%'", [org]))).toBe(0);
  });

  it("a lock not taken in the job leaves nothing behind and is not counted as the billing's failure", async () => {
    const id = await billing({ name: "חיוב עם נעילה" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = asAdmin(async (q) => {
      await q("select pg_advisory_xact_lock(hashtextextended('invoice_issue_cap:' || $1::text || ':recurring_cycle', 0))", [org]);
      locked();
      await held;
    });
    await lockTaken;
    try {
      await asAdmin(async (q) => {
        await q("set local lock_timeout = '200ms'");
        await q("select app.run_recurring_billings($1)", [[org]]);
      });
    } finally {
      release();
      await holder;
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles where billing_id = $1", [id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.recurring_billing_failures where billing_id = $1 and failures > 0", [id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like '%חיוב עם נעילה%'", [org]))).toBe(0);
    // the next run makes it, with its request
    await runJob();
    expect(await requestsOf((await cycleOf(id)).id)).toHaveLength(1);
  });

  it("a cap refusal waits for the sweep, which opens the request once, or gives up after 30 tries", async () => {
    // the recurring bucket full for this hour (inert rows: failed, no job)
    await asAdmin((q) =>
      q(
        "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, requested_by_server, provider, source, payload, status) select $1, gen_random_uuid(), null, 'recurring_cycle', 'fake', '{}'::jsonb, '{}'::jsonb, 'failed' from generate_series(1, app.invoice_issue_server_hourly_cap('recurring_cycle'))",
        [org],
      ),
    );
    const id = await billing({ name: "חיוב במכסה" });
    const late = await billing({ name: "חיוב שמוותר" });
    await runJob();
    const cycle = await cycleOf(id);
    const lateCycle = await cycleOf(late);
    expect(await requestsOf(cycle.id)).toHaveLength(0);
    expect(await events(id)).not.toContain("document_not_made");
    const waiting = (c: string) => asAdmin((q) => one<{ done: boolean; outcome: string | null }>(q, "select done_at is not null as done, outcome from app.recurring_cycle_document_retries where cycle_id = $1", [c]));
    expect(await waiting(cycle.id)).toEqual({ done: false, outcome: null });
    // still capped at its 30th try: given up, with its history, its task and one summary
    const summaries = () =>
      asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'לא נפתחו בקשות להפקת מסמכים למחזורי חיוב'", [org, owner.id]));
    const before = await summaries();
    await asAdmin((q) => q("update app.recurring_cycle_document_retries set tries = 29, next_at = now() - interval '1 minute' where cycle_id = $1", [lateCycle.id]));
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await waiting(lateCycle.id)).toEqual({ done: true, outcome: "gave_up" });
    expect(await events(late)).toContain("document_not_made");
    expect(await summaries()).toBe(before + 1);
    expect((await asAdmin((q) => one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [lateCycle.task_id]))).d).toContain("יש להפיק אותו ידנית");
    expect(await requestsOf(lateCycle.id)).toHaveLength(0);
    // the hour passes (the filler rows move back), the row is due: the sweep asks again
    await asAdmin((q) => q("update app.invoice_issue_requests set created_at = now() - interval '2 days' where organization_id = $1 and source = '{}'::jsonb", [org]));
    await asAdmin((q) => q("update app.recurring_cycle_document_retries set next_at = now() - interval '1 minute' where cycle_id = $1", [cycle.id]));
    await asAdmin((q) => q("select app.retry_server_documents()"));
    expect(await waiting(cycle.id)).toEqual({ done: true, outcome: "requested" });
    expect(await requestsOf(cycle.id)).toHaveLength(1);
    expect(await events(id)).toContain("document_requested");
    // a business that cannot write for now keeps a waiting cycle waiting; a cancelled one ends it
    const third = await billing({ name: "חיוב שממתין" });
    await runJob();
    const thirdCycle = await cycleOf(third);
    await asAdmin((q) => q("insert into app.recurring_cycle_document_retries (organization_id, cycle_id, billing_id, next_at) values ($1, $2, $3, now() - interval '1 minute') on conflict (organization_id, cycle_id) do nothing", [org, thirdCycle.id, third]));
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      await asAdmin((q) => q("select app.retry_server_documents()"));
      expect(await waiting(thirdCycle.id)).toEqual({ done: false, outcome: null });
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("a company's billing with no contact is linked to the document of its deal", async () => {
    const company = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id, tax_id, billing_address) values ($1, 'חברת הדיל', $2, '000000026', 'הרצל 1, תל אביב') returning id", [org, member.id])).id,
    );
    const deal = await run(owner, async (q) => {
      const pipe = await one<{ p: string; open: string }>(
        q,
        "select p.id as p, (select s.id from public.stages s where s.pipeline_id = p.id and s.kind = 'open' order by s.position limit 1) as open from public.pipelines p where p.organization_id = $1 and p.is_default",
        [org],
      );
      return (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, company_id, owner_id) values ($1, 'עסקת מנוי', $2, $3, $4, $5) returning id", [org, pipe.p, pipe.open, company, member.id])).id;
    });
    const id = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, company_id, deal_id, name, cycle, start_date, billing_day) values ($1, null, $2, $3, 'חיוב העסקה', 'monthly', $4, 5) returning id",
          [org, company, deal, today()],
        )
      ).id,
    );
    await run(owner, (q) => q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שירות', 5000)", [org, id]));
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
    await runJob();
    const cycle = await cycleOf(id);
    const [request] = await requestsOf(cycle.id);
    expect(request).toBeDefined();
    const jobs = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    for (const other of jobs.filter((j) => j.id !== request.job_id)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = jobs.find((j) => j.id === request.job_id)!;
    expect((await asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r)).refused).toBeUndefined();
    const recorded = await asService(async (q) =>
      (await one<{ r: { status: string; document_id: string } }>(q, "select public.invoice_issue_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify({ ok: true, provider_document_id: "sub02_deal_1", number: "70100" })])).r,
    );
    await asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
    expect(recorded.status).toBe("issued");
    expect(await asAdmin((q) => one<{ deal_id: string; contact_id: string | null }>(q, "select deal_id, contact_id from public.accounting_documents where id = $1", [recorded.document_id]))).toEqual({ deal_id: deal, contact_id: null });
    expect(await cycleOf(id)).toMatchObject({ status: "documented", accounting_document_id: recorded.document_id });
  });
});
