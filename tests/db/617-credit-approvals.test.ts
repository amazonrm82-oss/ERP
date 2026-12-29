import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * APR-01 credits (owner (570) א, built in wave 4): a rule of kind credit_amount makes a manager's or member's credit
 * invoice (a hand credit, or a credit request through the provider) need an approved request of that credit; one
 * approval is spent by one credit; owners and admins are exempt; without the key or a rule nothing changes.
 */
describe("approvals for credit invoices (APR-01, owner (570))", () => {
  let owner: U, admin: U, manager: U, member: U, creditor: U, other: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let contact: string, original: string, otherContact: string;
  let seq = 0;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const features = (id: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [id, JSON.stringify(f)]));
  const ON = { documents: true, approvals: true, granular_permissions: true };

  const rule = (u: U, values: Record<string, unknown>, orgId = org) =>
    run(u, async (q) => {
      const row = { organization_id: orgId, ...values };
      const keys = Object.keys(row);
      return (await one<{ id: string }>(q, `insert into public.approval_rules (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).id;
    });
  const clearRules = () => asAdmin((q) => q("update public.approval_rules set is_active = false where organization_id = $1", [org]));
  /** A hand credit invoice the person records (DOC-01/DOC-02). */
  const handCredit = (u: U, amount: number, extra: { original?: string | null; contactId?: string } = {}) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, original_document_id) values ($1, $2, 'credit_invoice', $3, $4, $5) returning id",
          [org, extra.contactId ?? contact, `C-${++seq}`, amount, extra.original === undefined ? original : extra.original],
        )
      ).id,
    );
  const ask = (u: U, args: { document?: string | null; contact?: string | null; amount: number; note?: string | null }) =>
    run(u, async (q) =>
      (
        await one<{ r: Row }>(q, "select public.approval_request_credit($1, $2, null, $3, null, $4, $5) as r", [
          org,
          args.document === undefined ? original : args.document,
          args.contact ?? null,
          args.amount,
          args.note ?? null,
        ])
      ).r,
    );
  const state = (u: U, amount: number, document: string | null = original, contactId: string | null = null) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_credit_state($1, $2, null, $3, null, $4) as r", [org, document, contactId, amount])).r);
  const decide = (u: U, request: string, decision: "approve" | "decline", note: string | null = null) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_decide($1, $2, $3, $4) as r", [org, request, decision, note])).r);
  const notices = (u: U) =>
    asAdmin(async (q) => (await q<{ title: string; entity_id: string }>("select title, entity_id from public.notifications where user_id = $1 and type = 'approval'", [u.id])).rows);
  /** A credit_required refusal's DETAIL: the caller's own credit, the amount BEFORE VAT (owner (1060) ב). */
  const refusal = async (promise: Promise<unknown>) => {
    const error = (await pgError(promise)) as { hint?: string; detail?: string };
    expect(error.hint).toBe("approval:credit_required");
    return JSON.parse(error.detail ?? "{}") as { status: string; amount_agorot: number; document_id: string | null; contact_id: string | null };
  };
  /** A hand credit with its own net and VAT (DOC-02), no original. */
  const splitCredit = (u: U, net: number, vat: number) =>
    run(u, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'credit_invoice', $3, $4, $5, $6) returning id",
          [org, contact, `C-${++seq}`, net + vat, net, vat],
        )
      ).id,
    );
  const requestRow = (id: string) => asAdmin((q) => one<Row>(q, "select * from public.approval_requests where id = $1", [id]));

  beforeAll(async () => {
    owner = await createUser("cap-owner");
    org = await createOrg(owner.id, "עסק הזיכויים");
    admin = await addMember(org, owner.id, "admin", "cap-admin");
    manager = await addMember(org, owner.id, "manager", "cap-manager");
    member = await addMember(org, owner.id, "member", "cap-member");
    creditor = await addMember(org, owner.id, "member", "cap-creditor");
    other = await addMember(org, owner.id, "member", "cap-other");
    viewer = await addMember(org, owner.id, "viewer", "cap-viewer");
    outsider = await createUser("cap-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await features(org, ON);
    await features(otherOrg, ON);
    // members record documents through the PRM-01 key `documents`; the creditor also credits through the provider
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, member.id, ["documents"]]));
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, other.id, ["documents"]]));
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, creditor.id, ["documents", "issue_documents", "issue_credits"]]));
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    [contact, otherContact] = await run(owner, async (q) => [
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [org, owner.id])).id,
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רון', $2) returning id", [org, owner.id])).id,
    ]);
    // the original: a tax invoice the business's (fake) provider issued, recorded as the server records one
    await asAdmin((q) => q("insert into app.invoice_issue_caps (organization_id, daily_cap, hourly_cap) values ($1, 10000, 10000) on conflict (organization_id) do nothing", [org]));
    await run(admin, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    original = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, vat_rate_bp, provider, provider_document_id) values ($1, $2, 'tax_invoice', 'T-1', 117000, 100000, 17000, 1700, 'fake', 'fake_doc_cap_1') returning id",
          [org, contact],
        )
      ).id,
    );
  });

  it("the rule kind: owners and admins add credit_amount rules with an amount threshold before VAT; the shape is checked", async () => {
    const id = await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "manager" });
    expect(await run(member, async (q) => (await q("select id from public.approval_rules where id = $1", [id])).rowCount)).toBe(1);
    expect((await pgError(rule(admin, { kind: "credit_amount", threshold_bp: 100, approver_kind: "role", approver_role: "admin" }))).code).toBe("23514");
    expect((await pgError(rule(member, { kind: "credit_amount", threshold_agorot: 0, approver_kind: "role", approver_role: "admin" }))).code).toBe("42501");
    await clearRules();
  });

  it("without a rule, a member's hand credit is recorded as before", async () => {
    await clearRules();
    expect(await handCredit(member, 500)).toBeTruthy();
    expect(await state(member, 500)).toMatchObject({ allowed: true, needed: false });
  });

  it("a rule binds a member's hand credit until an approver approves that credit; one approval is spent by one credit", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 1000, requester_roles: ["member"], approver_kind: "role", approver_role: "manager" });
    // owner (1060) ב: judged BEFORE VAT, split by the original's own rate (17%): a total of 1,170 is 1,000 before VAT, at
    // the threshold, so free although the total is above it; 1,171 is 1,001 (half up), above it
    expect(await handCredit(member, 1000)).toBeTruthy();
    expect(await handCredit(member, 1170)).toBeTruthy();
    expect((await refusal(handCredit(member, 1171))).amount_agorot).toBe(1001);
    // above it: refused, with the hint, the latest request's status and the amount before VAT
    const refused = await refusal(handCredit(member, 2000));
    expect(refused).toMatchObject({ status: "none", amount_agorot: 1709, document_id: original });
    expect(await state(member, 1709)).toMatchObject({ needed: true, approved: false, request: null });

    const asked = await ask(member, { amount: 1709, note: "  לקוח  החזיר  " });
    expect(asked.status).toBe("pending");
    const request = asked.id as string;
    expect(await requestRow(request)).toMatchObject({ subject_type: "credit", credit_document_id: original, credit_contact_id: contact, amount_agorot: "1709", note: "לקוח החזיר", requester_role: "member" });
    expect((await pgError(ask(member, { amount: 1709 }))).hint).toBe("approval:pending");
    expect((await notices(manager)).map((n) => n.entity_id)).toContain(request);
    expect((await notices(manager)).find((n) => n.entity_id === request)?.title).toBe("בקשה לאשר זיכוי");
    // still refused while pending
    expect((await refusal(handCredit(member, 2000))).status).toBe("pending");

    // who may decide and read
    expect((await pgError(decide(member, request, "approve"))).hint).toBe("approval:self");
    expect((await pgError(decide(other, request, "approve"))).hint).toBe("approval:not_approver");
    expect(await run(other, async (q) => (await q("select 1 from public.approval_requests where id = $1", [request])).rowCount)).toBe(0);
    expect(await run(manager, async (q) => (await q("select 1 from public.approval_requests where id = $1", [request])).rowCount)).toBe(1);
    expect(await run(outsider, async (q) => (await q("select 1 from public.approval_requests where id = $1", [request])).rowCount)).toBe(0);
    const inbox = await run(manager, async (q) => (await one<{ r: { waiting: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
    const item = inbox.waiting.find((w) => w.id === request);
    expect(item).toMatchObject({ subject_type: "credit", subject_id: original, changed: false, amount_agorot: 1709 });
    expect(await run(manager, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n)).toBeGreaterThanOrEqual(1);

    expect((await decide(manager, request, "approve")).status).toBe("approved");
    expect((await notices(member)).find((n) => n.entity_id === request)?.title).toBe("הזיכוי אושר");
    expect(await state(member, 1709)).toMatchObject({ needed: true, approved: true });
    // another person cannot spend it; another amount is not covered
    expect((await pgError(handCredit(other, 2000))).hint).toBe("approval:credit_required");
    expect((await pgError(handCredit(member, 2500))).hint).toBe("approval:credit_required");
    // the approved credit: recorded once, the request marked used with the document
    const doc = await handCredit(member, 2000);
    expect(await requestRow(request)).toMatchObject({ used_document_id: doc });
    expect((await requestRow(request)).used_at).not.toBeNull();
    const again = await pgError(handCredit(member, 2000));
    expect(again).toMatchObject({ hint: "approval:credit_required" });
    expect(await state(member, 1709)).toMatchObject({ approved: false, request: { id: request, used: true } });
    expect(await refusal(handCredit(member, 2000))).toMatchObject({ status: "used" });
    // asking again for a used approval makes a new request
    expect((await ask(member, { amount: 1709 })).status).toBe("pending");
  });

  it("a credit with no original is matched by its customer", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    expect((await pgError(handCredit(member, 300, { original: null }))).hint).toBe("approval:credit_required");
    const asked = await ask(member, { document: null, contact, amount: 300 });
    await decide(admin, asked.id as string, "approve");
    // another customer is not covered
    expect((await pgError(handCredit(member, 300, { original: null, contactId: otherContact }))).hint).toBe("approval:credit_required");
    expect(await handCredit(member, 300, { original: null })).toBeTruthy();
    // a customer must be named; one the caller cannot read is refused
    expect((await pgError(ask(member, { document: null, amount: 300 }))).hint).toBe("approval:credit_customer");
  });

  it("a hand credit's own net is judged; with no original and no net the total is (fail closed)", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 280, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    // net 256 + VAT 44 = 300: 256 before VAT, under 280
    expect(await splitCredit(member, 256, 44)).toBeTruthy();
    // no original, no net: the total 300 is the amount, above 280
    expect((await refusal(handCredit(member, 300, { original: null }))).amount_agorot).toBe(300);
    // a recorded net above the threshold is the amount asked for
    expect((await refusal(splitCredit(member, 290, 49))).amount_agorot).toBe(290);
  });

  it("owners, admins and a role the rule does not name are exempt; without the key nothing applies", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    expect(await handCredit(owner, 400)).toBeTruthy();
    expect(await handCredit(admin, 400)).toBeTruthy();
    expect(await handCredit(manager, 400)).toBeTruthy();
    expect((await ask(owner, { amount: 400 })).status).toBe("not_needed");
    await features(org, { ...ON, approvals: false });
    expect(await handCredit(member, 400)).toBeTruthy();
    expect((await pgError(ask(member, { amount: 400 }))).hint).toBe("feature:approvals");
    await features(org, ON);
  });

  it("a declined request lets nothing through; a decline needs a reason; a cancelled original voids it", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const asked = await ask(member, { amount: 700 });
    expect((await pgError(decide(admin, asked.id as string, "decline"))).hint).toBe("approval:decline_note");
    expect((await decide(admin, asked.id as string, "decline", "לא מוצדק")).status).toBe("declined");
    const refused = await pgError(handCredit(member, 700));
    expect(refused.hint).toBe("approval:credit_required");
    // a request against an original that is cancelled meanwhile is voided when decided
    const second = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'T-2', 5000) returning id",
          [org, contact],
        )
      ).id,
    );
    const onSecond = await ask(member, { document: second, amount: 800 });
    await asAdmin((q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות', cancelled_at = now() where id = $1", [second]));
    expect((await decide(admin, onSecond.id as string, "approve")).status).toBe("voided");
    // only an active tax invoice or invoice-receipt is credited
    expect((await pgError(ask(member, { document: second, amount: 800 }))).hint).toBe("approval:credit_original");
  });

  it("who may ask: those who credit; never a viewer or an outsider; another business's original is not read", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member", "manager"], approver_kind: "role", approver_role: "admin" });
    const plain = await addMember(org, owner.id, "member", "cap-plain");
    expect((await pgError(ask(plain, { amount: 100 }))).code).toBe("42501");
    expect((await pgError(ask(viewer, { amount: 100 }))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.approval_request_credit($1, $2, null, null, null, 100, null)", [org, original]))))).toMatchObject({ code: "42501" });
    expect(await state(viewer, 100)).toEqual({ allowed: false });
    const foreign = await asAdmin(async (q) => {
      const c = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg])).id;
      return (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'X-1', 100) returning id", [otherOrg, c])).id;
    });
    expect((await pgError(ask(member, { document: foreign, amount: 100 }))).code).toBe("42501");
  });

  it("a credit request through the provider (DOC-14) needs the approval too, and spends it", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 1000, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const begin = (u: U, amount: number) =>
      run(u, async (q) =>
        (await one<{ r: Row }>(q, "select public.invoice_credit_begin($1, $2, $3, $4) as r", [org, randomUUID(), original, JSON.stringify({ reason: "החזרה", amount_agorot: amount })])).r,
      );
    // owner (1060) ב: judged on the request's own net: 5,000 with 17% VAT is 4,274 before VAT
    const refused = await refusal(begin(creditor, 5000));
    expect(refused).toMatchObject({ amount_agorot: 4274, document_id: original });
    // the admin credits freely
    expect((await begin(admin, 5000)).status).toBe("pending");
    const asked = await ask(creditor, { amount: refused.amount_agorot });
    await decide(admin, asked.id as string, "approve");
    const r = await begin(creditor, 5000);
    expect(r.status).toBe("pending");
    expect(await requestRow(asked.id as string)).toMatchObject({ used_issue_request_id: r.request_id });
    expect((await pgError(begin(creditor, 5000))).hint).toBe("approval:credit_required");
    // at or under the threshold no approval is asked: 1,170 with VAT is 1,000 before it
    expect((await begin(creditor, 1170)).status).toBe("pending");
    expect((await begin(creditor, 900)).status).toBe("pending");
  });

  it("a credit rule never joins a quote, order or deal approval", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const steps = await asAdmin(async (q) =>
      (await one<{ s: unknown[] }>(q, "select app.approval_rule_steps($1, 'member', 100, 50, 100, false, true) as s", [org])).s,
    );
    expect(steps).toEqual([]);
  });

  it("the request goes with its customer when the customer is purged", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const temp = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'זמני', $2) returning id", [org, owner.id])).id);
    const asked = await ask(member, { document: null, contact: temp, amount: 100, note: "הערה" });
    await asAdmin((q) => q("delete from public.contacts where id = $1", [temp]));
    expect(await asAdmin(async (q) => (await q("select 1 from public.approval_requests where id = $1", [asked.id])).rowCount)).toBe(0);
    const audit = await asAdmin(async (q) => (await q<{ c: Row }>("select changes as c from public.audit_log where entity_type = 'approval_requests' and entity_id = $1", [asked.id])).rows);
    expect(audit.every((a) => !JSON.stringify(a.c).includes("הערה"))).toBe(true);
  });
});
