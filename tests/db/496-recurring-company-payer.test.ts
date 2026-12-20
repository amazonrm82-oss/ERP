import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Compose = Record<string, unknown>;

/**
 * SUB-06, owner (803) ב: a company's recurring billing (no contact of its own) whose live deal names a live contact is charged
 * automatically, and the paid charge records ONE confirmed credit payment on the deal AND that deal's contact; the cycle's
 * document names that payment and is invoiced to the company; the card-update notice goes to the same contact. A binned deal
 * contact leaves the deal alone; a binned deal, a moved deal or no deal = no payer.
 */
describe("a company's billing whose deal has a contact is charged (SUB-06, 803 ב)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let zone: string;
  let priorSecret: string | null = null;
  let priorSeen: string | null = null;
  let priorMessageSeen: string | null = null;
  let priorInvoiceFake: string | null = null;
  let n = 0;
  const SECRET = "recurring-test-binding-secret-0123456789";
  const CIPHER = "ps1.1.AAAAAAAAAAAAAAAA.QUJDREVGR0g.BBBBBBBBBBBBBBBBBBBBBB";
  const SITE = "https://mexuz.test";
  const FEATURES = { recurring_billing: true, recurring_auto_charge: true, payments: true, products: true, documents: true, orders: true, sms: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: zone });

  const contactWith = (o: string, u: U, email: string) =>
    asUser(u.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, email) values ($1, 'דנה', $2, $3) returning id", [o, u.id, email])).id,
    );
  /** a valid Israeli company number, a new one each time (the check digit of app.valid_israeli_id) */
  const taxId = () => {
    const body = `5${String(1000000 + Math.floor(Math.random() * 8999999)).slice(0, 7)}`;
    const sum = [...body].reduce((acc, ch, i) => {
      const v = Number(ch) * (i % 2 === 0 ? 1 : 2);
      return acc + (v > 9 ? v - 9 : v);
    }, 0);
    return `${body}${(10 - (sum % 10)) % 10}`;
  };
  const companyWith = (o: string, u: U) =>
    asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.companies (organization_id, name, owner_id, tax_id, address_line, city) values ($1, $2, $3, $4, 'הרצל 1', 'תל אביב') returning id",
          [o, `חברה ${++n}`, u.id, taxId()],
        )
      ).id,
    );
  const dealOf = async (o: string, u: U, company: string, contact: string | null) => {
    const stage = await asAdmin(async (q) =>
      one<{ pipeline_id: string; id: string }>(
        q,
        "select s.pipeline_id, s.id from public.stages s join public.pipelines p on p.organization_id = s.organization_id and p.id = s.pipeline_id where s.organization_id = $1 and s.kind = 'open' and p.deleted_at is null order by p.is_default desc, s.position limit 1",
        [o],
      ),
    );
    return asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, company_id, contact_id, owner_id) values ($1, 'מנוי חברה', $2, $3, $4, $5, $6) returning id",
          [o, stage.pipeline_id, stage.id, company, contact, u.id],
        )
      ).id,
    );
  };
  const webhook = (event: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  const bind = (o: string, setup: string) =>
    asAdmin(async (q) =>
      (
        await one<{ b: string }>(
          q,
          "select encode(extensions.hmac(convert_to($1, 'UTF8'), convert_to($2, 'UTF8'), 'sha256'), 'hex') as b",
          [`mexuz-recurring-token|${o}|${setup}|${CIPHER}|4242|12|2035`, SECRET],
        )
      ).b,
    );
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
  const claim = (job: string, l: string) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.recurring_charge_claim($1, $2) as r", [job, l])).r);
  const record = (job: string, l: string, result: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.recurring_charge_record($1, $2, $3) as r", [job, l, JSON.stringify(result)])).r);
  const saveCard = async (id: string) => {
    const setup = await asUser(owner.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [org, id])).r.setup_id,
    );
    const job = await asAdmin(async (q) => (await one<{ job_id: string }>(q, "select job_id from app.recurring_charge_setups where id = $1", [setup])).job_id);
    const l = await lease(job);
    await claim(job, l);
    await record(job, l, { mode: "page", setup_id: setup, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` });
    const answer = await webhook({
      event_id: `ev_${setup}`,
      type: "token.saved",
      reference: setup,
      organization_id: org,
      token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(org, setup) },
    });
    expect(answer.status).toBe("recorded");
  };
  const companyBilling = async (company: string, deal: string | null, card = true) => {
    const id = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, company_id, deal_id, name, cycle, start_date, billing_day, commitment_months, prices_include_vat) values ($1, $2, $3, 'מנוי חברה', 'monthly', $4, 5, 0, true) returning id",
          [org, company, deal, today()],
        )
      ).id,
    );
    await asUser(owner.id, (q) =>
      q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot, vat_exempt) values ($1, $2, 'דמי מנוי', 12345, true)", [org, id]),
    );
    if (card) await saveCard(id);
    return id;
  };
  const payer = (o: string, billing: string) =>
    asAdmin(async (q) => (await one<{ p: { contact_id: string | null; deal_id: string | null } | null }>(q, "select app.recurring_charge_payer($1, $2) as p", [o, billing])).p);
  const firstCharge = async (id: string) => {
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
    await asAdmin((q) => q("select app.run_recurring_billings($1)", [[org]]));
    return asAdmin(async (q) =>
      one<{ id: string; job_id: string; cycle_id: string }>(q, "select id, job_id, cycle_id from public.recurring_charges where billing_id = $1 and attempt = 1", [id]),
    );
  };
  const composeEmail = async (job: string) => {
    const l = await asAdmin(async (q) =>
      (
        await one<{ lease_id: string }>(
          q,
          `with l as (select gen_random_uuid() as id)
           update app.jobs j set status = 'running', lease_id = l.id, send_checked_lease = l.id, usage_counted = true, attempts = 1,
                                 locked_until = now() + interval '5 minutes', composed_lease = null
             from l where j.id = $1 returning j.lease_id`,
          [job],
        )
      ).lease_id,
    );
    return asService(async (q) => (await one<{ r: Compose }>(q, "select public.email_job_compose($1, $2, $3) as r", [job, l, SITE])).r);
  };

  beforeAll(async () => {
    const zones = ["Asia/Jerusalem", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland"];
    zone = zones.find((z) => {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hour12: false }).format(new Date()));
      return hour >= 9 && hour <= 21;
    })!;
    owner = await createUser("cpayer-owner");
    org = await createOrg(owner.id, "עסק המנויים");
    await addMember(org, owner.id, "admin", "cpayer-admin");
    outsider = await createUser("cpayer-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify(FEATURES)]);
      await q("update public.organizations set timezone = $2, phone = '03-5550000' where id = any($1::uuid[])", [[org, otherOrg], zone]);
      await q("insert into app.settings (key, value) values ('recurring_charge_fake', 'on') on conflict (key) do update set value = excluded.value");
      priorSecret = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_method_signing_secret'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_method_signing_secret', $1) on conflict (key) do update set value = excluded.value", [SECRET]);
      priorInvoiceFake = (await q<{ v: string }>("select value as v from app.settings where key = 'invoice_provider_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('invoice_provider_fake', 'on') on conflict (key) do update set value = excluded.value");
      priorSeen = (await q<{ v: string | null }>("select last_claimed_at::text as v from app.job_kind_seen where kind = 'recurring.charge'")).rows[0]?.v ?? null;
      priorMessageSeen = (await q<{ v: string | null }>("select last_claimed_at::text as v from app.job_kind_seen where kind = 'message.send'")).rows[0]?.v ?? null;
      await q("update app.job_kind_seen set last_claimed_at = now() where kind in ('recurring.charge', 'message.send')");
    });
    for (const o of [org, otherOrg]) {
      await asUser(o === org ? owner.id : outsider.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [o]));
    }
  });

  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.settings where key = 'recurring_charge_fake'");
      if (priorSecret === null) await q("delete from app.settings where key = 'billing_method_signing_secret'");
      else await q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [priorSecret]);
      if (priorInvoiceFake === null) await q("delete from app.settings where key = 'invoice_provider_fake'");
      else await q("update app.settings set value = $1 where key = 'invoice_provider_fake'", [priorInvoiceFake]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'recurring.charge'", [priorSeen]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'message.send'", [priorMessageSeen]);
    });
  });

  it("charges, records the payment on the deal and its contact, and the cycle's document names that payment and customer", async () => {
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'tax_invoice' where organization_id = $1", [org]));
    try {
      const company = await companyWith(org, owner);
      const person = await contactWith(org, owner, "payer@example.test");
      const deal = await dealOf(org, owner, company, person);
      const id = await companyBilling(company, deal);
      expect(await payer(org, id)).toEqual({ contact_id: person, deal_id: deal });
      const c = await firstCharge(id);
      expect(c?.job_id).toBeTruthy();
      const l = await lease(c.job_id);
      const claimed = await claim(c.job_id, l);
      expect(claimed).toMatchObject({ mode: "charge", charge_id: c.id });
      expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_company_charge" })).toEqual({ status: "paid" });
      const paid = await asAdmin(async (q) =>
        one<{ payment_id: string; status: string }>(q, "select payment_id, status from public.recurring_charges where id = $1", [c.id]),
      );
      expect(paid.status).toBe("paid");
      // ONE confirmed credit payment, on the deal AND the deal's contact
      const payments = await asAdmin(async (q) =>
        (
          await q<{ id: string; deal_id: string; contact_id: string; status: string; method: string; amount_agorot: string }>(
            "select id, deal_id, contact_id, status, method, amount_agorot::text from public.payments where organization_id = $1 and (deal_id = $2 or contact_id = $3)",
            [org, deal, person],
          )
        ).rows,
      );
      expect(payments).toEqual([{ id: paid.payment_id, deal_id: deal, contact_id: person, status: "confirmed", method: "credit", amount_agorot: "12345" }]);
      // the document: a tax invoice-receipt naming that payment, on the deal and invoiced to the COMPANY (no contact: the
      // company's billing details and external_ref company:<id>, as a cycle collected by hand); PAY-02's same customer holds
      const request = await asAdmin(async (q) =>
        one<{ doc_type: string; ids: string[]; deal_id: string | null; contact_id: string | null; company_id: string | null }>(
          q,
          "select payload ->> 'doc_type' as doc_type, array(select jsonb_array_elements_text(payload -> 'payment_ids')) as ids, source ->> 'deal_id' as deal_id, source ->> 'contact_id' as contact_id, source ->> 'company_id' as company_id from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1",
          [c.cycle_id],
        ),
      );
      expect(request).toEqual({ doc_type: "tax_invoice_receipt", ids: [paid.payment_id], deal_id: deal, contact_id: null, company_id: company });
      expect(
        await asAdmin(async (q) =>
          (await one<{ ok: boolean }>(q, "select app.money_same_customer_doc($1, $2, null, $3, p.deal_id, p.contact_id, null) as ok from public.payments p where p.id = $4", [org, deal, company, paid.payment_id])).ok,
        ),
      ).toBe(true);
      const customer = await asAdmin(async (q) =>
        one<{ ref: string }>(q, "select payload -> 'customer' ->> 'external_ref' as ref from app.invoice_issue_requests where source ->> 'kind' = 'recurring_cycle' and source ->> 'id' = $1", [c.cycle_id]),
      );
      expect(customer.ref).toBe(`company:${company}`);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_document_settings set recurring_cycle_document = 'none' where organization_id = $1", [org]));
    }
  });

  it("a declined charge's card-update notice goes to the same contact the payment would sit on", async () => {
    const company = await companyWith(org, owner);
    const person = await contactWith(org, owner, "notice-payer@example.test");
    const deal = await dealOf(org, owner, company, person);
    const id = await companyBilling(company, deal);
    const c = await firstCharge(id);
    const l = await lease(c.job_id);
    expect(await claim(c.job_id, l)).toMatchObject({ mode: "charge" });
    const declined = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    expect(declined.status).toBe("page");
    const setup = (declined.page as { setup_id: string }).setup_id;
    const url = `https://pay.fake-payments.invalid/card/${setup}`;
    await record(c.job_id, l, { mode: "page", setup_id: setup, ok: true, hosted_url: url });
    const rows = await asAdmin(async (q) =>
      (await q<{ outcome: string; job_id: string | null; contact_id: string | null }>("select outcome, job_id, contact_id from app.recurring_card_update_messages where cycle_id = $1", [c.cycle_id])).rows,
    );
    expect(rows).toMatchObject([{ outcome: "queued", contact_id: person }]);
    expect((await payer(org, id))?.contact_id).toBe(person);
    const answer = await composeEmail(rows[0].job_id!);
    expect(answer.to).toBe("notice-payer@example.test");
    expect(answer.text as string).toContain(url);
  });

  it("a deal's binned contact leaves the deal alone; a binned deal, a moved deal or no deal is still no payer", async () => {
    const company = await companyWith(org, owner);
    // the deal's contact in the bin: the deal alone, as 021527 does for a binned own contact
    const gone = await contactWith(org, owner, "gone-payer@example.test");
    const goneDeal = await dealOf(org, owner, company, gone);
    const goneBilling = await companyBilling(company, goneDeal);
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [gone]));
    expect(await payer(org, goneBilling)).toEqual({ contact_id: null, deal_id: goneDeal });
    // the contact goes to the bin between the claim and the provider's answer: the payment is recorded on the deal alone
    const later = await contactWith(org, owner, "later-payer@example.test");
    const laterDeal = await dealOf(org, owner, company, later);
    const laterBilling = await companyBilling(company, laterDeal);
    const c = await firstCharge(laterBilling);
    const l = await lease(c.job_id);
    expect(await claim(c.job_id, l)).toMatchObject({ mode: "charge", charge_id: c.id });
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [later]));
    expect(await record(c.job_id, l, { mode: "charge", ok: true, provider_payment_id: "fake_binned_contact" })).toEqual({ status: "paid" });
    const paid = await asAdmin(async (q) =>
      one<{ deal_id: string | null; contact_id: string | null; status: string }>(
        q,
        "select p.deal_id, p.contact_id, p.status from public.recurring_charges r join public.payments p on p.id = r.payment_id where r.id = $1",
        [c.id],
      ),
    );
    expect(paid).toEqual({ deal_id: laterDeal, contact_id: null, status: "confirmed" });
    // an unrecorded charge closed by hand as charged in that case: the payment is recorded on the deal alone too
    const closer = await contactWith(org, owner, "closer-payer@example.test");
    const closerDeal = await dealOf(org, owner, company, closer);
    const closerBilling = await companyBilling(company, closerDeal);
    const u = await firstCharge(closerBilling);
    // the second try finds the billing paused: the first try may have reached the provider, so it ends unrecorded
    await asUser(owner.id, (q) => q("update public.recurring_billings set status = 'paused' where id = $1", [closerBilling]));
    const l2 = await lease(u.job_id, 2);
    expect(await claim(u.job_id, l2)).toEqual({ refused: "billing_inactive" });
    await asUser(owner.id, (q) => q("update public.recurring_billings set status = 'active' where id = $1", [closerBilling]));
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [closer]));
    expect(await asUser(owner.id, async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_close($1, $2, 'charged') as r", [org, u.id])).r.status)).toBe("paid");
    const closed = await asAdmin(async (q) =>
      one<{ deal_id: string | null; contact_id: string | null; close_outcome: string }>(
        q,
        "select p.deal_id, p.contact_id, r.close_outcome from public.recurring_charges r join public.payments p on p.id = r.payment_id where r.id = $1",
        [u.id],
      ),
    );
    expect(closed).toEqual({ deal_id: closerDeal, contact_id: null, close_outcome: "charged" });
    // the deal in the bin
    const binnedPerson = await contactWith(org, owner, "binned-deal@example.test");
    const binnedDeal = await dealOf(org, owner, company, binnedPerson);
    const binnedBilling = await companyBilling(company, binnedDeal, false);
    await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [binnedDeal]));
    expect(await payer(org, binnedBilling)).toBeNull();
    // no deal at all
    expect(await payer(org, await companyBilling(company, null, false))).toBeNull();
    // a deal that moved to another company of the business never pays for this one
    const movedPerson = await contactWith(org, owner, "moved@example.test");
    const movedDeal = await dealOf(org, owner, company, movedPerson);
    const movedBilling = await companyBilling(company, movedDeal, false);
    expect((await payer(org, movedBilling))?.contact_id).toBe(movedPerson);
    const otherCompany = await companyWith(org, owner);
    await asAdmin((q) => q("update public.deals set company_id = $2 where id = $1", [movedDeal, otherCompany]));
    expect(await payer(org, movedBilling)).toBeNull();
    // unchanged (021527): a company's deal with no contact is the payer's deal alone
    const bare = await dealOf(org, owner, company, null);
    expect(await payer(org, await companyBilling(company, bare, false))).toEqual({ contact_id: null, deal_id: bare });
  });

  it("a contact's own billing keeps its contact and deal; a binned own contact never moves to the deal's contact", async () => {
    const company = await companyWith(org, owner);
    const own = await contactWith(org, owner, "own@example.test");
    const deal = await dealOf(org, owner, company, own);
    const id = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, deal_id, name, cycle, start_date, billing_day, commitment_months, prices_include_vat) values ($1, $2, $3, 'מנוי', 'monthly', $4, 5, 0, true) returning id",
          [org, own, deal, today()],
        )
      ).id,
    );
    expect(await payer(org, id)).toEqual({ contact_id: own, deal_id: deal });
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [own]));
    // 021527's answer for a binned own contact: the deal alone
    expect(await payer(org, id)).toEqual({ contact_id: null, deal_id: deal });
  });

  it("another business never reaches the payer", async () => {
    const company = await companyWith(org, owner);
    const person = await contactWith(org, owner, "cross@example.test");
    const deal = await dealOf(org, owner, company, person);
    const id = await companyBilling(company, deal, false);
    expect(await payer(otherOrg, id)).toBeNull();
    expect((await payer(org, id))?.contact_id).toBe(person);
    // no role may call the payer rule
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(
        await asAdmin(async (q) => (await one<{ p: boolean }>(q, "select has_function_privilege($1, 'app.recurring_charge_payer(uuid, uuid)', 'execute') as p", [role])).p),
        role,
      ).toBe(false);
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.payments where organization_id = $1", [otherOrg]))).toBe(0);
  });
});
