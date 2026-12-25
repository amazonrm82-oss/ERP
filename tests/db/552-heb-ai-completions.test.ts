import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, defaultPipeline, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

/**
 * Backlog 17 (_heb_ai_completions.sql):
 * (1) public.record_edit_allowed(org, kind, id), the AI-05 / AIX-07 server check before a credit: the record's update
 *     policies (base rule, PRM-03 custom role, PRM-04 pipeline, REC-12 edit share). Each answer is compared with what an
 *     ordinary update of the same record by the same person really does.
 * (2) public.link_preview_public answers 'locale': 'en' for a quote whose customer prefers English, nothing new otherwise.
 */
describe("record_edit_allowed: the update policies' rule (AI-05)", () => {
  let owner: U, admin: U, manager: U, otherManager: U, m1: U, m2: U, viewer: U;
  let org: string;
  let teamT: string;
  let teamO: string;

  const allowed = (user: U, kind: string, id: string) =>
    asUser(user.id, async (q) => (await one<{ a: boolean }>(q, "select public.record_edit_allowed($1, $2, $3) as a", [org, kind, id])).a);
  // what an ordinary update does: 1 row = may edit, 0 rows = refused by RLS
  const updates = (user: U, table: string, id: string) =>
    asUser(user.id, async (q) => (await q(`update public.${table} set updated_at = updated_at where organization_id = $1 and id = $2 returning id`, [org, id])).rows.length === 1);
  async function both(user: U, kind: string, table: string, id: string): Promise<boolean> {
    const a = await allowed(user, kind, id);
    expect(a, `${kind} ${user.email}`).toBe(await updates(user, table, id));
    return a;
  }
  async function makeRole(scopes: unknown): Promise<string> {
    return asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, $2, 'member', $3) returning id", [
        org,
        `תפקיד ${Math.random().toString(36).slice(2, 8)}`,
        JSON.stringify(scopes),
      ])).id);
  }
  const assign = (user: U, role: string | null) => asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));

  beforeAll(async () => {
    owner = await createUser("rea-owner");
    org = await createOrg(owner.id, "עסק זכות עריכה");
    admin = await addMember(org, owner.id, "admin", "rea-admin");
    manager = await addMember(org, owner.id, "manager", "rea-manager");
    otherManager = await addMember(org, owner.id, "manager", "rea-other-manager");
    m1 = await addMember(org, owner.id, "member", "rea-m1");
    m2 = await addMember(org, owner.id, "member", "rea-m2");
    viewer = await addMember(org, owner.id, "viewer", "rea-viewer");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"record_sharing\": true}' where organization_id = $1", [org]);
      await q("update public.organizations set record_visibility = 'org' where id = $1", [org]);
      teamT = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'T') returning id", [org])).id;
      teamO = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'O') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false), ($1, $2, $5, false)", [org, teamT, manager.id, m1.id, m2.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, teamO, otherManager.id]);
    });
  });

  it("owners, admins, the owner of the record and the manager of its team may; a manager of another team, a colleague and a viewer may not", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד", owner_id: m1.id, team_id: teamT });
    expect(await both(owner, "lead", "leads", lead)).toBe(true);
    expect(await both(admin, "lead", "leads", lead)).toBe(true);
    expect(await both(m1, "lead", "leads", lead)).toBe(true);
    expect(await both(manager, "lead", "leads", lead)).toBe(true);
    expect(await both(otherManager, "lead", "leads", lead)).toBe(false);
    expect(await both(m2, "lead", "leads", lead)).toBe(false);
    expect(await both(viewer, "lead", "leads", lead)).toBe(false);
  });

  it("contacts, companies and deals by the same rule; a record in the bin or of another business is false", async () => {
    const contact = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'א', $2, $3) returning id", [org, m1.id, teamT])).id);
    const company = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id, team_id) values ($1, 'חברה', $2, $3) returning id", [org, m1.id, teamT])).id);
    const pipe = await defaultPipeline(org);
    const deal = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [
        org, pipe.pipelineId, pipe.stages.find((s) => s.kind === "open")!.id, m1.id, teamT,
      ])).id);
    for (const [kind, table, id] of [["contact", "contacts", contact], ["company", "companies", company], ["deal", "deals", deal]] as const) {
      expect(await both(m1, kind, table, id)).toBe(true);
      expect(await both(m2, kind, table, id)).toBe(false);
      expect(await both(otherManager, kind, table, id)).toBe(false);
      expect(await both(manager, kind, table, id)).toBe(true);
    }
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [contact]));
    expect(await allowed(owner, "contact", contact)).toBe(false);
    const stranger = await createUser("rea-stranger");
    const otherOrg = await createOrg(stranger.id, "עסק אחר");
    const foreign = await insertLead(stranger.id, otherOrg, { full_name: "זר" });
    expect(await allowed(owner, "lead", foreign)).toBe(false);
    expect(await asUser(stranger.id, async (q) => (await one<{ a: boolean }>(q, "select public.record_edit_allowed($1, 'lead', $2) as a", [org, foreign])).a)).toBe(false);
  });

  it("a custom role with edit none refuses the record's own owner; owners and admins are never narrowed", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד שלי", owner_id: m1.id, team_id: teamT });
    expect(await both(m1, "lead", "leads", lead)).toBe(true);
    const none = await makeRole({ lead: { edit: "none" } });
    await assign(m1, none);
    try {
      expect(await both(m1, "lead", "leads", lead)).toBe(false);
      // another type stays open
      const contact = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'ב', $2) returning id", [org, m1.id])).id);
      expect(await both(m1, "contact", "contacts", contact)).toBe(true);
      expect(await both(admin, "lead", "leads", lead)).toBe(true);
    } finally {
      await assign(m1, null);
    }
  });

  it("a live edit share lets a colleague edit; a view share and an ended share do not; a custom role still narrows a share", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד משותף", owner_id: m1.id, team_id: teamT });
    expect(await both(m2, "lead", "leads", lead)).toBe(false);
    const share = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view') returning id", [org, lead, m2.id])).id);
    expect(await both(m2, "lead", "leads", lead)).toBe(false);
    await asUser(owner.id, (q) => q("update public.record_shares set level = 'edit' where id = $1", [share]));
    expect(await both(m2, "lead", "leads", lead)).toBe(true);
    const none = await makeRole({ lead: { edit: "none" } });
    await assign(m2, none);
    try {
      expect(await both(m2, "lead", "leads", lead)).toBe(false);
    } finally {
      await assign(m2, null);
    }
    // the share ended
    await asAdmin((q) => q("delete from public.record_shares where id = $1", [share]));
    expect(await both(m2, "lead", "leads", lead)).toBe(false);
  });

  it("a business that cannot write answers false for everyone", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד", owner_id: m1.id });
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await allowed(owner, "lead", lead)).toBe(false);
      expect(await allowed(m1, "lead", lead)).toBe(false);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("a PRM-04 'view' rule on a pipeline refuses editing a deal in it, also for its own owner; owners and admins pass", async () => {
    const pipe = await defaultPipeline(org);
    const deal = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'עסקה בתהליך מוגבל', $2, $3, $4, $5) returning id", [
        org, pipe.pipelineId, pipe.stages.find((s) => s.kind === "open")!.id, m1.id, teamT,
      ])).id);
    expect(await both(m1, "deal", "deals", deal)).toBe(true);
    const rule = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'view') returning id", [org, pipe.pipelineId, m1.id])).id);
    try {
      // the deal is still read (view), so the refusal is the edit rule, not visibility
      expect(await asUser(m1.id, async (q) => (await q("select 1 from public.deals where id = $1", [deal])).rows.length)).toBe(1);
      expect(await both(m1, "deal", "deals", deal)).toBe(false);
      expect(await both(owner, "deal", "deals", deal)).toBe(true);
      expect(await both(admin, "deal", "deals", deal)).toBe(true);
    } finally {
      await asUser(owner.id, (q) => q("delete from public.pipeline_access where id = $1", [rule]));
      await asUser(owner.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, pipe.pipelineId]));
    }
    expect(await both(m1, "deal", "deals", deal)).toBe(true);
  });

  it("an unknown kind is refused; anon may not call it; it is invoker", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.record_edit_allowed($1, 'task', $1)", [org])))).code).toBe("22023");
    expect((await pgError(asAnon((q) => q("select public.record_edit_allowed($1, 'lead', $1)", [org])))).code).toBe("42501");
    const def = await asAdmin(async (q) => (await one<{ secdef: boolean }>(q, "select prosecdef as secdef from pg_proc where oid = 'public.record_edit_allowed(uuid,text,uuid)'::regprocedure")).secdef);
    expect(def).toBe(false);
  });
});

