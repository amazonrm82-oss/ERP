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
  /**
   * Owner (1062) ג: a credit is judged with the customer's other credits of the last 30 days, so each test starts from no
   * active credit: earlier credit invoices are cancelled and earlier provider credit requests marked as never sent
   * (provider_absent_at, which gives no approval back).
   */
  const resetCredits = async () => {
    await asAdmin((q) =>
      q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'בדיקה', cancelled_at = now() where organization_id = $1 and doc_type = 'credit_invoice' and status = 'active'", [org]),
    );
    await asAdmin((q) => q("update app.invoice_issue_requests set provider_absent_at = now() where organization_id = $1 and provider_absent_at is null", [org]));
  };
  const clearRules = async () => {
    await asAdmin((q) => q("update public.approval_rules set is_active = false where organization_id = $1", [org]));
    await resetCredits();
  };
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
    return JSON.parse(error.detail ?? "{}") as {
      status: string;
      amount_agorot: number;
      total_agorot: number;
      document_id: string | null;
      contact_id: string | null;
    };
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
    await resetCredits();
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
    // no original, no net: judged at the business's VAT split, 300 / 1.18 = 254
    const refused = await refusal(handCredit(member, 300, { original: null }));
    expect(refused).toMatchObject({ amount_agorot: 254, contact_id: contact, document_id: null });
    const asked = await ask(member, { document: null, contact, amount: 254 });
    await decide(admin, asked.id as string, "approve");
    // another customer is not covered
    expect((await pgError(handCredit(member, 300, { original: null, contactId: otherContact }))).hint).toBe("approval:credit_required");
    expect(await handCredit(member, 300, { original: null })).toBeTruthy();
    // a customer must be named; one the caller cannot read is refused
    expect((await pgError(ask(member, { document: null, amount: 300 }))).hint).toBe("approval:credit_customer");
  });

  it("a hand credit is judged at least at the business's own VAT split (18% today); a typed net only raises it", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 280, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    // net 256 + VAT 44 = 300: the floor is 254 (300 / 1.18, half up), the typed 256 is above it, under 280
    expect(await splitCredit(member, 256, 44)).toBeTruthy();
    // no original, no net: the floor, 340 / 1.18 = 288, above 280
    expect((await refusal(handCredit(member, 340, { original: null }))).amount_agorot).toBe(288);
    // a typed net above the floor is the amount asked for (339: floor 287, typed 290)
    expect((await refusal(splitCredit(member, 290, 49))).amount_agorot).toBe(290);
  });

  it("review: typed figures never lower the judged amount (a net of 0, a person-recorded original with odd figures)", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 1000, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    // net 0, VAT = the whole: judged at the floor, 2,000 / 1.18 = 1,695
    expect((await refusal(splitCredit(member, 0, 2000))).amount_agorot).toBe(1695);
    // an original the member recorded by hand with a net of 1, then credited in full: the original never counts
    const oddNet = await run(member, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'tax_invoice', $3, 2000, 1, 1999) returning id",
          [org, contact, `T-odd-${++seq}`],
        )
      ).id,
    );
    expect((await refusal(handCredit(member, 2000, { original: oddNet }))).amount_agorot).toBe(1695);
    // and one with an odd VAT rate
    const oddRate = await run(member, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, vat_rate_bp) values ($1, $2, 'tax_invoice', $3, 2000, 1000, 1000, 10000) returning id",
          [org, contact, `T-odd-${++seq}`],
        )
      ).id,
    );
    expect((await refusal(handCredit(member, 2000, { original: oddRate }))).amount_agorot).toBe(1695);
    // delta review: an original the member recorded as having no VAT makes the total the amount (2,000, not today's split)
    const noVat = await run(member, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, vat_rate_bp) values ($1, $2, 'tax_invoice', $3, 2000, 2000, 0, 0) returning id",
          [org, contact, `T-novat-${++seq}`],
        )
      ).id,
    );
    expect((await refusal(handCredit(member, 2000, { original: noVat }))).amount_agorot).toBe(2000);
    // ... and a total at the threshold against it stays free (1,000 = 1,000)
    expect(await handCredit(member, 1000, { original: noVat })).toBeTruthy();
    // even a threshold of 0 binds a net of 0
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    expect((await refusal(splitCredit(member, 0, 300))).amount_agorot).toBe(254);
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
    // at or under the threshold no approval is asked: 1,170 with VAT is 1,000 before it (the earlier credits set aside,
    // owner (1062) ג)
    await resetCredits();
    expect((await begin(creditor, 1170)).status).toBe("pending");
    await resetCredits();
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

  it("review: only the requester, owners and admins withdraw a credit request; the definer re-checks what the caller reads", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member", "manager"], approver_kind: "role", approver_role: "admin" });
    const asked = await ask(member, { amount: 4321 });
    const withdraw = (u: U) => run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_withdraw($1, $2) as r", [org, asked.id])).r);
    expect((await pgError(withdraw(other))).code).toBe("42501");
    expect((await pgError(withdraw(manager))).code).toBe("42501");
    expect((await withdraw(admin)).status).toBe("withdrawn");
    // a direct call of the definer on a document the caller does not read answers as not found
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const direct = (document: string | null, contactId: string | null) =>
        run(member, (q) => q("select app.approval_credit_open($1, $2, null, $3, null, 500, null)", [org, document, contactId]));
      expect((await pgError(direct(original, null))).code).toBe("42501");
      expect((await pgError(direct(null, contact))).code).toBe("42501");
      // delta review: a live REC-12 share of the contact widens the reading as its select policy does
      await features(org, { ...ON, record_sharing: true });
      const share = await asAdmin(async (q) =>
        (await one<{ id: string }>(q, "insert into public.record_shares (organization_id, contact_id, user_id, level) values ($1, $2, $3, 'view') returning id", [org, contact, member.id])).id,
      );
      try {
        expect(await run(member, async (q) => (await q("select 1 from public.contacts where id = $1", [contact])).rowCount)).toBe(1);
        const viaShare = await run(member, async (q) => (await one<{ r: Row }>(q, "select app.approval_credit_open($1, $2, null, null, null, 500, null) as r", [org, original])).r);
        expect(viaShare.status).toBe("pending");
        const viaShareCustomer = await run(member, async (q) => (await one<{ r: Row }>(q, "select app.approval_credit_open($1, null, null, $2, null, 600, null) as r", [org, contact])).r);
        expect(viaShareCustomer.status).toBe("pending");
      } finally {
        await asAdmin((q) => q("delete from public.record_shares where id = $1", [share]));
        await features(org, ON);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("review: a provider credit request that ends failed, or is released, gives its approval back", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const begin = (amount: number) =>
      run(creditor, async (q) =>
        (await one<{ r: Row }>(q, "select public.invoice_credit_begin($1, $2, $3, $4) as r", [org, randomUUID(), original, JSON.stringify({ reason: "החזרה", amount_agorot: amount })])).r,
      );
    const refused = await refusal(begin(2340));
    const asked = await ask(creditor, { amount: refused.amount_agorot });
    await decide(admin, asked.id as string, "approve");
    const r = await begin(2340);
    expect((await requestRow(asked.id as string)).used_issue_request_id).toBe(r.request_id);
    // the worker's path ends it failed (nothing was issued)
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', finished_at = now() where id = $1", [r.request_id]));
    expect(await requestRow(asked.id as string)).toMatchObject({ used_at: null, used_issue_request_id: null });
    const again = await begin(2340);
    expect((await requestRow(asked.id as string)).used_issue_request_id).toBe(again.request_id);
  });

  it("review: an erasure empties the note of a credit request of the erased customer", async () => {
    await clearRules();
    await rule(admin, { kind: "credit_amount", threshold_agorot: 0, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    const asked = await ask(member, { amount: 777, note: "פרטים אישיים" });
    await asAdmin((q) =>
      q("insert into public.audit_log (organization_id, entity_type, entity_id, action, changes) values ($1, 'contacts', $2, 'erase', '{}'::jsonb)", [org, contact]),
    );
    expect((await requestRow(asked.id as string)).note).toBeNull();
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
  describe("owner (1062) ג: the customer's credits of the last 30 days are judged together", () => {
    const newContact = (name: string) =>
      run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);
    /** A hand credit of 900 before VAT (900 + 162 VAT at 18%) on a contact, no original. */
    const credit900 = (u: U, contactId: string, q0?: Query) => {
      const sql = "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'credit_invoice', $3, 1062, 900, 162) returning id";
      const params = [org, contactId, `C-${++seq}`];
      if (q0) return one<{ id: string }>(q0, sql, params).then((r) => r.id);
      return run(u, async (q) => (await one<{ id: string }>(q, sql, params)).id);
    };
    const cancel = (id: string) =>
      asAdmin((q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות', cancelled_at = now() where id = $1", [id]));

    beforeAll(async () => {
      await clearRules();
      await rule(admin, { kind: "credit_amount", threshold_agorot: 1000, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    });

    it("two credits of 900 by two members against 1,000: the first passes, the second is refused with the 30-day total", async () => {
      const c1 = await newContact("לקוח מצטבר");
      const first = await credit900(member, c1);
      expect(first).toBeTruthy();
      const refused = await refusal(credit900(other, c1));
      expect(refused).toMatchObject({ status: "none", amount_agorot: 900, total_agorot: 1800, contact_id: c1 });
      // the form says an approval is needed for the second; asking records the total for the approver
      expect(await run(other, async (q) => (await one<{ r: Row }>(q, "select public.approval_credit_state($1, null, null, $2, null, 900) as r", [org, c1])).r)).toMatchObject({ needed: true });
      const asked = await ask(other, { document: null, contact: c1, amount: 900 });
      expect(await requestRow(asked.id as string)).toMatchObject({ amount_agorot: "900", credit_total_agorot: "1800" });
      const body = await asAdmin(async (q) => (await one<{ body: string }>(q, "select body from public.notifications where user_id = $1 and entity_id = $2", [admin.id, asked.id])).body);
      expect(body).toContain('סה"כ זיכויים ללקוח ב-30 יום');
      const inbox = await run(admin, async (q) => (await one<{ r: { waiting: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
      expect(inbox.waiting.find((w) => w.id === asked.id)).toMatchObject({ amount_agorot: 900, credit: { total_agorot: 1800, contact_id: c1 } });
      // approved: the second credit is recorded; an approved, used credit is never reopened, it counts in the next one
      await decide(admin, asked.id as string, "approve");
      const second = await credit900(other, c1);
      expect((await requestRow(asked.id as string)).used_document_id).toBe(second);
      expect((await refusal(credit900(member, c1))).total_agorot).toBe(2700);
      // the owner and admins stay exempt whatever the total
      expect(await credit900(admin, c1)).toBeTruthy();
      await cancel(first);
      await cancel(second);
    });

    it("a cancelled credit, one older than 30 days and another customer's credits are not counted", async () => {
      const c2 = await newContact("לקוח ישן");
      const c3 = await newContact("לקוח אחר");
      const first = await credit900(member, c2);
      expect((await refusal(credit900(other, c2))).total_agorot).toBe(1800);
      // another customer: free while c2 holds 900
      expect(await credit900(other, c3)).toBeTruthy();
      // cancelled: not counted
      await cancel(first);
      const second = await credit900(other, c2);
      // older than 30 days: not counted
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.accounting_documents set created_at = now() - interval '31 days' where id = $1", [second]);
      });
      expect(await credit900(member, c2)).toBeTruthy();
    });

    it("a credit on the same original counts, and a provider credit request waiting at the provider counts at its net", async () => {
      const c4 = await newContact("לקוח ספק");
      const o4 = await asAdmin(async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, vat_rate_bp, provider, provider_document_id) values ($1, $2, 'tax_invoice', $3, 590000, 500000, 90000, 1800, 'fake', $4) returning id",
            [org, c4, `T-${++seq}`, `fake_doc_cap_${seq}`],
          )
        ).id,
      );
      // the creditor (member with the provider keys) asks the provider for 1,062 = 900 before VAT: under 1,000, free
      const begun = await run(creditor, async (q) =>
        (await one<{ r: Row }>(q, "select public.invoice_credit_begin($1, $2, $3, $4) as r", [org, randomUUID(), o4, JSON.stringify({ reason: "החזרה", amount_agorot: 1062 })])).r,
      );
      expect(begun.status).toBe("pending");
      // a hand credit of the same original by another member: 900 + the waiting 900
      const refused = await refusal(handCredit(member, 1062, { original: o4, contactId: c4 }));
      expect(refused).toMatchObject({ amount_agorot: 900, total_agorot: 1800, document_id: o4 });
      // once the request is surely not at the provider it stops counting
      await asAdmin((q) => q("update app.invoice_issue_requests set provider_absent_at = now() where id = $1", [begun.request_id]));
      expect(await handCredit(member, 1062, { original: o4, contactId: c4 })).toBeTruthy();
    });

    it("delta review: a company and its contacts are one customer; a history import is not counted", async () => {
      const company = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברת זיכויים', $2) returning id", [org, owner.id])).id);
      const [cA, cB] = await run(owner, async (q) => [
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, 'עובדת א', $2, $3) returning id", [org, owner.id, company])).id,
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, 'עובד ב', $2, $3) returning id", [org, owner.id, company])).id,
      ]);
      const companyCredit = (u: U) =>
        run(u, async (q) =>
          (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, company_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'credit_invoice', $3, 1062, 900, 162) returning id", [org, company, `C-${++seq}`])).id,
        );
      // a credit to the company, then one to its contact: they meet
      const onCompany = await companyCredit(member);
      expect((await refusal(credit900(other, cA))).total_agorot).toBe(1800);
      await cancel(onCompany);
      // two contacts of one company meet
      const onA = await credit900(member, cA);
      expect((await refusal(credit900(other, cB))).total_agorot).toBe(1800);
      // ... and a credit to the company meets them too
      expect((await refusal(companyCredit(other))).total_agorot).toBe(1800);
      // a DOC-12 history import is not a credit made now
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.accounting_documents set imported_at = now() where id = $1", [onA]);
      });
      expect(await credit900(other, cB)).toBeTruthy();
    });

    it("final review: a past credit keeps its customer keys as made; moving a contact between companies dodges nothing", async () => {
      const [x, y] = await run(owner, async (q) => [
        (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה X', $2) returning id", [org, owner.id])).id,
        (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה Y', $2) returning id", [org, owner.id])).id,
      ]);
      const contactAt = (company: string) =>
        run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, 'עוברת', $2, $3) returning id", [org, owner.id, company])).id);
      const moveTo = (contactId: string, company: string) =>
        run(owner, (q) => q("update public.contacts set company_id = $3 where organization_id = $1 and id = $2", [org, contactId, company]));
      const companyCredit = (u: U, company: string) =>
        run(u, async (q) =>
          (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, company_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'credit_invoice', $3, 1062, 900, 162) returning id", [org, company, `C-${++seq}`])).id,
        );
      // a credit to C while at X; C moves to Y; a credit to X still meets it (its kept keys)
      const c = await contactAt(x);
      const first = await credit900(member, c);
      const kept = await asAdmin(async (q) => (await one<{ keys: string[] }>(q, "select keys from app.credit_scope_keys_kept where document_id = $1", [first])).keys);
      expect(kept).toContain(`company:${x}`);
      await moveTo(c, y);
      expect((await refusal(companyCredit(other, x))).total_agorot).toBe(1800);
      await cancel(first);
      // the reverse: a credit to D while at Y; D moves to X; a credit to X meets it (its current keys)
      const d = await contactAt(y);
      const second = await credit900(member, d);
      await moveTo(d, x);
      expect((await refusal(companyCredit(other, x))).total_agorot).toBe(1800);
      await cancel(second);
      // an owner's credit keeps its keys too, so a later member credit still meets it after a move
      const e = await contactAt(x);
      const byOwner = await credit900(owner, e);
      expect(await asAdmin(async (q) => (await q("select 1 from app.credit_scope_keys_kept where document_id = $1", [byOwner])).rowCount)).toBe(1);
      await moveTo(e, y);
      expect((await refusal(companyCredit(member, x))).total_agorot).toBe(1800);
      await cancel(byOwner);
    });

    it("delta review: the form state answers nothing about a target the caller does not read", async () => {
      const hidden = await newContact("לקוח נסתר");
      await credit900(member, hidden);
      await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
      try {
        const probe = (contactId: string | null, document: string | null) =>
          run(other, async (q) => (await one<{ r: Row }>(q, "select public.approval_credit_state($1, $2, null, $3, null, 1) as r", [org, document, contactId])).r);
        expect(await probe(hidden, null)).toEqual({ allowed: false });
        expect(await probe(null, original)).toEqual({ allowed: false });
      } finally {
        await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
      }
    });

    it("delta review: the 30-day sum reads by an index bounded by the window (organization, created_at)", async () => {
      const plans = await asAdmin(async (q) => {
        const c = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'רבים') returning id", [otherOrg])).id;
        // years of credit invoices: the 30-day window is what narrows the read
        await q(
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) select $1, $2, 'credit_invoice', 'PC-' || g, 100 from generate_series(1, 2000) g",
          [otherOrg, c],
        );
        await q("set local session_replication_role = replica");
        await q("update public.accounting_documents set created_at = now() - (interval '1 hour' * (number_part)) from (select id as did, substr(number, 4)::int as number_part from public.accounting_documents where organization_id = $1 and number like 'PC-%') x where id = x.did", [otherOrg]);
        await q("set local session_replication_role = origin");
        await q("analyze public.accounting_documents");
        // a test database is small enough to read whole; with that path off the planner chooses between the indexes
        await q("set local enable_seqscan = off");
        const explain = async () =>
          (
            await q<{ "QUERY PLAN": string }>(
              "explain select 1 from public.accounting_documents d where d.organization_id = $1 and d.doc_type = 'credit_invoice' and d.status = 'active' and d.imported_at is null and d.created_at >= now() - interval '30 days'",
              [otherOrg],
            )
          ).rows.map((r) => r["QUERY PLAN"]).join("\n");
        return explain();
      });
      expect(plans).toMatch(/Index Cond: \(\(organization_id = [^\n]*created_at >= /);
    });

    it("another business's credits are never read", async () => {
      const foreign = await asAdmin(async (q) => {
        const c = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg])).id;
        await q(
          "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot) values ($1, $2, 'credit_invoice', 'XC-1', 1062, 900, 162)",
          [otherOrg, c],
        );
        return c;
      });
      const total = (orgId: string) =>
        asAdmin(async (q) => (await one<{ t: string }>(q, "select app.credit_recent_total($1, array['contact:' || $2::text], null, null) as t", [orgId, foreign])).t);
      expect(await total(org)).toBe("0");
      // in its own business it counts (at the total there: that business's VAT status is not set, fail closed)
      expect(await total(otherOrg)).toBe("1062");
    });

    it("two credits of one customer at the same time: the second waits for the first and is refused", async () => {
      const c5 = await newContact("לקוח במקביל");
      const first = run(member, async (q) => {
        const id = await credit900(member, c5, q);
        await q("select pg_sleep(1)");
        return id;
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      const second = run(other, (q) => credit900(other, c5, q));
      const [a, b] = await Promise.allSettled([first, second]);
      expect(a.status).toBe("fulfilled");
      expect(b.status).toBe("rejected");
      expect((b as PromiseRejectedResult).reason).toMatchObject({ hint: "approval:credit_required" });
    });
  });
});
