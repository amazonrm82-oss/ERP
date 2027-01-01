import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Inside one organization: what each role sees and may do, under each of the
 * three visibility settings (org / team / own).
 */
describe("roles and record visibility", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U, viewer: U;
  let org: string;
  let team: string;
  let leadM1: string;
  let leadM2: string;

  const setVisibility = (v: "org" | "team" | "own") =>
    asUser(owner.id, (q) => q("update public.organizations set record_visibility = $1 where id = $2", [v, org]));

  const sees = (userId: string, leadId: string) =>
    asUser(userId, async (q) => (await count(q, "select 1 from public.leads where id = $1", [leadId])) === 1);

  beforeAll(async () => {
    owner = await createUser("owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin");
    manager = await addMember(org, owner.id, "manager");
    m1 = await addMember(org, owner.id, "member", "m1");
    m2 = await addMember(org, owner.id, "member", "m2");
    viewer = await addMember(org, owner.id, "viewer");

    team = await asUser(admin.id, async (q) => {
      const t = (
        await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות צפון') returning id", [org])
      ).rows[0].id;
      await q(
        "insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)",
        [org, t, manager.id, m1.id],
      );
      return t;
    });

    leadM1 = await insertLead(m1.id, org, { full_name: "ליד של m1", team_id: team });
    leadM2 = await insertLead(m2.id, org, { full_name: "ליד של m2" });
  });

  it("a new record belongs to whoever created it", async () => {
    const owners = await asAdmin(async (q) =>
      (await q<{ id: string; owner_id: string }>("select id, owner_id from public.leads where id = any($1)", [[leadM1, leadM2]])).rows,
    );
    expect(owners.find((r) => r.id === leadM1)?.owner_id).toBe(m1.id);
    expect(owners.find((r) => r.id === leadM2)?.owner_id).toBe(m2.id);
  });

  it("visibility 'org': everyone reads everything, members edit only their own", async () => {
    await setVisibility("org");
    for (const u of [owner, admin, manager, m1, m2, viewer]) {
      expect(await sees(u.id, leadM1), `${u.email} reads leadM1`).toBe(true);
    }
    await asUser(m2.id, async (q) => {
      expect((await q("update public.leads set campaign = 'x' where id = $1", [leadM1])).rowCount).toBe(0);
      expect((await q("update public.leads set campaign = 'x' where id = $1", [leadM2])).rowCount).toBe(1);
    });
  });

  it("visibility 'own': members see only their own, managers their team, admins all", async () => {
    await setVisibility("own");
    expect(await sees(m1.id, leadM1)).toBe(true);
    expect(await sees(m1.id, leadM2)).toBe(false);
    expect(await sees(m2.id, leadM1)).toBe(false);
    expect(await sees(manager.id, leadM1)).toBe(true); // manages the lead's team
    expect(await sees(manager.id, leadM2)).toBe(false); // lead has no team
    expect(await sees(admin.id, leadM1)).toBe(true);
    expect(await sees(admin.id, leadM2)).toBe(true);
    expect(await sees(owner.id, leadM2)).toBe(true);
    expect(await sees(viewer.id, leadM1)).toBe(false);
  });

  it("visibility 'team': team mates see each other's records", async () => {
    await setVisibility("team");
    expect(await sees(m2.id, leadM1)).toBe(false);
    await asUser(admin.id, (q) =>
      q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, m2.id]),
    );
    expect(await sees(m2.id, leadM1)).toBe(true);
    // reading is not editing
    await asUser(m2.id, async (q) => {
      expect((await q("update public.leads set campaign = 'y' where id = $1", [leadM1])).rowCount).toBe(0);
    });
    await asUser(admin.id, (q) => q("delete from public.team_members where team_id = $1 and user_id = $2", [team, m2.id]));
  });

  it("timeline notes follow the record's visibility", async () => {
    await setVisibility("own");
    await asUser(m1.id, (q) =>
      q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'סודי', $2)", [org, leadM1]),
    );
    await asUser(m2.id, async (q) => {
      expect(await count(q, "select 1 from public.activities where lead_id = $1", [leadM1])).toBe(0);
    });
    const blocked = await pgError(
      asUser(m2.id, (q) =>
        q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'x', $2)", [org, leadM1]),
      ),
    );
    expect(blocked.code).toBe("42501");
    await asUser(manager.id, async (q) => {
      expect(await count(q, "select 1 from public.activities where lead_id = $1", [leadM1])).toBe(1);
    });
  });

  it("a private note is seen by its author and the owners/admins only, at every visibility (GAP-05)", async () => {
    await setVisibility("org");
    const id = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.activities (organization_id, type, body, lead_id, is_private) values ($1, 'note', 'פרטית', $2, true) returning id",
          [org, leadM1],
        )
      ).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.activities where id = $1", [id]));
    for (const u of [m1, owner, admin]) expect(await seen(u), u.email).toBe(1);
    // the manager of the lead's team, a colleague who sees the lead, and a viewer do not
    for (const u of [manager, m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await asAdmin((q) => q("delete from public.activities where id = $1", [id]));
  });

  it("followers: whoever reads a record may follow it, for themselves only, and removes only their own row (REC-03)", async () => {
    await setVisibility("own");
    const follow = (u: U, lead: string) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string; user_id: string }>("insert into public.record_followers (organization_id, lead_id) values ($1, $2) returning id, user_id", [org, lead])).rows[0],
      );
    const followersSeen = (u: U, lead: string) => asUser(u.id, (q) => count(q, "select 1 from public.record_followers where lead_id = $1", [lead]));

    // a record the caller does not see cannot be followed
    expect((await pgError(follow(m2, leadM1))).code).toBe("42501");
    expect((await pgError(follow(viewer, leadM1))).code).toBe("42501");
    // the row is the caller's own: user_id comes from the session and cannot be sent
    const mine = await follow(m1, leadM1);
    expect(mine.user_id).toBe(m1.id);
    const forged = await pgError(
      asUser(m1.id, (q) => q("insert into public.record_followers (organization_id, lead_id, user_id) values ($1, $2, $3)", [org, leadM2, m2.id])),
    );
    expect(forged.code).toBe("42501");
    // following twice is refused
    expect((await pgError(follow(m1, leadM1))).code).toBe("23505");
    // the manager of the lead's team and a viewer (under 'org') may follow
    await follow(manager, leadM1);
    await setVisibility("org");
    const viewerRow = await follow(viewer, leadM1);

    // who follows is seen by whoever sees the record, and by nobody else
    expect(await followersSeen(m2, leadM1)).toBe(3);
    await setVisibility("own");
    expect(await followersSeen(m2, leadM1)).toBe(0);
    expect(await followersSeen(manager, leadM1)).toBe(3);
    expect(await followersSeen(owner, leadM1)).toBe(3);

    // nobody changes a follow row; nobody removes someone else's, not even an admin
    const update = await pgError(asUser(m1.id, (q) => q("update public.record_followers set created_at = now() where id = $1", [mine.id])));
    expect(update.code).toBe("42501");
    await setVisibility("org");
    for (const u of [m2, manager, admin, owner]) {
      await asUser(u.id, async (q) => expect((await q("delete from public.record_followers where id = $1", [mine.id])).rowCount, u.email).toBe(0));
    }
    // their own row goes, even when they no longer see the record
    await setVisibility("own");
    await asUser(viewer.id, async (q) => expect((await q("delete from public.record_followers where id = $1", [viewerRow.id])).rowCount).toBe(1));
    await asUser(m1.id, async (q) => expect((await q("delete from public.record_followers where id = $1", [mine.id])).rowCount).toBe(1));
    await asAdmin((q) => q("delete from public.record_followers where organization_id = $1", [org]));
  });

  it("a viewer cannot create or change anything", async () => {
    await setVisibility("org");
    const insert = await pgError(insertLead(viewer.id, org));
    expect(insert.code).toBe("42501");
    await asUser(viewer.id, async (q) => {
      expect((await q("update public.leads set campaign = 'v' where id = $1", [leadM1])).rowCount).toBe(0);
    });
    const note = await pgError(
      asUser(viewer.id, (q) =>
        q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'note', 'x', $2)", [org, leadM1]),
      ),
    );
    expect(note.code).toBe("42501");
    const task = await pgError(
      asUser(viewer.id, (q) => q("insert into public.tasks (organization_id, title) values ($1, 'x')", [org])),
    );
    expect(task.code).toBe("42501");
  });

  it("a member cannot hand a record to someone else; a manager can, inside the team", async () => {
    const member = await pgError(
      asUser(m1.id, (q) => q("update public.leads set owner_id = $1 where id = $2", [m2.id, leadM1])),
    );
    expect(member.code).toBe("42501");

    await asUser(manager.id, async (q) => {
      expect((await q("update public.leads set owner_id = $1 where id = $2", [m2.id, leadM1])).rowCount).toBe(1);
      expect((await q("update public.leads set owner_id = $1 where id = $2", [m1.id, leadM1])).rowCount).toBe(1);
    });
  });

  it("recycle bin: members cannot delete, managers can for their team, admins purge", async () => {
    const member = await pgError(
      asUser(m1.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [leadM1])),
    );
    expect(member.code).toBe("42501");

    await asUser(manager.id, async (q) => {
      expect((await q("update public.leads set deleted_at = now() where id = $1", [leadM1])).rowCount).toBe(1);
      expect((await q("update public.leads set deleted_at = null where id = $1", [leadM1])).rowCount).toBe(1);
    });

    // a hard delete works only for an admin and only from the recycle bin
    const victim = await insertLead(m1.id, org, { full_name: "למחיקה" });
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.leads where id = $1", [victim])).rowCount).toBe(0);
      await q("update public.leads set deleted_at = now() where id = $1", [victim]);
    });
    await asUser(manager.id, async (q) => {
      expect((await q("delete from public.leads where id = $1", [victim])).rowCount).toBe(0);
    });
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.leads where id = $1", [victim])).rowCount).toBe(1);
    });
  });

  it("product costs: owners, admins and managers read them, members and viewers do not; only owners and admins write them (PRD-06)", async () => {
    const product = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר עם עלות', 1000) returning id", [org])).rows[0].id,
    );
    await asUser(admin.id, (q) => q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 400)", [org, product]));
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.product_costs where product_id = $1", [product]));
    for (const u of [owner, admin, manager]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m1, m2, viewer]) expect(await seen(u), u.email).toBe(0);
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.product_costs set cost_agorot = 1 where product_id = $1", [product])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.product_costs set cost_agorot = 450 where product_id = $1", [product])).rowCount)).toBe(1);
  });

  it("a deal line keeps its product's cost: those who see costs read and edit it while the deal is open; nobody else sees it (PRD-06)", async () => {
    const product = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר לשורה', 1000) returning id", [org])).rows[0].id,
    );
    await asUser(owner.id, (q) => q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 300)", [org, product]));
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stages = (await asAdmin((q) => q<{ id: string; kind: string }>("select id, kind from public.stages where pipeline_id = $1 order by position", [pipe]))).rows;
    const deal = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם עלות', $2, $3) returning id", [
          org,
          pipe,
          stages.find((s) => s.kind === "open")!.id,
        ])
      ).rows[0].id,
    );
    // a member who may not see costs adds the line: the copy is taken anyway
    const line = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.deal_lines (organization_id, deal_id, product_id, description, unit_price_agorot, price_source) values ($1, $2, $3, 'מוצר', 1000, 'product') returning id",
          [org, deal, product],
        )
      ).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.deal_line_costs where deal_line_id = $1", [line]));
    for (const u of [owner, admin, manager]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m1, m2, viewer]) expect(await seen(u), u.email).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ c: string }>("select cost_agorot as c from public.deal_line_costs where deal_line_id = $1", [line])).rows[0].c)).toBe("300");
    // the member who owns the deal cannot write it; the owner can, while the deal is open
    expect(await asUser(m1.id, async (q) => (await q("update public.deal_line_costs set cost_agorot = 1 where deal_line_id = $1", [line])).rowCount)).toBe(0);
    for (const u of [m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("delete from public.deal_line_costs where deal_line_id = $1", [line])).rowCount), u.email).toBe(0);
      expect((await pgError(asUser(u.id, (q) => q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 1)", [org, line])))).code, u.email).toBe("42501");
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.deal_line_costs set cost_agorot = 350 where deal_line_id = $1", [line])).rowCount)).toBe(1);
    // a closed deal is locked, for everyone
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stages.find((s) => s.kind === "won")!.id]));
    expect(await asUser(owner.id, async (q) => (await q("update public.deal_line_costs set cost_agorot = 1 where deal_line_id = $1", [line])).rowCount)).toBe(0);
    expect(await asUser(owner.id, async (q) => (await q("delete from public.deal_line_costs where deal_line_id = $1", [line])).rowCount)).toBe(0);
    expect(await seen(owner)).toBe(1);
  });

  it("quotes follow their deal: its editors write, readers only read, a viewer never writes (QUO-01)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה להצעה', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const quote = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.quotes where id = $1", [quote]));
    const edits = (u: U) => asUser(u.id, async (q) => (await q("update public.quotes set notes = 'x' where id = $1", [quote])).rowCount);
    for (const u of [owner, admin, m1]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(1);
    }
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(0);
    }
  });

  it("a quote's payment schedule follows the quote: its editors write, readers only read (GAP-09; the lock once sent is in test 155)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה ללוח תשלומים', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const quote = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה עם לוח', $2) returning id", [org, deal])).rows[0].id,
    );
    const step = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.quote_payment_steps (organization_id, quote_id, name, percent_bp, milestone) values ($1, $2, 'מקדמה', 3000, 'בחתימה') returning id", [
          org,
          quote,
        ])
      ).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.quote_payment_steps where id = $1", [step]));
    const edits = (u: U) => asUser(u.id, async (q) => (await q("update public.quote_payment_steps set name = 'מקדמה' where id = $1", [step])).rowCount);
    const adds = (u: U) => pgError(asUser(u.id, (q) => q("insert into public.quote_payment_steps (organization_id, quote_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [org, quote])));
    for (const u of [owner, admin, m1]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(1);
    }
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.quote_payment_steps where id = $1", [step])).rowCount), u.email).toBe(0);
      expect((await adds(u)).code, u.email).toBe("42501");
    }
  });

  it("an order and its lines follow the deal: its editors write, readers only read, a viewer seat never writes (ORD-01)", async () => {
    await setVisibility("own");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"orders\": true}' where organization_id = $1", [org]));
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה להזמנה', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח להזמנה') returning id", [org])).rows[0].id,
    );
    const order = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [org, deal, contact])).rows[0].id,
    );
    const line = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot) values ($1, $2, 'שורה', 100) returning id", [org, order])).rows[0].id,
    );
    // ORD-04: the payment steps follow the order like its lines
    const step = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.order_payment_steps (organization_id, order_id, name, percent_bp, milestone) values ($1, $2, 'מקדמה', 3000, 'באישור') returning id", [org, order])).rows[0].id,
    );
    const seenStep = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.order_payment_steps where id = $1", [step]));
    const editsStep = (u: U) => asUser(u.id, async (q) => (await q("update public.order_payment_steps set name = 'מקדמה' where id = $1", [step])).rowCount);
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.orders where id = $1", [order]));
    const seenLine = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.order_lines where id = $1", [line]));
    const edits = (u: U) => asUser(u.id, async (q) => (await q("update public.orders set notes = 'x' where id = $1", [order])).rowCount);
    const editsLine = (u: U) => asUser(u.id, async (q) => (await q("update public.order_lines set name = 'שורה' where id = $1", [line])).rowCount);
    for (const u of [owner, admin, m1]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await seenLine(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(1);
      expect(await editsLine(u), u.email).toBe(1);
      expect(await seenStep(u), u.email).toBe(1);
      expect(await editsStep(u), u.email).toBe(1);
    }
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(0);
      expect(await seenLine(u), u.email).toBe(0);
      expect(await seenStep(u), u.email).toBe(0);
    }
    await setVisibility("org");
    try {
      for (const u of [m2, viewer]) {
        expect(await seen(u), u.email).toBe(1);
        expect(await seenLine(u), u.email).toBe(1);
        expect(await edits(u), u.email).toBe(0);
        expect(await editsLine(u), u.email).toBe(0);
        expect(await seenStep(u), u.email).toBe(1);
        expect(await editsStep(u), u.email).toBe(0);
        expect(await asUser(u.id, async (q) => (await q("delete from public.order_payment_steps where id = $1", [step])).rowCount), u.email).toBe(0);
        expect(
          (await pgError(asUser(u.id, (q) => q("insert into public.order_payment_steps (organization_id, order_id, name, percent_bp, milestone) values ($1, $2, 'x', 1, 'x')", [org, order])))).code,
          u.email,
        ).toBe("42501");
        expect(await asUser(u.id, async (q) => (await q("delete from public.order_lines where id = $1", [line])).rowCount), u.email).toBe(0);
        expect(await asUser(u.id, async (q) => (await q("delete from public.orders where id = $1", [order])).rowCount), u.email).toBe(0);
        expect((await pgError(asUser(u.id, (q) => q("insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, contact])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("select public.order_confirm($1, $2)", [org, order])))).code, u.email).toBe("42501");
      }
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'orders' where organization_id = $1", [org]));
    }
  });

  it("an order's deliveries and their lines follow the order: its editors write, readers only read (ORD-07)", async () => {
    // a business of its own: numbering an order makes the business's order series, which later tests here expect absent
    const own = await createUser("ord07-owner");
    const o = await createOrg(own.id);
    const oAdmin = await addMember(o, own.id, "admin", "ord07-admin");
    const oM1 = await addMember(o, own.id, "member", "ord07-m1");
    const oM2 = await addMember(o, own.id, "member", "ord07-m2");
    const oViewer = await addMember(o, own.id, "viewer", "ord07-viewer");
    const visibility = (v: "org" | "own") => asUser(own.id, (q) => q("update public.organizations set record_visibility = $1 where id = $2", [v, o]));
    await visibility("own");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"orders\": true, \"order_delivery\": true}' where organization_id = $1", [o]));
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do nothing", [o]));
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [o]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const { order, line } = await asUser(oM1.id, async (q) => {
      const deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה למשלוח', $2, $3) returning id", [o, pipe, stage])).rows[0].id;
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח למשלוח') returning id", [o])).rows[0].id;
      const order = (await q<{ id: string }>("insert into public.orders (organization_id, deal_id, contact_id) values ($1, $2, $3) returning id", [o, deal, contact])).rows[0].id;
      const line = (await q<{ id: string }>("insert into public.order_lines (organization_id, order_id, name, unit_price_agorot, quantity) values ($1, $2, 'שורה', 100, 4) returning id", [o, order])).rows[0].id;
      await q("select public.order_confirm($1, $2)", [o, order]);
      return { order, line };
    });
    const delivery = await asUser(oM1.id, async (q) =>
      (await q<{ id: string }>("insert into public.order_deliveries (organization_id, order_id) values ($1, $2) returning id", [o, order])).rows[0].id,
    );
    const dline = await asUser(oM1.id, async (q) =>
      (await q<{ id: string }>("insert into public.order_delivery_lines (organization_id, delivery_id, order_line_id, quantity) values ($1, $2, $3, 1) returning id", [o, delivery, line])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.order_deliveries where id = $1", [delivery]));
    const seenLine = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.order_delivery_lines where id = $1", [dline]));
    const edits = (u: U) => asUser(u.id, async (q) => (await q("update public.order_deliveries set carrier = 'דואר' where id = $1", [delivery])).rowCount);
    const editsLine = (u: U) => asUser(u.id, async (q) => (await q("update public.order_delivery_lines set quantity = 1 where id = $1", [dline])).rowCount);
    for (const u of [own, oAdmin, oM1]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await seenLine(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(1);
      expect(await editsLine(u), u.email).toBe(1);
    }
    for (const u of [oM2, oViewer]) {
      expect(await seen(u), u.email).toBe(0);
      expect(await seenLine(u), u.email).toBe(0);
    }
    await visibility("org");
    for (const u of [oM2, oViewer]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await seenLine(u), u.email).toBe(1);
      expect(await edits(u), u.email).toBe(0);
      expect(await editsLine(u), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.order_delivery_lines where id = $1", [dline])).rowCount), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.order_deliveries where id = $1", [delivery])).rowCount), u.email).toBe(0);
      expect((await pgError(asUser(u.id, (q) => q("insert into public.order_deliveries (organization_id, order_id) values ($1, $2)", [o, order])))).code, u.email).toBe("42501");
    }
  });

  it("a customer hold follows its contact; owners, admins and managers set and lift it, members and viewers only read (COL-05)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח עם חוב') returning id", [org])).rows[0].id,
    );
    const hold = await asUser(manager.id, async (q) =>
      (await q<{ id: string }>("insert into public.customer_holds (organization_id, contact_id, reason) values ($1, $2, 'חוב פתוח') returning id", [org, contact])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.customer_holds where id = $1", [hold]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // m1 reads the contact but holds no key: lifts nothing and sets nothing
    expect(await asUser(m1.id, async (q) => (await q("update public.customer_holds set cleared_at = now() where id = $1", [hold])).rowCount)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.customer_holds set cleared_at = now() where id = $1", [hold])).rowCount)).toBe(0);
    // nobody deletes a hold
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.customer_holds where id = $1", [hold])))).code).toBe("42501");
    expect(await asUser(admin.id, async (q) => (await q("update public.customer_holds set cleared_at = now() where id = $1", [hold])).rowCount)).toBe(1);
  });

  it("a special price follows its customer; owners, admins and catalog editors write it, others only read (PL-04)", async () => {
    await setVisibility("own");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"customer_prices\": true}' where organization_id = $1", [org]));
    try {
      const contact = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח מחיר מיוחד') returning id", [org])).rows[0].id,
      );
      const product = await asUser(admin.id, async (q) =>
        (await q<{ id: string }>("insert into public.products (organization_id, name, price_agorot) values ($1, 'מוצר מחיר מיוחד', 10000) returning id", [org])).rows[0].id,
      );
      // m1 reads the contact but may not edit the catalog: refused
      expect(
        (await pgError(asUser(m1.id, (q) => q("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot) values ($1, $2, $3, 1)", [org, product, contact])))).code,
      ).toBe("42501");
      const price = await asUser(admin.id, async (q) =>
        (await q<{ id: string }>("insert into public.customer_prices (organization_id, product_id, contact_id, price_agorot) values ($1, $2, $3, 9000) returning id", [org, product, contact])).rows[0].id,
      );
      const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.customer_prices where id = $1", [price]));
      for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
      for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
      for (const u of [manager, m1]) {
        expect(await asUser(u.id, async (q) => (await q("update public.customer_prices set price_agorot = 1 where id = $1", [price])).rowCount), u.email).toBe(0);
        expect(await asUser(u.id, async (q) => (await q("delete from public.customer_prices where id = $1", [price])).rowCount), u.email).toBe(0);
      }
      // a catalog editor (PRM-01 edit_catalog) writes it
      await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, m1.id, ["edit_catalog"]]));
      expect(await asUser(m1.id, async (q) => (await q("update public.customer_prices set price_agorot = 8500 where id = $1", [price])).rowCount)).toBe(1);
      await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, m1.id, []]));
      expect(await asUser(owner.id, async (q) => (await q("delete from public.customer_prices where id = $1", [price])).rowCount)).toBe(1);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'customer_prices' where organization_id = $1", [org]));
    }
  });

  it("coupons: every member reads them; owners, admins and catalog editors write them (DSC-03)", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"coupons\": true}' where organization_id = $1", [org]));
    try {
      expect((await pgError(asUser(manager.id, (q) => q("insert into public.coupons (organization_id, code, name, discount_bp) values ($1, 'MGR', 'x', 100)", [org])))).code).toBe("42501");
      const coupon = await asUser(admin.id, async (q) =>
        (await q<{ id: string }>("insert into public.coupons (organization_id, code, name, discount_bp) values ($1, 'ROLES5', 'חמישה', 500) returning id", [org])).rows[0].id,
      );
      for (const u of [owner, admin, manager, m1, m2, viewer]) {
        expect(await asUser(u.id, (q) => count(q, "select 1 from public.coupons where id = $1", [coupon])), u.email).toBe(1);
      }
      for (const u of [manager, m1, viewer]) {
        expect(await asUser(u.id, async (q) => (await q("update public.coupons set name = 'x' where id = $1", [coupon])).rowCount), u.email).toBe(0);
        expect(await asUser(u.id, async (q) => (await q("delete from public.coupons where id = $1", [coupon])).rowCount), u.email).toBe(0);
      }
      expect(await asUser(owner.id, async (q) => (await q("delete from public.coupons where id = $1", [coupon])).rowCount)).toBe(1);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'coupons' where organization_id = $1", [org]));
    }
  });

  it("a document's lines follow the document; recorders write them only with it, nobody changes them (DOC-02)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח שורות') returning id", [org])).rows[0].id,
    );
    const record = (u: U, number: string) =>
      asUser(u.id, async (q) =>
        (
          await q<{ id: string }>("select public.accounting_document_record($1, $2, $3) as id", [
            org,
            JSON.stringify({ contact_id: contact, doc_type: "tax_invoice", number, amount_agorot: 1000 }),
            JSON.stringify([{ description: "שורה", unit_price_agorot: 1000 }]),
          ])
        ).rows[0].id,
      );
    const doc = await record(manager, "R03-DL");
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.accounting_document_lines where document_id = $1", [doc]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // owners and admins record with lines; a member without the key and a viewer cannot
    for (const [i, u] of [owner, admin].entries()) expect(await record(u, `R03-DL-${i}`), u.email).toBeTruthy();
    for (const u of [m1, viewer]) expect((await pgError(record(u, `R03-DL-${u.email}`))).code, u.email).toBe("42501");
    // nobody changes or removes a line
    for (const u of [owner, admin, manager]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.accounting_document_lines set description = 'x' where document_id = $1", [doc])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.accounting_document_lines where document_id = $1", [doc])))).code, u.email).toBe("42501");
    }
  });

  it("a payment promise follows its document; owners, admins and managers write it, members and viewers only read (COL-03)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח שהבטיח') returning id", [org])).rows[0].id,
    );
    const invoice = await asUser(manager.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'R03-PP', 1000) returning id", [
          org,
          contact,
        ])
      ).rows[0].id,
    );
    const promise = await asUser(manager.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.payment_promises (organization_id, document_id, promised_date, note) values ($1, $2, current_date + 3, 'יעביר') returning id", [
          org,
          invoice,
        ])
      ).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payment_promises where id = $1", [promise]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // a promise on the whole customer (the contact, which has no company) and the documents it covered follow the contact
    const customerPromise = await asUser(manager.id, async (q) =>
      (await q<{ id: string }>("insert into public.payment_promises (organization_id, contact_id, promised_date) values ($1, $2, current_date + 4) returning id", [org, contact])).rows[0].id,
    );
    const seenCustomer = (u: U) =>
      asUser(u.id, async (q) => [
        await count(q, "select 1 from public.payment_promises where id = $1", [customerPromise]),
        await count(q, "select 1 from public.payment_promise_documents where promise_id = $1", [customerPromise]),
      ]);
    for (const u of [owner, admin, manager, m1]) expect(await seenCustomer(u), u.email).toEqual([1, 1]);
    for (const u of [m2, viewer]) expect(await seenCustomer(u), u.email).toEqual([0, 0]);
    expect(await asUser(m1.id, async (q) => (await q("delete from public.payment_promises where id = $1", [customerPromise])).rowCount)).toBe(0);
    // m1 reads the document but holds no key: changes and removes nothing, adds nothing
    expect(await asUser(m1.id, async (q) => (await q("update public.payment_promises set note = 'x' where id = $1", [promise])).rowCount)).toBe(0);
    expect(await asUser(m1.id, async (q) => (await q("delete from public.payment_promises where id = $1", [promise])).rowCount)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.payment_promises set note = 'x' where id = $1", [promise])).rowCount)).toBe(0);
    expect(await asUser(viewer.id, async (q) => (await q("delete from public.payment_promises where id = $1", [promise])).rowCount)).toBe(0);
    expect(await asUser(admin.id, async (q) => (await q("update public.payment_promises set note = 'עד יום חמישי' where id = $1", [promise])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("delete from public.payment_promises where id = $1", [promise])).rowCount)).toBe(1);
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.payment_promises (organization_id, document_id, promised_date) values ($1, $2, current_date)", [org, invoice])))).code).toBe("42501");
  });

  it("a recurring billing follows its customer; owners, admins and managers manage it, members and viewers only read (SUB-01)", async () => {
    await setVisibility("own");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"recurring_billing\": true}' where organization_id = $1", [org]));
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'מנוי של חבר') returning id", [org])).rows[0].id,
    );
    const make = (u: U) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day) values ($1, $2, 'ריטיינר', 'monthly', current_date, 3) returning id", [org, contact])).rows[0].id,
      );
    const billing = await make(manager);
    await asUser(manager.id, (q) => q("insert into public.recurring_billing_lines (organization_id, billing_id, description, unit_price_agorot) values ($1, $2, 'שורה', 1000)", [org, billing]));
    const seen = (u: U) =>
      asUser(u.id, async (q) => [
        await count(q, "select 1 from public.recurring_billings where id = $1", [billing]),
        await count(q, "select 1 from public.recurring_billing_lines where billing_id = $1", [billing]),
        await count(q, "select 1 from public.recurring_billing_events where billing_id = $1", [billing]),
        // SUB-06..08: the automatic charge follows the billing
        await count(q, "select 1 from public.recurring_charge_methods where billing_id = $1", [billing]),
        await count(q, "select 1 from public.recurring_charges where billing_id = $1", [billing]),
      ]);
    await asAdmin(async (q) => {
      await q("insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date - 31, current_date - 1, 1000, 0, 1000)", [org, billing]);
      await q("insert into public.recurring_charge_methods (organization_id, billing_id, provider) values ($1, $2, 'fake')", [org, billing]);
      await q("insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) select $1, $2, c.id, 1, 1000, 'fake', current_date from public.recurring_billing_cycles c where c.billing_id = $2", [org, billing]);
    });
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toEqual([1, 1, 1, 1, 1]);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toEqual([0, 0, 0, 0, 0]);
    // nobody writes them but the server
    for (const u of [owner, admin]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.recurring_charges set status = 'paid' where billing_id = $1", [billing])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("update public.recurring_charge_methods set enabled = true where billing_id = $1", [billing])))).code, u.email).toBe("42501");
    }
    for (const u of [owner, admin]) expect(await make(u), u.email).toBeTruthy();
    for (const u of [m1, viewer]) expect((await pgError(make(u))).code, u.email).toBe("42501");
    // m1 reads it (the contact is theirs) but holds no key: changes and removes nothing
    expect(await asUser(m1.id, async (q) => (await q("update public.recurring_billings set name = 'x' where id = $1", [billing])).rowCount)).toBe(0);
    expect(await asUser(m1.id, async (q) => (await q("update public.recurring_billing_lines set description = 'x' where billing_id = $1", [billing])).rowCount)).toBe(0);
    expect(await asUser(m1.id, async (q) => (await q("delete from public.recurring_billing_lines where billing_id = $1", [billing])).rowCount)).toBe(0);
    await setVisibility("org");
    expect((await seen(viewer))[0]).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.recurring_billings set name = 'x' where id = $1", [billing])).rowCount)).toBe(0);
    expect(await asUser(admin.id, async (q) => (await q("update public.recurring_billings set name = 'ריטיינר חדש' where id = $1", [billing])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("delete from public.recurring_billing_lines where billing_id = $1", [billing])).rowCount)).toBe(1);
  });

  it("payments follow their deal; owners, admins and managers record, only owners and admins correct and cancel, nobody deletes (PAY-01, PAY-06)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לתשלום', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const insert = (u: U, ref: string) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method, reference) values ($1, $2, 100, 'cash', $3) returning id", [org, deal, ref])).rows[0].id,
      );
    const pay = await insert(owner, "R03-1");
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payments where id = $1", [pay]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // m1 reads the deal but holds no key: records, moves and deletes nothing
    expect((await pgError(insert(m1, "R03-2"))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("update public.payments set status = 'confirmed' where id = $1", [pay])).rowCount)).toBe(0);
    expect((await pgError(asUser(m1.id, (q) => q("delete from public.payments where id = $1", [pay])))).code).toBe("42501");
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.payments set status = 'confirmed' where id = $1", [pay])).rowCount)).toBe(0);
    expect((await pgError(asUser(viewer.id, (q) => q("delete from public.payments where id = $1", [pay])))).code).toBe("42501");
    // the manager records and moves the status, but neither corrects nor deletes
    const byManager = await insert(manager, "R03-3");
    expect(await asUser(manager.id, async (q) => (await q("update public.payments set status = 'confirmed' where id = $1", [pay])).rowCount)).toBe(1);
    expect((await pgError(asUser(manager.id, (q) => q("update public.payments set amount_agorot = 200 where id = $1", [byManager])))).hint).toBe("payment:correction");
    expect((await pgError(asUser(manager.id, (q) => q("update public.payments set status = 'refunded' where id = $1", [byManager])))).hint).toBe("payment:correction");
    expect((await pgError(asUser(manager.id, (q) => q("update public.payments set status = 'cancelled', cancel_reason = 'x' where id = $1", [byManager])))).hint).toBe("payment:correction");
    // an admin corrects and cancels
    expect(await asUser(admin.id, async (q) => (await q("update public.payments set amount_agorot = 250, status = 'refunded' where id = $1", [byManager])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("update public.payments set status = 'cancelled', cancel_reason = 'בוטל' where id = $1", [byManager])).rowCount)).toBe(1);
    // nobody deletes a payment, admins included
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.payments where id = $1", [byManager])))).code).toBe("42501");
  });

  it("payment links follow their source; payment recorders make and cancel them, nobody deletes (LNK-02)", async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"payments\": true, \"payment_links\": true}' where organization_id = $1", [org]),
    );
    try {
      await setVisibility("own");
      // m1's own contact: m1 reads it, m2 and the viewer do not
      const c = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לקישור') returning id", [org])).rows[0].id,
      );
      const make = (u: U) =>
        asUser(u.id, async (q) =>
          (
            await q<{ id: string }>(
              "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 1000, current_date + 3, 'fake') returning id",
              [org, c],
            )
          ).rows[0].id,
        );
      // owners, admins and managers by role record payments; a member without the key and a viewer do not
      const l1 = await make(owner);
      await make(admin);
      await make(manager);
      for (const u of [m1, m2, viewer]) expect((await pgError(make(u))).code, u.email).toBe("42501");
      const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payment_links where id = $1", [l1]));
      for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
      for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
      // the member reads it but does not cancel it (no right to record payments)
      expect(await asUser(m1.id, async (q) => (await q("update public.payment_links set status = 'cancelled' where id = $1", [l1])).rowCount)).toBe(0);
      await setVisibility("org");
      expect(await seen(viewer)).toBe(1);
      expect(await asUser(viewer.id, async (q) => (await q("update public.payment_links set status = 'cancelled' where id = $1", [l1])).rowCount)).toBe(0);
      // nobody deletes a link, owners included
      for (const u of [owner, viewer]) expect((await pgError(asUser(u.id, (q) => q("delete from public.payment_links where id = $1", [l1])))).code, u.email).toBe("42501");
      // a manager cancels a pending link
      expect(await asUser(manager.id, async (q) => (await q("update public.payment_links set status = 'cancelled' where id = $1", [l1])).rowCount)).toBe(1);
    } finally {
      await setVisibility("org");
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'payment_links' where organization_id = $1", [org]));
    }
  });

  it("refunds follow their payment; only owners and admins refund and cancel a refund, nobody deletes (PAY-08)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה להחזר', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const pay = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method) values ($1, $2, 1000, 'cash') returning id", [org, deal])).rows[0].id,
    );
    const refund = (u: U, amount: number) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method) values ($1, $2, $3, 'cash') returning id", [org, pay, amount])).rows[0].id,
      );
    const r1 = await refund(admin, 100);
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payment_refunds where id = $1", [r1]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // a manager records payments but does not refund (a correction); a member without the key neither
    for (const u of [manager, m1]) {
      expect((await pgError(refund(u, 1))).code, u.email).toBe("42501");
      expect(await asUser(u.id, async (q) => (await q("update public.payment_refunds set status = 'cancelled', cancel_reason = 'x' where id = $1", [r1])).rowCount), u.email).toBe(0);
    }
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.payment_refunds set status = 'cancelled', cancel_reason = 'x' where id = $1", [r1])).rowCount)).toBe(0);
    // nobody deletes a refund, owners included
    for (const u of [owner, viewer]) expect((await pgError(asUser(u.id, (q) => q("delete from public.payment_refunds where id = $1", [r1])))).code, u.email).toBe("42501");
    // an owner refunds too, and an admin cancels with a reason
    await refund(owner, 50);
    expect(await asUser(admin.id, async (q) => (await q("update public.payment_refunds set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [r1])).rowCount)).toBe(1);
  });

  it("allocations follow their document or payment; recorders allocate, only owners and admins change or undo, nobody deletes (PAY-02)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לשיוך', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const { pay, invoice } = await asUser(owner.id, async (q) => ({
      pay: (await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method) values ($1, $2, 1000, 'cash') returning id", [org, deal])).rows[0].id,
      invoice: (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'R03-AL', 1000) returning id", [org, deal])
      ).rows[0].id,
    }));
    const allocate = (u: U, amount: number) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4) returning id", [org, pay, invoice, amount]))
          .rows[0].id,
      );
    const byManager = await allocate(manager, 100);
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payment_allocations where id = $1", [byManager]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // m1 reads the deal but holds no key: allocates and changes nothing
    expect((await pgError(allocate(m1, 1))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("update public.payment_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.payment_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    // the manager allocates but neither changes nor undoes
    expect(await asUser(manager.id, async (q) => (await q("update public.payment_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("update public.payment_allocations set removed_at = now() where id = $1", [byManager])).rowCount)).toBe(0);
    // an admin changes and undoes; nobody deletes
    expect(await asUser(admin.id, async (q) => (await q("update public.payment_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("update public.payment_allocations set removed_at = now() where id = $1", [byManager])).rowCount)).toBe(1);
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.payment_allocations where id = $1", [byManager])))).code).toBe("42501");
  });

  it("opening credit offsets follow their documents; recorders offset, only owners and admins change or undo, nobody deletes (GAP-12)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח עם זכות') returning id", [org])).rows[0].id,
    );
    const { credit, invoice } = await asUser(owner.id, async (q) => ({
      credit: (await q<{ id: string }>("select public.opening_balance_set($1, $2, null, -1000, '2026-01-01') as id", [org, contact])).rows[0].id,
      invoice: (
        await q<{ id: string }>("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'tax_invoice', 'R03-OC', 1000) returning id", [
          org,
          contact,
        ])
      ).rows[0].id,
    }));
    const offset = (u: U, amount: number) =>
      asUser(u.id, async (q) =>
        (
          await q<{ id: string }>("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, $4) returning id", [
            org,
            credit,
            invoice,
            amount,
          ])
        ).rows[0].id,
      );
    const byManager = await offset(manager, 100);
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.opening_credit_allocations where id = $1", [byManager]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    expect((await pgError(offset(m1, 1))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("update public.opening_credit_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.opening_credit_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("update public.opening_credit_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("update public.opening_credit_allocations set removed_at = now() where id = $1", [byManager])).rowCount)).toBe(0);
    expect(await asUser(admin.id, async (q) => (await q("update public.opening_credit_allocations set amount_agorot = 50 where id = $1", [byManager])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("update public.opening_credit_allocations set removed_at = now() where id = $1", [byManager])).rowCount)).toBe(1);
    expect((await pgError(asUser(admin.id, (q) => q("delete from public.opening_credit_allocations where id = $1", [byManager])))).code).toBe("42501");
  });

  it("the server's company credit rows follow their payment; nobody writes them (PAY-03)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const company = await asUser(m1.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברת יתרה') returning id", [org])).rows[0].id);
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, company_id) values ($1, 'עסקה ליתרה', $2, $3, $4) returning id", [org, pipe, stage, company])).rows[0].id,
    );
    const pay = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method) values ($1, $2, 1000, 'cash') returning id", [org, deal])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.payment_credit_companies where payment_id = $1 and company_id = $2 and credit_agorot = 1000", [pay, company]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    for (const u of [owner, admin, m1]) {
      for (const sql of [
        "update public.payment_credit_companies set credit_agorot = 1 where payment_id = $1",
        "delete from public.payment_credit_companies where payment_id = $1",
      ]) {
        expect((await pgError(asUser(u.id, (q) => q(sql, [pay])))).code, `${u.email}: ${sql}`).toBe("42501");
      }
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.payment_credit_companies (organization_id, payment_id, company_id) values ($1, $2, $3)", [org, pay, company])))).code,
      ).toBe("42501");
    }
    // the totals (the list column): owners and admins only, whatever the visibility; nobody writes them
    const total = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.customer_credit_totals where company_id = $1 and credit_agorot = 1000", [company]));
    for (const u of [owner, admin]) expect(await total(u), u.email).toBe(1);
    for (const u of [manager, m1, m2, viewer]) expect(await total(u), u.email).toBe(0);
    for (const u of [owner, admin]) {
      for (const sql of ["update public.customer_credit_totals set credit_agorot = 1 where company_id = $1", "delete from public.customer_credit_totals where company_id = $1"]) {
        expect((await pgError(asUser(u.id, (q) => q(sql, [company])))).code, `${u.email}: ${sql}`).toBe("42501");
      }
    }
  });

  it("the server's debt rows and totals are read by owners and admins only, whatever the visibility; nobody writes them (BAL-02)", async () => {
    await setVisibility("own");
    try {
      const company = await asUser(m1.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברת חוב') returning id", [org])).rows[0].id);
      const contact = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, company_id) values ($1, 'לקוח חייב', $2) returning id", [org, company])).rows[0].id,
      );
      const invoice = await asUser(owner.id, async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, due_date) values ($1, $2, 'tax_invoice', 'BAL02-ROLES', current_date - 30, 1500, current_date - 5) returning id",
            [org, contact],
          )
        ).rows[0].id,
      );
      const rows = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.debt_document_customers where document_id = $1 and balance_agorot = 1500", [invoice]));
      const totals = (u: U) =>
        asUser(u.id, (q) => count(q, "select 1 from public.customer_debt_totals where (company_id = $1 or contact_id = $2) and open_agorot = 1500", [company, contact]));
      for (const u of [owner, admin]) {
        expect(await rows(u), u.email).toBe(2);
        expect(await totals(u), u.email).toBe(2);
      }
      for (const u of [manager, m1, m2, viewer]) {
        expect(await rows(u), u.email).toBe(0);
        expect(await totals(u), u.email).toBe(0);
      }
      for (const u of [owner, admin, m1]) {
        for (const sql of [
          "update public.debt_document_customers set balance_agorot = 1 where document_id = $1",
          "delete from public.debt_document_customers where document_id = $1",
          "update public.customer_debt_totals set open_agorot = 1 where organization_id = (select organization_id from public.accounting_documents where id = $1)",
          "delete from public.customer_debt_totals where organization_id = (select organization_id from public.accounting_documents where id = $1)",
        ]) {
          expect((await pgError(asUser(u.id, (q) => q(sql, [invoice])))).code, `${u.email}: ${sql}`).toBe("42501");
        }
        expect(
          (await pgError(asUser(u.id, (q) => q("insert into public.customer_debt_totals (organization_id, contact_id) values ($1, $2)", [org, contact])))).code,
        ).toBe("42501");
      }
    } finally {
      await setVisibility("org");
    }
  });

  it("a document for signature follows its record; its signature is read by owners and admins only; nobody writes either (SGN-02)", async () => {
    await setVisibility("own");
    try {
      const contact = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח לחתימה', $2) returning id", [org, m1.id])).rows[0].id,
      );
      const doc = await asAdmin(async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.signature_documents (organization_id, contact_id, title, body, content_sha256) values ($1, $2, 'מסמך', 'טקסט', repeat('0', 64)) returning id",
            [org, contact],
          )
        ).rows[0].id,
      );
      const signature = await asAdmin(async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.signature_signatures (organization_id, document_id, signer_name, signature_kind, wording_version, content_sha256, ip) values ($1, $2, 'חותם', 'typed', 'v1', repeat('0', 64), '203.0.113.9') returning id",
            [org, doc],
          )
        ).rows[0].id,
      );
      const seesDoc = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.signature_documents where id = $1", [doc]));
      const seesSignature = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.signature_signatures where id = $1", [signature]));
      for (const u of [owner, admin, m1]) expect(await seesDoc(u), u.email).toBe(1);
      // visibility "own": another member does not read the contact, so not its documents either
      expect(await seesDoc(m2)).toBe(0);
      for (const u of [owner, admin]) expect(await seesSignature(u), u.email).toBe(1);
      for (const u of [manager, m1, m2, viewer]) expect(await seesSignature(u), u.email).toBe(0);
      for (const u of [owner, m1]) {
        expect((await pgError(asUser(u.id, (q) => q("update public.signature_documents set title = 'x' where id = $1", [doc])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("delete from public.signature_documents where id = $1", [doc])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("update public.signature_signatures set ip = null where id = $1", [signature])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("delete from public.signature_signatures where id = $1", [signature])))).code, u.email).toBe("42501");
      }
    } finally {
      await setVisibility("org");
    }
  });

  it("a customer's answer on an order is read by owners and admins only, and written by nobody (ORD-05)", async () => {
    await setVisibility("org");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"orders\": true}' where organization_id = $1", [org]));
    try {
      const contact = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח לתשובה') returning id", [org])).rows[0].id,
      );
      const order = await asUser(m1.id, async (q) =>
        (await q<{ id: string }>("insert into public.orders (organization_id, contact_id) values ($1, $2) returning id", [org, contact])).rows[0].id,
      );
      const answer = await asAdmin(async (q) =>
        (await q<{ id: string }>("insert into public.order_decisions (organization_id, order_id, decision, content_sha256, ip) values ($1, $2, 'rejected', repeat('0', 64), '203.0.113.9') returning id", [org, order])).rows[0].id,
      );
      const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.order_decisions where id = $1", [answer]));
      for (const u of [owner, admin]) expect(await seen(u), u.email).toBe(1);
      // the order's own writer, a manager and a viewer seat read the order, not the answer (IP, signature)
      for (const u of [manager, m1, m2, viewer]) expect(await seen(u), u.email).toBe(0);
      for (const u of [owner, m1]) {
        expect((await pgError(asUser(u.id, (q) => q("update public.order_decisions set ip = null where id = $1", [answer])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("delete from public.order_decisions where id = $1", [answer])))).code, u.email).toBe("42501");
      }
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'orders' where organization_id = $1", [org]));
    }
  });

  it("accounting documents follow their deal; owners, admins and managers record and cancel, members and viewers only read (DOC-01)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה למסמך', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const docId = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'R03-1', 100) returning id", [org, deal])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.accounting_documents where id = $1", [docId]));
    for (const u of [owner, admin, manager, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    // m1 reads the deal but holds no key: records and cancels nothing
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'R03-2', 1)", [org, deal])))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'x' where id = $1", [docId])).rowCount)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'x' where id = $1", [docId])).rowCount)).toBe(0);
    // the manager manages m1's team: records and cancels
    expect(await asUser(manager.id, async (q) => (await q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'בוטל' where id = $1", [docId])).rowCount)).toBe(1);
  });

  it("a document's file follows the document: recorders attach, readers read, nobody removes (DOC-01 follow-up)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לקובץ', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const docId = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'R03-F1', 100) returning id", [org, deal])).rows[0].id,
    );
    const attach = (u: U) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.files (organization_id, accounting_document_id, name, mime_type, size_bytes) values ($1, $2, 'קבלה.pdf', 'application/pdf', 10) returning id", [org, docId])).rows[0].id,
      );
    const seen = (u: U, fileId: string) => asUser(u.id, (q) => count(q, "select 1 from public.files where id = $1", [fileId]));
    const removed = (u: U, fileId: string) => asUser(u.id, async (q) => (await q("delete from public.files where id = $1", [fileId])).rowCount);
    const byOwner = await attach(owner);
    const byManager = await attach(manager);
    const byAdmin = await attach(admin);
    for (const u of [owner, admin, manager, m1]) expect(await seen(u, byOwner), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u, byOwner), u.email).toBe(0);
    // m1 reads the document but holds no key: attaches and removes nothing (not even an admin's file)
    expect((await pgError(attach(m1))).code).toBe("42501");
    expect(await removed(m1, byAdmin)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer, byOwner)).toBe(1);
    expect((await pgError(attach(viewer))).code).toBe("42501");
    expect(await removed(viewer, byOwner)).toBe(0);
    // once it arrived nobody removes it (owner, 20 October 2026): not its uploader, an admin or the owner
    await asAdmin((q) => q("update public.files set unconfirmed_since = null where id = any($1)", [[byOwner, byManager]]));
    for (const u of [manager, admin, owner]) {
      expect(await removed(u, byOwner), u.email).toBe(0);
      expect(await removed(u, byManager), u.email).toBe(0);
    }
  });

  it("a payment's file follows the payment: recorders attach, readers read, nobody removes (PAY-01 follow-up)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לקובץ תשלום', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const payId = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.payments (organization_id, deal_id, amount_agorot, method, reference) values ($1, $2, 100, 'cash', 'R03-PF') returning id", [org, deal])).rows[0].id,
    );
    const attach = (u: U) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string }>("insert into public.files (organization_id, payment_id, name, mime_type, size_bytes) values ($1, $2, 'אישור.pdf', 'application/pdf', 10) returning id", [org, payId])).rows[0].id,
      );
    const seen = (u: U, fileId: string) => asUser(u.id, (q) => count(q, "select 1 from public.files where id = $1", [fileId]));
    const removed = (u: U, fileId: string) => asUser(u.id, async (q) => (await q("delete from public.files where id = $1", [fileId])).rowCount);
    const byOwner = await attach(owner);
    const byManager = await attach(manager);
    for (const u of [owner, admin, manager, m1]) expect(await seen(u, byOwner), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u, byOwner), u.email).toBe(0);
    // m1 reads the payment but holds no key: attaches and removes nothing
    expect((await pgError(attach(m1))).code).toBe("42501");
    expect(await removed(m1, byManager)).toBe(0);
    await setVisibility("org");
    expect(await seen(viewer, byOwner)).toBe(1);
    expect((await pgError(attach(viewer))).code).toBe("42501");
    expect(await removed(viewer, byOwner)).toBe(0);
    // once it arrived nobody removes it (owner, 20 October 2026): not its uploader, an admin or the owner
    await asAdmin((q) => q("update public.files set unconfirmed_since = null where id = any($1)", [[byOwner, byManager]]));
    for (const u of [manager, admin, owner]) {
      expect(await removed(u, byOwner), u.email).toBe(0);
      expect(await removed(u, byManager), u.email).toBe(0);
    }
  });

  it("a quote's views follow the quote: whoever reads it reads them, nobody writes them (QUO-10)", async () => {
    await setVisibility("own");
    const pipe = (await asAdmin((q) => q<{ id: string }>("select id from public.pipelines where organization_id = $1 limit 1", [org]))).rows[0].id;
    const stage = (await asAdmin((q) => q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipe]))).rows[0].id;
    const deal = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה לצפיות', $2, $3) returning id", [org, pipe, stage])).rows[0].id,
    );
    const quote = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה שנצפתה', $2) returning id", [org, deal])).rows[0].id,
    );
    const view = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.quote_views (organization_id, quote_id) values ($1, $2) returning id", [org, quote])).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.quote_views where id = $1", [view]));
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(1);
    // the server counts views; nobody writes them, not even the quote's owner or the business owner
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.quote_views set view_count = 9 where id = $1", [view])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.quote_views where id = $1", [view])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("insert into public.quote_views (organization_id, quote_id) values ($1, $2)", [org, quote])))).code, u.email).toBe("42501");
    }
  });

  it("stored computed values: the formula part follows the record, the roll-up part only for who sees every record, nobody writes them (FLD-12)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד עם ערכים שמורים" });
    const [formula, rollup] = await asAdmin(async (q) => {
      await q("insert into public.computed_field_states (organization_id, object_type) values ($1, 'lead') on conflict do nothing", [org]);
      return [
        (await q<{ id: string }>("insert into public.stored_formula_values (organization_id, object_type, lead_id) values ($1, 'lead', $2) on conflict (organization_id, lead_id) do update set generation = 0 returning id", [org, lead])).rows[0].id,
        (await q<{ id: string }>("insert into public.stored_rollup_values (organization_id, object_type, lead_id) values ($1, 'lead', $2) on conflict (organization_id, lead_id) do update set generation = 0 returning id", [org, lead])).rows[0].id,
      ];
    });
    const seen = (u: U, table: string, id: string) => asUser(u.id, (q) => count(q, `select 1 from public.${table} where id = $1`, [id]));
    for (const u of [owner, admin, m1]) expect(await seen(u, "stored_formula_values", formula), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u, "stored_formula_values", formula), u.email).toBe(0);
    // a reader who sees only part of the business never reads a business-wide roll-up, not even of a record they read
    for (const u of [owner, admin]) expect(await seen(u, "stored_rollup_values", rollup), u.email).toBe(1);
    for (const u of [m1, m2, viewer, manager]) expect(await seen(u, "stored_rollup_values", rollup), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m1, m2, viewer, manager]) {
      expect(await seen(u, "stored_formula_values", formula), u.email).toBe(1);
      expect(await seen(u, "stored_rollup_values", rollup), u.email).toBe(1);
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.computed_field_states where organization_id = $1", [org])), u.email).toBeGreaterThan(0);
    }
    // RVW-151: the flags and generations only; the walk's cursor and the job id are the server's
    for (const u of [owner, admin, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select generation, has_formulas, uses_today from public.computed_field_states where organization_id = $1", [org])), u.email).toBeGreaterThan(0);
      for (const column of ["rows_cursor", "job_id"]) {
        expect((await pgError(asUser(u.id, (q) => q(`select ${column} from public.computed_field_states where organization_id = $1`, [org])))).code, `${u.email} ${column}`).toBe("42501");
      }
    }
    for (const u of [owner, admin, m1, viewer]) {
      for (const table of ["stored_formula_values", "stored_rollup_values", "computed_field_states"]) {
        expect((await pgError(asUser(u.id, (q) => q(`update public.${table} set generation = 9 where organization_id = $1`, [org])))).code, `${u.email} ${table}`).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q(`delete from public.${table} where organization_id = $1`, [org])))).code, `${u.email} ${table}`).toBe("42501");
      }
      expect((await pgError(asUser(u.id, (q) => q("insert into public.stored_formula_values (organization_id, object_type, lead_id) values ($1, 'lead', $2)", [org, leadM1])))).code, u.email).toBe("42501");
    }
  });

  it("a lead's or contact's messages follow the record: whoever reads it reads them, nobody writes them (MSG-03)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד עם הודעות" });
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'איש קשר עם הודעות') returning id", [org])).rows[0].id,
    );
    const ids = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status)
           values ($1, $2, null, 'email', 'outbound', 'sent'), ($1, null, $3, 'sms', 'inbound', 'received') returning id`,
          [org, lead, contact],
        )
      ).rows.map((r) => r.id),
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.messages where id = any($1)", [ids]));
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(2);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(2);
    // only the server writes messages: not the record's owner, not the business owner
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.messages set status = 'failed' where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.messages where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'sms', 'outbound', 'sent')", [org, lead])))).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("the text of a WhatsApp message follows its record: whoever reads it reads the text, nobody writes it (WA-03)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד עם וואטסאפ" });
    const ids = await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>(
          "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', $3) returning id",
          [org, lead, `wamid.ROLES${lead.slice(0, 8)}`],
        )
      ).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.whatsapp_messages (organization_id, message_id, lead_id, direction, message_type, body) values ($1, $2, $3, 'inbound', 'text', 'היי') returning id",
          [org, message, lead],
        )
      ).rows.map((r) => r.id);
    });
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.whatsapp_messages where id = any($1)", [ids]));
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(1);
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.whatsapp_messages set body = 'x' where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.whatsapp_messages where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect(
        (
          await pgError(
            asUser(u.id, (q) =>
              q("insert into public.whatsapp_messages (organization_id, message_id, lead_id, direction, message_type) values ($1, gen_random_uuid(), $2, 'inbound', 'text')", [org, lead]),
            ),
          )
        ).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("the text of an inbound email follows its record: whoever reads it reads the text, nobody writes it (EML-04, CAP-14)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד עם אימייל" });
    const ids = await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>(
          "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'email', 'inbound', 'received', 'fake_inbound', $3) returning id",
          [org, lead, `email.ROLES${lead.slice(0, 8)}`],
        )
      ).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.email_messages (organization_id, message_id, lead_id, direction, body) values ($1, $2, $3, 'inbound', 'היי') returning id",
          [org, message, lead],
        )
      ).rows.map((r) => r.id);
    });
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.email_messages where id = any($1)", [ids]));
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(1);
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.email_messages set body = 'x' where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.email_messages where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect(
        (
          await pgError(
            asUser(u.id, (q) =>
              q("insert into public.email_messages (organization_id, message_id, lead_id, direction) values ($1, gen_random_uuid(), $2, 'inbound')", [org, lead]),
            ),
          )
        ).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("the text of a site chat message follows its record: whoever reads it reads the text, nobody writes it (ECM-03)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד מהצ'אט" });
    const ids = await asAdmin(async (q) => {
      const message = (
        await q<{ id: string }>("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'site', 'inbound', 'received') returning id", [
          org,
          lead,
        ])
      ).rows[0].id;
      return (
        await q<{ id: string }>("insert into public.site_chat_messages (organization_id, message_id, lead_id, body) values ($1, $2, $3, 'היי') returning id", [org, message, lead])
      ).rows.map((r) => r.id);
    });
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.site_chat_messages where id = any($1)", [ids]));
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    await setVisibility("org");
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(1);
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.site_chat_messages set body = 'x' where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.site_chat_messages where id = $1", [ids[0]])))).code, u.email).toBe("42501");
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.site_chat_messages (organization_id, message_id, lead_id, body) values ($1, gen_random_uuid(), $2, 'x')", [org, lead])))).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("a conversation's state follows its record: readers see it, writers who read it change status and assignee (MSG-07)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד עם שיחה" });
    await asAdmin((q) => q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'sms', 'inbound', 'received')", [org, lead]));
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.conversation_states where lead_id = $1", [lead]));
    const close = (u: U) => asUser(u.id, async (q) => (await q("update public.conversation_states set status = 'closed' where lead_id = $1", [lead])).rowCount);
    for (const u of [owner, admin, m1]) expect(await seen(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await seen(u), u.email).toBe(0);
    for (const u of [m2, viewer]) expect(await close(u), u.email).toBe(0);
    for (const u of [owner, admin, m1]) expect(await close(u), u.email).toBe(1);
    await setVisibility("org");
    expect(await seen(viewer)).toBe(1);
    expect(await close(viewer)).toBe(0);
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("delete from public.conversation_states where lead_id = $1", [lead])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("insert into public.conversation_states (organization_id, lead_id) values ($1, $2)", [org, lead])))).code, u.email).toBe("42501");
    }
  });

  it("a contact's punch cards and their entries follow the contact; nobody writes them directly (PKG-01, PKG-02)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח עם כרטיסייה') returning id", [org])).rows[0].id,
    );
    const { cardId, useId } = await asAdmin(async (q) => {
      const product = (
        await q<{ id: string }>("insert into public.products (organization_id, name, kind, punch_entries) values ($1, 'כרטיסייה לבדיקת הרשאות', 'punch_card', 5) returning id", [org])
      ).rows[0].id;
      const cardId = (
        await q<{ id: string }>(
          "insert into public.punch_cards (organization_id, contact_id, product_id, name, entries_total, status, activated_at) values ($1, $2, $3, 'כרטיסייה', 5, 'active', now()) returning id",
          [org, contact, product],
        )
      ).rows[0].id;
      const useId = (await q<{ id: string }>("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date) returning id", [org, cardId])).rows[0].id;
      return { cardId, useId };
    });
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.punch_cards where id = $1", [cardId]));
    const seenUse = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.punch_card_uses where id = $1", [useId]));
    for (const u of [owner, admin, m1]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await seenUse(u), u.email).toBe(1);
    }
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(0);
      expect(await seenUse(u), u.email).toBe(0);
    }
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(1);
      expect(await seenUse(u), u.email).toBe(1);
    }
    for (const u of [owner, admin, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.punch_cards set entries_total = 9 where id = $1", [cardId])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.punch_cards where id = $1", [cardId])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("update public.punch_card_uses set used_on = current_date where id = $1", [useId])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.punch_card_uses where id = $1", [useId])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [org, cardId])))).code, u.email).toBe("42501");
    }
  });

  it("the blocklist: owners and admins read it, nobody writes it directly (CNS-06)", async () => {
    const entry = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason) values ($1, 'email', 'all', repeat('b', 64), 'complaint') returning id",
          [org],
        )
      ).rows[0].id,
    );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.consent_blocklist where id = $1", [entry]));
    for (const u of [owner, admin]) expect(await seen(u), u.email).toBe(1);
    for (const u of [manager, m1, m2, viewer]) expect(await seen(u), u.email).toBe(0);
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.consent_blocklist set reason = 'other' where id = $1", [entry])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.consent_blocklist where id = $1", [entry])))).code, u.email).toBe("42501");
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.consent_blocklist (organization_id, kind, channel, reason) values ($1, 'email', 'all', 'other')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("quote templates: everyone reads them, only owners and admins write them (QUO-04)", async () => {
    const template = await asUser(admin.id, async (q) =>
      (await q<{ id: string }>("insert into public.quote_templates (organization_id, name) values ($1, 'תבנית לבדיקת תפקידים') returning id", [org])).rows[0].id,
    );
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.quote_templates where id = $1", [template])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.quote_templates set notes = 'x' where id = $1", [template])).rowCount), u.email).toBe(0);
      expect((await pgError(asUser(u.id, (q) => q("insert into public.quote_templates (organization_id, name) values ($1, $2)", [org, `של ${u.email}`])))).code, u.email).toBe("42501");
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.quote_templates set notes = 'x' where id = $1", [template])).rowCount)).toBe(1);
  });

  it("the quote design: everyone reads it, only owners and admins write it (QUO-05)", async () => {
    await asUser(admin.id, (q) =>
      q("insert into public.quote_designs (organization_id, footer_text) values ($1, 'תודה') on conflict (organization_id) do update set footer_text = 'תודה'", [org]),
    );
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.quote_designs where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.quote_designs set footer_text = 'x' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.quote_designs set footer_text = 'שלום' where organization_id = $1", [org])).rowCount)).toBe(1);
  });

  it("the business's words: everyone reads them, only owners and admins write them, nobody deletes them (FLD-10)", async () => {
    // the business has no row yet: only owners and admins may create it
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_terms (organization_id, lead_term) values ($1, 'inquiry')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) =>
      q("insert into public.org_terms (organization_id, contact_term) values ($1, 'student') on conflict (organization_id) do update set contact_term = 'student'", [org]),
    );
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_terms where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_terms set contact_term = 'member' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.org_terms set deal_term = 'case' where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_terms where organization_id = $1", [org])))).code).toBe("42501");
    // a word outside the ready list is refused
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_terms set lead_term = 'חברים' where organization_id = $1", [org])))).code).toBe("23514");
    // the last writer is recorded by touch_row
    expect(await asAdmin(async (q) => (await q<{ u: string }>("select updated_by as u from public.org_terms where organization_id = $1", [org])).rows[0].u)).toBe(owner.id);
    // a read-only business keeps its words readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.org_terms where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.org_terms set deal_term = 'deal' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
  });

  it("the modules a business uses: everyone reads them, only owners and admins of a writable business switch them, nobody deletes them (LEAD-08)", async () => {
    // no row yet = both on; only owners and admins may create it
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const row = await asUser(u.id, async (q) =>
        (await q<{ leads_enabled: boolean; companies_enabled: boolean }>("select leads_enabled, companies_enabled from public.org_modules where organization_id = $1", [org])).rows,
      );
      expect(row, u.email).toEqual([{ leads_enabled: false, companies_enabled: true }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_modules set leads_enabled = true where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.org_modules set companies_enabled = false where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_modules where organization_id = $1", [org])))).code).toBe("42501");
    // only the two switches are written by a client
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_modules set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect(await asAdmin(async (q) => (await q<{ u: string }>("select updated_by as u from public.org_modules where organization_id = $1", [org])).rows[0].u)).toBe(owner.id);
    // switching off hides: the business's leads and companies are untouched and still read under RLS
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.leads where organization_id = $1", [org]))).toBeGreaterThan(0);
    // a read-only business keeps its switches readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.org_modules where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.org_modules set leads_enabled = true where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    // back on, as the rest of this file expects
    await asUser(owner.id, (q) => q("update public.org_modules set leads_enabled = true, companies_enabled = true where organization_id = $1", [org]));
  });

  it("the customer status thresholds: everyone reads them, only owners and admins of a writable business set them, nobody deletes them (CON-11)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.customer_status_settings (organization_id, dormant_months) values ($1, 3)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.customer_status_settings (organization_id, dormant_months) values ($1, 3)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const rows = await asUser(u.id, async (q) =>
        (await q<{ dormant_months: number; former_months: number }>("select dormant_months, former_months from public.customer_status_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ dormant_months: 3, former_months: 18 }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.customer_status_settings set dormant_months = 5 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.customer_status_settings set former_months = 24 where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.customer_status_settings where organization_id = $1", [org])))).code).toBe("42501");
    // only the two thresholds are written by a client
    expect((await pgError(asUser(owner.id, (q) => q("update public.customer_status_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect(await asAdmin(async (q) => (await q<{ u: string }>("select updated_by as u from public.customer_status_settings where organization_id = $1", [org])).rows[0].u)).toBe(owner.id);
    // a read-only business keeps them readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.customer_status_settings where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.customer_status_settings set dormant_months = 6 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(owner.id, (q) => q("update public.customer_status_settings set dormant_months = 6, former_months = 18 where organization_id = $1", [org]));
  });

  it("the punch card alert numbers: everyone reads them, only owners and admins of a writable business set them, nobody deletes them (PKG-03)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.punch_card_alert_settings (organization_id, low_entries) values ($1, 3)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.punch_card_alert_settings (organization_id, low_entries) values ($1, 3)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const rows = await asUser(u.id, async (q) =>
        (await q<{ low_entries: number; expiry_days: number }>("select low_entries, expiry_days from public.punch_card_alert_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ low_entries: 3, expiry_days: 14 }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.punch_card_alert_settings set low_entries = 5 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.punch_card_alert_settings set expiry_days = 0 where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.punch_card_alert_settings where organization_id = $1", [org])))).code).toBe("42501");
    // only the two numbers are written by a client
    expect((await pgError(asUser(owner.id, (q) => q("update public.punch_card_alert_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("update public.punch_card_alert_settings set low_entries = 101 where organization_id = $1", [org])))).code).toBe("23514");
    // a read-only business keeps them readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.punch_card_alert_settings where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.punch_card_alert_settings set low_entries = 6 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(owner.id, (q) => q("update public.punch_card_alert_settings set low_entries = 2, expiry_days = 14 where organization_id = $1", [org]));
  });

  it("the ad platform settings and mappings: everyone reads them, owners and admins write them; the pulled spend is read by who sees costs, written by nobody (ADS-02 .. ADS-04)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.ad_platform_settings (organization_id) values ($1)", [org])))).code, u.email).toBe("42501");
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, event_name) values ($1, 'meta', 'deal_won', 'X')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.ad_platform_settings (organization_id) values ($1)", [org]));
    await asUser(admin.id, (q) => q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, event_name) values ($1, 'meta', 'deal_won', 'Converted')", [org]));
    await asAdmin((q) =>
      q("insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot) values ($1, 'google', current_date, 'gac-9', 'חורף', 100)", [org]),
    );
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.ad_platform_settings where organization_id = $1", [org])), u.email).toBe(1);
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.ad_event_mappings where organization_id = $1", [org])), u.email).toBe(1);
    }
    // the spend is a cost: owners, admins and managers by role (app.can_view_costs), never members or viewers
    for (const u of [owner, admin, manager]) expect(await asUser(u.id, (q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [org])), u.email).toBe(1);
    for (const u of [m1, viewer]) expect(await asUser(u.id, (q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [org])), u.email).toBe(0);
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.ad_event_mappings set is_active = false where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.ad_event_mappings where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("update public.ad_platform_settings set spend_on = false where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    for (const u of [owner, admin]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.ad_spend_days set cost_agorot = 1 where organization_id = $1", [org])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.ad_platform_settings where organization_id = $1", [org])))).code, u.email).toBe("42501");
      // the platform, the kind and the target are fixed after insert
      expect((await pgError(asUser(u.id, (q) => q("update public.ad_event_mappings set platform = 'google' where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.ad_event_mappings set event_name = 'Purchase' where organization_id = $1", [org])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("delete from public.ad_event_mappings where organization_id = $1", [org])).rowCount)).toBe(1);
  });

  it("the anomaly alert settings: everyone reads them, only owners and admins of a writable business set them, nobody deletes them (MNY-04)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.anomaly_alert_settings (organization_id, idle_rep_on) values ($1, false)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.anomaly_alert_settings (organization_id, idle_rep_on) values ($1, false)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const rows = await asUser(u.id, async (q) =>
        (await q<{ idle_rep_on: boolean; idle_rep_days: number }>("select idle_rep_on, idle_rep_days from public.anomaly_alert_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ idle_rep_on: false, idle_rep_days: 3 }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.anomaly_alert_settings set idle_rep_days = 5 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.anomaly_alert_settings set lead_drop_percent = 70 where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.anomaly_alert_settings where organization_id = $1", [org])))).code).toBe("42501");
    // only the switches and the numbers are written by a client, in their bounds
    expect((await pgError(asUser(owner.id, (q) => q("update public.anomaly_alert_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    for (const set of ["lead_drop_percent = 95", "idle_rep_days = 0", "quiet_form_min_inquiries = 501", "campaign_jump_percent = 10"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`update public.anomaly_alert_settings set ${set} where organization_id = $1`, [org])))).code, set).toBe("23514");
    }
    // a read-only business keeps them readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.anomaly_alert_settings where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.anomaly_alert_settings set idle_rep_days = 6 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(owner.id, (q) => q("update public.anomaly_alert_settings set idle_rep_on = true, lead_drop_percent = 50 where organization_id = $1", [org]));
  });

  it("the invoice provider settings: everyone reads them, only owners and admins of a writable business set the defaults, the connection is the server's, nobody deletes them (DOC-05)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.invoice_provider_settings (organization_id, locale) values ($1, 'en')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.invoice_provider_settings (organization_id, locale) values ($1, 'en')", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const rows = await asUser(u.id, async (q) =>
        (await q<{ locale: string; status: string }>("select locale, status from public.invoice_provider_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ locale: "en", status: "disconnected" }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.invoice_provider_settings set locale = 'he' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.invoice_provider_settings set default_doc_type = 'receipt' where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.invoice_provider_settings set status = 'connected' where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.invoice_provider_settings where organization_id = $1", [org])))).code).toBe("42501");
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.invoice_provider_settings where organization_id = $1", [org]))).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("update public.invoice_provider_settings set locale = 'he' where organization_id = $1", [org])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
  });

  it("the invoice provider sync log: owners and admins read it, also in a read-only business; no role writes it (DOC-16)", async () => {
    await asAdmin((q) => q("insert into public.invoice_provider_events (organization_id, provider, kind, code, day) values ($1, 'fake', 'retry', 'timeout', current_date)", [org]));
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    for (const state of [status, "read_only"]) {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [state, org]));
      try {
        for (const u of [owner, admin, manager, m1, viewer]) {
          const seen = await asUser(u.id, (q) => count(q, "select 1 from public.invoice_provider_events where organization_id = $1", [org]));
          if (u === owner || u === admin) expect(seen, `${state} ${u.email}`).toBeGreaterThan(0);
          else expect(seen, `${state} ${u.email}`).toBe(0);
        }
      } finally {
        await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
      }
    }
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.invoice_provider_events set hits = 9 where organization_id = $1", [org])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.invoice_provider_events where organization_id = $1", [org])))).code, u.email).toBe("42501");
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.invoice_provider_events (organization_id, provider, kind, day) values ($1, 'fake', 'connected', current_date)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
  });

  it("documents to assign: those who record documents read them (owner (475) א), with the plan key; no role writes them (DOC-11)", async () => {
    await asAdmin((q) =>
      q("insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot, customer_name) values ($1, 'fake', 'fake_doc_roles', 'receipt', 'R-1', '2026-11-01', 100, 'לקוח מהספק') on conflict do nothing", [org]),
    );
    const overrides = await asAdmin(async (q) => (await q<{ f: unknown }>("select feature_overrides as f from public.subscriptions where organization_id = $1", [org])).rows[0].f);
    try {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"documents\": true}' where organization_id = $1", [org]));
      for (const u of [owner, admin, manager, m1, viewer]) {
        const seen = await asUser(u.id, (q) => count(q, "select 1 from public.invoice_document_inbox where organization_id = $1", [org]));
        if (u === owner || u === admin || u === manager) expect(seen, u.email).toBe(1);
        else expect(seen, u.email).toBe(0);
      }
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"documents\": false}' where organization_id = $1", [org]));
      expect(await asUser(owner.id, (q) => count(q, "select 1 from public.invoice_document_inbox where organization_id = $1", [org]))).toBe(0);
      for (const u of [owner, admin, manager, m1, viewer]) {
        expect((await pgError(asUser(u.id, (q) => q("update public.invoice_document_inbox set number = 'x' where organization_id = $1", [org])))).code, u.email).toBe("42501");
        expect((await pgError(asUser(u.id, (q) => q("delete from public.invoice_document_inbox where organization_id = $1", [org])))).code, u.email).toBe("42501");
      }
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $1 where organization_id = $2", [overrides, org]));
      await asAdmin((q) => q("update public.invoice_document_inbox set status = 'dismissed', dismiss_reason = 'test', resolved_at = now(), customer_name = null, details_cleared_at = now() where provider_document_id = 'fake_doc_roles'"));
    }
  });

  it("the daily summary setting: every role keeps its own row, nobody reads or changes another's (USR-11 / WAB-03)", async () => {
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, (q) => q("insert into public.digest_settings (organization_id, send_at) values ($1, '09:00')", [org]));
      const rows = await asUser(u.id, async (q) =>
        (await q<{ user_id: string; enabled: boolean }>("select user_id, enabled from public.digest_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ user_id: u.id, enabled: false }]);
    }
    // an owner changes only their own row
    expect(await asUser(owner.id, async (q) => (await q("update public.digest_settings set send_at = '10:00' where organization_id = $1", [org])).rowCount)).toBe(1);
    const others = await asAdmin(async (q) =>
      (await q<{ n: number }>("select count(*)::int as n from public.digest_settings where organization_id = $1 and send_at = '10:00'", [org])).rows[0].n,
    );
    expect(others).toBe(1);
    // a viewer switches their own summary on
    expect(await asUser(viewer.id, async (q) => (await q("update public.digest_settings set enabled = true where organization_id = $1", [org])).rowCount)).toBe(1);
    await asAdmin((q) => q("update public.digest_settings set enabled = false where organization_id = $1", [org]));
  });

  it("the review requests: everyone reads them, only owners and admins of a writable business set them, nobody deletes them (RET-02)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.review_request_settings (organization_id, delay_days) values ($1, 3)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.review_request_settings (organization_id, delay_days) values ($1, 3)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      const rows = await asUser(u.id, async (q) =>
        (await q<{ delay_days: number; enabled: boolean }>("select delay_days, enabled from public.review_request_settings where organization_id = $1", [org])).rows,
      );
      expect(rows, u.email).toEqual([{ delay_days: 3, enabled: false }]);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.review_request_settings set delay_days = 5 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.review_request_settings set delay_days = 0 where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.review_request_settings where organization_id = $1", [org])))).code).toBe("42501");
    // the switch-on time is the server's
    expect((await pgError(asUser(owner.id, (q) => q("update public.review_request_settings set enabled_at = now() where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("update public.review_request_settings set delay_days = 31 where organization_id = $1", [org])))).code).toBe("23514");
    // a read-only business keeps them readable and frozen, for owners too
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(m1.id, (q) => count(q, "select 1 from public.review_request_settings where organization_id = $1", [org]))).toBe(1);
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, async (q) => (await q("update public.review_request_settings set delay_days = 6 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      }
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(owner.id, (q) => q("update public.review_request_settings set delay_days = 1 where organization_id = $1", [org]));
  });

  it("the sending pause: everyone reads it, owners and admins pause and resume it even read-only, never while closed (HEB-09)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'x')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'יום אבל')", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_sending_pauses where organization_id = $1 and paused", [org])), u.email).toBe(1);
    }
    // the stamps are the server's: who paused, and when
    const row = await asAdmin(async (q) => (await q<{ by: string; at: string | null }>("select paused_by as by, paused_at as at from public.org_sending_pauses where organization_id = $1", [org])).rows[0]);
    expect(row.by).toBe(admin.id);
    expect(row.at).not.toBeNull();
    for (const col of ["paused_by = null", "paused_at = now()", "resumed_by = null"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`update public.org_sending_pauses set ${col} where organization_id = $1`, [org])))).code, col).toBe("42501");
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    // a pause needs its reason
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_sending_pauses set reason = null where organization_id = $1", [org])))).code).toBe("23514");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_sending_pauses where organization_id = $1", [org])))).code).toBe("42501");
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    try {
      // read-only still takes leads, so the brake works there
      await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
      expect(await asUser(owner.id, async (q) => (await q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org])).rowCount)).toBe(1);
      const resumed = await asAdmin(async (q) => (await q<{ by: string; pby: string }>("select resumed_by as by, paused_by as pby from public.org_sending_pauses where organization_id = $1", [org])).rows[0]);
      expect(resumed).toEqual({ by: owner.id, pby: admin.id });
      // a closed business: nobody changes it (the owner keeps a role there for the plan screen)
      await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
      expect(await asUser(owner.id, async (q) => (await q("update public.org_sending_pauses set paused = true, reason = 'x' where organization_id = $1", [org])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
  });

  it("the sign-in hours: everyone reads them, owners and admins change them unless the business is closed (USR-15)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_sign_in_hours (organization_id, hours) values ($1, null)", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.org_sign_in_hours (organization_id, hours) values ($1, null)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_sign_in_hours where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_sign_in_hours set hours = null where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.org_sign_in_hours set hours = null where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_sign_in_hours set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_sign_in_hours where organization_id = $1", [org])))).code).toBe("42501");
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    try {
      // read-only still lets owners and admins change or clear the hours (like HEB-09); a closed business does not
      await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
      expect(await asUser(owner.id, async (q) => (await q("update public.org_sign_in_hours set hours = null where organization_id = $1", [org])).rowCount)).toBe(1);
      expect(await asUser(manager.id, async (q) => (await q("update public.org_sign_in_hours set hours = null where organization_id = $1", [org])).rowCount)).toBe(0);
      await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
      expect(await asUser(owner.id, async (q) => (await q("update public.org_sign_in_hours set hours = null where organization_id = $1", [org])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
  });

  it("the message settings: everyone reads them, owners and admins of a writable business change them (MSG-05, MSG-06)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_message_settings (organization_id, window_from) values ($1, '09:00')", [org])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.org_message_settings (organization_id, window_from) values ($1, '09:00')", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_message_settings where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_message_settings set window_from = '07:00' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.org_message_settings set window_from = '08:00' where organization_id = $1", [org])).rowCount)).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_message_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_message_settings where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("the privacy officer: everyone reads it, owners and admins of a writable business set it (PRK-06)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect(
        (await pgError(asUser(u.id, (q) => q("insert into public.org_privacy_settings (organization_id, privacy_officer_id) values ($1, $2)", [org, u.id])))).code,
        u.email,
      ).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.org_privacy_settings (organization_id, privacy_officer_id) values ($1, $2)", [org, m1.id]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_privacy_settings where organization_id = $1 and privacy_officer_id = $2", [org, m1.id])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_privacy_settings set privacy_officer_id = $2 where organization_id = $1", [org, u.id])).rowCount), u.email).toBe(0);
    }
    expect((await pgError(asUser(owner.id, (q) => q("update public.org_privacy_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.org_privacy_settings where organization_id = $1", [org])))).code).toBe("42501");
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await asUser(owner.id, async (q) => (await q("update public.org_privacy_settings set privacy_officer_id = null where organization_id = $1", [org])).rowCount)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(owner.id, (q) => q("update public.org_privacy_settings set privacy_officer_id = null where organization_id = $1", [org]));
  });

  it("the AI switch and usage log: everyone reads the switch, owners and admins set it; the log is the admins' and the person's own (AI-01, AI-02)", async () => {
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, false)", [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, false)", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.ai_settings where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.ai_settings set enabled = true where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect((await pgError(asUser(owner.id, (q) => q("update public.ai_settings set updated_by = null where organization_id = $1", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.ai_settings where organization_id = $1", [org])))).code).toBe("42501");
    await asAdmin((q) =>
      q("insert into public.ai_usage_log (organization_id, user_id, action, credits, month) values ($1, $2, 'record_summary', 1, current_date), ($1, $3, 'record_summary', 1, current_date)", [org, m1.id, manager.id]),
    );
    for (const u of [owner, admin]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org])), u.email).toBe(2);
    }
    expect(await asUser(m1.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(1);
    expect(await asUser(manager.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(1);
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.ai_usage_log where organization_id = $1", [org]))).toBe(0);
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.ai_usage_log (organization_id, action, credits, month) values ($1, 'record_summary', 1, current_date)", [org])))).code, u.email).toBe("42501");
    }
  });

  it("privacy requests: owners and admins only, the privacy officer mark adds nothing (PRK-02)", async () => {
    const id = await asAdmin(async (q) =>
      (await q<{ id: string }>(
        "insert into public.privacy_requests (organization_id, request_type, requester_name, contact_kind, contact_value, target_date) values ($1, 'access', 'פונה', 'email', 'p@example.com', current_date + 30) returning id",
        [org],
      )).rows[0].id,
    );
    await asUser(owner.id, (q) => q("insert into public.org_privacy_settings (organization_id, privacy_officer_id) values ($1, $2) on conflict (organization_id) do update set privacy_officer_id = excluded.privacy_officer_id", [org, m1.id]));
    try {
      for (const u of [owner, admin]) {
        expect(await asUser(u.id, (q) => count(q, "select 1 from public.privacy_requests where id = $1", [id])), u.email).toBe(1);
      }
      for (const u of [manager, m1, viewer]) {
        expect(await asUser(u.id, (q) => count(q, "select 1 from public.privacy_requests where id = $1", [id])), u.email).toBe(0);
        expect(await asUser(u.id, async (q) => (await q("update public.privacy_requests set status = 'verifying' where id = $1", [id])).rowCount), u.email).toBe(0);
        expect((await pgError(asUser(u.id, (q) => q("select public.privacy_request_link_create($1)", [org])))).code, u.email).toBe("42501");
      }
      expect(await asUser(admin.id, async (q) => (await q("update public.privacy_requests set status = 'verifying' where id = $1", [id])).rowCount)).toBe(1);
      for (const u of [owner, admin, manager, m1, viewer]) {
        expect((await pgError(asUser(u.id, (q) => q("delete from public.privacy_requests where id = $1", [id])))).code, u.email).toBe("42501");
      }
    } finally {
      await asUser(owner.id, (q) => q("update public.org_privacy_settings set privacy_officer_id = null where organization_id = $1", [org]));
    }
  });

  it("only admins change settings", async () => {
    await asUser(m1.id, async (q) => {
      expect((await q("update public.organizations set name = 'x' where id = $1", [org])).rowCount).toBe(0);
    });
    for (const sql of [
      "insert into public.pipelines (organization_id, name) values ($1, 'x')",
      "insert into public.teams (organization_id, name) values ($1, 'x')",
      "insert into public.lead_statuses (organization_id, name) values ($1, 'x')",
      "insert into public.disqualify_reasons (organization_id, name) values ($1, 'x')",
      "insert into public.record_type_options (organization_id, object_type, name) values ($1, 'contact', 'x')",
      "insert into public.whatsapp_templates (organization_id, name, body) values ($1, 'x', 'x')",
      // WA-04 (762 א): the templates sent through Meta are created by owners and admins only
      "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'x', 'he', 'utility', 'x')",
      // MSG-02
      "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'x', 'sms', 'marketing', 'x')",
      // SGN-01
      "insert into public.document_templates (organization_id, name, record_type, body) values ($1, 'x', 'contact', 'x')",
      // BRN-01
      "insert into public.branches (organization_id, name) values ($1, 'x')",
      // PRJ-01
      "insert into public.project_stages (organization_id, name) values ($1, 'x')",
      "insert into public.project_templates (organization_id, name) values ($1, 'x')",
      // APR-01 (a request is written by no client at all)
      "insert into public.approval_rules (organization_id, kind, threshold_bp, approver_kind) values ($1, 'quote_discount', 10, 'team_manager')",
      "insert into public.approval_requests (organization_id, quote_id, fingerprint, steps) values ($1, gen_random_uuid(), repeat('1', 64), '[]')",
      "insert into public.approval_requests (organization_id, subject_type, deal_id, fingerprint, steps) values ($1, 'deal', gen_random_uuid(), repeat('1', 64), '[]')",
      // FLD-11
      "insert into public.validation_rules (organization_id, object_type, conditions, message) values ($1, 'lead', '[{\"field\": \"builtin:phone\", \"op\": \"empty\"}]', 'x')",
      // BIZ-05
      "insert into public.prefill_forms (organization_id, name, record_type, title, fields) values ($1, 'x', 'contact', 'x', '{email}')",
      "insert into public.deal_loss_reasons (organization_id, name) values ($1, 'x')",
      "insert into public.deal_contact_roles (organization_id, name) values ($1, 'x')",
      // TASK-08
      "insert into public.activity_types (organization_id, base_type, name) values ($1, 'meeting', 'x')",
      // LEAD-05
      "insert into public.lead_score_rules (organization_id, field, op, points) values ($1, 'email', 'filled', 5)",
      "insert into public.meeting_types (organization_id, name) values ($1, 'x')",
      // CAL-17
      "insert into public.calendar_resources (organization_id, name) values ($1, 'x')",
      "insert into public.product_categories (organization_id, name) values ($1, 'x')",
      "insert into public.product_units (organization_id, name) values ($1, 'x')",
      // PRD-01: the catalog is written by owners and admins only (PRD-06 may refine)
      "insert into public.products (organization_id, name) values ($1, 'x')",
      // PL-01: price lists too
      "insert into public.price_lists (organization_id, name) values ($1, 'x')",
      "insert into public.goals (organization_id, scope, period, period_start, metric, target) values ($1, 'org', 'month', '2026-01-01', 'won_deals', 1)",
      "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'x', 'x', 'text')",
    ]) {
      expect((await pgError(asUser(m1.id, (q) => q(sql, [org])))).code, sql).toBe("42501");
      expect((await pgError(asUser(manager.id, (q) => q(sql, [org])))).code, sql).toBe("42501");
    }
    await asUser(admin.id, async (q) => {
      expect((await q("update public.organizations set name = 'שם חדש' where id = $1", [org])).rowCount).toBe(1);
      await q("insert into public.pipelines (organization_id, name) values ($1, 'חידושים')", [org]);
    });
  });

  it("a member cannot change configuration, in any table", async () => {
    await setVisibility("org");
    await asUser(admin.id, async (q) => {
      await q("insert into public.tags (organization_id, name) values ($1, 'תגית של מנהל')", [org]);
      await q("insert into public.products (organization_id, name) values ($1, 'מוצר של מנהל')", [org]);
      await q("insert into public.price_lists (organization_id, name) values ($1, 'מחירון של מנהל')", [org]);
      // PL-02: a price in that list for that product
      await q(
        `insert into public.price_list_lines (organization_id, price_list_id, product_id, price_agorot)
         select $1, l.id, p.id, 5000 from public.price_lists l, public.products p
          where l.organization_id = $1 and l.name = 'מחירון של מנהל' and p.organization_id = $1 and p.name = 'מוצר של מנהל'`,
        [org],
      );
      // PRD-09: a bundle made of that product
      await q("insert into public.products (organization_id, name, kind) values ($1, 'חבילה של מנהל', 'bundle')", [org]);
      await q(
        `insert into public.product_bundle_items (organization_id, bundle_id, component_id, quantity)
         select $1, b.id, p.id, 2 from public.products b, public.products p
          where b.organization_id = $1 and b.name = 'חבילה של מנהל' and p.organization_id = $1 and p.name = 'מוצר של מנהל'`,
        [org],
      );
      await q("insert into public.disqualify_reasons (organization_id, name) values ($1, 'סיבה של מנהל')", [org]);
      await q("insert into public.lead_score_rules (organization_id, field, op, points) values ($1, 'email', 'filled', 5)", [org]);
      await q("insert into public.record_type_options (organization_id, object_type, name) values ($1, 'company', 'סוג של מנהל')", [org]);
      await q("insert into public.goals (organization_id, scope, period, period_start, metric, target) values ($1, 'org', 'year', '2026-01-01', 'won_amount', 5000000)", [org]);
      await q(
        "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'contact', 'hobby', 'תחביב', 'text')",
        [org],
      );
      // LEAD-06: a lead field and where it goes on conversion
      const leadField = (
        await q<{ id: string }>(
          "insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'lead_hobby', 'תחביב', 'text') returning id",
          [org],
        )
      ).rows[0].id;
      await q(
        "insert into public.conversion_field_maps (organization_id, lead_field_id, target_type, target_field_id) select $1, $2, 'contact', id from public.field_definitions where organization_id = $1 and object_type = 'contact' and key = 'hobby'",
        [org, leadField],
      );
      await q(
        "insert into public.saved_views (organization_id, object_type, name, scope, owner_id) values ($1, 'lead', 'כל הלידים', 'org', $2)",
        [org, admin.id],
      );
    });
    await asUser(owner.id, (q) => q("select public.create_invitation($1, 'pending@example.test')", [org]));

    // WA-04: a WhatsApp template of the business (members read it; owners/admins write it)
    await asAdmin((q) =>
      q("insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'roles_template', 'he', 'utility', 'x')", [org]),
    );
    // CAL-17: a room of the business (members read it; owners/admins write it)
    await asAdmin((q) => q("insert into public.calendar_resources (organization_id, name) values ($1, 'roles_room')", [org]));
    const noop: Record<string, string> = {
      calendar_resources: "name = name",
      pipelines: "name = name",
      stages: "name = name",
      lead_statuses: "name = name",
      lead_sources: "name = name",
      disqualify_reasons: "name = name",
      record_type_options: "name = name",
      whatsapp_templates: "name = name",
      whatsapp_cloud_templates: "name = name",
      message_templates: "name = name",
      document_templates: "name = name",
      prefill_forms: "name = name",
      deal_loss_reasons: "name = name",
      deal_contact_roles: "name = name",
      activity_types: "name = name",
      lead_score_rules: "points = points",
      meeting_types: "name = name",
      // PRD-04, seeded for every organization
      product_categories: "name = name",
      product_units: "name = name",
      products: "name = name",
      price_lists: "name = name",
      price_list_lines: "min_quantity = min_quantity",
      product_bundle_items: "quantity = quantity",
      goals: "target = target",
      field_definitions: "label = label",
      conversion_field_maps: "target_field_id = target_field_id",
      teams: "name = name",
      team_members: "is_manager = is_manager",
      tags: "name = name",
      saved_views: "name = name",
    };
    for (const u of [m1, manager, viewer]) {
      await asUser(u.id, async (q) => {
        for (const [table, set] of Object.entries(noop)) {
          // the member can read these rows, so only the write policy stands in the way
          expect(await count(q, `select 1 from public.${table} where organization_id = $1`, [org]), `${table} readable`).toBeGreaterThan(0);
          expect((await q(`update public.${table} set ${set} where organization_id = $1`, [org])).rowCount, `update ${table}`).toBe(0);
          expect((await q(`delete from public.${table} where organization_id = $1`, [org])).rowCount, `delete ${table}`).toBe(0);
        }
        // invitations are not even readable for non-admins
        expect(await count(q, "select 1 from public.invitations where organization_id = $1", [org])).toBe(0);
        expect((await q("update public.invitations set revoked_at = now() where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.invitations where organization_id = $1", [org])).rowCount).toBe(0);
        // nor can they remove a colleague
        expect((await q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, m2.id])).rowCount).toBe(0);
      });
      const addToTeam = await pgError(
        asUser(u.id, (q) =>
          q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, m2.id]),
        ),
      );
      expect(addToTeam.code).toBe("42501");
      // nor add a conversion mapping (LEAD-06)
      const mapped = await pgError(
        asUser(u.id, (q) =>
          q(
            "insert into public.conversion_field_maps (organization_id, lead_field_id, target_type, mode) select $1, id, 'deal', 'none' from public.field_definitions where organization_id = $1 and key = 'lead_hobby'",
            [org],
          ),
        ),
      );
      expect(mapped.code, "insert conversion_field_maps").toBe("42501");
      // nor add a price to a price list (PL-02)
      const line = await asAdmin(
        async (q) =>
          (await q<{ price_list_id: string; product_id: string }>("select price_list_id, product_id from public.price_list_lines where organization_id = $1 limit 1", [org])).rows[0],
      );
      const addPrice = await pgError(
        asUser(u.id, (q) =>
          q("insert into public.price_list_lines (organization_id, price_list_id, product_id, min_quantity, discount_bp) values ($1, $2, $3, 50, 100)", [
            org,
            line.price_list_id,
            line.product_id,
          ]),
        ),
      );
      expect(addPrice.code).toBe("42501");
      // nor add a part to a bundle (PRD-09)
      const part = await asAdmin(
        async (q) =>
          (await q<{ bundle_id: string; component_id: string }>("select bundle_id, component_id from public.product_bundle_items where organization_id = $1 limit 1", [org])).rows[0],
      );
      const addPart = await pgError(
        asUser(u.id, (q) =>
          q("insert into public.product_bundle_items (organization_id, bundle_id, component_id, quantity) values ($1, $2, $3, 5)", [org, part.bundle_id, part.component_id]),
        ),
      );
      expect(addPart.code).toBe("42501");
    }
    const pending = await asAdmin((q) =>
      count(q, "select 1 from public.invitations where email = 'pending@example.test' and revoked_at is null"),
    );
    expect(pending).toBe(1);
  });

  it("a member cannot change a colleague's records, in any table", async () => {
    await setVisibility("org");
    const pipe = await asAdmin(async (q) => {
      const p = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [org])).rows[0].id;
      const s = (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [p])).rows[0].id;
      return { p, s };
    });
    const rec = await asUser(m2.id, async (q) => {
      const company = (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברה של m2') returning id", [org])).rows[0].id;
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'איש קשר של m2') returning id", [org])).rows[0].id;
      const contact2 = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'שני') returning id", [org])).rows[0].id;
      const deal = (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של m2', $2, $3) returning id", [org, pipe.p, pipe.s])
      ).rows[0].id;
      const task = (await q<{ id: string }>("insert into public.tasks (organization_id, title) values ($1, 'משימה של m2') returning id", [org])).rows[0].id;
      await q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, deal, contact]);
      return { company, contact, contact2, deal, task };
    });

    const tables: [string, string, string][] = [
      ["companies", rec.company, "industry = 'x'"],
      ["contacts", rec.contact, "job_title = 'x'"],
      ["deals", rec.deal, "amount_agorot = 1"],
      ["tasks", rec.task, "title = 'x'"],
    ];
    await asUser(m1.id, async (q) => {
      for (const [table, id, set] of tables) {
        expect(await count(q, `select 1 from public.${table} where id = $1`, [id]), `${table} readable`).toBe(1);
        expect((await q(`update public.${table} set ${set} where id = $1`, [id])).rowCount, `update ${table}`).toBe(0);
        expect((await q(`update public.${table} set deleted_at = now() where id = $1`, [id])).rowCount, `trash ${table}`).toBe(0);
        expect((await q(`delete from public.${table} where id = $1`, [id])).rowCount, `delete ${table}`).toBe(0);
      }
      expect((await q("update public.deal_contacts set role = 'user' where deal_id = $1", [rec.deal])).rowCount).toBe(0);
      expect((await q("delete from public.deal_contacts where deal_id = $1", [rec.deal])).rowCount).toBe(0);
    });
    const link = await pgError(
      asUser(m1.id, (q) =>
        q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3)", [org, rec.deal, rec.contact2]),
      ),
    );
    expect(link.code).toBe("42501");

    // the owner of the records can do all of it (except deleting, which is not a member's right)
    await asUser(m2.id, async (q) => {
      for (const [table, id, set] of tables) {
        expect((await q(`update public.${table} set ${set} where id = $1`, [id])).rowCount, `own update ${table}`).toBe(1);
      }
      expect((await q("update public.deal_contacts set role = null where deal_id = $1", [rec.deal])).rowCount).toBe(1);
    });
    for (const [table, id] of tables) {
      const err = await pgError(asUser(m2.id, (q) => q(`update public.${table} set deleted_at = now() where id = $1`, [id])));
      expect(err.code, `member trash own ${table}`).toBe("42501");
    }

    // only an admin purges, and only from the recycle bin; a manager does not
    await asUser(admin.id, async (q) => {
      for (const [table, id] of tables) {
        expect((await q(`delete from public.${table} where id = $1`, [id])).rowCount, `purge live ${table}`).toBe(0);
        expect((await q(`update public.${table} set deleted_at = now() where id = $1`, [id])).rowCount).toBe(1);
      }
    });
    for (const u of [m1, m2, manager]) {
      await asUser(u.id, async (q) => {
        for (const [table, id] of tables) {
          expect((await q(`delete from public.${table} where id = $1`, [id])).rowCount, `${u.email} purge ${table}`).toBe(0);
        }
      });
    }
    await asUser(admin.id, async (q) => {
      for (const [table, id] of [...tables].reverse()) {
        expect((await q(`delete from public.${table} where id = $1`, [id])).rowCount, `admin purge ${table}`).toBe(1);
      }
    });
  });

  it("contacts on a deal follow the deal; a new link needs a live contact the caller reads, and only the role changes (CON-03)", async () => {
    await setVisibility("own");
    const pipe = await asAdmin(async (q) => {
      const p = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [org])).rows[0].id;
      const s = (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [p])).rows[0].id;
      return { p, s };
    });
    const mine = await asUser(m1.id, async (q) => {
      const deal = (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקת תפקידים', $2, $3) returning id", [org, pipe.p, pipe.s])
      ).rows[0].id;
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'מקבלת החלטה') returning id", [org])).rows[0].id;
      const binned = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'בסל') returning id", [org])).rows[0].id;
      return { deal, contact, binned };
    });
    const theirs = await asUser(m2.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'של m2') returning id", [org])).rows[0].id,
    );
    await asUser(admin.id, (q) => q("update public.contacts set deleted_at = now() where id = $1", [mine.binned]));

    // the role comes from the business's list (role_id); the old code is the server's only
    const roleIds = await asAdmin(async (q) =>
      Object.fromEntries((await q<{ key: string; id: string }>("select key, id from public.deal_contact_roles where organization_id = $1 and key is not null", [org])).rows.map((r) => [r.key, r.id])),
    );
    const link = (contactId: string, role: string | null) => (q: Query) =>
      q("insert into public.deal_contacts (organization_id, deal_id, contact_id, role_id) values ($1, $2, $3, $4)", [org, mine.deal, contactId, role ? roleIds[role] : null]);

    // the deal's owner links a contact they read, with one of the four roles
    await asUser(m1.id, link(mine.contact, "decision_maker"));
    // not a contact they cannot read, nor one in the recycle bin, nor an unknown role
    expect((await pgError(asUser(m1.id, link(theirs, "user")))).code).toBe("42501");
    expect((await pgError(asUser(m1.id, link(mine.binned, "user")))).code).toBe("42501");
    await asAdmin(async (q) => {
      expect((await pgError(q("update public.deal_contacts set role = 'boss' where deal_id = $1", [mine.deal]))).code).toBe("23514");
    });

    // only the role of a link changes; moving it is "remove and add"
    expect(
      (await pgError(asUser(m1.id, (q) => q("update public.deal_contacts set contact_id = $1 where deal_id = $2", [theirs, mine.deal])))).code,
    ).toBe("42501");
    expect(
      (await pgError(asUser(m1.id, (q) => q("update public.deal_contacts set deal_id = deal_id where deal_id = $1", [mine.deal])))).code,
    ).toBe("42501");
    await asUser(m1.id, async (q) => {
      expect((await q("update public.deal_contacts set role_id = $2 where deal_id = $1", [mine.deal, roleIds.finance])).rowCount).toBe(1);
      expect((await q("update public.deal_contacts set role_id = null where deal_id = $1", [mine.deal])).rowCount).toBe(1);
    });

    // an admin reads every contact and may link m2's contact; m1 then sees the link but not the contact
    await asUser(admin.id, link(theirs, "influencer"));
    await asUser(m1.id, async (q) => {
      expect(await count(q, "select 1 from public.deal_contacts where deal_id = $1", [mine.deal])).toBe(2);
      expect(await count(q, "select 1 from public.contacts where id = $1", [theirs])).toBe(0);
    });
    // m2 does not read m1's deal, so none of its contacts either, and cannot touch them
    await asUser(m2.id, async (q) => {
      expect(await count(q, "select 1 from public.deal_contacts where deal_id = $1", [mine.deal])).toBe(0);
      expect((await q("update public.deal_contacts set role = 'user' where deal_id = $1", [mine.deal])).rowCount).toBe(0);
      expect((await q("delete from public.deal_contacts where deal_id = $1", [mine.deal])).rowCount).toBe(0);
    });
    // a viewer reading the deal (visibility org) still changes nothing
    await setVisibility("org");
    await asUser(viewer.id, async (q) => {
      expect(await count(q, "select 1 from public.deal_contacts where deal_id = $1", [mine.deal])).toBe(2);
      expect((await q("update public.deal_contacts set role = 'user' where deal_id = $1", [mine.deal])).rowCount).toBe(0);
      expect((await q("delete from public.deal_contacts where deal_id = $1", [mine.deal])).rowCount).toBe(0);
    });
    // the deal's owner removes the links, also of a contact they do not own
    await asUser(m1.id, async (q) => {
      expect((await q("delete from public.deal_contacts where deal_id = $1", [mine.deal])).rowCount).toBe(2);
    });
  });

  it("product lines follow the deal: readers read, editors write, nobody writes in the recycle bin (DLI-01)", async () => {
    await setVisibility("own");
    const pipe = await asAdmin(async (q) => {
      const p = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [org])).rows[0].id;
      const s = (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [p])).rows[0].id;
      return { p, s };
    });
    const deal = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, team_id) values ($1, 'עסקת שורות', $2, $3, $4) returning id", [
          org,
          pipe.p,
          pipe.s,
          team,
        ])
      ).rows[0].id,
    );
    const addLine = (description: string) => (q: Query) =>
      q("insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot) values ($1, $2, $3, 1, 1000)", [org, deal, description]);

    // the deal's owner, the manager of its team and an admin write lines
    await asUser(m1.id, addLine("של m1"));
    await asUser(manager.id, addLine("של המנהל"));
    await asUser(admin.id, addLine("של מנהל המערכת"));
    // m2 and the viewer do not read the deal (visibility own), so neither its lines
    for (const u of [m2, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.deal_lines where deal_id = $1", [deal]), u.email).toBe(0);
        expect((await q("update public.deal_lines set quantity = 5 where deal_id = $1", [deal])).rowCount).toBe(0);
        expect((await q("delete from public.deal_lines where deal_id = $1", [deal])).rowCount).toBe(0);
      });
      expect((await pgError(asUser(u.id, addLine("פולש")))).code).toBe("42501");
    }
    // visibility org: they read the lines, and still change nothing
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.deal_lines where deal_id = $1", [deal]), u.email).toBe(3);
        expect((await q("update public.deal_lines set quantity = 5 where deal_id = $1", [deal])).rowCount).toBe(0);
        expect((await q("delete from public.deal_lines where deal_id = $1", [deal])).rowCount).toBe(0);
      });
      expect((await pgError(asUser(u.id, addLine("פולש")))).code).toBe("42501");
    }
    // the server's columns are not the client's
    for (const set of ["total_agorot = 1", "price_includes_vat = true", "price_list_name = 'x'", "deal_id = deal_id", "product_id = null"]) {
      expect((await pgError(asUser(m1.id, (q) => q(`update public.deal_lines set ${set} where deal_id = $1`, [deal])))).code, set).toBe("42501");
    }
    await asUser(m1.id, async (q) => {
      expect((await q("update public.deal_lines set quantity = 2 where deal_id = $1", [deal])).rowCount).toBe(3);
    });
    // in the recycle bin the lines stay readable and frozen
    await asUser(admin.id, (q) => q("update public.deals set deleted_at = now() where id = $1", [deal]));
    for (const u of [m1, admin]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.deal_lines where deal_id = $1", [deal])).toBe(3);
        expect((await q("update public.deal_lines set quantity = 3 where deal_id = $1", [deal])).rowCount).toBe(0);
        expect((await q("delete from public.deal_lines where deal_id = $1", [deal])).rowCount).toBe(0);
      });
      expect((await pgError(asUser(u.id, addLine("בסל")))).code).toBe("42501");
    }
    // restored, its owner removes them
    await asUser(admin.id, (q) => q("update public.deals set deleted_at = null where id = $1", [deal]));
    await asUser(m1.id, async (q) => {
      expect((await q("delete from public.deal_lines where deal_id = $1", [deal])).rowCount).toBe(3);
    });
  });

  it("nobody can change the organization's billing status from a client", async () => {
    for (const u of [owner, admin]) {
      const err = await pgError(
        asUser(u.id, (q) => q("update public.organizations set status = 'active' where id = $1", [org])),
      );
      expect(err.code).toBe("42501");
    }
    const sub = await pgError(
      asUser(owner.id, (q) => q("update public.subscriptions set plan_key = 'business' where organization_id = $1", [org])),
    );
    expect(sub.code).toBe("42501");
  });

  it("membership rules: no self-promotion, the owner is protected, admins do not touch admins", async () => {
    const self = await pgError(
      asUser(m1.id, (q) => q("update public.memberships set role = 'admin' where organization_id = $1 and user_id = $2", [org, m1.id])),
    );
    expect(self.code).toBe("42501");

    await asUser(m1.id, async (q) => {
      // someone else's membership is simply not updatable for a member
      expect(
        (await q("update public.memberships set role = 'viewer', seat_type = 'view' where organization_id = $1 and user_id = $2", [org, m2.id])).rowCount,
      ).toBe(0);
      // but a member may mark themselves unavailable for lead distribution
      expect(
        (await q("update public.memberships set is_available = false where organization_id = $1 and user_id = $2", [org, m1.id])).rowCount,
      ).toBe(1);
    });

    const demoteOwner = await pgError(
      asUser(admin.id, (q) => q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, owner.id])),
    );
    expect(demoteOwner.code).toBe("42501");

    const makeOwner = await pgError(
      asUser(admin.id, (q) => q("update public.memberships set role = 'owner' where organization_id = $1 and user_id = $2", [org, m1.id])),
    );
    expect(["42501", "23505"]).toContain(makeOwner.code);

    const removeOwner = await pgError(
      asUser(admin.id, (q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, owner.id])),
    );
    expect(removeOwner.code).toBe("42501");

    const ownerLeaves = await pgError(
      asUser(owner.id, (q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, owner.id])),
    );
    expect(ownerLeaves.code).toBe("42501");

    const admin2 = await addMember(org, owner.id, "admin", "admin2");
    const adminOnAdmin = await pgError(
      asUser(admin.id, (q) => q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, admin2.id])),
    );
    expect(adminOnAdmin.code).toBe("42501");
    const adminRemovesAdmin = await pgError(
      asUser(admin.id, (q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, admin2.id])),
    );
    expect(adminRemovesAdmin.code).toBe("42501");

    // only the owner adds admins, by invitation or by promotion
    const adminPromotes = await pgError(
      asUser(admin.id, (q) => q("update public.memberships set role = 'admin' where organization_id = $1 and user_id = $2", [org, m1.id])),
    );
    expect(adminPromotes.code).toBe("42501");
    await asUser(owner.id, async (q) => {
      expect((await q("update public.memberships set role = 'admin' where organization_id = $1 and user_id = $2", [org, m1.id])).rowCount).toBe(1);
      expect((await q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, m1.id])).rowCount).toBe(1);
    });

    // an admin does manage ordinary members
    await asUser(admin.id, async (q) => {
      expect(
        (await q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, m2.id])).rowCount,
      ).toBe(1);
    });
    // a suspended member is locked out at once
    await asUser(m2.id, async (q) => {
      expect(await count(q, "select 1 from public.leads")).toBe(0);
      expect(await count(q, "select 1 from public.organizations where id = $1", [org])).toBe(0);
    });
    await asUser(admin.id, (q) =>
      q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, m2.id]),
    );
  });

  it("a member can leave, unless they still own records", async () => {
    const stillOwns = await pgError(
      asUser(m2.id, (q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, m2.id])),
    );
    expect(stillOwns.code).toBe("23503");

    const m3 = await addMember(org, owner.id, "member", "m3");
    await asUser(m3.id, async (q) => {
      expect((await q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, m3.id])).rowCount).toBe(1);
    });
  });

  it("only admins read the audit log", async () => {
    await asUser(admin.id, async (q) => {
      expect(await count(q, "select 1 from public.audit_log where organization_id = $1", [org])).toBeGreaterThan(0);
    });
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.audit_log")).toBe(0);
      });
    }
  });

  it("everyone reads the rest days; only owners and admins set them (CAL-03)", async () => {
    const insert = "insert into public.org_calendar_settings (organization_id, rest_weekdays) values ($1, '{6}')";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(insert, [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(insert, [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.org_calendar_settings where organization_id = $1", [org]), u.email).toBe(1);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.org_calendar_settings set holidays_rest = false where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.org_calendar_settings where organization_id = $1", [org])).rowCount).toBe(0);
      });
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.org_calendar_settings set rest_weekdays = '{5,6}' where organization_id = $1", [org])).rowCount).toBe(1);
    });
    const row = await asAdmin(async (q) =>
      (await q<{ rest_weekdays: number[]; holidays_rest: boolean }>("select rest_weekdays, holidays_rest from public.org_calendar_settings where organization_id = $1", [org])).rows[0],
    );
    expect(row).toEqual({ rest_weekdays: [5, 6], holidays_rest: true });
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.org_calendar_settings where organization_id = $1", [org])).rowCount).toBe(1);
    });
  });

  it("leave: everyone reads it; each role writes its own; the owner anyone's, an admin all but the owner's (CAP-09)", async () => {
    const add = (actor: U, user: U) =>
      asUser(actor.id, async (q) =>
        (await q<{ id: string }>("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, current_date + 40, current_date + 41) returning id", [org, user.id])).rows[0].id,
      );
    const ids: Record<string, string> = {};
    for (const u of [owner, admin, manager, m1, viewer]) ids[u.id] = await add(u, u);
    // a manager or a member never for someone else, not even their own team
    for (const [actor, target] of [[manager, m1], [m1, m2], [viewer, m1], [m1, owner]] as const) {
      expect((await pgError(add(actor, target))).code, actor.email).toBe("42501");
    }
    ids.byAdmin = await add(admin, m2);
    ids.byOwner = await add(owner, admin);
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.member_leaves where organization_id = $1", [org]), u.email).toBe(7);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        // only their own row changes
        expect((await q("update public.member_leaves set ends_on = current_date + 42 where organization_id = $1", [org])).rowCount, u.email).toBe(1);
        expect((await q("delete from public.member_leaves where organization_id = $1 and id <> $2", [org, ids[u.id]])).rowCount, u.email).toBe(0);
      });
    }
    // an admin: everyone's but the owner's (and other admins', none here besides themselves)
    await asUser(admin.id, async (q) => {
      expect((await q("update public.member_leaves set ends_on = current_date + 43 where organization_id = $1", [org])).rowCount).toBe(6);
      expect((await q("delete from public.member_leaves where organization_id = $1", [org])).rowCount).toBe(6);
    });
    expect((await pgError(add(admin, owner))).code).toBe("42501");
    await asUser(owner.id, async (q) => {
      expect((await q("delete from public.member_leaves where organization_id = $1", [org])).rowCount).toBe(1);
    });
  });

  it("a deputy reads the absent colleague's unanswered lead and task, only during the absence, even under 'own' (HEB-08)", async () => {
    await setVisibility("own");
    const lead = await insertLead(owner.id, org, { full_name: "ליד שמחכה", owner_id: m2.id });
    const task = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tasks (organization_id, title, owner_id) values ($1, 'לחזור', $2) returning id", [org, m2.id])).rows[0].id,
    );
    const leave = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on, kind, deputy_id) values ($1, $2, current_date - 1, current_date + 1, 'reserve', $3) returning id", [org, m2.id, m1.id])).rows[0].id,
    );
    const seesTask = (u: U) => asUser(u.id, async (q) => (await count(q, "select 1 from public.tasks where id = $1", [task])) === 1);
    expect(await sees(m1.id, lead)).toBe(true);
    expect(await seesTask(m1)).toBe(true);
    for (const u of [manager, viewer]) {
      expect(await sees(u.id, lead), u.email).toBe(false);
      expect(await seesTask(u), u.email).toBe(false);
    }
    // the deputy works the task but does not hand it over
    await asUser(m1.id, async (q) => {
      expect((await q("update public.tasks set title = 'לחזור מחר' where id = $1 returning id", [task])).rowCount).toBe(1);
    });
    expect((await pgError(asUser(m1.id, (q) => q("update public.tasks set owner_id = $2 where id = $1", [task, m1.id])))).hint).toBe("task:deputy_owner");
    // the absence ended: nothing any more
    await asAdmin((q) => q("update public.member_leaves set starts_on = current_date - 5, ends_on = current_date - 3 where id = $1", [leave]));
    expect(await sees(m1.id, lead)).toBe(false);
    expect(await seesTask(m1)).toBe(false);
    await asUser(owner.id, (q) => q("delete from public.member_leaves where id = $1", [leave]));
  });

  it("a team task: its team sees it until someone takes it, even under 'own'; only who may give the team tasks makes one (TASK-07)", async () => {
    await setVisibility("own");
    const make = (u: U) =>
      asUser(u.id, async (q) =>
        (await q<{ id: string; owner_id: string | null }>("insert into public.tasks (organization_id, title, team_id) values ($1, 'לצוות', $2) returning id, owner_id", [org, team])).rows[0],
      );
    const seesTask = (u: U, id: string) => asUser(u.id, async (q) => (await count(q, "select 1 from public.tasks where id = $1", [id])) === 1);
    // a member outside the team and a viewer may not give the team a task
    expect(await pgError(make(m2))).toMatchObject({ code: "42501", hint: "task:team" });
    expect((await pgError(make(viewer))).code).toBe("42501");
    const task = await make(manager);
    expect(task.owner_id).toBeNull();
    for (const u of [owner, admin, manager, m1]) expect(await seesTask(u, task.id), u.email).toBe(true);
    for (const u of [m2, viewer]) expect(await seesTask(u, task.id), u.email).toBe(false);
    // seeing is not editing, and nobody but the team takes it
    await asUser(m1.id, async (q) => {
      expect((await q("update public.tasks set title = 'x' where id = $1", [task.id])).rowCount).toBe(0);
      expect((await q("delete from public.tasks where id = $1", [task.id])).rowCount).toBe(0);
    });
    for (const u of [m2, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("select public.take_task($1, $2)", [org, task.id])))).code, u.email).toBe("42501");
    }
    const taken = await asUser(m1.id, async (q) => (await q<{ r: unknown }>("select public.take_task($1, $2) as r", [org, task.id])).rows[0].r);
    expect(taken).toEqual({ ok: true, owner_id: m1.id });
    // now the usual rules: the taker edits it, the team's manager still reads it
    await asUser(m1.id, async (q) => {
      expect((await q("update public.tasks set title = 'שלי' where id = $1", [task.id])).rowCount).toBe(1);
    });
    expect(await seesTask(manager, task.id)).toBe(true);
    expect(await seesTask(m2, task.id)).toBe(false);
  });

  it("everyone reads the VAT status; only owners and admins set it (TAX-01)", async () => {
    const insert = "insert into public.org_document_settings (organization_id, vat_status) values ($1, 'exempt')";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(insert, [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(insert, [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.org_document_settings where organization_id = $1", [org]), u.email).toBe(1);
        expect((await q<{ v: boolean }>("select app.org_charges_vat($1) as v", [org])).rows[0].v, u.email).toBe(false);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.org_document_settings where organization_id = $1", [org])).rowCount).toBe(0);
      });
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org])).rowCount).toBe(1);
    });
    expect(
      await asAdmin(async (q) => (await q<{ vat_status: string }>("select vat_status from public.org_document_settings where organization_id = $1", [org])).rows[0].vat_status),
    ).toBe("licensed");
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.org_document_settings where organization_id = $1", [org])).rowCount).toBe(1);
    });
  });

  it("everyone reads the response target; only owners and admins set it, and the reports follow it (CAP-10)", async () => {
    const insert = "insert into public.lead_response_settings (organization_id, target_minutes) values ($1, 30)";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(insert, [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(insert, [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.lead_response_settings where organization_id = $1", [org]), u.email).toBe(1);
        expect((await q<{ t: number }>("select app.response_target_minutes($1) as t", [org])).rows[0].t, u.email).toBe(30);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.lead_response_settings set target_minutes = 90 where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.lead_response_settings where organization_id = $1", [org])).rowCount).toBe(0);
      });
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.lead_response_settings set target_minutes = 90 where organization_id = $1", [org])).rowCount).toBe(1);
    });
    expect(
      await asAdmin(async (q) => (await q<{ t: number }>("select target_minutes as t from public.lead_response_settings where organization_id = $1", [org])).rows[0].t),
    ).toBe(90);
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.lead_response_settings where organization_id = $1", [org])).rowCount).toBe(1);
      // no row: the initial 60
      expect((await q<{ t: number }>("select app.response_target_minutes($1) as t", [org])).rows[0].t).toBe(60);
    });
  });

  it("everyone reads the number series; only owners and admins set prefix and start; nobody deletes it (QUO-03)", async () => {
    const insert = "insert into public.number_sequences (organization_id, kind, prefix, start_number) values ($1, 'quote', 'Q-', 100)";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(insert, [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(insert, [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.number_sequences where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.number_sequences set prefix = 'X' where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("delete from public.number_sequences where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
    expect(await asUser(owner.id, async (q) => (await q("update public.number_sequences set start_number = 200 where organization_id = $1", [org])).rowCount)).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ p: string; s: string }>("select prefix as p, start_number as s from public.number_sequences where organization_id = $1", [org])).rows[0])).toEqual({
      p: "Q-",
      s: "200",
    });
  });

  it("everyone reads the lead distribution settings and rules; only owners and admins change them (CAP-08)", async () => {
    // the plan key is opened here, whatever the business's plan
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"lead_distribution\": true}' where organization_id = $1", [org]),
    );
    const team = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'חלוקה') returning id", [org])).rows[0].id);
    const source = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.lead_sources (organization_id, name) values ($1, 'מקור חלוקה') returning id", [org])).rows[0].id);
    const settings = "insert into public.lead_distribution_settings (organization_id, method) values ($1, 'load')";
    const rule = "insert into public.lead_routing_rules (organization_id, source_id, team_id) values ($1, $2, $3)";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(settings, [org])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q(rule, [org, source, team])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(settings, [org]));
    await asUser(owner.id, (q) => q(rule, [org, source, team]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.lead_distribution_settings where organization_id = $1", [org]), u.email).toBe(1);
        expect(await count(q, "select 1 from public.lead_routing_rules where organization_id = $1", [org]), u.email).toBe(1);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.lead_distribution_settings set method = 'weighted' where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.lead_distribution_settings where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("update public.lead_routing_rules set is_active = false where organization_id = $1", [org])).rowCount).toBe(0);
        expect((await q("delete from public.lead_routing_rules where organization_id = $1", [org])).rowCount).toBe(0);
      });
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.lead_distribution_settings set method = 'weighted' where organization_id = $1", [org])).rowCount).toBe(1);
      expect((await q("update public.lead_routing_rules set position = 3 where organization_id = $1", [org])).rowCount).toBe(1);
    });
    expect(
      await asAdmin(async (q) => (await q<{ m: string }>("select method as m from public.lead_distribution_settings where organization_id = $1", [org])).rows[0].m),
    ).toBe("weighted");
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.lead_routing_rules where organization_id = $1", [org])).rowCount).toBe(1);
      expect((await q("delete from public.lead_distribution_settings where organization_id = $1", [org])).rowCount).toBe(1);
    });
    await asAdmin(async (q) => {
      await q("delete from public.teams where id = $1", [team]);
      await q("update public.subscriptions set feature_overrides = feature_overrides - 'lead_distribution' where organization_id = $1", [org]);
    });
  });

  it("everyone reads the important fields; only owners and admins change them (DQL-01)", async () => {
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.completeness_settings where organization_id = $1", [org]), u.email).toBe(4);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.completeness_settings set fields = '{phone}' where organization_id = $1 and object_type = 'lead'", [org])).rowCount, u.email).toBe(0);
      });
      expect((await pgError(asUser(u.id, (q) => q("delete from public.completeness_settings where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
    for (const u of [owner, admin]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.completeness_settings set fields = '{phone,owner_id}' where organization_id = $1 and object_type = 'lead'", [org])).rowCount, u.email).toBe(1);
      });
    }
    expect(
      await asAdmin(async (q) => (await q<{ fields: string[] }>("select fields from public.completeness_settings where organization_id = $1 and object_type = 'lead'", [org])).rows[0].fields),
    ).toEqual(["phone", "owner_id"]);
    await asUser(owner.id, (q) => q("update public.completeness_settings set fields = app.completeness_default_keys('lead') where organization_id = $1 and object_type = 'lead'", [org]));
  });

  it("extra permissions: owners and admins grant and read all; a member reads only their own; nobody writes the table (PRM-01)", async () => {
    const set = (by: string, user: string, keys: string) => asUser(by, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, user, keys]));
    await set(owner.id, m1.id, "{export}");
    await set(admin.id, manager.id, "{import}");
    for (const u of [manager, m1, m2, viewer]) {
      expect((await pgError(set(u.id, m2.id, "{export}"))).code, u.email).toBe("42501");
    }
    expect((await pgError(set(owner.id, viewer.id, "{export}"))).hint).toBe("permissions:role");
    for (const u of [owner, admin]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.member_permissions where organization_id = $1", [org])), u.email).toBe(2);
    }
    for (const [u, n] of [[manager, 1], [m1, 1], [m2, 0], [viewer, 0]] as const) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.member_permissions where organization_id = $1", [org])), u.email).toBe(n);
    }
    for (const u of [owner, admin, manager, m1]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.member_permissions set permissions = '{}' where organization_id = $1", [org])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.member_permissions where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
    await set(owner.id, m1.id, "{}");
    await set(owner.id, manager.id, "{}");
  });

  it("support requests: every member sends their own; the requester reads theirs, owners and admins all; nobody changes them (USR-12)", async () => {
    const send = (u: U, subject: string) =>
      asUser(u.id, (q) => q("insert into public.support_requests (organization_id, category, subject, message) values ($1, 'question', $2, 'טקסט')", [org, subject]));
    for (const u of [owner, admin, manager, m1, viewer]) await send(u, `usr12-${u.email}`);
    const mine = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.support_requests where organization_id = $1 and subject like 'usr12-%'", [org]));
    expect(await mine(owner)).toBe(5);
    expect(await mine(admin)).toBe(5);
    for (const u of [manager, m1, viewer]) expect(await mine(u), u.email).toBe(1);
    expect(await mine(m2)).toBe(0);
    // the requester is the session, whoever is named; another person's id is not taken
    const row = await asUser(m2.id, async (q) =>
      (await q<{ user_id: string; status: string }>("insert into public.support_requests (organization_id, category, subject, message) values ($1, 'bug', 'usr12-x', 'x') returning user_id, status", [org])).rows[0],
    );
    expect(row).toEqual({ user_id: m2.id, status: "open" });
    expect((await pgError(asUser(m2.id, (q) => q("insert into public.support_requests (organization_id, user_id, category, subject, message) values ($1, $2, 'bug', 'x', 'x')", [org, owner.id])))).code).toBe("42501");
    expect((await pgError(asUser(m2.id, (q) => q("insert into public.support_requests (organization_id, category, subject, message, status) values ($1, 'bug', 'x', 'x', 'closed')", [org])))).code).toBe("42501");
    for (const u of [owner, admin, m1]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.support_requests set status = 'closed' where organization_id = $1", [org])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.support_requests where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
  });

  it("everyone reads the card layout; only owners and admins write it, and nobody deletes it (FLD-08)", async () => {
    const layout = JSON.stringify([{ title: "קשר", columns: 2, fields: ["phone", "email"] }]);
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.card_layouts (organization_id, object_type, groups) values ($1, 'contact', $2)", [org, layout])))).code, u.email).toBe(
        "42501",
      );
    }
    await asUser(admin.id, (q) => q("insert into public.card_layouts (organization_id, object_type, groups) values ($1, 'contact', $2)", [org, layout]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.card_layouts where organization_id = $1 and object_type = 'contact'", [org]), u.email).toBe(1);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect((await q("update public.card_layouts set groups = '[]' where organization_id = $1", [org])).rowCount, u.email).toBe(0);
      });
    }
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("delete from public.card_layouts where organization_id = $1", [org])))).code, u.email).toBe("42501");
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.card_layouts set groups = '[]' where organization_id = $1 and object_type = 'contact'", [org])).rowCount).toBe(1);
    });
    expect(
      await asAdmin(async (q) => (await q<{ g: unknown }>("select groups as g from public.card_layouts where organization_id = $1 and object_type = 'contact'", [org])).rows[0].g),
    ).toEqual([]);
  });

  it("only owners and admins read and write the bank details (TAX-02 follow-up)", async () => {
    const insert = "insert into public.org_bank_details (organization_id, bank_name, bank_branch, bank_account) values ($1, 'בנק לאומי', '800', '7654321')";
    for (const u of [manager, m1, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q(insert, [org])))).code, u.email).toBe("42501");
    }
    await asUser(admin.id, (q) => q(insert, [org]));
    for (const u of [owner, admin]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.org_bank_details where organization_id = $1", [org]), u.email).toBe(1);
      });
    }
    for (const u of [manager, m1, viewer]) {
      await asUser(u.id, async (q) => {
        expect(await count(q, "select 1 from public.org_bank_details where organization_id = $1", [org]), u.email).toBe(0);
        expect((await q("update public.org_bank_details set bank_branch = '1' where organization_id = $1", [org])).rowCount, u.email).toBe(0);
        expect((await q("delete from public.org_bank_details where organization_id = $1", [org])).rowCount, u.email).toBe(0);
      });
    }
    await asUser(owner.id, async (q) => {
      expect((await q("update public.org_bank_details set bank_branch = '801' where organization_id = $1", [org])).rowCount).toBe(1);
    });
    expect(
      await asAdmin(async (q) => (await q<{ bank_branch: string }>("select bank_branch from public.org_bank_details where organization_id = $1", [org])).rows[0].bank_branch),
    ).toBe("801");
    await asUser(admin.id, async (q) => {
      expect((await q("delete from public.org_bank_details where organization_id = $1", [org])).rowCount).toBe(1);
    });
  });

  it("meetings follow the record they are about; organizer, creator and participants always see them (CAL-01)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { full_name: "ליד לפגישה", team_id: team });
    const meetingSql =
      "insert into public.meetings (organization_id, title, starts_at, ends_at, lead_id) values ($1, $2, now() + interval '1 day', now() + interval '1 day 1 hour', $3) returning id, owner_id";
    const onLead = await asUser(m1.id, async (q) => (await q<{ id: string; owner_id: string }>(meetingSql, [org, "פגישה על ליד", lead])).rows[0]);
    expect(onLead.owner_id).toBe(m1.id);
    const internal = await asUser(m1.id, async (q) => (await q<{ id: string }>(meetingSql, [org, "פגישה פנימית", null])).rows[0].id);

    const seesMeeting = (userId: string, id: string) =>
      asUser(userId, async (q) => (await count(q, "select 1 from public.meetings where id = $1", [id])) === 1);
    expect(await seesMeeting(m2.id, onLead.id)).toBe(false);
    expect(await seesMeeting(viewer.id, onLead.id)).toBe(false);
    expect(await seesMeeting(manager.id, onLead.id)).toBe(true); // manages the lead's team
    expect(await seesMeeting(admin.id, onLead.id)).toBe(true);
    // no record, but the organizer is in the team he manages (owner's answer, 12 October 2026; 0093)
    expect(await seesMeeting(manager.id, internal)).toBe(true);
    expect(await seesMeeting(m2.id, internal)).toBe(false);
    expect(await seesMeeting(admin.id, internal)).toBe(true);

    // a meeting on a record one cannot see is refused
    const blocked = await pgError(asUser(m2.id, (q) => q(meetingSql, [org, "x", lead])));
    expect(blocked.code).toBe("42501");
    // a viewer sets up nothing
    const byViewer = await pgError(asUser(viewer.id, (q) => q(meetingSql, [org, "x", null])));
    expect(byViewer.code).toBe("42501");

    // the record's editors edit its meetings; others do not. The manager of the
    // organizer's team edits the internal one too (owner's answer, 12 October 2026; 0097)
    await asUser(manager.id, async (q) => {
      expect((await q("update public.meetings set outcome = 'סוכם המשך' where id = $1", [onLead.id])).rowCount).toBe(1);
      expect((await q("update public.meetings set outcome = 'x' where id = $1", [internal])).rowCount).toBe(1);
    });
    await asUser(m2.id, async (q) => {
      expect((await q("update public.meetings set status = 'held' where id = $1", [onLead.id])).rowCount).toBe(0);
    });

    // adding a participant is editing the meeting: m2 may not, m1 may
    const notEditor = await pgError(
      asUser(m2.id, (q) => q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [org, onLead.id, m2.id])),
    );
    expect(notEditor.code).toBe("42501");
    await asUser(m1.id, (q) =>
      q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3), ($1, $4, $3)", [org, onLead.id, m2.id, internal]),
    );
    // a participant sees the meeting and who comes, and records how it went
    expect(await seesMeeting(m2.id, onLead.id)).toBe(true);
    expect(await seesMeeting(m2.id, internal)).toBe(true);
    await asUser(m2.id, async (q) => {
      expect(await count(q, "select 1 from public.meeting_participants where meeting_id = $1", [onLead.id])).toBe(1);
      expect((await q("update public.meetings set status = 'held', outcome = 'נסגר' where id = $1", [onLead.id])).rowCount).toBe(1);
      // ...but cannot delete what someone else set up
      expect((await q("delete from public.meetings where id = $1", [onLead.id])).rowCount).toBe(0);
    });
    // a viewer participant sees it and still writes nothing
    await asUser(m1.id, (q) =>
      q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [org, internal, viewer.id]),
    );
    expect(await seesMeeting(viewer.id, internal)).toBe(true);
    await asUser(viewer.id, async (q) => {
      expect((await q("update public.meetings set status = 'cancelled' where id = $1", [internal])).rowCount).toBe(0);
    });

    // a member cannot move a meeting onto a record they cannot see
    const hidden = await insertLead(admin.id, org, { full_name: "ליד של מנהלת" });
    const moved = await pgError(asUser(m1.id, (q) => q("update public.meetings set lead_id = $1 where id = $2", [hidden, internal])));
    expect(moved.code).toBe("42501");

    // a read-only organization keeps its meetings readable and frozen
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    await asUser(m1.id, async (q) => {
      expect(await count(q, "select 1 from public.meetings where id = $1", [onLead.id])).toBe(1);
      expect((await q("update public.meetings set title = 'y' where id = $1", [onLead.id])).rowCount).toBe(0);
      expect((await q("delete from public.meetings where id = $1", [internal])).rowCount).toBe(0);
    });
    await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));

    // the creator removes a meeting set up by mistake; its participants go with it
    await asUser(m1.id, async (q) => {
      expect((await q("delete from public.meetings where id = $1", [internal])).rowCount).toBe(1);
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.meeting_participants where meeting_id = $1", [internal]))).toBe(0);
    await setVisibility("org");
  });

  it("a meeting's organizer changes only by the organizer, its creator or an owner/admin (CAL-01)", async () => {
    const lead = await insertLead(m1.id, org, { full_name: "ליד להעברת פגישה", team_id: team });
    const id = await asUser(m1.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.meetings (organization_id, title, starts_at, ends_at, lead_id) values ($1, 'פגישה להעברה', now() + interval '1 day', now() + interval '1 day 1 hour', $2) returning id",
          [org, lead],
        )
      ).rows[0].id,
    );
    await asUser(m1.id, (q) => q("insert into public.meeting_participants (organization_id, meeting_id, user_id) values ($1, $2, $3)", [org, id, m2.id]));
    const organizer = () => asAdmin(async (q) => (await q<{ owner_id: string }>("select owner_id from public.meetings where id = $1", [id])).rows[0].owner_id);

    // a participant edits the meeting but cannot make themselves its organizer
    const grab = await pgError(asUser(m2.id, (q) => q("update public.meetings set owner_id = $1 where id = $2", [m2.id, id])));
    expect(grab.code).toBe("42501");
    // the manager of the lead's team is neither organizer nor creator: he edits the meeting, but cannot take it
    await asUser(manager.id, async (q) => {
      expect((await q("update public.meetings set outcome = 'מנהל' where id = $1", [id])).rowCount).toBe(1);
    });
    const byManager = await pgError(asUser(manager.id, (q) => q("update public.meetings set owner_id = $1 where id = $2", [manager.id, id])));
    expect(byManager.code).toBe("42501");
    // not in two steps either: first linking it to a lead of their own, then taking it
    const ownLead = await insertLead(m2.id, org, { full_name: "ליד של m2 לעקיפה" });
    await asUser(m2.id, async (q) => {
      expect((await q("update public.meetings set lead_id = $1 where id = $2", [ownLead, id])).rowCount).toBe(1);
    });
    const twoStep = await pgError(asUser(m2.id, (q) => q("update public.meetings set owner_id = $1, lead_id = null where id = $2", [m2.id, id])));
    expect(twoStep.code).toBe("42501");
    expect(await organizer()).toBe(m1.id);

    // the organizer hands it over; nobody may leave it without one
    await asUser(m1.id, async (q) => {
      expect((await q("update public.meetings set owner_id = $1 where id = $2", [m2.id, id])).rowCount).toBe(1);
    });
    expect(await organizer()).toBe(m2.id);
    const toNobody = await pgError(asUser(m2.id, (q) => q("update public.meetings set owner_id = null where id = $1", [id])));
    expect(toNobody.code).toBe("23503");
    // a viewer cannot be the organizer
    const toViewer = await pgError(asUser(m2.id, (q) => q("update public.meetings set owner_id = $1 where id = $2", [viewer.id, id])));
    expect(toViewer.code).toBe("23503");

    // the creator takes it back, and an admin can move it too
    await asUser(m1.id, async (q) => {
      expect((await q("update public.meetings set owner_id = $1 where id = $2", [m1.id, id])).rowCount).toBe(1);
    });
    await asUser(admin.id, async (q) => {
      expect((await q("update public.meetings set owner_id = $1 where id = $2", [manager.id, id])).rowCount).toBe(1);
    });
    expect(await organizer()).toBe(manager.id);

    // on a new meeting a member is the organizer themself; an admin may name someone else
    const insertFor = (actor: string, ownerId: string) =>
      asUser(actor, (q) =>
        q("insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id) values ($1, 'x', now(), now() + interval '1 hour', $2)", [org, ownerId]),
      );
    expect((await pgError(insertFor(m1.id, m2.id))).code).toBe("42501");
    expect((await insertFor(m1.id, m1.id)).rowCount).toBe(1);
    expect((await insertFor(admin.id, m2.id)).rowCount).toBe(1);
    expect((await pgError(insertFor(admin.id, viewer.id))).code).toBe("23503");
  });

  it("a contact's further phones and emails follow the contact: who reads it reads them, who edits it changes them (CON-01)", async () => {
    await setVisibility("own");
    const contact = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, 'איש של m1', $2) returning id", [org, team])).rows[0].id,
    );
    const add = (u: U, value: string) =>
      asUser(u.id, (q) =>
        q<{ id: string }>("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', $3) returning id", [org, contact, value]),
      );
    const mine = (await add(m1, "052-1110001")).rows[0].id;
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.contact_channels where contact_id = $1", [contact]));
    const relabel = (u: U) => asUser(u.id, async (q) => (await q("update public.contact_channels set label = 'work' where id = $1", [mine])).rowCount);

    // a colleague who cannot see the contact sees, adds and changes nothing
    expect(await seen(m2)).toBe(0);
    expect((await pgError(add(m2, "052-1110002"))).code).toBe("42501");
    expect(await relabel(m2)).toBe(0);
    await asUser(m2.id, async (q) => expect((await q("delete from public.contact_channels where id = $1", [mine])).rowCount).toBe(0));
    // the team's manager and an admin do
    expect(await seen(manager)).toBe(1);
    expect(await relabel(manager)).toBe(1);
    expect((await add(manager, "052-1110003")).rowCount).toBe(1);
    expect(await seen(admin)).toBe(2);

    // reading is not editing: with visibility "org" a colleague and a viewer read, and change nothing
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(2);
      expect((await pgError(add(u, "052-1110004"))).code, u.email).toBe("42501");
      expect(await relabel(u), u.email).toBe(0);
      await asUser(u.id, async (q) => expect((await q("delete from public.contact_channels where id = $1", [mine])).rowCount, u.email).toBe(0));
    }

    // a read-only organization keeps them readable and unchanged
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await seen(m1)).toBe(2);
      expect((await pgError(add(m1, "052-1110005"))).code).toBe("42501");
      expect(await relabel(m1)).toBe(0);
      await asUser(m1.id, async (q) => expect((await q("delete from public.contact_channels where id = $1", [mine])).rowCount).toBe(0));
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    await asUser(m1.id, async (q) => expect((await q("delete from public.contact_channels where id = $1", [mine])).rowCount).toBe(1));
  });

  it("a contact's companies follow the contact, and a new link needs a company the person reads (CON-05)", async () => {
    await setVisibility("own");
    const [contact, ownCompany, otherCompany] = await asUser(m1.id, async (q) => {
      const c = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, 'עובדת של m1', $2) returning id", [org, team])).rows[0].id;
      const a = (await q<{ id: string }>("insert into public.companies (organization_id, name, team_id) values ($1, 'חברה של m1', $2) returning id", [org, team])).rows[0].id;
      return [c, a];
    }).then(async ([c, a]) => [c, a, await asUser(m2.id, async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name) values ($1, 'חברה של m2') returning id", [org])).rows[0].id)]);
    const add = (u: U, company: string, title = "שותפה") =>
      asUser(u.id, (q) =>
        q<{ id: string }>("insert into public.contact_companies (organization_id, contact_id, company_id, title) values ($1, $2, $3, $4) returning id", [org, contact, company, title]),
      );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.contact_companies where contact_id = $1", [contact]));
    const retitle = (u: U, id: string) => asUser(u.id, async (q) => (await q("update public.contact_companies set title = 'מנכ\"לית' where id = $1", [id])).rowCount);
    const remove = (u: U, id: string) => asUser(u.id, async (q) => (await q("delete from public.contact_companies where id = $1", [id])).rowCount);

    // a company m1 cannot read cannot be linked; their own can
    expect((await pgError(add(m1, otherCompany))).code).toBe("42501");
    const mine = (await add(m1, ownCompany)).rows[0].id;
    // a colleague who cannot see the contact sees, adds and changes nothing
    expect(await seen(m2)).toBe(0);
    expect((await pgError(add(m2, otherCompany))).code).toBe("42501");
    expect(await retitle(m2, mine)).toBe(0);
    expect(await remove(m2, mine)).toBe(0);
    // the team's manager and an admin do; a link shows only to someone who reads the company too
    expect(await seen(manager)).toBe(1);
    expect(await retitle(manager, mine)).toBe(1);
    const theirs = (await add(admin, otherCompany)).rows[0].id;
    expect(await seen(admin)).toBe(2);
    expect(await seen(manager)).toBe(1);
    expect(await seen(m1)).toBe(1);

    // reading is not editing: with visibility "org" a colleague and a viewer read, and change nothing
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(2);
      expect((await pgError(add(u, otherCompany))).code, u.email).toBe("42501");
      expect(await retitle(u, mine), u.email).toBe(0);
      expect(await remove(u, mine), u.email).toBe(0);
    }

    // a read-only organization keeps them readable and unchanged
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await seen(m1)).toBe(2);
      expect(await retitle(m1, mine)).toBe(0);
      expect(await remove(m1, theirs)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    expect(await remove(m1, theirs)).toBe(1);
    expect(await remove(m1, mine)).toBe(1);
  });

  it("a relation between two contacts is seen by whoever reads both and made or removed by whoever edits one of them (CON-06)", async () => {
    await setVisibility("own");
    const make = (u: U, name: string, teamId: string | null) =>
      asUser(u.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, $2, $3) returning id", [org, name, teamId])).rows[0].id);
    const [mine, theirs] = [await make(m1, "של m1", team), await make(m2, "של m2", null)];
    const spouse = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.contact_relation_types where organization_id = $1 and key = 'spouse'", [org])).rows[0].id);
    const add = (u: U) =>
      asUser(u.id, (q) =>
        q<{ id: string }>("insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) values ($1, $2, $3, $4) returning id", [org, mine, theirs, spouse]),
      );
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.contact_relations where contact_id = $1", [mine]));
    const remove = (u: U) => asUser(u.id, async (q) => (await q("delete from public.contact_relations where contact_id = $1", [mine])).rowCount);

    // m1 edits their contact but cannot read m2's: no relation
    expect((await pgError(add(m1))).code).toBe("42501");
    // an admin makes it; only someone who reads both sees it
    expect((await add(admin)).rowCount).toBe(1);
    expect(await seen(admin)).toBe(1);
    for (const u of [m1, m2, manager]) expect(await seen(u), u.email).toBe(0);
    expect(await remove(m1)).toBe(0);

    // visibility "org": everyone reads both; a viewer changes nothing; m2 (who edits one of them) removes it
    await setVisibility("org");
    for (const u of [m1, m2, viewer]) expect(await seen(u), u.email).toBe(1);
    expect((await pgError(asUser(viewer.id, (q) => q("insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) values ($1, $3, $2, $4)", [org, mine, theirs, spouse])))).code).toBe("42501");
    expect(await remove(viewer)).toBe(0);
    // no update at all: a relation is removed and added again
    expect((await pgError(asUser(admin.id, (q) => q("update public.contact_relations set type_id = type_id where contact_id = $1", [mine])))).code).toBe("42501");

    // a read-only organization keeps it readable and unchanged
    const status = await asAdmin(async (q) => (await q<{ status: string }>("select status from public.organizations where id = $1", [org])).rows[0].status);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await seen(m2)).toBe(1);
      expect(await remove(m2)).toBe(0);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $1 where id = $2", [status, org]));
    }
    expect(await remove(m2)).toBe(1);
    // and m1 may now make it themselves (they edit one side and read the other)
    expect((await add(m1)).rowCount).toBe(1);
    expect(await remove(m1)).toBe(1);
  });

  it("a lead's referral follows the lead's own rights on its side and the contact's on the other (CON-06)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { phone: "052-1130001", team_id: team });
    const contact = await asUser(m2.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'הופנתה על ידי ליד') returning id", [org])).rows[0].id,
    );
    const mine = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, team_id) values ($1, 'של m1', $2) returning id", [org, team])).rows[0].id,
    );
    const referral = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.contact_relation_types where organization_id = $1 and key = 'referral'", [org])).rows[0].id);
    const add = (u: U, leadId = lead, contactId = contact) =>
      asUser(u.id, (q) =>
        q("insert into public.contact_relations (organization_id, lead_id, related_contact_id, type_id) values ($1, $2, $3, $4)", [org, leadId, contactId, referral]),
      );
    const seen = (u: U, leadId = lead) => asUser(u.id, (q) => count(q, "select 1 from public.contact_relations where lead_id = $1", [leadId]));
    const remove = (u: U, leadId = lead) => asUser(u.id, async (q) => (await q("delete from public.contact_relations where lead_id = $1", [leadId])).rowCount);

    // m1 edits the lead but cannot read m2's contact; m2 edits the contact but cannot read m1's lead
    expect((await pgError(add(m1))).code).toBe("42501");
    expect((await pgError(add(m2))).code).toBe("42501");
    // an admin makes it; only someone who reads both sides sees it, and neither side alone removes it
    expect((await add(admin)).rowCount).toBe(1);
    expect(await seen(admin)).toBe(1);
    for (const u of [m1, m2, manager]) expect(await seen(u), u.email).toBe(0);
    expect(await remove(m1)).toBe(0);
    expect(await remove(m2)).toBe(0);
    // a DELETE with no WHERE is filtered by the delete policy alone: m2 edits the contact but cannot read the lead
    await asUser(m2.id, (q) => q("delete from public.contact_relations"));
    expect(await seen(admin)).toBe(1);

    // visibility "org": everyone reads both sides; a viewer changes nothing
    await setVisibility("org");
    for (const u of [m1, m2, viewer]) expect(await seen(u), u.email).toBe(1);
    expect(await remove(viewer)).toBe(0);
    // m2 reads m1's lead and m1's contact but edits neither: no new referral, no removal of one
    expect((await pgError(add(m2, lead, mine))).code).toBe("42501");
    await asUser(m1.id, (q) => q("insert into public.contact_relations (organization_id, lead_id, related_contact_id, type_id) values ($1, $2, $3, $4)", [org, lead, mine, referral]));
    expect(await asUser(m2.id, async (q) => (await q("delete from public.contact_relations where lead_id = $1 and related_contact_id = $2", [lead, mine])).rowCount)).toBe(0);
    // m1 edits the lead: removes both; m2 edits the contact: adds it back and removes it
    expect(await remove(m1)).toBe(2);
    expect((await add(m2)).rowCount).toBe(1);
    expect(await remove(m2)).toBe(1);

    // a lead in the recycle bin: no new referral; the side in the bin no longer gives the right to remove one
    const binned = await insertLead(m1.id, org, { phone: "052-1130002", team_id: team });
    await add(admin, binned);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [binned]));
    expect((await pgError(add(m1, binned, mine))).code).toBe("42501");
    expect(await remove(m1, binned)).toBe(0);
    // a converted lead takes no new referral (its referrals moved to its contact)
    const converted = await insertLead(m1.id, org, { phone: "052-1130003", team_id: team });
    await asAdmin((q) => q("update public.leads set converted_at = now() where id = $1", [converted]));
    expect((await pgError(add(m1, converted, mine))).code).toBe("42501");
    expect((await pgError(add(admin, converted, contact))).code).toBe("42501");
  });

  it("a lead's consents follow the lead: who reads it reads them, who edits it records a new one; nobody changes one (CNS-01)", async () => {
    await setVisibility("own");
    const lead = await insertLead(m1.id, org, { phone: "052-1120001", team_id: team });
    const add = (u: U) =>
      asUser(u.id, (q) =>
        q<{ id: string }>(
          "insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'granted', 'manual', 'בשיחה') returning id",
          [org, lead],
        ),
      );
    const mine = (await add(m1)).rows[0].id;
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.consents where lead_id = $1", [lead]));
    const change = (u: U) => pgError(asUser(u.id, (q) => q("update public.consents set state = 'denied' where id = $1", [mine])));
    const remove = (u: U) => pgError(asUser(u.id, (q) => q("delete from public.consents where id = $1", [mine])));

    // a colleague who cannot see the lead sees and records nothing
    expect(await seen(m2)).toBe(0);
    expect((await pgError(add(m2))).code).toBe("42501");
    // the team's manager and an admin read and record
    expect(await seen(manager)).toBe(1);
    expect((await add(manager)).rowCount).toBe(1);
    expect((await add(admin)).rowCount).toBe(1);
    expect(await seen(owner)).toBe(3);

    // reading is not editing: with visibility "org" a colleague and a viewer read, and record nothing
    await setVisibility("org");
    for (const u of [m2, viewer]) {
      expect(await seen(u), u.email).toBe(3);
      expect((await pgError(add(u))).code, u.email).toBe("42501");
    }
    // no role updates or deletes an entry
    for (const u of [owner, admin, manager, m1, m2, viewer]) {
      expect((await change(u)).code, u.email).toBe("42501");
      expect((await remove(u)).code, u.email).toBe("42501");
    }
  });

  it("ownership moves only through transfer_ownership, and only by the owner", async () => {
    const byAdmin = await pgError(asUser(admin.id, (q) => q("select public.transfer_ownership($1, $2)", [org, admin.id])));
    expect(byAdmin.code).toBe("42501");

    const toViewer = await pgError(asUser(owner.id, (q) => q("select public.transfer_ownership($1, $2)", [org, viewer.id])));
    expect(toViewer.code).toBe("22023");

    await asUser(owner.id, (q) => q("select public.transfer_ownership($1, $2)", [org, admin.id]));
    const roles = await asAdmin(async (q) =>
      (await q<{ user_id: string; role: string }>("select user_id, role from public.memberships where organization_id = $1", [org])).rows,
    );
    expect(roles.find((r) => r.user_id === admin.id)?.role).toBe("owner");
    expect(roles.find((r) => r.user_id === owner.id)?.role).toBe("admin");
    expect(roles.filter((r) => r.role === "owner")).toHaveLength(1);
  });

  it("booking pages: each person their own, a team manager their people's, owners and admins all; viewers none (CAL-10)", async () => {
    const type = await asAdmin(
      async (q) => (await q<{ id: string }>("select id from public.meeting_types where organization_id = $1 order by position limit 1", [org])).rows[0].id,
    );
    const insert = (by: U, userId: string, title: string) =>
      asUser(by.id, async (q) =>
        (
          await q<{ id: string }>(
            // off: nobody here has working hours, and a page without hours cannot be on (125 tests that)
            "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, is_active) values ($1, $2, $3, $4, false) returning id",
            [org, userId, title, type],
          )
        ).rows[0].id,
      );
    const own = await insert(m1, m1.id, "הדף של m1");
    // a member makes pages for themselves only; an admin for anyone
    expect((await pgError(insert(m1, m2.id, "בשם אחר"))).code).toBe("42501");
    const byAdmin = await insert(admin, m2.id, "הדף של m2");
    // a viewer makes none, and a viewer is no rep
    expect((await pgError(insert(viewer, viewer.id, "צופה"))).code).toBe("42501");
    expect((await pgError(insert(admin, viewer.id, "דף לצופה"))).hint).toBe("booking_page:user");
    const sees = (u: U) => asUser(u.id, async (q) => (await q<{ id: string }>("select id from public.booking_pages where organization_id = $1", [org])).rows.map((r) => r.id));
    expect(await sees(m1)).toEqual([own]);
    expect(await sees(m2)).toEqual([byAdmin]);
    // the manager manages m1's team (owner, 15 October 2026), not m2's
    expect(await sees(manager)).toEqual([own]);
    expect(await sees(viewer)).toEqual([]);
    expect((await sees(admin)).sort()).toEqual([own, byAdmin].sort());
    expect((await sees(owner)).sort()).toEqual([own, byAdmin].sort());
    // writes follow the same line
    expect(await asUser(m2.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1", [own])).rowCount)).toBe(0);
    expect(await asUser(m2.id, async (q) => (await q("delete from public.booking_pages where id = $1", [own])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1", [byAdmin])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("update public.booking_pages set title = 'של המנהל' where id = $1", [own])).rowCount)).toBe(1);
    expect(await asUser(m1.id, async (q) => (await q("update public.booking_pages set title = 'הדף שלי' where id = $1", [own])).rowCount)).toBe(1);
    // a member cannot hand their page to someone else
    expect((await pgError(asUser(m1.id, (q) => q("update public.booking_pages set user_id = $2 where id = $1", [own, m2.id])))).code).toBe("42501");
    expect(await asUser(admin.id, async (q) => (await q("update public.booking_pages set is_active = false where id = $1", [own])).rowCount)).toBe(1);
    // the token is the server's
    expect((await pgError(asUser(m1.id, (q) => q("update public.booking_pages set token = 'x' where id = $1", [own])))).code).toBe("42501");
    expect(await asUser(m1.id, async (q) => (await q("delete from public.booking_pages where id = $1", [own])).rowCount)).toBe(1);
    expect(await asUser(admin.id, async (q) => (await q("delete from public.booking_pages where id = $1", [byAdmin])).rowCount)).toBe(1);
  });

  it("booking waitlist entries: read and closed by whoever manages the page; viewers and others neither (CAL-16)", async () => {
    const type = await asAdmin(
      async (q) => (await q<{ id: string }>("select id from public.meeting_types where organization_id = $1 order by position limit 1", [org])).rows[0].id,
    );
    const page = await asUser(m1.id, async (q) =>
      (await q<{ id: string }>("insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, is_active) values ($1, $2, 'דף המתנה', $3, false) returning id", [org, m1.id, type])).rows[0].id,
    );
    const lead = await asUser(m1.id, async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name) select $1, s.id, 'ממתין' from public.lead_statuses s where s.organization_id = $1 order by s.is_default desc, s.position limit 1 returning id", [org])).rows[0].id);
    const entry = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.booking_waitlist_entries (organization_id, page_id, wanted_on, lead_id) values ($1, $2, current_date + 1, $3) returning id", [org, page, lead])).rows[0].id,
    );
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.booking_waitlist_entries where id = $1", [entry]));
    for (const u of [m1, manager, admin, owner]) expect(await sees(u), u.email).toBe(1);
    for (const u of [m2, viewer]) expect(await sees(u), u.email).toBe(0);
    for (const u of [m2, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.booking_waitlist_entries set status = 'removed' where id = $1", [entry])).rowCount), u.email).toBe(0);
    }
    expect((await pgError(asUser(m1.id, (q) => q("delete from public.booking_waitlist_entries where id = $1", [entry])))).code).toBe("42501");
    expect(await asUser(manager.id, async (q) => (await q("update public.booking_waitlist_entries set status = 'booked' where id = $1", [entry])).rowCount)).toBe(1);
    await asAdmin((q) => q("delete from public.booking_pages where id = $1", [page]));
    await asAdmin((q) => q("delete from public.leads where id = $1", [lead]));
  });

  it("class enrollments: read by the class's readers, written by its editors; viewers write nothing (PKG-05)", async () => {
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"group_classes\": true}'::jsonb where organization_id = $1", [org]),
    );
    const klass = await asUser(m2.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, capacity) values ($1, 'שיעור של m2', now() + interval '2 days', now() + interval '2 days 1 hour', 3) returning id", [org])).rows[0].id,
    );
    const contact = await asUser(m2.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'משתתפת') returning id", [org])).rows[0].id);
    const enrolled = await asUser(m2.id, async (q) =>
      (await q<{ id: string }>("insert into public.class_enrollments (organization_id, meeting_id, contact_id) values ($1, $2, $3) returning id", [org, klass, contact])).rows[0].id,
    );
    const readsClass = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.meetings where id = $1", [klass]));
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.class_enrollments where id = $1", [enrolled]));
    for (const u of [owner, admin, manager, m1, m2, viewer]) expect(await sees(u), u.email).toBe(await readsClass(u));
    expect((await pgError(asUser(viewer.id, (q) => q("insert into public.class_enrollments (organization_id, meeting_id, contact_id) values ($1, $2, $3)", [org, klass, contact])))).code).toBe("42501");
    expect(await asUser(viewer.id, async (q) => (await q("update public.class_enrollments set status = 'cancelled' where id = $1", [enrolled])).rowCount)).toBe(0);
    expect((await pgError(asUser(m2.id, (q) => q("delete from public.class_enrollments where id = $1", [enrolled])))).code).toBe("42501");
    expect(await asUser(admin.id, async (q) => (await q("update public.class_enrollments set status = 'cancelled' where id = $1", [enrolled])).rowCount)).toBe(1);
    await asAdmin((q) => q("delete from public.meetings where id = $1", [klass]));
    await asAdmin((q) => q("delete from public.contacts where id = $1", [contact]));
  });

  it("cancellation policy: members read, owners and admins write; policy events follow the meeting (PKG-04)", async () => {
    await asAdmin((q) => q("insert into public.cancellation_policies (organization_id, late_hours) values ($1, 12) on conflict (organization_id) do nothing", [org]));
    for (const u of [owner, admin, manager, m1, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.cancellation_policies where organization_id = $1", [org])), u.email).toBe(1);
    }
    for (const u of [manager, m1, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.cancellation_policies set late_hours = 3 where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    for (const u of [owner, admin]) {
      expect(await asUser(u.id, async (q) => (await q("update public.cancellation_policies set late_hours = 6 where organization_id = $1", [org])).rowCount), u.email).toBe(1);
    }
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.cancellation_policies where organization_id = $1", [org])))).code).toBe("42501");
    // an event on m2's own meeting: m2 reads it; a member who does not read the meeting does not
    const meeting = await asUser(m2.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'פגישה של m2', now() + interval '1 day', now() + interval '1 day 1 hour') returning id", [org])).rows[0].id,
    );
    const event = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.meeting_policy_events (organization_id, meeting_id, kind, action) values ($1, $2, 'late_cancel', 'fee') returning id", [org, meeting])).rows[0].id,
    );
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.meeting_policy_events where id = $1", [event]));
    expect(await sees(m2)).toBe(1);
    expect(await sees(admin)).toBe(1);
    const visibleToM1 = await asUser(m1.id, (q) => count(q, "select 1 from public.meetings where id = $1", [meeting]));
    expect(await sees(m1)).toBe(visibleToM1);
    for (const u of [owner, m2]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.meeting_policy_events set note = 'no_card' where id = $1", [event])))).code, u.email).toBe("42501");
    }
    // a waive: a member may not, the owner may
    expect((await pgError(asUser(m2.id, (q) => q("select public.meeting_policy_waive($1, $2, 'סיבה')", [org, event])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("select public.meeting_policy_waive($1, $2, 'סיבה')", [org, event]));
    await asAdmin((q) => q("delete from public.meetings where id = $1", [meeting]));
  });

  it("team booking page opt-outs: only a manager, for themselves; read by themselves and owners/admins (CAL-15, owner (614) ב)", async () => {
    const optOut = (u: U, forId: string) => asUser(u.id, (q) => q("insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [org, forId]));
    // a member, a viewer, an admin and the owner may not; nobody may for someone else
    for (const u of [m1, viewer, admin, owner]) expect((await pgError(optOut(u, u.id))).code, u.email).toBe("42501");
    expect((await pgError(optOut(owner, manager.id))).code).toBe("42501");
    expect((await pgError(optOut(m1, manager.id))).code).toBe("42501");
    await optOut(manager, manager.id);
    const sees = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.booking_team_optouts where organization_id = $1", [org]));
    expect(await sees(manager)).toBe(1);
    expect(await sees(admin)).toBe(1);
    expect(await sees(owner)).toBe(1);
    expect(await sees(m1)).toBe(0);
    expect(await sees(viewer)).toBe(0);
    // no update for anyone; delete only by the person
    expect((await pgError(asUser(manager.id, (q) => q("update public.booking_team_optouts set created_at = now() where organization_id = $1", [org])))).code).toBe("42501");
    for (const u of [admin, owner, m1]) {
      expect(await asUser(u.id, async (q) => (await q("delete from public.booking_team_optouts where organization_id = $1", [org])).rowCount), u.email).toBe(0);
    }
    expect(await asUser(manager.id, async (q) => (await q("delete from public.booking_team_optouts where organization_id = $1", [org])).rowCount)).toBe(1);
  });
});

// "עדכנו אותי כשזה זמין" (migration plan_waitlist): every role asks for itself and
// sees only its own requests; nobody changes or removes them from the browser.
describe("plan waitlist: own rows, every role", () => {
  let owner: U;
  let org: string;
  const people: Record<string, U> = {};

  beforeAll(async () => {
    owner = await createUser("wait-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `wait-${role}`);
    }
  });

  it("each role adds and sees only its own request", async () => {
    for (const [role, user] of Object.entries(people)) {
      await asUser(user.id, (q) => q("insert into public.plan_waitlist (organization_id, plan_key) values ($1, 'business')", [org]));
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.plan_waitlist where organization_id = $1", [org]));
      expect(seen, role).toBe(1);
    }
    expect(await asAdmin((q) => count(q, "select 1 from public.plan_waitlist where organization_id = $1", [org]))).toBe(5);
  });

  it("nobody asks for someone else, changes or removes a request", async () => {
    const forged = await pgError(
      asUser(people.member.id, (q) =>
        q("insert into public.plan_waitlist (organization_id, user_id, plan_key) values ($1, $2, 'business')", [org, people.viewer.id]),
      ),
    );
    expect(forged.code).toBe("42501");
    for (const user of Object.values(people)) {
      expect((await pgError(asUser(user.id, (q) => q("update public.plan_waitlist set plan_key = plan_key where organization_id = $1", [org])))).code).toBe("42501");
      expect((await pgError(asUser(user.id, (q) => q("delete from public.plan_waitlist where organization_id = $1", [org])))).code).toBe("42501");
    }
  });
});

// SEG-01: segments are read by every member and written by owners, admins and managers; a static member is seen only
// with its record (the rest is in 134-segments).
describe("segments by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("segrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `segrole-${role}`);
    }
  });

  it("writers are owners, admins and managers; every role reads", async () => {
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'contact', 'static', $2)", [org, `של ${role}`]),
      );
      if (role === "member" || role === "viewer") expect((await pgError(insert)).code, role).toBe("42501");
      else await insert;
    }
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.segments where organization_id = $1", [org]));
      expect(seen, role).toBe(3);
      const renamed = await asUser(user.id, async (q) => (await q("update public.segments set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "member" || role === "viewer" ? 0 : 3);
    }
  });
});

// SEG-03, owner (65) ד: campaign costs follow the rule of product costs (app.can_view_costs): owners, admins and managers by
// role, or a member with the PRM-01 grant view_costs, read them and write them in a writable business (the rest is in
// 285-campaign-costs)
describe("campaign costs by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("ccrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `ccrole-${role}`);
    }
    people.granted = await addMember(org, owner.id, "member", "ccrole-granted");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, people.granted.id, ["view_costs"]]));
  });

  it("owners, admins, managers and the view_costs grant read and write; a member without it and a viewer neither", async () => {
    const allowed = ["owner", "admin", "manager", "granted"];
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.campaign_costs (organization_id, campaign, month, amount_agorot) values ($1, $2, '2026-10-01', 1000)", [org, `של ${role}`]),
      );
      if (allowed.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.campaign_costs where organization_id = $1", [org]));
      expect(seen, role).toBe(allowed.includes(role) ? 4 : 0);
      const changed = await asUser(user.id, async (q) => (await q("update public.campaign_costs set note = note where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(allowed.includes(role) ? 4 : 0);
    }
    for (const role of ["member", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.campaign_costs where organization_id = $1", [org])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.campaign_costs where organization_id = $1 and campaign = 'של owner'", [org])).rowCount)).toBe(1);
  });
});

// BIZ-02: a business card is its rep's; owners and admins manage every card (the rest is in 142-business-cards)
describe("business cards by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("bizrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "member2", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role === "member2" ? "member" : role, `bizrole-${role}`);
    }
  });

  it("each writer makes their own card; only owners and admins make or see another's; a viewer has none", async () => {
    const make = (who: string, forWhom: string) =>
      asUser(people[who].id, (q) => q("insert into public.business_cards (organization_id, user_id) values ($1, $2)", [org, people[forWhom].id]));
    for (const role of ["owner", "admin", "manager", "member"]) await make(role, role);
    expect((await pgError(make("manager", "member2"))).code).toBe("42501");
    expect((await pgError(make("member", "member2"))).code).toBe("42501");
    expect((await pgError(make("viewer", "viewer"))).code).toBe("42501");
    await make("admin", "member2");
    const seen = (who: string) => asUser(people[who].id, (q) => count(q, "select 1 from public.business_cards where organization_id = $1", [org]));
    expect(await seen("owner")).toBe(5);
    expect(await seen("admin")).toBe(5);
    expect(await seen("manager")).toBe(1);
    expect(await seen("member")).toBe(1);
    expect(await seen("viewer")).toBe(0);
  });
});

// BIZ-01: the business page is managed and seen by owners and admins only (the rest is in 348-business-page)
describe("business page by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("bizpage-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `bizpage-${role}`);
    }
  });

  it("only owners and admins make, see and change it; nobody deletes it", async () => {
    for (const role of ["manager", "member", "viewer"]) {
      expect((await pgError(asUser(people[role].id, (q) => q("insert into public.business_pages (organization_id) values ($1)", [org])))).code, role).toBe("42501");
    }
    await asUser(people.admin.id, (q) => q("insert into public.business_pages (organization_id, about) values ($1, 'דף')", [org]));
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const allowed = role === "owner" || role === "admin";
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.business_pages where organization_id = $1", [org]));
      expect(seen, role).toBe(allowed ? 1 : 0);
      const changed = await asUser(people[role].id, async (q) => (await q("update public.business_pages set about = about where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(allowed ? 1 : 0);
      expect((await pgError(asUser(people[role].id, (q) => q("delete from public.business_pages where organization_id = $1", [org])))).code, role).toBe("42501");
    }
  });
});

// BIZ-03: QR codes are managed and seen by owners and admins only (the rest is in 154-qr-codes)
describe("QR codes by role", () => {
  let org: string;
  let formId: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("qrrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `qrrole-${role}`);
    }
    formId = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס') returning id", [org])).rows[0].id,
    );
  });

  it("owners and admins make, see, change and remove codes; a manager, a member and a viewer can do none of it", async () => {
    const make = (who: string) =>
      asUser(people[who].id, (q) =>
        q("insert into public.qr_codes (organization_id, name, target_kind, form_id) values ($1, $2, 'form', $3)", [org, `קוד ${who}`, formId]),
      );
    await make("owner");
    await make("admin");
    for (const role of ["manager", "member", "viewer"]) expect((await pgError(make(role))).code, role).toBe("42501");
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.qr_codes where organization_id = $1", [org]));
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
      const renamed = await asUser(people[role].id, async (q) => (await q("update public.qr_codes set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
    }
    for (const role of ["manager", "member", "viewer"]) {
      const removed = await asUser(people[role].id, async (q) => (await q("delete from public.qr_codes where organization_id = $1", [org])).rowCount);
      expect(removed, role).toBe(0);
    }
    const removed = await asUser(people.admin.id, async (q) => (await q("delete from public.qr_codes where organization_id = $1 and name = 'קוד admin'", [org])).rowCount);
    expect(removed).toBe(1);
  });
});

// SPD-07: site widgets are managed and seen by owners and admins only (the rest is in 155-site-widgets)
describe("site widgets by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("swrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `swrole-${role}`);
    }
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"max_site_widgets": 10}' where organization_id = $1`, [org]));
  });

  it("owners and admins make, see, change and remove widgets; a manager, a member and a viewer can do none of it", async () => {
    const make = (who: string) =>
      asUser(people[who].id, (q) => q("insert into public.site_widgets (organization_id, name) values ($1, $2)", [org, `אתר ${who}`]));
    await make("owner");
    await make("admin");
    for (const role of ["manager", "member", "viewer"]) expect((await pgError(make(role))).code, role).toBe("42501");
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.site_widgets where organization_id = $1", [org]));
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
      const renamed = await asUser(people[role].id, async (q) => (await q("update public.site_widgets set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
    }
    for (const role of ["manager", "member", "viewer"]) {
      const removed = await asUser(people[role].id, async (q) => (await q("delete from public.site_widgets where organization_id = $1", [org])).rowCount);
      expect(removed, role).toBe(0);
    }
    const removed = await asUser(people.admin.id, async (q) => (await q("delete from public.site_widgets where organization_id = $1 and name = 'אתר admin'", [org])).rowCount);
    expect(removed).toBe(1);
  });
});

