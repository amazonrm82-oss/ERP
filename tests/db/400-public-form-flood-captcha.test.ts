import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Kind = "form" | "widget" | "card" | "page";

/**
 * CAP-12 (owner (509) א, 25 November 2026): public.public_form_captcha_needed decides whether a public form shows Cloudflare
 * Turnstile: service_role only, read only, a boolean only. True when, in the last 10 minutes, the sender (scoped exactly as
 * intake_submit sees it) has 5 submissions on that form, or the form has 50 from anyone. Spam rows count. Nothing of another
 * form or business counts.
 */
describe("public form flood (CAP-12)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  const tokens: Record<Kind, string> = { form: "", widget: "", card: "", page: "" };
  const formIds: Record<Kind, string> = { form: "", widget: "", card: "", page: "" };
  let otherForm: { id: string; token: string };
  let seq = 0;
  const hash = () => `fl-${process.pid}-${++seq}`.padStart(64, "0");

  const needed = (kind: string, token: string | null, ipHash: string | null) =>
    asService(async (q) => (await q<{ r: boolean }>("select public.public_form_captcha_needed($1, $2, $3) as r", [kind, token, ipHash])).rows[0].r);

  // a spam send through the form's own public function (the path a refused or honeypot send takes)
  const spam = (kind: Kind, ipHash: string) =>
    asService((q) => {
      const token = tokens[kind];
      if (kind === "form") return q("select public.intake_submit($1, 'form', '{}'::jsonb, $2, null, true)", [token, ipHash]);
      const fn = { widget: "site_widget_submit", card: "business_card_submit", page: "business_page_submit" }[kind];
      return q(`select public.${fn}($1, '{}'::jsonb, $2, null, true)`, [token, ipHash]);
    });

  const clear = () => asAdmin((q) => q("delete from public.form_submissions where form_id = any($1::uuid[])", [[...Object.values(formIds), otherForm.id]]));

  beforeAll(async () => {
    owner = await createUser("fl-owner");
    org = await createOrg(owner.id, "עסק מוצף");
    outsider = await createUser("fl-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"max_site_widgets": 20}' where organization_id = $1`, [org]));
    await asUser(owner.id, async (q) => {
      tokens.form = (await q<{ token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס') returning token", [org])).rows[0].token;
      tokens.widget = (await q<{ token: string }>("insert into public.site_widgets (organization_id, name) values ($1, 'האתר') returning token", [org])).rows[0].token;
      tokens.card = (await q<{ token: string }>("insert into public.business_cards (organization_id, user_id) values ($1, $2) returning token", [org, owner.id])).rows[0].token;
      tokens.page = (await q<{ token: string }>("insert into public.business_pages (organization_id, is_active) values ($1, true) returning token", [org])).rows[0].token;
    });
    await asAdmin(async (q) => {
      formIds.form = (await q<{ id: string }>("select id from public.forms where token = $1", [tokens.form])).rows[0].id;
      formIds.widget = (await q<{ id: string }>("select f.id from public.forms f join public.site_widgets w on w.id = f.site_widget_id where w.token = $1", [tokens.widget])).rows[0].id;
      formIds.card = (await q<{ id: string }>("select f.id from public.forms f join public.business_cards c on c.id = f.business_card_id where c.token = $1", [tokens.card])).rows[0].id;
      formIds.page = (await q<{ id: string }>("select f.id from public.forms f join public.business_pages b on b.id = f.business_page_id where b.token = $1", [tokens.page])).rows[0].id;
    });
    otherForm = await asUser(outsider.id, async (q) =>
      (await q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס אחר') returning id, token", [otherOrg])).rows[0],
    );
  });

  it("is for the service role only, and its two thresholds for no role", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ role: string; main: boolean; sender_at: boolean; form_at: boolean }>(
          `select r as role,
                  has_function_privilege(r, 'public.public_form_captcha_needed(text, text, text)', 'execute') as main,
                  has_function_privilege(r, 'app.public_form_captcha_sender_at()', 'execute') as sender_at,
                  has_function_privilege(r, 'app.public_form_captcha_form_at()', 'execute') as form_at
             from unnest(array['anon', 'authenticated', 'service_role']) r`,
        )
      ).rows,
    );
    expect(rows).toEqual([
      { role: "anon", main: false, sender_at: false, form_at: false },
      { role: "authenticated", main: false, sender_at: false, form_at: false },
      { role: "service_role", main: true, sender_at: false, form_at: false },
    ]);
    expect((await pgError(asAnon((q) => q("select public.public_form_captcha_needed('form', $1, null)", [tokens.form])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.public_form_captcha_needed('form', $1, null)", [tokens.form])))).code).toBe("42501");
    const def = await asAdmin(async (q) =>
      (await q<{ secdef: boolean; volatile: string; config: string[] | null }>(
        "select prosecdef as secdef, provolatile as volatile, proconfig as config from pg_proc where oid = 'public.public_form_captcha_needed(text, text, text)'::regprocedure",
      )).rows[0],
    );
    expect(def).toEqual({ secdef: true, volatile: "s", config: ['search_path=""'] });
  });

  it("a quiet form needs nothing; unknown tokens, kinds and shapes answer false", async () => {
    await clear();
    for (const kind of ["form", "widget", "card", "page"] as const) expect(await needed(kind, tokens[kind], hash()), kind).toBe(false);
    expect(await needed("form", "0".repeat(32), hash())).toBe(false);
    expect(await needed("form", null, hash())).toBe(false);
    expect(await needed("form", "not-a-token", hash())).toBe(false);
    expect(await needed("booking", tokens.form, hash())).toBe(false);
    // a token of another kind is not that kind's
    expect(await needed("widget", tokens.form, hash())).toBe(false);
  });

  it("a sender past half its window (5 in 10 minutes, spam counted) gets the CAPTCHA on that form only, scoped as intake_submit", async () => {
    for (const kind of ["form", "widget", "card", "page"] as const) {
      await clear();
      const sender = hash();
      for (let i = 0; i < 4; i += 1) await spam(kind, sender);
      expect(await needed(kind, tokens[kind], sender), `${kind} at 4`).toBe(false);
      await spam(kind, sender);
      expect(await needed(kind, tokens[kind], sender), `${kind} at 5`).toBe(true);
      // another sender on the same form, the same sender on another form, no sender: nothing
      expect(await needed(kind, tokens[kind], hash()), kind).toBe(false);
      expect(await needed(kind, tokens[kind], null), kind).toBe(false);
      for (const other of ["form", "widget", "card", "page"] as const) {
        if (other !== kind) expect(await needed(other, tokens[other], sender), `${kind} -> ${other}`).toBe(false);
      }
    }
  });

  it("older than 10 minutes does not count", async () => {
    await clear();
    const sender = hash();
    for (let i = 0; i < 6; i += 1) await spam("form", sender);
    expect(await needed("form", tokens.form, sender)).toBe(true);
    await asAdmin((q) => q("update public.form_submissions set created_at = now() - interval '11 minutes' where form_id = $1", [formIds.form]));
    expect(await needed("form", tokens.form, sender)).toBe(false);
  });

  it("a form with 50 submissions from anyone in 10 minutes asks every sender; another business's form is untouched", async () => {
    await clear();
    const insert = (formId: string, orgId: string, n: number) =>
      asAdmin((q) =>
        q(
          `insert into public.form_submissions (organization_id, form_id, status, payload, ip_hash)
           select $1, $2, 'spam', '{}'::jsonb, lpad('many-' || g::text, 64, '0') from generate_series(1, $3) g`,
          [orgId, formId, n],
        ),
      );
    await insert(formIds.widget, org, 49);
    await insert(otherForm.id, otherOrg, 60);
    expect(await needed("widget", tokens.widget, hash())).toBe(false);
    expect(await needed("widget", tokens.widget, null)).toBe(false);
    await insert(formIds.widget, org, 1);
    expect(await needed("widget", tokens.widget, hash())).toBe(true);
    expect(await needed("widget", tokens.widget, null)).toBe(true);
    // the other business's busy form says nothing about ours, and ours nothing about the others
    expect(await needed("form", tokens.form, hash())).toBe(false);
    expect(await needed("form", otherForm.token, hash())).toBe(true);
    await clear();
  });

  it("writes nothing", async () => {
    await clear();
    const before = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.form_submissions")).rows[0].n);
    for (const kind of ["form", "widget", "card", "page"] as const) await needed(kind, tokens[kind], hash());
    const after = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.form_submissions")).rows[0].n);
    expect(after).toBe(before);
  });
});
