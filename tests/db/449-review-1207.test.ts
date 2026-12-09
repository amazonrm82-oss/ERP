import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const features = (org: string, f: Record<string, boolean>) =>
  asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [org, JSON.stringify(f)]));
/** A definer helper in schema app (no grant to authenticated), called with the user's claims set. */
const asClaims = <T>(userId: string, fn: (q: Query) => Promise<T>) =>
  asAdmin(async (q) => {
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return fn(q);
  });

/**
 * Weekly review of 7 December 2026 (migrations 021450-021453).
 */
describe("RVW-157, RVW-165, RVW-168: approvals judge the document's real customer", () => {
  let owner: U, manager: U, member: U;
  let org: string, pipelineId: string, openStage: string, wonStage: string;
  let product: string, vip: string, customerA: string, customerY: string;

  beforeAll(async () => {
    owner = await createUser("r1207-apr-owner");
    org = await createOrg(owner.id, "עסק אישורים 1207");
    manager = await addMember(org, owner.id, "manager", "r1207-apr-manager");
    member = await addMember(org, owner.id, "member", "r1207-apr-member");
    await features(org, { quotes: true, discounts: true, approvals: true, orders: true, products: true, price_lists: true });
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
      // made by the owner: approved without a request
      vip = (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP') returning id", [org])).id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]);
      // A holds the deep list; Y is the real customer, with none
      customerA = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id) values ($1, 'א עם מחירון', $2) returning id", [org, vip])).id;
      customerY = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'י בלי מחירון') returning id", [org])).id;
    });
  });

  const newDeal = (contact: string) =>
    asUser(member.id, async (q) =>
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

  it("RVW-157: a quote on Y's deal is judged by Y, whatever contact the quote names", async () => {
    const deal = await newDeal(customerY);
    const quote = await asUser(member.id, async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id, contact_id) values ($1, 'הצעה', $2, $3) returning id", [org, deal, customerA])).id;
      await q(
        "insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot, price_source, price_list_id) values ($1, $2, $3, 'מוצר', 1000, 'price_list', $4)",
        [org, id, product, vip],
      );
      return id;
    });
    const state = () => asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.quote_approval_state($1, $2) as r", [org, quote])).r);
    // A's list on a quote of Y's deal is not the customer's own: the catalog price is the reference, 90% off
    expect(await state()).toMatchObject({ needed: true, below_list: true, discount_bp: 9000 });
    expect((await pgError(asUser(member.id, (q) => q("select public.quote_send($1, $2)", [org, quote]))))).toMatchObject({ hint: "approval:required" });
    // the deal's own customer holding the list: no discount
    await asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, customerA]));
    expect(await state()).toMatchObject({ needed: false, below_list: false, discount_bp: 0 });
  });

  it("RVW-157: an order on Y's deal is judged by Y too", async () => {
    const deal = await newDeal(customerY);
    const order = await asUser(member.id, async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [org, deal, customerA])).id;
      await q(
        "insert into public.order_lines (organization_id, order_id, product_id, name, unit_price_agorot, price_source, price_list_id) values ($1, $2, $3, 'מוצר', 1000, 'price_list', $4)",
        [org, id, product, vip],
      );
      return id;
    });
    const state = () => asUser(member.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_state($1, 'order', $2) as r", [org, order])).r);
    expect(await state()).toMatchObject({ needed: true, discount_bp: 9000 });
    expect((await pgError(asUser(member.id, (q) => q("select public.order_confirm($1, $2)", [org, order]))))).toMatchObject({ hint: "approval:order_required" });
  });

  it("RVW-157: a won deal priced from its customer's list cannot be moved to another customer without an approval", async () => {
    const deal = await newDeal(customerA);
    await asUser(member.id, (q) =>
      q(
        "insert into public.deal_lines (organization_id, deal_id, description, product_id, unit_price_agorot, price_source, price_list_id) values ($1, $2, 'מוצר', $3, 1000, 'price_list', $4)",
        [org, deal, product, vip],
      ),
    );
    // A's own approved list: no discount, the member wins it
    await asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, wonStage]));
    // switching the won deal to Y would sell to Y at A's list: refused, the deal keeps A
    const refused = await pgError(asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, customerY])));
    expect(refused.hint).toBe("approval:deal_customer_required");
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select contact_id as c from public.deals where id = $1", [deal])).c)).toBe(customerA);
    // another change of the won deal is not judged; an owner may move the customer
    await asUser(member.id, (q) => q("update public.deals set name = 'עסקה שזכתה' where id = $1", [deal]));
    await asUser(owner.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, customerY]));
  });

  // review F1: set A on the open deal, send a quote at A's list prices, switch the deal to Y, and Y accepts
  const sentAtAsPrices = async () => {
    const deal = await newDeal(customerA);
    return asUser(member.id, async (q) => {
      const quote = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q(
        "insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot, price_source, price_list_id) values ($1, $2, $3, 'מוצר', 1000, 'price_list', $4)",
        [org, quote, product, vip],
      );
      await q("select public.quote_send($1, $2)", [org, quote]);
      const token = (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [org, quote])).t;
      return { deal, quote, token };
    });
  };
  const accept = (token: string) =>
    asService(async (q) => {
      const fp = (await one<{ v: { fingerprint: string } }>(q, "select public.quote_public_version($1) as v", [token])).v.fingerprint;
      return (
        await one<{ a: { status: string } }>(
          q,
          `select public.quote_public_decide(p_token => $1, p_decision => 'accepted', p_fingerprint => $2, p_signer_name => 'יוסי לוי',
                    p_signature_kind => 'typed', p_wording_version => 'draft-2026-10-18', p_agreed => true) as a`,
          [token, fp],
        )
      ).a;
    });
  const acceptMode = (mode: string) => asUser(owner.id, (q) => q("update public.org_document_settings set quote_accept_deal = $2 where organization_id = $1", [org, mode]));
  const dealStatus = (deal: string) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.deals where id = $1", [deal])).s);
  const winFromQuote = (quote: string) =>
    asUser(member.id, (q) => q("select public.quote_win_deal(p_org => $1, p_quote => $2, p_stage => $3, p_amount_agorot => null, p_closed_at => now())", [org, quote, wonStage]));

  it("RVW-157 (F1): a quote sent for A and accepted after the deal moved to Y is not a free win", async () => {
    await acceptMode("ask");
    const a = await sentAtAsPrices();
    await asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [a.deal, customerY]));
    expect(await accept(a.token)).toEqual({ status: "accepted" });
    // the won window's save from the accepted quote is judged as any other win: Y has no list
    expect((await pgError(winFromQuote(a.quote))).hint).toBe("approval:deal_required");
    expect(await dealStatus(a.deal)).toBe("open");
    // the deal back on A, the customer the quote was sent for: the accepted quote wins it as before
    await asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [a.deal, customerA]));
    await winFromQuote(a.quote);
    expect(await dealStatus(a.deal)).toBe("won");
  });

  it("RVW-157 (F1): the automatic win waits for a person when the deal's customer changed after sending", async () => {
    await acceptMode("auto");
    try {
      const moved = await sentAtAsPrices();
      await asUser(member.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [moved.deal, customerY]));
      expect(await accept(moved.token)).toEqual({ status: "accepted" });
      expect(await dealStatus(moved.deal)).toBe("open");
      // unchanged customer: won automatically
      const kept = await sentAtAsPrices();
      expect(await accept(kept.token)).toEqual({ status: "accepted" });
      expect(await dealStatus(kept.deal)).toBe("won");
    } finally {
      await acceptMode("ask");
    }
  });

  it("RVW-157 (F2): a member cannot move a contact onto or off a company that has a price list (owner (593) ב, 021423)", async () => {
    const listed = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, 'חברה עם מחירון', $2) returning id", [org, vip])).id);
    const plain = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'עובד') returning id", [org])).id);
    expect((await pgError(asUser(member.id, (q) => q("update public.contacts set company_id = $2 where id = $1", [plain, listed]))))).toMatchObject({ hint: "contact:company_price_list" });
    await asUser(owner.id, (q) => q("update public.contacts set company_id = $2 where id = $1", [plain, listed]));
    expect((await pgError(asUser(member.id, (q) => q("update public.contacts set company_id = null where id = $1", [plain]))))).toMatchObject({ hint: "contact:company_price_list" });
  });

  it("RVW-165: at most 20 new approval requests an hour per person and business", async () => {
    const deal = await newDeal(customerY);
    await asUser(member.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 3000)", [org, deal]));
    // twenty earlier requests of the member in the last hour (asked and withdrawn)
    await asAdmin(async (q) => {
      for (let i = 0; i < 20; i++) {
        await q(
          "insert into public.approval_requests (organization_id, subject_type, deal_id, requested_by, requester_role, fingerprint, steps, status) values ($1, 'deal', $2, $3, 'member', repeat('a', 64), '[]', 'withdrawn')",
          [org, deal, member.id],
        );
      }
    });
    expect((await pgError(asUser(member.id, (q) => q("select public.approval_request($1, 'deal', $2)", [org, deal])))).hint).toBe("approval:rate");
    // another person is not held by the member's count
    const other = await addMember(org, owner.id, "member", "r1207-apr-other");
    await asAdmin(async (q) => {
      const team = (await one<{ id: string }>(q, "select team_id as id from public.team_members where organization_id = $1 and user_id = $2", [org, member.id])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, other.id]);
      await q("update public.deals set owner_id = $2 where id = $1", [deal, other.id]);
    });
    expect(await asUser(other.id, async (q) => (await one<{ r: Row }>(q, "select public.approval_request($1, 'deal', $2) as r", [org, deal])).r)).toMatchObject({ status: "pending" });
  });

  it("RVW-168: approval_requests_select reads auth.uid() once per statement", async () => {
    const qual = await asAdmin(async (q) =>
      (await one<{ qual: string }>(q, "select qual from pg_policies where schemaname = 'public' and tablename = 'approval_requests' and policyname = 'approval_requests_select'")).qual,
    );
    expect(qual).toContain("requested_by = ( SELECT auth.uid()");
  });
});

