import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

/**
 * CAP-14, EML-03, EML-04 (owner (524) ב; hard rule 5, wave 3 use (2)): inbound email through one service_role function,
 * public.email_inbound, after public.email_inbound_rate_take. The intake address makes a lead through intake_submit, the
 * personal BCC address logs the person's own sent mail only on records the person reads, a reply token stores the reply on
 * the record of the sent email's message. Nothing crosses businesses; the plan key gates all three.
 */
describe("inbound email (CAP-14, EML-03, EML-04)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000;
  const next = () => (seq += 1);
  const mid = () => `<m${next()}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>, provider = "fake") =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound($1, $2, $3) as r", [provider, local, JSON.stringify(email)])).rows[0].r);
  const rate = (local: string) => asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound_rate_take($1) as r", [local])).rows[0].r);
  const intakeAddress = async (who: U, o: string, action: string) =>
    asUser(who.id, async (q) => (await q<{ r: { local_part: string | null; active: boolean } }>("select public.email_intake_address_set($1, $2) as r", [o, action])).rows[0].r);
  const bcc = async (who: U, o: string, renew = false) =>
    asUser(who.id, async (q) => (await q<{ r: { local_part?: string; refused?: string } }>("select public.email_bcc_address($1, $2) as r", [o, renew])).rows[0].r);
  const contact = (who: U, o: string, fields: Record<string, unknown>) =>
    asUser(who.id, async (q) => {
      const cols = ["organization_id", ...Object.keys(fields)];
      const vals = [o, ...Object.values(fields)];
      return (await q<{ id: string }>(`insert into public.contacts (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals)).rows[0].id;
    });
  const emailEntries = (field: "lead_id" | "contact_id", id: string) =>
    asAdmin((q) => count(q, `select 1 from public.activities where ${field} = $1 and type = 'email' and metadata ->> 'kind' = 'email_bcc'`, [id]));

  beforeAll(async () => {
    owner = await createUser("eml-owner");
    org = await createOrg(owner.id, "עסק האימייל");
    admin = await addMember(org, owner.id, "admin", "eml-admin");
    member = await addMember(org, owner.id, "member", "eml-member");
    viewer = await addMember(org, owner.id, "viewer", "eml-viewer");
    outsider = await createUser("eml-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  it("only service_role calls the webhook functions; the address functions answer only their own people", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_inbound('fake', 'bcc-00000000000000000000000000000000', '{}')")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.email_inbound_rate_take('bcc-00000000000000000000000000000000')")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_reply_token_issue(gen_random_uuid(), gen_random_uuid())")))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("select public.email_intake_address($1)", [org])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.email_intake_address_set($1, 'on')", [org])))).code).toBe("42501");
    expect(await bcc(viewer, org)).toEqual({ refused: "member" });
    expect(await bcc(outsider, org)).toEqual({ refused: "member" });
    // no client reads the address table or the reply tokens
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.email_inbound_addresses")))).code).toBe("42501");
    expect(await rate("nonsense")).toEqual({ refused: "input" });
    expect(await rate(`bcc-${"0".repeat(32)}`)).toEqual({ ok: true });
    expect(await inbound(`bcc-${"0".repeat(32)}`, { id: mid() })).toEqual({ status: "unknown_address" });
  });

  it("CAP-14: the intake address makes a lead through intake (Reply-To first), once per message id", async () => {
    const made = await intakeAddress(owner, org, "on");
    expect(made.active).toBe(true);
    const local = made.local_part as string;
    expect(local).toMatch(/^leads-[0-9a-f]{32}$/);
    // the audit entry never holds the address
    const audit = await asAdmin(async (q) => (await q<{ c: Answer }>("select changes as c from public.audit_log where organization_id = $1 and action = 'email_intake_address' order by created_at desc limit 1", [org])).rows[0].c);
    expect(audit).toEqual({ action: "on" });
    const id = mid();
    const email = {
      id,
      from: { address: "forwarder@agency.example", name: "סוכנות" },
      reply_to: { address: "Customer@Example.com", name: "דנה לקוחה" },
      to: [`${local}@in.example`],
      subject: "מבקשת הצעה",
      text: "שלום,\r\nאשמח לשמוע פרטים.",
      attachments: 2,
    };
    expect(await rate(local)).toEqual({ ok: true });
    expect(await inbound(local, email)).toEqual({ status: "stored" });
    const lead = await asAdmin(async (q) =>
      (await q<Answer>(`select l.id, l.full_name, l.email, s.name as source from public.leads l left join public.lead_sources s on s.id = l.source_id where l.organization_id = $1 and l.email = 'customer@example.com'`, [org])).rows[0],
    );
    expect(lead).toMatchObject({ full_name: "דנה לקוחה", email: "customer@example.com", source: "אימייל" });
    const text = await asAdmin(async (q) =>
      (await q<Answer>(`select m.channel, m.direction, m.status, m.provider, e.subject, e.body, e.attachment_count from public.messages m join public.email_messages e on e.message_id = m.id where m.lead_id = $1`, [lead.id])).rows,
    );
    expect(text).toEqual([{ channel: "email", direction: "inbound", status: "received", provider: "fake_inbound", subject: "מבקשת הצעה", body: "שלום,\nאשמח לשמוע פרטים.", attachment_count: 2 }]);
    // the same message again: nothing new
    expect(await inbound(local, email)).toEqual({ status: "duplicate" });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and email = 'customer@example.com'", [org]))).toBe(1);
    // the conversation inbox saw it
    expect(await asAdmin((q) => count(q, "select 1 from public.conversation_states where lead_id = $1 and 'email' = any (channels)", [lead.id]))).toBe(1);
    // the form is the server's: a person neither changes nor removes it
    const form = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.forms where organization_id = $1 and kind = 'email'", [org])).rows[0].id);
    expect(await pgError(asUser(owner.id, (q) => q("update public.forms set name = 'x' where id = $1", [form])))).toMatchObject({ hint: "form:email" });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.forms (organization_id, kind, name) values ($1, 'email', 'x')", [org])))).toMatchObject({ hint: "form:email" });
    // a reader of the record reads the text; a member who does not read it does not
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead.id]))).toBe(0);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead.id]))).toBe(1);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead.id]))).toBe(0);
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    // no client writes the text
    expect((await pgError(asUser(owner.id, (q) => q("update public.email_messages set body = 'x' where lead_id = $1", [lead.id])))).code).toBe("42501");
    // a new address replaces the old one at once; switching off stops it
    const renewed = await intakeAddress(admin, org, "renew");
    expect(renewed.local_part).not.toBe(local);
    expect(await inbound(local, { ...email, id: mid() })).toEqual({ status: "unknown_address" });
    await intakeAddress(owner, org, "off");
    expect(await inbound(renewed.local_part as string, { ...email, id: mid() })).toEqual({ status: "unknown_address" });
    await intakeAddress(owner, org, "on");
    // an email with no usable sender is refused (counted), stores nothing
    expect(await inbound(renewed.local_part as string, { id: mid(), from: { address: "not an address" }, subject: "x" })).toEqual({ status: "refused" });
  });

  it("the plan key gates every use; switching off needs no key", async () => {
    const local = (await intakeAddress(owner, org, "on")).local_part as string;
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"email_inbound": false}' where organization_id = $1`, [org]));
    expect(await inbound(local, { id: mid(), from: { address: "a@b.example" } })).toEqual({ status: "not_taken" });
    expect(await pgError(asUser(owner.id, (q) => q("select public.email_intake_address_set($1, 'renew')", [org])))).toMatchObject({ hint: "feature:email_inbound" });
    expect(await bcc(member, org)).toEqual({ refused: "feature" });
    await intakeAddress(owner, org, "off");
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    await intakeAddress(owner, org, "on");
    // from Basic up: the hidden free plan and personal hold false
    const plans = await asAdmin(async (q) => (await q<{ key: string }>("select key from public.plans where (features ->> 'email_inbound')::boolean order by key")).rows.map((r) => r.key));
    expect(plans).toEqual(["basic", "business", "pro"]);
    const drops = await asAdmin((q) => count(q, "select 1 from app.email_inbound_drop_days where organization_id = $1 and not_taken > 0", [org]));
    expect(drops).toBe(1);
  });

  it("EML-03: the BCC address logs the person's own sent mail only on records the person reads", async () => {
    const mine = await bcc(member, org);
    expect(mine.local_part).toMatch(/^bcc-[0-9a-f]{32}$/);
    // the same address again; a renewal replaces it
    expect(await bcc(member, org)).toEqual(mine);
    const local = mine.local_part as string;
    const ownLead = await insertLead(member.id, org, { full_name: "ליד שלי", email: "own@cust.example" });
    const othersLead = await insertLead(owner.id, org, { full_name: "ליד של אחר", email: "theirs@cust.example" });
    const ownContact = await contact(member, org, { first_name: "איש קשר", email: "first@cust.example" });
    await asUser(member.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'email', 'second@cust.example')", [org, ownContact]));
    // an outsider's record with the same address
    const foreign = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "own@cust.example" });
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const email = {
      id: mid(),
      from: { address: member.email.toUpperCase(), name: "הנציג" },
      to: ["Own@Cust.example", "theirs@cust.example"],
      cc: ["second@cust.example", "nobody@cust.example"],
      subject: "המשך שיחה",
      text: "שלום @[דנה](user:00000000-0000-0000-0000-000000000000)",
    };
    expect(await inbound(local, email)).toEqual({ status: "stored", entries: 2 });
    expect(await emailEntries("lead_id", ownLead)).toBe(1);
    expect(await emailEntries("contact_id", ownContact)).toBe(1);
    // never on a record the person cannot read, never in another business
    expect(await emailEntries("lead_id", othersLead)).toBe(0);
    expect(await emailEntries("lead_id", foreign)).toBe(0);
    const entry = await asAdmin(async (q) => (await q<Answer>("select created_by, body from public.activities where lead_id = $1 and type = 'email'", [ownLead])).rows[0]);
    expect(entry).toEqual({ created_by: member.id, body: "המשך שיחה\n\nשלום @דנה" });
    // it counts as contact (last contact stamped)
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where id = $1 and last_contacted_at is not null", [ownLead]))).toBe(1);
    expect(await inbound(local, email)).toEqual({ status: "duplicate" });
    // From must be the person's own sign-in address
    expect(await inbound(local, { ...email, id: mid(), from: { address: "someone@else.example" } })).toEqual({ status: "refused" });
    // no matching recipient: nothing made
    expect(await inbound(local, { ...email, id: mid(), to: ["nobody@cust.example"], cc: [] })).toEqual({ status: "ignored" });
    // a renewal replaces the address at once
    const renewed = await bcc(member, org, true);
    expect(renewed.local_part).not.toBe(local);
    expect(await inbound(local, { ...email, id: mid() })).toEqual({ status: "unknown_address" });
    // a suspended member's address takes nothing
    await asUser(owner.id, (q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await inbound(renewed.local_part as string, { ...email, id: mid() })).toEqual({ status: "refused" });
    await asUser(owner.id, (q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("EML-04: a reply token stores the reply on the record of the sent email, and follows a conversion", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "לקוח מגיב", email: "reply@cust.example" });
    const job = await asAdmin(async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [org, JSON.stringify({ channel: "email", lead_id: lead, message_type: "requested_document" })],
        )
      ).rows[0],
    );
    // the token is issued only on the job's live lease
    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.email_reply_token_issue($1, gen_random_uuid()) as r", [job.id])).rows[0].r)).toEqual({ refused: "lease" });
    const issued = await asService(async (q) => (await q<{ r: { local_part: string } }>("select public.email_reply_token_issue($1, $2) as r", [job.id, job.lease_id])).rows[0].r);
    expect(issued.local_part).toMatch(/^reply\+[0-9a-f]{32}$/);
    // only the SHA-256 is kept
    const hash = createHash("sha256").update(issued.local_part.slice(6)).digest("hex");
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_tokens where job_id = $1 and token_sha256 = $2", [job.id, hash]))).toBe(1);
    const reply = { id: mid(), from: { address: "reply@cust.example" }, to: [`${issued.local_part}@in.example`], subject: "Re: המסמך", text: "תודה!" };
    // no message row for the job yet: nothing is stored
    expect(await inbound(issued.local_part, reply)).toEqual({ status: "ignored" });
    await asAdmin((q) =>
      q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)",
        [org, lead, `out-${next()}`, job.id],
      ),
    );
    expect(await inbound(issued.local_part, { ...reply, id: mid() })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and body = 'תודה!'", [lead]))).toBe(1);
    // a conversion moves the text with its message
    const converted = await contact(owner, org, { first_name: "לקוח מגיב" });
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, converted]));
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where contact_id = $1 and lead_id is null", [converted]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where contact_id = $1 and direction = 'inbound' and channel = 'email'", [converted]))).toBe(1);
    // the next reply goes to the contact the message moved to
    expect(await inbound(issued.local_part, { ...reply, id: mid(), text: "עוד שאלה" })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where contact_id = $1 and body = 'עוד שאלה'", [converted]))).toBe(1);
    // the business's other members who read the contact see it; another business's people do not
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.email_messages where contact_id = $1", [converted]))).toBe(2);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.email_messages where contact_id = $1", [converted]))).toBe(0);
  });

  it("the limits: 120 a minute per business, then rate_limited", async () => {
    const local = (await bcc(admin, org)).local_part as string;
    await asAdmin((q) => q("insert into app.email_inbound_counts (scope, minute, n) values ('org:' || $1, date_trunc('minute', now()), 120) on conflict (scope) do update set minute = excluded.minute, n = 120", [org]));
    expect(await rate(local)).toEqual({ rate_limited: true });
    // another business is not held by it
    const theirs = (await bcc(outsider, otherOrg)).local_part as string;
    expect(await rate(theirs)).toEqual({ ok: true });
    await asAdmin((q) => q("update app.email_inbound_counts set n = 0 where scope = 'org:' || $1", [org]));
  });
});
