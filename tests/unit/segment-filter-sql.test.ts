import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { FieldDefinition, FieldType } from "@/features/custom-fields/types";
import type { FilterTree } from "@/features/list-filters/model";
import { filterFields, filterToPostgrest } from "@/features/list-filters/server";

// Owner (969) ב: a campaign recipient is judged again at send time against its dynamic segment's saved filter, by the SQL
// port app.segment_filter_holds (migration _campaign_segment_judge.sql). This test runs the shared fixture through the
// list's own filterToPostgrest and evaluates the PostgREST logic it builds on each record (three-valued, as SQL), so the
// fixture's expectations are the list's; test 590 runs the same fixture through the SQL function.

type Fixture = {
  now: string;
  timeZone: string;
  fields: Array<{ object: string; key: string; type: FieldType; options?: string[] }>;
  records: Record<string, Record<string, unknown> & { object: string }>;
  cases: Array<{ name: string; object: "lead" | "contact"; c?: string[][]; tree?: FilterTree; expect: string[] | "all" }>;
};

const fixture = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/segment-filter.json"), "utf8")) as Fixture;

// the fixture's symbols as ids
const SYMBOLS: Record<string, string> = {
  $me: "11111111-1111-4111-8111-111111111111",
  $other: "22222222-2222-4222-8222-222222222222",
  $status_new: "33333333-3333-4333-8333-333333333331",
  $status_won: "33333333-3333-4333-8333-333333333332",
  $source_fb: "44444444-4444-4444-8444-444444444441",
  $tag_hot: "55555555-5555-4555-8555-555555555551",
  $tag_cold: "55555555-5555-4555-8555-555555555552",
  $type_a: "66666666-6666-4666-8666-666666666661",
};
const sym = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/"\$[a-z_]+"/g, (m) => JSON.stringify(SYMBOLS[m.slice(1, -1)] ?? m.slice(1, -1)))) as T;

const definition = (f: Fixture["fields"][number]): FieldDefinition => ({
  id: f.key,
  key: f.key,
  label: f.key,
  type: f.type,
  options: f.options ?? [],
  isRequired: false,
  isActive: true,
  helpText: null,
});

const fieldsFor = (object: "lead" | "contact") =>
  filterFields(object, {
    statuses: [
      { value: SYMBOLS.$status_new, label: "חדש" },
      { value: SYMBOLS.$status_won, label: "נסגר" },
    ],
    sources: [{ value: SYMBOLS.$source_fb, label: "פייסבוק" }],
    types: [{ value: SYMBOLS.$type_a, label: "לקוח" }],
    companies: [],
    members: [
      { value: SYMBOLS.$me, label: "אני" },
      { value: SYMBOLS.$other, label: "אחר" },
    ],
    tags: [
      { value: SYMBOLS.$tag_hot, label: "חם" },
      { value: SYMBOLS.$tag_cold, label: "קר" },
    ],
    fields: fixture.fields.filter((f) => f.object === object).map(definition),
  });

// ---------------------------------------------------------------------------------------------------------------------
// A small evaluator of the PostgREST logic filterToPostgrest builds, three-valued as SQL (null = unknown)
// ---------------------------------------------------------------------------------------------------------------------
type V = boolean | null;
const and = (a: V, b: V): V => (a === false || b === false ? false : a === null || b === null ? null : true);
const or = (a: V, b: V): V => (a === true || b === true ? true : a === null || b === null ? null : false);
const not = (a: V): V => (a === null ? null : !a);

