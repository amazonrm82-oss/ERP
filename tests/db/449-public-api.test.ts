import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: Record<string, unknown> & { data?: unknown; error?: { code: string; hint?: string } }; headers: Record<string, string> };
type Row = Record<string, unknown> & { id: string };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * API-02 (leads, contacts), API-03, API-05 (migration public_api; owner (633) א, (634) א, (635) א, (639) א, (640) ב): one
 * service_role definer per action checks the key (its SHA-256), the plan, the rate limits and the Idempotency-Key, then works
 * AS THE KEY'S MEMBER: the inner functions are definers owned by the role authenticated, run with the member's claims, so the
 * member's own RLS policies, column grants and person-only triggers decide. The main proof: for every kind of member the API
 * lists exactly the live records that member selects under RLS, and keeps doing so when the key narrows.
 */
describe("public API, first slice (API-02 leads and contacts, API-03, API-05)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, m3: U, viewer: U, roleMember: U, piped: U, sharee: U, deputy: U, outsider: U;
  let org: string, orgB: string;
  let teamT: string, teamU: string;
  const tokens = new Map<string, string>();

  /** A key straight into the tables (API-01 makes keys only for owners and admins; a key keeps working when its member's role narrows). */
  const makeKey = async (user: U, opts: { readOnly?: boolean; objects?: string[]; target?: string; expires?: string | null } = {}) => {
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const id = await asAdmin(async (q) => {
      const k = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, expires_at, created_by) values ($1, $2, 'test', $3, $4, $5, $6, $2) returning id",
        [opts.target ?? org, user.id, token.slice(0, 13), opts.readOnly ?? false, opts.objects ?? ["lead", "contact"], opts.expires ?? null],
      )).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, opts.target ?? org, sha(token)]);
      return k;
    });
    return { id, token };
  };
  const call = (fn: string, args: unknown[]) =>
    asService(async (q) => {
      const ph = args.map((_, i) => `$${i + 1}`).join(", ");
      return (await q<{ r: Answer }>(`select public.${fn}(${ph}) as r`, args)).rows[0].r;
    });
  const list = (token: string, object: string, params: Record<string, unknown> = {}) => call("api_list", [sha(token), object, JSON.stringify(params)]);
  const get = (token: string, object: string, id: string) => call("api_get", [sha(token), object, id]);
  const create = (token: string, object: string, body: unknown, idem: string | null = null) => call("api_create", [sha(token), object, JSON.stringify(body), idem]);
  const update = (token: string, object: string, id: string, body: unknown, idem: string | null = null) => call("api_update", [sha(token), object, id, JSON.stringify(body), idem]);
  const remove = (token: string, object: string, id: string, idem: string | null = null) => call("api_delete", [sha(token), object, id, idem]);
  const upsert = (token: string, object: string, body: unknown, idem: string | null = null) => call("api_upsert", [sha(token), object, JSON.stringify(body), idem]);
  const limits = (minute: number | null, day: number | null, target = org) =>
    asAdmin((q) => q("update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('max_api_requests_per_minute', $2::int, 'max_api_requests_per_day', $3::int) where organization_id = $1", [target, minute, day]));
  const resetCounters = () => asAdmin(async (q) => {
    await q("update app.api_rate_minutes set used = 0");
    await q("update app.api_rate_days set used = 0");
  });

  /** Every id the API lists for a token, page by page (small pages, so the cursor is exercised). */
  const apiIds = async (token: string, object: string): Promise<string[]> => {
    const out: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const a: Answer = await list(token, object, { limit: 4, sort: i % 2 === 0 ? "-created_at" : "-created_at", ...(cursor ? { cursor } : {}) });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      const body = a.body as { data: Row[]; next_cursor: string | null; has_more: boolean };
      out.push(...body.data.map((r) => r.id));
      if (!body.has_more) break;
      cursor = body.next_cursor;
    }
    return out.sort();
  };
  const rlsIds = (user: U, table: string) =>
    asUser(user.id, async (q) =>
      (await q<{ id: string }>(`select id from public.${table} where organization_id = $1 and deleted_at is null`, [org])).rows.map((r) => r.id).sort());

  beforeAll(async () => {
    owner = await createUser("api-owner");
    org = await createOrg(owner.id, "עסק API");
    admin = await addMember(org, owner.id, "admin", "api-admin");
    manager = await addMember(org, owner.id, "manager", "api-manager");
    m1 = await addMember(org, owner.id, "member", "api-m1");
    m2 = await addMember(org, owner.id, "member", "api-m2");
    m3 = await addMember(org, owner.id, "member", "api-m3");
    viewer = await addMember(org, owner.id, "viewer", "api-viewer");
    roleMember = await addMember(org, owner.id, "member", "api-role");
    piped = await addMember(org, owner.id, "member", "api-piped");
    sharee = await addMember(org, owner.id, "member", "api-sharee");
    deputy = await addMember(org, owner.id, "member", "api-deputy");
    outsider = await createUser("api-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    const status = await defaultLeadStatus(org);
    const pipe = await defaultPipeline(org);
    await asAdmin(async (q) => {
      for (const o of [org, orgB]) {
        await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true, \"custom_roles\": true, \"record_sharing\": true}' where organization_id = $1", [o]);
      }
      await q("update public.organizations set record_visibility = 'team' where id = $1", [org]);
      const team = async (name: string) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, $2) returning id", [org, name])).rows[0].id;
      teamT = await team("T");
      teamU = await team("U");
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, teamT, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [org, teamT, m1.id, viewer.id, roleMember.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [org, teamU, m2.id, m3.id, piped.id]);
      // leads and contacts spread over owners and teams (inserted as the server)
      const owners = [owner, admin, manager, m1, m2, m3, viewer, roleMember, piped, null];
      let n = 0;
      for (const o of owners) {
        for (const t of [teamT, teamU, null]) {
          n++;
          await q("insert into public.leads (organization_id, status_id, full_name, owner_id, team_id, phone) values ($1, $2, $3, $4, $5, $6)",
            [org, status, `ליד ${n}`, o?.id ?? null, t, `05${String(20000000 + n)}`]);
          await q("insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, $2, $3, $4)",
            [org, `איש ${n}`, o?.id ?? null, t]);
        }
      }
      // a binned lead the API never lists
      await q("insert into public.leads (organization_id, status_id, full_name, owner_id, deleted_at) values ($1, $2, 'בפח', $3, now())", [org, status, m1.id]);
      // the other business's records
      const statusB = (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and is_default", [orgB])).rows[0].id;
      await q("insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד של עסק אחר', $3)", [orgB, statusB, outsider.id]);
      // PRM-04: a pipeline rule naming the member role (deals only: leads and contacts unchanged)
      await q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'view')", [org, pipe.pipelineId, piped.id]);
    });
    // PRM-03: a member who sees only their own leads and no contacts of others
    const role = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'רק שלי', 'member', $2, '{}') returning id",
      [org, JSON.stringify({ lead: { view: "own", edit: "own" }, contact: { view: "own", edit: "own" } })])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, roleMember.id, role]));
    // REC-12: one lead of team T shared with a member of team U
    const sharedLead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and team_id = $2 and owner_id = $3", [org, teamT, m1.id])).rows[0].id);
    await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, sharedLead, sharee.id]));
    // HEB-08: m1 is away today and the deputy stands in (their unanswered open leads become readable)
    await asAdmin((q) => q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on, kind, deputy_id) values ($1, $2, current_date - 1, current_date + 3, 'vacation', $3)", [org, m1.id, deputy.id]));

    for (const u of [owner, admin, manager, m1, m2, m3, viewer, roleMember, piped, sharee, deputy]) {
      tokens.set(u.id, (await makeKey(u)).token);
    }
    await limits(null, null);
  });

  it("lists exactly what each member selects under RLS, for every kind of member, leads and contacts", async () => {
    for (const u of [owner, admin, manager, m1, m2, m3, viewer, roleMember, piped, sharee, deputy]) {
      for (const [object, table] of [["lead", "leads"], ["contact", "contacts"]]) {
        const api = await apiIds(tokens.get(u.id) as string, object);
        const rls = await rlsIds(u, table);
        expect(api, `${u.email} ${object}`).toEqual(rls);
      }
    }
    // the cases really differ (team visibility, own-only role, the share, the deputy)
    const sizes = await Promise.all([owner, m1, m2, roleMember, sharee, deputy].map(async (u) => (await rlsIds(u, "leads")).length));
    expect(new Set(sizes).size).toBeGreaterThan(3);
    // the share recipient is in no team: the shared lead is all they read
    expect((await rlsIds(sharee, "leads")).length).toBe(1);
    // nothing of the other business, nothing in the bin
    const all = await apiIds(tokens.get(owner.id) as string, "lead");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where id = any($1) and (organization_id <> $2 or deleted_at is not null)", [all, org]))).toBe(0);
  });

  it("a narrowing key lists the same set; an object outside the key is refused", async () => {
    for (const u of [manager, m1, roleMember]) {
      const ro = await makeKey(u, { readOnly: true, objects: ["contact", "lead"] });
      expect(await apiIds(ro.token, "lead")).toEqual(await rlsIds(u, "leads"));
      const onlyContacts = await makeKey(u, { readOnly: true, objects: ["contact"] });
      expect(await apiIds(onlyContacts.token, "contact")).toEqual(await rlsIds(u, "contacts"));
      const refused = await list(onlyContacts.token, "lead");
      expect([refused.status, refused.body.error?.code]).toEqual([403, "object_not_allowed"]);
      const write = await create(ro.token, "lead", { full_name: "x" });
      expect([write.status, write.body.error?.code]).toEqual([403, "read_only_key"]);
    }
  });

  it("get: a readable record, else 404 (hidden, binned, another business, unknown object)", async () => {
    const t1 = tokens.get(m1.id) as string;
    const mine = (await rlsIds(m1, "leads"))[0];
    const a = await get(t1, "lead", mine);
    expect(a.status).toBe(200);
    expect(Object.keys(a.body.data as object).sort()).toEqual(expect.arrayContaining(["id", "full_name", "owner_id", "custom_fields", "external_id"]));
    expect(a.body.data).not.toHaveProperty("organization_id");
    const hidden = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and team_id = $2 and owner_id = $3", [org, teamU, m2.id])).rows[0].id);
    expect((await get(t1, "lead", hidden)).status).toBe(404);
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1", [orgB])).rows[0].id);
    expect((await get(t1, "lead", other)).status).toBe(404);
    const binned = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and deleted_at is not null", [org])).rows[0].id);
    expect((await get(tokens.get(owner.id) as string, "lead", binned)).status).toBe(404);
    const unknown = await list(t1, "deal");
    expect([unknown.status, unknown.body.error?.code]).toEqual([404, "unknown_object"]);
  });

  it("create runs as the member: owner, created_by, audit actor and the key on the audit entry", async () => {
    const key = await makeKey(m1);
    const a = await create(key.token, "lead", { full_name: "ליד מה-API", phone: "050-1234567", team_id: teamT, custom_fields: {} });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const id = (a.body.data as Row).id;
    expect(a.body.data).toMatchObject({ owner_id: m1.id, full_name: "ליד מה-API", phone_e164: "+972501234567" });
    const row = await asAdmin(async (q) => (await q("select created_by, updated_by, owner_id, status_id from public.leads where id = $1", [id])).rows[0]);
    expect(row).toMatchObject({ created_by: m1.id, owner_id: m1.id, status_id: await defaultLeadStatus(org) });
    const audit = await asAdmin(async (q) => (await q<{ actor_id: string; changes: { api?: { key_id: string } } }>(
      "select actor_id, changes from public.audit_log where organization_id = $1 and entity_id = $2 and action = 'insert'", [org, id])).rows);
    expect(audit.length).toBe(1);
    expect(audit[0].actor_id).toBe(m1.id);
    expect(audit[0].changes.api?.key_id).toBe(key.id);
    // a member cannot create a record owned by someone else in another team (the insert policy decides)
    const refused = await create(key.token, "lead", { full_name: "של אחר", owner_id: m2.id, team_id: teamU });
    expect([refused.status, refused.body.error?.code]).toEqual([403, "forbidden"]);
    // unknown and server-only fields
    for (const body of [{ full_name: "x", score: 5 }, { full_name: "x", organization_id: orgB }, { full_name: "x", created_by: m2.id }]) {
      const r = await create(key.token, "lead", body);
      expect([r.status, r.body.error?.code]).toEqual([422, "unknown_field"]);
    }
    // the custom field checks of a person's write apply (unknown key)
    const cf = await create(key.token, "lead", { full_name: "x", custom_fields: { nope: 1 } });
    expect([cf.status, cf.body.error?.code, cf.body.error?.hint]).toEqual([422, "rule_violation", "custom_field:invalid"]);
    // a contact too
    const c = await create(key.token, "contact", { first_name: "דנה", last_name: "לוי", email: " Dana@Example.test " });
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ owner_id: m1.id, email: "dana@example.test" });
  });

  it("update and delete follow the member's edit and bin rules", async () => {
    const t1 = tokens.get(m1.id) as string;
    const own = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null limit 1", [org, m1.id, teamT])).rows[0].id);
    const u = await update(t1, "lead", own, { job_title: "מנהלת", custom_fields: {} });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body).toMatchObject({ result: "updated", data: { job_title: "מנהלת" } });
    expect(await asAdmin(async (q) => (await q("select updated_by from public.leads where id = $1", [own])).rows[0].updated_by)).toBe(m1.id);
    // readable (same team) but not editable: 403; not readable: 404
    const teammates = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and owner_id = $2 and team_id = $3", [org, manager.id, teamT])).rows[0].id);
    expect((await update(t1, "lead", teammates, { job_title: "x" })).status).toBe(403);
    const hidden = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and owner_id = $2 and team_id = $3", [org, m2.id, teamU])).rows[0].id);
    expect((await update(t1, "lead", hidden, { job_title: "x" })).status).toBe(404);
    // a member never moves a record to the bin (guard_soft_delete); a manager does, for the team's records
    const d = await remove(t1, "lead", own);
    expect([d.status, d.body.error?.code]).toEqual([403, "forbidden"]);
    const dm = await remove(tokens.get(manager.id) as string, "lead", teammates);
    expect(dm.status).toBe(200);
    expect(dm.body).toMatchObject({ result: "deleted", data: { id: teammates, in_recycle_bin: true } });
    expect(await asAdmin(async (q) => (await q("select deleted_at is not null as b from public.leads where id = $1", [teammates])).rows[0].b)).toBe(true);
    expect((await get(tokens.get(manager.id) as string, "lead", teammates)).status).toBe(404);
    // a viewer's key reads but never writes
    const v = await update(tokens.get(viewer.id) as string, "lead", own, { job_title: "x" });
    expect([v.status, v.body.error?.code]).toEqual([403, "forbidden"]);
    // the custom role's own-only edit: a record of the team is refused
    const r = await update(tokens.get(roleMember.id) as string, "lead", own, { job_title: "x" });
    expect(r.status).toBe(404);
  });

  it("upsert by external_id, phone or email among what the member reads; two matches = 409", async () => {
    const key = await makeKey(admin);
    const first = await upsert(key.token, "contact", { external_id: "crm-77", first_name: "יוסי" });
    expect([first.status, first.body.result]).toEqual([201, "created"]);
    const again = await upsert(key.token, "contact", { external_id: "crm-77", first_name: "יוסף" });
    expect([again.status, again.body.result]).toEqual([200, "updated"]);
    expect((again.body.data as Row).id).toBe((first.body.data as Row).id);
    expect(again.body.data).toMatchObject({ first_name: "יוסף", external_id: "crm-77" });
    // the same external_id on create = 409
    const dup = await create(key.token, "contact", { external_id: "crm-77", first_name: "אחר" });
    expect([dup.status, dup.body.error?.code]).toEqual([409, "duplicate_external_id"]);
    // by phone (normalized) and by email
    const p1 = await upsert(key.token, "lead", { phone: "+972-54-9999001", full_name: "טלפון" });
    expect(p1.status).toBe(201);
    const p2 = await upsert(key.token, "lead", { phone: "054-9999001", full_name: "טלפון 2", match_on: "phone" });
    expect([p2.status, (p2.body.data as Row).id]).toEqual([200, (p1.body.data as Row).id]);
    await create(key.token, "lead", { full_name: "כפול א", email: "twice@example.test" });
    await create(key.token, "lead", { full_name: "כפול ב", email: "twice@example.test" });
    const amb = await upsert(key.token, "lead", { email: "TWICE@example.test", match_on: "email" });
    expect([amb.status, amb.body.error?.code]).toEqual([409, "ambiguous_match"]);
    const none = await upsert(key.token, "lead", { full_name: "בלי מפתח" });
    expect([none.status, none.body.error?.code]).toEqual([422, "match_missing"]);
    // a record the member does not read is not matched (a new one is made)
    const hiddenPhone = await asAdmin(async (q) => (await q<{ phone: string }>("select phone from public.leads where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null", [org, owner.id, teamT])).rows[0].phone);
    const m3key = await makeKey(m3);
    expect(await rlsIds(m3, "leads")).not.toContain(await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where phone = $1", [hiddenPhone])).rows[0].id));
    const fresh = await upsert(m3key.token, "lead", { phone: hiddenPhone, full_name: "חדש" });
    expect(fresh.status).toBe(201);
  });

  it("Idempotency-Key: a replay answers the stored result once; another body with the same key = 409", async () => {
    const key = await makeKey(admin);
    const a = await create(key.token, "lead", { full_name: "פעם אחת" }, "order-1");
    const b = await create(key.token, "lead", { full_name: "פעם אחת" }, "order-1");
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(b.headers["Idempotent-Replayed"]).toBe("true");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'פעם אחת'", [org]))).toBe(1);
    const c = await create(key.token, "lead", { full_name: "אחרת" }, "order-1");
    expect([c.status, c.body.error?.code]).toEqual([409, "idempotency_mismatch"]);
    // a refusal is kept too; another key's same Idempotency-Key is its own
    const missing = "00000000-0000-4000-8000-000000000000";
    const bad = await update(key.token, "lead", missing, { job_title: "x" }, "order-2");
    expect(bad.status).toBe(404);
    const badAgain = await update(key.token, "lead", missing, { job_title: "x" }, "order-2");
    expect([badAgain.status, badAgain.headers["Idempotent-Replayed"]]).toEqual([404, "true"]);
    // a body refused before the work (unknown field) keeps nothing
    expect((await create(key.token, "lead", { full_name: "x", score: 1 }, "order-3")).status).toBe(422);
    const other = await makeKey(admin);
    expect((await create(other.token, "lead", { full_name: "פעם אחת" }, "order-1")).status).toBe(201);
    // after 24 hours the key is free again
    await asAdmin((q) => q("update app.api_idempotency set created_at = now() - interval '25 hours' where api_key_id = $1 and idem_key = 'order-1'", [key.id]));
    const later = await create(key.token, "lead", { full_name: "אחרת" }, "order-1");
    expect(later.status).toBe(201);
    expect(later.headers["Idempotent-Replayed"]).toBeUndefined();
    // the purge (hand-pasted file) removes rows older than 24 hours only
    await asAdmin((q) => q("update app.api_idempotency set created_at = now() - interval '25 hours' where api_key_id = $1 and idem_key = 'order-2'", [key.id]));
    const purged = await asAdmin(async (q) => (await q<{ n: number }>("select app.run_api_idempotency_purge() as n")).rows[0].n);
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.api_idempotency where api_key_id = $1", [key.id]))).toBe(1);
    const malformed = await create(key.token, "lead", { full_name: "x" }, "bad key with spaces");
    expect([malformed.status, malformed.body.error?.code]).toEqual([400, "invalid_idempotency_key"]);
  });

  it("rate limits per key and minute and per business and day: 429 with Retry-After, the remaining allowance in headers", async () => {
    const key = await makeKey(admin);
    await resetCounters();
    await limits(3, 5);
    try {
      const seen: Answer[] = [];
      for (let i = 0; i < 4; i++) seen.push(await list(key.token, "lead", { limit: 1 }));
      expect(seen.map((a) => a.status)).toEqual([200, 200, 200, 429]);
      expect(seen[0].headers).toMatchObject({ "X-RateLimit-Limit": "3", "X-RateLimit-Remaining": "2", "X-RateLimit-Limit-Day": "5", "X-RateLimit-Remaining-Day": "4" });
      expect(seen[2].headers["X-RateLimit-Remaining"]).toBe("0");
      expect(seen[3].body.error?.code).toBe("rate_limited");
      expect(Number(seen[3].headers["Retry-After"])).toBeGreaterThanOrEqual(1);
      expect(Number(seen[3].headers["Retry-After"])).toBeLessThanOrEqual(60);
      // another key of the business has its own minute but shares the day
      const other = await makeKey(owner);
      expect((await list(other.token, "lead", { limit: 1 })).status).toBe(200);
      expect((await list(other.token, "lead", { limit: 1 })).status).toBe(200);
      const dayOver = await list(other.token, "lead", { limit: 1 });
      expect([dayOver.status, dayOver.headers["X-RateLimit-Remaining-Day"]]).toEqual([429, "0"]);
      expect(Number(dayOver.headers["Retry-After"])).toBeGreaterThan(0);
      // a new minute frees the key's minute; a new day frees the business
      await asAdmin((q) => q("update app.api_rate_minutes set minute_start = minute_start - interval '1 minute' where api_key_id = $1", [key.id]));
      expect((await list(key.token, "lead", { limit: 1 })).status).toBe(429);
      await asAdmin((q) => q("update app.api_rate_days set day = day - 1 where organization_id = $1", [org]));
      expect((await list(key.token, "lead", { limit: 1 })).status).toBe(200);
      // the plan's values: pro 60 / 10,000, business 300 / 100,000, personal and basic 0
      const plans = await asAdmin(async (q) => Object.fromEntries((await q<{ key: string; m: number; d: number }>(
        "select key, (limits ->> 'max_api_requests_per_minute')::int as m, (limits ->> 'max_api_requests_per_day')::int as d from public.plans where key in ('personal', 'basic', 'pro', 'business')")).rows.map((r) => [r.key, [r.m, r.d]])));
      expect(plans).toEqual({ personal: [0, 0], basic: [0, 0], pro: [60, 10000], business: [300, 100000] });
    } finally {
      await limits(null, null);
      await resetCounters();
    }
  });

  it("the key check: unknown, revoked, expired, suspended member, deleted business = 401; no plan = 403; read-only business refuses writes", async () => {
    const unknown = await list(`mxz_live_${"a".repeat(43)}`, "lead");
    expect([unknown.status, unknown.body.error?.code]).toEqual([401, "unauthorized"]);
    expect((await asService(async (q) => (await q<{ r: Answer }>("select public.api_list('not-a-hash', 'lead') as r")).rows[0].r)).status).toBe(401);

    const revoked = await makeKey(admin);
    await asAdmin((q) => q("update public.api_keys set revoked_at = now(), revoked_reason = 'manual' where id = $1", [revoked.id]));
    expect((await list(revoked.token, "lead")).status).toBe(401);

    const expiring = await makeKey(admin, { expires: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await list(expiring.token, "lead")).status).toBe(200);
    await asAdmin((q) => q("alter table public.api_keys disable trigger api_keys_guard"));
    try {
      await asAdmin((q) => q("update public.api_keys set expires_at = now() - interval '1 second' where id = $1", [expiring.id]));
    } finally {
      await asAdmin((q) => q("alter table public.api_keys enable trigger api_keys_guard"));
    }
    expect((await list(expiring.token, "lead")).status).toBe(401);

    // last_used_at: written, at most once a minute
    const used = await makeKey(m3);
    await list(used.token, "lead", { limit: 1 });
    const first = await asAdmin(async (q) => (await q<{ t: Date }>("select last_used_at as t from public.api_keys where id = $1", [used.id])).rows[0].t);
    expect(first).not.toBeNull();
    await list(used.token, "lead", { limit: 1 });
    const second = await asAdmin(async (q) => (await q<{ t: Date }>("select last_used_at as t from public.api_keys where id = $1", [used.id])).rows[0].t);
    expect(second).toEqual(first);

    // a suspended member's key stops at once (also when the revoke trigger is bypassed: the check reads the membership)
    const leaving = await addMember(org, owner.id, "member", "api-leaving");
    const leavingKey = await makeKey(leaving);
    expect((await list(leavingKey.token, "lead")).status).toBe(200);
    await asAdmin((q) => q("alter table public.memberships disable trigger memberships_api_keys_off"));
    try {
      await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, leaving.id]));
    } finally {
      await asAdmin((q) => q("alter table public.memberships enable trigger memberships_api_keys_off"));
    }
    expect((await list(leavingKey.token, "lead")).status).toBe(401);

    // no api_access in the plan
    const bKey = await makeKey(outsider, { target: orgB });
    expect((await list(bKey.token, "lead")).status).toBe(200);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"api_access\": false}' where organization_id = $1", [orgB]));
    const noPlan = await list(bKey.token, "lead");
    expect([noPlan.status, noPlan.body.error?.code]).toEqual([403, "plan_without_api"]);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"api_access\": true}' where organization_id = $1", [orgB]));
    // another business's key never reaches this business's records
    const bList = (await list(bKey.token, "lead")).body.data as Row[];
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where id = any($1) and organization_id <> $2", [bList.map((r) => r.id), orgB]))).toBe(0);

    // read-only business: reads go on, writes are refused
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [orgB]));
    try {
      expect((await list(bKey.token, "lead")).status).toBe(200);
      const w = await create(bKey.token, "lead", { full_name: "x" });
      expect([w.status, w.body.error?.code]).toEqual([403, "business_read_only"]);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'trial' where id = $1", [orgB]));
    }
    // deleted business
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [orgB]));
    try {
      expect((await list(bKey.token, "lead")).status).toBe(401);
    } finally {
      await asAdmin((q) => q("update public.organizations set deleted_at = null where id = $1", [orgB]));
    }
  });

  it("list parameters: filters, sort, cursor and bad input", async () => {
    const t = tokens.get(owner.id) as string;
    const byOwner = await list(t, "lead", { filters: { owner_id: m2.id }, limit: 100 });
    const rows = (byOwner.body as { data: Row[] }).data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.owner_id === m2.id)).toBe(true);
    const asc = (await list(t, "contact", { sort: "created_at", limit: 100 })).body as { data: Row[] };
    const times = asc.data.map((r) => String(r.created_at));
    expect([...times].sort()).toEqual(times);
    for (const [params, code] of [
      [{ limit: 101 }, "invalid_limit"],
      [{ sort: "full_name" }, "invalid_sort"],
      [{ filters: { score: 1 } }, "invalid_filter"],
      [{ cursor: "garbage" }, "invalid_cursor"],
    ] as const) {
      const a = await list(t, "lead", params);
      expect([a.status, a.body.error?.code]).toEqual([400, code]);
    }
    // a cursor of one sort is not taken by another
    const page = (await list(t, "lead", { limit: 2 })).body as { next_cursor: string };
    const wrong = await list(t, "lead", { limit: 2, sort: "updated_at", cursor: page.next_cursor });
    expect(wrong.status).toBe(400);
  });

  it("grants: the six public functions for the service role only; the inner ones for postgres only, owned by authenticated", async () => {
    const rows = await asAdmin(async (q) => (await q<{ fn: string; anon: boolean; auth: boolean; svc: boolean; owner: string; definer: boolean }>(`
      select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as auth,
             has_function_privilege('service_role', p.oid, 'execute') as svc
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('api_list', 'api_get', 'api_create', 'api_update', 'api_delete', 'api_upsert'))
          or (n.nspname = 'app' and p.proname like 'api\\_%')
       order by 1`)).rows);
    for (const r of rows) {
      expect([r.fn, r.anon, r.auth]).toEqual([r.fn, false, false]);
      if (r.fn.startsWith("api_")) expect([r.fn, r.svc, r.definer, r.owner]).toEqual([r.fn, true, true, "postgres"]);
      else if (/^app\.api_as_/.test(r.fn)) expect([r.fn, r.svc, r.definer, r.owner]).toEqual([r.fn, false, true, "authenticated"]);
      else expect([r.fn, r.svc, r.owner]).toEqual([r.fn, false, "postgres"]);
    }
    expect(rows.filter((r) => r.fn.startsWith("api_")).length).toBe(6);
    expect(rows.filter((r) => /^app\.api_as_/.test(r.fn)).length).toBe(3);
    // a signed-in person cannot call them, nor the inner ones
    expect((await pgError(asUser(owner.id, (q) => q("select public.api_list($1, 'lead')", [sha(tokens.get(owner.id) as string)])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select app.api_as_get($1, 'leads', gen_random_uuid(), '{id}')", [org])))).code).toBe("42501");
    expect((await pgError(asService((q) => q("select app.api_as_get($1, 'leads', gen_random_uuid(), '{id}')", [org])))).code).toBe("42501");
    // the service role's claims come back after a call
    const claims = await asService(async (q) => {
      await q("select public.api_list($1, 'lead')", [sha(tokens.get(owner.id) as string)]);
      return (await q<{ c: string }>("select current_setting('request.jwt.claims', true) as c")).rows[0].c;
    });
    expect(JSON.parse(claims)).toEqual({ role: "service_role" });
  });

  it("the reviewed bodies (md5 of prosrc): a change needs a fresh independent review", async () => {
    // API-02 first slice (migration 20261006021450_public_api.sql), reviewed by: pending (lane worker's build)
    const REVIEWED: Record<string, string> = API_BODY_MD5;
    const got = await asAdmin(async (q) => Object.fromEntries((await q<{ fn: string; md5: string }>(`
      select n.nspname || '.' || p.proname as fn, md5(p.prosrc) as md5
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname || '.' || p.proname = any($1)`, [Object.keys(REVIEWED)])).rows.map((r) => [r.fn, r.md5])));
    expect(got).toEqual(REVIEWED);
  });
});

const API_BODY_MD5: Record<string, string> = {
    "app.api_as_get": "cbaf8f050d5b377cbe962840c06b6a29",
    "app.api_as_list": "621dbed79472690f8258de660245c0b2",
    "app.api_as_write": "0b561cfb99d1f9ed9fafbd17867cdc92",
    "app.api_call": "94e35a714abf09eff19ebb07005c1bbf",
    "app.api_error": "fa1678019b992bb980cdb0fcc94b965a",
    "app.api_filter_fields": "e95eef841e79ce89ec15399e318dbedf",
    "app.api_key_take": "937606d642f10f7c0816214f690c2832",
    "app.api_objects": "08a582270e1d25424f690cfe504cfcd8",
    "app.api_rate_take": "5bd6fb008d9f56ef9e5f84a96d01b031",
    "app.api_read_fields": "b0465cb6db70e34d8fece887ea478cc2",
    "app.api_table": "7f19bc9944abe1e725998711a124f394",
    "app.api_write_fields": "750a92be929ed7c002894bae030668a0",
    "app.audit_log_api": "e7aa1ed3490ffba104f657ae58cf347c",
    "public.api_create": "7d5da7e2ace35654f4fe8a87a103d1c9",
    "public.api_delete": "cf7e4709ee2e937a48b587a32dda3f62",
    "public.api_get": "1fad62edf09feb2c538c5890688a2b93",
    "public.api_list": "e138fb36e9ee9d78e380c080d6cb8d2b",
    "public.api_update": "8e669a707f48f28f55db930ddd08daff",
    "public.api_upsert": "20bbd8ec2f62a3c3167bea140e38abe9",
};
