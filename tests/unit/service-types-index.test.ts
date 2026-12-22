import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// RVW-76 (021599): app.jobs_service_due_idx folds app.service_message_types() into its predicate when it is built.
// A later redefinition of that function changes the list but not the index rows, so it must reindex the index in the
// same migration, or service messages are ranked by the old list in public.claim_jobs.
const DIR = join(process.cwd(), "supabase/migrations");
const INDEX_FILE = "20261006021599_claim_service_first.sql";

describe("service message types and their index", () => {
  it("every migration after 021599 that redefines app.service_message_types reindexes jobs_service_due_idx", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
    const at = files.indexOf(INDEX_FILE);
    expect(at).toBeGreaterThanOrEqual(0);
    const missing = files.slice(at + 1).filter((f) => {
      const sql = readFileSync(join(DIR, f), "utf8").toLowerCase();
      return /function\s+app\.service_message_types\s*\(/.test(sql)
        && !/reindex\s+index\s+(concurrently\s+)?app\.jobs_service_due_idx/.test(sql);
    });
    expect(missing).toEqual([]);
  });

  it("the index is built after the latest definition of the list it folds", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
    const defining = files.filter((f) =>
      /function\s+app\.service_message_types\s*\(/.test(readFileSync(join(DIR, f), "utf8").toLowerCase()));
    const last = defining[defining.length - 1];
    const sql = readFileSync(join(DIR, last), "utf8").toLowerCase();
    expect(last < INDEX_FILE || /reindex\s+index\s+(concurrently\s+)?app\.jobs_service_due_idx/.test(sql)).toBe(true);
  });
});
