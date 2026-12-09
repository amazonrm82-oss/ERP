import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * APR / DSC-02 continued (owner (572) ב, (574) א): the quote_discount ceiling also binds order drafts (order_confirm) and
 * deal lines (order_from_deal and a person's move of the deal into won); quote_win_deal, quick sales and server writes
 * are not judged; owners and admins never need an approval.
 */
describe("approvals on orders and deals (APR, DSC-02; owner 572, 574)", () => {
  let owner: U, admin: U, manager: U, member: U, stranger: U, outsider: U;
  let org: string;
  let pipelineId: string, openStage: string, wonStage: string;
  let contact: string;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[]) => (await q<T>(sql, params)).rows[0];
  const features = (f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(f)]));
  const ON = { quotes: true, discounts: true, approvals: true, orders: true, products: true };

  const newDeal = (u: U, discountBp: number | null) =>
    run(u, async (q) => {
      const deal = (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
          [org, pipelineId, openStage, contact, u.id],
        )
      ).id;
      await q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, $3)", [
        org,
        deal,
        discountBp,
      ]);
      return deal;
    });
  const win = (u: U, deal: string) => run(u, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, wonStage]));
  const status = (deal: string) => asAdmin(async (q) => (await one<{ status: string }>(q, "select status::text from public.deals where id = $1", [deal])).status);
  const newOrder = (u: U, discountBp: number | null, customer: string = contact) =>
    run(u, async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, customer])).id;
      await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, $3)", [org, id, discountBp]);
      return id;
    });
  const confirm = (u: U, id: string) => run(u, (q) => q("select public.order_confirm($1, $2)", [org, id]));
  const ask = (u: U, type: "order" | "deal", id: string) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, $2, $3) as r", [org, type, id])).r);
  const decide = (u: U, request: string, decision: "approve" | "decline", note: string | null = null) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_decide($1, $2, $3, $4) as r", [org, request, decision, note])).r);
  const state = (u: U, type: "order" | "deal", id: string) =>
    run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_state($1, $2, $3) as r", [org, type, id])).r);

  beforeAll(async () => {
    owner = await createUser("aod-owner");
    org = await createOrg(owner.id, "עסק אישורי הזמנות");
    admin = await addMember(org, owner.id, "admin", "aod-admin");
    manager = await addMember(org, owner.id, "manager", "aod-manager");
    member = await addMember(org, owner.id, "member", "aod-member");
    stranger = await addMember(org, owner.id, "member", "aod-stranger");
    outsider = await createUser("aod-outsider");
    await createOrg(outsider.id, "עסק זר");
    await features(ON);
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    await run(owner, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    contact = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח') returning id", [org])).id);
    await asAdmin(async (q) => {
      const team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, member.id]);
    });
    await run(owner, (q) =>
      q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind) values ($1, 'quote_discount', 1000, '{member}', 'team_manager')", [org]),
    );
  });

  it("an order draft above the ceiling is numbered only with an approval of its current pricing", async () => {
    await confirm(member, await newOrder(member, 500));
    const order = await newOrder(member, 2000);
    expect((await pgError(confirm(member, order))).hint).toBe("approval:order_required");
    expect(await state(member, "order", order)).toMatchObject({ allowed: true, needed: true, approved: false, discount_bp: 2000 });
    const request = (await ask(member, "order", order)).id as string;
    expect((await pgError(ask(member, "order", order))).hint).toBe("approval:pending");
    expect(await decide(manager, request, "approve")).toMatchObject({ status: "approved" });
    // a price change voids it
    await run(member, (q) => q("update public.order_lines set unit_price_agorot = 9000 where order_id = $1", [order]));
    expect((await pgError(confirm(member, order))).hint).toBe("approval:order_required");
    await run(member, (q) => q("update public.order_lines set unit_price_agorot = 10000 where order_id = $1", [order]));
    await confirm(member, order);
    // owners and admins never need one
    await confirm(admin, await newOrder(admin, 5000));
    // an order request is read by the requester, not by an outsider
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.approval_requests where id = $1", [request])).rowCount)).toBe(0);
    expect(await run(member, async (q) => (await q("select id from public.approval_requests where id = $1", [request])).rowCount)).toBe(1);
  });

  it("a person's move of a deal into won is refused above the ceiling, until its lines are approved", async () => {
    await win(member, await newDeal(member, 500));
    const deal = await newDeal(member, 2000);
    const refused = await pgError(win(member, deal));
    expect(refused.hint).toBe("approval:deal_required");
    expect(await status(deal)).toBe("open");
    const request = (await ask(member, "deal", deal)).id as string;
    expect((await pgError(win(member, deal))).hint).toBe("approval:deal_required");
    expect(await decide(manager, request, "approve")).toMatchObject({ status: "approved" });
    // a line change after the approval voids it
    await run(member, (q) => q("update public.deal_lines set quantity = 2 where deal_id = $1", [deal]));
    expect((await pgError(win(member, deal))).hint).toBe("approval:deal_required");
    await run(member, (q) => q("update public.deal_lines set quantity = 1 where deal_id = $1", [deal]));
    await win(member, deal);
    expect(await status(deal)).toBe("won");
    // the order from the won deal copies the approved lines
    await run(member, (q) => q("select public.order_from_deal($1, $2)", [org, deal]));
  });

  it("order_from_deal checks the deal's current lines; owners, admins and server writes are not judged", async () => {
    const deal = await newDeal(member, 3000);
    // won by the owner (exempt), then the member asks for an order of the unapproved lines
    await win(owner, deal);
    expect((await pgError(run(member, (q) => q("select public.order_from_deal($1, $2)", [org, deal]))))).toMatchObject({ hint: "approval:deal_required" });
    // a server write (an automation, an import) moves a deal into won without a person's session
    const other = await newDeal(member, 3000);
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [other, wonStage]));
    expect(await status(other)).toBe("won");
    // an admin wins too
    const third = await newDeal(member, 3000);
    await win(admin, third);
    expect(await status(third)).toBe("won");
  });

  it("winning from an accepted quote is exempt (public.quote_win_deal)", async () => {
    const deal = await newDeal(member, 3000);
    const quote = await run(member, async (q) =>
      (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, contact_id) values ($1, 'הצעה', $2, $3) returning id", [org, deal, contact])).id,
    );
    await run(member, (q) => q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot) values ($1, $2, 'שורה', 10000)", [org, quote]));
    await run(member, (q) => q("select public.quote_send($1, $2)", [org, quote]));
    await asAdmin((q) => q("update public.quotes set status = 'accepted' where id = $1", [quote]));
    // the quote's lines replace the deal's, then the deal is won: not judged again
    await run(member, (q) =>
      q("select public.quote_win_deal(p_org => $1, p_quote => $2, p_stage => $3, p_amount_agorot => null, p_closed_at => now())", [org, quote, wonStage]),
    );
    expect(await status(deal)).toBe("won");
    // the setting is honoured only for an accepted quote of that very deal
    const second = await newDeal(member, 3000);
    const forged = await pgError(
      run(member, async (q) => {
        await q("select set_config('app.quote_win', $1, true)", [quote]);
        await q("update public.deals set stage_id = $2 where id = $1", [second, wonStage]);
      }),
    );
    expect(forged.hint).toBe("approval:deal_required");
  });

  it("an order or deal request is read by whoever reads its subject, the requester, owners and admins", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const deal = await newDeal(member, 2500);
      const dealRequest = (await ask(member, "deal", deal)).id as string;
      // a contact of the member's team (the shared one was made before the team existed)
      const teamContact = await run(member, async (q) =>
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח של הצוות') returning id", [org])).id,
      );
      const order = await newOrder(member, 2500, teamContact);
      const orderRequest = (await ask(member, "order", order)).id as string;
      const reads = (u: U, id: string) => run(u, async (q) => (await q("select id from public.approval_requests where id = $1", [id])).rowCount);
      for (const id of [dealRequest, orderRequest]) {
        for (const u of [member, manager, admin, owner]) expect(await reads(u, id), u.email).toBe(1);
        expect(await reads(stranger, id)).toBe(0);
        expect(await asUser(outsider.id, async (q) => (await q("select id from public.approval_requests where id = $1", [id])).rowCount)).toBe(0);
      }
      expect(await state(stranger, "deal", deal)).toEqual({ allowed: false });
      expect((await pgError(ask(stranger, "deal", deal))).code).toBe("42501");
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("a deal cannot be won with an unapproved discount by inserting it won or by changing its lines after the win (review F1)", async () => {
    // (A) inserted straight into a won stage, then a 50% line
    const insertedWon = await run(member, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          wonStage,
          contact,
          member.id,
        ])
      ).id,
    );
    expect(await status(insertedWon)).toBe("won");
    const lineA = await pgError(
      run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 5000)", [org, insertedWon])),
    );
    expect(lineA.hint).toBe("approval:deal_required");
    // (B) won with a clean line, then the line gets 40%
    const clean = await newDeal(member, null);
    await win(member, clean);
    expect((await pgError(run(member, (q) => q("update public.deal_lines set discount_bp = 4000 where deal_id = $1", [clean]))))).toMatchObject({ hint: "approval:deal_required" });
    // within the ceiling stays allowed; removing a line that leaves it clean too
    await run(member, (q) => q("update public.deal_lines set discount_bp = 500 where deal_id = $1", [clean]));
    // an approved deal: a change that voids the approval and raises the discount is refused; one that does not raise it
    // is refused too (third review: only a purely corrective write passes on a won deal over the ceiling); the owner and
    // server writes are not judged
    const approved = await newDeal(member, 2000);
    const request = (await ask(member, "deal", approved)).id as string;
    await decide(manager, request, "approve");
    await win(member, approved);
    expect((await pgError(run(member, (q) => q("update public.deal_lines set discount_bp = 3000 where deal_id = $1", [approved]))))).toMatchObject({
      hint: "approval:deal_required",
    });
    // R1 of the third review: the same ratio at a larger size, and a new line at the approved discount
    expect((await pgError(run(member, (q) => q("update public.deal_lines set quantity = 100 where deal_id = $1", [approved]))))).toMatchObject({
      hint: "approval:deal_required",
    });
    expect(
      (
        await pgError(
          run(member, (q) =>
            q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp, quantity) values ($1, $2, 'עוד', 10000, 2000, 500)", [
              org,
              approved,
            ]),
          ),
        )
      ).hint,
    ).toBe("approval:deal_required");
    // a corrective change still passes: a lower discount
    await run(member, (q) => q("update public.deal_lines set discount_bp = 1500 where deal_id = $1", [approved]));
    await run(owner, (q) => q("update public.deal_lines set quantity = 3 where deal_id = $1", [approved]));
    await asAdmin((q) => q("update public.deal_lines set discount_bp = 6000 where deal_id = $1", [approved]));
  });

  it("on a won deal over the ceiling only a corrective write passes; harmless edits are not judged (second and third review)", async () => {
    // won by the owner without an approval: a 30% line and a full-price line
    const deal = await newDeal(member, 3000);
    await run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, position) values ($1, $2, 'מחיר מלא', 10000, 5)", [org, deal]));
    await win(owner, deal);
    // harmless: the description, the order of the lines, a no-op flag
    await run(member, (q) => q("update public.deal_lines set description = 'תיאור חדש' where deal_id = $1", [deal]));
    await run(member, (q) => q("update public.deal_lines set position = position + 1 where deal_id = $1", [deal]));
    await run(member, (q) => q("update public.deal_lines set vat_exempt = vat_exempt where deal_id = $1", [deal]));
    // corrective: lowering the discount
    await run(member, (q) => q("update public.deal_lines set discount_bp = 2500 where deal_id = $1 and discount_bp is not null", [deal]));
    // worse: removing the full-price line raises the discount
    expect(
      (await pgError(run(member, (q) => q("delete from public.deal_lines where deal_id = $1 and discount_bp is null", [deal])))).hint,
    ).toBe("approval:deal_required");
    // a multi-row statement is judged once per deal: two lines raised together are refused as one
    expect(
      (await pgError(run(member, (q) => q("update public.deal_lines set discount_bp = 5000 where deal_id = $1", [deal])))).hint,
    ).toBe("approval:deal_required");
    // and two lines both lowered together pass
    await run(member, (q) => q("update public.deal_lines set discount_bp = 1000 where deal_id = $1", [deal]));
  });

  it("over the ceiling, a won deal takes no new line and no price lowering, even through a customer list (third review R2, R6)", async () => {
    // R2: owner-won at 50%; a member adds a 1,000-unit line at 49%
    const deal = await newDeal(member, 5000);
    await win(owner, deal);
    expect(
      (
        await pgError(
          run(member, (q) =>
            q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp, quantity) values ($1, $2, 'עוד', 10000, 4900, 1000)", [
              org,
              deal,
            ]),
          ),
        )
      ).hint,
    ).toBe("approval:deal_required");
    // R6 (owner (575) ב): the member cannot switch the customer's list; one the owner set never lowers the reference
    await features({ ...ON, price_lists: true });
    try {
      const product = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר R6', 10000) returning id", [org])).id);
      const vip = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP R6') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]));
      const customer = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'R6') returning id", [org])).id);
      const r6 = await run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'R6', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            customer,
            member.id,
          ])
        ).id,
      );
      await run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot) values ($1, $2, 'מוצר', $3, 10000)", [org, r6, product]));
      await win(member, r6);
      expect((await pgError(run(member, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [customer, vip])))).hint).toBe(
        "customer_price_list:forbidden",
      );
      await run(owner, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [customer, vip]));
      expect((await pgError(run(member, (q) => q("update public.deal_lines set unit_price_agorot = 1000 where deal_id = $1", [r6])))).hint).toBe(
        "approval:deal_required",
      );
    } finally {
      await features(ON);
    }
  });

  it("H1: reopening a won deal, lowering its price and winning it again is refused at the win (owner (575) ב)", async () => {
    await features({ ...ON, price_lists: true });
    try {
      const product = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר H1', 10000) returning id", [org])).id);
      const vip = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP H1') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]));
      const customer = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'H1') returning id", [org])).id);
      await run(owner, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [customer, vip]));
      const deal = await run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'H1', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            customer,
            member.id,
          ])
        ).id,
      );
      await run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot) values ($1, $2, 'מוצר', $3, 10000)", [org, deal, product]));
      await win(member, deal);
      const result = await pgError(
        run(member, async (q) => {
          await q("update public.deals set stage_id = $2 where id = $1", [deal, openStage]);
          await q("update public.deal_lines set unit_price_agorot = 1000 where deal_id = $1", [deal]);
          await q("update public.deals set stage_id = $2 where id = $1", [deal, wonStage]);
        }),
      );
      expect(result.hint).toBe("approval:deal_required");
      expect(await status(deal)).toBe("won");
      // reopened and lowered without the win: the move into won itself is refused
      await run(member, async (q) => {
        await q("update public.deals set stage_id = $2 where id = $1", [deal, openStage]);
        await q("update public.deal_lines set unit_price_agorot = 1000 where deal_id = $1", [deal]);
      });
      expect((await pgError(win(member, deal))).hint).toBe("approval:deal_required");
    } finally {
      await features(ON);
    }
  });

  it("H2: a customer the owner put on an approved list is won at the list price; later harmless edits pass (owner (575) ב)", async () => {
    await features({ ...ON, price_lists: true });
    try {
      const product = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר H2', 10000) returning id", [org])).id);
      const vip = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP H2') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]));
      const customer = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'H2') returning id", [org])).id);
      await run(owner, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [customer, vip]));
      const deal = await run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'H2', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            customer,
            member.id,
          ])
        ).id,
      );
      await run(member, (q) =>
        q("insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 1000, 'price_list', $4)", [
          org,
          deal,
          product,
          vip,
        ]),
      );
      expect(await state(member, "deal", deal)).toMatchObject({ needed: false, discount_bp: 0 });
      await win(member, deal);
      expect(await status(deal)).toBe("won");
      await run(member, (q) => q("update public.deal_lines set quantity = 2 where deal_id = $1", [deal]));
      await run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שירות', 5000)", [org, deal]));
      expect(await state(member, "deal", deal)).toMatchObject({ needed: false });
    } finally {
      await features(ON);
    }
  });

  it("each corrective condition holds: a raised amount discount, vat_exempt, billing or a new price list are refused (fourth review)", async () => {
    const wonWith = async (sql: string, params: unknown[]) => {
      const deal = await run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            contact,
            member.id,
          ])
        ).id,
      );
      await run(member, (q) => q(sql, [org, deal, ...params]));
      await win(owner, deal);
      return deal;
    };
    const refused = async (deal: string, set: string, params: unknown[] = []) =>
      expect((await pgError(run(member, (q) => q(`update public.deal_lines set ${set} where deal_id = $1`, [deal, ...params])))).hint, set).toBe("approval:deal_required");
    // an amount discount of 30 ₪ on 100 ₪ (over the 10% ceiling), owner-won
    const byAmount = await wonWith("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_agorot) values ($1, $2, 'שורה', 10000, 3000)", []);
    await refused(byAmount, "discount_agorot = 4000");
    await run(member, (q) => q("update public.deal_lines set discount_agorot = 2500 where deal_id = $1", [byAmount]));
    // a 30% line: vat_exempt and billing changes are not corrective
    const byPercent = await wonWith("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 3000)", []);
    await refused(byPercent, "vat_exempt = not vat_exempt");
    await refused(byPercent, "billing = 'monthly'");
    // a product line priced 30% under the product: naming a price list is refused, clearing one is allowed
    await features({ ...ON, price_lists: true });
    try {
      const product = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר תנאים', 10000) returning id", [org])).id,
      );
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון תנאים') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 9500)", [org, list, product]));
      const plain = await wonWith(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot) values ($1, $2, 'מוצר', $3, 7000)",
        [product],
      );
      await refused(plain, "price_list_id = $2, price_source = 'price_list'", [list]);
      const listed = await wonWith(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 7000, 'price_list', $4)",
        [product, list],
      );
      await run(member, (q) => q("update public.deal_lines set price_list_id = null, price_source = 'manual' where deal_id = $1", [listed]));
    } finally {
      await features(ON);
    }
  });

  it("deleting a price list used by a won deal's line is not judged (the FK set-null; second review)", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    try {
      await run(owner, (q) => q("select public.set_member_permissions($1, $2, '{edit_catalog}')", [org, member.id]));
      const product = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר במחירון', 10000) returning id", [org])).id,
      );
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון למחיקה') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 9000)", [org, list, product]));
      const deal = await newDeal(member, 3000);
      await run(member, (q) =>
        q("insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 9000, 'price_list', $4)", [
          org,
          deal,
          product,
          list,
        ]),
      );
      await win(owner, deal);
      await run(member, (q) => q("delete from public.price_list_lines where price_list_id = $1", [list]));
      expect(await run(member, async (q) => (await q("delete from public.price_lists where id = $1", [list])).rowCount)).toBe(1);
    } finally {
      await run(owner, (q) => q("select public.set_member_permissions($1, $2, '{}')", [org, member.id]));
      await features(ON);
    }
  });

  it("quote_win_deal is exempt only when the quote's lines replaced the deal's, and only for an accepted quote (review F2, F8)", async () => {
    const acceptedQuoteOf = async (deal: string, discountBp: number | null, accept = true) => {
      const quote = await run(member, async (q) =>
        (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, contact_id) values ($1, 'הצעה', $2, $3) returning id", [org, deal, contact])).id,
      );
      await run(member, (q) =>
        q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, $3)", [org, quote, discountBp]),
      );
      await asAdmin((q) => q("update public.approval_rules set is_active = false where organization_id = $1", [org]));
      await run(member, (q) => q("select public.quote_send($1, $2)", [org, quote]));
      await asAdmin((q) => q("update public.approval_rules set is_active = true where organization_id = $1", [org]));
      if (accept) await asAdmin((q) => q("update public.quotes set status = 'accepted' where id = $1", [quote]));
      return quote;
    };
    const winByQuote = (quote: string) =>
      run(member, (q) => q("select public.quote_win_deal(p_org => $1, p_quote => $2, p_stage => $3, p_amount_agorot => null, p_closed_at => now())", [org, quote, wonStage]));
    // the quote's discounted line cannot replace the deal's without the discounts key: the deal's own 30% line is judged
    const deal = await newDeal(member, 3000);
    const quote = await acceptedQuoteOf(deal, 500);
    await features({ ...ON, discounts: false });
    try {
      expect((await pgError(winByQuote(quote))).hint).toBe("approval:deal_required");
    } finally {
      await features(ON);
    }
    expect(await status(deal)).toBe("open");
    // a quote of the same deal that is not accepted does not open the exemption
    const sentOnly = await newDeal(member, 3000);
    const notAccepted = await acceptedQuoteOf(sentOnly, null, false);
    const forged = await pgError(
      run(member, async (q) => {
        await q("select set_config('app.quote_win', $1, true)", [notAccepted]);
        await q("update public.deals set stage_id = $2 where id = $1", [sentOnly, wonStage]);
      }),
    );
    expect(forged.hint).toBe("approval:deal_required");
    // owner (661) ב: the quick sale's setting no longer exempts its own deal's won move, nor any other deal's
    const sale = await newDeal(member, 3000);
    expect(
      (
        await pgError(
          run(member, async (q) => {
            await q("select set_config('app.quick_sale_deal', $1, true)", [sale]);
            await q("update public.deals set stage_id = $2 where id = $1", [sale, wonStage]);
          }),
        )
      ).hint,
    ).toBe("approval:deal_required");
    expect(await status(sale)).toBe("open");
    const notSale = await newDeal(member, 3000);
    expect(
      (
        await pgError(
          run(member, async (q) => {
            await q("select set_config('app.quick_sale_deal', $1, true)", [sale]);
            await q("update public.deals set stage_id = $2 where id = $1", [notSale, wonStage]);
          }),
        )
      ).hint,
    ).toBe("approval:deal_required");
  });

  it("the amount rule binds orders; a line's list lowers the reference only while the list is approved (F8, M-1, owner (575) ב)", async () => {
    const amountRule = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.approval_rules (organization_id, kind, threshold_agorot, requester_roles, approver_kind, approver_role) values ($1, 'quote_amount', 50000, '{member}', 'role', 'admin') returning id",
          [org],
        )
      ).id,
    );
    try {
      const small = await newOrder(member, null);
      await confirm(member, small);
      const big = await newOrder(member, null);
      await run(member, (q) => q("update public.order_lines set quantity = 10 where order_id = $1", [big]));
      expect((await pgError(confirm(member, big))).hint).toBe("approval:order_required");
      // the deal's won move ignores amount rules
      const bigDeal = await newDeal(member, null);
      await run(member, (q) => q("update public.deal_lines set quantity = 10 where deal_id = $1", [bigDeal]));
      await win(member, bigDeal);
    } finally {
      await run(owner, (q) => q("delete from public.approval_rules where id = $1", [amountRule]));
    }
    await features({ ...ON, price_lists: true });
    try {
      const product = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר VIP', 10000) returning id", [org])).id,
      );
      const vip = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP') returning id", [org])).id);
      await run(owner, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]));
      const vipOrder = async (customer: string) => {
        const id = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, customer])).id);
        await run(member, (q) =>
          q("insert into public.order_lines (organization_id, order_id, name, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 1000, 'price_list', $4)", [
            org,
            id,
            product,
            vip,
          ]),
        );
        return id;
      };
      // review of 575 ב, item 1: the owner's approved list on a line of a customer who does not hold it counts against the catalog
      const other = await vipOrder(contact);
      expect(await state(member, "order", other)).toMatchObject({ needed: true, below_list: true, discount_bp: 9000 });
      expect((await pgError(confirm(member, other))).hint).toBe("approval:order_required");
      // the customer the owner put on that list: its price is no discount
      const vipContact = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח VIP') returning id", [org])).id);
      await run(owner, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [vipContact, vip]));
      const order = await vipOrder(vipContact);
      expect(await state(member, "order", order)).toMatchObject({ needed: false, below_list: false, discount_bp: 0 });
      // a catalog editor (not an admin) changes it: the list waits for its approval, its lines count against the catalog
      await asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
          [org, stranger.id],
        ),
      );
      await features({ ...ON, price_lists: true, granular_permissions: true });
      await run(stranger, (q) => q("update public.price_list_lines set price_agorot = 1100 where price_list_id = $1", [vip]));
      expect(await state(member, "order", order)).toMatchObject({ needed: true, below_list: true, discount_bp: 9000 });
      expect((await pgError(confirm(member, order))).hint).toBe("approval:order_required");
      const deal = await run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            vipContact,
            member.id,
          ])
        ).id,
      );
      await run(member, (q) =>
        q(
          "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 1100, 'price_list', $4)",
          [org, deal, product, vip],
        ),
      );
      expect((await pgError(win(member, deal))).hint).toBe("approval:deal_required");
      // the list's approval, given once, frees the deal (priced at the list's price)
      const request = await run(stranger, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'price_list', $2) as r", [org, vip])).r);
      await decide(owner, request.id as string, "approve");
      await win(member, deal);
      expect(await status(deal)).toBe("won");
    } finally {
      await features(ON);
    }
  });

  it("an admin approves order and deal requests under a team manager rule; the inbox and the count list them (573, F8)", async () => {
    const order = await newOrder(member, 2500);
    const orderRequest = (await ask(member, "order", order)).id as string;
    const deal = await newDeal(member, 2500);
    const dealRequest = (await ask(member, "deal", deal)).id as string;
    const box = await run(admin, async (q) => (await one<{ r: { waiting: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
    const waiting = box.waiting.filter((w) => w.id === orderRequest || w.id === dealRequest);
    expect(waiting.map((w) => [w.subject_type, w.subject_id]).sort()).toEqual(
      [
        ["deal", deal],
        ["order", order],
      ].sort(),
    );
    expect(await run(manager, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n)).toBeGreaterThanOrEqual(2);
    expect(await decide(admin, orderRequest, "approve")).toMatchObject({ status: "approved" });
    expect(await decide(admin, dealRequest, "approve")).toMatchObject({ status: "approved" });
    await confirm(member, order);
    await win(member, deal);
  });

  it("an erasure of the contact empties the notes of its order and deal requests and erases their audit entries (review F3)", async () => {
    const person = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוחה למחיקה') returning id", [org])).id);
    const order = await newOrder(member, 2500, person);
    const orderRequest = (await ask(member, "order", order)).id as string;
    await decide(manager, orderRequest, "approve", "מאושר ללקוחה");
    await confirm(member, order);
    const deal = await run(member, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
          org,
          pipelineId,
          openStage,
          person,
          member.id,
        ])
      ).id,
    );
    await run(member, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 2500)", [org, deal]));
    const dealRequest = (await run(member, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'deal', $2, 'הערה על הלקוחה') as r", [org, deal])).r)).id as string;
    await decide(manager, dealRequest, "decline", "סיבה עם שם");
    await run(owner, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [person]);
      await q("delete from public.contacts where id = $1", [person]);
      await q("select public.audit_erase_record($1, 'contacts', $2)", [org, person]);
    });
    for (const id of [orderRequest, dealRequest]) {
      expect(await asAdmin(async (q) => one<Row>(q, "select note, decision_note from public.approval_requests where id = $1", [id]))).toEqual({ note: null, decision_note: null });
      const entries = await asAdmin(async (q) => (await q<{ changes: unknown }>("select changes from public.audit_log where entity_type = 'approval_requests' and entity_id = $1", [id])).rows);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((e) => JSON.stringify(e.changes) === '{"erased":true}')).toBe(true);
    }
  });

  it("an erasure reaches only the requests made while the deal was the contact's (second review, item 4)", async () => {
    const mk = async (name: string) =>
      run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).id);
    const a = await mk("לקוח א");
    const b = await mk("לקוח ב");
    const unrelated = await mk("לקוח אחר");
    const dealOf = (person: string) =>
      run(member, async (q) => {
        const id = (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
            org,
            pipelineId,
            openStage,
            person,
            member.id,
          ])
        ).id;
        await q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 2500)", [org, id]);
        return id;
      });
    const askWithNote = (deal: string) =>
      run(member, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'deal', $2, 'הערה') as r", [org, deal])).r.id as string);
    // a request on the deal while it was A's
    const moved = await dealOf(a);
    const before = await askWithNote(moved);
    await run(member, (q) => q("select public.approval_withdraw($1, $2)", [org, before]));
    // the deal moves to B; a request made after that is not A's
    await run(member, (q) => q("update public.deals set contact_id = $2 where id = $1", [moved, b]));
    const after = await askWithNote(moved);
    // an unrelated contact's deal
    const other = await dealOf(unrelated);
    const otherRequest = await askWithNote(other);
    await run(owner, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [a]);
      await q("delete from public.contacts where id = $1", [a]);
      await q("select public.audit_erase_record($1, 'contacts', $2)", [org, a]);
    });
    const note = (id: string) => asAdmin(async (q) => (await one<{ note: string | null }>(q, "select note from public.approval_requests where id = $1", [id])).note);
    expect(await note(before)).toBeNull();
    expect(await note(after)).toBe("הערה");
    expect(await note(otherRequest)).toBe("הערה");
  });

  it("only owners, admins and catalog editors set a customer's price list; server writes are not judged (owner (575) ב)", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    try {
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון לקוח') returning id", [org])).id);
      const person = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח רשימה') returning id", [org])).id);
      const company = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה רשימה') returning id", [org])).id);
      const setContact = (u: U, value: string | null) => run(u, (q) => q("update public.contacts set price_list_id = $2 where id = $1", [person, value]));
      const setCompany = (u: U, value: string | null) => run(u, (q) => q("update public.companies set price_list_id = $2 where id = $1", [company, value]));
      expect((await pgError(setContact(member, list))).hint).toBe("customer_price_list:forbidden");
      expect((await pgError(setCompany(member, list))).hint).toBe("customer_price_list:forbidden");
      expect((await pgError(run(member, (q) => q("insert into public.companies (organization_id, name, price_list_id) values ($1, 'חדשה', $2)", [org, list])))).hint).toBe(
        "customer_price_list:forbidden",
      );
      // other fields of the same rows stay the member's to edit
      await run(member, (q) => q("update public.contacts set first_name = 'לקוח רשימה 2' where id = $1", [person]));
      // a catalog editor and an admin may set and clear it
      await asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
          [org, stranger.id],
        ),
      );
      await setContact(admin, list);
      // clearing is setting too
      expect((await pgError(setContact(member, null))).hint).toBe("customer_price_list:forbidden");
      const own = await run(stranger, async (q) =>
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id) values ($1, 'לקוח עורך', $2) returning id", [org, list])).id,
      );
      await run(stranger, (q) => q("update public.contacts set price_list_id = null where id = $1", [own]));
      await setCompany(admin, list);
      await setCompany(admin, null);
      // a server write is not judged
      await asAdmin((q) => q("update public.contacts set price_list_id = null where id = $1", [person]));
    } finally {
      await features(ON);
    }
  });

  it("a merge pick of a customer's price list needs the same right as a direct write (owner (575) ב)", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    try {
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון מיזוג') returning id", [org])).id);
      const pair = async (table: "contacts" | "companies") => {
        const column = table === "contacts" ? "first_name" : "name";
        const make = (name: string) =>
          run(member, async (q) => (await one<{ id: string }>(q, `insert into public.${table} (organization_id, ${column}) values ($1, $2) returning id`, [org, name])).id);
        const keep = await make("נשאר");
        const dup = await make("כפול");
        await run(owner, (q) => q(`update public.${table} set price_list_id = $2 where id = $1`, [dup, list]));
        return { keep, dup };
      };
      const merge = (u: U, type: "contact" | "company", keep: string, dup: string, picks: Record<string, string>) =>
        run(u, (q) => q("select public.merge_records($1, $2, $3, $4, $5)", [org, type, keep, dup, JSON.stringify(picks)]));
      // the team manager merges the member's records, but may not pick the duplicate's list
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id = $2", [org, manager.id]));
      const contacts = await pair("contacts");
      expect((await pgError(merge(manager, "contact", contacts.keep, contacts.dup, { price_list_id: "merge" }))).hint).toBe("customer_price_list:forbidden");
      const companies = await pair("companies");
      expect((await pgError(merge(manager, "company", companies.keep, companies.dup, { price_list_id: "merge" }))).hint).toBe("customer_price_list:forbidden");
      // without the pick the merge goes through and the kept record keeps its own (empty) list; merging away a listed
      // company is itself the company name rule's (021424): refused for the manager, done by an admin
      expect((await pgError(merge(manager, "company", companies.keep, companies.dup, {}))).hint).toBe("company:price_list_name");
      await merge(admin, "company", companies.keep, companies.dup, {});
      expect(await asAdmin(async (q) => (await one<{ price_list_id: string | null }>(q, "select price_list_id from public.companies where id = $1", [companies.keep])).price_list_id)).toBeNull();
      // a catalog editor may pick it
      await asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
          [org, manager.id],
        ),
      );
      await merge(manager, "contact", contacts.keep, contacts.dup, { price_list_id: "merge" });
      expect(await asAdmin(async (q) => (await one<{ price_list_id: string | null }>(q, "select price_list_id from public.contacts where id = $1", [contacts.keep])).price_list_id)).toBe(list);
    } finally {
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id = $2", [org, manager.id]));
      await features(ON);
    }
  });

  it("a price list's approval: per-line stamps, who decides, who reads, what voids it (review of 575 ב, items 2-6)", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    const plain = await addMember(org, owner.id, "member", "aod-plain");
    const grant = (u: U) =>
      asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
          [org, u.id],
        ),
      );
    await grant(member);
    await grant(manager);
    try {
      const product = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר מחירון', 10000) returning id", [org])).id);
      const second = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר שני', 10000) returning id", [org])).id);
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון בדיקה') returning id", [org])).id);
      const listState = async (u: U = owner) => run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_state($1, 'price_list', $2) as r", [org, list])).r);
      const askList = async (u: U) => run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'price_list', $2) as r", [org, list])).r);
      const stamp = (table: "price_lists" | "price_list_lines", where: string, params: unknown[]) =>
        asAdmin(async (q) => (await one<{ by: string | null; role: string | null }>(q, `select pricing_changed_by as by, pricing_changed_role as role from public.${table} where ${where}`, params)));

      // item 6: a catalog editor's line insert stamps the line and needs the approval
      await run(member, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 5000)", [org, list, product]));
      expect(await stamp("price_list_lines", "price_list_id = $1 and product_id = $2", [list, product])).toEqual({ by: member.id, role: "member" });
      expect(await listState()).toMatchObject({ needed: true, approved: false, discount_bp: 5000 });

      // item 2: an admin's small edit of the list's own fields does not approve the editor's line
      await run(admin, (q) => q("update public.price_lists set valid_to = current_date + 365 where id = $1", [list]));
      expect(await stamp("price_lists", "id = $1", [list])).toMatchObject({ role: "admin" });
      expect(await listState()).toMatchObject({ needed: true, approved: false, discount_bp: 5000 });
      // an admin's own line is not measured while the list's fields are an admin's
      await run(admin, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, list, second]));
      expect(await listState()).toMatchObject({ discount_bp: 5000 });

      // item 3: the team manager changed the list, so he may not approve the member's request; the owner may
      await run(manager, (q) => q("update public.price_list_lines set price_agorot = 4000 where price_list_id = $1 and product_id = $2", [list, product]));
      const count = () => run(manager, async (q) => (await one<{ n: number }>(q, "select public.approval_waiting_count($1) as n", [org])).n);
      const before = await count();
      const request = await askList(member);
      expect(await listState(manager)).toMatchObject({ can_decide: false });
      expect(await count()).toBe(before);
      expect((await pgError(decide(manager, request.id as string, "approve"))).hint).toBe("approval:own_change");

      // item 4: the requester, catalog editors, owners and admins read it; a plain member does not
      const sees = (u: U) => run(u, async (q) => (await q("select id from public.approval_requests where id = $1", [request.id])).rowCount);
      expect(await sees(member)).toBe(1);
      expect(await sees(manager)).toBe(1);
      expect(await sees(admin)).toBe(1);
      expect(await sees(plain)).toBe(0);

      await decide(owner, request.id as string, "approve");
      expect(await listState()).toMatchObject({ approved: true });

      // item 6: a rename does not void it
      await run(member, (q) => q("update public.price_lists set name = 'מחירון בדיקה 2' where id = $1", [list]));
      expect(await listState()).toMatchObject({ approved: true });
      // item 5: a catalog price rise of one of its products voids it
      await run(owner, (q) => q("update public.products set price_agorot = 12000 where id = $1", [product]));
      expect(await listState()).toMatchObject({ approved: false });
      const approveAgain = async () => {
        const again = await askList(member);
        await decide(owner, again.id as string, "approve");
        expect(await listState()).toMatchObject({ approved: true });
      };
      await approveAgain();
      // item 6: a tier change voids it
      await run(member, (q) => q("update public.price_list_lines set min_quantity = 2 where price_list_id = $1 and product_id = $2", [list, product]));
      expect(await listState()).toMatchObject({ approved: false });
      await approveAgain();
      // item 6: a non-admin's line removal stamps the list and voids it
      await run(member, (q) => q("delete from public.price_list_lines where price_list_id = $1 and product_id = $2", [list, second]));
      expect(await stamp("price_lists", "id = $1", [list])).toEqual({ by: member.id, role: "member" });
      expect(await listState()).toMatchObject({ approved: false });
      await approveAgain();
      // item 6: switching it off and on again by a non-admin stamps the list and voids it
      await run(member, (q) => q("update public.price_lists set is_active = false where id = $1", [list]));
      await run(member, (q) => q("update public.price_lists set is_active = true where id = $1", [list]));
      expect(await stamp("price_lists", "id = $1", [list])).toEqual({ by: member.id, role: "member" });
      expect(await listState()).toMatchObject({ approved: false });
      // the stamps are server-only
      expect((await pgError(run(member, (q) => q("update public.price_list_lines set pricing_changed_role = 'owner' where price_list_id = $1", [list])))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id in ($2, $3)", [org, member.id, manager.id]));
      await features(ON);
    }
  });

  it("second review of 575 ב: the customer's own list, kept stamps, catalog price changes, the set of changers, the day of the check", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    const grant = (u: U) =>
      asAdmin((q) =>
        q(
          "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
          [org, u.id],
        ),
      );
    await grant(member);
    await grant(manager);
    const mgr2 = await addMember(org, owner.id, "manager", "aod-mgr2");
    try {
      const newProduct = (name: string, price = 10000) =>
        run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, $2, $3) returning id", [org, name, price])).id);
      const newList = (u: U, name: string) =>
        run(u, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, $2) returning id", [org, name])).id);
      const addLine = (u: U, list: string, product: string, price: number) =>
        run(u, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, $4)", [org, list, product, price]));
      const listState = async (list: string, u: U = owner) =>
        run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_state($1, 'price_list', $2) as r", [org, list])).r);
      const askList = async (u: U, list: string) =>
        run(u, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'price_list', $2) as r", [org, list])).r);
      const order = async (customer: { contact?: string; company?: string }, product: string, list: string, price: number) => {
        const id = await run(owner, async (q) =>
          (await one<{ id: string }>(q, "insert into public.orders (organization_id, contact_id, company_id) values ($1, $2, $3) returning id", [org, customer.contact ?? null, customer.company ?? null])).id,
        );
        await run(owner, (q) =>
          q("insert into public.order_lines (organization_id, order_id, name, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, $4, 'price_list', $5)", [
            org,
            id,
            product,
            price,
            list,
          ]),
        );
        return id;
      };
      const measured = async (id: string) => {
        // read as the server (a binned customer hides the order from the people who would ask)
        const r = await asAdmin(async (q) => {
          await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner.id, role: "authenticated" })]);
          return (await one<{ r: Row }>(q, "select app.approval_subject($1, 'order', $2, 'member') as r", [org, id])).r;
        });
        return { below_list: r.below_list, discount_bp: r.discount_bp };
      };

      // item 1: the subject's company lends its list only without a contact or as the contact's own company; the bin counts
      const product = await newProduct("מוצר לקוח");
      const companyList = await newList(owner, "מחירון חברה");
      await addLine(owner, companyList, product, 1000);
      const listCompany = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, 'חברה עם מחירון', $2) returning id", [org, companyList])).id);
      const otherCompany = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה אחרת') returning id", [org])).id);
      const person = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id) values ($1, 'איש קשר', $2) returning id", [org, otherCompany])).id);
      expect(await measured(await order({ company: listCompany }, product, companyList, 1000))).toEqual({ below_list: false, discount_bp: 0 });
      expect(await measured(await order({ contact: person, company: listCompany }, product, companyList, 1000))).toEqual({ below_list: true, discount_bp: 9000 });
      const byCompany = await order({ company: listCompany }, product, companyList, 1000);
      await asAdmin((q) => q("update public.companies set deleted_at = now() where id = $1", [listCompany]));
      expect(await measured(byCompany)).toEqual({ below_list: true, discount_bp: 9000 });
      await asAdmin((q) => q("update public.companies set deleted_at = null where id = $1", [listCompany]));
      const listed = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id) values ($1, 'לקוח מחירון', $2) returning id", [org, companyList])).id);
      const byContact = await order({ contact: listed }, product, companyList, 1000);
      expect(await measured(byContact)).toEqual({ below_list: false, discount_bp: 0 });
      await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [listed]));
      expect(await measured(byContact)).toEqual({ below_list: true, discount_bp: 9000 });
      await asAdmin((q) => q("update public.contacts set deleted_at = null where id = $1", [listed]));

      // item 5: a list valid when the order was made but expired now counts at the check
      const late = await order({ contact: listed }, product, companyList, 1000);
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.orders set order_date = current_date - 10 where id = $1", [late]);
        await q("update public.price_lists set valid_from = current_date - 20, valid_to = current_date - 1 where id = $1", [companyList]);
      });
      expect(await measured(late)).toEqual({ below_list: true, discount_bp: 9000 });

      // item 2: an admin's tier-only edit keeps the member's stamp
      const tiers = await newList(owner, "מחירון שכבות");
      const tierProduct = await newProduct("מוצר שכבות");
      await addLine(member, tiers, tierProduct, 5000);
      await run(admin, (q) => q("update public.price_list_lines set min_quantity = 3 where price_list_id = $1", [tiers]));
      expect(await listState(tiers)).toMatchObject({ needed: true, discount_bp: 5000 });
      // an admin's removal of its own line leaves the member's line measured
      const extra = await newProduct("מוצר נוסף");
      await addLine(admin, tiers, extra, 9000);
      await run(admin, (q) => q("delete from public.price_list_lines where price_list_id = $1 and product_id = $2", [tiers, extra]));
      expect(await listState(tiers)).toMatchObject({ needed: true, discount_bp: 5000 });
      // a line with no stamp is measured
      const unknown = await newList(owner, "מחירון ללא חותמת");
      await addLine(owner, unknown, extra, 2000);
      expect(await listState(unknown)).toMatchObject({ needed: false });
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.price_list_lines set pricing_changed_by = null, pricing_changed_role = null, pricing_changed_at = null where price_list_id = $1", [unknown]);
      });
      expect(await listState(unknown)).toMatchObject({ needed: true, discount_bp: 8000 });

      // item 3: a catalog editor's price rise turns an admin's fixed price into a measured discount
      const rising = await newProduct("מוצר מתייקר", 100);
      const fixed = await newList(admin, "מחירון קבוע");
      await addLine(admin, fixed, rising, 100);
      expect(await listState(fixed)).toMatchObject({ needed: false });
      await run(member, (q) => q("update public.products set price_agorot = 1000 where id = $1", [rising]));
      expect(await listState(fixed)).toMatchObject({ needed: true, discount_bp: 9000 });

      // item 4: an approver who raised a catalog price of the list's product is refused, and not offered it
      const raised = await newList(admin, "מחירון מחיר קטלוג");
      const raisedProduct = await newProduct("מוצר מנהל", 100);
      await addLine(admin, raised, raisedProduct, 100);
      await run(manager, (q) => q("update public.products set price_agorot = 1000 where id = $1", [raisedProduct]));
      const raisedRequest = await askList(member, raised);
      expect((await pgError(decide(manager, raisedRequest.id as string, "approve"))).hint).toBe("approval:own_change");
      const box = await run(manager, async (q) => (await one<{ r: { waiting: Row[] } }>(q, "select public.approval_inbox($1) as r", [org])).r);
      expect(box.waiting.some((w) => w.id === raisedRequest.id)).toBe(false);
      // item 4 (a): B sets 60%, C changes only the tier; B is still refused
      const chain = await newList(owner, "מחירון שרשרת");
      const chainProduct = await newProduct("מוצר שרשרת");
      await addLine(manager, chain, chainProduct, 4000);
      await run(member, (q) => q("update public.price_list_lines set min_quantity = 2 where price_list_id = $1", [chain]));
      const chainRequest = await askList(member, chain);
      expect((await pgError(decide(manager, chainRequest.id as string, "approve"))).hint).toBe("approval:own_change");
      await decide(owner, chainRequest.id as string, "approve");
      expect(await listState(chain)).toMatchObject({ approved: true });

      // item 6: a role-named approver who is not a catalog editor reads the request; an outsider does not
      const roleRule = await run(owner, async (q) =>
        (await one<{ id: string }>(q, "insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind, approver_role) values ($1, 'quote_discount', 1000, '{member}', 'role', 'manager') returning id", [org])).id,
      );
      try {
        const roleList = await newList(owner, "מחירון תפקיד");
        await addLine(member, roleList, await newProduct("מוצר תפקיד"), 5000);
        const roleRequest = await askList(member, roleList);
        const sees = (u: U) => run(u, async (q) => (await q("select id from public.approval_requests where id = $1", [roleRequest.id])).rowCount);
        expect(await sees(mgr2)).toBe(1);
        expect(await sees(outsider)).toBe(0);
      } finally {
        await run(owner, (q) => q("update public.approval_rules set is_active = false where id = $1", [roleRule]));
      }
    } finally {
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id in ($2, $3)", [org, member.id, manager.id]));
      await features(ON);
    }
  });

  it("third review of 575 ב: an admin's edit keeps a member's unapproved stamps; an admin's catalog price change only notes a changer", async () => {
    await features({ ...ON, price_lists: true, granular_permissions: true });
    await asAdmin((q) =>
      q(
        "insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}') on conflict (organization_id, user_id) do update set permissions = '{edit_catalog}'",
        [org, member.id],
      ),
    );
    try {
      const product = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר סקירה 3', 10000) returning id", [org])).id);
      const list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון סקירה 3') returning id", [org])).id);
      const lineStamp = () =>
        asAdmin(async (q) => (await one<{ by: string | null; role: string | null }>(q, "select pricing_changed_by as by, pricing_changed_role as role from public.price_list_lines where price_list_id = $1", [list])));
      const listStamp = () =>
        asAdmin(async (q) => (await one<{ by: string | null; role: string | null }>(q, "select pricing_changed_by as by, pricing_changed_role as role from public.price_lists where id = $1", [list])));
      // the member's line, not approved since: an admin's PRICE change keeps the member's stamp
      await run(member, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 5000)", [org, list, product]));
      await run(admin, (q) => q("update public.price_list_lines set price_agorot = 4000 where price_list_id = $1", [list]));
      expect(await lineStamp()).toEqual({ by: member.id, role: "member" });
      // the member's list-field change, not approved since: an admin's valid_to edit keeps the list's stamp
      await run(member, (q) => q("update public.price_lists set valid_from = current_date - 1 where id = $1", [list]));
      expect(await listStamp()).toEqual({ by: member.id, role: "member" });
      await run(admin, (q) => q("update public.price_lists set valid_to = current_date + 90 where id = $1", [list]));
      expect(await listStamp()).toEqual({ by: member.id, role: "member" });
      // an admin's catalog price change does not stamp the line, but notes the admin as a changer
      await run(admin, (q) => q("update public.products set price_agorot = 12000 where id = $1", [product]));
      expect(await lineStamp()).toEqual({ by: member.id, role: "member" });
      expect(
        await asAdmin(async (q) => (await q("select 1 from app.price_list_changers where price_list_id = $1 and user_id = $2", [list, admin.id])).rowCount),
      ).toBe(1);
      // the trusted settings are not honoured from a top-level client write: a member cannot keep an admin's stamp
      const adminList = await run(admin, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון מנהל') returning id", [org])).id);
      await run(admin, (q) => q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 9000)", [org, adminList, product]));
      await run(member, async (q) => {
        await q("select set_config('app.price_list_line_restamp', $1, true)", [product]);
        await q("update public.price_list_lines set price_agorot = 2000 where price_list_id = $1", [adminList]);
      });
      expect(await asAdmin(async (q) => (await one<{ role: string }>(q, "select pricing_changed_role as role from public.price_list_lines where price_list_id = $1", [adminList])).role)).toBe("member");
      await run(member, async (q) => {
        await q("select set_config('app.price_list_stamp', $1, true)", [adminList]);
        await q("update public.price_lists set valid_to = current_date + 120 where id = $1", [adminList]);
      });
      expect(await asAdmin(async (q) => (await one<{ role: string }>(q, "select pricing_changed_role as role from public.price_lists where id = $1", [adminList])).role)).toBe("member");
    } finally {
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id = $2", [org, member.id]));
      await features(ON);
    }
  });

  it("without the plan key the rules do not apply", async () => {
    await features({ ...ON, approvals: false });
    try {
      const deal = await newDeal(member, 5000);
      await win(member, deal);
      expect(await status(deal)).toBe("won");
      await confirm(member, await newOrder(member, 5000));
    } finally {
      await features(ON);
    }
  });
});
