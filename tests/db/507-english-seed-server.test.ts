import { afterAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

/**
 * RVW-190 (migration _english_seed_server.sql): the English DRAFT notice templates that HEB-07 seeds when a person saves a
 * lead or contact preferring English are written as the server. Their audit entries carry no actor, while the person's own
 * save is audited with the person as before, and the person's claims are back in place after the seed.
 */
afterAll(closePool);

describe("RVW-190: English notice templates are seeded as the server", () => {
  it("a member's English contact seeds templates with no audit actor; the member's own save keeps its actor", async () => {
    const owner = await createUser("rvw190-owner");
    const org = await createOrg(owner.id, "עסק זרע אנגלית");
    const member = await addMember(org, owner.id, "member", "rvw190-member");
    // the Hebrew marked templates whose English counterparts get seeded
    await asAdmin((q) => q("select app.seed_meeting_customer_templates($1)", [org]));
    const contactId = await asUser(member.id, async (q) => {
      const r = await q<{ id: string }>(
        "insert into public.contacts (organization_id, first_name, phone) values ($1, 'Dana', '050-1907001') returning id",
        [org],
      );
      return r.rows[0].id;
    });

    const uidAfter = await asUser(member.id, async (q) => {
      const r = await q<{ id: string }>(
        "update public.contacts set preferred_locale = 'en' where organization_id = $1 and id = $2 returning id",
        [org, contactId],
      );
      expect(r.rows).toHaveLength(1);
      // the claims are put back after the seed: the rest of the person's transaction is still the person
      return (await q<{ uid: string | null }>("select auth.uid()::text as uid")).rows[0].uid;
    });
    expect(uidAfter).toBe(member.id);

    const english = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "select id from public.message_templates where organization_id = $1 and locale = 'en' and notice_kind is not null",
            [org],
          )
        ).rows,
    );
    expect(english.length).toBeGreaterThan(0);

    const audits = await asAdmin(
      async (q) =>
        (
          await q<{ entity_id: string; actor_id: string | null }>(
            "select entity_id::text, actor_id::text from public.audit_log where organization_id = $1 and entity_type = 'message_templates' and action = 'insert' and entity_id = any($2::uuid[])",
            [org, english.map((t) => t.id)],
          )
        ).rows,
    );
    expect(audits).toHaveLength(english.length);
    for (const a of audits) expect(a.actor_id).toBeNull();

    // the member's own contact update is audited with the member
    const own = await asAdmin(
      async (q) =>
        (
          await q<{ actor_id: string | null }>(
            "select actor_id::text from public.audit_log where organization_id = $1 and entity_type = 'contacts' and entity_id = $2 and action = 'update' order by created_at desc limit 1",
            [org, contactId],
          )
        ).rows,
    );
    expect(own).toHaveLength(1);
    expect(own[0].actor_id).toBe(member.id);

    // a second English save seeds nothing more
    await asUser(member.id, (q) =>
      q(
        "insert into public.contacts (organization_id, first_name, phone, preferred_locale) values ($1, 'Noa', '050-1907002', 'en')",
        [org],
      ),
    );
    const again = await asAdmin(
      async (q) =>
        (
          await q<{ n: number }>(
            "select count(*)::int as n from public.message_templates where organization_id = $1 and locale = 'en' and notice_kind is not null",
            [org],
          )
        ).rows[0].n,
    );
    expect(again).toBe(english.length);
  });
});
