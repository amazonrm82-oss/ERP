import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Ticket = { id: string; organization_id: string; subject: string; description: string | null; contact_id: string | null; company_id: string | null; lead_id: string | null; channel: string; opened_via: string; owner_id: string | null };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SIG = "public.portal_ticket_submit(text, text, text, text, text)";

/**
 * TKT-02, portal tickets (owner 31 December 2026, CLAUDE.md hard rule 5's secret-link pattern): the customer opens a support
 * ticket from their portal through ONE service_role function. Subject and text only; 5 tickets per portal in 10 minutes and
 * 20 a day; a honeypot; the ticket opens only on the portal's own customer; the answer names no id or ticket number.
 */
describe("opening a support ticket from the customer portal (TKT-02)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  const FEATURES = { customer_portal: true, tickets: true };

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const setFeatures = (orgId: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify(features)]));
  const contact = (name: string, u: U = owner, orgId = org) =>
    run(u, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [orgId, name, u.id])).id);
  const company = (name: string) =>
    run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);
  const portalToken = (where: { contact?: string; company?: string }, orgId = org, u: U = owner) =>
    run(u, async (q) => (await one<{ t: string }>(q, "select public.portal_link_create($1, $2, $3) as t", [orgId, where.contact ?? null, where.company ?? null])).t);
  const submit = (token: string, subject: string | null, body: string | null, honeypot: string | null = null, ip: string | null = null) =>
    asService(async (q) => (await one<{ a: Answer }>(q, "select public.portal_ticket_submit($1, $2, $3, $4, $5) as a", [token, ip, subject, body, honeypot])).a);
  const submitError = (token: string) => pgError(asService((q) => q("select public.portal_ticket_submit($1, null, 'נושא', 'טקסט', null)", [token])));
  const ticketsOf = (where: { contact?: string; company?: string }) =>
    asAdmin(async (q) =>
      (
        await q<Ticket>(
          "select id, organization_id, subject, description, contact_id, company_id, lead_id, channel, opened_via, owner_id from public.tickets where contact_id is not distinct from $1 and company_id is not distinct from $2 order by number",
          [where.contact ?? null, where.company ?? null],
        )
      ).rows,
    );
  const allTickets = (orgId: string) => asAdmin(async (q) => Number((await one<{ n: string }>(q, "select count(*) as n from public.tickets where organization_id = $1", [orgId])).n));
  const resetWindow = (token: string) =>
    asAdmin((q) =>
      q(
        "update app.portal_ticket_counts c set window_start = now() - interval '11 minutes' from app.portal_links l where l.id = c.link_id and l.token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [token],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("ptk-owner");
    org = await createOrg(owner.id, "עסק הפורטל");
    outsider = await createUser("ptk-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, FEATURES);
    await setFeatures(otherOrg, FEATURES);
  });

  it("is executable by service_role only, and is the one new public function of the portal's write", async () => {
    const rights = await asAdmin(async (q) =>
      one<{ anon: boolean; auth: boolean; pub: boolean; svc: boolean; definer: boolean; path: string[] }>(
        q,
        `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         where p.oid = $1::regprocedure and a.grantee = 0) as pub,
                has_function_privilege('service_role', $1::regprocedure, 'execute') as svc,
                p.prosecdef as definer, p.proconfig as path
           from pg_proc p where p.oid = $1::regprocedure`,
        [SIG],
      ),
    );
    expect(rights).toMatchObject({ anon: false, auth: false, pub: false, svc: true, definer: true });
    expect(rights.path).toContain("search_path=\"\"");
    const token = await portalToken({ contact: await contact("גישה") });
    expect((await pgError(asAnon((q) => q("select public.portal_ticket_submit($1, null, 'א', 'ב', null)", [token])))).code).toBe("42501");
    expect((await pgError(run(owner, (q) => q("select public.portal_ticket_submit($1, null, 'א', 'ב', null)", [token])))).code).toBe("42501");
  });

  it("opens the ticket on the portal's contact: subject and text, channel web, opened from the portal, the contact's owner; the answer names nothing", async () => {
    const c = await contact("רונית");
    const token = await portalToken({ contact: c });
    const answer = await submit(token, "  המדפסת לא עובדת ", "שלום,\nהמדפסת לא מדפיסה.");
    expect(answer).toEqual({ status: "received" });
    expect(JSON.stringify(answer)).not.toMatch(UUID);
    const [t, ...rest] = await ticketsOf({ contact: c });
    expect(rest).toEqual([]);
    expect(t).toMatchObject({
      organization_id: org,
      subject: "המדפסת לא עובדת",
      description: "שלום,\nהמדפסת לא מדפיסה.",
      contact_id: c,
      company_id: null,
      lead_id: null,
      channel: "web",
      opened_via: "portal",
      owner_id: owner.id,
    });
    // the portal lists it among the customer's tickets
    const page = await asService(async (q) => (await one<{ p: { tickets: { items: Array<{ subject: string }> }; ticket_form: boolean } }>(q, "select public.portal_public($1, null) as p", [token])).p);
    expect(page.ticket_form).toBe(true);
    expect(page.tickets.items.map((i) => i.subject)).toContain("המדפסת לא עובדת");
  });

  it("opens a company portal's ticket on the company only", async () => {
    const co = await company("חברת הפורטל");
    const token = await portalToken({ company: co });
    expect(await submit(token, "חשבונית", "נא לשלוח שוב")).toEqual({ status: "received" });
    const tickets = await ticketsOf({ company: co });
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ company_id: co, contact_id: null, opened_via: "portal" });
  });

  it("cleans control, bidi and invisible characters and judges the lengths after cleaning; an invalid answer stores nothing", async () => {
    const c = await contact("ניקוי");
    const token = await portalToken({ contact: c });
    const rlo = String.fromCodePoint(0x202e);
    const zw = String.fromCodePoint(0x200b);
    expect(await submit(token, `נושא${rlo}\tחדש${zw}`, `שורה${String.fromCodePoint(7)} אחת\r\nשורה שתיים`)).toEqual({ status: "received" });
    const [t] = await ticketsOf({ contact: c });
    expect(t.subject).toBe("נושא חדש");
    expect(t.description).toBe("שורה אחת\nשורה שתיים");
    for (const [subject, body, field] of [
      ["", "טקסט", "subject"],
      [`${zw}${rlo}  `, "טקסט", "subject"],
      ["א".repeat(121), "טקסט", "subject"],
      ["נושא", "", "body"],
      ["נושא", "ב".repeat(2001), "body"],
      [null, "טקסט", "subject"],
    ] as const) {
      expect(await submit(token, subject, body)).toEqual({ status: "invalid", field });
    }
    expect(await submit(token, "א".repeat(120), "ב".repeat(2000))).toEqual({ status: "received" });
    expect(await ticketsOf({ contact: c })).toHaveLength(2);
  });

  it("answers a filled honeypot like a success and stores nothing (not counted either)", async () => {
    const c = await contact("מלכודת");
    const token = await portalToken({ contact: c });
    for (let i = 0; i < 7; i++) {
      expect(await submit(token, "ספאם", "קנו עכשיו", "http://spam.example")).toEqual({ status: "received" });
    }
    expect(await ticketsOf({ contact: c })).toEqual([]);
    // the honeypot was never counted: five real ones still open
    for (let i = 0; i < 5; i++) expect(await submit(token, `פנייה ${i}`, "טקסט")).toEqual({ status: "received" });
  });

  it("limits a portal to 5 tickets in 10 minutes and 20 a day", async () => {
    const c = await contact("מגבלות");
    const token = await portalToken({ contact: c });
    for (let i = 0; i < 5; i++) expect(await submit(token, `פנייה ${i}`, "טקסט")).toEqual({ status: "received" });
    expect(await submit(token, "השישית", "טקסט")).toEqual({ rate_limited: true });
    expect(await ticketsOf({ contact: c })).toHaveLength(5);
    // a new 10-minute window: up to 20 in the business's day
    for (let w = 0; w < 3; w++) {
      await resetWindow(token);
      for (let i = 0; i < 5; i++) expect(await submit(token, `חלון ${w} פנייה ${i}`, "טקסט")).toEqual({ status: "received" });
    }
    await resetWindow(token);
    expect(await submit(token, "העשרים ואחת", "טקסט")).toEqual({ rate_limited: true });
    expect(await ticketsOf({ contact: c })).toHaveLength(20);
    // the counters belong to this link only: another portal of the business still opens
    const other = await portalToken({ contact: await contact("אחר") });
    expect(await submit(other, "פנייה", "טקסט")).toEqual({ status: "received" });
  });

  it("answers 'not found' for an unknown or revoked token, closed public pages, a missing key and a binned customer", async () => {
    expect((await submitError("x".repeat(64))).code).toBe("P0002");
    expect((await submitError("short")).code).toBe("P0002");

    const revoked = await contact("בוטל");
    const revokedToken = await portalToken({ contact: revoked });
    await run(owner, (q) => q("select public.portal_link_revoke($1, $2, null)", [org, revoked]));
    expect((await submitError(revokedToken)).code).toBe("P0002");

    const binned = await contact("בסל");
    const binnedToken = await portalToken({ contact: binned });
    await run(owner, (q) => q("update public.contacts set deleted_at = now() where organization_id = $1 and id = $2", [org, binned]));
    expect((await submitError(binnedToken)).code).toBe("P0002");

    const keyed = await contact("מפתח");
    const keyedToken = await portalToken({ contact: keyed });
    await setFeatures(org, { customer_portal: true, tickets: false });
    expect((await submitError(keyedToken)).code).toBe("P0002");
    await setFeatures(org, { customer_portal: false, tickets: true });
    expect((await submitError(keyedToken)).code).toBe("P0002");
    await setFeatures(org, FEATURES);

    const closedOwner = await createUser("ptk-closed");
    const closedOrg = await createOrg(closedOwner.id, "עסק סגור");
    await setFeatures(closedOrg, FEATURES);
    const closedToken = await portalToken({ contact: await contact("סגור", closedOwner, closedOrg) }, closedOrg, closedOwner);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [closedOrg]));
    expect((await submitError(closedToken)).code).toBe("P0002");

    for (const id of [revoked, binned, keyed]) expect(await ticketsOf({ contact: id })).toEqual([]);
    expect(await allTickets(closedOrg)).toBe(0);
  });

  it("a business that cannot write answers 'unavailable' and the page hides the form", async () => {
    const roOwner = await createUser("ptk-ro");
    const roOrg = await createOrg(roOwner.id, "עסק לקריאה בלבד");
    await setFeatures(roOrg, FEATURES);
    const token = await portalToken({ contact: await contact("קריאה", roOwner, roOrg) }, roOrg, roOwner);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [roOrg]));
    expect(await submit(token, "נושא", "טקסט")).toEqual({ status: "unavailable" });
    const page = await asService(async (q) => (await one<{ p: { ticket_form: boolean } }>(q, "select public.portal_public($1, null) as p", [token])).p);
    expect(page.ticket_form).toBe(false);
    expect(await allTickets(roOrg)).toBe(0);
  });

  it("never opens a ticket in another business or on another record", async () => {
    const before = await allTickets(otherOrg);
    const mine = await contact("שלי");
    const token = await portalToken({ contact: mine });
    const theirs = await contact("שלהם", outsider, otherOrg);
    const theirToken = await portalToken({ contact: theirs }, otherOrg, outsider);
    expect(await submit(token, "פנייה", "טקסט")).toEqual({ status: "received" });
    expect(await allTickets(otherOrg)).toBe(before);
    expect(await ticketsOf({ contact: theirs })).toEqual([]);
    expect(await submit(theirToken, "פנייה שלהם", "טקסט")).toEqual({ status: "received" });
    const [t] = await ticketsOf({ contact: theirs });
    expect(t).toMatchObject({ organization_id: otherOrg, contact_id: theirs, owner_id: outsider.id });
    expect(await ticketsOf({ contact: mine })).toHaveLength(1);
  });

  it("counts in the page's per-sender limit (keyed IP hash, scoped per link): over it the answer is rate_limited", async () => {
    const token = await portalToken({ contact: await contact("שולח") });
    const hash = "a".repeat(64);
    for (let i = 0; i < 60; i++) await asService((q) => q("select public.portal_public($1, $2)", [token, hash]));
    expect(await submit(token, "נושא", "טקסט", null, hash)).toEqual({ rate_limited: true });
    // another sender still opens
    expect(await submit(token, "נושא", "טקסט", null, "b".repeat(64))).toEqual({ status: "received" });
  });

  it("only the server marks a ticket as opened from the portal", async () => {
    const c = await contact("ידני");
    const t = await run(owner, async (q) => {
      await q("select set_config('app.ticket_auto', 'portal:' || $1::text, true)", [c]);
      return one<{ opened_via: string }>(q, "insert into public.tickets (organization_id, subject, contact_id) values ($1, 'ידנית', $2) returning opened_via", [org, c]);
    });
    expect(t.opened_via).toBe("manual");
  });
});