// CMP-06: landing pages are managed and seen by owners and admins only (the rest is in 650-landing-pages)
describe("landing pages by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("lprole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `lprole-${role}`);
    }
    await asAdmin((q) =>
      q(`update public.subscriptions set feature_overrides = '{"landing_pages": true}', limit_overrides = '{"max_landing_pages": 10}' where organization_id = $1`, [org]),
    );
  });

  it("owners and admins make, see, change and remove landing pages; a manager, a member and a viewer can do none of it", async () => {
    const make = (who: string) =>
      asUser(people[who].id, (q) => q("insert into public.landing_pages (organization_id, name, headline) values ($1, $2, 'כותרת')", [org, `דף ${who}`]));
    await make("owner");
    await make("admin");
    for (const role of ["manager", "member", "viewer"]) expect((await pgError(make(role))).code, role).toBe("42501");
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.landing_pages where organization_id = $1", [org]));
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
      const renamed = await asUser(people[role].id, async (q) => (await q("update public.landing_pages set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
    }
    for (const role of ["manager", "member", "viewer"]) {
      const removed = await asUser(people[role].id, async (q) => (await q("delete from public.landing_pages where organization_id = $1", [org])).rowCount);
      expect(removed, role).toBe(0);
    }
    const removed = await asUser(people.admin.id, async (q) => (await q("delete from public.landing_pages where organization_id = $1 and name = 'דף admin'", [org])).rowCount);
    expect(removed).toBe(1);
  });
});

