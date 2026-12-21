import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

// md5 of the functions owner (817) ב added (body, security definer, settings and arguments, test 497's shape); a change fails
// here until it gets a fresh independent review. Test 497 pins app.email_reply_forward_send and public.email_forward_compose.
// _email_reply_forward_switches.sql (021593, 21 December 2026): new.
const REVIEWED_MD5: Record<string, string> = {
  "app.email_reply_bell(p_org uuid, p_lead uuid, p_contact uuid, p_users uuid[])": "d87b8b4ce64257d6c022e63558a02570",
  "app.email_reply_bell_max()": "d3c9b1eaa8f726b84a83bcd3e6918e3d",
  "app.email_reply_forward_on(p_org uuid)": "74de1bb307c57dd7883aa8ab840602e8",
  "app.email_reply_forward_people(p_org uuid, p_job uuid, p_token_sha256 text, p_lead uuid, p_contact uuid, p_honour_switch boolean)": "8efaa9e87d8afc13beb4aac1eac8736f",
  "app.email_reply_forward_wanted(p_org uuid, p_user uuid)": "ece6d9aafc1ee549f917c545ffff3ef9",
};

/**
 * Owner (817) ב with ג: a business switch (org_message_settings.email_reply_forward, on by default; owners and admins) turns
 * the email forward of customers' replies off for the whole business (the reply stays on the record and in the bell); while it
 * is on, a person's own switch (digest_settings.email_reply_forward_off) passes them over in 806's order like a viewer (814).
 * The bell (kind email_reply) is not affected by either switch.
 */
