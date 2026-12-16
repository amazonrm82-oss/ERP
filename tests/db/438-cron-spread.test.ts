import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, createOrg, createUser, insertLead, TEST_DB_URL } from "./helpers";

afterAll(closePool);

/**
 * RVW-152 (migration cron_spread): pg_cron starts every job of a minute at once, and on the hosted project 35 to 40 jobs
 * in the same minute timed out at startup. This test reads every `cron.schedule('name', 'schedule', …)` of the
 * migrations in name order (the latest definition of a name wins; `cron.unschedule('name')` removes it), counts the jobs
 * starting in each minute of the day and bounds the busiest one. A new job picks minutes that keep it under the bound.
 * Where pg_cron is installed, `cron.job` must hold exactly these schedules.
 */

const DAYTIME_MAX = 14; // 05:00-23:59 and 00:xx
const NIGHT_MAX = 15; // 01:00-04:59, beside the daily purges

type Job = { name: string; schedule: string; file: string };

function migrationJobs(): Map<string, Job> {
  const dir = join(process.cwd(), "supabase", "migrations");
  const jobs = new Map<string, Job>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const text = readFileSync(join(dir, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    const re = /cron\.(schedule|unschedule)\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?/g;
    for (const m of text.matchAll(re)) {
      if (m[1] === "unschedule") jobs.delete(m[2]);
      else if (m[3]) jobs.set(m[2], { name: m[2], schedule: m[3], file });
    }
  }
  return jobs;
}

function expand(field: string, lo: number, hi: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    let from: number;
    let to: number;
    if (range === "*") [from, to] = [lo, hi];
    else if (range.includes("-")) [from, to] = range.split("-").map(Number) as [number, number];
    else [from, to] = [Number(range), stepText === undefined ? Number(range) : hi];
    if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(step) || step < 1 || from < lo || to > hi) {
      throw new Error(`cannot read cron field "${field}"`);
    }
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return [...out];
}

/** minute and hour fields only; every job here runs every day */
function startsOf(job: Job): Array<[number, number]> {
  const [minute, hour, dom, month, dow] = job.schedule.trim().split(/\s+/);
  expect([dom, month, dow], `${job.name} runs on some days only: count it by hand`).toEqual(["*", "*", "*"]);
  const out: Array<[number, number]> = [];
  for (const h of expand(hour, 0, 23)) for (const m of expand(minute, 0, 59)) out.push([h, m]);
  return out;
}

