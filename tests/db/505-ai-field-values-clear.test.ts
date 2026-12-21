import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, string>; attempt: number };
type Counted = { allowed: boolean; sensitive?: boolean; count?: number; more?: boolean };
type Cleared = { cleared: number; more: boolean; next_after: string | null };

/**
 * Owner's answer (815) ב, 21 December 2026: values an AI step wrote into a field later marked sensitive stay, but owners
 * and admins see how many ("AI כתב N ערכים בשדה הזה") and may clear them: counts only, one audit entry with the number,
 * only values whose source is AI (the latest change of the key is the AI step's entry and the value is still what it
 * wrote), never a value a person changed after.
 */
describe("AI values in a field marked sensitive (owner (815) ב)", () => {
  let owner: U, admin: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let field: string, plainField: string, otherField: string;
  const leads: Record<string, string> = {};
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const claim = () => asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['ai.step'], 100) as r")).r);
  const compose = (job: Job) => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_compose($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: Job, text: string) =>
    asService(
      async (q) =>
        (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_record($1, $2, 'ok', $3, 'fake', 10, 5, false, false) as r", [job.id, job.lease, text])).r,
    );
  const finish = (job: Job) => asService((q) => q("select public.finish_job($1, $2, false, null, true)", [job.id, job.lease]));
  const value = (lead: string) =>
    asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'kind' as v from public.leads where id = $1", [lead])).v);
  const personSets = (lead: string, v: string) =>
    asUser(owner.id, (q) => q("update public.leads set custom_fields = jsonb_build_object('$merge', jsonb_build_object('kind', $2::text)) where id = $1", [lead, v]));
  const countAs = (user: U, o: string, f: string) =>
    asUser(user.id, async (q) => (await one<{ r: Counted }>(q, "select public.ai_field_values_count($1, $2) as r", [o, f])).r);
  const clearAs = (user: U, o: string, f: string, after: string | null = null, batch?: number) =>
    asUser(user.id, async (q) => {
      if (batch) await q("select set_config('app.ai_field_values_batch', $1, true)", [String(batch)]);
      return (await one<{ r: Cleared }>(q, "select public.ai_field_values_clear($1, $2, $3) as r", [o, f, after])).r;
    });
  const markSensitive = (id: string, v: string | null) =>
    asAdmin((q) => q("update public.field_definitions set privacy_class = $2 where id = $1", [id, v]));

  /** One real AI step run that classifies the lead's "kind" field as the given option. */
  const aiWrites = async (auto: string, lead: string, option: string) => {
    const run = await asUser(owner.id, async (q) => (await one<{ a: { steps: Array<Record<string, unknown>> } }>(q, "select public.run_automation_now($1, $2) as a", [auto, lead])).a);
    expect(run.steps[0]).toMatchObject({ action: "ai_step", status: "ok", ai: "queued" });
    const jobs = await claim();
    const job = jobs.find((j) => j.payload.record_id === lead) as Job;
    expect(job).toBeDefined();
    for (const other of jobs.filter((j) => j !== job)) await finish(other);
    expect((await compose(job)).mode).toBe("classify");
    expect((await record(job, option)).status).toBe("done");
    await finish(job);
    expect(await value(lead)).toBe(option);
  };

  beforeAll(async () => {
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'ai.step'"));
    owner = await createUser("aiclear-owner");
    org = await createOrg(owner.id, "מרפאה עם ערכי AI");
    admin = await addMember(org, owner.id, "admin", "aiclear-admin");
    member = await addMember(org, owner.id, "member", "aiclear-member");
    outsider = await createUser("aiclear-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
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
    const def = (o: string, user: U, key: string) =>
      asUser(user.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, 'lead', $2, $3, 'select', $4) returning id",
            [o, key, `שדה ${key}`, JSON.stringify(["א", "ב", "ג"])],
          )
        ).id,
      );
    field = await def(org, owner, "kind");
    plainField = await def(org, owner, "plain");
    otherField = await def(otherOrg, outsider, "kind");

    const auto = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, 'סיווג', 'lead', 'manual', '{}', $2) returning id",
          [org, JSON.stringify([{ type: "ai_step", mode: "classify", target: "cf:kind" }])],
        )
      ).id,
    );
    for (const name of ["ai", "edited", "back", "second"]) {
      leads[name] = await insertLead(owner.id, org, { full_name: `ליד ${name} ${++n}` });
      await aiWrites(auto, leads[name], "א");
    }
    // a person changed it after the AI
    await personSets(leads.edited, "ב");
    // a person changed it and then put the AI's value back: the latest change is the person's
    await personSets(leads.back, "ג");
    await personSets(leads.back, "א");
    // a person's own value, never AI
    leads.person = await insertLead(owner.id, org, { full_name: "ליד של אדם" });
    await personSets(leads.person, "א");
    // the AI wrote twice: the latest AI write counts
    await aiWrites(auto, leads.second, "ב");
    // the step can no longer run once the field is sensitive (021530); now marked
    await markSensitive(field, "sensitive");
  });

  it("counts only values whose latest change is the AI step's, for owners and admins", async () => {
    for (const user of [owner, admin]) expect(await countAs(user, org, field)).toEqual({ allowed: true, sensitive: true, count: 2, more: false });
    // a field that is not sensitive: nothing to clear
    expect(await countAs(owner, org, plainField)).toEqual({ allowed: true, sensitive: false, count: 0, more: false });
  });

  it("members, outsiders and another business's field learn nothing and clear nothing", async () => {
    expect(await countAs(member, org, field)).toEqual({ allowed: false });
    expect(await countAs(outsider, org, field)).toEqual({ allowed: false });
    // the outsider's own business with this business's field id: not found there
    expect(await countAs(outsider, otherOrg, field)).toMatchObject({ allowed: true, count: 0 });
    expect((await pgError(clearAs(member, org, field))).code).toBe("42501");
    expect((await pgError(clearAs(outsider, org, field))).code).toBe("42501");
    expect((await pgError(clearAs(outsider, otherOrg, field))).hint).toBe("ai_values:not_sensitive");
    expect((await pgError(clearAs(owner, org, otherField))).hint).toBe("ai_values:not_sensitive");
    expect((await pgError(clearAs(owner, org, plainField))).hint).toBe("ai_values:not_sensitive");
    expect(await value(leads.ai)).toBe("א");
  });

  it("a read-only business is counted but not cleared", async () => {
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await countAs(owner, org, field)).toMatchObject({ count: 2 });
      expect((await pgError(clearAs(owner, org, field))).hint).toBe("org:read_only");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("clears in batches, keeps a person's values, writes one audit entry with the count, starts no automation", async () => {
    const outboxBefore = await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and coalesce(payload ->> 'origin', '') <> 'automation'", [org]));
    // a batch of one record a call walks in id order with a cursor
    const ids = [...Object.values(leads)].sort();
    let after: string | null = null;
    let cleared = 0;
    let calls = 0;
    for (;;) {
      const r: Cleared = await clearAs(admin, org, field, after, 1);
      cleared += r.cleared;
      calls += 1;
      if (!r.more) break;
      expect(r.next_after).toBe(ids[calls - 1]);
      after = r.next_after;
    }
    expect(cleared).toBe(2);
    expect(await value(leads.ai)).toBeNull();
    expect(await value(leads.second)).toBeNull();
    expect(await value(leads.edited)).toBe("ב");
    expect(await value(leads.back)).toBe("א");
    expect(await value(leads.person)).toBe("א");

    const entries = await asAdmin(async (q) =>
      (await q<{ actor_id: string; entity_type: string; entity_id: string; changes: unknown }>(
        "select actor_id, entity_type, entity_id, changes from public.audit_log where organization_id = $1 and action = 'ai_values_cleared' order by id",
        [org],
      )).rows,
    );
    // one entry per call that cleared something, the count only
    expect(entries).toEqual([
      { actor_id: admin.id, entity_type: "field_definitions", entity_id: field, changes: { count: 1 } },
      { actor_id: admin.id, entity_type: "field_definitions", entity_id: field, changes: { count: 1 } },
    ]);
    // the records' own changes went to the outbox as an automation's change, so no automation reacts
    expect(await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and coalesce(payload ->> 'origin', '') <> 'automation'", [org]))).toBe(outboxBefore);

    expect(await countAs(owner, org, field)).toMatchObject({ count: 0 });
    // nothing left: no entry
    expect(await clearAs(owner, org, field)).toEqual({ cleared: 0, more: false, next_after: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'ai_values_cleared'", [org]))).toBe(2);
  });

  it("walks at most 1,000 records a count and 500 a clear; a transaction may only lower the sizes", async () => {
    const sizes = (setting: string | null) =>
      asAdmin(async (q) => {
        if (setting !== null) await q("select set_config('app.ai_field_values_batch', $1, true)", [setting]);
        return one<{ c: number; k: number }>(q, "select app.ai_field_values_count_batch() as c, app.ai_field_values_clear_batch() as k");
      });
    expect(await sizes(null)).toEqual({ c: 1000, k: 500 });
    expect(await sizes("100000")).toEqual({ c: 1000, k: 500 });
    expect(await sizes("2")).toEqual({ c: 2, k: 2 });
  });

  it("an unchanged field definition and no other business's record were touched", async () => {
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select privacy_class as p from public.field_definitions where id = $1", [field])).p)).toBe("sensitive");
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'ai_values_cleared'", [otherOrg]))).toBe(0);
  });
});
