import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

const FIELD = "insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, $2, $3, $4, $5, $6) returning id";
const KINDS = ["computed.refresh", "computed.number"];

type Claimed = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, unknown>; attempt: number };
type Answer = { status?: string; refused?: string };

// The md5 of the job path as reviewed (body, security definer, settings, arguments). Owner answers (540) ב and (542) ב admit
// the two kinds under answer (55)'s conditions: ids and codes only in the queue, the bodies pinned here. A change of any of
// them needs a fresh independent review against those conditions; then update the md5.
const REVIEWED_MD5: Record<string, string> = {
  "app.computed_job_open": "24918f2e11c71cfe48e98f6ad645f5ee",
  "app.computed_state_bump": "76cd2f979d0c428a7c2f301f488bb4c7",
  "app.computed_take_work": "b3a5092c77916bb37c17d0b680ff4d91",
  "app.custom_fields_computed": "7c5aa1dd2dea38455731757c8a240432",
  "app.field_definitions_numbering": "8a6f77ec4760298c27b295c30593aeb8",
  "app.queue_computed_jobs": "e82b326a811f46e60281053054e61806",
  // ANS-645 (_service_role_statement_timeout.sql): only the settings changed (statement_timeout = 60s beside search_path); body, definer and arguments rechecked unchanged
  "public.computed_number_run": "9bc3a8988ebf574bdad360eb9889ef63",
  "public.computed_refresh_run": "a0c296ae99189987a1608c11d87a94f5",
  // third delta review: the stale marking that also heals a record's missing rows on any edit
  "app.computed_records_updated": "1dcea5675031b105418aaf906064b6a4",
  // review HIGH 1 and 3: the readers behind the sort columns, and the numbering write keeping updated_at
  // PRM-03 follow-up (_custom_role_narrowing.sql, were 863bc73d… / 5ca72620…): the record's custom-role view scope and pipeline
  // rule (app.my_record_scope_ok), and a roll-up only for a caller whose role hides no record of the holder's type nor of any type
  // its roll-ups count (app.my_role_reads_rollups)
  "app.stored_record_readable": "c8bf7716186101eb588cca4ec0635854",
  "app.stored_formula_of": "783ea4933b62504f5421939be5c9e237",
  "app.stored_rollup_of": "1565a7b1e96d72a6c3b79ccb3cd58143",
  "app.computed_number_keep_touch": "6158a3ee6c16589fc79eb9a938697fe5",
};

const claim = () => asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs($1::text[], 20) as r", [KINDS])).rows[0].r);
const run = (job: Claimed) =>
  asService(async (q) =>
    (await q<{ r: Answer }>(`select public.${job.kind === "computed.number" ? "computed_number_run" : "computed_refresh_run"}($1, $2) as r`, [job.id, job.lease])).rows[0].r,
  );
const finish = (job: Claimed, ok: boolean, started: boolean, final = false) =>
  asService(async (q) => (await q<{ r: string }>("select public.finish_job($1, $2, $3, null, $4, $5) as r", [job.id, job.lease, ok, final, started])).rows[0].r);
const sweep = () => asAdmin(async (q) => (await q<{ n: number }>("select app.queue_computed_jobs() as n")).rows[0].n);

