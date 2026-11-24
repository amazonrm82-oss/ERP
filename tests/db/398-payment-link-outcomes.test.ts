import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * LNK-05 (owner (415) ג, (416) א): a failed link, a link that expired unpaid and a link the customer opened and did not pay
 * within 24 hours each write one system entry on the link's deal and contact (no author, server only, not activity), and
 * start the payment_link_failed / payment_link_abandoned automation triggers (payments + payment_links); a payment link
 * rule's send step takes a service template only.
 */
describe("payment link outcomes (LNK-05)", () => {
  let owner: U;
  let org: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true, sms: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const contact = () =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, owner.id])).id);
  const deal = (contactId: string) =>
    asUser(owner.id, async (q) => {
      const p = await one<{ pipeline: string; stage: string }>(
        q,
        "select s.pipeline_id as pipeline, s.id as stage from public.stages s join public.pipelines p on p.id = s.pipeline_id where s.organization_id = $1 and s.kind = 'open' order by p.position, s.position limit 1",
        [org],
      );
      return (await one<{ id: string }>(q, "insert into public.deals (organization_id, pipeline_id, stage_id, name, contact_id) values ($1, $2, $3, 'עסקה', $4) returning id", [org, p.pipeline, p.stage, contactId])).id;
    });
  const invoice = (contactId: string, dealId: string, amount: number) =>
    asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, $3, 'tax_invoice', $4, $5) returning id", [org, contactId, dealId, `OUT-${++n}`, amount])).id,
    );
  const link = (column: string, id: string, amount: number) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payment_links (organization_id, ${column}, amount_agorot, max_installments, expires_on, provider)
           values ($1, $2, $3, 1, (now() at time zone 'Asia/Jerusalem')::date + 7, 'fake') returning id`,
          [org, id, amount],
        )
      ).id,
    );
  const hook = (event: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  const event = (linkId: string, status: string, extra: Record<string, unknown> = {}) => ({ event_id: `ev_${randomUUID()}`, provider_link_id: `fake_${linkId}`, status, ...extra });
  const linkRow = (id: string) =>
    asAdmin((q) =>
      one<{ status: string; opened_at: Date | null; abandoned_at: Date | null; failed_at: Date | null; payment_id: string | null }>(
        q,
        "select status, opened_at, abandoned_at, failed_at, payment_id from public.payment_links where id = $1",
        [id],
      ),
    );
  const entries = (linkId: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ kind: string; deal_id: string | null; contact_id: string | null; created_by: string | null; body: string }>(
            "select metadata ->> 'kind' as kind, deal_id, contact_id, created_by, body from public.activities where organization_id = $1 and metadata ->> 'payment_link_id' = $2 order by created_at, id",
            [org, linkId],
          )
        ).rows,
    );
  const events = (linkId: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ event_type: string; entity_type: string; reason: string }>(
            "select event_type, entity_type, payload ->> 'reason' as reason from public.outbox_events where organization_id = $1 and payload ->> 'link_id' = $2 order by id",
            [org, linkId],
          )
        ).rows,
    );
  // stored data shaped past the triggers (a time in the past)
  const raw = (sql: string, params: unknown[]) =>
    asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(sql, params);
    });

  beforeAll(async () => {
    owner = await createUser("lnk5-owner");
    org = await createOrg(owner.id, "עסק תוצאות הקישור");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    // SMS-06 follow-up: an automation queues an SMS only while the business's SMS channel is open (a balance loaded)
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
  });

  it("a failed attempt keeps the link pending, with one entry on its deal and contact and one event each", async () => {
    const c = await contact();
    const d = await deal(c);
    const doc = await invoice(c, d, 9000);
    const docLink = await link("accounting_document_id", doc, 9000);
    expect(await hook(event(docLink, "failed"))).toEqual({ status: "link_failed" });
    const failed = await linkRow(docLink);
    expect(failed.status).toBe("pending");
    expect(failed.failed_at).not.toBeNull();
    const rows = await entries(docLink);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "payment_link_failed", deal_id: d, contact_id: c, created_by: null });
    expect(rows[0].body).not.toContain("לקוח");
    expect((await events(docLink)).map((e) => `${e.event_type}:${e.entity_type}`).sort()).toEqual(["payment_link_failed:contact", "payment_link_failed:deal"]);
    // a second failed event keeps the first time and adds nothing
    expect(await hook(event(docLink, "failed"))).toEqual({ status: "ignored" });
    expect((await linkRow(docLink)).failed_at).toEqual(failed.failed_at);
    expect(await entries(docLink)).toHaveLength(1);
  });

  it("failed, then paid on the same page: one payment recorded, the link paid, one failed entry", async () => {
    const c = await contact();
    const l = await link("contact_id", c, 700);
    expect(await hook(event(l, "failed"))).toEqual({ status: "link_failed" });
    await hook(event(l, "paid", { paid_agorot: 700, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`, installments: 1 }));
    const row = await linkRow(l);
    expect(row.status).toBe("paid");
    expect(row.payment_id).not.toBeNull();
    const payments = await asAdmin((q) => count(q, "select 1 from public.payments where organization_id = $1 and contact_id = $2", [org, c]));
    expect(payments).toBe(1);
    expect((await entries(l)).map((e) => e.kind)).toEqual(["payment_link_failed"]);
    // a failure reported after the payment changes nothing
    expect(await hook(event(l, "failed"))).toEqual({ status: "ignored" });
    expect(await entries(l)).toHaveLength(1);
  });

  it("no person writes, changes or deletes a payment link entry", async () => {
    const c = await contact();
    const l = await link("contact_id", c, 300);
    await hook(event(l, "failed"));
    const id = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.activities where metadata ->> 'payment_link_id' = $1", [l])).id);
    const upd = await pgError(asUser(owner.id, (q) => q("update public.activities set body = 'x' where id = $1", [id])));
    expect(upd.hint).toBe("activity:payment_link_entry");
    const del = await pgError(asUser(owner.id, (q) => q("delete from public.activities where id = $1", [id])));
    expect(del.hint).toBe("activity:payment_link_entry");
    const ins = await pgError(
      asUser(owner.id, (q) =>
        q("insert into public.activities (organization_id, type, contact_id, body, metadata) values ($1, 'note', $2, 'x', $3)", [org, c, JSON.stringify({ kind: "payment_link_abandoned" })]),
      ),
    );
    expect(ins.hint).toBe("activity:payment_link_entry");
  });

  it("an opened page is abandoned after 24 hours unpaid, once; the expiry after it writes its own entry but no second event", async () => {
    const c = await contact();
    const l = await link("contact_id", c, 400);
    expect(await hook(event(l, "opened"))).toEqual({ status: "link_opened" });
    const opened = (await linkRow(l)).opened_at;
    expect(opened).not.toBeNull();
    // a second opening keeps the first time
    expect(await hook(event(l, "opened"))).toEqual({ status: "ignored" });
    expect((await linkRow(l)).opened_at).toEqual(opened);
    // not yet 24 hours
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    expect((await linkRow(l)).abandoned_at).toBeNull();
    expect(await entries(l)).toHaveLength(0);
    await raw("update public.payment_links set opened_at = now() - interval '25 hours' where id = $1", [l]);
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    const row = await linkRow(l);
    expect(row.status).toBe("pending");
    expect(row.abandoned_at).not.toBeNull();
    expect((await entries(l)).map((e) => e.kind)).toEqual(["payment_link_abandoned"]);
    expect(await events(l)).toEqual([{ event_type: "payment_link_abandoned", entity_type: "contact", reason: "opened" }]);
    // the job again: nothing new
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    expect(await entries(l)).toHaveLength(1);
    // it expires unpaid: an expiry entry, the abandonment time kept, no second event
    await raw("update public.payment_links set expires_at = now() - interval '1 minute' where id = $1", [l]);
    await asAdmin((q) => q("select app.close_payment_links()"));
    expect((await linkRow(l)).status).toBe("expired");
    expect((await linkRow(l)).abandoned_at).toEqual(row.abandoned_at);
    expect((await entries(l)).map((e) => e.kind)).toEqual(["payment_link_abandoned", "payment_link_expired"]);
    expect(await events(l)).toHaveLength(1);
  });

  it("a link that expires unpaid without being opened counts as abandoned; a paid or cancelled one never does", async () => {
    const c = await contact();
    const l = await link("contact_id", c, 500);
    await raw("update public.payment_links set expires_at = now() - interval '1 minute' where id = $1", [l]);
    await asAdmin((q) => q("select app.close_payment_links()"));
    const row = await linkRow(l);
    expect(row.status).toBe("expired");
    expect(row.abandoned_at).not.toBeNull();
    expect((await entries(l)).map((e) => e.kind)).toEqual(["payment_link_expired"]);
    expect(await events(l)).toEqual([{ event_type: "payment_link_abandoned", entity_type: "contact", reason: "expired" }]);
    // a cancelled link
    const k = await link("contact_id", c, 500);
    await asUser(owner.id, (q) => q("update public.payment_links set status = 'cancelled' where id = $1", [k]));
    await raw("update public.payment_links set opened_at = now() - interval '30 hours' where id = $1", [k]);
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    expect((await linkRow(k)).abandoned_at).toBeNull();
    expect(await entries(k)).toHaveLength(0);
    // a paid link opened long ago
    const p = await link("contact_id", c, 600);
    await hook(event(p, "opened"));
    expect(await hook(event(p, "paid", { paid_agorot: 600, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`, installments: 1 }))).toEqual({ status: "recorded" });
    await raw("update public.payment_links set opened_at = now() - interval '30 hours' where id = $1", [p]);
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    expect((await linkRow(p)).abandoned_at).toBeNull();
  });

  it("only the server marks a link opened or abandoned", async () => {
    const c = await contact();
    const l = await link("contact_id", c, 700);
    const e = await pgError(asUser(owner.id, (q) => q("update public.payment_links set opened_at = now() where id = $1", [l])));
    expect(e.code).toBe("42501");
    // the 'mark' branch: a pending link only, each column once
    const twice = await pgError(
      asAdmin(async (q) => {
        await q("select set_config('app.payment_link_server', 'mark', true)");
        await q("update public.payment_links set opened_at = now() where id = $1", [l]);
        await q("update public.payment_links set opened_at = now() - interval '1 day' where id = $1", [l]);
      }),
    );
    expect(twice.hint).toBe("payment_link:closed");
    const amount = await pgError(
      asAdmin(async (q) => {
        await q("select set_config('app.payment_link_server', 'mark', true)");
        await q("update public.payment_links set amount_agorot = 1 where id = $1", [l]);
      }),
    );
    expect(amount.hint).toBe("payment_link:closed");
  });

  it("the three entry kinds are not activity for the no-activity rules and retries", async () => {
    const bodies = await asAdmin(
      async (q) =>
        (
          await q<{ d: string }>(
            `select pg_get_functiondef(p.oid) as d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app' and p.proname in ('scheduled_no_activity', 'automation_run_facts', 'automation_event_still_holds')`,
          )
        ).rows,
    );
    expect(bodies).toHaveLength(3);
    for (const { d } of bodies) {
      for (const kind of ["payment_link_failed", "payment_link_expired", "payment_link_abandoned"]) expect(d).toContain(`''${kind}''`);
    }
  });

  it("the triggers run a deal or contact rule only with payments and payment_links, and a retry holds while the link still stands", async () => {
    const c = await contact();
    const tag = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tags (organization_id, name) values ($1, $2) returning id", [org, `תג ${++n}`])).id);
    const rule = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'קישור נכשל', 'contact', 'payment_link_failed', $2) returning id",
          [org, JSON.stringify([{ type: "add_tag", tag_id: tag }])],
        )
      ).id,
    );
    const runs = () => asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1", [rule]));
    // without payment_links (switched off after the link was made): no run
    const a = await link("contact_id", c, 800);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, payment_links: false })]));
    await hook(event(a, "failed"));
    await asAdmin((q) => q("select app.process_outbox(5000)"));
    expect(await runs()).toBe(0);
    // with both keys: one run
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    const b = await link("contact_id", c, 800);
    await hook(event(b, "failed"));
    await asAdmin((q) => q("select app.process_outbox(5000)"));
    expect(await runs()).toBe(1);
    const run = await asAdmin((q) => one<{ run_key: string }>(q, "select run_key from public.automation_runs where automation_id = $1", [rule]));
    const facts = await asAdmin((q) =>
      one<{ f: { link_id: string } }>(q, "select app.automation_run_facts('payment_link_failed', '{}'::jsonb, 'contact', $1, $2, $3) as f", [org, c, run.run_key]),
    );
    expect(facts.f).toEqual({ link_id: b });
    const holds = (trigger: string, id: string) =>
      asAdmin(async (q) => (await one<{ h: boolean }>(q, "select app.automation_event_still_holds($1, '{}'::jsonb, 'contact', $2, $3, '{}'::jsonb, $4) as h", [trigger, org, c, JSON.stringify({ link_id: id })])).h);
    expect(await holds("payment_link_failed", b)).toBe(true);
    expect(await holds("payment_link_failed", a)).toBe(true);
    // a failed link that was paid afterwards no longer holds
    await hook(event(b, "paid", { paid_agorot: 800, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`, installments: 1 }));
    expect(await holds("payment_link_failed", b)).toBe(false);
    // abandonment holds while unpaid, and ends when the link is paid
    const p = await link("contact_id", c, 900);
    await raw("update public.payment_links set opened_at = now() - interval '25 hours' where id = $1", [p]);
    await asAdmin((q) => q("select app.mark_abandoned_payment_links()"));
    expect(await holds("payment_link_abandoned", p)).toBe(true);
    await hook(event(p, "paid", { paid_agorot: 900, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}`, installments: 1 }));
    expect(await holds("payment_link_abandoned", p)).toBe(false);
    // the event types match only their own rule
    const matches = await asAdmin((q) =>
      one<{ m: boolean }>(
        q,
        "select app.automation_event_matches(a, e, '{}'::jsonb) as m from public.automations a, public.outbox_events e where a.id = $1 and e.payload ->> 'link_id' = $2 and e.event_type = 'payment_link_abandoned'",
        [rule, p],
      ),
    );
    expect(matches.m).toBe(false);
    expect(await asAdmin(async (q) => (await one<{ f: string[] }>(q, "select app.automation_trigger_flags('payment_link_abandoned') as f")).f)).toEqual(["payments", "payment_links"]);
  });

  it("a payment link rule's send step takes a service template only", async () => {
    const template = (type: string) =>
      asUser(owner.id, async (q) =>
        (await one<{ id: string }>(q, "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', $3, 'שלום {שם פרטי}') returning id", [org, `תבנית ${++n}`, type])).id,
      );
    const marketing = await template("marketing");
    const service = await template("requested_document");
    const save = (trigger: string, templateId: string) =>
      asUser(owner.id, (q) =>
        q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, $2, 'contact', $3, $4)", [
          org,
          `כלל ${++n}`,
          trigger,
          JSON.stringify([{ type: "send_sms", template_id: templateId }]),
        ]),
      );
    expect((await pgError(save("payment_link_abandoned", marketing))).hint).toBe("automation:payment_link_service");
    expect((await pgError(save("payment_link_failed", marketing))).hint).toBe("automation:payment_link_service");
    await save("payment_link_abandoned", service);
    // any other trigger keeps its marketing steps
    await save("created", marketing);
  });

  it("at send time too: a template switched to marketing after the rule was saved sends nothing, with a step warning", async () => {
    // a marketing message's envelope details are set, so the template rules would otherwise let it go
    await asAdmin((q) =>
      q("update public.org_document_settings set address_line = 'הרצל 1', phone = '03-5550000' where organization_id = $1", [org]),
    );
    const c = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, phone, email) values ($1, 'לקוח', $2, '0501234567', 'a@example.com') returning id", [org, owner.id])).id,
    );
    for (const channel of ["sms", "email"] as const) {
      const template = await asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, $2, $3, 'requested_document', $4, 'שלום {שם פרטי}') returning id",
            [org, `תבנית ${++n}`, channel, channel === "email" ? "תשלום" : null],
          )
        ).id,
      );
      const rule = await asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, $2, 'contact', 'payment_link_abandoned', $3) returning id",
            [org, `כלל ${++n}`, JSON.stringify([{ type: channel === "sms" ? "send_sms" : "send_email", template_id: template }])],
          )
        ).id,
      );
      await asUser(owner.id, (q) => q("update public.message_templates set message_type = 'marketing' where id = $1", [template]));
      const steps = await asAdmin(async (q) =>
        (await one<{ s: { status: string; warning?: string }[] }>(q, "select app.run_automation_actions(a, 'contact', $2) as s from public.automations a where a.id = $1", [rule, c])).s,
      );
      expect(steps[0]).toMatchObject({ status: "ok", warning: "a payment link rule sends a service template only" });
      expect(await asAdmin((q) => count(q, "select 1 from app.jobs where payload ->> 'automation_id' = $1", [rule]))).toBe(0);
      // back to a service type: the step queues its message
      await asUser(owner.id, (q) => q("update public.message_templates set message_type = 'requested_document' where id = $1", [template]));
      await asAdmin((q) => q("select app.run_automation_actions(a, 'contact', $2) from public.automations a where a.id = $1", [rule, c]));
      expect(await asAdmin((q) => count(q, "select 1 from app.jobs where payload ->> 'automation_id' = $1", [rule]))).toBe(1);
    }
  });
});