describe("RVW-158, RVW-159, RVW-163: a share reaches the record's child rows, the view log and the conversion", () => {
  let owner: U, m1: U, m2: U;
  let org: string, deal: string, contact: string, lead: string, line: string;
  // asMfaUser: the sensitive-mode case requires the owner's second step (the others do not mind it)
  const share = (column: string, record: string, user: U, level: string) =>
    asMfaUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, `insert into public.record_shares (organization_id, ${column}, user_id, level) values ($1, $2, $3, $4) returning id`, [org, record, user.id, level])).id,
    );
  const unshare = (id: string) => asMfaUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
  const lines = (u: U) => asUser(u.id, async (q) => (await q("select id from public.deal_lines where deal_id = $1", [deal])).rowCount);

  beforeAll(async () => {
    owner = await createUser("r1207-rs-owner");
    org = await createOrg(owner.id, "עסק שיתופים 1207");
    m1 = await addMember(org, owner.id, "member", "r1207-rs-m1");
    m2 = await addMember(org, owner.id, "member", "r1207-rs-m2");
    await features(org, { record_sharing: true, quotes: true, products: true });
    const pipe = await defaultPipeline(org);
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      deal = (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipe.pipelineId, pipe.stages[0].id, m2.id])).id;
      contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'איש', $2) returning id", [org, m2.id])).id;
      lead = (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד להמרה', $3) returning id", [org, status, m2.id])).id;
      line = (await one<{ id: string }>(q, "insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שורה', 10000) returning id", [org, deal])).id;
    });
  });

  it("RVW-158: a view share reads the deal's lines; an edit share writes them, the deal's contacts and a quote; view does not", async () => {
    expect(await lines(m1)).toBe(0);
    const view = await share("deal_id", deal, m1, "view");
    expect(await lines(m1)).toBe(1);
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'נוספת', 500)", [org, deal])))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("update public.deal_lines set quantity = 2 where id = $1 returning id", [line])).rowCount)).toBe(0);
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2)", [org, deal])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("update public.record_shares set level = 'edit' where id = $1", [view]));
    await asUser(m1.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'נוספת', 500)", [org, deal]));
    expect(await asUser(m1.id, async (q) => (await q("update public.deal_lines set quantity = 2 where id = $1 returning id", [line])).rowCount)).toBe(1);
    const own = await asUser(m1.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'של m1') returning id", [org])).id);
    await asUser(m1.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, own]));
    const quote = await asUser(m1.id, async (q) => (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id);
    await asUser(m1.id, (q) => q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, quote]));
    await unshare(view);
    expect(await lines(m1)).toBe(0);
  });

  it("RVW-170: a shared editor's deal line is judged and totalled like anyone else's; an outsider is still refused by RLS", async () => {
    const id = await share("deal_id", deal, m1, "edit");
    const total = (lineId: string) => asAdmin(async (q) => (await one<{ t: string }>(q, "select total_agorot::text as t from public.deal_lines where id = $1", [lineId])).t);
    const added = await asUser(m1.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot) values ($1, $2, 'משותפת', 3, 500) returning id", [org, deal])).id,
    );
    expect(await total(added)).toBe("1500");
    await asUser(m1.id, (q) => q("update public.deal_lines set quantity = 4 where id = $1", [added]));
    expect(await total(added)).toBe("2000");
    // one VAT mode per deal: the deal's lines are before VAT, so a line with VAT is refused
    expect(
      (await pgError(asUser(m1.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, price_includes_vat) values ($1, $2, 'הפוכה', 100, true)", [org, deal]))))
        .hint,
    ).toBe("deal_lines:vat_mode");
    // without the share: RLS's plain refusal, never the trigger's hint
    await unshare(id);
    const refused = await pgError(asUser(m1.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, price_includes_vat) values ($1, $2, 'הפוכה', 100, true)", [org, deal])));
    expect(refused.code).toBe("42501");
    expect(refused.hint ?? null).toBeNull();
    await asAdmin((q) => q("delete from public.deal_lines where id = $1", [added]));
  });

  it("RVW-158: an edit share of a contact writes its further phones and company links", async () => {
    const id = await share("contact_id", contact, m1, "view");
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', '050-1234567')", [org, contact])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("update public.record_shares set level = 'edit' where id = $1", [id]));
    await asUser(m1.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', '050-1234567')", [org, contact]));
    const company = await asUser(m1.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה של m1') returning id", [org])).id);
    await asUser(m1.id, (q) => q("insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, contact, company]));
    await unshare(id);
  });

  it("RVW-159: in sensitive mode a view through a share is logged", async () => {
    await asAdmin(async (q) => {
      await q("update public.organizations set require_mfa = true where id = $1", [org]);
      await q("insert into public.org_privacy_settings (organization_id, sensitive_mode) values ($1, true) on conflict (organization_id) do update set sensitive_mode = true", [org]);
    });
    try {
      const logged = () => asMfaUser(m1.id, async (q) => (await one<{ r: boolean }>(q, "select public.record_view_log($1, 'deal', $2) as r", [org, deal])).r);
      expect(await logged()).toBe(false);
      const id = await share("deal_id", deal, m1, "view");
      expect(await logged()).toBe(true);
      expect(
        await asAdmin(async (q) => (await q("select 1 from public.record_views where organization_id = $1 and user_id = $2 and entity_id = $3", [org, m1.id, deal])).rowCount),
      ).toBe(1);
      await unshare(id);
    } finally {
      await asAdmin(async (q) => {
        await q("update public.org_privacy_settings set sensitive_mode = false where organization_id = $1", [org]);
        await q("update public.organizations set require_mfa = false where id = $1", [org]);
      });
    }
  });

  it("RVW-163: a lead's shares follow its conversion; a share counts as work on an imported record", async () => {
    await share("lead_id", lead, m1, "edit");
    const made = await asUser(owner.id, async (q) => (await one<{ r: { contact_id: string; deal_id: string } }>(q, "select public.convert_lead($1) as r", [lead])).r);
    const copies = await asAdmin(async (q) =>
      (
        await q<{ contact_id: string | null; deal_id: string | null; level: string; created_by: string }>(
          "select contact_id, deal_id, level, created_by from public.record_shares where organization_id = $1 and user_id = $2 and (contact_id = $3 or deal_id = $4) order by deal_id nulls first",
          [org, m1.id, made.contact_id, made.deal_id],
        )
      ).rows,
    );
    expect(copies).toEqual([
      { contact_id: made.contact_id, deal_id: null, level: "edit", created_by: owner.id },
      { contact_id: null, deal_id: made.deal_id, level: "edit", created_by: owner.id },
    ]);
    expect(await asUser(m1.id, async (q) => (await q("select id from public.contacts where id = $1", [made.contact_id])).rowCount)).toBe(1);

    const status = await defaultLeadStatus(org);
    const other = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד מיובא', $3) returning id", [org, status, m2.id])).id);
    const worked = () =>
      asAdmin(async (q) => (await one<{ w: boolean }>(q, "select app.import_record_worked($1, 'lead', $2, now() - interval '1 hour', gen_random_uuid()) as w", [org, other])).w);
    expect(await worked()).toBe(false);
    await share("lead_id", other, m1, "view");
    expect(await worked()).toBe(true);
  });
});

describe("RVW-160, RVW-164: custom roles reach team tasks and the punch-card recipient list", () => {
  let owner: U, m1: U, m2: U;
  let org: string, team: string;

  beforeAll(async () => {
    owner = await createUser("r1207-cr-owner");
    org = await createOrg(owner.id, "עסק תפקידים 1207");
    m1 = await addMember(org, owner.id, "member", "r1207-cr-m1");
    m2 = await addMember(org, owner.id, "member", "r1207-cr-m2");
    await features(org, { custom_roles: true, granular_permissions: true });
    team = await asAdmin(async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4)", [org, id, m1.id, m2.id]);
      return id;
    });
    const role = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'צר', 'member', $2) returning id", [
        org,
        JSON.stringify({ task: { view: "own" }, contact: { view: "none" } }),
      ])).id,
    );
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m1.id, role]));
  });

  it("RVW-160: a team task is told to and taken by only the members whose role lets them see it", async () => {
    const task = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, team_id) values ($1, 'משימת צוות', $2) returning id", [org, team])).id);
    const told = (u: U) => asAdmin(async (q) => (await q("select 1 from public.notifications where user_id = $1 and entity_id = $2 and type = 'assigned'", [u.id, task])).rowCount);
    expect([await told(m1), await told(m2)]).toEqual([0, 1]);
    expect((await pgError(asUser(m1.id, (q) => q("select public.take_task($1, $2)", [org, task])))).code).toBe("42501");
    expect(await asUser(m2.id, async (q) => (await one<{ r: Row }>(q, "select public.take_task($1, $2) as r", [org, task])).r)).toMatchObject({ ok: true, owner_id: m2.id });
  });

  it("RVW-164: punch_card_contact_ok names no contact the caller's custom role hides", async () => {
    const contact = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, owner.id])).id);
    const ok = (u: U) => asClaims(u.id, async (q) => (await one<{ ok: boolean }>(q, "select app.punch_card_contact_ok($1, $2) as ok", [org, contact])).ok);
    expect([await ok(m1), await ok(m2)]).toEqual([false, true]);
  });
});

