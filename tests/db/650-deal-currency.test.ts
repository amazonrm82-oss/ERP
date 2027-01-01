import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

type U = { id: string; email: string };
type Row = Record<string, unknown>;

const staffIds: string[] = [];
afterAll(async () => {
  await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1::uuid[])", [staffIds]));
  await closePool();
});

// the business's today and a day n days before it (the tests' businesses keep the default zone, Asia/Jerusalem)
const day = (back: number) => `((now() at time zone 'Asia/Jerusalem')::date - ${back})`;

/**
 * DEAL-12 (owner's answer (1146) א): a deal may hold its amount in a foreign currency; amount_agorot stays the shekel value,
 * worked out at the Bank of Israel rate (public.exchange_rates) of the day the amount was saved, or of the won day.
 */
describe("deal currency and daily rates (DEAL-12)", () => {
  let owner: U, member: U, member2: U, viewer: U, outsider: U, staff: U, support: U;
  let org: string, otherOrg: string;
  let openStage: string, wonStage: string, pipeline: string;

  const newDeal = (who: U, extra: Record<string, unknown>, inOrg = org) =>
    asUser(who.id, async (q) => {
      const cols = ["organization_id", "name", "pipeline_id", "stage_id", ...Object.keys(extra)];
      const values = [inOrg, "עסקה במטבע", pipeline, openStage, ...Object.values(extra)];
      const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
      return (await q<{ id: string }>(`insert into public.deals (${cols.join(", ")}) values (${placeholders}) returning id`, values)).rows[0].id;
    });
  const deal = (id: string) =>
    asAdmin(
      async (q) =>
        (
          await q<Row>(
            "select amount_agorot::float8 as amount, foreign_currency, foreign_amount::float8 as foreign_amount, fx_rate::float8 as fx_rate, fx_rate_on::text as fx_rate_on, amount_auto, amount_source from public.deals where id = $1",
            [id],
          )
        ).rows[0],
    );
  const dayText = (back: number) => asAdmin(async (q) => (await q<{ d: string }>(`select ${day(back)}::text as d`)).rows[0].d);
  const setRate = (who: U, currency: string, back: number, rate: number, source = "manual") =>
    asMfaUser(who.id, (q) => q(`select public.platform_set_exchange_rate($1, ${day(back)}, $2, $3)`, [currency, rate, source]));
  const withKey = (on: boolean, inOrg = org) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('deal_currency', $2::boolean) where organization_id = $1",
        [inOrg, on],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("fx-owner");
    org = await createOrg(owner.id, "עסק מטבעות");
    member = await addMember(org, owner.id, "member", "fx-member");
    viewer = await addMember(org, owner.id, "viewer", "fx-viewer");
    member2 = await addMember(org, owner.id, "member", "fx-member2");
    outsider = await createUser("fx-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    staff = await createUser("fx-staff");
    support = await createUser("fx-support");
    staffIds.push(staff.id, support.id);
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = excluded.role", [staff.id]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]);
      // the rates this file uses are its own: a clean slate for them
      await q("delete from public.exchange_rates where currency in ('USD', 'EUR', 'GBP')");
    });
    const p = await defaultPipeline(org);
    pipeline = p.pipelineId;
    openStage = p.stages.find((s) => s.kind === "open")!.id;
    wonStage = p.stages.find((s) => s.kind === "won")!.id;
  });

  it("the plan key is off in every plan and in the fallback", async () => {
    const rows = await asAdmin(
      async (q) =>
        (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'deal_currency')::boolean as on from public.plans order by key")).rows,
    );
    expect(rows.every((r) => r.on !== true)).toBe(true);
    const fallback = await asAdmin(async (q) => (await q<{ v: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'deal_currency')::boolean as v")).rows[0].v);
    expect(fallback).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select app.org_has_feature($1, 'deal_currency') as v", [org])).rows[0].v)).toBe(false);
  });

  it("only the platform owner at aal2 writes a rate; each write is logged", async () => {
    expect((await pgError(setRate(support, "USD", 5, 3.5))).code).toBe("42501");
    expect((await pgError(asUser(staff.id, (q) => q(`select public.platform_set_exchange_rate('USD', ${day(5)}, 3.5)`)))).code).toBe("42501");
    expect((await pgError(setRate(member, "USD", 5, 3.5))).code).toBe("42501");
    // a closed list, a day that has come, a positive rate
    expect((await pgError(setRate(staff, "JPY", 5, 0.02))).code).toBe("22023");
    expect((await pgError(setRate(staff, "ILS", 5, 1))).code).toBe("22023");
    expect((await pgError(setRate(staff, "USD", -1, 3.5))).code).toBe("22023");
    expect((await pgError(setRate(staff, "USD", 5, 0))).code).toBe("22023");
    expect((await pgError(setRate(staff, "USD", 5, 3.5, "guess"))).code).toBe("22023");

    await setRate(staff, "USD", 5, 3.5);
    await setRate(staff, "USD", 2, 3.61, "boi");
    await setRate(staff, "USD", 2, 3.6, "boi"); // a correction of the same day
    await setRate(staff, "USD", 2, 3.6, "boi"); // the same value: nothing to log
    await setRate(staff, "EUR", 1, 3.9);
    const rows = await asAdmin(
      async (q) => (await q<Row>("select currency, rate::float8 as rate, source from public.exchange_rates order by currency, rate_on")).rows,
    );
    expect(rows).toEqual([
      { currency: "EUR", rate: 3.9, source: "manual" },
      { currency: "USD", rate: 3.5, source: "manual" },
      { currency: "USD", rate: 3.6, source: "boi" },
    ]);
    const logged = await asAdmin(
      async (q) =>
        (
          await q<Row>(
            "select details ->> 'currency' as currency, (details ->> 'rate')::float8 as rate, (details ->> 'old_rate')::float8 as old_rate from app.platform_log where actor_id = $1 and action = 'exchange_rate.set' order by created_at, id",
            [staff.id],
          )
        ).rows,
    );
    expect(logged).toEqual([
      { currency: "USD", rate: 3.5, old_rate: null },
      { currency: "USD", rate: 3.61, old_rate: null },
      { currency: "USD", rate: 3.6, old_rate: 3.61 },
      { currency: "EUR", rate: 3.9, old_rate: null },
    ]);
  });

  it("every signed-in user reads the rates; nobody writes them directly; a visitor reads nothing", async () => {
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.exchange_rates where currency = 'USD'"))).toBe(2);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.exchange_rates where currency = 'USD'"))).toBe(2);
    expect((await pgError(asAnon((q) => q("select 1 from public.exchange_rates")))).code).toBe("42501");
    for (const sql of [
      `insert into public.exchange_rates (currency, rate_on, rate) values ('GBP', ${day(3)}, 4.5)`,
      "update public.exchange_rates set rate = 1 where currency = 'USD'",
      "delete from public.exchange_rates where currency = 'USD'",
    ]) {
      expect((await pgError(asMfaUser(staff.id, (q) => q(sql)))).code).toBe("42501");
    }
  });

  it("without the plan key no foreign amount is set; a shekel deal is unchanged", async () => {
    await withKey(false);
    expect((await pgError(newDeal(member, { foreign_currency: "USD", foreign_amount: 100000 }))).hint).toBe("feature:deal_currency");
    const plain = await newDeal(member, { amount_agorot: 50000 });
    expect(await deal(plain)).toMatchObject({ amount: 50000, foreign_currency: null, fx_rate: null });
    expect((await pgError(asUser(member.id, (q) => q("update public.deals set foreign_currency = 'USD', foreign_amount = 1 where id = $1", [plain]))))
      .hint).toBe("feature:deal_currency");
  });

  it("an outsider gets RLS's answer, never the plan's", async () => {
    await withKey(false, otherOrg);
    const e = await pgError(newDeal(member, { foreign_currency: "USD", foreign_amount: 100 }, otherOrg));
    expect(e.code).toBe("42501");
    expect(e.hint ?? null).toBeNull();
  });

  it("with the key the shekel value is worked out at the latest rate on or before today", async () => {
    await withKey(true);
    const id = await newDeal(member, { foreign_currency: "USD", foreign_amount: 100050, amount_agorot: 1 });
    expect(await deal(id)).toEqual({
      amount: 360180, // 1,000.50 x 3.6, half up
      foreign_currency: "USD",
      foreign_amount: 100050,
      fx_rate: 3.6,
      fx_rate_on: await dayText(2),
      amount_auto: null,
      amount_source: null,
    });
    // the rate and its day are the server's
    // (deals takes a table-wide update grant, so a client's value is put back by the trigger)
    await asUser(member.id, (q) => q("update public.deals set fx_rate = 1, fx_rate_on = '2001-01-01' where id = $1", [id]));
    expect(await deal(id)).toMatchObject({ amount: 360180, fx_rate: 3.6, fx_rate_on: await dayText(2) });
    expect(await deal(await newDeal(member, { amount_agorot: 100, fx_rate: 9, fx_rate_on: "2001-01-01" }))).toMatchObject({ fx_rate: null, fx_rate_on: null });
    // a currency with no rate at all is refused; half a pair too
    expect((await pgError(newDeal(member, { foreign_currency: "GBP", foreign_amount: 100 }))).hint).toBe("deal_currency:no_rate");
    expect((await pgError(newDeal(member, { foreign_currency: "USD" }))).hint).toBe("deal_currency:pair");
    expect((await pgError(newDeal(member, { foreign_currency: "JPY", foreign_amount: 100 }))).hint).toBe("deal_currency:pair");
    // a viewer writes nothing
    expect((await pgError(newDeal(viewer, { foreign_currency: "USD", foreign_amount: 1 }))).code).toBe("42501");
  });

  it("changing the foreign amount works it out again; a typed shekel value turns the deal back into shekels", async () => {
    const id = await newDeal(member, { foreign_currency: "EUR", foreign_amount: 20000 });
    expect(await deal(id)).toMatchObject({ amount: 78000, fx_rate: 3.9 });
    await asUser(member.id, (q) => q("update public.deals set foreign_amount = 30000 where id = $1", [id]));
    expect(await deal(id)).toMatchObject({ amount: 117000, foreign_amount: 30000 });
    // an unrelated change keeps everything
    await asUser(member.id, (q) => q("update public.deals set name = 'שם חדש' where id = $1", [id]));
    expect(await deal(id)).toMatchObject({ amount: 117000, foreign_currency: "EUR", fx_rate: 3.9 });
    await asUser(member.id, (q) => q("update public.deals set amount_agorot = 50000 where id = $1", [id]));
    expect(await deal(id)).toMatchObject({ amount: 50000, foreign_currency: null, foreign_amount: null, fx_rate: null, fx_rate_on: null });
    // clearing needs no key
    const again = await newDeal(member, { foreign_currency: "EUR", foreign_amount: 100 });
    await withKey(false);
    await asUser(member.id, (q) => q("update public.deals set foreign_currency = null, foreign_amount = null where id = $1", [again]));
    expect(await deal(again)).toMatchObject({ amount: 390, foreign_currency: null, fx_rate: null });
    await withKey(true);
  });

  it("deal lines and recurring revenue stay in shekels", async () => {
    const foreign = await newDeal(member, { foreign_currency: "USD", foreign_amount: 1000 });
    const line = await pgError(
      asUser(member.id, (q) =>
        q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שורה', 500)", [org, foreign]),
      ),
    );
    expect(line.hint).toBe("deal_currency:lines");
    const withLines = await newDeal(member, { amount_agorot: 1000 });
    await asUser(member.id, (q) =>
      q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שורה', 500)", [org, withLines]),
    );
    expect((await pgError(asUser(member.id, (q) => q("update public.deals set foreign_currency = 'USD', foreign_amount = 10 where id = $1", [withLines]))))
      .hint).toBe("deal_currency:lines");
    expect((await pgError(newDeal(member, { foreign_currency: "USD", foreign_amount: 10, billing_kind: "monthly", recurring_amount_agorot: 100 }))).hint).toBe(
      "deal_currency:recurring",
    );
    expect((await pgError(asUser(member.id, (q) => q("update public.deals set billing_kind = 'yearly', recurring_amount_agorot = 100 where id = $1", [foreign]))))
      .hint).toBe("deal_currency:recurring");
  });

  it("a deal entering a won stage is worked out again at the rate of its won day", async () => {
    const id = await newDeal(member, { foreign_currency: "USD", foreign_amount: 10000 });
    expect(await deal(id)).toMatchObject({ amount: 36000, fx_rate: 3.6 });
    await asUser(member.id, (q) =>
      q(`update public.deals set stage_id = $2, closed_at = (${day(4)} + time '12:00') at time zone 'Asia/Jerusalem' where id = $1`, [id, wonStage]),
    );
    expect(await deal(id)).toMatchObject({ amount: 35000, fx_rate: 3.5, fx_rate_on: await dayText(5) });
    // the won deal's foreign amount changed later: the won day's rate again
    await asUser(member.id, (q) => q("update public.deals set foreign_amount = 20000 where id = $1", [id]));
    expect(await deal(id)).toMatchObject({ amount: 70000, fx_rate: 3.5 });
    // no rate known on the won day: the value stays as it was
    const early = await newDeal(member, { foreign_currency: "USD", foreign_amount: 10000 });
    await asUser(member.id, (q) =>
      q(`update public.deals set stage_id = $2, closed_at = (${day(30)} + time '12:00') at time zone 'Asia/Jerusalem' where id = $1`, [early, wonStage]),
    );
    expect(await deal(early)).toMatchObject({ amount: 36000, fx_rate: 3.6 });
  });

  it("the revenue report adds shekels", async () => {
    const r = await asUser(owner.id, async (q) =>
      (
        await q<{ r: { by_month: { amount: number }[] } }>("select public.report_revenue($1, now() - interval '60 days', now() + interval '1 day') as r", [org])
      ).rows[0].r,
    );
    const total = r.by_month.reduce((sum, m) => sum + Number(m.amount), 0);
    // the two won deals of the previous test: 70,000 and 36,000 agorot
    expect(total).toBe(106000);
  });

  it("quotes are in shekels: no quote on a deal with a foreign amount, no foreign amount on a deal with a live quote", async () => {
    await withKey(true);
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = feature_overrides || '{\"quotes\": true}'::jsonb where organization_id = $1", [org]),
    );
    const foreign = await newDeal(member, { foreign_currency: "USD", foreign_amount: 1000 });
    const quoteOn = (who: U | null, dealId: string) => {
      const sql = "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id";
      return who
        ? asUser(who.id, async (q) => (await q<{ id: string }>(sql, [org, dealId])).rows[0].id)
        : asAdmin(async (q) => (await q<{ id: string }>(sql, [org, dealId])).rows[0].id);
    };
    // a person, an owner, and the server (a version, a duplicate, an addendum or an automation's step all insert)
    expect((await pgError(quoteOn(member, foreign))).hint).toBe("deal_currency:quote");
    expect((await pgError(quoteOn(owner, foreign))).hint).toBe("deal_currency:quote");
    expect((await pgError(quoteOn(null, foreign))).hint).toBe("deal_currency:quote");
    // an outsider learns nothing of the deal
    const outsiderTry = await pgError(quoteOn(outsider, foreign));
    expect(outsiderTry.code).toBe("42501");
    expect(outsiderTry.hint ?? null).toBeNull();

    // a shekel deal with a draft quote gets no foreign amount; once the draft is gone it may
    const shekel = await newDeal(member, { amount_agorot: 1000 });
    const draft = await quoteOn(member, shekel);
    const setForeign = () => asUser(member.id, (q) => q("update public.deals set foreign_currency = 'USD', foreign_amount = 10 where id = $1", [shekel]));
    expect((await pgError(setForeign())).hint).toBe("deal_currency:quote");
    await asUser(member.id, (q) => q("delete from public.quotes where id = $1", [draft]));
    await setForeign();
    expect(await deal(shekel)).toMatchObject({ foreign_currency: "USD", amount: 36 });
    // a quote that ended (cancelled, rejected or expired) does not hold the deal in shekels
    const ended = await newDeal(member, { amount_agorot: 1000 });
    const old = await quoteOn(member, ended);
    await asAdmin(async (q) => {
      // as old data: the quote's own rules would not let a draft expire
      await q("set local session_replication_role = replica");
      await q("update public.quotes set status = 'expired' where id = $1", [old]);
    });
    await asUser(member.id, (q) => q("update public.deals set foreign_currency = 'EUR', foreign_amount = 10 where id = $1", [ended]));
    expect(await deal(ended)).toMatchObject({ foreign_currency: "EUR" });
  });

  it("a person who may not write the quote or the line gets RLS's plain answer, never the currency's (RVW-23)", async () => {
    await withKey(true);
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = feature_overrides || '{\"quotes\": true}'::jsonb where organization_id = $1", [org]),
    );
    const foreign = await newDeal(member, { foreign_currency: "USD", foreign_amount: 500 });
    // member2 reads the deal (org visibility) but does not edit it; the viewer writes nothing
    expect(await asUser(member2.id, (q) => count(q, "select 1 from public.deals where id = $1", [foreign]))).toBe(1);
    for (const who of [viewer, member2]) {
      const quote = await pgError(
        asUser(who.id, (q) => q("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2)", [org, foreign])),
      );
      expect(quote.code, who.email).toBe("42501");
      expect(quote.hint ?? null, who.email).toBeNull();
      const line = await pgError(
        asUser(who.id, (q) =>
          q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot) values ($1, $2, 'שורה', 500)", [org, foreign]),
        ),
      );
      expect(line.code, who.email).toBe("42501");
      expect(line.hint ?? null, who.email).toBeNull();
    }
  });
});
