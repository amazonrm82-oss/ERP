import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * HEB-07 part one (owner's answer (533) ב: Hebrew and English only): the customer pages answer `locale` from the customer's
 * preferred language (CON-10). app.customer_locale answers 'en' only for a customer of THIS business who prefers English,
 * else 'he' (Arabic, Russian and the rest wait for a translator), and nothing else about the person; no API role may call it.
 */
describe("customer locale on the customer pages (HEB-07)", () => {
  let owner: { id: string };
  let org: string, otherOrg: string;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const locale = (o: string, contact: string | null, lead: string | null = null, deal: string | null = null) =>
    asAdmin(async (q) => (await one<{ l: string }>(q, "select app.customer_locale($1, $2, $3, $4) as l", [o, contact, lead, deal])).l);
  const contact = (o: string, pref: string | null) =>
    asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, preferred_locale) values ($1, 'לקוח', $2) returning id", [o, pref])).id,
    );
  const lead = (o: string, pref: string | null) =>
    asAdmin(async (q) => {
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 order by position limit 1", [o])).id;
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, status_id, preferred_locale) values ($1, 'ליד', $2, $3) returning id", [o, status, pref])).id;
    });

  beforeAll(async () => {
    owner = await createUser("loc-owner");
    org = await createOrg(owner.id, "עסק השפה");
    const other = await createUser("loc-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
  });

  it("answers en only for a customer of this business who prefers English", async () => {
    const en = await contact(org, "en");
    const ar = await contact(org, "ar");
    const ru = await contact(org, "ru");
    const none = await contact(org, null);
    const foreign = await contact(otherOrg, "en");
    expect(await locale(org, en)).toBe("en");
    expect(await locale(org, ar)).toBe("he");
    expect(await locale(org, ru)).toBe("he");
    expect(await locale(org, none)).toBe("he");
    expect(await locale(org, null)).toBe("he");
    // another business's customer is never read
    expect(await locale(org, foreign)).toBe("he");
    // a lead, and a deal's contact when the record names no contact of its own
    expect(await locale(org, null, await lead(org, "en"))).toBe("en");
    expect(await locale(org, null, await lead(org, "fr"))).toBe("he");
    const { pipelineId, stages } = await defaultPipeline(org);
    const deal = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עבודה', $2, $3, $4) returning id",
          [org, pipelineId, stages.find((s) => s.kind === "open")!.id, en],
        )
      ).id,
    );
    expect(await locale(org, null, null, deal)).toBe("en");
    // the named contact decides alone: its empty preference is Hebrew even when the deal's contact prefers English
    expect(await locale(org, none, null, deal)).toBe("he");
    expect(await locale(org, ar, null, deal)).toBe("he");
    // the deal's contact decides alone over a lead, and an English lead counts only when no contact is found
    const enLead = await lead(org, "en");
    expect(await locale(org, null, enLead, deal)).toBe("en");
    expect(await locale(org, none, enLead)).toBe("he");
    // a named contact of another business is not found, so the deal's contact decides
    expect(await locale(org, foreign, null, deal)).toBe("en");
  });

  it("is callable by no API role", async () => {
    for (const run of [asService, (fn: (q: Query) => Promise<unknown>) => asUser(owner.id, fn)]) {
      expect((await pgError(run((q) => q("select app.customer_locale($1, null, null, null)", [org])))).code).toBe("42501");
    }
  });

  it("every customer page function answers the locale on its found answers", async () => {
    const rows = await asAdmin((q) =>
      q<{ name: string; src: string }>(
        `select p.proname as name, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('quote_public','order_public','signature_public','statement_public','document_public','booking_manage_public')`,
      ),
    );
    expect(rows.rows).toHaveLength(6);
    for (const r of rows.rows) expect(r.src, r.name).toMatch(/'locale', app\.customer_locale(_kept)?\(/);
  });

  it("the statement page answers the contact's language", async () => {
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ documents: true, payments: true, balances: true })]),
    );
    const page = async (pref: string | null) => {
      const c = await contact(org, pref);
      const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.statement_link_create($1, $2, null) as t", [org, c])).t);
      return asService(async (q) => (await one<{ p: { locale: string } }>(q, "select public.statement_public($1, null) as p", [token])).p);
    };
    expect((await page("en")).locale).toBe("en");
    expect((await page("ru")).locale).toBe("he");
    expect((await page(null)).locale).toBe("he");
  });
});