// INT-02: provider connections are managed and seen by owners and admins only (the rest is in 303-provider-secrets)
describe("provider connections by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};
  const page = 8800000 + (process.pid % 100000) * 10;

  beforeAll(async () => {
    const owner = await createUser("introle-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `introle-${role}`);
    }
  });

  it("owners and admins make, see, change and remove connections; a manager, a member and a viewer can do none of it", async () => {
    const make = (who: string, n: number) =>
      asUser(people[who].id, (q) =>
        q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'meta_lead_ads', $2, $3)", [org, String(page + n), `דף ${who}`]),
      );
    await make("owner", 1);
    await make("admin", 2);
    for (const [i, role] of ["manager", "member", "viewer"].entries()) expect((await pgError(make(role, 3 + i))).code, role).toBe("42501");
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.integrations where organization_id = $1", [org]));
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
      const renamed = await asUser(people[role].id, async (q) => (await q("update public.integrations set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
    }
    for (const role of ["manager", "member", "viewer"]) {
      const removed = await asUser(people[role].id, async (q) => (await q("delete from public.integrations where organization_id = $1", [org])).rowCount);
      expect(removed, role).toBe(0);
    }
    const removed = await asUser(people.admin.id, async (q) => (await q("delete from public.integrations where organization_id = $1 and name = 'דף admin'", [org])).rowCount);
    expect(removed).toBe(1);
  });

  // CAP-11: the Meta forms of a page follow the same rule
  it("owners and admins map a page's Meta forms; nobody else sees or changes them", async () => {
    const conn = (await asUser(people.owner.id, (q) => q<{ id: string }>("select id from public.integrations where organization_id = $1 limit 1", [org]))).rows[0].id;
    const map = (who: string, form: string) =>
      asUser(people[who].id, (q) => q("insert into public.meta_lead_forms (organization_id, integration_id, meta_form_id, name) values ($1, $2, $3, $4)", [org, conn, form, `טופס ${who}`]));
    await map("owner", String(page + 11));
    await map("admin", String(page + 12));
    for (const [i, role] of ["manager", "member", "viewer"].entries()) expect((await pgError(map(role, String(page + 13 + i)))).code, role).toBe("42501");
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.meta_lead_forms where organization_id = $1", [org]));
      // the two mapped forms and the page's default row
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 3 : 0);
      const changed = await asUser(people[role].id, async (q) => (await q("update public.meta_lead_forms set name = name where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(role === "owner" || role === "admin" ? 3 : 0);
      if (role !== "owner" && role !== "admin") {
        const removed = await asUser(people[role].id, async (q) => (await q("delete from public.meta_lead_forms where organization_id = $1", [org])).rowCount);
        expect(removed, role).toBe(0);
      }
    }
    const removed = await asUser(people.admin.id, async (q) => (await q("delete from public.meta_lead_forms where organization_id = $1 and name = 'טופס admin'", [org])).rowCount);
    expect(removed).toBe(1);
  });

  // INT-03: the connections' sync log follows the connection; nobody writes it
  it("owners and admins read a connection's sync log; nobody else sees it, and no role writes it", async () => {
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.integration_events where organization_id = $1", [org]));
      if (role === "owner" || role === "admin") expect(seen, role).toBeGreaterThan(0);
      else expect(seen, role).toBe(0);
    }
    const conn = (await asUser(people.owner.id, (q) => q<{ id: string }>("select id from public.integrations where organization_id = $1 limit 1", [org]))).rows[0].id;
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      expect((await pgError(asUser(people[role].id, (q) => q("update public.integration_events set hits = 9 where organization_id = $1", [org])))).code, role).toBe("42501");
      expect((await pgError(asUser(people[role].id, (q) => q("delete from public.integration_events where organization_id = $1", [org])))).code, role).toBe("42501");
      expect(
        (await pgError(asUser(people[role].id, (q) => q("insert into public.integration_events (organization_id, integration_id, connection_id, provider, kind, day) values ($1, $2, $2, 'meta_lead_ads', 'created', current_date)", [org, conn])))).code,
        role,
      ).toBe("42501");
    }
  });

  // PRV-05: the record view log is read by owners and admins only; no role writes it
  it("owners and admins read the record view log; nobody else sees it, and no role writes it", async () => {
    const lead = (await asUser(people.owner.id, (q) => q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name) select $1, s.id, 'ליד' from public.lead_statuses s where s.organization_id = $1 and s.is_default returning id", [org]))).rows[0].id;
    await asAdmin((q) => q("insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'card', date_trunc('hour', now()))", [org, people.member.id, lead]));
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.record_views where organization_id = $1", [org]));
      expect(seen, role).toBe(role === "owner" || role === "admin" ? 1 : 0);
      expect((await pgError(asUser(people[role].id, (q) => q("update public.record_views set views = 9 where organization_id = $1", [org])))).code, role).toBe("42501");
      expect((await pgError(asUser(people[role].id, (q) => q("delete from public.record_views where organization_id = $1", [org])))).code, role).toBe("42501");
      expect(
        (await pgError(asUser(people[role].id, (q) => q("insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour) values ($1, $2, 'lead', $3, 'card', now())", [org, people[role].id, lead])))).code,
        role,
      ).toBe("42501");
    }
  });
});

