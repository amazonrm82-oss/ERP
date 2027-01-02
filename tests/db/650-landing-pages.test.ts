import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { randomUUID } from "node:crypto";

import { addMember, asAdmin, asAnon, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Page = Record<string, unknown>;

/**
 * CMP-06 (owner (1139) ב: under our own domain, no custom domain per business): landing pages from fixed templates, a public
 * secret-link page under BIZ-01's conditions (hard rule 5's approved pattern): one definer function per need, service_role
 * only; only public fields; "not found" for a page that is off, a business whose public pages are closed or a plan without
 * the key; a rate limit per sender after the lookup (no page-wide cap) with no hash kept; the form goes through
 * intake_submit; nothing of another business. Plan key `landing_pages` and quota `max_landing_pages`, off / 0 by default.
 */
describe("landing pages (CMP-06)", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let page: { id: string; token: string };
  let hashSeq = 0;
  const hash = () => `lp-${process.pid}-${++hashSeq}`.padStart(64, "0");
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const BLOCKS = [{ title: "למה אנחנו", body: "שירות אישי\nבלי התחייבות" }, { body: "מחכים לכם" }];

  const view = (token: string, ipHash: string | null = hash()) =>
    asService(async (q) => (await q<{ r: Page }>("select public.landing_page_public($1, $2) as r", [token, ipHash])).rows[0].r);
  const submit = (token: string, payload: Record<string, unknown>, ipHash: string | null = hash(), spam = false) =>
    asService(async (q) =>
      (await q<{ r: Page }>("select public.landing_page_submit($1, $2, $3, 'test', $4) as r", [token, JSON.stringify(payload), ipHash, spam])).rows[0].r,
    );
  const setPage = (sets: string, params: unknown[] = []) =>
    asUser(owner.id, (q) => q(`update public.landing_pages set ${sets} where id = $1`, [page.id, ...params]));
  const resetCounts = () => asAdmin((q) => q("delete from app.landing_page_view_counts where page_id = $1", [page.id]));
  const plan = (overrides: Record<string, unknown>, limits: Record<string, unknown> = { max_landing_pages: 3 }) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2, limit_overrides = $3 where organization_id = $1", [org, JSON.stringify(overrides), JSON.stringify(limits)]),
    );
  const freshSender = async (pageId: string): Promise<string> => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const candidate = hash();
      const used = await asAdmin(async (q) =>
        (
          await one<{ used: boolean }>(
            q,
            `select exists (select 1 from app.landing_page_view_counts c
                             where c.page_id = $1
                               and c.bucket = ((hashtextextended(app.landing_page_sender($1, $2), 0) % 1024) + 1024) % 1024) as used`,
            [pageId, candidate],
          )
        ).used,
      );
      if (!used) return candidate;
    }
    throw new Error("no free view bucket found");
  };

  beforeAll(async () => {
    owner = await createUser("lp-owner");
    org = await createOrg(owner.id, "סטודיו נחיתה");
    admin = await addMember(org, owner.id, "admin", "lp-admin");
    manager = await addMember(org, owner.id, "manager", "lp-manager");
    member = await addMember(org, owner.id, "member", "lp-member");
    viewer = await addMember(org, owner.id, "viewer", "lp-viewer");
    outsider = await createUser("lp-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.organizations set phone = '03-5551234' where id = $1", [org]);
      await q(`update public.subscriptions set feature_overrides = '{"landing_pages": true}', limit_overrides = '{"max_landing_pages": 3}' where organization_id = $1`, [org]);
      await q(`update public.subscriptions set feature_overrides = '{"landing_pages": true}', limit_overrides = '{"max_landing_pages": 3}' where organization_id = $1`, [otherOrg]);
    });
    page = await asUser(owner.id, (q) =>
      one<{ id: string; token: string }>(
        q,
        `insert into public.landing_pages (organization_id, name, template, is_active, headline, subheadline, blocks, button_label, thanks_text)
         values ($1, 'קמפיין קיץ', 'benefits', true, 'שיעור ניסיון חינם', 'לכל הגילאים', $2::jsonb, 'אני רוצה', 'תודה, נחזור אליכם') returning id, token`,
        [org, JSON.stringify(BLOCKS)],
      ),
    );
  });

  it("the plan key and quota are off by default (app.plan_key_defaults and every plan)", async () => {
    const defaults = await asAdmin((q) => one<{ d: { features: Record<string, unknown>; limits: Record<string, unknown> } }>(q, "select app.plan_key_defaults() as d"));
    expect(defaults.d.features.landing_pages).toBe(false);
    expect(defaults.d.limits.max_landing_pages).toBe(0);
    const held = await asAdmin(async (q) =>
      (await q<{ f: unknown; l: unknown }>("select features -> 'landing_pages' as f, limits -> 'max_landing_pages' as l from public.plans")).rows,
    );
    expect(held.length).toBeGreaterThan(0);
    for (const row of held) expect(row).toEqual({ f: false, l: 0 });
    const third = await createUser("lp-plain");
    const plainOrg = await createOrg(third.id, "עסק בלי דפים");
    expect(
      (await pgError(asUser(third.id, (q) => q("insert into public.landing_pages (organization_id, name, headline) values ($1, 'x', 'x')", [plainOrg])))).hint,
    ).toBe("feature:landing_pages");
    // with the key but no quota (the fallback 0)
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"landing_pages": true}' where organization_id = $1`, [plainOrg]));
    expect(
      (await pgError(asUser(third.id, (q) => q("insert into public.landing_pages (organization_id, name, headline) values ($1, 'x', 'x')", [plainOrg])))).hint,
    ).toBe("limit:max_landing_pages");
  });

  it("owners and admins of the business manage pages; nobody else sees or writes them", async () => {
    const seen = (who: U) => asUser(who.id, (q) => count(q, "select 1 from public.landing_pages where id = $1", [page.id]));
    expect(await seen(owner)).toBe(1);
    expect(await seen(admin)).toBe(1);
    for (const who of [manager, member, viewer, outsider]) expect(await seen(who)).toBe(0);
    for (const who of [manager, member, viewer, outsider]) {
      expect(await asUser(who.id, async (q) => (await q("update public.landing_pages set headline = 'נחטף'")).rowCount)).toBe(0);
      expect(await asUser(who.id, async (q) => (await q("delete from public.landing_pages")).rowCount)).toBe(0);
    }
    for (const who of [manager, member, viewer, outsider]) {
      expect((await pgError(asUser(who.id, (q) => q("insert into public.landing_pages (organization_id, name, headline) values ($1, 'x', 'x')", [org]))))).toMatchObject({
        code: "42501",
      });
    }
    // the token is made by the server and never written by a person; nor the business
    for (const set of ["token = 'x'", `organization_id = '${otherOrg}'`]) {
      expect((await pgError(setPage(set))).code, set).toBe("42501");
    }
    expect(page.token).toMatch(/^[0-9a-f]{32}$/);
    // a read-only business does not change it
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(owner.id, async (q) => (await q("update public.landing_pages set headline = 'x' where id = $1", [page.id])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("the key to add and switch on, the quota to add; off, edits and delete never need the key", async () => {
    const add = (who: U, name: string) =>
      asUser(who.id, (q) => one<{ id: string }>(q, "insert into public.landing_pages (organization_id, name, headline) values ($1, $2, 'כותרת') returning id", [org, name]));
    const second = await add(admin, "שני");
    const third = await add(owner, "שלישי");
    expect((await pgError(add(owner, "רביעי"))).hint).toBe("limit:max_landing_pages");
    await asUser(owner.id, (q) => q("delete from public.landing_pages where id = any($1)", [[second.id, third.id]]));
    await plan({ landing_pages: false });
    try {
      expect((await pgError(add(owner, "בלי מפתח"))).hint).toBe("feature:landing_pages");
      await setPage("is_active = false");
      expect((await pgError(setPage("is_active = true"))).hint).toBe("feature:landing_pages");
      // every writer, the server too
      expect((await pgError(asAdmin((q) => q("update public.landing_pages set is_active = true where id = $1", [page.id])))).hint).toBe("feature:landing_pages");
      // on past the triggers (a plan lost later): edits allowed, the page is not found
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.landing_pages set is_active = true where id = $1", [page.id]);
      });
      await setPage("headline = 'עדיין'");
      expect((await pgError(view(page.token))).code).toBe("P0002");
      expect((await pgError(submit(page.token, { full_name: "x", phone: "050-1111111" }))).code).toBe("P0002");
    } finally {
      await plan({ landing_pages: true });
      await setPage("headline = 'שיעור ניסיון חינם'");
    }
  });

  it("the texts are checked: template from the closed list, blocks of the closed shape", async () => {
    expect((await pgError(setPage("template = 'fancy'"))).code).toBe("23514");
    const bad = [
      [{ body: "" }],
      [{ body: "x", extra: 1 }],
      [{ title: "", body: "x" }],
      [{ title: 5, body: "x" }],
      [{ body: " רווח" }],
      [{ title: "a\tb", body: "x" }],
      Array.from({ length: 7 }, () => ({ body: "x" })),
      { body: "x" },
      ["x"],
      [{ body: "x".repeat(1001) }],
    ];
    for (const blocks of bad) {
      expect((await pgError(setPage("blocks = $2::jsonb", [JSON.stringify(blocks)]))).code, JSON.stringify(blocks).slice(0, 60)).toBe("23514");
    }
    for (const set of ["headline = ''", "headline = ' x'", "button_label = ''", `subheadline = '${"x".repeat(301)}'`, "thanks_text = ''", "name = ''"]) {
      expect((await pgError(setPage(set))).code, set).toBe("23514");
    }
    // the pure rule agrees
    const ok = await asAdmin((q) => one<{ a: boolean; b: boolean }>(q, "select app.landing_page_blocks_ok($1::jsonb) as a, app.landing_page_blocks_ok('[{\"body\": \"\"}]'::jsonb) as b", [JSON.stringify(BLOCKS)]));
    expect(ok).toEqual({ a: true, b: false });
  });

  it("no control, format, direction or zero-width character in any text (review L3)", async () => {
    const hidden = ["\u200f", "\u202e", "\ufeff", "\u2066", "\u200b", "\u061c", "\u00ad", "\u2060", "\u{e0001}"];
    for (const ch of hidden) {
      const label = ch.codePointAt(0)?.toString(16);
      for (const col of ["headline", "subheadline", "button_label", "thanks_text"]) {
        expect((await pgError(setPage(`${col} = $2`, [`א${ch}ב`]))).code, `${col} ${label}`).toBe("23514");
      }
      expect((await pgError(setPage("blocks = $2::jsonb", [JSON.stringify([{ title: `א${ch}ב`, body: "x" }])]))).code, `title ${label}`).toBe("23514");
      expect((await pgError(setPage("blocks = $2::jsonb", [JSON.stringify([{ body: `שורה${ch}\nשניה` }])]))).code, `body ${label}`).toBe("23514");
    }
    // a line break stays allowed in a block body only
    await setPage("blocks = $2::jsonb", [JSON.stringify(BLOCKS)]);
    expect((await pgError(setPage("headline = $2", ["א\nב"]))).code).toBe("23514");
    const rule = await asAdmin((q) =>
      one<{ a: boolean; b: boolean; c: boolean }>(q, "select app.landing_page_text_ok($1, true) as a, app.landing_page_text_ok($1, false) as b, app.landing_page_text_ok(null, false) as c", ["א\nב"]),
    );
    expect(rule).toEqual({ a: true, b: false, c: true });
  });

  it("the lead owner is an active member who is not a viewer", async () => {
    expect((await pgError(setPage("assign_mode = 'owner', owner_id = $2", [viewer.id]))).hint).toBe("landing_page:owner");
    expect((await pgError(setPage("assign_mode = 'owner', owner_id = $2", [outsider.id]))).hint).toBe("landing_page:owner");
    await setPage("assign_mode = 'owner', owner_id = $2", [member.id]);
    const form = await asAdmin((q) => one<{ owner_id: string; assign_mode: string; name: string }>(q, "select owner_id, assign_mode, name from public.forms where landing_page_id = $1", [page.id]));
    expect(form).toEqual({ owner_id: member.id, assign_mode: "owner", name: "דף נחיתה: קמפיין קיץ" });
    // a member who is suspended, or becomes a viewer, is cleared from the page and its form (review L2, as BIZ-01)
    for (const change of ["role = 'viewer', seat_type = 'view'", "status = 'suspended'"]) {
      await setPage("owner_id = $2", [member.id]);
      await asAdmin((q) => q(`update public.memberships set ${change} where organization_id = $1 and user_id = $2`, [org, member.id]));
      const after = await asAdmin((q) =>
        one<{ p: string | null; f: string | null }>(
          q,
          "select l.owner_id as p, f.owner_id as f from public.landing_pages l join public.forms f on f.landing_page_id = l.id where l.id = $1",
          [page.id],
        ),
      );
      expect(after, change).toEqual({ p: null, f: null });
      await asAdmin((q) => q("update public.memberships set role = 'member', seat_type = 'full', status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    }
    // another member's change leaves the page alone
    await setPage("owner_id = $2", [member.id]);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, manager.id]));
    expect(await asAdmin((q) => one<{ o: string }>(q, "select owner_id as o from public.landing_pages where id = $1", [page.id]))).toEqual({ o: member.id });
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, manager.id]));
    await setPage("assign_mode = 'round_robin', owner_id = null, name = 'קמפיין חורף'");
    expect(await asAdmin((q) => one<{ n: string; o: string | null }>(q, "select name as n, owner_id as o from public.forms where landing_page_id = $1", [page.id]))).toEqual({
      n: "דף נחיתה: קמפיין חורף",
      o: null,
    });
    await setPage("name = 'קמפיין קיץ'");
  });

  it("the page has its own form, made and changed only with the page, outside the web forms", async () => {
    const form = await asAdmin((q) =>
      one<{ id: string; token: string; kind: string; source: string; source_kind: string }>(
        q,
        `select f.id, f.token, f.kind, s.name as source, s.kind as source_kind
           from public.forms f join public.lead_sources s on s.organization_id = f.organization_id and s.id = f.source_id
          where f.landing_page_id = $1`,
        [page.id],
      ),
    );
    expect(form).toMatchObject({ kind: "landing", source: "דף נחיתה", source_kind: "landing_page" });
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.forms (organization_id, kind, name) values ($1, 'landing', 'x')", [org])))).hint).toBe("form:landing");
    expect((await pgError(asUser(owner.id, (q) => q("update public.forms set owner_id = $2 where id = $1", [form.id, owner.id])))).hint).toBe("form:landing");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.forms where id = $1", [form.id])))).hint).toBe("form:landing");
    // not a web form: no hosted page, no web-form intake
    expect(await asService(async (q) => (await q<{ r: unknown }>("select public.intake_form($1) as r", [form.token])).rows[0].r)).toBeNull();
    expect((await pgError(asService((q) => q("select public.intake_submit($1, 'form', '{\"full_name\": \"x\"}'::jsonb)", [form.token])))).code).toBe("P0002");
    // a second page gets its own form; the source is made once
    const extra = await asUser(owner.id, (q) => one<{ id: string }>(q, "insert into public.landing_pages (organization_id, name, headline) values ($1, 'נוסף', 'x') returning id", [org]));
    expect(await asAdmin((q) => count(q, "select 1 from public.lead_sources where organization_id = $1 and kind = 'landing_page'", [org]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.forms where landing_page_id = $1 and kind = 'landing'", [extra.id]))).toBe(1);
    // deleting the page removes its form (the cascade passes the lock)
    await asUser(admin.id, (q) => q("delete from public.landing_pages where id = $1", [extra.id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.forms where organization_id = $1 and kind = 'landing' and landing_page_id is null", [org]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.forms where organization_id = $1 and kind = 'landing'", [org]))).toBe(1);
  });

  it("the page answers only public fields, by token, to the server only", async () => {
    await resetCounts();
    const answer = await view(page.token);
    expect(answer).toEqual({
      business: "סטודיו נחיתה",
      brand: {},
      built_with: true,
      template: "benefits",
      headline: "שיעור ניסיון חינם",
      subheadline: "לכל הגילאים",
      blocks: BLOCKS,
      button_label: "אני רוצה",
      thanks: "תודה, נחזור אליכם",
      phone: "03-5551234",
      whatsapp: "97235551234",
      form: true,
    });
    const text = JSON.stringify(answer);
    for (const secret of [page.id, page.token, org, owner.id, "קמפיין קיץ"]) expect(text, secret).not.toContain(secret);
    await setPage("show_phone = false, show_whatsapp = false, show_form = false, subheadline = null, thanks_text = null, blocks = '[]'");
    expect(await view(page.token)).toEqual({
      business: "סטודיו נחיתה",
      brand: {},
      built_with: true,
      template: "benefits",
      headline: "שיעור ניסיון חינם",
      blocks: [],
      button_label: "אני רוצה",
      form: false,
    });
    // with the form off, the submit is not found
    expect((await pgError(submit(page.token, { full_name: "x", phone: "050-1111111" }))).code).toBe("P0002");
    await setPage("show_phone = true, show_whatsapp = true, show_form = true, subheadline = 'לכל הגילאים', thanks_text = 'תודה, נחזור אליכם', blocks = $2::jsonb", [
      JSON.stringify(BLOCKS),
    ]);
    // the browser roles: nothing
    expect((await pgError(view("0".repeat(32)))).code).toBe("P0002");
    for (const call of ["select public.landing_page_public($1)", "select public.landing_page_submit($1, '{}'::jsonb)"]) {
      expect((await pgError(asAnon((q) => q(call, [page.token]))))).toMatchObject({ code: "42501" });
      expect((await pgError(asUser(owner.id, (q) => q(call, [page.token]))))).toMatchObject({ code: "42501" });
    }
    // the helpers are the server's only
    const grants = await asAdmin(async (q) =>
      (
        await q<{ f: string; r: string }>(
          `select f, r from unnest(array['app.landing_page_open(public.landing_pages)', 'app.landing_page_sender(uuid,text)', 'app.landing_pages_check()', 'app.landing_pages_sync_form()', 'app.memberships_landing_page_owner_off()']) f
            cross join unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, f::regprocedure, 'execute')`,
        )
      ).rows,
    );
    expect(grants).toEqual([]);
  });

  it("a page that is off and a business whose public pages are closed are not found; read-only still shows", async () => {
    const notFound = async (label: string) => {
      expect((await pgError(view(page.token))).code, label).toBe("P0002");
      expect((await pgError(submit(page.token, { full_name: "x", phone: "050-1111111" }))).code, label).toBe("P0002");
    };
    await setPage("is_active = false");
    await notFound("page off");
    await setPage("is_active = true");
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    await notFound("cancelled");
    await asAdmin((q) => q("update public.organizations set status = 'active', deleted_at = now() where id = $1", [org]));
    await notFound("deleted");
    await asAdmin((q) => q("update public.organizations set status = 'read_only', deleted_at = null where id = $1", [org]));
    try {
      expect(await view(page.token)).toMatchObject({ form: true });
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    expect(await view(page.token)).toMatchObject({ business: "סטודיו נחיתה" });
  });

  it("the form makes a lead through intake_submit, and answers its status only", async () => {
    const reply = await submit(page.token, {
      full_name: "לקוחה מדף נחיתה",
      phone: "050-2224888",
      email: "client@example.test",
      message: "אשמח לשיעור",
      attribution: { utm_source: "facebook", utm_campaign: "summer" },
      custom: { anything: "x" },
      company_name: "לא נשאל",
    });
    expect(reply).toEqual({ status: "accepted" });
    const lead = await asAdmin((q) =>
      one<{ source: string; company_name: string | null; message: string; utm: Record<string, unknown>; custom_fields: Record<string, unknown> }>(
        q,
        `select s.name as source, l.company_name, l.message, l.utm, l.custom_fields
           from public.leads l join public.lead_sources s on s.organization_id = l.organization_id and s.id = l.source_id
          where l.organization_id = $1 and l.phone = '050-2224888'`,
        [org],
      ),
    );
    expect(lead).toMatchObject({ source: "דף נחיתה", company_name: null, message: "אשמח לשיעור" });
    expect(lead.utm).toMatchObject({ utm_source: "facebook", utm_campaign: "summer" });
    expect(lead.custom_fields).toEqual({});
    expect(await submit(page.token, { full_name: "בוט", phone: "050-0000003" }, hash(), true)).toEqual({ status: "spam" });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and phone = '050-0000003'", [org]))).toBe(0);
    expect((await pgError(submit(page.token, { message: "בלי פרטים" }))).code).toBe("22023");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1", [otherOrg]))).toBe(0);
  });

  it("rate limit after the lookup: 60 per sender in 10 minutes, no page-wide cap; no hash kept", async () => {
    await resetCounts();
    const sender = await freshSender(page.id);
    for (let i = 0; i < 60; i += 1) expect((await view(page.token, sender)).rate_limited).toBeUndefined();
    expect(await view(page.token, sender)).toEqual({ rate_limited: true });
    expect((await view(page.token, await freshSender(page.id))).business).toBe("סטודיו נחיתה");
    // an unknown token counts nothing
    const counted = () => asAdmin((q) => count(q, "select 1 from app.landing_page_view_counts"));
    const before = await counted();
    await pgError(view("f".repeat(32), hash()));
    expect(await counted()).toBe(before);
    // intake_submit's own per-sender limit holds for the form
    const poster = hash();
    for (let i = 0; i < 10; i += 1) await submit(page.token, { full_name: `שולח ${i}`, phone: `050-92000${10 + i}` }, poster);
    expect((await pgError(submit(page.token, { full_name: "האחד עשר", phone: "050-9200099" }, poster))).hint).toBe("rate_limited");
    const columns = await asAdmin(async (q) =>
      (await q<{ column_name: string }>("select column_name from information_schema.columns where table_schema = 'app' and table_name = 'landing_page_view_counts'")).rows
        .map((r) => r.column_name)
        .sort(),
    );
    expect(columns).toEqual(["bucket", "page_id", "views", "window_start"]);
    await resetCounts();
  });

  it("the sender is scoped to the page; the form's hash is never the server's own", async () => {
    const sender = hash();
    await submit(page.token, { full_name: "שולח משותף", phone: "050-3334002" }, sender);
    const stored = await asAdmin((q) =>
      one<{ ip_hash: string }>(q, "select s.ip_hash from public.form_submissions s where s.organization_id = $1 and s.payload ->> 'phone' = '050-3334002'", [org]),
    );
    const expected = await asAdmin((q) => one<{ h: string }>(q, "select app.landing_page_sender($1, $2) as h", [page.id, sender]));
    expect(stored.ip_hash).toBe(expected.h);
    expect(stored.ip_hash).not.toBe(sender);
  });

  it("another business's page never reaches this one", async () => {
    const other = await asUser(outsider.id, (q) =>
      one<{ token: string }>(q, "insert into public.landing_pages (organization_id, name, headline, is_active) values ($1, 'אחר', 'של אחר', true) returning token", [otherOrg]),
    );
    expect(await view(other.token)).toMatchObject({ business: "עסק אחר", headline: "של אחר" });
    expect(await submit(other.token, { full_name: "לקוח של אחר", phone: "053-1000003" })).toEqual({ status: "accepted" });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and phone = '053-1000003'", [org]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and phone = '053-1000003'", [otherOrg]))).toBe(1);
    // the outsider cannot route this business's page to themself, nor point their page's lead owner here
    expect(await asUser(outsider.id, async (q) => (await q("update public.landing_pages set owner_id = $2 where id = $1", [page.id, outsider.id])).rowCount)).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("update public.landing_pages set assign_mode = 'owner', owner_id = $2 where token = $1", [other.token, member.id]))))).toMatchObject({
      hint: "landing_page:owner",
    });
  });

  it("a preview bot gets the display name and logo only, by the same rule", async () => {
    const preview = (token: string) =>
      asService(async (q) => (await q<{ p: Page }>("select public.link_preview_public('landing', $1, $2) as p", [token, hash()])).rows[0].p);
    await asAdmin((q) => q("update app.link_preview_reads set minute = now() - interval '1 hour', reads = 0 where id = 1"));
    expect(await preview(page.token)).toEqual({ kind: "landing", business: "סטודיו נחיתה", logo: null });
    await setPage("is_active = false");
    expect(await preview(page.token)).toEqual({ not_found: true });
    await setPage("is_active = true");
    await plan({ landing_pages: false });
    expect(await preview(page.token)).toEqual({ not_found: true });
    await plan({ landing_pages: true });
    expect(await preview("0".repeat(32))).toEqual({ not_found: true });
  });

  describe("owner answers 1155-1159", () => {
    let support: U, finance: U, plain: U;
    const staff: string[] = [];
    const setBlock = (who: U, blocked: boolean, reason = "דף מתחזה", o: string = org, aal2 = true) =>
      (aal2 ? asMfaUser : asUser)(who.id, async (q) =>
        (await q<{ r: { blocked: boolean; changed: boolean } }>("select public.platform_set_landing_page_block($1, $2, $3) as r", [o, blocked, reason])).rows[0].r,
      );
    const logs = (action: string, o: string = org) =>
      asAdmin((q) => count(q, "select 1 from app.platform_log where action = $1 and organization_id = $2", [action, o]));

    beforeAll(async () => {
      support = await createUser("lp-support");
      finance = await createUser("lp-finance");
      plain = await createUser("lp-plain");
      for (const [who, role] of [[support, "support"], [finance, "finance"]] as const) {
        staff.push(who.id);
        await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [who.id, role]));
      }
    });

    afterAll(async () => {
      await asAdmin(async (q) => {
        await q("delete from app.platform_staff where user_id = any($1)", [staff]);
        await q("delete from app.landing_page_blocks where organization_id = any($1)", [[org, otherOrg]]);
      });
    });

    it("(1155) the flood CAPTCHA knows the landing form, scoped to the page's sender, and nothing else", async () => {
      const formId = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.forms where landing_page_id = $1 and kind = 'landing'", [page.id])).id);
      await asAdmin((q) => q("delete from public.form_submissions where form_id = $1", [formId]));
      const needed = (kind: string, token: string, ipHash: string | null) =>
        asService(async (q) => (await q<{ r: boolean }>("select public.public_form_captcha_needed($1, $2, $3) as r", [kind, token, ipHash])).rows[0].r);
      const sender = hash();
      expect(await needed("landing", page.token, sender)).toBe(false);
      for (let i = 0; i < 5; i += 1) await submit(page.token, {}, sender, true);
      // the sender is scoped as intake_submit sees it (app.landing_page_sender), so exactly five flag it
      expect(await asAdmin((q) => count(q, "select 1 from public.form_submissions where form_id = $1 and ip_hash = app.landing_page_sender($2, $3)", [formId, page.id, sender]))).toBe(5);
      expect(await needed("landing", page.token, sender)).toBe(true);
      expect(await needed("landing", page.token, hash())).toBe(false);
      // the token is a landing page's only under its own kind
      expect(await needed("page", page.token, sender)).toBe(false);
      expect(await needed("landing", "0".repeat(32), sender)).toBe(false);
      await asAdmin((q) => q("delete from public.form_submissions where form_id = $1", [formId]));
      expect((await pgError(asUser(owner.id, (q) => q("select public.public_form_captcha_needed('landing', $1, null)", [page.token])))).code).toBe("42501");
    });

    it("(1156) one image in the business's own logo folder, checked like the logo; a replaced or removed one goes to the cleanup", async () => {
      const put = (name: string) => asUser(owner.id, (q) => q("insert into storage.objects (bucket_id, name) values ('org-logos', $1)", [name]));
      const first = `${org}/${randomUUID()}`;
      const second = `${org}/${randomUUID()}`;
      await put(first);
      await put(second);
      // not uploaded, another business's folder, another shape: refused
      expect(await pgError(setPage("image_path = $2", [`${org}/${randomUUID()}`]))).toMatchObject({ hint: "landing_page:image" });
      expect(await pgError(setPage("image_path = $2", [`${otherOrg}/${randomUUID()}`]))).toMatchObject({ hint: "landing_page:image" });
      expect(await pgError(setPage("image_path = $2", [`${org}/lp.png`]))).toMatchObject({ hint: "landing_page:image" });
      // members cannot set it
      expect(await asUser(member.id, async (q) => (await q("update public.landing_pages set image_path = $2 where id = $1", [page.id, first])).rowCount)).toBe(0);
      await setPage("image_path = $2", [first]);
      await resetCounts();
      expect(await view(page.token)).toMatchObject({ image: first, headline: "שיעור ניסיון חינם" });
      const queued = (path: string) => asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1 and bucket = 'org-logos'", [path]));
      const claimable = (path: string) => asAdmin(async (q) => (await one<{ c: boolean }>(q, "select app.orphan_claimable('org-logos', $1) as c", [path])).c);
      expect(await claimable(first)).toBe(false);
      // replaced: the old one is queued and may be claimed; the new one is in use
      await setPage("image_path = $2", [second]);
      expect(await queued(first)).toBe(1);
      expect(await claimable(first)).toBe(true);
      expect(await claimable(second)).toBe(false);
      // cleared: queued too
      await setPage("image_path = null");
      expect(await queued(second)).toBe(1);
      await resetCounts();
      expect(await view(page.token)).not.toHaveProperty("image");
      // a deleted page's image goes to the cleanup
      const doomed = await asUser(owner.id, (q) =>
        one<{ id: string }>(q, "insert into public.landing_pages (organization_id, name, headline) values ($1, 'זמני', 'זמני') returning id", [org]),
      );
      const third = `${org}/${randomUUID()}`;
      await put(third);
      await asUser(owner.id, (q) => q("update public.landing_pages set image_path = $2 where id = $1", [doomed.id, third]));
      await asUser(owner.id, (q) => q("delete from public.landing_pages where id = $1", [doomed.id]));
      expect(await queued(third)).toBe(1);
      await asAdmin((q) => q("delete from app.orphan_files where storage_path = any($1)", [[first, second, third]]));
    });

    it("(1157) a new link: the old token is not found at once, audited without the token", async () => {
      const before = page.token;
      const fresh = await asUser(admin.id, async (q) => (await one<{ t: string }>(q, "select public.landing_page_link_create($1, $2) as t", [org, page.id])).t);
      expect(fresh).toMatch(/^[0-9a-f]{32}$/);
      expect(fresh).not.toBe(before);
      expect((await pgError(view(before))).code).toBe("P0002");
      await resetCounts();
      expect(await view(fresh)).toMatchObject({ headline: "שיעור ניסיון חינם" });
      page = { ...page, token: fresh };
      const entries = await asAdmin(async (q) =>
        (await q<{ action: string; changes: unknown }>("select action, changes from public.audit_log where entity_id = $1 order by created_at", [page.id])).rows,
      );
      expect(entries.some((e) => e.action === "landing_page_link")).toBe(true);
      const text = JSON.stringify(entries.filter((e) => e.action !== "create"));
      expect(text).not.toContain(fresh);
      expect(text).not.toContain(before);
      // only owners and admins of a writable business, only their own pages
      for (const who of [manager, member, viewer, outsider]) {
        expect((await pgError(asUser(who.id, (q) => q("select public.landing_page_link_create($1, $2)", [org, page.id])))).code, who.email).toBe("42501");
      }
      expect((await pgError(asUser(outsider.id, (q) => q("select public.landing_page_link_create($1, $2)", [otherOrg, page.id])))).code).toBe("P0002");
      expect((await pgError(asAnon((q) => q("select public.landing_page_link_create($1, $2)", [org, page.id])))).code).toBe("42501");
    });

    it("(1159) the platform's switch: support with aal2, logged; the pages are not found while on; the owners told once", async () => {
      const notices = () =>
        asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'דפי הנחיתה של העסק הושבתו'", [org]));
      const noticeFor = (who: U) =>
        asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = 'דפי הנחיתה של העסק הושבתו'", [org, who.id]));
      // not support, or without aal2: refused
      expect((await pgError(setBlock(finance, true)))).toMatchObject({ code: "42501" });
      expect((await pgError(setBlock(support, true, "x", org, false)))).toMatchObject({ code: "42501" });
      expect((await pgError(setBlock(plain, true)))).toMatchObject({ code: "42501" });
      expect((await pgError(setBlock(support, true, "  ")))).toMatchObject({ code: "22023" });
      expect(await asUser(member.id, async (q) => (await one<{ b: boolean | null }>(q, "select public.landing_pages_blocked($1) as b", [org])).b)).toBe(false);
      expect(await setBlock(support, true)).toEqual({ blocked: true, changed: true });
      expect(await setBlock(support, true)).toEqual({ blocked: true, changed: false });
      expect(await logs("landing_pages.block")).toBe(1);
      expect(await noticeFor(owner)).toBe(1);
      expect(await noticeFor(admin)).toBe(0);
      const body = await asAdmin(async (q) => (await one<{ b: string }>(q, "select body as b from public.notifications where organization_id = $1 and user_id = $2 and title = 'דפי הנחיתה של העסק הושבתו'", [org, owner.id])).b);
      expect(body).not.toContain("דף מתחזה");
      // every public path is not found; another business is untouched
      await resetCounts();
      expect((await pgError(view(page.token))).code).toBe("P0002");
      expect((await pgError(submit(page.token, { full_name: "x", phone: "050-7777777" }))).code).toBe("P0002");
      await asAdmin((q) => q("update app.link_preview_reads set minute = now() - interval '1 hour', reads = 0 where id = 1"));
      expect(await asService(async (q) => (await one<{ p: Page }>(q, "select public.link_preview_public('landing', $1, $2) as p", [page.token, hash()])).p)).toEqual({ not_found: true });
      // members learn one boolean; an outsider learns nothing
      expect(await asUser(member.id, async (q) => (await one<{ b: boolean | null }>(q, "select public.landing_pages_blocked($1) as b", [org])).b)).toBe(true);
      expect(await asUser(outsider.id, async (q) => (await one<{ b: boolean | null }>(q, "select public.landing_pages_blocked($1) as b", [org])).b)).toBeNull();
      // every platform role reads the state
      expect(await asMfaUser(finance.id, async (q) => (await one<{ r: Page }>(q, "select public.platform_landing_page_block($1) as r", [org])).r)).toMatchObject({ blocked: true, reason: "דף מתחזה" });
      expect(await asMfaUser(finance.id, async (q) => (await one<{ r: Page }>(q, "select public.platform_landing_page_block($1) as r", [otherOrg])).r)).toEqual({ blocked: false });
      expect((await pgError(asMfaUser(plain.id, (q) => q("select public.platform_landing_page_block($1)", [org])))).code).toBe("42501");
      // the grants: the platform functions to authenticated (checked inside), none to anon or the service role's own use
      expect((await pgError(asAnon((q) => q("select public.platform_set_landing_page_block($1, true, 'x')", [org])))).code).toBe("42501");
      expect((await pgError(asService((q) => q("select public.platform_set_landing_page_block($1, true, 'x')", [org])))).code).toBe("42501");
      // off again: the pages answer, logged, no second notice
      expect(await setBlock(support, false, "טופל")).toEqual({ blocked: false, changed: true });
      expect(await logs("landing_pages.unblock")).toBe(1);
      await resetCounts();
      expect(await view(page.token)).toMatchObject({ headline: "שיעור ניסיון חינם" });
      expect(await notices()).toBe(1);
    });
  });
});
