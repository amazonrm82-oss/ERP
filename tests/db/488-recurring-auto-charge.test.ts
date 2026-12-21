import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, assertSafeTestUrl, asUser, closePool, count, createOrg, createUser, pgError, TEST_DB_URL, type Query } from "./helpers";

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
  "app.recurring_charge_end": "8389dc4e0753465d94361a12481a9524",
  "app.recurring_charge_failure": "9850352af5e5388be519aef951afc183",
  "app.recurring_charge_job_row": "98095ee5b6b36633dc6639c984734e6c",
  "app.recurring_charge_job_setup": "4c83885eb70b2b04a03814c717d63961",
  "app.recurring_charge_live_job": "6c2c09a19f69715bcb262f79c546d135",
  "app.recurring_charge_open": "40abc7fbdc0522302accc7871ff9cbda",
  "app.recurring_charge_our_code": "cf0b0fe810a11c12eed8b4c736ef2699",
  "app.recurring_charge_page_keep": "8a00556dfef9ed33ab8c9bebf8bca39f",
  "app.recurring_charge_page_ok": "204fae86d5dd48a6855a114bd7eeda38",
  "app.recurring_charge_page_open": "d637728a150098eb5638d9bb5ea21822",
  "app.recurring_charge_paid": "5c741207972e4c0b7aa1cc4ccabc4ebf",
  "app.recurring_charge_provider_usable": "6993880a0d776232285db340008f834c",
  "app.recurring_token_bound": "5cc57a692da08ba43f76a3cba11361d8",
  "public.recurring_charge_claim": "3cb90aa82d293cb6d6f630c100ae028c",
  "public.recurring_charge_record": "0e5ccba9a26660e74137086b3355fb39",
  "public.recurring_charge_webhook": "63d873a16de3d410cde10a222409c742",
  "app.recurring_charge_worker_asked": "b376f86f61188d7d6e4b3cb906f47a41",
  "app.recurring_charge_auto_on": "e378041fe3340cff607b7b18d838be01",
  "app.recurring_cycle_settled": "360c7128276155e2133f524265f39ed2",
  "app.recurring_cycle_settled_reason": "2f62980e255223c267d4edcf3451f12f",
  "app.recurring_charge_settled_notice": "31df2e842afde12832fe07d7b61c7081",
  // owner (803) ב (021545): after an automatic charge the document's deal is the payment's, and a billing with no contact of
  // its own is invoiced to its company (contact null, lead's review fix 1); rechecked that every other line is 021528's
  "app.recurring_cycle_issue_document": "8028899c2652f1e27c7d5193a56e3f81",
  // owner (803) ב (021545): the payer of a company's billing is its live deal and that deal's contact while live, else the
  // deal alone (lead's review fix 2); rechecked that a billing with its own contact is 021527's, unchanged
  "app.recurring_charge_payer": "1bf3079ef81128f5bdf5c4c44b083ccf",
};

// Delta review 1, 4, 5: the people's stop and close and the upkeep's stale sweep, on the money path too (a change needs a fresh
// review); granted as their own comments say (stop's definer and close to authenticated, the sweep to no role)
const PEOPLE_PINS: Record<string, string> = {
  "app.recurring_charge_stop_cycle": "738db2c52a922844d8157104a785f95b",
  "public.recurring_charge_close": "2e35917b4b22682de5cd17bd3ff46c9f",
  "app.recurring_charges_mark_stale": "00ab9fb2ee1d264d244323effce4d880",
};

const SECRET = "recurring-test-binding-secret-0123456789";
const CIPHER = "ps1.1.AAAAAAAAAAAAAAAA.QUJDREVGR0g.BBBBBBBBBBBBBBBBBBBBBB";