// TASK-06: checklist templates are a managed list (owners and admins write, everyone reads); a task's steps follow the
// task (the rest is in 157-task-checklists).
describe("checklists by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("chkrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `chkrole-${role}`);
    }
  });

  it("templates: owners and admins write; every role reads", async () => {
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) => q("insert into public.checklist_templates (organization_id, name, steps) values ($1, $2, '{א}')", [org, `של ${role}`]));
      if (role === "owner" || role === "admin") await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      // two seeded defaults and the two added above
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.checklist_templates where organization_id = $1", [org])), role).toBe(4);
    }
  });

  it("steps: each writer role on its own task; a viewer reads only", async () => {
    for (const [role, user] of Object.entries(people)) {
      if (role === "viewer") continue;
      const task = await asUser(user.id, async (q) => (await q<{ id: string }>("insert into public.tasks (organization_id, title) values ($1, $2) returning id", [org, `של ${role}`])).rows[0].id);
      await asUser(user.id, (q) => q("insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'שלב')", [org, task]));
      expect(await asUser(user.id, async (q) => (await q("update public.task_checklist_items set done = true where task_id = $1", [task])).rowCount), role).toBe(1);
      const viewerError = await pgError(
        asUser(people.viewer.id, (q) => q("insert into public.task_checklist_items (organization_id, task_id, title) values ($1, $2, 'x')", [org, task])),
      );
      expect(viewerError.code, role).toBe("42501");
    }
  });
});

