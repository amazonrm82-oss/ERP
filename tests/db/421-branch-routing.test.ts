import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };

/** BRN-02: a web form's branch, distribution rules on the lead's branch, and a booking page's branch. */
describe("branches in distribution, forms and booking pages (BRN-02)", () => {
  let owner: U, repA: U, repB: U;
  let org: string, north: string, south: string, token: string, formId: string;
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const setFeaturesOf = (id: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [id, JSON.stringify(features)]));
  const submit = (phone: string) =>
    asService(async (q) => (await q<{ r: { lead_id: string } }>("select public.intake_submit($1, 'webhook', $2) as r", [token, JSON.stringify({ full_name: "פונה", phone })])).rows[0].r.lead_id);
  const leadRow = (id: string) =>
    asAdmin(async (q) => (await q<{ owner_id: string | null; branch_id: string | null }>("select owner_id, branch_id from public.leads where id = $1", [id])).rows[0]);

  beforeAll(async () => {
    owner = await createUser("brr-owner");
    org = await createOrg(owner.id, "עסק סניפים");
    repA = await addMember(org, owner.id, "member", "brr-a");
    repB = await addMember(org, owner.id, "member", "brr-b");
    await setFeatures({ branches: true, lead_distribution: true });
    await asUser(owner.id, async (q) => {
      north = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'צפון') returning id", [org])).rows[0].id;
      south = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id;
      const form = (
        await q<{ id: string; token: string }>(
          "insert into public.forms (organization_id, kind, name, owner_id, assign_mode, branch_id) values ($1, 'webhook', 'טופס צפון', $2, 'owner', $3) returning id, token",
          [org, repA.id, north],
        )
      ).rows[0];
      formId = form.id;
      token = form.token;
    });
  });

  it("a new lead from a web form takes the form's branch", async () => {
    const lead = await submit("0501111111");
    expect((await leadRow(lead)).branch_id).toBe(north);
  });

  it("a person picks only an active branch for a form, with the key", async () => {
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [south]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.forms set branch_id = $2 where id = $1", [formId, south])))).hint).toBe("branch:inactive");
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [south]));
  });

  it("a rule on the lead's branch sends it to its person; a branch-only rule is allowed", async () => {
    await asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3)", [org, north, repB.id]));
    // the form gives the lead to repA, but its rule-driven distribution is only for round robin forms
    await asUser(owner.id, (q) => q("update public.forms set assign_mode = 'round_robin' where id = $1", [formId]));
    const lead = await submit("0502222222");
    expect(await leadRow(lead)).toEqual({ owner_id: repB.id, branch_id: north });
    // the automation round robin judges an existing lead's own branch
    const context = await asAdmin(async (q) => (await q<{ c: Record<string, unknown> }>("select app.lead_routing_context($1, $2) as c", [org, lead])).rows[0].c);
    expect(context.branch_id).toBe(north);
    const matched = await asAdmin(async (q) => (await q<{ user_id: string | null }>("select user_id from app.lead_rule_match($1, $2)", [org, JSON.stringify({ branch_id: south })])).rows[0].user_id);
    expect(matched).toBeNull();
  });

  it("without the key a branch rule matches nothing and no branch is given", async () => {
    await setFeatures({ branches: false, lead_distribution: true });
    const matched = await asAdmin(async (q) => (await q<{ user_id: string | null }>("select user_id from app.lead_rule_match($1, $2)", [org, JSON.stringify({ branch_id: north })])).rows[0].user_id);
    expect(matched).toBeNull();
    const lead = await submit("0503333333");
    expect((await leadRow(lead)).branch_id).toBeNull();
    // a new branch rule needs the key
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, branch_id, team_id) values ($1, $2, (select id from public.teams where organization_id = $1 limit 1))", [org, north])))).code).toBeDefined();
    await setFeatures({ branches: true, lead_distribution: true });
  });

  it("a rule needs a condition; a branch a rule uses is not removed (owner (545) ב)", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, user_id) values ($1, $2)", [org, repA.id])))).code).toBe("23514");
    const rule = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3) returning id", [org, south, repA.id])).rows[0].id,
    );
    const refused = (await pgError(asUser(owner.id, (q) => q("delete from public.branches where id = $1", [south])))) as { hint?: string; detail?: string };
    expect(refused.hint).toBe("branch:in_rule");
    expect(refused.detail).toBe(rule);
    // the server's own delete is refused the same way; the rule's removal frees the branch
    expect((await pgError(asAdmin((q) => q("delete from public.branches where id = $1", [south])))).hint).toBe("branch:in_rule");
    await asUser(owner.id, (q) => q("delete from public.lead_routing_rules where id = $1", [rule]));
    expect((await asUser(owner.id, (q) => q("delete from public.branches where id = $1", [south]))).rowCount).toBe(1);
    south = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id);
  });

  it("deleting the business takes its branches and their rules", async () => {
    const other = await createOrg(owner.id, "עסק נמחק");
    await setFeaturesOf(other, { branches: true, lead_distribution: true });
    await asUser(owner.id, async (q) => {
      const b = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'סניף') returning id", [other])).rows[0].id;
      await q("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3)", [other, b, owner.id]);
    });
    await asAdmin((q) => q("delete from public.organizations where id = $1", [other]));
    expect(await asAdmin((q) => count(q, "select 1 from public.branches where organization_id = $1", [other]))).toBe(0);
  });

  it("a booking through a page gives its meeting, and the lead it made, the page's branch in their own insert (one audit entry each)", async () => {
    // BRN-01/02 follow-up (_booking_branch_one_write.sql): the branch is written by the rows' own insert, never by a second,
    // audited update; a customer's move through the personal link gives the new meeting the page's branch the same way
    const DAY = 86_400_000;
    const allWeek = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "09:00", end: "17:00" }]]));
    const target = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'UTC' where id = $1", [org]);
      await q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
        [org],
      );
      await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [repA.id, JSON.stringify(allWeek)]);
      // the rep's own default branch is north: the page's branch must win
      await q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3) on conflict do nothing", [org, repA.id, north]);
    });
    const page = await asAdmin(async (q) =>
      (
        await q<{ id: string; token: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, branch_id, min_notice_minutes, slot_step_minutes, max_days_ahead) select $1, $2, 'דף דרום', t.id, $3, 0, 60, 14 from public.meeting_types t where t.organization_id = $1 order by t.position limit 1 returning id, token",
          [org, repA.id, south],
        )
      ).rows[0],
    );
    await asAdmin((q) => q("update public.booking_pages set is_active = true where id = $1", [page.id]));
    const slots = await asService(async (q) =>
      ((await q<{ r: { slots: string[] } }>("select public.booking_page_public($1, $2) as r", [page.token, target])).rows[0].r.slots ?? []).map((x) => new Date(x).toISOString()),
    );
    expect(slots.length).toBeGreaterThan(1);
    const booked = await asService(async (q) =>
      (await q<{ r: { status: string; manage_token: string } }>("select public.booking_submit($1, $2, $3, null) as r", [page.token, slots[0], JSON.stringify({ full_name: "מזמין סניף", phone: "0503334455" })])).rows[0].r,
    );
    expect(booked.status).toBe("booked");
    const made = await asAdmin(async (q) =>
      (await q<{ meeting: string; lead: string; m: string | null; l: string | null }>(
        "select m.id as meeting, m.lead_id as lead, m.branch_id as m, l.branch_id as l from public.meetings m join public.leads l on l.id = m.lead_id where m.organization_id = $1 and m.starts_at = $2",
        [org, slots[0]],
      )).rows[0],
    );
    expect({ m: made.m, l: made.l }).toEqual({ m: south, l: south });
    const audits = (id: string) =>
      asAdmin(async (q) => (await q<{ action: string }>("select action from public.audit_log where organization_id = $1 and entity_id = $2 order by id", [org, id])).rows.map((r) => r.action));
    expect(await audits(made.meeting)).toEqual(["insert"]);
    expect(await audits(made.lead)).toEqual(["insert"]);

    // the customer's move: the new meeting takes the page's branch in its insert
    const moved = await asService(async (q) =>
      (await q<{ r: { status: string } }>("select public.booking_manage_change($1, $2, null) as r", [booked.manage_token, slots[1]])).rows[0].r,
    );
    expect(moved.status).toBe("booked");
    const newMeeting = await asAdmin(async (q) =>
      (await q<{ id: string; branch_id: string | null }>("select id, branch_id from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned'", [org, slots[1]])).rows[0],
    );
    expect(newMeeting.branch_id).toBe(south);
    expect(await audits(newMeeting.id)).toEqual(["insert"]);

    // a person's own meeting (with a session) is never given a page's branch, even with the setting named in their own
    // transaction (the auth.uid() guard): a page of this business, or of another business; the owner's default wins
    const stranger = await createUser("brr-stranger");
    const otherOrg = await createOrg(stranger.id, "עסק זר לסניפים");
    await setFeaturesOf(otherOrg, { branches: true });
    const foreignPage = await asAdmin(async (q) => {
      const b = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'זר') returning id", [otherOrg])).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, branch_id) select $1, $2, 'דף זר', t.id, $3 from public.meeting_types t where t.organization_id = $1 order by t.position limit 1 returning id",
          [otherOrg, stranger.id, b],
        )
      ).rows[0].id;
    });
    for (const named of [page.id, foreignPage]) {
      const own = await asUser(repA.id, async (q) => {
        await q("select set_config('app.booking_branch_page', $1, true)", [named]);
        return (
          await q<{ branch_id: string | null }>(
            "insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id) values ($1, 'פגישה שלי', now() + interval '5 days', now() + interval '5 days 1 hour', $2) returning branch_id",
            [org, repA.id],
          )
        ).rows[0];
      });
      expect(own.branch_id).toBe(north);
    }

    // a waiting-list request: the lead it makes is never given the page's branch (as before 021954); the owner's default
    await setFeatures({ branches: true, lead_distribution: true, booking_waitlist: true });
    await asAdmin((q) => q("update public.booking_pages set waitlist_enabled = true where id = $1", [page.id]));
    const waited = await asService(async (q) =>
      (await q<{ r: { status: string } }>("select public.booking_submit($1, null, $2, null) as r", [page.token, JSON.stringify({ full_name: "ממתין סניף", phone: "0503334466", waitlist_on: target })])).rows[0].r,
    );
    expect(waited.status).toBe("waitlisted");
    const waitLead = await asAdmin(async (q) =>
      (await q<{ branch_id: string | null }>("select branch_id from public.leads where organization_id = $1 and full_name = 'ממתין סניף'", [org])).rows[0],
    );
    expect(waitLead.branch_id).not.toBe(south);
    expect(waitLead.branch_id).toBe(north);
    await setFeatures({ branches: true, lead_distribution: true });
    await asAdmin((q) => q("delete from public.member_default_branches where organization_id = $1 and user_id = $2", [org, repA.id]));

    // a person sets a page's branch only with an active branch
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [north]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.booking_pages set branch_id = $2 where id = $1", [page.id, north])))).hint).toBe("branch:inactive");
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [north]));
  });
});
