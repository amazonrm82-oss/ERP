import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;
const KEY = "test-consent-key";
const setKey = (value: string | null) =>
  asAdmin((q) =>
    value === null
      ? q("update app.settings set value = '' where key = 'consent_hash_key'")
      : q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [value]),
  );

/**
 * Owner (772) ב: an inbound WhatsApp text "הסר" blocks the number on WhatsApp in the business the message arrived at, as an
 * SMS reply does on SMS (same word list, whole message), with the server-only reason 'whatsapp_reply', outside the owners'
 * cap, a withdrawn consent on records holding it as their primary phone; idempotent and rate limited. The message stays.
 */
describe("WhatsApp opt-out by reply (772 ב)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string, otherNumber: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  const msgId = () => `wamid.OPT${next()}AAA=`;

  const inbound = (num: string, messages: unknown[]) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [num, JSON.stringify(messages)])).rows[0].r);
  const connect = async (who: U, o: string, num: string) => {
    const made = await asUser(who.id, async (q) => {
      const id = (
        await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'x', '{}') returning id", [o, num])
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, id, envelope(`VG9rZW4${o.slice(0, 4)}`)]);
      return id;
    });
    await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [made]));
  };
  const blocks = (o: string) =>
    asAdmin(
      async (q) =>
        (
          await q<Answer>(
            `select kind, channel, reason, address_hash is not null as hashed, added_by from public.consent_blocklist
              where organization_id = $1 and removed_at is null order by created_at, id`,
            [o],
          )
        ).rows,
    );
  const consents = (lead: string) =>
    asAdmin(async (q) => (await q<Answer>("select channel, state, source, method from public.consents where lead_id = $1 order by seq", [lead])).rows);
  const stored = (id: string) => asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.messages where provider_message_id = $1", [id])).rows[0].n);

  beforeAll(async () => {
    await setKey(KEY);
    owner = await createUser("wao-owner");
    org = await createOrg(owner.id, "עסק ההסרה");
    outsider = await createUser("wao-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    number = String(300000000000 + next());
    otherNumber = String(300000000000 + next());
    await connect(owner, org, number);
    await connect(outsider, otherOrg, otherNumber);
  });
  afterAll(() => setKey(KEY));

  it("a reply 'הסר' blocks the number on WhatsApp and withdraws the consent; once; the message is kept", async () => {
    const lead = await insertLead(owner.id, org, { phone: "052-3330001" });
    const elsewhere = await insertLead(outsider.id, otherOrg, { phone: "0523330001" });
    const id = msgId();
    expect(await inbound(number, [{ id, from: "972523330001", type: "text", body: " הסר! " }])).toMatchObject({ received: 1 });
    expect(await stored(id)).toBe("1");
    expect(await blocks(org)).toEqual([{ kind: "phone", channel: "whatsapp", reason: "whatsapp_reply", hashed: true, added_by: null }]);
    expect(await consents(lead)).toEqual([{ channel: "whatsapp", state: "withdrawn", source: "unsubscribe", method: 'תשובת "הסר" ב-WhatsApp' }]);
    expect(await asService(async (q) => (await q<{ s: boolean }>("select app.consent_suppressed($1, 'whatsapp', '0523330001') as s", [org])).rows[0].s)).toBe(true);
    // the business it arrived at only
    expect(await blocks(otherOrg)).toEqual([]);
    expect(await consents(elsewhere)).toEqual([]);
    // again: nothing more
    await inbound(number, [{ id: msgId(), from: "972523330001", type: "text", body: "STOP" }]);
    expect(await blocks(org)).toHaveLength(1);
    expect(await consents(lead)).toHaveLength(1);
  });

  it("an ordinary message, a sentence holding the word, or a media caption is not an opt-out", async () => {
    const lead = await insertLead(owner.id, org, { phone: "052-3330002" });
    for (const body of ["שלום", "אל תסירו אותי בבקשה מהרשימה, הסר רק את אחי"]) {
      await inbound(number, [{ id: msgId(), from: "972523330002", type: "text", body }]);
    }
    await inbound(number, [{ id: msgId(), from: "972523330002", type: "image", body: "הסר" }]);
    expect(await consents(lead)).toEqual([]);
    expect((await blocks(org)).filter((b) => b.reason === "whatsapp_reply")).toHaveLength(1);
  });

  it("the reason is the server's: no person adds it; the list holds it", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'whatsapp', array['0523330009'], 'whatsapp_reply')", [org])))).hint).toBe(
      "consent_blocklist:reason",
    );
    const def = await asAdmin(
      async (q) => (await q<{ d: string; v: boolean }>("select pg_get_constraintdef(oid) as d, convalidated as v from pg_constraint where conname = 'consent_blocklist_reason'")).rows[0],
    );
    expect(def.d).toContain("whatsapp_reply");
    expect(def.v).toBe(true);
    // the opt-out is internal: no API role may call it
    for (const role of ["anon", "authenticated", "service_role"]) {
      const ok = await asAdmin(async (q) => (await q<{ ok: boolean }>("select has_function_privilege($1, 'app.whatsapp_inbound_optout(uuid, text, text)', 'execute') as ok", [role])).rows[0].ok);
      expect(ok, role).toBe(false);
    }
  });

  it("is rate limited per business a minute, and a limited reply is never lost: the entry is tried again (review (2))", async () => {
    await asAdmin((q) => q("insert into app.whatsapp_optout_counts (organization_id, minute, n) values ($1, date_trunc('minute', now()), 600) on conflict (organization_id) do update set minute = excluded.minute, n = 600", [org]));
    const lead = await insertLead(owner.id, org, { phone: "052-3330003" });
    const id = msgId();
    // the entry fails as a retry, so the webhook answers non-2xx and Meta posts it again; nothing of it is kept
    expect(await inbound(number, [{ id, from: "972523330003", type: "text", body: "הסר" }])).toMatchObject({ received: 0, retry: 1 });
    expect(await stored(id)).toBe("0");
    expect(await consents(lead)).toEqual([]);
    // an ordinary message is never held back by the limit
    const plain = msgId();
    expect(await inbound(number, [{ id: plain, from: "972523330003", type: "text", body: "שלום" }])).toMatchObject({ received: 1 });
    // the next minute (here: the count reset) Meta's repeat is judged and kept
    await asAdmin((q) => q("update app.whatsapp_optout_counts set n = 0 where organization_id = $1", [org]));
    expect(await inbound(number, [{ id, from: "972523330003", type: "text", body: "הסר" }])).toMatchObject({ received: 1 });
    expect(await stored(id)).toBe("1");
    expect(await consents(lead)).toHaveLength(1);
  });

  it("an opt-out that fails is tried again; the day's failures are counted and logged once (delta review (2), BACKLOG 17)", async () => {
    const lead = await insertLead(owner.id, org, { phone: "052-3330008" });
    const logs = () =>
      asAdmin(
        async (q) =>
          (await q<Answer>("select details from app.platform_log where action = 'whatsapp.optout_failed' and organization_id = $1 order by id", [org])).rows,
      );
    // a failure that is not a lock conflict: the counter's insert refused
    await asAdmin((q) => q("alter table app.whatsapp_optout_counts add constraint whatsapp_optout_counts_test_fail check (n < 0) not valid"));
    const id = msgId();
    try {
      expect(await inbound(number, [{ id, from: "972523330008", type: "text", body: "הסר" }])).toMatchObject({ received: 0, retry: 1 });
    } finally {
      await asAdmin((q) => q("alter table app.whatsapp_optout_counts drop constraint whatsapp_optout_counts_test_fail"));
    }
    expect(await stored(id)).toBe("0");
    expect(await consents(lead)).toEqual([]);
    // BACKLOG 17: nothing is logged per try; the failure is counted on the business's day row
    expect(await logs()).toEqual([]);
    const row = await asAdmin(async (q) =>
      (await q<{ n: number; s: string; m: string }>(
        "select optout_failed as n, optout_failed_sqlstate as s, optout_failed_message_id as m from app.whatsapp_drop_days where organization_id = $1 and day = (now() at time zone 'UTC')::date",
        [org],
      )).rows[0],
    );
    expect(row).toEqual({ n: 1, s: "23514", m: id });
    // Meta's repeat is judged and kept
    expect(await inbound(number, [{ id, from: "972523330008", type: "text", body: "הסר" }])).toMatchObject({ received: 1 });
    expect(await consents(lead)).toHaveLength(1);
  });

  it("a button's or a list's reply is judged too, and Meta's 'Stop promotions' button (review (6))", async () => {
    const a = await insertLead(owner.id, org, { phone: "052-3330004" });
    const b = await insertLead(owner.id, org, { phone: "052-3330005" });
    const c = await insertLead(owner.id, org, { phone: "052-3330006" });
    await inbound(number, [{ id: msgId(), from: "972523330004", type: "button", body: "Stop promotions" }]);
    await inbound(number, [{ id: msgId(), from: "972523330005", type: "interactive", body: "להסרה" }]);
    await inbound(number, [{ id: msgId(), from: "972523330006", type: "button", body: "כן, מעוניין" }]);
    expect(await consents(a)).toHaveLength(1);
    expect(await consents(b)).toHaveLength(1);
    expect(await consents(c)).toEqual([]);
    // BACKLOG 17: "Stop promotions" joined the word list, so typed as a text it is an opt-out too
    const d = await insertLead(owner.id, org, { phone: "052-3330007" });
    await inbound(number, [{ id: msgId(), from: "972523330007", type: "text", body: "Stop promotions" }]);
    expect(await consents(d)).toHaveLength(1);
  });

  it("the opt-out and the owners' cap are the reviewed bodies", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'app' and p.proname = 'whatsapp_inbound_optout')
                 or (n.nspname = 'public' and p.proname = 'consent_blocklist_add_noted')
              order by 1`,
          )
        ).rows,
    );
    // owner (772) ב (_whatsapp_optout.sql): a change needs a fresh independent review
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});

const REVIEWED_MD5: Record<string, string> = {
  "app.whatsapp_inbound_optout": "817b4c25cf5409d747d139432fa6be6e",
  // 021210's body with 'whatsapp_reply' left out of the owners' 100,000 beside 'sms_reply'; nothing else changed
  "public.consent_blocklist_add_noted": "0fb3bd1b6300f484bda9245f0407f4fd",
};
