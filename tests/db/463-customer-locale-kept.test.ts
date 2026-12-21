import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * HEB-07, owner's answer (675) ב (migration _customer_locale_kept.sql): a customer's page stays in the customer's language
 * after the customer is erased or purged. Each link keeps the language its customer had (app.*_links.customer_locale, server
 * only, set from the live person on every insert and update of the link); the page answers the live person's language while
 * one is found, else the kept one, else Hebrew.
 */
describe("the customer's language kept on the link (HEB-07, (675) ב)", () => {
  let owner: { id: string };
  let org: string;
  let pipe: Awaited<ReturnType<typeof defaultPipeline>>;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

  beforeAll(async () => {
    owner = await createUser("kept-owner");
    org = await createOrg(owner.id, "עסק השפה השמורה");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = '{\"quotes\": true, \"orders\": true}' where organization_id = $1", [org]),
    );
    await asUser(owner.id, (q) =>
      q(
        `insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')
         on conflict (organization_id) do update set vat_status = 'licensed'`,
        [org],
      ),
    );
    pipe = await defaultPipeline(org);
  });

  /** A sent quote with a link, on a deal whose contact has the given language. */
  const quoteFor = (pref: string | null) =>
    asUser(owner.id, async (q) => {
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, preferred_locale) values ($1, 'Dana', $2) returning id", [org, pref])).id;
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עבודה', $2, $3, $4) returning id", [
          org,
          pipe.pipelineId,
          pipe.stages.find((s) => s.kind === "open")!.id,
          contact,
        ])
      ).id;
      const quote = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [org, quote]);
      await q("select public.quote_send($1, $2)", [org, quote]);
      const token = (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [org, quote])).t;
      return { contact, deal, quote, token };
    });
  const page = (token: string) =>
    asService(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select public.quote_public($1) as p", [token])).p);
  const kept = (quote: string) =>
    asAdmin(async (q) => (await one<{ l: string | null }>(q, "select customer_locale as l from app.quote_links where quote_id = $1", [quote])).l);
  const purge = (contact: string) => asAdmin((q) => q("delete from public.contacts where id = $1", [contact]));

  it("an English customer's quote page stays in English after the customer is purged; a Hebrew one stays Hebrew", async () => {
    const en = await quoteFor("en");
    expect(await kept(en.quote)).toBe("en");
    expect((await page(en.token)).locale).toBe("en");
    await purge(en.contact);
    const after = await page(en.token);
    // the page still opens (the deal stays) and keeps the customer's language
    expect(after.quote).toBeDefined();
    expect(after.locale).toBe("en");
    // a view with nobody live keeps what the link held
    expect(await kept(en.quote)).toBe("en");

    const he = await quoteFor(null);
    expect(await kept(he.quote)).toBe("he");
    await purge(he.contact);
    expect((await page(he.token)).locale).toBe("he");
  });

  it("the live person's language wins while one is found, and the link follows it", async () => {
    const c = await quoteFor("en");
    await asUser(owner.id, (q) => q("update public.contacts set preferred_locale = 'he' where id = $1", [c.contact]));
    // review 3: the change of language refreshes the person's links at once (before any view)
    expect(await kept(c.quote)).toBe("he");
    expect((await page(c.token)).locale).toBe("he");
    await purge(c.contact);
    expect((await page(c.token)).locale).toBe("he");
  });

  it("a change of language reaches the person's links, and only theirs (review 3)", async () => {
    const mine = await quoteFor(null);
    const other = await quoteFor(null);
    expect(await kept(mine.quote)).toBe("he");
    await asUser(owner.id, (q) => q("update public.contacts set preferred_locale = 'en' where id = $1", [mine.contact]));
    expect(await kept(mine.quote)).toBe("en");
    expect(await kept(other.quote)).toBe("he");
    // the English customer purged right after: the page stays English
    await purge(mine.contact);
    expect((await page(mine.token)).locale).toBe("en");
    // a write that does not change the language leaves the links alone
    const before = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.quote_links where quote_id = $1", [other.quote])).x);
    await asUser(owner.id, (q) => q("update public.contacts set first_name = 'Dina' where id = $1", [other.contact]));
    const after = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.quote_links where quote_id = $1", [other.quote])).x);
    expect(after).toBe(before);
  });

  it("the link triggers fire only when the language can matter (review 4)", async () => {
    const defs = await asAdmin(async (q) =>
      (
        await q<{ def: string }>(
          `select pg_get_triggerdef(g.oid) as def from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'app' and g.tgname = c.relname || '_keep_locale'`,
        )
      ).rows,
    );
    // HEB-07's follow-up (_prefs_pages_locale.sql) adds the preference links (the unsubscribe and preferences pages) by the same rule
    expect(defs).toHaveLength(6);
    for (const d of defs) expect(d.def).toContain("customer_locale IS NULL");
  });

  it("a link with no language kept (made before this file) falls back to Hebrew once the customer is gone", async () => {
    const c = await quoteFor("en");
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update app.quote_links set customer_locale = null where quote_id = $1", [c.quote]);
    });
    await purge(c.contact);
    expect((await page(c.token)).locale).toBe("he");
  });

  it("the rule: live first, then the kept language, then Hebrew", async () => {
    const rows = await asAdmin(async (q) => {
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, preferred_locale) values ($1, 'X', 'ru') returning id", [org])).id;
      return (
        await q<{ k: string | null; live: string | null; r: string }>(
          `select k, app.customer_locale_live($1, c, null, null) as live, app.customer_locale_kept($1, c, null, null, k) as r
             from (values (null::uuid, null::text), (null, 'en'), (null, 'he'), (null, 'xx'), ($2::uuid, 'en')) v(c, k)`,
          [org, contact],
        )
      ).rows;
    });
    expect(rows.map((r) => [r.live, r.r])).toEqual([
      [null, "he"],
      [null, "en"],
      [null, "he"],
      [null, "he"],
      // a live Russian-speaking customer is Hebrew whatever the link kept
      ["he", "he"],
    ]);
  });

  it("every link table keeps the language from its live customer, and only a known value", async () => {
    const triggers = await asAdmin(async (q) =>
      (
        await q<{ t: string }>(
          `select c.relname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'app' and g.tgname = c.relname || '_keep_locale' order by 1`,
        )
      ).rows.map((r) => r.t),
    );
    expect(triggers).toEqual(["booking_manage_links", "consent_preference_links", "document_links", "order_links", "quote_links", "signature_links"]);
    const c = await quoteFor("en");
    // a write of another value is refused (past the trigger, which would put the live language back)
    expect(
      (
        await pgError(
          asAdmin(async (q) => {
            await q("set local session_replication_role = replica");
            await q("update app.quote_links set customer_locale = 'fr' where quote_id = $1", [c.quote]);
          }),
        )
      ).code,
    ).toBe("23514");
    // a link with no language yet takes the live customer's on its next write
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update app.quote_links set customer_locale = null where quote_id = $1", [c.quote]);
    });
    await asAdmin((q) => q("update app.quote_links set customer_locale = null where quote_id = $1", [c.quote]));
    expect(await kept(c.quote)).toBe("en");
  });


  it("the one-time fill keeps the live customer's language on old links and leaves filled rows alone (owner (686) א)", async () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021468_customer_locale_backfill.sql"), "utf8");
    const old = await quoteFor("en");
    const filled = await quoteFor(null);
    const orphan = await quoteFor("en");
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      // links made before 021466 hold no language; one row already filled by hand with another value
      await q("update app.quote_links set customer_locale = null where quote_id = any ($1)", [[old.quote, orphan.quote]]);
      await q("update app.quote_links set customer_locale = 'en' where quote_id = $1", [filled.quote]);
    });
    await purge(orphan.contact);
    await asAdmin(async (q) => {
      // nobody live on the orphan's deal any more: its deal keeps no contact
      await q(sql);
    });
    expect(await kept(old.quote)).toBe("en");
    expect(await kept(filled.quote)).toBe("en");
    expect(await kept(orphan.quote)).toBeNull();
    // running it again changes nothing
    const before = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.quote_links where quote_id = $1", [old.quote])).x);
    await asAdmin((q) => q(sql));
    const after = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.quote_links where quote_id = $1", [old.quote])).x);
    expect(after).toBe(before);
    expect(sql).not.toMatch(/delete from/i);
    expect(sql).not.toMatch(/^\s*drop/im);
  });
  it("the five page functions answer the kept language; statement_public is unchanged", async () => {
    const rows = await asAdmin((q) =>
      q<{ name: string; src: string }>(
        `select p.proname as name, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('quote_public','order_public','signature_public','document_public','booking_manage_public','statement_public')`,
      ),
    );
    for (const r of rows.rows) {
      if (r.name === "statement_public") expect(r.src, r.name).not.toContain("customer_locale_kept");
      else {
        expect(r.src, r.name).toContain("app.customer_locale_kept(");
        expect(r.src, r.name).not.toMatch(/app\.customer_locale\(/);
      }
    }
  });

  it("no API role may call the helpers or read the kept language", async () => {
    for (const run of [asService, (fn: (q: Query) => Promise<unknown>) => asUser(owner.id, fn)]) {
      expect((await pgError(run((q) => q("select app.customer_locale_live($1, null, null, null)", [org])))).code).toBe("42501");
      expect((await pgError(run((q) => q("select app.customer_locale_kept($1, null, null, null, 'en')", [org])))).code).toBe("42501");
      expect((await pgError(run((q) => q("select customer_locale from app.quote_links limit 1")))).code).toBe("42501");
    }
  });
});