// LIB-01: the content library. Every member reads it; owners, admins and managers write items (and their files);
// owners and admins manage the categories (the managed-list rule); a member and a viewer write nothing (the rest is in
// 290-content-library)
describe("content library by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("librole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `librole-${role}`);
    }
  });

  it("owners, admins and managers write items and files; categories are for owners and admins; everyone reads", async () => {
    const writers = ["owner", "admin", "manager"];
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.library_items (organization_id, kind, title, url) values ($1, 'link', $2, 'https://example.com/')", [org, `של ${role}`]),
      );
      if (writers.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
      const category = asUser(user.id, (q) => q("insert into public.library_categories (organization_id, name) values ($1, $2)", [org, `של ${role}`]));
      if (role === "owner" || role === "admin") await category;
      else expect((await pgError(category)).code, role).toBe("42501");
    }
    const fileItem = await asUser(people.owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.library_items (organization_id, kind, title) values ($1, 'file', 'קובץ') returning id", [org])).rows[0].id,
    );
    for (const role of ["member", "viewer"]) {
      const attach = asUser(people[role].id, (q) =>
        q("insert into public.files (organization_id, library_item_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, fileItem]),
      );
      expect((await pgError(attach)).code, role).toBe("42501");
    }
    await asUser(people.manager.id, (q) =>
      q("insert into public.files (organization_id, library_item_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, fileItem]),
    );
    for (const [role, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.library_items where organization_id = $1", [org])), role).toBe(4);
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.files where library_item_id = $1", [fileItem])), role).toBe(1);
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.library_categories where organization_id = $1", [org])), role).toBe(7);
      const changed = await asUser(user.id, async (q) => (await q("update public.library_items set title = title where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(writers.includes(role) ? 4 : 0);
      const renamed = await asUser(user.id, async (q) => (await q("update public.library_categories set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(role === "owner" || role === "admin" ? 7 : 0);
    }
    for (const role of ["member", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.library_items where organization_id = $1", [org])).rowCount), role).toBe(0);
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.library_categories where organization_id = $1", [org])).rowCount), role).toBe(0);
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.files where library_item_id = $1", [fileItem])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.library_items where organization_id = $1 and title = 'של owner'", [org])).rowCount)).toBe(1);
  });
});

// LIB-02: a library item sent by a tracked link. Whoever writes (owner, admin, manager, member) makes a link for a record
// they read; a viewer makes none; everyone who reads the record reads its links; no role writes the table (the rest is in
// 339-library-links)
describe("library links by role (LIB-02)", () => {
  let org: string;
  let item: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("llrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `llrole-${role}`);
    }
    item = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.library_items (organization_id, kind, title, url) values ($1, 'link', 'קטלוג', 'https://example.com/') returning id", [org])).rows[0].id,
    );
  });

  it("writers make links, a viewer does not; everyone reads them; nobody writes the table", async () => {
    const lead = await insertLead(people.owner.id, org);
    for (const [role, user] of Object.entries(people)) {
      const made = asUser(user.id, (q) => q("select public.library_link_create($1, $2, 'lead', $3)", [org, item, lead]));
      if (role === "viewer") expect((await pgError(made)).code, role).toBe("42501");
      else await made;
    }
    for (const [role, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.library_links where lead_id = $1", [lead])), role).toBe(4);
      expect((await pgError(asUser(user.id, (q) => q("update public.library_links set view_count = 9 where lead_id = $1", [lead])))).code, role).toBe("42501");
      expect((await pgError(asUser(user.id, (q) => q("delete from public.library_links where lead_id = $1", [lead])))).code, role).toBe("42501");
    }
  });
});

describe("background jobs by role (IMP-04)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("bgrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `bgrole-${role}`);
    }
  });

  it("owners, admins and managers order an import; only the owner orders the full export; each reads only their own", async () => {
    const importers = ["owner", "admin", "manager"];
    for (const [role, user] of Object.entries(people)) {
      const imp = asUser(user.id, (q) =>
        q("insert into public.background_requests (organization_id, kind, entity_type, file_name, total_rows, duplicate_mode) values ($1, 'import', 'contact', 'a.csv', 10, 'update')", [org]),
      );
      if (importers.includes(role)) await imp;
      else expect((await pgError(imp)).code, role).toBe("42501");
      const exp = asUser(user.id, (q) => q("insert into public.background_requests (organization_id, kind) values ($1, 'export')", [org]));
      if (role === "owner") await exp;
      else expect((await pgError(exp)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      const own = await asUser(user.id, (q) => count(q, "select 1 from public.background_requests where organization_id = $1", [org]));
      expect(own, role).toBe(role === "owner" ? 2 : importers.includes(role) ? 1 : 0);
      expect(await asUser(user.id, async (q) => (await q("select 1 from public.background_requests where organization_id = $1 and created_by <> $2", [org, user.id])).rowCount), role).toBe(0);
    }
  });
});

