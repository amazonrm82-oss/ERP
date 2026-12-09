import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, defaultLeadStatus, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: { data?: unknown; error?: { code: string } }; headers?: Record<string, string> };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * ANS-659 (owner (659) ג, RVW-171; migrations _api_sensitive_mode.sql and _api_sensitive_mode_validate.sql): in a business in
 * sensitive information mode (PRV-05) (1) every API list and get writes the view log (record_views kind api, counts only,
 * under the hourly cap) and so shows in the personal-data access log; (2) turning the mode on revokes every live key and
 * tells the keys' members; (3) a key is made only from a session at aal2.
 */
describe("the public API in sensitive information mode (ANS-659)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, orgB: string;
  const leads: string[] = [];

  /** A key straight into the tables, as test 449 does (a key keeps the member's own rights). */
  const makeKey = async (user: U, target = org, readOnly = true) => {
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const id = await asAdmin(async (q) => {
      const k = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, $5, $4, $2) returning id",
        [target, user.id, token.slice(0, 13), ["lead", "contact", "task"], readOnly],
      )).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, target, sha(token)]);
      return k;
    });
    return { id, token };
  };
  const list = (token: string, object: string, params: Record<string, unknown> = {}, cap: number | null = null) =>
    asService(async (q) => {
      if (cap !== null) await q("select set_config('app.record_view_hour_cap', $1, true)", [String(cap)]);
      return (await q<{ r: Answer }>("select public.api_list($1, $2, $3) as r", [sha(token), object, JSON.stringify(params)])).rows[0].r;
    });
  const get = (token: string, object: string, id: string) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.api_get($1, $2, $3) as r", [sha(token), object, id])).rows[0].r);
  /** A write through the API (create, update, upsert, delete), with an optional Idempotency-Key and settings set first. */
  const write = (fn: string, token: string, args: unknown[], idem: string | null = null, cap: string | null = null) =>
    asService(async (q) => {
      if (cap !== null) await q("select set_config('app.record_view_hour_cap', $1, true)", [cap]);
      const all = [sha(token), ...args, idem];
      const ph = all.map((_, i) => `$${i + 1}`).join(", ");
      return (await q<{ r: Answer & { body: { data?: { id: string }; result?: string } } }>(`select public.${fn}(${ph}) as r`, all)).rows[0].r;
    });
  const views = (user: U) =>
    asAdmin(async (q) => (await q<{ kind: string; entity_type: string | null; entity_id: string | null; views: number }>(
      "select kind, entity_type, entity_id, views from public.record_views where organization_id = $1 and user_id = $2 and hour = date_trunc('hour', now(), 'UTC') order by kind, entity_id",
      [org, user.id])).rows);
  const clearViews = () => asAdmin((q) => q("update public.record_views set hour = hour - interval '1 day' where organization_id = $1", [org]));
  const setMode = (on: boolean) =>
    asMfaUser(owner.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.sensitive_mode_set($1, $2) as r", [org, on])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("asm-owner");
    org = await createOrg(owner.id, "עסק רגיש");
    member = await addMember(org, owner.id, "member", "asm-member");
    outsider = await createUser("asm-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    for (const o of [org, orgB]) {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}'::jsonb, limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_api_requests_per_minute\": 1000, \"max_api_requests_per_day\": 100000}'::jsonb where organization_id = $1", [o]));
    }
    const status = await defaultLeadStatus(org);
    for (let i = 0; i < 4; i++) {
      leads.push(await asAdmin(async (q) => (await q<{ id: string }>(
        "insert into public.leads (organization_id, full_name, status_id, owner_id) values ($1, $2, $3, $4) returning id",
        [org, `ליד ${i}`, status, member.id])).rows[0].id));
    }
    leads.sort();
  });

  it("outside the mode an API read writes nothing to the view log", async () => {
    const key = await makeKey(member);
    const a = await list(key.token, "lead");
    expect(a.status).toBe(200);
    expect((a.body.data as unknown[]).length).toBe(4);
    expect(await views(member)).toEqual([]);
  });

  it("turning the mode on revokes every live key of the business and tells their members once", async () => {
    const mine = await makeKey(member);
    const ownersKey = await makeKey(owner);
    const other = await makeKey(outsider, orgB);
    const answer = await setMode(true);
    expect(answer).toMatchObject({ sensitive_mode: true, require_mfa: true });
    expect(answer.api_keys_revoked as number).toBeGreaterThanOrEqual(3);
    const rows = await asAdmin(async (q) => (await q<{ id: string; revoked_reason: string | null; revoked_by: string | null }>(
      "select id, revoked_reason, revoked_by from public.api_keys where id = any($1)", [[mine.id, ownersKey.id, other.id]])).rows);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[mine.id]).toMatchObject({ revoked_reason: "sensitive_mode", revoked_by: owner.id });
    expect(byId[ownersKey.id]).toMatchObject({ revoked_reason: "sensitive_mode" });
    // another business's key is untouched
    expect(byId[other.id]).toMatchObject({ revoked_reason: null });
    // a revoked key answers 401
    expect((await list(mine.token, "lead")).status).toBe(401);
    // one notice to the member (two keys, one notice), none to the person who turned it on
    const notices = await asAdmin(async (q) => (await q<{ user_id: string; type: string; entity_type: string; entity_id: string; body: string }>(
      "select user_id, type, entity_type, entity_id, body from public.notifications where organization_id = $1 and entity_type = 'api_key'", [org])).rows);
    expect(notices.map((n) => n.user_id)).toEqual([member.id]);
    expect(notices[0]).toMatchObject({ type: "system", entity_id: org });
    expect(notices[0].body).not.toContain("mxz_live_");
    // turning it on again (already on) revokes nothing more and tells no one again
    const again = await setMode(true);
    expect(again.api_keys_revoked).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.notifications where organization_id = $1 and entity_type = 'api_key'", [org])).rows[0].n)).toBe(1);
  });

  it("while the mode is on a key is made only from a session at aal2", async () => {
    const create = (fn: typeof asUser) => fn(owner.id, async (q) => (await q<{ r: { id: string } }>(
      "select public.api_key_create($1, $2, 'מפתח', true, $3, null) as r", [org, owner.id, ["lead"]])).rows[0].r);
    expect((await pgError(create(asUser))).hint).toBe("api_key:sensitive_aal2");
    expect((await create(asMfaUser)).id).toMatch(/^[0-9a-f-]{36}$/);
    // an outsider learns nothing about the mode: the plain refusal
    const outside = await pgError(asUser(outsider.id, (q) => q("select public.api_key_create($1, $2, 'x', true, $3, null)", [org, outsider.id, ["lead"]])));
    expect(outside.code).toBe("42501");
    expect(outside.hint).toBeUndefined();
  });

  it("every API list and get writes the view log as the key's member (kind api), shown in the access log", async () => {
    await clearViews();
    const key = await makeKey(member);
    const a = await list(key.token, "lead", { limit: 2 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const first = (a.body.data as { id: string }[]).map((r) => r.id);
    expect(first.length).toBe(2);
    const gotId = first[0];
    expect((await get(key.token, "lead", gotId)).status).toBe(200);
    // a not-found get writes nothing
    expect((await get(key.token, "lead", "00000000-0000-0000-0000-000000000000")).status).toBe(404);
    // a task list (not a record of the log) writes nothing
    expect((await list(key.token, "task")).status).toBe(200);
    const rows = await views(member);
    expect(rows).toEqual(
      [...first].sort().map((id) => ({ kind: "api", entity_type: "lead", entity_id: id, views: id === gotId ? 2 : 1 })),
    );
    const log = await asMfaUser(owner.id, async (q) => (await q<{ r: { items: { kind: string; action: string; user_id: string; entity_id: string }[] } }>(
      "select public.personal_data_access_log($1, now() - interval '1 hour', now() + interval '1 minute') as r", [org])).rows[0].r);
    const apiItems = log.items.filter((i) => i.action === "api");
    expect(apiItems.map((i) => i.entity_id).sort()).toEqual([...first].sort());
    expect(apiItems.every((i) => i.kind === "view" && i.user_id === member.id)).toBe(true);
  });

  it("a create, update and upsert (a match by phone included) log the record they return; a replay logs its re-read; a delete logs nothing", async () => {
    await clearViews();
    const key = await makeKey(member, org, false);
    const made = await write("api_create", key.token, ["lead", JSON.stringify({ full_name: "חדש", phone: "054-7000111" })]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.data!.id;
    expect(await views(member)).toEqual([{ kind: "api", entity_type: "lead", entity_id: id, views: 1 }]);
    // an upsert that finds the lead by its phone returns it, so it is logged
    const found = await write("api_upsert", key.token, ["lead", JSON.stringify({ phone: "+972-54-7000111", full_name: "חדש 2", match_on: "phone" })]);
    expect(found.status, JSON.stringify(found.body)).toBeLessThan(300);
    expect(found.body.data!.id).toBe(id);
    expect(await views(member)).toEqual([{ kind: "api", entity_type: "lead", entity_id: id, views: 2 }]);
    // an update, and then its idempotent replay (which re-reads the record as the member)
    const upd = await write("api_update", key.token, ["lead", id, JSON.stringify({ full_name: "עודכן" })], "idem-659");
    expect(upd.status).toBe(200);
    const replay = await write("api_update", key.token, ["lead", id, JSON.stringify({ full_name: "עודכן" })], "idem-659");
    expect(replay.status).toBe(200);
    expect(replay.headers).toMatchObject({ "Idempotent-Replayed": "true" });
    expect(await views(member)).toEqual([{ kind: "api", entity_type: "lead", entity_id: id, views: 4 }]);
    // a delete answers only the id and the bin mark: not logged (the owner deletes; a member may not)
    const ownerKey = await makeKey(owner, org, false);
    const del = await write("api_delete", ownerKey.token, ["lead", id], "idem-659-del");
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(await views(owner)).toEqual([]);
  });

  it("when the view log cannot be written the call answers 500 and the write is rolled back", async () => {
    await clearViews();
    const key = await makeKey(member, org, false);
    // an unreadable hourly cap makes app.api_view_log raise (it reads the cap only for a record not yet logged this hour)
    const failed = await write("api_create", key.token, ["lead", JSON.stringify({ full_name: "לא יישמר", external_id: "ans659-fail" })], null, "not-a-number");
    expect(failed.status).toBe(500);
    expect((failed as unknown as { log_code: string }).log_code).toBe("view_log_failed");
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.leads where organization_id = $1 and external_id = 'ans659-fail'", [org])).rows[0].n)).toBe(0);
    expect(await views(member)).toEqual([]);
  });

  it("past the hourly cap the rest is counted on the hour's over_cap row", async () => {
    await clearViews();
    const key = await makeKey(member);
    const a = await list(key.token, "lead", {}, 3);
    expect(a.status).toBe(200);
    const listed = (a.body.data as unknown[]).length;
    expect(listed).toBeGreaterThan(3);
    const rows = await views(member);
    expect(rows.filter((r) => r.kind === "api").length).toBe(3);
    expect(rows.filter((r) => r.kind === "over_cap")).toEqual([{ kind: "over_cap", entity_type: null, entity_id: null, views: listed - 3 }]);
  });

  it("the view log keeps only the four record types and the known kinds", async () => {
    const bad = await pgError(asAdmin((q) => q(
      "insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'other', date_trunc('hour', now()))",
      [org, member.id, leads[0]])));
    expect(bad.code).toBe("23514");
    const reason = await pgError(asAdmin((q) => q("update public.api_keys set revoked_at = now(), revoked_reason = 'nope' where organization_id = $1 and revoked_at is null", [org])));
    expect(reason.code).toBe("23514");
    const valid = await asAdmin(async (q) => (await q<{ conname: string; convalidated: boolean }>(
      "select conname, convalidated from pg_constraint where conname in ('record_views_kind', 'api_keys_revoke_shape') order by 1")).rows);
    expect(valid).toEqual([{ conname: "api_keys_revoke_shape", convalidated: true }, { conname: "record_views_kind", convalidated: true }]);
  });

  it("sensitive_mode_set takes the key-making lock before the business row (api_key_create's order, so no deadlock)", async () => {
    // the body: the advisory lock comes before the row lock
    const src = await asAdmin(async (q) => (await q<{ s: string }>("select prosrc as s from pg_proc where oid = 'public.sensitive_mode_set(uuid, boolean)'::regprocedure")).rows[0].s);
    const lockAt = src.indexOf("pg_advisory_xact_lock(hashtextextended('api_keys:'");
    const rowAt = src.indexOf("for update");
    expect(lockAt).toBeGreaterThan(-1);
    expect(rowAt).toBeGreaterThan(lockAt);
    // and in practice (an off-to-on change, the case that revokes): while another session holds the key-making lock, the call
    // waits on it without holding the business row
    await setMode(false);
    let waiting: Promise<Record<string, unknown>> | null = null;
    const rowFree = await asAdmin(async (qa) => {
      await qa("select pg_advisory_xact_lock(hashtextextended('api_keys:' || $1::text, 0))", [org]);
      waiting = setMode(true);
      await new Promise((r) => setTimeout(r, 300));
      // the waiting call has not taken the business row: another session locks it at once
      return asAdmin(async (qc) => (await qc<{ id: string }>("select id from public.organizations where id = $1 for update nowait", [org])).rows.length);
    });
    expect(rowFree).toBe(1);
    // the key-making lock was released with that transaction; the waiting call then finishes
    expect((await waiting!).sensitive_mode).toBe(true);
  });

  it("app.api_view_log is reachable by no client role", async () => {
    const granted = await asAdmin(async (q) => (await q<{ r: string }>(
      "select string_agg(r, ',' order by r) as r from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r, 'app.api_view_log(uuid, uuid, text, uuid[])', 'execute')")).rows[0].r);
    expect(granted).toBeNull();
  });
});
