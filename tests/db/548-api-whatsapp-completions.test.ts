import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import strip from "../unit/fixtures/israeli-id-strip.json";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown> & { id: string };
type Answer = { status: number; body: Record<string, unknown> & { data?: unknown; result?: string; error?: { code: string; hint?: string } }; headers: Record<string, string> };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const ALL = ["lead", "contact", "company", "deal", "task", "note", "product"];
// a valid Israeli number (check digit), written with spaces around and inside it
const IL_NUMBER = "123456782";
const IL_SPACED = " 123 456\t782 ";

/**
 * BACKLOG 17 (migrations _api_whatsapp_completions.sql and _api_note_delete_paste.sql):
 * (a) the public API deletes a note for good under the member's activities_delete policy (was 405);
 * (b) an Israeli company number with spaces is stored, matched and filtered in its normal form;
 * (c) WhatsApp opt-outs that failed are counted on the business's day row and logged once a day, not once per Meta try;
 * (d) "stop promotions", "stop all" and "opt out" joined the opt-out words.
 */
describe("API and WhatsApp completions (BACKLOG 17)", () => {
  let owner: U, admin: U, m1: U, m2: U, outsider: U;
  let org: string, orgB: string;
  let lead: string, leadB: string;

  const makeKey = async (user: U, target: string, opts: { readOnly?: boolean } = {}) => {
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const id = await asAdmin(async (q) => {
      const k = (
        await q<{ id: string }>(
          "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, $4, $5, $2) returning id",
          [target, user.id, token.slice(0, 13), opts.readOnly ?? false, ALL],
        )
      ).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, target, sha(token)]);
      return k;
    });
    return { id, token };
  };
  const call = (fn: string, args: unknown[]) =>
    asService(async (q) => {
      const ph = args.map((_, i) => `$${i + 1}`).join(", ");
      return (await q<{ r: Answer }>(`select public.${fn}(${ph}) as r`, args)).rows[0].r;
    });
  const get = (token: string, object: string, id: string) => call("api_get", [sha(token), object, id]);
  const create = (token: string, object: string, body: unknown) => call("api_create", [sha(token), object, JSON.stringify(body), null]);
  const remove = (token: string, object: string, id: string, idem: string | null = null) => call("api_delete", [sha(token), object, id, idem]);
  const upsert = (token: string, object: string, body: unknown) => call("api_upsert", [sha(token), object, JSON.stringify(body), null]);
  const list = (token: string, object: string, params: Record<string, unknown>) => call("api_list", [sha(token), object, JSON.stringify(params)]);
  const code = (a: Answer) => [a.status, a.body.error?.code];
  const note = (author: U, o: string, l: string, opts: { private?: boolean } = {}) =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string }>("insert into public.activities (organization_id, type, body, lead_id, created_by, is_private) values ($1, 'note', 'הערה', $2, $3, $4) returning id", [
            o,
            l,
            author.id,
            opts.private ?? false,
          ])
        ).rows[0].id,
    );
  const exists = (id: string) => asAdmin((q) => count(q, "select 1 from public.activities where id = $1", [id]));

  beforeAll(async () => {
    owner = await createUser("bk17-owner");
    org = await createOrg(owner.id, "עסק השלמות");
    admin = await addMember(org, owner.id, "admin", "bk17-admin");
    m1 = await addMember(org, owner.id, "member", "bk17-m1");
    m2 = await addMember(org, owner.id, "member", "bk17-m2");
    outsider = await createUser("bk17-outsider");
    orgB = await createOrg(outsider.id, "עסק זר");
    await asAdmin(async (q) => {
      for (const o of [org, orgB]) {
        await q(
          "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}', limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_api_requests_per_minute\": null, \"max_api_requests_per_day\": null}' where organization_id = $1",
          [o],
        );
      }
    });
    lead = await insertLead(m1.id, org, { phone: "052-5480001" });
    leadB = await insertLead(outsider.id, orgB, { phone: "052-5480002" });
  });

  describe("(a) DELETE of a note", () => {
    it("the author deletes their note for good within 24 hours; the answer has no recycle bin; the audit names the key", async () => {
      const key = await makeKey(m1, org);
      const made = await create(key.token, "note", { body: "מה-API", lead_id: lead });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = (made.body.data as Row).id;
      const d = await remove(key.token, "note", id);
      expect([d.status, d.body.result, d.body.data]).toEqual([200, "deleted", { id, in_recycle_bin: false }]);
      expect(await exists(id)).toBe(0);
      expect((await get(key.token, "note", id)).status).toBe(404);
      expect(code(await remove(key.token, "note", id))).toEqual([404, "not_found"]);
      const audit = await asAdmin(
        async (q) => (await q<{ action: string; key: string | null }>("select action, changes -> 'api' ->> 'key_id' as key from public.audit_log where entity_id = $1 and action = 'delete'", [id])).rows,
      );
      expect(audit).toEqual([{ action: "delete", key: key.id }]);
    });

    it("the activities_delete rule decides: another member's note, the author after 24 hours, a read-only key = 403; owners and admins always", async () => {
      const k1 = await makeKey(m1, org);
      const k2 = await makeKey(m2, org);
      const kAdmin = await makeKey(admin, org);
      const kOwner = await makeKey(owner, org);
      const own = await note(m1, org, lead);
      // m2 reads the lead (org visibility) but did not write the note
      expect((await get(k2.token, "note", own)).status).toBe(200);
      const refused = await remove(k2.token, "note", own);
      expect(code(refused)).toEqual([403, "forbidden"]);
      expect(await exists(own)).toBe(1);
      // the author's 24 hours are over
      // (created_at is kept by the server on an update: set it with triggers off)
      await asAdmin(async (q) => {
        await q("set session_replication_role = replica");
        try {
          await q("update public.activities set created_at = now() - interval '25 hours' where id = $1", [own]);
        } finally {
          await q("set session_replication_role = origin");
        }
      });
      expect(await asAdmin(async (q) => (await q<{ old: boolean }>("select created_at < now() - interval '24 hours' as old from public.activities where id = $1", [own])).rows[0].old)).toBe(true);
      expect(code(await remove(k1.token, "note", own))).toEqual([403, "forbidden"]);
      expect(await exists(own)).toBe(1);
      // a read-only key never writes
      const ro = await makeKey(admin, org, { readOnly: true });
      expect((await remove(ro.token, "note", own)).status).toBe(403);
      expect(await exists(own)).toBe(1);
      // an admin deletes any note, at any time
      expect((await remove(kAdmin.token, "note", own)).status).toBe(200);
      expect(await exists(own)).toBe(0);
      // someone else's private note: m2 does not even see it (404); the owner deletes it
      const hidden = await note(m1, org, lead, { private: true });
      expect(code(await remove(k2.token, "note", hidden))).toEqual([404, "not_found"]);
      expect((await remove(kOwner.token, "note", hidden)).status).toBe(200);
      expect(await exists(hidden)).toBe(0);
    });

    it("an idempotent replay answers the same, without a recycle bin; a note of another business is not found; a call log is not a note", async () => {
      const key = await makeKey(owner, org);
      const id = await note(owner, org, lead);
      const first = await remove(key.token, "note", id, "note-del-1");
      expect([first.status, first.body.data]).toEqual([200, { id, in_recycle_bin: false }]);
      const again = await remove(key.token, "note", id, "note-del-1");
      expect([again.status, again.body.result, again.body.data, again.headers["Idempotent-Replayed"]]).toEqual([200, "deleted", { id, in_recycle_bin: false }, "true"]);
      const foreign = await note(outsider, orgB, leadB);
      expect(code(await remove(key.token, "note", foreign))).toEqual([404, "not_found"]);
      expect(await exists(foreign)).toBe(1);
      const logged = await asAdmin(
        async (q) => (await q<{ id: string }>("insert into public.activities (organization_id, type, body, lead_id, created_by) values ($1, 'call', 'שיחה', $2, $3) returning id", [org, lead, owner.id])).rows[0].id,
      );
      expect(code(await remove(key.token, "note", logged))).toEqual([404, "not_found"]);
      expect(await exists(logged)).toBe(1);
      // other objects still go to the recycle bin
      const company = (await create(key.token, "company", { name: "חברה לסל" })).body.data as Row;
      const binned = await remove(key.token, "company", company.id);
      expect(binned.body.data).toEqual({ id: company.id, in_recycle_bin: true });
    });
  });

  describe("(a2) a hand paste with Windows line endings (review of 069bdf76)", () => {
    it("app.api_as_write stored with CRLF still passes app.api_inner_ok, and the API still answers", async () => {
      const fn = "app.api_as_write(uuid, text, text, uuid, jsonb, text[], text)";
      const original = await asAdmin(async (q) => (await q<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [fn])).rows[0].d);
      expect(original).not.toContain("\r");
      // CREATE OR REPLACE keeps the owner (authenticated) and the grants, as the owner's paste does
      await asAdmin((q) => q(original.replace(/\n/g, "\r\n")));
      try {
        const facts = await asAdmin(
          async (q) =>
            (
              await q<{ cr: boolean; ok: boolean; owner: string }>(
                "select position(chr(13) in p.prosrc) > 0 as cr, app.api_inner_ok(p.oid::regprocedure) as ok, p.proowner::regrole::text as owner from pg_proc p where p.oid = $1::regprocedure",
                [fn],
              )
            ).rows[0],
        );
        expect(facts).toEqual({ cr: true, ok: true, owner: "authenticated" });
        const key = await makeKey(m1, org);
        const made = await create(key.token, "note", { body: "אחרי הדבקה", lead_id: lead });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        const id = (made.body.data as Row).id;
        const gone = await remove(key.token, "note", id);
        expect([gone.status, gone.body.data]).toEqual([200, { id, in_recycle_bin: false }]);
        // a real change of the body still fails the pin
        await asAdmin((q) => q(original.replace("BACKLOG 17: a deleted note has no recycle bin", "BACKLOG 17: changed")));
        expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.api_inner_ok($1::regprocedure) as ok", [fn])).rows[0].ok)).toBe(false);
        expect((await create(key.token, "note", { body: "x", lead_id: lead })).status).toBe(500);
      } finally {
        await asAdmin((q) => q(original));
      }
      expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.api_inner_ok($1::regprocedure) as ok", [fn])).rows[0].ok)).toBe(true);
    });

    it("the paste's closing check raises unless every inner function passes the pin", async () => {
      const file = readFileSync(path.join(__dirname, "../../supabase/migrations/20261006021647_api_note_delete_paste.sql"), "utf8");
      const block = file.slice(file.lastIndexOf("do $$"));
      expect(block).toContain("raise exception");
      await asAdmin((q) => q(block));
      const fn = "app.api_as_get(uuid, text, uuid, text[])";
      const original = await asAdmin(async (q) => (await q<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [fn])).rows[0].d);
      await asAdmin((q) => q(original.replace("begin", "begin\n  perform 1;")));
      try {
        expect((await pgError(asAdmin((q) => q(block)))).message).toContain("not the reviewed body");
      } finally {
        await asAdmin((q) => q(original));
      }
    });
  });

  describe("(b) an Israeli company number with spaces", () => {
    it("is normalized by app.company_tax_id_norm; a foreign number keeps its inner spaces", async () => {
      const norm = (v: string | null, c: string | null) =>
        asAdmin(async (q) => (await q<{ n: string | null }>("select app.company_tax_id_norm($1, $2) as n", [v, c])).rows[0].n);
      expect(await norm(IL_SPACED, "IL")).toBe(IL_NUMBER);
      expect(await norm(" 51 412 ", "IL")).toBe("000051412");
      // owner (892) ב: dashes (ASCII hyphen, maqaf, en dash) are removed too, as copied from the registrar
      expect(await norm("12-345", "IL")).toBe("000012345");
      expect(await norm("123-45678-2", "IL")).toBe(IL_NUMBER);
      expect(await norm("123־456–782", "IL")).toBe(IL_NUMBER);
      expect(await norm("12-34a", "IL")).toBe("12-34a");
      expect(await norm("AB-12", "DE")).toBe("AB-12");
      expect(await norm(" AB 12 ", "DE")).toBe("AB 12");
      expect(await norm(null, "IL")).toBeNull();
    });

    it("owner (892) ב: the shared fixture (= israeliIdNumber): stored as its 9 digits, or refused", async () => {
      for (const c of strip.cases) {
        const got = await asUser(owner.id, async (q) => {
          await q("savepoint s");
          try {
            const row = (
              await q<{ t: string }>(
                "insert into public.companies (organization_id, name, country, tax_id) select $1, 'מראה', 'IL', $2 returning tax_id as t",
                [org, c.input],
              )
            ).rows[0];
            return row.t;
          } catch (e) {
            if ((e as { hint?: string }).hint !== "tax_id:invalid") throw e;
            return null;
          } finally {
            await q("rollback to savepoint s");
          }
        });
        expect(got, JSON.stringify(c.input)).toBe(c.il);
      }
    });

    it("a person's write with spaces is stored in the normal form; an invalid number is still refused", async () => {
      const id = await asUser(owner.id, async (q) =>
        (await q<{ id: string }>("insert into public.companies (organization_id, name, country, tax_id) values ($1, 'רווחים', 'IL', $2) returning id", [org, IL_SPACED])).rows[0].id,
      );
      expect(await asAdmin(async (q) => (await q<{ t: string }>("select tax_id as t from public.companies where id = $1", [id])).rows[0].t)).toBe(IL_NUMBER);
      const dashed = await asUser(owner.id, async (q) =>
        (await q<{ t: string }>("insert into public.companies (organization_id, name, country, tax_id) values ($1, 'מקפים', 'IL', '12-345678-2') returning tax_id as t", [org])).rows[0].t,
      );
      expect(dashed).toBe(IL_NUMBER);
      // a foreign number keeps its dashes (its own rule allows them)
      const foreign = await asUser(owner.id, async (q) =>
        (await q<{ t: string }>("insert into public.companies (organization_id, name, country, tax_id) values ($1, 'זרה', 'DE', ' HRB-123 ') returning tax_id as t", [org])).rows[0].t,
      );
      expect(foreign).toBe("HRB-123");
      // 51-412345-6 fails its check digit: refused, dashes or not
      expect((await pgError(asUser(owner.id, (q) => q("insert into public.companies (organization_id, name, country, tax_id) values ($1, 'ביקורת', 'IL', '51-412345-6')", [org])))).hint).toBe("tax_id:invalid");
      await asAdmin((q) => q("update public.companies set deleted_at = now() where organization_id = $1 and name in ('מקפים', 'זרה')", [org]));
      const bad = await pgError(asUser(owner.id, (q) => q("insert into public.companies (organization_id, name, country, tax_id) values ($1, 'שגוי', 'IL', '123 456 789')", [org])));
      expect(bad.hint).toBe("tax_id:invalid");
      // an update that leaves the number alone is not judged again
      await asUser(owner.id, (q) => q("update public.companies set name = 'רווחים 2' where id = $1", [id]));
      await asAdmin((q) => q("update public.companies set deleted_at = now() where id = $1", [id]));
    });

    it("the API stores, upserts and filters a spaced or dashed number as its stored form", async () => {
      const key = await makeKey(owner, org);
      const made = await create(key.token, "company", { name: "חברת API", country: "IL", tax_id: IL_SPACED });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = (made.body.data as Row).id;
      expect((made.body.data as Row).tax_id).toBe(IL_NUMBER);
      // a plain upsert and a spaced one find the same company
      const plain = await upsert(key.token, "company", { tax_id: IL_NUMBER, name: "חברת API 2", match_on: "tax_id" });
      expect([plain.status, (plain.body.data as Row).id]).toEqual([200, id]);
      const spaced = await upsert(key.token, "company", { tax_id: "123 456 782", city: "חיפה", match_on: "tax_id" });
      expect([spaced.status, (spaced.body.data as Row).id]).toEqual([200, id]);
      expect(await asAdmin((q) => count(q, "select 1 from public.companies where organization_id = $1 and tax_id = $2 and deleted_at is null", [org, IL_NUMBER]))).toBe(1);
      const found = await list(key.token, "company", { tax_id: IL_NUMBER });
      expect((found.body.data as Row[]).map((r) => r.id)).toEqual([id]);
      // owner (892) ב: with dashes too, in an upsert and in a list filter
      const dashed = await upsert(key.token, "company", { tax_id: "123-45678-2", city: "עכו", match_on: "tax_id" });
      expect([dashed.status, (dashed.body.data as Row).id, (dashed.body.data as Row).city]).toEqual([200, id, "עכו"]);
      const byDashes = await list(key.token, "company", { tax_id: "12-3456782" });
      expect(byDashes.status, JSON.stringify(byDashes.body)).toBe(200);
      expect((byDashes.body.data as Row[]).map((r) => r.id)).toEqual([id]);
      expect(await asAdmin((q) => count(q, "select 1 from public.companies where organization_id = $1 and tax_id = $2 and deleted_at is null", [org, IL_NUMBER]))).toBe(1);
    });
  });

  describe("(c) WhatsApp opt-out failures, (d) the words", () => {
    let wOrg: string;
    let wOwner: U;
    let number: string;
    let seq = (process.pid % 100000) * 1000 + 548;
    const msgId = () => `wamid.BK17${(seq += 1)}AAA=`;
    const inbound = (messages: unknown[]) =>
      asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.whatsapp_inbound($1, $2, '[]') as r", [number, JSON.stringify(messages)])).rows[0].r);
    const logs = (action: string) =>
      asAdmin(async (q) => (await q<{ details: Record<string, unknown> }>("select details from app.platform_log where action = $1 and organization_id = $2 order by id", [action, wOrg])).rows);

    beforeAll(async () => {
      await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', 'test-consent-key') on conflict (key) do update set value = excluded.value"));
      wOwner = await createUser("bk17-wa");
      wOrg = await createOrg(wOwner.id, "עסק WhatsApp");
      number = String(548000000000 + (process.pid % 100000));
      const made = await asUser(wOwner.id, async (q) => {
        const id = (
          await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'x', '{}') returning id", [wOrg, number])
        ).rows[0].id;
        await q("select public.integration_secret_set($1, $2, $3, 1)", [wOrg, id, `ps1.1.AAAAAAAAAAAAAAAA.VG9rZW4${wOrg.slice(0, 4)}.BBBBBBBBBBBBBBBBBBBBBB`]);
        return id;
      });
      await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [made]));
    });

    it("a failed opt-out counts on the day row (last SQLSTATE and message id), never one log line per try; the night writes one line", async () => {
      const lead1 = await insertLead(wOwner.id, wOrg, { phone: "052-5480011" });
      await asAdmin((q) => q("alter table app.whatsapp_optout_counts add constraint whatsapp_optout_counts_bk17_fail check (n < 0) not valid"));
      const ids = [msgId(), msgId()];
      try {
        // two of Meta's tries, the second post with two failing entries
        expect(await inbound([{ id: ids[0], from: "972525480011", type: "text", body: "הסר" }])).toMatchObject({ received: 0, retry: 1 });
        expect(await inbound([
          { id: ids[0], from: "972525480011", type: "text", body: "הסר" },
          { id: ids[1], from: "972525480011", type: "text", body: "Stop promotions" },
        ])).toMatchObject({ received: 0, retry: 2 });
      } finally {
        await asAdmin((q) => q("alter table app.whatsapp_optout_counts drop constraint whatsapp_optout_counts_bk17_fail"));
      }
      expect(await logs("whatsapp.optout_failed")).toEqual([]);
      const row = await asAdmin(
        async (q) =>
          (
            await q<{ n: number; s: string; m: string; failed: number }>(
              "select optout_failed as n, optout_failed_sqlstate as s, optout_failed_message_id as m, failed from app.whatsapp_drop_days where organization_id = $1 and day = (now() at time zone 'UTC')::date",
              [wOrg],
            )
          ).rows[0],
      );
      expect(row).toEqual({ n: 3, s: "23514", m: ids[1], failed: 0 });
      // the day ends: one line with the count; no 'whatsapp.dropped' line, since nothing was dropped
      await asAdmin((q) => q("update app.whatsapp_drop_days set day = day - 1 where organization_id = $1 and day = (now() at time zone 'UTC')::date", [wOrg]));
      await asAdmin((q) => q("select app.flush_whatsapp_drops()"));
      const lines = await logs("whatsapp.optout_failed");
      expect(lines).toHaveLength(1);
      expect(lines[0].details).toMatchObject({ count: 3, sqlstate: "23514", whatsapp_message_id: ids[1] });
      expect(Object.keys(lines[0].details).sort()).toEqual(["count", "day", "sqlstate", "whatsapp_message_id"]);
      expect(await logs("whatsapp.dropped")).toEqual([]);
      await asAdmin((q) => q("select app.flush_whatsapp_drops()"));
      expect(await logs("whatsapp.optout_failed")).toHaveLength(1);
      // Meta's next try is judged and kept
      expect(await inbound([{ id: ids[0], from: "972525480011", type: "text", body: "הסר" }])).toMatchObject({ received: 1 });
      expect(await asAdmin((q) => count(q, "select 1 from public.consents where lead_id = $1 and state = 'withdrawn'", [lead1]))).toBe(1);
    });

    it("a day with drops and failed opt-outs logs one line of each; the row helper is internal", async () => {
      await asAdmin(async (q) => {
        await q("select app.whatsapp_drop_note($1, 0, 2, 0, 1)", [wOrg]);
        await q("select app.whatsapp_optout_failed_note($1, 4, 'XX000', 'wamid.x=')", [wOrg]);
        await q("select app.whatsapp_optout_failed_note($1, 0, '23514', 'ignored')", [wOrg]);
        await q("select app.whatsapp_optout_failed_note($1, 1, 'not a state', 'has a space')", [wOrg]);
        await q("update app.whatsapp_drop_days set day = day - 2 where organization_id = $1 and day = (now() at time zone 'UTC')::date", [wOrg]);
        await q("select app.flush_whatsapp_drops()");
      });
      const failed = await logs("whatsapp.optout_failed");
      expect(failed[failed.length - 1].details).toMatchObject({ count: 5, sqlstate: "XX000", whatsapp_message_id: "wamid.x=" });
      const dropped = await logs("whatsapp.dropped");
      expect(dropped).toHaveLength(1);
      expect(dropped[0].details).toMatchObject({ ignored: 2, failed: 1, total: 3 });
      for (const role of ["anon", "authenticated", "service_role"]) {
        const ok = await asAdmin(
          async (q) => (await q<{ ok: boolean }>("select has_function_privilege($1, 'app.whatsapp_optout_failed_note(uuid, integer, text, text)', 'execute') as ok", [role])).rows[0].ok,
        );
        expect(ok, role).toBe(false);
      }
    });

    it("'stop promotions', 'stop all' and 'opt out' are opt-out replies, typed or on a button, on SMS and WhatsApp; a sentence is not", async () => {
      const reply = (body: string) => asAdmin(async (q) => (await q<{ r: boolean }>("select app.sms_optout_reply($1) as r", [body])).rows[0].r);
      for (const body of ["Stop promotions", "STOP PROMOTIONS", "stop all", "STOPALL", "Opt out", "opt-out"]) {
        expect(await reply(body), body).toBe(true);
      }
      for (const body of ["stop promotions please", "promotions", "opt in"]) {
        expect(await reply(body), body).toBe(false);
      }
      const lead2 = await insertLead(wOwner.id, wOrg, { phone: "052-5480012" });
      await inbound([{ id: msgId(), from: "972525480012", type: "text", body: "Opt out" }]);
      expect(await asAdmin((q) => count(q, "select 1 from public.consents where lead_id = $1 and state = 'withdrawn' and channel = 'whatsapp'", [lead2]))).toBe(1);
    });
  });
});