describe("scheduled reports by role (RPT-03)", () => {
  let org: string;
  let schedule: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("rptrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `rptrole-${role}`);
    }
    schedule = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>("select public.scheduled_report_create($1, 'revenue', 'last_7', 'weekly', 1::smallint, '08:00'::time, $2) as id", [
          org,
          [people.member.id, people.viewer.id],
        ])
      ).rows[0].id,
    );
  });

  it("owners and admins make, change and remove schedules; everyone else sees only what they receive", async () => {
    // before being a recipient, a manager sees nothing
    expect(await asUser(people.manager.id, (q) => count(q, "select 1 from public.report_schedules where organization_id = $1", [org]))).toBe(0);
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) => q("insert into public.report_schedules (organization_id, report_key, period, weekday) values ($1, 'funnel', 'last_7', 2)", [org]));
      if (role === "owner" || role === "admin") await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
      const update = await asUser(user.id, async (q) => (await q("update public.report_schedules set send_at = '09:00' where id = $1", [schedule])).rowCount);
      expect(update, role).toBe(role === "owner" || role === "admin" ? 1 : 0);
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.report_schedules where id = $1", [schedule]));
      // the manager became a recipient in the owner's turn (owner comes first), so every role here sees it
      expect(seen, role).toBe(1);
      const recipients = await asUser(user.id, (q) => count(q, "select 1 from public.report_schedule_recipients where schedule_id = $1", [schedule]));
      const total = await asAdmin((q) => count(q, "select 1 from public.report_schedule_recipients where schedule_id = $1", [schedule]));
      expect(recipients, role).toBe(role === "owner" || role === "admin" ? total : 1);
      const add = asUser(user.id, (q) => q("insert into public.report_schedule_recipients (organization_id, schedule_id, user_id) values ($1, $2, $3)", [org, schedule, people.manager.id]));
      if (role === "owner") await add;
      else if (role === "admin") expect((await pgError(add)).code, role).toBe("23505");
      else expect((await pgError(add)).code, role).toBe("42501");
    }
    // a member takes only themselves off; a manager cannot take anyone off
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.report_schedule_recipients where schedule_id = $1 and user_id <> $2", [schedule, people.manager.id])).rowCount)).toBe(0);
    expect(await asUser(people.viewer.id, async (q) => (await q("delete from public.report_schedule_recipients where schedule_id = $1", [schedule])).rowCount)).toBe(1);
    expect(await asUser(people.member.id, async (q) => (await q("delete from public.report_schedules where id = $1", [schedule])).rowCount)).toBe(0);
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.report_schedules where id = $1", [schedule])).rowCount)).toBe(1);
  });
});

