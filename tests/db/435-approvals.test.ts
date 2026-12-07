import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * APR-01, APR-02, DSC-02, QUO-20: approval rules (owners and admins), requests (definer RPCs), and public.quote_send
 * refusing a quote that needs an approval it does not hold for its current content.
 */
describe("approvals before sending a quote (APR-01, APR-02, DSC-02, QUO-20)", () => {
  let owner: U, admin: U, manager: U, member: U, other: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let pipelineId: string, stageId: string;
  let team: string;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[]) => (await q<T>(sql, params)).rows[0];
  const features = (id: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [id, JSON.stringify(f)]));
  const ON = { quotes: true, discounts: true, approvals: true };

  /** A draft on the user's own deal: one line of 100 ₪ with the given line discount (basis points). */
  const newQuote = (u: U, discountBp: number | null = null) =>
    run(u, async (q) => {
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [
          org,
          pipelineId,
          stageId,
        ])
      ).id;
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, $3)", [
        org,
        id,
        discountBp,
      ]);
      return id;
    });
  const send = (u: U, id: string) => run(u, (q) => q("select public.quote_send($1, $2) as r", [org, id]));
  const ask = (u: U, id: string, note: string | null = null) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_request_quote($1, $2, $3) as r", [org, id, note])).r);
  const decide = (u: U, request: string, decision: "approve" | "decline", note: string | null = null) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_decide($1, $2, $3, $4) as r", [org, request, decision, note])).r);
  const state = (u: U, id: string) => run(u, async (q) => (await one<{ r: Row }>(q, "select public.quote_approval_state($1, $2) as r", [org, id])).r);
  const inbox = (u: U) => run(u, async (q) => (await one<{ r: { allowed: boolean; waiting: Row[]; mine: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
  const rule = (u: U, values: Record<string, unknown>) =>
    run(u, async (q) => {
      const row = { organization_id: org, ...values };
      const keys = Object.keys(row);
      return (await one<{ id: string }>(q, `insert into public.approval_rules (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).id;
    });
  const notices = (u: U) =>
    asAdmin(async (q) => (await q<{ title: string; entity_id: string }>("select title, entity_id from public.notifications where user_id = $1 and type = 'approval'", [u.id])).rows);
  const clearRules = () => asAdmin((q) => q("update public.approval_rules set is_active = false where organization_id = $1", [org]));

  beforeAll(async () => {
    owner = await createUser("apr-owner");
    org = await createOrg(owner.id, "עסק האישורים");
    admin = await addMember(org, owner.id, "admin", "apr-admin");
    manager = await addMember(org, owner.id, "manager", "apr-manager");
    member = await addMember(org, owner.id, "member", "apr-member");
    other = await addMember(org, owner.id, "member", "apr-other");
    viewer = await addMember(org, owner.id, "viewer", "apr-viewer");
    outsider = await createUser("apr-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await features(org, ON);
    await features(otherOrg, ON);
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    stageId = pipe.stages[0].id;
    await run(owner, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    // the member's team (a sub-team), managed through its parent team by the manager
    team = await asAdmin(async (q) => {
      const parent = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      const sub = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name, parent_team_id) values ($1, 'מכירות צפון', $2) returning id", [org, parent])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, parent, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, sub, member.id]);
      return sub;
    });
  });

  it("owners and admins manage the rules; members read them; the key, the named approver and the shapes are checked", async () => {
    const id = await rule(admin, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    expect(await run(member, async (q) => (await q("select id from public.approval_rules where id = $1", [id])).rowCount)).toBe(1);
    expect((await pgError(rule(member, { kind: "quote_amount", threshold_agorot: 1, approver_kind: "role", approver_role: "admin" }))).code).toBe("42501");
    expect((await pgError(rule(admin, { kind: "quote_amount", threshold_bp: 10, approver_kind: "role", approver_role: "admin" }))).code).toBe("23514");
    expect((await pgError(rule(admin, { kind: "quote_amount", threshold_agorot: 10, approver_kind: "role" }))).code).toBe("23514");
    expect((await pgError(rule(admin, { kind: "quote_amount", threshold_agorot: 10, requester_roles: ["owner"], approver_kind: "role", approver_role: "admin" }))).code).toBe(
      "23514",
    );
    expect((await pgError(rule(admin, { kind: "quote_amount", threshold_agorot: 10, approver_kind: "user", approver_user_id: viewer.id }))).hint).toBe("approval_rule:approver");
    // without the key: no new rule, no change; switching off and removing stay allowed
    await features(org, { quotes: true, discounts: true, approvals: false });
    expect((await pgError(rule(admin, { kind: "quote_amount", threshold_agorot: 10, approver_kind: "role", approver_role: "admin" }))).hint).toBe("feature:approvals");
    expect((await pgError(run(admin, (q) => q("update public.approval_rules set threshold_bp = 500 where id = $1", [id]))))).toMatchObject({ hint: "feature:approvals" });
    await run(admin, (q) => q("update public.approval_rules set is_active = false where id = $1", [id]));
    await features(org, ON);
    await run(admin, (q) => q("update public.approval_rules set is_active = true where id = $1", [id]));
    // audited
    expect(
      await asAdmin(async (q) => (await q("select 1 from public.audit_log where entity_type = 'approval_rules' and entity_id = $1", [id])).rowCount),
    ).toBeGreaterThanOrEqual(3);
  });

  it("a member's discount above the ceiling is refused when sent, until the team manager approves this exact quote", async () => {
    const quote = await newQuote(member, 2000);
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    const s = await state(member, quote);
    expect(s).toMatchObject({ allowed: true, key: true, needed: true, approved: false, discount_bp: 2000, editable: true, request: null });

    const asked = await ask(member, quote, "  לקוח   גדול  ");
    expect(asked.status).toBe("pending");
    const request = asked.id as string;
    expect((await pgError(ask(member, quote))).hint).toBe("approval:pending");
    const row = await asAdmin(async (q) => one<Row>(q, "select * from public.approval_requests where id = $1", [request]));
    expect(row).toMatchObject({ requested_by: member.id, requester_role: "member", note: "לקוח גדול", discount_bp: 2000, status: "pending" });
    // the team manager (of the parent team) is told; nobody else, the requester least
    expect((await notices(manager)).map((n) => n.entity_id)).toContain(request);
    expect((await notices(member)).map((n) => n.entity_id)).not.toContain(request);
    expect((await notices(admin)).map((n) => n.entity_id)).not.toContain(request);

    // who may decide
    expect((await pgError(decide(member, request, "approve"))).hint).toBe("approval:self");
    expect((await pgError(decide(other, request, "approve"))).hint).toBe("approval:not_approver");
    expect((await pgError(decide(viewer, request, "approve"))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.approval_decide($1, $2, 'approve')", [org, request])))).code).toBe("42501");
    expect((await pgError(decide(manager, request, "decline"))).hint).toBe("approval:decline_note");
    expect((await inbox(manager)).waiting.map((w) => w.id)).toContain(request);
    expect((await inbox(other)).waiting.map((w) => w.id)).not.toContain(request);
    expect((await inbox(member)).mine.map((w) => w.id)).toContain(request);
    expect(await state(manager, quote)).toMatchObject({ can_decide: true });
    // owner (573) ב: in a team manager step any admin may approve too (not told, but entitled)
    expect(await state(admin, quote)).toMatchObject({ can_decide: true });
    expect(await run(manager, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n)).toBeGreaterThanOrEqual(1);
    expect(await run(other, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n)).toBe(0);
    expect(await run(viewer, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n)).toBe(0);

    expect(await decide(manager, request, "approve", "מאושר")).toMatchObject({ status: "approved" });
    expect((await notices(member)).map((n) => n.entity_id)).toContain(request);
    expect(await state(member, quote)).toMatchObject({ needed: true, approved: true });
    await send(member, quote);
    expect(await asAdmin(async (q) => (await one<{ status: string }>(q, "select status from public.quotes where id = $1", [quote])).status)).toBe("sent");
    // audited: the insert and the decision
    expect(await asAdmin(async (q) => (await q("select 1 from public.audit_log where entity_type = 'approval_requests' and entity_id = $1", [request])).rowCount)).toBe(2);
  });

  it("a change after the approval voids it, and deciding a changed request voids it", async () => {
    const quote = await newQuote(member, 2000);
    const request = (await ask(member, quote)).id as string;
    await decide(manager, request, "approve");
    await run(member, (q) => q("update public.quote_lines set unit_price_agorot = 20000 where quote_id = $1", [quote]));
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    expect(await state(member, quote)).toMatchObject({ approved: false, request: { status: "approved", changed: true } });

    const again = (await ask(member, quote)).id as string;
    await run(member, (q) => q("update public.quote_lines set quantity = 3 where quote_id = $1", [quote]));
    expect(await decide(manager, again, "approve")).toMatchObject({ status: "voided" });
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
  });

  it("a decline needs a note and blocks; the requester may withdraw a pending request", async () => {
    const quote = await newQuote(member, 1500);
    const request = (await ask(member, quote)).id as string;
    expect(await decide(manager, request, "decline", "גבוה מדי")).toMatchObject({ status: "declined" });
    expect(await decide(manager, request, "approve")).toMatchObject({ status: "declined", closed: true });
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    const second = (await ask(member, quote)).id as string;
    expect((await pgError(run(other, (q) => q("select public.approval_withdraw($1, $2)", [org, second]))))).toMatchObject({ code: "42501" });
    expect(await run(member, async (q) => (await one<{ r: Row }>(q, "select public.approval_withdraw($1, $2) as r", [org, second])).r)).toMatchObject({ status: "withdrawn" });
  });

  it("no approval under the ceiling, for an owner, or without the key", async () => {
    await send(member, await newQuote(member, 1000));
    await send(owner, await newQuote(owner, 5000));
    const quote = await newQuote(member, 3000);
    await features(org, { quotes: true, discounts: true, approvals: false });
    expect((await pgError(ask(member, quote))).hint).toBe("feature:approvals");
    await send(member, quote);
    await features(org, ON);
  });

  it("an amount rule names a role; with nobody of the kind the owners and admins approve; an owner may always approve", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_amount", threshold_agorot: 50000, requester_roles: ["member", "manager"], approver_kind: "role", approver_role: "admin" });
    await send(member, await newQuote(member));
    // 1,000 ₪ before VAT is above 500 ₪
    const big = await run(member, async (q) => {
      const id = await newQuote(member);
      await q("update public.quote_lines set quantity = 10 where quote_id = $1", [id]);
      return id;
    });
    expect((await pgError(send(member, big))).hint).toBe("approval:required");
    const request = (await ask(member, big)).id as string;
    expect((await notices(admin)).map((n) => n.entity_id)).toContain(request);
    expect((await pgError(decide(manager, request, "approve"))).hint).toBe("approval:not_approver");
    expect(await decide(owner, request, "approve")).toMatchObject({ status: "approved" });
    await send(member, big);

    // a team manager rule for someone with no team: the owners and admins
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 0, requester_roles: ["member"], approver_kind: "team_manager" });
    const noTeam = await newQuote(other, 500);
    const r2 = (await ask(other, noTeam)).id as string;
    expect((await notices(admin)).map((n) => n.entity_id)).toContain(r2);
    expect(await decide(admin, r2, "approve")).toMatchObject({ status: "approved" });
    await send(other, noTeam);
  });

  it("two rules need both approvals", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 0, requester_roles: ["member"], approver_kind: "team_manager" });
    await rule(owner, { kind: "quote_discount", threshold_bp: 500, requester_roles: ["member"], approver_kind: "user", approver_user_id: admin.id });
    const quote = await newQuote(member, 1000);
    const request = (await ask(member, quote)).id as string;
    expect(await decide(manager, request, "approve")).toMatchObject({ status: "pending", left: 1 });
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    expect(await decide(admin, request, "approve")).toMatchObject({ status: "approved" });
    await send(member, quote);
  });

  it("a request is read by its requester, owners and admins, and whoever reads the quote; rules by every member", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      await clearRules();
      await rule(owner, { kind: "quote_discount", threshold_bp: 0, requester_roles: ["member"], approver_kind: "user", approver_user_id: other.id });
      const quote = await newQuote(member, 500);
      const request = (await ask(member, quote)).id as string;
      const reads = (u: U) => run(u, async (q) => (await q("select id from public.approval_requests where id = $1", [request])).rowCount);
      for (const u of [member, admin, owner, manager]) expect(await reads(u), u.email).toBe(1);
      // the named approver does not read the quote, so not the row either; the approvals page shows what they need
      expect(await reads(other)).toBe(0);
      expect(await reads(viewer)).toBe(0);
      expect((await inbox(other)).waiting.map((w) => w.id)).toContain(request);
      expect(await decide(other, request, "approve")).toMatchObject({ status: "approved" });
      for (const u of [member, other, viewer, manager]) {
        expect(await run(u, async (q) => (await q("select id from public.approval_rules where organization_id = $1", [org])).rowCount), u.email).toBeGreaterThan(0);
      }
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("optional lines count, ticked or not: their discount, and the amount if the customer ticks them all (review H1)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    await rule(owner, { kind: "quote_amount", threshold_agorot: 10000000, requester_roles: ["member"], approver_kind: "role", approver_role: "admin" });
    // a 5,000,000 ₪ optional line, not ticked, at 90% discount
    const quote = await newQuote(member);
    await run(member, (q) =>
      q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot, discount_bp, is_optional) values ($1, $2, 'רשות', 500000000, 9000, true)", [org, quote]),
    );
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    const s = await state(member, quote);
    expect(s).toMatchObject({ needed: true });
    expect((s.steps as Row[]).map((step) => step.kind).sort()).toEqual(["quote_amount", "quote_discount"]);
    expect(Number(s.amount_agorot)).toBeGreaterThan(10000000);
    // without the discount the amount rule alone still asks: the customer may tick the line
    await run(member, (q) => q("update public.quote_lines set discount_bp = null where quote_id = $1 and is_optional", [quote]));
    expect(((await state(member, quote)).steps as Row[]).map((step) => step.kind)).toEqual(["quote_amount"]);
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
  });

  it("only a change of price or discount voids the approval: title, notes, customer keep it (owner (563) ב)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const quote = await newQuote(member, 2000);
    const contact = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח אחר') returning id", [org])).id);
    const request = (await ask(member, quote)).id as string;
    await decide(manager, request, "approve");
    await run(member, (q) => q("update public.quotes set contact_id = $2, title = 'כותרת אחרת', notes = 'הערה', valid_until = current_date + 30 where id = $1", [quote, contact]));
    expect(await state(member, quote)).toMatchObject({ approved: true, request: { status: "approved", changed: false } });
    await run(member, (q) => q("update public.quotes set discount_bp = 100 where id = $1", [quote]));
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    await run(member, (q) => q("update public.quotes set discount_bp = null where id = $1", [quote]));
    await send(member, quote);
  });

  it("owners and admins never need an approval (owner (569) ב)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 0, requester_roles: ["member", "manager"], approver_kind: "role", approver_role: "owner" });
    await send(admin, await newQuote(admin, 5000));
    expect((await pgError(rule(owner, { kind: "quote_discount", threshold_bp: 0, requester_roles: ["admin"], approver_kind: "role", approver_role: "owner" }))).code).toBe("23514");
    expect((await pgError(send(manager, await newQuote(manager, 5000)))).hint).toBe("approval:required");
  });

  it("a product line typed below its catalog or price-list price counts as a discount (owner (562) ב)", async () => {
    await clearRules();
    await features(org, { ...ON, products: true, price_lists: true });
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const product = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר', 10000) returning id", [org])).id,
    );
    const priced = async (price: number) => {
      const quote = await newQuote(member);
      await run(member, (q) => q("delete from public.quote_lines where quote_id = $1", [quote]));
      await run(member, (q) =>
        q("insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot, price_source) values ($1, $2, $3, 'מוצר', $4, 'manual')", [org, quote, product, price]),
      );
      return quote;
    };
    // 95 ₪ against 100 ₪: 5%, under the ceiling
    const small = await priced(9500);
    expect(await state(member, small)).toMatchObject({ needed: false, below_list: true, discount_bp: 500 });
    await send(member, small);
    // 80 ₪: 20%, above it
    const big = await priced(8000);
    expect(await state(member, big)).toMatchObject({ needed: true, below_list: true, discount_bp: 2000 });
    expect((await pgError(send(member, big))).hint).toBe("approval:required");
    // owner (575) ב: a customer's price list never lowers the reference; only owners, admins and catalog editors set it
    const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון') returning id", [org])).id);
    await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 8000)", [org, list, product]));
    expect(
      (await pgError(run(member, (q) => q("insert into public.contacts (organization_id, first_name, price_list_id) values ($1, 'לקוח מחירון', $2)", [org, list])))).hint,
    ).toBe("customer_price_list:forbidden");
    const customer = await run(member, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח מחירון') returning id", [org])).id,
    );
    await run(owner, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [customer, list]));
    const withList = await priced(8000);
    // RVW-157: a deal's quote is judged by the deal's customer, so the customer goes on the deal
    await run(member, (q) => q("update public.deals set contact_id = $2 where id = (select deal_id from public.quotes where id = $1)", [withList, customer]));
    expect(await state(member, withList)).toMatchObject({ needed: true, below_list: true, discount_bp: 2000 });
    // a line priced from that list (made by the owner, so approved) is not a discount
    await run(member, (q) => q("update public.quote_lines set price_source = 'price_list', price_list_id = $2 where quote_id = $1", [withList, list]));
    expect(await state(member, withList)).toMatchObject({ needed: false, below_list: false, discount_bp: 0 });
    // below the list's own price it counts again, against the catalog
    await run(member, (q) => q("update public.quote_lines set unit_price_agorot = 7000 where quote_id = $1", [withList]));
    expect(await state(member, withList)).toMatchObject({ needed: true, below_list: true, discount_bp: 3000 });
    await features(org, ON);
  });

  it("the discount is judged on the worst set the customer can accept, not on every line (delta review H-1)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const optional = (quote: string, price: number) =>
      run(member, (q) =>
        q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot, is_optional) values ($1, $2, 'רשות', $3, true)", [org, quote, price]),
      );
    // 100 ₪ at 50%, and an optional 100,000 ₪ line without a discount: accepting only the first line is 50%
    const first = await newQuote(member, 5000);
    await optional(first, 10000000);
    expect(await state(member, first)).toMatchObject({ needed: true, discount_bp: 5000 });
    expect((await pgError(send(member, first))).hint).toBe("approval:required");
    // 100 ₪ with 90 ₪ off as an amount, and an optional 10,000 ₪ line: 90%
    const second = await newQuote(member);
    await run(member, (q) => q("update public.quote_lines set discount_agorot = 9000 where quote_id = $1", [second]));
    await optional(second, 1000000);
    expect(await state(member, second)).toMatchObject({ needed: true, discount_bp: 9000 });
    expect((await pgError(send(member, second))).hint).toBe("approval:required");
  });

  it("a line priced from a price list counts only while the list is not approved; a list's approval is given once and voided by its edit (owner (575) ב)", async () => {
    await clearRules();
    await features(org, { ...ON, products: true, price_lists: true, granular_permissions: true });
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    // a catalog editor who is not an admin
    await asAdmin((q) =>
      q(
        "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
        [org, other.id],
      ),
    );
    const product = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר VIP', 10000) returning id", [org])).id,
    );
    const vip = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP') returning id", [org])).id);
    await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]));
    const listState = (u: U) => run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_state($1, 'price_list', $2) as r", [org, vip])).r);
    // last changed by the owner: approved without a request
    expect(await listState(other)).toMatchObject({ needed: false, approved: false });
    const quote = await newQuote(member);
    await run(member, (q) => q("delete from public.quote_lines where quote_id = $1", [quote]));
    await run(member, (q) =>
      q("insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot, price_source, price_list_id) values ($1, $2, $3, 'מוצר', 1000, 'price_list', $4)", [
        org,
        quote,
        product,
        vip,
      ]),
    );
    // review of 575 ב, item 1: an approved list that is not the customer's own leaves the catalog reference
    expect(await state(member, quote)).toMatchObject({ needed: true, below_list: true, discount_bp: 9000 });
    // the owner gives a customer that list: the customer's own approved list is no discount
    const vipCustomer = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id) values ($1, 'לקוח VIP', $2) returning id", [org, vip])).id,
    );
    // RVW-157: a deal's quote is judged by the deal's customer, so the customer goes on the deal
    await run(member, (q) => q("update public.deals set contact_id = $2 where id = (select deal_id from public.quotes where id = $1)", [quote, vipCustomer]));
    expect(await state(member, quote)).toMatchObject({ needed: false, below_list: false, discount_bp: 0 });
    // the catalog editor changes a price: the list needs its approval (90%), and the line counts against the catalog
    await run(other, (q) => q("update public.price_list_lines set price_agorot = 1100 where price_list_id = $1", [vip]));
    expect(await listState(other)).toMatchObject({ needed: true, approved: false, discount_bp: 8900 });
    expect(await state(member, quote)).toMatchObject({ needed: true, below_list: true, discount_bp: 9000 });
    expect((await pgError(send(member, quote))).hint).toBe("approval:required");
    // a member who does not edit the catalog cannot ask for it
    expect((await pgError(run(member, (q) => q("select public.approval_request($1, 'price_list', $2)", [org, vip])))).code).toBe("42501");
    const request = await run(other, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'price_list', $2, null) as r", [org, vip])).r);
    expect(await inbox(owner)).toMatchObject({ waiting: expect.arrayContaining([expect.objectContaining({ id: request.id, subject_type: "price_list" })]) });
    await decide(owner, request.id as string, "approve");
    expect(await listState(other)).toMatchObject({ approved: true });
    // the line at 1,000 is below the approved list's 1,100: still a discount; at 1,100 it is none
    expect(await state(member, quote)).toMatchObject({ needed: true });
    await run(member, (q) => q("update public.quote_lines set unit_price_agorot = 1100 where quote_id = $1", [quote]));
    expect(await state(member, quote)).toMatchObject({ needed: false, discount_bp: 0 });
    // editing the list voids the approval: dates, switching off and on, a tier
    await run(other, (q) => q("update public.price_lists set valid_to = current_date + 30 where id = $1", [vip]));
    expect(await listState(other)).toMatchObject({ approved: false });
    expect(await state(member, quote)).toMatchObject({ needed: true, discount_bp: 8900 });
    await features(org, ON);
  });

  it("the real erasure path empties the notes of a sent quote's request (delta review)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const quote = await newQuote(member, 2000);
    const request = (await ask(member, quote, "הערה עם פרטים")).id as string;
    await decide(manager, request, "approve", "מאושר לדנה");
    await send(member, quote);
    const deal = await asAdmin(async (q) => (await one<{ deal_id: string }>(q, "select deal_id from public.quotes where id = $1", [quote])).deal_id);
    await run(owner, (q) => q("update public.deals set deleted_at = now() where id = $1", [deal]));
    await run(owner, (q) => q("delete from public.deals where id = $1", [deal]));
    await run(owner, (q) => q("select public.audit_erase_record($1, 'deals', $2)", [org, deal]));
    expect(await asAdmin(async (q) => one<Row>(q, "select note, decision_note, status from public.approval_requests where id = $1", [request]))).toEqual({
      note: null,
      decision_note: null,
      status: "approved",
    });
    const entries = await asAdmin(async (q) => (await q<{ changes: unknown }>("select changes from public.audit_log where entity_type = 'approval_requests' and entity_id = $1", [request])).rows);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => JSON.stringify(e.changes) === '{"erased":true}')).toBe(true);
  });

  it("an erasure of the quote's deal or contact empties the request notes and their audit entries (review M2)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const quote = await newQuote(member, 2000);
    const request = (await ask(member, quote, "הערה עם שם")).id as string;
    await decide(manager, request, "decline", "סיבה עם שם");
    const deal = await asAdmin(async (q) => (await one<{ deal_id: string }>(q, "select deal_id from public.quotes where id = $1", [quote])).deal_id);
    // the entry app.audit_erase_core ends with
    await asAdmin((q) => q("insert into public.audit_log (organization_id, action, entity_type, entity_id, changes) values ($1, 'erase', 'deals', $2, '{}')", [org, deal]));
    const row = await asAdmin(async (q) => one<Row>(q, "select note, decision_note, status from public.approval_requests where id = $1", [request]));
    expect(row).toEqual({ note: null, decision_note: null, status: "declined" });
    const entries = await asAdmin(async (q) => (await q<{ changes: unknown }>("select changes from public.audit_log where entity_type = 'approval_requests' and entity_id = $1", [request])).rows);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => JSON.stringify(e.changes) === '{"erased":true}')).toBe(true);
  });

  it("the approvals page answers no quote title (the page reads titles under the caller's RLS; review L1)", async () => {
    await clearRules();
    await rule(owner, { kind: "quote_discount", threshold_bp: 1000, requester_roles: ["member"], approver_kind: "team_manager" });
    const quote = await newQuote(member, 2000);
    await ask(member, quote);
    const box = await inbox(manager);
    expect(box.waiting.length).toBeGreaterThan(0);
    expect(box.waiting.every((w) => !("quote_title" in w))).toBe(true);
    expect((await inbox(member)).mine.every((w) => !("quote_title" in w))).toBe(true);
  });

  it("requests stay inside their business and are not written by clients", async () => {
    const quote = await newQuote(member, 2500);
    const request = (await ask(member, quote)).id as string;
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.approval_requests where id = $1", [request])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.approval_rules where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("select public.approval_request_quote($1, $2)", [org, quote])))).code).toBe("42501");
    expect(await asUser(outsider.id, async (q) => (await one<{ r: Row }>(q, "select public.quote_approval_state($1, $2) as r", [org, quote])).r)).toEqual({ allowed: false });
    expect(await asUser(outsider.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_inbox($1) as r", [org])).r)).toEqual({ allowed: false });
    expect((await pgError(run(member, (q) => q("update public.approval_requests set status = 'approved' where id = $1", [request]))))).toMatchObject({ code: "42501" });
    expect((await pgError(run(owner, (q) => q("delete from public.approval_requests where id = $1", [request]))))).toMatchObject({ code: "42501" });
    expect(await state(viewer, quote)).toEqual({ allowed: false });
    void team;
  });
});