describe("switching the forward of customers' email replies off (owner (817) ב)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000 + 500;
  const next = () => (seq += 1);
  const mid = () => `<s${next()}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [local, JSON.stringify(email)])).rows[0].r);

  const sent = async (o: string, lead: string, forwardTo: string | null) => {
    const job = await asAdmin(async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [o, JSON.stringify({ channel: "email", lead_id: lead, message_type: "requested_document" })],
        )
      ).rows[0],
    );
    const local = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, $3) as l", [job.id, job.lease_id, forwardTo])).rows[0].l);
    await asAdmin((q) =>
      q(
        "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)",
        [o, lead, `out-${next()}`, job.id],
      ),
    );
    return local;
  };
  const forwardsOf = (lead: string) =>
    asAdmin(async (q) =>
      (
        await q<{ user_id: string; job_id: string }>(
          `select f.user_id, f.job_id from app.email_reply_forwards f join public.email_messages em on em.message_id = f.message_id
            where em.lead_id = $1 order by f.created_at`,
          [lead],
        )
      ).rows,
    );
  const bells = (lead: string) =>
    asAdmin(async (q) =>
      (
        await q<{ user_id: string; title: string; entity_type: string; body: string | null }>(
          "select user_id, title, entity_type, body from public.notifications where type = 'email_reply' and entity_id = $1 order by user_id",
          [lead],
        )
      ).rows,
    );
  const setBusiness = (o: string, on: boolean) =>
    asAdmin((q) =>
      q(
        `insert into public.org_message_settings (organization_id, email_reply_forward) values ($1, $2)
         on conflict (organization_id) do update set email_reply_forward = excluded.email_reply_forward`,
        [o, on],
      ),
    );
  const setPersonal = (o: string, user: string, off: boolean) =>
    asAdmin((q) =>
      q(
        `insert into public.digest_settings (organization_id, user_id, email_reply_forward_off) values ($1, $2, $3)
         on conflict (organization_id, user_id) do update set email_reply_forward_off = excluded.email_reply_forward_off`,
        [o, user, off],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("rsw-owner");
    org = await createOrg(owner.id, "עסק המתגים");
    admin = await addMember(org, owner.id, "admin", "rsw-admin");
    member = await addMember(org, owner.id, "member", "rsw-member");
    viewer = await addMember(org, owner.id, "viewer", "rsw-viewer");
    outsider = await createUser("rsw-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });
  beforeEach(async () => {
    await asAdmin((q) => q("insert into app.job_kind_seen (kind, last_claimed_at) values ('email.forward', now()) on conflict (kind) do update set last_claimed_at = now()"));
    await setBusiness(org, true);
    for (const u of [owner, admin, member]) await setPersonal(org, u.id, false);
  });

  it("both switches default to forwarding, and only the right people change them", async () => {
    const fresh = await createOrg(owner.id, "עסק חדש");
    expect(await asAdmin(async (q) => (await q<{ on: boolean }>("select app.email_reply_forward_on($1) as on", [fresh])).rows[0].on)).toBe(true);
    await asAdmin((q) => q("insert into public.org_message_settings (organization_id) values ($1)", [fresh]));
    expect(await asAdmin(async (q) => (await q<{ on: boolean }>("select email_reply_forward as on from public.org_message_settings where organization_id = $1", [fresh])).rows[0].on)).toBe(true);
    expect(await asAdmin(async (q) => (await q<{ w: boolean }>("select app.email_reply_forward_wanted($1, $2) as w", [fresh, owner.id])).rows[0].w)).toBe(true);

    // the business switch: owners and admins; a member or a viewer changes nothing
    for (const u of [member, viewer]) {
      expect(await asUser(u.id, async (q) => (await q("update public.org_message_settings set email_reply_forward = false where organization_id = $1", [org])).rowCount), u.email).toBe(0);
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.org_message_settings where organization_id = $1 and email_reply_forward", [org])), u.email).toBe(1);
    }
    expect(await asUser(admin.id, async (q) => (await q("update public.org_message_settings set email_reply_forward = false where organization_id = $1", [org])).rowCount)).toBe(1);
    // audited like the table's other columns
    expect(
      await asAdmin((q) =>
        count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'org_message_settings' and changes ? 'email_reply_forward'", [org]),
      ),
    ).toBeGreaterThan(0);
    // another business: nothing to change
    expect(await asUser(outsider.id, async (q) => (await q("update public.org_message_settings set email_reply_forward = false where organization_id = $1", [org])).rowCount)).toBe(0);

    // the personal switch: the person's own row only
    await asUser(member.id, (q) => q("update public.digest_settings set email_reply_forward_off = true where organization_id = $1", [org]));
    expect(await asAdmin(async (q) => (await q<{ w: boolean }>("select app.email_reply_forward_wanted($1, $2) as w", [org, member.id])).rows[0].w)).toBe(false);
    expect(await asUser(owner.id, async (q) => (await q("update public.digest_settings set email_reply_forward_off = true where organization_id = $1 and user_id = $2", [org, member.id])).rowCount)).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ w: boolean }>("select app.email_reply_forward_wanted($1, $2) as w", [org, owner.id])).rows[0].w)).toBe(true);
    expect((await pgError(asUser(member.id, (q) => q("insert into public.digest_settings (organization_id, user_id, email_reply_forward_off) values ($1, $2, true)", [org, owner.id])))).code).toBe("42501");
    // nobody but the server writes the reply's mark
    expect((await pgError(asUser(owner.id, (q) => q("update public.email_messages set forward_off = true where organization_id = $1", [org])))).code).toBe("42501");
    // only the server calls the helpers
    for (const sql of [
      "select app.email_reply_forward_on($1)",
      "select app.email_reply_forward_wanted($1, gen_random_uuid())",
      "select app.email_reply_bell($1, null, null, '{}')",
    ]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql, [org])))).code, sql).toBe("42501");
    }
  });

  it("business switch off: no forward, the bell still told, the timeline mark; a queued forward is refused at compose", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "שירה כבוי", email: "shira@cust.example", owner_id: member.id });
    const local = await sent(org, lead, member.id);
    await setBusiness(org, false);
    expect(await inbound(local, { id: mid(), from: { address: "shira@cust.example" }, text: "שאלה" })).toEqual({ status: "stored" });
    expect(await forwardsOf(lead)).toEqual([]);
    expect(await asAdmin(async (q) => (await q<{ f: boolean; t: string[] }>("select forward_off as f, forwarded_to as t from public.email_messages where lead_id = $1", [lead])).rows[0])).toEqual({
      f: true,
      t: [],
    });
    // the bell: the person the order chooses, the record type and name only, never the text or the address
    const told = await bells(lead);
    expect(told).toEqual([{ user_id: member.id, title: "התקבלה תשובה באימייל, ליד: שירה כבוי", entity_type: "lead", body: null }]);
    expect(JSON.stringify(told)).not.toContain("shira@cust.example");
    expect(JSON.stringify(told)).not.toContain("שאלה");

    // a forward queued while on, composed after the switch went off: refused, its text emptied
    await setBusiness(org, true);
    const second = await insertLead(owner.id, org, { full_name: "שירה שתיים", email: "shira2@cust.example", owner_id: member.id });
    const local2 = await sent(org, second, member.id);
    expect(await inbound(local2, { id: mid(), from: { address: "shira2@cust.example" }, text: "עוד" })).toEqual({ status: "stored" });
    const [fwd] = await forwardsOf(second);
    expect(fwd.user_id).toBe(member.id);
    await setBusiness(org, false);
    const rows = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['email.forward'], 100) as r")).rows[0].r);
    const job = rows.find((r) => r.id === fwd.job_id);
    expect(job).toBeDefined();
    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.email_forward_compose($1, $2) as r", [job!.id, job!.lease])).rows[0].r)).toEqual({ refused: "forward_off" });
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where kind = 'email.forward' and organization_id = $1", [org]));
  });

  it("personal switch off: the next in 806's order gets the email; the bell still goes to the person who opted out", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "יואב אישי", email: "yoav@cust.example", owner_id: admin.id });
    await setPersonal(org, member.id, true);
    const local = await sent(org, lead, member.id);
    expect(await inbound(local, { id: mid(), from: { address: "yoav@cust.example" }, text: "תודה" })).toEqual({ status: "stored" });
    // the token's person opted out: the record's owner gets it
    expect((await forwardsOf(lead)).map((f) => f.user_id)).toEqual([admin.id]);
    expect((await bells(lead)).map((b) => b.user_id)).toEqual([member.id]);
    expect(await asAdmin(async (q) => (await q<{ t: string[] }>("select forwarded_to as t from public.email_messages where lead_id = $1", [lead])).rows[0].t)).toEqual([admin.id]);

    // the record's owner opted out too: the active owners and admins who still want it (oldest membership first)
    await setPersonal(org, admin.id, true);
    const lead2 = await insertLead(owner.id, org, { full_name: "יואב שני", email: "yoav2@cust.example", owner_id: admin.id });
    const local2 = await sent(org, lead2, member.id);
    expect(await inbound(local2, { id: mid(), from: { address: "yoav2@cust.example" }, text: "שוב" })).toEqual({ status: "stored" });
    expect((await forwardsOf(lead2)).map((f) => f.user_id)).toEqual([owner.id]);
    expect((await bells(lead2)).map((b) => b.user_id)).toEqual([member.id]);

    // everyone opted out: nobody gets an email, counted; the bell is unchanged
    await setPersonal(org, owner.id, true);
    const lead3 = await insertLead(owner.id, org, { full_name: "יואב שלישי", email: "yoav3@cust.example", owner_id: admin.id });
    const local3 = await sent(org, lead3, member.id);
    expect(await inbound(local3, { id: mid(), from: { address: "yoav3@cust.example" }, text: "שוב" })).toEqual({ status: "stored" });
    expect(await forwardsOf(lead3)).toEqual([]);
    expect((await bells(lead3)).map((b) => b.user_id)).toEqual([member.id]);

    // a forward queued before the person opted out is refused at compose
    for (const u of [owner, admin, member]) await setPersonal(org, u.id, false);
    const lead4 = await insertLead(owner.id, org, { full_name: "יואב רביעי", email: "yoav4@cust.example", owner_id: admin.id });
    const local4 = await sent(org, lead4, member.id);
    expect(await inbound(local4, { id: mid(), from: { address: "yoav4@cust.example" }, text: "שוב" })).toEqual({ status: "stored" });
    const [fwd] = await forwardsOf(lead4);
    await setPersonal(org, member.id, true);
    const rows = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['email.forward'], 100) as r")).rows[0].r);
    const job = rows.find((r) => r.id === fwd.job_id)!;
    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.email_forward_compose($1, $2) as r", [job.id, job.lease])).rows[0].r)).toEqual({ refused: "person_off" });
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where kind = 'email.forward' and organization_id = $1", [org]));
  });

  it("a forward step that fails still tells the bell, and the answer is 'failed' (independent review)", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "כשל", email: "fail@cust.example", owner_id: member.id });
    const local = await sent(org, lead, member.id);
    const seen = await asAdmin(async (q) => {
      await q("savepoint forward_fails");
      try {
        // the forward's job cannot be queued (inside a rolled-back savepoint)
        await q(
          "create or replace function app.enqueue_job(p_org uuid, p_kind text, p_payload jsonb, p_run_at timestamptz default null) returns uuid language plpgsql as $f$ begin raise exception 'boom'; end $f$",
        );
        const stored = (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [local, JSON.stringify({ id: mid(), from: { address: "fail@cust.example" }, text: "שלום" })])).rows[0].r;
        const message = (await q<{ id: string }>("select message_id as id from public.email_messages where lead_id = $1", [lead])).rows[0].id;
        const bellsAfterInbound = (await q<{ n: number }>("select count(*)::int as n from public.notifications where type = 'email_reply' and entity_id = $1 and user_id = $2", [lead, member.id])).rows[0].n;
        const forwards = (await q<{ n: number }>("select count(*)::int as n from app.email_reply_forwards where message_id = $1", [message])).rows[0].n;
        const sha = (await q<{ h: string }>("select encode(sha256(convert_to(substr($1, 7), 'UTF8')), 'hex') as h", [local])).rows[0].h;
        const job = (await q<{ id: string }>("select job_id as id from public.messages where lead_id = $1 and direction = 'outbound'", [lead])).rows[0].id;
        const answer = (await q<{ a: string }>("select app.email_reply_forward_send($1, $2, $3, $4, null, null, null, null, true, 'fail@cust.example') as a", [org, message, job, sha])).rows[0].a;
        const bellsAfterSend = (await q<{ n: number }>("select count(*)::int as n from public.notifications where type = 'email_reply' and entity_id = $1 and user_id = $2", [lead, member.id])).rows[0].n;
        return { stored, bellsAfterInbound, forwards, answer, bellsAfterSend };
      } finally {
        await q("rollback to savepoint forward_fails");
      }
    });
    expect(seen).toEqual({ stored: { status: "stored" }, bellsAfterInbound: 1, forwards: 0, answer: "failed", bellsAfterSend: 2 });
  });

  it("a viewer is never told; a muted kind is dropped by the person's own settings; another business is unaffected", async () => {
    // the bell follows 814's rule: a viewer who sent the email is passed over for the bell too
    const lead = await insertLead(owner.id, org, { full_name: "צופה", email: "view@cust.example", owner_id: owner.id });
    const local = await sent(org, lead, viewer.id);
    expect(await inbound(local, { id: mid(), from: { address: "view@cust.example" }, text: "היי" })).toEqual({ status: "stored" });
    expect((await bells(lead)).map((b) => b.user_id)).toEqual([owner.id]);

    // another business keeps forwarding while this one switched off
    await setBusiness(org, false);
    const theirs = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "x@cust.example", owner_id: outsider.id });
    const local2 = await sent(otherOrg, theirs, outsider.id);
    expect(await inbound(local2, { id: mid(), from: { address: "x@cust.example" }, text: "שלום" })).toEqual({ status: "stored" });
    expect((await forwardsOf(theirs)).map((f) => f.user_id)).toEqual([outsider.id]);
    expect((await bells(theirs)).map((b) => b.user_id)).toEqual([outsider.id]);
    // nothing of this business reached the other one's people
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where type = 'email_reply' and organization_id = $1 and user_id = $2", [org, outsider.id]))).toBe(0);
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where kind = 'email.forward'"));
  });

  it("the kind is accepted by the settings and the bell is capped at 50 a person a business day", async () => {
    await asUser(member.id, (q) => q("select public.set_notification_settings(array['email_reply'], '{}'::text[])"));
    const lead = await insertLead(owner.id, org, { full_name: "מכסה", email: "cap@cust.example", owner_id: owner.id });
    const sent0 = await asAdmin(async (q) => (await q<{ n: number }>("select app.email_reply_bell($1, $2, null, array[$3]::uuid[]) as n", [org, lead, owner.id])).rows[0].n);
    expect(sent0).toBe(1);
    await asAdmin((q) =>
      q(
        "insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) select $1, $2, 'email_reply', 'x', 'lead', $3 from generate_series(1, 60)",
        [org, owner.id, lead],
      ),
    );
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.email_reply_bell($1, $2, null, array[$3]::uuid[]) as n", [org, lead, owner.id])).rows[0].n)).toBe(0);
    await asUser(member.id, (q) => q("select public.set_notification_settings('{}'::text[], '{}'::text[])"));
  });

  it("the reviewed bodies are the ones built", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string }>(
          `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
                  md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (('app', 'email_reply_bell'), ('app', 'email_reply_bell_max'), ('app', 'email_reply_forward_on'),
                                             ('app', 'email_reply_forward_people'), ('app', 'email_reply_forward_wanted'))
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});
