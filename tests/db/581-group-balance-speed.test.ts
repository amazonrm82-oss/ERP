import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

/**
 * BAL-05 review (item 1): a group of 200 companies with 2,000 contacts, 6,000 tax invoices and 4,000 payments (half of them
 * allocated) answers well under the hosted statement timeout (8 s for authenticated). The fixture is analyzed first:
 * unanalyzed estimates hide plans that real statistics pick (021144).
 */
describe("the combined balance of a large group (BAL-05 review)", () => {
  let owner: { id: string };
  let org: string;
  let root: string;
  const BOUND_MS = 3000;

  beforeAll(async () => {
    owner = await createUser("gbs-owner");
    org = await createOrg(owner.id, "קבוצה גדולה");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1",
        [org, JSON.stringify({ documents: true, payments: true, balances: true, group_balance: true })]);
      root = (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'שורש', $2) returning id", [org, owner.id])).rows[0].id;
      // 11 branches under the root and 188 companies under them: 200 in all
      await q(`insert into public.companies (organization_id, name, owner_id, parent_company_id)
               select $1, 'סניף ' || g, $2, $3 from generate_series(1, 11) g`, [org, owner.id, root]);
      await q(`with b as (select array_agg(id order by id) as ids from public.companies where organization_id = $1 and parent_company_id = $3)
               insert into public.companies (organization_id, name, owner_id, parent_company_id)
               select $1, 'בת ' || g, $2, b.ids[1 + g % 11] from b, generate_series(1, 188) g`, [org, owner.id, root]);
      await q(`with c as (select array_agg(id order by id) as ids from public.companies where organization_id = $1)
               insert into public.contacts (organization_id, first_name, owner_id, company_id)
               select $1, 'איש ' || g, $2, c.ids[1 + g % 200] from c, generate_series(1, 2000) g`, [org, owner.id]);
      await q(`with k as (select array_agg(id order by id) as ids from public.contacts where organization_id = $1)
               insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date)
               select $1, k.ids[1 + g % 2000], 'tax_invoice', 'S-' || g, current_date - 130, 10000 + g, current_date - (g % 120)
                 from k, generate_series(1, 6000) g`, [org]);
      await q(`with k as (select array_agg(id order by id) as ids from public.contacts where organization_id = $1)
               insert into public.payments (organization_id, contact_id, amount_agorot, paid_on, method)
               select $1, k.ids[1 + g % 2000], 5000, current_date - 1, 'transfer' from k, generate_series(1, 4000) g`, [org]);
      // one payment of each contact allocated in full to one invoice of the same contact (2,000 allocations)
      await q(`insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot)
               select $1, p.id, d.id, 5000
                 from (select distinct on (contact_id) id, contact_id from public.payments where organization_id = $1 order by contact_id, id) p
                 join (select distinct on (contact_id) id, contact_id from public.accounting_documents where organization_id = $1 order by contact_id, id) d
                   on d.contact_id = p.contact_id`, [org]);
      await q("analyze public.companies, public.contacts, public.deals, public.accounting_documents, public.payments, public.payment_allocations, public.payment_refunds, public.opening_credit_allocations");
    });
  }, 600_000);

  it("answers the full group within the bound", async () => {
    const run = async () => {
      const started = Date.now();
      const answer = await asUser(owner.id, async (q) =>
        (await q<{ g: { partial: boolean; companies_count: number; open_documents: number; credit: number } }>(
          "select public.company_group_balance($1, $2) as g", [org, root])).rows[0].g);
      return { ms: Date.now() - started, answer };
    };
    await run(); // warm
    const { ms, answer } = await run();
    console.log(`company_group_balance on 200 companies / 6,000 invoices / 4,000 payments: ${ms} ms`);
    expect(answer).toMatchObject({ partial: false, companies_count: 200, open_documents: 6000 });
    expect(Number(answer.credit)).toBe(2000 * 5000);
    expect(ms).toBeLessThan(BOUND_MS);
  }, 120_000);
});
