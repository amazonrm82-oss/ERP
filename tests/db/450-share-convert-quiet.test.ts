import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, defaultLeadStatus, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

/**
 * ANS-643 (owner (643) ב, migration _share_convert_quiet.sql): a converted lead's shares are copied onto the new contact
 * and deal quietly (no record_shared notice), and each copy's audit entry names the conversion; a person's share still
 * notifies.
 */
describe("ANS-643: shares copied by a conversion are quiet and logged", () => {
  let owner: U, m1: U, m2: U, m3: U;
  let org: string, lead: string;

  beforeAll(async () => {
    owner = await createUser("a643-owner");
    org = await createOrg(owner.id, "עסק שיתוף בהמרה");
    m1 = await addMember(org, owner.id, "member", "a643-m1");
    m2 = await addMember(org, owner.id, "member", "a643-m2");
    m3 = await addMember(org, owner.id, "member", "a643-m3");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"record_sharing\": true}'::jsonb where organization_id = $1", [org]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
    });
    const status = await defaultLeadStatus(org);
    lead = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד לשיתוף', $3) returning id", [org, status, m2.id])).id);
  });

  const notices = (user: U, entity: string) =>
    asAdmin(async (q) =>
      (await one<{ c: number }>(q, "select count(*)::int as c from public.notifications where organization_id = $1 and user_id = $2 and type = 'record_shared' and entity_id = $3", [org, user.id, entity])).c,
    );

  it("copies on conversion send no bell notice, and their audit entries name the conversion", async () => {
    await asMfaUser(owner.id, (q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'edit')", [org, lead, m1.id]));
    // the lead's own share told m1 (a person's share)
    expect(await notices(m1, lead)).toBe(1);
    const made = await asUser(owner.id, async (q) => (await one<{ r: { contact_id: string; deal_id: string } }>(q, "select public.convert_lead($1) as r", [lead])).r);
    const copies = await asAdmin(async (q) =>
      (
        await q<{ id: string }>("select id from public.record_shares where organization_id = $1 and user_id = $2 and (contact_id = $3 or deal_id = $4)", [
          org,
          m1.id,
          made.contact_id,
          made.deal_id,
        ])
      ).rows,
    );
    expect(copies).toHaveLength(2);
    // quiet
    expect(await notices(m1, made.contact_id)).toBe(0);
    expect(await notices(m1, made.deal_id)).toBe(0);
    // logged: one insert entry per copy, by the converter, naming the lead
    const entries = await asAdmin(async (q) =>
      (
        await q<{ actor_id: string; changes: { conversion?: { lead_id: string } } }>(
          "select actor_id, changes from public.audit_log where organization_id = $1 and entity_type = 'record_shares' and action = 'insert' and entity_id = any($2::uuid[])",
          [org, copies.map((c) => c.id)],
        )
      ).rows,
    );
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry.actor_id).toBe(owner.id);
      expect(entry.changes.conversion).toEqual({ lead_id: lead });
    }
    // the setting does not outlive the copy: a person's share of the new contact in the same transaction still notifies
    await asMfaUser(owner.id, async (q) => {
      await q("select set_config('app.share_convert_copy', $1, true)", [made.contact_id]);
      await q("insert into public.record_shares (organization_id, contact_id, user_id, level) values ($1, $2, $3, 'view')", [org, made.contact_id, m3.id]);
    });
    expect(await notices(m3, made.contact_id)).toBe(1);
  });
});