describe("saved reports and dashboards by role (RPT-04 / RPT-05)", () => {
  let org: string;
  let report: string;
  let dashboard: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("rbrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `rbrole-${role}`);
    }
    report = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>(`insert into public.custom_reports (organization_id, name, spec, shared_roles) values ($1, 'לצוות', '{"object": "deal"}', '{member}') returning id`, [org])).rows[0].id,
    );
    dashboard = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.dashboards (organization_id, name, shared_roles) values ($1, 'לוח', '{manager}') returning id", [org])).rows[0].id,
    );
  });

  it("owners and admins write; each role reads what is shared with it", async () => {
    for (const [role, user] of Object.entries(people)) {
      const admin = role === "owner" || role === "admin";
      const insert = asUser(user.id, (q) => q(`insert into public.custom_reports (organization_id, name, spec) values ($1, $2, '{"object": "task"}')`, [org, `של ${role}`]));
      if (admin) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
      const seenReport = await asUser(user.id, (q) => count(q, "select 1 from public.custom_reports where id = $1", [report]));
      // shared with members; the manager reads it through the dashboard the owner put it on in the first turn
      expect(seenReport, role).toBe(admin || role === "member" || role === "manager" ? 1 : 0);
      const seenDashboard = await asUser(user.id, (q) => count(q, "select 1 from public.dashboards where id = $1", [dashboard]));
      expect(seenDashboard, role).toBe(admin || role === "manager" ? 1 : 0);
      const renamed = await asUser(user.id, async (q) => (await q("update public.dashboards set name = $2 where id = $1", [dashboard, `לוח ${role}`])).rowCount);
      expect(renamed, role).toBe(admin ? 1 : 0);
      const widget = asUser(user.id, (q) => q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3)", [org, dashboard, report]));
      if (admin) await widget;
      else expect((await pgError(widget)).code, role).toBe("42501");
    }
    // the manager reads the member's report through the dashboard it sits on, and the widgets with it
    expect(await asUser(people.manager.id, (q) => count(q, "select 1 from public.custom_reports where id = $1", [report]))).toBe(1);
    expect(await asUser(people.manager.id, (q) => count(q, "select 1 from public.dashboard_widgets where dashboard_id = $1", [dashboard]))).toBe(2);
    expect(await asUser(people.member.id, (q) => count(q, "select 1 from public.dashboard_widgets where dashboard_id = $1", [dashboard]))).toBe(0);
    expect(await asUser(people.member.id, async (q) => (await q("delete from public.custom_reports where id = $1", [report])).rowCount)).toBe(0);
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.dashboards where id = $1", [dashboard])).rowCount)).toBe(1);
  });
});

describe("custom roles by role (PRM-03)", () => {
  let org: string;
  let role: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("crrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `crrole-${r}`);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true}' where organization_id = $1", [org]));
    role = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role) values ($1, 'בסיס', 'member') returning id", [org])).rows[0].id);
  });

  it("everyone reads the roles; the owner and an admin without a custom role write them and give them", async () => {
    for (const [r, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.custom_roles where id = $1", [role])), r).toBe(1);
      const insert = asUser(user.id, (q) => q("insert into public.custom_roles (organization_id, name, base_role) values ($1, $2, 'viewer')", [org, `של ${r}`]));
      if (r === "owner" || r === "admin") await insert;
      else expect((await pgError(insert)).code, r).toBe("42501");
      const update = await asUser(user.id, async (q) => (await q("update public.custom_roles set name = name where id = $1", [role])).rowCount);
      expect(update, r).toBe(r === "owner" || r === "admin" ? 1 : 0);
      const give = asUser(user.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, people.member.id, role]));
      if (r === "owner" || r === "admin") await give;
      else expect((await pgError(give)).code, r).toBe("42501");
      // the column is read by every member
      expect((await asUser(user.id, (q) => q<{ c: string | null }>("select custom_role_id as c from public.memberships where organization_id = $1 and user_id = $2", [org, people.member.id]))).rows[0].c, r).toBe(role);
    }
    // nobody writes the column directly
    expect((await pgError(asUser(people.owner.id, (q) => q("update public.memberships set custom_role_id = null where organization_id = $1 and user_id = $2", [org, people.member.id])))).code).toBe("42501");
    expect(await asUser(people.member.id, async (q) => (await q("delete from public.custom_roles where id = $1", [role])).rowCount)).toBe(0);
  });
});

describe("pipeline permissions by role (PRM-04)", () => {
  let org: string;
  let pipeline: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("parole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `parole-${r}`);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true}' where organization_id = $1", [org]);
      pipeline = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [org])).rows[0].id;
    });
  });

  it("everyone reads the rules; owners and admins write them", async () => {
    for (const [r, user] of Object.entries(people)) {
      const insert = asUser(user.id, async (q) =>
        (await q<{ id: string }>("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'view') returning id", [org, pipeline, people.member.id])).rows[0].id);
      if (r === "owner") {
        const id = await insert;
        for (const [r2, u2] of Object.entries(people)) {
          expect(await asUser(u2.id, (q) => count(q, "select 1 from public.pipeline_access where id = $1", [id])), r2).toBe(1);
          const changed = await asUser(u2.id, async (q) => (await q("update public.pipeline_access set level = 'edit' where id = $1", [id])).rowCount);
          expect(changed, r2).toBe(r2 === "owner" || r2 === "admin" ? 1 : 0);
        }
        expect(await asUser(people.member.id, async (q) => (await q("delete from public.pipeline_access where id = $1", [id])).rowCount)).toBe(0);
        expect(await asUser(people.admin.id, async (q) => (await q("delete from public.pipeline_access where id = $1", [id])).rowCount)).toBe(1);
      } else if (r !== "admin") {
        expect((await pgError(insert)).code, r).toBe("42501");
      }
    }
  });
});

describe("record sharing by role (REC-12)", () => {
  let org: string;
  let lead: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("rsrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `rsrole-${r}`);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"record_sharing\": true}' where organization_id = $1", [org]));
    // the member's own lead (in no team: only owners and admins may share it; the manager does not manage it)
    lead = await insertLead(people.member.id, org, { owner_id: people.member.id });
  });

  it("owners and admins share any record; a manager only records they may edit; members and viewers never", async () => {
    for (const [r, user] of Object.entries(people)) {
      const target = r === "viewer" ? people.member : people.viewer;
      const add = asUser(user.id, async (q) =>
        (await q<{ id: string }>("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view') returning id", [org, lead, target.id])).rows[0].id);
      if (r === "owner") {
        const id = await add;
        const changed = await asUser(people.admin.id, async (q) => (await q("update public.record_shares set ends_on = current_date + 3 where id = $1", [id])).rowCount);
        expect(changed).toBe(1);
        for (const other of ["manager", "member"]) {
          expect(await asUser(people[other].id, async (q) => (await q("update public.record_shares set level = 'view' where id = $1", [id])).rowCount), other).toBe(0);
        }
        // the viewer it names reads it and may leave it
        expect(await asUser(people.viewer.id, (q) => count(q, "select 1 from public.record_shares where id = $1", [id]))).toBe(1);
        expect(await asUser(people.viewer.id, async (q) => (await q("delete from public.record_shares where id = $1", [id])).rowCount)).toBe(1);
      } else if (r !== "admin") {
        expect((await pgError(add)).code, r).toBe("42501");
      }
    }
  });
});

describe("API keys by role (API-01)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("akrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `akrole-${r}`);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}' where organization_id = $1", [org]));
  });

  it("owners and admins make, read and rename every key; others make none and read only their own", async () => {
    const make = (as: string, forUser: string) =>
      asUser(people[as].id, async (q) =>
        (await q<{ r: { id: string } }>("select public.api_key_create($1, $2, 'k', true, '{lead}', null) as r", [org, people[forUser].id])).rows[0].r.id);
    // owners and admins make keys, for now only for themselves (owner question 639); a manager's and a member's key are
    // put in by the superuser to test reading
    const own = await make("owner", "owner");
    await make("admin", "admin");
    expect((await pgError(make("admin", "member"))).hint).toBe("api_key:self_only");
    const keyOf = (r: string) =>
      asAdmin(async (q) => (await q<{ id: string }>("insert into public.api_keys (organization_id, user_id, name, key_prefix, objects) values ($1, $2, 'k', 'mxz_live_RRRR', '{lead}') returning id", [org, people[r].id])).rows[0].id);
    await keyOf("manager");
    const memberKey = await keyOf("member");
    for (const r of ["manager", "member", "viewer"]) {
      expect((await pgError(make(r, r))).code, r).toBe("42501");
    }
    const seen = (r: string) => asUser(people[r].id, (q) => count(q, "select 1 from public.api_keys where organization_id = $1", [org]));
    expect(await seen("owner")).toBe(4);
    expect(await seen("admin")).toBe(4);
    expect(await seen("manager")).toBe(1);
    expect(await seen("member")).toBe(1);
    expect(await seen("viewer")).toBe(0);
    for (const r of ["owner", "admin"]) {
      expect(await asUser(people[r].id, async (q) => (await q("update public.api_keys set name = $2 where id = $1", [own, r])).rowCount), r).toBe(1);
    }
    for (const r of ["manager", "member", "viewer"]) {
      expect(await asUser(people[r].id, async (q) => (await q("update public.api_keys set name = 'x' where id = $1", [memberKey])).rowCount), r).toBe(0);
    }
  });
});

describe("The accountant's account by role (CHN-03)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("acrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `acrole-${r}`);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"accountant_access\": true}' where organization_id = $1", [org]));
  });

  it("only the owner invites; owners and admins read the grant and revoke it; others see nothing and revoke nothing", async () => {
    const invite = (r: string) => asUser(people[r].id, async (q) => (await q<{ id: string }>("select public.accountant_access_invite($1, 'acrole-acc@example.test') as id", [org])).rows[0].id);
    for (const r of ["admin", "manager", "member", "viewer"]) {
      expect((await pgError(invite(r))).code, r).toBe("42501");
    }
    const id = await invite("owner");
    const seen = (r: string) => asUser(people[r].id, (q) => count(q, "select 1 from public.accountant_access where organization_id = $1", [org]));
    expect(await seen("owner")).toBe(1);
    expect(await seen("admin")).toBe(1);
    for (const r of ["manager", "member", "viewer"]) {
      expect(await seen(r), r).toBe(0);
      expect((await pgError(asUser(people[r].id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id])))).code, r).toBe("42501");
    }
    await asUser(people.admin.id, (q) => q("select public.accountant_access_revoke($1, $2)", [org, id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.accountant_access where id = $1 and revoked_reason = 'manual'", [id]))).toBe(1);
  });
});

describe("Outgoing webhooks by role (API-04)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};
  const envelope = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;

  beforeAll(async () => {
    const owner = await createUser("whrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `whrole-${r}`);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}' where organization_id = $1", [org]));
  });

  it("owners and admins make, read, test and delete destinations and read the log; others do none of it", async () => {
    const make = (as: string) =>
      asUser(people[as].id, async (q) => {
        const id = randomUUID();
        await q("select public.webhook_create($1, $2, 'יעד', 'https://hooks.example.co.il/in', '{lead.created}', $3, 'whsec_abcd')", [org, id, envelope]);
        return id;
      });
    const own = await make("owner");
    const admins = await make("admin");
    for (const r of ["manager", "member", "viewer"]) expect((await pgError(make(r))).code, r).toBe("42501");
    await asUser(people.admin.id, (q) => q("select public.webhook_test($1, $2)", [org, own]));
    for (const r of ["manager", "member", "viewer"]) {
      expect((await pgError(asUser(people[r].id, (q) => q("select public.webhook_test($1, $2)", [org, own])))).code, r).toBe("42501");
      expect((await pgError(asUser(people[r].id, (q) => q("select public.webhook_set_active($1, $2, false)", [org, own])))).code, r).toBe("42501");
    }
    const seen = (r: string, table: string) => asUser(people[r].id, (q) => count(q, `select 1 from public.${table} where organization_id = $1`, [org]));
    for (const r of ["owner", "admin"]) {
      expect(await seen(r, "webhooks"), r).toBe(2);
      expect(await seen(r, "webhook_deliveries"), r).toBe(1);
    }
    for (const r of ["manager", "member", "viewer"]) {
      expect(await seen(r, "webhooks"), r).toBe(0);
      expect(await seen(r, "webhook_deliveries"), r).toBe(0);
      expect(await asUser(people[r].id, async (q) => (await q("delete from public.webhooks where id = $1", [own])).rowCount), r).toBe(0);
    }
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.webhooks where id = $1", [own])).rowCount)).toBe(1);
    expect(await asUser(people.owner.id, async (q) => (await q("delete from public.webhooks where id = $1", [admins])).rowCount)).toBe(1);
    await asAdmin((q) => q("update app.jobs set status = 'dead', lease_id = null, locked_until = null where kind = 'webhook.deliver' and organization_id = $1 and status = 'queued'", [org]));
  });
});

// EXP-01: expenses follow the cost rights: owners, admins and managers by role, or a member with the PRM-01 grant
// view_costs, read and write them in a writable business; a member without it and a viewer see nothing. The categories
// are a managed list: every member reads, owners and admins write (the rest is in 557-expenses)
describe("expenses by role", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("exprole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `exprole-${role}`);
    }
    people.granted = await addMember(org, owner.id, "member", "exprole-granted");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, people.granted.id, ["view_costs"]]));
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": true}'::jsonb where organization_id = $1", [org]),
    );
  });

  it("owners, admins, managers and the view_costs grant read and write; a member without it and a viewer neither", async () => {
    const allowed = ["owner", "admin", "manager", "granted"];
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.expenses (organization_id, spent_on, amount_agorot, supplier_name) values ($1, '2026-12-01', 1000, $2)", [org, `של ${role}`]),
      );
      if (allowed.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.expenses where organization_id = $1", [org]));
      expect(seen, role).toBe(allowed.includes(role) ? 4 : 0);
      const changed = await asUser(user.id, async (q) => (await q("update public.expenses set description = description where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(allowed.includes(role) ? 4 : 0);
    }
    for (const role of ["member", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.expenses where organization_id = $1", [org])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.expenses where organization_id = $1 and supplier_name = 'של owner'", [org])).rowCount)).toBe(1);
  });

  it("every member reads the categories; only owners and admins add, change or delete them", async () => {
    for (const [role, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.expense_categories where organization_id = $1", [org])), role).toBe(8);
    }
    for (const role of ["manager", "member", "granted", "viewer"]) {
      const insert = asUser(people[role].id, (q) => q("insert into public.expense_categories (organization_id, name) values ($1, $2)", [org, `של ${role}`]));
      expect((await pgError(insert)).code, role).toBe("42501");
      const renamed = await asUser(people[role].id, async (q) => (await q("update public.expense_categories set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(0);
    }
    await asUser(people.admin.id, (q) => q("insert into public.expense_categories (organization_id, name) values ($1, 'של המנהל')", [org]));
    expect(await asUser(people.owner.id, async (q) => (await q("delete from public.expense_categories where organization_id = $1 and name = 'של המנהל'", [org])).rowCount)).toBe(1);
  });
});

describe("Commissions by role (CMS-01 .. CMS-04, owner (908) א)", () => {
  let org: string;
  let dealId: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("cmsrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `cmsrole-${r}`);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"commissions\": true}' where organization_id = $1", [org]);
      // the manager manages a team the member belongs to; the deal is the member's, in that team
      const team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, people.manager.id, people.member.id]);
      const pipe = (await q<{ id: string; stage: string }>("select p.id, (select s.id from public.stages s where s.pipeline_id = p.id order by s.position limit 1) as stage from public.pipelines p where p.organization_id = $1 and p.is_default", [org])).rows[0];
      dealId = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, team_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [org, pipe.id, pipe.stage, people.member.id, team])).rows[0].id;
    });
  });

  it("plans: owners and admins write and read; others neither", async () => {
    const make = (r: string) =>
      asUser(people[r].id, async (q) => (await q<{ id: string }>("insert into public.commission_plans (organization_id, name, basis, kind, rate_bp) values ($1, $2, 'won_deal', 'percent_revenue', 500) returning id", [org, `תוכנית ${r}`])).rows[0].id);
    const plan = await make("owner");
    await make("admin");
    for (const r of ["manager", "member", "viewer"]) {
      expect((await pgError(make(r))).code, r).toBe("42501");
      expect(await asUser(people[r].id, (q) => count(q, "select 1 from public.commission_plans where organization_id = $1", [org])), r).toBe(0);
    }
    await asUser(people.admin.id, (q) => q("insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)", [org, plan, people.member.id]));
    expect((await pgError(asUser(people.manager.id, (q) => q("insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)", [org, plan, people.manager.id])))).code).toBe("42501");
    // a person reads their own assignment only
    expect(await asUser(people.member.id, (q) => count(q, "select 1 from public.commission_plan_members where organization_id = $1", [org]))).toBe(1);
    expect(await asUser(people.manager.id, (q) => count(q, "select 1 from public.commission_plan_members where organization_id = $1", [org]))).toBe(0);
  });

  it("splits: owners and admins only (owner (931) ב); the deal team's manager reads them; members and viewers never", async () => {
    const split = (r: string, user: string, share: number) =>
      asUser(people[r].id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, $4)", [org, dealId, user, share]));
    for (const r of ["member", "viewer", "manager"]) expect((await pgError(split(r, people.admin.id, 100))).code, r).toBe("42501");
    await split("admin", people.admin.id, 1000);
    await split("admin", people.owner.id, 1000);
    await split("owner", people.manager.id, 1000);
    // a split is seen by its person, by whoever may see that person's commissions, by whoever writes the deal's splits and
    // by the deal team's manager; the deal's owner (a member) and a viewer see no colleague's share
    expect(await asUser(people.member.id, (q) => count(q, "select 1 from public.commission_splits where deal_id = $1", [dealId]))).toBe(0);
    expect(await asUser(people.viewer.id, (q) => count(q, "select 1 from public.commission_splits where deal_id = $1", [dealId]))).toBe(0);
    expect(await asUser(people.manager.id, (q) => count(q, "select 1 from public.commission_splits where deal_id = $1", [dealId]))).toBe(3);
    expect(await asUser(people.admin.id, (q) => count(q, "select 1 from public.commission_splits where deal_id = $1", [dealId]))).toBe(3);
    expect(await asUser(people.member.id, async (q) => (await q("update public.commission_splits set share_bp = 1 where deal_id = $1", [dealId])).rowCount)).toBe(0);
    expect(await asUser(people.manager.id, async (q) => (await q("update public.commission_splits set share_bp = 1 where deal_id = $1", [dealId])).rowCount)).toBe(0);
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.commission_splits where deal_id = $1 and user_id = $2", [dealId, people.owner.id])).rowCount)).toBe(0);
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.commission_splits where deal_id = $1 and user_id = $2", [dealId, people.owner.id])).rowCount)).toBe(1);
  });

  it("statements: a member sees their own, the manager the team's, owners and admins everyone (908) א", async () => {
    const month = await asAdmin(async (q) => (await q<{ m: string }>("select to_char(date_trunc('month', now() at time zone 'Asia/Jerusalem') - interval '1 month', 'YYYY-MM-DD') as m")).rows[0].m);
    const see = (r: string, person: string) => asUser(people[r].id, (q) => q("select public.commission_statement($1, $2, $3)", [org, person, month]));
    for (const r of ["owner", "admin", "manager", "member"]) await see(r, people.member.id);
    expect((await pgError(see("viewer", people.member.id))).code).toBe("42501");
    expect((await pgError(see("member", people.manager.id))).code).toBe("42501");
    expect((await pgError(see("manager", people.admin.id))).code).toBe("42501");
    // approval: owners, admins and the manager (never the member or a viewer)
    for (const r of ["member", "viewer"]) {
      expect((await pgError(asUser(people[r].id, (q) => q("select public.commission_statement_approve($1, $2, $3)", [org, people.member.id, month])))).code, r).toBe("42501");
    }
    await asUser(people.manager.id, (q) => q("select public.commission_statement_approve($1, $2, $3)", [org, people.member.id, month]));
    const rows = (r: string) => asUser(people[r].id, (q) => count(q, "select 1 from public.commission_statements where organization_id = $1", [org]));
    for (const r of ["owner", "admin", "manager", "member"]) expect(await rows(r), r).toBe(1);
    expect(await rows("viewer")).toBe(0);
  });
});

