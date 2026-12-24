import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type Row = { key: string; limit: number | null; used: number };
type Usage = { usage: Row[] };

/**
 * BIL-01 (migration plan_usage_pdf_email): public.org_plan_usage also lists the PDF files of the month (what app.pdf_take counts in
 * app.pdf_months for the business's month) and the MARKETING email to customers this month and today (app.message_usage_days on
 * channel email, the day in the business's zone), each only while the plan caps it (owner (847) ב). Service email, other channels, other months and other businesses are not counted.
 */
describe("plan page: PDF and customer email quotas (BIL-01)", () => {
  let owner: { id: string };
  let org: string;
  let other: string;

  const rows = async (business: string) => {
    const u = await asUser(owner.id, async (q) => (await q<{ u: Usage }>("select public.org_plan_usage($1) as u", [business])).rows[0].u);
    return Object.fromEntries(u.usage.map((r) => [r.key, r])) as Record<string, Row>;
  };

  beforeAll(async () => {
    owner = await createUser("pue-owner");
    org = await createOrg(owner.id, "עסק מכסות PDF");
    other = await createOrg(owner.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'Asia/Jerusalem' where id = any ($1::uuid[])", [[org, other]]);
      await q(
        "update public.subscriptions set plan_key = 'basic', status = 'active', limit_overrides = $2::jsonb where organization_id = $1",
        [org, JSON.stringify({ max_pdf_per_month: 7, max_customer_emails_per_month: 50, max_customer_emails_per_day: 9 })],
      );
    });
  });

  it("lists the three capped rows with the plan's limits and zero use", async () => {
    const by = await rows(org);
    expect(by.max_pdf_per_month).toEqual({ key: "max_pdf_per_month", limit: 7, used: 0 });
    expect(by.max_customer_emails_per_month).toEqual({ key: "max_customer_emails_per_month", limit: 50, used: 0 });
    expect(by.max_customer_emails_per_day).toEqual({ key: "max_customer_emails_per_day", limit: 9, used: 0 });
  });

  it("counts this month's PDFs as app.pdf_take counts them", async () => {
    await asAdmin(async (q) => {
      await q("select app.pdf_take($1)", [org]);
      await q("select app.pdf_take($1)", [org]);
      await q("select app.pdf_take($1)", [other]);
      // an earlier month never counts
      await q(
        "insert into app.pdf_months (organization_id, month, produced) values ($1, (app.automation_run_month($1) - interval '1 month')::date, 40)",
        [org],
      );
    });
    expect((await rows(org)).max_pdf_per_month.used).toBe(2);
    expect((await rows(other)).max_pdf_per_month.used).toBe(1);
  });

  it("counts marketing email of the month and of today, not service email or other channels", async () => {
    await asAdmin(async (q) => {
      const today = "(now() at time zone 'Asia/Jerusalem')::date";
      await q(`insert into app.message_usage_days (organization_id, channel, day, marketing, service) values ($1, 'email', ${today}, 3, 11)`, [org]);
      await q(`insert into app.message_usage_days (organization_id, channel, day, marketing, service) values ($1, 'sms', ${today}, 5, 0)`, [org]);
      // earlier this month (only when today is not the 1st), and last month
      await q(
        `insert into app.message_usage_days (organization_id, channel, day, marketing, service)
         select $1, 'email', d, 4, 0 from (select ${today} - 1 as d) x where date_trunc('month', d) = date_trunc('month', ${today})`,
        [org],
      );
      await q(
        `insert into app.message_usage_days (organization_id, channel, day, marketing, service)
         values ($1, 'email', (date_trunc('month', ${today}) - interval '1 day')::date, 100, 0)`,
        [org],
      );
      await q(`insert into app.message_usage_days (organization_id, channel, day, marketing, service) values ($1, 'email', ${today}, 8, 0)`, [other]);
    });
    const firstOfMonth = await asAdmin(
      async (q) => (await q<{ f: boolean }>("select extract(day from (now() at time zone 'Asia/Jerusalem')) = 1 as f")).rows[0].f,
    );
    const by = await rows(org);
    expect(by.max_customer_emails_per_day.used).toBe(3);
    expect(by.max_customer_emails_per_month.used).toBe(firstOfMonth ? 3 : 7);
    expect((await rows(other)).max_customer_emails_per_day.used).toBe(8);
  });

  it("a row is left out while the plan sets no cap on it (owner (847) ב)", async () => {
    await asAdmin((q) =>
      q("update public.subscriptions set limit_overrides = $2::jsonb where organization_id = $1", [
        org,
        JSON.stringify({ max_pdf_per_month: null, max_customer_emails_per_month: null, max_customer_emails_per_day: null }),
      ]),
    );
    const by = await rows(org);
    expect(by.max_pdf_per_month).toBeUndefined();
    expect(by.max_customer_emails_per_month).toBeUndefined();
    expect(by.max_customer_emails_per_day).toBeUndefined();
  });
});
