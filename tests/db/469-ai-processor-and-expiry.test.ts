import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type Take = { ok: boolean; usage_id: string; finish_token: string };

/**
 * RVW-186 (714) ב: AI waits for its own subprocessor entry; RVW-187 (715) ב: a reservation nobody finished within 10
 * minutes goes back to its own month's quota (in ai_credit_take and in the pg_cron sweep).
 */
describe("AI subprocessor entry and reservation expiry (714, 715)", () => {
  let owner: { id: string };
  let member: { id: string };
  let outsider: { id: string };
  let org: string;

  // the entry's day, moved as a superuser past the guard (a test only)
  const setEntryDay = (offsetDays: number) =>
    asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date + $1::int where id = (select subprocessor_id from app.ai_processor_entry)", [offsetDays]);
    });
  const availability = (user: string) =>
    asUser(user, async (q) => (await q<{ r: { in_force: boolean; opens_on: string | null } }>("select public.ai_availability() as r")).rows[0].r);
  const take = (user: string) =>
    asUser(user, async (q) => (await q<{ r: Take }>("select public.ai_credit_take($1, 'record_summary') as r", [org])).rows[0].r);
  const monthCredits = (month: string) =>
    asAdmin(async (q) => (await q<{ n: number }>("select credits as n from app.ai_usage_months where organization_id = $1 and month = $2", [org, month])).rows[0]?.n ?? 0);
  const currentMonth = () => asAdmin(async (q) => (await q<{ m: string }>("select to_char(app.ai_month($1), 'YYYY-MM-DD') as m", [org])).rows[0].m);
  const age = (id: string, minutes: number) =>
    asAdmin((q) => q("update public.ai_usage_log set created_at = now() - make_interval(mins => $2) where id = $1", [id, minutes]));
  const row = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ outcome: string; credits_returned: boolean; finished: boolean; hash: boolean }>(
        "select outcome, credits_returned, finished_at is not null as finished, finish_token_sha256 is not null as hash from public.ai_usage_log where id = $1",
        [id],
      )).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("aix-owner");
    outsider = await createUser("aix-outsider");
    org = await createOrg(owner.id);
    await createOrg(outsider.id);
    member = await addMember(org, owner.id, "member", "aix-member");
    await asAdmin((q) =>
      q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', 100, 'ai_credits_per_user_per_month', 0) where organization_id = $1",
        [org],
      ),
    );
  });

  it("the migration added one marked entry, 14 days ahead, announced once, beside the old 'Anthropic' entry", async () => {
    // the day as the migration set it is in its log line (test 466 moved the entry's day since)
    const entry = await asAdmin(async (q) =>
      (await q<{ name: string; days: number; location: string; n: number }>(
        `select s.name, (l.details->>'effective_from')::date - (s.created_at at time zone 'Asia/Jerusalem')::date as days, s.location,
                (select count(*)::int from app.ai_processor_entry) as n
           from app.ai_processor_entry e join public.subprocessors s on s.id = e.subprocessor_id
           join app.platform_log l on l.action = 'subprocessor.add' and l.details->>'id' = s.id::text`,
      )).rows[0],
    );
    expect(entry).toEqual({ name: "Anthropic (יכולות AI)", days: 14, location: "ארצות הברית", n: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from public.subprocessors where name = 'Anthropic' and cancelled_at is null"))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'subprocessor.add' and details->>'name' = 'Anthropic (יכולות AI)'"))).toBe(1);
  });

  it("before the entry's day: switching on and taking credits are refused with ai:not_yet; switching off passes", async () => {
    await setEntryDay(5);
    const a = await availability(member.id);
    expect(a.in_force).toBe(false);
    expect(a.opens_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const on = await pgError(asUser(owner.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true)", [org])));
    expect(on.code).toBe("P0001");
    expect(on.hint).toBe("ai:not_yet");
    // an outsider still meets RLS, learning nothing about the entry
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true)", [org])))).code).toBe("42501");
    // an off row and the tone are saved as before
    await asUser(owner.id, (q) => q("insert into public.ai_settings (organization_id, enabled, tone) values ($1, false, 'brief')", [org]));
    const upd = await pgError(asUser(owner.id, (q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org])));
    expect(upd.hint).toBe("ai:not_yet");

    // a business that switched AI on earlier (here set by hand) still takes nothing
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.ai_settings set enabled = true where organization_id = $1", [org]);
    });
    const refused = await pgError(take(member.id));
    expect(refused.hint).toBe("ai:not_yet");
    expect(await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(0);
    // switching off and the tone stay allowed
    await asUser(owner.id, (q) => q("update public.ai_settings set tone = 'formal' where organization_id = $1", [org]));
    await asUser(owner.id, (q) => q("update public.ai_settings set enabled = false where organization_id = $1", [org]));
  });

  it("a cancelled entry keeps AI closed with no day; once in force, switching on and taking work", async () => {
    await setEntryDay(0);
    expect(await availability(member.id)).toEqual({ in_force: true, opens_on: null });
    await asUser(owner.id, (q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org]));
    const t = await take(member.id);
    expect(t.ok).toBe(true);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set cancelled_at = now() where id = (select subprocessor_id from app.ai_processor_entry)");
    });
    try {
      expect(await availability(member.id)).toEqual({ in_force: false, opens_on: null });
      expect((await pgError(take(member.id))).hint).toBe("ai:not_yet");
    } finally {
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.subprocessors set cancelled_at = null where id = (select subprocessor_id from app.ai_processor_entry)");
      });
    }
  });

  it("a reservation older than 10 minutes expires in the next take: its credits go back to its own month", async () => {
    const month = await currentMonth();
    const a = await take(member.id);
    const fresh = await take(member.id);
    // one from an earlier month, counted there
    const old = await take(member.id);
    await age(a.usage_id, 11);
    await age(fresh.usage_id, 9);
    await asAdmin(async (q) => {
      await q("update public.ai_usage_log set month = '2026-01-01', created_at = now() - interval '40 days' where id = $1", [old.usage_id]);
      await q("insert into app.ai_usage_months (organization_id, month, credits) values ($1, '2026-01-01', 3) on conflict (organization_id, month) do update set credits = 3", [org]);
      await q("update app.ai_usage_months set credits = credits - 1 where organization_id = $1 and month = $2", [org, month]);
    });
    const before = await monthCredits(month);

    const next = await take(member.id);
    expect(next.ok).toBe(true);
    expect(await row(a.usage_id)).toEqual({ outcome: "expired", credits_returned: true, finished: true, hash: false });
    expect(await row(old.usage_id)).toMatchObject({ outcome: "expired", credits_returned: true });
    expect((await row(fresh.usage_id)).outcome).toBe("pending");
    // this month: one back for the expired row, one taken for the new action
    expect(await monthCredits(month)).toBe(before);
    expect(await monthCredits("2026-01-01")).toBe(2);

    // a finish arriving after the expiry changes nothing
    const late = await asUser(member.id, async (q) =>
      (await q<{ r: { ok: boolean; reason?: string } }>("select public.ai_usage_finish($1, $2, $3, 'not_sent') as r", [org, a.usage_id, a.finish_token])).rows[0].r,
    );
    expect(late).toEqual({ ok: false, reason: "not_found" });
    expect(await monthCredits(month)).toBe(before);
    expect((await row(a.usage_id)).outcome).toBe("expired");
  });

  it("never below 0, and the pg_cron sweep expires every business's old reservations", async () => {
    const month = await currentMonth();
    const a = await take(member.id);
    await age(a.usage_id, 30);
    await asAdmin((q) => q("update app.ai_usage_months set credits = 0 where organization_id = $1 and month = $2", [org, month]));
    const n = await asAdmin(async (q) => (await q<{ n: number }>("select app.run_ai_usage_expiry() as n")).rows[0].n);
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await row(a.usage_id)).outcome).toBe("expired");
    expect(await monthCredits(month)).toBe(0);
    // nothing old is left pending
    expect(await asAdmin((q) => count(q, "select 1 from public.ai_usage_log where outcome = 'pending' and created_at < now() - interval '10 minutes'"))).toBe(0);
  });

  it("the hourly rate still counts expired rows", async () => {
    await asAdmin((q) =>
      q(
        "insert into public.ai_usage_log (organization_id, user_id, action, credits, month, outcome, created_at) select $1, $2, 'record_summary', 0, current_date, 'expired', now() - interval '20 minutes' from generate_series(1, 60)",
        [org, member.id],
      ),
    );
    expect((await pgError(take(member.id))).hint).toBe("ai:rate");
  });

  it("a person cannot call the expiry, the sweep or the entry's state", async () => {
    for (const sql of ["select app.ai_usage_expire($1, 10)", "select app.run_ai_usage_expiry()", "select app.ai_processor_in_force()"]) {
      const e = await pgError(asUser(owner.id, (q) => q(sql, sql.includes("$1") ? [org] : [])));
      expect(e.code, sql).toBe("42501");
    }
    const cron = await asAdmin(async (q) => {
      const has = (await q<{ n: number }>("select count(*)::int as n from pg_extension where extname = 'pg_cron'")).rows[0].n > 0;
      return has ? (await q<{ schedule: string }>("select schedule from cron.job where jobname = 'crm-ai-usage-expiry'")).rows[0]?.schedule : "no pg_cron";
    });
    expect(["7,59 * * * *", "no pg_cron"]).toContain(cron);
  });
});
