import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// DSC-03: public.coupons and public.coupon_apply / coupon_remove on draft quotes and orders
describe("coupons (DSC-03)", () => {
  let owner: U;
  let member: U;
  let org: string;
  let otherOwner: U;
  let other: string;
  let contact: string;

  const features = (orgId: string, values: Record<string, boolean>) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [orgId, JSON.stringify(values)]),
    );
  const coupon = (u: U, orgId: string, fields: string, values: string) =>
    asUser(u.id, async (q) => (await q<{ id: string }>(`insert into public.coupons (organization_id, ${fields}) values ($1, ${values}) returning id`, [orgId])).rows[0].id);
  const quote = (u = owner, customer?: string) =>
    asUser(u.id, async (q) => {
      const id = (await q<{ id: string }>("insert into public.quotes (organization_id, title, contact_id) values ($1, 'הצעה', $2) returning id", [org, customer ?? contact])).rows[0].id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, unit_price_agorot, quantity) values ($1, $2, 'עבודה', 10000, 1)", [org, id]);
      return id;
    });
  const apply = (u: U, kind: string, id: string, code: string) =>
    asUser(u.id, async (q) => (await q<{ v: { coupon_id: string } }>("select public.coupon_apply($1, $2, $3, $4) as v", [org, kind, id, code])).rows[0].v);
  const quoteRow = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ coupon_id: string | null; discount_bp: number | null; discount_agorot: string | null; discount_total_agorot: string }>(
        "select coupon_id, discount_bp, discount_agorot::text, discount_total_agorot::text from public.quotes where id = $1",
        [id],
      )).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("cp-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member");
    otherOwner = await createUser("cp-other");
    other = await createOrg(otherOwner.id);
    await features(org, { coupons: true, orders: true });
    await features(other, { coupons: true });
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]));
    contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח') returning id", [org])).rows[0].id);
  });

  it("the plan key is basic and up (owner (967) ב); codes are upper case and unique per business; one kind of discount", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'coupons' as v from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
    const id = await coupon(owner, org, "code, name, discount_bp", "' sale10 ', 'מבצע', 1000");
    expect(await asAdmin(async (q) => (await q<{ code: string }>("select code from public.coupons where id = $1", [id])).rows[0].code)).toBe("SALE10");
    expect((await pgError(coupon(owner, org, "code, name, discount_bp", "'SALE10', 'שוב', 500"))).code).toBe("23505");
    expect((await pgError(coupon(owner, org, "code, name, discount_bp, discount_agorot", "'BOTH', 'x', 500, 100"))).code).toBe("23514");
    expect((await pgError(coupon(owner, org, "code, name, discount_bp", "'bad code!', 'x', 500"))).code).toBe("23514");
    // the same code in another business is its own
    await coupon(otherOwner, other, "code, name, discount_bp", "'SALE10', 'שלהם', 9000");
  });

  it("without the key: no new coupon, but switching one off and removing an unused one still go", async () => {
    const id = await coupon(owner, org, "code, name, discount_agorot", "'OFFTEST', 'x', 500");
    await features(org, { coupons: false });
    expect((await pgError(coupon(owner, org, "code, name, discount_bp", "'NEWONE', 'x', 500"))).hint).toBe("feature:coupons");
    expect((await pgError(asUser(owner.id, (q) => q("update public.coupons set name = 'y' where id = $1", [id])))).hint).toBe("feature:coupons");
    expect(await asUser(owner.id, async (q) => (await q("update public.coupons set is_active = false where id = $1", [id])).rowCount)).toBe(1);
    expect(await asUser(owner.id, async (q) => (await q("delete from public.coupons where id = $1", [id])).rowCount)).toBe(1);
    await features(org, { coupons: true });
  });

  it("a code puts its discount on a draft quote and marks it; a typed discount drops the mark", async () => {
    const q1 = await quote();
    const got = await apply(owner, "quote", q1, "sale10");
    let row = await quoteRow(q1);
    expect(row.coupon_id).toBe(got.coupon_id);
    expect(row.discount_bp).toBe(1000);
    expect(row.discount_total_agorot).toBe("1000");
    // the person changes the discount by hand: the coupon mark goes
    await asUser(owner.id, (q) => q("update public.quotes set discount_bp = 500 where id = $1", [q1]));
    row = await quoteRow(q1);
    expect(row.coupon_id).toBeNull();
    // apply again, then remove: discount and mark go
    await apply(owner, "quote", q1, "SALE10");
    await asUser(owner.id, (q) => q("select public.coupon_remove($1, 'quote', $2)", [org, q1]));
    row = await quoteRow(q1);
    expect([row.coupon_id, row.discount_bp]).toEqual([null, null]);
    // a person can never write the mark
    expect((await pgError(asUser(owner.id, (q) => q("update public.quotes set coupon_id = null where id = $1", [q1])))).code).toBe("42501");
  });

  it("unknown, another business's, switched off, outside its dates or used up: one neutral answer", async () => {
    const q1 = await quote();
    // the other business's code "OTHERS" exists only there
    await coupon(otherOwner, other, "code, name, discount_bp", "'OTHERS', 'x', 100");
    for (const code of ["NOPE", "OTHERS"]) expect((await pgError(apply(owner, "quote", q1, code))).hint, code).toBe("coupon:invalid");
    await coupon(owner, org, "code, name, discount_bp, is_active", "'SLEEP', 'x', 100, false");
    await coupon(owner, org, "code, name, discount_bp, valid_to", "'OLD', 'x', 100, '2020-01-01'");
    await coupon(owner, org, "code, name, discount_bp, valid_from", "'LATER', 'x', 100, '2999-01-01'");
    for (const code of ["SLEEP", "OLD", "LATER"]) expect((await pgError(apply(owner, "quote", q1, code))).hint, code).toBe("coupon:invalid");
    const once = await coupon(owner, org, "code, name, discount_bp, max_uses", "'ONCE', 'x', 100, 1");
    const counts = async () => (await asUser(owner.id, async (q) => (await q<{ v: Record<string, number> }>("select public.coupon_use_counts($1) as v", [org])).rows[0].v))[once];
    await apply(owner, "quote", q1, "ONCE");
    // applying the same coupon again to the same document is not a second use
    await apply(owner, "quote", q1, "ONCE");
    // owner (917) ב: a draft does not use the coupon, so a second draft may carry it too
    const q2 = await quote();
    await apply(owner, "quote", q2, "ONCE");
    expect(await counts()).toBe(0);
    // sending the first takes the use; the second cannot be sent with the code, and no new draft takes it
    await asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, q1]));
    expect(await counts()).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, q2])))).hint).toBe("coupon:used_up");
    expect(await asAdmin(async (q) => (await q<{ status: string }>("select status from public.quotes where id = $1", [q2])).rows[0].status)).toBe("draft");
    const q3 = await quote();
    expect((await pgError(apply(owner, "quote", q3, "ONCE"))).hint).toBe("coupon:invalid");
    // removed from the draft, it is sent without the code
    await asUser(owner.id, (q) => q("select public.coupon_remove($1, 'quote', $2)", [org, q2]));
    await asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, q2]));
    // a cancelled sent document gives its use back
    await asUser(owner.id, (q) => q("select public.quote_cancel($1, $2)", [org, q1]));
    expect(await counts()).toBe(0);
    await apply(owner, "quote", q3, "ONCE");
  });

  it("owner (915) א: the coupon is judged again at send: switched off, out of its dates or without the key refuses; removed, it sends", async () => {
    const cid = await coupon(owner, org, "code, name, discount_bp", "'LATECHECK', 'x', 300");
    const send = (id: string) => asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, id]));
    const q1 = await quote();
    await apply(owner, "quote", q1, "LATECHECK");
    // switched off after it was applied
    await asUser(owner.id, (q) => q("update public.coupons set is_active = false where id = $1", [cid]));
    expect((await pgError(send(q1))).hint).toBe("coupon:invalid_at_send");
    // on again, but its last day passed
    await asUser(owner.id, (q) => q("update public.coupons set is_active = true, valid_to = '2020-01-01' where id = $1", [cid]));
    expect((await pgError(send(q1))).hint).toBe("coupon:invalid_at_send");
    await asUser(owner.id, (q) => q("update public.coupons set valid_to = null where id = $1", [cid]));
    // without the plan key
    await features(org, { coupons: false });
    expect((await pgError(send(q1))).hint).toBe("feature:coupons");
    await features(org, { coupons: true });
    expect(await asAdmin(async (q) => (await q<{ status: string }>("select status from public.quotes where id = $1", [q1])).rows[0].status)).toBe("draft");
    // valid again: it sends with the code; another draft with the code removed sends without it
    await send(q1);
    const q2 = await quote();
    await apply(owner, "quote", q2, "LATECHECK");
    await asUser(owner.id, (q) => q("update public.coupons set is_active = false where id = $1", [cid]));
    await asUser(owner.id, (q) => q("select public.coupon_remove($1, 'quote', $2)", [org, q2]));
    await send(q2);
  });

  it("only a draft the caller may edit; another business learns nothing", async () => {
    const q1 = await quote();
    // a member who does not own the contact's record (own visibility) cannot edit the quote
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    expect((await pgError(apply(member, "quote", q1, "SALE10"))).code).toBe("42501");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    expect((await pgError(asUser(otherOwner.id, (q) => q("select public.coupon_apply($1, 'quote', $2, 'SALE10')", [org, q1])))).code).toBe("42501");
    // a sent quote takes no coupon
    await asUser(owner.id, (q) => q("select public.quote_send($1, $2)", [org, q1]));
    expect((await pgError(apply(owner, "quote", q1, "SALE10"))).hint).toBe("coupon:not_draft");
  });

  it("orders take a coupon too; a coupon a document carries is never removed", async () => {
    const order = await asUser(owner.id, async (q) => {
      const id = (await q<{ id: string }>("insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, contact])).rows[0].id;
      await q("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'עבודה', 20000, 1)", [org, id]);
      return id;
    });
    const cid = await coupon(owner, org, "code, name, discount_agorot", "'FLAT50', 'x', 5000");
    await apply(owner, "order", order, "FLAT50");
    const row = await asAdmin(async (q) => (await q<{ coupon_id: string; discount_total_agorot: string }>("select coupon_id, discount_total_agorot::text from public.orders where id = $1", [order])).rows[0]);
    expect(row).toEqual({ coupon_id: cid, discount_total_agorot: "5000" });
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.coupons where id = $1", [cid])))).code).toBe("23503");
  });

  it("a coupon above the role's discount ceiling needs the same approval as a typed discount (APR-01 / DSC-02)", async () => {
    await features(org, { approvals: true });
    await asUser(owner.id, (q) =>
      q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind, approver_role) values ($1, 'quote_discount', 500, '{member}', 'role', 'admin')", [org]),
    );
    const big = await coupon(owner, org, "code, name, discount_bp", "'BIG20', 'x', 2000");
    expect(big).toBeDefined();
    const own = await asUser(member.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'של החבר') returning id", [org])).rows[0].id);
    const q1 = await quote(member, own);
    await apply(member, "quote", q1, "BIG20");
    expect((await pgError(asUser(member.id, (q) => q("select public.quote_send($1, $2)", [org, q1])))).hint).toBe("approval:required");
    await features(org, { approvals: false });
  });
});
