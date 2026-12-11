import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

/** AI-04 (owner's answer (698) ג): the business's own voice for AI message drafts, public.ai_settings.tone_note. */
describe("AI draft business voice (AI-04, 698 ג)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let outsider: { id: string };
  let org: string;
  let otherOrg: string;

  const note = (o: string) =>
    asAdmin(async (q) => (await q<{ n: string | null }>("select tone_note as n from public.ai_settings where organization_id = $1", [o])).rows[0]?.n ?? null);

  beforeAll(async () => {
    owner = await createUser("voice-owner");
    outsider = await createUser("voice-outsider");
    org = await createOrg(owner.id);
    otherOrg = await createOrg(outsider.id);
    admin = await addMember(org, owner.id, "admin", "voice-admin");
    member = await addMember(org, owner.id, "member", "voice-member");
    viewer = await addMember(org, owner.id, "viewer", "voice-viewer");
  });

  it("clients have insert and update on the column, nothing more", async () => {
    const grants = await asAdmin(async (q) =>
      (
        await q<{ privilege_type: string }>(
          `select privilege_type from information_schema.column_privileges
            where table_schema = 'public' and table_name = 'ai_settings' and column_name = 'tone_note' and grantee = 'authenticated'
            order by privilege_type`,
        )
      ).rows.map((r) => r.privilege_type),
    );
    expect(grants).toContain("INSERT");
    expect(grants).toContain("UPDATE");
    expect(grants).not.toContain("DELETE");
    const anon = await asAdmin(async (q) =>
      (
        await q(
          `select 1 from information_schema.column_privileges
            where table_schema = 'public' and table_name = 'ai_settings' and column_name = 'tone_note' and grantee = 'anon'
              and privilege_type in ('INSERT', 'UPDATE')`,
        )
      ).rowCount,
    );
    expect(anon).toBe(0);
  });

  it("an admin writes it with the row; the owner changes and clears it", async () => {
    await asUser(admin.id, (q) => q("insert into public.ai_settings (organization_id, tone_note) values ($1, 'פונים בשם פרטי, בלי סימני קריאה')", [org]));
    expect(await note(org)).toBe("פונים בשם פרטי, בלי סימני קריאה");
    await asUser(owner.id, (q) => q("update public.ai_settings set tone_note = $2 where organization_id = $1", [org, "א".repeat(300)]));
    expect(await note(org)).toBe("א".repeat(300));
    await asUser(owner.id, (q) => q("update public.ai_settings set tone_note = null where organization_id = $1", [org]));
    expect(await note(org)).toBeNull();
  });

  it("several lines pass (710 ב); the constraint refuses empty, untrimmed, over 300 characters and other control characters", async () => {
    await asUser(owner.id, (q) => q("update public.ai_settings set tone_note = $2 where organization_id = $1", [org, "פונים בשם פרטי.\n\nחותמים: צוות הסטודיו"]));
    expect(await note(org)).toBe("פונים בשם פרטי.\n\nחותמים: צוות הסטודיו");
    await asUser(owner.id, (q) => q("update public.ai_settings set tone_note = null where organization_id = $1", [org]));
    for (const bad of ["", " רווח", "רווח ", "\nשורה", "שורה\n", "א".repeat(301), "שורה\r\nשנייה", "טאב\tכאן", `בל${String.fromCharCode(7)}`]) {
      const error = await pgError(asUser(owner.id, (q) => q("update public.ai_settings set tone_note = $2 where organization_id = $1", [org, bad])));
      expect(error.code).toBe("23514");
    }
    expect(await note(org)).toBeNull();
  });

  it("members, viewers and outsiders read it at most, and never change it", async () => {
    await asUser(owner.id, (q) => q("update public.ai_settings set tone_note = 'קצר וחם' where organization_id = $1", [org]));
    for (const u of [member, viewer]) {
      expect(await asUser(u.id, async (q) => (await q<{ n: string }>("select tone_note as n from public.ai_settings where organization_id = $1", [org])).rows[0].n)).toBe("קצר וחם");
      expect(await asUser(u.id, async (q) => (await q("update public.ai_settings set tone_note = 'אחר' where organization_id = $1", [org])).rowCount)).toBe(0);
    }
    expect(await asUser(outsider.id, async (q) => (await q("select 1 from public.ai_settings where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("update public.ai_settings set tone_note = 'אחר' where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.ai_settings (organization_id, tone_note) values ($1, 'אחר')", [org])))).code).toBe("42501");
    expect(await note(org)).toBe("קצר וחם");
    expect(await note(otherOrg)).toBeNull();
  });

  it("a change of the voice is audited", async () => {
    const n = await asAdmin(async (q) =>
      Number(
        (
          await q<{ n: string }>(
            "select count(*) as n from public.audit_log where organization_id = $1 and entity_type = 'ai_settings' and changes ? 'tone_note'",
            [org],
          )
        ).rows[0].n,
      ),
    );
    expect(n).toBeGreaterThanOrEqual(3);
  });
});
