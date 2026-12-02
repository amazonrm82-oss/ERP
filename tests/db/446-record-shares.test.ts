import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * REC-12 (migration 021439; owner (584) ב, (585) א, (586) ב, (587) ב): one record shared with one member as a viewer or an
 * editor, optionally until a day. Owners, admins and team managers share; an editor edits only; pro and up. A share is the
 * one permissive addition; PRM-03's custom roles and PRM-04's pipeline rules stay hard limits.
 */
describe("record sharing (REC-12)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, viewer: U, outsider: U;
  let org: string, orgB: string;
  let team: string;
  const ids: Record<string, string> = {};

  const share = (as: U, column: string, record: string, user: U, level: string, endsOn: string | null = null) =>
    asUser(as.id, async (q) => (await q<{ id: string }>(
      `insert into public.record_shares (organization_id, ${column}, user_id, level, ends_on) values ($1, $2, $3, $4, $5) returning id`,
      [org, record, user.id, level, endsOn])).rows[0].id);
  const sees = (user: U, table: string, id: string) =>
    asUser(user.id, async (q) => (await q(`select id from public.${table} where id = $1`, [id])).rowCount);
  const edits = (user: U, table: string, id: string) =>
    asUser(user.id, async (q) => (await q(`update public.${table} set owner_id = owner_id where id = $1 returning id`, [id])).rowCount);

  beforeAll(async () => {
    owner = await createUser("rs-owner");
    org = await createOrg(owner.id, "עסק שיתופים");
    admin = await addMember(org, owner.id, "admin", "rs-admin");
    manager = await addMember(org, owner.id, "manager", "rs-manager");
    m1 = await addMember(org, owner.id, "member", "rs-m1");
    m2 = await addMember(org, owner.id, "member", "rs-m2");
    viewer = await addMember(org, owner.id, "viewer", "rs-viewer");
    outsider = await createUser("rs-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    const status = await defaultLeadStatus(org);
    const pipe = await defaultPipeline(org);
    await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"record_sharing\": true, \"custom_roles\": true, \"granular_permissions\": true}' where organization_id = $1", [org]);
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'T') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, manager.id, m2.id]);
      ids.lead = (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, owner_id, team_id) values ($1, $2, 'ליד של m2', $3, $4) returning id", [org, status, m2.id, team])).rows[0].id;
      ids.other = (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד של בעלים', $3) returning id", [org, status, owner.id])).rows[0].id;
      ids.contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'איש', $2) returning id", [org, m2.id])).rows[0].id;
      ids.company = (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה', $2) returning id", [org, m2.id])).rows[0].id;
      ids.deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipe.pipelineId, pipe.stages[0].id, m2.id])).rows[0].id;
      await q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'הערה', $2)", [org, ids.lead]);
    });
  });

  it.each([
    ["leads", "lead_id", "lead"],
    ["contacts", "contact_id", "contact"],
    ["companies", "company_id", "company"],
    ["deals", "deal_id", "deal"],
  ] as const)("%s: a viewer share reads, an editor share edits, removing it ends both", async (table, column, key) => {
    expect([await sees(m1, table, ids[key]), await edits(m1, table, ids[key])]).toEqual([0, 0]);
    const view = await share(owner, column, ids[key], m1, "view");
    expect([await sees(m1, table, ids[key]), await edits(m1, table, ids[key])]).toEqual([1, 0]);
    await asUser(owner.id, (q) => q("update public.record_shares set level = 'edit' where id = $1", [view]));
    expect([await sees(m1, table, ids[key]), await edits(m1, table, ids[key])]).toEqual([1, 1]);
    // (585) א: an editor edits only: no owner or team change and no recycle bin
    expect((await pgError(asUser(m1.id, (q) => q(`update public.${table} set owner_id = $2 where id = $1`, [ids[key], m1.id])))).code).toBe("42501");
    expect((await pgError(asUser(m1.id, (q) => q(`update public.${table} set deleted_at = now() where id = $1`, [ids[key]])))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q(`delete from public.${table} where id = $1`, [ids[key]])).rowCount)).toBe(0);
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [view]));
    expect([await sees(m1, table, ids[key]), await edits(m1, table, ids[key])]).toEqual([0, 0]);
  });

  it.each([
    ["leads", "lead_id", "lead"],
    ["contacts", "contact_id", "contact"],
    ["companies", "company_id", "company"],
    ["deals", "deal_id", "deal"],
  ] as const)("(review H1) %s: an owner who also holds an edit share still cannot hand the record away", async (table, column, key) => {
    const id = await share(owner, column, ids[key], m1, "edit");
    // the share came first; the owner then gave the record to m1
    await asAdmin((q) => q(`update public.${table} set owner_id = $2 where id = $1`, [ids[key], m1.id]));
    try {
      expect((await pgError(asUser(m1.id, (q) => q(`update public.${table} set owner_id = $2 where id = $1`, [ids[key], m2.id])))).code).toBe("42501");
      // a new share for someone who already edits the record is refused
      expect((await pgError(share(owner, column, ids[key], m1, "view"))).hint).toBe("record_share:already_edits");
    } finally {
      await asAdmin((q) => q(`update public.${table} set owner_id = $2, team_id = $3 where id = $1`, [ids[key], m2.id, key === "lead" ? team : null]));
      await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
    }
  });

  it("(review M2) a manager shares only what their own custom role lets them edit", async () => {
    const role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'מנהל צר', 'manager', '{\"lead\": {\"edit\": \"own\"}}') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, manager.id, role]));
    try {
      expect((await pgError(share(manager, "lead_id", ids.lead, m1, "view"))).code).toBe("42501");
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, manager.id]));
    }
    const id = await share(manager, "lead_id", ids.lead, m1, "view");
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
  });

  it("(629) ב: the member it is shared with gets a bell notice of kind record_shared, which they can mute", async () => {
    const notices = () =>
      asAdmin(async (q) => (await q<{ title: string; body: string; entity_type: string; entity_id: string }>(
        "select title, body, entity_type, entity_id from public.notifications where organization_id = $1 and user_id = $2 and type = 'record_shared' order by created_at", [org, m1.id])).rows);
    const before = (await notices()).length;
    const id = await share(owner, "contact_id", ids.contact, m1, "view");
    const after = await notices();
    expect(after).toHaveLength(before + 1);
    expect(after[after.length - 1]).toMatchObject({ title: "רשומה שותפה איתך", entity_type: "contact", entity_id: ids.contact });
    expect(after[after.length - 1].body).toContain("איש");
    expect(after[after.length - 1].body).toContain("rs-owner");
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
    // muted: no notice
    await asUser(m1.id, (q) => q("select public.set_notification_settings($1, '{}'::text[], false, null, null)", [["record_shared"]]));
    const again = await share(owner, "contact_id", ids.contact, m1, "view");
    expect(await notices()).toHaveLength(before + 1);
    await asUser(m1.id, (q) => q("select public.set_notification_settings('{}'::text[], '{}'::text[], false, null, null)"));
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [again]));
  });

  it("delta review LOW-1: a share is refused when the member's own role or a pipeline rule hides the record (no notice)", async () => {
    const role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'בלי אנשי קשר', 'member', '{\"contact\": {\"view\": \"none\"}}') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m1.id, role]));
    const count = async () => Number((await asAdmin((q) => q<{ n: string }>("select count(*) as n from public.notifications where user_id = $1 and type = 'record_shared'", [m1.id]))).rows[0].n);
    const before = await count();
    try {
      expect((await pgError(share(owner, "contact_id", ids.contact, m1, "view"))).hint).toBe("record_share:recipient_hidden");
      expect(await count()).toBe(before);
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, m1.id]));
    }
    const pipe = await defaultPipeline(org);
    const rule = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'manager', 'edit') returning id", [org, pipe.pipelineId])).rows[0].id);
    try {
      expect((await pgError(share(owner, "deal_id", ids.deal, m1, "view"))).hint).toBe("record_share:recipient_hidden");
    } finally {
      await asUser(owner.id, (q) => q("delete from public.pipeline_access where id = $1", [rule]));
      await asUser(owner.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, pipe.pipelineId]));
    }
  });

  it("children follow a shared record; other records stay hidden", async () => {
    const id = await share(owner, "lead_id", ids.lead, m1, "view");
    expect((await asUser(m1.id, (q) => q("select id from public.activities where lead_id = $1", [ids.lead]))).rowCount).toBe(1);
    expect(await sees(m1, "leads", ids.other)).toBe(0);
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
    expect((await asUser(m1.id, (q) => q("select id from public.activities where lead_id = $1", [ids.lead]))).rowCount).toBe(0);
  });

  it("(584) ב: owners, admins and the record's team manager share; members and viewers do not", async () => {
    const byManager = await share(manager, "lead_id", ids.lead, m1, "view");
    const byAdmin = await share(admin, "contact_id", ids.contact, m1, "view");
    // the manager does not manage the owner's lead
    expect((await pgError(share(manager, "lead_id", ids.other, m1, "view"))).code).toBe("42501");
    expect((await pgError(share(m2, "contact_id", ids.contact, m1, "view"))).code).toBe("42501");
    expect((await pgError(share(viewer, "lead_id", ids.lead, m2, "view"))).code).toBe("42501");
    // the member it is shared with reads and may leave it; another member sees nothing of it
    expect((await asUser(m1.id, (q) => q("select id from public.record_shares where id = $1", [byManager]))).rowCount).toBe(1);
    expect((await asUser(m2.id, (q) => q("select id from public.record_shares where id = $1", [byManager]))).rowCount).toBe(0);
    expect((await asUser(m1.id, (q) => q("update public.record_shares set level = 'edit' where id = $1 returning id", [byManager]))).rowCount).toBe(0);
    expect((await asUser(m1.id, (q) => q("delete from public.record_shares where id = $1", [byManager]))).rowCount).toBe(1);
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [byAdmin]));
  });

  it("the member, the level, the day, oneself and the plan", async () => {
    expect((await pgError(share(owner, "lead_id", ids.lead, viewer, "edit"))).hint).toBe("record_share:viewer_edit");
    expect((await pgError(share(owner, "lead_id", ids.lead, owner, "view"))).hint).toBe("record_share:self");
    expect((await pgError(share(owner, "lead_id", ids.lead, m1, "view", "2000-01-01"))).hint).toBe("record_share:ends_on");
    expect((await pgError(share(owner, "lead_id", ids.lead, outsider, "view"))).hint).toBe("record_share:member");
    // a viewer may be shared as a viewer
    const v = await share(owner, "lead_id", ids.lead, viewer, "view");
    expect(await sees(viewer, "leads", ids.lead)).toBe(1);
    // (586) ב: a share past its last day gives nothing
    const ended = await share(owner, "lead_id", ids.lead, m1, "view", "2999-01-01");
    expect(await sees(m1, "leads", ids.lead)).toBe(1);
    await asAdmin((q) => q("update public.record_shares set ends_on = current_date - 2 where id = $1", [ended]));
    expect(await sees(m1, "leads", ids.lead)).toBe(0);
    // (587) ב: without the key a share gives nothing and only removing it works
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"record_sharing\": false}' where organization_id = $1", [org]));
    try {
      expect(await sees(viewer, "leads", ids.lead)).toBe(0);
      expect((await pgError(share(owner, "contact_id", ids.contact, m1, "view"))).hint).toBe("feature:record_sharing");
      expect((await asUser(owner.id, (q) => q("delete from public.record_shares where id = any($1::uuid[])", [[v, ended]]))).rowCount).toBe(2);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"record_sharing\": true}' where organization_id = $1", [org]));
    }
  });

  it("a share never passes a custom role or a pipeline rule (hard limits)", async () => {
    const id = await share(owner, "deal_id", ids.deal, m1, "edit");
    expect(await sees(m1, "deals", ids.deal)).toBe(1);
    const role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'רק שלי', 'member', '{\"deal\": {\"view\": \"own\"}}') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, m1.id, role]));
    expect(await sees(m1, "deals", ids.deal)).toBe(0);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, m1.id]));
    const pipe = await defaultPipeline(org);
    const rule = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, role, level) values ($1, $2, 'role', 'manager', 'edit') returning id", [org, pipe.pipelineId])).rows[0].id);
    expect(await sees(m1, "deals", ids.deal)).toBe(0);
    await asUser(owner.id, (q) => q("delete from public.pipeline_access where id = $1", [rule]));
    // the pipeline stays closed until an owner or admin opens it again (review H2)
    expect(await sees(m1, "deals", ids.deal)).toBe(0);
    await asUser(owner.id, (q) => q("select public.pipeline_access_open($1, $2)", [org, pipe.pipelineId]));
    expect(await sees(m1, "deals", ids.deal)).toBe(1);
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
  });

  it("another business sees no share and cannot share A's record", async () => {
    const id = await share(owner, "lead_id", ids.lead, m1, "view");
    expect((await asUser(outsider.id, (q) => q("select id from public.record_shares where organization_id = $1", [org]))).rowCount).toBe(0);
    expect((await asUser(outsider.id, (q) => q("delete from public.record_shares where id = $1", [id]))).rowCount).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, ids.lead, outsider.id])))).code).toBe("42501");
    // a share in B naming A's lead fails the composite key
    const memberB = await addMember(orgB, outsider.id, "member", "rs-b");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"record_sharing\": true}' where organization_id = $1", [orgB]));
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [orgB, ids.lead, memberB.id])))).code).toBeDefined();
    expect(await sees(memberB, "leads", ids.lead)).toBe(0);
    await asUser(owner.id, (q) => q("delete from public.record_shares where id = $1", [id]));
  });
});

