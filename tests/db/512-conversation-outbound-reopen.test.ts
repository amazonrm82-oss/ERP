import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-209 ד (MSG-07 follow-up), owner's answers of 22 December 2026: (2) ב any outbound message of ours recorded in a CLOSED
 * conversation reopens it, whatever its status, before any delivery report; a later status change of the row (a delivery
 * report, a job recorded again) reopens nothing; (1) א waiting stays waiting for an outbound message. An inbound message still
 * reopens closed and waiting. The reopen never fails the message's write and is not audited.
 */
describe("an outbound message reopens a closed conversation (RVW-209 ד)", () => {
  let owner: U, member: U;
  let org: string;

  const message = (lead: string | null, contact: string | null, direction: "inbound" | "outbound", status: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, occurred_at)
           values ($1, $2, $3, 'sms', $4, $5, now()) returning id`,
          [org, lead, contact, direction, status],
        )
      ).rows[0].id,
    );
  const statusOf = (lead: string) =>
    asAdmin(async (q) => (await q<{ status: string }>("select status from public.conversation_states where lead_id = $1", [lead])).rows[0]?.status);
  const setStatus = (lead: string, status: string) =>
    asUser(member.id, (q) => q("update public.conversation_states set status = $2 where lead_id = $1", [lead, status]));
  const settle = (id: string, status: string) =>
    asAdmin((q) => q("update public.messages set status = $2 where id = $1", [id, status]));
  const newUuid = () => asAdmin(async (q) => (await q<{ id: string }>("select gen_random_uuid() as id")).rows[0].id);

  beforeAll(async () => {
    owner = await createUser("reopen-owner");
    org = await createOrg(owner.id, "עסק פתיחה מחדש");
    member = await addMember(org, owner.id, "member", "reopen-member");
  });

  it("an inbound message still reopens closed and waiting", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "inbound", "received");
    await setStatus(lead, "closed");
    await message(lead, null, "inbound", "received");
    expect(await statusOf(lead)).toBe("open");
    await setStatus(lead, "waiting");
    await message(lead, null, "inbound", "received");
    expect(await statusOf(lead)).toBe("open");
  });

  it("any outbound message reopens a closed conversation, whatever its status, as the server (not audited, assignee kept)", async () => {
    for (const status of ["sent", "delivered", "read", "unknown", "failed"]) {
      const lead = await insertLead(member.id, org, { owner_id: member.id });
      await message(lead, null, "outbound", "sent");
      await asUser(member.id, (q) =>
        q("update public.conversation_states set status = 'closed', assigned_to = $2 where lead_id = $1", [lead, member.id]),
      );
      await message(lead, null, "outbound", status);
      const row = await asAdmin(
        async (q) =>
          (
            await q<{ id: string; status: string; assigned_to: string; status_changed_at: string | null }>(
              "select id, status, assigned_to, status_changed_at from public.conversation_states where lead_id = $1",
              [lead],
            )
          ).rows[0],
      );
      expect(row, status).toMatchObject({ status: "open", assigned_to: member.id });
      expect(row.status_changed_at).not.toBeNull();
      // only the person's change (closed + assignee) is audited, not the server's reopen
      expect(
        await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_type = 'conversation_states' and entity_id = $1", [row.id])),
      ).toBe(1);
    }
  });

  it("a contact's closed conversation reopens too", async () => {
    const contact = await asAdmin(
      async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, member.id]))
          .rows[0].id,
    );
    await message(null, contact, "outbound", "sent");
    await asUser(member.id, (q) => q("update public.conversation_states set status = 'closed' where contact_id = $1", [contact]));
    await message(null, contact, "outbound", "failed");
    expect(
      await asAdmin(async (q) => (await q<{ status: string }>("select status from public.conversation_states where contact_id = $1", [contact])).rows[0].status),
    ).toBe("open");
  });

  it("waiting stays waiting for any outbound message (owner (1) א)", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "outbound", "sent");
    await setStatus(lead, "waiting");
    for (const status of ["sent", "delivered", "read", "unknown", "failed"]) await message(lead, null, "outbound", status);
    expect(await statusOf(lead)).toBe("waiting");
  });

  it("a late status change of a recorded message reopens nothing (a conversation closed after the message stays closed)", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    const unknown = await message(lead, null, "outbound", "unknown");
    const sent = await message(lead, null, "outbound", "sent");
    await setStatus(lead, "closed");
    await settle(unknown, "delivered");
    await settle(sent, "read");
    expect(await statusOf(lead)).toBe("closed");
  });

  it("a legacy failed SMS with an unknown_* code settled as delivered by public.sms_delivery_status reopens nothing", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    const job = await newUuid();
    const id = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            `insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_error_code, job_id, occurred_at)
             values ($1, $2, 'sms', 'outbound', 'failed', 'inforu', 'unknown_timeout', $3, now()) returning id`,
            [org, lead, job],
          )
        ).rows[0].id,
    );
    await setStatus(lead, "closed");
    const answer = await asService(
      async (q) =>
        (await q<{ r: { delivered: number } }>("select public.sms_delivery_status('inforu', $1::jsonb) as r", [
          JSON.stringify([{ id: job, status: "delivered" }]),
        ])).rows[0].r,
    );
    expect(answer.delivered).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ status: string }>("select status from public.messages where id = $1", [id])).rows[0].status)).toBe(
      "delivered",
    );
    expect(await statusOf(lead)).toBe("closed");
  });

  it("app.jobs_record_message's insert ... on conflict (job_id): the first record reopens, the conflict update does not", async () => {
    // the statement app.jobs_record_message runs, with its conflict clause; the trigger sees only an insert or an update
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    const job = await newUuid();
    const record = (status: string) =>
      asAdmin((q) =>
        q(
          `insert into public.messages (organization_id, lead_id, channel, direction, status, job_id, occurred_at)
           values ($1, $2, 'sms', 'outbound', $3, $4, now())
           on conflict (job_id) do update set status = excluded.status, occurred_at = excluded.occurred_at`,
          [org, lead, status, job],
        ),
      );
    await message(lead, null, "outbound", "sent");
    await setStatus(lead, "closed");
    await record("failed");
    expect(await statusOf(lead)).toBe("open");
    await setStatus(lead, "closed");
    await record("sent");
    expect(await statusOf(lead)).toBe("closed");
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where job_id = $1", [job]))).toBe(1);
  });

  it("the message's write never fails when the state cannot be kept (the state row is locked elsewhere)", async () => {
    const lead = await insertLead(member.id, org, { owner_id: member.id });
    await message(lead, null, "outbound", "sent");
    await setStatus(lead, "closed");
    let inserted = "";
    await asAdmin(async (hold) => {
      await hold("select 1 from public.conversation_states where lead_id = $1 for update", [lead]);
      await asAdmin(async (q) => {
        await q("set local lock_timeout = '100ms'");
        // the touch and the reopen time out on the row lock, the warning is raised, the message is still recorded
        inserted = (
          await q<{ id: string }>(
            `insert into public.messages (organization_id, lead_id, channel, direction, status, occurred_at)
             values ($1, $2, 'sms', 'outbound', 'sent', now()) returning id`,
            [org, lead],
          )
        ).rows[0].id;
      });
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where id = $1", [inserted]))).toBe(1);
    expect(await statusOf(lead)).toBe("closed");
  });
});
