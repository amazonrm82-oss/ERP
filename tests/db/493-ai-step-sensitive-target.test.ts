import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, string>; attempt: number };

/**
 * Owner's answer (796) א, 18 December 2026: an AI automation step (AUT-14) never fills a field marked sensitive (PRK-01).
 * AI inference is not a person or the customer's own form. A new or changed AI step on such a field is refused for every
 * writer, owners and admins included (hint automation:ai_step_sensitive), also through a version restore; a stored step
 * whose field was marked sensitive later stays saveable unchanged, but its runs are refused (code sensitive_field) before a
 * credit is taken (compose) and before anything is written (record): no field, no note, no tag.
 */
describe("AI step on a sensitive field (owner (796) א)", () => {
  let owner: U, admin: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const rule = (user: U, actions: unknown[]) =>
    asUser(user.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'lead', 'manual', '{}', $3) returning id",
          [org, `רגיש AI ${++n}`, JSON.stringify(actions)],
        )
      ).id,
    );
  const update = (user: U, id: string, set: { actions?: unknown[]; name?: string; is_active?: boolean }) =>
    asUser(user.id, async (q) =>
      (
        await q(
          "update public.automations set actions = coalesce($2::jsonb, actions), name = coalesce($3, name), is_active = coalesce($4, is_active) where id = $1 returning id",
          [id, set.actions ? JSON.stringify(set.actions) : null, set.name ?? null, set.is_active ?? null],
        )
      ).rowCount,
    );
  const markSensitive = (key: string, value: string | null = "sensitive") =>
    asAdmin((q) => q("update public.field_definitions set privacy_class = $3 where organization_id = $1 and key = $2", [org, key, value]));
  const classify = (key: string) => ({ type: "ai_step", mode: "classify", target: `cf:${key}` });
  const summarize = (key: string) => ({ type: "ai_step", mode: "summarize", target: `cf:${key}` });
  const claim = () => asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['ai.step'], 100) as r")).r);
  const compose = (job: Job) => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_compose($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: Job, text: string) =>
    asService(
      async (q) =>
        (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_record($1, $2, 'ok', $3, 'fake', 10, 5, false, false) as r", [job.id, job.lease, text])).r,
    );
  const finish = (job: Job) => asService((q) => q("select public.finish_job($1, $2, false, null, true)", [job.id, job.lease]));
  const credits = () =>
    asAdmin(async (q) => (await one<{ c: number }>(q, "select coalesce((select automation_credits from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)), 0)::int as c", [org])).c);
  const queued = async (auto: string) => {
    const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
    const run = await asUser(owner.id, async (q) => (await one<{ a: { steps: Array<Record<string, unknown>> } }>(q, "select public.run_automation_now($1, $2) as a", [auto, lead])).a);
    expect(run.steps[0]).toMatchObject({ action: "ai_step", status: "ok", ai: "queued" });
    const jobs = await claim();
    const job = jobs.find((j) => j.payload.record_id === lead);
    expect(job).toBeDefined();
    for (const other of jobs.filter((j) => j !== job)) await finish(other);
    return { lead, job: job as Job };
  };
  const runStep = (auto: string, lead: string) =>
    asAdmin(async (q) => (await one<{ s: Record<string, unknown> }>(q, "select steps -> 0 as s from public.automation_runs where automation_id = $1 and entity_id = $2 order by created_at desc limit 1", [auto, lead])).s);

  beforeAll(async () => {
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'ai.step'"));
    owner = await createUser("aisens-owner");
    org = await createOrg(owner.id, "מרפאה עם AI");
    admin = await addMember(org, owner.id, "admin", "aisens-admin");
    await asAdmin((q) =>
      q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', 100, 'ai_credits_per_user_per_month', 0) where organization_id = $1",
        [org],
      ),
    );
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date, cancelled_at = null, ends_on = null where id = (select subprocessor_id from app.ai_processor_entry)");
    });
    await asUser(owner.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true)", [org]));
    for (const [key, type, options, privacy] of [
      ["hmo", "select", ["מכבי", "כללית"], "sensitive"],
      ["diag", "long_text", [], "sensitive"],
      ["mood", "select", ["חם", "קר"], null],
      ["later", "select", ["א", "ב"], null],
      ["later_text", "long_text", [], "personal"],
    ] as const) {
      await asUser(owner.id, (q) =>
        q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, privacy_class) values ($1, 'lead', $2, $3, $4, $5, $6)", [
          org,
          key,
          `שדה ${key}`,
          type,
          JSON.stringify(options),
          privacy,
        ]),
      );
    }
  });

  it("owners and admins are refused a new classify or summary step on a sensitive field; other fields still work", async () => {
    for (const user of [owner, admin]) {
      expect((await pgError(rule(user, [classify("hmo")]))).hint).toBe("automation:ai_step_sensitive");
      expect((await pgError(rule(user, [summarize("diag")]))).hint).toBe("automation:ai_step_sensitive");
      const ok = await rule(user, [classify("mood")]);
      expect(ok).toBeTruthy();
      // changing a stored step to a sensitive field is a new step
      expect((await pgError(update(user, ok, { actions: [classify("hmo")] }))).hint).toBe("automation:ai_step_sensitive");
    }
    // a personal (not sensitive) field is fine
    expect(await rule(owner, [summarize("later_text")])).toBeTruthy();
  });

  it("a stored step whose field is marked sensitive later stays saveable; its runs are refused and write nothing", async () => {
    const auto = await rule(owner, [classify("later")]);
    // queued while the field was ordinary; marked sensitive before the result comes
    const early = await queued(auto);
    expect((await compose(early.job)).mode).toBe("classify");
    const before = await credits();
    await markSensitive("later");
    try {
      expect(await record(early.job, "א")).toEqual({ status: "refused", code: "sensitive_field" });
      // the provider already ran: the credit stays counted, as for every refusal after a result
      expect(await credits()).toBe(before);
      expect(await asAdmin((q) => one<{ v: string | null }>(q, "select custom_fields ->> 'later' as v from public.leads where id = $1", [early.lead]))).toEqual({ v: null });
      expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'automation_note'", [early.lead]))).toBe(0);
      expect(await asAdmin((q) => count(q, "select 1 from public.leads where id = $1 and cardinality(tag_ids) > 0", [early.lead]))).toBe(0);
      expect(await runStep(auto, early.lead)).toMatchObject({ ai: "refused", ai_code: "sensitive_field" });
      await finish(early.job);

      // the unchanged stored step: rename and switch off are allowed, by the owner and the admin
      expect(await update(owner, auto, { name: "שם חדש" })).toBe(1);
      expect(await update(admin, auto, { actions: [classify("later")] })).toBe(1);

      // a new run: compose refuses before any credit is taken
      const late = await queued(auto);
      const taken = await credits();
      expect(await compose(late.job)).toEqual({ refused: "sensitive_field" });
      expect(await credits()).toBe(taken);
      expect(await runStep(auto, late.lead)).toMatchObject({ ai: "refused", ai_code: "sensitive_field" });
      await finish(late.job);

      expect(await update(owner, auto, { is_active: false })).toBe(1);
    } finally {
      await markSensitive("later", null);
    }
  });

  it("a version restore that brings back a step on a field marked sensitive since is refused", async () => {
    const auto = await rule(owner, [classify("later")]);
    expect(await update(owner, auto, { actions: [classify("mood")] })).toBe(1);
    const first = await asAdmin(async (q) => (await one<{ v: number }>(q, "select min(version_no) as v from app.automation_versions where automation_id = $1", [auto])).v);
    const held = await asAdmin(async (q) => (await one<{ a: string }>(q, "select actions::text as a from app.automation_versions where automation_id = $1 and version_no = $2", [auto, first])).a);
    expect(held).toContain("cf:later");
    await markSensitive("later");
    try {
      for (const user of [owner, admin]) {
        expect(await pgError(asUser(user.id, (q) => q("select public.automation_version_restore($1, $2, $3)", [org, auto, first])))).toMatchObject({
          hint: "automation:ai_step_sensitive",
        });
      }
    } finally {
      await markSensitive("later", null);
    }
    // the field is ordinary again: the restore goes through
    const restored = await asUser(owner.id, async (q) => (await one<{ r: { ok: boolean } }>(q, "select public.automation_version_restore($1, $2, $3) as r", [org, auto, first])).r);
    expect(restored.ok).toBe(true);
  });
});
