import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Item = { id: string; label: string; active: boolean; local_part: string | null; assign_mode: string; team_id: string | null; team_removed: boolean };
type List = { in_plan: boolean; max: number; active_count: number; items: Item[] };

/**
 * EML-07 (wave 5): the shared inbox (inbox-<32 hex>, like info@). Mail arrives through CAP-14's webhook functions
 * (public.email_inbound_rate_take, public.email_inbound), takes CAP-14's intake path and lands in the MSG-07 conversation
 * inbox; round robin gives an unassigned conversation to the next member who may take it, with MSG-07's notice. Plan key
 * `shared_inbox`, basic and up since the owner's answer (999) א (021925; test 604). The review fixes of 021911 are the last cases.
 */
describe("shared inbox (EML-07)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  const mid = () => `<si${next()}@mail.example>`;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const inbound = (local: string, email: Record<string, unknown>, aligned: boolean | null = true) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r);
  const rate = (local: string) => asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound_rate_take($1) as r", [local])).rows[0].r);
  const list = (who: U, o = org) => asUser(who.id, async (q) => (await q<{ r: List }>("select public.shared_inboxes_list($1) as r", [o])).rows[0].r);
  const save = (who: U, id: string | null, label: string, mode = "round_robin", team: string | null = null, o = org) =>
    asUser(who.id, async (q) => (await q<{ r: List }>("select public.shared_inbox_save($1, $2, $3, $4, $5) as r", [o, id, label, mode, team])).rows[0].r);
  const setInbox = (who: U, id: string, action: string) =>
    asUser(who.id, async (q) => (await q<{ r: List }>("select public.shared_inbox_set($1, $2, $3) as r", [org, id, action])).rows[0].r);
  const conversationOf = (field: "lead_id" | "contact_id", id: string) =>
    asAdmin(async (q) => (await q<{ assigned_to: string | null }>(`select assigned_to from public.conversation_states where ${field} = $1`, [id])).rows[0]);
  const leadByEmail = (email: string) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = $2", [org, email])).rows[0]?.id);
  const drops = (column: string) =>
    asAdmin(async (q) => (await q<{ n: number }>(`select coalesce(sum(${column}), 0)::int as n from app.email_inbound_drop_days where organization_id = $1`, [org])).rows[0].n);

  beforeAll(async () => {
    owner = await createUser("si-owner");
    org = await createOrg(owner.id, "עסק התיבה");
    admin = await addMember(org, owner.id, "admin", "si-admin");
    member = await addMember(org, owner.id, "member", "si-member");
    viewer = await addMember(org, owner.id, "viewer", "si-viewer");
    outsider = await createUser("si-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  it("without the key (taken away by override); only owners and admins see or change the inboxes; no client reads the table", async () => {
    // owner (999) א: the trial's plan (pro) holds the key now, so it is taken away here to see the refusal
    await setFeatures(org, { shared_inbox: false });
    expect((await pgError(list(member))).code).toBe("42501");
    expect((await pgError(list(viewer))).code).toBe("42501");
    expect((await pgError(list(outsider))).code).toBe("42501");
    expect((await pgError(save(outsider, null, "info")))).toMatchObject({ code: "42501" });
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.shared_inboxes"))))).toMatchObject({ code: "42501" });
    expect((await pgError(asUser(owner.id, (q) => q("select app.shared_inbox_assign($1, 'x', null, null)", [org]))))).toMatchObject({ code: "42501" });
    // TKT-02 (_ticket_auto_open.sql): the list also says whether the plan holds tickets (judged in test 610)
    expect(await list(owner)).toEqual({ in_plan: false, max: 3, active_count: 0, items: [], tickets_in_plan: expect.any(Boolean) });
    expect((await pgError(save(owner, null, "info"))).hint).toBe("feature:shared_inbox");
  });

  it("owners and admins make up to 3 inboxes with a label and an assignment; the audit never holds the address", async () => {
    await setFeatures(org, { shared_inbox: true });
    expect((await pgError(save(owner, null, "   "))).hint).toBe("shared_inbox:label");
    expect((await pgError(save(owner, null, "x".repeat(41)))).hint).toBe("shared_inbox:label");
    const foreignTeam = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'זר') returning id", [otherOrg])).rows[0].id);
    expect((await pgError(save(owner, null, "info", "round_robin", foreignTeam))).hint).toBe("shared_inbox:team");
    const made = await save(owner, null, " info ");
    expect(made.in_plan).toBe(true);
    expect(made.items).toHaveLength(1);
    expect(made.items[0]).toMatchObject({ label: "info", active: true, assign_mode: "round_robin", team_id: null });
    expect(made.items[0].local_part).toMatch(/^inbox-[0-9a-f]{32}$/);
    await save(admin, null, "שירות", "none");
    await save(admin, null, "חשבונות", "none");
    expect((await pgError(save(owner, null, "רביעית"))).hint).toBe("shared_inbox:max");
    expect((await pgError(save(owner, "00000000-0000-0000-0000-000000000000", "x"))).hint).toBe("shared_inbox:not_found");
    const audit = await asAdmin(async (q) =>
      (await q<{ changes: Answer }>("select changes from public.audit_log where organization_id = $1 and action = 'shared_inbox'", [org])).rows,
    );
    expect(audit.length).toBe(3);
    expect(JSON.stringify(audit)).not.toContain("inbox-");
    expect(await rate(made.items[0].local_part as string)).toEqual({ ok: true });
    expect(await rate(`inbox-${"0".repeat(32)}`)).toEqual({ ok: true });
  });

  it("an email makes a lead through intake and its conversation goes round robin to the members who may take it, with a notice", async () => {
    const inbox = (await list(owner)).items.find((i) => i.label === "info") as Item;
    const local = inbox.local_part as string;
    // the eligible members by user id (never the viewer)
    const order = [owner.id, admin.id, member.id].sort();
    expect(await inbound(local, { id: mid(), from: { address: "first@cust.example", name: "לקוח א" }, subject: "שאלה", text: "שלום" })).toEqual({ status: "stored" });
    const first = await leadByEmail("first@cust.example");
    expect(first).toBeTruthy();
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where lead_id = $1 and channel = 'email' and direction = 'inbound'", [first]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and subject = 'שאלה'", [first]))).toBe(1);
    expect((await conversationOf("lead_id", first)).assigned_to).toBe(order[0]);
    expect(
      await asAdmin((q) =>
        count(q, "select 1 from public.notifications where user_id = $1 and type = 'conversation_assigned' and entity_type = 'conversation_lead' and entity_id = $2", [order[0], first]),
      ),
    ).toBe(1);
    expect(await inbound(local, { id: mid(), from: { address: "second@cust.example" }, text: "היי" })).toEqual({ status: "stored" });
    const second = await leadByEmail("second@cust.example");
    expect((await conversationOf("lead_id", second)).assigned_to).toBe(order[1]);
    expect(await inbound(local, { id: mid(), from: { address: "third@cust.example" }, text: "היי" })).toEqual({ status: "stored" });
    expect((await conversationOf("lead_id", await leadByEmail("third@cust.example"))).assigned_to).toBe(order[2]);
    expect(await inbound(local, { id: mid(), from: { address: "fourth@cust.example" }, text: "היי" })).toEqual({ status: "stored" });
    expect((await conversationOf("lead_id", await leadByEmail("fourth@cust.example"))).assigned_to).toBe(order[0]);
    // a proven sender's second email lands on the same lead and keeps its assignee
    expect(await inbound(local, { id: mid(), from: { address: "first@cust.example" }, text: "עוד שאלה" })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where lead_id = $1 and direction = 'inbound'", [first]))).toBe(2);
    expect((await conversationOf("lead_id", first)).assigned_to).toBe(order[0]);
    // an unproven sender never adds text to an existing lead (RVW-206's rule, as CAP-14)
    expect(await inbound(local, { id: mid(), from: { address: "first@cust.example" }, text: "זיוף" }, false)).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and body = 'זיוף'", [first]))).toBe(0);
    // the same provider message is taken once
    const id = mid();
    expect(await inbound(local, { id, from: { address: "dup@cust.example" } })).toEqual({ status: "stored" });
    expect(await inbound(local, { id, from: { address: "dup@cust.example" } })).toEqual({ status: "duplicate" });
  });

  it("an inbox without assignment leaves the conversation unassigned; a team limits the round robin", async () => {
    const none = (await list(owner)).items.find((i) => i.label === "שירות") as Item;
    expect(await inbound(none.local_part as string, { id: mid(), from: { address: "free@cust.example" } })).toEqual({ status: "stored" });
    expect((await conversationOf("lead_id", await leadByEmail("free@cust.example"))).assigned_to).toBeNull();
    const team = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, member.id]));
    await save(owner, none.id, "שירות", "round_robin", team);
    expect(await inbound(none.local_part as string, { id: mid(), from: { address: "team1@cust.example" } })).toEqual({ status: "stored" });
    expect(await inbound(none.local_part as string, { id: mid(), from: { address: "team2@cust.example" } })).toEqual({ status: "stored" });
    expect((await conversationOf("lead_id", await leadByEmail("team1@cust.example"))).assigned_to).toBe(member.id);
    expect((await conversationOf("lead_id", await leadByEmail("team2@cust.example"))).assigned_to).toBe(member.id);
  });

  it("switching off, renewing and the plan key: the old address takes nothing; without the key nothing is taken (counted)", async () => {
    const inbox = (await list(owner)).items.find((i) => i.label === "חשבונות") as Item;
    const old = inbox.local_part as string;
    const off = await setInbox(admin, inbox.id, "off");
    expect(off.items.find((i) => i.id === inbox.id)).toMatchObject({ active: false, local_part: null });
    expect(await inbound(old, { id: mid(), from: { address: "x@cust.example" } })).toEqual({ status: "unknown_address" });
    const renewed = (await setInbox(owner, inbox.id, "renew")).items.find((i) => i.id === inbox.id) as Item;
    expect(renewed.active).toBe(true);
    expect(renewed.local_part).not.toBe(old);
    expect(await inbound(old, { id: mid(), from: { address: "x@cust.example" } })).toEqual({ status: "unknown_address" });
    await setFeatures(org, { shared_inbox: false });
    const before = await drops("not_taken");
    expect(await inbound(renewed.local_part as string, { id: mid(), from: { address: "y@cust.example" } })).toEqual({ status: "not_taken" });
    expect(await drops("not_taken")).toBe(before + 1);
    // switching off works without the key; on and renew do not
    await setInbox(owner, inbox.id, "off");
    expect((await pgError(setInbox(owner, inbox.id, "on"))).hint).toBe("feature:shared_inbox");
    expect((await pgError(setInbox(member, inbox.id, "off"))).code).toBe("42501");
    await setFeatures(org, { shared_inbox: true });
  });

  it("CAP-14's key alone does not open a shared inbox, and an inbox of one business never routes to another", async () => {
    await setFeatures(otherOrg, { shared_inbox: true });
    const theirs = (await save(outsider, null, "info", "round_robin", null, otherOrg)).items[0];
    expect(await inbound(theirs.local_part as string, { id: mid(), from: { address: "cross@cust.example" } })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and email = 'cross@cust.example'", [org]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and email = 'cross@cust.example'", [otherOrg]))).toBe(1);
    await setFeatures(otherOrg, { shared_inbox: false, email_inbound: true });
    expect(await inbound(theirs.local_part as string, { id: mid(), from: { address: "cross2@cust.example" } })).toEqual({ status: "not_taken" });
  });
  it("review 4: deleting the inbox's team switches its round robin off and says so; a person's save clears the mark", async () => {
    const inbox = (await list(owner)).items.find((i) => i.label === "שירות") as Item;
    expect(inbox.team_id).toBeTruthy();
    await asAdmin((q) => q("delete from public.teams where id = $1", [inbox.team_id]));
    const after = (await list(owner)).items.find((i) => i.id === inbox.id) as Item;
    expect(after).toMatchObject({ team_id: null, assign_mode: "none", team_removed: true });
    // a person choosing "all members" (round robin, no team) is not the deletion
    const saved = (await save(owner, inbox.id, "שירות", "round_robin", null)).items.find((i) => i.id === inbox.id) as Item;
    expect(saved).toMatchObject({ team_id: null, assign_mode: "round_robin", team_removed: false });
  });

  it("review 5: only switched-on inboxes count toward the cap; switching one on needs room", async () => {
    const before = await list(owner);
    const off = before.items.find((i) => !i.active) as Item;
    expect(off).toBeTruthy();
    expect(before.active_count).toBe(2);
    const made = await save(admin, null, "שלישית", "none");
    expect(made.items).toHaveLength(4);
    expect(made.active_count).toBe(3);
    expect((await pgError(setInbox(owner, off.id, "on"))).hint).toBe("shared_inbox:max");
    expect((await pgError(setInbox(owner, off.id, "renew"))).hint).toBe("shared_inbox:max");
    expect((await pgError(save(owner, null, "חמישית"))).hint).toBe("shared_inbox:max");
    const third = made.items.find((i) => i.label === "שלישית") as Item;
    await setInbox(owner, third.id, "off");
    expect((await setInbox(owner, off.id, "renew")).items.find((i) => i.id === off.id)).toMatchObject({ active: true });
  });

  it("delta review: a second cap of 20 inbox rows a business counts switched-off ones too", async () => {
    const boss = await createUser("si-total-owner");
    const o = await createOrg(boss.id, "עסק עשרים התיבות");
    await setFeatures(o, { shared_inbox: true });
    // 20 rows, only 3 switched on at a time
    for (let n = 1; n <= 20; n++) {
      const made = await save(boss, null, `תיבה ${n}`, "none", null, o);
      if (made.active_count >= 3) {
        const on = made.items.find((i) => i.active) as Item;
        await asUser(boss.id, (q) => q("select public.shared_inbox_set($1, $2, 'off')", [o, on.id]));
      }
    }
    const full = await list(boss, o);
    expect(full.items).toHaveLength(20);
    expect(full.active_count).toBeLessThan(3);
    expect((await pgError(save(boss, null, "עודפת", "none", null, o))).hint).toBe("shared_inbox:total_max");
  });

  it("review 2: the round robin never picks a member on leave now", async () => {
    const boss = await createUser("si-leave-owner");
    const o = await createOrg(boss.id, "עסק החופשות");
    const worker = await addMember(o, boss.id, "member", "si-leave-member");
    await setFeatures(o, { shared_inbox: true });
    const local = (await save(boss, null, "info", "round_robin", null, o)).items[0].local_part as string;
    const away = [boss.id, worker.id].sort()[0];
    const here = away === boss.id ? worker.id : boss.id;
    await asAdmin((q) =>
      q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, current_date - 1, current_date + 1)", [o, away]),
    );
    for (const n of [1, 2]) {
      expect(await inbound(local, { id: mid(), from: { address: `leave${n}@cust.example` } })).toEqual({ status: "stored" });
      const lead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = $2", [o, `leave${n}@cust.example`])).rows[0].id);
      expect((await conversationOf("lead_id", lead)).assigned_to).toBe(here);
    }
  });

  it("review 1: with shared_inbox and not email_inbound, attachments are kept and replies to sent emails come back", async () => {
    const boss = await createUser("si-keys-owner");
    const o = await createOrg(boss.id, "עסק התיבה בלבד");
    await setFeatures(o, { shared_inbox: true, email_inbound: false });
    const local = (await save(boss, null, "info", "none", null, o)).items[0].local_part as string;
    const answer = await inbound(local, {
      id: mid(),
      from: { address: "files@cust.example" },
      attachments: 1,
      attachment_files: [{ filename: "a.pdf", content_type: "application/pdf", size: 900 }],
    });
    expect(answer.status).toBe("stored");
    const upload = (answer.uploads as { id: string; path: string }[])[0];
    await asAdmin((q) =>
      q("insert into storage.objects (bucket_id, name, metadata) values ('record-files', $1, jsonb_build_object('size', 900::bigint, 'mimetype', 'application/pdf'))", [upload.path]),
    );
    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.email_attachment_record($1, 'uploaded', null) as r", [upload.id])).rows[0].r)).toEqual({ status: "stored" });

    // a reply to an email the system sent from that lead's conversation (reply+ token)
    const lead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = 'files@cust.example'", [o])).rows[0].id);
    const job = await asAdmin(async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [o, JSON.stringify({ channel: "email", lead_id: lead, message_type: "requested_document" })],
        )
      ).rows[0],
    );
    const reply = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, null) as l", [job.id, job.lease_id])).rows[0].l);
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)", [
        o,
        lead,
        `out-si-${next()}`,
        job.id,
      ]),
    );
    expect(await inbound(reply, { id: mid(), from: { address: "files@cust.example" }, text: "תודה" })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and body = 'תודה'", [lead]))).toBe(1);
    // without either key nothing is taken
    await setFeatures(o, { shared_inbox: false });
    expect(await inbound(reply, { id: mid(), from: { address: "files@cust.example" }, text: "שוב" })).toEqual({ status: "not_taken" });
  });
});
