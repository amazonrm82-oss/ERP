import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

/**
 * ECM-03 (owner 28 December 2026, answer (995) א with conditions): the site widget's form dressed as a chat. The visitor must
 * leave a phone or an email and a message; the send goes through site_widget_submit and intake_submit's path (a new lead or a
 * repeat inquiry); in chat mode the message is also kept as one inbound public.messages row of channel 'site' with its text in
 * public.site_chat_messages, so it opens the conversation in the inbox. No visitor id, nothing beyond the status is answered,
 * no business reaches another's records.
 */
describe("site chat (ECM-03)", () => {
  let owner: U, admin: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let chat: { id: string; token: string };
  let plain: { id: string; token: string };
  let seq = 0;
  const hash = () => `sc-${process.pid}-${++seq}`.padStart(64, "0");
  const phone = () => `050-7${String(process.pid % 1000).padStart(3, "0")}${String(++seq).padStart(3, "0")}`;

  const makeWidget = (who: U, o: string, values: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: o, name: "האתר", ...values };
      const cols = Object.keys(row);
      return (
        await q<{ id: string; token: string }>(
          `insert into public.site_widgets (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id, token`,
          Object.values(row),
        )
      ).rows[0];
    });
  const view = (token: string) => asService(async (q) => (await q<{ r: Answer }>("select public.site_widget_public($1, null) as r", [token])).rows[0].r);
  const submit = (token: string, payload: Record<string, unknown>, spam = false) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.site_widget_submit($1, $2, $3, 'test', $4) as r", [token, JSON.stringify(payload), hash(), spam])).rows[0].r);
  const siteMessages = (o: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; lead_id: string | null; contact_id: string | null; direction: string; status: string; provider: string | null; kind: string | null; body: string | null }>(
          `select m.id, m.lead_id, m.contact_id, m.direction, m.status, m.provider, m.template_code as kind, t.body
             from public.messages m left join public.site_chat_messages t on t.organization_id = m.organization_id and t.message_id = m.id
            where m.organization_id = $1 and m.channel = 'site' order by m.created_at, m.id`,
          [o],
        )
      ).rows,
    );
  const leadByPhone = (o: string, p: string) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and phone = $2", [o, p])).rows[0]?.id ?? null);

  beforeAll(async () => {
    owner = await createUser("sc-owner");
    org = await createOrg(owner.id, "עסק הצ'אט");
    admin = await addMember(org, owner.id, "admin", "sc-admin");
    member = await addMember(org, owner.id, "member", "sc-member");
    outsider = await createUser("sc-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q(`update public.subscriptions set limit_overrides = '{"max_site_widgets": 20}' where organization_id = any($1)`, [[org, otherOrg]]);
    });
    chat = await makeWidget(owner, org, { name: "צ'אט", chat_mode: true });
    plain = await makeWidget(owner, org, { name: "טופס" });
  });

  it("owners and admins switch the chat on; a member cannot; the public answer says only whether it is a chat", async () => {
    expect(await view(chat.token)).toMatchObject({ form: true, chat: true });
    expect(await view(plain.token)).toMatchObject({ form: true, chat: false });
    await asUser(admin.id, (q) => q("update public.site_widgets set chat_mode = true where id = $1", [plain.id]));
    expect(await view(plain.token)).toMatchObject({ chat: true });
    await asUser(admin.id, (q) => q("update public.site_widgets set chat_mode = false where id = $1", [plain.id]));
    const changed = await asUser(member.id, async (q) => (await q("update public.site_widgets set chat_mode = true where id = $1", [plain.id])).rowCount);
    expect(changed).toBe(0);
    // a widget without its form is never a chat
    const noForm = await makeWidget(owner, org, { name: "בלי טופס", chat_mode: true, show_form: false });
    expect(await view(noForm.token)).toMatchObject({ form: false, chat: false });
    const text = JSON.stringify(await view(chat.token));
    for (const secret of [chat.id, chat.token, org]) expect(text).not.toContain(secret);
  });

  it("a chat message needs its text and a valid phone or email; the name is optional; the short form needs a name", async () => {
    expect(await pgError(submit(chat.token, { phone: phone() }))).toMatchObject({ code: "22023", hint: "site_chat:incomplete" });
    expect(await pgError(submit(chat.token, { phone: phone(), message: " \u0001\u200f\u202e\ufeff " }))).toMatchObject({ code: "22023", hint: "site_chat:incomplete" });
    expect(await pgError(submit(chat.token, { full_name: "בלי דרך חזרה", message: "שלום" }))).toMatchObject({ code: "22023", hint: "site_chat:incomplete" });
    // the way back is judged by the database: a phone that is not a number, an email that is not an address
    expect(await pgError(submit(chat.token, { phone: "12", message: "שלום" }))).toMatchObject({ code: "22023", hint: "site_chat:incomplete" });
    expect(await pgError(submit(chat.token, { email: "not-an-address", message: "שלום" }))).toMatchObject({ code: "22023", hint: "site_chat:incomplete" });
    expect(await submit(chat.token, { email: `chat-${process.pid}-${++seq}@example.test`, message: "באימייל" })).toEqual({ status: "accepted" });
    // the short form (not a chat) asks for a name, by the widget's stored mode whatever the visitor sends
    expect(await pgError(submit(plain.token, { phone: phone(), message: "בלי שם", chat: true }))).toMatchObject({ code: "22023", hint: "site_widget:name" });
    const p = phone();
    expect(await submit(chat.token, { phone: p, message: "מה השעות שלכם?" })).toEqual({ status: "accepted" });
    expect(await leadByPhone(org, p)).not.toBeNull();
  });

  it("a new inquiry: one lead, one inbound site message with the text, an open conversation; the answer is the status only", async () => {
    const p = phone();
    const answer = await submit(chat.token, { full_name: "גלית", phone: p, message: "\u200fשלום,\nאפשר\u200b הצעת מחיר?\u0007\u2066", attribution: { utm_source: "site" } });
    expect(answer).toEqual({ status: "accepted" });
    const lead = await leadByPhone(org, p);
    expect(lead).not.toBeNull();
    const mine = (await siteMessages(org)).filter((m) => m.lead_id === lead);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ contact_id: null, direction: "inbound", status: "received", provider: null, kind: "site_chat.new", body: "שלום,\nאפשר הצעת מחיר?" });
    const state = await asAdmin(async (q) =>
      (await q<{ status: string; channels: string[]; last_direction: string }>("select status, channels, last_direction from public.conversation_states where organization_id = $1 and lead_id = $2", [org, lead])).rows[0],
    );
    expect(state).toEqual({ status: "open", channels: ["site"], last_direction: "inbound" });
  });

  it("a repeat inquiry reopens the same record's conversation but never writes the unproven text into it (owner (996) א's rule)", async () => {
    const p = phone();
    await submit(chat.token, { phone: p, message: "ראשונה" });
    const lead = (await leadByPhone(org, p))!;
    await asAdmin((q) => q("update public.conversation_states set status = 'closed' where organization_id = $1 and lead_id = $2", [org, lead]));
    await submit(chat.token, { phone: p, message: "שנייה, מישהו אחר" });
    const mine = (await siteMessages(org)).filter((m) => m.lead_id === lead);
    expect(mine.map((m) => [m.kind, m.body])).toEqual([
      ["site_chat.new", "ראשונה"],
      ["site_chat.repeat", null],
    ]);
    expect(await asAdmin((q) => count(q, "select 1 from public.site_chat_messages where organization_id = $1 and body like '%מישהו אחר%'", [org]))).toBe(0);
    // the conversation reopened; the text is in intake's inquiry entry on the timeline, as every public form's
    const status = await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.conversation_states where organization_id = $1 and lead_id = $2", [org, lead])).rows[0].s);
    expect(status).toBe("open");
    const contact = (await asUser(owner.id, async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1) as r", [lead])).rows[0].r)).contact_id;
    // the messages and the kept text moved with the conversion (leads_messages_convert, messages_site_chat_follow)
    expect((await siteMessages(org)).filter((m) => m.contact_id === contact).map((m) => m.body)).toEqual(["ראשונה", null]);
    expect(await asAdmin((q) => count(q, "select 1 from public.site_chat_messages where organization_id = $1 and contact_id = $2", [org, contact]))).toBe(1);
    // a converted lead's repeat inquiry lands on its contact, as a repeat
    await submit(chat.token, { phone: p, message: "שלישית" });
    const after = (await siteMessages(org)).filter((m) => m.contact_id === contact);
    expect(after.map((m) => m.kind)).toEqual(["site_chat.new", "site_chat.repeat", "site_chat.repeat"]);
  });

  it("nothing is kept outside chat mode, for spam, or past 20 site messages a record an hour", async () => {
    const before = (await siteMessages(org)).length;
    const p1 = phone();
    expect(await submit(plain.token, { full_name: "טופס רגיל", phone: p1, message: "שלום" })).toEqual({ status: "accepted" });
    expect(await leadByPhone(org, p1)).not.toBeNull();
    // spam: answered like the rest, nothing kept (the honeypot is handed over as spam with nothing in it)
    expect(await submit(chat.token, {}, true)).toEqual({ status: "spam" });
    expect((await siteMessages(org)).length).toBe(before);

    const p2 = phone();
    await submit(chat.token, { phone: p2, message: "1" });
    const lead = (await leadByPhone(org, p2))!;
    await asAdmin(async (q) => {
      for (let i = 0; i < 19; i += 1) {
        await q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'site', 'inbound', 'received')", [org, lead]);
      }
    });
    expect(await submit(chat.token, { phone: p2, message: "21" })).toEqual({ status: "accepted" });
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where organization_id = $1 and lead_id = $2 and channel = 'site'", [org, lead]))).toBe(20);
  });

  it("no cross-business reach: a widget's messages are its own business's; the keeping function is not callable", async () => {
    const theirs = await makeWidget(outsider, otherOrg, { chat_mode: true });
    const p = phone();
    await submit(theirs.token, { phone: p, message: "לעסק האחר" });
    expect(await leadByPhone(org, p)).toBeNull();
    expect((await siteMessages(otherOrg)).map((m) => m.body)).toEqual(["לעסק האחר"]);
    expect((await siteMessages(org)).some((m) => m.body === "לעסק האחר")).toBe(false);
    // nobody but the server reads another business's texts
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.site_chat_messages where organization_id = $1", [otherOrg]))).toBe(0);
    for (const role of ["authenticated", "service_role", "anon"]) {
      const ok = await asAdmin(async (q) =>
        (await q<{ ok: boolean }>("select has_function_privilege($1, 'app.site_chat_record(uuid, jsonb, text)', 'execute') as ok", [role])).rows[0].ok,
      );
      expect(ok, role).toBe(false);
    }
    const timeout = await asAdmin(async (q) =>
      (await q<{ c: string[] }>("select proconfig as c from pg_proc where oid = 'public.site_widget_submit(text, jsonb, text, text, boolean)'::regprocedure")).rows[0].c,
    );
    expect(timeout).toContain("statement_timeout=60s");
  });
});
