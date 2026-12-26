import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Section = { items: Array<Record<string, unknown>>; more: number };
type Portal = {
  business: Record<string, unknown>;
  brand: Record<string, unknown>;
  customer: { name: string | null };
  quotes: Section | null;
  documents: Section | null;
  signatures: Section | null;
  payment_links: Section | null;
  built_with: boolean;
  rate_limited?: boolean;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const BODY = "**הסכם**\n\nשלום {שם פרטי}.";

/**
 * PTL-02..PTL-04 (owner (904) ב): one secret-link page per customer gathering their open quotes, documents, signature documents and
 * pending payment links. Made by owners and admins only, with the plan key `customer_portal`; the page (public.portal_public,
 * service_role only) answers no ids, nothing of another customer or business; an item opens through public.portal_open, which
 * derives one link per item from the portal's token and ends it with the portal link.
 */
describe("the customer portal (PTL-02..PTL-04)", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;
  const FEATURES = { customer_portal: true, quotes: true, documents: true, payments: true, payment_links: true, signatures: true };

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const setFeatures = (orgId: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify(features)]));
  const contact = (name: string, u: U = owner, orgId = org, companyId: string | null = null) =>
    run(u, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, $2, $3, $4) returning id", [orgId, name, u.id, companyId])).id,
    );
  const company = (name: string) =>
    run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);
  const sentQuote = async (u: U, orgId: string, contactId: string, title = "הצעה") => {
    const p = await defaultPipeline(orgId);
    return run(u, async (q) => {
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עסקה', $2, $3, $4) returning id", [
          orgId,
          p.pipelineId,
          p.stages[0].id,
          contactId,
        ])
      ).id;
      const quote = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, valid_until) values ($1, $2, $3, current_date + 30) returning id", [orgId, title, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [orgId, quote]);
      await q("select public.quote_send($1, $2)", [orgId, quote]);
      return quote;
    });
  };
  const document = (contactId: string, u: U = owner, orgId = org) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, 'tax_invoice', $3, current_date, 11700) returning id",
          [orgId, contactId, `PT-${++n}`],
        )
      ).id,
    );
  const signature = async (u: U, orgId: string, contactId: string) =>
    run(u, async (q) => {
      const tpl = (await one<{ id: string }>(q, "select id from public.document_templates where organization_id = $1 and key = 'service_agreement'", [orgId])).id;
      const d = (await one<{ d: { segments: { text: string }[] } }>(q, "select public.signature_document_draft($1, $2, 'contact', $3) as d", [orgId, tpl, contactId])).d;
      const body = d.segments.map((s) => s.text).join("\n");
      return (await one<{ r: { id: string; token: string } }>(q, "select public.signature_document_send($1, $2, 'contact', $3, '', $4, null) as r", [orgId, tpl, contactId, body])).r;
    });
  const payLink = async (contactId: string, orgId = org, u: U = owner) => {
    const id = await run(u, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 5000, current_date + 3, 'fake') returning id",
          [orgId, contactId],
        )
      ).id,
    );
    // the provider's page, as the worker records it (server only)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = $2, title = 'תשלום' where id = $1", [id, `https://pay.example.test/${id.slice(0, 8)}`]);
    });
    return id;
  };
  const create = (u: U, where: { contact?: string; company?: string }, orgId = org) =>
    run(u, async (q) => (await one<{ t: string }>(q, "select public.portal_link_create($1, $2, $3) as t", [orgId, where.contact ?? null, where.company ?? null])).t);
  const revoke = (u: U, where: { contact?: string; company?: string }) =>
    run(u, async (q) => (await one<{ r: boolean }>(q, "select public.portal_link_revoke($1, $2, $3) as r", [org, where.contact ?? null, where.company ?? null])).r);
  const status = (u: U, where: { contact?: string; company?: string }) =>
    run(u, async (q) => (await one<{ s: { active: boolean; exists: boolean } }>(q, "select public.portal_link_status($1, $2, $3) as s", [org, where.contact ?? null, where.company ?? null])).s);
  const page = (token: string, ip: string | null = null) => asService(async (q) => (await one<{ p: Portal }>(q, "select public.portal_public($1, $2) as p", [token, ip])).p);
  const open = (token: string, ref: string) =>
    asService(async (q) => (await one<{ p: { path?: string; gone?: boolean; rate_limited?: boolean } }>(q, "select public.portal_open($1, $2, null) as p", [token, ref])).p);
  const notFound = async (token: string) => expect((await pgError(page(token))).code).toBe("P0002");
  const refOf = (section: Section | null, key: string, value: unknown) => String(section?.items.find((i) => i[key] === value)?.ref);

  beforeAll(async () => {
    owner = await createUser("pt-owner");
    org = await createOrg(owner.id, "עסק הפורטל");
    admin = await addMember(org, owner.id, "admin", "pt-admin");
    manager = await addMember(org, owner.id, "manager", "pt-manager");
    member = await addMember(org, owner.id, "member", "pt-member");
    viewer = await addMember(org, owner.id, "viewer", "pt-viewer");
    outsider = await createUser("pt-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, FEATURES);
    await setFeatures(otherOrg, FEATURES);
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
    for (const [u, o] of [
      [owner, org],
      [outsider, otherOrg],
    ] as const) {
      await run(u, (q) =>
        q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [o]),
      );
      await run(u, (q) => q("update public.document_templates set body = $2 where organization_id = $1 and key = 'service_agreement'", [o, BODY]));
    }
  });

  it("is off in every plan and in the defaults, and is not on the landing page's list", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'customer_portal')::boolean as on from public.plans")).rows);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.on, r.key).toBe(false);
    expect((await asAdmin((q) => one<{ v: string }>(q, "select app.plan_key_defaults() -> 'features' ->> 'customer_portal' as v"))).v).toBe("false");
    const src = (await asAdmin((q) => one<{ src: string }>(q, "select prosrc as src from pg_proc where oid = 'public.plans_public'::regproc"))).src;
    expect(src).not.toContain("customer_portal");
  });

  it("owners and admins make, see and turn off the link; only the hash is kept; nobody else may", async () => {
    const c = await contact("אורית");
    for (const u of [manager, member, viewer, outsider]) {
      expect((await pgError(create(u, { contact: c }))).code, u.email).toBe("42501");
      expect((await pgError(status(u, { contact: c }))).code, u.email).toBe("42501");
      expect((await pgError(revoke(u, { contact: c }))).code, u.email).toBe("42501");
    }
    expect((await pgError(asAnon((q) => q("select public.portal_link_create($1, $2, null)", [org, c])))).code).toBe("42501");
    const token = await create(admin, { contact: c });
    expect(token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const stored = await asAdmin((q) => one<{ h: string }>(q, "select token_hash as h from app.portal_links where contact_id = $1", [c]));
    expect(stored.h).toBe(sha256(token));
    expect((await status(owner, { contact: c })).active).toBe(true);
    const audit = await asAdmin(async (q) => (await q<{ changes: Record<string, unknown> }>("select changes from public.audit_log where action = 'portal_link' and entity_id = $1", [c])).rows);
    expect(audit.map((a) => a.changes)).toEqual([{ link: "created" }]);
    expect(JSON.stringify(audit)).not.toContain(token);
    // a new link replaces the old one
    const second = await create(owner, { contact: c });
    await notFound(token);
    expect((await page(second)).customer.name).toBe("אורית");
    expect(await revoke(owner, { contact: c })).toBe(true);
    await notFound(second);
    expect(await revoke(owner, { contact: c })).toBe(false);
    // the page itself is for the service role only
    for (const fn of ["portal_public($1, null)", "portal_open($1, 'x', null)"]) {
      expect((await pgError(run(owner, (q) => q(`select public.${fn}`, [second])))).code).toBe("42501");
      expect((await pgError(asAnon((q) => q(`select public.${fn}`, [second])))).code).toBe("42501");
    }
  });

  it("needs the plan key to make, and the page answers not found without it", async () => {
    const c = await contact("בלי מפתח");
    const token = await create(owner, { contact: c });
    await setFeatures(org, { ...FEATURES, customer_portal: false });
    try {
      const e = await pgError(create(owner, { contact: c }));
      expect(e.hint).toBe("feature:customer_portal");
      await notFound(token);
      // turning off still works without the key
      expect(await revoke(owner, { contact: c })).toBe(true);
    } finally {
      await setFeatures(org, FEATURES);
    }
  });

  it("gathers the customer's items with public fields only, nothing of another customer or business", async () => {
    const c = await contact("דנה");
    const other = await contact("זר");
    const theirs = await contact("לקוח שלהם", outsider, otherOrg);
    await sentQuote(owner, org, c, "הצעה לדנה");
    await sentQuote(owner, org, other, "הצעה לזר");
    await sentQuote(outsider, otherOrg, theirs, "הצעה שלהם");
    await document(c);
    await document(other);
    await signature(owner, org, c);
    await signature(owner, org, other);
    await payLink(c);
    await payLink(other);
    const token = await create(owner, { contact: c });
    const p = await page(token);
    expect(p.customer.name).toBe("דנה");
    expect(p.business.name).toBe("עסק הפורטל");
    expect(p.quotes?.items.map((i) => i.title)).toEqual(["הצעה לדנה"]);
    expect(p.documents?.items).toHaveLength(1);
    expect(p.signatures?.items).toHaveLength(1);
    expect(p.payment_links?.items).toHaveLength(1);
    expect(String(p.payment_links?.items[0].url)).toMatch(/^https:\/\/pay\.example\.test\//);
    expect(Object.keys(p.quotes?.items[0] ?? {}).sort()).toEqual(["number", "ref", "title", "total_agorot", "valid_until"]);
    // no id anywhere, no ref outside the portal's own shape
    expect(JSON.stringify(p)).not.toMatch(UUID);
    for (const s of [p.quotes, p.documents, p.signatures]) for (const i of s?.items ?? []) expect(String(i.ref)).toMatch(/^[0-9a-f]{32}$/);
    // a section the plan lacks is null
    await setFeatures(org, { ...FEATURES, signatures: false });
    try {
      expect((await page(token)).signatures).toBeNull();
    } finally {
      await setFeatures(org, FEATURES);
    }
  });

  it("a company's portal shows its contacts' items; a contact link never shows another contact's", async () => {
    const k = await company("חברת הפורטל");
    const worker = await contact("עובד", owner, org, k);
    const outside = await contact("לא שלה");
    await document(worker);
    await document(outside);
    const token = await create(owner, { company: k });
    const p = await page(token);
    expect(p.customer.name).toBe("חברת הפורטל");
    expect(p.documents?.items).toHaveLength(1);
  });

  it("an item opens through a link derived from the portal's token, once, and ends with the portal link", async () => {
    const c = await contact("פתיחה");
    const quote = await sentQuote(owner, org, c, "הצעה לפתיחה");
    const doc = await document(c);
    const sig = await signature(owner, org, c);
    const token = await create(owner, { contact: c });
    const p = await page(token);

    const q1 = await open(token, refOf(p.quotes, "title", "הצעה לפתיחה"));
    expect(q1.path).toMatch(/^\/f\/quote\/[A-Za-z0-9_-]{64}$/);
    const quoteToken = String(q1.path).split("/").pop() as string;
    expect((await open(token, refOf(p.quotes, "title", "הצעה לפתיחה"))).path).toBe(q1.path);
    const quotePage = await asService(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select public.quote_public($1) as p", [quoteToken])).p);
    expect(quotePage.rate_limited).toBeUndefined();
    const made = await asAdmin(async (q) => (await q<{ made_by: string }>("select made_by from app.quote_link_tokens where quote_id = $1 and token_hash = $2", [quote, sha256(quoteToken)])).rows);
    expect(made).toEqual([{ made_by: "portal" }]);

    const d1 = await open(token, refOf(p.documents, "number", (p.documents?.items[0] ?? {}).number));
    expect(d1.path).toMatch(/^\/f\/doc\//);
    const docToken = String(d1.path).split("/").pop() as string;
    await asService((q) => q("select public.document_public($1, null)", [docToken]));
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.document_link_tokens where document_id = $1 and made_by = 'portal'", [doc]))).n).toBe(1);

    // a signature document has one link: the portal's replaces the one sent, and the sent one stops (lead's choice)
    const s1 = await open(token, String(p.signatures?.items[0].ref));
    const sigToken = String(s1.path).split("/").pop() as string;
    await asService((q) => q("select public.signature_public($1, null)", [sigToken]));
    expect((await pgError(asService((q) => q("select public.signature_public($1, null)", [sig.token])))).code).toBe("P0002");

    // a ref the portal does not show answers gone; another portal's ref too
    expect(await open(token, "0".repeat(32))).toEqual({ gone: true });
    const otherC = await contact("פורטל אחר");
    const otherToken = await create(owner, { contact: otherC });
    expect(await open(otherToken, refOf(p.quotes, "title", "הצעה לפתיחה"))).toEqual({ gone: true });

    // turning the portal off ends the links it made
    expect(await revoke(owner, { contact: c })).toBe(true);
    expect((await pgError(asService((q) => q("select public.quote_public($1)", [quoteToken])))).code).toBe("P0002");
    expect((await pgError(asService((q) => q("select public.document_public($1, null)", [docToken])))).code).toBe("P0002");
    expect((await pgError(asService((q) => q("select public.signature_public($1, null)", [sigToken])))).code).toBe("P0002");
  });

  it("a revoked item link is never brought back by the portal", async () => {
    const c = await contact("ביטול");
    const quote = await sentQuote(owner, org, c, "הצעה לביטול");
    const token = await create(owner, { contact: c });
    const p = await page(token);
    const ref = refOf(p.quotes, "title", "הצעה לביטול");
    expect((await open(token, ref)).path).toBeDefined();
    await run(owner, (q) => q("select public.quote_link_revoke($1, $2)", [org, quote]));
    expect(await open(token, ref)).toEqual({ gone: true });
  });

  it("counts views: 120 per link in 10 minutes, then rate limited (opens included)", async () => {
    const c = await contact("עומס");
    const token = await create(owner, { contact: c });
    await asAdmin((q) => q("update app.portal_links set window_started_at = now(), window_count = 119 where contact_id = $1", [c]));
    expect((await page(token)).rate_limited).toBeUndefined();
    expect((await page(token)).rate_limited).toBe(true);
    expect((await open(token, "0".repeat(32))).rate_limited).toBe(true);
  });

  it("60 views per sender in 10 minutes, by the scoped keyed hash; no hash is kept", async () => {
    const c = await contact("שולח");
    const token = await create(owner, { contact: c });
    const ip = "a".repeat(64);
    for (let i = 0; i < 60; i++) expect((await page(token, ip)).rate_limited, String(i)).toBeUndefined();
    expect((await page(token, ip)).rate_limited).toBe(true);
    expect((await page(token, "b".repeat(64))).rate_limited).toBeUndefined();
    const cols = await asAdmin(async (q) => (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'portal_link_view_counts'")).rows.map((r) => r.c));
    expect(cols.sort()).toEqual(["bucket", "link_id", "views", "window_start"]);
  });

  it("a customer in the recycle bin, an unknown or malformed token answer not found", async () => {
    const c = await contact("בפח");
    const token = await create(owner, { contact: c });
    await run(owner, (q) => q("update public.contacts set deleted_at = now() where id = $1", [c]));
    await notFound(token);
    expect((await status(owner, { contact: c })).active).toBe(false);
    expect(await revoke(owner, { contact: c })).toBe(true);
    await notFound("x".repeat(64));
    await notFound("short");
  });
});