describe("RVW-167: the closed-for-an-hour notice of a team booking page", () => {
  it("goes to the managers who manage the page, and to the owners and admins", async () => {
    const owner = await createUser("r1207-bk-owner");
    const org = await createOrg(owner.id, "עסק תורים 1207");
    const admin = await addMember(org, owner.id, "admin", "r1207-bk-admin");
    const manager = await addMember(org, owner.id, "manager", "r1207-bk-manager");
    const parentMgr = await addMember(org, owner.id, "manager", "r1207-bk-parent");
    const flagged = await addMember(org, owner.id, "member", "r1207-bk-flagged");
    const pageId = await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"booking_page\": true, \"booking_team_pages\": true}' where organization_id = $1", [org]);
      const parent = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'אזור') returning id", [org])).id;
      const team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name, parent_team_id) values ($1, 'מכירות', $2) returning id", [org, parent])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, true)", [org, team, manager.id, flagged.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, parent, parentMgr.id]);
      const type = (await one<{ id: string }>(q, "insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיחה', 30) returning id", [org])).id;
      const page = (await one<{ id: string }>(q, "insert into public.booking_pages (organization_id, title, meeting_type_id, team_id) values ($1, 'תור לצוות', $2, $3) returning id", [org, type, team])).id;
      await q("insert into app.booking_requests (page_id, organization_id, outcome) select $1, $2, 'refused' from generate_series(1, 200)", [page, org]);
      await q("select app.booking_page_close_check(b) from public.booking_pages b where b.id = $1", [page]);
      return page;
    });
    const told = await asAdmin(async (q) =>
      (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'דף קביעת תור נסגר לשעה'", [org])).rows.map((r) => r.user_id).sort(),
    );
    expect(told).toEqual([owner.id, admin.id, manager.id, parentMgr.id].sort());
    expect(pageId).toBeTruthy();
  });
});

