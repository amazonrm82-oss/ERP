import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

/** AIX-05 (owner's answer 1141 ב): the business's own knowledge for AI reply drafts, public.ai_settings.knowledge_text. */
describe("AI reply draft knowledge (AIX-05, 1141 ב)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let outsider: { id: string };
  let org: string;
  let otherOrg: string;

  const note = (o: string) =>
    asAdmin(async (q) => (await q<{ n: string | null }>("select knowledge_text as n from public.ai_settings where organization_id = $1", [o])).rows[0]?.n ?? null);

  beforeAll(async () => {
    owner = await createUser("knowledge-owner");
    outsider = await createUser("knowledge-outsider");
    org = await createOrg(owner.id);
    otherOrg = await createOrg(outsider.id);
    admin = await addMember(org, owner.id, "admin", "knowledge-admin");
    member = await addMember(org, owner.id, "member", "knowledge-member");
    viewer = await addMember(org, owner.id, "viewer", "knowledge-viewer");
  });

  it("clients have insert and update on the column, nothing more", async () => {
    const grants = await asAdmin(async (q) =>
      (
        await q<{ privilege_type: string }>(
          `select privilege_type from information_schema.column_privileges
            where table_schema = 'public' and table_name = 'ai_settings' and column_name = 'knowledge_text' and grantee = 'authenticated'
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
            where table_schema = 'public' and table_name = 'ai_settings' and column_name = 'knowledge_text' and grantee = 'anon'
              and privilege_type in ('INSERT', 'UPDATE')`,
        )
      ).rowCount,
    );
    expect(anon).toBe(0);
  });

  it("an admin writes it with the row; the owner changes and clears it", async () => {
    await asUser(admin.id, (q) => q("insert into public.ai_settings (organization_id, knowledge_text) values ($1, 'שעות פתיחה: 9-18')", [org]));
    expect(await note(org)).toBe("שעות פתיחה: 9-18");
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = $2 where organization_id = $1", [org, "א".repeat(2000)]));
    expect(await note(org)).toBe("א".repeat(2000));
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = null where organization_id = $1", [org]));
    expect(await note(org)).toBeNull();
  });

  it("several lines pass; the constraint refuses empty, untrimmed, over 2,000 characters, other control and bidi characters", async () => {
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = $2 where organization_id = $1", [org, "שעות: 9-18.\n\nחניה: מאחורי הבניין"]));
    expect(await note(org)).toBe("שעות: 9-18.\n\nחניה: מאחורי הבניין");
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = null where organization_id = $1", [org]));
    for (const bad of ["", " רווח", "רווח ", "\nשורה", "שורה\n", "א".repeat(2001), "שורה\r\nשנייה", "טאב\tכאן", `בל${String.fromCharCode(7)}`, "שעות\u202E 9", "א\u200Fב", "א\u2066ב", "\uFEFFשעות"]) {
      const error = await pgError(asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = $2 where organization_id = $1", [org, bad])));
      expect(error.code).toBe("23514");
    }
    expect(await note(org)).toBeNull();
  });

  it("the shared fixture: the database refuses each raw text and takes what cleanKnowledgeText() stores", async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, "..", "unit", "fixtures", "ai-knowledge-text.json"), "utf8")) as { cases: Array<{ raw: string; stored: string }> };
    for (const c of fixture.cases) {
      const error = await pgError(asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = $2 where organization_id = $1", [org, c.raw])));
      expect(error.code, JSON.stringify(c.raw)).toBe("23514");
      await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = $2 where organization_id = $1", [org, c.stored]));
      expect(await note(org)).toBe(c.stored);
    }
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = null where organization_id = $1", [org]));
  });

  it("members, viewers and outsiders read it at most, and never change it", async () => {
    await asUser(owner.id, (q) => q("update public.ai_settings set knowledge_text = 'קצר וחם' where organization_id = $1", [org]));
    for (const u of [member, viewer]) {
      expect(await asUser(u.id, async (q) => (await q<{ n: string }>("select knowledge_text as n from public.ai_settings where organization_id = $1", [org])).rows[0].n)).toBe("קצר וחם");
      expect(await asUser(u.id, async (q) => (await q("update public.ai_settings set knowledge_text = 'אחר' where organization_id = $1", [org])).rowCount)).toBe(0);
    }
    expect(await asUser(outsider.id, async (q) => (await q("select 1 from public.ai_settings where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("update public.ai_settings set knowledge_text = 'אחר' where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.ai_settings (organization_id, knowledge_text) values ($1, 'אחר')", [org])))).code).toBe("42501");
    expect(await note(org)).toBe("קצר וחם");
    expect(await note(otherOrg)).toBeNull();
  });

  it("a change of the knowledge is audited", async () => {
    const n = await asAdmin(async (q) =>
      Number(
        (
          await q<{ n: string }>(
            "select count(*) as n from public.audit_log where organization_id = $1 and entity_type = 'ai_settings' and changes ? 'knowledge_text'",
            [org],
          )
        ).rows[0].n,
      ),
    );
    expect(n).toBeGreaterThanOrEqual(3);
  });
});

describe("reply_draft, report_question and merge_suggest weigh 1 credit each (AIX-05, AI-08)", () => {
  it("app.ai_action_credits() holds them", async () => {
    const table = await asAdmin(async (q) => (await q<{ t: Record<string, number> }>("select app.ai_action_credits() as t")).rows[0].t);
    expect(table.reply_draft).toBe(1);
    expect(table.report_question).toBe(1);
    expect(table.merge_suggest).toBe(1);
  });
});
