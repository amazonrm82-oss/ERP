import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

// ---------------------------------------------------------------------------------------------------------------------
// BIZ-06 completion, owner (866) ב: a document scan weighs 2 credits (021629). The included credits of the month first, else
// the whole weight from the bought balance; a refusal that names a short balance; the 0 notice of the bought balance says
// "AI stops" only when nothing included is left; give-backs return the whole weight.
// ---------------------------------------------------------------------------------------------------------------------
describe("owner (866) ב: document_scan weighs 2 credits", () => {
  let savedEffective: string | null = null;

  beforeAll(async () => {
    await asAdmin(async (q) => {
      savedEffective =
        (await q<{ d: string }>("select effective_from::text as d from public.subprocessors where id = (select subprocessor_id from app.ai_processor_entry)")).rows[0]?.d ?? null;
      // (714) ב: AI opens only once its subprocessor entry is in force; move its day back (tests/db/469 covers the wait)
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date - 1 where id = (select subprocessor_id from app.ai_processor_entry)");
    });
  });
  afterAll(async () => {
    if (savedEffective !== null) {
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.subprocessors set effective_from = $1::date where id = (select subprocessor_id from app.ai_processor_entry)", [savedEffective]);
      });
    }
  });

  async function aiOrg(label: string, quota: number) {
    const owner = await createUser(`${label}-owner`);
    const org = await createOrg(owner.id, `עסק ${label}`);
    const member = await addMember(org, owner.id, "member", `${label}-member`);
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'active' where id = $1", [org]);
      await q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', $2::int, 'ai_credits_per_user_per_month', 0) where organization_id = $1",
        [org, quota],
      );
    });
    await asUser(owner.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true) on conflict (organization_id) do update set enabled = true", [org]));
    return { owner, member, org };
  }
  const take = (u: U, org: string, action: string) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.ai_credit_take($1, $2) as r", [org, action])).r);
  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };
  const balance = (org: string) =>
    asAdmin(async (q) => (await q<{ b: number }>("select balance as b from app.ai_credit_balances where organization_id = $1", [org])).rows[0]?.b ?? null);
  const monthUsed = (org: string) =>
    asAdmin(async (q) => (await q<{ c: number }>("select credits as c from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)", [org])).rows[0]?.c ?? 0);
  const grant = (org: string, credits: number) => asAdmin((q) => q("select app.ai_credit_move($1, 'purchase', $2, null, null, null)", [org, credits]));
  const titles = (org: string, u: U) =>
    asAdmin(async (q) =>
      (await q<{ t: string; b: string }>("select title as t, body as b from public.notifications where organization_id = $1 and user_id = $2 order by created_at, id", [org, u.id])).rows,
    );
  const warned = (org: string) =>
    asAdmin(async (q) =>
      (await one<{ w: string | null }>(q, "select warned_100_at::text as w from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)", [org]))?.w ?? null,
    );

  it("the table holds document_scan: 2 and every other kind 1", async () => {
    const table = await asAdmin(async (q) => (await one<{ t: Record<string, number> }>(q, "select app.ai_action_credits() as t")).t);
    expect(table.document_scan).toBe(2);
    for (const [key, value] of Object.entries(table)) if (key !== "document_scan") expect(value, key).toBe(1);
  });

  it("takes 2 included credits; a give-back returns both to the month", async () => {
    const { member, org } = await aiOrg("docscan-a", 5);
    const a = await take(member, org, "document_scan");
    expect(a).toMatchObject({ ok: true, credits: 2, paid_from: "plan", credits_left: 3 });
    expect(await monthUsed(org)).toBe(2);
    await asUser(member.id, (q) => q("select public.ai_usage_finish($1, $2, $3, 'not_sent')", [org, a.usage_id, a.finish_token]));
    expect(await monthUsed(org)).toBe(0);
  });

  it("with 1 included credit left and no bought credit: refused as a short balance; a light action still runs", async () => {
    const { member, org } = await aiOrg("docscan-b", 3);
    await take(member, org, "document_scan");
    expect(await hint(take(member, org, "document_scan"))).toBe("ai:credits_short");
    expect(await monthUsed(org)).toBe(2);
    expect((await take(member, org, "record_summary")).paid_from).toBe("plan");
    expect(await monthUsed(org)).toBe(3);
    // nothing left at all: the old "used up" refusal
    expect(await hint(take(member, org, "document_scan"))).toBe("limit:ai_credits");
  });

  it("with 1 included credit left: the whole weight from bought credits; 1 bought credit alone is short", async () => {
    const { owner, member, org } = await aiOrg("docscan-c", 3);
    await take(member, org, "document_scan");
    await grant(org, 1);
    expect(await hint(take(member, org, "document_scan"))).toBe("ai:credits_short");
    expect(await balance(org)).toBe(1);
    await grant(org, 2);
    const b = await take(member, org, "document_scan");
    expect(b).toMatchObject({ ok: true, credits: 2, paid_from: "bought", credits_left: 1, bought_left: 1 });
    expect(await monthUsed(org)).toBe(2);
    // 1 included credit is still there: the month is not marked as warned yet
    expect(await warned(org)).toBeNull();
    // a give-back returns both bought credits
    await asUser(member.id, (q) => q("select public.ai_usage_finish($1, $2, $3, 'not_sent')", [org, b.usage_id, b.finish_token]));
    expect(await balance(org)).toBe(3);
    expect((await titles(org, owner)).map((n) => n.t)).toEqual([]);
  });

  it("the 0 notice of the bought balance is accurate: no 'AI stops' while an included credit remains; the last included credit then judges the stop", async () => {
    const { owner, member, org } = await aiOrg("docscan-d", 3);
    await take(member, org, "document_scan");
    await grant(org, 2);
    // bought 2 -> 0 by a document scan while 1 included credit remains
    expect((await take(member, org, "document_scan")).paid_from).toBe("bought");
    const after = await titles(org, owner);
    expect(after.map((n) => n.t)).toEqual(["הקרדיטים שנרכשו נגמרו"]);
    expect(after[0].b).toContain("נשארו 1 קרדיטים כלולים");
    expect(after[0].b).not.toContain("נעצרות");
    // the last included credit: now nothing is left of either, so the stop notice goes (owners and admins), once
    expect((await take(member, org, "record_summary")).paid_from).toBe("plan");
    const final = await titles(org, owner);
    expect(final.map((n) => n.t)).toEqual(["הקרדיטים שנרכשו נגמרו", "קרדיטי ה-AI של החודש נגמרו"]);
    expect(await warned(org)).not.toBeNull();
  });

  it("when nothing included is left, the bought balance reaching 0 keeps the stop wording", async () => {
    const { owner, member, org } = await aiOrg("docscan-e", 2);
    await grant(org, 2);
    // the included credits are used up while bought credits remain: no 'stop' notice yet (857 ג)
    expect((await take(member, org, "document_scan")).paid_from).toBe("plan");
    expect((await titles(org, owner)).map((n) => n.t)).toEqual([]);
    expect((await take(member, org, "document_scan")).paid_from).toBe("bought");
    expect((await titles(org, owner)).map((n) => n.t)).toEqual(["קרדיטי ה-AI של החודש נגמרו"]);
    expect(await warned(org)).not.toBeNull();
  });
});
