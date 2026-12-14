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
    expect(answer).toEqual({ status: "ok", received: 1, duplicates: 0, ignored: 0, retry: 0, failed: 0, statuses: 0 });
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
              where (n.nspname = 'public' and p.proname = 'whatsapp_inbound')
                 or (n.nspname = 'app' and p.proname in ('whatsapp_inbound_take', 'whatsapp_intake_form', 'whatsapp_lead_source', 'whatsapp_text', 'whatsapp_body', 'integrations_whatsapp_check', 'merge_whatsapp_messages'))
              order by 1`,
          )
        ).rows,
    );
    // WA-03 (migration _whatsapp_inbound.sql): a change to any of these needs a fresh independent review against the
    // conditions of hard rule 5 (one service_role function, no direct table access, rate limits, no cross-business reach)
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: row.name === "public.whatsapp_inbound" });
    }
  });
});

const REVIEWED_MD5: Record<string, string> = {
  "app.integrations_whatsapp_check": "8f64f8611eed4a19ed9392d37e0832ce",
  "app.merge_whatsapp_messages": "762edb3a3c2b6e28565b809d22308478",
  "app.whatsapp_body": "e883d0c67579916f6ff984e3bc40c1b1",
  "app.whatsapp_inbound_take": "ddba3a10a146c1636d64705b567754d5",
  "app.whatsapp_intake_form": "79788dc8c1d515dca5c945c9f7f4b34a",
  "app.whatsapp_lead_source": "5f52ae2b11af1bdcfd0ba9d59c6ceded",
  "app.whatsapp_text": "6ff4746c63e98303d89ad1098f415912",
  "public.whatsapp_inbound": "5c32edec591d4b2062fe09348f95a741",
};
