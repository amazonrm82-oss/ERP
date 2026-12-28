import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

/**
 * PRM-03, owner's answer (1032) א: a custom role may deny the PRM-01 key `mass_send`. A manager by role and a member
 * holding the grant then lose reading and drafting campaigns and sequences; an admin-based role still cannot deny it
 * (lead's choice: owners and admins approve campaigns by role).
 */
describe("a custom role denies mass_send (PRM-03, (1032) א)", () => {
  let owner: U, admin: U, manager: U, sender: U, outsider: U;
  let org: string;
  let segment: string, tpl: string, campaign: string, sequence: string, lead: string;
  let managerRole: string, memberRole: string;

  const newCampaign = (who: U) =>
    asUser(
      who.id,
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.campaigns (organization_id, name, channel, segment_id, message_template_id) values ($1, 'מבצע', 'email', $2, $3) returning id",
            [org, segment, tpl],
          )
        ).rows[0].id,
    );
  const newSequence = (who: U) =>
    asUser(
      who.id,
      async (q) =>
        (
          await q<{ id: string }>("insert into public.sequences (organization_id, name, object_type, steps) values ($1, 'רצף', 'lead', $2) returning id", [
            org,
            JSON.stringify([{ kind: "email", template_id: tpl }]),
          ])
        ).rows[0].id,
    );
  const readsCampaigns = (who: U) => asUser(who.id, (q) => count(q, "select 1 from public.campaigns where organization_id = $1", [org]));
  const readsSequences = (who: U) => asUser(who.id, (q) => count(q, "select 1 from public.sequences where organization_id = $1", [org]));
  const makeRole = (name: string, base: string, denied: string[]) =>
    asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, $2, $3, '{}'::jsonb, $4) returning id",
          [org, name, base, denied],
        )
      ).rows[0].id,
    );
  const assign = (user: U, role: string | null) => asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));

  beforeAll(async () => {
    owner = await createUser("cdm-owner");
    org = await createOrg(owner.id, "עסק בלי דיוור");
    admin = await addMember(org, owner.id, "admin", "cdm-admin");
    manager = await addMember(org, owner.id, "manager", "cdm-manager");
    sender = await addMember(org, owner.id, "member", "cdm-sender");
    outsider = await createUser("cdm-outsider");
    await createOrg(outsider.id, "עסק אחר");
    await allow(org, { segments: true, campaigns: true, granular_permissions: true, custom_roles: true });
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, sender.id, ["mass_send"]]));
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'כולם') returning id", [org])).rows[0].id,
    );
    tpl = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'שיווק', 'email', 'marketing', 'מבצע', 'שלום {שם פרטי}') returning id",
            [org],
          )
        ).rows[0].id,
    );
    lead = await insertLead(owner.id, org, { full_name: "לקוח", email: "c@example.test", owner_id: manager.id });
    campaign = await newCampaign(owner);
    sequence = await newSequence(owner);
    await asUser(owner.id, (q) => q("select public.sequence_set_status($1, $2, 'active')", [org, sequence]));
    managerRole = await makeRole("מנהל צוות בלי דיוור", "manager", ["mass_send"]);
    memberRole = await makeRole("נציג בלי דיוור", "member", ["mass_send"]);
  });

  it("without the denial a manager by role and a member with the grant read and draft", async () => {
    for (const who of [manager, sender]) {
      expect(await readsCampaigns(who)).toBeGreaterThan(0);
      expect(await readsSequences(who)).toBeGreaterThan(0);
      await newCampaign(who);
      await newSequence(who);
    }
  });

  it("a custom role that denies mass_send takes reading and drafting away, and giving it back restores them", async () => {
    await assign(manager, managerRole);
    await assign(sender, memberRole);
    try {
      for (const who of [manager, sender]) {
        expect(await readsCampaigns(who)).toBe(0);
        expect(await readsSequences(who)).toBe(0);
        expect((await pgError(newCampaign(who))).code).toBe("42501");
        expect((await pgError(newSequence(who))).code).toBe("42501");
      }
      // the RPCs judge the same rule: recipients, the estimate and enrolling are refused to the denied manager and member
      for (const who of [manager, sender]) {
        expect((await pgError(asUser(who.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, campaign, [lead]])))).code).toBe("42501");
        expect((await pgError(asUser(who.id, (q) => q("select public.campaign_estimate($1, $2)", [org, campaign])))).code).toBe("42501");
        expect((await pgError(asUser(who.id, (q) => q("select public.sequence_enroll($1, $2, $3::uuid[], null)", [org, sequence, [lead]])))).code).toBe("42501");
      }
      const enrolled = await asAdmin((q) => count(q, "select 1 from public.sequence_enrollments where sequence_id = $1", [sequence]));
      expect(enrolled).toBe(0);
      // the grant itself is kept; my_permissions no longer lists it
      const mine = await asUser(sender.id, async (q) => (await q<{ p: string[] }>("select public.my_permissions($1) as p", [org])).rows[0].p);
      expect(mine).not.toContain("mass_send");
    } finally {
      await assign(manager, null);
      await assign(sender, null);
    }
    expect(await readsCampaigns(manager)).toBeGreaterThan(0);
    expect(await readsCampaigns(sender)).toBeGreaterThan(0);
  });

  it("a role that denies another key leaves campaigns alone", async () => {
    const role = await makeRole("מנהל צוות בלי ייצוא", "manager", ["export"]);
    await assign(manager, role);
    try {
      expect(await readsCampaigns(manager)).toBeGreaterThan(0);
      await newCampaign(manager);
    } finally {
      await assign(manager, null);
    }
  });

  it("an admin-based role cannot deny mass_send; admins and owners keep campaigns", async () => {
    expect((await pgError(makeRole("מנהל בלי דיוור", "admin", ["mass_send"]))).hint).toBe("custom_role:admin_denied");
    expect(await readsCampaigns(admin)).toBeGreaterThan(0);
    expect(await readsCampaigns(owner)).toBeGreaterThan(0);
    await newCampaign(admin);
  });

  it("the check refuses an unknown key, and an outsider learns nothing", async () => {
    expect((await pgError(makeRole("מפתח לא קיים", "member", ["no_such_key"]))).code).toBe("23514");
    expect(await readsCampaigns(outsider)).toBe(0);
    const changed = await asUser(outsider.id, async (q) => (await q("update public.custom_roles set denied = '{}' where id = $1 returning id", [memberRole])).rowCount);
    expect(changed).toBe(0);
    const left = await asAdmin(async (q) => (await q<{ d: string[] }>("select denied as d from public.custom_roles where id = $1", [memberRole])).rows[0].d);
    expect(left).toEqual(["mass_send"]);
    const outsiderSees = await asUser(outsider.id, (q) => count(q, "select 1 from public.custom_roles where organization_id = $1", [org]));
    expect(outsiderSees).toBe(0);
  });
});