describe("RVW-163 (review F3, F4): copies of a lead's shares keep the caps and go only to records the conversion made", () => {
  let owner: U, m1: U, m2: U;
  let org: string, status: string;

  beforeAll(async () => {
    owner = await createUser("r1207-cv-owner");
    org = await createOrg(owner.id, "עסק המרות 1207");
    m1 = await addMember(org, owner.id, "member", "r1207-cv-m1");
    m2 = await addMember(org, owner.id, "member", "r1207-cv-m2");
    await features(org, { record_sharing: true });
    status = await defaultLeadStatus(org);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
  });
  const newLead = (name: string, by: U = m2) =>
    asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, $3, $4) returning id", [org, status, name, by.id])).id);
  const share = (lead: string) => asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, lead, m1.id]));
  const copiesOn = (contact: string) => asAdmin(async (q) => (await q("select 1 from public.record_shares where contact_id = $1", [contact])).rowCount);

  it("F4: a merge carrying a duplicate's older conversion copies nothing onto the existing contact", async () => {
    const dup = await newLead("כפול");
    const made = await asUser(owner.id, async (q) => (await one<{ r: { contact_id: string } }>(q, "select public.convert_lead($1, false) as r", [dup])).r);
    const keep = await newLead("נשמר");
    await share(keep);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select converted_contact_id as c from public.leads where id = $1", [keep])).c)).toBe(made.contact_id);
    expect(await copiesOn(made.contact_id)).toBe(0);
  });

  it("F3: a member's conversion copies no share over the business's 2,000", async () => {
    const lead = await newLead("להמרה");
    await share(lead);
    // fill the business up to 2,000 shares (the server writes them; the guard does not count server writes)
    await asAdmin(async (q) => {
      const have = Number((await one<{ n: string }>(q, "select count(*) as n from public.record_shares where organization_id = $1", [org])).n);
      await q(
        `with l as (insert into public.leads (organization_id, status_id, full_name, owner_id)
                     select $1, $2, 'מילוי ' || g, $3 from generate_series(1, $4::int) g returning id)
         insert into public.record_shares (organization_id, lead_id, user_id, level) select $1, l.id, $5, 'view' from l`,
        [org, status, m2.id, 2000 - have, m1.id],
      );
    });
    const made = await asUser(m2.id, async (q) => (await one<{ r: { contact_id: string } }>(q, "select public.convert_lead($1, false) as r", [lead])).r);
    expect(await copiesOn(made.contact_id)).toBe(0);
    expect(await asAdmin(async (q) => Number((await one<{ n: string }>(q, "select count(*) as n from public.record_shares where organization_id = $1", [org])).n))).toBe(2000);
  });
});
