import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * WA-02, WA-03, WAB-04 (WhatsApp part one, owner (523) א; questions 747-751 built as (א)): the connection on
 * public.integrations, the webhook's one service_role function public.whatsapp_inbound, the text of a message in
 * public.whatsapp_messages, and the ad of a click-to-WhatsApp lead. Nothing beyond what is needed is returned, no business
 * reaches another's number, messages or records, and the definer bodies are pinned.
 */
describe("WhatsApp inbound (WA-02, WA-03, WAB-04)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string, otherNumber: string;
  let conn: string;
  let seq = (process.pid % 100000) * 1000;
  const next = () => (seq += 1);
  const msgId = () => `wamid.TEST${next()}AAA=`;
  const phone = () => `9725${String(40000000 + next()).slice(-8)}`;

  const inbound = (num: string, messages: unknown[], statuses: unknown[] = []) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, $3) as r", [num, JSON.stringify(messages), JSON.stringify(statuses)])).rows[0].r);
  const connect = async (who: U, o: string, num: string) =>
    asUser(who.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', $3) returning id",
          [o, num, JSON.stringify({ waba_id: "123", display_phone: "+972 50-000-0000" })],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, made, envelope(`VG9rZW4${o.slice(0, 4)}`)]);
      return made;
    });
  // question 752: the proof that a business holds a number is server-only and nothing in this branch sets it; the tests set
  // it as the future proof would, with the admin connection
  // touch_row keeps created_at: back-dating is a test-only write with the triggers off
  const backdate = (lead: string) =>
    asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.leads set created_at = now() - interval '3 years' where id = $1", [lead]);
    });
  const verify = (id: string) => asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [id]));
  const messageOf = (providerId: string) =>
    asAdmin(async (q) =>
      (
        await q<Answer>(
          `select m.lead_id, m.contact_id, m.channel, m.direction, m.status, m.provider, w.message_type, w.body, w.lead_id as w_lead, w.contact_id as w_contact
             from public.messages m left join public.whatsapp_messages w on w.organization_id = m.organization_id and w.message_id = m.id
            where m.provider = 'whatsapp_cloud' and m.provider_message_id = $1`,
          [providerId],
        )
      ).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("wa-owner");
    org = await createOrg(owner.id, "עסק הוואטסאפ");
    admin = await addMember(org, owner.id, "admin", "wa-admin");
    member = await addMember(org, owner.id, "member", "wa-member");
    viewer = await addMember(org, owner.id, "viewer", "wa-viewer");
    outsider = await createUser("wa-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    number = String(100000000000 + next());
    otherNumber = String(100000000000 + next());
    conn = await connect(owner, org, number);
    await verify(conn);
    await verify(await connect(outsider, otherOrg, otherNumber));
  });

  it("a connection: digits only, owners and admins, one live connection per number, the plan key and the number quota", async () => {
    const row = await asUser(owner.id, async (q) => (await q<Answer>("select provider, status, external_id from public.integrations where id = $1", [conn])).rows[0]);
    expect(row).toEqual({ provider: "whatsapp_cloud", status: "connected", external_id: number });
    expect(
      await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', 'abc', 'x')", [org]))),
    ).toMatchObject({ hint: "integration:phone_number_id" });
    // a member is refused by RLS, never told about the plan
    expect(
      (await pgError(asUser(member.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', '55', 'x')", [org])))).code,
    ).toBe("42501");
    // another business's VERIFIED number: a second connection may go live but stays unverified, takes nothing, and can
    // never be verified while the other one holds the number
    const taken = await asUser(admin.id, async (q) =>
      (await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', $2, 'x') returning id", [org, otherNumber])).rows[0].id,
    );
    await asUser(admin.id, (q) => q("select public.integration_secret_set($1, $2, $3, 1)", [org, taken, envelope("QQQQQQQQ")]));
    expect((await pgError(verify(taken))).code).toBe("23505");
    await asUser(admin.id, (q) => q("delete from public.integrations where id = $1", [taken]));
    // the number quota (pro trial: 3); over it = limit
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"max_whatsapp_numbers": 1}' where organization_id = $1`, [org]));
    expect(
      await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', '77', 'x')", [org]))),
    ).toMatchObject({ hint: "limit:max_whatsapp_numbers" });
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{}', feature_overrides = '{"whatsapp_inbox": false}' where organization_id = $1`, [org]));
    expect(
      await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', '78', 'x')", [org]))),
    ).toMatchObject({ hint: "feature:whatsapp_inbox" });
    // without the key nothing is taken in
    expect(await inbound(number, [{ id: msgId(), from: phone(), type: "text", body: "שלום" }])).toEqual({ status: "not_taken" });
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    // (750) ב from Basic up: personal and the hidden free plan hold false
    const plans = await asAdmin(async (q) => (await q<{ key: string }>("select key from public.plans where (features ->> 'whatsapp_inbox')::boolean order by key")).rows.map((r) => r.key));
    expect(plans).toEqual(["basic", "business", "pro"]);
    const off = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'whatsapp_inbox' as v from public.plans where key in ('personal', 'free') order by key")).rows);
    expect(off).toEqual([{ key: "free", v: false }, { key: "personal", v: false }]);
    // a business on the personal plan is refused
    const plan = await asAdmin(async (q) => (await q<{ p: string }>("select plan_key as p from public.subscriptions where organization_id = $1", [org])).rows[0].p);
    await asAdmin((q) => q("update public.subscriptions set plan_key = 'personal' where organization_id = $1", [org]));
    expect(
      await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'whatsapp_cloud', '79', 'x')", [org]))),
    ).toMatchObject({ hint: "feature:whatsapp_inbox" });
    expect(await inbound(number, [{ id: msgId(), from: phone(), type: "text", body: "שלום" }])).toEqual({ status: "not_taken" });
    await asAdmin((q) => q("update public.subscriptions set plan_key = $2 where organization_id = $1", [org, plan]));
  });

  it("question 752, fail closed: an unverified connection takes nothing, blocks nobody, and no client sets the proof", async () => {
    const shared = String(100000000000 + next());
    const mine = await connect(owner, org, shared);
    const theirs = await connect(outsider, otherOrg, shared);
    // two businesses hold the same unverified number, both live
    const live = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.integrations where external_id = $1 and status = 'connected' and verified_at is null", [shared])).rows[0].n);
    expect(Number(live)).toBe(2);
    const id = msgId();
    expect(await inbound(shared, [{ id, from: phone(), type: "text", body: "שלום" }], [{ id: "wamid.X", status: "read" }])).toEqual({ status: "not_taken" });
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where provider = 'whatsapp_cloud' and provider_message_id = $1", [id]))).toBe(0);
    // no client sets the proof, not even the business owner, on insert or update
    expect((await pgError(asUser(owner.id, (q) => q("update public.integrations set verified_at = now() where id = $1", [mine])))).code).toBe("42501");
    expect(
      (await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name, verified_at) values ($1, 'whatsapp_cloud', '4242', 'x', now())", [org])))).code,
    ).toBe("42501");
    // once one of them is verified, that one takes the number's messages; the other stays unverified and cannot be verified
    await verify(theirs);
    expect(await inbound(shared, [{ id, from: phone(), type: "text", body: "שלום" }])).toMatchObject({ status: "ok", received: 1 });
    expect(await asAdmin(async (q) => (await q<{ org: string }>("select organization_id as org from public.messages where provider_message_id = $1", [id])).rows[0].org)).toBe(otherOrg);
    expect((await pgError(verify(mine))).code).toBe("23505");
    for (const c of [mine, theirs]) await asAdmin((q) => q("delete from public.integrations where id = $1", [c]));
  });

  it("an unknown number makes a lead through the intake: the business's WhatsApp form, the source WhatsApp, the text kept", async () => {
    const from = phone();
    const id = msgId();
    const answer = await inbound(number, [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", body: "שלום, אפשר פרטים?", name: "דנה כהן" }]);
    expect(answer).toEqual({ status: "ok", received: 1, duplicates: 0, ignored: 0, retry: 0, failed: 0, refused: 0, statuses: 0, optouts: 0 });
    const message = await messageOf(id);
    expect(message).toMatchObject({ contact_id: null, channel: "whatsapp", direction: "inbound", status: "received", provider: "whatsapp_cloud", message_type: "text", body: "שלום, אפשר פרטים?" });
    expect(message.w_lead).toBe(message.lead_id);
    const lead = await asAdmin(async (q) =>
      (
        await q<Answer>(
          `select l.full_name, l.phone_e164, l.message, s.name as source, s.kind as source_kind, f.kind as form_kind
             from public.leads l join public.lead_sources s on s.organization_id = l.organization_id and s.id = l.source_id
             join public.form_submissions fs on fs.organization_id = l.organization_id and fs.lead_id = l.id
             join public.forms f on f.organization_id = fs.organization_id and f.id = fs.form_id
            where l.organization_id = $1 and l.id = $2`,
          [org, message.lead_id],
        )
      ).rows[0],
    );
    expect(lead).toEqual({ full_name: "דנה כהן", phone_e164: `+${from}`, message: "שלום, אפשר פרטים?", source: "WhatsApp", source_kind: "whatsapp", form_kind: "whatsapp" });
    // the same message again is not stored twice; a second message of the same number goes to the same open lead
    expect(await inbound(number, [{ id, from, type: "text", body: "שלום, אפשר פרטים?" }])).toMatchObject({ received: 0, duplicates: 1 });
    const second = msgId();
    expect(await inbound(number, [{ id: second, from, type: "image" }])).toMatchObject({ received: 1 });
    expect(await messageOf(second)).toMatchObject({ lead_id: message.lead_id, message_type: "image", body: null });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and phone_e164 = $2", [org, `+${from}`]))).toBe(1);
    // one WhatsApp form per business, made by the server; a person neither makes, changes nor removes it
    expect(await asAdmin((q) => count(q, "select 1 from public.forms where organization_id = $1 and kind = 'whatsapp'", [org]))).toBe(1);
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.forms (organization_id, kind, name) values ($1, 'whatsapp', 'x')", [org])))).toMatchObject({ hint: "form:whatsapp" });
    expect(await pgError(asUser(owner.id, (q) => q("update public.forms set name = 'x' where organization_id = $1 and kind = 'whatsapp'", [org])))).toMatchObject({ hint: "form:whatsapp" });
    expect(await pgError(asUser(owner.id, (q) => q("delete from public.forms where organization_id = $1 and kind = 'whatsapp'", [org])))).toMatchObject({ hint: "form:whatsapp" });
  });

  it("a known number: an open lead first, then a contact (also a further phone); a reaction from an unknown number makes nothing", async () => {
    const contactPhone = phone();
    const contact = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'איש', $2) returning id", [org, `+${contactPhone}`])).rows[0].id,
    );
    // without an open lead the message goes to the contact
    const a = msgId();
    await inbound(number, [{ id: a, from: contactPhone, type: "text", body: "היי" }]);
    expect(await messageOf(a)).toMatchObject({ contact_id: contact, lead_id: null, w_contact: contact });
    // (749) ב an open lead with the same number wins over the contact
    const openLead = await insertLead(owner.id, org, { full_name: "ליד פתוח", phone: `+${contactPhone}` });
    const a2 = msgId();
    await inbound(number, [{ id: a2, from: contactPhone, type: "text", body: "שוב" }]);
    expect(await messageOf(a2)).toMatchObject({ lead_id: openLead, contact_id: null, w_lead: openLead });
    const further = phone();
    await asUser(owner.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', $3)", [org, contact, `+${further}`]));
    const b = msgId();
    await inbound(number, [{ id: b, from: further, type: "text", body: "מהמספר השני" }]);
    expect(await messageOf(b)).toMatchObject({ contact_id: contact });
    const leadPhone = phone();
    const lead = await insertLead(owner.id, org, { full_name: "ליד", phone: `+${leadPhone}` });
    const c = msgId();
    await inbound(number, [{ id: c, from: leadPhone, type: "text", body: "ללידים" }]);
    expect(await messageOf(c)).toMatchObject({ lead_id: lead, contact_id: null });
    const before = await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1", [org]));
    expect(await inbound(number, [{ id: msgId(), from: phone(), type: "reaction" }])).toMatchObject({ received: 0, ignored: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1", [org]))).toBe(before);
  });

  it("one bad entry never fails the post; malformed input is refused; an unknown number id stores nothing", async () => {
    const good = msgId();
    const answer = await inbound(number, [{ id: "bad id with spaces", from: phone(), type: "text" }, { id: good, from: "abc", type: "text" }, { id: msgId(), from: phone(), type: "text", body: "תקין" }]);
    expect(answer).toMatchObject({ received: 1, failed: 2 });
    expect(await inbound("12ab", [])).toEqual({ refused: "number" });
    expect(await inbound("999999999999999", [{ id: msgId(), from: phone(), type: "text", body: "x" }])).toEqual({ status: "unknown_number" });
    const many = Array.from({ length: 501 }, () => ({ id: msgId(), from: phone(), type: "text" }));
    expect(await inbound(number, many)).toEqual({ refused: "items" });
  });

  it("statuses settle an outbound message forward only, for the business's own messages", async () => {
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'יעד') returning id", [org])).rows[0].id);
    const out = msgId();
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, contact_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'whatsapp', 'outbound', 'sent', 'whatsapp_cloud', $3)", [org, contact, out]),
    );
    const status = async () => asAdmin(async (q) => (await q<{ status: string }>("select status from public.messages where provider_message_id = $1", [out])).rows[0].status);
    expect(await inbound(number, [], [{ id: out, status: "read" }])).toMatchObject({ statuses: 1 });
    expect(await status()).toBe("read");
    // never backwards, and never failed after it was read
    await inbound(number, [], [{ id: out, status: "delivered" }, { id: out, status: "failed", code: "131026" }]);
    expect(await status()).toBe("read");
    // another business's number cannot touch it
    expect(await inbound(otherNumber, [], [{ id: out, status: "failed" }])).toMatchObject({ statuses: 0 });
  });

  it("WAB-04: a new lead from a click-to-WhatsApp ad keeps the ad; a known record moves only its last source", async () => {
    const from = phone();
    const id = msgId();
    const referral = { source_id: "120200000001", source_type: "ad", source_url: "https://fb.me/abc", headline: "מבצע החורף", ctwa_clid: "ARAkLkA8rmlFeiCk-QTw_x" };
    await inbound(number, [{ id, from, type: "text", body: "ראיתי את המודעה", referral }]);
    const { lead_id: leadId } = await messageOf(id);
    const lead = await asAdmin(async (q) => (await q<Answer>("select ctwa_clid, utm, campaign from public.leads where id = $1", [leadId])).rows[0]);
    expect(lead).toMatchObject({ ctwa_clid: "ARAkLkA8rmlFeiCk-QTw_x", campaign: "מבצע החורף" });
    expect(lead.utm).toMatchObject({ utm_source: "whatsapp", utm_medium: "ctwa", utm_campaign: "מבצע החורף", utm_content: "120200000001" });
    // a known lead with a first source keeps it; only its last source moves
    const knownPhone = phone();
    const source = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_sources where organization_id = $1 and kind = 'phone' limit 1", [org])).rows[0].id);
    const known = await insertLead(owner.id, org, { full_name: "ותיק", phone: `+${knownPhone}`, source_id: source, campaign: "ישן" });
    await inbound(number, [{ id: msgId(), from: knownPhone, type: "text", body: "שוב", referral }]);
    const after = await asAdmin(async (q) =>
      (await q<Answer>("select l.source_id, l.campaign, l.last_campaign, s.kind as last_kind from public.leads l join public.lead_sources s on s.id = l.last_source_id where l.id = $1", [known])).rows[0],
    );
    expect(after).toEqual({ source_id: source, campaign: "ישן", last_campaign: "מבצע החורף", last_kind: "whatsapp" });
  });

  it("the text is read by whoever reads the record, written by nobody, and goes with the record", async () => {
    const from = phone();
    const id = msgId();
    await inbound(number, [{ id, from, type: "text", body: "סודי" }]);
    const { lead_id: leadId } = await messageOf(id);
    // the lead is owned by the distribution; whoever reads it reads the text
    const reads = async (u: U) => asUser(u.id, (q) => count(q, "select 1 from public.whatsapp_messages where organization_id = $1 and lead_id = $2", [org, leadId]));
    expect(await reads(owner)).toBe(1);
    expect(await reads(outsider)).toBe(0);
    expect(await asAnon((q) => pgError(q("select 1 from public.whatsapp_messages")))).toMatchObject({ code: "42501" });
    for (const u of [owner, admin, member, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("update public.whatsapp_messages set body = 'x' where lead_id = $1", [leadId])))).code, u.email).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("delete from public.whatsapp_messages where lead_id = $1", [leadId])))).code, u.email).toBe("42501");
    }
    // the record's purge takes the text with it
    await asAdmin((q) => q("delete from public.leads where id = $1", [leadId]));
    expect(await asAdmin((q) => count(q, "select 1 from public.whatsapp_messages where lead_id = $1", [leadId]))).toBe(0);
  });

  it("a merge moves the text with its messages", async () => {
    const keep = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'שומר') returning id", [org])).rows[0].id);
    const dupPhone = phone();
    const dup = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'כפול', $2) returning id", [org, `+${dupPhone}`])).rows[0].id,
    );
    const id = msgId();
    await inbound(number, [{ id, from: dupPhone, type: "text", body: "לפני המיזוג" }]);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
    expect(await messageOf(id)).toMatchObject({ contact_id: keep, w_contact: keep, body: "לפני המיזוג" });
  });

  it("review H1: the limits are taken in their own short call, never inside the intake work", async () => {
    const take = (num: string, n: number) => asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound_rate_take($1, $2) as r", [num, n])).rows[0].r);
    expect(await take(number, 1)).toEqual({ ok: true });
    expect(await take(number, 0)).toEqual({ ok: true });
    expect(await take("12ab", 1)).toEqual({ refused: "input" });
    expect(await take(number, 501)).toEqual({ refused: "input" });
    // an unknown number counts only in the total
    expect(await take("999999999999999", 1)).toEqual({ ok: true });
    // the business's 600 a minute: once over, refused (the counter row is set to this minute's cap first)
    await asAdmin((q) =>
      q("insert into app.whatsapp_inbound_counts (scope, minute, n) values ($1, date_trunc('minute', now()), 600) on conflict (scope) do update set minute = excluded.minute, n = 600", [`org:${org}`]),
    );
    expect(await take(number, 1)).toEqual({ rate_limited: true });
    // the other business is not held by it
    expect(await take(otherNumber, 1)).toEqual({ ok: true });
    await asAdmin((q) => q("update app.whatsapp_inbound_counts set n = 0 where scope = $1", [`org:${org}`]));
    // the intake function itself takes no counter, so no counter row is held across its work
    const src = await asAdmin(async (q) => (await q<{ s: string }>("select prosrc as s from pg_proc where proname = 'whatsapp_inbound' and pronamespace = 'public'::regnamespace")).rows[0].s);
    expect(src).not.toContain("whatsapp_inbound_take");
    expect((await pgError(asUser(owner.id, (q) => q("select public.whatsapp_inbound_rate_take('1', 1)")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.whatsapp_inbound_rate_take('1', 1)")))).code).toBe("42501");
  });

  it("review H2: an inbound message keeps a lead from the retention policy and is activity for the no-activity trigger", async () => {
    const from = phone();
    const lead = await insertLead(owner.id, org, { full_name: "ישן", phone: `+${from}` });
    await backdate(lead);
    const candidate = () =>
      asAdmin((q) => count(q, "select 1 from app.lead_retention_candidates($1, now() - interval '1 year', $2)", [org, lead]));
    expect(await candidate()).toBe(1);
    // no activity: the last activity is its creation
    const facts = () =>
      asAdmin(async (q) => (await q<{ r: Answer }>("select app.automation_run_facts('no_activity', '{}', 'lead', $1, $2, 'x') as r", [org, lead])).rows[0].r);
    const before = (await facts()).last_at as string;
    // review L5: a reaction (or a WhatsApp notice) is stored but is not the customer's engagement
    await inbound(number, [{ id: msgId(), from, timestamp: String(Math.floor(Date.now() / 1000) - 3600), type: "reaction" }]);
    expect(await candidate()).toBe(1);
    expect((await facts()).last_at).toBe(before);
    const at = Math.floor(Date.now() / 1000) - 86400;
    await inbound(number, [{ id: msgId(), from, timestamp: String(at), type: "text", body: "עדיין מעוניין" }]);
    expect(await candidate()).toBe(0);
    const after = (await facts()).last_at as string;
    expect(new Date(after).getTime()).toBe(at * 1000);
    expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime());
    // the retry check reads the same rule
    const holds = await asAdmin(async (q) =>
      (await q<{ r: boolean }>("select app.automation_event_still_holds('no_activity', '{}', 'lead', $1, $2, '{}'::jsonb, $3) as r", [org, lead, JSON.stringify({ last_at: after })])).rows[0].r,
    );
    expect(holds).toBe(true);
    // an outbound message is not the customer's engagement
    const lead2 = await insertLead(owner.id, org, { full_name: "שקט" });
    await backdate(lead2);
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'whatsapp', 'outbound', 'sent', 'whatsapp_cloud', $3)", [org, lead2, msgId()]),
    );
    expect(await asAdmin((q) => count(q, "select 1 from app.lead_retention_candidates($1, now() - interval '1 year', $2)", [org, lead2]))).toBe(1);
  });

  it("review M1: a converted lead's messages and texts move to its contact", async () => {
    const from = phone();
    const lead = await insertLead(owner.id, org, { full_name: "להמרה", phone: `+${from}` });
    const id = msgId();
    await inbound(number, [{ id, from, type: "text", body: "לפני ההמרה" }]);
    expect(await messageOf(id)).toMatchObject({ lead_id: lead, w_lead: lead });
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'מומר') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, contact]));
    expect(await messageOf(id)).toMatchObject({ lead_id: null, contact_id: contact, w_lead: null, w_contact: contact, body: "לפני ההמרה" });
  });

  it("owner (753) ב: a closed lead's number makes a new lead that points to it; the closed lead stays; never a binned record", async () => {
    const from = phone();
    const closedStatus = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind <> 'open' and kind <> 'converted' order by position limit 1", [org])).rows[0].id);
    const older = await insertLead(owner.id, org, { full_name: "סגור ישן", phone: `+${from}` });
    const closed = await insertLead(owner.id, org, { full_name: "סגור", phone: `+${from}` });
    // the most recent closed lead is the later one made
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = any($1)", [[closed, older], closedStatus]));
    const activitiesOf = (lead: string) => asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1", [lead]));
    const closedBefore = await activitiesOf(closed);
    const id = msgId();
    expect(await inbound(number, [{ id, from, type: "text", body: "חזרתי" }])).toMatchObject({ received: 1, refused: 0 });
    const message = await messageOf(id);
    expect(message.lead_id).not.toBe(closed);
    expect(message.lead_id).not.toBe(older);
    const made = await asAdmin(async (q) =>
      (
        await q<Answer>(
          "select l.full_name, l.phone_e164, l.message, s.kind as source_kind, ls.kind as status_kind from public.leads l join public.lead_sources s on s.id = l.source_id join public.lead_statuses ls on ls.id = l.status_id where l.id = $1",
          [message.lead_id],
        )
      ).rows[0],
    );
    // no profile name: RVW-197, the lead keeps the stand-in name intake made, the one its notice and inquiry carry (never
    // the number)
    expect(made).toEqual({ full_name: "WhatsApp", phone_e164: `+${from}`, message: "חזרתי", source_kind: "whatsapp", status_kind: "open" });
    const inquiry = await asAdmin(async (q) =>
      (await q<{ n: string }>("select payload ->> 'full_name' as n from public.form_submissions where organization_id = $1 and lead_id = $2", [org, message.lead_id])).rows,
    );
    expect(inquiry).toEqual([{ n: "WhatsApp" }]);
    // the closed lead is untouched: no inquiry entry, the same status
    expect(await activitiesOf(closed)).toBe(closedBefore);
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status_id as s from public.leads where id = $1", [closed])).rows[0].s)).toBe(closedStatus);
    // one server entry with no author on the new lead, pointing to the most recent closed lead
    const entry = await asAdmin(async (q) =>
      (await q<Answer>("select id, type, created_by, metadata from public.activities where lead_id = $1 and metadata ->> 'kind' = 'whatsapp_previous_lead'", [message.lead_id])).rows,
    );
    expect(entry).toHaveLength(1);
    expect(entry[0]).toMatchObject({ type: "system", created_by: null, metadata: { kind: "whatsapp_previous_lead", previous_lead_id: closed } });
    // a person never writes, changes or removes it
    for (const sql of [
      ["update public.activities set body = 'x' where id = $1", [entry[0].id]],
      ["delete from public.activities where id = $1", [entry[0].id]],
      ["insert into public.activities (organization_id, type, lead_id, body, metadata) values ($1, 'note', $2, 'x', '{\"kind\": \"whatsapp_previous_lead\"}')", [org, message.lead_id]],
    ] as const) {
      expect(await pgError(asUser(owner.id, (q) => q(sql[0], [...sql[1]])))).toMatchObject({ hint: "activity:whatsapp_previous_lead" });
    }
    // the next message goes to the new open lead
    const next2 = msgId();
    await inbound(number, [{ id: next2, from, type: "text", body: "שוב", name: "דני" }]);
    expect(await messageOf(next2)).toMatchObject({ lead_id: message.lead_id });

    // a lead converted into a LIVE contact: the message goes to that contact
    const convPhone = phone();
    const conv = await insertLead(owner.id, org, { full_name: "הומר", phone: `+${convPhone}` });
    const convContact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'הלקוח') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [conv, convContact]));
    const toContact = msgId();
    await inbound(number, [{ id: toContact, from: convPhone, type: "text", body: "ללקוח" }]);
    expect(await messageOf(toContact)).toMatchObject({ contact_id: convContact, lead_id: null });
    // M2 (a): a converted lead whose contact is in the bin is closed: nothing is stored on the binned contact; a new lead
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [convContact]));
    const notBinned = msgId();
    expect(await inbound(number, [{ id: notBinned, from: convPhone, type: "text", body: "שוב", name: "שם" }])).toMatchObject({ received: 1 });
    const fresh = await messageOf(notBinned);
    expect(fresh.contact_id).toBeNull();
    expect(fresh.lead_id).not.toBe(conv);
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where contact_id = $1 and provider_message_id = $2", [convContact, notBinned]))).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select full_name as n from public.leads where id = $1", [fresh.lead_id])).rows[0].n)).toBe("שם");
  });

  it("delta review M-a: the number written after intake on the 753 path starts no automation; ordinary leads are unaffected", async () => {
    const rule = (trigger: string, config: Record<string, unknown>) =>
      asUser(owner.id, async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'lead', $3, $4, $5) returning id",
            [org, `וואטסאפ ${next()}`, trigger, JSON.stringify(config), JSON.stringify([{ type: "create_task", title: "בדיקה" }])],
          )
        ).rows[0].id,
      );
    const onPhone = await rule("field_changed", { field: "phone" });
    const onCreate = await rule("created", {});
    const drain = async () => {
      for (let i = 0; i < 50; i += 1) {
        await asAdmin((q) => q("select app.process_outbox(5000)"));
        if ((await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]))) === 0) return;
      }
      throw new Error("events were not processed");
    };
    const runs = (rule: string, lead: string) => asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and entity_id = $2", [rule, lead]));
    // the 753 path: a closed lead's number
    const from = phone();
    const closed = await insertLead(owner.id, org, { full_name: "סגור", phone: `+${from}` });
    const closedStatus = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'disqualified' order by position limit 1", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [closed, closedStatus]));
    const id = msgId();
    await inbound(number, [{ id, from, type: "text", body: "שוב אני" }]);
    const made = (await messageOf(id)).lead_id as string;
    expect(made).not.toBe(closed);
    // its update event is marked as an automation's, and the field_changed rule never runs for it
    const updated = await asAdmin(async (q) =>
      (await q<{ origin: string | null }>("select payload ->> 'origin' as origin from public.outbox_events where entity_id = $1 and event_type = 'lead.updated' and payload -> 'changed' ? 'phone'", [made])).rows,
    );
    expect(updated.length).toBeGreaterThan(0);
    expect(updated.every((e) => e.origin === "automation")).toBe(true);
    await drain();
    expect(await runs(onPhone, made)).toBe(0);
    // the intake's own new lead is still an ordinary one: the "created" rule runs for it, and for a new number's lead
    expect(await runs(onCreate, made)).toBe(1);
    const plain = msgId();
    await inbound(number, [{ id: plain, from: phone(), type: "text", body: "חדש לגמרי", name: "רגיל" }]);
    const plainLead = (await messageOf(plain)).lead_id as string;
    await drain();
    expect(await runs(onCreate, plainLead)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.outbox_events where entity_id = $1 and event_type = 'lead.updated' and payload -> 'changed' ? 'phone'", [plainLead]))).toBe(0);
    for (const r of [onPhone, onCreate]) await asAdmin((q) => q("update public.automations set is_active = false where id = $1", [r]));
  });

  it("RVW-201 (a): the 753 path gives app.automation_running back in the same transaction", async () => {
    const closedStatus = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'disqualified' order by position limit 1", [org])).rows[0].id);
    for (const before of ["", "on", "x"]) {
      const from = phone();
      const closed = await insertLead(owner.id, org, { full_name: "סגור", phone: `+${from}` });
      await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [closed, closedStatus]));
      const after = await asService(async (q) => {
        if (before) await q("select set_config('app.automation_running', $1, true)", [before]);
        const r = (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [number, JSON.stringify([{ id: msgId(), from, type: "text", body: "שוב" }])])).rows[0].r;
        expect(r).toMatchObject({ received: 1 });
        // the path ran: a new lead with the closed lead's number
        expect(await count(q, "select 1 from public.leads where organization_id = $1 and phone_e164 = $2 and id <> $3", [org, `+${from}`, closed])).toBe(1);
        return (await q<{ v: string | null }>("select current_setting('app.automation_running', true) as v")).rows[0].v ?? "";
      });
      expect(after, before).toBe(before);
    }
  });

  it("RVW-196: a lead merge sends the duplicate's messages and texts to the kept lead's contact when it is converted", async () => {
    // a message stored straight on a lead (as the queue's record of a message does for a lead converted later)
    const onLead = async (lead: string) => {
      const id = msgId();
      await asAdmin(async (q) => {
        const m = (
          await q<{ id: string }>(
            "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id) values ($1, $2, 'whatsapp', 'inbound', 'received', 'whatsapp_cloud', $3) returning id",
            [org, lead, id],
          )
        ).rows[0].id;
        await q("insert into public.whatsapp_messages (organization_id, message_id, lead_id, direction, message_type, body) values ($1, $2, $3, 'inbound', 'text', 'על הכפיל')", [org, m, lead]);
      });
      return id;
    };
    const newContact = (name: string) =>
      asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).rows[0].id);
    const convert = (lead: string, contact: string) =>
      asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, contact]));
    const merge = (keep: string, dup: string) => asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));

    // the review's order: the duplicate is converted, so the merge copies its conversion to the kept lead first and
    // writes the merged entry after
    const keepPhone = phone();
    const keep = await insertLead(owner.id, org, { full_name: "נשמר", phone: `+${keepPhone}` });
    const keepMsg = msgId();
    await inbound(number, [{ id: keepMsg, from: keepPhone, type: "text", body: "על הנשמר" }]);
    expect(await messageOf(keepMsg)).toMatchObject({ lead_id: keep, w_lead: keep });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל" });
    const contact = await newContact("איש הקשר");
    await convert(dup, contact);
    const dupMsg = await onLead(dup);
    await merge(keep, dup);
    expect(await messageOf(keepMsg)).toMatchObject({ lead_id: null, contact_id: contact, w_lead: null, w_contact: contact });
    expect(await messageOf(dupMsg)).toMatchObject({ lead_id: null, contact_id: contact, w_lead: null, w_contact: contact, body: "על הכפיל" });

    // the simpler case: the kept lead was converted already and the duplicate is not
    const keep2 = await insertLead(owner.id, org, { full_name: "נשמר מומר" });
    const contact2 = await newContact("איש קשר שני");
    await convert(keep2, contact2);
    const dupPhone = phone();
    const dup2 = await insertLead(owner.id, org, { full_name: "כפיל פתוח", phone: `+${dupPhone}` });
    const dup2Msg = msgId();
    await inbound(number, [{ id: dup2Msg, from: dupPhone, type: "text", body: "על הכפיל הפתוח" }]);
    expect(await messageOf(dup2Msg)).toMatchObject({ lead_id: dup2, w_lead: dup2 });
    await merge(keep2, dup2);
    expect(await messageOf(dup2Msg)).toMatchObject({ lead_id: null, contact_id: contact2, w_lead: null, w_contact: contact2 });

    // a kept lead that is not converted keeps them on the lead, as before
    const keep3 = await insertLead(owner.id, org, { full_name: "נשמר פתוח" });
    const dup3Phone = phone();
    const dup3 = await insertLead(owner.id, org, { full_name: "כפיל שלישי", phone: `+${dup3Phone}` });
    const dup3Msg = msgId();
    await inbound(number, [{ id: dup3Msg, from: dup3Phone, type: "text", body: "שלישי" }]);
    await merge(keep3, dup3);
    expect(await messageOf(dup3Msg)).toMatchObject({ lead_id: keep3, contact_id: null, w_lead: keep3, w_contact: null });
  });

  it("delta review M-b: a refused entry rolls back what intake wrote", async () => {
    const from = phone();
    // a test-only trigger bins the lead intake makes, so intake answers a binned record; all of it in one transaction
    const out = await asAdmin(async (q) => {
      await q(`create function app.t473_bin_new_lead() returns trigger language plpgsql as $f$
               begin update public.leads set deleted_at = now() where id = new.id; return null; end $f$`);
      await q("create trigger t473_bin_new_lead after insert on public.leads for each row when (new.full_name = 'לסל') execute function app.t473_bin_new_lead()");
      const answer = (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [number, JSON.stringify([{ id: msgId(), from, type: "text", body: "x", name: "לסל" }])])).rows[0].r;
      const leads = await count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'לסל'", [org]);
      const subs = await count(q, "select 1 from public.form_submissions where organization_id = $1 and payload ->> 'full_name' = 'לסל'", [org]);
      await q("drop trigger t473_bin_new_lead on public.leads");
      await q("drop function app.t473_bin_new_lead()");
      return { answer, leads, subs };
    });
    expect(out.answer).toMatchObject({ received: 0, refused: 1, failed: 0 });
    expect(out.leads).toBe(0);
    expect(out.subs).toBe(0);
  });

  it("delta review L3: a lead converted into a live contact comes before a newer closed lead", async () => {
    const from = phone();
    const conv = await insertLead(owner.id, org, { full_name: "הומר קודם", phone: `+${from}` });
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח המרה') returning id", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [conv, contact]));
    const newer = await insertLead(owner.id, org, { full_name: "חדש וסגור", phone: `+${from}` });
    const closedStatus = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'disqualified' order by position limit 1", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [newer, closedStatus]));
    const id = msgId();
    await inbound(number, [{ id, from, type: "text", body: "ללקוח" }]);
    expect(await messageOf(id)).toMatchObject({ contact_id: contact, lead_id: null });
  });

  it("review L2: what a known business never got is counted per day and logged once per business and day, counts only", async () => {
    const day = () =>
      asAdmin(async (q) => (await q<Answer>("select not_taken, ignored, refused, failed from app.whatsapp_drop_days where organization_id = $1 and day = (now() at time zone 'UTC')::date", [org])).rows[0] ?? {});
    const before = await day();
    await inbound(number, [{ id: msgId(), from: phone(), type: "reaction" }, { id: "bad id", from: phone(), type: "text" }]);
    const after = await day();
    expect(Number(after.ignored)).toBe(Number(before.ignored ?? 0) + 1);
    expect(Number(after.failed)).toBe(Number(before.failed ?? 0) + 1);
    // an unknown number names no business and counts nowhere
    const rows = await asAdmin((q) => count(q, "select 1 from app.whatsapp_drop_days", []));
    await inbound("999999999999999", [{ id: msgId(), from: phone(), type: "reaction" }]);
    expect(await asAdmin((q) => count(q, "select 1 from app.whatsapp_drop_days", []))).toBe(rows);
    // the day is logged after it ended, once
    await asAdmin((q) => q("update app.whatsapp_drop_days set day = day - 1 where organization_id = $1 and day = (now() at time zone 'UTC')::date", [org]));
    await asAdmin((q) => q("select app.flush_whatsapp_drops()"));
    const log = await asAdmin(async (q) =>
      (await q<{ details: Answer }>("select details from app.platform_log where action = 'whatsapp.dropped' and organization_id = $1 order by id desc limit 1", [org])).rows[0],
    );
    expect(Object.keys(log.details).sort()).toEqual(["day", "failed", "ignored", "not_taken", "refused", "total"]);
    expect(Number(log.details.ignored)).toBe(Number(after.ignored));
    const logged = await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.dropped' and organization_id = $1", [org]));
    await asAdmin((q) => q("select app.flush_whatsapp_drops()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.dropped' and organization_id = $1", [org]))).toBe(logged);
  });

  it("review L4: a message body keeps line breaks and drops other control characters", async () => {
    const body = await asAdmin(async (q) => (await q<{ b: string }>("select app.whatsapp_body(to_jsonb('a' || chr(7) || 'b' || chr(10) || 'c' || chr(127))) as b")).rows[0].b);
    expect(body).toBe("ab\nc");
  });

  it("only the server role may call the webhook's function; its body and helpers are the reviewed ones", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.whatsapp_inbound('1', '[]', '[]')")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.whatsapp_inbound('1', '[]', '[]')")))).code).toBe("42501");
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'public' and p.proname in ('whatsapp_inbound', 'whatsapp_inbound_rate_take'))
                 or (n.nspname = 'app' and p.proname in ('whatsapp_inbound_take', 'whatsapp_intake_form', 'whatsapp_lead_source', 'whatsapp_text', 'whatsapp_body', 'integrations_whatsapp_check', 'merge_whatsapp_messages',
                                                          'whatsapp_drop_note', 'flush_whatsapp_drops', 'convert_lead_messages', 'activities_whatsapp_previous_guard',
                                                          'whatsapp_engagement_types'))
              order by 1`,
          )
        ).rows,
    );
    // WA-03 (migration _whatsapp_inbound.sql): a change to any of these needs a fresh independent review against the
    // conditions of hard rule 5 (one service_role function, no direct table access, rate limits, no cross-business reach)
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: row.name.startsWith("public.") });
    }
  });
});

const REVIEWED_MD5: Record<string, string> = {
  "app.activities_whatsapp_previous_guard": "bd1ab8d64942c04bf229f74a19bc4e87",
  "app.convert_lead_messages": "48845d7b1f462f7b9ba4000cabbfb240",
  // BACKLOG 17 (_api_whatsapp_completions.sql, was 9f7c3ea6…): the 'whatsapp.dropped' line only when something was dropped,
  // and one 'whatsapp.optout_failed' line {day, count, sqlstate, whatsapp_message_id} per business and day with failed
  // opt-outs; no other line changed
  "app.flush_whatsapp_drops": "d0b8f9a9b64e58c5c6a17cc904c9b6db",
  "app.integrations_whatsapp_check": "8f64f8611eed4a19ed9392d37e0832ce",
  // RVW-196 (_review_1215.sql): a kept lead that is converted sends the duplicate's texts to its contact (the branch of
  // app.merge_library_links); nothing else changed
  "app.merge_whatsapp_messages": "a4a38a4a8edb54a80109cead9384c6af",
  "app.whatsapp_body": "08cb2e5c5e71aa4c9c10765cffcd29dc",
  "app.whatsapp_drop_note": "a9cea2156ca6d231b82dd1a233415bff",
  "app.whatsapp_engagement_types": "ea16c5cd249d9a3afecbf5f94d2c3945",
  "app.whatsapp_inbound_take": "ddba3a10a146c1636d64705b567754d5",
  "app.whatsapp_intake_form": "79788dc8c1d515dca5c945c9f7f4b34a",
  "app.whatsapp_lead_source": "5f52ae2b11af1bdcfd0ba9d59c6ceded",
  "app.whatsapp_text": "6ff4746c63e98303d89ad1098f415912",
  // RVW-197 (_review_1215.sql): the 753 path writes only the number after intake, the name intake made stays; the
  // statement is still marked as an automation's and the setting given back; no other line changed
  // owner (770) ב and the delta review (_whatsapp_outbound.sql): 021494's body plus the connection's id read with the business
  // and, on the inbound text's row, that id and the number it came from (whatsapp_messages.integration_id, from_e164); no
  // other line changed. Reviewed 15 December 2026 (021498's reviews).
  // WA-05 (_whatsapp_media.sql, owner (769) א, was 6223308f…): 021498's body; the text row's id is kept (returning) and
  // app.whatsapp_inbound_extras (pinned in test 482) is called right after it, inside the entry's block; no other line
  // changed. Reviewed 15 December 2026 (021502's reviews).
  // owner (772) ב, the lead's delta review (_whatsapp_media_review.sql, was 60aa34af…): one more branch in the entry's
  // handler, hint whatsapp:optout_failed = a retry plus one app.platform_log line 'whatsapp.optout_failed' {sqlstate}; the
  // comment over the extras call; no other line changed. Reviewed 15 December 2026 (021506's reviews).
  // owner (778) ב (_whatsapp_unknown_optout.sql, was 3939581e…): where a new lead would be made, an opt-out reply (text,
  // button or list; "Stop promotions" folded) is judged by app.whatsapp_inbound_optout and nothing else is stored (no lead,
  // no message row, no intake); its failures as the extras'; counted in the new answer key 'optouts'. No other line
  // changed. Reviewed 16 December 2026 (021508's independent review).
  // BACKLOG 17 (_api_whatsapp_completions.sql, was 27dc1963…): the optout_failed branch no longer writes app.platform_log per
  // try; it counts (last SQLSTATE and message id) and app.whatsapp_optout_failed_note adds them to the day row right after
  // app.whatsapp_drop_note; no other line changed
  "public.whatsapp_inbound": "f1ad40d7876366182b8824a1c0885137",
  "public.whatsapp_inbound_rate_take": "8fa0e98bcfb1e5f736eaa548cb5d17fc",
};
