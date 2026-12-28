import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * Tables with an amount whose currency is said elsewhere, with the reason.
 * Every other table with an *_agorot column must have a `currency` column (TAX-06).
 */
const NO_CURRENCY_COLUMN: Record<string, string> = {
  // the platform's own price list (shared ground), billed in shekels
  plans: "platform price list",
};

/** TAX-06: a currency column next to every amount; shekels only for now. */
describe("currency next to every amount", () => {
  let owner: { id: string };
  let member: { id: string };
  let org: string;

  beforeAll(async () => {
    owner = await createUser("money-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "money-member");
  });

  it("every public table with an amount in agorot has a currency column (or a reason above)", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ table_name: string; has_currency: boolean }>(
          `select c.table_name,
                  exists (select 1 from information_schema.columns x
                           where x.table_schema = 'public' and x.table_name = c.table_name and x.column_name = 'currency') as has_currency
             from information_schema.columns c
             join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name like '%\\_agorot'
            group by c.table_name`,
        )
      ).rows,
    );
    const tables = rows.map((row) => row.table_name);
    expect(tables).toEqual(expect.arrayContaining(["deals", "leads"]));
    const missing = rows.filter((row) => !row.has_currency && !(row.table_name in NO_CURRENCY_COLUMN)).map((row) => row.table_name);
    expect(missing).toEqual([]);
  });

  it("a lead's budget is in shekels: the default, and the only value accepted", async () => {
    const status = await defaultLeadStatus(org);
    const lead = await asUser(member.id, async (q) =>
      (
        await q<{ id: string; currency: string }>(
          "insert into public.leads (organization_id, status_id, full_name, budget_agorot) values ($1, $2, 'ליד', 500000) returning id, currency",
          [org, status],
        )
      ).rows[0],
    );
    expect(lead.currency).toBe("ILS");
    // a client may send it (column grant), and only ILS passes
    await asUser(member.id, (q) =>
      q("insert into public.leads (organization_id, status_id, full_name, currency) values ($1, $2, 'ליד 2', 'ILS')", [org, status]),
    );
    expect((await pgError(asUser(member.id, (q) => q("update public.leads set currency = 'USD' where id = $1", [lead.id])))).code).toBe("23514");
    expect((await pgError(asUser(member.id, (q) => q("update public.leads set currency = null where id = $1", [lead.id])))).code).toBe("23502");
    expect(
      (await pgError(asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name, currency) values ($1, $2, 'x', 'EUR')", [org, status])))).code,
    ).toBe("23514");
  });

  it("a deal is in shekels by default, and USD is refused", async () => {
    const status = await asAdmin(async (q) =>
      (
        await q<{ pipeline_id: string; stage_id: string }>(
          "select p.id as pipeline_id, s.id as stage_id from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default order by s.position limit 1",
          [org],
        )
      ).rows[0],
    );
    const deal = await asUser(member.id, async (q) =>
      (
        await q<{ id: string; currency: string }>(
          "insert into public.deals (organization_id, pipeline_id, stage_id, name, amount_agorot) values ($1, $2, $3, 'עסקה', 100000) returning id, currency",
          [org, status.pipeline_id, status.stage_id],
        )
      ).rows[0],
    );
    expect(deal.currency).toBe("ILS");
    expect((await pgError(asUser(member.id, (q) => q("update public.deals set currency = 'USD' where id = $1", [deal.id])))).code).toBe("23514");
  });

  it("every currency column next to an amount refuses anything but ILS", async () => {
    const tables = await asAdmin(async (q) =>
      (
        await q<{ table_name: string }>(
          `select distinct c.table_name
             from information_schema.columns c
             join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'currency'
              and exists (select 1 from information_schema.columns a
                           where a.table_schema = 'public' and a.table_name = c.table_name and a.column_name like '%\\_agorot')`,
        )
      ).rows.map((row) => row.table_name),
    );
    expect(tables).toEqual(expect.arrayContaining(["deals", "leads"]));
    // by behaviour, on every such table: a row of this test's own organization, set to USD, refused. The rows are
    // made here (as the server, triggers off; CHECK constraints still apply), so the test passes alone and in any
    // order; a new table needs its own line in SAMPLE_ROWS.
    const status = await defaultLeadStatus(org);
    const pipe = await defaultPipeline(org);
    // SUB-01: the billing the line, cycle and event samples hang on (made once, whichever comes first)
    const sampleBilling = async (q: Query): Promise<string> => {
      const found = (await q<{ id: string }>("select id from public.recurring_billings where organization_id = $1 limit 1", [org])).rows[0];
      if (found) return found.id;
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'מנוי לבדיקת מטבע') returning id", [org])).rows[0].id;
      return (await q<{ id: string }>("insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day, prices_include_vat) values ($1, $2, 'חיוב לבדיקת מטבע', 'monthly', current_date, 1, false) returning id", [org, contact])).rows[0].id;
    };
    const SAMPLE_ROWS: Record<string, (q: Query) => Promise<void>> = {
      leads: async (q) => {
        await q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ליד לבדיקת מטבע')", [org, status]);
      },
      // ADS-04: the pulled spend (server-written)
      ad_spend_days: async (q) => {
        await q("insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot) values ($1, 'meta', '2026-10-01', 'c-cur', 'קמפיין', 1000)", [org]);
      },
      // PRJ-06: a project's budget and hourly rate
      projects: async (q) => {
        await q(
          "insert into public.projects (organization_id, name, budget_agorot, stage_id) select $1, 'פרויקט לבדיקת מטבע', 1000, s.id from public.project_stages s where s.organization_id = $1 order by s.position limit 1",
          [org],
        );
      },
      // PRJ-05 (1019) ב: an employee's hourly rate
      member_hourly_rates: async (q) => {
        await q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 1000, '2026-01-01')", [org, owner.id]);
      },
      // EXP-01
      expenses: async (q) => {
        await q("insert into public.expenses (organization_id, spent_on, amount_agorot) values ($1, '2026-12-01', 1000)", [org]);
      },
      // SEG-03
      campaign_costs: async (q) => {
        await q("insert into public.campaign_costs (organization_id, campaign, month, amount_agorot) values ($1, 'קמפיין', '2026-10-01', 1000)", [org]);
      },
      deals: async (q) => {
        await q("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לבדיקת מטבע', $2, $3)", [org, pipe.pipelineId, pipe.stages[0].id]);
      },
      products: async (q) => {
        await q("insert into public.products (organization_id, name) values ($1, 'מוצר לבדיקת מטבע')", [org]);
      },
      price_list_lines: async (q) => {
        const product = (await q<{ id: string }>("insert into public.products (organization_id, name) values ($1, 'מוצר במחירון') returning id", [org])).rows[0].id;
        const list = (await q<{ id: string }>("insert into public.price_lists (organization_id, name, prices_include_vat) values ($1, 'מחירון לבדיקה', false) returning id", [org])).rows[0].id;
        await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, list, product]);
      },
      // PL-04: a special price for a customer
      customer_prices: async (q) => {
        const product = (await q<{ id: string }>("insert into public.products (organization_id, name) values ($1, 'מוצר במחיר מיוחד') returning id", [org])).rows[0].id;
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח מיוחד') returning id", [org])).rows[0].id;
        await q("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot) values ($1, $2, $3, 1000)", [org, product, contact]);
      },
      // DSC-03: a coupon of a fixed amount
      coupons: async (q) => {
        await q("insert into public.coupons (organization_id, code, name, discount_agorot) values ($1, 'CUR10', 'קופון', 1000)", [org]);
      },
      product_costs: async (q) => {
        const product = (await q<{ id: string }>("insert into public.products (organization_id, name) values ($1, 'מוצר עם עלות') returning id", [org])).rows[0].id;
        await q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 500)", [org, product]);
      },
      deal_lines: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם שורה', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        await q("insert into public.deal_lines (organization_id, deal_id, description, price_includes_vat, price_source, quantity, unit_price_agorot) values ($1, $2, 'שורה', false, 'manual', 1, 1000)", [org, deal]);
      },
      // PRD-06 follow-up
      deal_line_costs: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם עלות בשורה', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        const line = (
          await q<{ id: string }>(
            "insert into public.deal_lines (organization_id, deal_id, description, price_includes_vat, price_source, quantity, unit_price_agorot) values ($1, $2, 'שורה', false, 'manual', 1, 1000) returning id",
            [org, deal],
          )
        ).rows[0].id;
        await q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 400)", [org, line]);
      },
      // QUO-01, QUO-02
      quotes: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם הצעה', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        await q("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה לבדיקת מטבע', $2)", [org, deal]);
      },
      quote_lines: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם הצעה ושורה', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        const quote = (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה עם שורה', $2) returning id", [org, deal])).rows[0].id;
        await q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, quote]);
      },
      // ORD-01
      orders: async (q) => {
        await q("insert into public.orders (organization_id) values ($1)", [org]);
      },
      order_lines: async (q) => {
        const order = (await q<{ id: string }>("insert into public.orders (organization_id) values ($1) returning id", [org])).rows[0].id;
        await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, order]);
      },
      // DOC-01
      accounting_documents: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח למסמך') returning id", [org])).rows[0].id;
        await q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'CUR-1', 1000)", [org, contact]);
      },
      // DOC-02
      accounting_document_lines: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לשורת מסמך') returning id", [org])).rows[0].id;
        const doc = (
          await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'CUR-L', 1000) returning id", [org, contact])
        ).rows[0].id;
        await q("insert into public.accounting_document_lines (organization_id, document_id, position, description, unit_price_agorot) values ($1, $2, 1, 'שורה', 1000)", [org, doc]);
      },
      // PAY-01
      payments: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לתשלום') returning id", [org])).rows[0].id;
        await q("insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 1000, 'transfer')", [org, contact]);
      },
      // PAY-02 (triggers are off here: the row is the server's)
      payment_allocations: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לשיוך') returning id", [org])).rows[0].id;
        const payment = (await q<{ id: string }>("insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 1000, 'transfer') returning id", [org, contact])).rows[0].id;
        const document = (
          await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'CUR-AL', 1000) returning id", [org, contact])
        ).rows[0].id;
        await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 500)", [org, payment, document]);
      },
      // PAY-08 (triggers are off here: the row is the server's)
      payment_refunds: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח להחזר') returning id", [org])).rows[0].id;
        const payment = (await q<{ id: string }>("insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 1000, 'transfer') returning id", [org, contact])).rows[0].id;
        await q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, 100, 'transfer')", [org, payment]);
      },
      // LNK-02 (triggers are off here: the row is the server's)
      payment_links: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לקישור') returning id", [org])).rows[0].id;
        await q("insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 1000, current_date + 1, 'fake')", [org, contact]);
      },
      // DOC-11 (the row is the server's)
      invoice_document_inbox: async (q) => {
        await q("insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot) values ($1, 'fake', 'fake_doc_currency', 'receipt', 'CUR-1', current_date, 1000)", [org]);
      },
      // PKG-01 (triggers are off here: the row is the server's)
      punch_cards: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לכרטיסייה') returning id", [org])).rows[0].id;
        const product = (await q<{ id: string }>("insert into public.products (organization_id, name, kind, punch_entries) values ($1, 'כרטיסייה למטבע', 'punch_card', 5) returning id", [org])).rows[0].id;
        await q("insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, price_agorot) values ($1, $2, $3, 'כרטיסייה', 5, 1000)", [org, contact, product]);
      },
      // GAP-12 (triggers are off here: the row is the server's)
      opening_credit_allocations: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לקיזוז') returning id", [org])).rows[0].id;
        const credit = (
          await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, amount_agorot) values ($1, $2, 'opening_balance', -1000) returning id", [org, contact])
        ).rows[0].id;
        const document = (
          await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'CUR-OC', 1000) returning id", [org, contact])
        ).rows[0].id;
        await q("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 500)", [org, credit, document]);
      },
      // PAY-03 (triggers are off here: the rows are the server's)
      payment_credit_companies: async (q) => {
        const company = (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברה ליתרה') returning id", [org])).rows[0].id;
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, company_id) values ($1, 'לקוח ליתרה', $2) returning id", [org, company])).rows[0].id;
        const payment = (await q<{ id: string }>("insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, 1000, 'transfer') returning id", [org, contact])).rows[0].id;
        await q("insert into public.payment_credit_companies (organization_id, payment_id, company_id, credit_agorot) values ($1, $2, $3, 1000)", [org, payment, company]);
      },
      customer_credit_totals: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לסך יתרה') returning id", [org])).rows[0].id;
        await q("insert into public.customer_credit_totals (organization_id, contact_id, credit_agorot) values ($1, $2, 1000)", [org, contact]);
      },
      // BAL-02 (triggers are off here: the rows are the server's)
      debt_document_customers: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לחוב') returning id", [org])).rows[0].id;
        const document = (
          await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'CUR-DB', 1000) returning id", [org, contact])
        ).rows[0].id;
        await q("insert into public.debt_document_customers (organization_id, document_id, contact_id, balance_agorot) values ($1, $2, $3, 1000) on conflict (organization_id, document_id, contact_id) do nothing", [org, document, contact]);
      },
      customer_debt_totals: async (q) => {
        const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לסך חוב') returning id", [org])).rows[0].id;
        await q("insert into public.customer_debt_totals (organization_id, contact_id, open_agorot) values ($1, $2, 1000) on conflict (organization_id, contact_id) do nothing", [org, contact]);
      },
      // QUO-04
      quote_template_lines: async (q) => {
        const template = (await q<{ id: string }>("insert into public.quote_templates (organization_id, name) values ($1, 'תבנית לבדיקת מטבע') returning id", [org])).rows[0].id;
        await q("insert into public.quote_template_lines (organization_id, template_id, name, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, template]);
      },
      // SUB-01..05: a recurring billing, its line, a cycle and its history (triggers off: the rows as stored)
      recurring_billings: async (q) => {
        await sampleBilling(q);
      },
      recurring_billing_lines: async (q) => {
        const billing = await sampleBilling(q);
        await q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, billing]);
      },
      recurring_billing_cycles: async (q) => {
        const billing = await sampleBilling(q);
        await q("insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date, current_date, 1000, 0, 1000)", [org, billing]);
      },
      recurring_billing_events: async (q) => {
        const billing = await sampleBilling(q);
        await q("insert into public.recurring_billing_events (organization_id, billing_id, kind, new_amount_agorot) values ($1, $2, 'price_changed', 1000)", [org, billing]);
      },
      // SUB-06: an automatic charge of a cycle
      recurring_charges: async (q) => {
        const billing = await sampleBilling(q);
        const cycle = (
          await q<{ id: string }>("insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date + 40, current_date + 40, 1000, 0, 1000) returning id", [org, billing])
        ).rows[0].id;
        await q("insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) values ($1, $2, $3, 1, 1000, 'fake', current_date)", [org, billing, cycle]);
      },
      // QUO-08: an acceptance keeps the totals as sent and as accepted
      quote_decisions: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם החלטה', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        const quote = (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה עם החלטה', $2) returning id", [org, deal])).rows[0].id;
        await q("insert into public.quote_decisions (organization_id, quote_id, decision, content_sha256) values ($1, $2, 'rejected', $3)", [org, quote, "0".repeat(64)]);
      },
      // APR-01: an amount rule; APR-02: a request keeps the quote's amount when asked
      approval_rules: async (q) => {
        await q("insert into public.approval_rules (organization_id, kind, threshold_agorot, approver_kind, approver_role) values ($1, 'quote_amount', 1000, 'role', 'admin')", [org]);
      },
      approval_requests: async (q) => {
        const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם בקשת אישור', $2, $3) returning id", [org, pipe.pipelineId, pipe.stages[0].id])).rows[0].id;
        const quote = (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה עם בקשת אישור', $2) returning id", [org, deal])).rows[0].id;
        await q("insert into public.approval_requests (organization_id, quote_id, fingerprint, amount_agorot, steps) values ($1, $2, $3, 1000, '[]')", [org, quote, "0".repeat(64)]);
      },
      // CMS-01: a fixed amount per deal; CMS-04: an approved statement's totals
      commission_plans: async (q) => {
        await q("insert into public.commission_plans (organization_id, name, basis, kind, fixed_agorot) values ($1, 'עמלה קבועה', 'won_deal', 'fixed_per_deal', 1000)", [org]);
      },
      commission_statements: async (q) => {
        await q("insert into public.commission_statements (organization_id, user_id, month, plan_snapshot, items_agorot, adjustments_agorot, total_agorot) values ($1, $2, '2026-01-01', '{}', 0, 0, 0)", [org, member.id]);
      },
      // CAL-16: a booking page's deposit
      booking_pages: async (q) => {
        await q(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, is_active, deposit_agorot) select $1, $2, 'דף לבדיקת מטבע', t.id, false, 1000 from public.meeting_types t where t.organization_id = $1 order by t.position limit 1",
          [org, member.id],
        );
      },
      // PKG-04: the policy's fee and an event's fee
      cancellation_policies: async (q) => {
        await q("insert into public.cancellation_policies (organization_id, fee_agorot) values ($1, 1000) on conflict (organization_id) do nothing", [org]);
      },
      meeting_policy_events: async (q) => {
        const meeting = (
          await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, buffer_before_minutes, buffer_after_minutes) values ($1, 'פגישה לבדיקת מטבע', now(), now() + interval '1 hour', 0, 0) returning id", [org])
        ).rows[0].id;
        await q("insert into public.meeting_policy_events (organization_id, meeting_id, kind, action, fee_agorot) values ($1, $2, 'no_show', 'fee', 1000)", [org, meeting]);
      },
    };
    expect(tables.filter((table) => !(table in SAMPLE_ROWS)), "add a sample row for every table with a currency").toEqual([]);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      for (const table of tables) await SAMPLE_ROWS[table](q);
    });
    // PL-04 / DSC-03: the plan check of those tables' triggers runs before the CHECK; give the keys so the CHECK is what refuses
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true, \"coupons\": true}'::jsonb where organization_id = $1", [org]),
    );
    for (const table of tables) {
      const error = await pgError(
        asAdmin(async (q) => {
          const res = await q(
            `update public.${table} set currency = 'USD' where ctid = (select ctid from public.${table} where organization_id = $1 limit 1) returning 1`,
            [org],
          );
          if (res.rowCount === 0) throw Object.assign(new Error(`no row in ${table} to try`), { code: "no_row" });
        }),
      );
      expect(error.code, table).toBe("23514");
    }
  });

  it("sample leads noted before the column existed still count as untouched", async () => {
    const other = await createUser("money-sample");
    const org2 = await createOrg(other.id);
    await asUser(other.id, (q) => q("select public.sample_data_add($1)", [org2]));
    // as on the hosted database: notes taken before this migration have no currency key
    await asAdmin((q) => q("update app.sample_records set snapshot = snapshot - 'currency' where organization_id = $1 and lead_id is not null", [org2]));
    const rows = await asUser(other.id, async (q) =>
      (await q<{ record_type: string; removable: boolean }>("select * from public.sample_data_records($1)", [org2])).rows,
    );
    const leads = rows.filter((row) => row.record_type === "lead");
    expect(leads.length).toBeGreaterThan(0);
    expect(leads.every((row) => row.removable)).toBe(true);
    // a lead that a person changed is still kept (app.sample_records is not readable by clients: pick it as admin)
    const changed = await asAdmin(async (q) =>
      (await q<{ id: string }>("select lead_id as id from app.sample_records where organization_id = $1 and lead_id is not null limit 1", [org2])).rows[0].id,
    );
    await asUser(other.id, (q) => q("update public.leads set budget_agorot = 12345 where id = $1", [changed]));
    const after = await asUser(other.id, async (q) =>
      (await q<{ record_type: string; removable: boolean }>("select * from public.sample_data_records($1)", [org2])).rows,
    );
    expect(after.filter((row) => row.record_type === "lead" && !row.removable)).toHaveLength(1);
  });
});