describe("automatic charge of recurring billings (SUB-06..SUB-09)", () => {
  let owner: U, admin: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let contact: string;
  let zone: string;
  let priorSecret: string | null = null;
  let priorSeen: string | null = null;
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
          [`mexuz-recurring-token|${org}|${setup}|${CIPHER}|${last4}|${month}|${year}`, SECRET],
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
  let saves = 0;
  const saveCard = async (id: string, opts: { last4?: string; month?: number; year?: number } = {}) => {
    // spread over the payment recorders (each person asks for at most 30 pages an hour)
    const by = [owner, admin, manager][saves++ % 3];
    const setup = await asUser(by.id, async (q) =>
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
      organization_id: org,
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
      // a worker asked for the kind in the last day (review 4)
      priorSeen = (await q<{ v: string | null }>("select last_claimed_at::text as v from app.job_kind_seen where kind = 'recurring.charge'")).rows[0]?.v ?? null;
      await q("update app.job_kind_seen set last_claimed_at = now() where kind = 'recurring.charge'");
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
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'recurring.charge'", [priorSeen]);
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
    const people = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string; service: boolean; authenticated: boolean }>(
          `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5,
                  has_function_privilege('service_role', p.oid, 'execute') as service,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname || '.' || p.proname = any($1)`,
          [Object.keys(PEOPLE_PINS)],
        )
      ).rows,
    );
    expect(Object.fromEntries(people.map((r) => [r.name, r.md5]))).toEqual(PEOPLE_PINS);
    // delta review (second) 7: the people's calls are for a person's session only, never the service key
    for (const fn of ["recurring_charge_close", "recurring_charge_setup_begin", "recurring_charge_set_enabled", "recurring_charge_stop", "recurring_charge_page_link"]) {
      expect(await asAdmin(async (q) => (await one<{ s: boolean }>(q, "select bool_or(has_function_privilege('service_role', p.oid, 'execute')) as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1", [fn])).s), fn).toBe(false);
    }
    for (const r of people) {
      expect(r.service, r.name).toBe(false);
      expect(r.authenticated, r.name).toBe(r.name !== "app.recurring_charges_mark_stale");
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
    expect(await asAdmin(async (q) => one<{ page_status: string }>(q, "select page_status from public.recurring_charge_methods where billing_id = $1", [id]))).toEqual({ page_status: "failed" });
    expect(await asUser(manager.id, async (q) => (await one<{ u: string | null }>(q, "select public.recurring_charge_page_link($1, $2) as u", [org, id])).u)).toBeNull();
    // a provider other than the usable one: refused
    expect((await pgError(asUser(owner.id, (q) => q("select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'cardcom')", [org, id])))).hint).toBe("recurring_charge:provider");
  });

  it("SUB-07: a card is kept only from a signed, bound token.saved of a waiting request, once per event", async () => {
    const id = await billing();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    // no binding, or a binding of other values: refused, and the event id is not used up
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: "0".repeat(64) } })).status).toBe("invalid");
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "9999", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("invalid");
    // review 6: no business named, or bound to another business: refused
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("invalid");
    expect((await webhook({ event_id: "ev_unbound", type: "token.saved", reference: setup, organization_id: otherOrg, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("invalid");
    const event = { event_id: "ev_unbound", type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } };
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
    // delta review 7: the customer's page is never written into the task (nor so into the audit log); it is on the billing page
    expect(task.description).not.toContain("https://");
    expect(task.description).toContain("בדף החיוב החוזר");
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and changes::text like $2", [org, `%${page.setup_id}%`]))).toBe(0);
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
      // review 2: a tax invoice-receipt naming the payment, never a proforma or a plain tax invoice after the payment
      const payment = (await charges(id))[0].payment_id;
      const request = await asAdmin(async (q) =>
        one<{ doc_type: string; ids: string[] }>(q, "select payload ->> 'doc_type' as doc_type, array(select jsonb_array_elements_text(payload -> 'payment_ids')) as ids from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]),
      );
      expect(request).toEqual({ doc_type: "tax_invoice_receipt", ids: [payment] });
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
  // ---------------------------------------------------------------------------------------------------------------------
  // Independent review fixes (reviews 1-9)
  // ---------------------------------------------------------------------------------------------------------------------
  /** a declined first try, its page not made: the failure is handled (attempt 2 waits) */
  const decline = async (id: string) => {
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    const answer = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(c.job_id, l, { mode: "page", setup_id: (answer.page as { setup_id: string }).setup_id, ok: false, code: "timeout" });
  };

  it("review 1: a cycle collected by hand is never charged again; only payment recorders stop its tries", async () => {
    const id = await billing({ amount: 80_051 });
    await saveCard(id);
    await due(id);
    await runJob();
    await decline(id);
    const rows = await charges(id);
    expect(rows.map((r) => r.status)).toEqual(["failed", "pending"]);
    const cycle = await asAdmin(async (q) => (await one<{ c: string }>(q, "select cycle_id as c from public.recurring_charges where id = $1", [rows[0].id])).c);
    // the rep's task says to stop the tries before collecting by hand
    const task = await asAdmin(async (q) => (await one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [rows[0].task_id])).d);
    expect(task).toContain("נגבה ידנית, לעצור ניסיונות");
    // a member who does not record payments, and another business: refused
    expect((await pgError(asUser(member.id, (q) => q("select public.recurring_charge_stop($1, $2)", [org, cycle])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.recurring_charge_stop($1, $2)", [org, cycle])))).hint).toBe("recurring_billing:not_found");
    // a try running now: refused, nothing changed
    await lease(rows[1].job_id, 0);
    expect((await pgError(asUser(manager.id, (q) => q("select public.recurring_charge_stop($1, $2)", [org, cycle])))).hint).toBe("recurring_charge:busy");
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null where id = $1", [rows[1].job_id]));
    expect(await asUser(manager.id, async (q) => (await one<{ r: { stopped: number } }>(q, "select public.recurring_charge_stop($1, $2) as r", [org, cycle])).r.stopped)).toBe(1);
    expect((await charges(id))[1]).toMatchObject({ status: "cancelled", error_code: "collected_by_hand" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.tasks where id = $1", [rows[0].task_id])).s)).toBe("done");
    // the job, if claimed later, charges nothing
    const l = await lease(rows[1].job_id);
    expect(await claim(rows[1].job_id, l)).toEqual({ refused: "finished" });
  });

  it("review 1: a cycle settled otherwise (a person skipped it) is never charged: the claim ends it without a task", async () => {
    const id = await billing({ amount: 81_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const cycle = await asAdmin(async (q) => (await one<{ c: string }>(q, "select cycle_id as c from public.recurring_charges where id = $1", [c.id])).c);
    await asUser(owner.id, (q) => q("update public.recurring_billing_cycles set status = 'skipped' where organization_id = $1 and id = $2", [org, cycle]));
    const tasksBefore = await asAdmin((q) => count(q, "select 1 from public.tasks where contact_id = $1", [contact]));
    const l = await lease(c.job_id);
    expect(await claim(c.job_id, l)).toEqual({ refused: "cycle_settled" });
    expect((await charges(id))[0]).toMatchObject({ status: "cancelled", error_code: "cycle_settled" });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where contact_id = $1", [contact]))).toBe(tasksBefore);
    // a failure handled for a settled cycle opens no further try
    expect(await asAdmin(async (q) => (await one<{ s: boolean }>(q, "select app.recurring_cycle_settled($1, $2) as s", [org, cycle])).s)).toBe(true);
  });

  it("review 3: closing an unknown charge as charged queues the cycle's document for the sweep, which runs without a session", async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'proforma' where organization_id = $1", [org]));
    try {
      const id = await billing({ amount: 82_000 });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await asAdmin(async (q) => (await one<{ c: string }>(q, "select cycle_id as c from public.recurring_charges where id = $1", [c.id])).c);
      const l = await lease(c.job_id, 2);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: false, code: "x", final: true })).toMatchObject({ status: "unrecorded" });
      expect(await asUser(owner.id, async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_close($1, $2, 'charged') as r", [org, c.id])).r.status)).toBe("paid");
      const requests = () => asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]));
      // queued, not asked with the owner's session
      expect(await requests()).toBe(0);
      expect(await asAdmin((q) => count(q, "select 1 from app.recurring_cycle_document_retries where cycle_id = $1 and done_at is null", [cycle]))).toBe(1);
      await asAdmin((q) => q("select app.retry_server_documents()"));
      expect(await requests()).toBe(1);
      const payment = (await charges(id))[0].payment_id;
      // a proforma setting still gives a tax invoice-receipt naming the payment after the payment (review 2)
      expect(
        await asAdmin(async (q) =>
          one<{ doc_type: string; ids: string[] }>(q, "select payload ->> 'doc_type' as doc_type, array(select jsonb_array_elements_text(payload -> 'payment_ids')) as ids from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]),
        ),
      ).toEqual({ doc_type: "tax_invoice_receipt", ids: [payment] });
    } finally {
      await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    }
  });

  it("review 4: with no worker taking the kind nothing is queued; a charge never taken is cancelled with the rep's task", async () => {
    const id = await billing({ amount: 83_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    // queued and untried 6 hours after it was due: cancelled, the job ended, the rep collects by hand
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '7 hours' where id = $1", [c.job_id]));
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(id))[0]).toMatchObject({ status: "cancelled", error_code: "job_stalled" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from app.jobs where id = $1", [c.job_id])).s)).toBe("refused");
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'recurring.charge'"));
    try {
      expect((await pgError(asUser(owner.id, (q) => q("select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake')", [org, id])))).hint).toBe("recurring_charge:unavailable");
      const other = await billing({ amount: 84_000 });
      await asAdmin(async (q) => {
        await q("insert into app.recurring_charge_tokens (billing_id, organization_id, provider, token_ciphertext, token_ref, saved_at) values ($1, $2, 'fake', $3, $1, now())", [other, org, CIPHER]);
        await q("insert into public.recurring_charge_methods (organization_id, billing_id, provider, enabled, card_last4, card_exp_month, card_exp_year, card_saved_at) values ($1, $2, 'fake', true, '4242', 12, 2035, now())", [org, other]);
      });
      await due(other);
      await runJob();
      expect(await charges(other)).toHaveLength(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles where billing_id = $1 and task_id is not null", [other]))).toBe(1);
    } finally {
      await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'recurring.charge'"));
    }
  });

  it("review 5: a card saved after a person switched it off keeps it off", async () => {
    const id = await billing();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    // a first card switches it on
    expect((await webhook({ event_id: `ev5a_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("recorded");
    const second = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    await asUser(manager.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, false)", [org, id]));
    expect((await webhook({ event_id: `ev5b_${second}`, type: "token.saved", reference: second, organization_id: org, token: { ciphertext: CIPHER, last4: "1111", exp_month: 11, exp_year: 2036, binding: await bind(second, "1111", 11, 2036) } })).status).toBe("recorded");
    expect(await asAdmin(async (q) => one<{ enabled: boolean; card_last4: string }>(q, "select enabled, card_last4 from public.recurring_charge_methods where billing_id = $1", [id]))).toEqual({ enabled: false, card_last4: "1111" });
  });

  it("review 7: the customer's page is read by payment recorders only, and never enters the audit log", async () => {
    const id = await billing();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    const job = await asAdmin(async (q) => (await one<{ job_id: string }>(q, "select job_id from app.recurring_charge_setups where id = $1", [setup])).job_id);
    const l = await lease(job);
    await claim(job, l);
    const url = `https://pay.fake-payments.invalid/card/${setup}`;
    await record(job, l, { mode: "page", setup_id: setup, ok: true, hosted_url: url });
    expect(await asUser(manager.id, async (q) => (await one<{ u: string | null }>(q, "select public.recurring_charge_page_link($1, $2) as u", [org, id])).u)).toBe(url);
    expect(await asUser(member.id, async (q) => (await one<{ u: string | null }>(q, "select public.recurring_charge_page_link($1, $2) as u", [org, id])).u)).toBeNull();
    expect(await asUser(outsider.id, async (q) => (await one<{ u: string | null }>(q, "select public.recurring_charge_page_link($1, $2) as u", [org, id])).u)).toBeNull();
    const columns = await asAdmin(async (q) => (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'recurring_charge_methods'")).rows.map((r) => r.c));
    expect(columns).not.toContain("page_url");
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and changes::text like $2", [org, `%${setup}%`]))).toBe(0);
  });

  it("RVW-216: a page older than 14 days is never offered and is ended by the upkeep, as the webhook would drop its card", async () => {
    const id = await billing();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    const job = await asAdmin(async (q) => (await one<{ job_id: string }>(q, "select job_id from app.recurring_charge_setups where id = $1", [setup])).job_id);
    const l = await lease(job);
    await claim(job, l);
    const url = `https://pay.fake-payments.invalid/card/${setup}`;
    await record(job, l, { mode: "page", setup_id: setup, ok: true, hosted_url: url });
    const link = () => asUser(owner.id, async (q) => (await one<{ u: string | null }>(q, "select public.recurring_charge_page_link($1, $2) as u", [org, id])).u);
    expect(await link()).toBe(url);
    await asAdmin((q) => q("update app.recurring_charge_setups set created_at = now() - interval '13 days 23 hours' where id = $1", [setup]));
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.recurring_charge_setups_expire() as n")).n)).toBe(0);
    expect(await link()).toBe(url);
    await asAdmin((q) => q("update app.recurring_charge_setups set created_at = now() - interval '14 days 1 minute' where id = $1", [setup]));
    expect(await link()).toBeNull();
    await asAdmin((q) => q("select app.run_recurring_charge_upkeep()"));
    expect(
      await asAdmin(async (q) => one<{ status: string; error_code: string; hosted_url: string | null }>(q, "select status, error_code, hosted_url from app.recurring_charge_setups where id = $1", [setup])),
    ).toEqual({ status: "failed", error_code: "expired", hosted_url: null });
    expect(await asAdmin(async (q) => one<{ page_status: string }>(q, "select page_status from public.recurring_charge_methods where billing_id = $1", [id]))).toEqual({ page_status: "failed" });
  });

  it("review 8: a 'not charged' close counts the tries from the close day; a try not opened tells the owners the tries stopped", async () => {
    const id = await billing({ amount: 85_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id, 2);
    await claim(c.job_id, l);
    await record(c.job_id, l, { mode: "charge", ok: false, code: "x", final: true });
    // the first try "finished" days ago; the close is today
    await asAdmin((q) => q("update public.recurring_charges set finished_at = now() - interval '5 days' where id = $1", [c.id]));
    await asUser(owner.id, (q) => q("select public.recurring_charge_close($1, $2, 'not_charged')", [org, c.id]));
    expect((await charges(id))[1].run_on).toBe(addDays(today(), 1));

    const other = await billing({ amount: 86_051 });
    await saveCard(other);
    await due(other);
    await runJob();
    const before = await notices("החיוב האוטומטי לא ינוסה שוב");
    const [oc] = await charges(other);
    const ol = await lease(oc.job_id);
    await claim(oc.job_id, ol);
    // switched off while the try was at the provider
    await asUser(manager.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, false)", [org, other]));
    const answer = await record(oc.job_id, ol, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(oc.job_id, ol, { mode: "page", setup_id: (answer.page as { setup_id: string }).setup_id, ok: false, code: "timeout" });
    expect(await charges(other)).toHaveLength(1);
    expect(await notices("החיוב האוטומטי לא ינוסה שוב")).toBe(before + 2);
  });
  // ---------------------------------------------------------------------------------------------------------------------
  // Delta review fixes (1-9)
  // ---------------------------------------------------------------------------------------------------------------------
  const cycleOf = (chargeId: string) => asAdmin(async (q) => (await one<{ c: string }>(q, "select cycle_id as c from public.recurring_charges where id = $1", [chargeId])).c);

  it("delta 1: stop judges the job from a locked row: running = busy, tried = unrecorded, untried = cancelled", async () => {
    const id = await billing({ amount: 90_000 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const cycle = await cycleOf(c.id);
    // the worker's claim_jobs committed: running (attempt 1) -> refused, nothing changed
    await lease(c.job_id, 1);
    expect((await pgError(asUser(manager.id, (q) => q("select public.recurring_charge_stop($1, $2)", [org, cycle])))).hint).toBe("recurring_charge:busy");
    expect((await charges(id))[0].status).toBe("pending");
    // the try was made and the lease ran out (queued again with attempts 1): it may have reached the provider -> unrecorded
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null where id = $1", [c.job_id]));
    expect(await asUser(manager.id, async (q) => (await one<{ r: { stopped: number } }>(q, "select public.recurring_charge_stop($1, $2) as r", [org, cycle])).r.stopped)).toBe(1);
    expect((await charges(id))[0]).toMatchObject({ status: "unrecorded", error_code: "collected_by_hand" });
  });

  it("delta 1: a stop waits for a claim that holds the job row, then sees it running and refuses", async () => {
    const id = await billing({ amount: 90_100 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const cycle = await cycleOf(c.id);
    // an open transaction holds the job row (as claim_jobs does while it leases it) and commits it running afterwards
    const { Client } = await import("pg");
    assertSafeTestUrl(TEST_DB_URL);
    const holder = new Client({ connectionString: TEST_DB_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from app.jobs where id = $1 for update", [c.job_id]);
      const stopping = pgError(asUser(manager.id, (q) => q("select public.recurring_charge_stop($1, $2)", [org, cycle])));
      await new Promise((r) => setTimeout(r, 300));
      await holder.query("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '5 minutes', attempts = 1 where id = $1", [c.job_id]);
      await holder.query("commit");
      expect((await stopping).hint).toBe("recurring_charge:busy");
    } finally {
      await holder.end();
    }
    expect((await charges(id))[0].status).toBe("pending");
  });

  it("delta 1: the provider's money for a stopped charge is never dropped: unrecorded, its id kept, the owners told once", async () => {
    const id = await billing({ amount: 90_200 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    expect(await claim(c.job_id, l)).toMatchObject({ mode: "charge" });
    // the charge ends meanwhile (as a stop that raced the claim would leave it)
    await asAdmin((q) => q("update public.recurring_charges set status = 'cancelled', error_code = 'collected_by_hand', finished_at = now() where id = $1", [c.id]));
    const before = await notices("חיוב אוטומטי עבר אחרי שנעצר");
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_after_stop" })).toEqual({ status: "unrecorded", code: "charged_after_stop" });
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_after_stop" })).toEqual({ status: "unrecorded", code: "charged_after_stop" });
    const row = await asAdmin(async (q) => one<{ status: string; error_code: string; provider_payment_id: string; provider_reported: string }>(q, "select status, error_code, provider_payment_id, provider_reported from public.recurring_charges where id = $1", [c.id]));
    expect(row).toEqual({ status: "unrecorded", error_code: "charged_after_stop", provider_payment_id: "fake_after_stop", provider_reported: "charged" });
    expect(await notices("חיוב אוטומטי עבר אחרי שנעצר")).toBe(before + 2);
    // delta 4: closed as charged on a cycle already settled: recorded, and the double charge is told with a task
    const cycle = await cycleOf(c.id);
    await asAdmin((q) => q("insert into app.recurring_cycle_stops (organization_id, cycle_id, billing_id) values ($1, $2, $3)", [org, cycle, id]));
    const doubles = await notices("חיוב אוטומטי במחזור שכבר טופל");
    const refundTasks = () => asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'בדיקת חיוב כפול:%' and description like '%יש לשקול החזר%'", [org]));
    const tasksBefore = await refundTasks();
    expect(await asUser(owner.id, async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_close($1, $2, 'charged') as r", [org, c.id])).r.status)).toBe("paid");
    // delta review (second) 8: worded by the reason (stopped), "charged twice" only when money already came
    expect(await notices("חיוב אוטומטי במחזור שכבר טופל")).toBe(doubles + 2);
    expect(await refundTasks()).toBe(tasksBefore + 1);
  });

  it("delta 4: closing as charged a cycle that was not settled tells no double charge", async () => {
    const id = await billing({ amount: 90_300 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id, 2);
    await claim(c.job_id, l);
    await record(c.job_id, l, { mode: "charge", ok: false, code: "x", final: true });
    const doubles = (await notices("הלקוח חויב פעמיים")) + (await notices("חיוב אוטומטי במחזור שכבר טופל"));
    await asUser(owner.id, (q) => q("select public.recurring_charge_close($1, $2, 'charged')", [org, c.id]));
    expect((await notices("הלקוח חויב פעמיים")) + (await notices("חיוב אוטומטי במחזור שכבר טופל"))).toBe(doubles);
  });

  it("delta 2: a paid charge with no document setting makes the rep's task to issue the receipt, and tells the owners", async () => {
    const id = await billing({ amount: 90_400 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const before = await notices("לא הופק מסמך לתשלום של חיוב אוטומטי");
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_nodoc" })).toEqual({ status: "paid" });
    expect(await notices("לא הופק מסמך לתשלום של חיוב אוטומטי")).toBe(before + 2);
    const task = await asAdmin(async (q) => one<{ owner_id: string; n: string }>(q, "select owner_id, count(*) over () as n from public.tasks where organization_id = $1 and title = $2", [org, "להפיק קבלה / חשבונית מס קבלה לתשלום של 904.00 ש\"ח"]));
    expect(task).toMatchObject({ owner_id: member.id, n: "1" });
  });

  it("delta 2: a document that cannot be asked for now waits for the sweep with the cycle's task; a refused one makes the rep's task", async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
    try {
      // the provider not usable now: unavailable -> a retry row and the cycle's task
      const id = await billing({ amount: 90_500 });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await cycleOf(c.id);
      await asAdmin((q) => q("update app.settings set value = 'off' where key = 'invoice_provider_fake'"));
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_wait" })).toEqual({ status: "paid" });
      expect(await asAdmin((q) => count(q, "select 1 from app.recurring_cycle_document_retries where cycle_id = $1 and done_at is null", [cycle]))).toBe(1);
      expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles c join public.tasks t on t.id = c.task_id where c.id = $1 and t.status = 'open'", [cycle]))).toBe(1);
      await asAdmin((q) => q("update app.settings set value = 'on' where key = 'invoice_provider_fake'"));
      // the sweep asks with the cycle's frozen figures and the payment
      await asAdmin((q) => q("update app.recurring_cycle_document_retries set next_at = now() where cycle_id = $1", [cycle]));
      await asAdmin((q) => q("select app.retry_server_documents()"));
      expect(await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]))).toBe(1);

      // refused by the provider path (the contact has nothing the invoice needs? use a cycle whose figures cannot match)
      const other = await billing({ amount: 90_600 });
      await saveCard(other);
      await due(other);
      await runJob();
      const [oc] = await charges(other);
      // the charge was made for another amount than the cycle's (the cycle's figures changed): refused, the rep's task
      await asAdmin((q) => q("update public.recurring_charges set amount_agorot = 90700 where id = $1", [oc.id]));
      const before = await notices("לא הופק מסמך לתשלום של חיוב אוטומטי");
      const ol = await lease(oc.job_id);
      await claim(oc.job_id, ol);
      expect(await record(oc.job_id, ol, { mode: "charge", ok: true, provider_payment_id: "fake_mismatch" })).toEqual({ status: "paid" });
      const ocycle = await cycleOf(oc.id);
      expect(await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [ocycle]))).toBe(0);
      expect(await notices("לא הופק מסמך לתשלום של חיוב אוטומטי")).toBe(before + 2);
      expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'להפיק קבלה / חשבונית מס קבלה לתשלום של 907.00%' and description like '%לא תאם%'", [org]))).toBe(1);
    } finally {
      await asAdmin((q) => q("update app.settings set value = 'on' where key = 'invoice_provider_fake'"));
      await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    }
  });

  it("delta 3: the receipt is the cycle's frozen money, not the billing's lines as they are now", async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
    try {
      const id = await billing({ amount: 12_345 });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await cycleOf(c.id);
      // the billing's lines change after the cycle was made
      await asUser(owner.id, (q) => q("update public.recurring_billing_lines set unit_price_agorot = 99_999, description = 'מחיר חדש' where billing_id = $1", [id]));
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_frozen" })).toEqual({ status: "paid" });
      const req = await asAdmin(async (q) =>
        one<{ total: string; lines: { description: string; unit_price_agorot: number; quantity: number }[] }>(q, "select payload -> 'totals' ->> 'total_agorot' as total, payload -> 'lines' as lines from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]),
      );
      expect(req.total).toBe("12345");
      expect(req.lines).toHaveLength(1);
      expect(req.lines[0].unit_price_agorot).toBe(12_345);
      expect(req.lines[0].description).toContain("חיוב חוזר: מנוי חודשי");
      expect(req.lines[0].description).not.toContain("מחיר חדש");

      // a taxable cycle, prices with VAT and before VAT: one line whose totals equal the cycle's net, VAT and total
      for (const gross of [true, false]) {
        const t = await billing({ amount: 11_800 });
        await asUser(owner.id, (q) => q("update public.recurring_billing_lines set vat_exempt = false where billing_id = $1", [t]));
        await asAdmin(async (q) => {
          await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
          await q("update public.recurring_billings set prices_include_vat = $2 where id = $1", [t, gross]);
        });
        await saveCard(t);
        await due(t);
        await runJob();
        const [tc] = await charges(t);
        const tcycle = await cycleOf(tc.id);
        const figures = await asAdmin(async (q) => one<{ net: string; vat: string; total: string }>(q, "select net_agorot as net, vat_agorot as vat, total_agorot as total from public.recurring_billing_cycles where id = $1", [tcycle]));
        expect(Number(figures.vat)).toBeGreaterThan(0);
        const tl = await lease(tc.job_id);
        await claim(tc.job_id, tl);
        expect(await record(tc.job_id, tl, { mode: "charge", ok: true, provider_payment_id: `fake_tax_${gross}` })).toEqual({ status: "paid" });
        const treq = await asAdmin(async (q) =>
          one<{ totals: { net_agorot: number; vat_agorot: number; total_agorot: number }; n: number }>(q, "select payload -> 'totals' as totals, jsonb_array_length(payload -> 'lines') as n from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [tcycle]),
        );
        expect(treq.n, String(gross)).toBe(1);
        expect(treq.totals, String(gross)).toMatchObject({ net_agorot: Number(figures.net), vat_agorot: Number(figures.vat), total_agorot: Number(figures.total) });
      }
    } finally {
      await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    }
  });

  it("delta 5: a job tried once and then stranded in the queue ends unrecorded (job_stalled) and is refused", async () => {
    const id = await billing({ amount: 90_800 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    await asAdmin((q) => q("update app.jobs set status = 'failed', attempts = 1, next_run_at = now() - interval '7 hours' where id = $1", [c.job_id]));
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(id))[0]).toMatchObject({ status: "unrecorded", error_code: "job_stalled" });
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from app.jobs where id = $1", [c.job_id])).s)).toBe("refused");
  });

  it("delta 6: a first failure with no next try never says it will try again", async () => {
    const id = await billing({ amount: 90_951 });
    await saveCard(id);
    await due(id);
    await runJob();
    const failedBefore = await notices("חיוב אוטומטי נכשל");
    const stoppedBefore = await notices("החיוב האוטומטי לא ינוסה שוב");
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    await asUser(manager.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, false)", [org, id]));
    const answer = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(c.job_id, l, { mode: "page", setup_id: (answer.page as { setup_id: string }).setup_id, ok: false, code: "timeout" });
    expect(await notices("חיוב אוטומטי נכשל")).toBe(failedBefore);
    expect(await notices("החיוב האוטומטי לא ינוסה שוב")).toBe(stoppedBefore + 2);
    const task = await asAdmin(async (q) => (await one<{ d: string }>(q, "select t.description as d from public.recurring_charges r join public.tasks t on t.id = r.task_id where r.id = $1", [c.id])).d);
    expect(task).toContain("לא ינוסה שוב");
    expect(task).not.toContain("ננסה");
  });

  it("delta 8: a card saved on a server page never switches the charge back on against a person's switch-off", async () => {
    const id = await billing({ amount: 91_051 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    // switched off before the decline (so before the server's page was made)
    await asUser(manager.id, (q) => q("select public.recurring_charge_set_enabled($1, $2, false)", [org, id]));
    const answer = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    const setup = (answer.page as { setup_id: string }).setup_id;
    await record(c.job_id, l, { mode: "page", setup_id: setup, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` });
    expect((await webhook({ event_id: `ev8_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "5555", exp_month: 10, exp_year: 2037, binding: await bind(setup, "5555", 10, 2037) } })).status).toBe("recorded");
    expect(await asAdmin(async (q) => one<{ enabled: boolean; card_last4: string }>(q, "select enabled, card_last4 from public.recurring_charge_methods where billing_id = $1", [id]))).toEqual({ enabled: false, card_last4: "5555" });
  });
  // ---------------------------------------------------------------------------------------------------------------------
  // Second delta review fixes
  // ---------------------------------------------------------------------------------------------------------------------
  const REQUESTED_TEXT = "המסמך למחזור יופק דרך ספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.";
  const MANUAL_TEXT = "המסמך למחזור לא הופק דרך ספק החשבוניות. יש להפיק אותו ידנית, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.";
  const docsOn = async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
  };
  const docsOff = () => asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
  /** a charge claimed by a live lease (the try is at the provider) */
  const claimed = async (amount: number) => {
    const id = await billing({ amount });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id);
    expect(await claim(c.job_id, l)).toMatchObject({ mode: "charge" });
    return { id, c, l, cycle: await cycleOf(c.id) };
  };
  const doubleTasks = () => asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'בדיקת חיוב כפול:%'", [org]));

  it("second 1/8: a success on a cycle settled meanwhile is recorded and told, worded by the reason (documented, paid)", async () => {
    // documented by hand while the try was at the provider
    const a = await claimed(92_000);
    const receipt = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', $3, 92000) returning id", [org, contact, `RC-${a.cycle.slice(0, 8)}`])).id,
    );
    await asUser(owner.id, (q) => q("update public.recurring_billing_cycles set accounting_document_id = $2 where organization_id = $1 and id = $3", [org, receipt, a.cycle]));
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.recurring_billing_cycles where id = $1", [a.cycle])).s)).toBe("documented");
    const handled = await notices("חיוב אוטומטי במחזור שכבר טופל");
    const tasksBefore = await doubleTasks();
    expect(await record(a.c.job_id, a.l, { mode: "charge", ok: true, provider_payment_id: "fake_documented" })).toEqual({ status: "paid" });
    expect((await charges(a.id))[0].payment_id).not.toBeNull();
    expect(await notices("חיוב אוטומטי במחזור שכבר טופל")).toBe(handled + 2);
    expect(await doubleTasks()).toBe(tasksBefore + 1);

    // another charge of the cycle was already paid: "charged twice"
    const b = await claimed(92_100);
    await asAdmin((q) =>
      q("insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, status, amount_agorot, provider, run_on) values ($1, $2, $3, 2, 'paid', 92100, 'fake', current_date)", [org, b.id, b.cycle]),
    );
    const twice = await notices("הלקוח חויב פעמיים");
    expect(await record(b.c.job_id, b.l, { mode: "charge", ok: true, provider_payment_id: "fake_twice" })).toEqual({ status: "paid" });
    expect(await notices("הלקוח חויב פעמיים")).toBe(twice + 2);
    expect(await doubleTasks()).toBe(tasksBefore + 2);
  });

  it("second 2: a request opened after the payment gets the cycle's task with 021391's text, rewritten when the request fails", async () => {
    await docsOn();
    try {
      const a = await claimed(92_200);
      expect(await record(a.c.job_id, a.l, { mode: "charge", ok: true, provider_payment_id: "fake_requested" })).toEqual({ status: "paid" });
      const task = await asAdmin(async (q) => one<{ id: string; title: string; description: string }>(q, "select t.id, t.title, t.description from public.recurring_billing_cycles c join public.tasks t on t.id = c.task_id where c.id = $1", [a.cycle]));
      expect(task.description).toBe(REQUESTED_TEXT);
      expect(task.title).toContain("החיוב האוטומטי עבר");
      // the provider fails the request: 021424's trigger rewrites the task to the manual text
      await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', error_code = 'customer_invalid', finished_at = now() where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [a.cycle]));
      expect(await asAdmin(async (q) => (await one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [task.id])).d)).toBe(MANUAL_TEXT);
    } finally {
      await docsOff();
    }
  });

  it("second 3: a lease 6 hours gone and a missing job end unrecorded; the stop never calls a missing job busy", async () => {
    const a = await billing({ amount: 92_300 });
    await saveCard(a);
    await due(a);
    await runJob();
    const [c] = await charges(a);
    await asAdmin((q) => q("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() - interval '7 hours', attempts = 1 where id = $1", [c.job_id]));
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(a))[0]).toMatchObject({ status: "unrecorded", error_code: "job_stalled" });
    expect(await asAdmin(async (q) => one<{ status: string; lease_id: string | null }>(q, "select status, lease_id from app.jobs where id = $1", [c.job_id]))).toEqual({ status: "refused", lease_id: null });

    // the job row is gone (an hour later): the sweep ends it job_missing
    const b = await billing({ amount: 92_400 });
    await saveCard(b);
    await due(b);
    await runJob();
    const [bc] = await charges(b);
    await asAdmin(async (q) => {
      await q("delete from app.jobs where id = $1", [bc.job_id]);
      // touch_row keeps created_at: set it as old data
      await q("set local session_replication_role = replica");
      await q("update public.recurring_charges set created_at = now() - interval '2 hours' where id = $1", [bc.id]);
      await q("set local session_replication_role = origin");
    });
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(b))[0]).toMatchObject({ status: "unrecorded", error_code: "job_missing" });

    // the stop: a missing job is not busy
    const d = await billing({ amount: 92_500 });
    await saveCard(d);
    await due(d);
    await runJob();
    const [dc] = await charges(d);
    await asAdmin((q) => q("delete from app.jobs where id = $1", [dc.job_id]));
    expect(await asUser(manager.id, async (q) => (await one<{ r: { stopped: number } }>(q, "select public.recurring_charge_stop($1, $2) as r", [org, await cycleOf(dc.id)])).r.stopped)).toBe(1);
    expect((await charges(d))[0]).toMatchObject({ status: "unrecorded", error_code: "job_missing" });
  });

  it("second 4: a cycle that mixes exempt and taxable lines gets a taxable line and an exempt line with the cycle's exact totals", async () => {
    await docsOn();
    try {
      const id = await billing({ amount: 10_000 });
      await asUser(owner.id, (q) => q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot, vat_exempt, position) values ($1, $2, 'שירות חייב', 23_457, false, 1)".replace("23_457", "23457"), [org, id]));
      await asAdmin(async (q) => {
        await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
        await q("update public.recurring_billings set prices_include_vat = false where id = $1", [id]);
      });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await cycleOf(c.id);
      const figures = await asAdmin(async (q) => one<{ net: string; vat: string; total: string }>(q, "select net_agorot as net, vat_agorot as vat, total_agorot as total from public.recurring_billing_cycles where id = $1", [cycle]));
      expect(Number(figures.vat)).toBeGreaterThan(0);
      // fifth review 4: the exempt net is frozen on the cycle, and it is what the receipt uses after the lines change
      expect(await asAdmin(async (q) => (await one<{ e: string }>(q, "select exempt_agorot as e from public.recurring_billing_cycles where id = $1", [cycle])).e)).toBe("10000");
      await asUser(owner.id, (q) => q("update public.recurring_billing_lines set vat_exempt = false where billing_id = $1", [id]));
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_mixed" })).toEqual({ status: "paid" });
      const req = await asAdmin(async (q) =>
        one<{ totals: { net_agorot: number; vat_agorot: number; total_agorot: number }; lines: { vat_exempt: boolean; unit_price_agorot: number }[] }>(q, "select payload -> 'totals' as totals, payload -> 'lines' as lines from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]),
      );
      expect(req.totals).toMatchObject({ net_agorot: Number(figures.net), vat_agorot: Number(figures.vat), total_agorot: Number(figures.total) });
      // the taxable base is derived from the cycle's VAT (any base with that VAT); the two lines are the cycle's net
      expect(req.lines.map((x) => x.vat_exempt)).toEqual([false, true]);
      expect(req.lines[0].unit_price_agorot + req.lines[1].unit_price_agorot).toBe(Number(figures.net));
      // third review 1: the exempt part is the billing's own exempt line
      expect(req.lines[1].unit_price_agorot).toBe(10_000);
    } finally {
      await docsOff();
    }
  });

  it("second 4: an unknown VAT status has its own code and task text", async () => {
    await docsOn();
    try {
      await asUser(owner.id, (q) => q("update public.org_document_settings set vat_status = null where organization_id = $1", [org]));
      const a = await claimed(92_600);
      expect(await record(a.c.job_id, a.l, { mode: "charge", ok: true, provider_payment_id: "fake_vat_unknown" })).toEqual({ status: "paid" });
      expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'להפיק קבלה / חשבונית מס קבלה לתשלום של 926.00%' and description like '%מצב המע\"מ%'", [org]))).toBe(1);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org]));
      await docsOff();
    }
  });

  it("second 5: the provider's 'charged' on a charge a person closed as not charged keeps its status and tells once", async () => {
    const id = await billing({ amount: 92_700 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    const l = await lease(c.job_id, 2);
    await claim(c.job_id, l);
    expect(await record(c.job_id, l, { mode: "charge", ok: false, code: "x", final: true })).toMatchObject({ status: "unrecorded" });
    await asUser(owner.id, (q) => q("select public.recurring_charge_close($1, $2, 'not_charged')", [org, c.id]));
    const before = await notices("ייתכן שהלקוח חויב פעמיים");
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_after_close" })).toEqual({ status: "failed", code: "charged_after_close" });
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_after_close" })).toEqual({ status: "failed", code: "charged_after_close" });
    expect(await asAdmin(async (q) => one<{ status: string; provider_reported: string; provider_payment_id: string }>(q, "select status, provider_reported, provider_payment_id from public.recurring_charges where id = $1", [c.id]))).toEqual({ status: "failed", provider_reported: "charged", provider_payment_id: "fake_after_close" });
    expect(await notices("ייתכן שהלקוח חויב פעמיים")).toBe(before + 2);
    // third review 3: the retry the close opened is cancelled, and the cycle counts as paid
    const rows = await charges(id);
    expect(rows.find((r) => r.attempt === 2)).toMatchObject({ status: "cancelled", error_code: "charged_after_close" });
    expect(await asAdmin(async (q) => (await one<{ s: boolean }>(q, "select app.recurring_cycle_settled($1, $2) as s", [org, await cycleOf(c.id)])).s)).toBe(true);
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.recurring_cycle_settled_reason($1, $2, null) as r", [org, await cycleOf(c.id)])).r)).toBe("paid");
  });

  it("third 1: a fully taxable cycle is never split into an exempt line: figures no single line gives are refused", async () => {
    await docsOn();
    try {
      const id = await billing({ amount: 20_000 });
      await asUser(owner.id, (q) => q("update public.recurring_billing_lines set vat_exempt = false where billing_id = $1", [id]));
      await asAdmin(async (q) => {
        await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
        await q("update public.recurring_billings set prices_include_vat = false where id = $1", [id]);
      });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const cycle = await cycleOf(c.id);
      // the cycle's split moved by 1 shekel (the total kept): a derived base would have made an "exempt" rest
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.recurring_billing_cycles set net_agorot = net_agorot - 100, vat_agorot = vat_agorot + 100 where id = $1", [cycle]);
        await q("set local session_replication_role = origin");
      });
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_taxable_only" })).toEqual({ status: "paid" });
      expect(await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [cycle]))).toBe(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'להפיק קבלה / חשבונית מס קבלה לתשלום של 236.00%' and description like '%לא תאם%'", [org]))).toBe(1);
    } finally {
      await docsOff();
    }
  });

  it("third 2: a billing that stopped while the try was at the provider is told after the payment", async () => {
    const a = await claimed(93_000);
    await asUser(owner.id, (q) => q("update public.recurring_billings set status = 'paused' where id = $1", [a.id]));
    const before = await notices("חיוב אוטומטי במחזור שכבר טופל");
    expect(await record(a.c.job_id, a.l, { mode: "charge", ok: true, provider_payment_id: "fake_paused" })).toEqual({ status: "paid" });
    expect(await notices("חיוב אוטומטי במחזור שכבר טופל")).toBe(before + 2);
  });

  it("third 4: a pending charge that never named a job is cancelled, not unrecorded", async () => {
    const id = await billing({ amount: 93_100 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    await asAdmin(async (q) => {
      await q("delete from app.jobs where id = $1", [c.job_id]);
      await q("set local session_replication_role = replica");
      await q("update public.recurring_charges set job_id = null, created_at = now() - interval '2 hours' where id = $1", [c.id]);
      await q("set local session_replication_role = origin");
    });
    await asAdmin((q) => q("select app.recurring_charges_mark_stale()"));
    expect((await charges(id))[0]).toMatchObject({ status: "cancelled", error_code: "job_missing" });
  });
  it("788 ב: the first card a customer saves charges the billing's open cycle at once; a later card does not", async () => {
    const id = await billing({ amount: 94_000 });
    // a cycle made while nothing was charged automatically: it waits, with the rep's task
    await due(id);
    await runJob();
    expect(await charges(id)).toHaveLength(0);
    const cycle = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.recurring_billing_cycles where billing_id = $1 and status = 'due'", [id])).id);
    await saveCard(id);
    const rows = await charges(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attempt: 1, status: "pending", run_on: today(), amount_agorot: "94000" });
    expect(await cycleOf(rows[0].id)).toBe(cycle);
    // the same cycle is never charged twice: a second card (not the first) opens nothing
    await saveCard(id, { last4: "1111" });
    expect(await charges(id)).toHaveLength(1);
  });

  it("788 ב: nothing is charged for a settled cycle, and the guards of recurring_charge_open hold", async () => {
    const id = await billing({ amount: 94_100 });
    await due(id);
    await runJob();
    await asUser(owner.id, (q) => q("update public.recurring_billing_cycles set status = 'skipped' where organization_id = $1 and billing_id = $2", [org, id]));
    await saveCard(id);
    expect(await charges(id)).toHaveLength(0);
    // no worker takes the kind: nothing is queued either
    const other = await billing({ amount: 94_200 });
    await due(other);
    await runJob();
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, other])).r.setup_id,
    );
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'recurring.charge'"));
    try {
      expect((await webhook({ event_id: `ev788_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(setup) } })).status).toBe("recorded");
      expect(await charges(other)).toHaveLength(0);
    } finally {
      await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'recurring.charge'"));
    }
  });

  it("788 ב: a card saved on a decline's page charges that cycle at once, only when no try of it waits", async () => {
    // the next try already waits: the page's card opens nothing more
    const a = await claimed(94_300);
    const answer = await record(a.c.job_id, a.l, { mode: "charge", ok: false, code: "card_declined", final: true });
    const setup = (answer.page as { setup_id: string }).setup_id;
    await record(a.c.job_id, a.l, { mode: "page", setup_id: setup, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` });
    expect((await charges(a.id)).map((r) => [r.attempt, r.status])).toEqual([[1, "failed"], [2, "pending"]]);
    expect((await webhook({ event_id: `ev788b_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "7777", exp_month: 12, exp_year: 2036, binding: await bind(setup, "7777", 12, 2036) } })).status).toBe("recorded");
    expect(await charges(a.id)).toHaveLength(2);

    // no try was opened after the decline (no worker then): the page's card charges the cycle at once
    const b = await claimed(94_400);
    const declined = await record(b.c.job_id, b.l, { mode: "charge", ok: false, code: "card_declined", final: true });
    const page = (declined.page as { setup_id: string }).setup_id;
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'recurring.charge'"));
    try {
      await record(b.c.job_id, b.l, { mode: "page", setup_id: page, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${page}` });
    } finally {
      await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'recurring.charge'"));
    }
    expect(await charges(b.id)).toHaveLength(1);
    expect((await webhook({ event_id: `ev788c_${page}`, type: "token.saved", reference: page, organization_id: org, token: { ciphertext: CIPHER, last4: "8888", exp_month: 12, exp_year: 2036, binding: await bind(page, "8888", 12, 2036) } })).status).toBe("recorded");
    const rows = await charges(b.id);
    expect(rows.map((r) => [r.attempt, r.status])).toEqual([[1, "failed"], [2, "pending"]]);
    expect(rows[1].run_on).toBe(today());
  });

  it("fourth 2: a decline page's card moves the waiting untried try to now (never a second try)", async () => {
    const a = await claimed(95_000);
    const answer = await record(a.c.job_id, a.l, { mode: "charge", ok: false, code: "card_declined", final: true });
    const setup = (answer.page as { setup_id: string }).setup_id;
    await record(a.c.job_id, a.l, { mode: "page", setup_id: setup, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` });
    const waiting = (await charges(a.id))[1];
    expect(waiting.run_on).toBe(addDays(today(), 1));
    expect((await webhook({ event_id: `ev4_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "6666", exp_month: 12, exp_year: 2036, binding: await bind(setup, "6666", 12, 2036) } })).status).toBe("recorded");
    const rows = await charges(a.id);
    expect(rows).toHaveLength(2);
    expect(rows[1].run_on).toBe(today());
    expect(await asAdmin(async (q) => (await one<{ due: boolean }>(q, "select next_run_at <= now() as due from app.jobs where id = $1", [waiting.job_id])).due)).toBe(true);
  });

  it("fifth 1: a page after the kept card expired is not a first page: the hand cycle is not charged", async () => {
    const id = await billing({ amount: 95_100 });
    const past = addDays(today(), -60);
    await saveCard(id, { month: Number(past.slice(5, 7)), year: Number(past.slice(0, 4)) });
    // the card is expired: the cycle is made by hand
    await due(id);
    await runJob();
    expect(await charges(id)).toHaveLength(0);
    await saveCard(id, { last4: "2222" });
    expect(await charges(id)).toHaveLength(0);
  });

  it("fourth 1: a cycle opened by hand with a document request keeps its hand path; without one it is charged and its task closes", async () => {
    await docsOn();
    try {
      const id = await billing({ amount: 95_200 });
      await due(id);
      await runJob();
      const cycle = await asAdmin(async (q) => one<{ id: string; task_id: string | null; order_id: string | null }>(q, "select id, task_id, order_id from public.recurring_billing_cycles where billing_id = $1", [id]));
      expect(cycle.task_id).not.toBeNull();
      expect(await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1 and status = 'pending'", [cycle.id]))).toBe(1);
      await saveCard(id);
      expect(await charges(id)).toHaveLength(0);
    } finally {
      await docsOff();
    }
    // the orders module on, so the job makes the cycle's draft order
    await asAdmin((q) => q("insert into public.org_modules (organization_id, orders_enabled) values ($1, true) on conflict (organization_id) do update set orders_enabled = true", [org]));
    const other = await billing({ amount: 95_300 });
    await due(other);
    await runJob();
    await asAdmin((q) => q("update public.org_modules set orders_enabled = false where organization_id = $1", [org]));
    const oc = await asAdmin(async (q) => one<{ id: string; task_id: string; order_id: string | null }>(q, "select id, task_id, order_id from public.recurring_billing_cycles where billing_id = $1", [other]));
    expect(oc.order_id).not.toBeNull();
    await saveCard(other);
    const [c] = await charges(other);
    expect(c.status).toBe("pending");
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_hand_cycle" })).toEqual({ status: "paid" });
    const task = await asAdmin(async (q) => one<{ status: string; outcome: string }>(q, "select status, outcome from public.tasks where id = $1", [oc.task_id]));
    expect(task.status).toBe("done");
    expect(task.outcome).toContain("נגבה בחיוב האוטומטי");
    expect(task.outcome).toContain("ההזמנה בטיוטה נשארה; אין צורך לגבות");
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.orders where id = $1", [oc.order_id])).s)).toBe("draft");
  });
  it("fifth 2: charged after a close ends a try whose job is gone unrecorded, and one that never named a job cancelled", async () => {
    for (const [jobGone, expected] of [[true, "unrecorded"], [false, "cancelled"]] as const) {
      const id = await billing({ amount: jobGone ? 96_000 : 96_100 });
      await saveCard(id);
      await due(id);
      await runJob();
      const [c] = await charges(id);
      const l = await lease(c.job_id, 2);
      await claim(c.job_id, l);
      await record(c.job_id, l, { mode: "charge", ok: false, code: "x", final: true });
      await asUser(owner.id, (q) => q("select public.recurring_charge_close($1, $2, 'not_charged')", [org, c.id]));
      const retry = (await charges(id)).find((r) => r.attempt === 2)!;
      await asAdmin(async (q) => {
        await q("delete from app.jobs where id = $1", [retry.job_id]);
        if (!jobGone) {
          await q("set local session_replication_role = replica");
          await q("update public.recurring_charges set job_id = null where id = $1", [retry.id]);
          await q("set local session_replication_role = origin");
        }
      });
      await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: `fake_gone_${jobGone}` });
      expect((await charges(id)).find((r) => r.attempt === 2), String(jobGone)).toMatchObject({ status: expected, error_code: "charged_after_close" });
    }
  });

  it("fifth 3: a next try a saved card already opened is the retry: the decline says it will try again", async () => {
    const a = await claimed(96_200);
    const answer = await record(a.c.job_id, a.l, { mode: "charge", ok: false, code: "card_declined", final: true });
    const setup = (answer.page as { setup_id: string }).setup_id;
    // the customer saves a card on the decline's page before the failure is handled: attempt 2 opens now
    expect((await webhook({ event_id: `ev5_${setup}`, type: "token.saved", reference: setup, organization_id: org, token: { ciphertext: CIPHER, last4: "3333", exp_month: 12, exp_year: 2036, binding: await bind(setup, "3333", 12, 2036) } })).status).toBe("recorded");
    expect((await charges(a.id)).map((r) => [r.attempt, r.status])).toEqual([[1, "failed"], [2, "pending"]]);
    const failed = await notices("חיוב אוטומטי נכשל");
    const stopped = await notices("החיוב האוטומטי לא ינוסה שוב");
    await record(a.c.job_id, a.l, { mode: "page", setup_id: setup, ok: false, code: "timeout" });
    expect(await notices("חיוב אוטומטי נכשל")).toBe(failed + 2);
    expect(await notices("החיוב האוטומטי לא ינוסה שוב")).toBe(stopped);
    expect(await charges(a.id)).toHaveLength(2);
  });

  it("fifth 4: a paid hand cycle's new document request that fails gets 021424's manual text on its new task", async () => {
    const id = await billing({ amount: 96_300 });
    await due(id);
    await runJob();
    const hand = await asAdmin(async (q) => one<{ id: string; task_id: string }>(q, "select id, task_id from public.recurring_billing_cycles where billing_id = $1", [id]));
    await docsOn();
    try {
      await saveCard(id);
      const [c] = await charges(id);
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_hand_doc" })).toEqual({ status: "paid" });
      const now = await asAdmin(async (q) => one<{ task_id: string; old_status: string }>(q, "select c.task_id, (select t.status from public.tasks t where t.id = $2) as old_status from public.recurring_billing_cycles c where c.id = $1", [hand.id, hand.task_id]));
      expect(now.old_status).toBe("done");
      expect(now.task_id).not.toBe(hand.task_id);
      expect(await asAdmin(async (q) => (await one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [now.task_id])).d)).toBe(REQUESTED_TEXT);
      await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', error_code = 'customer_invalid', finished_at = now() where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [hand.id]));
      expect(await asAdmin(async (q) => (await one<{ d: string }>(q, "select description as d from public.tasks where id = $1", [now.task_id])).d)).toBe(MANUAL_TEXT);
    } finally {
      await docsOff();
    }
  });

  it("fifth 4: the stop makes no 'collect by hand' task", async () => {
    const id = await billing({ amount: 96_400 });
    await saveCard(id);
    await due(id);
    await runJob();
    const [c] = await charges(id);
    // a try that never named a job: the stop ends it cancelled (job_missing), which alone would ask to collect by hand
    await asAdmin(async (q) => {
      await q("delete from app.jobs where id = $1", [c.job_id]);
      await q("set local session_replication_role = replica");
      await q("update public.recurring_charges set job_id = null where id = $1", [c.id]);
      await q("set local session_replication_role = origin");
    });
    const manual = () => asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and title like 'גבייה ידנית:%'", [org]));
    const before = await manual();
    expect(await asUser(manager.id, async (q) => (await one<{ r: { stopped: number } }>(q, "select public.recurring_charge_stop($1, $2) as r", [org, await cycleOf(c.id)])).r.stopped)).toBe(1);
    expect((await charges(id))[0]).toMatchObject({ status: "cancelled", error_code: "job_missing" });
    expect(await manual()).toBe(before);
  });
});
