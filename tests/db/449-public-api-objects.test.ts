import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, defaultPipeline } from "./helpers";
import { shareFacts } from "./share-diagnostics";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: Record<string, unknown> & { data?: unknown; result?: string; error?: { code: string; hint?: string } }; headers: Record<string, string> };
type Row = Record<string, unknown> & { id: string };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const ALL = ["lead", "contact", "company", "deal", "task", "note", "product"];

/**
 * API-02, second slice (migration public_api_objects): companies, deals, tasks, notes (activities of type note) and products
 * through the same six service_role definers and the same inner functions owned by authenticated, so the member's own RLS,
 * column grants and person-only triggers decide. The main proof, as for leads and contacts: for every kind of member (owner,
 * admin, team manager, member, viewer, custom role, pipeline-restricted member, share recipient, deputy) the API lists exactly
 * the records that member selects under RLS.
 */
describe("public API, second slice (companies, deals, tasks, notes, products)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, viewer: U, roleMember: U, piped: U, sharee: U, deputy: U, outsider: U;
  let org: string, orgB: string;
  let teamT: string, teamU: string;
  let closedPipe: string, closedStage: string, openPipe: string, openStage: string, wonStage: string;
  let customer: string;
  // the records written with team T explicitly, by owner (the share below names these: a row inserted with no team, or the
  // binned one, gets its owner's default team T from the trigger too, so "team T and owner X" matches several rows)
  const teamTCompany = new Map<string, string>();
  const teamTDeal = new Map<string, string>();
  const tokens = new Map<string, string>();

  const makeKey = async (user: U, opts: { readOnly?: boolean; objects?: string[]; target?: string } = {}) => {
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const id = await asAdmin(async (q) => {
      const k = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, $4, $5, $2) returning id",
        [opts.target ?? org, user.id, token.slice(0, 13), opts.readOnly ?? false, opts.objects ?? ALL],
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
  const tok = (u: U) => tokens.get(u.id) as string;
  const code = (a: Answer) => [a.status, a.body.error?.code];

  const apiIds = async (token: string, object: string): Promise<string[]> => {
    const out: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const a: Answer = await list(token, object, { limit: 9, ...(cursor ? { cursor } : {}) });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      const body = a.body as { data: Row[]; next_cursor: string | null; has_more: boolean };
      out.push(...body.data.map((r) => r.id));
      if (!body.has_more) break;
      cursor = body.next_cursor;
    }
    return out.sort();
  };
  const LIVE: Record<string, string> = {
    company: "select id from public.companies where organization_id = $1 and deleted_at is null",
    deal: "select id from public.deals where organization_id = $1 and deleted_at is null",
    task: "select id from public.tasks where organization_id = $1 and deleted_at is null",
    note: "select id from public.activities where organization_id = $1 and type = 'note'",
    product: "select id from public.products where organization_id = $1",
  };
  const rlsIds = (user: U, object: string) =>
    asUser(user.id, async (q) => (await q<{ id: string }>(LIVE[object], [org])).rows.map((r) => r.id).sort());
  /** Exactly one row's id: a fixture lookup that matches more than one row is a broken test, not a pick (BACKLOG wave 4 round, item 9). */
  const one = async (sql: string, params: unknown[]) =>
    asAdmin(async (q) => {
      const rows = (await q<{ id: string }>(sql, params)).rows;
      if (rows.length !== 1) throw new Error(`fixture lookup matched ${rows.length} rows: ${sql}`);
      return rows[0].id;
    });

  beforeAll(async () => {
    owner = await createUser("apo-owner");
    org = await createOrg(owner.id, "עסק API ב");
    admin = await addMember(org, owner.id, "admin", "apo-admin");
    manager = await addMember(org, owner.id, "manager", "apo-manager");
    m1 = await addMember(org, owner.id, "member", "apo-m1");
    m2 = await addMember(org, owner.id, "member", "apo-m2");
    viewer = await addMember(org, owner.id, "viewer", "apo-viewer");
    roleMember = await addMember(org, owner.id, "member", "apo-role");
    piped = await addMember(org, owner.id, "member", "apo-piped");
    sharee = await addMember(org, owner.id, "member", "apo-sharee");
    deputy = await addMember(org, owner.id, "member", "apo-deputy");
    outsider = await createUser("apo-outsider");
    orgB = await createOrg(outsider.id, "עסק זר ב");
    const pipe = await defaultPipeline(org);
    closedPipe = pipe.pipelineId;
    closedStage = pipe.stages.find((s) => s.kind === "open")!.id;
    const FEATURES = { api_access: true, custom_roles: true, record_sharing: true, products: true, discounts: true, approvals: true, quotes: true };
    await asAdmin(async (q) => {
      for (const o of [org, orgB]) {
        await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb, limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_products\": null, \"max_api_requests_per_minute\": null, \"max_api_requests_per_day\": null}' where organization_id = $1", [o, JSON.stringify(FEATURES)]);
      }
      await q("update public.organizations set record_visibility = 'team' where id = $1", [org]);
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
      const team = async (name: string) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, $2) returning id", [org, name])).rows[0].id;
      teamT = await team("T");
      teamU = await team("U");
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, teamT, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [org, teamT, m1.id, viewer.id, roleMember.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4)", [org, teamU, m2.id, piped.id]);
      // a second, open pipeline (the default one gets a PRM-04 rule below)
      openPipe = (await q<{ id: string }>("insert into public.pipelines (organization_id, name, position) values ($1, 'פתוח', 5) returning id", [org])).rows[0].id;
      openStage = (await q<{ id: string }>("insert into public.stages (organization_id, pipeline_id, name, position, kind) values ($1, $2, 'חדש', 0, 'open') returning id", [org, openPipe])).rows[0].id;
      wonStage = (await q<{ id: string }>("insert into public.stages (organization_id, pipeline_id, name, position, kind) values ($1, $2, 'זכייה', 1, 'won') returning id", [org, openPipe])).rows[0].id;
      customer = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'לקוח', $2, $3) returning id", [org, m1.id, teamT])).rows[0].id;

      const owners = [owner, admin, manager, m1, m2, viewer, roleMember, piped, null];
      const companies: { id: string; owner: string | null }[] = [];
      let n = 0;
      for (const o of owners) {
        for (const t of [teamT, teamU, null]) {
          n++;
          const c = (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id, team_id, created_by) values ($1, $2, $3, $4, $3) returning id", [org, `חברה ${n}`, o?.id ?? null, t])).rows[0].id;
          companies.push({ id: c, owner: o?.id ?? null });
          const [p, s] = n % 2 === 0 ? [closedPipe, closedStage] : [openPipe, openStage];
          const d = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id, company_id) values ($1, $2, $3, $4, $5, $6, $7) returning id", [org, `עסקה ${n}`, p, s, o?.id ?? null, t, c])).rows[0].id;
          if (o && t === teamT) {
            teamTCompany.set(o.id, c);
            teamTDeal.set(o.id, d);
          }
          await q("insert into public.tasks (organization_id, title, owner_id, team_id, created_by) values ($1, $2, $3, $4, $3)", [org, `משימה ${n}`, o?.id ?? null, t]);
          // notes: on the company and on the deal; every third private (its author and owners/admins read it)
          const author = o?.id ?? owner.id;
          await q("insert into public.activities (organization_id, type, body, company_id, created_by, is_private) values ($1, 'note', $2, $3, $4, $5)", [org, `הערה ${n}`, c, author, n % 3 === 0]);
          await q("insert into public.activities (organization_id, type, body, deal_id, created_by) values ($1, 'note', $2, $3, $4)", [org, `הערת עסקה ${n}`, d, author]);
        }
      }
      // m1's open tasks link records of team U (the deputy reads them while m1 is away)
      const uCompany = companies.find((c) => c.owner === m2.id)!.id;
      const uDeal = (await q<{ id: string }>("select id from public.deals where organization_id = $1 and owner_id = $2 and team_id = $3 limit 1", [org, m2.id, teamU])).rows[0].id;
      await q("insert into public.tasks (organization_id, title, owner_id, team_id, company_id, created_by) values ($1, 'קשר לחברה', $2, $3, $4, $2)", [org, m1.id, teamT, uCompany]);
      await q("insert into public.tasks (organization_id, title, owner_id, team_id, deal_id, created_by) values ($1, 'קשר לעסקה', $2, $3, $4, $2)", [org, m1.id, teamT, uDeal]);
      // binned rows the API never lists, and the other business's
      await q("insert into public.companies (organization_id, name, owner_id, deleted_at) values ($1, 'בפח', $2, now())", [org, m1.id]);
      await q("insert into public.tasks (organization_id, title, owner_id, deleted_at) values ($1, 'בפח', $2, now())", [org, m1.id]);
      await q("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה של עסק אחר', $2)", [orgB, outsider.id]);
      // products: members read the catalog; one archived; another business's
      for (const name of ["מוצר א", "מוצר ב", "מוצר ג"]) await q("insert into public.products (organization_id, name, price_agorot) values ($1, $2, 1000)", [org, name]);
      await q("insert into public.products (organization_id, name, archived_at) values ($1, 'בארכיון', now())", [org]);
      await q("insert into public.products (organization_id, name) values ($1, 'מוצר זר')", [orgB]);
      // a call log is an activity but not a note: never in the notes
      await q("insert into public.activities (organization_id, type, body, company_id, created_by) values ($1, 'call', 'שיחה', $2, $3)", [org, companies[0].id, owner.id]);
      // PRM-04: a rule on the default pipeline naming `piped` only (view): nobody else below admin sees its deals
      await q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'view')", [org, closedPipe, piped.id]);
    });
    // PRM-03: own companies, deals and tasks only
    const role = await one("insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'רק שלי', 'member', $2, '{}') returning id",
      [org, JSON.stringify({ company: { view: "own", edit: "own" }, deal: { view: "own", edit: "own" }, task: { view: "own", edit: "own" } })]);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, roleMember.id, role]));
    // REC-12: a company and a deal of team T shared with a member of no team. BACKLOG wave 4 round, item 9: picked by the
    // ids written above, never by "team T and owner X", which also matched the binned company (its owner's default team
    // fills team_id): which row came first followed the heap's free space left by earlier files, so in a full run the
    // share sometimes went to the binned company and the recipient read 0 companies (RVW-191 ז's "once 0").
    const sharedCompany = teamTCompany.get(m1.id) as string;
    const sharedDeal = teamTDeal.get(manager.id) as string;
    // (fixtures written as the server: the share rules themselves are test 446's)
    await asAdmin(async (q) => {
      await q("insert into public.record_shares (organization_id, company_id, user_id, level, created_by) values ($1, $2, $3, 'view', $4)", [org, sharedCompany, sharee.id, owner.id]);
      await q("insert into public.record_shares (organization_id, deal_id, user_id, level, created_by) values ($1, $2, $3, 'view', $4)", [org, sharedDeal, sharee.id, owner.id]);
    });
    // HEB-08: m1 is away; the deputy stands in
    await asAdmin((q) => q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on, kind, deputy_id) values ($1, $2, current_date - 1, current_date + 3, 'vacation', $3)", [org, m1.id, deputy.id]));
    // APR: a member's deal above a 10% discount needs a team manager's approval before it is won
    await asUser(owner.id, (q) =>
      q("insert into public.approval_rules (organization_id, kind, threshold_bp, requester_roles, approver_kind) values ($1, 'quote_discount', 1000, '{member}', 'team_manager')", [org]));

    for (const u of [owner, admin, manager, m1, m2, viewer, roleMember, piped, sharee, deputy]) tokens.set(u.id, (await makeKey(u)).token);
  });

  it("lists exactly what each member selects under RLS, for every kind of member and each of the five objects", async () => {
    for (const u of [owner, admin, manager, m1, m2, viewer, roleMember, piped, sharee, deputy]) {
      for (const object of ["company", "deal", "task", "note", "product"]) {
        expect(await apiIds(tok(u), object), `${u.email} ${object}`).toEqual(await rlsIds(u, object));
      }
    }
    // the cases really differ
    for (const object of ["company", "deal", "task", "note"]) {
      const sizes = await Promise.all([owner, m1, m2, roleMember, sharee, deputy, piped].map(async (u) => (await rlsIds(u, object)).length));
      expect(new Set(sizes).size, object).toBeGreaterThan(2);
    }
    // the share recipient reads the shared company and deal (and their notes) and nothing else of those kinds
    // RVW-191 ז: once 0 in a full run only (never alone); the message carries the facts the share rule reads
    const sharedCompanies = await rlsIds(sharee, "company");
    expect(sharedCompanies.length, sharedCompanies.length === 1 ? "" : await shareFacts(org, sharee.id)).toBe(1);
    expect((await rlsIds(sharee, "deal")).length).toBe(1);
    // PRM-04: only `piped` (and owners/admins) see the restricted pipeline's deals
    const restricted = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.deals where organization_id = $1 and pipeline_id = $2", [org, closedPipe])).rows.map((r) => r.id));
    expect((await apiIds(tok(m1), "deal")).filter((id) => restricted.includes(id))).toEqual([]);
    expect((await apiIds(tok(piped), "deal")).filter((id) => restricted.includes(id)).length).toBeGreaterThan(0);
    // a private note: its author and owners/admins only
    const privateNote = await one("select id from public.activities where organization_id = $1 and is_private and created_by = $2", [org, m2.id]);
    expect(await apiIds(tok(admin), "note")).toContain(privateNote);
    expect(await apiIds(tok(m2), "note")).toContain(privateNote);
    expect(await apiIds(tok(manager), "note")).not.toContain(privateNote);
    // nothing of the other business, nothing in the bin, no call log among the notes
    const companies = await apiIds(tok(owner), "company");
    expect(await asAdmin((q) => count(q, "select 1 from public.companies where id = any($1) and (organization_id <> $2 or deleted_at is not null)", [companies, org]))).toBe(0);
    const notes = await apiIds(tok(owner), "note");
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where id = any($1) and type <> 'note'", [notes]))).toBe(0);
    expect((await apiIds(tok(owner), "product")).length).toBe(4);
  });

  it("a narrowing key: the same set; objects outside it and writes of a read-only key are refused", async () => {
    for (const u of [manager, m1, roleMember]) {
      const notesOnly = await makeKey(u, { readOnly: true, objects: ["note"] });
      expect(await apiIds(notesOnly.token, "note")).toEqual(await rlsIds(u, "note"));
      expect(code(await list(notesOnly.token, "deal"))).toEqual([403, "object_not_allowed"]);
      expect(code(await create(notesOnly.token, "note", { body: "x", company_id: customer }))).toEqual([403, "read_only_key"]);
    }
  });

  it("filters, sort and the object's own lists", async () => {
    const t = tok(owner);
    const won = (await list(t, "deal", { filters: { pipeline_id: openPipe, status: "open" }, limit: 100 })).body.data as Row[];
    expect(won.length).toBeGreaterThan(0);
    expect(won.every((r) => r.pipeline_id === openPipe && r.status === "open")).toBe(true);
    const active = (await list(t, "product", { filters: { is_active: true } })).body.data as Row[];
    expect(active.length).toBe(4);
    const byAuthor = (await list(t, "note", { filters: { created_by: m2.id }, limit: 100 })).body.data as Row[];
    expect(byAuthor.length).toBeGreaterThan(0);
    expect(byAuthor.every((r) => r.created_by === m2.id)).toBe(true);
    expect(Object.keys(byAuthor[0]).sort()).toEqual(["body", "company_id", "contact_id", "created_at", "created_by", "deal_id", "id", "is_pinned", "is_private", "lead_id", "occurred_at", "updated_at"]);
    for (const [object, filters] of [["task", { email: "a@b.co" }], ["note", { owner_id: m1.id }], ["product", { owner_id: m1.id }]] as const) {
      expect(code(await list(t, object, { filters }))).toEqual([400, "invalid_filter"]);
    }
  });

  it("companies: create as the member, the bin rules, upsert by external_id or tax_id, the neutral 409", async () => {
    const key = await makeKey(m1);
    const a = await create(key.token, "company", { name: "חברה מה-API", team_id: teamT, tax_id: "123456782", external_id: "co-1" });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const id = (a.body.data as Row).id;
    expect(a.body.data).toMatchObject({ owner_id: m1.id, external_id: "co-1" });
    const audit = await asAdmin(async (q) => (await q<{ actor_id: string; changes: { api?: { key_id: string } } }>(
      "select actor_id, changes from public.audit_log where organization_id = $1 and entity_id = $2 and action = 'insert'", [org, id])).rows);
    expect([audit.length, audit[0].actor_id, audit[0].changes.api?.key_id]).toEqual([1, m1.id, key.id]);
    expect(await asAdmin(async (q) => (await q("select created_by from public.companies where id = $1", [id])).rows[0].created_by)).toBe(m1.id);
    // upsert: by external_id, then by tax_id; name is never a key
    const byExt = await upsert(key.token, "company", { external_id: "co-1", city: "חיפה" });
    expect([byExt.status, byExt.body.result, (byExt.body.data as Row).id]).toEqual([200, "updated", id]);
    const byTax = await upsert(key.token, "company", { tax_id: "123456782", industry: "תוכנה", match_on: "tax_id" });
    expect([byTax.status, (byTax.body.data as Row).id, (byTax.body.data as Row).industry]).toEqual([200, id, "תוכנה"]);
    // M1: an Israeli number is matched and filtered in its stored 9-digit form; a foreign one trimmed
    const short = await create(key.token, "company", { name: "מספר קצר", team_id: teamT, tax_id: "51234565" });
    expect([short.status, (short.body.data as Row).tax_id]).toEqual([201, "051234565"]);
    const byShort = await upsert(key.token, "company", { tax_id: "51234565", city: "אילת", match_on: "tax_id" });
    expect([byShort.status, (byShort.body.data as Row).id]).toEqual([200, (short.body.data as Row).id]);
    expect(((await list(key.token, "company", { filters: { tax_id: " 51234565 " } })).body.data as Row[]).map((r) => r.id)).toEqual([(short.body.data as Row).id]);
    const foreign = await create(key.token, "company", { name: "Acme Inc", team_id: teamT, country: "US", tax_id: " AB-123 " });
    expect([foreign.status, (foreign.body.data as Row).tax_id]).toEqual([201, "AB-123"]);
    const byForeign = await upsert(key.token, "company", { tax_id: "\tAB-123  ", industry: "x", match_on: "tax_id" });
    expect([byForeign.status, (byForeign.body.data as Row).id]).toEqual([200, (foreign.body.data as Row).id]);
    expect(await asAdmin((q) => count(q, "select 1 from public.companies where organization_id = $1 and tax_id in ('051234565', 'AB-123')", [org]))).toBe(2);
    expect(code(await upsert(key.token, "company", { name: "חברה מה-API", match_on: "name" }))).toEqual([422, "match_missing"]);
    expect(code(await upsert(key.token, "company", { name: "בלי מפתח" }))).toEqual([422, "match_missing"]);
    // L3: the same external_id = a neutral 409
    const dup = await create(key.token, "company", { name: "אחרת", external_id: "co-1" });
    expect([dup.status, dup.body.error?.code, dup.body.error?.hint]).toEqual([409, "conflict", undefined]);
    // a member never moves a company to the bin; the team's manager does
    expect(code(await remove(key.token, "company", id))).toEqual([403, "forbidden"]);
    const d = await remove(tok(manager), "company", id);
    expect([d.status, d.body.result, (d.body.data as Row).in_recycle_bin]).toEqual([200, "deleted", true]);
    expect((await get(tok(manager), "company", id)).status).toBe(404);
    // the server-only and unknown fields
    for (const body of [{ name: "x", contact_domain_off: true }, { name: "x", import_job_id: null }, { name: "x", organization_id: orgB }]) {
      expect(code(await create(key.token, "company", body))).toEqual([422, "unknown_field"]);
    }
    // a viewer reads and never writes
    expect(code(await create(tok(viewer), "company", { name: "x" }))).toEqual([403, "forbidden"]);
    // the companies module off: creating (and upserting) a company is refused; reads and changes go on
    const kept = await create(key.token, "company", { name: "לפני כיבוי", team_id: teamT, external_id: "co-off" });
    expect(kept.status).toBe(201);
    await asAdmin((q) => q("insert into public.org_modules (organization_id, companies_enabled) values ($1, false) on conflict (organization_id) do update set companies_enabled = false", [org]));
    try {
      for (const a of [await create(key.token, "company", { name: "כבוי" }), await upsert(key.token, "company", { external_id: "co-off", city: "x" }), await upsert(key.token, "company", { external_id: "co-new", name: "x" })]) {
        expect(code(a)).toEqual([403, "module_off"]);
      }
      expect((await list(key.token, "company", { limit: 1 })).status).toBe(200);
      expect((await update(key.token, "company", (kept.body.data as Row).id, { city: "חיפה" })).status).toBe(200);
      expect((await create(key.token, "deal", { name: "עדיין", team_id: teamT })).status).toBe(201);
    } finally {
      await asAdmin((q) => q("update public.org_modules set companies_enabled = true where organization_id = $1", [org]));
    }
  });

  it("deals: the pipeline the member reads, PRM-04 edit rules, upsert by external_id only, approvals answer 403 with the hint", async () => {
    const key = await makeKey(m1);
    // no pipeline given: the default one is closed to m1 (PRM-04), so the first they read
    const a = await create(key.token, "deal", { name: "עסקה מה-API", team_id: teamT, contact_id: customer, external_id: "deal-1" });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data).toMatchObject({ pipeline_id: openPipe, stage_id: openStage, status: "open", owner_id: m1.id });
    const deal = (a.body.data as Row).id;
    // a stage alone takes its pipeline; a deal in the closed pipeline is refused to m1 and to `piped` (view only)
    const s = await create(tok(admin), "deal", { name: "לפי שלב", stage_id: wonStage });
    expect([s.status, (s.body.data as Row).pipeline_id, (s.body.data as Row).status]).toEqual([201, openPipe, "won"]);
    expect(code(await create(key.token, "deal", { name: "x", pipeline_id: closedPipe, stage_id: closedStage }))).toEqual([403, "forbidden"]);
    expect(code(await create(tok(piped), "deal", { name: "x", pipeline_id: closedPipe, stage_id: closedStage }))).toEqual([403, "forbidden"]);
    // the admin, whom no rule narrows, gets the default pipeline
    const def = await create(tok(admin), "deal", { name: "ברירת מחדל" });
    expect([def.status, (def.body.data as Row).pipeline_id, (def.body.data as Row).stage_id]).toEqual([201, closedPipe, closedStage]);
    const pipedDeal = await one("select id from public.deals where organization_id = $1 and pipeline_id = $2 and owner_id = $3 and deleted_at is null order by id limit 1", [org, closedPipe, piped.id]);
    expect((await get(tok(piped), "deal", pipedDeal)).status).toBe(200);
    expect(code(await update(tok(piped), "deal", pipedDeal, { name: "שינוי" }))).toEqual([403, "forbidden"]);
    // upsert by external_id only; status is derived, never written
    const again = await upsert(key.token, "deal", { external_id: "deal-1", amount_agorot: 50000 });
    expect([again.status, (again.body.data as Row).id, (again.body.data as Row).amount_agorot]).toEqual([200, deal, 50000]);
    expect(code(await upsert(key.token, "deal", { name: "x", match_on: "name" }))).toEqual([422, "match_missing"]);
    expect(code(await update(key.token, "deal", deal, { status: "won" }))).toEqual([422, "unknown_field"]);
    // APR: a 20% discount line; the member's move into won is refused with the hint, never bypassed; an admin wins it
    await asUser(m1.id, (q) => q("insert into public.deal_lines (organization_id, deal_id, description, unit_price_agorot, discount_bp) values ($1, $2, 'שורה', 10000, 2000)", [org, deal]));
    const refused = await update(key.token, "deal", deal, { stage_id: wonStage }, "win-1");
    expect([refused.status, refused.body.error?.code, refused.body.error?.hint]).toEqual([403, "approval_required", "approval:deal_required"]);
    expect(await asAdmin(async (q) => (await q("select status::text as s from public.deals where id = $1", [deal])).rows[0].s)).toBe("open");
    // the refusal is kept for the Idempotency-Key
    const replay = await update(key.token, "deal", deal, { stage_id: wonStage }, "win-1");
    expect([replay.status, replay.headers["Idempotent-Replayed"]]).toEqual([403, "true"]);
    const byAdmin = await update(tok(admin), "deal", deal, { stage_id: wonStage });
    expect([byAdmin.status, (byAdmin.body.data as Row).status]).toEqual([200, "won"]);
    // the bin: a manager of the team
    expect(code(await remove(key.token, "deal", deal))).toEqual([403, "forbidden"]);
    expect((await remove(tok(manager), "deal", deal)).status).toBe(200);
  });

  it("tasks: as the member, team rules, no upsert, the bin for managers", async () => {
    const key = await makeKey(m1);
    const a = await create(key.token, "task", { title: "להתקשר", due_at: "2027-01-05T10:00:00Z", company_id: await one("select id from public.companies where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null limit 1", [org, m1.id, teamT]) });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const task = (a.body.data as Row).id;
    expect(a.body.data).toMatchObject({ owner_id: m1.id, status: "open", created_by: m1.id });
    const done = await update(key.token, "task", task, { status: "done", outcome: "דיברנו" });
    expect([done.status, (done.body.data as Row).status]).toEqual([200, "done"]);
    expect((done.body.data as Row).completed_at).not.toBeNull();
    // a link to a record the member does not read is refused
    const hidden = await one("select id from public.companies where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null order by id limit 1", [org, m2.id, teamU]);
    expect((await create(key.token, "task", { title: "x", company_id: hidden })).status).toBe(403);
    expect(code(await upsert(key.token, "task", { title: "x", external_id: "t-1" }))).toEqual([405, "method_not_allowed"]);
    expect(code(await create(key.token, "task", { title: "x", completed_at: "2027-01-01T00:00:00Z" }))).toEqual([422, "unknown_field"]);
    expect(code(await remove(key.token, "task", task))).toEqual([403, "forbidden"]);
    const d = await remove(tok(manager), "task", task);
    expect([d.status, d.body.result]).toEqual([200, "deleted"]);
  });

  it("notes: type note on one record, the author's edit window, no mentions, no private flag, deleted for good", async () => {
    const key = await makeKey(m1);
    const company = await one("select id from public.companies where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null limit 1", [org, m1.id, teamT]);
    const a = await create(key.token, "note", { body: "נשמע טוב", company_id: company });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const note = (a.body.data as Row).id;
    expect(a.body.data).toMatchObject({ company_id: company, created_by: m1.id, is_private: false });
    expect(await asAdmin(async (q) => (await q("select type from public.activities where id = $1", [note])).rows[0].type)).toBe("note");
    // exactly one record, a body, no mention token, no private flag or type from the API
    for (const [body, c] of [
      [{ body: "x" }, "invalid_value"],
      [{ body: "x", company_id: company, deal_id: await one("select id from public.deals where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null limit 1", [org, m1.id, teamT]) }, "invalid_value"],
      [{ body: "  ", company_id: company }, "invalid_value"],
      [{ body: `שלום @[דנה](user:${m2.id})`, company_id: company }, "mention_not_allowed"],
      [{ body: "x", company_id: company, is_private: true }, "unknown_field"],
      [{ body: "x", company_id: company, type: "call" }, "unknown_field"],
    ] as const) {
      expect(code(await create(key.token, "note", body)), JSON.stringify(body)).toEqual([422, c]);
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'mention'", [m2.id]))).toBe(0);
    // a record the member does not read: refused
    const hidden = await one("select id from public.companies where organization_id = $1 and owner_id = $2 and team_id = $3 and deleted_at is null order by id limit 1", [org, m2.id, teamU]);
    expect((await create(key.token, "note", { body: "x", company_id: hidden })).status).toBe(403);
    // the author changes the body; the record is fixed; another member may only pin (activities_edit_window)
    const u = await update(key.token, "note", note, { body: "עודכן", is_pinned: true });
    expect([u.status, (u.body.data as Row).body]).toEqual([200, "עודכן"]);
    expect(code(await update(key.token, "note", note, { company_id: hidden }))).toEqual([422, "unknown_field"]);
    const other = await update(tok(manager), "note", note, { body: "של אחר" });
    expect([other.status, other.body.error?.hint]).toEqual([403, "note:pin_only"]);
    expect(code(await update(key.token, "note", note, { body: `@[דנה](user:${m2.id})` }))).toEqual([422, "mention_not_allowed"]);
    // a call log is not a note
    const call = await one("select id from public.activities where organization_id = $1 and type = 'call'", [org]);
    expect((await get(tok(owner), "note", call)).status).toBe(404);
    expect((await update(tok(owner), "note", call, { body: "x" })).status).toBe(404);
    // BACKLOG 17 (_api_note_delete_paste.sql): DELETE deletes the note for good under activities_delete (the author within
    // 24 hours, owners and admins always); a manager who did not write it may not
    expect(code(await remove(tok(manager), "note", note))).toEqual([403, "forbidden"]);
    const gone = await remove(key.token, "note", note);
    expect([gone.status, gone.body.result, gone.body.data]).toEqual([200, "deleted", { id: note, in_recycle_bin: false }]);
    expect((await get(tok(owner), "note", note)).status).toBe(404);
    expect(code(await upsert(tok(owner), "note", { body: "x" }))).toEqual([405, "method_not_allowed"]);
  });

  it("products: catalog rights, the plan key and quota, upsert by sku or external_id, DELETE archives", async () => {
    // a member may not edit the catalog
    expect(code(await create(tok(m1), "product", { name: "של חבר" }))).toEqual([403, "forbidden"]);
    const key = await makeKey(admin);
    const a = await create(key.token, "product", { name: "מוצר API", sku: "AB-1", price_agorot: 5000, external_id: "p-1" }, "prod-1");
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const product = (a.body.data as Row).id;
    const bySku = await upsert(key.token, "product", { sku: "ab-1", price_agorot: 6000, match_on: "sku" });
    expect([bySku.status, (bySku.body.data as Row).id, (bySku.body.data as Row).price_agorot]).toEqual([200, product, 6000]);
    const byExt = await upsert(key.token, "product", { external_id: "p-1", description: "תיאור" });
    expect([byExt.status, (byExt.body.data as Row).id]).toEqual([200, product]);
    // the same SKU on another product = 409
    expect(code(await create(key.token, "product", { name: "אחר", sku: "Ab-1" }))).toEqual([409, "conflict"]);
    // DELETE archives: the product stays readable with archived_at, and a second archive keeps the first time
    const d = await remove(key.token, "product", product, "arch-1");
    expect([d.status, d.body.result]).toEqual([200, "archived"]);
    const first = (d.body.data as Row).archived_at;
    expect(first).not.toBeNull();
    const again = await remove(key.token, "product", product, "arch-1");
    expect([again.status, again.body.result, again.headers["Idempotent-Replayed"], (again.body.data as Row).archived_at]).toEqual([200, "archived", "true", first]);
    expect((await remove(key.token, "product", product)).body.data).toMatchObject({ archived_at: first });
    expect((await get(tok(m1), "product", product)).status).toBe(200);
    // the quota and the plan key, as for a person
    const n = await asAdmin((q) => count(q, "select 1 from public.products where organization_id = $1", [org]));
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || jsonb_build_object('max_products', $2::int) where organization_id = $1", [org, n]));
    try {
      const over = await create(key.token, "product", { name: "מעל המכסה" });
      expect([over.status, over.body.error?.code, over.body.error?.hint]).toEqual([403, "plan_limit", "limit:max_products"]);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || '{\"max_products\": null}' where organization_id = $1", [org]));
    }
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"products\": false}' where organization_id = $1", [org]));
    try {
      expect((await create(key.token, "product", { name: "בלי מפתח" })).status).toBe(403);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"products\": true}' where organization_id = $1", [org]));
    }
  });

  it("Idempotency-Key on the new objects keeps only {id, result} and replays as the member", async () => {
    const key = await makeKey(admin);
    const a = await create(key.token, "company", { name: "פעם אחת בלבד" }, "co-once");
    const id = (a.body.data as Row).id;
    const kept = await asAdmin(async (q) => (await q<{ response: unknown }>("select response from app.api_idempotency where api_key_id = $1 and idem_key = 'co-once'", [key.id])).rows[0].response);
    expect(kept).toEqual({ id, result: "created" });
    const b = await create(key.token, "company", { name: "פעם אחת בלבד" }, "co-once");
    expect([b.status, (b.body.data as Row).id, b.headers["Idempotent-Replayed"]]).toEqual([201, id, "true"]);
    expect(await asAdmin((q) => count(q, "select 1 from public.companies where organization_id = $1 and name = 'פעם אחת בלבד'", [org]))).toBe(1);
  });

  it("concurrent upserts of a new external_id, SKU or tax_id make one record", async () => {
    const key = await makeKey(admin);
    const deals = await Promise.all([0, 1, 2].map((i) => upsert(key.token, "deal", { external_id: "race-deal", name: `מרוץ ${i}` })));
    expect(deals.map((a) => a.status).sort()).toEqual([200, 200, 201]);
    const products = await Promise.all([0, 1, 2].map((i) => upsert(key.token, "product", { sku: "RACE-1", name: `מרוץ ${i}` })));
    expect(products.map((a) => a.status).sort()).toEqual([200, 200, 201]);
    expect(await asAdmin((q) => count(q, "select 1 from public.products where organization_id = $1 and sku = 'RACE-1'", [org]))).toBe(1);
    // L1: a new tax_id, given in two forms, upserted at once: one company
    const byTax = await Promise.all(["12345674", "012345674", "12345674"].map((t, i) => upsert(key.token, "company", { tax_id: t, name: `מרוץ ח.פ ${i}`, match_on: "tax_id" })));
    expect(byTax.map((a) => a.status).sort()).toEqual([200, 200, 201]);
    expect(await asAdmin((q) => count(q, "select 1 from public.companies where organization_id = $1 and tax_id = '012345674'", [org]))).toBe(1);
  });

  it("a key of another business never reaches these records", async () => {
    const bKey = await makeKey(outsider, { target: orgB });
    const TABLES: Record<string, string> = { company: "companies", deal: "deals", task: "tasks", note: "activities", product: "products" };
    for (const [object, table] of Object.entries(TABLES)) {
      const ids = await apiIds(bKey.token, object);
      expect(await asAdmin((q) => count(q, `select 1 from public.${table} where id = any($1) and organization_id <> $2`, [ids, orgB])), object).toBe(0);
    }
    expect((await apiIds(bKey.token, "company")).length).toBe(1);
    const mine = (await apiIds(tok(owner), "company"))[0];
    expect((await get(bKey.token, "company", mine)).status).toBe(404);
    expect((await update(bKey.token, "company", mine, { city: "x" })).status).toBe(404);
  });
});
