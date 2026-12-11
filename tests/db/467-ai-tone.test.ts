import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

/** AI-04 (open question 698, (א) meanwhile): the tone of AI message drafts on public.ai_settings. */
describe("AI draft tone (AI-04)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let outsider: { id: string };
  let org: string;
  let otherOrg: string;

  const tone = (o: string) =>
    asAdmin(async (q) => (await q<{ t: string | null }>("select tone as t from public.ai_settings where organization_id = $1", [o])).rows[0]?.t ?? null);

  beforeAll(async () => {
    owner = await createUser("tone-owner");
    outsider = await createUser("tone-outsider");
    org = await createOrg(owner.id);
    otherOrg = await createOrg(outsider.id);
    admin = await addMember(org, owner.id, "admin", "tone-admin");
    member = await addMember(org, owner.id, "member", "tone-member");
    viewer = await addMember(org, owner.id, "viewer", "tone-viewer");
  });

  it("an admin sets the tone with the row (AI still off); only the closed list is taken", async () => {
    await asUser(admin.id, (q) => q("insert into public.ai_settings (organization_id, tone) values ($1, 'friendly')", [org]));
    expect(await tone(org)).toBe("friendly");
    const bad = await pgError(asUser(owner.id, (q) => q("update public.ai_settings set tone = 'angry' where organization_id = $1", [org])));
    expect(bad.code).toBe("23514");
    await asUser(owner.id, (q) => q("update public.ai_settings set tone = 'brief' where organization_id = $1", [org]));
    expect(await tone(org)).toBe("brief");
    await asUser(owner.id, (q) => q("update public.ai_settings set tone = null where organization_id = $1", [org]));
    expect(await tone(org)).toBeNull();
  });

  it("members, viewers and outsiders read it at most, and never change it", async () => {
    await asUser(owner.id, (q) => q("update public.ai_settings set tone = 'formal' where organization_id = $1", [org]));
    for (const u of [member, viewer]) {
      expect(await asUser(u.id, async (q) => (await q<{ t: string }>("select tone as t from public.ai_settings where organization_id = $1", [org])).rows[0].t)).toBe("formal");
      expect(await asUser(u.id, async (q) => (await q("update public.ai_settings set tone = 'brief' where organization_id = $1", [org])).rowCount)).toBe(0);
    }
    expect(await asUser(outsider.id, async (q) => (await q("select 1 from public.ai_settings where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("update public.ai_settings set tone = 'brief' where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.ai_settings (organization_id, tone) values ($1, 'brief')", [org])))).code).toBe("42501");
    expect(await tone(org)).toBe("formal");
    // the outsider's own business is untouched
    expect(await tone(otherOrg)).toBeNull();
  });

  it("the tone is audited like the switch", async () => {
    const n = await asAdmin(async (q) =>
      Number((await q<{ n: string }>("select count(*) as n from public.audit_log where organization_id = $1 and entity_type = 'ai_settings'", [org])).rows[0].n),
    );
    expect(n).toBeGreaterThanOrEqual(4);
  });
});
