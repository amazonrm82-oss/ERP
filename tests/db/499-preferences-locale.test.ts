import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own (as test 326)
const KEY = "test-consent-key";

/**
 * HEB-07 follow-up (migration _prefs_pages_locale.sql): the unsubscribe and preferences pages (CNS-09 / CNS-10) answer the
 * customer's language like the other customer pages: public.consent_preferences_public answers `locale` from
 * app.customer_locale_kept (the live person's language, else the one the link kept, else Hebrew). Nothing else in the answer
 * changes, and a link of one business never answers another business's person.
 */
describe("the preferences and unsubscribe pages in the customer's language (HEB-07)", () => {
  let owner: { id: string }, ownerB: { id: string };
  let org: string, orgB: string;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("prefs-locale-owner");
    org = await createOrg(owner.id, "עסק שפת ההעדפות");
    ownerB = await createUser("prefs-locale-owner-b");
    orgB = await createOrg(ownerB.id, "עסק אחר לשפה");
  });

  const contactWith = (user: string, orgId: string, pref: string | null, email: string) =>
    asUser(user, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, email, preferred_locale) values ($1, 'Dana', $2, $3) returning id", [
          orgId,
          email,
          pref,
        ])
      ).id,
    );
  const mint = (user: string, orgId: string, kind: "lead" | "contact", id: string, channel = "email") =>
    asUser(user, async (q) => (await one<{ t: string }>(q, "select public.consent_preference_link_create($1, $2, $3, $4) as t", [orgId, kind, id, channel])).t);
  const read = (token: string) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.consent_preferences_public($1, null) as r", [token])).r);
  const kept = (kind: "lead" | "contact", id: string) =>
    asAdmin(
      async (q) =>
        (await one<{ l: string | null }>(q, `select customer_locale as l from app.consent_preference_links where ${kind}_id = $1 and channel = 'email'`, [id])).l,
    );

  it("an English customer's link answers 'en'; a Hebrew, other-language or unknown one answers 'he'", async () => {
    const cases: [string | null, string][] = [
      ["en", "en"],
      ["he", "he"],
      ["ru", "he"],
      [null, "he"],
    ];
    for (const [pref, want] of cases) {
      const contact = await contactWith(owner.id, org, pref, `c-${pref ?? "none"}@example.test`);
      const token = await mint(owner.id, org, "contact", contact);
      expect((await read(token)).locale, String(pref)).toBe(want);
      expect(await kept("contact", contact), String(pref)).toBe(want);
    }
    // a lead's link reads the lead's own language
    const lead = await insertLead(owner.id, org, { email: "lead-en@example.test", preferred_locale: "en" });
    expect((await read(await mint(owner.id, org, "lead", lead))).locale).toBe("en");
  });

  it("only `locale` is added: the rest of the answer is unchanged and holds nothing about the person", async () => {
    const contact = await contactWith(owner.id, org, "en", "shape@example.test");
    const page = await read(await mint(owner.id, org, "contact", contact));
    // CAP-07 double opt-in (_double_opt_in.sql) adds `confirm` (a boolean about the link, nothing about the person)
    expect(Object.keys(page).sort()).toEqual(["brand", "built_with", "business", "channel", "channels", "confirm", "full", "locale", "unsubscribe_only"]);
    expect(page.business).toBe("עסק שפת ההעדפות");
    const text = JSON.stringify(page);
    for (const secret of ["Dana", "shape@", contact, org]) expect(text).not.toContain(secret);
  });

  it("a change of the person's language moves the page and the kept language; a purge keeps the page in it", async () => {
    const contact = await contactWith(owner.id, org, null, "moves@example.test");
    const token = await mint(owner.id, org, "contact", contact);
    expect((await read(token)).locale).toBe("he");
    await asUser(owner.id, (q) => q("update public.contacts set preferred_locale = 'en' where id = $1", [contact]));
    expect(await kept("contact", contact)).toBe("en");
    expect((await read(token)).locale).toBe("en");
    // the record is purged: the link stays (its tokens still unsubscribe) and answers the language it kept
    const link = await asAdmin(
      async (q) => (await one<{ id: string }>(q, "select id from app.consent_preference_links where contact_id = $1 and channel = 'email'", [contact])).id,
    );
    await asAdmin((q) => q("delete from public.contacts where id = $1", [contact]));
    const after = await asAdmin(
      async (q) => await one<{ contact_id: string | null; customer_locale: string | null }>(q, "select contact_id, customer_locale from app.consent_preference_links where id = $1", [link]),
    );
    expect(after).toEqual({ contact_id: null, customer_locale: "en" });
    expect((await read(token)).locale).toBe("en");
  });

  it("a link with no language kept (made before the migration) falls back to Hebrew once the person is gone", async () => {
    const contact = await contactWith(owner.id, org, "en", "old@example.test");
    const token = await mint(owner.id, org, "contact", contact);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update app.consent_preference_links set customer_locale = null where contact_id = $1", [contact]);
    });
    // while the person lives, the live language decides
    expect((await read(token)).locale).toBe("en");
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update app.consent_preference_links set customer_locale = null, contact_id = null where contact_id = $1", [contact]);
    });
    expect((await read(token)).locale).toBe("he");
  });

  it("never reads another business's person: the link is judged by its own business", async () => {
    const theirs = await contactWith(ownerB.id, orgB, "en", "theirs@example.test");
    const mine = await contactWith(owner.id, org, "he", "mine@example.test");
    const token = await mint(owner.id, org, "contact", mine);
    // a forged link row naming another business's contact id (impossible through the FKs) is never followed
    const rule = await asAdmin(
      async (q) => (await one<{ r: string }>(q, "select app.customer_locale_kept($1, $2, null, null, null) as r", [org, theirs])).r,
    );
    expect(rule).toBe("he");
    expect((await read(token)).locale).toBe("he");
    // a language change in the other business touches no link of this business
    const before = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.consent_preference_links where contact_id = $1", [mine])).x);
    await asUser(ownerB.id, (q) => q("update public.contacts set preferred_locale = 'he' where id = $1", [theirs]));
    const after = await asAdmin(async (q) => (await one<{ x: string }>(q, "select xmin::text as x from app.consent_preference_links where contact_id = $1", [mine])).x);
    expect(after).toBe(before);
  });

  it("the kept language takes only 'he' or 'en', no role reads it, and the new functions are server-only", async () => {
    const rights = await asAdmin(
      async (q) =>
        (
          await q<{ fn: string; a: boolean; u: boolean; s: boolean }>(
            `select p.proname as fn,
                    has_function_privilege('anon', p.oid, 'execute') as a,
                    has_function_privilege('authenticated', p.oid, 'execute') as u,
                    has_function_privilege('service_role', p.oid, 'execute') as s
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app' and p.proname in ('consent_preference_links_keep_locale', 'consent_preference_links_refresh_locale',
                                                        'contacts_preference_links_locale', 'leads_preference_links_locale')
              order by 1`,
          )
        ).rows,
    );
    expect(rights).toHaveLength(4);
    for (const r of rights) expect(r, r.fn).toMatchObject({ a: false, u: false, s: false });
    const check = await asAdmin(async (q) => {
      await q("savepoint s");
      try {
        await q("set local session_replication_role = replica");
        await q("update app.consent_preference_links set customer_locale = 'fr' where organization_id = $1", [org]);
        return "written";
      } catch (e) {
        await q("rollback to savepoint s");
        return (e as { code?: string }).code;
      }
    });
    expect(check).toBe("23514");
  });
});
