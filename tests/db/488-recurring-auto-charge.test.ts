import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * SUB-06..SUB-09 (owner (780) א, under BIL-02..07's conditions): a recurring billing charged automatically through the
 * business's clearing provider (fake only, app.settings recurring_charge_fake), the provider's hosted card page (SUB-07: only
 * the token's bound ciphertext, the last 4 digits and the expiry are kept), retries on days 1, 3 and 7 with the owners' notice
 * and the rep's collection task (SUB-08), and the notices before a commitment ends, a yearly renewal and a card's expiry
 * (SUB-09). Never a double charge: the charge row's id is the idempotency key, a try that may have reached the provider ends
 * `unrecorded` and is closed by hand by owners and admins only.
 */

// Hard rule 5: the worker's and the webhook's path, pinned by md5(pg_get_functiondef) without carriage returns; a change
// needs a fresh independent review.
const PINS: Record<string, string> = {
  "app.recurring_charge_end": "737e47d82da393a63f73e35c3429f71f",
  "app.recurring_charge_failure": "46380c1537c221abac6dd029925b140a",
  "app.recurring_charge_job_row": "98095ee5b6b36633dc6639c984734e6c",
  "app.recurring_charge_job_setup": "4c83885eb70b2b04a03814c717d63961",
  "app.recurring_charge_live_job": "6c2c09a19f69715bcb262f79c546d135",
  "app.recurring_charge_open": "40abc7fbdc0522302accc7871ff9cbda",
  "app.recurring_charge_our_code": "cf0b0fe810a11c12eed8b4c736ef2699",
  "app.recurring_charge_page_keep": "4dcab461e8a3a659e344429829afa138",
  "app.recurring_charge_page_ok": "204fae86d5dd48a6855a114bd7eeda38",
  "app.recurring_charge_page_open": "d637728a150098eb5638d9bb5ea21822",
  "app.recurring_charge_paid": "7e8f7461e8616c63f1f7b0378e736df1",
  "app.recurring_charge_provider_usable": "6993880a0d776232285db340008f834c",
  "app.recurring_token_bound": "0c9288979e0ace1b3230b2506ad06500",
  "public.recurring_charge_claim": "04c6428868cc20fa0d1257f8391ee191",
  "public.recurring_charge_record": "be1690ace1542dd828e464e05e6bf69b",
  "public.recurring_charge_webhook": "5ede4d5f6715af852e4d320c3f7eb05f",
};

const SECRET = "recurring-test-binding-secret-0123456789";
const CIPHER = "ps1.1.AAAAAAAAAAAAAAAA.QUJDREVGR0g.BBBBBBBBBBBBBBBBBBBBBB";

describe("automatic charge of recurring billings (SUB-06..SUB-09)", () => {
  let owner: U, admin: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let contact: string;
  let zone: string;
  let priorSecret: string | null = null;
  const FEATURES = { recurring_billing: true, recurring_auto_charge: true, payments: true, products: true, documents: true, orders: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: zone });
  const addDays = (day: string, n: number) => {
    const d = new Date(`${day}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  const billing = async (values: { amount?: number; commitment?: number; cycle?: string } = {}) => {
    const id = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day, commitment_months, prices_include_vat) values ($1, $2, 'מנוי חודשי', $3, $4, 5, $5, true) returning id",
          [org, contact, values.cycle ?? "monthly", today(), values.commitment ?? 0],
        )
      ).id,
    );
    await asUser(owner.id, (q) =>
      q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot, vat_exempt) values ($1, $2, 'דמי מנוי', $3, true)", [org, id, values.amount ?? 10_000]),
    );
    return id;
  };
  const due = (id: string) =>
    asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
  const runJob = () => asAdmin((q) => q("select app.run_recurring_billings($1)", [[org]]));
  const bind = (setup: string, last4 = "4242", month = 12, year = 2035) =>
    asAdmin(async (q) =>
      (
        await one<{ b: string }>(
          q,
          "select encode(extensions.hmac(convert_to($1, 'UTF8'), convert_to($2, 'UTF8'), 'sha256'), 'hex') as b",
          [`mexuz-recurring-token|${setup}|${CIPHER}|${last4}|${month}|${year}`, SECRET],
        )
      ).b,
    );
  const webhook = (event: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  /** a live lease of a job, as the worker holds it after claim_jobs (attempts = the try) */
  const lease = (job: string, attempts = 1) =>
    asAdmin(async (q) =>
      (
        await one<{ lease_id: string }>(
          q,
          "update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '5 minutes', attempts = $2 where id = $1 returning lease_id",
          [job, attempts],
        )
      ).lease_id,
    );
  const claim = (job: string, leaseId: string) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.recurring_charge_claim($1, $2) as r", [job, leaseId])).r);
  const record = (job: string, leaseId: string, result: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.recurring_charge_record($1, $2, $3) as r", [job, leaseId, JSON.stringify(result)])).r);
  const charges = (id: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; attempt: number; status: string; job_id: string; run_on: string; payment_id: string | null; task_id: string | null; error_code: string | null; amount_agorot: string }>(
          "select id, attempt, status, job_id, to_char(run_on, 'YYYY-MM-DD') as run_on, payment_id, task_id, error_code, amount_agorot from public.recurring_charges where billing_id = $1 order by attempt",
          [id],
        )
      ).rows,
    );
  const notices = (title: string) =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = $2", [org, title]));

  /** a person asks for the hosted card page; the worker makes it; the customer saves a card (a signed, bound webhook) */
  const saveCard = async (id: string, opts: { last4?: string; month?: number; year?: number } = {}) => {
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    const job = await asAdmin(async (q) => (await one<{ job_id: string }>(q, "select job_id from app.recurring_charge_setups where id = $1", [setup])).job_id);
    const l = await lease(job);
    expect(await claim(job, l)).toMatchObject({ mode: "page", setup_id: setup });
    expect(await record(job, l, { mode: "page", setup_id: setup, ok: true, provider_page_id: `fake_tokpage_${setup}`, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` })).toEqual({ status: "page_ready" });
    const last4 = opts.last4 ?? "4242";
    const month = opts.month ?? 12;
    const year = opts.year ?? 2035;
    const answer = await webhook({
      event_id: `ev_${setup}`,
      type: "token.saved",
      reference: setup,
      token: { ciphertext: CIPHER, last4, exp_month: month, exp_year: year, binding: await bind(setup, last4, month, year) },
    });
    expect(answer.status).toBe("recorded");
    return setup;
  };

  beforeAll(async () => {
    const zones = ["Asia/Jerusalem", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland"];
    zone = zones.find((z) => {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hour12: false }).format(new Date()));
      return hour >= 9 && hour <= 21;
    })!;
    owner = await createUser("sub06-owner");
    org = await createOrg(owner.id, "עסק החיובים האוטומטיים");
    admin = await addMember(org, owner.id, "admin", "sub06-admin");
    manager = await addMember(org, owner.id, "manager", "sub06-manager");
    member = await addMember(org, owner.id, "member", "sub06-member");
    outsider = await createUser("sub06-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify(FEATURES)]);
      await q("update public.organizations set timezone = $2 where id = $1", [org, zone]);
      await q("insert into app.settings (key, value) values ('recurring_charge_fake', 'on') on conflict (key) do update set value = excluded.value");
      priorSecret = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_method_signing_secret'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_method_signing_secret', $1) on conflict (key) do update set value = excluded.value", [SECRET]);
    });
    await asUser(owner.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    contact = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, owner_id) values ($1, 'מנויה', 'קבועה', $2) returning id", [org, member.id])).id,
    );
  });

  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.settings where key = 'recurring_charge_fake'");
      if (priorSecret === null) await q("delete from app.settings where key = 'billing_method_signing_secret'");
      else await q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [priorSecret]);
    });
  });

  it("the worker's and the webhook's functions are pinned, service_role only", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string; service: boolean; authenticated: boolean }>(
          `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5,
                  has_function_privilege('service_role', p.oid, 'execute') as service,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname || '.' || p.proname = any($1)`,
          [Object.keys(PINS)],
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(PINS);
    for (const r of rows) {
      expect(r.authenticated, r.name).toBe(false);
      expect(r.service, r.name).toBe(r.name.startsWith("public."));
    }
    expect(await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k)).toContain("recurring.charge");
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('recurring.charge', $1) as ok", [JSON.stringify(payload)])).ok);
    expect(await ok({ charge_id: org })).toBe(true);
    expect(await ok({ setup_id: org })).toBe(true);
    expect(await ok({ charge_id: org, setup_id: org })).toBe(false);
    expect(await ok({ charge_id: org, amount: 1 })).toBe(false);
    expect(await ok({ charge_id: "x" })).toBe(false);
  });

  it("keeps no card data: only the token's bound ciphertext, the last 4 digits and the expiry", async () => {
    const columns = await asAdmin(async (q) =>
      (
        await q<{ c: string }>(
          "select table_schema || '.' || table_name || '.' || column_name as c from information_schema.columns where table_name in ('recurring_charge_methods', 'recurring_charges', 'recurring_charge_tokens', 'recurring_charge_setups')",
        )
      ).rows.map((r) => r.c),
    );
    expect(columns.some((c) => /card_number|cvv|cvc|security_code|\.pan$/.test(c))).toBe(false);
    expect(columns).toContain("public.recurring_charge_methods.card_last4");
    // the token is in the app schema only, with no grant
    expect(
      await asAdmin(async (q) => (await one<{ g: boolean }>(q, "select has_table_privilege('authenticated', 'app.recurring_charge_tokens', 'select') or has_table_privilege('service_role', 'app.recurring_charge_tokens', 'select') as g")).g),
    ).toBe(false);
  });

  it("SUB-07: only a payment recorder of the business asks for the card page; the provider is called by the worker only", async () => {
    const id = await billing();
    expect((await pgError(asUser(member.id, (q) => q("select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake')", [org, id])))).code).toBe("42501");
    // another business's admin: the billing is not found (RLS), nothing is learned
    expect((await pgError(asUser(outsider.id, (q) => q("select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake')", [org, id])))).hint).toBe("recurring_billing:not_found");
    const key = "11111111-1111-4111-8111-111111111111";
    const first = await asUser(manager.id, async (q) => (await one<{ r: { status: string; setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, $3, 'fake') as r", [org, id, key])).r);
    expect(first.status).toBe("pending");
    // the same key answers the same request
    expect(await asUser(manager.id, async (q) => (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, $3, 'fake') as r", [org, id, key])).r.setup_id)).toBe(first.setup_id);
    const job = await asAdmin(async (q) => (await one<{ job_id: string; kind: string; payload: unknown }>(q, "select s.job_id, j.kind, j.payload from app.recurring_charge_setups s join app.jobs j on j.id = s.job_id where s.id = $1", [first.setup_id])));
    expect(job).toMatchObject({ kind: "recurring.charge", payload: { setup_id: first.setup_id } });
    // a page on a host the provider does not declare is never kept or shown
    const l = await lease(job.job_id);
    expect(await claim(job.job_id, l)).toMatchObject({ mode: "page", setup_id: first.setup_id, charge_id: null });
    expect(await record(job.job_id, l, { mode: "page", setup_id: first.setup_id, ok: true, hosted_url: "https://evil.example/card" })).toEqual({ status: "failed" });
    expect(await asAdmin(async (q) => one<{ page_status: string; page_url: string | null }>(q, "select page_status, page_url from public.recurring_charge_methods where billing_id = $1", [id]))).toEqual({ page_status: "failed", page_url: null });
    // a provider other than the usable one: refused
    expect((await pgError(asUser(owner.id, (q) => q("select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'cardcom')", [org, id])))).hint).toBe("recurring_charge:provider");
  });

  it("SUB-07: a card is kept only from a signed, bound token.saved of a waiting request, once per event", async () => {
    const id = await billing();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    // no binding, or a binding of other values: refused, and the event id is not used up
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: "0".repeat(64) } })).status).toBe("invalid");
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, token: { ciphertext: CIPHER, last4: "9999", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("invalid");
    const event = { event_id: "ev_unbound", type: "token.saved", reference: setup, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } };
    expect((await webhook(event)).status).toBe("recorded");
    expect((await webhook(event)).status).toBe("duplicate");
    const method = await asUser(owner.id, async (q) => one<{ enabled: boolean; card_last4: string; card_exp_month: number; card_exp_year: number; page_status: string }>(q, "select enabled, card_last4, card_exp_month, card_exp_year, page_status from public.recurring_charge_methods where billing_id = $1", [id]));
    expect(method).toEqual({ enabled: true, card_last4: "4242", card_exp_month: 12, card_exp_year: 2035, page_status: "saved" });
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select token_ciphertext as c from app.recurring_charge_tokens where billing_id = $1", [id])).c)).toBe(CIPHER);
    // the other business does not see it
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.recurring_charge_methods where billing_id = $1", [id]))).toBe(0);
  });

  it("SUB-06: a cycle is charged once, records a confirmed payment, makes no task, and a retried job never charges twice", async () => {
    const id = await billing({ amount: 10_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    expect(c).toMatchObject({ attempt: 1, status: "pending", amount_agorot: "10000" });
    // no task and no draft order for an automatically charged cycle
    expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles where billing_id = $1 and (task_id is not null or order_id is not null)", [id]))).toBe(0);
    const l = await lease(c.job_id);
    const answer = await claim(c.job_id, l);
    expect(answer).toMatchObject({ mode: "charge", charge_id: c.id, provider: "fake", token_ciphertext: CIPHER, amount_agorot: 10_000, currency: "ILS" });
    // the provider did not answer: the queue tries again with the same idempotency key (the charge's id)
    expect(await record(c.job_id, l, { mode: "charge", ok: false, code: "unreachable", final: false })).toMatchObject({ status: "pending" });
    const l2 = await lease(c.job_id, 2);
    expect(await claim(c.job_id, l2)).toMatchObject({ mode: "charge", charge_id: c.id });
    expect(await record(c.job_id, l2, { mode: "charge", ok: true, provider_payment_id: "fake_charge_1" })).toEqual({ status: "paid" });
    const [paid] = await charges(id);
    expect(paid.status).toBe("paid");
    const payment = await asAdmin(async (q) => one<{ contact_id: string; amount_agorot: string; method: string; status: string; reference: string; created_by: string | null }>(q, "select contact_id, amount_agorot, method, status, reference, created_by from public.payments where id = $1", [paid.payment_id]));
    expect(payment).toEqual({ contact_id: contact, amount_agorot: "10000", method: "credit", status: "confirmed", reference: "fake_charge_1", created_by: null });
    // a later lease of the same job finds it finished: nothing is charged again
    const l3 = await lease(c.job_id, 3);
    expect(await claim(c.job_id, l3)).toEqual({ refused: "finished" });
    expect(await asAdmin((q) => count(q, "select 1 from public.payments where contact_id = $1 and note = 'חיוב אוטומטי של חיוב חוזר'", [contact]))).toBe(1);
  });

  it("never a double charge: a refusal after an earlier try ends unrecorded, never retried; only owners and admins close it", async () => {
    const id = await billing({ amount: 20_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    // the second try finds the billing paused: the first try may have reached the provider
    await asUser(owner.id, (q) => q("update public.recurring_billings set status = 'paused' where id = $1", [id]));
    const l = await lease(c.job_id, 2);
    expect(await claim(c.job_id, l)).toEqual({ refused: "billing_inactive" });
    expect((await charges(id))[0].status).toBe("unrecorded");
    expect(await notices("חיוב אוטומטי במצב לא ידוע")).toBeGreaterThanOrEqual(2);
    // the provider's later word is only noted
    expect((await webhook({ event_id: `ev_ch_${c.id}`, type: "charge.succeeded", reference: c.id, provider_payment_id: "fake_charge_x", amount_agorot: 20_000, currency: "ILS" })).status).toBe("recorded");
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select provider_reported as r from public.recurring_charges where id = $1", [c.id])).r)).toBe("charged");
    for (const u of [manager, member]) {
      expect((await pgError(asUser(u.id, (q) => q("select public.recurring_charge_close($1, $2, 'charged')", [org, c.id])))).code, u.email).toBe("42501");
    }
    expect((await pgError(asUser(outsider.id, (q) => q("select public.recurring_charge_close($1, $2, 'charged')", [org, c.id])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.recurring_charge_close($1, $2, 'charged')", [otherOrg, c.id])))).hint).toBe("recurring_charge:not_found");
    expect(await asUser(admin.id, async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_close($1, $2, 'charged') as r", [org, c.id])).r.status)).toBe("paid");
    const closed = await asAdmin(async (q) => one<{ status: string; close_outcome: string; closed_by: string; created_by: string }>(q, "select r.status, r.close_outcome, r.closed_by, p.created_by from public.recurring_charges r join public.payments p on p.id = r.payment_id where r.id = $1", [c.id]));
    expect(closed).toEqual({ status: "paid", close_outcome: "charged", closed_by: admin.id, created_by: admin.id });
    // audited with the person as actor
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'recurring_charges' and entity_id = $1 and actor_id = $2", [c.id, admin.id]))).toBeGreaterThan(0);
    // closed once
    expect((await pgError(asUser(admin.id, (q) => q("select public.recurring_charge_close($1, $2, 'not_charged')", [org, c.id])))).hint).toBe("recurring_charge:not_unrecorded");
  });

  it("SUB-08: a decline makes the customer's page, tells the owners once, makes the rep's task, and tries again on days 1, 3 and 7", async () => {
    const id = await billing({ amount: 30_051 });
    await saveCard(id);
    await due(id);
    await runJob();
    const before = await notices("חיוב אוטומטי נכשל");
    let [c] = await charges(id);
    let l = await lease(c.job_id);
    await claim(c.job_id, l);
    const declined = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    expect(declined.status).toBe("page");
    const page = declined.page as { setup_id: string; mode: string };
    expect(page.mode).toBe("page");
    // the worker makes the page; then the failure is handled
    expect(await record(c.job_id, l, { mode: "page", setup_id: page.setup_id, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${page.setup_id}` })).toEqual({ status: "failed" });
    expect(await notices("חיוב אוטומטי נכשל")).toBe(before + 2); // the owner and the admin
    const rows = await charges(id);
    expect(rows.map((r) => [r.attempt, r.status])).toEqual([[1, "failed"], [2, "pending"]]);
    const first = today();
    expect(rows[1].run_on).toBe(addDays(first, 1));
    const task = await asAdmin(async (q) => one<{ owner_id: string; description: string; contact_id: string }>(q, "select owner_id, description, contact_id from public.tasks where id = $1", [rows[0].task_id]));
    expect(task.owner_id).toBe(member.id);
    expect(task.contact_id).toBe(contact);
    expect(task.description).toContain(`https://pay.fake-payments.invalid/card/${page.setup_id}`);
    // handled once: the same record again changes nothing
    expect(await record(c.job_id, l, { mode: "page", setup_id: page.setup_id, ok: true, hosted_url: "https://pay.fake-payments.invalid/x" })).toEqual({ status: "failed" });
    expect(await charges(id)).toHaveLength(2);

    // the retries: day 3 after the day-1 try, day 7 after the day-3 try (counted from the FIRST failure)
    for (const [attempt, day] of [[2, 3], [3, 7]] as const) {
      c = (await charges(id)).find((r) => r.attempt === attempt)!;
      l = await lease(c.job_id);
      expect(await claim(c.job_id, l)).toMatchObject({ mode: "charge" });
      const answer = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
      expect(answer.status).toBe("page");
      await record(c.job_id, l, { mode: "page", setup_id: (answer.page as { setup_id: string }).setup_id, ok: false, code: "timeout" });
      const next = (await charges(id)).find((r) => r.attempt === attempt + 1)!;
      expect(next.run_on).toBe(addDays(first, day));
    }
    // the rep's task and the owners' notice only once (the first failure)
    expect(await notices("חיוב אוטומטי נכשל")).toBe(before + 2);
    expect(await asAdmin((q) => count(q, "select 1 from public.recurring_charges where billing_id = $1 and task_id is not null", [id]))).toBe(1);
    // the last try fails: the billing is failed (SUB-04's status and history)
    c = (await charges(id)).find((r) => r.attempt === 4)!;
    l = await lease(c.job_id);
    await claim(c.job_id, l);
    const last = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(c.job_id, l, { mode: "page", setup_id: (last.page as { setup_id: string }).setup_id, ok: false, code: "timeout" });
    expect(await charges(id)).toHaveLength(4);
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.recurring_billings where id = $1", [id])).s)).toBe("failed");
    expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_events where billing_id = $1 and kind = 'failed'", [id]))).toBe(1);
    expect(await notices("חיוב אוטומטי נכשל סופית")).toBeGreaterThan(0);
  });

  it("SUB-06: after the payment, the cycle's document through SUB-02's server request (only with the setting on)", async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
    try {
      const id = await billing({ amount: 15_000 });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await asAdmin(async (q) => (await one<{ cycle_id: string }>(q, "select cycle_id from public.recurring_charges where id = $1", [c.id])).cycle_id);
      const requests = () => asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]));
      // not before the payment
      expect(await requests()).toBe(0);
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_charge_doc" })).toEqual({ status: "paid" });
      expect(await requests()).toBe(1);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    }
  });

  it("a paid retry closes the cycle's collection task", async () => {
    const id = await billing({ amount: 40_051 });
    await saveCard(id);
    await due(id);
    await runJob();
    let [c] = await charges(id);
    let l = await lease(c.job_id);
    await claim(c.job_id, l);
    const answer = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(c.job_id, l, { mode: "page", setup_id: (answer.page as { setup_id: string }).setup_id, ok: false, code: "x" });
    const taskId = (await charges(id))[0].task_id!;
    c = (await charges(id))[1];
    l = await lease(c.job_id);
    await claim(c.job_id, l);
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_charge_retry" })).toEqual({ status: "paid" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.tasks where id = $1", [taskId])).s)).toBe("done");
  });

  it("our side's failures are never the customer's decline, and a switched-off method collects by hand", async () => {
    const id = await billing({ amount: 50_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    expect(await record(c.job_id, l, { mode: "charge", ok: false, code: "secret_key_missing", final: true })).toMatchObject({ status: "cancelled" });
    expect(await charges(id)).toHaveLength(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where contact_id = $1 and title like 'גבייה ידנית:%'", [contact]))).toBeGreaterThan(0);
    // the switch: off without a key needed, on only with a saved card
    expect(await asUser(manager.id, async (q) => (await one<{ r: { enabled: boolean } }>(q, "select public.recurring_charge_set_enabled($1, $2, false) as r", [org, id])).r.enabled)).toBe(false);
    expect((await pgError(asUser(member.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, true)", [org, id])))).code).toBe("42501");
    expect(await asUser(manager.id, async (q) => (await one<{ r: { enabled: boolean } }>(q, "select public.recurring_charge_set_enabled($1, $2, true) as r", [org, id])).r.enabled)).toBe(true);
    const bare = await billing();
    expect((await pgError(asUser(owner.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, true)", [org, bare])))).hint).toBe("recurring_charge:no_card");
  });

  it("a job that died before it recorded ends unrecorded (never tried again)", async () => {
    const id = await billing({ amount: 60_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    await asAdmin((q) => q("update app.jobs set status = 'dead', attempts = 5 where id = $1", [c.job_id]));
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(id))[0]).toMatchObject({ status: "unrecorded", error_code: "job_dead" });
  });

  it("without the key, or with the fake off, nothing is charged automatically: the cycle gets the rep's task as before", async () => {
    const id = await billing({ amount: 70_000 });
    await saveCard(id);
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'recurring_charge_fake'"));
    try {
      await due(id);
      await runJob();
      expect(await charges(id)).toHaveLength(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles where billing_id = $1 and task_id is not null", [id]))).toBe(1);
    } finally {
      await asAdmin((q) => q("update app.settings set value = 'on' where key = 'recurring_charge_fake'"));
    }
  });

  it("SUB-09: notices before a commitment ends and before a saved card expires, once each", async () => {
    // a commitment of one month that started a month less 10 days ago ends within the 30 days
    const id = await billing({ commitment: 1 });
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set start_date = $2::date - 20 where id = $1", [id, today()]);
    });
    const end = today();
    const now = new Date(`${end}T12:00:00Z`);
    await saveCard(id, { month: now.getUTCMonth() + 1, year: now.getUTCFullYear() });
    await asAdmin((q) => q("select app.send_recurring_billing_notices($1)", [[org]]));
    await asAdmin((q) => q("select app.send_recurring_billing_notices($1)", [[org]]));
    const kinds = await asAdmin(async (q) => (await q<{ kind: string }>("select kind from app.recurring_billing_notices where billing_id = $1 order by kind", [id])).rows.map((r) => r.kind));
    expect(kinds).toEqual(["card_expiry", "commitment_end"]);
    expect(await notices("התחייבות של חיוב חוזר מסתיימת")).toBe(2);
    expect(await notices("כרטיס אשראי של חיוב חוזר עומד לפוג")).toBe(2);
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and (title like 'סוף התחייבות:%' or title like 'כרטיס עומד לפוג:%')", [org]))).toBe(2);
    // off with 0 days
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_notice_days = 0 where organization_id = $1", [org]));
    const other = await billing({ commitment: 1 });
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set start_date = $2::date - 20 where id = $1", [other, today()]);
    });
    await asAdmin((q) => q("select app.send_recurring_billing_notices($1)", [[org]]));
    expect(await asAdmin((q) => count(q, "select 1 from app.recurring_billing_notices where billing_id = $1", [other]))).toBe(0);
  });
});
