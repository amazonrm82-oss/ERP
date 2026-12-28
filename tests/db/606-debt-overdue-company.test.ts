import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * GAP-12 follow-up: the "debt overdue" trigger runs on company rules too. A company rule runs once per overdue debt document
 * of the company: the document's own company (an opening balance), else its contact's company, else its deal's company; a
 * document with no live company, or a company in the bin, runs nothing. Deal and contact rules are unchanged.
 */
describe("debt overdue on company rules (GAP-12 follow-up)", () => {
  let owner: U;
  let org: string;
  let pipelineId: string, stageId: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const insert = (sql: string, params: unknown[]) => asUser(owner.id, async (q) => (await one<{ id: string }>(q, sql, params)).id);
  const today = () =>
    asAdmin(async (q) => (await one<{ d: string }>(q, "select to_char((now() at time zone o.timezone)::date, 'YYYY-MM-DD') as d from public.organizations o where o.id = $1", [org])).d);
  const shift = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const company = () => insert("insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, `חברה ${++n}`, owner.id]);
  const contact = (companyId: string | null) =>
    insert("insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, $2, $3, $4) returning id", [org, `לקוח ${++n}`, owner.id, companyId]);
  const deal = (companyId: string | null, contactId: string | null = null) =>
    insert("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, company_id, contact_id) values ($1, $2, $3, $4, $5, $6, $7) returning id", [
      org,
      `עסקה ${++n}`,
      pipelineId,
      stageId,
      owner.id,
      companyId,
      contactId,
    ]);
  const invoice = async (links: { deal?: string | null; contact?: string | null }, dueIn: number) => {
    const t = await today();
    return insert(
      "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date) values ($1, $2, $3, 'tax_invoice', $4, $5, 10000, $6) returning id",
      [org, links.deal ?? null, links.contact ?? null, `INV-${++n}`, shift(t, -10), shift(t, dueIn)],
    );
  };
  const rule = (entity: "company" | "contact") =>
    insert(
      `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions)
       values ($1, $2, $3, 'debt_overdue', '{}', $4) returning id`,
      [org, `חוב ${++n}`, entity, JSON.stringify([{ type: "notify", to: "owner", title: "חוב" }])],
    );
  const pass = () =>
    asAdmin(async (q) => {
      await q("select set_config('app.date_trigger_hour', '0', true)");
      return (await one<{ n: number }>(q, "select app.run_debt_automations() as n")).n;
    });
  const runsOf = (auto: string, record: string) =>
    asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, record]));

  beforeAll(async () => {
    owner = await createUser("doc-owner");
    org = await createOrg(owner.id, "עסק חובות החברות");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ documents: true, payments: true })]));
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    stageId = pipe.stages.find((s) => s.kind === "open")!.id;
  });

  it("runs a company rule for the company's own opening balance and its contacts' and deals' documents, once each", async () => {
    const companyRule = await rule("company");
    const contactRule = await rule("contact");
    const acme = await company();
    const worker = await contact(acme);
    const dealOfAcme = await deal(acme);
    const t = await today();
    const opening = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "select public.opening_balance_set($1, null, $2, 50000, $3::date, $4::date) as id", [org, acme, shift(t, -30), shift(t, -2)])).id,
    );
    expect(opening).toBeTruthy();
    await invoice({ contact: worker }, -1);
    await invoice({ deal: dealOfAcme }, -1);
    // not yet due: nothing
    await invoice({ contact: worker }, 3);
    await pass();
    expect(await runsOf(companyRule, acme)).toBe(3);
    // the contact rule still sees only its contact's own document
    expect(await runsOf(contactRule, worker)).toBe(1);
    await pass();
    expect(await runsOf(companyRule, acme)).toBe(3);
  });

  it("a company is reached through a contact or a deal only while it is not in the bin (review L1)", async () => {
    const companyRule = await rule("company");
    const beta = await company();
    const binnedContact = await contact(beta);
    const binnedDeal = await deal(beta);
    await invoice({ contact: binnedContact }, -1);
    await invoice({ deal: binnedDeal }, -1);
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [binnedContact]);
      await q("update public.deals set deleted_at = now() where id = $1", [binnedDeal]);
    });
    await pass();
    expect(await runsOf(companyRule, beta)).toBe(0);
    // back from the bin, the contact's document reaches the company again
    await asUser(owner.id, (q) => q("update public.contacts set deleted_at = null where id = $1", [binnedContact]));
    await pass();
    expect(await runsOf(companyRule, beta)).toBe(1);
  });

  it("a document with no company, or a company in the bin, runs no company rule", async () => {
    const companyRule = await rule("company");
    const loner = await contact(null);
    await invoice({ contact: loner }, -1);
    const gone = await company();
    const goneContact = await contact(gone);
    await invoice({ contact: goneContact }, -1);
    await asUser(owner.id, (q) => q("update public.companies set deleted_at = now() where id = $1", [gone]));
    await pass();
    // only the first tests' companies run (three documents and one restored contact's document): the loner's document
    // and the binned company's run nothing
    expect(await runsOf(companyRule, gone)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1", [companyRule]))).toBe(4);
  });
});
