import { Client } from "pg";
import { beforeAll } from "vitest";

import { assertSafeTestUrl, TEST_DB_URL } from "./helpers";

/**
 * Runs before every database test file (setupFiles in vitest.db.config.mts): brings the planner's statistics back in line
 * with the tables as they really are, so no file is planned against an earlier file's bulk fixture.
 *
 * Files run one after another on one database, and each ends by deleting every organization (closePool). A file that
 * analyzed a bulk fixture (257, 260, 296, 347, 371, 424, 425, 433, ... analyze tens of thousands of rows) leaves statistics
 * that still describe those rows after they are gone, until autovacuum gets to the tables; whether it had, depended on the
 * order and the pace of the files (the order itself comes from vitest's cache, so it differs between runs and machines).
 * A later file then gets estimates thousands of times too large: above the JIT thresholds for an invoker function without
 * `set jit = off` (RVW-191 ז: test 289's goal tests at about 21 s a call, test 238 near its limit; test 249 before
 * 021475), and plans chosen for rows that are not there. Tests 238 and 289 analyzed the whole database for themselves;
 * this does it for every file, and only for the tables that need it: a table whose estimate is above 1,000 rows and more
 * than four times what it holds now is analyzed (BACKLOG wave 4 round, item 9). The speed tests still analyze their own
 * fixtures inside the file, so the JIT they guard against is still seen.
 */
const STALE_CANDIDATES = `
  select format('%I.%I', n.nspname, c.relname) as name, c.reltuples::bigint as estimate
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p') and n.nspname in ('public', 'app', 'auth', 'storage') and c.reltuples > 1000`;

export async function analyzeStaleTables(url: string = TEST_DB_URL): Promise<string[]> {
  assertSafeTestUrl(url);
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const analyzed: string[] = [];
    const { rows } = await db.query<{ name: string; estimate: string }>(STALE_CANDIDATES);
    for (const row of rows) {
      const live = Number((await db.query<{ n: string }>(`select count(*) as n from ${row.name}`)).rows[0].n);
      if (live * 4 < Number(row.estimate)) {
        await db.query(`analyze ${row.name}`);
        analyzed.push(row.name);
      }
    }
    return analyzed;
  } finally {
    await db.end();
  }
}

beforeAll(async () => {
  await analyzeStaleTables();
}, 60_000);
