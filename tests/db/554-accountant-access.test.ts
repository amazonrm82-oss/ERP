import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHash } from "node:crypto";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Json = Record<string, unknown>;

/**
 * CHN-03: the accountant's account. Not a membership and not a role: one grant per business (public.accountant_access), made
 * by the owner only, accepted by the person the email names with two-step verification, and read only through definer
 * functions that check the live grant, aal2, the business's state and the plan key on every call. They answer documents,
 * payments and the BAL-01 ledger, never a lead, a deal's details, a task or a note, and log every read.
 */
describe("accountant's account (CHN-03)", () => {
  let owner: U, admin: U, member: U, accountant: U, stranger: U, otherOwner: U;
  let org: string, otherOrg: string;
  let pipelineId: string, stageId: string;
  let companyId: string, contactId: string, soloContactId: string, dealId: string, leadId: string;
  let grantId: string;
  let n = 0;
  const FEATURES = { documents: true, payments: true, balances: true, accountant_access: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const aal2 = <T>(u: U, fn: (q: Query) => Promise<T>) => asMfaUser(u.id, fn);
  const call = (u: U, sql: string, params: unknown[], mfa = true) =>
    (mfa ? aal2 : (x: U, fn: (q: Query) => Promise<Json>) => asUser(x.id, fn))(u, async (q) => (await one<{ r: Json }>(q, sql, params)).r);
  const docs = (u: U, o = org, mfa = true, exp = false) =>
    call(u, "select public.accountant_documents($1, '2026-01-01', '2026-12-31', 500, $2) as r", [o, exp], mfa);
  const pays = (u: U, o = org, mfa = true, exp = false) =>
    call(u, "select public.accountant_payments($1, '2026-01-01', '2026-12-31', 500, $2) as r", [o, exp], mfa);

  async function seedMoney(o: string, ownerId: string, tag: string) {
    const pipe = await asAdmin((q) =>
      one<{ p: string; s: string }>(
        q,
        "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1",
        [o],
      ),
    );
    return asUser(ownerId, async (q) => {
      const company = (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, tax_id, owner_id) values ($1, $2, '514123454', $3) returning id", [o, `חברה ${tag}`, ownerId])).id;
      const contact = (
        await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id, phone, email, owner_id) values ($1, $2, $3, '050-1234567', 'secret@example.test', $4) returning id", [o, `איש ${tag}`, company, ownerId])
      ).id;
      const solo = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, billing_name, billing_tax_id, owner_id) values ($1, $2, $3, '000000018', $4) returning id", [o, `יחיד ${tag}`, `חיוב ${tag}`, ownerId])).id;
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, company_id, owner_id) values ($1, $2, $3, $4, $5, $6, $7) returning id", [o, `עסקה סודית ${tag}`, pipe.p, pipe.s, contact, company, ownerId])
      ).id;
      const lead = (await one<{ id: string }>(q, "insert into public.leads (organization_id, full_name, phone, owner_id, status_id) values ($1, $2, '052-7654321', $3, (select id from public.lead_statuses where organization_id = $1 and is_default)) returning id", [o, `ליד ${tag}`, ownerId])).id;
      await q("insert into public.tasks (organization_id, title, deal_id, owner_id) values ($1, $2, $3, $4)", [o, `משימה סודית ${tag}`, deal, ownerId]);
      const invoice = (
        await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, deal_id, contact_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, $3, 'tax_invoice', $4, '2026-03-01', 11700) returning id", [o, deal, contact, `AC-${tag}-${++n}`])
      ).id;
      await q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, 'tax_invoice', $3, '2026-04-01', 5000)", [o, solo, `AC-${tag}-${++n}`]);
      const payment = (await one<{ id: string }>(q, "insert into public.payments (organization_id, deal_id, contact_id, amount_agorot, paid_on, method, reference, note) values ($1, $2, $3, 7000, '2026-03-05', 'transfer', 'REF-1', 'הערה סודית') returning id", [o, deal, contact])).id;
      await q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, 6000)", [o, payment, invoice]);
      await q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, refunded_on, method, reference) values ($1, $2, 1000, '2026-03-06', 'transfer', 'RFND-1')", [o, payment]);
      return { company, contact, solo, deal, lead, pipe };
    });
  }

  beforeAll(async () => {
    owner = await createUser("ac-owner");
    org = await createOrg(owner.id, "עסק רואה החשבון");
    admin = await addMember(org, owner.id, "admin", "ac-admin");
    member = await addMember(org, owner.id, "member", "ac-member");
    accountant = await createUser("ac-accountant");
    stranger = await createUser("ac-stranger");
    otherOwner = await createUser("ac-other");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1)", [[org, otherOrg], JSON.stringify(FEATURES)]));
    const seeded = await seedMoney(org, owner.id, "א");
    ({ company: companyId, contact: contactId, solo: soloContactId, deal: dealId, lead: leadId } = seeded);
    pipelineId = seeded.pipe.p;
    stageId = seeded.pipe.s;
    await seedMoney(otherOrg, otherOwner.id, "ב");
  });

  it("only the business's owner invites; one live grant per business; the plan key and the email are judged", async () => {
    for (const u of [admin, member, accountant]) {
      expect((await pgError(asUser(u.id, (q) => q("select public.accountant_access_invite($1, $2)", [org, accountant.email])))).code, u.email).toBe("42501");
    }
    expect((await pgError(asUser(owner.id, (q) => q("select public.accountant_access_invite($1, 'not-an-email')", [org])))).hint).toBe("accountant:email");
    expect((await pgError(asUser(owner.id, (q) => q("select public.accountant_access_invite($1, $2)", [org, owner.email])))).hint).toBe("accountant:self");
    // an active member of the business (any role) is not its accountant
    for (const u of [admin, member]) {
      expect((await pgError(asUser(owner.id, (q) => q("select public.accountant_access_invite($1, $2)", [org, u.email])))).hint, u.email).toBe("accountant:member");
    }
    // the free plan (no key) refuses
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"accountant_access\": false}' where organization_id = $1", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("select public.accountant_access_invite($1, $2)", [org, accountant.email])))).hint).toBe("feature:accountant_access");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));

    grantId = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, ` ${accountant.email.toUpperCase()} `])).id);
    expect(await asAdmin((q) => one<{ email: string }>(q, "select email from public.accountant_access where id = $1", [grantId]))).toEqual({ email: accountant.email });
    expect((await pgError(asUser(owner.id, (q) => q("select public.accountant_access_invite($1, $2)", [org, stranger.email])))).hint).toBe("accountant:exists");
    // no client write of any kind
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.accountant_access (organization_id, email) values ($1, 'x@example.test')", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("update public.accountant_access set email = 'x@example.test' where id = $1", [grantId])))).code).toBe("42501");
    // the invitation was audited
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'accountant_access' and action = 'insert'", [org]))).toBe(1);
  });

  it("the invitation is answered only by the email's own account, and accepting needs two-step verification", async () => {
    const home = (u: U) => asUser(u.id, async (q) => (await one<{ r: { invitations: { id: string }[]; businesses: unknown[] } }>(q, "select public.accountant_home() as r")).r);
    expect((await home(accountant)).invitations.map((i) => i.id)).toEqual([grantId]);
    expect((await home(stranger)).invitations).toEqual([]);
    // an account whose address is not confirmed neither sees nor answers the invitation
    await asAdmin((q) => q("update auth.users set email_confirmed_at = null where id = $1", [accountant.id]));
    expect((await home(accountant)).invitations).toEqual([]);
    expect((await pgError(asMfaUser(accountant.id, (q) => q("select public.accountant_access_answer($1, true)", [grantId])))).hint).toBe("accountant:invitation");
    expect((await pgError(asUser(accountant.id, (q) => q("select public.accountant_access_answer($1, false)", [grantId])))).hint).toBe("accountant:invitation");
    await asAdmin((q) => q("update auth.users set email_confirmed_at = now() where id = $1", [accountant.id]));
    expect((await pgError(asMfaUser(stranger.id, (q) => q("select public.accountant_access_answer($1, true)", [grantId])))).hint).toBe("accountant:invitation");
    expect((await pgError(asUser(accountant.id, (q) => q("select public.accountant_access_answer($1, true)", [grantId])))).hint).toBe("accountant:mfa");
    // no grant yet: nothing
    expect(await docs(accountant)).toEqual({ allowed: false, reason: "none" });
    await asMfaUser(accountant.id, (q) => q("select public.accountant_access_answer($1, true)", [grantId]));
    expect((await home(accountant)).businesses).toHaveLength(1);
    // the owner sees which account accepted
    expect(await asUser(owner.id, async (q) => (await one<{ accepted_email: string; accepted_name: string }>(q, "select accepted_email, accepted_name from public.accountant_access where id = $1", [grantId])))).toEqual({
      accepted_email: accountant.email,
      accepted_name: "ac-accountant",
    });
    // the accountant reads their own row; a member does not; owners and admins do
    expect(await asUser(accountant.id, (q) => count(q, "select 1 from public.accountant_access where organization_id = $1", [org]))).toBe(1);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.accountant_access where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(admin.id, (q) => count(q, "select 1 from public.accountant_access where organization_id = $1", [org]))).toBe(1);
    // the accountant is not a member: no row of the business is readable to them directly
    for (const table of ["accounting_documents", "payments", "contacts", "companies", "deals", "leads", "tasks"]) {
      expect(await asMfaUser(accountant.id, (q) => count(q, `select 1 from public.${table} where organization_id = $1`, [org])), table).toBe(0);
    }
  });

  it("an aal1 session is refused; another business answers nothing", async () => {
    expect(await docs(accountant, org, false)).toEqual({ allowed: false, reason: "mfa" });
    expect(await pays(accountant, org, false)).toEqual({ allowed: false, reason: "mfa" });
    expect(await docs(accountant, otherOrg)).toEqual({ allowed: false, reason: "none" });
    expect(await pays(accountant, otherOrg)).toEqual({ allowed: false, reason: "none" });
    expect(await call(accountant, "select public.accountant_customers($1) as r", [otherOrg])).toEqual({ allowed: false, reason: "none" });
    const otherCompany = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.companies where organization_id = $1", [otherOrg])).id);
    expect(await call(accountant, "select public.accountant_ledger($1, null, $2, '2026-01-01', '2026-12-31') as r", [otherOrg, otherCompany])).toEqual({ allowed: false, reason: "none" });
    // the other business's customer through this business's grant: not found
    expect(await call(accountant, "select public.accountant_ledger($1, null, $2, '2026-01-01', '2026-12-31') as r", [org, otherCompany])).toEqual({ allowed: true, found: false });
    // a member of the business has no grant either
    expect(await docs(member)).toEqual({ allowed: false, reason: "none" });
  });

  it("documents and payments: this business's only, accounting facts only, every read logged", async () => {
    const before = await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'accountant_view'", [org]));
    const d = (await docs(accountant)) as { allowed: boolean; documents: Json[] };
    expect(d.allowed).toBe(true);
    expect(d.documents).toHaveLength(2);
    expect(d.documents[0]).toMatchObject({ type: "tax_invoice", amount: 5000, customer: { kind: "contact", name: "חיוב א", tax_id: "000000018" } });
    // owner (830) ב: the contact's empty billing fields take its live company's (no billing name there: the contact's name)
    expect(d.documents[1]).toMatchObject({ type: "tax_invoice", amount: 11700, state: "partial", balance: 5700, customer: { kind: "contact", name: "איש א", tax_id: "514123454" } });
    const p = (await pays(accountant)) as { payments: Json[] };
    expect(p.payments).toHaveLength(1);
    expect(p.payments[0]).toMatchObject({ amount: 7000, refunded: 1000, customer: { kind: "contact", name: "איש א" } });
    // RVW-231: no free text a rep typed: a payment's or refund's reference, a cancel or credit reason
    for (const key of ["reference", "cancel_reason"]) expect(p.payments[0], key).not.toHaveProperty(key);
    for (const key of ["cancel_reason", "credit_reason"]) expect(d.documents[0], key).not.toHaveProperty(key);
    expect((p.payments[0].allocations as Json[])[0]).toMatchObject({ document_type: "tax_invoice", amount: 6000 });
    // no lead, deal detail, task, note, phone or email in any answer
    const detail = await call(accountant, "select public.accountant_document($1, $2) as r", [org, (d.documents[1] as { id: string }).id]);
    const customers = await call(accountant, "select public.accountant_customers($1) as r", [org]);
    const all = JSON.stringify([d, p, detail, customers]);
    for (const secret of ["עסקה סודית", "משימה סודית", "ליד א", "050-1234567", "052-7654321", "secret@example.test", "הערה סודית", "REF-1", "RFND-1", dealId, leadId, pipelineId, stageId]) {
      expect(all, secret).not.toContain(secret);
    }
    expect(detail).toMatchObject({ allowed: true, found: true, allocations: [{ amount: 6000 }] });
    expect(customers).toMatchObject({ allowed: true, more: false });
    // the whole answer, in name order (the ranking reads joined names; each customer is built as accountant_customer gives it)
    expect((customers as { customers: Json[] }).customers).toEqual([
      { kind: "company", id: companyId, name: "חברה א", tax_id: "514123454" },
      { kind: "contact", id: soloContactId, name: "חיוב א", tax_id: "000000018" },
    ]);
    // four reads, four entries (documents, payments, the document, the customers), ids and counts only
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'accountant_view'", [org]))).toBe(before + 4);
    const entry = await asAdmin((q) => one<{ actor_id: string; changes: Json }>(q, "select actor_id, changes from public.audit_log where organization_id = $1 and action = 'accountant_view' and changes ->> 'list' = 'documents' order by id desc limit 1", [org]));
    expect(entry).toEqual({ actor_id: accountant.id, changes: { list: "documents", from: "2026-01-01", to: "2026-12-31", rows: 2 } });
    // the grant's last use
    expect(await asAdmin((q) => one<{ used: boolean }>(q, "select last_used_at is not null as used from public.accountant_access where id = $1", [grantId]))).toEqual({ used: true });
  });

  it("an export is logged as one", async () => {
    await docs(accountant, org, true, true);
    await pays(accountant, org, true, true);
    await call(accountant, "select public.accountant_ledger($1, null, $2, '2026-01-01', '2026-12-31', true) as r", [org, companyId]);
    const lists = await asAdmin(async (q) => (await q<{ list: string }>("select changes ->> 'list' as list from public.audit_log where organization_id = $1 and action = 'accountant_export' order by id", [org])).rows.map((r) => r.list));
    expect(lists).toEqual(["documents", "payments", "ledger"]);
  });

  it("the ledger equals the owner's for the same customer (the company, and a contact of it), and the copy stays verbatim", async () => {
    for (const where of [{ contact: null, company: companyId }, { contact: contactId, company: null }, { contact: soloContactId, company: null }]) {
      const theirs = (await call(accountant, "select public.accountant_ledger($1, $2, $3, '2026-01-01', '2026-12-31') as r", [org, where.contact, where.company])) as Json;
      const owners = await asUser(owner.id, async (q) => (await one<{ r: Json }>(q, "select public.customer_ledger($1, $2, $3, '2026-01-01', '2026-12-31') as r", [org, where.contact, where.company])).r);
      expect(owners.partial).toBe(false);
      const { found, customer, ...ledger } = theirs;
      expect(found).toBe(true);
      expect(customer).toBeTruthy();
      // RVW-231: a payment line's label (its reference, text a rep typed) is left out; everything else equals the owner's
      const lines = (ledger.lines ?? []) as Json[];
      if (where.contact !== soloContactId) expect(lines.some((l) => l.kind === "payment")).toBe(true);
      for (const l of lines) if (l.kind === "payment") expect(l.label).toBeNull();
      const ownerLines = ((owners.lines ?? []) as Json[]).map((l) => (l.kind === "payment" ? { ...l, label: null } : l));
      if (where.contact !== soloContactId) expect((owners.lines as Json[]).some((l) => l.kind === "payment" && l.label === "REF-1")).toBe(true);
      expect(ledger).toEqual({ ...owners, lines: ownerLines });
      expect(JSON.stringify(ledger)).not.toContain("REF-1");
    }
    // app.accountant_ledger_full holds public.customer_ledger's full branch, verbatim
    const src = await asAdmin((q) =>
      one<{ ledger: string; copy: string }>(
        q,
        "select (select prosrc from pg_proc where oid = 'public.customer_ledger(uuid, uuid, uuid, date, date)'::regprocedure) as ledger, (select prosrc from pg_proc where oid = 'app.accountant_ledger_full(uuid, uuid, uuid, date, date)'::regprocedure) as copy",
      ),
    );
    const start = src.ledger.lastIndexOf("\n  with origin_companies as (");
    const end = src.ledger.lastIndexOf("  ) into v_out;");
    expect(start).toBeGreaterThan(0);
    const block = src.ledger.slice(start + 1, end + "  ) into v_out;".length);
    const copy = src.copy.slice(src.copy.indexOf("-- accountant-ledger: begin"), src.copy.indexOf("-- accountant-ledger: end"));
    expect(copy).toContain(block);
    expect(copy.replace(/^-- accountant-ledger: begin[^\n]*\n/, "").trim()).toBe(block.trim());
  });

  it("a business that loses the plan key, or is deleted, answers nothing; suspended, cancelled or waiting for deletion stays readable", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"accountant_access\": false}' where organization_id = $1", [org]));
    expect(await docs(accountant)).toEqual({ allowed: false, reason: "plan" });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"payments\": false}' where organization_id = $1", [org]));
    expect(await pays(accountant)).toEqual({ allowed: false, reason: "plan" });
    expect((await docs(accountant)).allowed).toBe(true);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    // owner (831) א: like the owner, the accountant keeps reading a suspended or cancelled business (reading is all it has)
    for (const status of ["suspended", "cancelled", "read_only"]) {
      await asAdmin((q) => q("update public.organizations set status = $2 where id = $1", [org, status]));
      expect((await docs(accountant)).allowed, status).toBe(true);
      expect(((await asUser(accountant.id, async (q) => (await one<{ r: { businesses: Json[] } }>(q, "select public.accountant_home() as r")).r)).businesses[0] as Json).reason, status).toBeNull();
    }
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    // a business deleted (soft) ends it; the purge removes the grant with the business
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [org]));
    expect(await docs(accountant)).toEqual({ allowed: false, reason: "closed" });
    expect((await asUser(accountant.id, async (q) => (await one<{ r: { businesses: Json[] } }>(q, "select public.accountant_home() as r")).r)).businesses).toEqual([]);
    await asAdmin((q) => q("update public.organizations set deleted_at = null where id = $1", [org]));
    expect((await docs(accountant)).allowed).toBe(true);
  });

  it("owner (828) ב: a document's file through a one-time ticket and the one service_role function; every download logged", async () => {
    const fileOf = async (o: string, by: string, docId: string | null, extra: Json = {}) =>
      asAdmin(async (q) => {
        const id = (await one<{ id: string }>(q, "select gen_random_uuid() as id")).id;
        await q(
          `insert into public.files (id, organization_id, accounting_document_id, contact_id, name, mime_type, size_bytes, storage_path, uploaded_by)
           values ($1::uuid, $2::uuid, $3, $4, 'invoice.pdf', 'application/pdf', 10, $2::text || '/' || $1::text, $5)`,
          [id, o, docId, (extra.contact_id as string | undefined) ?? null, by],
        );
        return id;
      });
    const docId = (d: string) => asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.accounting_documents where organization_id = $1 and number like 'AC-%' and contact_id = $2 limit 1", [d === "org" ? org : otherOrg, d === "org" ? contactId : (await one<{ id: string }>(q, "select id from public.contacts where organization_id = $1 and company_id is not null limit 1", [otherOrg])).id])).id);
    const myDoc = await docId("org");
    const theirDoc = await docId("other");
    let mine: string, theirs: string, plain: string;
    try {
      mine = await fileOf(org, owner.id, myDoc);
      theirs = await fileOf(otherOrg, otherOwner.id, theirDoc);
      plain = await fileOf(org, owner.id, null, { contact_id: contactId });
    } catch (e) {
      throw new Error(`file insert: ${String(e)}`);
    }
    const ticket = (u: U, o: string, f: string, mfa = true) => call(u, "select public.accountant_file_ticket($1, $2) as r", [o, f], mfa);
    const take = (t: unknown, u: U) => asService(async (q) => (await one<{ r: Json | null }>(q, "select public.accountant_file($1, $2) as r", [t, u.id])).r);

    // refused: aal1, another business's file, a file not of a document, no grant
    expect(await ticket(accountant, org, mine, false)).toEqual({ allowed: false, reason: "mfa" });
    expect(await ticket(accountant, otherOrg, theirs)).toEqual({ allowed: false, reason: "none" });
    expect(await ticket(accountant, org, theirs)).toEqual({ allowed: true, found: false });
    expect(await ticket(accountant, org, plain)).toEqual({ allowed: true, found: false });
    expect(await ticket(member, org, mine)).toEqual({ allowed: false, reason: "none" });
    // an unconfirmed upload is not served
    await asAdmin((q) => q("update public.files set unconfirmed_since = now() where id = $1", [mine]));
    expect(await ticket(accountant, org, mine)).toEqual({ allowed: true, found: false });
    await asAdmin((q) => q("update public.files set unconfirmed_since = null where id = $1", [mine]));

    // a ticket: only its SHA-256 is kept; taken once, by that person only; only the path, name, type and SHA-256 come back
    const t = (await ticket(accountant, org, mine)) as { ticket: string };
    expect(t.ticket).toMatch(/^[0-9a-f]{64}$/);
    const kept = await asAdmin((q) => one<{ token_sha256: string }>(q, "select token_sha256 from app.accountant_file_tickets where user_id = $1", [accountant.id]));
    expect(kept.token_sha256).toBe(createHash("sha256").update(t.ticket, "utf8").digest("hex"));
    expect(await take(t.ticket, stranger)).toBeNull();
    const before = await asAdmin((q) => count(q, "select 1 from public.record_views where organization_id = $1 and user_id = $2 and kind = 'file'", [org, accountant.id]));
    expect(await take(t.ticket, accountant)).toEqual({ path: `${org}/${mine}`, name: "invoice.pdf", mime_type: "application/pdf", sha256: null });
    expect(await take(t.ticket, accountant)).toBeNull();
    // logged as a view of the document's customer (contact), and shown in the privacy officer's access log
    expect(await asAdmin((q) => one<{ n: number; t: string; id: string }>(q, "select views::int as n, entity_type as t, entity_id::text as id from public.record_views where organization_id = $1 and user_id = $2 and kind = 'file'", [org, accountant.id]))).toEqual({ n: before + 1, t: "contact", id: contactId });
    const log = await asUser(owner.id, async (q) => (await one<{ r: { items: Json[] } }>(q, "select public.personal_data_access_log($1, now() - interval '1 hour', now() + interval '1 minute') as r", [org])).r);
    expect(log.items.some((i) => i.action === "file" && i.user_id === accountant.id && i.entity_id === contactId)).toBe(true);
    // and the accountant's reads and exports are there too (finding 4)
    expect(log.items.some((i) => i.action === "accountant_view" && i.kind === "view" && i.user_id === accountant.id)).toBe(true);
    expect(log.items.some((i) => i.action === "accountant_export" && i.kind === "export" && i.user_id === accountant.id)).toBe(true);
    const views = await asUser(owner.id, async (q) => (await one<{ r: { items: Json[] } }>(q, "select public.personal_data_access_log($1, now() - interval '1 hour', now() + interval '1 minute', null, null, 'export') as r", [org])).r);
    expect(views.items.every((i) => i.kind === "export")).toBe(true);
    expect(views.items.some((i) => i.action === "accountant_export")).toBe(true);

    // an expired ticket, a revoked grant, the plan key off: nothing
    const t2 = (await ticket(accountant, org, mine)) as { ticket: string };
    await asAdmin((q) => q("update app.accountant_file_tickets set expires_at = now() - interval '1 second' where user_id = $1", [accountant.id]));
    expect(await take(t2.ticket, accountant)).toBeNull();
    const t3 = (await ticket(accountant, org, mine)) as { ticket: string };
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"documents\": false}' where organization_id = $1", [org]));
    expect(await take(t3.ticket, accountant)).toBeNull();
    expect(await ticket(accountant, org, mine)).toEqual({ allowed: false, reason: "plan" });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    // only service_role takes a ticket; the ticket function is the person's own
    expect((await pgError(asUser(accountant.id, (q) => q("select public.accountant_file($1, $2)", ["a".repeat(64), accountant.id])))).code).toBe("42501");
    // the detail page lists the file by id
    const detail = (await call(accountant, "select public.accountant_document($1, $2) as r", [org, myDoc])) as { files: Json[] };
    expect(detail.files.map((f) => f.id)).toEqual([mine]);
  });

  it("owner (829) ב: the invitation email through the queue (ids only), under the member invitations' caps; the composer judges again", async () => {
    const seen = (on: boolean) => asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = case when $1 then now() else null end where kind = 'accountant.invite'", [on]));
    const okPayload = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('accountant.invite', $1) as ok", [JSON.stringify(payload)])).ok);
    const a = "11111111-2222-4333-8444-555555555555";
    expect(await okPayload({ access_id: a, requested_by: a })).toBe(true);
    expect(await okPayload({ access_id: a })).toBe(false);
    expect(await okPayload({ access_id: a, requested_by: a, email: "x@example.test" })).toBe(false);
    expect(await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k)).toContain("accountant.invite");

    const io = await createUser("ac-io");
    const ioOrg = await createOrg(io.id, "עסק המייל");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [ioOrg, JSON.stringify(FEATURES)]));
    const jobsOf = (id: string) => asAdmin(async (q) => (await q<{ payload: Json; status: string }>("select payload, status from app.jobs where kind = 'accountant.invite' and payload ->> 'access_id' = $1", [id])).rows);
    try {
      // no worker asks for the kind: the invitation is made, no email queued, the screen says "none"
      await seen(false);
      const quiet = await createUser("ac-quiet");
      const qid = await asUser(io.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [ioOrg, quiet.email])).id);
      expect(await jobsOf(qid)).toEqual([]);
      expect(await asUser(io.id, async (q) => (await one<{ r: Json[] }>(q, "select public.accountant_invite_email_status($1) as r", [ioOrg])).r)).toMatchObject([{ access_id: qid, state: "none" }]);
      expect(await asUser(io.id, async (q) => (await one<{ r: Json }>(q, "select public.accountant_access_email($1, $2) as r", [ioOrg, qid])).r)).toEqual({ ok: false, reason: "unavailable" });
      await asUser(io.id, (q) => q("select public.accountant_access_revoke($1, $2)", [ioOrg, qid]));

      // a worker asks: invite queues one job with ids only
      await seen(true);
      const acc = await createUser("ac-mail");
      const id = await asUser(io.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [ioOrg, acc.email])).id);
      const jobs = await jobsOf(id);
      expect(jobs).toHaveLength(1);
      expect(jobs[0].payload).toEqual({ access_id: id, requested_by: io.id });
      expect(await asUser(io.id, async (q) => (await one<{ r: Json[] }>(q, "select public.accountant_invite_email_status($1) as r", [ioOrg])).r)).toMatchObject([{ access_id: id, state: "waiting" }]);
      // only the owner sends again; 3 to the address a day (the invite's own counts), then "rate"
      expect((await pgError(asUser(stranger.id, (q) => q("select public.accountant_access_email($1, $2)", [ioOrg, id])))).code).toBe("42501");
      expect(await asUser(io.id, async (q) => (await one<{ r: Json }>(q, "select public.accountant_access_email($1, $2) as r", [ioOrg, id])).r)).toEqual({ ok: true });
      expect(await asUser(io.id, async (q) => (await one<{ r: Json }>(q, "select public.accountant_access_email($1, $2) as r", [ioOrg, id])).r)).toEqual({ ok: true });
      expect(await asUser(io.id, async (q) => (await one<{ r: Json }>(q, "select public.accountant_access_email($1, $2) as r", [ioOrg, id])).r)).toEqual({ ok: false, reason: "rate" });
      expect(await jobsOf(id)).toHaveLength(3);

      // the composer on the live lease: the address, the business and the end; nothing else
      const claimed = await asService(async (q) => (await one<{ r: Array<{ id: string; lease: string; payload: Json }> }>(q, "select public.claim_jobs(array['accountant.invite'], 100) as r")).r);
      const job = claimed.find((r) => r.payload.access_id === id)!;
      expect(job).toBeDefined();
      const compose = (j: { id: string; lease: string }) => asService(async (q) => (await one<{ r: Json }>(q, "select public.accountant_invite_compose($1, $2) as r", [j.id, j.lease])).r);
      expect(await compose({ id: job.id, lease: "00000000-0000-4000-8000-000000000000" })).toEqual({ refused: "stale" });
      const r = await compose(job);
      expect(Object.keys(r).sort()).toEqual(["business_name", "expires_at", "to"]);
      expect(r).toMatchObject({ to: acc.email, business_name: "עסק המייל" });
      // a revoked grant, or an inviter no longer the owner, refuses
      const second = claimed.find((x) => x.payload.access_id === id && x.id !== job.id)!;
      await asUser(io.id, (q) => q("select public.accountant_access_revoke($1, $2)", [ioOrg, id]));
      expect(await compose(second)).toEqual({ refused: "not_pending" });
      // only service_role composes
      expect((await pgError(asUser(io.id, (q) => q("select public.accountant_invite_compose($1, $2)", [job.id, job.lease])))).code).toBe("42501");
    } finally {
      await seen(false);
      await asAdmin((q) => q("update app.jobs set status = 'refused', last_error = 'test', lease_id = null, locked_until = null, finished_at = now() where kind = 'accountant.invite' and status in ('queued', 'running')"));
    }
  });

  it("a revoke ends access at once; a member cannot revoke; the grant goes with the accountant's account", async () => {
    expect((await pgError(asUser(member.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, grantId])))).code).toBe("42501");
    await asUser(admin.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, grantId]));
    expect(await docs(accountant)).toEqual({ allowed: false, reason: "none" });
    expect(await asAdmin((q) => one<{ revoked_reason: string }>(q, "select revoked_reason from public.accountant_access where id = $1", [grantId]))).toEqual({ revoked_reason: "manual" });
    // final
    expect((await pgError(asAdmin((q) => q("update public.accountant_access set revoked_at = null, revoked_by = null, revoked_reason = null where id = $1", [grantId])))).hint).toBe("accountant:fixed");
    // a new grant, accepted, then the accountant's account is removed: the grant goes with it
    const second = await createUser("ac-second");
    const id = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, second.email])).id);
    await asMfaUser(second.id, (q) => q("select public.accountant_access_answer($1, true)", [id]));
    expect((await docs(second)).allowed).toBe(true);
    // the accountant leaves by themself
    await asUser(second.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id]));
    expect(await asAdmin((q) => one<{ revoked_reason: string }>(q, "select revoked_reason from public.accountant_access where id = $1", [id]))).toEqual({ revoked_reason: "left" });
    const third = await createUser("ac-third");
    const id3 = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, third.email])).id);
    await asMfaUser(third.id, (q) => q("select public.accountant_access_answer($1, true)", [id3]));
    await asAdmin((q) => q("delete from auth.users where id = $1", [third.id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [id3]))).toBe(0);
  });

  it("an invitation not accepted in 14 days ends when a new one is made; a declined one ends", async () => {
    const late = await createUser("ac-late");
    const id = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, late.email])).id);
    await asAdmin((q) => q("alter table public.accountant_access disable trigger accountant_access_guard"));
    await asAdmin((q) => q("update public.accountant_access set invite_expires_at = now() - interval '1 minute' where id = $1", [id]));
    await asAdmin((q) => q("alter table public.accountant_access enable trigger accountant_access_guard"));
    expect((await pgError(asMfaUser(late.id, (q) => q("select public.accountant_access_answer($1, true)", [id])))).hint).toBe("accountant:invitation");
    const next = await createUser("ac-next");
    const id2 = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, next.email])).id);
    expect(await asAdmin((q) => one<{ revoked_reason: string }>(q, "select revoked_reason from public.accountant_access where id = $1", [id]))).toEqual({ revoked_reason: "expired" });
    await asUser(next.id, (q) => q("select public.accountant_access_answer($1, false)", [id2]));
    expect(await asAdmin((q) => one<{ revoked_reason: string }>(q, "select revoked_reason from public.accountant_access where id = $1", [id2]))).toEqual({ revoked_reason: "declined" });
  });

  it("RVW-232: an accountant who joins the business as a member loses the grant; a pending invitation to them ends too", async () => {
    const join = async (u: U, role = "viewer") => {
      const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.create_invitation($1, $2, $3) as t", [org, u.email, role])).t);
      await asUser(u.id, (q) => q("select public.accept_invitation($1)", [token]));
    };
    const notices = () => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and type = 'system' and entity_type = 'accountant_access'", [org, owner.id]));
    const before = await notices();
    // an accepted grant
    const acc = await createUser("ac-joins");
    const id = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, acc.email])).id);
    await asMfaUser(acc.id, (q) => q("select public.accountant_access_answer($1, true)", [id]));
    expect((await docs(acc)).allowed).toBe(true);
    await join(acc);
    expect(await asAdmin((q) => one<{ revoked_reason: string; revoked_by: string | null }>(q, "select revoked_reason, revoked_by from public.accountant_access where id = $1", [id]))).toEqual({ revoked_reason: "became_member", revoked_by: null });
    expect(await docs(acc)).toEqual({ allowed: false, reason: "none" });
    expect(await notices()).toBe(before + 1);
    // a pending invitation to the joining person's email
    const pending = await createUser("ac-pending-joins");
    const id2 = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, pending.email])).id);
    await join(pending, "member");
    expect(await asAdmin((q) => one<{ revoked_reason: string }>(q, "select revoked_reason from public.accountant_access where id = $1", [id2]))).toEqual({ revoked_reason: "became_member" });
    expect((await pgError(asMfaUser(pending.id, (q) => q("select public.accountant_access_answer($1, true)", [id2])))).hint).toBe("accountant:invitation");
    // another person joining leaves a live grant alone
    const third = await createUser("ac-stays");
    const id3 = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, third.email])).id);
    await addMember(org, owner.id, "viewer", "ac-other-joins");
    expect(await asAdmin((q) => one<{ revoked: boolean }>(q, "select revoked_at is not null as revoked from public.accountant_access where id = $1", [id3]))).toEqual({ revoked: false });
    await asUser(owner.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id3]));
  });

  it("RVW-232: a member who already held a live grant reads nothing through it; a member cannot accept an invitation", async () => {
    const join = async (u: U) => {
      const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.create_invitation($1, $2, 'viewer') as t", [org, u.email])).t);
      // as a pair made before the trigger existed (no grant is ended)
      await asAdmin((q) => q("alter table public.memberships disable trigger memberships_accountant_access_off"));
      try {
        await asUser(u.id, (q) => q("select public.accept_invitation($1)", [token]));
      } finally {
        await asAdmin((q) => q("alter table public.memberships enable trigger memberships_accountant_access_off"));
      }
    };
    const both = await createUser("ac-both");
    const id = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, both.email])).id);
    await asMfaUser(both.id, (q) => q("select public.accountant_access_answer($1, true)", [id]));
    // item 12: a ticket taken while only the accountant, used after joining, gives nothing (the download judges the rule again)
    const homeOf = (u: U) => asUser(u.id, async (q) => (await one<{ r: { invitations: Json[]; businesses: Json[] } }>(q, "select public.accountant_home() as r")).r);
    const fileId = await asAdmin(async (q) => {
      const fid = (await one<{ id: string }>(q, "select gen_random_uuid() as id")).id;
      const doc = (await one<{ id: string }>(q, "select id from public.accounting_documents where organization_id = $1 and number like 'AC-%' order by number limit 1", [org])).id;
      await q(
        `insert into public.files (id, organization_id, accounting_document_id, name, mime_type, size_bytes, storage_path, uploaded_by)
         values ($1::uuid, $2::uuid, $3, 'joined.pdf', 'application/pdf', 10, $2::text || '/' || $1::text, $4)`,
        [fid, org, doc, owner.id],
      );
      return fid;
    });
    const ticketBefore = (await call(both, "select public.accountant_file_ticket($1, $2) as r", [org, fileId])) as { ticket: string };
    expect(ticketBefore.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect((await homeOf(both)).businesses.map((b) => b.organization_id)).toEqual([org]);
    await join(both);
    expect(await asService(async (q) => (await one<{ r: Json | null }>(q, "select public.accountant_file($1, $2) as r", [ticketBefore.ticket, both.id])).r)).toBeNull();
    // item 12: the home page lists no business through the grant an active member still holds
    expect((await homeOf(both)).businesses).toEqual([]);
    expect((await call(both, "select public.accountant_file_ticket($1, $2) as r", [org, fileId]))).toEqual({ allowed: false, reason: "none" });
    expect(await asAdmin((q) => one<{ revoked: boolean }>(q, "select revoked_at is not null as revoked from public.accountant_access where id = $1", [id]))).toEqual({ revoked: false });
    expect(await docs(both)).toEqual({ allowed: false, reason: "none" });
    expect(await pays(both)).toEqual({ allowed: false, reason: "none" });
    expect(await call(both, "select public.accountant_customers($1) as r", [org])).toEqual({ allowed: false, reason: "none" });
    await asUser(owner.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id]));
    // a pending invitation to someone who became a member meanwhile cannot be accepted
    const later = await createUser("ac-later-member");
    const id2 = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, later.email])).id);
    expect((await homeOf(later)).invitations.map((i) => i.id)).toEqual([id2]);
    await join(later);
    // item 12: an invitation the member cannot accept is not offered on the home page
    expect((await homeOf(later)).invitations).toEqual([]);
    expect((await pgError(asMfaUser(later.id, (q) => q("select public.accountant_access_answer($1, true)", [id2])))).hint).toBe("accountant:is_member");
    await asUser(owner.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id2]));
  });

  // RVW-234: ended grants are removed 13 months after they ended by the hand-pasted delete, with their audit entries erased
  it("RVW-234: the old-rows purge removes ended grants after 13 months and erases their audit entries; a live one stays", async () => {
    const old = await createUser("ac-old");
    const id = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, old.email])).id);
    await asUser(old.id, (q) => q("select public.accountant_access_answer($1, false)", [id]));
    const live = await createUser("ac-live");
    const liveId = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.accountant_access_invite($1, $2) as id", [org, live.email])).id);
    await asAdmin((q) => q("alter table public.accountant_access disable trigger accountant_access_guard"));
    await asAdmin((q) => q("update public.accountant_access set revoked_at = now() - interval '14 months' where id = $1", [id]));
    await asAdmin((q) => q("alter table public.accountant_access enable trigger accountant_access_guard"));
    // (review) the other branches: an invitation nobody answered, its last day 14 months ago (removed, here in another business);
    // a grant that ended 12 months ago (kept), and another business's grant that ended 12 months ago (kept, its audit entries
    // untouched)
    const ins = (o: string, email: string, expires: string) =>
      asAdmin(async (q) => (await one<{ id: string }>(q, `insert into public.accountant_access (organization_id, email, invite_expires_at) values ($1, $2, now() + interval '${expires}') returning id`, [o, email])).id);
    const unanswered = await ins(otherOrg, "ac-unanswered@example.test", "-14 months");
    const recent = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.accountant_access (organization_id, email, revoked_at, revoked_reason) values ($1, 'ac-recent@example.test', now() - interval '12 months', 'declined') returning id", [org])).id);
    const otherLive = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.accountant_access (organization_id, email, revoked_at, revoked_reason) values ($1, 'ac-other-recent@example.test', now() - interval '12 months', 'expired') returning id", [otherOrg])).id);
    const viewsBefore = await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'accountant_access' and action in ('accountant_view', 'accountant_export') and changes <> '{\"erased\": true}'::jsonb"));
    const otherBefore = await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'accountant_access' and entity_id = $2 and changes <> '{\"erased\": true}'::jsonb", [otherOrg, otherLive]));
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [unanswered]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [recent]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [otherLive]))).toBe(1);
    // the accountant's read entries stay as they were; the other business's entries are untouched
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'accountant_access' and action in ('accountant_view', 'accountant_export') and changes <> '{\"erased\": true}'::jsonb"))).toBe(viewsBefore);
    expect(otherBefore).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'accountant_access' and entity_id = $2 and changes <> '{\"erased\": true}'::jsonb", [otherOrg, otherLive]))).toBe(otherBefore);
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1", [liveId]))).toBe(1);
    // nothing of the outside person is left in the audit log (the delete's own snapshot included)
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'accountant_access' and entity_id = $1 and changes::text like $2", [id, `%${old.email}%`]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'accountant_access' and entity_id = $1 and action = 'delete' and changes = '{\"erased\": true}'::jsonb", [id]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'accountant_access' and entity_id = $1 and changes <> '{\"erased\": true}'::jsonb", [id]))).toBe(0);
    await asUser(owner.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, liveId]));
  });

  // owner (828) ב, (829) ב, under answer (55)'s conditions: the service-key path and the job's functions are pinned (body,
  // security definer, settings, arguments, as test 284); a change of any of them needs a fresh independent review
  it("the file download's and the invitation email's functions are the reviewed ones", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string }>(
          `select n.nspname || '.' || p.proname as name,
                  md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (('public', 'accountant_file'), ('public', 'accountant_file_ticket'), ('public', 'accountant_invite_compose'),
                                             ('public', 'accountant_access_email'), ('app', 'accountant_invite_email_queue'))
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.accountant_invite_email_queue": "191f2f8f01754dc487e4ace716cec946",
      "public.accountant_access_email": "d9a8beaf66eb7e6dd59b83c1226308f1",
      // item 12 (_accountant_member_rule.sql): 021616's body plus the RVW-232 member rule judged again at download time;
      // rechecked: the ticket lookup, the grant, the plan keys and the logging are unchanged
      "public.accountant_file": "779b530679a26fcc9e8deaca096e3ada",
      "public.accountant_file_ticket": "c56674ba04245f29f20ccded28b3cf41",
      "public.accountant_invite_compose": "3b17874fb5146228fdabf12af5b1652a",
    });
  });

  it("the functions: definer, no anon or public execute; the helpers have no grants", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; definer: boolean; anon: boolean; authenticated: boolean }>(
          `select p.oid::regprocedure::text as name, p.prosecdef as definer,
                  has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated
             from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where p.proname like 'accountant%' order by 1`,
        )
      ).rows,
    );
    // owner (828) ב, (829) ב: the two service_role functions (the file and the invitation email's composer)
    const serviceOnly = ["accountant_file(text,uuid)", "accountant_invite_compose(uuid,uuid)"];
    for (const row of rows) {
      if (!row.name.startsWith("app.accountant_period_ok")) expect(row.definer, row.name).toBe(true);
      expect(row.anon, row.name).toBe(false);
      const service = serviceOnly.includes(row.name.replace(/^public\./, "").replace(/ /g, ""));
      expect(row.authenticated, row.name).toBe(!service && (row.name.startsWith("accountant") || row.name.startsWith("public.")));
    }
    expect(rows.filter((r) => r.authenticated).length).toBe(12);
    const service = await asAdmin(async (q) =>
      (await q<{ name: string }>("select p.oid::regprocedure::text as name from pg_proc p where p.proname like 'accountant%' and has_function_privilege('service_role', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') order by 1")).rows.map((r) => r.name.replace(/ /g, "")),
    );
    expect(service).toEqual(serviceOnly);
  });
});
