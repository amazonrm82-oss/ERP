import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-198 (weekly review of 15 December 2026; migrations _ai_step_upkeep.sql and the two pasted purges):
 * (א) the AI step's own tag rows (app.ai_step_tags) follow a merge onto the kept record; (ב) a step row left queued whose
 * job ended, or past its 25-hour backstop, ends failed, and ended rows are removed after 13 months; (ג) WhatsApp drop
 * counters are removed after 13 months, beside their nightly log.
 */
describe("AI step and WhatsApp drop upkeep (RVW-198)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const newTag = () =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tags (organization_id, name) values ($1, $2) returning id", [org, `תגית ${++n}`])).id);
  const track = (entity: "lead" | "contact", record: string, field: string, tag: string, released = false) =>
    asAdmin((q) =>
      q(
        `insert into app.ai_step_tags (organization_id, entity_type, record_id, lead_id, contact_id, field_key, tag_id, released_at)
         values ($1, $2, $3, case when $2 = 'lead' then $3::uuid end, case when $2 = 'contact' then $3::uuid end, $4, $5,
                 case when $6 then now() end)`,
        [org, entity, record, field, tag, released],
      ),
    );
  const tracked = (record: string) =>
    asAdmin(async (q) =>
      (
        await q<{ field_key: string; tag_id: string; live: boolean }>(
          "select field_key, tag_id, released_at is null as live from app.ai_step_tags where record_id = $1 order by field_key, tag_id",
          [record],
        )
      ).rows,
    );
  const setTags = (table: "leads" | "contacts", id: string, tags: string[]) =>
    asAdmin((q) => q(`update public.${table} set tag_ids = $2::uuid[] where id = $1`, [id, tags]));
  const merge = (type: "lead" | "contact", keep: string, dup: string) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}')", [org, type, keep, dup]));

  beforeAll(async () => {
    owner = await createUser("rvw198-owner");
    org = await createOrg(owner.id, "עסק תחזוקת AI");
  });

  describe("(א) the step's tags follow a merge", () => {
    it("a lead merge moves the duplicate's live rows the kept lead now holds; the rest go with the duplicate", async () => {
      const [a, b, c, d] = [await newTag(), await newTag(), await newTag(), await newTag()];
      const keep = await insertLead(owner.id, org, { full_name: "נשמר" });
      const dup = await insertLead(owner.id, org, { full_name: "כפול" });
      await setTags("leads", keep, [d]);
      await setTags("leads", dup, [a, b, c]);
      await track("lead", dup, "level", a); // moves
      await track("lead", dup, "level", b, true); // released: goes with the duplicate
      await track("lead", dup, "mood", c); // moves (another field)
      await track("lead", keep, "level", d); // the kept record's own row stays
      await merge("lead", keep, dup);
      const rows = await tracked(keep);
      expect(rows).toEqual(
        [
          { field_key: "level", tag_id: a, live: true },
          { field_key: "level", tag_id: d, live: true },
          { field_key: "mood", tag_id: c, live: true },
        ].sort((x, y) => (x.field_key + x.tag_id).localeCompare(y.field_key + y.tag_id)),
      );
      // the moved rows name the kept lead in every column
      const shape = await asAdmin((q) =>
        one<{ n: number }>(q, "select count(*)::int as n from app.ai_step_tags where record_id = $1 and lead_id = $1 and contact_id is null", [keep]),
      );
      expect(shape.n).toBe(3);
      expect(await tracked(dup)).toEqual([]);
    });

    it("a classification after the merge removes the moved tag (it is the step's, not a person's)", async () => {
      // the step's removal rule reads exactly these rows: a live row of the field whose tag the record holds
      const [a, b] = [await newTag(), await newTag()];
      const keep = await insertLead(owner.id, org, { full_name: "נשמר 2" });
      const dup = await insertLead(owner.id, org, { full_name: "כפול 2" });
      await setTags("leads", dup, [a]);
      await track("lead", dup, "level", a);
      await merge("lead", keep, dup);
      const removable = await asAdmin((q) =>
        one<{ ids: string[] }>(
          q,
          `select coalesce(array_agg(s.tag_id), '{}') as ids from app.ai_step_tags s join public.leads l on l.id = s.record_id
            where s.record_id = $1 and s.field_key = 'level' and s.released_at is null and s.tag_id <> $2 and s.tag_id = any (l.tag_ids)`,
          [keep, b],
        ),
      );
      expect(removable.ids).toEqual([a]);
    });

    it("a released row of the kept record for the same field and tag comes back live; nothing is doubled", async () => {
      const a = await newTag();
      const keep = await insertLead(owner.id, org, { full_name: "נשמר 3" });
      const dup = await insertLead(owner.id, org, { full_name: "כפול 3" });
      await setTags("leads", dup, [a]);
      await track("lead", keep, "level", a, true);
      await track("lead", dup, "level", a);
      await merge("lead", keep, dup);
      expect(await tracked(keep)).toEqual([{ field_key: "level", tag_id: a, live: true }]);
    });

    it("a contact merge moves the rows too", async () => {
      const a = await newTag();
      const [keep, dup] = await asUser(owner.id, async (q) => [
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש נשמר') returning id", [org])).id,
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש כפול') returning id", [org])).id,
      ]);
      await setTags("contacts", dup, [a]);
      await track("contact", dup, "level", a);
      await merge("contact", keep, dup);
      expect(await tracked(keep)).toEqual([{ field_key: "level", tag_id: a, live: true }]);
      const shape = await asAdmin((q) => one<{ c: string; l: string | null }>(q, "select contact_id as c, lead_id as l from app.ai_step_tags where record_id = $1", [keep]));
      expect(shape).toEqual({ c: keep, l: null });
    });
  });

  describe("(ב) queued steps whose job ended, and the retention", () => {
    let auto: string;
    let lead: string;

    beforeAll(async () => {
      lead = await insertLead(owner.id, org, { full_name: "ליד לסריקה" });
      auto = await asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, 'צעד AI', 'lead', 'manual', '{}', $2) returning id",
            [org, JSON.stringify([{ type: "ai_step", mode: "summarize", target: "note" }])],
          )
        ).id,
      );
    });

    // a run whose log holds one queued AI step, its step row and (unless null) a job in the given state
    // leaseEnd: when a running job's lease ends, from now (a negative interval = expired)
    const step = async (jobStatus: string | null, age = "1 hour", leaseEnd = "5 minutes") => {
      const key = randomUUID().replace(/-/g, "");
      return asAdmin(async (q) => {
        const run = (
          await one<{ id: string }>(
            q,
            `insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
             values ($1, $2, 'lead', $3, $4, 'success', $5) returning id`,
            [org, auto, lead, `ai:${key}`, JSON.stringify([{ action: "ai_step", status: "ok", ai: "queued", step_key: key }])],
          )
        ).id;
        let job: string | null = null;
        if (jobStatus !== null) {
          job = (
            await one<{ id: string }>(
              q,
              `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
               values ($1, 'ai.step', $2, $3, case when $3 = 'running' then gen_random_uuid() end,
                       case when $3 = 'running' then now() + $4::interval end) returning id`,
              [org, JSON.stringify({ automation_id: auto, run_id: run, step_key: key, entity_type: "lead", record_id: lead }), jobStatus, leaseEnd],
            )
          ).id;
        }
        await q(
          `insert into app.ai_step_jobs (organization_id, run_id, step_key, automation_id, entity_type, record_id, job_id, created_at)
           values ($1, $2, $3, $4, 'lead', $5, $6, now() - $7::interval)`,
          [org, run, key, auto, lead, job, age],
        );
        return { run, key };
      });
    };
    const stateOf = (s: { run: string; key: string }) =>
      asAdmin(async (q) => {
        const row = await one<{ state: string; code: string | null; finished: boolean }>(
          q,
          "select state, code, finished_at is not null as finished from app.ai_step_jobs where run_id = $1 and step_key = $2",
          [s.run, s.key],
        );
        const log = await one<{ e: Record<string, unknown> }>(q, "select steps -> 0 as e from public.automation_runs where id = $1", [s.run]);
        return { ...row, ai: log.e.ai, ai_code: log.e.ai_code ?? null };
      });
    const waitOn = (s: { run: string; key: string }) =>
      asAdmin((q) =>
        q(
          `insert into app.automation_waits (organization_id, run_id, automation_id, entity_type, entity_id, kind, resume_at, actions, next_pc, ai_step_key, trigger_type)
           values ($1, $2, $3, 'lead', $4, 'time', now() + interval '25 hours', '[]'::jsonb, 1, $5, 'manual')`,
          [org, s.run, auto, lead, s.key],
        ),
      );
    const sweep = () => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.sweep_ai_step_jobs(500) as n")).n);

    it("a step whose job ended without recording it ends failed / job_ended; live and running jobs are left alone", async () => {
      const dead = await step("dead");
      const refused = await step("refused");
      const done = await step("done");
      const gone = await step(null);
      const fresh = await step(null, "1 minute");
      const waiting = await step("queued");
      const running = await step("running", "30 hours");
      expect(await sweep()).toBeGreaterThanOrEqual(4);
      for (const s of [dead, refused, done, gone]) {
        expect(await stateOf(s)).toEqual({ state: "failed", code: "job_ended", finished: true, ai: "failed", ai_code: "job_ended" });
      }
      for (const s of [fresh, waiting, running]) {
        expect(await stateOf(s)).toEqual({ state: "queued", code: null, finished: false, ai: "queued", ai_code: null });
      }
    });

    it("a step still queued past the 25-hour backstop ends failed / timeout, unless its job is running", async () => {
      const old = await step("queued", "26 hours");
      const retrying = await step("failed", "26 hours");
      await sweep();
      for (const s of [old, retrying]) {
        expect(await stateOf(s)).toMatchObject({ state: "failed", code: "timeout", ai: "failed", ai_code: "timeout" });
      }
    });

    it("a running job whose lease expired is no longer running once the step is past the backstop", async () => {
      const expiredOld = await step("running", "26 hours", "-10 minutes");
      const expiredYoung = await step("running", "2 hours", "-10 minutes");
      const liveOld = await step("running", "26 hours", "5 minutes");
      await sweep();
      expect(await stateOf(expiredOld)).toMatchObject({ state: "failed", code: "timeout", ai: "failed", ai_code: "timeout" });
      for (const s of [expiredYoung, liveOld]) {
        expect(await stateOf(s)).toEqual({ state: "queued", code: null, finished: false, ai: "queued", ai_code: null });
      }
    });

    it("a young step whose job waits for its retry (failed) is left alone", async () => {
      const retrying = await step("failed", "2 hours");
      await sweep();
      expect(await stateOf(retrying)).toEqual({ state: "queued", code: null, finished: false, ai: "queued", ai_code: null });
    });

    it("an ended step is never touched again, and a wait bound to the step becomes due", async () => {
      const s = await step("dead");
      await asAdmin((q) => q("update app.ai_step_jobs set state = 'done', finished_at = now() where run_id = $1", [s.run]));
      await sweep();
      expect(await stateOf(s)).toMatchObject({ state: "done", code: null });

      const w = await step("dead");
      await waitOn(w);
      await sweep();
      expect(await stateOf(w)).toMatchObject({ state: "failed", code: "job_ended" });
      const due = await asAdmin((q) => one<{ due: boolean }>(q, "select resume_at <= now() as due from app.automation_waits where run_id = $1", [w.run]));
      expect(due.due).toBe(true);
    });

    it("the retention removes ended rows after 13 months, never a queued one nor one any wait names, ended or not", async () => {
      const old = await step("dead");
      const queued = await step("queued", "2 hours");
      const recent = await step("dead");
      const held = await step("dead");
      await waitOn(held);
      // an ENDED wait spares the row too: the wait's FK cascades, and ended waits are kept
      const heldEnded = await step("dead");
      await waitOn(heldEnded);
      await asAdmin((q) => q("update app.automation_waits set ended_at = now() - interval '14 months', end_reason = 'resumed' where run_id = $1", [heldEnded.run]));
      await asAdmin(async (q) => {
        await q("update app.ai_step_jobs set state = 'failed', finished_at = now() - interval '14 months' where run_id = any ($1::uuid[])", [[held.run, heldEnded.run]]);
        await q("update app.ai_step_jobs set state = 'done', finished_at = now() - interval '14 months' where run_id = $1", [old.run]);
        await q("update app.ai_step_jobs set created_at = now() - interval '14 months' where run_id = $1", [queued.run]);
        await q("update app.ai_step_jobs set state = 'done', finished_at = now() - interval '12 months' where run_id = $1", [recent.run]);
      });
      const removed = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_ai_step_jobs_purge() as n")).n);
      expect(removed).toBeGreaterThanOrEqual(1);
      const left = await asAdmin(async (q) =>
        (await q<{ run_id: string }>("select run_id from app.ai_step_jobs where run_id = any ($1::uuid[])", [[old.run, queued.run, recent.run, held.run, heldEnded.run]])).rows.map((r) => r.run_id),
      );
      expect(left.sort()).toEqual([queued.run, recent.run, held.run, heldEnded.run].sort());
      expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.automation_waits where run_id = $1", [heldEnded.run]))).n).toBe(1);
    });

    it("the runner is a no-op without the pasted function", async () => {
      const n2 = await asAdmin(async (q) => {
        await q("alter function app.ai_step_jobs_purge_rows(integer) rename to ai_step_jobs_purge_rows_hidden");
        try {
          return (await one<{ n: number }>(q, "select app.run_ai_step_jobs_purge() as n")).n;
        } finally {
          await q("alter function app.ai_step_jobs_purge_rows_hidden(integer) rename to ai_step_jobs_purge_rows");
        }
      });
      expect(n2).toBe(0);
    });
  });

  describe("(ג) WhatsApp drop counters", () => {
    it("the nightly job logs the counts, then removes logged rows older than 13 months", async () => {
      const other = await createOrg(owner.id, "עסק ספירות");
      await asAdmin(async (q) => {
        for (const [day, logged] of [
          ["14 months", true],
          ["14 months 1 day", false],
          ["12 months", true],
        ] as const) {
          await q(
            `insert into app.whatsapp_drop_days (organization_id, day, refused, logged_at)
             values ($1, ((now() at time zone 'UTC') - $2::interval)::date, 1, case when $3 then now() end)`,
            [other, day, logged],
          );
        }
      });
      const total = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_whatsapp_drops_nightly() as n")).n);
      // one log line (the unlogged old day, logged first) + two removals (both old days, now logged)
      expect(total).toBeGreaterThanOrEqual(3);
      const left = await asAdmin(async (q) =>
        (await q<{ logged: boolean }>("select logged_at is not null as logged from app.whatsapp_drop_days where organization_id = $1", [other])).rows,
      );
      expect(left).toEqual([{ logged: true }]);
      const logged = await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.platform_log where action = 'whatsapp.dropped' and organization_id = $1", [other]));
      expect(logged.n).toBe(1);
    });

    it("a failing retention never undoes the night's log lines", async () => {
      const other = await createOrg(owner.id, "עסק ספירות 2");
      const n2 = await asAdmin(async (q) => {
        await q("insert into app.whatsapp_drop_days (organization_id, day, failed) values ($1, ((now() at time zone 'UTC') - interval '2 days')::date, 3)", [other]);
        await q(`alter function app.whatsapp_drop_days_purge_rows(integer) rename to whatsapp_drop_days_purge_rows_real`);
        await q(`create function app.whatsapp_drop_days_purge_rows(integer) returns integer language plpgsql as $f$ begin raise exception 'x'; end $f$`);
        try {
          return (await one<{ n: number }>(q, "select app.run_whatsapp_drops_nightly() as n")).n;
        } finally {
          await q("alter function app.whatsapp_drop_days_purge_rows(integer) rename to whatsapp_drop_days_purge_rows_failing");
          await q("alter function app.whatsapp_drop_days_purge_rows_real(integer) rename to whatsapp_drop_days_purge_rows");
          await q("alter function app.whatsapp_drop_days_purge_rows_failing(integer) set schema public");
          await q("drop function public.whatsapp_drop_days_purge_rows_failing(integer)");
        }
      });
      expect(n2).toBeGreaterThanOrEqual(1);
      const logged = await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.platform_log where action = 'whatsapp.dropped' and organization_id = $1", [other]));
      expect(logged.n).toBe(1);
    });
  });

  it("no client role runs the new functions", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; anon: boolean; authenticated: boolean; service: boolean; definer: boolean }>(
          `select p.proname as name, p.prosecdef as definer,
                  has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                  has_function_privilege('service_role', p.oid, 'execute') as service
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname in ('merge_ai_step_tags', 'sweep_ai_step_jobs', 'run_ai_step_jobs_purge', 'ai_step_jobs_purge_rows',
                                                      'run_whatsapp_drop_days_purge', 'run_whatsapp_drops_nightly', 'whatsapp_drop_days_purge_rows')
            order by 1`,
        )
      ).rows,
    );
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: false, definer: true });
    expect((await pgError(asService((q) => q("select app.sweep_ai_step_jobs(1)")))).code).toBe("42501");
  });
});
