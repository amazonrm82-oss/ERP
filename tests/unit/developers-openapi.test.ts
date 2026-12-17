import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { GET as openApiRoute } from "@/app/developers/openapi.json/route";
import { API_CLOSED_LISTS } from "@/features/developers/closed-lists";
import { API_ERROR_CODES, apiOperations, buildOpenApiDocument, fieldType, sampleRecord, webhookFacts, type HttpMethod } from "@/features/developers/openapi";
import { AUTOMATION_STEP_EVENT, WEBHOOK_EVENTS, WEBHOOK_SOURCES } from "@/features/webhooks/model";
import {
  API_CREATE_ONLY_FIELDS,
  API_FILTER_FIELDS,
  API_LIST_PARAMS,
  API_MATCH_FIELDS,
  API_MAX_LIMIT,
  API_OBJECT_PATHS,
  API_READ_FIELDS,
  API_SORTS,
  API_WRITE_FIELDS,
  type ApiObject,
} from "@/features/public-api/fields";
import { PLAN_VALUES, SOLD_PLANS } from "@/lib/plan-keys";
import { isPublicPath } from "@/lib/supabase/proxy";

// API-06: the OpenAPI document is generated from the API's own lists; these tests prove it covers exactly what the API
// serves (routes, methods, objects, fields, parameters, error codes, rate limits) and holds no secret, so it cannot drift.

const ROOT = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const doc = buildOpenApiDocument();

type Op = { parameters: ({ $ref: string } | { name: string; in: string })[]; requestBody?: { content: { "application/json": { schema: { $ref: string } } } } };
const schema = (name: string) => doc.components.schemas[name] as { properties?: Record<string, { enum?: string[] }>; additionalProperties?: boolean };
const props = (name: string) => Object.keys(schema(name)?.properties ?? {});
const refName = (ref: string) => ref.split("/").pop() as string;

