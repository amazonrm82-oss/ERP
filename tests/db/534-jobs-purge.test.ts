import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

/**
 * Retention (completions of waves 1-4, item 12; migrations jobs_purge and the pasted jobs_purge_rows): finished app.jobs rows are
 * removed 30 days after they finished (message.send 25 months, owner (846) ב: MNY-06 compares a year with the year before), only when no column of
 * app.job_reference_columns() names them; queued, running and failed jobs are never taken. app.privacy_request_notice_days rows go
 * 13 months after their day. Both run from app.run_old_rows_purge (crm-old-rows-purge) and are no-ops until the pasted functions exist.
 */
describe("finished jobs and old privacy notice days are removed", () => {
  let owner: { id: string };
  let org: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const job = (kind: "message" | "other", status: string, finishedAgo: string | null) =>
    asAdmin(async (q) => {
      const payload =
        kind === "message"
          ? { channel: "email", message_type: "requested_document", lead_id: "00000000-0000-4000-8000-000000000001" }
          : { object_type: "lead" };
      const running = status === "running";
      return (
        await one<{ id: string }>(
          q,
          `insert into app.jobs (organization_id, kind, payload, status, finished_at, lease_id, locked_until, created_at)
           values ($1, $2, $3, $4, case when $5::interval is null then null else now() - $5::interval end,
                   case when $6 then gen_random_uuid() end, case when $6 then now() + interval '5 minutes' end,
                   now() - coalesce($5::interval, interval '0') - interval '1 minute')
           returning id`,
          [org, kind === "message" ? "message.send" : "computed.refresh", JSON.stringify(payload), status, finishedAgo, running],
        )
      ).id;
    });
  const left = (ids: string[]) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from app.jobs where id = any ($1::uuid[])", [ids])).rows.map((r) => r.id).sort());
  const resetCursors = () => asAdmin((q) => q("update app.jobs_purge_cursors set after_at = null, after_id = null"));

  beforeAll(async () => {
    owner = await createUser("jp-owner");
    org = await createOrg(owner.id, "עסק ניקוי עבודות");
  });

  it("names every column that holds an app.jobs id", async () => {
    const { listed, catalogue } = await asAdmin(async (q) => {
      const listed = (await q<{ t: string }>("select table_name || '.' || column_name as t from app.job_reference_columns()")).rows.map((r) => r.t).sort();
      const catalogue = (
        await q<{ t: string }>(
          `select distinct t from (
             select n.nspname || '.' || c.relname || '.' || a.attname as t
               from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
              where c.relkind in ('r', 'p') and n.nspname in ('app', 'public') and a.attnum > 0 and not a.attisdropped
                and a.attname ~ 'job_id' and a.attname !~ 'import_job_id'
                and not (n.nspname = 'app' and c.relname = 'jobs')
             union
             select n.nspname || '.' || c.relname || '.' || a.attname
               from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
               join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
              where k.contype = 'f' and k.confrelid = 'app.jobs'::regclass) x`,
        )
      ).rows.map((r) => r.t).sort();
      return { listed, catalogue };
    });
    // hand-checked: reference columns whose name does not hold `job_id` (a new one needs an edit here and in the list)
    const otherNames = ["app.whatsapp_balance_movements.ref_id"];
    expect(listed).toEqual([...catalogue, ...otherNames].sort());
  });

  it("the runner is a no-op without the pasted function", async () => {
    const old = await job("other", "done", "40 days");
    const n = await asAdmin(async (q) => {
      await q("alter function app.jobs_purge_rows(integer) rename to jobs_purge_rows_hidden");
      try {
        return (await one<{ n: number }>(q, "select app.run_jobs_purge() as n")).n;
      } finally {
        await q("alter function app.jobs_purge_rows_hidden(integer) rename to jobs_purge_rows");
      }
    });
    expect(n).toBe(0);
    expect(await left([old])).toEqual([old]);
  });

  it("removes old finished jobs nothing names, and keeps the rest", async () => {
    await resetCursors();
    const done = await job("other", "done", "40 days");
    const dead = await job("other", "dead", "31 days");
    const refused = await job("other", "refused", "60 days");
    const recent = await job("other", "done", "10 days");
    const failed = await job("other", "failed", null);
    const queued = await job("other", "queued", null);
    const running = await job("other", "running", null);
    const msgOld = await job("message", "done", "26 months");
    const msgTwoYears = await job("message", "done", "14 months");
    const msgYear = await job("message", "dead", "2 months");
    // referenced: a public.messages row (plain id) and an email tracking token (a cascading foreign key)
    const lead = await insertLead(owner.id, org, { full_name: "ליד ניקוי" });
    const named = await job("message", "done", "26 months");
    const tokened = await job("other", "done", "40 days");
    await asAdmin(async (q) => {
      await q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'fake', $3::text, $3::text::uuid)",
        [org, lead, named],
      );
      await q(
        "insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, lead_id, kind) values (md5(random()::text) || md5(random()::text), $1, $2, gen_random_uuid(), $3, 'open')",
        [org, tokened, lead],
      );
    });
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    const all = [done, dead, refused, recent, failed, queued, running, msgOld, msgYear, msgTwoYears, named, tokened];
    expect(await left(all)).toEqual([recent, failed, queued, running, msgYear, msgTwoYears, named, tokened].sort());
  });

  it("walks a stream from its cursor and starts again at the end", async () => {
    await resetCursors();
    // anything older already in the database goes first; then three of ours
    await asAdmin((q) => q("select app.jobs_purge_rows(100000)"));
    await resetCursors();
    const a = await job("other", "done", "1800 days");
    const b = await job("other", "done", "1799 days");
    const c = await job("other", "done", "1798 days");
    // a jobs row named by a plain column stays and is passed by the cursor
    const lead = await insertLead(owner.id, org, { full_name: "ליד סמן" });
    await asAdmin((q) =>
      q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'fake', $3::text, $3::text::uuid)",
        [org, lead, a],
      ),
    );
    const first = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.jobs_purge_rows(1) as n")).n);
    expect(first).toBe(1); // a is kept (named), b removed, the cursor stops at b
    expect(await left([a, b, c])).toEqual([a, c].sort());
    const second = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.jobs_purge_rows(1000) as n")).n);
    expect(second).toBeGreaterThanOrEqual(1); // c (and anything else free), then the end: the cursor goes back to the start
    expect(await left([a, c])).toEqual([a]);
    const cursor = await asAdmin(async (q) => one<{ after_at: string | null }>(q, "select after_at from app.jobs_purge_cursors where stream = 'other'"));
    expect(cursor.after_at).toBeNull();
    // once the message row is gone, a is taken
    await asAdmin((q) => q("delete from public.messages where job_id = $1", [a]));
    await asAdmin((q) => q("select app.jobs_purge_rows(100)"));
    expect(await left([a])).toEqual([]);
  });

  it("never locks a referenced job, and keeps one a WhatsApp wallet movement names", async () => {
    await asAdmin((q) => q("select app.jobs_purge_rows(100000)"));
    await resetCursors();
    const lead = await insertLead(owner.id, org, { full_name: "ליד נעילה" });
    const named = await job("other", "done", "1700 days");
    const walleted = await job("other", "done", "1699 days");
    const free = await job("other", "done", "1698 days");
    await asAdmin(async (q) => {
      await q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'fake', $3::text, $3::text::uuid)",
        [org, lead, named],
      );
      await q(
        `insert into app.whatsapp_balance_movements (organization_id, kind, amount_agorot, balance_after, category, ref_id, usage_month)
         values ($1, 'charge', -10, 0, 'service', $2, date_trunc('month', now())::date)`,
        [org, walleted],
      );
    });
    // inside one walk's transaction: the free job is locked and taken, the referenced ones are not even locked
    const seen = await asAdmin(async (q) => {
      const ids = (await one<{ ids: string[] }>(q, "select app.jobs_purge_candidates('other', 100) as ids")).ids;
      const lockable = await asAdmin(async (q2) => {
        const out: Record<string, boolean> = {};
        for (const id of [named, walleted, free]) {
          out[id] = await q2("select id from app.jobs where id = $1 for update nowait", [id]).then(
            () => true,
            () => false,
          );
          await q2("rollback; begin");
        }
        return out;
      });
      throw Object.assign(new Error("roll back"), { result: { ids, lockable } });
    }).catch((e: { result?: { ids: string[]; lockable: Record<string, boolean> } }) => e.result);
    expect(seen?.ids).toContain(free);
    expect(seen?.ids).not.toContain(named);
    expect(seen?.ids).not.toContain(walleted);
    expect(seen?.lockable[named]).toBe(true);
    expect(seen?.lockable[walleted]).toBe(true);
    expect(seen?.lockable[free]).toBe(false);
    await asAdmin((q) => q("select app.jobs_purge_rows(100)"));
    expect(await left([named, walleted, free])).toEqual([named, walleted].sort());
  });

  it("walks more than one batch in a run", async () => {
    await asAdmin((q) => q("select app.jobs_purge_rows(100000)"));
    await resetCursors();
    const ids = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, finished_at, created_at)
           select $1, 'computed.refresh', '{"object_type": "lead"}'::jsonb, 'done', now() - interval '1600 days' + g * interval '1 second', now() - interval '1601 days'
             from generate_series(1, 4500) g returning id`,
          [org],
        )
      ).rows.map((r) => r.id),
    );
    const n = await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_jobs_purge() as n")).n);
    expect(n).toBeGreaterThanOrEqual(4500);
    expect(await left(ids)).toEqual([]);
  });

  it("removes privacy notice days older than 13 months only", async () => {
    await asAdmin(async (q) => {
      await q(
        `insert into app.privacy_request_notice_days (organization_id, day, received) values
           ($1, (now() - interval '14 months')::date, 3), ($1, (now() - interval '12 months')::date, 2), ($1, current_date, 1)
         on conflict do nothing`,
        [org],
      );
      await q("select app.run_old_rows_purge()");
    });
    const days = await asAdmin(
      async (q) =>
        (await q<{ old: boolean }>("select day < (now() - interval '13 months')::date as old from app.privacy_request_notice_days where organization_id = $1", [org])).rows,
    );
    expect(days.length).toBe(2);
    expect(days.every((d) => !d.old)).toBe(true);
  });

  it("no API role may call the functions or read the cursor table", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; granted: boolean }>(
            `select p.proname as name, bool_or(has_function_privilege(r, p.oid, 'execute')) as granted
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               cross join unnest(array['anon', 'authenticated', 'service_role']) r
              where n.nspname = 'app' and p.proname in ('jobs_purge_rows', 'jobs_purge_candidates', 'run_jobs_purge', 'job_reference_columns',
                    'privacy_request_notice_days_purge_rows', 'run_privacy_request_notice_days_purge')
              group by p.proname order by 1`,
          )
        ).rows,
    );
    expect(rows.length).toBe(6);
    expect(rows.every((r) => !r.granted)).toBe(true);
    const table = await asAdmin(async (q) =>
      one<{ g: boolean }>(q, "select has_table_privilege('authenticated', 'app.jobs_purge_cursors', 'select') or has_table_privilege('service_role', 'app.jobs_purge_cursors', 'select') as g"),
    );
    expect(table.g).toBe(false);
  });
});
