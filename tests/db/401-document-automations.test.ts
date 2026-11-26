import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError, TEST_DB_URL, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Ev = { id: string; entity_type: string; entity_id: string; payload: Record<string, unknown> };

/**
 * DOC-18: automations on accounting documents. document_issued starts only for a document the invoice provider issued
 * through Mexuz (public.invoice_issue_record names its request in app.document_issue_request); document_paid starts once per
 * tax invoice or proforma whose balance reached 0 (judged at commit); both need their plan keys; an AUT-06 retry holds only
 * while the event still does. The prepare_document step makes a task, never a document.
 */
describe("document automations (DOC-18)", () => {
  let owner: U, member: U;
  let org: string, otherOrg: string;
  let pipelineId: string, stageId: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const insert = (sql: string, params: unknown[]) => own(async (q) => (await one<{ id: string }>(q, sql, params)).id);
  const newContact = (ownerId: string | null = owner.id) =>
    insert("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, `לקוח ${++n}`, ownerId]);
  const newDeal = (contact: string | null, ownerId: string | null = owner.id) =>
    insert("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, $2, $3, $4, $5, $6) returning id", [
      org,
      `עסקה ${++n}`,
      pipelineId,
      stageId,
      ownerId,
      contact,
    ]);
  const setFlags = (flags: Record<string, boolean>, orgId = org) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify(flags)]));
  const events = (type: string, doc: string) =>
    asAdmin(
      async (q) =>
        (await q<Ev>("select id::text, entity_type, entity_id, payload from public.outbox_events where event_type = $1 and payload ->> 'document_id' = $2 order by id", [type, doc]))
          .rows,
    );
  const rule = (entity: string, trigger: string, actions: unknown[] = [{ type: "notify", to: "owner", title: `אוטומציה ${n}` }]) =>
    insert(
      `insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, $2, $3, $4, $5) returning id`,
      [org, `כלל ${++n}`, entity, trigger, JSON.stringify(actions)],
    );
  const off = (id: string) => asAdmin((q) => q("update public.automations set is_active = false where id = $1", [id]));
  const runsOf = (auto: string, record: string) => asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, record]));
  // process_outbox is shared by every test file: run it until these events are done
  const process = async (type: string, doc: string) => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) =>
        count(q, "select 1 from public.outbox_events where event_type = $1 and payload ->> 'document_id' = $2 and processed_at is null", [type, doc]),
      );
      if (left === 0) return;
      await asAdmin((q) => q("select pg_sleep(0.1)"));
    }
    throw new Error("events were not processed");
  };
  const invoice = (c: { contact: string | null; deal: string | null }, type = "tax_invoice", amount = 10000) =>
    insert(
      "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, $3, $4, $5, $6) returning id",
      [org, c.deal, c.contact, type, `D-${++n}`, amount],
    );
  const payment = (c: { contact: string | null; deal: string | null }, amount: number) =>
    insert("insert into public.payments (organization_id, deal_id, contact_id, amount_agorot, method) values ($1, $2, $3, $4, 'cash') returning id", [
      org,
      c.deal,
      c.contact,
      amount,
    ]);
  const allocate = (pay: string, doc: string, amount: number) =>
    insert("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4) returning id", [org, pay, doc, amount]);
  // a request as app.invoice_issue_open stores it, and the record's insert as public.invoice_issue_record makes it
  const issued = (c: { contact: string | null; deal: string | null }, opts: { named?: boolean; provider?: string; type?: string; orgId?: string } = {}) =>
    asAdmin(async (q) => {
      const orgId = opts.orgId ?? org;
      const request = (
        await one<{ id: string }>(
          q,
          `insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
           values ($1, gen_random_uuid(), $2, 'fake', jsonb_build_object('kind', 'contact', 'id', gen_random_uuid()), '{}'::jsonb) returning id`,
          [org, owner.id],
        )
      ).id;
      if (opts.named !== false) await q("select set_config('app.document_issue_request', $1, true)", [request]);
      const doc = (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, amount_agorot, provider, provider_document_id)
           values ($1, $2, $3, $4, $5, 11800, $6, $7) returning id`,
          [orgId, c.deal, c.contact, opts.type ?? "tax_invoice_receipt", `P-${++n}`, opts.provider ?? "fake", `fake_${n}`],
        )
      ).id;
      await q("select set_config('app.document_issue_request', '', true)");
      return doc;
    });
  const facts = (trigger: string, entity: string, record: string, eventId: string) =>
    asAdmin(async (q) =>
      (await one<{ f: Record<string, unknown> | null }>(q, "select app.automation_run_facts($1, '{}'::jsonb, $2, $3, $4, $5) as f", [trigger, entity, org, record, `event:${eventId}`])).f,
    );
  const holds = (trigger: string, entity: string, record: string, f: Record<string, unknown> | null) =>
    asAdmin(async (q) =>
      (
        await one<{ h: boolean }>(q, "select app.automation_event_still_holds($1, '{}'::jsonb, $2, $3, $4, app.automation_record($2, $3, $4), $5) as h", [
          trigger,
          entity,
          org,
          record,
          JSON.stringify(f),
        ])
      ).h,
    );

  beforeAll(async () => {
    owner = await createUser("da-owner");
    org = await createOrg(owner.id, "עסק המסמכים");
    member = await addMember(org, owner.id, "member", "da-member");
    otherOrg = await createOrg(owner.id, "עסק אחר");
    await setFlags({ documents: true, payments: true });
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    stageId = pipe.stages.find((s) => s.kind === "open")!.id;
  });

  it("an issued document writes one event per record only inside the record of its request; a typed one or a credit never", async () => {
    const contact = await newContact();
    const deal = await newDeal(contact);
    const doc = await issued({ contact, deal });
    const evs = await events("document_issued", doc);
    expect(evs.map((e) => [e.entity_type, e.entity_id])).toEqual([
      ["deal", deal],
      ["contact", contact],
    ]);
    expect(evs[0].payload).toEqual({ document_id: doc, doc_type: "tax_invoice_receipt", amount_agorot: 11800 });
    // document_recorded still starts on every document, the issued one too
    expect(await events("document_recorded", doc)).toHaveLength(2);
    // provider ids without a named request (a future documents.pull), another provider's request, a credit invoice: nothing
    const pulled = await issued({ contact, deal }, { named: false });
    const otherProvider = await issued({ contact, deal }, { provider: "other" });
    expect(await events("document_issued", pulled)).toEqual([]);
    expect(await events("document_issued", otherProvider)).toEqual([]);
    // a document typed by hand: recorded, not issued
    const typed = await invoice({ contact, deal });
    expect(await events("document_issued", typed)).toEqual([]);
    expect(await events("document_recorded", typed)).toHaveLength(2);
  });

  it("an issued-document rule runs from the outbox only with the documents key; a retry holds while the document is active", async () => {
    const auto = await rule("deal", "document_issued");
    const contact = await newContact();
    const deal = await newDeal(contact);
    await setFlags({ documents: false, payments: true });
    const doc1 = await issued({ contact, deal });
    await process("document_issued", doc1);
    expect(await runsOf(auto, deal)).toBe(0);
    await setFlags({ documents: true, payments: true });
    const doc2 = await issued({ contact, deal });
    await process("document_issued", doc2);
    expect(await runsOf(auto, deal)).toBe(1);
    const ev = (await events("document_issued", doc2)).find((e) => e.entity_type === "deal")!;
    const f = await facts("document_issued", "deal", deal, ev.id);
    expect(f).toEqual({ document_id: doc2 });
    expect(await holds("document_issued", "deal", deal, f)).toBe(true);
    await asAdmin((q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [doc2]));
    expect(await holds("document_issued", "deal", deal, f)).toBe(false);
    await off(auto);
  });

  it("a tax invoice paid in full writes one event at commit, once; a partial payment, a receipt or a cancelled document never", async () => {
    const contact = await newContact();
    const deal = await newDeal(contact);
    const c = { contact, deal };
    const doc = await invoice(c);
    const pay = await payment(c, 10000);
    await allocate(pay, doc, 4000);
    expect(await events("document_paid", doc)).toEqual([]);
    // two allocations in one transaction are judged once, on the final state
    const pay2 = await payment(c, 6000);
    await own(async (q) => {
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 3000)", [org, pay2, doc]);
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 3000)", [org, pay2, doc]);
    });
    const evs = await events("document_paid", doc);
    expect(evs.map((e) => [e.entity_type, e.entity_id])).toEqual([
      ["deal", deal],
      ["contact", contact],
    ]);
    expect(evs[0].payload).toEqual({ document_id: doc, doc_type: "tax_invoice", amount_agorot: 10000 });
    // unpaid again (an owner undoes an allocation) and paid again: no second event
    await own((q) => q("update public.payment_allocations set removed_at = now() where document_id = $1 and payment_id = $2", [doc, pay]));
    const pay3 = await payment(c, 4000);
    await allocate(pay3, doc, 4000);
    expect(await events("document_paid", doc)).toHaveLength(2);
    // a contact-only invoice: one event, on the contact
    const solo = await newContact();
    const soloDoc = await invoice({ contact: solo, deal: null });
    await allocate(await payment({ contact: solo, deal: null }, 10000), soloDoc, 10000);
    expect((await events("document_paid", soloDoc)).map((e) => e.entity_type)).toEqual(["contact"]);
  });

  it("RVW-142: a document of the history import (DOC-12) paid in full writes no event, nor a proforma it bills", async () => {
    const contact = await newContact();
    const c = { contact, deal: null };
    const doc = await invoice(c);
    await asAdmin((q) => q("update public.accounting_documents set imported_at = now() where id = $1", [doc]));
    await allocate(await payment(c, 10000), doc, 10000);
    expect(await events("document_paid", doc)).toEqual([]);
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.document_paid_now($1, $2) as v", [org, doc])).v)).toBe(false);
    // a proforma billed by an imported invoice is judged by the invoice: nothing either
    const proforma = await invoice(c, "proforma");
    await allocate(await payment(c, 4000), proforma, 4000);
    const billing = await insert(
      "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, proforma_id) values ($1, $2, 'tax_invoice', $3, 10000, $4) returning id",
      [org, contact, `D-${++n}`, proforma],
    );
    await asAdmin((q) => q("update public.accounting_documents set imported_at = now() where id = $1", [billing]));
    await allocate(await payment(c, 6000), billing, 6000);
    expect(await events("document_paid", billing)).toEqual([]);
    expect(await events("document_paid", proforma)).toEqual([]);
    // cleared by an owner: an ordinary document again, and its next counted allocation is judged
    await own((q) => q("select public.accounting_document_imported_clear($1, $2)", [org, doc]));
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.document_paid_now($1, $2) as v", [org, doc])).v)).toBe(true);
  });

  it("a proforma billed by a tax invoice is judged by the invoice; a paid-rule needs documents and payments; a retry holds while paid", async () => {
    const auto = await rule("contact", "document_paid");
    const contact = await newContact();
    const c = { contact, deal: null };
    const proforma = await invoice(c, "proforma");
    // part paid on the proforma, then a tax invoice bills it, and the rest goes to the invoice: the invoice is paid
    await allocate(await payment(c, 4000), proforma, 4000);
    const billing = await insert(
      "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, proforma_id) values ($1, $2, 'tax_invoice', $3, 10000, $4) returning id",
      [org, contact, `D-${++n}`, proforma],
    );
    expect(await events("document_paid", billing)).toEqual([]);
    await allocate(await payment(c, 6000), billing, 6000);
    expect(await events("document_paid", proforma)).toEqual([]);
    const evs = await events("document_paid", billing);
    expect(evs).toHaveLength(1);
    // a proforma paid in full before it is billed is paid itself
    const early = await invoice(c, "proforma");
    await allocate(await payment(c, 10000), early, 10000);
    expect(await events("document_paid", early)).toHaveLength(1);
    await process("document_paid", billing);
    await process("document_paid", early);
    // one run per paid document of the contact
    expect(await runsOf(auto, contact)).toBe(2);
    const f = await facts("document_paid", "contact", contact, evs[0].id);
    expect(f).toEqual({ document_id: billing });
    expect(await holds("document_paid", "contact", contact, f)).toBe(true);
    // the payment is refunded or the allocation undone: the document is no longer paid
    await own((q) => q("update public.payment_allocations set removed_at = now() where document_id = $1", [billing]));
    expect(await holds("document_paid", "contact", contact, f)).toBe(false);

    // the plan loses payments before the event is processed: the rule does not run
    const other = await newContact();
    const doc = await invoice({ contact: other, deal: null });
    await allocate(await payment({ contact: other, deal: null }, 10000), doc, 10000);
    expect(await events("document_paid", doc)).toHaveLength(1);
    await setFlags({ documents: true, payments: false });
    try {
      await process("document_paid", doc);
      expect(await runsOf(auto, other)).toBe(0);
    } finally {
      await setFlags({ documents: true, payments: true });
    }
    expect(await asAdmin((q) => one<{ f: string[] }>(q, "select app.automation_trigger_flags('document_paid') as f"))).toEqual({ f: ["documents", "payments"] });
    expect(await asAdmin((q) => one<{ f: string[] }>(q, "select app.automation_trigger_flags('document_issued') as f"))).toEqual({ f: ["documents"] });
    await off(auto);
  });

  it("an event written while an automation runs is marked automation and starts no rule", async () => {
    const auto = await rule("contact", "document_issued");
    const contact = await newContact();
    const doc = await asAdmin(async (q) => {
      await q("select set_config('app.automation_running', 'on', true)");
      const request = (
        await one<{ id: string }>(
          q,
          `insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
           values ($1, gen_random_uuid(), $2, 'fake', jsonb_build_object('kind', 'contact', 'id', $3::uuid), '{}'::jsonb) returning id`,
          [org, owner.id, contact],
        )
      ).id;
      await q("select set_config('app.document_issue_request', $1, true)", [request]);
      return (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, provider, provider_document_id)
           values ($1, $2, 'receipt', $3, 500, 'fake', $4) returning id`,
          [org, contact, `P-${++n}`, `fake_${n}`],
        )
      ).id;
    });
    const evs = await events("document_issued", doc);
    expect(evs.map((e) => e.payload.origin)).toEqual(["automation"]);
    await process("document_issued", doc);
    expect(await runsOf(auto, contact)).toBe(0);
    await off(auto);
  });

  it("prepare_document makes one task for the record's owner, marked with the type, never a document; not twice while open", async () => {
    const step = [{ type: "prepare_document", document_type: "tax_invoice" }];
    const auto = await rule("deal", "manual", step);
    const contact = await newContact();
    const deal = await newDeal(contact, member.id);
    const docsBefore = await asAdmin((q) => count(q, "select 1 from public.accounting_documents where organization_id = $1", [org]));
    const requestsBefore = await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where organization_id = $1", [org]));
    const run = async () =>
      asAdmin(async (q) => (await one<{ s: Array<Record<string, unknown>> }>(q, "select app.run_automation_actions(a, 'deal', $2) as s from public.automations a where a.id = $1", [auto, deal])).s);
    expect(await run()).toEqual([{ action: "prepare_document", status: "ok" }]);
    const tasks = await asAdmin(
      async (q) =>
        (
          await q<{ title: string; owner_id: string; deal_id: string; contact_id: string; document_prepare_type: string; status: string; due_at: Date | null }>(
            "select title, owner_id, deal_id, contact_id, document_prepare_type, status, due_at from public.tasks where organization_id = $1 and deal_id = $2",
            [org, deal],
          )
        ).rows,
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ owner_id: member.id, deal_id: deal, contact_id: contact, document_prepare_type: "tax_invoice", status: "open" });
    expect(tasks[0].title.startsWith("להפיק חשבונית מס: ")).toBe(true);
    expect(tasks[0].due_at).not.toBeNull();
    // the same step again while the task is open: ok with the warning, no second task
    expect(await run()).toEqual([{ action: "prepare_document", status: "ok", warning: "an open task to prepare this document already exists" }]);
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where deal_id = $1", [deal]))).toBe(1);
    // nothing was issued or asked of the provider
    expect(await asAdmin((q) => count(q, "select 1 from public.accounting_documents where organization_id = $1", [org]))).toBe(docsBefore);
    expect(await asAdmin((q) => count(q, "select 1 from app.invoice_issue_requests where organization_id = $1", [org]))).toBe(requestsBefore);

    // a lead rule, a bad type, and the plan without documents are errors of the step
    const bad = async (entity: string, record: string, type: string) =>
      asAdmin(async (q) => {
        const a = await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions, is_active) values ($1, $2, $3, 'manual', $4, false) returning id",
          [org, `שגוי ${++n}`, entity, JSON.stringify([{ type: "prepare_document", document_type: type }])],
        );
        return (await one<{ s: Array<Record<string, unknown>> }>(q, "select app.run_automation_actions(a, $2, $3) as s from public.automations a where a.id = $1", [a.id, entity, record])).s[0];
      });
    const company = await insert("insert into public.companies (organization_id, name) values ($1, 'חברה') returning id", [org]);
    expect(await bad("company", company, "tax_invoice")).toMatchObject({ status: "error", error: "a document is prepared on a deal or a contact" });
    expect(await bad("contact", contact, "credit_invoice")).toMatchObject({ status: "error", error: "the document type is invalid" });
    await setFlags({ documents: false, payments: true });
    try {
      expect(await bad("contact", contact, "receipt")).toMatchObject({ status: "error", error: "documents are not in the plan" });
    } finally {
      await setFlags({ documents: true, payments: true });
    }
    // a contact without an owner: the task has no owner; another type is its own task
    const lone = await newContact(null);
    await asAdmin((q) => q("update public.contacts set owner_id = null where id = $1", [lone]));
    expect((await bad("contact", lone, "receipt")).status).toBe("ok");
    expect((await bad("contact", lone, "proforma")).status).toBe("ok");
    expect(
      await asAdmin(async (q) => (await q("select owner_id, document_prepare_type from public.tasks where contact_id = $1 order by document_prepare_type", [lone])).rows),
    ).toEqual([
      { owner_id: null, document_prepare_type: "proforma" },
      { owner_id: null, document_prepare_type: "receipt" },
    ]);
    await off(auto);
  });

  it("the paid emitter never fails an allocation's commit, but raises a deadlock or serialization failure again", async () => {
    const contact = await newContact();
    const c = { contact, deal: null };
    const doc = await invoice(c);
    const pay = await payment(c, 10000);
    const ROLLBACK = new Error("rollback");
    // inside one transaction: the judge raises, the deferred triggers fire at SET CONSTRAINTS, then everything rolls back
    const attempt = (state: string) =>
      asAdmin(async (q) => {
        await q(
          `create or replace function app.document_paid_now(p_org uuid, p_document uuid) returns boolean language plpgsql stable security definer set search_path = '' as $f$ begin raise exception 'boom' using errcode = '${state}'; end $f$`,
        );
        await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 10000)", [org, pay, doc]);
        await q("set constraints all immediate");
        throw ROLLBACK;
      }).catch((error: unknown) => error);
    // any other error only warns: the commit point is reached
    expect(await attempt("P0001")).toBe(ROLLBACK);
    for (const state of ["40P01", "40001", "55P03"]) {
      const error = (await attempt(state)) as { code?: string };
      expect(error).not.toBe(ROLLBACK);
      expect(error.code).toBe(state);
    }
    // the real judge is back (each attempt rolled back): the allocation commits and the event is written
    await allocate(pay, doc, 10000);
    expect(await events("document_paid", doc)).toHaveLength(1);
  });

  it("two prepare_document runs at once on one record make one task (the advisory lock)", async () => {
    const auto = await rule("contact", "manual", [{ type: "prepare_document", document_type: "receipt" }]);
    const contact = await newContact();
    const run = "select app.run_automation_actions(a, 'contact', $2) as s from public.automations a where a.id = $1";
    const a = new Client({ connectionString: TEST_DB_URL });
    const b = new Client({ connectionString: TEST_DB_URL });
    await a.connect();
    await b.connect();
    try {
      await a.query("begin");
      const first = (await a.query(run, [auto, contact])).rows[0].s;
      expect(first).toEqual([{ action: "prepare_document", status: "ok" }]);
      await b.query("begin");
      let done = false;
      const second = b.query(run, [auto, contact]).then((r) => {
        done = true;
        return r.rows[0].s;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      // the second run waits on the lock while the first is open
      expect(done).toBe(false);
      await a.query("commit");
      expect(await second).toEqual([{ action: "prepare_document", status: "ok", warning: "an open task to prepare this document already exists" }]);
      await b.query("commit");
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("rollback").catch(() => undefined);
      await a.end();
      await b.end();
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where contact_id = $1 and document_prepare_type = 'receipt'", [contact]))).toBe(1);
    await off(auto);
  });

  it("a deal's contact in the bin is not linked to the task", async () => {
    const auto = await rule("deal", "manual", [{ type: "prepare_document", document_type: "proforma" }]);
    const contact = await newContact();
    const deal = await newDeal(contact);
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [contact]));
    await asAdmin((q) => q("select app.run_automation_actions(a, 'deal', $2) from public.automations a where a.id = $1", [auto, deal]));
    expect(await asAdmin(async (q) => (await q("select contact_id, deal_id from public.tasks where deal_id = $1", [deal])).rows)).toEqual([{ contact_id: null, deal_id: deal }]);
    await off(auto);
  });

  it("(468) ג: a credit invoice starts credit_invoice_issued, never document_issued; a retry holds while it is active", async () => {
    const auto = await rule("contact", "credit_invoice_issued");
    const contact = await newContact();
    const credit = await issued({ contact, deal: null }, { type: "credit_invoice" });
    expect(await events("document_issued", credit)).toEqual([]);
    const evs = await events("credit_invoice_issued", credit);
    expect(evs.map((e) => [e.entity_type, e.entity_id])).toEqual([["contact", contact]]);
    await process("credit_invoice_issued", credit);
    expect(await runsOf(auto, contact)).toBe(1);
    const f = await facts("credit_invoice_issued", "contact", contact, evs[0].id);
    expect(f).toEqual({ document_id: credit });
    expect(await holds("credit_invoice_issued", "contact", contact, f)).toBe(true);
    expect(await asAdmin((q) => one<{ f: string[] }>(q, "select app.automation_trigger_flags('credit_invoice_issued') as f"))).toEqual({ f: ["documents"] });
    await off(auto);
  });

  it("(470) ב: an issued invoice-receipt starts document_paid at once, once; a pulled one starts neither (467)", async () => {
    const contact = await newContact();
    const deal = await newDeal(contact);
    const receipt = await issued({ contact, deal });
    expect((await events("document_paid", receipt)).map((e) => e.entity_type)).toEqual(["deal", "contact"]);
    expect(await asAdmin((q) => count(q, "select 1 from app.document_paid_events where document_id = $1", [receipt]))).toBe(1);
    const ev = (await events("document_paid", receipt))[0];
    expect(await holds("document_paid", "deal", deal, await facts("document_paid", "deal", deal, ev.id))).toBe(true);
    // a receipt or a tax invoice issued does not start "paid" at issue
    const plainReceipt = await issued({ contact, deal }, { type: "receipt" });
    expect(await events("document_paid", plainReceipt)).toEqual([]);
    // a document taken in from the provider (no named request) starts nothing of DOC-18
    const pulled = await issued({ contact, deal }, { named: false });
    expect(await events("document_issued", pulled)).toEqual([]);
    expect(await events("document_paid", pulled)).toEqual([]);
  });

  it("(471) ב: a document-type filter narrows the issued and paid rules; a bad filter is refused on save", async () => {
    const insertRule = (trigger: string, config: unknown) =>
      insert(
        "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'deal', $3, $4, $5) returning id",
        [org, `סוג ${++n}`, trigger, JSON.stringify(config), JSON.stringify([{ type: "notify", to: "owner", title: "x" }])],
      );
    const onlyReceipt = await insertRule("document_issued", { doc_types: ["receipt"] });
    const onlyInvoiceReceipt = await insertRule("document_issued", { doc_types: ["tax_invoice_receipt", "tax_invoice"] });
    const paidInvoiceReceipt = await insertRule("document_paid", { doc_types: ["tax_invoice_receipt"] });
    const paidInvoice = await insertRule("document_paid", { doc_types: ["tax_invoice"] });
    const contact = await newContact();
    const deal = await newDeal(contact);
    const doc = await issued({ contact, deal });
    await process("document_issued", doc);
    await process("document_paid", doc);
    expect([await runsOf(onlyReceipt, deal), await runsOf(onlyInvoiceReceipt, deal), await runsOf(paidInvoiceReceipt, deal), await runsOf(paidInvoice, deal)]).toEqual([
      0, 1, 1, 0,
    ]);
    for (const id of [onlyReceipt, onlyInvoiceReceipt, paidInvoiceReceipt, paidInvoice]) await off(id);
    // refused: a type outside the trigger's list, a repeat, an empty list, not an array, the filter on another trigger
    for (const [trigger, config] of [
      ["document_paid", { doc_types: ["receipt"] }],
      ["document_issued", { doc_types: ["receipt", "receipt"] }],
      ["document_issued", { doc_types: [] }],
      ["document_issued", { doc_types: "receipt" }],
      ["document_recorded", { doc_types: ["receipt"] }],
    ] as const) {
      const err = await pgError(insertRule(trigger, config));
      expect(err.hint, JSON.stringify(config)).toBe("automation:doc_types");
    }
    expect(await asAdmin((q) => one<{ p: string | null }>(q, "select app.automation_doc_types_problem('document_issued', '{}'::jsonb) as p"))).toEqual({ p: null });
  });

  it("(476) ב: a typed invoice-receipt starts document_paid on insert, once; typed invoices, pulled, cancelled or zero start nothing", async () => {
    const contact = await newContact();
    const deal = await newDeal(contact);
    const c = { contact, deal };
    const typed = await invoice(c, "tax_invoice_receipt");
    const evs = await events("document_paid", typed);
    expect(evs.map((e) => [e.entity_type, e.entity_id])).toEqual([
      ["deal", deal],
      ["contact", contact],
    ]);
    expect(evs[0].payload).toEqual({ document_id: typed, doc_type: "tax_invoice_receipt", amount_agorot: 10000 });
    expect(await events("document_issued", typed)).toEqual([]);
    expect(await asAdmin((q) => count(q, "select 1 from app.document_paid_events where document_id = $1", [typed]))).toBe(1);
    // the retry check holds while it is active, and stops once it is cancelled
    const f = await facts("document_paid", "deal", deal, evs[0].id);
    expect(f).toEqual({ document_id: typed });
    expect(await holds("document_paid", "deal", deal, f)).toBe(true);
    await own((q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [typed]));
    expect(await holds("document_paid", "deal", deal, f)).toBe(false);
    // a typed tax invoice is not paid at insert
    const typedInvoice = await invoice(c, "tax_invoice");
    expect(await events("document_paid", typedInvoice)).toEqual([]);
    // zero amount: nothing
    const zero = await invoice(c, "tax_invoice_receipt", 0);
    expect(await events("document_paid", zero)).toEqual([]);
    // (a document is always inserted active: app.accounting_documents_check sets it; a cancel later is judged by the retry above)
    expect(await asAdmin((q) => one<{ s: string }>(q, "select status as s from public.accounting_documents where id = $1", [zero]))).toEqual({ s: "active" });
    // pulled from the provider (provider set, no issue request): nothing (467)
    const pulled = await issued(c, { named: false });
    expect(await events("document_paid", pulled)).toEqual([]);
    expect(await events("document_issued", pulled)).toEqual([]);
  });

  it("(476) ב: the doc_types filter applies to a typed invoice-receipt", async () => {
    const insertRule = (types: string[]) =>
      insert(
        "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'contact', 'document_paid', $3, $4) returning id",
        [org, `סוג ${++n}`, JSON.stringify({ doc_types: types }), JSON.stringify([{ type: "notify", to: "owner", title: "x" }])],
      );
    const yes = await insertRule(["tax_invoice_receipt"]);
    const no = await insertRule(["proforma"]);
    const contact = await newContact();
    const doc = await invoice({ contact, deal: null }, "tax_invoice_receipt");
    await process("document_paid", doc);
    expect([await runsOf(yes, contact), await runsOf(no, contact)]).toEqual([1, 0]);
    await off(yes);
    await off(no);
  });

  it("a person cannot write the task mark; another business gets no events", async () => {
    const contact = await newContact();
    const err = await pgError(
      own((q) => q("insert into public.tasks (organization_id, title, contact_id, document_prepare_type) values ($1, 'x', $2, 'tax_invoice')", [org, contact])),
    );
    expect(err.code).toBe("42501");
    const task = await insert("insert into public.tasks (organization_id, title, contact_id) values ($1, 'x', $2) returning id", [org, contact]);
    expect((await pgError(own((q) => q("update public.tasks set document_prepare_type = 'receipt' where id = $1", [task])))).code).toBe("42501");
    // events of this business's documents never land in another business
    expect(await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and event_type in ('document_issued', 'document_paid')", [otherOrg]))).toBe(0);
  });
});