/** Every route file under src/app/api/v1: its URL path (as the spec writes it), its exported methods and what each runs. */
function routeOperations(): { path: string; method: HttpMethod; object: string; action: string }[] {
  const base = join(ROOT, "src/app/api/v1");
  const out: { path: string; method: HttpMethod; object: string; action: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === "route.ts") {
        const path = `/${relative(base, dir).split("\\").join("/").replace("[id]", "{id}")}`;
        const code = readFileSync(full, "utf8");
        for (const m of code.matchAll(/export (?:async )?function (GET|POST|PATCH|DELETE|PUT)\([\s\S]*?handleApiRequest\(request, "([a-z]+)", "([a-z]+)"/g)) {
          out.push({ path, method: m[1].toLowerCase() as HttpMethod, object: m[2], action: m[3] });
        }
        // every exported handler is counted above
        expect([...code.matchAll(/export (?:async )?function (GET|POST|PATCH|DELETE|PUT)\(/g)].length, full).toBe(
          out.filter((o) => o.path === path).length,
        );
      }
    }
  };
  walk(base);
  return out;
}

describe("API-06: the OpenAPI document equals the API", () => {
  it("has exactly the routes, methods and actions of src/app/api/v1", () => {
    const fromRoutes = routeOperations().map((o) => `${o.method} ${o.path} ${o.object} ${o.action}`).sort();
    const fromSpec = Object.entries(doc.paths)
      .flatMap(([path, methods]) =>
        Object.entries(methods).map(([method, op]) => `${method} ${path} ${op["x-mexuz-object"]} ${op["x-mexuz-action"]}`),
      )
      .sort();
    expect(fromRoutes.length).toBeGreaterThan(30);
    expect(fromSpec).toEqual(fromRoutes);
    expect(apiOperations().length).toBe(fromRoutes.length);
    expect(doc.tags.map((t) => t.name)).toEqual(Object.values(API_OBJECT_PATHS));
  });

  it("every path is public through the proxy's exact API pattern", () => {
    for (const path of Object.keys(doc.paths)) {
      expect(isPublicPath(`/api/v1${path.replace("{id}", "0b0c8f66-1111-4222-8333-444455556666")}`), path).toBe(true);
    }
    expect(doc.servers[0].url).toBe("/api/v1");
  });

  it("each object's read, write, update, upsert fields and filters are the API's lists, nothing more", () => {
    for (const object of Object.values(API_OBJECT_PATHS) as ApiObject[]) {
      const name = object.charAt(0).toUpperCase() + object.slice(1);
      expect(props(name), object).toEqual([...API_READ_FIELDS[object]]);
      expect(props(`${name}Create`), object).toEqual([...API_WRITE_FIELDS[object]]);
      expect(schema(`${name}Create`).additionalProperties).toBe(false);
      const update = API_CREATE_ONLY_FIELDS[object].length ? `${name}Update` : `${name}Create`;
      expect(props(update), object).toEqual(API_WRITE_FIELDS[object].filter((f) => !API_CREATE_ONLY_FIELDS[object].includes(f)));
      if (API_MATCH_FIELDS[object].length) {
        expect(props(`${name}Upsert`), object).toEqual([...API_WRITE_FIELDS[object], "match_on"]);
        expect(schema(`${name}Upsert`).properties?.match_on.enum).toEqual([...API_MATCH_FIELDS[object]]);
      } else {
        expect(schema(`${name}Upsert`), object).toBeUndefined();
      }

      const segment = Object.entries(API_OBJECT_PATHS).find(([, o]) => o === object)![0];
      const list = doc.paths[`/${segment}`].get as unknown as Op;
      const refs = list.parameters.flatMap((p) => ("$ref" in p ? [refName(p.$ref)] : []));
      const filters = list.parameters.flatMap((p) => ("name" in p ? [p.name] : []));
      expect(refs).toEqual([...API_LIST_PARAMS]);
      expect(filters, object).toEqual([...API_FILTER_FIELDS[object]]);
      // the body of each write is the right schema
      expect(refName((doc.paths[`/${segment}`].post as unknown as Op).requestBody!.content["application/json"].schema.$ref)).toBe(`${name}Create`);
      expect(refName((doc.paths[`/${segment}/{id}`].patch as unknown as Op).requestBody!.content["application/json"].schema.$ref)).toBe(update);
      // the examples write only writable fields
      for (const [path, methods] of Object.entries(doc.paths).filter(([p]) => p.startsWith(`/${segment}`))) {
        for (const op of Object.values(methods) as unknown as { requestBody?: { content: { "application/json": { example: Record<string, unknown> } } }; "x-mexuz-action": string }[]) {
          const example = op.requestBody?.content["application/json"].example;
          if (!example) continue;
          const allowed = op["x-mexuz-action"] === "upsert" ? [...API_WRITE_FIELDS[object], "match_on"] : props(op["x-mexuz-action"] === "update" ? update : `${name}Create`);
          for (const key of Object.keys(example)) expect(allowed, `${path} ${key}`).toContain(key);
        }
      }
    }
    const params = doc.components.parameters as Record<string, { schema: { maximum?: number; enum?: string[] } }>;
    expect(params.limit.schema.maximum).toBe(API_MAX_LIMIT);
    expect(params.sort.schema.enum).toEqual([...API_SORTS]);
  });

  it("names exactly the error codes the route and the database answer", () => {
    const sql = readdirSync(join(ROOT, "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .map((f) => read(`supabase/migrations/${f}`))
      .join("\n");
    const fromSql = [...sql.matchAll(/api_error\(\s*(\d{3}),\s*'([a-z_]+)'/g)].map((m) => `${m[1]} ${m[2]}`);
    const ts = read("src/features/public-api/request.ts") + read("src/features/public-api/server.ts");
    const fromTs = [...ts.matchAll(/apiError\((\d{3}), "([a-z_]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
    // the database maps these hints to codes with substr(v_hint, 5)
    const fromHints = [...sql.matchAll(/'api:(invalid_[a-z]+)'/g)].map((m) => `400 ${m[1]}`);
    const answered = [...new Set([...fromSql, ...fromTs, ...fromHints])].sort();
    const documented = API_ERROR_CODES.map((e) => `${e.status} ${e.code}`).sort();
    expect(documented).toEqual(answered);
    expect(new Set(API_ERROR_CODES.map((e) => e.code)).size).toBe(API_ERROR_CODES.length);
  });

  it("states the plans' rate limits from the plan values", () => {
    const expected = SOLD_PLANS.filter((plan) => PLAN_VALUES[plan].features.api_access).map((plan) => ({
      plan,
      perMinute: PLAN_VALUES[plan].limits.max_api_requests_per_minute,
      perDay: PLAN_VALUES[plan].limits.max_api_requests_per_day,
    }));
    expect(expected.length).toBeGreaterThan(0);
    expect(doc["x-mexuz-rate-limits"].map(({ plan, perMinute, perDay }) => ({ plan, perMinute, perDay }))).toEqual(expected);
  });

  it("types each field as the schema stores it (database.types.ts)", () => {
    const types = read("src/lib/database.types.ts");
    const tables: Record<ApiObject, string> = { lead: "leads", contact: "contacts", company: "companies", deal: "deals", task: "tasks", note: "activities", product: "products" };
    for (const [object, table] of Object.entries(tables) as [ApiObject, string][]) {
      for (const field of API_READ_FIELDS[object]) {
        // the first declaration of the field in the file's row types (a coarse check: number, boolean, string, array or Json)
        const decl = new RegExp(`\\n\\s+${field}: ([^;\\n]+);`).exec(types)?.[1];
        if (!decl) continue;
        const type = fieldType(field);
        const want =
          type === "integer" ? /^number/ : type === "boolean" ? /^boolean/ : type === "uuid[]" ? /^string\[\]/ : type === "object" ? /^Json/ : /^string/;
        expect(decl, `${table}.${field}`).toMatch(want);
      }
    }
  });

  it("lists the allowed values of every closed list, equal to the database's rules (owner (647) ב)", () => {
    // every migration in name order: the last statement that states a rule is the one in force
    const sql = readdirSync(join(ROOT, "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => read(`supabase/migrations/${f}`))
      .join("\n");
    const quoted = (text: string | undefined) => [...(text ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    const last = (re: RegExp) => {
      const all = [...sql.matchAll(re)];
      expect(all.length, String(re)).toBeGreaterThan(0);
      return all[all.length - 1][1];
    };
    const enumOf = (type: string) => {
      expect(sql).not.toMatch(new RegExp(`alter type public\\.${type} add value`));
      return quoted(last(new RegExp(`create type public\\.${type} as enum \\(([^)]*)\\)`, "g")));
    };
    // every constraint that states the list (leads and contacts both) must give the same values
    const everyOne = (re: RegExp, tables: string[]) => {
      const all = [...sql.matchAll(re)].map((m) => ({ table: m[1], values: quoted(m[2]) }));
      expect(all.map((m) => m.table).sort(), String(re)).toEqual(expect.arrayContaining(tables));
      for (const m of all) expect(m.values, `${m.table}: ${String(re)}`).toEqual(all[0].values);
      return all[0].values;
    };
    const channels = everyOne(/alter table public\.(\w+)[^;]*?check \(preferred_channel in \(([^)]*)\)\)/g, ["contacts", "leads"]);
    const locales = everyOne(/alter table public\.(\w+)[^;]*?check \(preferred_locale in \(([^)]*)\)\)/g, ["contacts", "leads"]);
    const genders = everyOne(/alter table public\.(\w+)[^;]*?check \(gender in \(([^)]*)\)\)/g, ["contacts", "leads"]);
    // every currency rule is ILS only
    const currencies = [...new Set([...sql.matchAll(/check \(currency = '([A-Z]{3})'\)/g)].map((m) => m[1]))];
    expect(sql).not.toMatch(/check \(currency in /);
    const terms = [...quoted(last(/when payment_terms = ('[a-z]+') then payment_days is null/g)), ...quoted(last(/when payment_terms in (\([^)]*\)) then payment_days is not null/g))];
    // a task's type: the automation step's closed list (the column has no constraint; the app and the steps keep to it)
    const taskTypes = quoted(last(/\(v_value #>> '\{\}'\) not in (\('todo'[^)]*\))/g));
    const expected: Record<ApiObject, Record<string, string[]>> = {
      lead: { currency: currencies, preferred_channel: channels, preferred_locale: locales, gender: genders },
      contact: { preferred_channel: channels, preferred_locale: locales, gender: genders },
      company: { payment_terms: terms },
      deal: {
        currency: currencies,
        status: enumOf("stage_kind"),
        billing_kind: quoted(last(/deals_billing_kind check \(billing_kind in \(([^)]*)\)\)/g)),
      },
      task: { task_type: taskTypes, status: enumOf("task_status") },
      note: {},
      product: {
        currency: currencies,
        kind: quoted(last(/products_kind_check\s+check \(kind in \(([^)]*)\)\)/g)),
        vat_kind: quoted(last(/check \(vat_kind in \(([^)]*)\)\)/g)),
        billing: quoted(last(/billing\s+text not null default 'one_time' check \(billing in \(([^)]*)\)\)/g)),
        punch_validity_unit: quoted(last(/punch_validity_unit in \(([^)]*)\)\)/g)),
      },
    };
    for (const object of Object.values(API_OBJECT_PATHS) as ApiObject[]) {
      const lists = Object.fromEntries(Object.entries(API_CLOSED_LISTS[object]).map(([field, values]) => [field, [...values]]));
      expect(lists, object).toEqual(expected[object]);
      const name = object.charAt(0).toUpperCase() + object.slice(1);
      for (const [field, values] of Object.entries(expected[object])) {
        expect(API_READ_FIELDS[object], `${object}.${field}`).toContain(field);
        expect(schema(name).properties?.[field].enum, `${object}.${field}`).toEqual(values);
        if (API_WRITE_FIELDS[object].includes(field)) expect(schema(`${name}Create`).properties?.[field].enum).toEqual(values);
        // the made-up examples keep to the list
        expect(values, `${object}.${field} sample`).toContain(sampleRecord(object)[field]);
      }
    }
  });

  it("documents the webhooks: every event, the body with data.source and api_key_id, the rules (owner (650) א)", () => {
    expect(Object.keys(doc.webhooks)).toEqual([...WEBHOOK_EVENTS, AUTOMATION_STEP_EVENT]);
    const event = doc.components.schemas.WebhookEvent as { properties: Record<string, { enum?: string[]; properties?: Record<string, { enum?: string[] }> }> };
    expect(event.properties.type.enum).toEqual([...WEBHOOK_EVENTS, AUTOMATION_STEP_EVENT, "webhook.test"]);
    expect(event.properties.data.properties?.source.enum).toEqual([...WEBHOOK_SOURCES]);
    expect(Object.keys(event.properties.data.properties ?? {})).toEqual(["object", "id", "source", "api_key_id", "automation_id", "run_id"]);
    expect(webhookFacts()).toMatchObject({ pendingMax: 10_000, logDays: 90, ports: [443, 8443] });
  });

  it("holds no key, secret or real address", () => {
    const text = JSON.stringify(doc);
    expect(text).not.toMatch(/mxz_live_[A-Za-z0-9_-]{20,}/);
    expect(text).not.toMatch(/sb_secret_|service_role|eyJ[A-Za-z0-9_-]{10,}/);
    for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+)/g)) expect(m[1]).toBe("example.com");
    expect(text).not.toMatch(/mexuzsystem\.com|supabase\.co/);
  });

  it("is served at /developers/openapi.json, the same JSON, cached", async () => {
    const response = openApiRoute();
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toContain("public");
    expect(JSON.parse(await response.text())).toEqual(JSON.parse(JSON.stringify(doc)));
    const code = read("src/app/developers/openapi.json/route.ts") + read("src/features/developers/openapi.ts") + read("src/app/developers/page.tsx");
    expect(code).not.toMatch(/supabase|\.rpc\(|\.from\(/);
  });
});
