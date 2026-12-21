import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES, RECURRING_CARD_UPDATE_WORDING_VERSION } from "../../src/features/message-templates/templates";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Compose = Record<string, unknown>;

/**
 * SUB-08, owner (789) ב "כהודעת שירות": the first failure of a cycle's automatic charge, once the provider's page to update the
 * card was made, queues ONE service message (type collection, template marked recurring_card_update) to the billing's contact.
 * The composers fill the link only from the stored page and refuse once the card was saved, the cycle settled or the switch
 * went off.
 */
describe("the card-update notice after a failed automatic charge (SUB-08, 789 ב)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let zone: string;
  let priorSecret: string | null = null;
  let priorSeen: string | null = null;
  let priorMessageSeen: string | null = null;
  let priorKey: string | null = null;
  let n = 0;
  const SECRET = "recurring-test-binding-secret-0123456789";
  const CIPHER = "ps1.1.AAAAAAAAAAAAAAAA.QUJDREVGR0g.BBBBBBBBBBBBBBBBBBBBBB";
  const SITE = "https://mexuz.test";
  const FEATURES = { recurring_billing: true, recurring_auto_charge: true, payments: true, products: true, documents: true, orders: true, sms: true };
  const LINK_FIELD = "{קישור לעדכון כרטיס}";

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: zone });

  const contactWith = (o: string, u: U, values: { email?: string | null; phone?: string | null; locale?: string | null; channel?: string | null }) =>
    asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, email, phone, preferred_locale, preferred_channel) values ($1, 'רות', $2, $3, $4, $5, $6) returning id",
          [o, u.id, values.email ?? null, values.phone ?? null, values.locale ?? null, values.channel ?? null],
        )
      ).id,
    );
  const billing = async (contact: string, o = org, u: U = owner) => {
    const id = await asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day, commitment_months, prices_include_vat) values ($1, $2, 'מנוי', 'monthly', $3, 5, 0, true) returning id",
          [o, contact, today()],
        )
      ).id,
    );
    await asUser(u.id, (q) =>
      q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot, vat_exempt) values ($1, $2, 'דמי מנוי', 12345, true)", [o, id]),
    );
    return id;
  };
  const webhook = (event: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: { status: string } }>(q, "select public.recurring_charge_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  const bind = (o: string, setup: string, last4 = "4242", month = 12, year = 2035) =>
    asAdmin(async (q) =>
      (
        await one<{ b: string }>(
          q,
          "select encode(extensions.hmac(convert_to($1, 'UTF8'), convert_to($2, 'UTF8'), 'sha256'), 'hex') as b",
          [`mexuz-recurring-token|${o}|${setup}|${CIPHER}|${last4}|${month}|${year}`, SECRET],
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
  const saveCard = async (id: string, o = org, u: U = owner) => {
    const setup = await asUser(u.id, async (q) =>
      (await one<{ r: { setup_id: string } }>(q, "select public.recurring_charge_setup_begin($1, $2, gen_random_uuid(), 'fake') as r", [o, id])).r.setup_id,
    );
    const job = await asAdmin(async (q) => (await one<{ job_id: string }>(q, "select job_id from app.recurring_charge_setups where id = $1", [setup])).job_id);
    const l = await lease(job);
    await claim(job, l);
    await record(job, l, { mode: "page", setup_id: setup, ok: true, hosted_url: `https://pay.fake-payments.invalid/card/${setup}` });
    const answer = await webhook({
      event_id: `ev_${setup}`,
      type: "token.saved",
      reference: setup,
      organization_id: o,
      token: { ciphertext: CIPHER, last4: "4242", exp_month: 12, exp_year: 2035, binding: await bind(o, setup) },
    });
    expect(answer.status).toBe("recorded");
  };
  const firstCharge = async (id: string, o = org) => {
    await asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [o]);
      await q("update public.recurring_billings set next_cycle_on = $2 where id = $1", [id, today()]);
    });
    await asAdmin((q) => q("select app.run_recurring_billings($1)", [[o]]));
    return asAdmin(async (q) => one<{ id: string; job_id: string; cycle_id: string }>(q, "select id, job_id, cycle_id from public.recurring_charges where billing_id = $1 and attempt = 1", [id]));
  };
  /** the cycle's first charge declined, then the worker's page (made, or not); answers the charge and the page */
  const decline = async (id: string, page: "ok" | "failed" = "ok", o = org) => {
    const c = await firstCharge(id, o);
    const l = await lease(c.job_id);
    await claim(c.job_id, l);
    const declined = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
    expect(declined.status).toBe("page");
    const setup = (declined.page as { setup_id: string }).setup_id;
    const url = `https://pay.fake-payments.invalid/card/${setup}`;
    await record(c.job_id, l, page === "ok" ? { mode: "page", setup_id: setup, ok: true, hosted_url: url } : { mode: "page", setup_id: setup, ok: false, code: "timeout" });
    return { ...c, setup, url };
  };
  const notice = (cycle: string) =>
    asAdmin(async (q) =>
      (
        await q<{ outcome: string; job_id: string | null; channel: string | null; contact_id: string | null }>(
          "select outcome, job_id, channel, contact_id from app.recurring_card_update_messages where cycle_id = $1",
          [cycle],
        )
      ).rows,
    );
  const jobOf = (job: string) =>
    asAdmin(async (q) => one<{ payload: Record<string, unknown>; status: string; last_error: string | null }>(q, "select payload, status, last_error from app.jobs where id = $1", [job]));
  /** the job as the worker holds it after the send check passed and counted it */
  const hold = (job: string) =>
    asAdmin(async (q) =>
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
  const composeEmail = async (job: string) => {
    const l = await hold(job);
    return asService(async (q) => (await one<{ r: Compose }>(q, "select public.email_job_compose($1, $2, $3) as r", [job, l, SITE])).r);
  };
  const composeSms = async (job: string) => {
    const l = await hold(job);
    return asAdmin(async (q) => (await one<{ r: Compose }>(q, "select app.sms_compose_core($1, $2, $3) as r", [job, l, SITE])).r);
  };
  const setSwitch = (on: boolean, o = org, u: U = owner) =>
    asUser(u.id, (q) => q("update public.org_document_settings set recurring_charge_customer_notice = $2 where organization_id = $1", [o, on]));
  const flow = async (values: { email?: string | null; phone?: string | null; locale?: string | null; channel?: string | null } = { email: "ruth@example.test" }) => {
    const contact = await contactWith(org, owner, values);
    const id = await billing(contact);
    await saveCard(id);
    return { contact, id };
  };

  beforeAll(async () => {
    const zones = ["Asia/Jerusalem", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland"];
    zone = zones.find((z) => {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hour12: false }).format(new Date()));
      return hour >= 9 && hour <= 21;
    })!;
    owner = await createUser("cardupd-owner");
    org = await createOrg(owner.id, "עסק המנויים");
    await addMember(org, owner.id, "admin", "cardupd-admin");
    outsider = await createUser("cardupd-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify(FEATURES)]);
      await q("update public.organizations set timezone = $2, phone = '03-5550000' where id = any($1::uuid[])", [[org, otherOrg], zone]);
      await q("insert into app.settings (key, value) values ('recurring_charge_fake', 'on') on conflict (key) do update set value = excluded.value");
      priorSecret = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_method_signing_secret'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_method_signing_secret', $1) on conflict (key) do update set value = excluded.value", [SECRET]);
      priorKey = (await q<{ v: string }>("select value as v from app.settings where key = 'consent_hash_key'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('consent_hash_key', 'cardupd-key') on conflict (key) do update set value = excluded.value");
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
      if (priorKey === null) await q("delete from app.settings where key = 'consent_hash_key'");
      else await q("update app.settings set value = $1 where key = 'consent_hash_key'", [priorKey]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'recurring.charge'", [priorSeen]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'message.send'", [priorMessageSeen]);
    });
  });

  it("the switch is on by default and only owners and admins change it; the new tables have no grants", async () => {
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select recurring_charge_customer_notice as v from public.org_document_settings where organization_id = $1", [org])).v)).toBe(true);
    const member = await addMember(org, owner.id, "member", `cardupd-member-${++n}`);
    const changed = await asUser(member.id, (q) => q("update public.org_document_settings set recurring_charge_customer_notice = false where organization_id = $1", [org]));
    expect(changed.rowCount).toBe(0);
    for (const table of ["app.recurring_card_update_messages", "app.recurring_card_update_template_seeds"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect(await asAdmin(async (q) => (await one<{ p: boolean }>(q, "select has_table_privilege($1, $2, 'select') as p", [role, table])).p), `${role} ${table}`).toBe(false);
      }
    }
    for (const fn of ["app.recurring_card_update_queue(uuid)", "app.recurring_card_update_url(uuid, uuid)", "app.recurring_card_update_refusal(uuid, app.jobs, uuid)"]) {
      for (const role of ["authenticated", "service_role"]) {
        expect(await asAdmin(async (q) => (await one<{ p: boolean }>(q, "select has_function_privilege($1, $2::regprocedure, 'execute') as p", [role, fn])).p), `${role} ${fn}`).toBe(false);
      }
    }
  });

  it("queues ONE service message on the first failure with a page; the link is never in the payload, a task or the audit log", async () => {
    const { contact, id } = await flow({ email: "ruth@example.test" });
    const c = await decline(id);
    const rows = await notice(c.cycle_id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "queued", channel: "email", contact_id: contact });
    const job = await jobOf(rows[0].job_id!);
    expect(Object.keys(job.payload).sort()).toEqual(["channel", "contact_id", "event_at", "message_type", "recurring_charge_id", "template_id"]);
    expect(job.payload).toMatchObject({ channel: "email", message_type: "collection", contact_id: contact, recurring_charge_id: c.id });
    expect(JSON.stringify(job.payload)).not.toContain("https://");
    // valid until the end of the last retry's day (day 7)
    const end = await asAdmin(async (q) => (await one<{ d: string }>(q, "select to_char(($1::timestamptz) at time zone $2, 'YYYY-MM-DD HH24:MI') as d", [job.payload.event_at, zone])).d);
    const last = new Date(`${today()}T12:00:00Z`);
    last.setUTCDate(last.getUTCDate() + 8);
    expect(end).toBe(`${last.toISOString().slice(0, 10)} 00:00`);
    // the templates were seeded once per channel (DRAFT wording)
    const templates = await asAdmin(async (q) =>
      (await q<{ channel: string; subject: string | null; body: string; wording_version: string; message_type: string }>("select channel, subject, body, wording_version, message_type from public.message_templates where organization_id = $1 and notice_kind = 'recurring_card_update' and locale <> 'en' order by channel", [org])).rows,
    );
    expect(templates).toEqual(
      [...DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES]
        .sort((a, b) => a.channel.localeCompare(b.channel))
        .map((t) => ({ channel: t.channel, subject: t.subject, body: t.body, wording_version: RECURRING_CARD_UPDATE_WORDING_VERSION, message_type: t.messageType })),
    );
    // the composer fills the link from the stored page only, and makes it clickable
    const answer = await composeEmail(rows[0].job_id!);
    expect(answer.to).toBe("ruth@example.test");
    expect(answer.text as string).toContain(c.url);
    expect(answer.links).toEqual([c.url]);
    expect(answer.list_unsubscribe ?? null).toBeNull();
    expect(answer.subject as string).not.toContain("פרסומת");
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and description like $2", [org, `%${c.setup}%`]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and changes::text like $2", [org, `%${c.setup}%`]))).toBe(0);
    // the next tries' failures queue nothing more for the cycle
    const second = await asAdmin(async (q) => one<{ job_id: string }>(q, "select job_id from public.recurring_charges where cycle_id = $1 and attempt = 2", [c.cycle_id]));
    const l2 = await lease(second.job_id);
    await claim(second.job_id, l2);
    const again = await record(second.job_id, l2, { mode: "charge", ok: false, code: "card_declined", final: true });
    await record(second.job_id, l2, { mode: "page", setup_id: (again.page as { setup_id: string }).setup_id, ok: true, hosted_url: "https://pay.fake-payments.invalid/card/x2" });
    expect(await notice(c.cycle_id)).toHaveLength(1);
  });

  it("nothing is queued without a page; a switch off or no address are recorded without a job; a pause or no worker still queue", async () => {
    const noPage = await flow();
    const c1 = await decline(noPage.id, "failed");
    expect(await notice(c1.cycle_id)).toHaveLength(0);

    await setSwitch(false);
    const off = await flow();
    const c2 = await decline(off.id);
    expect(await notice(c2.cycle_id)).toMatchObject([{ outcome: "off", job_id: null }]);
    await setSwitch(true);

    const bare = await flow({ email: null, phone: null });
    const c3 = await decline(bare.id);
    expect(await notice(c3.cycle_id)).toMatchObject([{ outcome: "no_address", job_id: null }]);

    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set paused = true, reason = excluded.reason", [org]));
    let pausedJob: string;
    try {
      // review 2: queued anyway; the queue (and the composer) wait while the business is paused
      const paused = await flow();
      const c4 = await decline(paused.id);
      const [row] = await notice(c4.cycle_id);
      expect(row).toMatchObject({ outcome: "queued", channel: "email" });
      pausedJob = row.job_id!;
      expect(await composeEmail(pausedJob)).toEqual({ refused: "paused" });
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
    // after the resume it goes
    expect((await composeEmail(pausedJob)).to).toBe("ruth@example.test");

    // no worker took message jobs in the last day
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'message.send'"));
    try {
      // review 2: queued anyway; it waits in the queue until a worker takes the channel, at most to the day-7 end
      const idle = await flow();
      const c5 = await decline(idle.id);
      const [row] = await notice(c5.cycle_id);
      expect(row).toMatchObject({ outcome: "queued", channel: "email" });
      expect((await jobOf(row.job_id!)).status).toBe("queued");
    } finally {
      await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'message.send'"));
    }
  });

  it("switching the notice off cancels the waiting message; the composer refuses it too", async () => {
    const { id } = await flow();
    const c = await decline(id);
    const [row] = await notice(c.cycle_id);
    expect(row.outcome).toBe("queued");
    await setSwitch(false);
    try {
      expect(await jobOf(row.job_id!)).toMatchObject({ status: "refused", last_error: "refused:notice_off" });
      expect((await notice(c.cycle_id))[0].outcome).toBe("cancelled");
    } finally {
      await setSwitch(true);
    }
  });

  it("the composer refuses once the card was saved or the cycle settled, and a page moved off the provider's hosts", async () => {
    // the customer saved a card on the page
    const saved = await flow();
    const a = await decline(saved.id);
    const [ra] = await notice(a.cycle_id);
    expect(
      (await webhook({ event_id: `ev_saved_${a.setup}`, type: "token.saved", reference: a.setup, organization_id: org, token: { ciphertext: CIPHER, last4: "1111", exp_month: 12, exp_year: 2036, binding: await bind(org, a.setup, "1111", 12, 2036) } })).status,
    ).toBe("recorded");
    expect(await composeEmail(ra.job_id!)).toEqual({ refused: expect.stringMatching(/^(card_saved|cycle_settled)$/) });

    // the rep collected by hand ("נגבה ידנית, לעצור ניסיונות")
    const stopped = await flow();
    const b = await decline(stopped.id);
    const [rb] = await notice(b.cycle_id);
    expect(await asUser(owner.id, async (q) => (await one<{ r: unknown }>(q, "select public.recurring_charge_stop($1, $2) as r", [org, b.cycle_id])).r)).toBeTruthy();
    expect(await composeEmail(rb.job_id!)).toEqual({ refused: "cycle_settled" });

    // the stored page is the only source of the link: one moved to another host is never sent
    const moved = await flow();
    const d = await decline(moved.id);
    const [rd] = await notice(d.cycle_id);
    await asAdmin((q) => q("update app.recurring_charge_setups set hosted_url = 'https://evil.example/card' where id = $1", [d.setup]));
    expect(await composeEmail(rd.job_id!)).toEqual({ refused: "page_gone" });
  });

  it("by SMS on the contact's own phone, the link filled from the stored page", async () => {
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    const { id } = await flow({ phone: "050-1234567", email: null, channel: "sms" });
    const c = await decline(id);
    const [row] = await notice(c.cycle_id);
    expect(row).toMatchObject({ outcome: "queued", channel: "sms" });
    const answer = await composeSms(row.job_id!);
    expect(answer.text as string).toContain(c.url);
  });

  it("an English customer gets only the English template", async () => {
    const { id } = await flow({ email: "eng@example.test", locale: "en" });
    const c = await decline(id);
    const [row] = await notice(c.cycle_id);
    expect(row.outcome).toBe("queued");
    const job = await jobOf(row.job_id!);
    const tpl = await asAdmin(async (q) => one<{ locale: string; notice_kind: string }>(q, "select locale, notice_kind from public.message_templates where id = $1", [job.payload.template_id]));
    expect(tpl).toEqual({ locale: "en", notice_kind: "recurring_card_update" });
    const answer = await composeEmail(row.job_id!);
    expect(answer.text as string).toMatch(/^Hello /);
    expect(answer.text as string).toContain(c.url);
  });

  it("review 1: both languages' SMS stay under the service cap with a 40-character name and a 120-character page", async () => {
    await asAdmin((q) => q("select app.seed_recurring_card_update_templates($1)", [org]));
    const hebrew = await asAdmin(async (q) =>
      (await one<{ body: string }>(q, "select body from public.message_templates where organization_id = $1 and notice_kind = 'recurring_card_update' and channel = 'sms' and locale <> 'en' order by created_at limit 1", [org])).body,
    );
    const english = await asAdmin(async (q) =>
      (await one<{ body: string }>(q, "select body from app.english_notice_texts() where notice_kind = 'recurring_card_update' and channel = 'sms'")).body,
    );
    const name = "ש".repeat(40);
    const prefix = "https://pay.fake-payments.invalid/card/";
    const url = prefix + "a".repeat(120 - prefix.length);
    expect(url).toHaveLength(120);
    expect(await asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.recurring_charge_page_ok('fake', $1) as ok", [url])).ok)).toBe(true);
    for (const body of [hebrew, english]) {
      const filled = body
        .replaceAll("{שם פרטי}", "ש".repeat(20))
        .replaceAll("{שם העסק}", name)
        .replaceAll("{קישור לעדכון כרטיס}", url);
      expect(filled).not.toMatch(/\{/);
      expect(body.replace(/\{[^}]*\}/g, "").length).toBeLessThan(110);
      expect(await asAdmin(async (q) => (await one<{ p: string | null }>(q, "select app.message_filled_problem('sms', 'collection', null, $1) as p", [filled])).p), body).toBeNull();
    }
  });

  it("the link field is allowed only on the system's own mark", async () => {
    const t = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', 'collection', $3) returning id", [org, `תבנית ${++n}`, `שלום ${LINK_FIELD}`])).id,
    );
    expect(await asAdmin(async (q) => (await one<{ p: string | null }>(q, "select app.message_template_sendable($1, $2) as p", [org, t])).p)).toBe("field_not_allowed");
    // and a person never marks a template
    const marked = await asUser(owner.id, (q) => q("update public.message_templates set notice_kind = 'recurring_card_update' where id = $1", [t])).catch((e: { code?: string }) => e.code);
    expect(marked).toBe("42501");
  });

  describe("owner (801) ב: a billing with no contact goes to its deal's contact; with neither nothing is sent", () => {
    const companyWith = (o: string, u: U) =>
      asUser(u.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [o, `חברה ${++n}`, u.id])).id);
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
    const companyBilling = async (company: string, deal: string | null) => {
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
      await saveCard(id);
      return id;
    };

    // The deal gets its contact between the charge's claim and its decline, the window in which the notice is decided. (Since
    // owner (803) ב, 021545, a company's billing whose deal names a live contact is also charged from the start; test 496.)
    const declineAfter = async (id: string, between: () => Promise<unknown>) => {
      const c = await firstCharge(id);
      const l = await lease(c.job_id);
      await claim(c.job_id, l);
      await between();
      const declined = await record(c.job_id, l, { mode: "charge", ok: false, code: "card_declined", final: true });
      expect(declined.status).toBe("page");
      const setup = (declined.page as { setup_id: string }).setup_id;
      const url = `https://pay.fake-payments.invalid/card/${setup}`;
      await record(c.job_id, l, { mode: "page", setup_id: setup, ok: true, hosted_url: url });
      return { ...c, setup, url };
    };

    it("queues to the deal's live contact; the composer refuses once the deal's contact changed or the deal was binned", async () => {
      const company = await companyWith(org, owner);
      const payer = await contactWith(org, owner, { email: "payer@example.test" });
      const deal = await dealOf(org, owner, company, null);
      const setContact = (contact: string | null) => asUser(owner.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, contact]));
      const c = await declineAfter(await companyBilling(company, deal), () => setContact(payer));
      const [row] = await notice(c.cycle_id);
      expect(row).toMatchObject({ outcome: "queued", channel: "email", contact_id: payer });
      expect((await jobOf(row.job_id!)).payload).toMatchObject({ contact_id: payer, recurring_charge_id: c.id });
      const answer = await composeEmail(row.job_id!);
      expect(answer.to).toBe("payer@example.test");
      expect(answer.text as string).toContain(c.url);
      // the deal now names another person: the queued message is no longer theirs
      const other = await contactWith(org, owner, { email: "other-payer@example.test" });
      await setContact(other);
      expect(await composeEmail(row.job_id!)).toEqual({ refused: "customer_changed" });
      // or no one
      await setContact(null);
      expect(await composeEmail(row.job_id!)).toEqual({ refused: "customer_changed" });
      // back to the payer, then the deal goes to the bin: refused again
      await setContact(payer);
      expect((await composeEmail(row.job_id!)).to).toBe("payer@example.test");
      await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [deal]));
      expect(await composeEmail(row.job_id!)).toEqual({ refused: "customer_changed" });
      // RVW-217 (c): once the worker ends the refused job, the hourly upkeep ends the row instead of leaving it queued
      await asAdmin((q) => q("select app.recurring_card_update_messages_settle()"));
      expect((await notice(c.cycle_id))[0].outcome).toBe("queued");
      await asAdmin((q) => q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null where id = $1", [row.job_id]));
      // (the hourly upkeep, app.run_recurring_charge_upkeep, runs this; called directly so a parallel upkeep's try-lock never skips it)
      await asAdmin((q) => q("select app.recurring_card_update_messages_settle()"));
      expect((await notice(c.cycle_id))[0].outcome).toBe("failed");
    });

    it("with no contact on the billing or its deal nothing is queued (no_customer); the rep's task stays the only action", async () => {
      const company = await companyWith(org, owner);
      const c = await decline(await companyBilling(company, await dealOf(org, owner, company, null)));
      expect(await notice(c.cycle_id)).toMatchObject([{ outcome: "no_customer", job_id: null, contact_id: null }]);
      const task = await asAdmin(async (q) => one<{ task_id: string | null }>(q, "select task_id from public.recurring_charges where id = $1", [c.id]));
      expect(task.task_id).not.toBeNull();
      expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and id = $2 and deleted_at is null", [org, task.task_id]))).toBe(1);
      // a deal's contact who is in the bin is never used either
      const gone = await contactWith(org, owner, { email: "gone@example.test" });
      const deal = await dealOf(org, owner, company, null);
      const d = await declineAfter(await companyBilling(company, deal), async () => {
        await asUser(owner.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, gone]));
        await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [gone]));
      });
      expect(await notice(d.cycle_id)).toMatchObject([{ outcome: "no_customer", job_id: null, contact_id: null }]);
    });

    it("a deal of another business never gives a contact", async () => {
      const company = await companyWith(otherOrg, outsider);
      const theirs = await contactWith(otherOrg, outsider, { email: "theirs@example.test" });
      const deal = await dealOf(otherOrg, outsider, company, theirs);
      const pick = (o: string, contact: string | null, d: string | null) =>
        asAdmin(async (q) => (await one<{ c: string | null }>(q, "select app.recurring_card_update_contact($1, $2, $3) as c", [o, contact, d])).c);
      expect(await pick(otherOrg, null, deal)).toBe(theirs);
      expect(await pick(org, null, deal)).toBeNull();
      // the billing's own contact always wins, even over its deal's
      expect(await pick(otherOrg, owner.id, deal)).toBe(owner.id);
      expect(await pick(org, null, null)).toBeNull();
    });
  });

  it("another business never reaches a charge: its job naming this business's charge is refused", async () => {
    const { id } = await flow();
    const c = await decline(id);
    const contact = await contactWith(otherOrg, outsider, { email: "other@example.test" });
    const template = await asAdmin(async (q) => {
      await q("select app.seed_recurring_card_update_templates($1)", [otherOrg]);
      return (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'recurring_card_update' and channel = 'email' and locale <> 'en'", [otherOrg])).id;
    });
    const job = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(q, "select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [
          otherOrg,
          JSON.stringify({ channel: "email", message_type: "collection", template_id: template, contact_id: contact, recurring_charge_id: c.id }),
        ])
      ).id,
    );
    expect(await composeEmail(job)).toEqual({ refused: "charge_changed" });
    // the payload rule: a recurring_charge_id only on a collection message to a contact, with no other subject
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('message.send', $1) as ok", [JSON.stringify(payload)])).ok);
    const base = { channel: "email", message_type: "collection", template_id: template, contact_id: contact, recurring_charge_id: c.id };
    expect(await ok(base)).toBe(true);
    expect(await ok({ ...base, message_type: "marketing" })).toBe(false);
    expect(await ok({ ...base, channel: "whatsapp" })).toBe(false);
    expect(await ok({ ...base, deal_id: c.id })).toBe(false);
    expect(await ok({ ...base, collection_document_id: c.id })).toBe(false);
    expect(await ok({ ...base, recurring_charge_id: "x" })).toBe(false);
  });
});
