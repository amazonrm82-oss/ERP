import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, closePool, createOrg, createUser, defaultLeadStatus, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = { status: number; body: { data?: unknown; error?: { code: string }; result?: string }; log_code?: string };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * RVW-191 ז (_api_note_view_log.sql) and RVW-219 ב (_email_forward_view_log.sql, _email_forward_view_log_validate.sql): in a
 * business in sensitive information mode (PRV-05) (1) a note read through the public API logs a view of the record it belongs
 * to (record_views kind api, as the key's member); (2) a forwarded email reply (EML-04) logs a view of the record it is kept on
 * as the person it is forwarded to (kind email_forward), and a logging failure never stops the forward.
 */
describe("privacy view logs for API notes and email forwards (RVW-191 ז, RVW-219 ב)", () => {
  let owner: U, member: U;
  let org: string;
  let lead: string, contact: string;
  let seq = (process.pid % 100000) * 1000;
  const next = () => (seq += 1);

  const views = (user: U, kind?: string) =>
    asAdmin(async (q) => (await q<{ kind: string; entity_type: string | null; entity_id: string | null; views: number }>(
      `select kind, entity_type, entity_id, views from public.record_views
        where organization_id = $1 and user_id = $2 and hour = date_trunc('hour', now(), 'UTC') and ($3::text is null or kind = $3)
        order by kind, entity_type, entity_id`,
      [org, user.id, kind ?? null])).rows);
  const clearViews = () => asAdmin((q) => q("update public.record_views set hour = hour - interval '1 day' where organization_id = $1", [org]));
  const setMode = (on: boolean) => asMfaUser(owner.id, (q) => q("select public.sensitive_mode_set($1, $2)", [org, on]));

  beforeAll(async () => {
    owner = await createUser("pvl-owner");
    org = await createOrg(owner.id, "עסק יומן צפיות");
    member = await addMember(org, owner.id, "member", "pvl-member");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}'::jsonb, limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_api_requests_per_minute\": 1000, \"max_api_requests_per_day\": 100000}'::jsonb where organization_id = $1", [org]));
    const status = await defaultLeadStatus(org);
    lead = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.leads (organization_id, full_name, status_id, owner_id, email) values ($1, 'ליד יומן', $2, $3, 'pvl-lead@cust.example') returning id",
      [org, status, member.id])).rows[0].id);
    contact = await asAdmin(async (q) => (await q<{ id: string }>(
      "insert into public.contacts (organization_id, first_name, owner_id, email) values ($1, 'איש קשר יומן', $2, 'pvl-contact@cust.example') returning id",
      [org, member.id])).rows[0].id);
  });

  describe("notes read through the public API (RVW-191 ז)", () => {
    const makeKey = async (user: U, readOnly = false) => {
      const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
      await asAdmin(async (q) => {
        const k = (await q<{ id: string }>(
          "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, $5, $4, $2) returning id",
          [org, user.id, token.slice(0, 13), ["lead", "contact", "note"], readOnly],
        )).rows[0].id;
        await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, org, sha(token)]);
      });
      return token;
    };
    const call = (fn: string, args: unknown[]) =>
      asService(async (q) => {
        const ph = args.map((_, i) => `$${i + 1}`).join(", ");
        return (await q<{ r: Answer }>(`select public.${fn}(${ph}) as r`, args)).rows[0].r;
      });

    it("outside the mode a note read writes nothing", async () => {
      await setMode(false);
      await clearViews();
      const token = await makeKey(member);
      const made = await call("api_create", [sha(token), "note", JSON.stringify({ lead_id: lead, body: "הערה ראשונה" }), null]);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect((await call("api_list", [sha(token), "note", "{}"])).status).toBe(200);
      expect(await views(member)).toEqual([]);
    });

    it("in the mode a list, a get, a create and an update of a note log a view of its record (kind api)", async () => {
      await setMode(true);
      await clearViews();
      const token = await makeKey(member);
      // a create on the contact: the returned note logs the contact
      const made = await call("api_create", [sha(token), "note", JSON.stringify({ contact_id: contact, body: "הערה על איש הקשר" }), null]);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const noteId = (made.body.data as { id: string }).id;
      expect(await views(member)).toEqual([{ kind: "api", entity_type: "contact", entity_id: contact, views: 1 }]);
      // a get and an update of the same note: one more view each, on the same row
      expect((await call("api_get", [sha(token), "note", noteId])).status).toBe(200);
      const upd = await call("api_update", [sha(token), "note", noteId, JSON.stringify({ body: "עודכן" }), null]);
      expect(upd.status, JSON.stringify(upd.body)).toBe(200);
      expect(await views(member)).toEqual([{ kind: "api", entity_type: "contact", entity_id: contact, views: 3 }]);
      // a list returns the lead's note and the contact's: each record once more
      const listed = await call("api_list", [sha(token), "note", "{}"]);
      expect(listed.status).toBe(200);
      expect((listed.body.data as unknown[]).length).toBe(2);
      expect(await views(member)).toEqual([
        { kind: "api", entity_type: "contact", entity_id: contact, views: 4 },
        { kind: "api", entity_type: "lead", entity_id: lead, views: 1 },
      ]);
      // a note not found logs nothing more
      expect((await call("api_get", [sha(token), "note", "00000000-0000-0000-0000-000000000000"])).status).toBe(404);
      expect((await views(member)).map((r) => r.views)).toEqual([4, 1]);
      // shown in the personal data access log as an API read
      const log = await asMfaUser(owner.id, async (q) => (await q<{ r: { items: { action: string; entity_id: string; user_id: string }[] } }>(
        "select public.personal_data_access_log($1, now() - interval '1 hour', now() + interval '1 minute') as r", [org])).rows[0].r);
      expect(log.items.filter((i) => i.action === "api" && i.user_id === member.id).map((i) => i.entity_id).sort()).toEqual([contact, lead].sort());
    });

    it("a note on a record of another business is never read by id (the helper reads only the business's own notes)", async () => {
      const outsider = await createUser("pvl-outsider");
      const otherOrg = await createOrg(outsider.id, "עסק אחר");
      const otherLead = await insertLead(outsider.id, otherOrg, { full_name: "זר" });
      const otherNote = await asAdmin(async (q) => (await q<{ id: string }>(
        "insert into public.activities (organization_id, type, body, lead_id, created_by) values ($1, 'note', 'זרה', $2, $3) returning id",
        [otherOrg, otherLead, outsider.id])).rows[0].id);
      await clearViews();
      const n = await asAdmin(async (q) => (await q<{ n: number }>("select app.api_view_log($1, $2, 'note', array[$3::uuid]) as n", [org, member.id, otherNote])).rows[0].n);
      expect(n).toBe(0);
      expect(await views(member)).toEqual([]);
    });
  });

  describe("email replies forwarded to the person (RVW-219 ב)", () => {
    const mid = () => `<pvl${next()}@mail.example>`;
    beforeEach(() =>
      asAdmin((q) => q("insert into app.job_kind_seen (kind, last_claimed_at) values ('email.forward', now()) on conflict (kind) do update set last_claimed_at = now()")),
    );
    const inbound = (local: string, email: Record<string, unknown>) =>
      asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.email_inbound('fake', $1, $2, true) as r", [local, JSON.stringify(email)])).rows[0].r);
    /** A sent email job of the record with a reply token for `forwardTo`, a stored reply, and the forward job claimed. */
    const forwarded = async (column: "lead_id" | "contact_id", record: string, address: string) => {
      const job = await asAdmin(async (q) => (await q<{ id: string; lease_id: string }>(
        `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
         values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
        [org, JSON.stringify({ channel: "email", [column]: record, message_type: "requested_document" })])).rows[0]);
      const local = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, $3) as l", [job.id, job.lease_id, member.id])).rows[0].l);
      await asAdmin((q) => q(
        `insert into public.messages (organization_id, ${column}, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)`,
        [org, record, `pvl-out-${next()}`, job.id]));
      expect(await inbound(local, { id: mid(), from: { address }, subject: "Re: שאלה", text: "תשובה" })).toEqual({ status: "stored" });
      const fwd = await asAdmin(async (q) => (await q<{ id: string }>(
        "select id from app.jobs where organization_id = $1 and kind = 'email.forward' and status = 'queued' order by created_at desc limit 1", [org])).rows[0].id);
      const rows = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['email.forward'], 100) as r")).rows[0].r);
      const claimed = rows.find((r) => r.id === fwd);
      expect(claimed, "claimed").toBeDefined();
      return claimed as { id: string; lease: string };
    };
    const compose = (job: { id: string; lease: string }, cap: string | null = null) =>
      asService(async (q) => {
        if (cap !== null) await q("select set_config('app.record_view_hour_cap', $1, true)", [cap]);
        return (await q<{ r: Record<string, unknown> }>("select public.email_forward_compose($1, $2) as r", [job.id, job.lease])).rows[0].r;
      });

    it("outside the mode a forward writes nothing", async () => {
      await setMode(false);
      await clearViews();
      const job = await forwarded("lead_id", lead, "pvl-lead@cust.example");
      expect((await compose(job)).to).toBe(member.email);
      expect(await views(member, "email_forward")).toEqual([]);
    });

    it("in the mode a forward logs one view of the reply's record as the person it goes to", async () => {
      await setMode(true);
      await clearViews();
      const first = await forwarded("lead_id", lead, "pvl-lead@cust.example");
      expect((await compose(first)).to).toBe(member.email);
      const second = await forwarded("contact_id", contact, "pvl-contact@cust.example");
      expect((await compose(second)).record_kind).toBe("contact");
      expect(await views(member, "email_forward")).toEqual([
        { kind: "email_forward", entity_type: "contact", entity_id: contact, views: 1 },
        { kind: "email_forward", entity_type: "lead", entity_id: lead, views: 1 },
      ]);
      // a stale lease refuses and logs nothing more
      expect(await compose({ id: second.id, lease: "00000000-0000-4000-8000-000000000000" })).toEqual({ refused: "stale" });
      expect((await views(member, "email_forward")).map((r) => r.views)).toEqual([1, 1]);
      // shown in the access log under its own action
      const log = await asMfaUser(owner.id, async (q) => (await q<{ r: { items: { action: string; entity_id: string; user_id: string }[] } }>(
        "select public.personal_data_access_log($1, now() - interval '1 hour', now() + interval '1 minute') as r", [org])).rows[0].r);
      expect(log.items.filter((i) => i.action === "email_forward").map((i) => i.entity_id).sort()).toEqual([contact, lead].sort());
    });

    it("past the hourly cap the forward counts on the over_cap row", async () => {
      await clearViews();
      const job = await forwarded("lead_id", lead, "pvl-lead@cust.example");
      expect((await compose(job, "0")).to).toBe(member.email);
      expect(await views(member)).toEqual([{ kind: "over_cap", entity_type: null, entity_id: null, views: 1 }]);
    });

    it("a logging failure never stops the forward", async () => {
      await clearViews();
      const job = await forwarded("lead_id", lead, "pvl-lead@cust.example");
      // an unreadable hourly cap makes the helper raise (it reads the cap only for a record not yet logged this hour)
      const answer = await compose(job, "not-a-number");
      expect(answer.to).toBe(member.email);
      expect(answer.text).toBe("תשובה");
      expect(await views(member)).toEqual([]);
    });

    it("the kind check is validated and the helper is reachable by no client role", async () => {
      const valid = await asAdmin(async (q) => (await q<{ v: boolean; d: string }>(
        "select convalidated as v, pg_get_constraintdef(oid) as d from pg_constraint where conname = 'record_views_kind'")).rows[0]);
      expect(valid.v).toBe(true);
      expect(valid.d).toContain("email_forward");
      const granted = await asAdmin(async (q) => (await q<{ r: string | null }>(
        "select string_agg(r, ',' order by r) as r from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r, 'app.email_forward_view_log(uuid, uuid, text, uuid)', 'execute')")).rows[0].r);
      expect(granted).toBeNull();
    });
  });
});
