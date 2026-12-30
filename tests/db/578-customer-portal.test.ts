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
    payment_links: Section | null;
  accepted_quotes?: Section | null;
  orders?: Section | null;
  built_with: boolean;
  rate_limited?: boolean;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const BODY = "**הסכם**\n\nשלום {שם פרטי}.";

/**
 * PTL-02..PTL-04 (owner (904) ב): one secret-link page per customer gathering their open quotes, documents and
 * pending payment links. Made by owners and admins only, with the plan key `customer_portal`; the page (public.portal_public,
 * service_role only) answers no ids, nothing of another customer or business; an item opens through public.portal_open, which
 * derives one link per item from the portal's token and ends it with the portal link.
 */
describe("the customer portal (PTL-02..PTL-04)", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;
  const FEATURES = { customer_portal: true, quotes: true, documents: true, payments: true, payment_links: true, signatures: true, orders: true };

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
  const deal = async (contactId: string | null, companyId: string | null) => {
    const p = await defaultPipeline(org);
    return run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, company_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
          [org, p.pipelineId, p.stages[0].id, contactId, companyId],
        )
      ).id,
    );
  };
  const dealDocument = (dealId: string, contactId: string | null) =>
    run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, $3, 'tax_invoice', $4, current_date, 11700) returning id",
          [org, dealId, contactId, `PD-${++n}`],
        )
      ).id,
    );
  const quoteOnDeal = (dealId: string, title: string) =>
    run(owner, async (q) => {
      const quote = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, valid_until) values ($1, $2, $3, current_date + 30) returning id", [org, title, dealId])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [org, quote]);
      await q("select public.quote_send($1, $2)", [org, quote]);
      return quote;
    });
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

  const liveLinks = (quote: string) =>
    asAdmin(async (q) => (await q<{ h: string; made_by: string }>("select token_hash as h, made_by from app.quote_link_tokens where quote_id = $1 and revoked_at is null order by seq", [quote])).rows);
  const staffLinksUpTo = async (quote: string, live: number) => {
    while ((await liveLinks(quote)).length < live) await run(owner, (q) => q("select public.quote_link_create($1, $2)", [org, quote]));
  };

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

  it("is pro and up (owner (967) ג), off in the defaults, and on the landing page's list since the plans hold it", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'customer_portal')::boolean as on from public.plans")).rows);
    expect(rows.length).toBeGreaterThan(0);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: false, pro: true, business: true };
    for (const r of rows) expect(r.on, r.key).toBe(expected[r.key]);
    expect((await asAdmin((q) => one<{ v: string }>(q, "select app.plan_key_defaults() -> 'features' ->> 'customer_portal' as v"))).v).toBe("false");
    const src = (await asAdmin((q) => one<{ src: string }>(q, "select prosrc as src from pg_proc where oid = 'public.plans_public'::regproc"))).src;
    expect(src).toContain("'customer_portal'");
  });

  it("owners and admins make, see and turn off the link; only the hash is kept; nobody else may", async () => {
    const c = await contact("אורית");
    for (const u of [member, viewer, outsider]) {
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

  it("owner (954) ב: payment and document recorders make and turn off the link too, for a customer they read", async () => {
    const c = await contact("רושמת");
    // a manager records payments and documents by role
    const t = await create(manager, { contact: c });
    expect(t).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect((await status(manager, { contact: c })).active).toBe(true);
    expect(await revoke(manager, { contact: c })).toBe(true);
    // a member only with a PRM-01 grant (record_payments, or documents)
    const grant = (keys: string[]) =>
      asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, $3) on conflict (organization_id, user_id) do update set permissions = excluded.permissions",
          [org, member.id, keys],
        ),
      );
    const own = await contact("של החבר", member);
    expect((await pgError(create(member, { contact: own }))).code).toBe("42501");
    for (const keys of [["record_payments"], ["documents"]]) {
      await grant(keys);
      try {
        expect(await create(member, { contact: own })).toMatch(/^[A-Za-z0-9_-]{64}$/);
        expect(await revoke(member, { contact: own })).toBe(true);
      } finally {
        await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id = $2", [org, member.id]));
      }
    }
    // a viewer never
    expect((await pgError(create(viewer, { contact: c }))).code).toBe("42501");
    // review: a PRM-03 custom role whose contact view scope is "own" narrows it, as other definers since 021443
    const features = { ...FEATURES, custom_roles: true };
    await setFeatures(org, features);
    try {
      const role = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'אנשי קשר שלו', 'manager', $2) returning id", [org, JSON.stringify({ contact: { view: "own" } })])).id,
      );
      await run(owner, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, manager.id, role]));
      try {
        expect((await pgError(create(manager, { contact: c }))).code).toBe("42501");
        const mine = await contact("של המנהלת", manager);
        expect(await create(manager, { contact: mine })).toMatch(/^[A-Za-z0-9_-]{64}$/);
      } finally {
        await run(owner, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, manager.id]));
      }
    } finally {
      await setFeatures(org, FEATURES);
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

  it("gathers the customer's items with public fields only, nothing of another customer or business; no signature section", async () => {
    const c = await contact("דנה");
    const other = await contact("זר");
    const theirs = await contact("לקוח שלהם", outsider, otherOrg);
    await sentQuote(owner, org, c, "הצעה לדנה");
    await sentQuote(owner, org, other, "הצעה לזר");
    await sentQuote(outsider, otherOrg, theirs, "הצעה שלהם");
    await document(c);
    await document(other);
    const sig = await signature(owner, org, c);
    const sigHash = await asAdmin(async (q) => (await one<{ h: string }>(q, "select token_hash as h from app.signature_links where document_id = $1", [sig.id])).h);
    await payLink(c);
    await payLink(other);
    const token = await create(owner, { contact: c });
    const p = await page(token);
    expect(p.customer.name).toBe("דנה");
    expect(p.business.name).toBe("עסק הפורטל");
    expect(p.quotes?.items.map((i) => i.title)).toEqual(["הצעה לדנה"]);
    expect(p.documents?.items).toHaveLength(1);
    expect(p.payment_links?.items).toHaveLength(1);
    expect(String(p.payment_links?.items[0].url)).toMatch(/^https:\/\/pay\.example\.test\//);
    expect(Object.keys(p.quotes?.items[0] ?? {}).sort()).toEqual(["number", "ref", "title", "total_agorot", "valid_until"]);
    // documents for signature wait for the owner: no section, and the document's one link is never touched
    expect(Object.keys(p)).not.toContain("signatures");
    expect((await asAdmin((q) => one<{ h: string }>(q, "select token_hash as h from app.signature_links where document_id = $1", [sig.id]))).h).toBe(sigHash);
    // no id anywhere
    expect(JSON.stringify(p)).not.toMatch(UUID);
    for (const s of [p.quotes, p.documents]) for (const i of s?.items ?? []) expect(String(i.ref)).toMatch(/^[0-9a-f]{32}$/);
    // a section the plan lacks is null
    await setFeatures(org, { ...FEATURES, quotes: false });
    try {
      expect((await page(token)).quotes).toBeNull();
    } finally {
      await setFeatures(org, FEATURES);
    }
  });

  it("leaves out documents of the provider's history import (imported_at)", async () => {
    const c = await contact("ייבוא");
    await document(c);
    const imported = await document(c);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.accounting_documents set imported_at = now() where id = $1", [imported]);
    });
    const token = await create(owner, { contact: c });
    expect((await page(token)).documents?.items).toHaveLength(1);
  });

  it("a company's portal takes items through the company's deals or the company itself, never a contact's own items (lead's rule)", async () => {
    const k = await company("חברת הפורטל");
    const k2 = await company("חברה חדשה");
    const worker = await contact("עובד", owner, org, k);
    // an item naming the contact without a deal stays in the contact's own portal only
    await document(worker);
    // an item on a deal of the company (the deal names the worker)
    const companyDeal = await deal(worker, k);
    await dealDocument(companyDeal, worker);
    const companyToken = await create(owner, { company: k });
    expect((await page(companyToken)).documents?.items).toHaveLength(1);
    const workerToken = await create(owner, { contact: worker });
    expect((await page(workerToken)).documents?.items).toHaveLength(2);
    // the worker moves to another company: nothing of theirs follows them there, the old company keeps its deal's item
    await run(owner, (q) => q("update public.contacts set company_id = $2 where id = $1", [worker, k2]));
    const newToken = await create(owner, { company: k2 });
    expect((await page(newToken)).documents?.items).toHaveLength(0);
    expect((await page(companyToken)).documents?.items).toHaveLength(1);
    // a deal of another company never brings its items into this company's portal
    const otherDeal = await deal(worker, k2);
    await dealDocument(otherDeal, worker);
    expect((await page(companyToken)).documents?.items).toHaveLength(1);
    expect((await page(newToken)).documents?.items).toHaveLength(1);
  });

  it("a contact's portal takes a deal's item only while the deal or the item names this contact", async () => {
    const a = await contact("בעל העסקה");
    const b = await contact("אחר בעסקה");
    const d = await deal(a, null);
    // the item names another contact: only that contact's portal
    await dealDocument(d, b);
    // the item names no contact: through the deal's contact
    await dealDocument(d, null);
    expect((await page(await create(owner, { contact: a }))).documents?.items).toHaveLength(1);
    expect((await page(await create(owner, { contact: b }))).documents?.items).toHaveLength(1);
  });

  it("an item opens through a link derived from the portal's token, once, and ends with the portal link", async () => {
    const c = await contact("פתיחה");
    const quote = await sentQuote(owner, org, c, "הצעה לפתיחה");
    const doc = await document(c);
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

    // a ref the portal does not show answers gone; another portal's ref too
    expect(await open(token, "0".repeat(32))).toEqual({ gone: true });
    const otherC = await contact("פורטל אחר");
    const otherToken = await create(owner, { contact: otherC });
    expect(await open(otherToken, refOf(p.quotes, "title", "הצעה לפתיחה"))).toEqual({ gone: true });

    // turning the portal off ends the links it made
    expect(await revoke(owner, { contact: c })).toBe(true);
    expect((await pgError(asService((q) => q("select public.quote_public($1)", [quoteToken])))).code).toBe("P0002");
    expect((await pgError(asService((q) => q("select public.document_public($1, null)", [docToken])))).code).toBe("P0002");
  });

  it("a quote or document link staff turned off is never brought back: before the first open, a new portal, the company's portal", async () => {
    const k = await company("חברת ביטול");
    const c = await contact("ביטול", owner, org, k);
    const d = await deal(c, k);
    const quote = await quoteOnDeal(d, "הצעה לביטול");
    const doc = await dealDocument(d, c);
    // revoked by hand before any portal opened them
    await run(owner, (q) => q("select public.quote_link_revoke($1, $2)", [org, quote]));
    await run(owner, (q) => q("select public.document_link_revoke($1, $2)", [org, doc]));
    for (const where of [{ contact: c }, { company: k }]) {
      const token = await create(owner, where);
      const p = await page(token);
      expect(p.quotes?.items, JSON.stringify(where)).toHaveLength(0);
      expect(p.documents?.items, JSON.stringify(where)).toHaveLength(0);
      // a new portal link: still left out
      const again = await create(owner, where);
      expect((await page(again)).quotes?.items).toHaveLength(0);
      expect((await page(again)).documents?.items).toHaveLength(0);
    }
    // a person's new link turns them on again, and the portal may then open them
    await run(owner, (q) => q("select public.quote_link_create($1, $2)", [org, quote]));
    await run(owner, (q) => q("select public.document_link_create($1, $2)", [org, doc]));
    const token = await create(owner, { company: k });
    const p = await page(token);
    expect(p.quotes?.items).toHaveLength(1);
    expect(p.documents?.items).toHaveLength(1);
    // revoked after the portal listed them: opening answers gone
    await run(owner, (q) => q("select public.quote_link_revoke($1, $2)", [org, quote]));
    await run(owner, (q) => q("select public.document_link_revoke($1, $2)", [org, doc]));
    expect(await open(token, String(p.quotes?.items[0].ref))).toEqual({ gone: true });
    expect(await open(token, String(p.documents?.items[0].ref))).toEqual({ gone: true });
  });

  it("a revoke made before the marks existed (no mark, every token ended) is read as revoked until a person's new link", async () => {
    const c = await contact("ביטול ישן");
    const quote = await sentQuote(owner, org, c, "הצעה שבוטלה פעם");
    const doc = await document(c);
    await run(owner, (q) => q("select public.quote_link_create($1, $2)", [org, quote]));
    await run(owner, (q) => q("select public.document_link_create($1, $2)", [org, doc]));
    // the state an old revoke left: every token ended, the row naming none, no mark
    await asAdmin(async (q) => {
      await q("update app.quote_link_tokens set revoked_at = now() where quote_id = $1", [quote]);
      await q("update app.quote_links set token_hash = null, reminders_stopped_at = null where quote_id = $1", [quote]);
      await q("update app.document_link_tokens set revoked_at = now() where document_id = $1", [doc]);
      await q("update app.document_links set token_hash = null, revoked_at = null where document_id = $1", [doc]);
    });
    const token = await create(owner, { contact: c });
    const p = await page(token);
    expect(p.quotes?.items).toHaveLength(0);
    expect(p.documents?.items).toHaveLength(0);
    // a person's new link: shown and opened again
    await run(owner, (q) => q("select public.quote_link_create($1, $2)", [org, quote]));
    await run(owner, (q) => q("select public.document_link_create($1, $2)", [org, doc]));
    const p2 = await page(token);
    expect((await open(token, String(p2.quotes?.items[0].ref))).path).toMatch(/^\/f\/quote\//);
    expect((await open(token, String(p2.documents?.items[0].ref))).path).toMatch(/^\/f\/doc\//);
  });

  it("links only the portal made, ended with the portal link, never hide the item from a new portal link; the row is taken first", async () => {
    const c = await contact("רק פורטל");
    const quote = await sentQuote(owner, org, c, "הצעה בלי קישור");
    const doc = await document(c);
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.quote_link_tokens where quote_id = $1", [quote]))).n).toBe(0);
    const first = await create(owner, { contact: c });
    const p = await page(first);
    expect((await open(first, String(p.quotes?.items[0].ref))).path).toBeDefined();
    expect((await open(first, String(p.documents?.items[0].ref))).path).toBeDefined();
    const second = await create(owner, { contact: c });
    const p2 = await page(second);
    expect(p2.quotes?.items).toHaveLength(1);
    expect(p2.documents?.items).toHaveLength(1);
    expect((await open(second, String(p2.quotes?.items[0].ref))).path).toMatch(/^\/f\/quote\//);
    expect((await open(second, String(p2.documents?.items[0].ref))).path).toMatch(/^\/f\/doc\//);
    // the document's row was taken first (made when it had none), once
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.document_links where document_id = $1", [doc]))).n).toBe(1);
  });

  it("the cap never ends every link, so an item whose staff links the cap ended still shows", async () => {
    const c = await contact("תקרה ישנה");
    const quote = await sentQuote(owner, org, c, "הצעה עם הרבה קישורים");
    await staffLinksUpTo(quote, 10);
    await run(owner, (q) => q("select public.quote_link_create($1, $2)", [org, quote]));
    const ended = (await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.quote_link_tokens where quote_id = $1 and revoked_at is not null", [quote]))).n;
    expect(ended).toBe(1);
    expect(await liveLinks(quote)).toHaveLength(10);
    const token = await create(owner, { contact: c });
    expect((await page(token)).quotes?.items).toHaveLength(1);
  });

  it("a document whose links a privacy erasure turned off is never brought back", async () => {
    const c = await contact("מחיקה");
    const doc = await document(c);
    // the erasure's own step: the document's audit entries erased (app.audit_log_document_link_erase)
    await asAdmin((q) => q(`update public.audit_log set changes = '{"erased": true}'::jsonb where entity_type = 'accounting_documents' and entity_id = $1`, [doc]));
    const token = await create(owner, { contact: c });
    expect((await page(token)).documents?.items).toHaveLength(0);
  });

  it("the portal never ends a link it did not make: at 10 live staff links it makes nothing", async () => {
    const c = await contact("תקרה");
    const quote = await sentQuote(owner, org, c, "הצעה מלאה");
    await staffLinksUpTo(quote, 10);
    const before = await liveLinks(quote);
    expect(before).toHaveLength(10);
    const token = await create(owner, { contact: c });
    expect(await open(token, String((await page(token)).quotes?.items[0].ref))).toEqual({ gone: true });
    expect(await liveLinks(quote)).toEqual(before);
  });

  it("at the cap the portal ends only its own oldest link of the item", async () => {
    const k = await company("חברת התקרה");
    const c = await contact("תקרה שלי", owner, org, k);
    const d = await deal(c, k);
    const quote = await quoteOnDeal(d, "הצעה עם פורטל");
    await staffLinksUpTo(quote, 9);
    const staff = (await liveLinks(quote)).filter((l) => l.made_by !== "portal");
    // the contact's portal and the company's portal both show the quote (through the deal)
    const contactToken = await create(owner, { contact: c });
    const first = await open(contactToken, String((await page(contactToken)).quotes?.items[0].ref));
    const firstHash = sha256(String(first.path).split("/").pop() as string);
    expect(await liveLinks(quote)).toHaveLength(10);
    const companyToken = await create(owner, { company: k });
    const second = await open(companyToken, String((await page(companyToken)).quotes?.items[0].ref));
    expect(second.path).toMatch(/^\/f\/quote\//);
    const after = await liveLinks(quote);
    expect(after).toHaveLength(10);
    expect(after.filter((l) => l.made_by !== "portal")).toEqual(staff);
    expect(after.map((l) => l.h)).not.toContain(firstHash);
    // the contact's portal link was ended by the cap: never revived
    expect(await open(contactToken, String((await page(contactToken)).quotes?.items[0].ref))).toEqual({ gone: true });
  });

  it("a portal link's row deleted (its company purged, a merge) ends the item links it made", async () => {
    const k = await company("חברת המחיקה");
    const d = await deal(null, k);
    const quote = await quoteOnDeal(d, "הצעה של חברה");
    const token = await create(owner, { company: k });
    const opened = await open(token, String((await page(token)).quotes?.items[0].ref));
    const hash = sha256(String(opened.path).split("/").pop() as string);
    await asAdmin((q) => q("delete from app.portal_links where company_id = $1", [k]));
    expect((await asAdmin((q) => one<{ r: string | null }>(q, "select revoked_at as r from app.quote_link_tokens where quote_id = $1 and token_hash = $2", [quote, hash]))).r).not.toBeNull();
    expect((await pgError(asService((q) => q("select public.quote_public($1)", [String(opened.path).split("/").pop()])))).code).toBe("P0002");
  });

  it("a link revoked while a view waits on its row answers not found", async () => {
    const c = await contact("מירוץ");
    const token = await create(owner, { contact: c });
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const holder = asAdmin(async (q) => {
      await q("update app.portal_links set token_hash = null where contact_id = $1", [c]);
      await pause(600);
    });
    await pause(150);
    const view = pgError(page(token));
    await holder;
    expect((await view).code).toBe("P0002");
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
    // another sender is not limited; it must not share the full sender's bucket of this link (1,024 buckets keyed by the
    // random link id, so a fixed second hash would collide about once in 1,024 runs)
    const bucketOf = (h: string) =>
      asAdmin(async (q) =>
        (
          await one<{ b: number }>(
            q,
            "select (((hashtextextended(app.portal_link_sender(l.id, $2), 0) % 1024) + 1024) % 1024)::int as b from app.portal_links l where l.contact_id = $1",
            [c, h],
          )
        ).b,
      );
    const fullBucket = await bucketOf(ip);
    let other = "b".repeat(64);
    for (let i = 0; (await bucketOf(other)) === fullBucket; i++) other = createHash("sha256").update(`portal-other-${i}`).digest("hex");
    expect((await page(token, other)).rate_limited).toBeUndefined();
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

  it("owner (955) ב: accepted quotes and orders, read-only; an accepted quote opens its accepted view; an order only where the portal may link it", async () => {
    const c = await contact("מאשרת");
    const other = await contact("אחר");
    const accepted = await sentQuote(owner, org, c, "הצעה שאושרה");
    await sentQuote(owner, org, other, "של אחר");
    // the customer accepted it (the decide path is tested elsewhere; here only the state matters)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.quotes set status = 'accepted' where id = $1", [accepted]);
    });
    const order = async (contactId: string) =>
      run(owner, async (q) => {
        const id = (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, contactId])).id;
        await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'שולחן', 20000, 1)", [org, id]);
        await q("select public.order_confirm($1, $2)", [org, id]);
        return id;
      });
    const free = await order(c);
    const staffLinked = await order(c);
    await order(other);
    const draft = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, c])).id);
    const staffToken = await run(owner, async (q) => (await one<{ t: string }>(q, "select public.order_link_create($1, $2) as t", [org, staffLinked])).t);

    const token = await create(owner, { contact: c });
    const p = await page(token);
    expect(p.quotes?.items.map((i) => i.title)).not.toContain("הצעה שאושרה");
    expect(p.accepted_quotes?.items.map((i) => i.title)).toEqual(["הצעה שאושרה"]);
    expect(Object.keys(p.accepted_quotes?.items[0] ?? {}).sort()).toEqual(["accepted_on", "number", "ref", "title", "total_agorot"]);
    expect(p.orders?.items).toHaveLength(2);
    expect(JSON.stringify(p)).not.toMatch(UUID);
    expect(JSON.stringify(p)).not.toContain(draft);
    const numbers = await asAdmin(async (q) => (await q<{ id: string; n: string }>("select id, number_display as n from public.orders where id = any($1)", [[free, staffLinked]])).rows);
    const numberOf = (id: string) => numbers.find((r) => r.id === id)?.n;
    const freeItem = p.orders?.items.find((i) => i.number === numberOf(free));
    const staffItem = p.orders?.items.find((i) => i.number === numberOf(staffLinked));
    expect(Object.keys(freeItem ?? {}).sort()).toEqual(["number", "order_date", "ref", "status", "total_agorot"]);
    // the order staff linked is listed without a ref: its own link stays the one that opens it
    expect(staffItem?.ref).toBeUndefined();

    // the accepted quote opens on the quote page, in its accepted view
    const opened = await open(token, String(p.accepted_quotes?.items[0].ref));
    expect(opened.path).toMatch(/^\/f\/quote\/[A-Za-z0-9_-]{64}$/);
    const qp = await asService((q) => one<{ p: Record<string, unknown> }>(q, "select public.quote_public($1) as p", [String(opened.path).split("/").pop()]));
    // the full page of an accepted quote (021550: accepted_on, no decision), not a status page
    expect("accepted_on" in qp.p).toBe(true);
    expect(qp.p.status_page).toBeUndefined();

    // the free order opens on the order page and keeps opening the same link
    const o1 = await open(token, String(freeItem?.ref));
    expect(o1.path).toMatch(/^\/f\/order\/[A-Za-z0-9_-]{64}$/);
    expect((await open(token, String(freeItem?.ref))).path).toBe(o1.path);
    const op = await asService((q) => one<{ p: Record<string, unknown> }>(q, "select public.order_public($1) as p", [String(o1.path).split("/").pop()]));
    expect(op.p).toBeTruthy();
    // read-only (review): a link the portal made offers no decision, and the decide call is refused through it
    expect(op.p.fingerprint ?? null).toBeNull();
    const portalMade = await asAdmin((q) => one<{ m: string | null }>(q, "select made_by as m from app.order_links where order_id = $1", [free]));
    expect(portalMade.m).toBe("portal");
    const decided = await asService((q) =>
      one<{ r: Record<string, unknown> }>(q, "select public.order_public_decide($1, 'rejected', $2) as r", [String(o1.path).split("/").pop(), "0".repeat(64)]),
    );
    expect(decided.r.status).toBe("closed");
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from public.order_decisions where order_id = $1", [free]))).n).toBe(0);
    // a staff link still offers the decision
    const sp = await asService((q) => one<{ p: Record<string, unknown> }>(q, "select public.order_public($1) as p", [staffToken]));
    expect(String(sp.p.fingerprint)).toMatch(/^[0-9a-f]{64}$/);
    // the staff link was never touched
    const staffHash = await asAdmin((q) => one<{ h: string }>(q, "select token_hash as h from app.order_links where order_id = $1", [staffLinked]));
    expect(staffHash.h).toBe(sha256(staffToken));

    // a new portal link ends the order link the old one made; the new portal makes its own
    const token2 = await create(owner, { contact: c });
    expect((await pgError(asService((q) => q("select public.order_public($1)", [String(o1.path).split("/").pop()])))).code).toBe("P0002");
    const p2 = await page(token2);
    const free2 = p2.orders?.items.find((i) => i.number === numberOf(free));
    const o2 = await open(token2, String(free2?.ref));
    expect(o2.path).toMatch(/^\/f\/order\/[A-Za-z0-9_-]{64}$/);
    expect(o2.path).not.toBe(o1.path);
    // staff then make their own link: the portal's ends, and the order is no longer opened by the portal
    await run(owner, (q) => q("select public.order_link_create($1, $2)", [org, free]));
    expect((await open(token2, String(free2?.ref))).gone).toBe(true);

    // review: staff turning off a link the portal made sticks: the portal neither brings it back nor makes a new one
    const third = await order(c);
    const thirdNumber = (await asAdmin((q) => one<{ n: string }>(q, "select number_display as n from public.orders where id = $1", [third]))).n;
    const p3 = await page(token2);
    const thirdItem = p3.orders?.items.find((i) => i.number === thirdNumber);
    const o3 = await open(token2, String(thirdItem?.ref));
    expect(o3.path).toMatch(/^\/f\/order\/[A-Za-z0-9_-]{64}$/);
    expect(await run(owner, async (q) => (await one<{ r: boolean }>(q, "select public.order_link_revoke($1, $2) as r", [org, third])).r)).toBe(true);
    expect((await pgError(asService((q) => q("select public.order_public($1)", [String(o3.path).split("/").pop()])))).code).toBe("P0002");
    expect((await open(token2, String(thirdItem?.ref))).gone).toBe(true);
    const p4 = await page(token2);
    expect(p4.orders?.items.find((i) => i.number === thirdNumber)?.ref).toBeUndefined();
    // a new portal link of the customer does not bring it back either
    const token3 = await create(owner, { contact: c });
    const p5 = await page(token3);
    expect(p5.orders?.items.find((i) => i.number === thirdNumber)?.ref).toBeUndefined();
    // staff making a new link clears the hand revoke, and it is staff's own
    const staffThird = await run(owner, async (q) => (await one<{ t: string }>(q, "select public.order_link_create($1, $2) as t", [org, third])).t);
    expect((await asService((q) => one<{ p: Record<string, unknown> }>(q, "select public.order_public($1) as p", [staffThird]))).p).toBeTruthy();
    const thirdRow = await asAdmin((q) => one<{ r: string | null; m: string | null }>(q, "select revoked_at as r, made_by as m from app.order_links where order_id = $1", [third]));
    expect(thirdRow).toEqual({ r: null, m: "staff" });

    // without the module's key the section is null
    await setFeatures(org, { ...FEATURES, orders: false });
    try {
      expect((await page(token3)).orders).toBeNull();
    } finally {
      await setFeatures(org, FEATURES);
    }
  });
});
