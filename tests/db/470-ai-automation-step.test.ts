import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, string>; attempt: number };
type Composed = {
  refused?: string;
  usage_id?: string;
  mode?: string;
  action?: string;
  entity_type?: string;
  target?: { kind: string; label?: string; field_type?: string; options?: string[]; options_total?: number };
  instructions?: string | null;
  record?: { fields: Array<[string, string]>; entries: Array<{ at: string; type: string; text: string }> };
};

// md5 of the reviewed worker path (body, security definer, settings and arguments): the two service_role functions the
// worker calls and every helper they and the engine's step rely on. A change of any of them needs a fresh independent
// review against hard rule 5's conditions (owner (707) א), then a new md5 here.
const REVIEWED_MD5: Record<string, string> = {
  "app.ai_automation_action_credits": "adb5a734867449464290ea89a0ea17e4",
  "app.ai_automation_cap": "6fda8eaf5887ce2060e30a20f1908466",
  "app.ai_step_clean_text": "e25b74144246854bb3825d7f0527d382",
  "app.ai_step_fact": "b66ed2a3676bf8544a11bff2b80bc357",
  "app.ai_step_field_types": "9ea037a4bd803ebd7bedc6bda2427079",
  "app.ai_step_key": "91d4e697c6b25c789749d60d38035a62",
  "app.ai_step_later_steps": "6c66f2e1f389eada4181ba5b60801289",
  "app.ai_step_pause": "571009cd805367c0aab46f454d60d19e",
  "app.ai_step_release": "69d0524ec8c2b46ac63235ca533278af",
  "app.ai_step_session_skips": "fa7a6ade58578badf39878dc5595e91e",
  "app.ai_step_steps_after": "871819d2431ff7c2ea3a6766e036b830",
  "app.automation_resume_wait": "0be0de0b051c0a153398a51272a50bcf",
  "app.ai_step_occurrence": "949b664de77b3ce6cf02b4fe74d725d9",
  "app.ai_step_rule_occurrence": "e25954a4e4668811029882ff9f0e6cfc",
  "app.ai_step_mention_plain": "8d62587335f11de399c5b23152f7c6e3",
  // (796) א, migration 021530: 021483's body plus one refusal, sensitive_field, when the target field is sensitive now
  "app.ai_step_judge": "d3fb3158a09ca9c3df00ab13ad692d22",
  "app.ai_step_mark": "88c11170ae7b5cb818655378684f7f07",
  "app.ai_step_record_facts": "546fe6f4352911854a216ee2865421f9",
  "app.ai_step_target_problem": "d86ee2d6f7910e2e0ea4d7857b1019a5",
  // (796) א, migration 021530: whether the step's target custom field is marked sensitive (read by the judge and the save check)
  "app.ai_step_target_sensitive": "172c4f8cfb8d3c2d437448c538eee4fa",
  "app.audit_log_ai_step": "1531d858f9c0272c47cdfe2d8cf51391",
  "app.automation_ai_step": "59a7aca09449816d646e4b129ef2fce4",
  "app.automation_ai_step_shape_ok": "24d1b7089fba87588d23f9ae54ff5da7",
  // item 17, migration _ai_step_options_templates.sql: 021483's body; rechecked: only the classify target's options changed
  // (every option within app.ai_step_options_budget(), options_total, and the run log's ai_options when cut)
  // review follow-up: rechecked: the word count uses the budget's explicit whitespace class ('separators') instead of \S
  "public.ai_step_compose": "ec87d0d874ab09b837215812f27749a4",
  // item 17: the classification's options budget (= AI_STEP_OPTIONS_BUDGET)
  // review follow-up: rechecked: adds 'separators', the one whitespace class (chr() list) shared with AI_STEP_WORD_SEPARATORS
  "app.ai_step_options_budget": "86cb4bce463940c2637485a00d8cea14",
  // (721) ג, migration 021485: a classification is also written as a tag (021483's body plus the marked lines)
  // (723) ג, (725) ב, migration 021486: the step's own earlier tag of the field is removed; the note names the added tag
  // (730) ב, migration 021488: rechecked: only the removal's guard changed (also when the new tag could not be written)
  "public.ai_step_record": "1fbfdfe8b795842cbb85c6d413af78f5",
};

/**
 * AUT-14 (owner's answers (700) א, (701) ב, (707) א, 11 December 2026): an automation step that summarizes or classifies
 * the rule's record through the AI provider, from a separate cap of 20% of the month's AI credits, and saves the result as
 * an automation note or in a field, marked "נוצר ב-AI"; the job holds ids only and the worker's two functions are
 * service_role only, on the live lease.
 */