describe("pg_cron jobs are spread over the minutes (RVW-152)", () => {
  const jobs = migrationJobs();

  it("no minute of the day starts more jobs than the bound", () => {
    const load = new Map<string, string[]>();
    for (const job of jobs.values()) {
      for (const [h, m] of startsOf(job)) {
        const key = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        load.set(key, [...(load.get(key) ?? []), job.name]);
      }
    }
    const over: string[] = [];
    for (const [key, names] of load) {
      const hour = Number(key.slice(0, 2));
      const max = hour >= 1 && hour <= 4 ? NIGHT_MAX : DAYTIME_MAX;
      if (names.length > max) over.push(`${key}: ${names.length} (${names.sort().join(", ")})`);
    }
    expect(over).toEqual([]);
    // the every-5/10/15-minute jobs left the shared quarter hours
    const quarter = load.get("10:00") ?? [];
    expect(quarter.length).toBeLessThanOrEqual(DAYTIME_MAX);
  });

  it("each spread job keeps its frequency", () => {
    const every = (name: string) => {
      const starts = startsOf(jobs.get(name)!).filter(([h]) => h === 10).map(([, m]) => m);
      return starts.length;
    };
    for (const name of ["crm-stale-imports", "crm-file-confirm", "crm-automation-retries", "crm-automation-waits", "crm-meta-leads-sweep"]) {
      expect(every(name), name).toBe(12);
    }
    for (const name of ["crm-booking-ip-hashes", "crm-form-ip-hashes", "crm-signup-emails", "crm-billing-notices"]) expect(every(name), name).toBe(6);
    for (const name of ["crm-date-automations", "crm-debt-automations", "crm-signature-expiry", "crm-scheduled-automations", "crm-punch-card-alerts"]) {
      expect(every(name), name).toBe(4);
    }
    // quarter-hour send times (digest_settings, report_schedules, schedule automations) keep their quarter hours
    expect(jobs.get("crm-daily-digests")?.schedule).toBe("*/15 * * * *");
    expect(jobs.get("crm-scheduled-reports")?.schedule).toBe("*/15 * * * *");
    // the automation builder offers schedule times on quarter hours only (SCHEDULE_MINUTES 00/15/30/45)
    expect(jobs.get("crm-schedule-automations")?.schedule).toBe("*/15 * * * *");
    expect(jobs.get("crm-purge-trash")?.schedule.split(/\s+/)[1]).toBe("1-4");
  });

  it("four every-minute sweeps run as one job (cron_consolidate)", async () => {
    expect(jobs.get("crm-minute-sweeps")?.schedule).toBe("* * * * *");
    for (const name of ["crm-computed-fields", "crm-response-target", "crm-rotation-waiting", "crm-absence-return"]) {
      expect(jobs.has(name), name).toBe(false);
    }
    // the jobs that call pg_net (sent at commit) and the heavy ones stay apart
    for (const name of ["crm-notifications", "crm-meeting-reminders", "crm-jobs-wake", "crm-process-outbox", "crm-lead-scores"]) {
      expect(jobs.get(name)?.schedule, name).toBe("* * * * *");
    }
    const fn = await asAdmin(async (q) =>
      (
        await q<{ definer: boolean; anyone: boolean }>(
          `select p.prosecdef as definer,
                  has_function_privilege('authenticated', p.oid, 'execute')
                    or has_function_privilege('anon', p.oid, 'execute')
                    or has_function_privilege('service_role', p.oid, 'execute') as anyone
             from pg_proc p where p.oid = 'app.run_minute_sweeps()'::regprocedure`,
        )
      ).rows[0],
    );
    expect(fn).toEqual({ definer: true, anyone: false });
  });

  it("the combined job runs every step, keeps a failing step apart and restores lock_timeout", async () => {
    const owner = await createUser("sweeps");
    const org = await createOrg(owner.id, "עסק סריקות");
    // owned leads: the absence and rotation rows resolve ('taken' / resolved), the old response check expires
    const absent = await insertLead(owner.id, org);
    const rotation = await insertLead(owner.id, org);
    const response = await insertLead(owner.id, org);
    const client = new Client({ connectionString: TEST_DB_URL });
    const warnings: string[] = [];
    client.on("notice", (n) => warnings.push(`${n.severity}: ${n.message ?? ""}`));
    await client.connect();
    const seed = async () => {
      await client.query(
        `insert into app.absence_waiting_leads (lead_id, organization_id, absent_user_id, next_check_at)
         values ($1, $2, $3, now() - interval '1 minute')`,
        [absent, org, owner.id],
      );
      await client.query(
        `insert into app.rotation_waiting_leads (lead_id, organization_id, next_check_at) values ($1, $2, now() - interval '1 minute')`,
        [rotation, org],
      );
      await client.query(
        `insert into app.lead_response_checks (lead_id, organization_id, owner_id, created_at, next_check_at)
         values ($1, $2, $3, now() - interval '15 days', now() - interval '1 minute')
         on conflict (lead_id) do update set resolved_at = null, outcome = null, created_at = excluded.created_at,
                                             next_check_at = excluded.next_check_at`,
        [response, org, owner.id],
      );
      // a stale computed state, first in the queue's order
      await client.query(
        `insert into public.computed_field_states (organization_id, object_type, generation, rows_generation, updated_at)
         values ($1, 'lead', 1, 0, '2000-01-01') on conflict (organization_id, object_type)
         do update set generation = 1, rows_generation = 0, job_id = null, updated_at = '2000-01-01'`,
        [org],
      );
    };
    const moved = async () =>
      (
        await client.query<{ absence: string | null; rotation: boolean; response: string | null; computed: boolean }>(
          `select (select outcome from app.absence_waiting_leads where lead_id = $1) as absence,
                  (select resolved_at is not null from app.rotation_waiting_leads where lead_id = $2) as rotation,
                  (select outcome from app.lead_response_checks where lead_id = $3) as response,
                  (select job_id is not null from public.computed_field_states where organization_id = $4 and object_type = 'lead') as computed`,
          [absent, rotation, response, org],
        )
      ).rows[0];
    try {
      // everything below is rolled back
      await client.query("begin");
      await client.query("set local lock_timeout = '7s'");
      await seed();
      await client.query("select app.run_minute_sweeps()");
      expect(await moved()).toEqual({ absence: "taken", rotation: true, response: "expired", computed: true });
      expect(warnings.filter((w) => w.startsWith("WARNING"))).toEqual([]);
      expect((await client.query<{ v: string }>("select current_setting('lock_timeout') as v")).rows[0].v).toBe("7s");
      await client.query("rollback");

      // one step that raises: a warning, and the other three still move their rows
      await client.query("begin");
      await seed();
      await client.query(`create or replace function app.assign_waiting_rotation_leads() returns integer
                          language plpgsql security definer set search_path = '' as $f$
                          begin raise exception 'refused by the test' using errcode = 'P0001'; end $f$`);
      await client.query("select app.run_minute_sweeps()");
      expect(await moved()).toEqual({ absence: "taken", rotation: false, response: "expired", computed: true });
      expect(warnings.filter((w) => w.startsWith("WARNING"))).toEqual(["WARNING: minute sweep assign_waiting_rotation_leads failed: P0001"]);
      await client.query("rollback");
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end();
    }
  });

  it("where pg_cron is installed, cron.job holds the migrations' schedules", async () => {
    const live = await asAdmin(async (q) => {
      const has = (await q<{ n: number }>("select count(*)::int as n from pg_extension where extname = 'pg_cron'")).rows[0].n > 0;
      return has ? (await q<{ jobname: string; schedule: string }>("select jobname, schedule from cron.job where jobname like 'crm-%'")).rows : null;
    });
    if (live === null) return;
    const expected = Object.fromEntries([...jobs.values()].map((j) => [j.name, j.schedule]));
    expect(Object.fromEntries(live.map((r) => [r.jobname, r.schedule]))).toEqual(expected);
  });
});
