import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

/**
 * MSG-07 (lead's choices): the conversation inbox's state per lead or contact. The server makes and keeps it from
 * public.messages; people read it by the record's read rule and change only the assignee and the status; the assignee must
 * be an active non-viewer who reads the record; an inbound message reopens a closed or waiting conversation; conversion and
 * merge fold the state into the surviving record; a change of assignee or status is audited.
 */
describe("conversation inbox (MSG-07)", () => {
  let owner: U, admin: U, member: U, other: U, viewer: U;
  let org: string;

  const message = (lead: string | null, contact: string | null, channel: string, direction: "inbound" | "outbound", at = "now()") =>
    asAdmin((q) =>
      q(
        `insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, occurred_at)
         values ($1, $2, $3, $4, $5, case when $5 = 'inbound' then 'received' else 'sent' end, ${at})`,
        [org, lead, contact, channel, direction],
      ),
    );
  const stateOf = (where: string, id: string) =>
    asAdmin(async (q) => (await q<Row>(`select * from public.conversation_states where organization_id = $1 and ${where} = $2`, [org, id])).rows);

  beforeAll(async () => {
    owner = await createUser("inbox-owner");
    org = await createOrg(owner.id, "עסק תיבת השיחות");
    admin = await addMember(org, owner.id, "admin", "inbox-admin");
    member = await addMember(org, owner.id, "member", "inbox-member");
    other = await addMember(org, owner.id, "member", "inbox-other");
    viewer = await addMember(org, owner.id, "viewer", "inbox-viewer");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
  });

  it("the server makes one state per record from its messages, with the channels and the last message", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "sms", "outbound", "now() - interval '2 hours'");
    await message(lead, null, "whatsapp", "inbound", "now() - interval '1 hour'");
    await message(lead, null, "sms", "outbound", "now() - interval '3 hours'");
    const rows = await stateOf("lead_id", lead);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "open", assigned_to: null, last_direction: "inbound" });
    expect([...(rows[0].channels as string[])].sort()).toEqual(["sms", "whatsapp"]);
  });

  it("is read by whoever reads the record; written only by assignee and status, by a writer who reads it", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "email", "inbound");
    const seen = (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.conversation_states where lead_id = $1", [lead]));
    expect(await seen(member)).toBe(1);
    expect(await seen(owner)).toBe(1);
    expect(await seen(other)).toBe(0);

    // no insert or delete grant; the server's columns are not the person's
    expect((await pgError(asUser(member.id, (q) => q("insert into public.conversation_states (organization_id, lead_id) values ($1, $2)", [org, lead])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.conversation_states where lead_id = $1", [lead])))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("update public.conversation_states set last_message_at = now() where lead_id = $1", [lead])))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("update public.conversation_states set channels = '{}' where lead_id = $1", [lead])))).code).toBe("42501");

    // the status: a writer who reads it; nothing for one who does not read it, nor for a viewer
    const setStatus = (u: U, s: string) => asUser(u.id, async (q) => (await q("update public.conversation_states set status = $2 where lead_id = $1", [lead, s])).rowCount);
    expect(await setStatus(other, "closed")).toBe(0);
    expect(await setStatus(viewer, "closed")).toBe(0);
    expect(await setStatus(member, "waiting")).toBe(1);
    const row = (await stateOf("lead_id", lead))[0];
    expect(row).toMatchObject({ status: "waiting", updated_by: member.id });
    expect(row.status_changed_at).not.toBeNull();
    expect((await pgError(setStatus(member, "snoozed"))).code).toBe("23514");

    // audited (a change of the status)
    const audited = await asAdmin((q) =>
      count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'conversation_states' and entity_id = $2", [org, row.id]),
    );
    expect(audited).toBeGreaterThan(0);
  });

  it("the assignee: an active non-viewer member who reads the record", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "sms", "inbound");
    const assign = (by: U, to: string | null) =>
      asUser(by.id, async (q) => (await q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [lead, to])).rowCount);
    expect(await pgError(assign(member, viewer.id))).toMatchObject({ code: "P0001", hint: "conversation:assignee" });
    expect(await pgError(assign(member, other.id))).toMatchObject({ code: "P0001", hint: "conversation:assignee" });
    expect(await pgError(assign(member, "00000000-0000-0000-0000-000000000001"))).toMatchObject({ code: "P0001", hint: "conversation:assignee" });
    expect(await assign(member, admin.id)).toBe(1);
    expect(await assign(member, member.id)).toBe(1);
    expect(await assign(owner, null)).toBe(1);

    // a live share makes the other member eligible (written as the server: the share's plan key is not the point here)
    await asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, lead, other.id]));
    expect(await assign(member, other.id)).toBe(1);
  });

  it("an inbound message reopens a closed or waiting conversation; a failed outbound one does not", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "sms", "outbound");
    await asUser(member.id, (q) => q("update public.conversation_states set status = 'closed' where lead_id = $1", [lead]));
    // RVW-209 ד: only an outbound message that went out reopens (test 512); a failed one leaves it closed
    await asAdmin((q) =>
      q(
        `insert into public.messages (organization_id, lead_id, channel, direction, status, occurred_at)
         values ($1, $2, 'sms', 'outbound', 'failed', now())`,
        [org, lead],
      ),
    );
    expect((await stateOf("lead_id", lead))[0].status).toBe("closed");
    await message(lead, null, "whatsapp", "inbound");
    expect((await stateOf("lead_id", lead))[0]).toMatchObject({ status: "open", last_direction: "inbound" });
    await asUser(member.id, (q) => q("update public.conversation_states set status = 'waiting' where lead_id = $1", [lead]));
    await message(lead, null, "email", "inbound");
    const reopened = (await stateOf("lead_id", lead))[0];
    expect(reopened.status).toBe("open");
    // the server's reopen is not audited (a person's changes are: closed, then waiting)
    const entries = await asAdmin((q) =>
      count(q, "select 1 from public.audit_log where entity_type = 'conversation_states' and entity_id = $1", [reopened.id]),
    );
    expect(entries).toBe(2);
  });

  it("a conversion carries the lead's state to its contact; the lead's row stays and is no longer listed", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id, phone: "0501234999" });
    await message(lead, null, "whatsapp", "inbound");
    await asUser(member.id, (q) => q("update public.conversation_states set assigned_to = $2, status = 'waiting' where lead_id = $1", [lead, member.id]));
    const contact = await asUser(member.id, async (q) =>
      (await q<{ r: { contact_id: string } }>("select public.convert_lead($1) as r", [lead])).rows[0].r.contact_id,
    );
    expect((await stateOf("contact_id", contact))[0]).toMatchObject({ assigned_to: member.id, status: "waiting" });
    const listed = (u: U, where: string, id: string) =>
      asUser(u.id, (q) => count(q, `select 1 from public.conversation_states s where ${where} = $1 and public.conversation_listed(s)`, [id]));
    expect(await listed(member, "lead_id", lead)).toBe(0);
    expect(await listed(member, "contact_id", contact)).toBe(1);
    // the contact's own messages keep folding into the same state
    await message(null, contact, "sms", "inbound");
    const rows = await stateOf("contact_id", contact);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("open");
  });

  it("a conversion into a contact that already has a state merges into it, also while a message for it is being written", async () => {
    // sequential: the contact keeps its own status and assignee, takes the lead's channels
    const contact = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח קיים', $2) returning id", [org, member.id])).rows[0].id,
    );
    await message(null, contact, "email", "outbound");
    await asUser(owner.id, (q) => q("update public.conversation_states set status = 'closed', assigned_to = $2 where contact_id = $1", [contact, admin.id]));
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "whatsapp", "outbound");
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, contact]));
    const rows = await stateOf("contact_id", contact);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "closed", assigned_to: admin.id });
    expect([...(rows[0].channels as string[])].sort()).toEqual(["email", "whatsapp"]);

    // concurrent: a message for a fresh contact is being written (its state row not committed) while a lead converts into
    // it; the conversion waits for the message, then merges (no unique violation, nothing fails)
    const contact2 = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח במקביל', $2) returning id", [org, member.id])).rows[0].id,
    );
    const lead2 = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead2, null, "sms", "inbound");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const writer = asAdmin(async (q) => {
      await q("insert into public.messages (organization_id, contact_id, channel, direction, status) values ($1, $2, 'email', 'inbound', 'received')", [org, contact2]);
      started();
      await gate;
    });
    await begun;
    const converter = asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead2, contact2]));
    await new Promise((r) => setTimeout(r, 300));
    release();
    await Promise.all([writer, converter]);
    const rows2 = await stateOf("contact_id", contact2);
    expect(rows2).toHaveLength(1);
    expect([...(rows2[0].channels as string[])].sort()).toEqual(["email", "sms"]);
  });

  it("a merge waits for a message being written on the duplicate, then folds it; nothing fails", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "כפיל במקביל א" });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל במקביל ב" });
    await message(dup, null, "sms", "outbound", "now() - interval '1 hour'");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const writer = asAdmin(async (q) => {
      await q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'whatsapp', 'inbound', 'received')", [org, dup]);
      started();
      await gate;
    });
    await begun;
    const merger = asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
    await new Promise((r) => setTimeout(r, 300));
    release();
    await Promise.all([writer, merger]);
    const rows = await stateOf("lead_id", keep);
    expect(rows).toHaveLength(1);
    expect([...(rows[0].channels as string[])].sort()).toEqual(["sms", "whatsapp"]);
    expect(rows[0].last_direction).toBe("inbound");
  });

  it("a merge folds the duplicate's state into the kept record's", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "כפיל א" });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל ב" });
    await message(keep, null, "sms", "outbound", "now() - interval '1 day'");
    await message(dup, null, "whatsapp", "inbound");
    await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [dup, admin.id]));
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
    const rows = await stateOf("lead_id", keep);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assigned_to: admin.id, last_direction: "inbound" });
    expect([...(rows[0].channels as string[])].sort()).toEqual(["sms", "whatsapp"]);
    expect(await stateOf("lead_id", dup)).toHaveLength(0);

    // a duplicate whose kept record has no state: its row moves
    const keep2 = await insertLead(owner.id, org, { full_name: "כפיל ג" });
    const dup2 = await insertLead(owner.id, org, { full_name: "כפיל ד" });
    await message(dup2, null, "email", "inbound");
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep2, dup2]));
    expect(await stateOf("lead_id", keep2)).toHaveLength(1);
  });

  it("a business sees nothing of another's conversations", async () => {
    const outsider = await createUser("inbox-outsider");
    const otherOrg = await createOrg(outsider.id, "עסק זר");
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.conversation_states where organization_id = $1", [org]))).toBe(0);
    const theirs = await insertLead(outsider.id, otherOrg);
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'sms', 'inbound', 'received')", [otherOrg, theirs]),
    );
    // an owner of org may not assign org's member to another business's conversation (RLS first: nothing to update)
    expect(await asUser(owner.id, async (q) => (await q("update public.conversation_states set status = 'closed' where lead_id = $1", [theirs])).rowCount)).toBe(0);
  });
  it("a binned record's conversation is not listed", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "sms", "inbound");
    const listed = () => asUser(owner.id, (q) => count(q, "select 1 from public.conversation_states s where lead_id = $1 and public.conversation_listed(s)", [lead]));
    expect(await listed()).toBe(1);
    await asUser(owner.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    expect(await listed()).toBe(0);
  });

  it("a merge carries the duplicate's assignee only while they may take the kept record", async () => {
    // own visibility: the member reads the duplicate they own, not the kept lead the owner owns
    const keep = await insertLead(owner.id, org, { full_name: "שמור" });
    const dup = await insertLead(member.id, org, { full_name: "כפול", owner_id: member.id });
    await message(dup, null, "sms", "inbound");
    await asUser(member.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [dup, member.id]));
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
    const rows = await stateOf("lead_id", keep);
    expect(rows).toHaveLength(1);
    expect(rows[0].assigned_to).toBeNull();
  });

  it("PRM-03: a custom role narrows who may be assigned (view scope) and who may change the state (edit scope)", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    const role = async (name: string, scopes: unknown) =>
      asAdmin(async (q) =>
        (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, $2, 'member', $3) returning id", [org, name, JSON.stringify(scopes)])).rows[0].id,
      );
    const viewOwn = await role("רואה רק את שלו", { lead: { view: "own" } });
    const editNone = await role("לא עורך", { lead: { view: "all", edit: "none" } });
    const give = (u: U, r: string | null) => asAdmin((q) => q("update public.memberships set custom_role_id = $3 where organization_id = $1 and user_id = $2", [org, u.id, r]));
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "whatsapp", "inbound");
    try {
      const assign = (to: string) => asUser(member.id, async (q) => (await q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [lead, to])).rowCount);
      expect(await assign(other.id)).toBe(1);
      await asUser(member.id, (q) => q("update public.conversation_states set assigned_to = null where lead_id = $1", [lead]));
      await give(other, viewOwn);
      expect(await pgError(assign(other.id))).toMatchObject({ code: "P0001", hint: "conversation:assignee" });

      await give(other, editNone);
      const close = (u: U) => asUser(u.id, async (q) => (await q("update public.conversation_states set status = 'closed' where lead_id = $1", [lead])).rowCount);
      expect(await asUser(other.id, (q) => count(q, "select 1 from public.conversation_states where lead_id = $1", [lead]))).toBe(1);
      expect(await close(other)).toBe(0);
      expect(await close(member)).toBe(1);
    } finally {
      await give(other, null);
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    }
  });

  it("(765) א: a person's new assignee gets a mutable bell notice naming the record only; never self, the server or a clear", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id, full_name: "דנה שיחה" });
    await message(lead, null, "whatsapp", "inbound");
    let contact = lead;
    // this test's records only (earlier tests gave conversations to the same members)
    const notices = (u: U) =>
      asAdmin(async (q) =>
        (await q<Row>(
          `select title, body, entity_type, entity_id from public.notifications
            where organization_id = $1 and user_id = $2 and type = 'conversation_assigned' and entity_id = any($3::uuid[]) order by created_at`,
          [org, u.id, [lead, contact]],
        )).rows,
      );
    const assign = (by: U, to: string | null) =>
      asUser(by.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [lead, to]));

    await assign(member, admin.id);
    expect(await notices(admin)).toEqual([{ title: "הוקצתה לך שיחה עם ליד: דנה שיחה", body: null, entity_type: "conversation_lead", entity_id: lead }]);
    // the same assignee again, or a status change, tells nobody
    await assign(member, admin.id);
    await asUser(member.id, (q) => q("update public.conversation_states set status = 'waiting' where lead_id = $1", [lead]));
    expect(await notices(admin)).toHaveLength(1);
    // assigning oneself, and clearing, tell nobody
    await assign(member, member.id);
    expect(await notices(member)).toHaveLength(0);
    await assign(owner, null);
    // the server's write (a fold, a reopen) never tells
    await asAdmin((q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [lead, member.id]));
    expect(await notices(member)).toHaveLength(0);

    // a contact's conversation, and the kind can be muted
    contact = (await asAdmin((q) =>
      q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רון', $2) returning id", [org, member.id]),
    )).rows[0].id;
    await message(null, contact, "sms", "inbound");
    await asUser(admin.id, (q) => q("update public.conversation_states set assigned_to = $2 where contact_id = $1", [contact, member.id]));
    expect(await notices(member)).toEqual([{ title: "הוקצתה לך שיחה עם איש קשר: רון", body: null, entity_type: "conversation_contact", entity_id: contact }]);
    await asUser(admin.id, (q) => q("select public.set_notification_settings($1, '{}'::text[], false, null, null)", [["conversation_assigned"]]));
    try {
      await asUser(member.id, (q) => q("update public.conversation_states set assigned_to = $2 where contact_id = $1", [contact, admin.id]));
      expect(await notices(admin)).toHaveLength(1);
    } finally {
      // tests that re-run older migrations re-add the kinds constraint with older lists (as 446 does for record_shared)
      await asUser(admin.id, (q) => q("select public.set_notification_settings('{}'::text[], '{}'::text[], false, null, null)"));
    }
  });

  it("RVW-204: a member suspended or made a viewer holds no conversation; a handover moves the assignee", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    const assignee = async (lead: string) => (await stateOf("lead_id", lead))[0].assigned_to;
    const held = async (who: U) => {
      const lead = await insertLead(owner.id, org);
      await message(lead, null, "sms", "inbound");
      await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [lead, who.id]));
      expect(await assignee(lead)).toBe(who.id);
      return lead;
    };
    // suspended
    const rep = await addMember(org, owner.id, "member", "inbox-rvw204-rep");
    const a = await held(rep);
    const keepOther = await held(admin);
    await asUser(owner.id, (q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, rep.id]));
    expect(await assignee(a)).toBeNull();
    expect(await assignee(keepOther)).toBe(admin.id);
    // made a viewer
    const rep2 = await addMember(org, owner.id, "member", "inbox-rvw204-rep2");
    const b = await held(rep2);
    await asAdmin((q) => q("update public.memberships set role = 'viewer', seat_type = 'view' where organization_id = $1 and user_id = $2", [org, rep2.id]));
    expect(await assignee(b)).toBeNull();
    // a handover (transfer_records) moves the assignee to the new owner
    const rep3 = await addMember(org, owner.id, "member", "inbox-rvw204-rep3");
    const c = await held(rep3);
    const moved = await asUser(owner.id, async (q) =>
      (await q<{ r: Record<string, number> }>("select public.transfer_records($1, $2, $3) as r", [org, rep3.id, admin.id])).rows[0].r,
    );
    expect(moved.conversations).toBe(1);
    expect(await assignee(c)).toBe(admin.id);
    // the new owner is told even when only conversations moved, and the body names them
    const notice = await asAdmin(async (q) =>
      (
        await q<{ body: string }>(
          "select body from public.notifications where organization_id = $1 and user_id = $2 and type = 'assigned' and title like 'הועברו אליכם רשומות של %' order by created_at desc limit 1",
          [org, admin.id],
        )
      ).rows[0],
    );
    expect(notice?.body).toBe("0 לידים, 0 אנשי קשר, 0 חברות, 0 עסקאות, 0 משימות, 0 פגישות, 0 הצעות מחיר ו-0 הזמנות. שיחות בתיבה: 1.");
  });

  it("RVW-205: a merge into a converted lead folds the duplicate's state into the contact, not the hidden lead", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    const keep = await insertLead(owner.id, org, { full_name: "נשמר מומר" });
    const contact = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'מומר') returning id", [org])).rows[0].id,
    );
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [keep, contact]));
    await message(null, contact, "sms", "outbound", "now() - interval '1 day'");
    const dup = await insertLead(owner.id, org, { full_name: "כפיל פתוח" });
    await message(dup, null, "whatsapp", "inbound");
    await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = $2 where lead_id = $1", [dup, admin.id]));
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
    const rows = await stateOf("contact_id", contact);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assigned_to: admin.id, last_direction: "inbound" });
    expect([...(rows[0].channels as string[])].sort()).toEqual(["sms", "whatsapp"]);
    expect(await stateOf("lead_id", keep)).toHaveLength(0);
  });
});