describe("Support tickets and the knowledge base by role (TKT-01, TKT-04)", () => {
  let org: string;
  let team: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("tkrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const r of ["admin", "manager", "member", "viewer"] as const) people[r] = await addMember(org, owner.id, r, `tkrole-${r}`);
    people.other = await addMember(org, owner.id, "member", "tkrole-other");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"tickets\": true, \"knowledge_base\": true}' where organization_id = $1", [org]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, people.manager.id, people.other.id]);
    });
  });

  const openTicket = (as: string, extra = "") =>
    asUser(people[as].id, async (q) => (await q<{ id: string }>(`insert into public.tickets (organization_id, subject${extra ? ", team_id" : ""}) values ($1, 'בעיה'${extra ? ", $2" : ""}) returning id`, extra ? [org, team] : [org])).rows[0].id);

  it("any writer opens a ticket (owned by them); a viewer cannot", async () => {
    for (const r of ["owner", "admin", "manager", "member"]) {
      const id = await openTicket(r);
      expect(await asAdmin((q) => count(q, "select 1 from public.tickets where id = $1 and owner_id = $2", [id, people[r].id])), r).toBe(1);
    }
    expect((await pgError(openTicket("viewer"))).code).toBe("42501");
  });

  it("with 'own' visibility a member reads and edits their own tickets, the team's manager the team's, owners and admins all", async () => {
    const othersTeamTicket = await openTicket("other", "team");
    const seen = (r: string) => asUser(people[r].id, (q) => count(q, "select 1 from public.tickets where id = $1", [othersTeamTicket]));
    expect(await seen("other")).toBe(1);
    expect(await seen("member")).toBe(0);
    expect(await seen("viewer")).toBe(0);
    expect(await seen("manager")).toBe(1);
    expect(await seen("owner")).toBe(1);
    expect(await seen("admin")).toBe(1);
    const edit = (r: string) => asUser(people[r].id, async (q) => (await q("update public.tickets set priority = 'high' where id = $1", [othersTeamTicket])).rowCount);
    expect(await edit("member")).toBe(0);
    expect(await edit("viewer")).toBe(0);
    expect(await edit("manager")).toBe(1);
    expect(await edit("admin")).toBe(1);
    // owner (938) ב: a reply is logged by whoever may change the ticket; it is read by whoever reads the ticket
    const reply = (r: string) => asUser(people[r].id, (q) => q("insert into public.ticket_replies (organization_id, ticket_id) values ($1, $2)", [org, othersTeamTicket]));
    for (const r of ["other", "manager", "admin", "owner"]) await reply(r);
    for (const r of ["member", "viewer"]) expect((await pgError(reply(r))).code, r).toBe("42501");
    const replies = (r: string) => asUser(people[r].id, (q) => count(q, "select 1 from public.ticket_replies where ticket_id = $1", [othersTeamTicket]));
    expect(await replies("other")).toBe(4);
    expect(await replies("member")).toBe(0);
    // owner (942) ב: deleting moves it to the bin: owners, admins and the team's managers; never the member who owns it
    const bin = (r: string) => asUser(people[r].id, async (q) => (await q("update public.tickets set deleted_at = now() where id = $1", [othersTeamTicket])).rowCount);
    expect((await pgError(bin("other"))).code).toBe("42501");
    expect(await bin("member")).toBe(0);
    expect(await bin("manager")).toBe(1);
    // removing for good: owners and admins only, from the bin
    const del = (r: string) => asUser(people[r].id, async (q) => (await q("delete from public.tickets where id = $1", [othersTeamTicket])).rowCount);
    expect(await del("other")).toBe(0);
    expect(await del("member")).toBe(0);
    expect(await del("manager")).toBe(0);
    expect(await del("admin")).toBe(1);
  });

  it("owners and admins manage categories, targets and canned replies; others only read them", async () => {
    for (const r of ["owner", "admin"]) {
      await asUser(people[r].id, (q) => q("insert into public.ticket_categories (organization_id, name) values ($1, $2)", [org, `קטגוריה ${r}`]));
      expect(await asUser(people[r].id, async (q) => (await q("update public.ticket_targets set response_minutes = 30 where organization_id = $1 and priority = 'urgent'", [org])).rowCount), r).toBe(1);
      await asUser(people[r].id, (q) => q("insert into public.ticket_canned_replies (organization_id, name, body) values ($1, $2, 'נוסח')", [org, `תגובה ${r}`]));
    }
    for (const r of ["manager", "member", "viewer"]) {
      expect((await pgError(asUser(people[r].id, (q) => q("insert into public.ticket_categories (organization_id, name) values ($1, 'x')", [org])))).code, r).toBe("42501");
      expect((await pgError(asUser(people[r].id, (q) => q("insert into public.ticket_canned_replies (organization_id, name, body) values ($1, 'x', 'x')", [org])))).code, r).toBe("42501");
      expect(await asUser(people[r].id, async (q) => (await q("update public.ticket_targets set response_minutes = 999 where organization_id = $1", [org])).rowCount), r).toBe(0);
      expect(await asUser(people[r].id, async (q) => (await q("update public.ticket_categories set name = 'x' where organization_id = $1", [org])).rowCount), r).toBe(0);
      expect(await asUser(people[r].id, (q) => count(q, "select 1 from public.ticket_categories where organization_id = $1", [org])), r).toBeGreaterThan(0);
      expect(await asUser(people[r].id, (q) => count(q, "select 1 from public.ticket_canned_replies where organization_id = $1", [org])), r).toBeGreaterThan(0);
    }
  });

  it("only owners and admins put back a missing priority target", async () => {
    await asAdmin((q) => q("delete from public.ticket_targets where organization_id = $1 and priority = 'low'", [org]));
    const put = (r: string) => asUser(people[r].id, (q) => q("insert into public.ticket_targets (organization_id, priority, response_minutes) values ($1, 'low', 60)", [org]));
    for (const r of ["manager", "member", "viewer"]) expect((await pgError(put(r))).code, r).toBe("42501");
    await put("admin");
    expect(await asAdmin((q) => count(q, "select 1 from public.ticket_targets where organization_id = $1 and priority = 'low'", [org]))).toBe(1);
  });

  it("owners, admins and managers write the knowledge base and read drafts; members and viewers read published articles only", async () => {
    const write = (r: string, published: boolean) =>
      asUser(people[r].id, async (q) => (await q<{ id: string }>("insert into public.kb_articles (organization_id, title, body, is_published) values ($1, $2, 'תוכן', $3) returning id", [org, `מאמר ${r}`, published])).rows[0].id);
    const draft = await write("manager", false);
    const published = await write("admin", true);
    await write("owner", true);
    for (const r of ["member", "viewer"]) {
      expect((await pgError(write(r, true))).code, r).toBe("42501");
      expect((await pgError(asUser(people[r].id, (q) => q("insert into public.kb_categories (organization_id, name) values ($1, 'x')", [org])))).code, r).toBe("42501");
      expect(await asUser(people[r].id, async (q) => (await q("update public.kb_categories set name = 'x' where organization_id = $1", [org])).rowCount), r).toBe(0);
      expect(await asUser(people[r].id, (q) => count(q, "select 1 from public.kb_articles where id = $1", [draft])), r).toBe(0);
      expect(await asUser(people[r].id, (q) => count(q, "select 1 from public.kb_articles where id = $1", [published])), r).toBe(1);
      expect(await asUser(people[r].id, async (q) => (await q("update public.kb_articles set title = 'x' where id = $1", [published])).rowCount), r).toBe(0);
    }
    expect(await asUser(people.admin.id, (q) => count(q, "select 1 from public.kb_articles where id = $1", [draft]))).toBe(1);
    expect(await asUser(people.manager.id, async (q) => (await q("delete from public.kb_articles where id = $1", [published])).rowCount)).toBe(1);
  });
});

// CMP-01: campaigns are read and drafted by owners, admins and managers; only owners and admins approve and cancel; members
// and viewers see none of it (the rest is in 575-campaigns)
describe("campaigns by role (CMP-01)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("cmprole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `cmprole-${role}`);
    }
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"campaigns\": true}' where organization_id = $1", [org]),
    );
  });

  it("owners, admins and managers draft and read; members and viewers neither; only owners and admins approve or cancel", async () => {
    const writers = ["owner", "admin", "manager"];
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.campaigns (organization_id, name, channel) values ($1, $2, 'email')", [org, `של ${role}`]),
      );
      if (writers.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.campaigns where organization_id = $1", [org]));
      expect(seen, role).toBe(writers.includes(role) ? 3 : 0);
      const renamed = await asUser(user.id, async (q) => (await q("update public.campaigns set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(writers.includes(role) ? 3 : 0);
    }
    const id = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.campaigns where organization_id = $1 limit 1", [org])).rows[0].id);
    for (const [role, user] of Object.entries(people)) {
      const approve = await pgError(asUser(user.id, (q) => q("select public.campaign_approve($1, $2, 0)", [org, id])));
      // owners and admins pass the right and stop on the missing preparation; everyone else is refused first
      if (role === "owner" || role === "admin") expect(approve.hint, role).toBe("campaign:not_prepared");
      else expect(approve.code, role).toBe("42501");
      const cancel = await pgError(asUser(user.id, (q) => q("select public.campaign_cancel($1, $2)", [org, id])));
      if (role === "owner" || role === "admin") expect(cancel.hint, role).toBe("campaign:not_cancellable");
      else expect(cancel.code, role).toBe("42501");
    }
  });
});

// CMP-04: sequences are read and drafted by owners, admins and managers; only owners and admins start, pause and archive;
// owners, admins and managers enroll (owner (991) ב: managers only records they read); members and viewers see none of it
// (the rest is in 588-sequences)
describe("sequences by role (CMP-04)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("seqrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `seqrole-${role}`);
    }
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"campaigns\": true}' where organization_id = $1", [org]),
    );
  });

  it("owners, admins and managers draft, read and enroll; members and viewers neither; only owners and admins move", async () => {
    const writers = ["owner", "admin", "manager"];
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) => q("insert into public.sequences (organization_id, name, object_type) values ($1, $2, 'lead')", [org, `של ${role}`]));
      if (writers.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.sequences where organization_id = $1", [org]));
      expect(seen, role).toBe(writers.includes(role) ? 3 : 0);
      const renamed = await asUser(user.id, async (q) => (await q("update public.sequences set name = name where organization_id = $1", [org])).rowCount);
      expect(renamed, role).toBe(writers.includes(role) ? 3 : 0);
    }
    const id = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.sequences where organization_id = $1 limit 1", [org])).rows[0].id);
    for (const [role, user] of Object.entries(people)) {
      // owners and admins pass the right and stop on the empty steps; everyone else is refused first
      const start = await pgError(asUser(user.id, (q) => q("select public.sequence_set_status($1, $2, 'active')", [org, id])));
      if (role === "owner" || role === "admin") expect(start.hint, role).toBe("sequence:steps");
      else expect(start.code, role).toBe("42501");
      const enroll = await pgError(asUser(user.id, (q) => q("select public.sequence_enroll($1, $2, '{}'::uuid[], null)", [org, id])));
      if (writers.includes(role)) expect(enroll.hint, role).toBe("sequence:not_active");
      else expect(enroll.code, role).toBe("42501");
    }
  });
});

// PRJ-05 (owner (1019) ב): an employee's hourly rate is read and written by owners and admins only; managers, members,
// viewers and a support session (app.role_in answers viewer) read nothing and write nothing
describe("employee hourly rates by role (PRJ-05)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};
  let staff: { id: string; email: string };

  beforeAll(async () => {
    const owner = await createUser("raterole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `raterole-${role}`);
    }
    staff = await createUser("raterole-staff");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"projects\": true}' where organization_id = $1", [org]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support')", [staff.id]);
      await q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '2 hours')", [org]);
    });
    await asMfaUser(staff.id, (q) => q("select public.platform_open_support($1)", [org]));
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [staff.id]));
  });

  it("owners and admins add, read, change and remove rates; everyone else, a support session too, nothing", async () => {
    const writers = ["owner", "admin"];
    let day = 1;
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, (q) =>
        q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 10000, $3::date)", [org, people.member.id, `2026-01-${String(day++).padStart(2, "0")}`]),
      );
      if (writers.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    const support = asMfaUser(staff.id, (q) =>
      q("insert into public.member_hourly_rates (organization_id, user_id, rate_agorot, effective_from) values ($1, $2, 10000, '2026-02-01')", [org, people.member.id]),
    );
    expect((await pgError(support)).code).toBe("42501");
    for (const [role, user] of Object.entries(people)) {
      const seen = await asUser(user.id, (q) => count(q, "select 1 from public.member_hourly_rates where organization_id = $1", [org]));
      expect(seen, role).toBe(writers.includes(role) ? 2 : 0);
      const changed = await asUser(user.id, async (q) => (await q("update public.member_hourly_rates set rate_agorot = rate_agorot where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(writers.includes(role) ? 2 : 0);
    }
    expect(await asMfaUser(staff.id, (q) => count(q, "select 1 from public.member_hourly_rates where organization_id = $1", [org]))).toBe(0);
    expect(await asMfaUser(staff.id, async (q) => (await q("update public.member_hourly_rates set rate_agorot = 1 where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asMfaUser(staff.id, async (q) => (await q("delete from public.member_hourly_rates where organization_id = $1", [org])).rowCount)).toBe(0);
    for (const role of ["manager", "member", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.member_hourly_rates where organization_id = $1", [org])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.member_hourly_rates where organization_id = $1", [org])).rowCount)).toBe(2);
  });
});

// RVW-263 (א): four wave-5 tables a client only reads. Each follows its parent's read rule (a comment its response, a survey
// response its ticket, an enrollment its person under the campaigns rule); no role writes any of them.
describe("survey answers, comments and sequence enrollments by role (RET-03, TKT-05, CMP-04)", () => {
  let org: string;
  const people: Record<string, { id: string; email: string }> = {};
  const tables = ["nps_response_comments", "ticket_survey_responses", "ticket_survey_comments", "sequence_enrollments"] as const;
  let ids: Record<string, string>;

  beforeAll(async () => {
    const owner = await createUser("r1229role-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `r1229role-${role}`);
    }
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"campaigns\": true, \"tickets\": true, \"nps_surveys\": true}' where organization_id = $1", [org]),
    );
    // the rows as the server writes them (no client writes these tables), on a contact and a ticket of the owner
    ids = await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const one = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      const contact = await one("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רות', $2) returning id", [org, owner.id]);
      const ticket = await one("insert into public.tickets (organization_id, number, subject, contact_id, owner_id, created_by) values ($1, 1, 'פנייה', $2, $3, $3) returning id", [org, contact, owner.id]);
      const nps = await one("insert into public.nps_responses (organization_id, contact_id, score, responded_on) values ($1, $2, 9, current_date) returning id", [org, contact]);
      const survey = await one("insert into public.ticket_survey_responses (organization_id, ticket_id, score) values ($1, $2, 5) returning id", [org, ticket]);
      const sequence = await one("insert into public.sequences (organization_id, name, object_type) values ($1, 'רצף', 'contact') returning id", [org]);
      return {
        nps_response_comments: await one("insert into public.nps_response_comments (organization_id, response_id, comment) values ($1, $2, 'מצוין') returning id", [org, nps]),
        ticket_survey_responses: survey,
        ticket_survey_comments: await one("insert into public.ticket_survey_comments (organization_id, response_id, comment) values ($1, $2, 'תודה') returning id", [org, survey]),
        sequence_enrollments: await one("insert into public.sequence_enrollments (organization_id, sequence_id, contact_id) values ($1, $2, $3) returning id", [org, sequence, contact]),
        response: nps,
        sequence,
        contact,
      };
    });
  });

  it("with 'org' visibility every member reads the survey rows, owners, admins and managers the enrollments; with 'own' only owners and admins; nobody writes", async () => {
    const seen = (role: string, table: string) => asUser(people[role].id, (q) => count(q, `select 1 from public.${table} where id = $1`, [ids[table]]));
    const campaignReaders = ["owner", "admin", "manager"];
    for (const role of Object.keys(people)) {
      for (const table of tables) {
        const expected = table === "sequence_enrollments" ? (campaignReaders.includes(role) ? 1 : 0) : 1;
        expect(await seen(role, table), `${role} ${table}`).toBe(expected);
      }
    }
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    for (const role of Object.keys(people)) {
      for (const table of tables) {
        expect(await seen(role, table), `${role} ${table} (own)`).toBe(role === "owner" || role === "admin" ? 1 : 0);
      }
    }
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    for (const [role, user] of Object.entries(people)) {
      for (const table of tables) {
        const write = (sql: string) => pgError(asUser(user.id, (q) => q(sql, [ids[table]])));
        expect((await write(`update public.${table} set organization_id = organization_id where id = $1`)).code, `${role} ${table} update`).toBe("42501");
        expect((await write(`delete from public.${table} where id = $1`)).code, `${role} ${table} delete`).toBe("42501");
      }
      const inserts: [string, string, unknown[]][] = [
        ["nps_response_comments", "insert into public.nps_response_comments (organization_id, response_id, comment) values ($1, $2, 'x')", [org, ids.response]],
        ["ticket_survey_responses", "insert into public.ticket_survey_responses (organization_id, ticket_id, score) values ($1, gen_random_uuid(), 1)", [org]],
        ["ticket_survey_comments", "insert into public.ticket_survey_comments (organization_id, response_id) values ($1, $2)", [org, ids.ticket_survey_responses]],
        ["sequence_enrollments", "insert into public.sequence_enrollments (organization_id, sequence_id, contact_id) values ($1, $2, $3)", [org, ids.sequence, ids.contact]],
      ];
      for (const [table, sql, params] of inserts) {
        expect((await pgError(asUser(user.id, (q) => q(sql, params)))).code, `${role} ${table} insert`).toBe("42501");
      }
    }
  });
});

// FLD-13: custom object types (owners and admins write, every member reads) and records (an owned record follows the
// business's visibility and the owner / team rules; a linked record follows its contact).
describe("custom objects by role (FLD-13)", () => {
  let org: string;
  let typeId: string;
  let team: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("corole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `corole-${role}`);
    }
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_objects\": true}' where organization_id = $1", [org]);
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [org, team, people.manager.id, people.member.id]);
    });
  });

  it("owners and admins add and change types; managers, members and viewers only read them", async () => {
    for (const [role, user] of Object.entries(people)) {
      const insert = asUser(user.id, async (q) =>
        (await q<{ id: string }>("insert into public.custom_object_types (organization_id, name_singular, name_plural) values ($1, $2, $3) returning id", [org, `סוג ${role}`, `סוגים ${role}`])).rows[0].id,
      );
      if (role === "owner" || role === "admin") {
        const id = await insert;
        if (role === "owner") typeId = id;
      } else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const [role, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.custom_object_types where organization_id = $1", [org])), role).toBe(2);
      const changed = await asUser(user.id, async (q) => (await q("update public.custom_object_types set position = position where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(role === "owner" || role === "admin" ? 2 : 0);
      if (role !== "owner" && role !== "admin") {
        expect(await asUser(user.id, async (q) => (await q("delete from public.custom_object_types where organization_id = $1", [org])).rowCount), role).toBe(0);
      }
    }
  });

  it("records: writers add their own; with 'own' visibility a member sees theirs, the team's manager the team's, owners and admins all; viewers write nothing", async () => {
    const add = (who: string, title: string) =>
      asUser(people[who].id, (q) =>
        q("insert into public.custom_object_records (organization_id, object_type_id, title, team_id) values ($1, $2, $3, $4)", [org, typeId, title, who === "member" || who === "manager" ? team : null]),
      );
    for (const role of ["owner", "admin", "manager", "member"]) await add(role, `רשומה ${role}`);
    expect((await pgError(add("viewer", "x"))).code).toBe("42501");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const seen = async (role: string) =>
      (await asUser(people[role].id, async (q) => (await q<{ title: string }>("select title from public.custom_object_records where organization_id = $1 order by title", [org])).rows)).map((r) => r.title);
    expect(await seen("owner")).toHaveLength(4);
    expect(await seen("admin")).toHaveLength(4);
    expect(await seen("manager")).toEqual(["רשומה manager", "רשומה member"]);
    expect(await seen("member")).toEqual(["רשומה member"]);
    expect(await seen("viewer")).toEqual([]);
    // a member edits their own only; a manager the team's; a member removes nothing (as records), a manager the team's
    const edit = async (role: string) =>
      asUser(people[role].id, async (q) => (await q("update public.custom_object_records set title = title where organization_id = $1", [org])).rowCount);
    expect(await edit("member")).toBe(1);
    expect(await edit("manager")).toBe(2);
    expect(await edit("viewer")).toBe(0);
    expect(await asUser(people.member.id, async (q) => (await q("delete from public.custom_object_records where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(people.viewer.id, async (q) => (await q("delete from public.custom_object_records where organization_id = $1", [org])).rowCount)).toBe(0);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    expect(await seen("viewer")).toHaveLength(4);
  });
});
// FSM-01: an asset follows its contact (org visibility here): every role reads it; owners, admins and the contact's owner
// write it (managers only for their teams' records); a viewer never writes; a support session reads only.
describe("assets by role (FSM-01)", () => {
  let org: string;
  let contact: string;
  let asset: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("fsmrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `fsmrole-${role}`);
    }
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"field_service\": true}' where organization_id = $1", [org]);
      contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, people.member.id])).rows[0].id;
      asset = (await q<{ id: string }>("insert into public.assets (organization_id, name, contact_id) values ($1, 'דוד שמש', $2) returning id", [org, contact])).rows[0].id;
    });
  });

  it("every role reads; owner, admin and the contact's owner write; the manager (no team) and the viewer do not", async () => {
    const writers = ["owner", "admin", "member"];
    for (const [role, user] of Object.entries(people)) {
      expect(await asUser(user.id, (q) => count(q, "select 1 from public.assets where id = $1", [asset])), role).toBe(1);
      const changed = await asUser(user.id, async (q) => (await q("update public.assets set notes = $2 where id = $1", [asset, role])).rowCount);
      expect(changed, role).toBe(writers.includes(role) ? 1 : 0);
      const insert = asUser(user.id, (q) => q("insert into public.assets (organization_id, name, contact_id) values ($1, 'x', $2)", [org, contact]));
      if (writers.includes(role)) await insert;
      else expect((await pgError(insert)).code, role).toBe("42501");
    }
    for (const role of ["manager", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.assets where id = $1", [asset])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.member.id, async (q) => (await q("delete from public.assets where id = $1", [asset])).rowCount)).toBe(1);
  });
});

// FSM-02: a service call follows its contact like an asset; its technician (a member who does not own the contact, with
// 'own' visibility) reads it and moves its status only; the types are read by all and written by owners and admins.
describe("service calls and their types by role (FSM-02)", () => {
  let org: string;
  let call: string;
  const people: Record<string, { id: string; email: string }> = {};

  beforeAll(async () => {
    const owner = await createUser("fscrole-owner");
    org = await createOrg(owner.id);
    people.owner = owner;
    for (const role of ["admin", "manager", "member", "viewer"] as const) {
      people[role] = await addMember(org, owner.id, role, `fscrole-${role}`);
    }
    people.tech = await addMember(org, owner.id, "member", "fscrole-tech");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"field_service\": true}' where organization_id = $1", [org]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, people.member.id])).rows[0].id;
      call = (await q<{ id: string }>("insert into public.service_calls (organization_id, contact_id, technician_id) values ($1, $2, $3) returning id", [org, contact, people.tech.id])).rows[0].id;
    });
  });

  it("owner, admin and the contact's owner read and edit; the technician reads and moves the status only; the rest nothing", async () => {
    const editors = ["owner", "admin", "member"];
    for (const role of ["owner", "admin", "manager", "member", "viewer", "tech"]) {
      const seen = await asUser(people[role].id, (q) => count(q, "select 1 from public.service_calls where id = $1", [call]));
      expect(seen, role).toBe(editors.includes(role) || role === "tech" ? 1 : 0);
      const changed = await asUser(people[role].id, async (q) => (await q("update public.service_calls set description = $2 where id = $1", [call, role])).rowCount).catch(() => -1);
      expect(changed, role).toBe(editors.includes(role) ? 1 : role === "tech" ? -1 : 0);
    }
    expect(await asUser(people.tech.id, async (q) => (await q("update public.service_calls set status = 'on_the_way' where id = $1", [call])).rowCount)).toBe(1);
    expect(await pgError(asUser(people.tech.id, (q) => q("update public.service_calls set description = 'x' where id = $1", [call])))).toMatchObject({ hint: "service_call:technician_status" });
    expect(await asUser(people.tech.id, async (q) => (await q("delete from public.service_calls where id = $1", [call])).rowCount)).toBe(0);
  });

  it("every role reads the types; only owners and admins write them", async () => {
    for (const role of ["owner", "admin", "manager", "member", "viewer"]) {
      expect(await asUser(people[role].id, (q) => count(q, "select 1 from public.service_call_types where organization_id = $1", [org])), role).toBe(4);
      const changed = await asUser(people[role].id, async (q) => (await q("update public.service_call_types set position = position where organization_id = $1", [org])).rowCount);
      expect(changed, role).toBe(role === "owner" || role === "admin" ? 4 : 0);
    }
    // an unused type: only owners and admins remove it
    const spare = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.service_call_types (organization_id, name) values ($1, 'ללא שימוש') returning id", [org])).rows[0].id);
    for (const role of ["manager", "member", "viewer"]) {
      expect(await asUser(people[role].id, async (q) => (await q("delete from public.service_call_types where id = $1", [spare])).rowCount), role).toBe(0);
    }
    expect(await asUser(people.admin.id, async (q) => (await q("delete from public.service_call_types where id = $1", [spare])).rowCount)).toBe(1);
  });
});
