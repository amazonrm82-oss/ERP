import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

/**
 * CAP-14, EML-03, EML-04 (owner (524) ב; hard rule 5, wave 3 use (2)): inbound email through one service_role function,
 * public.email_inbound, after public.email_inbound_rate_take. The personal BCC address logs the person's own sent mail, proven
 * by the provider (DMARC-aligned), only on records the person may edit; a reply token stores the reply on the record of the
 * sent email's message. The intake address (CAP-14, approved (784) א) makes or matches a lead through intake_submit; its one
 * switch, app.email_lead_intake_on(), answers true, and one test turns it off inside its own transaction only to prove the
 * closed path. Nothing crosses businesses; the plan key gates all three.
 */
describe("inbound email (CAP-14, EML-03, EML-04)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000;
  const next = () => (seq += 1);
  const mid = () => `<m${next()}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>, aligned: boolean | null = true, provider = "fake") =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound($1, $2, $3, $4) as r", [provider, local, JSON.stringify(email), aligned])).rows[0].r);
  const rate = (local: string) => asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound_rate_take($1) as r", [local])).rows[0].r);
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
  const unknownToday = async () =>
    asAdmin(async (q) => (await q<{ n: number }>("select coalesce((select n from app.email_inbound_unknown_days where day = (now() at time zone 'UTC')::date), 0) as n")).rows[0].n);
  const drops = (o: string, column: string) =>
    asAdmin(async (q) =>
      (await q<{ n: number }>(`select coalesce(sum(${column}), 0)::int as n from app.email_inbound_drop_days where organization_id = $1`, [o])).rows[0].n,
    );

  /**
   * Runs `fn` in ONE transaction (as the superuser); `as` switches the role inside it. With `intakeSwitch` set, CAP-14's switch
   * answers that value inside this transaction only: its own body is put back before the commit, so nothing outside ever sees
   * the change.
   */
  const inOneTransaction = <T>(fn: (q: Query, as: (who: "service" | "admin" | U) => Promise<void>) => Promise<T>, intakeSwitch?: boolean) =>
    asAdmin(async (q) => {
      const def = (await q<{ d: string }>("select pg_get_functiondef('app.email_lead_intake_on()'::regprocedure) as d")).rows[0].d;
      if (intakeSwitch !== undefined) {
        await q(`create or replace function app.email_lead_intake_on() returns boolean language sql stable set search_path = '' as $$ select ${intakeSwitch ? "true" : "false"} $$`);
      }
      const as = async (who: "service" | "admin" | U) => {
        await q("reset role");
        if (who === "admin") return;
        if (who === "service") {
          await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
          await q("set local role service_role");
        } else {
          await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: who.id, role: "authenticated" })]);
          await q("set local role authenticated");
        }
      };
      const result = await fn(q, as);
      await q("reset role");
      await q(def);
      return result;
    });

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
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_inbound('fake', 'bcc-00000000000000000000000000000000', '{}', true)")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.email_inbound_rate_take('bcc-00000000000000000000000000000000')")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_reply_token_issue(gen_random_uuid(), gen_random_uuid())")))).code).toBe("42501");
    // RVW-217 (d): nor the service key any more (the composer mints the token itself)
    expect((await pgError(asService((q) => q("select public.email_reply_token_issue(gen_random_uuid(), gen_random_uuid())")))).code).toBe("42501");
    expect((await pgError(asUser(member.id, (q) => q("select public.email_intake_address($1)", [org])))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.email_intake_address_set($1, 'on')", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select app.email_lead_intake_on()")))).code).toBe("42501");
    expect(await bcc(viewer, org)).toEqual({ refused: "member" });
    expect(await bcc(outsider, org)).toEqual({ refused: "member" });
    // no client reads the address table or the reply tokens
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.email_inbound_addresses")))).code).toBe("42501");
    expect(await rate("nonsense")).toEqual({ refused: "input" });
    expect(await rate(`bcc-${"0".repeat(32)}`)).toEqual({ ok: true });
  });

  it("an address nobody holds stores nothing and is counted once for the whole platform, then logged per day", async () => {
    const before = await unknownToday();
    expect(await inbound(`bcc-${"0".repeat(32)}`, { id: mid() })).toEqual({ status: "unknown_address" });
    expect(await inbound(`reply+${"0".repeat(32)}`, { id: mid() })).toEqual({ status: "unknown_address" });
    expect(await unknownToday()).toBe(before + 2);
    // an ended day is logged once, counts only (no business, no address)
    await asAdmin((q) => q("insert into app.email_inbound_unknown_days (day, n) values ('2001-02-03', 7) on conflict (day) do update set n = 7, logged_at = null"));
    await asAdmin((q) => q("select app.flush_email_inbound_drops()"));
    await asAdmin((q) => q("select app.flush_email_inbound_drops()"));
    const lines = await asAdmin(async (q) =>
      (await q<{ organization_id: string | null; details: Answer }>("select organization_id, details from app.platform_log where action = 'email_inbound.unknown' and details ->> 'day' = '2001-02-03'")).rows,
    );
    expect(lines).toEqual([{ organization_id: null, details: { day: "2001-02-03", count: 7 } }]);
  });

  it("CAP-14 is live (784) א: the switch answers true, and owners and admins make, show, renew and switch off the address", async () => {
    expect(await asAdmin(async (q) => (await q<{ on: boolean }>("select app.email_lead_intake_on() as on")).rows[0].on)).toBe(true);
    const made = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.email_intake_address_set($1, 'on') as r", [org])).rows[0].r);
    expect(made).toMatchObject({ open: true, in_plan: true, active: true });
    expect(made.local_part).toMatch(/^leads-[0-9a-f]{32}$/);
    const shown = await asUser(admin.id, async (q) => (await q<{ r: Answer }>("select public.email_intake_address($1) as r", [org])).rows[0].r);
    expect(shown).toEqual(made);
    const local = made.local_part as string;
    expect(await inbound(local, { id: mid(), from: { address: "live@cust.example", name: "ליד חי" }, subject: "שלום" })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and email = 'live@cust.example'", [org]))).toBe(1);
    await asUser(owner.id, (q) => q("select public.email_intake_address_set($1, 'off')", [org]));
    const off = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.email_intake_address($1) as r", [org])).rows[0].r);
    expect(off).toMatchObject({ open: true, active: false, local_part: null });
    expect(await inbound(local, { id: mid(), from: { address: "live@cust.example" } })).toEqual({ status: "unknown_address" });
  });

  it("the switch: turned off (inside one transaction only), no address is made or shown and a leads- address takes nothing (counted)", async () => {
    const leads = await inOneTransaction(async (q, as) => {
      const one = async <R extends Answer>(sql: string, params: unknown[] = []) => (await q<R>(sql, params)).rows[0];
      await as("admin");
      expect((await one<{ on: boolean }>("select app.email_lead_intake_on() as on")).on).toBe(false);
      // an address that exists is never shown while the switch is off
      const local = `leads-${createHash("md5").update(`closed-${next()}`).digest("hex")}`;
      await q("insert into app.email_inbound_addresses (local_part, organization_id, kind) values ($1, $2, 'intake') on conflict (organization_id) where kind = 'intake' do update set local_part = excluded.local_part, active = true", [local, org]);
      await as(owner);
      expect((await one<{ r: Answer }>("select public.email_intake_address($1) as r", [org])).r).toMatchObject({ open: false, active: false, local_part: null });
      for (const action of ["on", "renew"]) {
        await q("savepoint s");
        const hint = await q("select public.email_intake_address_set($1, $2)", [org, action]).then(() => null, (e: { hint?: string }) => e.hint);
        await q("rollback to savepoint s");
        expect(hint).toBe("email_intake:closed");
      }
      // switching off always works
      await q("select public.email_intake_address_set($1, 'off')", [org]);
      await as("admin");
      await q("update app.email_inbound_addresses set active = true where organization_id = $1 and kind = 'intake'", [org]);
      const before = (await one<{ n: number }>("select coalesce(sum(intake_closed), 0)::int as n from app.email_inbound_drop_days where organization_id = $1", [org])).n;
      await as("service");
      expect((await one<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [local, JSON.stringify({ id: mid(), from: { address: "closed@cust.example" } })])).r).toEqual({ status: "intake_closed" });
      await as("admin");
      expect((await one<{ n: number }>("select coalesce(sum(intake_closed), 0)::int as n from app.email_inbound_drop_days where organization_id = $1", [org])).n).toBe(before + 1);
      await q("update app.email_inbound_addresses set active = false where organization_id = $1 and kind = 'intake'", [org]);
      return count(q, "select 1 from public.leads where organization_id = $1 and email = 'closed@cust.example'", [org]);
    }, false);
    expect(leads).toBe(0);
    // outside that transaction the switch is on again
    expect(await asAdmin(async (q) => (await q<{ on: boolean }>("select app.email_lead_intake_on() as on")).rows[0].on)).toBe(true);
  });

  it("CAP-14: a new lead (Reply-To first); an unproven sender never attaches to an existing record", async () => {
    const result = await inOneTransaction(async (q, as) => {
      const one = async <R extends Answer>(sql: string, params: unknown[] = []) => (await q<R>(sql, params)).rows[0];
      const send = async (local: string, email: Answer, aligned: boolean) => {
        await as("service");
        return (await one<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).r;
      };
      await as(owner);
      const made = (await one<{ r: { local_part: string; active: boolean; open: boolean } }>("select public.email_intake_address_set($1, 'on') as r", [org])).r;
      expect(made).toMatchObject({ open: true, active: true });
      const local = made.local_part;
      expect(local).toMatch(/^leads-[0-9a-f]{32}$/);
      await as("admin");
      // the audit entry never holds the address
      expect((await one<{ c: Answer }>("select changes as c from public.audit_log where organization_id = $1 and action = 'email_intake_address' order by created_at desc limit 1", [org])).c).toEqual({ action: "on" });

      const email = {
        id: mid(),
        from: { address: "forwarder@agency.example", name: "סוכנות" },
        reply_to: { address: "Customer@Example.com", name: "דנה לקוחה" },
        subject: "מבקשת הצעה",
        text: "שלום,\r\nאשמח לשמוע פרטים.",
        attachments: 2,
      };
      // a new lead from an UNPROVEN sender still makes the lead (like a web form), and keeps the verdict
      expect(await send(local, email, false)).toEqual({ status: "stored" });
      await as("admin");
      const lead = await one<{ id: string; full_name: string; email: string; source: string }>(
        `select l.id, l.full_name, l.email, s.name as source from public.leads l left join public.lead_sources s on s.id = l.source_id where l.organization_id = $1 and l.email = 'customer@example.com'`,
        [org],
      );
      expect(lead).toMatchObject({ full_name: "דנה לקוחה", email: "customer@example.com", source: "אימייל" });
      const texts = (
        await q(
          `select m.channel, m.direction, m.status, m.provider, e.subject, e.body, e.attachment_count, e.sender_verified from public.messages m join public.email_messages e on e.message_id = m.id where m.lead_id = $1`,
          [lead.id],
        )
      ).rows;
      expect(texts).toEqual([
        { channel: "email", direction: "inbound", status: "received", provider: "fake_inbound", subject: "מבקשת הצעה", body: "שלום,\nאשמח לשמוע פרטים.", attachment_count: 2, sender_verified: false },
      ]);
      // the same message again: nothing new
      expect(await send(local, email, false)).toEqual({ status: "duplicate" });
      await as("admin");
      expect(await count(q, "select 1 from public.leads where organization_id = $1 and email = 'customer@example.com'", [org])).toBe(1);

      // the same customer again, UNPROVEN: intake's repeat path adds its inquiry entry only, never a customer message
      const inquiriesBefore = await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry'", [lead.id]);
      expect(await send(local, { ...email, id: mid(), subject: "עוד שאלה" }, false)).toEqual({ status: "stored" });
      await as("admin");
      expect(await count(q, "select 1 from public.messages where lead_id = $1 and direction = 'inbound'", [lead.id])).toBe(1);
      expect(await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry'", [lead.id])).toBe(inquiriesBefore + 1);
      // a bare entry: none of the sender's text reaches the existing record
      expect(await count(q, "select 1 from public.activities where lead_id = $1 and body like '%עוד שאלה%'", [lead.id])).toBe(0);
      // PROVEN: the email is attached to the existing lead
      expect(await send(local, { ...email, id: mid(), from: { address: "customer@example.com", name: "דנה" }, reply_to: null, subject: "שאלה מאומתת" }, true)).toEqual({ status: "stored" });
      await as("admin");
      expect(await count(q, "select 1 from public.email_messages where lead_id = $1 and subject = 'שאלה מאומתת' and sender_verified", [lead.id])).toBe(1);
      // aligned From with a DIFFERENT Reply-To: the Reply-To is not proven, so nothing attaches and no text reaches the record
      const quoted = await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry' and body is not null", [lead.id]);
      const bare = await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry' and body is null", [lead.id]);
      expect(await send(local, { ...email, id: mid(), from: { address: "boss@agency.example" }, subject: "לא מאומת דרך השב אל" }, true)).toEqual({ status: "stored" });
      await as("admin");
      expect(await count(q, "select 1 from public.email_messages where lead_id = $1 and subject = 'לא מאומת דרך השב אל'", [lead.id])).toBe(0);
      expect(await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry' and body is not null", [lead.id])).toBe(quoted);
      expect(await count(q, "select 1 from public.activities where lead_id = $1 and type = 'inquiry' and body is null", [lead.id])).toBe(bare + 1);
      // aligned with a Reply-To equal to From: proven, attached and marked verified
      expect(await send(local, { ...email, id: mid(), from: { address: "customer@example.com" }, reply_to: { address: "Customer@Example.com", name: "דנה" }, subject: "אותה כתובת" }, true)).toEqual({ status: "stored" });
      await as("admin");
      expect(await count(q, "select 1 from public.email_messages where lead_id = $1 and subject = 'אותה כתובת' and sender_verified", [lead.id])).toBe(1);
      // a NEW lead through an aligned From with another Reply-To is made, but its text is marked unverified
      expect(await send(local, { ...email, id: mid(), from: { address: "boss@agency.example" }, reply_to: { address: "fresh@example.com", name: "חדש" }, subject: "ליד חדש" }, true)).toEqual({ status: "stored" });
      await as("admin");
      expect(await count(q, "select 1 from public.email_messages e join public.leads l on l.id = e.lead_id where l.email = 'fresh@example.com' and not e.sender_verified", [])).toBe(1);
      // the conversation inbox saw it
      expect(await count(q, "select 1 from public.conversation_states where lead_id = $1 and 'email' = any (channels)", [lead.id])).toBe(1);

      // the form is the server's: a person neither changes nor removes it
      const form = (await one<{ id: string }>("select id from public.forms where organization_id = $1 and kind = 'email'", [org])).id;
      await q("savepoint s1");
      await as(owner);
      const changed = await q("update public.forms set name = 'x' where id = $1", [form]).then(() => null, (e: { hint?: string }) => e.hint);
      await q("rollback to savepoint s1");
      expect(changed).toBe("form:email");
      // a new address replaces the old one at once; switching off stops it
      await as(admin);
      const renewed = (await one<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'renew') as r", [org])).r;
      expect(renewed.local_part).not.toBe(local);
      expect(await send(local, { ...email, id: mid() }, true)).toEqual({ status: "unknown_address" });
      await as(owner);
      await q("select public.email_intake_address_set($1, 'off')", [org]);
      expect(await send(renewed.local_part, { ...email, id: mid() }, true)).toEqual({ status: "unknown_address" });
      await as(owner);
      await q("select public.email_intake_address_set($1, 'on')", [org]);
      // an email with no usable sender is refused (counted), stores nothing
      expect(await send(renewed.local_part, { id: mid(), from: { address: "not an address" }, subject: "x" }, true)).toEqual({ status: "refused" });
      // the plan key gates it
      await as("admin");
      await q(`update public.subscriptions set feature_overrides = '{"email_inbound": false}' where organization_id = $1`, [org]);
      expect(await send(renewed.local_part, { id: mid(), from: { address: "a@b.example" } }, true)).toEqual({ status: "not_taken" });
      await as("admin");
      await q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]);
      // leave the business's intake address off, as before this test
      await q("update app.email_inbound_addresses set active = false where organization_id = $1 and kind = 'intake'", [org]);
      return lead.id;
    });
    // the switch keeps its own body
    // a reader of the record reads the text; another business's people do not; no client writes it
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.email_messages where lead_id = $1", [result]))).toBe(3);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.email_messages where lead_id = $1", [result]))).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("update public.email_messages set body = 'x' where lead_id = $1", [result])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("update public.email_messages set sender_verified = true where lead_id = $1", [result])))).code).toBe("42501");
  });

  it("the plan key gates every use; from Basic up", async () => {
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"email_inbound": false}' where organization_id = $1`, [org]));
    expect(await bcc(member, org)).toEqual({ refused: "feature" });
    const local = `bcc-${createHash("md5").update(`plan-${next()}`).digest("hex")}`;
    await asAdmin((q) => q("insert into app.email_inbound_addresses (local_part, organization_id, kind, user_id) values ($1, $2, 'bcc', $3) on conflict do nothing", [local, org, admin.id]));
    const before = await drops(org, "not_taken");
    expect(await inbound(local, { id: mid(), from: { address: admin.email } })).toEqual({ status: "not_taken" });
    expect(await drops(org, "not_taken")).toBe(before + 1);
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    await asAdmin((q) => q("delete from app.email_inbound_addresses where local_part = $1", [local]));
    // the hidden free plan and personal hold false
    const plans = await asAdmin(async (q) => (await q<{ key: string }>("select key from public.plans where (features ->> 'email_inbound')::boolean order by key")).rows.map((r) => r.key));
    expect(plans).toEqual(["basic", "business", "pro"]);
  });

  it("EML-03: the BCC address logs the person's own PROVEN sent mail, only on records the person may edit", async () => {
    const mine = await bcc(member, org);
    expect(mine.local_part).toMatch(/^bcc-[0-9a-f]{32}$/);
    // the same address again; a renewal replaces it
    expect(await bcc(member, org)).toEqual(mine);
    const local = mine.local_part as string;
    const ownLead = await insertLead(member.id, org, { full_name: "ליד שלי", email: "own@cust.example" });
    // in a business where everyone reads everything, a member still edits only their own records
    const othersLead = await insertLead(owner.id, org, { full_name: "ליד של אחר", email: "theirs@cust.example" });
    const sharedLead = await insertLead(owner.id, org, { full_name: "ליד ששותף", email: "shared@cust.example" });
    const viewShared = await insertLead(owner.id, org, { full_name: "ליד בצפייה", email: "viewonly@cust.example" });
    await asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'edit')", [org, sharedLead, member.id]));
    await asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'view')", [org, viewShared, member.id]));
    const ownContact = await contact(member, org, { first_name: "איש קשר", email: "first@cust.example" });
    await asUser(member.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'email', 'second@cust.example')", [org, ownContact]));
    // an outsider's record with the same address
    const foreign = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "own@cust.example" });
    const email = {
      id: mid(),
      from: { address: member.email.toUpperCase(), name: "הנציג" },
      to: ["Own@Cust.example", "theirs@cust.example", "shared@cust.example", "viewonly@cust.example"],
      cc: ["second@cust.example", "nobody@cust.example"],
      subject: "המשך שיחה",
      text: "שלום @[דנה](user:00000000-0000-0000-0000-000000000000)",
    };
    // a From header the provider did not prove is refused and counted, whatever it says
    const unverified = await drops(org, "unverified");
    expect(await inbound(local, email, false)).toEqual({ status: "unverified_sender" });
    expect(await inbound(local, email, null)).toEqual({ status: "unverified_sender" });
    expect(await drops(org, "unverified")).toBe(unverified + 2);
    expect(await emailEntries("lead_id", ownLead)).toBe(0);

    expect(await inbound(local, email)).toEqual({ status: "stored", entries: 3 });
    expect(await emailEntries("lead_id", ownLead)).toBe(1);
    expect(await emailEntries("lead_id", sharedLead)).toBe(1);
    expect(await emailEntries("contact_id", ownContact)).toBe(1);
    // never on a record the person may only read, never in another business
    expect(await emailEntries("lead_id", othersLead)).toBe(0);
    expect(await emailEntries("lead_id", viewShared)).toBe(0);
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
    // the admin edits everything: the other's lead too
    const adminLocal = (await bcc(admin, org)).local_part as string;
    expect(await inbound(adminLocal, { ...email, id: mid(), from: { address: admin.email }, to: ["theirs@cust.example"], cc: [] })).toEqual({ status: "stored", entries: 1 });
    expect(await emailEntries("lead_id", othersLead)).toBe(1);
    // a renewal replaces the address at once
    const renewed = await bcc(member, org, true);
    expect(renewed.local_part).not.toBe(local);
    expect(await inbound(local, { ...email, id: mid() })).toEqual({ status: "unknown_address" });
    // a suspended member's address takes nothing
    await asUser(owner.id, (q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await inbound(renewed.local_part as string, { ...email, id: mid() })).toEqual({ status: "refused" });
    await asUser(owner.id, (q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
  });

  it("EML-03: edit never counts without read: custom roles narrow by view and edit; shares count only under record_sharing", async () => {
    const boss = await createUser("eml-cr-owner");
    const o = await createOrg(boss.id, "עסק תפקידי אימייל");
    const ownOnly = await addMember(o, boss.id, "member", "eml-cr-own");
    const blind = await addMember(o, boss.id, "member", "eml-cr-blind");
    const plain = await addMember(o, boss.id, "member", "eml-cr-plain");
    const mate = await addMember(o, boss.id, "member", "eml-cr-mate");
    await asAdmin(async (q) => {
      await q(`update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{"custom_roles": true, "record_sharing": true, "email_inbound": true}' where organization_id = $1`, [o]);
      const team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות') returning id", [o])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $2, $4), ($1, $2, $5)", [o, team, ownOnly.id, mate.id, plain.id]);
    });
    const role = async (name: string, scopes: unknown) =>
      asUser(boss.id, async (q) => (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, $2, 'member', $3) returning id", [o, name, JSON.stringify(scopes)])).rows[0].id);
    const assign = (user: U, r: string) => asUser(boss.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [o, user.id, r]));
    await assign(ownOnly, await role("רואה רק את שלו", { lead: { view: "own", edit: "team" } }));
    await assign(blind, await role("לא רואה לידים", { lead: { view: "none", edit: "all" } }));
    const teamOf = async (user: U) => asAdmin(async (q) => (await q<{ t: string }>("select team_id as t from public.team_members where organization_id = $1 and user_id = $2", [o, user.id])).rows[0].t);
    const team = await teamOf(mate);
    const lead = async (who: U, email: string) => {
      const id = await insertLead(who.id, o, { full_name: email, email });
      await asAdmin((q) => q("update public.leads set team_id = $2 where id = $1", [id, team]));
      return id;
    };
    const mateLead = await lead(mate, "mate@cr.example");
    const ownLead = await lead(ownOnly, "self@cr.example");
    const blindLead = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, email, owner_id) select $1, s.id, 'עיוור', 'blind@cr.example', $2 from public.lead_statuses s where s.organization_id = $1 and s.kind = 'open' order by s.is_default desc limit 1 returning id", [o, blind.id])).rows[0].id);
    // an edit share on the teammate's lead: the role's edit scope (team) covers it, its view scope (own) does not
    await asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'edit')", [o, mateLead, ownOnly.id]));
    const send = async (user: U, to: string[]) => {
      const local = (await bcc(user, o)).local_part as string;
      return inbound(local, { id: mid(), from: { address: user.email }, to, subject: "שלום", text: "x" });
    };
    const logged = (id: string) => asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and type = 'email' and metadata ->> 'kind' = 'email_bcc'", [id]));
    // view own, edit team: its own lead yes, the teammate's (edit share, team edit scope, but no view) never
    expect(await send(ownOnly, ["self@cr.example", "mate@cr.example"])).toEqual({ status: "stored", entries: 1 });
    expect(await logged(ownLead)).toBe(1);
    expect(await logged(mateLead)).toBe(0);
    // view none: not even a lead the person owns
    expect(await send(blind, ["blind@cr.example"])).toEqual({ status: "ignored" });
    expect(await logged(blindLead)).toBe(0);
    // a plain member with an edit share logs on the shared lead while the plan holds record_sharing ...
    await asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, 'edit')", [o, mateLead, plain.id]));
    expect(await send(plain, ["mate@cr.example"])).toEqual({ status: "stored", entries: 1 });
    expect(await logged(mateLead)).toBe(1);
    // ... and not once the business dropped to a plan without sharing (the share is kept, but no longer honoured)
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = feature_overrides || '{"record_sharing": false}' where organization_id = $1`, [o]));
    expect(await send(plain, ["mate@cr.example"])).toEqual({ status: "ignored" });
    expect(await logged(mateLead)).toBe(1);
  });

  const sentJob = async (lead: string) => {
    const job = await asAdmin(async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [org, JSON.stringify({ channel: "email", lead_id: lead, message_type: "requested_document" })],
        )
      ).rows[0],
    );
    const local = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, null) as l", [job.id, job.lease_id])).rows[0].l);
    return { job, local };
  };
  const sentMessage = (lead: string, job: string) =>
    asAdmin((q) =>
      q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)",
        [org, lead, `out-${next()}`, job],
      ),
    );

  it("EML-04: a reply token stores the reply (with the sender's verdict) on the record of the sent email, and follows a conversion", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "לקוח מגיב", email: "reply@cust.example" });
    const { job, local } = await sentJob(lead);
    // the token is issued only on the job's live lease
    expect(await asAdmin(async (q) => (await q<{ l: string | null }>("select app.email_reply_token_mint($1, gen_random_uuid(), null) as l", [job.id])).rows[0].l)).toBeNull();
    expect(local).toMatch(/^reply\+[0-9a-f]{32}$/);
    // only the SHA-256 is kept
    const hash = createHash("sha256").update(local.slice(6)).digest("hex");
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_tokens where job_id = $1 and token_sha256 = $2", [job.id, hash]))).toBe(1);
    const reply = { id: mid(), from: { address: "reply@cust.example" }, subject: "Re: המסמך", text: "תודה!" };
    // no message row for the job yet: nothing is stored
    expect(await inbound(local, reply)).toEqual({ status: "ignored" });
    await sentMessage(lead, job.id);
    // a reply is token-based: an unproven sender is stored, marked as such
    expect(await inbound(local, { ...reply, id: mid() }, false)).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and body = 'תודה!' and not sender_verified", [lead]))).toBe(1);
    // a conversion moves the text with its message
    const converted = await contact(owner, org, { first_name: "לקוח מגיב" });
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, converted]));
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where contact_id = $1 and lead_id is null", [converted]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where contact_id = $1 and direction = 'inbound' and channel = 'email'", [converted]))).toBe(1);
    // the next reply goes to the contact the message moved to
    expect(await inbound(local, { ...reply, id: mid(), text: "עוד שאלה" })).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where contact_id = $1 and body = 'עוד שאלה' and sender_verified", [converted]))).toBe(1);
    // the business's other members who read the contact see it; another business's people do not
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.email_messages where contact_id = $1", [converted]))).toBe(2);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.email_messages where contact_id = $1", [converted]))).toBe(0);
    // a token lives 180 days
    await asAdmin((q) => q("update app.email_reply_tokens set created_at = now() - interval '181 days' where job_id = $1", [job.id]));
    expect(await inbound(local, { ...reply, id: mid() })).toEqual({ status: "unknown_address" });
  });

  it("a repeat delivery of a message already kept under another of our addresses answers duplicate and keeps nothing", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "שני מענים", email: "twice@cust.example" });
    const first = await sentJob(lead);
    const second = await sentJob(lead);
    await sentMessage(lead, first.job.id);
    await sentMessage(lead, second.job.id);
    const reply = { id: mid(), from: { address: "twice@cust.example" }, subject: "Re", text: "פעם אחת" };
    const failedBefore = await drops(org, "failed");
    expect(await inbound(first.local, reply)).toEqual({ status: "stored" });
    expect(await inbound(second.local, reply)).toEqual({ status: "duplicate" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead]))).toBe(1);
    // not a drop, and the attempt kept nothing (it may be tried again and answers the same)
    expect(await drops(org, "failed")).toBe(failedBefore);
    expect(await asAdmin((q) => count(q, "select 1 from app.email_inbound_seen where local_part = $1", [second.local]))).toBe(0);
    expect(await inbound(second.local, reply)).toEqual({ status: "duplicate" });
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

  it("retention: the hand-pasted delete removes old seen ids, expired tokens and old day counters, and keeps the rest", async () => {

    const ids = await asAdmin(async (q) => {
      await q("insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part, created_at) values ($1, 'fake_inbound', 'old-seen', 'x', now() - interval '31 days'), ($1, 'fake_inbound', 'new-seen', 'x', now() - interval '29 days')", [org]);
      await q("insert into app.email_reply_tokens (token_sha256, organization_id, job_id, created_at) values (repeat('a', 64), $1, gen_random_uuid(), now() - interval '181 days'), (repeat('b', 64), $1, gen_random_uuid(), now() - interval '179 days')", [org]);
      await q("insert into app.email_inbound_drop_days (organization_id, day, failed) values ($1, ((now() at time zone 'UTC') - interval '14 months')::date, 1), ($1, ((now() at time zone 'UTC') - interval '12 months')::date, 1)", [org]);
      await q("insert into app.email_inbound_unknown_days (day, n) values (((now() at time zone 'UTC') - interval '14 months')::date, 1) on conflict do nothing");
      return null;
    });
    expect(ids).toBeNull();
    // the runner calls the pasted function (present in this build)
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.run_email_inbound_purge() as n")).rows[0].n)).toBeGreaterThanOrEqual(4);
    const left = await asAdmin(async (q) => ({
      seen: (await q<{ id: string }>("select provider_message_id as id from app.email_inbound_seen where organization_id = $1 and provider_message_id in ('old-seen', 'new-seen')", [org])).rows.map((r) => r.id),
      tokens: (await q<{ t: string }>("select left(token_sha256, 1) as t from app.email_reply_tokens where token_sha256 in (repeat('a', 64), repeat('b', 64))")).rows.map((r) => r.t),
      days: await count(q, "select 1 from app.email_inbound_drop_days where organization_id = $1 and day < ((now() at time zone 'UTC') - interval '13 months')::date", [org]),
      kept: await count(q, "select 1 from app.email_inbound_drop_days where organization_id = $1 and day = ((now() at time zone 'UTC') - interval '12 months')::date", [org]),
      unknown: await count(q, "select 1 from app.email_inbound_unknown_days where day < ((now() at time zone 'UTC') - interval '13 months')::date"),
    }));
    expect(left).toEqual({ seen: ["new-seen"], tokens: ["b"], days: 0, kept: 1, unknown: 0 });

    // nobody but the server runs it
    expect((await pgError(asService((q) => q("select app.email_inbound_purge_rows(10)")))).code).toBe("42501");
  });
});