function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // inside quotes a backslash escapes the next character (PostgREST's quoted value)
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")") depth--;
    else if (!quoted && depth === 0 && ch === ",") {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const TIMESTAMP_COLUMNS = new Set(["created_at", "last_contacted_at", "last_source_at"]);
const NUMBER_COLUMNS = new Set(["score"]);

// jsonb ordering: null < string < number < boolean (< array < object), as PostgreSQL compares jsonb values of other types
const jsonRank = (v: unknown) => (v === null ? 0 : typeof v === "string" ? 1 : typeof v === "number" ? 2 : typeof v === "boolean" ? 3 : 4);
function jsonCompare(a: unknown, b: unknown): number {
  const ra = jsonRank(a);
  const rb = jsonRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function likeRegex(pattern: string): RegExp {
  const body = pattern
    .split("")
    .map((ch) => (ch === "%" ? ".*" : ch === "_" ? "." : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`, "is");
}

function leaf(text: string, record: Record<string, unknown>): V {
  const m = /^(custom_fields->>?[a-z0-9_]+|[a-z_]+)\.(not\.)?(eq|neq|gt|lt|gte|lte|is|ilike|cs)\.([^]*)$/.exec(text);
  if (!m) throw new Error(`cannot read ${text}`);
  const [, column, negate, op, rawValue] = m;
  const value = rawValue.startsWith('"') && rawValue.endsWith('"') ? rawValue.slice(1, -1).replace(/\\(.)/g, "$1") : rawValue;
  let result: V;
  if (column.startsWith("custom_fields->>")) {
    const v = (record.custom_fields as Record<string, unknown>)[column.slice(16)];
    const t = v === undefined || v === null ? null : typeof v === "string" ? v : JSON.stringify(v);
    result = compareText(t, op, value);
  } else if (column.startsWith("custom_fields->")) {
    const v = (record.custom_fields as Record<string, unknown>)[column.slice(15)];
    const j = v === undefined ? undefined : v;
    if (op === "is") result = value === "null" ? j === undefined : j !== undefined;
    else if (j === undefined) result = null;
    // jsonb @> an array: every wanted element is in the stored array (a stored non-array contains none)
    else if (op === "cs") result = Array.isArray(j) && (JSON.parse(value) as unknown[]).every((w) => j.some((x: unknown) => JSON.stringify(x) === JSON.stringify(w)));
    else if (Array.isArray(j) || Array.isArray(JSON.parse(value))) {
      const same = JSON.stringify(j) === JSON.stringify(JSON.parse(value));
      result = op === "eq" ? same : op === "neq" ? !same : null;
    }
    else {
      const c = jsonCompare(j, JSON.parse(value));
      result = op === "eq" ? c === 0 : op === "neq" ? c !== 0 : op === "gt" ? c > 0 : op === "lt" ? c < 0 : op === "gte" ? c >= 0 : c <= 0;
    }
  } else {
    const v = record[column] === undefined ? null : record[column];
    if (op === "is") result = value === "null" ? v === null : v !== null;
    else if (op === "cs") {
      const wanted = value.replace(/^\{|\}$/g, "").split(",").filter(Boolean);
      result = v === null ? null : wanted.every((w) => (v as string[]).includes(w));
    } else if (op === "eq" && value === "{}") result = v === null ? null : (v as unknown[]).length === 0;
    else if (TIMESTAMP_COLUMNS.has(column)) {
      if (v === null) result = null;
      else {
        const a = Date.parse(String(v));
        const b = Date.parse(value);
        result = cmp(a, b, op);
      }
    } else if (NUMBER_COLUMNS.has(column)) result = v === null ? null : cmp(Number(v), Number(value), op);
    else result = compareText(v === null ? null : String(v), op, value);
  }
  return negate ? not(result) : result;
}

function cmp(a: number, b: number, op: string): boolean {
  return op === "eq" ? a === b : op === "neq" ? a !== b : op === "gt" ? a > b : op === "lt" ? a < b : op === "gte" ? a >= b : a <= b;
}

function compareText(t: string | null, op: string, value: string): V {
  if (op === "is") return value === "null" ? t === null : t !== null;
  if (t === null) return null;
  if (op === "ilike") return likeRegex(value.replace(/\*/g, "%")).test(t);
  return op === "eq" ? t === value : op === "neq" ? t !== value : op === "gt" ? t > value : op === "lt" ? t < value : op === "gte" ? t >= value : t <= value;
}

function evaluate(logic: string, record: Record<string, unknown>): V {
  const m = /^(and|or)\(([^]*)\)$/.exec(logic);
  if (!m) return leaf(logic, record);
  const parts = splitTop(m[2]).map((p) => evaluate(p, record));
  return parts.reduce<V>((acc, v) => (m[1] === "and" ? and(acc, v) : or(acc, v)), m[1] === "and");
}

describe("the shared segment filter fixture (969) ב, through filterToPostgrest", () => {
  const ctx = { userId: SYMBOLS.$me, now: new Date(fixture.now), timeZone: fixture.timeZone };
  for (const c of fixture.cases) {
    it(c.name, () => {
      const tree = sym(c.tree ?? { match: "all", groups: [{ match: "all", conditions: (c.c ?? []).map(([field, op, value]) => ({ field, op, value })) }] }) as FilterTree;
      const { logic } = filterToPostgrest(tree, fieldsFor(c.object), ctx);
      const records = Object.entries(fixture.records).filter(([, r]) => r.object === c.object);
      const matched = records.filter(([, r]) => (logic === null ? true : evaluate(logic, sym(r)) === true)).map(([name]) => name);
      expect(matched).toEqual(c.expect === "all" ? records.map(([name]) => name) : c.expect);
    });
  }

  it("the SQL port keeps the list's closed lists (plain choices, kinds and operators)", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations", "20261006021762_campaign_segment_judge.sql"),
      "utf8",
    );
    expect(sql).toContain("array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es']");
    expect(sql).toContain("array['phone', 'whatsapp', 'email', 'sms']");
    expect(sql).toContain("array['active', 'dormant', 'former']");
    expect(sql).toContain("when 'date' then array['on_or_after', 'before', 'last_days', 'older_than_days', 'this_week', 'this_month', 'empty', 'not_empty']");
  });
});
