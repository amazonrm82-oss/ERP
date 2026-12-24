import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type Take = { ok: boolean; usage_id: string; finish_token: string; credits: number; credits_left: number | null };

/** AI-01 / AI-02: the switch, the monthly credit quota under one lock, the notices and the usage log (no text). */
describe("AI switch and credits (AI-01, AI-02)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let outsider: { id: string };
  let org: string;
  let otherOrg: string;

  const setQuota = (o: string, base: number | null, perUser: number | null) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', $2::numeric, 'ai_credits_per_user_per_month', $3::numeric) where organization_id = $1",
        [o, base, perUser],
      ),
    );
  const take = (user: string, o: string, action = "record_summary") =>
    asUser(user, async (q) => (await q<{ r: Take }>("select public.ai_credit_take($1, $2) as r", [o, action])).rows[0].r);
  const used = (o: string) =>
    asAdmin(async (q) => (await q<{ n: number | null }>("select credits as n from app.ai_usage_months where organization_id = $1", [o])).rows[0]?.n ?? 0);
  const enable = (o: string, user: string) =>
    asUser(user, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true) on conflict (organization_id) do update set enabled = true", [o]));

  beforeAll(async () => {
    owner = await createUser("ai-owner");
    outsider = await createUser("ai-outsider");
    org = await createOrg(owner.id);
    otherOrg = await createOrg(outsider.id);
    admin = await addMember(org, owner.id, "admin", "ai-admin");
    member = await addMember(org, owner.id, "member", "ai-member");
    viewer = await addMember(org, owner.id, "viewer", "ai-viewer");
    await setQuota(org, 5, 0);
    // (714) ב: AI opens only once its subprocessor entry is in force (tests/db/469 covers the wait); move its day back
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date - 1 where id = (select subprocessor_id from app.ai_processor_entry)");
    });
  });

  it("AI is off by default: nothing is taken", async () => {
    const off = await pgError(take(member.id, org));
    expect(off.code).toBe("P0001");
    expect(off.hint).toBe("ai:off");
    expect(await used(org)).toBe(0);
  });

  it("only owners and admins switch it; members read it", async () => {
    const refused = await pgError(
      asUser(member.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true)", [org])),
    );
    expect(refused.code).toBe("42501");
    await enable(org, admin.id);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.ai_settings where organization_id = $1 and enabled", [org]))).toBe(1);
    expect(await asUser(member.id, async (q) => (await q("update public.ai_settings set enabled = false where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.ai_settings where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("a viewer, an outsider and an unknown action are refused", async () => {
    expect((await pgError(take(viewer.id, org))).code).toBe("42501");
    expect((await pgError(take(outsider.id, org))).code).toBe("42501");
    const bad = await pgError(take(member.id, org, "write_poem"));
    expect(bad.code).toBe("22023");
    expect(bad.hint).toBe("ai:action");
    expect(await used(org)).toBe(0);
  });

  it("counts credits, logs ids and numbers only, and refuses over the quota", async () => {
    const first = await take(member.id, org);
    expect(first.ok).toBe(true);
    expect(first.credits).toBe(1);
    expect(first.credits_left).toBe(4);
    for (let i = 0; i < 4; i++) await take(admin.id, org);
    expect(await used(org)).toBe(5);
    const over = await pgError(take(member.id, org));
    expect(over.code).toBe("P0001");
    expect(over.hint).toBe("limit:ai_credits");
    expect(await used(org)).toBe(5);

    // the log has no column that can hold text the model read or wrote (AUT-14 adds by_automation, a boolean; BIL-13 paid_from,
    // plan | bought)
    const columns = await asAdmin(async (q) =>
      (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'ai_usage_log'")).rows.map((r) => r.c),
    );
    expect(columns.sort()).toEqual(
      [
        "action", "created_at", "credits", "credits_returned", "finish_token_sha256", "finished_at", "id", "input_tokens",
        "input_trimmed", "model", "month", "organization_id", "outcome", "output_cut", "output_tokens", "user_id", "by_automation",
        "paid_from",
      ].sort(),
    );
  });

  it("owners and admins hear at 80% and at 100%, once each", async () => {
    const titles = await asAdmin(async (q) =>
      (await q<{ title: string; user_id: string }>("select title, user_id from public.notifications where organization_id = $1 and type = 'system' and title like '%AI%'", [org])).rows,
    );
    expect(titles.filter((t) => t.title.includes("80%")).map((t) => t.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(titles.filter((t) => t.title.includes("נגמרו")).map((t) => t.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(titles.some((t) => t.user_id === member.id)).toBe(false);
    // review L4: whole numbers in the text
    const bodies = await asAdmin(async (q) =>
      (await q<{ body: string }>("select body from public.notifications where organization_id = $1 and type = 'system' and title like '%AI%'", [org])).rows.map((r) => r.body),
    );
    expect(bodies.every((b) => / מתוך 5 קרדיטים/.test(b))).toBe(true);
  });

  const finish = (user: string, usage: string, token: string | null, outcome: string, model: string | null = null, inTok: number | null = null, outTok: number | null = null, cut = false) =>
    asUser(user, async (q) =>
      (await q<{ r: { ok: boolean; reason?: string } }>("select public.ai_usage_finish($1, $2, $3, $4, $5, $6, $7, $8) as r", [org, usage, token, outcome, model, inTok, outTok, cut])).rows[0].r,
    );

  it("finish: the same person once, with the token; not_sent gives the credits back, other outcomes keep them", async () => {
    await setQuota(org, 100, 0);
    const a = await take(member.id, org);
    expect(a.finish_token).toMatch(/^[0-9a-f]{64}$/);
    const before = await used(org);
    // someone else cannot finish it, even with the token
    expect((await finish(admin.id, a.usage_id, a.finish_token, "not_sent")).ok).toBe(false);
    const done = await finish(member.id, a.usage_id, a.finish_token, "not_sent", "claude-opus-5-5", 0, 0);
    expect(done.ok).toBe(true);
    expect(await used(org)).toBe(before - 1);
    // the token is spent: a second finish (with it) is refused as not found, nothing moves
    expect(await finish(member.id, a.usage_id, a.finish_token, "not_sent")).toEqual({ ok: false, reason: "not_found" });
    expect(await used(org)).toBe(before - 1);

    const b = await take(member.id, org);
    await finish(member.id, b.usage_id, b.finish_token, "ok", "claude-opus-5-5", 1200, 300, true);
    expect(await used(org)).toBe(before);
    const row = await asAdmin(async (q) => (await q("select outcome, model, input_tokens, output_tokens, output_cut, finish_token_sha256 from public.ai_usage_log where id = $1", [b.usage_id])).rows[0]);
    expect(row).toEqual({ outcome: "ok", model: "claude-opus-5-5", input_tokens: 1200, output_tokens: 300, output_cut: true, finish_token_sha256: null });
    expect((await pgError(finish(member.id, b.usage_id, b.finish_token, "weird"))).code).toBe("22023");
  });

  it("review H1: without the right token nothing changes, and the person cannot read the token's hash", async () => {
    const c = await take(member.id, org);
    const before = await used(org);
    const snapshot = () => asAdmin(async (q) => (await q("select outcome, model, credits_returned, finished_at from public.ai_usage_log where id = $1", [c.usage_id])).rows[0]);
    const start = await snapshot();
    expect(await finish(member.id, c.usage_id, null, "not_sent", "x", 1, 1)).toEqual({ ok: false, reason: "not_found" });
    expect(await finish(member.id, c.usage_id, "0".repeat(64), "not_sent", "x", 1, 1)).toEqual({ ok: false, reason: "not_found" });
    expect(await finish(member.id, c.usage_id, "not-a-token", "not_sent")).toEqual({ ok: false, reason: "not_found" });
    expect(await snapshot()).toEqual(start);
    expect(await used(org)).toBe(before);
    // the person reads their own log row, but never the hash; a select of every column is refused
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.ai_usage_log where id = $1", [c.usage_id]))).toBe(1);
    expect((await pgError(asUser(member.id, (q) => q("select finish_token_sha256 from public.ai_usage_log where id = $1", [c.usage_id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from public.ai_usage_log where id = $1", [c.usage_id])))).code).toBe("42501");
    // only the server's token finishes it
    expect((await finish(member.id, c.usage_id, c.finish_token, "provider_error")).ok).toBe(true);
    expect(await used(org)).toBe(before);
  });

  it("review L2: at most 60 actions a person an hour in a business", async () => {
    const r = await addMember(org, owner.id, "member", "ai-rate");
    await asAdmin((q) =>
      q("insert into public.ai_usage_log (organization_id, user_id, action, credits, month, outcome) select $1, $2, 'record_summary', 0, current_date, 'ok' from generate_series(1, 60)", [org, r.id]),
    );
    const refused = await pgError(take(r.id, org));
    expect(refused.code).toBe("P0001");
    expect(refused.hint).toBe("ai:rate");
    // an hour later the person may go on
    await asAdmin((q) => q("update public.ai_usage_log set created_at = now() - interval '61 minutes' where organization_id = $1 and user_id = $2", [org, r.id]));
    expect((await take(r.id, org)).ok).toBe(true);
  });

  it("review L3: who last changed the switch is the writing session", async () => {
    await asUser(admin.id, (q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org]));
    expect(await asAdmin(async (q) => (await q<{ u: string }>("select updated_by as u from public.ai_settings where organization_id = $1", [org])).rows[0].u)).toBe(admin.id);
  });

  it("owners/admins read the whole log; a person only their own rows; nobody writes it", async () => {
    const all = await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]));
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(all);
    const mine = await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(mine);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("update public.ai_usage_log set credits = 0 where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.ai_usage_log where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("the summary is for owners and admins, per person", async () => {
    const s = await asUser(admin.id, async (q) => (await q<{ r: { allowed: boolean; quota: number; used: number; by_user: { user_id: string; credits: number }[] } }>("select public.ai_usage_summary($1) as r", [org])).rows[0].r);
    expect(s.allowed).toBe(true);
    expect(Number(s.quota)).toBe(100);
    expect(s.used).toBe(await used(org));
    expect(s.by_user.reduce((n, u) => n + u.credits, 0)).toBe(s.used);
    const m = await asUser(member.id, async (q) => (await q<{ r: { allowed: boolean } }>("select public.ai_usage_summary($1) as r", [org])).rows[0].r);
    expect(m).toEqual({ allowed: false });
    const o = await asUser(outsider.id, async (q) => (await q<{ r: { allowed: boolean } }>("select public.ai_usage_summary($1) as r", [org])).rows[0].r);
    expect(o).toEqual({ allowed: false });
  });

  it("the quota counts per-user credits by paid seats; another business's credits are its own", async () => {
    await setQuota(otherOrg, 0, 2);
    await enable(otherOrg, outsider.id);
    const seats = await asAdmin(async (q) => (await q<{ n: number }>("select app.paid_seat_count($1) as n", [otherOrg])).rows[0].n);
    const r = await take(outsider.id, otherOrg);
    expect(r.credits_left).toBe(2 * seats - 1);
    expect(await used(org)).toBeGreaterThan(0);
    expect(await used(otherOrg)).toBe(1);
  });

  it("records only whether the text was trimmed (owner (691) א)", async () => {
    const t = await asUser(member.id, async (q) => (await q<{ r: Take }>("select public.ai_credit_take($1, 'record_summary', true) as r", [org])).rows[0].r);
    const plain = await take(member.id, org);
    const flags = await asAdmin(async (q) =>
      (await q<{ id: string; input_trimmed: boolean }>("select id, input_trimmed from public.ai_usage_log where id in ($1, $2)", [t.usage_id, plain.usage_id])).rows,
    );
    expect(flags.find((f) => f.id === t.usage_id)?.input_trimmed).toBe(true);
    expect(flags.find((f) => f.id === plain.usage_id)?.input_trimmed).toBe(false);
  });

  it("removes log rows older than 12 months and keeps the rest (owner (697) א)", async () => {
    const old = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.ai_usage_log (organization_id, user_id, action, credits, month, created_at) values ($1, $2, 'record_summary', 1, '2025-01-01', now() - interval '13 months') returning id", [org, member.id])).rows[0].id,
    );
    const before = await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]));
    const n = await asAdmin(async (q) => (await q<{ n: number }>("select app.run_ai_usage_log_purge() as n")).rows[0].n);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where id = $1", [old]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(before - 1);
  });

  it("a read-only business takes nothing, and cannot switch AI on; switching off still works", async () => {
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      const ro = await pgError(take(member.id, org));
      expect(ro.hint).toBe("ai:read_only");
      await asUser(owner.id, (q) => q("update public.ai_settings set enabled = false where organization_id = $1", [org]));
      expect((await pgError(asUser(owner.id, (q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org])))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });
});
