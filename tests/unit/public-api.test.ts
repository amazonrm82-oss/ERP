import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { API_FILTER_FIELDS, API_OBJECT_PATHS, API_READ_FIELDS, API_WRITE_FIELDS } from "@/features/public-api/fields";
import { API_MAX_BODY_BYTES, bearerToken, idempotencyKey, isRecordId, jsonBody, listParams, readAnswer } from "@/features/public-api/request";
import { isPublicPath } from "@/lib/supabase/proxy";

// API-02 / API-03 (migration public_api): the route's own checks before the database, and the mirror of the database's lists.
const ROOT = join(__dirname, "..", "..");
const migration = (() => {
  const dir = join(ROOT, "supabase/migrations");
  const name = readdirSync(dir).find((f) => f.endsWith("_public_api.sql"));
  expect(name).toBeDefined();
  return readFileSync(join(dir, name as string), "utf8");
})();

/** The array of one object in an `app.api_*_fields(p_object)` case of the migration. */
function sqlList(fn: string, object: string): string[] {
  const body = new RegExp(`function app\\.${fn}\\(p_object text\\)[\\s\\S]*?\\$\\$;`).exec(migration)?.[0] ?? "";
  const branch = new RegExp(`when '${object}' then array\\[([^\\]]*)\\]`).exec(body)?.[1];
  expect(branch, `${fn} ${object}`).toBeDefined();
  return [...(branch as string).matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
}

const TOKEN = `mxz_live_${"A".repeat(43)}`;

describe("public API: the mirror of the database's lists", () => {
  it("objects, write, read and filter fields equal the migration", () => {
    expect(Object.values(API_OBJECT_PATHS)).toEqual(
      [.../array\['([a-z]+)', '([a-z]+)'\]::text\[\] \$\$;/.exec(/function app\.api_objects\(\)[\s\S]*?\$\$;/.exec(migration)?.[0] ?? "")!.slice(1)],
    );
    for (const object of Object.values(API_OBJECT_PATHS)) {
      expect(sqlList("api_write_fields", object)).toEqual([...API_WRITE_FIELDS[object]]);
      expect(sqlList("api_read_fields", object)).toEqual([...API_READ_FIELDS[object]]);
      expect(sqlList("api_filter_fields", object)).toEqual([...API_FILTER_FIELDS[object]]);
      // nothing server-only is writable
      for (const field of ["id", "organization_id", "created_by", "updated_by", "created_at", "deleted_at", "score", "import_job_id", "phone_e164"]) {
        expect(API_WRITE_FIELDS[object]).not.toContain(field);
      }
    }
  });

  it("the routes are public by an exact pattern only", () => {
    for (const path of ["/api/v1/leads", "/api/v1/leads/0b0c8f66-1111-4222-8333-444455556666", "/api/v1/leads/upsert", "/api/v1/contacts", "/api/v1/contacts/upsert"]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    for (const path of ["/api/v1/deals", "/api/v1/leads/x/notes", "/api/v1/", "/api/v2/leads", "/api/v1/leadsx"]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });
});

describe("public API: the request before the database", () => {
  it("the key: only Bearer with API-01's token shape", () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`bearer   ${TOKEN}`)).toBe(TOKEN);
    for (const header of [null, "", TOKEN, `Basic ${TOKEN}`, `Bearer ${TOKEN}x`, `Bearer mxz_test_${"A".repeat(43)}`, `Bearer ${TOKEN} extra`, "Bearer "]) {
      expect(bearerToken(header), String(header)).toBeNull();
    }
  });

  it("ids and the Idempotency-Key", () => {
    expect(isRecordId("0b0c8f66-1111-4222-8333-444455556666")).toBe(true);
    expect(isRecordId("upsert")).toBe(false);
    expect(idempotencyKey(null)).toEqual({ ok: true, value: null });
    expect(idempotencyKey("order-17")).toEqual({ ok: true, value: "order-17" });
    for (const bad of ["", "with space", "x".repeat(256), "עברית"]) {
      const r = idempotencyKey(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ status: 400, code: "invalid_idempotency_key" });
    }
  });

  it("list parameters: paging, sort, dates, the object's filters; anything else is refused", () => {
    const ok = listParams("lead", new URLSearchParams("limit=25&sort=-updated_at&cursor=abc_-1&owner_id=0b0c8f66-1111-4222-8333-444455556666&email=a@b.co&created_after=2026-12-01T10:00:00Z"));
    expect(ok).toEqual({
      ok: true,
      value: { limit: 25, sort: "-updated_at", cursor: "abc_-1", created_after: "2026-12-01T10:00:00Z", filters: { owner_id: "0b0c8f66-1111-4222-8333-444455556666", email: "a@b.co" } },
    });
    const cases: [string, string, string][] = [
      ["lead", "limit=0", "invalid_limit"],
      ["lead", "limit=101", "invalid_limit"],
      ["lead", "limit=ten", "invalid_limit"],
      ["lead", "sort=full_name", "invalid_sort"],
      ["lead", "cursor=a%20b", "invalid_cursor"],
      ["lead", "company_id=0b0c8f66-1111-4222-8333-444455556666", "invalid_filter"],
      ["contact", "status_id=0b0c8f66-1111-4222-8333-444455556666", "invalid_filter"],
      ["lead", "owner_id=me", "invalid_filter"],
      ["lead", "score=5", "invalid_filter"],
      ["lead", "created_after=yesterday", "invalid_request"],
      ["lead", "limit=5&limit=6", "invalid_request"],
    ];
    for (const [object, query, code] of cases) {
      const r = listParams(object as "lead" | "contact", new URLSearchParams(query));
      expect(r.ok, query).toBe(false);
      if (!r.ok) expect(r.error.code, query).toBe(code);
    }
    expect(listParams("contact", new URLSearchParams("company_id=0b0c8f66-1111-4222-8333-444455556666&external_id=crm-1")).ok).toBe(true);
  });

  it("the body: a JSON object up to 64 KB", () => {
    expect(jsonBody('{"full_name":"דנה"}')).toEqual({ ok: true, value: { full_name: "דנה" } });
    for (const [text, code] of [["{", "invalid_json"], ["[]", "invalid_body"], ["null", "invalid_body"], ['"x"', "invalid_body"]] as const) {
      const r = jsonBody(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe(code);
    }
    const big = jsonBody(JSON.stringify({ message: "א".repeat(API_MAX_BODY_BYTES) }));
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.error).toMatchObject({ status: 413, code: "payload_too_large" });
  });

  it("the database's answer is read strictly: only plain header values pass", () => {
    expect(readAnswer({ status: 200, body: { data: [] }, headers: { "X-RateLimit-Remaining": "59", "Bad Header": "x", "X-Evil": "a\r\nb", "X-Num": 5 } })).toEqual({
      status: 200,
      body: { data: [] },
      headers: { "X-RateLimit-Remaining": "59" },
      logCode: null,
    });
    expect(readAnswer({ status: 500, body: {}, headers: {}, log_code: "inner_changed" })?.logCode).toBe("inner_changed");
    expect(readAnswer({ status: 500, body: {}, headers: {}, log_code: "bad code!" })?.logCode).toBeNull();
    for (const bad of [null, "x", { status: "200" }, { status: 99 }, { status: 200.5 }]) expect(readAnswer(bad)).toBeNull();
  });

  it("no CORS: the API is for servers", () => {
    const server = readFileSync(join(ROOT, "src/features/public-api/server.ts"), "utf8");
    expect(server).not.toMatch(/Access-Control-Allow/);
    expect(server).not.toMatch(/cookies\(/);
    // the token is hashed before the database and never logged
    expect(server).toMatch(/createHash\("sha256"\)\.update\(token/);
    expect(server).not.toMatch(/serverLog\([^)]*token/);
  });
});
