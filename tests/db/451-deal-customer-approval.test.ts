import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;
const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

/**
 * ANS-644 (owner (644) ב, migration _deal_customer_approval.sql): a rep's change of a won deal's customer to one whose
 * price needs an approval is asked through the approvals mechanism, and takes effect only after the approval.
 */
describe("ANS-644: a won deal's customer change asks for an approval", () => {
  let owner: U, manager: U, member: U;
  let org: string, pipelineId: string, openStage: string, wonStage: string;
  let product: string, vip: string, customerA: string, customerY: string, customerZ: string;

  beforeAll(async () => {
    owner = await createUser("a644-owner");
    org = await createOrg(owner.id, "עסק החלפת לקוח");
    manager = await addMember(org, owner.id, "manager", "a644-manager");
    member = await addMember(org, owner.id, "member", "a644-member");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
        org,
        JSON.stringify({ quotes: true, discounts: true, approvals: true, orders: true, products: true, price_lists: true }),
      ]),
    );
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    await asUser(owner.id, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    await asAdmin(async (q) => {
      const team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, manager.id, member.id]);
    });
    await asUser(owner.id, async (q) => {
      await q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind) values ($1, 'quote_discount', 1000, '{member}', 'team_manager')", [org]);
      product = (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר', 10000) returning id", [org])).id;
      vip = (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP') returning id", [org])).id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]);
      customerA = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id, owner_id) values ($1, 'א עם מחירון', $2, $3) returning id", [org, vip, member.id])).id;
      customerY = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'י בלי מחירון', $2) returning id", [org, member.id])).id;
      customerZ = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'ז בלי מחירון', $2) returning id", [org, member.id])).id;
    });
  });

  // a deal of A priced from A's own list (no discount for A), won by the member
  const wonDeal = async () => {
    const deal = await asUser(member.id, async (q) => {
      const id = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          openStage,
          customerA,
          member.id,
        ])
      ).id;
      await q(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 1000, 'price_list', $4)",
        [org, id, product, vip],
      );
      await q("update public.deals set stage_id = $2 where id = $1", [id, wonStage]);
      return id;
    });
    return deal;
  };
  const contactOf = (deal: string) => asAdmin(async (q) => (await one<{ c: string }>(q, "select contact_id as c from public.deals where id = $1", [deal])).c);
  const moveToY = (user: U, deal: string) => asUser(user.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, customerY]));
  const ask = (deal: string, contact: string | null = customerY) =>
    asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_request_deal_customer($1, $2, $3, null, 'לקוח אחר') as r", [org, deal, contact])).r);
  const decide = (request: string, decision: string, note: string | null = null) =>
    asUser(manager.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_decide($1, $2, $3, $4) as r", [org, request, decision, note])).r);

  it("the rep's change asks, stays unchanged until approved, then succeeds", async () => {
    const deal = await wonDeal();
    expect((await pgError(moveToY(member, deal))).hint).toBe("approval:deal_customer_required");
    const asked = await ask(deal);
    expect(asked).toMatchObject({ status: "pending" });
    const request = String(asked.id);
    const row = await asAdmin(async (q) => one<Row>(q, "select subject_type, deal_id, discount_bp, customer_change from public.approval_requests where id = $1", [request]));
    expect(row).toMatchObject({ subject_type: "deal", deal_id: deal, discount_bp: 9000, customer_change: { contact_id: customerY, company_id: null } });
    // the approver is told
    expect(
      await asAdmin(async (q) =>
        (await one<{ c: number }>(q, "select count(*)::int as c from public.notifications where user_id = $1 and type = 'approval' and entity_id = $2", [manager.id, request])).c,
      ),
    ).toBe(1);
    // the approver sees it, not changed; the deal page's state answers it too
    const inbox = await asUser(manager.id, async (q) => (await one<{ r: { waiting: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
    expect(inbox.waiting.find((w) => w.id === request)).toMatchObject({ changed: false, customer_change: { contact_id: customerY, company_id: null } });
    // a second ask while pending is refused; the change is still refused
    expect((await pgError(ask(deal))).hint).toBe("approval:pending");
    expect((await pgError(moveToY(member, deal))).hint).toBe("approval:deal_customer_required");
    expect(await contactOf(deal)).toBe(customerA);
    expect(await decide(request, "approve")).toMatchObject({ status: "approved" });
    // asking again answers approved; the change now succeeds
    expect(await ask(deal)).toMatchObject({ status: "approved" });
    await moveToY(member, deal);
    expect(await contactOf(deal)).toBe(customerY);
    const state = await asUser(member.id, async (q) => (await one<{ r: { approved: boolean; request: Row } }>(q, "select public.approval_state($1, 'deal', $2) as r", [org, deal])).r);
    expect(state.approved).toBe(true);
    expect(state.request).toMatchObject({ status: "approved", changed: false });
    // the approval holds for those lines and that customer only: a line price change needs a new approval
    expect(
      (await pgError(asUser(member.id, (q) => q("update public.deal_lines set unit_price_agorot = 900 where deal_id = $1", [deal])))).hint,
    ).toBe("approval:deal_required");
  });

  it("an approval covers exactly the customer it was asked for", async () => {
    const deal = await wonDeal();
    const moveTo = (contact: string) => asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, contact]));
    const asked = await ask(deal);
    expect(await decide(String(asked.id), "approve")).toMatchObject({ status: "approved" });
    // Z needs the same discount step as Y, but the approval was for Y: refused, the deal keeps A
    expect((await pgError(moveTo(customerZ))).hint).toBe("approval:deal_customer_required");
    expect(await contactOf(deal)).toBe(customerA);
    // Y passes; then a later change from Y to Z needs its own approval
    await moveTo(customerY);
    expect(await contactOf(deal)).toBe(customerY);
    expect((await pgError(moveTo(customerZ))).hint).toBe("approval:deal_customer_required");
    expect(await contactOf(deal)).toBe(customerY);
    // asking for Z is a new request, not "approved"
    expect(await ask(deal, customerZ)).toMatchObject({ status: "pending" });
  });

  it("review H1: an ordinary deal approval holds only for the customer it was judged for", async () => {
    // A's deal with a line priced below A's list (a step against the catalog), approved as an ordinary deal request
    const deal = await asUser(member.id, async (q) => {
      const id = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          openStage,
          customerA,
          member.id,
        ])
      ).id;
      await q(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 800, 'price_list', $4)",
        [org, id, product, vip],
      );
      return id;
    });
    const asked = await asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'deal', $2, null) as r", [org, deal])).r);
    expect(asked).toMatchObject({ status: "pending" });
    expect(
      await asAdmin(async (q) => (await one<{ c: Row }>(q, "select deal_customer as c from public.approval_requests where id = $1", [asked.id])).c),
    ).toEqual({ contact_id: customerA, company_id: null });
    expect(await decide(String(asked.id), "approve")).toMatchObject({ status: "approved" });
    await asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, wonStage]));
    // the same lines for Y: the approval was for A, so the move is refused and the deal keeps A
    expect((await pgError(moveToY(member, deal))).hint).toBe("approval:deal_customer_required");
    expect(await contactOf(deal)).toBe(customerA);
    // a deal request with no recorded customer never holds
    await asAdmin((q) => q("update public.approval_requests set deal_customer = null where id = $1", [asked.id]));
    expect(
      (await pgError(asUser(member.id, (q) => q("update public.deal_lines set quantity = 2 where deal_id = $1", [deal])))).hint,
    ).toBe("approval:deal_required");
  });

  it("review H1: a pending ordinary request whose deal changed customer is voided when decided", async () => {
    const deal = await asUser(member.id, async (q) => {
      const id = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          openStage,
          customerA,
          member.id,
        ])
      ).id;
      await q(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 800, 'price_list', $4)",
        [org, id, product, vip],
      );
      return id;
    });
    const asked = await asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'deal', $2, null) as r", [org, deal])).r);
    await moveToY(member, deal);
    const state = await asUser(member.id, async (q) => (await one<{ r: { request: Row } }>(q, "select public.approval_state($1, 'deal', $2) as r", [org, deal])).r);
    expect(state.request).toMatchObject({ status: "pending", changed: true });
    expect(await decide(String(asked.id), "approve")).toMatchObject({ status: "voided" });
  });

  it("a declined or withdrawn request leaves the customer unchanged", async () => {
    const deal = await wonDeal();
    const asked = await ask(deal);
    expect(await decide(String(asked.id), "decline", "לא מתאים")).toMatchObject({ status: "declined" });
    expect((await pgError(moveToY(member, deal))).hint).toBe("approval:deal_customer_required");
    expect(await contactOf(deal)).toBe(customerA);
    const again = await ask(deal);
    expect(
      await asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_withdraw($1, $2) as r", [org, again.id])).r),
    ).toMatchObject({ status: "withdrawn" });
    expect((await pgError(moveToY(member, deal))).hint).toBe("approval:deal_customer_required");
  });

  it("a change that needs nothing, a deal that is not won, and a customer the rep cannot read", async () => {
    const deal = await wonDeal();
    // the same customer
    expect(await ask(deal, customerA)).toMatchObject({ status: "not_needed" });
    const hidden = await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      return (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'נסתר', $2) returning id", [org, owner.id])).id;
    });
    try {
      expect((await pgError(ask(deal, hidden))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
    // an open deal's customer change is not judged
    const open = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'פתוחה', $2, $3, $4, $5) returning id", [org, pipelineId, openStage, customerA, member.id])).id,
    );
    expect(await ask(open)).toMatchObject({ status: "not_needed" });
  });

  it("owners and admins change the customer directly", async () => {
    const deal = await wonDeal();
    await moveToY(owner, deal);
    expect(await contactOf(deal)).toBe(customerY);
  });

  it("the shape of customer_change holds only on a deal request", async () => {
    const error = await pgError(
      asAdmin((q) =>
        q(
          "insert into public.approval_requests (organization_id, subject_type, price_list_id, requested_by, requester_role, fingerprint, steps, status, customer_change) values ($1, 'price_list', $2, $3, 'member', 'x', '[]', 'pending', '{\"contact_id\": null, \"company_id\": null}')",
          [org, vip, member.id],
        ),
      ),
    );
    expect(error.code).toBe("23514");
  });
});