/**
 * REC-12: the shares are one set per statement behind one cheap first question, so a large list stays within test 371's
 * bound. 30,000 leads in 'own' visibility, 500 of them shared with one member; analyzed first.
 */
describe("record sharing on a large business (REC-12)", () => {
  let owner: U, shared: U, plain: U;
  let org: string;
  const LEADS = 30000;
  const BOUND_MS = 3000;

  beforeAll(async () => {
    owner = await createUser("rss-owner");
    org = await createOrg(owner.id, "עסק גדול");
    shared = await addMember(org, owner.id, "member", "rss-shared");
    plain = await addMember(org, owner.id, "member", "rss-plain");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"record_sharing\": true}' where organization_id = $1", [org]);
      await q("set local session_replication_role = replica");
      await q(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, created_at)
         select $1, $2, 'ליד ' || g, $3, now() - g * interval '1 minute' from generate_series(1, $4) g`,
        [org, status, owner.id, LEADS],
      );
      await q("set local session_replication_role = origin");
      await q(
        "insert into public.record_shares (organization_id, lead_id, user_id, level) select $1, id, $2, 'view' from public.leads where organization_id = $1 order by id limit 500",
        [org, shared.id],
      );
    });
    await asAdmin((q) => q("analyze public.leads, public.record_shares, public.memberships"));
  });

  it.each([
    ["member with 500 shares", () => shared, 500],
    ["member with none", () => plain, 0],
  ])("%s: count and first page within the bound", async (name, who, expected) => {
    const time = async (sql: string) => {
      const started = Date.now();
      const rows = await asUser(who().id, async (q) => (await q<{ n: string }>(sql, [org])).rows, { aal: "aal1" });
      return { took: Date.now() - started, rows };
    };
    const count = await time("select count(*) as n from public.leads where organization_id = $1 and deleted_at is null");
    const page = await time("select id as n from public.leads where organization_id = $1 and deleted_at is null order by created_at desc, id desc limit 51");
    console.info(`REC-12 ${name}: count ${count.took} ms, page ${page.took} ms`);
    expect(Number(count.rows[0].n)).toBe(expected);
    expect(count.took).toBeLessThan(BOUND_MS);
    expect(page.took).toBeLessThan(BOUND_MS);
  });
});
