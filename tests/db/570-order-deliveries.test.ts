import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * ORD-07: a numbered order's deliveries (a delivery note each), with status, carrier and tracking; the delivered quantities
 * never pass an order line's quantity; lines freeze once the delivery left; shipped_at / delivered_at are the server's; the
 * customer's order page shows the deliveries while the plan holds `order_delivery` (pro and up, owner (967) ג).
 */
describe("order deliveries (ORD-07)", () => {
  let owner: U, member: U;
  let org: string;
  let pipelineId: string, stageId: string;
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const setKey = (on: boolean) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ orders: true, order_delivery: on })]));

  const numberedOrder = (confirm = true) =>
    asUser(member.id, async (q) => {
      const deal = (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'משלוח', $2, $3, $4) returning id", [
          org,
          pipelineId,
          stageId,
          member.id,
        ])
      ).id;
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, member.id])).id;
      const order = (await one<{ id: string }>(q, "insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [org, deal, contact])).id;
      const line = (
        await one<{ id: string }>(q, "insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'כיסא', 1000, 5) returning id", [org, order])
      ).id;
      const group = (await one<{ id: string }>(q, "insert into public.order_lines (organization_id, order_id, kind, name) values ($1, $2, 'group', 'קבוצה') returning id", [org, order])).id;
      if (confirm) await q("select public.order_confirm($1, $2)", [org, order]);
      return { order, line, group };
    });
  const addDelivery = (order: string, extra = "") =>
    asUser(member.id, async (q) => (await one<{ id: string }>(q, `insert into public.order_deliveries (organization_id, order_id${extra ? ", carrier" : ""}) values ($1, $2${extra ? ", $3" : ""}) returning id`, extra ? [org, order, extra] : [org, order])).id);
  const addLine = (delivery: string, line: string, quantity: number) =>
    asUser(member.id, (q) => q("insert into public.order_delivery_lines (organization_id, delivery_id, order_line_id, quantity) values ($1, $2, $3, $4)", [org, delivery, line, quantity]));
  const setStatus = (delivery: string, status: string) => asUser(member.id, (q) => q("update public.order_deliveries set status = $2 where id = $1", [delivery, status]));
  const row = (delivery: string) =>
    asAdmin((q) =>
      one<{ seq: number; number_display: string; status: string; shipped_at: string | null; delivered_at: string | null }>(
        q,
        "select seq, number_display, status, shipped_at, delivered_at from public.order_deliveries where id = $1",
        [delivery],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("odel-owner");
    org = await createOrg(owner.id, "עסק המשלוחים");
    member = await addMember(org, owner.id, "member", "odel-member");
    await setKey(true);
    await asUser(owner.id, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do nothing", [org]));
    const pipe = await asAdmin((q) =>
      one<{ p: string; s: string }>(
        q,
        "select p.id as p, s.id as s from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default and s.kind = 'open' order by s.position limit 1",
        [org],
      ),
    );
    pipelineId = pipe.p;
    stageId = pipe.s;
  });

  it("the key is pro and up (owner (967) ג); without it no delivery is added, but one is still cancelled", async () => {
    const plans = await asAdmin((q) => q<{ key: string; v: string | null }>("select key, features ->> 'order_delivery' as v from public.plans"));
    const expected: Record<string, boolean> = { free: false, personal: false, basic: false, pro: true, business: true };
    for (const r of plans.rows) expect(r.v, r.key).toBe(String(expected[r.key]));
    const { order } = await numberedOrder();
    const delivery = await addDelivery(order);
    await setKey(false);
    try {
      expect((await pgError(addDelivery(order))).hint).toBe("feature:order_delivery");
      expect((await pgError(asUser(member.id, (q) => q("update public.order_deliveries set carrier = 'x' where id = $1", [delivery])))).hint).toBe("feature:order_delivery");
      await setStatus(delivery, "cancelled");
      expect((await row(delivery)).status).toBe("cancelled");
    } finally {
      await setKey(true);
    }
  });

  it("only a numbered order takes deliveries; each is numbered order/seq", async () => {
    const draft = await numberedOrder(false);
    expect((await pgError(addDelivery(draft.order))).code).toBe("42501");
    const { order } = await numberedOrder();
    const first = await addDelivery(order, "דואר ישראל");
    const second = await addDelivery(order);
    const number = await asAdmin((q) => one<{ n: string }>(q, "select number_display as n from public.orders where id = $1", [order]));
    expect((await row(first)).number_display).toBe(`${number.n}/1`);
    expect((await row(second)).seq).toBe(2);
  });

  it("delivered quantities never pass the order line; only item lines of the same order; lines freeze once it left", async () => {
    const { order, line, group } = await numberedOrder();
    const other = await numberedOrder();
    const a = await addDelivery(order);
    const b = await addDelivery(order);
    await addLine(a, line, 3);
    expect((await pgError(addLine(b, line, 3))).hint).toBe("order_delivery:over");
    await addLine(b, line, 2);
    expect((await pgError(addLine(a, group, 1))).hint).toBe("order_delivery:line");
    expect((await pgError(addLine(a, other.line, 1))).hint).toBe("order_delivery:line");
    await setStatus(a, "shipped");
    // a person's write is filtered by RLS (0 rows); a server write is refused by the trigger
    expect(await asUser(member.id, async (q) => (await q("update public.order_delivery_lines set quantity = 1 where delivery_id = $1", [a])).rowCount)).toBe(0);
    expect((await pgError(asAdmin((q) => q("update public.order_delivery_lines set quantity = 1 where delivery_id = $1", [a])))).hint).toBe("order_delivery:frozen");
    // a cancelled delivery frees its quantities and never changes again
    await setStatus(a, "cancelled");
    const c = await addDelivery(order);
    await addLine(c, line, 3);
    expect((await pgError(setStatus(a, "pending"))).hint).toBe("order_delivery:cancelled");
    // deleted only while pending
    expect(await asUser(member.id, async (q) => (await q("delete from public.order_deliveries where id = $1", [a])).rowCount)).toBe(0);
    expect(await asUser(member.id, async (q) => (await q("delete from public.order_deliveries where id = $1", [b])).rowCount)).toBe(1);
  });

  it("the server stamps shipped and delivered; the tracking link is https only", async () => {
    const { order } = await numberedOrder();
    const d = await addDelivery(order);
    await asUser(member.id, (q) => q("update public.order_deliveries set shipped_at = now() where id = $1", [d])).catch(() => null);
    expect((await row(d)).shipped_at).toBeNull();
    await setStatus(d, "shipped");
    const shipped = (await row(d)).shipped_at;
    expect(shipped).not.toBeNull();
    await setStatus(d, "delivered");
    const done = await row(d);
    expect(done.shipped_at).toEqual(shipped);
    expect(done.delivered_at).not.toBeNull();
    expect((await pgError(asUser(member.id, (q) => q("update public.order_deliveries set tracking_url = 'http://track.example.com/1' where id = $1", [d])))).hint).toBe("order_delivery:url");
    await asUser(member.id, (q) => q("update public.order_deliveries set tracking_url = 'https://track.example.com/1', tracking_number = 'RR123456789IL' where id = $1", [d]));
  });

  it("the customer's order page lists the deliveries (no ids) while the key holds", async () => {
    const { order } = await numberedOrder();
    const d = await addDelivery(order, "שליח");
    await asUser(member.id, (q) => q("update public.order_deliveries set tracking_number = 'AB-1', status = 'shipped' where id = $1", [d]));
    const token = await asUser(member.id, async (q) => (await one<{ t: string }>(q, "select public.order_link_create($1, $2) as t", [org, order])).t);
    const page = () => asService(async (q) => (await one<{ p: { deliveries: Record<string, unknown>[] | null } }>(q, "select public.order_public($1) as p", [token])).p);
    const shown = await page();
    expect(shown.deliveries).toHaveLength(1);
    expect(Object.keys(shown.deliveries?.[0] ?? {}).sort()).toEqual(["carrier", "delivered_on", "number", "shipped_on", "status", "tracking_number", "tracking_url"]);
    expect(shown.deliveries?.[0]).toMatchObject({ status: "shipped", carrier: "שליח", tracking_number: "AB-1" });
    await setKey(false);
    try {
      expect((await page()).deliveries).toBeNull();
    } finally {
      await setKey(true);
    }
  });

  // review of 021673
  it("a delivery that left never goes back to preparation; a deleted pending delivery's number is not given again", async () => {
    const { order, line } = await numberedOrder();
    const d = await addDelivery(order);
    await addLine(d, line, 1);
    for (const status of ["shipped", "delivered", "returned"]) {
      await setStatus(d, status);
      expect((await pgError(setStatus(d, "pending"))).hint).toBe("order_delivery:status");
    }
    expect((await row(d)).shipped_at).not.toBeNull();
    const gone = await addDelivery(order);
    expect((await row(gone)).seq).toBe(2);
    expect(await asUser(member.id, async (q) => (await q("delete from public.order_deliveries where id = $1", [gone])).rowCount)).toBe(1);
    expect((await row(await addDelivery(order))).seq).toBe(3);
  });

  it("a cancelled order's deliveries are only cancelled or, while pending, deleted", async () => {
    const { order, line } = await numberedOrder();
    const shipped = await addDelivery(order);
    const pending = await addDelivery(order);
    const pending2 = await addDelivery(order);
    await setStatus(shipped, "shipped");
    await asAdmin((q) => q("update public.orders set status = 'cancelled' where id = $1", [order]));
    // the trigger runs before the policy's check: a new delivery names the order's state
    expect((await pgError(addDelivery(order))).hint).toBe("order_delivery:order");
    expect((await pgError(addLine(pending, line, 1))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("update public.order_deliveries set carrier = 'x' where id = $1", [shipped])))).hint).toBe(
      "order_delivery:order_cancelled",
    );
    expect((await pgError(setStatus(shipped, "delivered"))).hint).toBe("order_delivery:order_cancelled");
    await setStatus(shipped, "cancelled");
    expect((await row(shipped)).status).toBe("cancelled");
    await setStatus(pending2, "cancelled");
    expect(await asUser(member.id, async (q) => (await q("delete from public.order_deliveries where id = $1", [pending])).rowCount)).toBe(1);
  });

  it("no tracking link on the customer's page while the platform's outside-link switch holds the business", async () => {
    const { order } = await numberedOrder();
    const d = await addDelivery(order);
    await asUser(member.id, (q) => q("update public.order_deliveries set tracking_url = 'https://track.example.com/9' where id = $1", [d]));
    const token = await asUser(member.id, async (q) => (await one<{ t: string }>(q, "select public.order_link_create($1, $2) as t", [org, order])).t);
    const page = () => asService(async (q) => (await one<{ p: { deliveries: Record<string, unknown>[] } }>(q, "select public.order_public($1) as p", [token])).p);
    expect((await page()).deliveries[0].tracking_url).toBe("https://track.example.com/9");
    await asAdmin((q) => q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]));
    try {
      expect((await page()).deliveries[0].tracking_url).toBeNull();
    } finally {
      await asAdmin((q) => q("update app.qr_external_blocks set blocked = false where organization_id = $1", [org]));
    }
  });

  it("owner (928) ב: the order becomes delivered once every item line was delivered; forward only; never a cancelled order", async () => {
    const status = (order: string) => asAdmin((q) => one<{ s: string }>(q, "select status as s from public.orders where id = $1", [order])).then((r) => r.s);
    const { order, line } = await numberedOrder();
    expect(await status(order)).toBe("new");
    const a = await addDelivery(order);
    const b = await addDelivery(order);
    await addLine(a, line, 3);
    await addLine(b, line, 2);
    // shipped is not delivered
    await setStatus(a, "shipped");
    await setStatus(b, "shipped");
    expect(await status(order)).toBe("new");
    await setStatus(a, "delivered");
    expect(await status(order)).toBe("new");
    await setStatus(b, "delivered");
    expect(await status(order)).toBe("delivered");
    // a server change: the order's audit entry names no person
    const audit = await asAdmin((q) =>
      one<{ actor: string | null }>(
        q,
        "select actor_id as actor from public.audit_log where entity_type = 'orders' and entity_id = $1 and action = 'update' and changes::text like '%delivered%' order by created_at desc limit 1",
        [order],
      ),
    );
    expect(audit).toBeDefined();
    expect(audit.actor).toBeNull();
    // forward only: a returned delivery leaves the order as it is
    await setStatus(b, "returned");
    expect(await status(order)).toBe("delivered");

    // a cancelled order is never moved; nor is one still short of a line
    const second = await numberedOrder();
    const c = await addDelivery(second.order);
    await addLine(c, second.line, 4);
    await setStatus(c, "delivered");
    expect(await status(second.order)).toBe("new");
    const third = await numberedOrder();
    const d = await addDelivery(third.order);
    await addLine(d, third.line, 5);
    await asAdmin((q) => q("update public.orders set status = 'cancelled' where id = $1", [third.order]));
    await setStatus(d, "cancelled");
    expect(await status(third.order)).toBe("cancelled");
  });
});
