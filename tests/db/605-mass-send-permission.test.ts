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
 * PRM-01: the personal key `mass_send` is built. A manager or member holding it does what campaigns and sequences let a
 * manager do (read, draft, prepare recipients, enroll records they read); approving a campaign and starting a sequence stay
 * with owners and admins; the key needs the `granular_permissions` capability and a writable business.
 */
describe("mass_send permission (PRM-01)", () => {
  let owner: U, sender: U, member: U, viewer: U;
  let org: string;
  let segment: string, tpl: string, mine: string, owners: string;

  const grant = (user: string, keys: string[]) => asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, user, keys]));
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

  beforeAll(async () => {
    owner = await createUser("ms-owner");
    org = await createOrg(owner.id, "עסק השליחה");
    sender = await addMember(org, owner.id, "member", "ms-sender");
    member = await addMember(org, owner.id, "member", "ms-member");
    viewer = await addMember(org, owner.id, "viewer", "ms-viewer");
    await allow(org, { segments: true, campaigns: true, granular_permissions: true });
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    mine = await insertLead(sender.id, org, { full_name: "של השולח", email: "s@example.test", owner_id: sender.id });
    owners = await insertLead(owner.id, org, { full_name: "של הבעלים", email: "o@example.test", owner_id: owner.id });
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'כולם') returning id", [org])).rows[0].id,
    );
    for (const lead of [mine, owners]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, lead]));
    }
    tpl = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'שיווק', 'email', 'marketing', 'מבצע', 'שלום {שם פרטי}') returning id",
            [org],
          )
        ).rows[0].id,
    );
  });

  it("is a built key now", async () => {
    const built = await asAdmin(async (q) => (await q<{ k: string[] }>("select app.member_permission_built_keys() as k")).rows[0].k);
    expect(built).toContain("mass_send");
  });

  it("without the key a member neither reads nor drafts campaigns or sequences", async () => {
    await newCampaign(owner);
    expect(await readsCampaigns(member)).toBe(0);
    expect((await pgError(newCampaign(member))).code).toBe("42501");
    expect((await pgError(newSequence(member))).code).toBe("42501");
  });

  it("with the key a member drafts and prepares like a manager, never approves", async () => {
    await grant(sender.id, ["mass_send"]);
    expect(await readsCampaigns(sender)).toBeGreaterThan(0);
    const campaign = await newCampaign(sender);
    const r = await asUser(sender.id, async (q) =>
      (await q<{ r: { added: number } }>("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true) as r", [org, campaign, [mine, owners]])).rows[0].r,
    );
    // the owner's lead is not read by the sender (visibility 'own'), so only their own lead is taken
    expect(r.added).toBe(1);
    expect((await pgError(asUser(sender.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, campaign])))).code).toBe("42501");
    expect((await pgError(asUser(sender.id, (q) => q("select public.campaign_cancel($1, $2)", [org, campaign])))).code).toBe("42501");
  });

  it("with the key a member enrolls records they read in a sequence an owner started, never starts it", async () => {
    const seq = await newSequence(sender);
    expect((await pgError(asUser(sender.id, (q) => q("select public.sequence_set_status($1, $2, 'active')", [org, seq])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("select public.sequence_set_status($1, $2, 'active')", [org, seq]));
    const r = await asUser(sender.id, async (q) =>
      (await q<{ r: { added: number; skipped: number } }>("select public.sequence_enroll($1, $2, $3::uuid[], null) as r", [org, seq, [mine, owners]])).rows[0].r,
    );
    expect(r).toMatchObject({ added: 1, skipped: 1 });
  });

  it("the key counts only with the plan capability, for a writable business, and stops when taken back", async () => {
    await allow(org, { granular_permissions: false });
    expect(await readsCampaigns(sender)).toBe(0);
    expect((await pgError(newCampaign(sender))).code).toBe("42501");
    await allow(org, { granular_permissions: true });
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect(await readsCampaigns(sender)).toBeGreaterThan(0);
    expect((await pgError(newCampaign(sender))).code).toBe("42501");
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await grant(sender.id, []);
    expect(await readsCampaigns(sender)).toBe(0);
    expect((await pgError(newCampaign(sender))).code).toBe("42501");
  });

  it("a viewer cannot be given the key", async () => {
    expect((await pgError(grant(viewer.id, ["mass_send"]))).code).not.toBeUndefined();
    expect(await readsCampaigns(viewer)).toBe(0);
  });
});
