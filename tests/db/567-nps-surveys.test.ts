import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };

// RET-03: the NPS settings, scores on the customer card, the report, the due list and the monthly reminder.
describe("NPS surveys (RET-03)", () => {
  let owner: U, admin: U, member: U, viewer: U, stranger: U;
  let org: string, otherOrg: string, pipeline: string, wonStage: string;

  const keyOn = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('nps_surveys', $2::boolean) where organization_id = $1", [o, on]),
    );
  const contact = (name: string, o = org, who: U = owner) =>
    asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [o, name, who.id])).rows[0].id);
  const won = (contactId: string) =>
    asAdmin((q) =>
      q("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'נסגרה', $2, $3, $4, $5)", [org, pipeline, wonStage, owner.id, contactId]),
    );
  const score = (who: U, contactId: string, value: number, day?: string, o = org) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string; recorded_by: string; source: string }>(
          "insert into public.nps_responses (organization_id, contact_id, score, responded_on) values ($1, $2, $3, coalesce($4::date, current_date)) returning id, recorded_by, source",
          [o, contactId, value, day ?? null],
        )
      ).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("nps-owner");
    admin = await createUser("nps-admin");
    member = await createUser("nps-member");
    viewer = await createUser("nps-viewer");
    stranger = await createUser("nps-stranger");
    org = await createOrg(owner.id, "עסק סקרים");
    otherOrg = await createOrg(stranger.id, "עסק אחר");
    await asAdmin(async (q) => {
      for (const [u, role] of [[admin, "admin"], [member, "member"], [viewer, "viewer"]] as const) {
        await q("insert into public.memberships (organization_id, user_id, role, seat_type) values ($1, $2, $3, $4)", [org, u.id, role, role === "viewer" ? "view" : "full"]);
      }
    });
    const main = await defaultPipeline(org);
    pipeline = main.pipelineId;
    wonStage = main.stages.find((s) => s.kind === "won")!.id;
  });

  it("the key is basic and up (owner (967) ב); settings and scores need it", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'nps_surveys' as v from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
    await keyOn(org, false);
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.nps_settings (organization_id, enabled) values ($1, true)", [org])))).hint).toBe(
      "feature:nps_surveys",
    );
    const c = await contact("בלי מפתח");
    expect((await pgError(score(owner, c, 9))).hint).toBe("feature:nps_surveys");
    expect(await asUser(owner.id, async (q) => (await q<{ r: { allowed: boolean } }>("select public.nps_report($1, current_date - 30, current_date) as r", [org])).rows[0].r)).toEqual({
      allowed: false,
    });
  });

  it("only owners and admins add the settings row; an outsider never", async () => {
    // a second business where the member has no settings row yet
    const org2 = await createOrg(owner.id, "עסק סקרים שני");
    await keyOn(org2, true);
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role, seat_type) values ($1, $2, 'member', 'full')", [org2, member.id]));
    expect((await pgError(asUser(member.id, (q) => q("insert into public.nps_settings (organization_id, enabled) values ($1, false)", [org2])))).code).toBe("42501");
    expect((await pgError(asUser(stranger.id, (q) => q("insert into public.nps_settings (organization_id, enabled) values ($1, false)", [org2])))).code).toBe("42501");
    expect(await asAdmin((q) => count(q, "select 1 from public.nps_settings where organization_id = $1", [org2]))).toBe(0);
  });

  it("owners and admins write the settings; members read them; switching off never needs the key", async () => {
    await keyOn(org, true);
    await asUser(admin.id, (q) => q("insert into public.nps_settings (organization_id, enabled, interval_months) values ($1, true, 3)", [org]));
    expect((await pgError(asUser(member.id, (q) => q("update public.nps_settings set interval_months = 12 where organization_id = $1 returning id", [org]).then((r) => {
      if (r.rowCount === 0) throw Object.assign(new Error("none"), { code: "none" });
    })))).code).toBe("none");
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.nps_settings where organization_id = $1", [org]))).toBe(1);
    expect(await asUser(stranger.id, (q) => count(q, "select 1 from public.nps_settings where organization_id = $1", [org]))).toBe(0);
    await keyOn(org, false);
    await asUser(owner.id, (q) => q("update public.nps_settings set enabled = false where organization_id = $1", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.nps_settings set enabled = true where organization_id = $1", [org])))).hint).toBe("feature:nps_surveys");
    await keyOn(org, true);
    await asUser(owner.id, (q) => q("update public.nps_settings set enabled = true, interval_months = 6 where organization_id = $1", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.nps_settings set interval_months = 30 where organization_id = $1", [org])))).code).toBe("23514");
  });

  it("a score: server sets recorder and source; never in the future; viewers and outsiders cannot record", async () => {
    await keyOn(org, true);
    const c = await contact("לקוח");
    const row = await score(member, c, 10);
    expect(row).toMatchObject({ recorded_by: member.id, source: "manual" });
    expect((await pgError(score(member, c, 11))).code).toBe("23514");
    expect((await pgError(score(member, c, 5, "2999-01-01"))).hint).toBe("nps:future");
    expect((await pgError(score(viewer, c, 5))).code).toBe("42501");
    expect((await pgError(score(stranger, c, 5))).code).toBe("42501");
    // never updated
    expect((await pgError(asUser(member.id, (q) => q("update public.nps_responses set score = 0 where id = $1", [row.id])))).code).toBe("42501");
    // removed by its recorder or an owner/admin, not by another member
    const other = await createUser("nps-member2");
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role) values ($1, $2, 'member')", [org, other.id]));
    await asUser(other.id, (q) => q("delete from public.nps_responses where id = $1", [row.id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.nps_responses where id = $1", [row.id]))).toBe(1);
    await asUser(member.id, (q) => q("delete from public.nps_responses where id = $1", [row.id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.nps_responses where id = $1", [row.id]))).toBe(0);
    // another business's contact can never be scored
    const elsewhere = await contact("אחר", otherOrg, stranger);
    expect((await pgError(score(owner, elsewhere, 7, undefined, org))).code).toBeDefined();
  });

  it("the card summary, the report and the due list", async () => {
    await keyOn(org, true);
    const a = await contact("מקדם");
    const b = await contact("מלעיז");
    const due = await contact("לקוח שלא נשאל");
    for (const id of [a, b, due]) await won(id);
    await score(owner, a, 9);
    await score(owner, a, 10);
    await score(owner, b, 3);
    await score(owner, b, 6);
    await score(owner, a, 8);
    const summary = await asUser(owner.id, async (q) => (await q<{ s: Record<string, unknown> }>("select public.nps_contact_summary($1, $2) as s", [org, a])).rows[0].s);
    expect(summary).toMatchObject({ allowed: true, count: 3, due: false });
    const report = await asUser(owner.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.nps_report($1, current_date - 30, current_date) as r", [org])).rows[0].r);
    expect(report).toMatchObject({ allowed: true, promoters: 2, passives: 1, detractors: 2 });
    expect(report.nps).toBe(0);
    const dueList = await asUser(owner.id, async (q) => (await q<{ contact_id: string }>("select contact_id from public.nps_due_contacts($1, 50)", [org])).rows.map((r) => r.contact_id));
    expect(dueList).toContain(due);
    expect(dueList).not.toContain(a);
    // an outsider sees nothing of it
    expect(await asUser(stranger.id, async (q) => (await q("select * from public.nps_due_contacts($1, 50)", [org])).rowCount)).toBe(0);
    expect(await asUser(stranger.id, (q) => count(q, "select 1 from public.nps_responses where organization_id = $1", [org]))).toBe(0);
  });

  it("a score not dated takes the business's today; the report says when the caller sees only part (review 5, 6)", async () => {
    await keyOn(org, true);
    await asAdmin((q) => q("update public.organizations set timezone = 'Pacific/Kiritimati' where id = $1", [org]));
    const c = await contact("ציון ביום העסק");
    const row = await asUser(owner.id, async (q) =>
      (await q<{ d: string; t: string }>("insert into public.nps_responses (organization_id, contact_id, score) values ($1, $2, 8) returning to_char(responded_on, 'YYYY-MM-DD') as d, to_char((now() at time zone 'Pacific/Kiritimati')::date, 'YYYY-MM-DD') as t", [org, c])).rows[0],
    );
    expect(row.d).toBe(row.t);
    await asAdmin((q) => q("update public.organizations set timezone = 'Asia/Jerusalem' where id = $1", [org]));
    // a member who reads only their own contacts sees part of the scores
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const asMember = await asUser(member.id, async (q) => (await q<{ r: { partial: boolean } }>("select public.nps_report($1, current_date - 30, current_date + 1) as r", [org])).rows[0].r);
    const asOwner = await asUser(owner.id, async (q) => (await q<{ r: { partial: boolean } }>("select public.nps_report($1, current_date - 30, current_date + 1) as r", [org])).rows[0].r);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    expect(asMember.partial).toBe(true);
    expect(asOwner.partial).toBe(false);
  });

  it("a merge moves the scores to the kept contact", async () => {
    await keyOn(org, true);
    const keep = await contact("נשאר");
    const dup = await contact("כפול");
    await score(owner, dup, 9);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin((q) => count(q, "select 1 from public.nps_responses where contact_id = $1", [keep]))).toBe(1);
  });

  it("the monthly reminder tells the owners and admins once a month, counts only", async () => {
    await keyOn(org, true);
    await asAdmin((q) => q("delete from app.nps_reminder_months where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.send_nps_reminders()"));
    const notes = await asAdmin(async (q) =>
      (await q<{ user_id: string; title: string }>("select user_id, title from public.notifications where organization_id = $1 and entity_type = 'nps'", [org])).rows,
    );
    expect(notes.map((n) => n.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(notes[0].title).toMatch(/^סקר המלצה: \d+ אנשי קשר שהגיע זמנם לסקר$/);
    await asAdmin((q) => q("select app.send_nps_reminders()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and entity_type = 'nps'", [org]))).toBe(2);
  });
});
