import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own (as 242, 244)
const KEY = "test-consent-key";
const setKey = (value: string | null) =>
  asAdmin((q) =>
    value === null
      ? q("update app.settings set value = '' where key = 'consent_hash_key'")
      : q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [value]),
  );
beforeAll(() => setKey(KEY));
const staffIds: string[] = [];
afterAll(async () => {
  await setKey(KEY);
  await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1)", [staffIds]));
  await closePool();
});

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * CNS-12 (owner 1140 א): the internal "אל תתקשר" mark of a lead's or contact's phone is the CNS-06 blocklist, channel
 * 'phone'. Whoever may edit the record marks it; owners and admins unmark; readers learn it per record only.
 */
describe("do-not-call mark (CNS-12)", () => {
  let owner: U, admin: U, member: U, member2: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let ownLead: string, othersLead: string, noPhone: string, contact: string, foreignLead: string;

  const mark = (who: U, kind: string, id: string, reason = "person_request", inOrg = org) =>
    asUser(who.id, async (q) => (await q<{ r: Row }>("select public.do_not_call_mark($1, $2, $3, $4) as r", [inOrg, kind, id, reason])).rows[0].r);
  const unmark = (who: U, kind: string, id: string, reason = "added_by_mistake") =>
    asUser(who.id, async (q) => (await q<{ r: Row }>("select public.do_not_call_unmark($1, $2, $3, $4) as r", [org, kind, id, reason])).rows[0].r);
  const marked = (who: U, kind: string, ids: string[], inOrg = org) =>
    asUser(who.id, async (q) =>
      (await q<{ id: string }>("select id from public.do_not_call_records($1, $2, $3::uuid[]) as id", [inOrg, kind, ids])).rows.map((r) => r.id).sort(),
    );
  const suppressed = (phone: string) =>
    asAdmin(async (q) => (await q<{ s: boolean }>("select app.consent_suppressed($1, 'phone', $2) as s", [org, phone])).rows[0].s);

  beforeAll(async () => {
    owner = await createUser("dnc-owner");
    org = await createOrg(owner.id, "עסק אל תתקשר");
    admin = await addMember(org, owner.id, "admin", "dnc-admin");
    member = await addMember(org, owner.id, "member", "dnc-member");
    member2 = await addMember(org, owner.id, "member", "dnc-member2");
    viewer = await addMember(org, owner.id, "viewer", "dnc-viewer");
    outsider = await createUser("dnc-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    ownLead = await insertLead(member.id, org, { full_name: "ליד של חבר", phone: "050-7200001" });
    othersLead = await insertLead(member2.id, org, { full_name: "ליד של חבר אחר", phone: "050-7200002" });
    noPhone = await insertLead(member.id, org, { full_name: "בלי טלפון" });
    contact = await asUser(member.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, phone) values ($1, 'איש קשר', '050-7200003') returning id",
          [org],
        )
      ).rows[0].id,
    );
    foreignLead = await insertLead(outsider.id, otherOrg, { full_name: "ליד זר", phone: "050-7200001" });
  });

  it("whoever may edit the record marks its phone; the entry is a hash on channel 'phone'", async () => {
    expect(await mark(member, "lead", ownLead)).toEqual({ status: "marked" });
    expect(await mark(member, "lead", ownLead)).toEqual({ status: "exists" });
    const rows = await asAdmin(
      async (q) =>
        (
          await q<Row>(
            "select kind, channel, reason, added_by, address_hash is not null as hashed from public.consent_blocklist where organization_id = $1",
            [org],
          )
        ).rows,
    );
    expect(rows).toEqual([{ kind: "phone", channel: "phone", reason: "person_request", added_by: member.id, hashed: true }]);
    expect(await asAdmin((q) => count(q, "select 1 from app.consent_blocklist_pending where organization_id = $1", [org]))).toBe(0);
    expect(await suppressed("+972507200001")).toBe(true);
    // the record's audit entry names no number
    const audit = await asAdmin(
      async (q) =>
        (
          await q<Row>("select entity_type, changes from public.audit_log where organization_id = $1 and action = 'do_not_call_mark'", [org])
        ).rows,
    );
    expect(audit).toEqual([{ entity_type: "leads", changes: { reason: "person_request" } }]);
    // the contact's phone too
    expect(await mark(member, "contact", contact, "complaint")).toEqual({ status: "marked" });
  });

  it("someone who may not edit the record, a viewer, an outsider or another business's id is refused", async () => {
    for (const who of [member2, viewer, outsider]) {
      expect((await pgError(mark(who, "lead", ownLead))).code, who.email).toBe("42501");
    }
    expect((await pgError(mark(member, "lead", othersLead))).code).toBe("42501");
    expect((await pgError(mark(member, "lead", foreignLead))).code).toBe("42501");
    expect((await pgError(mark(member, "deal", ownLead))).code).toBe("42501");
    expect((await pgError(mark(member, "lead", noPhone))).hint).toBe("do_not_call:no_phone");
    expect((await pgError(mark(member2, "lead", othersLead, "sms_reply"))).hint).toBe("consent_blocklist:reason");
  });

  it("readers learn the mark per record they read, nothing else", async () => {
    expect(await marked(member, "lead", [ownLead, othersLead, noPhone, foreignLead])).toEqual([ownLead]);
    expect(await marked(viewer, "lead", [ownLead, othersLead])).toEqual([ownLead]);
    expect(await marked(member, "contact", [contact])).toEqual([contact]);
    expect(await marked(outsider, "lead", [ownLead], org)).toEqual([]);
    // the other business's lead with the same number is not marked there
    expect(await marked(outsider, "lead", [foreignLead], otherOrg)).toEqual([]);
    // a lead typed with the same number elsewhere in the business is marked (the mark is the number's)
    const twin = await insertLead(member2.id, org, { full_name: "אותו מספר", phone: "+972507200001" });
    expect(await marked(member2, "lead", [twin])).toEqual([twin]);
    const many = Array.from({ length: 201 }, () => ownLead);
    expect((await pgError(marked(member, "lead", many))).hint).toBe("do_not_call:too_many");
  });

  it("an 'all' channel entry of the owners' list counts as marked", async () => {
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'all', array['050-7200002'], 'legal')", [org]));
    expect(await marked(member2, "lead", [othersLead])).toEqual([othersLead]);
    expect(await mark(member2, "lead", othersLead)).toEqual({ status: "exists" });
    // unmarking removes only 'phone' entries and says the number is still covered
    expect(await unmark(admin, "lead", othersLead)).toEqual({ removed: 0, still_listed: true });
  });

  it("only owners and admins unmark; the entry is kept as removed", async () => {
    for (const who of [member, member2, viewer, outsider]) {
      expect((await pgError(unmark(who, "lead", ownLead))).code, who.email).toBe("42501");
    }
    expect((await pgError(unmark(admin, "lead", ownLead, "resubscribed"))).hint).toBe("consent_blocklist:removed_reason");
    expect(await unmark(admin, "lead", ownLead)).toEqual({ removed: 1, still_listed: false });
    expect(await marked(member, "lead", [ownLead])).toEqual([]);
    expect(await suppressed("+972507200001")).toBe(false);
    expect(
      await asAdmin((q) =>
        count(q, "select 1 from public.consent_blocklist where organization_id = $1 and channel = 'phone' and removed_reason = 'added_by_mistake'", [org]),
      ),
    ).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'do_not_call_unmark'", [org]))).toBe(1);
    expect(await unmark(owner, "lead", ownLead)).toEqual({ removed: 0, still_listed: false });
  });

  it("without the key the number waits in the pending table and still counts", async () => {
    await setKey(null);
    try {
      expect(await mark(member, "lead", ownLead)).toEqual({ status: "marked" });
      expect(await asAdmin((q) => count(q, "select 1 from app.consent_blocklist_pending where organization_id = $1 and value = '+972507200001'", [org]))).toBe(1);
      expect(await marked(member, "lead", [ownLead])).toEqual([ownLead]);
      expect(await unmark(owner, "lead", ownLead)).toEqual({ removed: 1, still_listed: false });
    } finally {
      await setKey(KEY);
    }
  });

  it("a lead offered to take (SPD-01) is answered through the offered-lead rule, not RLS", async () => {
    const free = await insertLead(owner.id, org, { full_name: "ליד בלי אחראי", phone: "050-7200009" });
    expect(await mark(owner, "lead", free)).toEqual({ status: "marked" });
    await asAdmin(async (q) => {
      await q("update public.leads set owner_id = null where id = $1", [free]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
    });
    try {
      // member2 does not read it under RLS now, but it is offered to them to take
      expect(await asUser(member2.id, (q) => count(q, "select 1 from public.leads where id = $1", [free]))).toBe(0);
      expect(await marked(member2, "lead", [free])).toEqual([free]);
      // a viewer is never offered a lead
      expect(await marked(viewer, "lead", [free])).toEqual([]);
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("a custom role without lead edit (PRM-03) and a support session cannot mark", async () => {
    const lead = await insertLead(member.id, org, { full_name: "ליד לתפקיד", phone: "050-7200010" });
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true}' where organization_id = $1", [org]),
    );
    const role = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'בלי עריכה', 'member', $2) returning id",
          [org, JSON.stringify({ lead: { view: "own", edit: "none" } })],
        )
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, member.id, role]));
    try {
      expect((await pgError(mark(member, "lead", lead))).code).toBe("42501");
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, member.id]));
    }
    expect(await mark(member, "lead", lead)).toEqual({ status: "marked" });

    const support = await createUser("dnc-support");
    staffIds.push(support.id);
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]);
      await q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [org]);
    });
    await asMfaUser(support.id, (q) => q("select public.platform_open_support($1)", [org]));
    try {
      const other = await insertLead(owner.id, org, { full_name: "ליד לתמיכה", phone: "050-7200011" });
      expect((await pgError(asMfaUser(support.id, (q) => q("select public.do_not_call_mark($1, 'lead', $2)", [org, other])))).code).toBe("42501");
      expect((await pgError(asMfaUser(support.id, (q) => q("select public.do_not_call_unmark($1, 'lead', $2, 'other')", [org, lead])))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.support_access_grants set revoked_at = now() where organization_id = $1", [org]));
    }
  });

  it("a contact's further phones are judged by their own row, under the reader's rights", async () => {
    const channel = await asUser(member.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.contact_channels (organization_id, contact_id, kind, label, value) values ($1, $2, 'phone', 'mobile', '050-7200012') returning id",
          [org, contact],
        )
      ).rows[0].id,
    );
    const channels = (who: U) =>
      asUser(who.id, async (q) => (await q<{ id: string }>("select id from public.do_not_call_channels($1, $2) as id", [org, contact])).rows.map((r) => r.id));
    expect(await channels(member)).toEqual([]);
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'phone', array['050-7200012'], 'person_request')", [org]));
    expect(await channels(member)).toEqual([channel]);
    expect(await channels(outsider)).toEqual([]);
  });

  it("at most 100 marks an hour per person in a business", async () => {
    const busy = await addMember(org, owner.id, "member", "dnc-busy");
    await asAdmin((q) =>
      q(
        `insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
         select $1, $2, 'do_not_call_mark', 'leads', gen_random_uuid(), '{"reason": "other"}'::jsonb from generate_series(1, 100)`,
        [org, busy.id],
      ),
    );
    const lead = await insertLead(busy.id, org, { full_name: "ליד עמוס", phone: "050-7200013" });
    expect((await pgError(mark(busy, "lead", lead))).hint).toBe("do_not_call:rate");
    // someone else is not held back
    expect(await mark(owner, "lead", lead)).toEqual({ status: "marked" });
  });

  it("no audit entry of the business holds a phone number", async () => {
    const hits = await asAdmin((q) =>
      count(q, "select 1 from public.audit_log where organization_id = $1 and action in ('do_not_call_mark', 'do_not_call_unmark', 'consent_blocklist_add', 'consent_blocklist_remove') and changes::text ~ '72000|7200[0-9]{2}|\\+972'", [org]),
    );
    expect(hits).toBe(0);
    const any = await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action like 'do_not_call%'", [org]));
    expect(any).toBeGreaterThan(0);
  });

  it("a record in the bin is not marked", async () => {
    await asUser(owner.id, (q) => q("update public.leads set deleted_at = now() where organization_id = $1 and id = $2", [org, noPhone]));
    expect((await pgError(mark(owner, "lead", noPhone))).code).toBe("42501");
  });
});