describe("link_preview_public in the customer's language (HEB-07)", () => {
  let owner: { id: string };
  let org: string;
  let pipe: Awaited<ReturnType<typeof defaultPipeline>>;

  beforeAll(async () => {
    owner = await createUser("lpl-owner");
    org = await createOrg(owner.id, "עסק תצוגה");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"quotes\": true}' where organization_id = $1", [org]));
    await asUser(owner.id, (q) =>
      q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]),
    );
    pipe = await defaultPipeline(org);
  });

  const quoteFor = (pref: string | null) =>
    asUser(owner.id, async (q) => {
      const contact = (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, preferred_locale) values ($1, 'Dana', $2) returning id", [org, pref])).id;
      const deal = (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עבודה', $2, $3, $4) returning id", [
        org, pipe.pipelineId, pipe.stages.find((s) => s.kind === "open")!.id, contact,
      ])).id;
      const quote = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot, position) values ($1, $2, 'עבודה', 1, 10000, 1)", [org, quote]);
      await q("select public.quote_send($1, $2)", [org, quote]);
      const token = (await one<{ t: string }>(q, "select public.quote_link_create($1, $2) as t", [org, quote])).t;
      return { contact, token };
    });
  const preview = (token: string) =>
    asService(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select public.link_preview_public('quote', $1, null) as p", [token])).p);

  it("answers locale 'en' only for an English customer, keeps it after the customer is purged, and changes nothing else", async () => {
    const en = await quoteFor("en");
    const he = await quoteFor(null);
    const enAnswer = await preview(en.token);
    expect(enAnswer.locale).toBe("en");
    const heAnswer = await preview(he.token);
    expect(heAnswer).not.toHaveProperty("locale");
    expect(Object.keys(heAnswer).sort()).toEqual(["business", "kind", "logo"]);
    expect({ ...enAnswer, locale: undefined }).toEqual({ ...heAnswer, locale: undefined });
    // the kept language on the link, as quote_public answers it
    await asAdmin((q) => q("delete from public.contacts where id = $1", [en.contact]));
    expect((await preview(en.token)).locale).toBe("en");
    // an unknown token stays not found, with nothing more
    expect(await preview("x".repeat(64))).toEqual({ not_found: true });
  });
});
