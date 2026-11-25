import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

// RVW-140 (weekly review 25 November 2026): a document on a company is on neither a deal nor a contact
// (accounting_documents_company_shape, 20261006021381_accounting_documents_company_only.sql, validated by the next file).
// 021355 had widened it to "no deal" only, so a person could record one document on contact A and an unrelated company B.

type U = { id: string; email: string };

afterAll(closePool);

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

describe("a document on a company names no contact and no deal (RVW-140)", () => {
  let owner: U, recorder: U;
  let org: string;
  let contactA: string, companyB: string, deal: string;
  let n = 0;

  const insert = (u: U, cols: { contact_id?: string | null; company_id?: string | null; deal_id?: string | null }, type = "tax_invoice") =>
    asUser(u.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, contact_id, company_id, deal_id, doc_type, number, doc_date, amount_agorot)
           values ($1, $2, $3, $4, $5, $6, current_date, 11700) returning id`,
          [org, cols.contact_id ?? null, cols.company_id ?? null, cols.deal_id ?? null, type, `CS-${++n}`],
        )
      ).id,
    );

  beforeAll(async () => {
    owner = await createUser("rvw140-owner");
    org = await createOrg(owner.id, "עסק המסמכים לחברה");
    recorder = await addMember(org, owner.id, "manager", "rvw140-manager");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": true, \"payments\": true}' where organization_id = $1", [org]));
    [contactA, companyB] = await asUser(owner.id, async (q) => {
      const a = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'אבי', $2) returning id", [org, owner.id])).id;
      const b = (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה ב', $2) returning id", [org, owner.id])).id;
      return [a, b];
    });
    const pipe = await defaultPipeline(org);
    deal = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [org, pipe.pipelineId, pipe.stages[0].id, contactA, owner.id])).id,
    );
  });

  it("the constraint is validated and says company alone", async () => {
    const row = await asAdmin(async (q) =>
      one<{ valid: boolean; def: string }>(
        q,
        "select convalidated as valid, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'public.accounting_documents'::regclass and conname = 'accounting_documents_company_shape'",
      ),
    );
    expect(row.valid).toBe(true);
    expect(row.def).toContain("company_id IS NULL");
    expect(row.def).toContain("deal_id IS NULL");
    expect(row.def).toContain("contact_id IS NULL");
  });

  it("a person's document with a company and a contact, or a company and a deal, is refused", async () => {
    for (const u of [owner, recorder]) {
      expect((await pgError(insert(u, { contact_id: contactA, company_id: companyB }))).code, u.email).toBe("23514");
      expect((await pgError(insert(u, { deal_id: deal, company_id: companyB }))).code, u.email).toBe("23514");
      expect((await pgError(insert(u, { contact_id: contactA, deal_id: deal, company_id: companyB }, "proforma"))).code, u.email).toBe("23514");
    }
  });

  it("a company alone, a contact, a deal: recorded as before", async () => {
    expect(await insert(owner, { company_id: companyB })).toBeTruthy();
    expect(await insert(recorder, { contact_id: contactA })).toBeTruthy();
    expect(await insert(recorder, { deal_id: deal, contact_id: contactA })).toBeTruthy();
  });

  it("the server's pull path still records on a contact or a company", async () => {
    const doc = (number: string) => ({ type: "tax_invoice", number, date: new Date().toISOString().slice(0, 10), total_agorot: 11700, provider_document_id: `pull_${number}` });
    const ids = await asAdmin(async (q) => [
      (await one<{ id: string }>(q, "select app.invoice_document_insert($1, 'fake', $2, $3, $4, false) as id", [org, JSON.stringify(doc(`P-${++n}`)), `company:${companyB}`, owner.id])).id,
      (await one<{ id: string }>(q, "select app.invoice_document_insert($1, 'fake', $2, $3, $4, false) as id", [org, JSON.stringify(doc(`P-${++n}`)), `contact:${contactA}`, owner.id])).id,
    ]);
    const rows = await asAdmin(async (q) =>
      (await q<{ contact_id: string | null; company_id: string | null; deal_id: string | null }>("select contact_id, company_id, deal_id from public.accounting_documents where id = any($1) order by company_id nulls last", [ids])).rows,
    );
    expect(rows).toEqual([
      { contact_id: null, company_id: companyB, deal_id: null },
      { contact_id: contactA, company_id: null, deal_id: null },
    ]);
  });
});