describe("AI step in automations (AUT-14)", () => {
  let owner: U;
  let member: U;
  let otherOwner: U;
  let org: string;
  let otherOrg: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (actions: unknown[], entity = "lead", orgId = () => org, who = () => owner.id) =>
    asUser(who(), async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, $3, 'manual', '{}', $4) returning id",
          [orgId(), `צעד AI ${++n}`, entity, JSON.stringify(actions)],
        )
      ).id,
    );
  const runNow = (auto: string, record: string, who = () => owner.id) =>
    asUser(who(), async (q) => (await one<{ a: { status: string; steps: Array<Record<string, unknown>> } }>(q, "select public.run_automation_now($1, $2) as a", [auto, record])).a);
  const claim = async () => {
    const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['ai.step'], 100) as r")).r);
    return rows;
  };
  const compose = (job: Job, lease = job.lease) =>
    asService(async (q) => (await one<{ r: Composed }>(q, "select public.ai_step_compose($1, $2) as r", [job.id, lease])).r);
  const record = (job: Job, outcome: string, text: string | null = null, lease = job.lease) =>
    asService(async (q) =>
      (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_record($1, $2, $3, $4, 'fake-summary', 10, 5, false, false) as r", [job.id, lease, outcome, text])).r,
    );
  const finish = (job: Job, ok = true, final = !ok) => asService((q) => q("select public.finish_job($1, $2, $3, null, $4)", [job.id, job.lease, ok, final]));
  const months = () =>
    asAdmin((q) => one<{ credits: number; automation_credits: number }>(q, "select credits, automation_credits from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)", [org]));
  const runOf = (auto: string, record: string) =>
    asAdmin((q) => one<{ steps: Array<Record<string, unknown>> }>(q, "select steps from public.automation_runs where automation_id = $1 and entity_id = $2 order by created_at desc limit 1", [auto, record]));
  const setQuota = (base: number) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', $2::int, 'ai_credits_per_user_per_month', 0) where organization_id = $1",
        [org, base],
      ),
    );
  // a fresh lead with one queued ai.step job of a rule; answers the job
  const queued = async (actions: unknown[], data: Record<string, unknown> = {}) => {
    const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}`, ...data });
    const auto = await rule(actions);
    const run = await runNow(auto, lead);
    expect(run.steps[0]).toMatchObject({ action: "ai_step", status: "ok", ai: "queued" });
    const jobs = await claim();
    const job = jobs.find((j) => j.payload.record_id === lead);
    expect(job).toBeDefined();
    for (const other of jobs.filter((j) => j !== job)) await finish(other, false);
    return { lead, auto, job: job as Job };
  };

  // review M4 (c): a worker asked for ai.step in the last day (else the engine queues nothing)
  const workerAsked = (when = "now()") => asAdmin((q) => q(`update app.job_kind_seen set last_claimed_at = ${when} where kind = 'ai.step'`));

  beforeAll(async () => {
    await workerAsked();
    owner = await createUser("ais-owner");
    otherOwner = await createUser("ais-other");
    org = await createOrg(owner.id, "עסק צעדי AI");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
    member = await addMember(org, owner.id, "member", "ais-member");
    await setQuota(100);
    // the AI subprocessor entry in force (other tests move its day)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date, cancelled_at = null, ends_on = null where id = (select subprocessor_id from app.ai_processor_entry)");
    });
    for (const [key, type, extra] of [
      ["summary_t", "text", {}],
      ["summary_l", "long_text", {}],
      ["mood", "select", { options: ["חם", "קר"] }],
      ["secret", "text", { privacy_class: "sensitive" }],
      ["uniq", "text", { is_unique: true }],
      ["count_n", "number", {}],
    ] as const) {
      await own((q) =>
        q(
          "insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, privacy_class, is_unique) values ($1, 'lead', $2, $3, $4, $5, $6, $7)",
          [org, key, `שדה ${key}`, type, JSON.stringify((extra as { options?: string[] }).options ?? []), (extra as { privacy_class?: string }).privacy_class ?? null, (extra as { is_unique?: boolean }).is_unique ?? false],
        ),
      );
    }
  });

  it("the job kind and its payload: ids and codes only", async () => {
    const kinds = await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k);
    expect(kinds).toContain("ai.step");
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('ai.step', $1) as ok", [JSON.stringify(payload)])).ok);
    const good = { automation_id: randomUUID(), run_id: randomUUID(), step_key: "a".repeat(32), entity_type: "lead", record_id: randomUUID() };
    expect(await ok(good)).toBe(true);
    expect(await ok({ ...good, text: "סכם" })).toBe(false);
    expect(await ok({ ...good, entity_type: "company" })).toBe(false);
    expect(await ok({ ...good, step_key: "x" })).toBe(false);
    expect(await ok(Object.fromEntries(Object.entries(good).filter(([key]) => key !== "step_key")))).toBe(false);
  });

  it("the step's shape is judged for every writer; the record type, the field and the plan for a person", async () => {
    const bad = async (actions: unknown[], entity = "lead") => pgError(rule(actions, entity));
    expect((await bad([{ type: "ai_step", mode: "guess", target: "note" }])).code).toBe("23514");
    expect((await bad([{ type: "ai_step", mode: "classify", target: "note" }])).code).toBe("23514");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "note", extra: 1 }])).code).toBe("23514");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "note", instructions: "x".repeat(301) }])).code).toBe("23514");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "note", instructions: ` ${"א"}` }])).code).toBe("23514");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "note", instructions: `א${String.fromCharCode(7)}ב` }])).code).toBe("23514");
    await rule([{ type: "ai_step", mode: "summarize", target: "note", instructions: "שורה אחת\nושורה שנייה" }]);

    expect((await bad([{ type: "ai_step", mode: "summarize", target: "note" }], "company")).hint).toBe("automation:ai_step");
    expect((await bad([{ type: "ai_step", mode: "classify", target: "cf:summary_t" }])).hint).toBe("automation:ai_step_field");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "cf:mood" }])).hint).toBe("automation:ai_step_field");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "cf:uniq" }])).hint).toBe("automation:ai_step_field");
    expect((await bad([{ type: "ai_step", mode: "summarize", target: "cf:nothing" }])).hint).toBe("automation:ai_step_field");
    await rule([{ type: "ai_step", mode: "classify", target: "cf:mood" }]);

    // a plan whose AI credits make an automation cap of 0 cannot add the step
    await setQuota(4);
    try {
      expect((await bad([{ type: "ai_step", mode: "summarize", target: "note" }])).hint).toBe("feature:ai_automation");
    } finally {
      await setQuota(100);
    }
  });

  it("while AI is off nothing is queued: the step is done with a warning", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד בלי AI" });
    const auto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const run = await runNow(auto, lead);
    expect(run.steps).toEqual([expect.objectContaining({ action: "ai_step", status: "ok", warning: "AI is switched off in this business" })]);
    expect(await asAdmin((q) => count(q, "select 1 from app.jobs where kind = 'ai.step' and organization_id = $1", [org]))).toBe(0);
    await own((q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true)", [org]));
  });

  it("queues one job of ids only, once per run and step; compose answers only the record's own facts", async () => {
    const otherLead = await insertLead(owner.id, org, { full_name: "ליד שכן" });
    await own((q) => q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'הערה של ליד אחר', $2)", [org, otherLead]));
    const { lead, auto, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note", instructions: "קצר" }], {
      phone: "0501234567",
      email: "lead@example.com",
      custom_fields: { secret: "סוד", count_n: 7 },
    });
    expect(Object.keys(job.payload).sort()).toEqual(["automation_id", "entity_type", "record_id", "run_id", "step_key"]);
    expect(job.payload).toMatchObject({ automation_id: auto, entity_type: "lead", record_id: lead });
    await own((q) => q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'call', 'שיחה ראשונה', $2)", [org, lead]));
    await own((q) => q("insert into public.activities (organization_id, type, body, lead_id, is_private) values ($1, 'note', 'הערה פרטית', $2, true)", [org, lead]));

    // the same step of the same run is never queued twice
    const again = await asAdmin(async (q) =>
      (await one<{ r: Record<string, unknown> }>(
        q,
        "select app.automation_ai_step(a, a.actions -> 0, $2, $3, 1) as r from public.automations a where a.id = $1",
        [auto, lead, job.payload.run_id],
      )).r,
    );
    expect(again).toMatchObject({ warning: "the AI step was already queued in this run" });

    const before = await months();
    const c = await compose(job);
    expect(c).toMatchObject({ mode: "summarize", action: "automation_summary", entity_type: "lead", target: { kind: "note" }, instructions: "קצר" });
    const text = JSON.stringify(c.record);
    expect(text).toContain("שיחה ראשונה");
    expect(text).toContain("שדה count_n");
    expect(text).not.toContain("הערה פרטית");
    expect(text).not.toContain("הערה של ליד אחר");
    expect(text).not.toContain("סוד");
    expect(text).not.toContain("0501234567");
    expect(text).not.toContain("lead@example.com");
    // the automations' own counter, never the persons'
    const after = await months();
    expect(after.automation_credits).toBe((before?.automation_credits ?? 0) + 1);
    expect(after.credits).toBe(before?.credits ?? 0);
    const usage = await asAdmin((q) => one<{ user_id: string | null; by_automation: boolean; outcome: string }>(q, "select user_id, by_automation, outcome from public.ai_usage_log where id = $1", [c.usage_id]));
    expect(usage).toEqual({ user_id: null, by_automation: true, outcome: "pending" });
    // once per lease
    expect(await compose(job)).toEqual({ refused: "composed" });
    expect(await compose(job, randomUUID())).toEqual({ refused: "stale" });

    // the note, marked, as the rule's (no author); the run's log entry says done; once per lease
    expect(await record(job, "ok", "  הלקוח מתעניין‏ בהצעה.\nהצעד הבא: להתקשר.  ")).toEqual({ status: "done" });
    const note = await asAdmin((q) =>
      one<{ type: string; body: string; created_by: string | null; ai: boolean }>(q, "select type, body, created_by, (metadata ->> 'ai_step')::boolean as ai from public.activities where lead_id = $1 and type = 'automation_note'", [lead]),
    );
    expect(note).toEqual({ type: "automation_note", body: "נוצר ב-AI\n\nהלקוח מתעניין בהצעה.\nהצעד הבא: להתקשר.", created_by: null, ai: true });
    expect((await runOf(auto, lead)).steps[0]).toMatchObject({ action: "ai_step", ai: "done" });
    expect(await record(job, "ok", "שוב")).toEqual({ refused: "recorded" });
    expect(await asAdmin((q) => one<{ outcome: string; model: string }>(q, "select outcome, model from public.ai_usage_log where id = $1", [c.usage_id]))).toEqual({ outcome: "ok", model: "fake-summary" });
    await finish(job);
  });

  it("not_sent gives the credit back and the job may run again; a provider error keeps it", async () => {
    const { lead, auto, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const start = await months();
    await compose(job);
    expect(await record(job, "not_sent")).toEqual({ status: "retry" });
    expect((await months()).automation_credits).toBe(start.automation_credits);
    await finish(job, false, false);
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [job.id]));
    const [retry] = (await claim()).filter((j) => j.id === job.id);
    expect(retry).toBeDefined();
    await compose(retry);
    expect(await record(retry, "provider_error")).toEqual({ status: "failed", code: "provider_error" });
    expect((await months()).automation_credits).toBe(start.automation_credits + 1);
    expect((await runOf(auto, lead)).steps[0]).toMatchObject({ ai: "failed", ai_code: "provider_error" });
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'automation_note'", [lead]))).toBe(0);
    await finish(retry, false);
  });

  it("classify writes only a current option, as the rule's change, with the audit entry marked", async () => {
    const { lead, auto, job } = await queued([{ type: "ai_step", mode: "classify", target: "cf:mood" }]);
    const c = await compose(job);
    expect(c.target).toEqual({ kind: "field", label: "שדה mood", field_type: "select", options: ["חם", "קר"], options_total: 2 });
    expect(c.action).toBe("automation_classify");
    expect(await record(job, "ok", "פושר")).toEqual({ status: "refused", code: "not_an_option" });
    await finish(job);

    const second = await queued([{ type: "ai_step", mode: "classify", target: "cf:mood" }]);
    await compose(second.job);
    expect(await record(second.job, "ok", "\"חם\".")).toEqual({ status: "done" });
    expect(await asAdmin((q) => one<{ v: string }>(q, "select custom_fields ->> 'mood' as v from public.leads where id = $1", [second.lead]))).toEqual({ v: "חם" });
    const audit = await asAdmin((q) =>
      one<{ actor_id: string | null; ai: Record<string, string> }>(q, "select actor_id, changes -> 'ai_step' as ai from public.audit_log where entity_type = 'leads' and entity_id = $1 and action = 'update' order by id desc limit 1", [second.lead]),
    );
    expect(audit).toEqual({ actor_id: null, ai: { automation_id: second.auto, run_id: second.job.payload.run_id } });
    const event = await asAdmin((q) =>
      one<{ origin: string }>(q, "select payload ->> 'origin' as origin from public.outbox_events where entity_id = $1 and event_type = 'lead.updated' order by id desc limit 1", [second.lead]),
    );
    expect(event.origin).toBe("automation");
    // review M3: the classification is marked on the timeline too (the rejected answer of the first job left nothing)
    const notes = await asAdmin(async (q) =>
      (await q<{ body: string; created_by: string | null }>("select body, created_by from public.activities where lead_id = any ($1) and type = 'automation_note'", [[lead, second.lead]])).rows,
    );
    // (725) ב: the tag the write added is named
    expect(notes).toEqual([{ body: "נוצר ב-AI: שדה mood סווג כ-חם ונוספה התגית חם", created_by: null }]);
    await finish(second.job);
    expect(lead).not.toBe(second.lead);
    expect(auto).not.toBe(second.auto);
  });

  // item 17: every option of the field goes to the model, not the first 100; past the composer's budget (8,000 characters
  // counting a line break per option, 600 words) the list is cut and the run log says how many were shown
  it("item 17: a classification shows every option within the budget; a cut list is said on the run log", async () => {
    const setOptions = (options: string[]) =>
      asAdmin((q) =>
        q(
          `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, 'lead', 'many', 'רבות', 'select', $2)
           on conflict (organization_id, object_type, key) do update set options = excluded.options`,
          [org, JSON.stringify(options)],
        ),
      );
    const short = Array.from({ length: 150 }, (_, i) => `אפשרות ${i + 1}`);
    await setOptions(short);
    const a = await queued([{ type: "ai_step", mode: "classify", target: "cf:many" }]);
    const ca = await compose(a.job);
    expect(ca.target).toMatchObject({ options: short, options_total: 150 });
    expect((await runOf(a.auto, a.lead)).steps[0]).not.toHaveProperty("ai_options");
    expect(await record(a.job, "ok", "אפשרות 140")).toEqual({ status: "done" });
    await finish(a.job);

    // 250 options of 40 characters (a classify step's longest, 021486): 195 fit 8,000 characters (41 each with the line break)
    const long = Array.from({ length: 250 }, (_, i) => `${String(i + 1).padStart(3, "0")}${"ב".repeat(37)}`);
    await setOptions(long);
    const b = await queued([{ type: "ai_step", mode: "classify", target: "cf:many" }]);
    const cb = await compose(b.job);
    expect(cb.target).toMatchObject({ options: long.slice(0, 195), options_total: 250 });
    expect((await runOf(b.auto, b.lead)).steps[0]).toMatchObject({ ai: "queued", ai_options: { shown: 195, total: 250 } });
    expect(await record(b.job, "ok", long[3])).toEqual({ status: "done" });
    // the state's mark keeps the note
    expect((await runOf(b.auto, b.lead)).steps[0]).toMatchObject({ ai: "done", ai_options: { shown: 195, total: 250 } });
    await finish(b.job);

    // the word budget: 650 options of one word each pass 600 words before 8,000 characters
    const words = Array.from({ length: 650 }, (_, i) => `ת${i}`);
    await setOptions(words);
    const c = await queued([{ type: "ai_step", mode: "classify", target: "cf:many" }]);
    const cc = await compose(c.job);
    expect(cc.target).toMatchObject({ options: words.slice(0, 600), options_total: 650 });
    await record(c.job, "not_sent");
    await finish(c.job, false, true);
    // NBSP and the other Unicode spaces of the class end a word in the composer's count, as in the worker's (aiStepWordCount)
    const words2 = await asAdmin(async (q) =>
      (
        await q<{ n: number; zw: number }>(
          `select regexp_count('א' || chr(160) || 'ב' || chr(8195) || 'ג' || chr(12288) || 'ד', '[^' || (app.ai_step_options_budget() ->> 'separators') || ']+')::int as n,
                  regexp_count('א' || chr(8203) || 'ב', '[^' || (app.ai_step_options_budget() ->> 'separators') || ']+')::int as zw`,
        )
      ).rows[0],
    );
    expect(words2).toEqual({ n: 4, zw: 1 });
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'many'", [org]));
  });

  it("summarize into a text field replaces it, marked", async () => {
    const { lead, job } = await queued([{ type: "ai_step", mode: "summarize", target: "cf:summary_t" }]);
    await compose(job);
    expect(await record(job, "ok", "שורה\nשנייה")).toEqual({ status: "done" });
    expect(await asAdmin((q) => one<{ v: string }>(q, "select custom_fields ->> 'summary_t' as v from public.leads where id = $1", [lead]))).toEqual({ v: "נוצר ב-AI: שורה שנייה" });
    await finish(job);
  });

  it("compose and record judge again: a binned record, a rule switched off, AI switched off", async () => {
    const binned = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [binned.lead]));
    expect(await compose(binned.job)).toEqual({ refused: "record_gone" });
    expect((await runOf(binned.auto, binned.lead)).steps[0]).toMatchObject({ ai: "refused", ai_code: "record_gone" });
    await finish(binned.job, false);

    const off = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    await compose(off.job);
    await asAdmin((q) => q("update public.automations set is_active = false where id = $1", [off.auto]));
    expect(await record(off.job, "ok", "טקסט")).toEqual({ status: "refused", code: "rule_changed" });
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'automation_note'", [off.lead]))).toBe(0);
    await finish(off.job, false);

    const aiOff = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    await own((q) => q("update public.ai_settings set enabled = false where organization_id = $1", [org]));
    try {
      expect(await compose(aiOff.job)).toEqual({ refused: "ai_off" });
    } finally {
      await own((q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org]));
    }
    await finish(aiOff.job, false);
  });

  it("the automation cap is 20% of the month's credits: past it nothing is queued, and the owners hear once", async () => {
    await setQuota(10); // cap 2
    await asAdmin((q) => q("update app.ai_usage_months set automation_credits = 1, automation_warned_at = null where organization_id = $1 and month = app.ai_month($1)", [org]));
    try {
      const last = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
      await compose(last.job);
      expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'קרדיטי ה-AI של האוטומציות נגמרו החודש'", [org]))).toBe(1);
      await record(last.job, "ok", "סיכום");
      await finish(last.job);

      const lead = await insertLead(owner.id, org, { full_name: "ליד אחרי המכסה" });
      const auto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }]);
      const run = await runNow(auto, lead);
      expect(run.steps[0]).toMatchObject({ status: "ok", warning: "the AI credits of automations are used up" });
      // the persons' own quota is untouched by the automations
      const take = await asUser(member.id, async (q) => (await one<{ r: { ok: boolean } }>(q, "select public.ai_credit_take($1, 'record_summary') as r", [org])).r);
      expect(take.ok).toBe(true);
    } finally {
      await setQuota(100);
    }
  });

  it("an automation reservation nobody finished goes back to the automation counter", async () => {
    const { job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const start = await months();
    const c = await compose(job);
    expect((await months()).automation_credits).toBe(start.automation_credits + 1);
    await asAdmin((q) => q("update public.ai_usage_log set created_at = now() - interval '11 minutes' where id = $1", [c.usage_id]));
    await asAdmin((q) => q("select app.ai_usage_expire($1, 10)", [org]));
    const after = await months();
    expect(after).toEqual({ credits: start.credits, automation_credits: start.automation_credits });
    expect(await record(job, "ok", "מאוחר")).toEqual({ status: "failed", code: "expired" });
    await finish(job, false);
  });

  it("a step inside a branch is queued the same way", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד בענף" });
    const auto = await rule([
      { type: "branch_if", conditions: [{ field: "full_name", op: "not_empty" }] },
      { type: "ai_step", mode: "summarize", target: "note" },
      { type: "branch_else" },
      { type: "add_tag", tag_id: randomUUID() },
      { type: "branch_end" },
    ]);
    const run = await runNow(auto, lead);
    expect(run.steps).toEqual([
      expect.objectContaining({ action: "branch", status: "ok", branch: 1 }),
      expect.objectContaining({ action: "ai_step", status: "ok", ai: "queued" }),
    ]);
    const job = (await claim()).find((j) => j.payload.record_id === lead) as Job;
    expect(job.payload.automation_id).toBe(auto);
    await finish(job, false);
  });

  it("a job never reaches another business's run or record", async () => {
    const otherLead = await insertLead(otherOwner.id, otherOrg, { full_name: "ליד של עסק אחר" });
    await asUser(otherOwner.id, (q) => q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'סוד של עסק אחר', $2)", [otherOrg, otherLead]));
    const otherAuto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }], "lead", () => otherOrg, () => otherOwner.id);
    const otherRun = await runNow(otherAuto, otherLead, () => otherOwner.id);
    expect(otherRun.steps[0]).toMatchObject({ warning: "AI is switched off in this business" });
    const run = await asAdmin((q) => one<{ id: string }>(q, "select id from public.automation_runs where automation_id = $1", [otherAuto]));
    // a job of this business that names the other business's run, rule and record
    await asAdmin((q) =>
      q("select app.enqueue_job($1, 'ai.step', $2)", [
        org,
        JSON.stringify({ automation_id: otherAuto, run_id: run.id, step_key: "b".repeat(32), entity_type: "lead", record_id: otherLead }),
      ]),
    );
    const [job] = (await claim()).filter((j) => j.payload.record_id === otherLead);
    expect(await compose(job)).toEqual({ refused: "invalid" });
    expect(await record(job, "ok", "x")).toEqual({ refused: "not_composed" });
    await finish(job, false);
    // and no table of ai_step_jobs can point across businesses
    const crossRow = await pgError(
      asAdmin((q) =>
        q("insert into app.ai_step_jobs (organization_id, run_id, step_key, automation_id, entity_type, record_id) values ($1, $2, $3, $4, 'lead', $5)", [org, run.id, "c".repeat(32), otherAuto, otherLead]),
      ),
    );
    expect(crossRow.code).toBe("23503");
  });

  it("the summary keeps automation rows apart; the builder's status for members", async () => {
    const summary = await own(async (q) => (await one<{ r: { by_user: Array<{ user_id: string | null }>; automation_cap: number; automation_used: number } }>(q, "select public.ai_usage_summary($1) as r", [org])).r);
    expect(summary.by_user.every((u) => u.user_id !== null)).toBe(true);
    expect(summary.automation_cap).toBe(20);
    expect(summary.automation_used).toBeGreaterThan(0);
    const status = await asUser(member.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.ai_automation_status($1) as r", [org])).r);
    expect(status).toEqual({ allowed: true, available: true, enabled: true, sensitive: false });
    const outsider = await asUser(otherOwner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.ai_automation_status($1) as r", [org])).r);
    expect(outsider).toEqual({ allowed: false });
  });

  it("review L6: two identical steps of one rule are two steps, each with its own key (the run waits between them)", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד עם שני צעדים" });
    const step = { type: "ai_step", mode: "summarize", target: "note" };
    const auto = await serverRule([step, step]);
    const runId = await serverRun(auto, lead);
    // (719) ב: the first step holds the run; the second is queued only when the first ended
    const [first] = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(await compose(first)).toMatchObject({ mode: "summarize" });
    expect(await record(first, "ok", "ראשון")).toEqual({ status: "done" });
    await finish(first);
    // the record only makes the wait due; the waits cron goes on and queues the second step
    expect((await claim()).filter((j) => j.payload.record_id === lead)).toHaveLength(0);
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    const [second] = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(second.payload.step_key).not.toBe(first.payload.step_key);
    expect(await compose(second)).toMatchObject({ mode: "summarize" });
    expect(await record(second, "ok", "שני")).toEqual({ status: "done" });
    await finish(second);
    const run = await asAdmin((q) => one<{ status: string; steps: Array<Record<string, unknown>> }>(q, "select status, steps from public.automation_runs where id = $1", [runId]));
    expect(run.status).toBe("success");
    expect(run.steps.map((x) => x.ai)).toEqual(["done", "done"]);
  });

  it("review M4 (c): while no worker asked for ai.step in the last day, nothing is queued", async () => {
    await workerAsked("now() - interval '2 days'");
    try {
      const lead = await insertLead(owner.id, org, { full_name: "ליד בלי ספק" });
      const auto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }]);
      const run = await runNow(auto, lead);
      expect(run.steps[0]).toMatchObject({ status: "ok", warning: "the AI service was not available in the last day" });
      expect(await asAdmin((q) => count(q, "select 1 from app.ai_step_jobs where record_id = $1", [lead]))).toBe(0);
    } finally {
      await workerAsked();
    }
  });

  it("review M4 (d), delta N2: a step queued more than a day ago is refused stale_event, and the log says so", async () => {
    const { lead, auto, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    await asAdmin((q) => q("update app.ai_step_jobs set created_at = now() - interval '25 hours' where job_id = $1", [job.id]));
    const start = await months();
    expect(await compose(job)).toEqual({ refused: "stale_event" });
    expect((await months()).automation_credits).toBe(start.automation_credits);
    expect((await runOf(auto, lead)).steps[0]).toMatchObject({ ai: "refused", ai_code: "stale_event" });
    await finish(job, false);
  });

  it("review L2: a record binned after compose is refused record_gone at record, nothing written", async () => {
    const { lead, job } = await queued([{ type: "ai_step", mode: "summarize", target: "cf:summary_l" }]);
    await compose(job);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    expect(await record(job, "ok", "טקסט")).toEqual({ status: "refused", code: "record_gone" });
    expect(await asAdmin((q) => one<{ v: string | null }>(q, "select custom_fields ->> 'summary_l' as v from public.leads where id = $1", [lead]))).toEqual({ v: null });
    await finish(job, false);
  });

  it("review L7: a mention token in the model's text is saved as plain text", async () => {
    const { lead, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    await compose(job);
    expect(await record(job, "ok", `לעדכן את @[דנה](user:${member.id}) מחר`)).toEqual({ status: "done" });
    const note = await asAdmin((q) => one<{ body: string }>(q, "select body from public.activities where lead_id = $1 and type = 'automation_note'", [lead]));
    expect(note.body).toBe("נוצר ב-AI\n\nלעדכן את @דנה מחר");
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'mention'", [member.id]))).toBe(0);
    await finish(job);
  });

  it("review L1 / delta N4: a lease whose record was rolled back is left pending, and the expiry gives its credit back", async () => {
    const { job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const start = await months();
    const first = await compose(job);
    // the record call was rolled back (a lock conflict re-raised): the job is handed back and claimed again
    await finish(job, false, false);
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [job.id]));
    const [retry] = (await claim()).filter((j) => j.id === job.id);
    const second = await compose(retry);
    expect(second.usage_id).not.toBe(first.usage_id);
    expect(await asAdmin((q) => one<{ outcome: string }>(q, "select outcome from public.ai_usage_log where id = $1", [first.usage_id]))).toEqual({ outcome: "pending" });
    expect((await months()).automation_credits).toBe(start.automation_credits + 2);
    expect(await record(job, "ok", "ישן")).toEqual({ refused: "stale" });
    expect(await record(retry, "ok", "חדש")).toEqual({ status: "done" });
    await finish(retry);
    // the earlier lease's reservation goes back after its window, as any unfinished one
    await asAdmin((q) => q("update public.ai_usage_log set created_at = now() - interval '11 minutes' where id = $1", [first.usage_id]));
    await asAdmin((q) => q("select app.ai_usage_expire($1, 10)", [org]));
    expect(await asAdmin((q) => one<{ outcome: string }>(q, "select outcome from public.ai_usage_log where id = $1", [first.usage_id]))).toEqual({ outcome: "expired" });
    expect((await months()).automation_credits).toBe(start.automation_credits + 1);
  });

  // a rule run by the server (no session), as the outbox runs it: field_changed of status_id with no value (no lead's
  // status changes here), so only these tests run it and the event still holds at a retry
  const serverRule = (actions: unknown[]) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'lead', 'field_changed', '{\"field\": \"status_id\"}', $3) returning id",
          [org, `צעד AI שרת ${++n}`, JSON.stringify(actions)],
        )
      ).id,
    );
  const serverRun = (auto: string, lead: string) =>
    asAdmin(async (q) => {
      const key = `event:ai-${++n}`;
      await q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [auto, lead, key]);
      return (await one<{ id: string }>(q, "select id from public.automation_runs where automation_id = $1 and run_key = $2", [auto, key])).id;
    });

  it("delta N1: an AI step that is not first, failed and retried (AUT-06) is keyed as in the rule and composes", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד לניסיון חוזר" });
    const step = { type: "ai_step", mode: "summarize", target: "cf:summary_l" };
    const auto = await serverRule([{ type: "set_field", field: "cf:summary_t", value: "לפני" }, step, step]);
    // the field is hidden at the run: both AI steps fail, the first step works
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'summary_l'", [org]));
    const runId = await serverRun(auto, lead);
    await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'summary_l'", [org]));
    const before = await asAdmin((q) => one<{ status: string; steps: Array<Record<string, unknown>> }>(q, "select status, steps from public.automation_runs where id = $1", [runId]));
    expect(before.status).toBe("partial");
    expect(before.steps.map((x) => x.status)).toEqual(["ok", "error", "error"]);
    await asAdmin((q) => q("update public.automation_runs set next_retry_at = now() - interval '1 second' where id = $1", [runId]));
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.retry_automation_run($1) as r", [runId])).r)).toBe("success");
    const after = await asAdmin((q) => one<{ steps: Array<Record<string, unknown>> }>(q, "select steps from public.automation_runs where id = $1", [runId]));
    expect(after.steps[1]).toMatchObject({ action: "ai_step", ai: "queued", attempt: 2 });
    expect(after.steps[2]).toMatchObject({ action: "ai_step", ai: "queued", attempt: 2 });
    expect(after.steps[1].step_key).not.toBe(after.steps[2].step_key);
    // the keys are the rule's (occurrence 1 and 2), so each job judges its own step and composes
    const jobs = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) expect(await compose(job)).toMatchObject({ mode: "summarize", target: { kind: "field" } });
    for (const job of jobs) await finish(job, false);
  });

  it("delta N1: a retry of the second of two identical steps keys it as the second", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד לניסיון חוזר שני" });
    const step = { type: "ai_step", mode: "summarize", target: "note" };
    const auto = await serverRule([step, { type: "add_tag", tag_id: randomUUID() }, step]);
    // AI is off at the run: both AI steps are done with a warning (nothing queued, so nothing waits), the tag step fails
    await own((q) => q("update public.ai_settings set enabled = false where organization_id = $1", [org]));
    let runId: string;
    try {
      runId = await serverRun(auto, lead);
    } finally {
      await own((q) => q("update public.ai_settings set enabled = true where organization_id = $1", [org]));
    }
    const run = await asAdmin((q) => one<{ steps: Array<Record<string, unknown>> }>(q, "select steps from public.automation_runs where id = $1", [runId]));
    expect(run.steps.map((x) => x.status)).toEqual(["ok", "error", "ok"]);
    // the third step's entry written as failed (stored data): a retry runs the tag step and the second AI step
    await asAdmin((q) =>
      q("update public.automation_runs set steps = jsonb_set(steps, '{2}', '{\"action\": \"ai_step\", \"status\": \"error\", \"error\": \"x\"}'), next_retry_at = now() - interval '1 second' where id = $1", [runId]),
    );
    await asAdmin((q) => q("select app.retry_automation_run($1)", [runId]));
    const again = await asAdmin((q) => one<{ steps: Array<Record<string, unknown>> }>(q, "select steps from public.automation_runs where id = $1", [runId]));
    expect(again.steps[2]).toMatchObject({ action: "ai_step", ai: "queued", attempt: 2 });
    // the key is the rule's second identical step (occurrence 2), never the first
    const key = await asAdmin(async (q) => (await one<{ k: string }>(q, "select app.ai_step_key(2, $1::jsonb) as k", [JSON.stringify(step)])).k);
    expect(again.steps[2].step_key).toBe(key);
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(job.payload.step_key).toBe(key);
    expect(await compose(job)).toMatchObject({ mode: "summarize" });
    await finish(job, false);
  });

  // ---------------------------------------------------------------------------------------------------------------------
  // owner (719) ב: the run waits for the AI step's result, then goes on
  // ---------------------------------------------------------------------------------------------------------------------
  // the waits cron (crm-automation-waits, every 5 minutes) goes on with a run whose AI step ended
  const waitsCron = () => asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  const tagOf = async () => {
    const tag = randomUUID();
    await own((q) => q("insert into public.tags (id, organization_id, name) values ($1, $2, $3)", [tag, org, `תגית ${++n}`]));
    return tag;
  };
  const hasTag = (lead: string, tag: string) => asAdmin((q) => count(q, "select 1 from public.leads where id = $1 and $2 = any (tag_ids)", [lead, tag]));
  const runRow = (id: string) => asAdmin((q) => one<{ status: string; steps: Array<Record<string, unknown>> }>(q, "select status, steps from public.automation_runs where id = $1", [id]));
  const aiWaits = (id: string) =>
    asAdmin(async (q) => (await q<{ ended_at: string | null; end_reason: string | null }>("select ended_at, end_reason from app.automation_waits where run_id = $1 and ai_step_key is not null", [id])).rows);

  it("(719) ב: classify, then a branch judged after the result, then its step", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "לפני" });
    const auto = await serverRule([
      { type: "ai_step", mode: "classify", target: "cf:mood" },
      { type: "branch_if", conditions: [{ field: "full_name", op: "eq", value: "אחרי" }] },
      { type: "set_field", field: "cf:summary_t", value: "ענף" },
      { type: "branch_else" },
      { type: "set_field", field: "cf:summary_t", value: "אחר" },
      { type: "branch_end" },
    ]);
    const runId = await serverRun(auto, lead);
    expect((await runRow(runId)).status).toBe("waiting");
    expect(await aiWaits(runId)).toEqual([{ ended_at: null, end_reason: null }]);
    // the record changes while the run waits: the branch is judged when the run goes on
    await asAdmin((q) => q("update public.leads set full_name = 'אחרי' where id = $1", [lead]));
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    await compose(job);
    expect(await record(job, "ok", "חם")).toEqual({ status: "done" });
    await finish(job);
    // the record only makes the wait due (the run still waits); the waits cron goes on with it
    expect((await runRow(runId)).status).toBe("waiting");
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_waits where run_id = $1 and resume_at <= now() and ended_at is null", [runId]))).toBe(1);
    await waitsCron();
    const fields = await asAdmin((q) => one<{ mood: string; summary: string }>(q, "select custom_fields ->> 'mood' as mood, custom_fields ->> 'summary_t' as summary from public.leads where id = $1", [lead]));
    expect(fields).toEqual({ mood: "חם", summary: "ענף" });
    const run = await runRow(runId);
    expect(run.status).toBe("success");
    expect(run.steps[0]).toMatchObject({ action: "ai_step", ai: "done" });
    expect(run.steps.slice(1)).toEqual([
      expect.objectContaining({ action: "branch", branch: 1 }),
      expect.objectContaining({ action: "set_field", status: "ok" }),
    ]);
    expect(await aiWaits(runId)).toEqual([expect.objectContaining({ end_reason: "resumed" })]);
  });

  it("(719) ב: summarize to a note, then add a tag; a plan without automation_flows waits too", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"automation_flows\": false}' where organization_id = $1", [org]));
    try {
      const tag = await tagOf();
      const lead = await insertLead(owner.id, org, { full_name: "ליד ואז תגית" });
      const auto = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag }]);
      const runId = await serverRun(auto, lead);
      expect((await runRow(runId)).status).toBe("waiting");
      expect(await hasTag(lead, tag)).toBe(0);
      // the waits job leaves the AI wait open in a plan without the key
      await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
      expect(await aiWaits(runId)).toEqual([{ ended_at: null, end_reason: null }]);
      const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
      await compose(job);
      expect(await record(job, "ok", "סיכום")).toEqual({ status: "done" });
      await finish(job);
      expect(await hasTag(lead, tag)).toBe(0);
      await waitsCron();
      expect(await hasTag(lead, tag)).toBe(1);
      expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'automation_note'", [lead]))).toBe(1);
      expect((await runRow(runId)).status).toBe("success");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'automation_flows' where organization_id = $1", [org]));
    }
  });

  it("(719) ב: after a failed AI step the later steps still run, and the log shows the failure", async () => {
    const tag = await tagOf();
    const lead = await insertLead(owner.id, org, { full_name: "ליד עם כשל" });
    const auto = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag }]);
    const runId = await serverRun(auto, lead);
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    await compose(job);
    const answer = await asService(async (q) =>
      (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_record($1, $2, 'not_sent', null, null, null, null, false, false, 'input_too_large') as r", [job.id, job.lease])).r,
    );
    expect(answer).toEqual({ status: "failed", code: "input_too_large" });
    await finish(job, false, true);
    await waitsCron();
    expect(await hasTag(lead, tag)).toBe(1);
    const run = await runRow(runId);
    expect(run.steps[0]).toMatchObject({ ai: "failed", ai_code: "input_too_large" });
    expect(run.steps[1]).toMatchObject({ action: "add_tag", status: "ok" });

    // a final refusal at compose goes on as well
    const tag2 = await tagOf();
    const lead2 = await insertLead(owner.id, org, { full_name: "ליד עם סירוב" });
    const auto2 = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag2 }]);
    const run2 = await serverRun(auto2, lead2);
    await asAdmin((q) => q("update app.ai_step_jobs set created_at = now() - interval '25 hours' where run_id = $1", [run2]));
    const [job2] = (await claim()).filter((j) => j.payload.record_id === lead2);
    expect(await compose(job2)).toEqual({ refused: "stale_event" });
    await finish(job2, false, true);
    await waitsCron();
    expect(await hasTag(lead2, tag2)).toBe(1);
    expect(auto).not.toBe(auto2);
  });

  it("(719) ב: a result that never comes: the waits job goes on after 25 hours and marks the step timeout", async () => {
    const tag = await tagOf();
    const lead = await insertLead(owner.id, org, { full_name: "ליד בלי תוצאה" });
    const auto = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag }]);
    const runId = await serverRun(auto, lead);
    const deadline = await asAdmin((q) => one<{ hours: number }>(q, "select round(extract(epoch from resume_at - created_at) / 3600)::int as hours from app.automation_waits where run_id = $1", [runId]));
    expect(deadline.hours).toBe(25);
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await hasTag(lead, tag)).toBe(0);
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '1 second' where run_id = $1", [runId]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await hasTag(lead, tag)).toBe(1);
    const run = await runRow(runId);
    expect(run.steps[0]).toMatchObject({ ai: "failed", ai_code: "timeout" });
    expect(run.status).toBe("success");
    // the job that comes late writes nothing
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(await compose(job)).toEqual({ refused: "finished" });
    await finish(job, false, true);
    expect(auto).toBeTruthy();
  });

  it("(719) ב: a step that ended is never overwritten by the backstop", async () => {
    const tag = await tagOf();
    const lead = await insertLead(owner.id, org, { full_name: "ליד שהסתיים" });
    const auto = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag }]);
    const runId = await serverRun(auto, lead);
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    await compose(job);
    expect(await record(job, "ok", "סיכום")).toEqual({ status: "done" });
    await finish(job);
    // the wait's deadline passes before the cron runs: the step stays done
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '26 hours' where run_id = $1", [runId]));
    await waitsCron();
    const run = await runRow(runId);
    expect(run.steps[0]).toMatchObject({ ai: "done" });
    expect(run.steps[0].ai_code).toBeUndefined();
    expect(await asAdmin((q) => one<{ state: string }>(q, "select state from app.ai_step_jobs where run_id = $1", [runId]))).toEqual({ state: "done" });
    expect(await hasTag(lead, tag)).toBe(1);
    expect(auto).toBeTruthy();
  });

  it("(719) ב: an AI wait over waits or branches ends feature_off when the business loses automation_flows", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד בזרימה" });
    const auto = await serverRule([
      { type: "ai_step", mode: "summarize", target: "note" },
      { type: "branch_if", conditions: [{ field: "full_name", op: "not_empty" }] },
      { type: "set_field", field: "cf:summary_t", value: "בזרימה" },
      { type: "branch_end" },
    ]);
    const runId = await serverRun(auto, lead);
    expect((await runRow(runId)).status).toBe("waiting");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"automation_flows\": false}' where organization_id = $1", [org]));
    try {
      await waitsCron();
      expect(await aiWaits(runId)).toEqual([expect.objectContaining({ end_reason: "feature_off" })]);
      expect((await runRow(runId)).status).toBe("stopped");
      expect(await asAdmin((q) => one<{ v: string | null }>(q, "select custom_fields ->> 'summary_t' as v from public.leads where id = $1", [lead]))).toEqual({ v: null });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'automation_flows' where organization_id = $1", [org]));
    }
    for (const job of (await claim()).filter((j) => j.payload.record_id === lead)) await finish(job, false, true);
  });

  it("(719) ב: a button run never waits: the AI step queues, the later steps are logged as not run", async () => {
    const tag = await tagOf();
    const lead = await insertLead(owner.id, org, { full_name: "ליד בכפתור" });
    const auto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: tag }]);
    const run = await runNow(auto, lead);
    expect(run.steps).toEqual([
      expect.objectContaining({ action: "ai_step", ai: "queued" }),
      expect.objectContaining({ action: "add_tag", status: "ok", skipped: true, warning: "runs only in an automatic run, after the AI result" }),
    ]);
    expect(await hasTag(lead, tag)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_waits w join public.automation_runs r on r.id = w.run_id where r.automation_id = $1", [auto]))).toBe(0);
    for (const job of (await claim()).filter((j) => j.payload.record_id === lead)) await finish(job, false);
  });

  it("(719) ב: a job of another business never releases this business's wait", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד ממתין" });
    const auto = await serverRule([{ type: "ai_step", mode: "summarize", target: "note" }, { type: "add_tag", tag_id: await tagOf() }]);
    const runId = await serverRun(auto, lead);
    const [own_job] = (await claim()).filter((j) => j.payload.record_id === lead);
    // a job of the other business naming this run and step
    await asAdmin((q) => q("select app.enqueue_job($1, 'ai.step', $2)", [otherOrg, JSON.stringify(own_job.payload)]));
    const [forged] = (await claim()).filter((j) => j.payload.record_id === lead && j.id !== own_job.id);
    expect(await compose(forged)).toEqual({ refused: "invalid" });
    expect(await record(forged, "ok", "x")).toEqual({ refused: "not_composed" });
    await finish(forged, false, true);
    expect(await aiWaits(runId)).toEqual([{ ended_at: null, end_reason: null }]);
    expect((await runRow(runId)).status).toBe("waiting");
    await finish(own_job, false);
  });

  it("delta N2: a step queued after a wait on a run more than a day old composes", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד אחרי המתנה" });
    const auto = await serverRule([{ type: "wait", amount: 2, unit: "days" }, { type: "ai_step", mode: "summarize", target: "note" }]);
    const runId = await serverRun(auto, lead);
    expect(await asAdmin((q) => count(q, "select 1 from app.ai_step_jobs where run_id = $1", [runId]))).toBe(0);
    // two days later: the run's row is old, the wait is due
    await asAdmin((q) => q("update public.automation_runs set created_at = now() - interval '2 days' where id = $1", [runId]));
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '1 second' where run_id = $1", [runId]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await asAdmin((q) => count(q, "select 1 from app.ai_step_jobs where run_id = $1", [runId]))).toBe(1);
    const [job] = (await claim()).filter((j) => j.payload.record_id === lead);
    expect(await compose(job)).toMatchObject({ mode: "summarize" });
    await finish(job, false);
  });

  it("delta N5: a step too large records not_sent with input_too_large: the credit back, the step ended", async () => {
    const { lead, auto, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const start = await months();
    await compose(job);
    const answer = await asService(async (q) =>
      (await one<{ r: Record<string, unknown> }>(q, "select public.ai_step_record($1, $2, 'not_sent', null, null, null, null, false, false, 'input_too_large') as r", [job.id, job.lease])).r,
    );
    expect(answer).toEqual({ status: "failed", code: "input_too_large" });
    expect((await months()).automation_credits).toBe(start.automation_credits);
    expect((await runOf(auto, lead)).steps[0]).toMatchObject({ ai: "failed", ai_code: "input_too_large" });
    // the code goes with not_sent only
    expect((await pgError(asService((q) => q("select public.ai_step_record($1, $2, 'ok', 'x', null, null, null, false, false, 'input_too_large')", [job.id, job.lease])))).code).toBe("22023");
    await finish(job, false, true);
  });

  it("review L5: in sensitive mode nothing goes to the model: the engine warns, compose refuses", async () => {
    const pending = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
    const sensitive = (on: boolean) =>
      asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q(
          "insert into public.org_privacy_settings (organization_id, sensitive_mode) values ($1, $2) on conflict (organization_id) do update set sensitive_mode = excluded.sensitive_mode",
          [org, on],
        );
      });
    await sensitive(true);
    try {
      const status = await asUser(member.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.ai_automation_status($1) as r", [org])).r);
      expect(status).toMatchObject({ sensitive: true });
      const lead = await insertLead(owner.id, org, { full_name: "ליד במצב רגיש" });
      const auto = await rule([{ type: "ai_step", mode: "summarize", target: "note" }]);
      const run = await runNow(auto, lead);
      expect(run.steps[0]).toMatchObject({ status: "ok", warning: "sensitive mode is on in this business" });
      expect(await asAdmin((q) => count(q, "select 1 from app.ai_step_jobs where record_id = $1", [lead]))).toBe(0);
      const start = await months();
      expect(await compose(pending.job)).toEqual({ refused: "sensitive_mode" });
      expect((await months()).automation_credits).toBe(start.automation_credits);
      expect((await runOf(pending.auto, pending.lead)).steps[0]).toMatchObject({ ai: "refused", ai_code: "sensitive_mode" });
    } finally {
      await sensitive(false);
    }
    await finish(pending.job, false);
  });

  describe("(721) ג: a classification is also written as a tag", () => {
    const long = "א".repeat(45);
    const tagsNamed = (name: string) =>
      asAdmin(async (q) =>
        (await q<{ id: string; name: string; created_by: string | null }>("select id, name, created_by from public.tags where organization_id = $1 and lower(btrim(name)) = lower(btrim($2))", [org, name])).rows,
      );
    const leadRow = (lead: string) =>
      asAdmin((q) => one<{ level: string | null; tag_ids: string[] }>(q, "select custom_fields ->> 'level' as level, tag_ids from public.leads where id = $1", [lead]));

    beforeAll(async () => {
      // room in the automations' AI cap for the runs below (20% of the month's credits)
      await setQuota(1000);
      await own((q) =>
        q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, 'lead', 'level', 'דחיפות', 'select', $2)", [
          org,
          JSON.stringify(["Urgent", "Later"]),
        ]),
      );
    });
    // (724) ג: an option longer than a tag's name may be (40), added by the server after a rule was saved, and taken away
    const longOption = (on: boolean) =>
      asAdmin((q) =>
        q(
          on
            ? "update public.field_definitions set options = options || jsonb_build_array($2::text) where organization_id = $1 and object_type = 'lead' and key = 'level'"
            : "update public.field_definitions set options = options - $2::text where organization_id = $1 and object_type = 'lead' and key = 'level'",
          [org, long],
        ),
      );

    it("a missing tag is made by the server and added in the same update as the field, as the rule's change", async () => {
      expect(await tagsNamed("Urgent")).toEqual([]);
      const { lead, auto, job } = await queued([{ type: "ai_step", mode: "classify", target: "cf:level" }]);
      await compose(job);
      expect(await record(job, "ok", "Urgent")).toEqual({ status: "done" });
      const tags = await tagsNamed("Urgent");
      expect(tags).toEqual([{ id: expect.any(String), name: "Urgent", created_by: null }]);
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [tags[0].id] });
      // one update carries both, marked as the rule's (audit and outbox)
      const audit = await asAdmin((q) =>
        one<{ changed: string[]; ai: Record<string, string> }>(
          q,
          "select (select array_agg(k order by k) from jsonb_object_keys(changes) k where k in ('custom_fields', 'tag_ids')) as changed, changes -> 'ai_step' as ai from public.audit_log where entity_type = 'leads' and entity_id = $1 and action = 'update' order by id desc limit 1",
          [lead],
        ),
      );
      expect(audit).toEqual({ changed: ["custom_fields", "tag_ids"], ai: { automation_id: auto, run_id: job.payload.run_id } });
      const event = await asAdmin((q) =>
        one<{ origin: string; changed: string[] }>(q, "select payload ->> 'origin' as origin, array(select jsonb_array_elements_text(payload -> 'changed')) as changed from public.outbox_events where entity_id = $1 and event_type = 'lead.updated' order by id desc limit 1", [lead]),
      );
      expect(event.origin).toBe("automation");
      expect(event.changed).toContain("tag_ids");
      expect((await runOf(auto, lead)).steps[0]).toMatchObject({ action: "ai_step", ai: "done" });
      expect((await runOf(auto, lead)).steps[0]).not.toHaveProperty("ai_code");
      await finish(job);
    });

    // one queued job of a new classify rule on a given lead
    const queueOn = async (lead: string) => {
      const auto = await rule([{ type: "ai_step", mode: "classify", target: "cf:level" }]);
      await runNow(auto, lead);
      const jobs = await claim();
      const job = jobs.find((j) => j.payload.record_id === lead) as Job;
      expect(job).toBeDefined();
      for (const other of jobs.filter((j) => j !== job)) await finish(other, false);
      return job;
    };

    it("an existing tag is reused (case and spaces as the tags' rule) and never added twice", async () => {
      const existing = await own(async (q) => (await one<{ id: string }>(q, "insert into public.tags (organization_id, name) values ($1, '  later ') returning id", [org])).id);
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}`, tag_ids: [existing] });
      const job = await queueOn(lead);
      await compose(job);
      expect(await record(job, "ok", "Later")).toEqual({ status: "done" });
      expect((await tagsNamed("Later")).map((t) => t.id)).toEqual([existing]);
      expect(await leadRow(lead)).toEqual({ level: "Later", tag_ids: [existing] });
      await finish(job);

      // another classification of the same record into an option whose tag it already holds adds nothing
      const urgent = (await tagsNamed("Urgent")).map((t) => t.id);
      expect(urgent).toHaveLength(1);
      await asAdmin((q) => q("update public.leads set tag_ids = array_append(tag_ids, $2) where id = $1", [lead, urgent[0]]));
      const second = await queueOn(lead);
      await compose(second);
      expect(await record(second, "ok", "Urgent")).toEqual({ status: "done" });
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [existing, urgent[0]] });
      expect(await tagsNamed("Urgent")).toHaveLength(1);
      await finish(second);
    });

    it("a summary never tags", async () => {
      const before = await asAdmin((q) => count(q, "select 1 from public.tags where organization_id = $1", [org]));
      const { lead, job } = await queued([{ type: "ai_step", mode: "summarize", target: "note" }]);
      await compose(job);
      expect(await record(job, "ok", "Urgent")).toEqual({ status: "done" });
      expect((await leadRow(lead)).tag_ids).toEqual([]);
      expect(await asAdmin((q) => count(q, "select 1 from public.tags where organization_id = $1", [org]))).toBe(before);
      await finish(job);
    });

    it("a tag that cannot be made never stops the field and the note: done, with the code on the log", async () => {
      // (724) ג: a stored rule whose field gained a long option since keeps running as 021485 does
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
      const auto = await rule([{ type: "ai_step", mode: "classify", target: "cf:level" }]);
      await longOption(true);
      let job = undefined as unknown as Job;
      try {
        await runNow(auto, lead);
        const jobs = await claim();
        job = jobs.find((j) => j.payload.record_id === lead) as Job;
        for (const other of jobs.filter((j) => j !== job)) await finish(other, false);
        await compose(job);
        expect(await record(job, "ok", long)).toEqual({ status: "done", code: "tag_too_long" });
      } finally {
        await longOption(false);
      }
      expect(await leadRow(lead)).toEqual({ level: long, tag_ids: [] });
      expect(await tagsNamed(long)).toEqual([]);
      const notes = await asAdmin(async (q) => (await q<{ body: string }>("select body from public.activities where lead_id = $1 and type = 'automation_note'", [lead])).rows);
      expect(notes).toEqual([{ body: `נוצר ב-AI: דחיפות סווג כ-${long}` }]);
      expect((await runOf(auto, lead)).steps[0]).toMatchObject({ action: "ai_step", ai: "done", ai_code: "tag_too_long" });
      await finish(job);
    });

    const classifyAs = async (lead: string, option: string) => {
      const job = await queueOn(lead);
      await compose(job);
      expect(await record(job, "ok", option)).toEqual({ status: "done" });
      await finish(job);
      return job;
    };
    const tagId = async (name: string) => {
      const tags = await tagsNamed(name);
      expect(tags).toHaveLength(1);
      return tags[0];
    };
    const tracked = (lead: string) =>
      asAdmin(async (q) =>
        (await q<{ tag_id: string; active: boolean }>("select tag_id, released_at is null as active from app.ai_step_tags where record_id = $1 order by added_at, tag_id", [lead])).rows,
      );
    const lastNote = (lead: string) =>
      asAdmin(async (q) => (await one<{ body: string }>(q, "select body from public.activities where lead_id = $1 and type = 'automation_note' order by created_at desc, id desc limit 1", [lead])).body);

    it("(723) ג: a later classification into another option removes the tag the step added for that field, in the same update", async () => {
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
      const other = await tagOf();
      await asAdmin((q) => q("update public.leads set tag_ids = array[$2::uuid] where id = $1", [lead, other]));
      await classifyAs(lead, "Urgent");
      const urgent = await tagId("Urgent");
      const later = await tagId("Later");
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [other, urgent.id] });
      // (725) ב: the note names the tag by its stored name
      expect(await lastNote(lead)).toBe(`נוצר ב-AI: דחיפות סווג כ-Urgent ונוספה התגית ${urgent.name.trim()}`);
      expect(await tracked(lead)).toEqual([{ tag_id: urgent.id, active: true }]);

      const job = await classifyAs(lead, "Later");
      expect(await leadRow(lead)).toEqual({ level: "Later", tag_ids: [other, later.id] });
      expect(await lastNote(lead)).toBe(`נוצר ב-AI: דחיפות סווג כ-Later ונוספה התגית ${later.name.trim()}`);
      // one update, the rule's: the field and the tags together
      const audit = await asAdmin((q) =>
        one<{ changed: string[]; ai: Record<string, string> }>(
          q,
          "select (select array_agg(k order by k) from jsonb_object_keys(changes) k where k in ('custom_fields', 'tag_ids')) as changed, changes -> 'ai_step' as ai from public.audit_log where entity_type = 'leads' and entity_id = $1 and action = 'update' order by id desc limit 1",
          [lead],
        ),
      );
      expect(audit.changed).toEqual(["custom_fields", "tag_ids"]);
      expect(audit.ai).toMatchObject({ run_id: job.payload.run_id });
      const rows = await tracked(lead);
      expect(rows).toEqual(expect.arrayContaining([{ tag_id: urgent.id, active: false }, { tag_id: later.id, active: true }]));
      expect(rows).toHaveLength(2);

      // back to Urgent: Later goes, Urgent is the step's again
      await classifyAs(lead, "Urgent");
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [other, urgent.id] });
      expect(await tracked(lead)).toEqual(expect.arrayContaining([{ tag_id: urgent.id, active: true }, { tag_id: later.id, active: false }]));
    });

    it("(723) ג: a tag a person put, named like an option, stays; the note does not say it was added", async () => {
      const urgent = await tagId("Urgent");
      const later = await tagId("Later");
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}`, tag_ids: [urgent.id] });
      await classifyAs(lead, "Urgent");
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [urgent.id] });
      expect(await lastNote(lead)).toBe("נוצר ב-AI: דחיפות סווג כ-Urgent");
      expect(await tracked(lead)).toEqual([]);
      await classifyAs(lead, "Later");
      expect(await leadRow(lead)).toEqual({ level: "Later", tag_ids: [urgent.id, later.id] });
    });

    it("(723) ג: a tag a person removed is the step's no more, so putting it back by hand keeps it", async () => {
      const urgent = await tagId("Urgent");
      const later = await tagId("Later");
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
      await classifyAs(lead, "Urgent");
      expect((await leadRow(lead)).tag_ids).toEqual([urgent.id]);
      // a person takes the step's tag off; the next write sees it gone and releases it
      await own((q) => q("select public.change_record_tags('leads', $1, $2, '{}'::uuid[], $3::uuid[])", [org, lead, [urgent.id]]));
      await classifyAs(lead, "Later");
      expect(await leadRow(lead)).toEqual({ level: "Later", tag_ids: [later.id] });
      expect(await tracked(lead)).toEqual(expect.arrayContaining([{ tag_id: urgent.id, active: false }, { tag_id: later.id, active: true }]));
      // the person puts it back: it is theirs now
      await own((q) => q("select public.change_record_tags('leads', $1, $2, $3::uuid[], '{}'::uuid[])", [org, lead, [urgent.id]]));
      await classifyAs(lead, "Later");
      // change_record_tags keeps no order: compared as a set
      const row = await leadRow(lead);
      expect({ ...row, tag_ids: [...row.tag_ids].sort() }).toEqual({ level: "Later", tag_ids: [later.id, urgent.id].sort() });
      expect(await tracked(lead)).toEqual(expect.arrayContaining([{ tag_id: urgent.id, active: false }, { tag_id: later.id, active: true }]));
    });

    it("(723) ג: only the same field's tags are removed", async () => {
      await own((q) =>
        q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, 'lead', 'temper', 'מזג', 'select', $2)", [
          org,
          JSON.stringify(["Calm", "Angry"]),
        ]),
      );
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
      await classifyAs(lead, "Urgent");
      const auto = await rule([{ type: "ai_step", mode: "classify", target: "cf:temper" }]);
      for (const option of ["Calm", "Angry"]) {
        await runNow(auto, lead);
        const jobs = await claim();
        const job = jobs.find((j) => j.payload.record_id === lead) as Job;
        for (const o of jobs.filter((j) => j !== job)) await finish(o, false);
        await compose(job);
        expect(await record(job, "ok", option)).toEqual({ status: "done" });
        await finish(job);
      }
      const urgent = await tagId("Urgent");
      const angry = await tagId("Angry");
      expect((await leadRow(lead)).tag_ids).toEqual([urgent.id, angry.id]);
    });

    it("(730) ב: a classification whose tag cannot be written still removes the tag the step added earlier for that field", async () => {
      const lead = await insertLead(owner.id, org, { full_name: `ליד ${++n}` });
      const other = await tagOf();
      await asAdmin((q) => q("update public.leads set tag_ids = array[$2::uuid] where id = $1", [lead, other]));
      await classifyAs(lead, "Urgent");
      const urgent = await tagId("Urgent");
      expect(await leadRow(lead)).toEqual({ level: "Urgent", tag_ids: [other, urgent.id] });
      // the rule is saved before the field gains the long option ((724) ג refuses a new one after)
      const job = await queueOn(lead);
      await longOption(true);
      try {
        await compose(job);
        // the run's log keeps its code
        expect(await record(job, "ok", long)).toEqual({ status: "done", code: "tag_too_long" });
      } finally {
        await longOption(false);
      }
      // the step's own earlier tag left in the same update as the field; a tag a person put stays
      expect(await leadRow(lead)).toEqual({ level: long, tag_ids: [other] });
      expect(await tracked(lead)).toEqual([{ tag_id: urgent.id, active: false }]);
      expect(await lastNote(lead)).toBe(`נוצר ב-AI: דחיפות סווג כ-${long}`);
      const audit = await asAdmin((q) =>
        one<{ changed: string[] }>(
          q,
          "select (select array_agg(k order by k) from jsonb_object_keys(changes) k where k in ('custom_fields', 'tag_ids')) as changed from public.audit_log where entity_type = 'leads' and entity_id = $1 and action = 'update' order by id desc limit 1",
          [lead],
        ),
      );
      expect(audit.changed).toEqual(["custom_fields", "tag_ids"]);
      expect((await runOf(job.payload.automation_id, lead)).steps[0]).toMatchObject({ ai: "done", ai_code: "tag_too_long" });
      await finish(job);
      // (731) א: a tag a person put, named like the option, is never removed by it
      const kept = await insertLead(owner.id, org, { full_name: `ליד ${++n}`, tag_ids: [urgent.id] });
      await classifyAs(kept, "Urgent");
      const again = await queueOn(kept);
      await longOption(true);
      try {
        await compose(again);
        expect(await record(again, "ok", long)).toEqual({ status: "done", code: "tag_too_long" });
        await finish(again);
      } finally {
        await longOption(false);
      }
      expect(await leadRow(kept)).toEqual({ level: long, tag_ids: [urgent.id] });
    });

    it("(724) ג: a new or changed classify step may not name a field with an option over 40 characters; a stored one stays", async () => {
      const stored = await rule([{ type: "ai_step", mode: "classify", target: "cf:level" }]);
      await longOption(true);
      try {
        expect((await pgError(rule([{ type: "ai_step", mode: "classify", target: "cf:level" }]))).hint).toBe("automation:ai_step_field");
        // the stored step, unchanged, keeps saving (another change to the rule)
        await own((q) => q("update public.automations set name = name || ' (עודכן)' where id = $1", [stored]));
        // a changed step is a new step
        expect(
          (
            await pgError(
              own((q) =>
                q("update public.automations set actions = $2 where id = $1", [stored, JSON.stringify([{ type: "ai_step", mode: "classify", target: "cf:level", instructions: "אחרת" }])]),
              ),
            )
          ).hint,
        ).toBe("automation:ai_step_field");
        // a summary into another field is not judged by it
        await rule([{ type: "ai_step", mode: "summarize", target: "note" }]);
        // an option of exactly 40 characters after trim is fine
        await longOption(false);
        await asAdmin((q) =>
          q("update public.field_definitions set options = options || jsonb_build_array($2::text) where organization_id = $1 and object_type = 'lead' and key = 'level'", [org, ` ${"ג".repeat(40)} `]),
        );
        await rule([{ type: "ai_step", mode: "classify", target: "cf:level" }]);
      } finally {
        await longOption(false);
        await asAdmin((q) =>
          q("update public.field_definitions set options = options - $2::text where organization_id = $1 and object_type = 'lead' and key = 'level'", [org, ` ${"ג".repeat(40)} `]),
        );
      }
    });
  });

  it("only service_role runs the worker's functions; nothing of the step is a client's", async () => {
    for (const sql of ["select public.ai_step_compose($1, $1)", "select public.ai_step_record($1, $1, 'ok')"]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql, [randomUUID()])))).code).toBe("42501");
    }
    for (const sql of ["select app.automation_ai_step(null, '{}', null, null, 1)", "select app.ai_step_record_facts($1, 'lead', $1)"]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql, sql.includes("$1") ? [randomUUID()] : [])))).code).toBe("42501");
    }
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.ai_step_jobs")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.ai_step_tags")))).code).toBe("42501");
    expect((await pgError(asService((q) => q("select * from app.ai_step_tags")))).code).toBe("42501");
    expect((await pgError(asService((q) => q("select * from app.ai_step_jobs")))).code).toBe("42501");
  });

  it("the worker path is the reviewed one", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname || '.' || p.proname = any ($1)
              order by 1`,
            [Object.keys(REVIEWED_MD5)],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});