/** FLD-12 follow-up (owner (540) ב, (542) ב, (543) ב): stored formula values, stored roll-ups for full viewers, numbering. */
describe("stored computed values and numbering existing records (FLD-12)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let rep: { id: string };
  let other: { id: string };
  let org: string;
  let otherOrg: string;
  let status: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const stage = (kind: string) => pipeline.stages.find((s) => s.kind === kind)!.id;
  const addField = (userId: string, type: string, key: string, fieldType: string, computed: unknown) =>
    asUser(userId, async (q) => (await q<{ id: string }>(FIELD, [org, type, key, key, fieldType, JSON.stringify(computed)])).rows[0].id);
  const live = (userId: string, type: string, ids: string[]) =>
    asUser(userId, async (q) => (await q<{ v: Record<string, Record<string, number>> }>("select public.computed_field_values($1, $2, $3::uuid[]) as v", [org, type, ids])).rows[0].v);
  const storedFormulas = (userId: string, table: string, id: string) =>
    asUser(userId, async (q) => (await q<{ v: Record<string, number> | null }>(`select public.stored_formulas(t) as v from public.${table} t where t.id = $1`, [id])).rows[0]?.v ?? null);
  const storedRollups = (userId: string, table: string, id: string) =>
    asUser(userId, async (q) => (await q<{ v: Record<string, number> | null }>(`select public.stored_rollups(t) as v from public.${table} t where t.id = $1`, [id])).rows[0]?.v ?? null);
  // the worker's loop for this business: run each claimed job, hand 'more' back uncounted, finish 'done'; a 'wait' is
  // handed back with its later next_run_at and not claimed again here
  const drain = async (rounds = 60) => {
    const answers: Answer[] = [];
    for (let i = 0; i < rounds; i += 1) {
      const jobs = (await claim()).filter((job) => job.organization_id === org || job.organization_id === otherOrg);
      if (jobs.length === 0) return answers;
      for (const job of jobs) {
        const answer = await run(job);
        answers.push(answer);
        if (answer.status === "done") expect(await finish(job, true, true)).toBe("done");
        else if (answer.status === "more" || answer.status === "wait") expect(await finish(job, false, false)).toBe("released");
        else expect(await finish(job, false, true, true)).toBe("dead");
      }
    }
    return answers;
  };

  beforeAll(async () => {
    owner = await createUser("cs-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "cs-admin");
    member = await addMember(org, owner.id, "member", "cs-member");
    rep = await addMember(org, owner.id, "member", "cs-rep");
    other = await createUser("cs-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
    status = await defaultLeadStatus(org);
    pipeline = await defaultPipeline(org);
    await asAdmin(async (q) => {
      // another business's queued computed jobs are not this test's
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null where kind = any($1::text[]) and status in ('queued', 'failed', 'running')", [KINDS]);
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify({ computed_fields: true })]);
      await q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values
           ($1, 'deal', 'price', 'מחיר', 'currency', '[]'), ($1, 'deal', 'qty', 'כמות', 'number', '[]')`,
        [org],
      );
    });
  });

  it("the two kinds take ids and codes only; only the worker's role runs them", async () => {
    const kinds = await asAdmin(async (q) => (await q<{ k: string[] }>("select app.job_kinds() as k")).rows[0].k);
    expect(kinds).toEqual(expect.arrayContaining(KINDS));
    const ok = (kind: string, payload: unknown) =>
      asAdmin(async (q) => (await q<{ ok: boolean }>("select app.job_payload_ok($1, $2::jsonb) as ok", [kind, JSON.stringify(payload)])).rows[0].ok);
    expect(await ok("computed.refresh", { object_type: "deal" })).toBe(true);
    expect(await ok("computed.refresh", { object_type: "task" })).toBe(false);
    expect(await ok("computed.refresh", { object_type: "deal", key: "x" })).toBe(false);
    expect(await ok("computed.number", { numbering_id: "00000000-0000-0000-0000-000000000000" })).toBe(true);
    expect(await ok("computed.number", { numbering_id: "x" })).toBe(false);
    expect(await ok("computed.number", {})).toBe(false);
    for (const fn of ["computed_refresh_run", "computed_number_run"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`select public.${fn}(gen_random_uuid(), gen_random_uuid())`)))).code, fn).toBe("42501");
      expect((await pgError(asAnon((q) => q(`select public.${fn}(gen_random_uuid(), gen_random_uuid())`)))).code, fn).toBe("42501");
      expect((await asService(async (q) => (await q<{ r: Answer }>(`select public.${fn}(gen_random_uuid(), gen_random_uuid()) as r`)).rows[0].r))).toEqual({ refused: "stale" });
    }
    // the tables of the run are not in the API
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.computed_numberings")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.computed_work_minutes")))).code).toBe("42501");
  });

  it("(542) ב: formula values are stored in the background, equal the live ones, and are never used while stale", async () => {
    // deals that exist before the first formula field
    const deals = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>(
        `insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, custom_fields)
         select $1, 'עסקה ' || g, $2, $3, g * 100, jsonb_build_object('price', g * 1000, 'qty', g) from generate_series(1, 3) g returning id`,
        [org, pipeline.pipelineId, stage("open")],
      )).rows.map((row) => row.id),
    );
    await addField(admin.id, "deal", "total", "formula", { kind: "formula", expression: "{price} * {qty}", format: "currency", decimals: 2 });
    const state = await asUser(member.id, async (q) => (await q<{ generation: number; has_formulas: boolean }>("select generation, has_formulas from public.computed_field_states where organization_id = $1 and object_type = 'deal'", [org])).rows[0]);
    expect(state).toEqual({ generation: 1, has_formulas: true });
    // not yet worked out: nothing to sort by
    expect(await storedFormulas(owner.id, "deals", deals[0])).toBeNull();
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    // a second sweep queues nothing more while the job lives
    const queuedTwice = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from app.jobs where organization_id = $1 and kind = 'computed.refresh' and status = 'queued'", [org])).rows[0].n);
    await sweep();
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from app.jobs where organization_id = $1 and kind = 'computed.refresh' and status = 'queued'", [org])).rows[0].n)).toBe(queuedTwice);
    const answers = await drain();
    expect(answers.at(-1)).toEqual({ status: "done" });
    const now = await live(owner.id, "deal", deals);
    for (const id of deals) expect(await storedFormulas(member.id, "deals", id)).toEqual(now[id]);
    expect([now[deals[0]].total, now[deals[1]].total, now[deals[2]].total]).toEqual([1000, 4000, 9000]);
    // a list sorts by it (as PostgREST orders by stored_formulas->total)
    const sorted = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("select d.id from public.deals d where d.id = any($1::uuid[]) order by public.stored_formulas(d) -> 'total' desc", [deals])).rows.map((r) => r.id));
    expect(sorted).toEqual([deals[2], deals[1], deals[0]]);
    // an input changes: stale (null) until the next refresh, then current again; the record's updated_at moves only by
    // the person's own write
    await asUser(owner.id, (q) => q("update public.deals set custom_fields = '{\"$merge\": {\"qty\": 10}}' where id = $1", [deals[2]]));
    expect(await storedFormulas(member.id, "deals", deals[2])).toBeNull();
    const marks = () =>
      asAdmin(async (q) =>
        (await q<{ u: string; a: string; e: string }>(
          `select (select updated_at::text from public.deals where id = $1) as u,
                  (select count(*)::text from public.audit_log where entity_id = $1) as a,
                  (select count(*)::text from public.outbox_events where entity_id = $1) as e`, [deals[2]])).rows[0]);
    const before = await marks();
    await sweep();
    await drain();
    expect(await storedFormulas(member.id, "deals", deals[2])).toEqual({ total: 30000 });
    // the refresh moves no updated_at and writes no audit entry and no outbox event of the record
    expect(await marks()).toEqual(before);
    // a new deal gets its rows at once (stale), and a value after the refresh
    const fresh = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, custom_fields) values ($1, 'חדשה', $2, $3, '{\"price\": 100, \"qty\": 2}') returning id", [org, pipeline.pipelineId, stage("open")])).rows[0].id);
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_formula_values where deal_id = $1 and stale_since is not null", [fresh])).rows[0].n)).toBe("1");
    await sweep();
    await drain();
    expect(await storedFormulas(owner.id, "deals", fresh)).toEqual({ total: 200 });
    // third delta review: a record that missed its rows (as in the first-field race) gets them back on any edit
    await asAdmin(async (q) => {
      await q("delete from public.stored_formula_values where deal_id = $1", [fresh]);
      await q("delete from public.stored_rollup_values where deal_id = $1", [fresh]);
    });
    await asUser(owner.id, (q) => q("update public.deals set name = 'חדשה מאוד' where id = $1", [fresh]));
    expect(await asAdmin(async (q) => (await q<{ f: string; r: string }>(
      "select (select count(*) from public.stored_formula_values where deal_id = $1 and stale_since is not null) as f, (select count(*) from public.stored_rollup_values where deal_id = $1 and stale_since is not null) as r",
      [fresh])).rows[0])).toEqual({ f: "1", r: "1" });
    await sweep();
    await drain();
    expect(await storedFormulas(owner.id, "deals", fresh)).toEqual({ total: 200 });
    // the formula changes: every value waits for the new generation
    await asUser(admin.id, (q) => q("update public.field_definitions set computed = $2 where organization_id = $1 and key = 'total'", [org, JSON.stringify({ kind: "formula", expression: "{price} * {qty} * 2", format: "currency", decimals: 2 })]));
    expect(await storedFormulas(owner.id, "deals", fresh)).toBeNull();
    await sweep();
    await drain();
    expect(await storedFormulas(owner.id, "deals", fresh)).toEqual({ total: 400 });
    // a label change is not a new generation
    const generationBefore = await asAdmin(async (q) => (await q<{ g: number }>("select generation as g from public.computed_field_states where organization_id = $1 and object_type = 'deal'", [org])).rows[0].g);
    await asUser(admin.id, (q) => q("update public.field_definitions set label = 'סך הכול' where organization_id = $1 and key = 'total'", [org]));
    expect(await asAdmin(async (q) => (await q<{ g: number }>("select generation as g from public.computed_field_states where organization_id = $1 and object_type = 'deal'", [org])).rows[0].g)).toBe(generationBefore);
    // an input field switched off is a new generation (the formula gives nothing then)
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'qty'", [org]));
    expect(await storedFormulas(owner.id, "deals", fresh)).toBeNull();
    await sweep();
    await drain();
    expect(await storedFormulas(owner.id, "deals", fresh)).toEqual({});
    await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'qty'", [org]));
    await sweep();
    await drain();
    expect(await storedFormulas(owner.id, "deals", fresh)).toEqual({ total: 400 });
  });

  it("a formula that reads today() is current only on the business day it was worked out", async () => {
    await addField(admin.id, "deal", "age", "formula", { kind: "formula", expression: "days({builtin:created_on}, today())", format: "number", decimals: 0 });
    expect(await asAdmin(async (q) => (await q<{ t: boolean }>("select uses_today as t from public.computed_field_states where organization_id = $1 and object_type = 'deal'", [org])).rows[0].t)).toBe(true);
    // delta review A: the type had every row, so the new generation needs no walk again
    expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select rows_generation = generation and rows_cursor is null as ok from public.computed_field_states where organization_id = $1 and object_type = 'deal'", [org])).rows[0].ok)).toBe(true);
    await sweep();
    await drain();
    const deal = await asAdmin(async (q) => (await q<{ id: string }>("select deal_id as id from public.stored_formula_values where organization_id = $1 and deal_id is not null limit 1", [org])).rows[0].id);
    expect((await storedFormulas(owner.id, "deals", deal))?.age).toBe(0);
    // as if worked out yesterday: not current, and the sweep queues the day's refresh
    await asAdmin(async (q) => {
      await q("update public.stored_formula_values set computed_on = computed_on - 1 where organization_id = $1", [org]);
      await q("update public.computed_field_states set refreshed_on = refreshed_on - 1 where organization_id = $1", [org]);
    });
    expect(await storedFormulas(owner.id, "deals", deal)).toBeNull();
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    await drain();
    expect((await storedFormulas(owner.id, "deals", deal))?.age).toBe(0);
  });

  it("the formula part is read only by whoever reads the record; another business reads nothing", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const mine = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, custom_fields) values ($1, 'של הנציג', $2, $3, $4, '{\"price\": 100, \"qty\": 1}') returning id", [org, pipeline.pipelineId, stage("open"), rep.id])).rows[0].id);
      await sweep();
      await drain();
      expect(await asUser(rep.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_formula_values where deal_id = $1", [mine])).rows[0].n)).toBe("1");
      expect(await asUser(member.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_formula_values where deal_id = $1", [mine])).rows[0].n)).toBe("0");
      expect(await asUser(other.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_formula_values where organization_id = $1", [org])).rows[0].n)).toBe("0");
      expect(await asUser(other.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.computed_field_states where organization_id = $1", [org])).rows[0].n)).toBe("0");
      // a fabricated row argument reads nothing either (RLS on the stored table)
      expect(await asUser(member.id, async (q) => (await q<{ v: unknown }>("select public.stored_formulas(row(d.*)::public.deals) as v from (select * from public.deals) d limit 0")).rows.length)).toBe(0);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("(543) ב: a stored roll-up only for a viewer who sees every record; a partial viewer's stays per viewer", async () => {
    await addField(admin.id, "contact", "won", "rollup", { kind: "rollup", rollup: "deals_won_amount" });
    await addField(admin.id, "contact", "deals", "rollup", { kind: "rollup", rollup: "deals_count" });
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, member.id])).rows[0].id);
    await asUser(owner.id, async (q) => {
      await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id, owner_id) values ($1, 'שלו', $2, $3, 10000, $4, $5)", [org, pipeline.pipelineId, stage("won"), contact, member.id]);
      await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id, owner_id) values ($1, 'של נציג אחר', $2, $3, 90000, $4, $5)", [org, pipeline.pipelineId, stage("won"), contact, rep.id]);
    });
    await sweep();
    await drain();
    // visibility "everyone": every member sees every record, so everyone reads the stored figure
    expect(await storedRollups(member.id, "contacts", contact)).toEqual({ won: 100000, deals: 2 });
    expect(await asUser(member.id, async (q) => (await q<{ v: boolean }>("select public.computed_full_view($1) as v", [org])).rows[0].v)).toBe(true);
    // the stored figure equals the owner's live one
    expect((await live(owner.id, "contact", [contact]))[contact]).toEqual({ won: 100000, deals: 2 });
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      // a partial viewer: no stored figure (it would count the other rep's deal), the live one counts only what they read
      expect(await asUser(member.id, async (q) => (await q<{ v: boolean }>("select public.computed_full_view($1) as v", [org])).rows[0].v)).toBe(false);
      expect(await storedRollups(member.id, "contacts", contact)).toBeNull();
      expect(await asUser(member.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_rollup_values where organization_id = $1", [org])).rows[0].n)).toBe("0");
      expect((await live(member.id, "contact", [contact]))[contact]).toEqual({ won: 10000, deals: 1 });
      // owners and admins still see every record
      expect(await storedRollups(admin.id, "contacts", contact)).toEqual({ won: 100000, deals: 2 });
      expect(await asUser(admin.id, async (q) => (await q<{ v: boolean }>("select public.computed_full_view($1) as v", [org])).rows[0].v)).toBe(true);
      // another business reads no roll-up of this one
      expect(await asUser(other.id, async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_rollup_values where organization_id = $1", [org])).rows[0].n)).toBe("0");
      expect(await asUser(other.id, async (q) => (await q<{ v: boolean }>("select public.computed_full_view($1) as v", [org])).rows[0].v)).toBe(false);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
    // a linked row changes: the parent's roll-up is stale until the refresh
    const deal = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id) values ($1, 'שלישית', $2, $3, 500, $4) returning id", [org, pipeline.pipelineId, stage("open"), contact])).rows[0].id);
    expect(await storedRollups(owner.id, "contacts", contact)).toBeNull();
    await sweep();
    await drain();
    expect(await storedRollups(owner.id, "contacts", contact)).toEqual({ won: 100000, deals: 3 });
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stage("won")]));
    expect(await storedRollups(owner.id, "contacts", contact)).toBeNull();
    await sweep();
    await drain();
    expect(await storedRollups(owner.id, "contacts", contact)).toEqual({ won: 100500, deals: 3 });
    // a task, a deal contact and a contact's company
    await addField(admin.id, "deal", "people", "rollup", { kind: "rollup", rollup: "contacts_count" });
    await addField(admin.id, "deal", "todo", "rollup", { kind: "rollup", rollup: "open_tasks_count" });
    await sweep();
    await drain();
    expect(await storedRollups(owner.id, "deals", deal)).toEqual({ people: 0, todo: 0 });
    await asUser(owner.id, async (q) => {
      await q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, contact]);
      await q("insert into public.tasks (organization_id, title, deal_id) values ($1, 'לחזור', $2)", [org, deal]);
    });
    expect(await storedRollups(owner.id, "deals", deal)).toBeNull();
    await sweep();
    await drain();
    expect(await storedRollups(owner.id, "deals", deal)).toEqual({ people: 1, todo: 1 });
    // a contact moved into the bin: the deal's count of contacts
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [contact]));
    expect(await storedRollups(owner.id, "deals", deal)).toBeNull();
    await sweep();
    await drain();
    expect(await storedRollups(owner.id, "deals", deal)).toEqual({ people: 0, todo: 1 });
    await asAdmin((q) => q("update public.contacts set deleted_at = null where id = $1", [contact]));
  });

  it("a business over its minute's work waits; another business's jobs are not held", async () => {
    await asUser(owner.id, (q) => q("update public.deals set custom_fields = '{\"$merge\": {\"qty\": 3}}' where organization_id = $1", [org]));
    await asAdmin((q) => q("insert into app.computed_work_minutes (organization_id, minute, records) values ($1, date_trunc('minute', now()), 2000) on conflict (organization_id) do update set minute = excluded.minute, records = 2000", [org]));
    await sweep();
    const jobs = (await claim()).filter((job) => job.organization_id === org);
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    const answer = await run(jobs[0]);
    expect(answer).toEqual({ status: "wait" });
    expect(await finish(jobs[0], false, false)).toBe("released");
    const next = await asAdmin(async (q) => (await q<{ later: boolean }>("select next_run_at > now() as later from app.jobs where id = $1", [jobs[0].id])).rows[0].later);
    expect(next).toBe(true);
    for (const job of jobs.slice(1)) await finish(job, false, false);
    // the minute passes
    await asAdmin(async (q) => {
      await q("update app.computed_work_minutes set minute = minute - interval '1 minute' where organization_id = $1", [org]);
      await q("update app.jobs set next_run_at = now() where id = $1", [jobs[0].id]);
    });
    expect((await drain()).at(-1)).toEqual({ status: "done" });
  });

  it("(540) ב, (547) ב: the owner's or an admin's new running number numbers existing records once, by created_at, each with an audit entry", async () => {
    const leads: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      leads.push(await asAdmin(async (q) => (await q<{ id: string }>(
        "insert into public.leads (organization_id, status_id, full_name, created_at) values ($1, $2, $3, now() - make_interval(days => $4)) returning id",
        [org, status, `ליד ${i}`, 10 - i])).rows[0].id));
    }
    // a field the server writes with no session queues no run (only a person who is an owner or admin, (540) ב, (547) ב)
    const serverField = await asAdmin(async (q) => (await q<{ id: string }>(FIELD, [org, "lead", "srv_num", "srv_num", "autonumber", JSON.stringify({ kind: "autonumber", prefix: "", start: 1 })])).rows[0].id);
    // owner (547) ב: an admin's field numbers the existing records too
    const adminField = await addField(admin.id, "lead", "adm_num", "autonumber", { kind: "autonumber", prefix: "A-", start: 1 });
    // the owner's field: the existing ones get 50, 51, 52 in created_at order; a lead made meanwhile gets 53 at once
    const field = await addField(owner.id, "lead", "num", "autonumber", { kind: "autonumber", prefix: "L-", start: 50 });
    const status0 = await asUser(admin.id, async (q) => (await q<{ v: Array<Record<string, unknown>> }>("select public.computed_numbering_status($1) as v", [org])).rows[0].v);
    const total = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.leads where organization_id = $1", [org])).rows[0].n);
    expect(status0.map((run) => run.field_id)).toEqual([adminField, field]);
    expect(status0.find((run) => run.field_id === serverField)).toBeUndefined();
    expect(status0.find((run) => run.field_id === field)).toEqual({ field_id: field, status: "queued", total, done: 0, skipped: 0, finished_at: null });
    // members do not see the runs
    expect(await asUser(member.id, async (q) => (await q<{ v: unknown[] }>("select public.computed_numbering_status($1) as v", [org])).rows[0].v)).toEqual([]);
    const later = await asUser(member.id, async (q) => (await q<{ cf: Record<string, unknown> }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'אחרי') returning custom_fields as cf", [org, status])).rows[0].cf);
    expect(later.num).toBe(50 + total);
    const answers = await drain();
    expect(answers.filter((a) => a.refused)).toEqual([]);
    const numbers = await asAdmin(async (q) => (await q<{ id: string; n: number | null }>("select id, (custom_fields ->> 'num')::int as n from public.leads where id = any($1::uuid[])", [leads])).rows);
    const byId = new Map(numbers.map((r) => [r.id, r.n]));
    // created_at order: leads[0] is the oldest of the three
    const got = leads.map((id) => byId.get(id)!);
    expect([...got].sort((a, b) => a - b)).toEqual(got);
    for (const n of got) expect(n).toBeGreaterThanOrEqual(50);
    for (const n of got) expect(n).toBeLessThan(50 + total);
    // each numbered record has its audit entry (as the server) and no person was named
    for (const id of leads) {
      const entries = await asAdmin(async (q) => (await q<{ actor: string | null; changes: Record<string, { new?: Record<string, unknown> }> }>(
        "select actor_id as actor, changes from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'custom_fields' order by created_at desc limit 1", [id])).rows);
      expect(entries).toHaveLength(1);
      expect(entries[0].actor).toBeNull();
      expect(entries[0].changes.custom_fields.new?.num).toBe(byId.get(id));
    }
    // no automation event: the outbox marks the change as the server's own
    const events = await asAdmin(async (q) => (await q<{ origin: string | null }>("select payload ->> 'origin' as origin from public.outbox_events where entity_id = $1 order by created_at desc limit 1", [leads[0]])).rows);
    expect(events[0]?.origin).toBe("automation");
    const done = await asUser(owner.id, async (q) => (await q<{ v: Array<Record<string, unknown>> }>("select public.computed_numbering_status($1) as v", [org])).rows[0].v);
    expect(done.find((run) => run.field_id === field)).toMatchObject({ status: "done", total, done: total });
    // (547) ב: the admin's field numbered every existing lead as well
    expect(done.find((run) => run.field_id === adminField)).toMatchObject({ status: "done", total, done: total });
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.leads where id = any($1::uuid[]) and custom_fields ? 'adm_num'", [leads])).rows[0].n)).toBe("3");
    // never twice: the run is done, a second job of it changes nothing
    const run2 = await asAdmin(async (q) => (await q<{ id: string }>("select id from app.computed_numberings where field_id = $1", [field])).rows[0].id);
    await asAdmin((q) => q("select app.enqueue_job($1, 'computed.number', $2::jsonb)", [org, JSON.stringify({ numbering_id: run2 })]));
    const replays = await drain();
    expect(replays.every((a) => a.refused === "replaced" || a.status === "done")).toBe(true);
    const again = await asAdmin(async (q) => (await q<{ n: number | null }>("select (custom_fields ->> 'num')::int as n from public.leads where id = $1", [leads[0]])).rows[0].n);
    expect(again).toBe(byId.get(leads[0]));
    // the unique run per field
    expect((await pgError(asAdmin((q) => q("insert into app.computed_numberings (organization_id, field_id, object_type, requested_by, cutoff_at, next_number, reserved_last, total) values ($1, $2, 'lead', $3, now(), 1, 1, 1)", [org, field, owner.id])))).code).toBe("23505");
    // a person can never give a number through the server's setting
    // a lead made while the field was off has no number
    await asAdmin((q) => q("update public.field_definitions set is_active = false where id = $1", [field]));
    const blank = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'בלי') returning id", [org, status])).rows[0].id);
    await asAdmin((q) => q("update public.field_definitions set is_active = true where id = $1", [field]));
    expect((await pgError(asUser(owner.id, async (q) => {
      await q("select set_config('app.computed_number', $1, true)", [`${field}:${blank}`]);
      await q("update public.leads set custom_fields = '{\"$merge\": {\"num\": 1}}' where id = $1", [blank]);
    }))).hint).toBe("custom_field:computed");
    // with a session the setting is ignored, even past the person's checks (as a definer would write)
    await asService(async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role", sub: owner.id })]);
      await q("select set_config('app.computed_number', $1, true)", [`${field}:${blank}`]);
      await q("update public.leads set custom_fields = custom_fields || '{\"num\": 7}' where id = $1", [blank]);
    });
    expect(await asAdmin(async (q) => (await q<{ n: unknown }>("select custom_fields -> 'num' as n from public.leads where id = $1", [blank])).rows[0].n)).toBeNull();
    // and without the setting a server write gives none either
    await asAdmin((q) => q("update public.leads set custom_fields = custom_fields || '{\"num\": 7}' where id = $1", [blank]));
    expect(await asAdmin(async (q) => (await q<{ n: unknown }>("select custom_fields -> 'num' as n from public.leads where id = $1", [blank])).rows[0].n)).toBeNull();
  });

  it("a read-only business waits; a stale lease is refused; a dead job is queued again only after an hour", async () => {
    const lead = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, created_at) values ($1, $2, 'ותיק', now() - interval '1 day') returning id", [otherOrg, await defaultLeadStatus(otherOrg)])).rows[0].id);
    const field = await asUser(other.id, async (q) => (await q<{ id: string }>(FIELD, [otherOrg, "lead", "no", "no", "autonumber", JSON.stringify({ kind: "autonumber", prefix: "", start: 1 })])).rows[0].id);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [otherOrg]));
    try {
      const jobs = (await claim()).filter((job) => job.organization_id === otherOrg);
      expect(jobs).toHaveLength(1);
      expect(await asService(async (q) => (await q<{ r: Answer }>("select public.computed_number_run($1, gen_random_uuid()) as r", [jobs[0].id])).rows[0].r)).toEqual({ refused: "stale" });
      expect(await run(jobs[0])).toEqual({ status: "wait" });
      expect(await finish(jobs[0], false, false)).toBe("released");
      expect(await asAdmin(async (q) => (await q<{ n: unknown }>("select custom_fields -> 'no' as n from public.leads where id = $1", [lead])).rows[0].n)).toBeNull();
      // the job dies (say, an error each try): the sweep leaves it for an hour
      await asAdmin((q) => q("update app.jobs set status = 'dead', finished_at = now(), lease_id = null, locked_until = null where id = $1", [jobs[0].id]));
      await sweep();
      expect(await asAdmin(async (q) => (await q<{ j: string }>("select job_id as j from app.computed_numberings where field_id = $1", [field])).rows[0].j)).toBe(jobs[0].id);
      await asAdmin((q) => q("update app.jobs set finished_at = now() - interval '2 hours' where id = $1", [jobs[0].id]));
      await sweep();
      expect(await asAdmin(async (q) => (await q<{ j: string }>("select job_id as j from app.computed_numberings where field_id = $1", [field])).rows[0].j)).not.toBe(jobs[0].id);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [otherOrg]));
    }
    await drain();
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select (custom_fields ->> 'no')::int as n from public.leads where id = $1", [lead])).rows[0].n)).toBe(1);
  });

  it("review 2-4, 10: numbering leaves sample records alone, keeps updated_at, refreshes no formula, skips a failing record, waits while the field is off", async () => {
    const owner2 = await createUser("cs-owner2");
    const org2 = await createOrg(owner2.id, "עסק דוגמה");
    const status2 = await defaultLeadStatus(org2);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org2, JSON.stringify({ computed_fields: true })]));
    // sample data (USR-04) and three real leads
    await asUser(owner2.id, (q) => q("select public.sample_data_add($1)", [org2]));
    const real = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.leads (organization_id, status_id, full_name, created_at, updated_at) select $1, $2, 'אמיתי ' || g, now() - make_interval(days => 20 - g), now() - make_interval(days => 20 - g) from generate_series(1, 3) g returning id",
      [org2, status2])).rows.map((r) => r.id));
    // a formula on leads, worked out, so a change only to the running number shows whether it is marked stale
    await asUser(owner2.id, (q) => q(FIELD, [org2, "lead", "one", "one", "formula", JSON.stringify({ kind: "formula", expression: "1", format: "number", decimals: 0 })]));
    await sweep();
    const drainOrg = async () => {
      for (let i = 0; i < 40; i += 1) {
        const jobs = (await claim()).filter((job) => job.organization_id === org2);
        if (jobs.length === 0) return;
        for (const job of jobs) {
          const answer = await run(job);
          if (answer.status === "done") await finish(job, true, true);
          else await finish(job, false, false);
        }
      }
    };
    await drainOrg();
    const before = await asAdmin(async (q) => (await q<{ id: string; u: string }>("select id, updated_at::text as u from public.leads where id = any($1::uuid[]) order by id", [real])).rows);
    // a record whose write raises (a test-only trigger, removed at the end)
    await asAdmin(async (q) => {
      await q(`create or replace function app.cs423_refuse() returns trigger language plpgsql as $f$
               begin if new.id = '${real[0]}'::uuid and new.custom_fields ? 'num' then raise exception 'refused for the test'; end if; return new; end $f$`);
      await q("create trigger cs423_refuse before update on public.leads for each row execute function app.cs423_refuse()");
    });
    try {
      const field = await asUser(owner2.id, async (q) => (await q<{ id: string }>(FIELD, [org2, "lead", "num", "num", "autonumber", JSON.stringify({ kind: "autonumber", prefix: "", start: 1 })])).rows[0].id);
      const status = await asUser(owner2.id, async (q) => (await q<{ v: Array<{ total: number }> }>("select public.computed_numbering_status($1) as v", [org2])).rows[0].v);
      // the sample leads are not counted
      expect(status[0].total).toBe(3);
      // switched off: the run waits and numbers nothing
      await asAdmin((q) => q("update public.field_definitions set is_active = false where id = $1", [field]));
      const off = (await claim()).filter((job) => job.organization_id === org2 && job.kind === "computed.number");
      expect(await run(off[0])).toEqual({ status: "wait" });
      await finish(off[0], false, false);
      await asAdmin(async (q) => {
        await q("update public.field_definitions set is_active = true where id = $1", [field]);
        await q("update app.jobs set next_run_at = now() where id = $1", [off[0].id]);
      });
      await drainOrg();
      const after = await asAdmin(async (q) => (await q<{ id: string; u: string; n: number | null }>("select id, updated_at::text as u, (custom_fields ->> 'num')::int as n from public.leads where id = any($1::uuid[]) order by id", [real])).rows);
      // updated_at kept; the failing record has no number, the others do
      expect(after.map((r) => r.u)).toEqual(before.map((r) => r.u));
      expect(after.find((r) => r.id === real[0])!.n).toBeNull();
      expect(after.filter((r) => r.id !== real[0]).every((r) => typeof r.n === "number")).toBe(true);
      const done = await asUser(owner2.id, async (q) => (await q<{ v: Array<Record<string, unknown>> }>("select public.computed_numbering_status($1) as v", [org2])).rows[0].v);
      expect(done[0]).toMatchObject({ status: "done", total: 3, done: 2, skipped: 1 });
      // a change only to the running number marked no formula row stale
      expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.stored_formula_values where organization_id = $1 and stale_since is not null", [org2])).rows[0].n)).toBe("0");
      // no sample record has a number, and the sample data still comes off whole
      expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.leads l join app.sample_records s on s.organization_id = l.organization_id and s.lead_id = l.id where l.organization_id = $1 and l.custom_fields ? 'num'", [org2])).rows[0].n)).toBe("0");
      const removed = await asUser(owner2.id, async (q) => (await q<{ r: { kept: number } }>("select public.sample_data_remove($1) as r", [org2])).rows[0].r);
      expect(removed.kept).toBe(0);
    } finally {
      await asAdmin(async (q) => {
        await q("drop trigger if exists cs423_refuse on public.leads");
        await q("drop function if exists app.cs423_refuse()");
      });
    }
  });

  // RVW-147: the 10,000-lead fixture is built once in its own beforeAll with its own timeout, so the slower CI runner's
  // fixture time never eats the timed test's budget; the bound is the timed sorts
  describe("review HIGH 1: a large list", () => {
    const FIXTURE_TIMEOUT_MS = 180_000;
    let bigOwner: { id: string };
    let big: string;
    let bigMember: { id: string };
    let bigStatus: string;

    beforeAll(async () => {
      bigOwner = await createUser("cs-perf");
      big = await createOrg(bigOwner.id, "עסק גדול");
      bigMember = await addMember(big, bigOwner.id, "member", "cs-perf-member");
      bigStatus = await defaultLeadStatus(big);
      await asAdmin(async (q) => {
        await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [big, JSON.stringify({ computed_fields: true })]);
        await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, 'lead', 'fx', 'fx', 'formula', $2), ($1, 'lead', 'rx', 'rx', 'rollup', $3)",
          [big, JSON.stringify({ kind: "formula", expression: "1", format: "number", decimals: 0 }), JSON.stringify({ kind: "rollup", rollup: "open_tasks_count" })]);
        // 10,000 leads, a tenth the member's, with their stored values current (as after a refresh)
        await q(`insert into public.leads (organization_id, status_id, full_name, owner_id)
                 select $1, $2, 'ליד ' || g, case when g % 10 = 0 then $3::uuid else $4::uuid end from generate_series(1, 10000) g`, [big, bigStatus, bigMember.id, bigOwner.id]);
        await q(`update public.stored_formula_values s set fields = jsonb_build_object('fx', (random() * 1000)::int), stale_since = null,
                   generation = (select st.generation from public.computed_field_states st where st.organization_id = $1 and st.object_type = 'lead'),
                   computed_on = app.computed_today($1)
                 where s.organization_id = $1`, [big]);
        await q(`update public.stored_rollup_values s set fields = jsonb_build_object('rx', (random() * 10)::int), stale_since = null,
                   generation = (select st.generation from public.computed_field_states st where st.organization_id = $1 and st.object_type = 'lead')
                 where s.organization_id = $1`, [big]);
        await q("analyze public.leads");
        await q("analyze public.stored_formula_values");
        await q("analyze public.stored_rollup_values");
      });
    }, FIXTURE_TIMEOUT_MS);

    it("review HIGH 1: sorting a large list by a stored value stays within the bound, and a fabricated row reads nothing", async () => {
      const BOUND_MS = 2000;
      const time = async (userId: string, sql: string) => {
        const runs: number[] = [];
        let rows = 0;
        for (let i = 0; i < 3; i += 1) {
          const started = Date.now();
          rows = await asUser(userId, async (q) => (await q(sql, [big])).rowCount ?? 0);
          runs.push(Date.now() - started);
        }
        return { ms: [...runs].sort((a, b) => a - b)[1], rows };
      };
      const byFormula = "select l.id from public.leads l where l.organization_id = $1 order by public.stored_formulas(l) -> 'fx' desc nulls last, l.id limit 50";
      const byRollup = "select l.id from public.leads l where l.organization_id = $1 order by public.stored_rollups(l) -> 'rx' desc nulls last, l.id limit 50";
      const results = {
        ownerFormula: await time(bigOwner.id, byFormula),
        ownerRollup: await time(bigOwner.id, byRollup),
        memberFormula: await time(bigMember.id, byFormula),
      };
      console.info(`FLD-12 stored sort, 10,000 leads: ${JSON.stringify(results)}`);
      for (const [name, r] of Object.entries(results)) {
        expect(r.rows, name).toBe(50);
        expect(r.ms, name).toBeLessThan(BOUND_MS);
      }
      // delta review: visibility 'team', a member and a manager of a team that holds a fifth of the leads
      const bigManager = await addMember(big, bigOwner.id, "manager", "cs-perf-manager");
      await asAdmin(async (q) => {
        const team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [big])).rows[0].id;
        await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, false), ($1, $2, $4, true) on conflict do nothing", [big, team, bigMember.id, bigManager.id]);
        await q("update public.leads set team_id = $2 where organization_id = $1 and full_name ~ '[05]$'", [big, team]);
        await q("update public.organizations set record_visibility = 'team' where id = $1", [big]);
        await q("analyze public.leads");
      });
      const team = { memberFormula: await time(bigMember.id, byFormula), managerFormula: await time(bigManager.id, byFormula) };
      console.info(`FLD-12 stored sort, 10,000 leads, visibility team: ${JSON.stringify(team)}`);
      for (const [name, r] of Object.entries(team)) {
        expect(r.rows, name).toBe(50);
        expect(r.ms, name).toBeLessThan(BOUND_MS);
      }
      // with visibility 'own' the member sees part of the business: no stored roll-up
      await asUser(bigOwner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [big]));
      const memberRollups = await asUser(bigMember.id, async (q) => (await q<{ v: unknown }>("select public.stored_rollups(l) as v from public.leads l where l.organization_id = $1 limit 5", [big])).rows);
      expect(memberRollups.every((r) => r.v === null)).toBe(true);
      // a fabricated row: the owner's lead handed in by the member reads nothing (the reader re-reads the real owner)
      const foreign = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and owner_id = $2 limit 1", [big, bigOwner.id])).rows[0].id);
      const fabricated = await asUser(bigMember.id, async (q) =>
        (await q<{ v: unknown }>("select app.stored_formula_of($1, 'lead', $2) as v", [big, foreign])).rows[0].v);
      expect(fabricated).toBeNull();
      const ownRow = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and owner_id = $2 limit 1", [big, bigMember.id])).rows[0].id);
      expect(await asUser(bigMember.id, async (q) => (await q<{ v: unknown }>("select app.stored_formula_of($1, 'lead', $2) as v", [big, ownRow])).rows[0].v)).not.toBeNull();
      // the team step above updates and analyzes the 10,000 leads inside the test, so it keeps a timeout of its own
    }, 120_000);
  });

  it("the job path is the reviewed one (md5 of body, security definer, settings and arguments)", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname || '.' || p.proname = any($1::text[])
              order by 1`,
            [Object.keys(REVIEWED_MD5)],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});
