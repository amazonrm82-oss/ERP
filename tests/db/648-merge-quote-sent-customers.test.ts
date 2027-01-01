import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const features = (org: string, f: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(f),
    ]),
  );

/**
 * Owner answer (1132) ב (migration 022050): a contact or company merge moves the customer a quote was sent for
 * (app.quote_sent_customers, RVW-157) to the kept record only while the two records' customer price lists agree (the
 * same list or none on both), so the accepted quote's win stays exempt from the approval; otherwise the quote's win is
 * judged again by the ordinary approval rule. Each move writes one audit entry on the quote, as the server.
 */
describe("a merge carries a quote's sent-for customer when the price lists agree (owner (1132) ב)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string, pipelineId: string, openStage: string, wonStage: string;
  let product: string, vip: string, other: string;

  beforeAll(async () => {
    owner = await createUser("mqs-owner");
    org = await createOrg(owner.id, "עסק מיזוג הצעות");
    member = await addMember(org, owner.id, "member", "mqs-member");
    outsider = await createUser("mqs-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await features(org, { quotes: true, discounts: true, approvals: true, products: true, price_lists: true, companies: true });
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    await asUser(owner.id, (q) =>
      q(
        "insert into public.org_document_settings (organization_id, vat_status, quote_accept_deal) values ($1, 'licensed', 'ask') on conflict (organization_id) do update set vat_status = 'licensed', quote_accept_deal = 'ask'",
        [org],
      ),
    );
    await asAdmin(async (q) => {
      const team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, false)", [org, team, member.id]);
    });
    await asUser(owner.id, async (q) => {
      await q(
        "insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind, approver_role) values ($1, 'quote_discount', 1000, '{member}', 'role', 'admin')",
        [org],
      );
      product = (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר', 10000) returning id", [org])).id;
      vip = (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'VIP') returning id", [org])).id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, vip, product]);
      other = (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'אחר') returning id", [org])).id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, other, product]);
    });
  });

  const contact = (name: string, list: string | null, companyId: string | null = null) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, price_list_id, company_id) values ($1, $2, $3, $4) returning id", [
          org,
          name,
          list,
          companyId,
        ])
      ).id,
    );
  const newList = (name: string) =>
    asUser(owner.id, async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, $2) returning id", [org, name])).id;
      await q("insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot) values ($1, $2, $3, 1000)", [org, id, product]);
      return id;
    });
  const company = (name: string, list: string | null) =>
    asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, $2, $3) returning id", [org, name, list])).id,
    );
  /** A deal of the customer with a quote at 1,000 a unit (90% below the catalog), sent by the owner and accepted. */
  const acceptedQuote = async (customer: { contact?: string; company?: string }, list: string | null) => {
    const deal = await asUser(member.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, company_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5, $6) returning id",
          [org, pipelineId, openStage, customer.contact ?? null, customer.company ?? null, member.id],
        )
      ).id,
    );
    const { quote, token } = await asUser(owner.id, async (q) => {
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      if (list) {
        await q(
          "insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot, price_source, price_list_id) values ($1, $2, $3, 'מוצר', 1000, 'price_list', $4)",
          [org, id, product, list],
        );
      } else {
        await q("insert into public.quote_lines (organization_id, quote_id, product_id, name, unit_price_agorot) values ($1, $2, $3, 'מוצר', 1000)", [org, id, product]);
      }
      await q("select public.quote_send($1, $2)", [org, id]);
      const t = (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [org, id])).t;
      return { quote: id, token: t };
    });
    await asService(async (q) => {
      const fp = (await one<{ v: { fingerprint: string } }>(q, "select public.quote_public_version($1) as v", [token])).v.fingerprint;
      const a = await one<{ a: { status: string } }>(
        q,
        `select public.quote_public_decide(p_token => $1, p_decision => 'accepted', p_fingerprint => $2, p_signer_name => 'יוסי לוי',
                  p_signature_kind => 'typed', p_wording_version => 'draft-2026-10-18', p_agreed => true) as a`,
        [token, fp],
      );
      expect(a.a).toEqual({ status: "accepted" });
    });
    return { deal, quote };
  };
  const contactOf = (id: string) =>
    asAdmin(async (q) => (await one<{ c: string | null }>(q, "select company_id as c from public.contacts where id = $1", [id])).c);
  const merge = (type: "contact" | "company", keep: string, dup: string, picks: Record<string, string> = {}) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, $5)", [org, type, keep, dup, JSON.stringify(picks)]));
  const winFromQuote = (quote: string) =>
    asUser(member.id, (q) =>
      q("select public.quote_win_deal(p_org => $1, p_quote => $2, p_stage => $3, p_amount_agorot => null, p_closed_at => now())", [org, quote, wonStage]),
    );
  const dealStatus = (deal: string) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.deals where id = $1", [deal])).s);
  const sent = (quote: string) =>
    asAdmin((q) => one<{ contact_id: string | null; company_id: string | null }>(q, "select contact_id, company_id from app.quote_sent_customers where quote_id = $1", [quote]));
  const audits = (quote: string) =>
    asAdmin(async (q) =>
      (
        await q<{ actor_id: string | null; changes: Record<string, string> }>(
          "select actor_id, changes from public.audit_log where entity_type = 'quotes' and entity_id = $1 and action = 'customer_merged' order by id",
          [quote],
        )
      ).rows,
    );

  it("a contact merge with the same price list: the exemption goes over, the win is not asked for approval, one audit entry", async () => {
    const keep = await contact("שמור", vip);
    const dup = await contact("כפול", vip);
    const { deal, quote } = await acceptedQuote({ contact: dup }, vip);
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
    expect(await audits(quote)).toEqual([{ actor_id: owner.id, changes: { kind: "contact", from: dup, to: keep } }]);
    await winFromQuote(quote);
    expect(await dealStatus(deal)).toBe("won");
  });

  it("a contact merge with different price lists: the row keeps the duplicate, the win is judged again", async () => {
    const keep = await contact("שמור אחר", other);
    const dup = await contact("כפול VIP", vip);
    const { deal, quote } = await acceptedQuote({ contact: dup }, vip);
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: dup, company_id: null });
    expect(await audits(quote)).toEqual([]);
    expect((await pgError(winFromQuote(quote))).hint).toBe("approval:deal_required");
    expect(await dealStatus(deal)).toBe("open");
  });

  it("a kept contact with no list and a duplicate with one: judged again", async () => {
    const keep = await contact("שמור בלי", null);
    const dup = await contact("כפול עם", vip);
    const { deal, quote } = await acceptedQuote({ contact: dup }, vip);
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: dup, company_id: null });
    expect((await pgError(winFromQuote(quote))).hint).toBe("approval:deal_required");
    expect(await dealStatus(deal)).toBe("open");
  });

  it("neither contact has a list: the exemption goes over", async () => {
    const keep = await contact("שמור ריק", null);
    const dup = await contact("כפול ריק", null);
    const { deal, quote } = await acceptedQuote({ contact: dup }, null);
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
    expect(await audits(quote)).toHaveLength(1);
    await winFromQuote(quote);
    expect(await dealStatus(deal)).toBe("won");
  });

  it("the kept contact takes the duplicate's list in the merge (a pick): the lists agree after the merge", async () => {
    const keep = await contact("שמור בוחר", null);
    const dup = await contact("כפול נבחר", vip);
    const { deal, quote } = await acceptedQuote({ contact: dup }, vip);
    await merge("contact", keep, dup, { price_list_id: "merge" });
    expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
    await winFromQuote(quote);
    expect(await dealStatus(deal)).toBe("won");
  });

  it("a company merge with the same price list moves the company; different lists leave it", async () => {
    const keep = await company("חברה שמורה", vip);
    const dup = await company("חברה כפולה", vip);
    const same = await acceptedQuote({ company: dup }, vip);
    await merge("company", keep, dup);
    expect(await sent(same.quote)).toEqual({ contact_id: null, company_id: keep });
    expect(await audits(same.quote)).toEqual([{ actor_id: owner.id, changes: { kind: "company", from: dup, to: keep } }]);
    await winFromQuote(same.quote);
    expect(await dealStatus(same.deal)).toBe("won");

    const keep2 = await company("חברה שמורה 2", other);
    const dup2 = await company("חברה כפולה 2", vip);
    const diff = await acceptedQuote({ company: dup2 }, vip);
    await merge("company", keep2, dup2);
    expect(await sent(diff.quote)).toEqual({ contact_id: null, company_id: dup2 });
    expect(await audits(diff.quote)).toEqual([]);
    expect((await pgError(winFromQuote(diff.quote))).hint).toBe("approval:deal_required");
  });

  it("another business's rows naming the same ids are never touched", async () => {
    const keep = await contact("שמור עסק", vip);
    const dup = await contact("כפול עסק", vip);
    const { quote } = await acceptedQuote({ contact: dup }, vip);
    // a quote of the other business, with a sent-for row naming the duplicate's id (ids are not reused; this proves the
    // function reads only the entry's business)
    const foreign = await asAdmin(async (q) => {
      const c = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg])).id;
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, contact_id) values ($1, 'זרה', $2) returning id", [otherOrg, c])).id;
      await q("insert into app.quote_sent_customers (organization_id, quote_id, contact_id) values ($1, $2, $3)", [otherOrg, id, dup]);
      return id;
    });
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
    expect(await sent(foreign)).toEqual({ contact_id: dup, company_id: null });
    expect(await audits(foreign)).toEqual([]);
  });
  it("a contact's list through its company: the same company list moves, a different one stays", async () => {
    const coA = await company("חברה א", vip);
    const coB = await company("חברה ב", vip);
    const coC = await company("חברה ג", other);
    const dup = await contact("כפול דרך חברה", null, coA);
    const keep = await contact("שמור דרך חברה", null, coB);
    const same = await acceptedQuote({ contact: dup }, vip);
    await merge("contact", keep, dup);
    expect(await sent(same.quote)).toEqual({ contact_id: keep, company_id: null });
    await winFromQuote(same.quote);
    expect(await dealStatus(same.deal)).toBe("won");

    const dup2 = await contact("כפול דרך חברה 2", null, coA);
    const keep2 = await contact("שמור דרך חברה אחרת", null, coC);
    const diff = await acceptedQuote({ contact: dup2 }, vip);
    await merge("contact", keep2, dup2);
    expect(await sent(diff.quote)).toEqual({ contact_id: dup2, company_id: null });
    expect((await pgError(winFromQuote(diff.quote))).hint).toBe("approval:deal_required");
  });

  it("a (contact, company) pair: a contact merge changes only the contact, a company merge only the company", async () => {
    const co = await company("חברה לזוג", vip);
    const keep = await contact("שמור בזוג", vip);
    const dup = await contact("כפול בזוג", vip);
    const a = await acceptedQuote({ contact: dup, company: co }, vip);
    await merge("contact", keep, dup);
    expect(await sent(a.quote)).toEqual({ contact_id: keep, company_id: co });
    await winFromQuote(a.quote);
    expect(await dealStatus(a.deal)).toBe("won");

    const person = await contact("איש בזוג", null);
    const keepCo = await company("חברה שמורה לזוג", vip);
    const dupCo = await company("חברה כפולה לזוג", vip);
    const b = await acceptedQuote({ contact: person, company: dupCo }, vip);
    await merge("company", keepCo, dupCo);
    expect(await sent(b.quote)).toEqual({ contact_id: person, company_id: keepCo });
    expect(await audits(b.quote)).toEqual([{ actor_id: owner.id, changes: { kind: "company", from: dupCo, to: keepCo } }]);
    await winFromQuote(b.quote);
    expect(await dealStatus(b.deal)).toBe("won");
  });

  it("a company merge that moves the duplicate's contacts: the same list moves the row, a different one leaves it", async () => {
    const dupCo = await company("חברה כפולה עם אנשים", vip);
    const keepCo = await company("חברה שמורה עם אנשים", vip);
    const person = await contact("עובד", null, dupCo);
    const a = await acceptedQuote({ contact: person, company: dupCo }, vip);
    await merge("company", keepCo, dupCo);
    expect(await contactOf(person)).toBe(keepCo);
    expect(await sent(a.quote)).toEqual({ contact_id: person, company_id: keepCo });
    await winFromQuote(a.quote);
    expect(await dealStatus(a.deal)).toBe("won");

    const dupCo2 = await company("חברה כפולה עם אנשים 2", vip);
    const keepCo2 = await company("חברה שמורה אחרת", other);
    const person2 = await contact("עובד 2", null, dupCo2);
    const b = await acceptedQuote({ contact: person2, company: dupCo2 }, vip);
    await merge("company", keepCo2, dupCo2);
    expect(await contactOf(person2)).toBe(keepCo2);
    expect(await sent(b.quote)).toEqual({ contact_id: person2, company_id: dupCo2 });
    expect((await pgError(winFromQuote(b.quote))).hint).toBe("approval:deal_required");
  });

  it("an inactive or an expired list counts as no list", async () => {
    const inactive = await newList("לא פעיל");
    const expired = await newList("פג תוקף");
    const dup = await contact("כפול לא פעיל", inactive);
    const keep = await contact("שמור פג", expired);
    await asUser(owner.id, async (q) => {
      await q("update public.price_lists set is_active = false where id = $1", [inactive]);
      await q("update public.price_lists set valid_from = date '2020-01-01', valid_to = date '2020-12-31' where id = $1", [expired]);
    });
    const { deal, quote } = await acceptedQuote({ contact: dup }, null);
    await merge("contact", keep, dup);
    expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
    await winFromQuote(quote);
    expect(await dealStatus(deal)).toBe("won");
    // an active list against an inactive one: they differ
    const dup2 = await contact("כפול פעיל", vip);
    const keep2 = await contact("שמור לא פעיל", inactive);
    const b = await acceptedQuote({ contact: dup2 }, vip);
    await merge("contact", keep2, dup2);
    expect(await sent(b.quote)).toEqual({ contact_id: dup2, company_id: null });
  });

  it("without the price_lists plan key both sides count as no list, so the row moves", async () => {
    const keep = await contact("שמור בלי מפתח", other);
    const dup = await contact("כפול בלי מפתח", vip);
    const { deal, quote } = await acceptedQuote({ contact: dup }, vip);
    await features(org, { price_lists: false });
    try {
      await merge("contact", keep, dup);
      expect(await sent(quote)).toEqual({ contact_id: keep, company_id: null });
      await winFromQuote(quote);
      expect(await dealStatus(deal)).toBe("won");
    } finally {
      await features(org, { price_lists: true });
    }
  });

  it("a merge entry with no person (written by the server) names nobody", async () => {
    const keep = await contact("שמור שרת", vip);
    const dup = await contact("כפול שרת", vip);
    const { quote } = await acceptedQuote({ contact: dup }, vip);
    // a merge entry the server writes with no person (the function reads the entry, not the session)
    await asAdmin((q) =>
      q("insert into public.activities (organization_id, type, body, metadata, contact_id) values ($1, 'system', 'מוזג', jsonb_build_object('merged_id', $2::uuid), $3)", [
        org,
        dup,
        keep,
      ]),
    );
    expect(await audits(quote)).toEqual([{ actor_id: null, changes: { kind: "contact", from: dup, to: keep } }]);
  });
});
