import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { awayFromMidnight, awayFromMinuteEnd, MIDNIGHT_WAIT_TIMEOUT_MS, MINUTE_WAIT_MS } from "./clock";
import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";
import { shareFacts } from "./share-diagnostics";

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
  /** The route's first call (M2: its own transaction): the key, the plan, the sender's 401 limit and the rate limits. */
  const take = async (token: string, ipHash: string | null = null): Promise<Answer> => {
    const r = await asService(async (q) => (await q<{ r: { ok: boolean; headers?: Record<string, string>; answer?: Answer } }>(
      "select public.api_rate_take($1, $2) as r", [sha(token), ipHash])).rows[0].r);
    return r.ok ? { status: 200, body: {}, headers: r.headers ?? {} } : (r.answer as Answer);
  };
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
    // REC-12: one lead of team T shared with a member of team U (the binned lead above gets m1's team from the default-team
    // trigger too, so it is left out by deleted_at: picking it was RVW-191 ז's intermittent refusal)
    const sharedLead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and team_id = $2 and owner_id = $3 and deleted_at is null", [org, teamT, m1.id])).rows[0].id);
    try {
      await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, sharedLead, sharee.id]));
    } catch (error) {
      // RVW-191 ז: refused a few times in full runs only; say which part of the share rule was false
      throw new Error(`${String(error)} | owner: ${await shareFacts(org, owner.id, { lead: sharedLead })} | sharee: ${await shareFacts(org, sharee.id, { lead: sharedLead })}`);
    }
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
    const hidden = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and team_id = $2 and owner_id = $3 and deleted_at is null", [org, teamU, m2.id])).rows[0].id);
    expect((await get(t1, "lead", hidden)).status).toBe(404);
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1", [orgB])).rows[0].id);
    expect((await get(t1, "lead", other)).status).toBe(404);
    const binned = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and deleted_at is not null", [org])).rows[0].id);
    expect((await get(tokens.get(owner.id) as string, "lead", binned)).status).toBe(404);
    const unknown = await list(t1, "order");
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
    // L3: the same external_id on create = a neutral 409 that names no other record
    const dup = await create(key.token, "contact", { external_id: "crm-77", first_name: "אחר" });
    expect([dup.status, dup.body.error?.code, dup.body.error?.hint]).toEqual([409, "conflict", undefined]);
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
    // the lead's choice: a contact's further phones (CON-01) match too
    const withChannel = (first.body.data as Row).id;
    await asAdmin((q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', '054-7777123')", [org, withChannel]));
    const byChannel = await upsert(key.token, "contact", { phone: "+972547777123", city: "חיפה", match_on: "phone" });
    expect([byChannel.status, (byChannel.body.data as Row).id, (byChannel.body.data as Row).city]).toEqual([200, withChannel, "חיפה"]);
    // a record the member does not read is not matched (a new one is made)
    const hiddenPhone = await asAdmin(async (q) => (await q<{ phone: string }>("select phone from public.leads where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null", [org, owner.id, teamT])).rows[0].phone);
    const m3key = await makeKey(m3);
    expect(await rlsIds(m3, "leads")).not.toContain(await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where phone = $1", [hiddenPhone])).rows[0].id));
    const fresh = await upsert(m3key.token, "lead", { phone: hiddenPhone, full_name: "חדש" });
    expect(fresh.status).toBe(201);
  });

  it("Idempotency-Key: a replay re-reads the record; only the outcome is kept; another body with the same key = 409", async () => {
    const key = await makeKey(admin);
    const a = await create(key.token, "lead", { full_name: "פעם אחת", email: "once@example.test" }, "order-1");
    expect(a.status).toBe(201);
    const id = (a.body.data as Row).id;
    // M4: the kept answer holds the id and the result only, never the record's fields
    const kept = await asAdmin(async (q) => (await q<{ response: unknown }>("select response from app.api_idempotency where api_key_id = $1 and idem_key = 'order-1'", [key.id])).rows[0].response);
    expect(kept).toEqual({ id, result: "created" });
    // a replay reads the record again as the member (here after a change)
    await asAdmin((q) => q("update public.leads set job_title = 'עודכן' where id = $1", [id]));
    const b = await create(key.token, "lead", { full_name: "פעם אחת", email: "once@example.test" }, "order-1");
    expect([b.status, b.body.result, (b.body.data as Row).id, (b.body.data as Row).job_title]).toEqual([201, "created", id, "עודכן"]);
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

  it("L6: concurrent requests with the same Idempotency-Key make one record", async () => {
    const key = await makeKey(admin);
    const body = { full_name: "במקביל" };
    const answers = await Promise.all([0, 1, 2, 3].map(() => create(key.token, "lead", body, "parallel-1")));
    expect(answers.every((a) => a.status === 201)).toBe(true);
    expect(new Set(answers.map((a) => (a.body.data as Row).id)).size).toBe(1);
    expect(answers.filter((a) => a.headers["Idempotent-Replayed"] === "true").length).toBe(3);
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'במקביל'", [org]))).toBe(1);
  });

  it("M2: concurrent upserts of a new external_id make one record (the loser matches again)", async () => {
    const key = await makeKey(admin);
    const answers = await Promise.all([0, 1, 2].map((i) => upsert(key.token, "lead", { external_id: "race-1", full_name: `מרוץ ${i}` })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 201]);
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and external_id = 'race-1'", [org]))).toBe(1);
  });

  it("M3 / L6: a custom-unique clash is a 409 with its hint, not a failure at commit", async () => {
    await asAdmin((q) => q(
      "insert into public.field_definitions (organization_id, object_type, key, label, field_type, is_unique) values ($1, 'contact', 'api_code', 'קוד', 'text', true)", [org]));
    const key = await makeKey(admin);
    const one = await create(key.token, "contact", { first_name: "א", custom_fields: { api_code: "X-1" } });
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    const two = await create(key.token, "contact", { first_name: "ב", custom_fields: { api_code: "X-1" } });
    expect([two.status, two.body.error?.code, two.body.error?.hint]).toEqual([409, "conflict", "custom_field:unique"]);
    expect(await asAdmin((q) => count(q, "select 1 from public.contacts where organization_id = $1 and first_name = 'ב'", [org]))).toBe(0);
  });

  // RVW-191 ז: the key's minute is `date_trunc('minute', now())` and the business's day its local date, so the burst below
  // must not straddle a minute's end (the fourth request would land in a new minute and pass) nor midnight in Israel (the
  // day's count would start again); the test waits those out, hence its own timeout
  it("rate limits (their own transaction) per key and minute and per business and day: 429 with Retry-After, the allowance in headers", async () => {
    await awayFromMidnight();
    await awayFromMinuteEnd();
    const key = await makeKey(admin);
    await resetCounters();
    await limits(3, 5);
    try {
      const seen: Answer[] = [];
      for (let i = 0; i < 4; i++) seen.push(await take(key.token));
      expect(seen.map((a) => a.status)).toEqual([200, 200, 200, 429]);
      expect(seen[0].headers).toMatchObject({ "X-RateLimit-Limit": "3", "X-RateLimit-Remaining": "2", "X-RateLimit-Limit-Day": "5", "X-RateLimit-Remaining-Day": "4" });
      expect(seen[2].headers["X-RateLimit-Remaining"]).toBe("0");
      expect(seen[3].body.error?.code).toBe("rate_limited");
      expect(Number(seen[3].headers["Retry-After"])).toBeGreaterThanOrEqual(1);
      expect(Number(seen[3].headers["Retry-After"])).toBeLessThanOrEqual(60);
      // another key of the business has its own minute but shares the day
      const other = await makeKey(owner);
      expect((await take(other.token)).status).toBe(200);
      expect((await take(other.token)).status).toBe(200);
      const dayOver = await take(other.token);
      expect([dayOver.status, dayOver.headers["X-RateLimit-Remaining-Day"]]).toEqual([429, "0"]);
      expect(Number(dayOver.headers["Retry-After"])).toBeGreaterThan(0);
      // a new minute frees the key's minute; a new day frees the business
      await asAdmin((q) => q("update app.api_rate_minutes set minute_start = minute_start - interval '1 minute' where api_key_id = $1", [key.id]));
      expect((await take(key.token)).status).toBe(429);
      await asAdmin((q) => q("update app.api_rate_days set day = day - 1 where organization_id = $1", [org]));
      expect((await take(key.token)).status).toBe(200);
      // the plan's values: pro 60 / 10,000, business 300 / 100,000, personal and basic 0
      const plans = await asAdmin(async (q) => Object.fromEntries((await q<{ key: string; m: number; d: number }>(
        "select key, (limits ->> 'max_api_requests_per_minute')::int as m, (limits ->> 'max_api_requests_per_day')::int as d from public.plans where key in ('personal', 'basic', 'pro', 'business')")).rows.map((r) => [r.key, [r.m, r.d]])));
      expect(plans).toEqual({ personal: [0, 0], basic: [0, 0], pro: [60, 10000], business: [300, 100000] });
    } finally {
      await limits(null, null);
      await resetCounters();
    }
  }, MIDNIGHT_WAIT_TIMEOUT_MS + MINUTE_WAIT_MS + 30_000);

  it("L4: a sender with 30 answers of 401 in 10 minutes is refused before the key lookup; only a bucket is kept", async () => {
    const sender = createHash("sha256").update("api-sender-1").digest("hex");
    const unknownToken = `mxz_live_${"b".repeat(43)}`;
    const answers: number[] = [];
    for (let i = 0; i < 31; i++) answers.push((await take(unknownToken, sender)).status);
    expect(answers.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(answers[30]).toBe(429);
    // D2: the key is looked up first, so a full bucket never refuses a valid key; an unknown key still gets 429
    expect((await take(tokens.get(owner.id) as string, sender)).status).toBe(200);
    expect((await take(unknownToken, sender)).status).toBe(429);
    // every bucket full (an attacker's flood): valid keys still pass, unknown keys are refused
    await asAdmin((q) => q("insert into app.api_unauthorized_counts (bucket, window_start, misses) select b, now(), 1000 from generate_series(0, 4095) b on conflict (bucket) do update set window_start = now(), misses = 1000"));
    for (const s of ["api-sender-2", "api-sender-3", "api-sender-4"]) {
      const h = createHash("sha256").update(s).digest("hex");
      expect((await take(tokens.get(owner.id) as string, h)).status).toBe(200);
      expect((await take(unknownToken, h)).status).toBe(429);
    }
    expect((await list(tokens.get(owner.id) as string, "lead", { limit: 1 })).status).toBe(200);
    // no hash is stored, only bucket numbers
    const cols = await asAdmin(async (q) => (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'api_unauthorized_counts'")).rows.map((r) => r.c).sort());
    expect(cols).toEqual(["bucket", "misses", "window_start"]);
    await asAdmin((q) => q("update app.api_unauthorized_counts set misses = 0"));
  });

  it("the key check: unknown, revoked, expired, suspended member, deleted business = 401; no plan = 403; read-only business refuses writes", async () => {
    const unknown = await list(`mxz_live_${"a".repeat(43)}`, "lead");
    expect([unknown.status, unknown.body.error?.code]).toEqual([401, "unauthorized"]);
    expect((await asService(async (q) => (await q<{ r: Answer }>("select public.api_list('not-a-hash', 'lead') as r")).rows[0].r)).status).toBe(401);

    const revoked = await makeKey(admin);
    await asAdmin((q) => q("update public.api_keys set revoked_at = now(), revoked_reason = 'manual' where id = $1", [revoked.id]));
    expect((await list(revoked.token, "lead")).status).toBe(401);
    expect((await take(revoked.token)).status).toBe(401);

    const expiring = await makeKey(admin, { expires: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await list(expiring.token, "lead")).status).toBe(200);
    await asAdmin((q) => q("alter table public.api_keys disable trigger api_keys_guard"));
    try {
      await asAdmin((q) => q("update public.api_keys set expires_at = now() - interval '1 second' where id = $1", [expiring.id]));
    } finally {
      await asAdmin((q) => q("alter table public.api_keys enable trigger api_keys_guard"));
    }
    expect((await list(expiring.token, "lead")).status).toBe(401);

    // last_used_at: written by the rate call, at most once a minute
    const used = await makeKey(m3);
    await take(used.token);
    const first = await asAdmin(async (q) => (await q<{ t: Date }>("select last_used_at as t from public.api_keys where id = $1", [used.id])).rows[0].t);
    expect(first).not.toBeNull();
    await take(used.token);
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

  it("L2 / L6: a closed business refuses every call, reads too, for the owner and for a member", async () => {
    const bMember = await addMember(orgB, outsider.id, "member", "api-b-member");
    const ownerKey = await makeKey(outsider, { target: orgB });
    const memberKey = await makeKey(bMember, { target: orgB });
    for (const status of ["suspended", "cancelled"]) {
      await asAdmin((q) => q("update public.organizations set status = $2 where id = $1", [orgB, status]));
      try {
        for (const token of [ownerKey.token, memberKey.token]) {
          for (const a of [await list(token, "lead"), await create(token, "lead", { full_name: "x" }), await take(token)]) {
            expect([status, a.status, a.body.error?.code]).toEqual([status, 403, "business_closed"]);
          }
        }
      } finally {
        await asAdmin((q) => q("update public.organizations set status = 'trial' where id = $1", [orgB]));
      }
    }
    expect((await list(memberKey.token, "lead")).status).toBe(200);
  });

  it("L6: a viewer's key reads and never writes; the leads module off refuses only creating leads", async () => {
    const vKey = tokens.get(viewer.id) as string;
    expect((await list(vKey, "lead")).status).toBe(200);
    for (const a of [await create(vKey, "lead", { full_name: "x" }), await upsert(vKey, "contact", { email: "v@example.test" })]) {
      expect([a.status, a.body.error?.code]).toEqual([403, "forbidden"]);
    }
    const aKey = tokens.get(admin.id) as string;
    await asAdmin((q) => q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false) on conflict (organization_id) do update set leads_enabled = false", [org]));
    try {
      for (const a of [await create(aKey, "lead", { full_name: "x" }), await upsert(aKey, "lead", { email: "off@example.test" })]) {
        expect([a.status, a.body.error?.code]).toEqual([403, "module_off"]);
      }
      expect((await list(aKey, "lead")).status).toBe(200);
      expect((await create(aKey, "contact", { first_name: "עדיין" })).status).toBe(201);
    } finally {
      await asAdmin((q) => q("update public.org_modules set leads_enabled = true where organization_id = $1", [org]));
    }
  });

  it("L1: a platform staff member's key is never a staff session", async () => {
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict do nothing", [admin.id]));
    try {
      const role = (claims: Record<string, unknown>) =>
        asAdmin(async (q) => {
          await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
          return (await q<{ r: string | null }>("select app.platform_role() as r")).rows[0].r;
        });
      expect(await role({ sub: admin.id, role: "authenticated", aal: "aal2" })).toBe("owner");
      expect(await role({ sub: admin.id, role: "authenticated", aal: "aal2", crm_api_key: "00000000-0000-4000-8000-000000000001" })).toBeNull();
    } finally {
      await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [admin.id]));
    }
  });

  it("H1: an inner function changed by its owner role is never run (500), and the call names the code", async () => {
    class Rollback extends Error {
      constructor(readonly value: unknown) {
        super("rollback");
      }
    }
    const attempt = async (change: string) => {
      try {
        await asAdmin(async (q) => {
          await q(change);
          await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
          await q("set local role service_role");
          const r = (await q<{ r: Answer & { log_code?: string } }>("select public.api_list($1, 'lead', '{}') as r", [sha(tokens.get(owner.id) as string)])).rows[0].r;
          throw new Rollback(r);
        });
      } catch (error) {
        if (error instanceof Rollback) return error.value as Answer & { log_code?: string };
        throw error;
      }
      throw new Error("unreachable");
    };
    for (const change of [
      "alter function app.api_as_list(uuid, text, jsonb, text[], text[]) security invoker",
      "alter function app.api_as_list(uuid, text, jsonb, text[], text[]) set search_path = public",
      "grant execute on function app.api_as_list(uuid, text, jsonb, text[], text[]) to authenticated",
      "alter function app.api_as_list(uuid, text, jsonb, text[], text[]) owner to postgres",
    ]) {
      const a = await attempt(change);
      expect([change, a.status, a.body.error?.code, a.log_code]).toEqual([change, 500, "internal", "inner_changed"]);
    }
    expect((await list(tokens.get(owner.id) as string, "lead", { limit: 1 })).status).toBe(200);
  });

  it("D1: an inner function changed DURING the call rolls the whole call back and discards its answer", async () => {
    // The change has to land between the check before the call and the check after it. Inside one test transaction (rolled
    // back at the end) a temporary BEFORE INSERT trigger on leads, owned by the superuser, alters app.api_as_write while
    // that very function is inserting the lead: `cost 101` keeps app.api_inner_ok true and only moves the row's xmin, so the
    // after-check must catch it by the xmin alone.
    class Rollback extends Error {
      constructor(readonly value: unknown) {
        super("rollback");
      }
    }
    const token = tokens.get(admin.id) as string;
    const box: { seen: { answer: Answer & { log_code?: string }; leads: number } | null } = { seen: null };
    try {
      await asAdmin(async (q) => {
        await q(`create function public.zz_api_d1_hook() returns trigger language plpgsql security definer set search_path = '' as $f$
                 begin
                   alter function app.api_as_write(uuid, text, text, uuid, jsonb, text[], text) cost 101;
                   return new;
                 end $f$`);
        await q("grant execute on function public.zz_api_d1_hook() to authenticated");
        await q("create trigger zz_api_d1_hook before insert on public.leads for each row execute function public.zz_api_d1_hook()");
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
        await q("set local role service_role");
        const answer = (await q<{ r: Answer & { log_code?: string } }>("select public.api_create($1, 'lead', $2, null) as r",
          [sha(token), JSON.stringify({ full_name: "D1 hook" })])).rows[0].r;
        await q("reset role");
        const leads = Number((await q<{ n: string }>("select count(*) as n from public.leads where organization_id = $1 and full_name = 'D1 hook'", [org])).rows[0].n);
        throw new Rollback({ answer, leads });
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
      box.seen = error.value as typeof box.seen;
    }
    const seen = box.seen;
    expect(seen).not.toBeNull();
    expect([seen?.answer.status, seen?.answer.body.error?.code, seen?.answer.log_code]).toEqual([500, "internal", "inner_changed"]);
    // the insert the hook ran inside was rolled back with the call
    expect(seen?.leads).toBe(0);
    // nothing of the test is left: the function is unchanged and the API answers
    expect((await create(token, "lead", { full_name: "D1 after" })).status).toBe(201);
  });

  it("owner (641) ב: webhook_intake replaced api; basic and up make a webhook form, personal does not, a carried override holds", async () => {
    const plans = await asAdmin(async (q) => Object.fromEntries((await q<{ key: string; w: boolean | null; api: boolean }>(
      "select key, (features ->> 'webhook_intake')::boolean as w, features ? 'api' as api from public.plans")).rows.map((r) => [r.key, [r.w, r.api]])));
    expect([plans.personal, plans.basic, plans.pro, plans.business]).toEqual([[false, false], [true, false], [true, false], [true, false]]);
    expect(Object.values(plans).every(([, api]) => api === false)).toBe(true);
    expect(await asAdmin((q) => count(q, "select 1 from public.subscriptions where feature_overrides ? 'api'"))).toBe(0);
    const hook = (as: U, target: string) => asUser(as.id, (q) => q("insert into public.forms (organization_id, kind, name) values ($1, 'webhook', 'Zapier')", [target]));
    const basicOwner = await createUser("wh-basic");
    const basicOrg = await createOrg(basicOwner.id, "עסק בסיסי");
    const personalOwner = await createUser("wh-personal");
    const personalOrg = await createOrg(personalOwner.id, "עסק אישי");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set plan_key = 'basic', status = 'active', feature_overrides = '{}' where organization_id = $1", [basicOrg]);
      await q("update public.subscriptions set plan_key = 'personal', status = 'active', feature_overrides = '{}' where organization_id = $1", [personalOrg]);
    });
    await hook(basicOwner, basicOrg);
    expect((await pgError(hook(personalOwner, personalOrg))).hint).toBe("feature:webhook_intake");
    // an override of the old key is carried over (the migration's one place, run again) and keeps working
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"api\": true}' where organization_id = $1", [personalOrg]));
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.carry_api_feature() as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(await asAdmin(async (q) => (await q<{ o: unknown }>("select feature_overrides as o from public.subscriptions where organization_id = $1", [personalOrg])).rows[0].o)).toEqual({ webhook_intake: true });
    await hook(personalOwner, personalOrg);
    // running it again changes nothing
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.carry_api_feature() as n")).rows[0].n)).toBe(0);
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

  it("grants: the seven public functions for the service role only; the inner ones for postgres only, owned by authenticated", async () => {
    const rows = await asAdmin(async (q) => (await q<{ fn: string; anon: boolean; auth: boolean; svc: boolean; owner: string; definer: boolean }>(`
      select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as auth,
             has_function_privilege('service_role', p.oid, 'execute') as svc
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('api_list', 'api_get', 'api_create', 'api_update', 'api_delete', 'api_upsert', 'api_rate_take'))
          or (n.nspname = 'app' and p.proname like 'api\\_%')
       order by 1`)).rows);
    for (const r of rows) {
      expect([r.fn, r.anon, r.auth]).toEqual([r.fn, false, false]);
      if (r.fn.startsWith("api_")) expect([r.fn, r.svc, r.definer, r.owner]).toEqual([r.fn, true, true, "postgres"]);
      else if (/^app\.api_as_/.test(r.fn)) expect([r.fn, r.svc, r.definer, r.owner]).toEqual([r.fn, false, true, "authenticated"]);
      else expect([r.fn, r.svc, r.owner]).toEqual([r.fn, false, "postgres"]);
    }
    expect(rows.filter((r) => r.fn.startsWith("api_")).length).toBe(7);
    expect(rows.filter((r) => /^app\.api_as_/.test(r.fn)).length).toBe(3);
    // a signed-in person cannot call them, nor the inner ones
    expect((await pgError(asUser(owner.id, (q) => q("select public.api_list($1, 'lead')", [sha(tokens.get(owner.id) as string)])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.api_rate_take($1)", [sha(tokens.get(owner.id) as string)])))).code).toBe("42501");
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
    // API-02 first slice (migration 20261006021450_public_api.sql): an independent review of 56e23b6c, then this delta;
    // the second slice (20261006021452_public_api_objects.sql) redefined the inner functions, app.api_call, the lists and
    // app.api_inner_ok, and added app.api_match_fields / app.api_create_only_fields: they need their own review
    const REVIEWED: Record<string, string> = API_BODY_MD5;
    const got = await asAdmin(async (q) => Object.fromEntries((await q<{ fn: string; md5: string }>(`
      select n.nspname || '.' || p.proname as fn, md5(p.prosrc) as md5
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname || '.' || p.proname = any($1)`, [Object.keys(REVIEWED)])).rows.map((r) => [r.fn, r.md5])));
    expect(got).toEqual(REVIEWED);
  });
});

const API_BODY_MD5: Record<string, string> = {
  "app.api_as_get": "3a058daeb0ec28af70d0b222721e3d8f",
  "app.api_as_list": "1a6ca0ba489ec583aac0bff9743a82ce",
  // RVW-176, RVW-180 (20261006021458_review_1209.sql): only the tag_ids filter and the tax_id lock key changed; rechecked against 021452's body
  // BACKLOG 17 (20261006021647_api_note_delete_paste.sql, was ec9384b7…): a note's DELETE deletes it for good under the member's
  // activities_delete policy (answer in_recycle_bin false) and the tax_id lock key drops every space and tab; rechecked
  // against 021458's body, no other line changed; owner (892) ב: the lock key also drops dashes (ASCII hyphen, maqaf,
  // U+2010..U+2014), as app.company_tax_id_norm does (was 493aa9b9… before that answer); delta review of e7252e12 (was
  // 36a54dad…): the class is written U&'…' and also holds U+00A0 and U+2212 (= israeliIdNumber, fixture israeli-id-strip.json)
  "app.api_as_write": "4f10174b19d31f658c53cd9e36dba59b",
  // ANS-659 (20261006021459_api_sensitive_mode.sql): only the view-log block (app.api_view_log for every record a successful
  // non-delete answer returns, a failure answered 500 view_log_failed; 55P03, 40P01, 40001 and a cancel raised again for the
  // retryable 503, delta review) was added;
  // rechecked against 021458's body (which changed only the claims hand-back line from 021452's)
  // BACKLOG 17 (20261006021647_api_note_delete_paste.sql, was 3b682ae1…): the 405 for a note's DELETE is gone and a replay of
  // a note's DELETE answers in_recycle_bin false; rechecked against 021459's body, no other line changed
  "app.api_call": "3c18207339919a0a13b50494c2dcef82",
  // ANS-659 (20261006021459_api_sensitive_mode.sql): the view-log writer app.api_call calls for every record a successful answer returns
  // RVW-191 ז (20261006021590_api_note_view_log.sql, 21 December 2026; was a56f8d48…): 021459's body plus the note branch only
  // ('note' accepted; the returned notes' lead, contact, company and deal ids, read by id among the business's activities of
  // type note, logged by the same body through four recursive calls); app.api_call is unchanged. Reviewed 22 December 2026 (independent review of 021590, approved).
  "app.api_view_log": "a8db1b3ed0dbc388cf0a01b11be1ab96",
  "app.api_create_only_fields": "5b8377c39feb016c324fbf84a6c2fcf0",
  "app.api_error": "fa1678019b992bb980cdb0fcc94b965a",
  "app.api_filter_fields": "5c26cf0dd864dd45cc6ddff75d248fc7",
  // RVW-176, RVW-180: only api_as_write's pinned md5 changed; rechecked against 021452's body
  // BACKLOG 17 (20261006021647_api_note_delete_paste.sql, was 31a44862…): api_as_write's pinned md5 changed, and (review of
  // 069bdf76) the pinned bodies are compared with carriage returns left out (md5(replace(prosrc, chr(13), ''))), so a hand
  // paste with Windows line endings still passes; the pins are CR-free md5s; rechecked against 021458's body
  // owner (892) ב and the delta review of e7252e12: only api_as_write's pin changed again (was d4facc80…, then c1bcfdb5…)
  "app.api_inner_ok": "b87ef066ed0b11ac83d2e51fd0aa3b97",
  "app.api_inner_stamp": "b37b7cd97fc64cd17b3e5120d7fcfd24",
  "app.api_match_fields": "1ae79ba4135fbe7f3343b897eab1adb8",
  // API-04 follow-up (20261006021964_api_key_race.sql, was c9f71074…): 021450's body, now volatile, plus one block for a write
  // only: the member's row and then the key's row taken FOR KEY SHARE and the key judged again on the locked row; rechecked
  // against 021450's body, no other line changed. Review of 02ca8823 (was 25df6efd…): the two lock statements run in a block
  // under lock_timeout 3000 (the previous value put back) and a lock wait or a deadlock answers app.api_call's 503 'timeout'
  // with Retry-After 5; rechecked, nothing else changed
  // USR-15 (20261006022240_sign_in_hours.sql, was b80c7759…): 021964's body plus one refusal after the closed-business check:
  // a key whose member is outside the business's sign-in hours (app.sign_in_hours_blocks) answers 403 outside_sign_in_hours;
  // rechecked against 021964's body, no other line changed
  "app.api_key_check": "c778d02992e3ba257c2b6461df4ccd15",
  // USR-15 (20261006022240_sign_in_hours.sql): the sign-in hours rule now decides an API answer (403 outside_sign_in_hours in
  // app.api_key_check), so both bodies are pinned: the background claim, the plan key inlined, the week in organizations.timezone,
  // and an unknown zone lets everyone in rather than raising; blocks = an active manager, member or viewer outside the hours
  "app.sign_in_hours_allowed": "14b52851d24faa0a1009d9b5d7e62d65",
  "app.sign_in_hours_blocks": "50941495936f39ef7756105aa981d88a",
  "app.api_objects": "d216ed3893d8b2d2cf8913ca48e102eb",
  "app.api_read_fields": "aae9c5055657e82f8ebcea6727e1dcfd",
  "app.api_table": "1705ea2928cefdce908dc204ad44efcd",
  "app.api_unauthorized_limit": "4638bb23faecefc9b3d394bd003167e2",
  "app.api_write_fields": "20de72682c8cbb447686041bdf2e8e45",
  "app.audit_log_api": "e7aa1ed3490ffba104f657ae58cf347c",
  "app.carry_api_feature": "c1cba4a167dab206f6edb06bf06ac671",
  // WA-03 (20261006021490_whatsapp_inbound.sql): only the whatsapp branch (made under app.whatsapp_form, hint form:whatsapp)
  // was added before the webhook branch; rechecked against 021450's body, the webhook_intake line is unchanged
  // CAP-14 (20261006021515_inbound_email.sql): only the email branch (made under app.email_form, hint form:email) was added
  // after the whatsapp branch; rechecked against 021490's body, the webhook_intake line is unchanged; the md5 changed again at merge only because a comment inside it was renumbered 021511 -> 021515
  // CAP-13 (20261006021609_ad_platform_leads.sql): only the google_ads/tiktok branch (made under app.ad_lead_form, hint
  // form:ad_leads) was added after the meta branch; rechecked against 021515's body, the webhook_intake line is unchanged
  // CMP-06 (20261006022220_landing_pages.sql): only the landing branch (made under app.landing_form, hint form:landing) was
  // added after the page branch; rechecked against 021609's body, the webhook_intake line is unchanged
  // renumbered 022220 -> 022260 at merge: only the in-body comment's number changed (rechecked 2 January 2027)
  "app.guard_form": "b0f1d1df932ea6ab418c953376e15634",
  "app.platform_role": "aeec6e2e15d0e1e7adb2bb983ac8f096",
  "app.purge_api_idempotency": "df7d062c1d21874b9601f32b5ab5f7b6",
  "app.run_api_idempotency_purge": "bc98c000f4f96e955d3a7d37afe8b0a8",
  "public.api_create": "7d5da7e2ace35654f4fe8a87a103d1c9",
  "public.api_delete": "cf7e4709ee2e937a48b587a32dda3f62",
  "public.api_get": "1fad62edf09feb2c538c5890688a2b93",
  "public.api_list": "e138fb36e9ee9d78e380c080d6cb8d2b",
  "public.api_rate_take": "84f46ac2d4d2635bc567958a7cf9e767",
  "public.api_update": "8e669a707f48f28f55db930ddd08daff",
  "public.api_upsert": "20bbd8ec2f62a3c3167bea140e38abe9",
};
