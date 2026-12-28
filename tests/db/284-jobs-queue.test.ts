import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, TEST_DB_URL } from "./helpers";

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own
const KEY = "test-consent-key";
const setKey = (value: string | null) =>
  asAdmin((q) =>
    value === null
      ? q("update app.settings set value = '' where key = 'consent_hash_key'")
      : q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [value]),
  );

// md5 of the worker's three functions as reviewed: body, security definer, settings and arguments (see the (55) test)
const REVIEWED_MD5 = {
  // MSG-01 (021151): p_channels, a channel without a provider is not claimed (rechecked: three independent reviews, 3 November 2026)
  // PKG-03 on WhatsApp (owner (773) ג, _punch_card_whatsapp.sql): a message.send claim stamps the channels it was asked for in
  // app.message_channels_asked (at most once a minute, skip locked); reviewed 15 December 2026
  // (independent review and delta review of 021500)
  // RVW-76 (_claim_service_first.sql): only the per-business candidate read changed, rechecked by its writer against
  // 021500's body: a business's due message.send jobs of a service type (app.service_message_types()) rank first, then every
  // due job by due time as before (two bounded reads, distinct by id), each rank keeping the old order's due time at that rank
  // so the order between businesses is unchanged; the businesses, their order, the 500 cap, the limit, skip locked, the
  // lease, the last-try and channel rules and the answer are unchanged. Reviewed 22 December 2026 (independent review of 021599, approved).
  claim_jobs: "bd55491205f813ceabaf3cd29c8235c2",
  // MSG-03 (021152): three optional arguments, the provider's receipt and the message outcome kept on the job
  // (rechecked: three independent reviews, 3 November 2026)
  finish_job: "058e58191682d7520d64729e26adbd91",
  // MSG-03 (021146): stamps the lease that passed the check (send_checked_lease); CNS-07 (021147, owner (73) א): a service
  // type stops only at the blocklist or an erasure, marketing needs no opt-out and a recorded grant; MSG-06 (021172, owner
  // (119)-(121)): after every check, outside the sending window the job waits uncounted (with the business's other due ones;
  // a verification code always goes, a meeting reminder whose meeting is before the opening goes), then the channel's rate
  // row is locked and at 60/30/20 a minute it waits for the next minute; MSG-05 (021173, owner (122)-(125)): under that lock a
  // marketing job not counted yet waits uncounted over the month's cap (the business's, or the plan's email quota; 15 minutes)
  // or the plan's daily email quota (the next calendar day in the business's zone), with the channel's other due marketing jobs, and tells the owners and
  // admins (app.message_cap_notify); on yes the message is counted once (app.message_usage_days, app.jobs.usage_counted) and
  // the 80% / 100% notices are judged (rechecked: two independent reviews, 8 November 2026)
  // MSG-05/06 answers (133)-(136) (021174): a full cap holds the channel across months until raised (app.message_cap_holds);
  // after the business rate, the system-wide rate (app.message_take_system_rate, 10 shards, waits 'system_rate'); a
  // verification code skips both rates (rechecked: two independent reviews, 8 November 2026)
  // MSG-05/06 review (021175): every batch move goes through app.message_move_waiting (id order FOR UPDATE; never a job the
  // latest long pause covers; rate and cap moves marketing only; window and rate moves never a cap waiter); a cap waiter
  // carries app.jobs.cap_wait, cleared when its cap check passes; the 80% rule in bigint (rechecked: two independent reviews, 8 November 2026)
  // SMS (owner (210) ב, 10 November 2026, scope (א2); migration _sms_b_send.sql): after MSG-05's marketing hold, every SMS that
  // is not a verification code needs the plan's `sms` flag (else waits uncounted an hour, 'sms_off') and fits the month quota
  // max_sms_per_month counted in app.sms_quota_months (else waits uncounted 15 minutes as cap_wait 'over_cap', with
  // app.sms_quota_notify); counted once when the check says yes; every other line unchanged
  // SMS-01b (owner (211) א; migration _sms_d_sender_check.sql): a job naming a sender check (payload sender_check_id) reads
  // its phone from app.sms_sender_checks while the check is open (not verified, under 5 wrong codes, under an hour old);
  // everything else as above; final review: sms_off waits as a cap waiter, a sender check is not held by HEB-09's pause
  // 021202/021204 rechecked 10 November 2026 by an independent review: the sms flag/quota block and the sender-check branch
  // only delay, never pass; verification_code exempt
  // SPD-04 review 2 (migration _instant_reply.sql): only the window line changed, it reads app.message_window_exempt
  // (verification_code, instant_reply) instead of app.message_always_sends; the rates keep app.message_always_sends
  // (verification_code only). Reviewed 11 November 2026 (window line only)
  // RVW-105, owner (399) א (migration _org_deletion_messages_wait.sql): a business whose ONLY reason for not writing is
  // ADM-03's 30-day deletion wait (app.org_deletion_waiting) is no longer 'business_closed'; after the event_passed check
  // the job waits uncounted 15 minutes ('waiting:org_deletion', attempt given back, no other job moved), like HEB-09's pause.
  // Rechecked by its writer: every other line is 021225's body; deleted, suspended, cancelled and read-only are refused as
  // before; the branch only delays, never passes a job. Reviewed with 021300 (an independent review and a delta review, 17 November 2026).
  // SMS-06 (_sms_packs.sql, owner 18 November 2026, answers (437) א, (438) א): only the SMS lines changed, rechecked against
  // 021300's body: the plan's monthly SMS quota is replaced by the prepaid balance (a loaded balance with room for the job's
  // segments; marketing to 0, service to minus 50; else wait uncounted as cap_wait 'sms_balance', cancelled after 24 hours
  // waiting), no app.sms_quota_months counting, the job marked sms_metered for the composer's charge. Reviewed 19 November 2026
  // (SMS-06 independent and delta reviews).
  // SMS-06 follow-up item 4 (_sms_packs_followups.sql): one line, rechecked by its writer against 021326's body: the check
  // marks the job sms_metered but no longer clears sms_balance_wait_since (app.sms_balance_charge clears it when the charge is
  // taken), so the 24 hours of waiting are not started again by a pass the composer then refuses. Reviewed 24 November
  // 2026 (independent review of 021365).
  // WA-03 outbound, owner (768) ב (_whatsapp_outbound.sql): one line, rechecked by its writer against 021365's body: the
  // sending-hours window is also skipped for a WhatsApp free-text reply (app.whatsapp_reply_exempt: a message.send job on
  // channel whatsapp whose send row is free text; the composer judges the 24-hour window again). Rates, consent, the pause and
  // every other line unchanged. Reviewed 15 December 2026 (independent review and delta reviews of 021498).
  // CMP-02 (_campaign_sending.sql, was 5668b591…): 021498's body plus one block: a job naming a campaign is refused, before any
  // count, by app.campaign_job_refusal (campaign sending or done, the key, the channel and template, the recipient row still
  // this job's); every other line unchanged, rechecked by a diff of the bodies (d5abffc95febbcf2ca7f232db720b6a2).
  // CNS-11 (_consent_report_sending_hold.sql): one line, rechecked by its writer against 021498's body: the pause's start is
  // app.customer_sending_paused_since (the earlier of the business's own pause and the platform's hold, null when neither
  // holds), so a platform hold over 24 hours cancels like a long pause and an old resumed pause never makes a fresh hold look
  // old. Every other line unchanged.
  // CNS-11 review (_consent_hold_review.sql): rechecked by its writer against 021704's body: the "(52) ג after the resume"
  // branch cancels only a job made before the business's resume (created_at <= resumed_at, then a waiting mark or due by
  // the resume), so a job marked waiting during a later short platform hold is not cancelled by an old long pause; and the
  // same rule after the platform released a hold of more than 24 hours (app.platform_sending_holds.released_at). Every other
  // line unchanged. Reviewed with 021704 and 021705 (independent review and a delta review).
  // CNS-11 delta review (_consent_hold_episode.sql): rechecked by its writer against 021705's body: in both after-the-episode
  // branches the waiting mark counts only when set during that episode (next_run_at <= the resume or release + 5 minutes);
  // a comment line says two overlapping episodes each under 24 hours are not summed (accepted, latest-only). Every other line
  // unchanged. Delta review found the mark rule could be moved past it by a later short episode (was 2b0908af…).
  // CNS-11 second delta review (_consent_hold_first_due.sql): rechecked by its writer against 021706's body: the two
  // after-the-episode checks move BEFORE the wait branch (new local v_waited_long) and are judged by
  // app.job_waited_through (made by the episode's end and due by it, the due time being app.jobs.pause_due_at, the one the
  // job had when a pause first held it, else next_run_at; 021706's mark rule only for a job without pause_due_at); the
  // job's own wait keeps pause_due_at (coalesce). Every other line unchanged; its delta review is the lane's last commit.
  // Wave 5 merge (lane I, CMP-02, then lane J, CNS-11; renumbered 021761-767 to 021696-702 and 021781-785 to 021703-707):
  // each of lane J's four bodies (021704-021707) is the lane's change on top of 021697's (CMP-02's campaign check kept after
  // the pause checks); rechecked by a diff of 021697 against 021704: only CNS-11's pause-start line differs.
  // CMP-02 follow-up, owner (946) ב (_campaign_rate.sql, was fdfaf83d…): 021707's body plus the campaign rate: a job naming
  // a campaign takes the business's app.campaign_send_rate row (after the business's rate row) and, over
  // app.campaign_rate_per_minute (half the channel's rate: 30/15/10), waits uncounted for the next minute ('waiting:
  // campaign_rate', app.campaign_rate_wait moves the business's other due campaign jobs of the channel, never a
  // pause-marked job or a cap waiter); a passing campaign job counts in both rows. Every other line unchanged, rechecked by
  // its writer with a diff of the two bodies (three hunks: two declarations, the campaign block before the business's rate,
  // the campaign row's count after it).
  // CMP-04 (_message_sequences.sql, was ebb7d3ef…): 021761's body plus two hunks: a sequence's message is refused by
  // app.sequence_job_refusal beside the campaign refusal, and takes the campaign's half rate; rechecked by a diff of the bodies
  job_message_may_send: "f552bfe04aee4f9f346bc40cc26ff2ed",
};

// MSG-03: the trigger function that writes public.messages from the worker's path (see its test below)
// MSG-02 (103) (021160): plus one call of app.message_send_refused(org, payload template_id, 'too_long') when the outcome is
// 'failed' with code 'too_long' and no provider, in its own exception block (the finish never fails)
// (rechecked: two independent reviews, 3 November 2026)
// RVW-80 (021220, weekly review of 11 November 2026): plus one early return for a job whose payload names a sender check
// (`sender_check_id`, SMS-01b): no public.messages row and no warning for the business's own verification code; every other
// line unchanged (rechecked: reviewed independently on 11 November 2026)
// RVW-89 (021267, weekly review of 13 November 2026): the refusal notice's condition widens from 'too_long' to the business's
// own setup ('too_long', 'unfilled_field', 'feature_off', 'link_blocked', 'link_invalid'; still provider null and outcome
// 'failed') and passes the job's own code as the reason; every other line unchanged (rechecked by its writer against
// 021220's body: same early returns, the call still in its own exception block, the messages insert untouched; independent
// review done, BACKLOG 13 November 2026)
// SMS-05b (021321, live incident of 18 November 2026): plus one block after the refusal notice: an outcome 'failed' with a
// provider and a code starting 'unknown_' (the send may have reached the provider) writes public.messages status 'unknown';
// every other line unchanged (rechecked by its writer against 021267's body; needs its independent review)
const REVIEWED_RECORD_MESSAGE_MD5 = "3597c4efc963f73c93b0c405caab2355";

type Claimed = { id: string; lease: string; kind: string; organization_id: string; payload: Record<string, unknown>; attempt: number };
type Job = { status: string; attempts: number; last_error: string | null; next_run_at: Date; lease_id: string | null; locked_until: Date | null };

// CNS-07: every queued message has a type; these tests are about the queue, so their messages are of a service type
// unless a test names one (test 287 covers the consent rules of each kind)
const withType = (payload: unknown) =>
  payload && typeof payload === "object" && !Array.isArray(payload) && !("message_type" in payload) ? { ...payload, message_type: "collection" } : payload;
const enqueue = (org: string, payload: Record<string, unknown>, runAt: string | null = null) =>
  asAdmin(
    async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, $3) as id", [org, JSON.stringify(withType(payload)), runAt])).rows[0].id,
  );
const claim = (limit = 20, kinds = ["message.send"]) =>
  asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs($1, $2) as r", [kinds, limit])).rows[0].r);
const finish = (job: Claimed | { id: string; lease: string }, ok: boolean, error: string | null = null, final = false, started = true) =>
  asService(
    async (q) => (await q<{ r: string }>("select public.finish_job($1, $2, $3, $4, $5, $6) as r", [job.id, job.lease, ok, error, final, started])).rows[0].r,
  );
const expire = (id: string) => asAdmin((q) => q("update app.jobs set locked_until = now() - interval '1 second' where id = $1", [id]));
// MSG-06: these tests are not about sending hours or the rate; the job's business sends at any hour and its minute's
// count starts again (test 297 covers the window and the rate)
const anyHour = (job: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       select j.organization_id, '00:00', '24:00', false from app.jobs j where j.id = $1
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [job],
    );
    await q("update app.message_send_rate r set sent = 0 from app.jobs j where j.id = $1 and r.organization_id = j.organization_id", [job]);
    await q("update app.message_system_rate set sent = 0");
  });
// (55) א 1: the send check answers may_send, reason and retry only, whatever the path
const maySend = async (job: Claimed) => {
  await anyHour(job.id);
  const answer = await asService(
    async (q) => (await q<{ r: Record<string, unknown> }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r,
  );
  expect(Object.keys(answer).every((k) => ["may_send", "reason", "retry"].includes(k)), JSON.stringify(answer)).toBe(true);
  return answer;
};
const jobOf = (id: string) => asAdmin(async (q) => (await q<Job>("select * from app.jobs where id = $1", [id])).rows[0]);
// paused_at is server-kept by a trigger; the test moves it back with triggers off for one transaction
const backdatePause = (by: string) =>
  asAdmin(async (q) => {
    await q("set local session_replication_role = replica");
    await q("update public.org_sending_pauses set paused_at = now() - $1::interval where paused", [by]);
  });
const due = (id: string) => asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [id]));

/**
 * OPS-04: the background job queue (owner's answer (א): in the database, a worker route the database wakes). Claims are
 * fair per business and skip locked rows; a lease guards each claim; failures back off and end dead; the send check
 * refuses while the business paused sending (HEB-09) or the address is suppressed (consents), without personal data.
 */
describe("background job queue (OPS-04)", () => {
  let owner: { id: string }, org: string, orgB: string, orgC: string;
  const send = (lead: string) => ({ channel: "email", lead_id: lead });

  beforeAll(async () => {
    await setKey(KEY);
    owner = await createUser("jobs-owner");
    org = await createOrg(owner.id, "עסק תור");
    // SMS-06: SMS is paid from a prepaid balance; this business gets a pack, as the platform owner loads one
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    orgB = await createOrg(owner.id, "עסק תור ב");
    // SMS-06: SMS is paid from a prepaid balance; this business gets a pack, as the platform owner loads one
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [orgB]));
    orgC = await createOrg(owner.id, "עסק תור ג");
    // SMS-06: SMS is paid from a prepaid balance; this business gets a pack, as the platform owner loads one
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [orgC]));
  });
  // every test starts from an empty queue (other tests' jobs would be claimed too)
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));
  afterAll(async () => {
    await setKey(KEY);
    await closePool();
  });

  it("no client role touches app.jobs or calls the queue functions; service_role only claims, finishes and checks", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      const rights = await asAdmin(
        async (q) =>
          (
            await q<{ t: boolean; enqueue: boolean; wake: boolean; seen: boolean }>(
              `select has_table_privilege($1, 'app.jobs', 'select,insert,update,delete') as t,
                      has_function_privilege($1, 'app.enqueue_job(uuid,text,jsonb,timestamptz)', 'execute') as enqueue,
                      has_function_privilege($1, 'app.wake_job_worker()', 'execute') as wake,
                      has_table_privilege($1, 'app.job_kind_seen', 'select,insert,update,delete') as seen`,
              [role],
            )
          ).rows[0],
      );
      expect(rights, role).toEqual({ t: false, enqueue: false, wake: false, seen: false });
      const publics = await asAdmin(
        async (q) =>
          (
            await q<{ c: boolean; f: boolean; m: boolean }>(
              `select has_function_privilege($1, 'public.claim_jobs(text[],integer,integer,text[])', 'execute') as c,
                      has_function_privilege($1, 'public.finish_job(uuid,uuid,boolean,text,boolean,boolean,text,text,text)', 'execute') as f,
                      has_function_privilege($1, 'public.job_message_may_send(uuid,uuid)', 'execute') as m`,
              [role],
            )
          ).rows[0],
      );
      const allowed = role === "service_role";
      expect(publics, role).toEqual({ c: allowed, f: allowed, m: allowed });
    }
    expect((await pgError(asUser(owner.id, (q) => q("select public.claim_jobs(array['message.send'])")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.claim_jobs(array['message.send'])")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.jobs")))).code).toBe("42501");
    expect((await pgError(asService((q) => q("select * from app.jobs")))).code).toBe("42501");
    const rls = await asAdmin(async (q) => (await q<{ r: boolean }>("select relrowsecurity as r from pg_class where oid = 'app.jobs'::regclass")).rows[0].r);
    expect(rls).toBe(true);
  });

  it("payloads hold ids and codes only; unknown kinds are refused", async () => {
    const lead = randomUUID();
    for (const bad of [
      { channel: "email", lead_id: lead, body: "שלום דני" },
      { channel: "email", lead_id: lead, contact_id: randomUUID() },
      { channel: "fax", lead_id: lead },
      { channel: "email", lead_id: "dani@example.com" },
      { channel: "email" },
      [lead],
    ]) {
      const error = await pgError(enqueue(org, bad as Record<string, unknown>));
      expect(error.hint, JSON.stringify(bad)).toBe("job:payload");
    }
    expect((await pgError(asAdmin((q) => q("select app.enqueue_job($1, 'report.run', '{}'::jsonb)", [org]))))).toMatchObject({ hint: "job:kind" });
    // IMP-04: a background kind holds only {request_id, user_id}
    expect((await pgError(asAdmin((q) => q("select app.enqueue_job($1, 'import.run', '{}'::jsonb)", [org]))))).toMatchObject({ hint: "job:payload" });
    // the table refuses a direct write of personal text too
    const direct = await pgError(
      asAdmin((q) => q("insert into app.jobs (organization_id, kind, payload) values ($1, 'message.send', $2)", [org, JSON.stringify({ channel: "sms", lead_id: lead, phone: "0501234567" })])),
    );
    expect(direct.code).toBe("23514");
    for (const bad of ["tomorrow", "2026-11-02", "2026-11-02T10:00", "2026-13-45T10:00:00Z", 1730000000]) {
      expect((await pgError(enqueue(org, { channel: "sms", lead_id: lead, event_at: bad }))).hint, String(bad)).toBe("job:payload");
    }
    await enqueue(org, { channel: "sms", lead_id: lead, event_at: "2026-11-02T10:00:00+02:00" });
    const ok = await enqueue(org, { channel: "sms", contact_id: lead });
    expect((await jobOf(ok)).status).toBe("queued");
  });

  it("a job is claimed once, with a lease; a future job waits; an unknown or empty kind list claims nothing", async () => {
    const now = await enqueue(org, send(randomUUID()));
    const later = await enqueue(org, send(randomUUID()), new Date(Date.now() + 3_600_000).toISOString());
    expect(await claim(20, [])).toEqual([]);
    expect(await claim(20, ["other.kind"])).toEqual([]);
    const first = await claim();
    expect(first.map((j) => j.id)).toEqual([now]);
    expect(first[0]).toMatchObject({ kind: "message.send", organization_id: org, attempt: 1 });
    expect(first[0].lease).toMatch(/^[0-9a-f-]{36}$/);
    expect(await claim()).toEqual([]);
    const row = await jobOf(now);
    expect(row.status).toBe("running");
    expect(row.locked_until).not.toBeNull();
    expect((await jobOf(later)).status).toBe("queued");
  });

  it("two workers at once never take the same job (FOR UPDATE SKIP LOCKED)", async () => {
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await enqueue(org, send(randomUUID())));
    const holder = new Client({ connectionString: TEST_DB_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("set local role service_role");
      const a = (await holder.query<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 3) as r")).rows[0].r;
      expect(a).toHaveLength(3);
      // the first claim is not committed yet: the second worker skips its locked rows
      const b = await claim(10);
      expect(b).toHaveLength(3);
      expect(new Set([...a, ...b].map((j) => j.id)).size).toBe(6);
      await holder.query("commit");
    } finally {
      await holder.end();
    }
    expect(await claim(10)).toEqual([]);
  });

  it("is fair per business: each business's first job, then each one's second", async () => {
    for (let i = 0; i < 10; i++) await enqueue(org, send(randomUUID()));
    await enqueue(orgB, send(randomUUID()));
    await enqueue(orgB, send(randomUUID()));
    await enqueue(orgC, send(randomUUID()));
    const got = await claim(6);
    const per = (o: string) => got.filter((j) => j.organization_id === o).length;
    expect([per(org), per(orgB), per(orgC)]).toEqual([3, 2, 1]);
    // the first three claimed are one per business
    expect(new Set(got.slice(0, 3).map((j) => j.organization_id)).size).toBe(3);
  });

  it("only the live lease finishes a job; a lease that ran out is claimed again with a new lease", async () => {
    const id = await enqueue(org, send(randomUUID()));
    const [first] = await claim();
    expect(await finish({ id, lease: randomUUID() }, true)).toBe("stale");
    // the lease runs out: another worker takes the job
    await asAdmin((q) => q("update app.jobs set locked_until = now() - interval '1 second' where id = $1", [id]));
    const [second] = await claim();
    expect(second.id).toBe(id);
    expect(second.attempt).toBe(2);
    expect(second.lease).not.toBe(first.lease);
    // the first worker comes back late: refused
    expect(await finish(first, true)).toBe("stale");
    expect(await finish(second, true)).toBe("done");
    const row = await jobOf(id);
    expect(row).toMatchObject({ status: "done", lease_id: null, locked_until: null, last_error: null });
    expect(await finish(second, true)).toBe("stale");
  });

  it("a failure backs off (1, 4, 16, 64 minutes), and the fifth failed try is dead", async () => {
    const id = await enqueue(org, send(randomUUID()));
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      const [job] = await claim();
      expect(job.attempt).toBe(attempt);
      const before = Date.now();
      expect(await finish(job, false, "provider said no")).toBe("failed");
      const row = await jobOf(id);
      expect(row.status).toBe("failed");
      waits.push(Math.round((row.next_run_at.getTime() - before) / 60_000));
      // not claimable before its time
      expect(await claim()).toEqual([]);
      await due(id);
    }
    expect(waits).toEqual([1, 4, 16, 64]);
    const [last] = await claim();
    expect(last.attempt).toBe(5);
    expect(await finish(last, false, "still no")).toBe("dead");
    expect(await jobOf(id)).toMatchObject({ status: "dead", last_error: "still no" });
    expect(await claim()).toEqual([]);
    const cap = await asAdmin(async (q) => (await q<{ i: string }>("select app.job_backoff(20)::text as i")).rows[0].i);
    expect(cap).toBe("06:00:00");
  });

  it("final ends a job at once; a lease that ran out on the last try is dead; errors are redacted", async () => {
    const id = await enqueue(org, send(randomUUID()));
    const [job] = await claim();
    expect(await finish(job, false, "bad request for dani@example.com at 050-123-4567", true)).toBe("dead");
    const row = await jobOf(id);
    expect(row.status).toBe("dead");
    expect(row.last_error).not.toMatch(/dani|example|4567/);
    expect(row.last_error).toContain("[email]");
    expect(row.last_error).toContain("[number]");

    const id2 = await enqueue(org, send(randomUUID()));
    await asAdmin((q) => q("update app.jobs set attempts = 4 where id = $1", [id2]));
    const [job2] = await claim();
    expect(job2.attempt).toBe(5);
    await asAdmin((q) => q("update app.jobs set locked_until = now() - interval '1 second' where id = $1", [id2]));
    expect(await claim()).toEqual([]);
    expect(await jobOf(id2)).toMatchObject({ status: "dead", last_error: "lease expired" });
    expect(await finish(job2, true)).toBe("stale");

    // a job at the last try is never claimed past it, even when the dead-on-last-try update did not reach it
    const id3 = await enqueue(org, send(randomUUID()));
    await asAdmin((q) => q("update app.jobs set attempts = 5 where id = $1", [id3]));
    expect(await claim()).toEqual([]);
    expect(await jobOf(id3)).toMatchObject({ status: "queued", attempts: 5 });
    // and it never takes the place of a due job behind it (review L-b)
    const id4 = await enqueue(org, send(randomUUID()));
    const [job4] = await claim(1);
    expect(job4.id).toBe(id4);
    expect(await finish(job4, true)).toBe("done");
  });

  it("(52) ג: a job meeting a pause waits uncounted, is sent after resume, and is cancelled after 24 hours of pause or once its event passed", async () => {
    const lead = await insertLead(owner.id, org, { email: "pause@example.test" });
    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'יום אבל')", [org]));
    try {
      const id = await enqueue(org, send(lead));
      const [job] = await claim();
      expect(await maySend(job)).toEqual({ may_send: false, reason: "sending_paused", retry: true });
      const waiting = await jobOf(id);
      expect(waiting).toMatchObject({ status: "queued", attempts: 0, lease_id: null, last_error: "waiting:sending_paused" });
      const wait = await asAdmin(
        async (q) => (await q<{ m: number }>("select round(extract(epoch from next_run_at - now()) / 60)::int as m from app.jobs where id = $1", [id])).rows[0].m,
      );
      expect(wait).toBe(5);
      expect(await finish(job, true)).toBe("stale");
      expect(await claim()).toEqual([]);

      // an event that passed while waiting: cancelled even within the 24 hours
      const past = await enqueue(org, { ...send(lead), event_at: new Date(Date.now() + 60_000).toISOString() });
      await asAdmin((q) => q("update app.jobs set payload = jsonb_set(payload, '{event_at}', to_jsonb($2::text)) where id = $1", [past, new Date(Date.now() - 60_000).toISOString()]));
      const [p] = await claim();
      expect(p.id).toBe(past);
      expect(await maySend(p)).toEqual({ may_send: false, reason: "event_passed" });

      // a future event waits like any other
      const future = await enqueue(org, { ...send(lead), event_at: new Date(Date.now() + 86_400_000).toISOString() });
      const [f] = await claim();
      expect(f.id).toBe(future);
      expect(await maySend(f)).toEqual({ may_send: false, reason: "sending_paused", retry: true });

      // the pause lasts more than 24 hours: cancelled
      await backdatePause("25 hours");
      await due(id);
      const [again] = await claim();
      expect(again.id).toBe(id);
      expect(again.attempt).toBe(1);
      expect(await maySend(again)).toEqual({ may_send: false, reason: "pause_expired" });
      expect(await jobOf(id)).toMatchObject({ status: "refused", last_error: "refused:pause_expired" });

      // within 24 hours and resumed: sent
      await backdatePause("23 hours");
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
      await due(future);
      const [resumed] = await claim();
      expect(resumed.id).toBe(future);
      expect(await maySend(resumed)).toEqual({ may_send: true });
      expect(await finish(resumed, true)).toBe("done");
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
  });

  it("(52) ג: after a resume, a job that waited through a pause of more than 24 hours is cancelled, never sent; a later job is sent", async () => {
    const lead = await insertLead(owner.id, org, { email: "longpause@example.test" });
    const flushed = () => asAdmin(async (q) => (await q<{ n: number }>("select app.flush_job_cancellations() as n")).rows[0].n);
    await flushed();
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'חירום') on conflict (organization_id) do update set paused = true, reason = 'חירום'", [org]),
    );
    let during = "";
    let later = "";
    let before = "";
    try {
      // made during the pause and never checked (worker down): no "waiting" mark
      during = await enqueue(org, send(lead));
      // made during the pause, due later during it (its time is set before the resume below)
      later = await enqueue(org, send(lead), new Date(Date.now() + 1_000).toISOString());
      await backdatePause("30 hours");
      // made before the pause and due by its end
      before = await enqueue(org, send(lead));
      await asAdmin((q) => q("update app.jobs set created_at = now() - interval '31 hours', next_run_at = now() - interval '31 hours' where id = $1", [before]));
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 hour' where id = $1", [later]));
    const jobs = await claim(10);
    expect(jobs.map((j) => j.id).sort()).toEqual([during, later, before].sort());
    for (const job of jobs) expect(await maySend(job)).toEqual({ may_send: false, reason: "pause_expired" });
    for (const id of [during, later, before]) expect(await jobOf(id)).toMatchObject({ status: "refused", last_error: "refused:pause_expired" });
    expect(await flushed()).toBe(1);

    // made during that long pause for a time after the resume: it never waited, so it is sent (review M-1)
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = true, reason = 'חירום' where organization_id = $1", [org]));
    const scheduled = await enqueue(org, send(lead), new Date(Date.now() + 3_600_000).toISOString());
    await backdatePause("30 hours");
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    // its time comes after the resume
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [scheduled]));
    const [sch] = await claim();
    expect(sch.id).toBe(scheduled);
    expect(await maySend(sch)).toEqual({ may_send: true });
    expect(await finish(sch, true)).toBe("done");

    // a job made after the resume is sent normally
    const after = await enqueue(org, send(lead));
    const [a] = await claim();
    expect(a.id).toBe(after);
    expect(await maySend(a)).toEqual({ may_send: true });
    expect(await finish(a, true)).toBe("done");

    // a short pause (under 24 hours) that ended: its waiting jobs are sent
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = true, reason = 'קצר' where organization_id = $1", [org]));
    const short = await enqueue(org, send(lead));
    const [w] = await claim();
    expect(await maySend(w)).toEqual({ may_send: false, reason: "sending_paused", retry: true });
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    await due(short);
    const [sent] = await claim();
    expect(await maySend(sent)).toEqual({ may_send: true });
  });

  it("a pause moves all of the business's due message jobs back in one step, without counting attempts", async () => {
    const lead = await insertLead(owner.id, org, { email: "bulk@example.test" });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await enqueue(org, send(lead)));
    const other = await enqueue(orgB, send(randomUUID()));
    const soon = await enqueue(org, send(lead), new Date(Date.now() + 180_000).toISOString());
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'חירום') on conflict (organization_id) do update set paused = true, reason = 'חירום'", [org]),
    );
    try {
      const [first] = await claim(1);
      expect(ids).toContain(first.id);
      expect(await maySend(first)).toMatchObject({ reason: "sending_paused", retry: true });
      for (const id of ids) {
        expect(await jobOf(id), id).toMatchObject({ status: "queued", attempts: 0, last_error: "waiting:sending_paused" });
        expect((await jobOf(id)).next_run_at.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
      }
      // a job not due yet is left alone and carries no mark (one due after a resume must not be cancelled by it)
      expect(await jobOf(soon)).toMatchObject({ status: "queued", last_error: null });
      // another business is untouched; nothing of the paused one is claimable now
      expect(await jobOf(other)).toMatchObject({ status: "queued", last_error: null });
      expect((await claim(10)).map((j) => j.id)).toEqual([other]);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
  });

  it("the send check refuses a suppressed address, and an address it cannot check; it never answers personal data", async () => {
    const listed = await insertLead(owner.id, org, { email: "listed@example.test", phone: "0501112233" });
    const clean = await insertLead(owner.id, org, { email: "clean@example.test", phone: "0504445566" });
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'all', array['listed@example.test'], 'person_request')", [org]));

    const blocked = await enqueue(org, send(listed));
    const [b] = await claim();
    expect(b.id).toBe(blocked);
    // a service message (the default here) stops at the blocklist; CNS-07 (test 287) covers marketing
    expect(await maySend(b)).toEqual({ may_send: false, reason: "consent_blocked" });
    expect((await jobOf(blocked)).last_error).toBe("refused:consent_blocked");

    const ok = await enqueue(org, { channel: "sms", lead_id: clean });
    const [c] = await claim();
    const answer = await maySend(c);
    expect(answer).toEqual({ may_send: true });
    expect(JSON.stringify(answer)).not.toMatch(/clean|example|0504/);
    expect((await jobOf(ok)).status).toBe("running");
    expect(await finish(c, true)).toBe("done");

    // without the consent key nothing can be checked: refused (fail closed)
    await setKey(null);
    try {
      const unknown = await enqueue(org, send(clean));
      const [u] = await claim();
      expect(await maySend(u)).toEqual({ may_send: false, reason: "consent_unknown" });
      expect((await jobOf(unknown)).status).toBe("refused");
    } finally {
      await setKey(KEY);
    }
  });

  it("the send check refuses a gone record, a missing address and a closed business; a stale lease changes nothing", async () => {
    const noEmail = await insertLead(owner.id, org, { phone: "0507778899" });
    const gone = await enqueue(org, send(randomUUID()));
    const [g] = await claim();
    expect(await maySend(g)).toEqual({ may_send: false, reason: "record_gone" });
    expect((await jobOf(gone)).status).toBe("refused");

    // another business's lead is "gone" for this business's job
    const other = await insertLead(owner.id, orgB, { email: "other@example.test" });
    await enqueue(org, send(other));
    const [x] = await claim();
    expect(await maySend(x)).toEqual({ may_send: false, reason: "record_gone" });

    const missing = await enqueue(org, send(noEmail));
    const [m] = await claim();
    expect(await maySend({ ...m, lease: randomUUID() })).toEqual({ may_send: false, reason: "stale" });
    expect((await jobOf(missing)).status).toBe("running");
    expect(await maySend(m)).toEqual({ may_send: false, reason: "no_address" });

    const lead = await insertLead(owner.id, orgC, { email: "closed@example.test" });
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [orgC]));
    await enqueue(orgC, send(lead));
    const [s] = await claim();
    expect(await maySend(s)).toEqual({ may_send: false, reason: "business_closed" });
  });

  it("an expired lease is stale for the send check and for finish, before and after a reclaim, and changes nothing", async () => {
    const lead = await insertLead(owner.id, org, { email: "lease@example.test" });
    const id = await enqueue(org, send(lead));
    const [old] = await claim();
    await expire(id);
    // not reclaimed yet: the old holder still gets nothing
    expect(await maySend(old)).toEqual({ may_send: false, reason: "stale" });
    expect(await finish(old, true)).toBe("stale");
    expect(await finish(old, false, "x", false, false)).toBe("stale");
    expect(await jobOf(id)).toMatchObject({ status: "running", attempts: 1, last_error: null });
    // reclaimed: the new holder may send, the old one never
    const [fresh] = await claim();
    expect(fresh.id).toBe(id);
    expect(await maySend(old)).toEqual({ may_send: false, reason: "stale" });
    expect(await maySend(fresh)).toEqual({ may_send: true });
    expect(await finish(old, true)).toBe("stale");
    expect(await finish(fresh, true)).toBe("done");
  });

  it("a job claimed but not started is handed back at once, its attempt not counted, and never goes dead untried", async () => {
    const id = await enqueue(org, send(randomUUID()));
    await asAdmin((q) => q("update app.jobs set attempts = 4 where id = $1", [id]));
    for (let i = 0; i < 3; i++) {
      const [job] = await claim();
      expect(job.attempt).toBe(5);
      expect(await finish(job, false, null, false, false)).toBe("released");
      expect(await jobOf(id)).toMatchObject({ status: "queued", attempts: 4, lease_id: null, locked_until: null });
      expect(await finish(job, true)).toBe("stale");
    }
    const [last] = await claim();
    expect(last.id).toBe(id);
    expect(await finish(last, true)).toBe("done");
  });

  it("(53) א, (54) ב: the send check cancels for a soft-deleted or read-only business", async () => {
    const owner2 = await createUser("jobs-deleted");
    const gone = await createOrg(owner2.id, "עסק שנמחק");
    // SMS-06: SMS is paid from a prepaid balance; this business gets a pack, as the platform owner loads one
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [gone]));
    const lead = await insertLead(owner2.id, gone, { email: "deleted@example.test" });
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [gone]));
    const id = await enqueue(gone, send(lead));
    const [job] = await claim();
    expect(job.id).toBe(id);
    expect(await maySend(job)).toEqual({ may_send: false, reason: "business_closed" });
    expect(await jobOf(id)).toMatchObject({ status: "refused", last_error: "refused:business_closed" });
    // (54) ב: a read-only business sends nothing either, like the meeting reminders (app.org_writable)
    const readOnly = await insertLead(owner.id, orgB, { email: "readonly@example.test" });
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [orgB]));
    try {
      await enqueue(orgB, send(readOnly));
      const [r] = await claim();
      expect(await maySend(r)).toEqual({ may_send: false, reason: "business_closed" });
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [orgB]));
    }
  });

  it("wakes every minute only for kinds a worker asked for in the last day, else at most once an hour", async () => {
    const kinds = () => asAdmin(async (q) => (await q<{ k: string[] }>("select app.job_wake_kinds() as k")).rows[0].k);
    const seen = (claimed: string | null, woken: string | null) =>
      asAdmin((q) =>
        q("update app.job_kind_seen set last_claimed_at = now() - $1::interval, last_woken_at = now() - $2::interval where kind = 'message.send'", [
          claimed,
          woken,
        ]),
      );
    expect(await kinds()).toEqual([]);
    await enqueue(org, send(randomUUID()));
    await seen(null, null);
    expect(await kinds()).toEqual(["message.send"]); // never asked for, never woken: wake once
    await seen(null, "1 minute");
    expect(await kinds()).toEqual([]); // no worker asks for it: not again within the hour
    await seen("2 days", "59 minutes");
    expect(await kinds()).toEqual([]);
    await seen("2 days", "61 minutes");
    expect(await kinds()).toEqual(["message.send"]);
    await seen("23 hours", "1 minute");
    expect(await kinds()).toEqual(["message.send"]); // asked for in the last day: every minute
    // claim_jobs stamps the kinds it was asked for, even when it claims nothing new
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = null, last_woken_at = now()"));
    await claim(20);
    const stamped = await asAdmin(
      async (q) => (await q<{ ok: boolean }>("select last_claimed_at > now() - interval '1 minute' as ok from app.job_kind_seen where kind = 'message.send'")).rows[0].ok,
    );
    expect(stamped).toBe(true);
    // without pg_net the wake writes nothing
    await asAdmin((q) => q("update app.job_kind_seen set last_woken_at = null"));
    await enqueue(org, send(randomUUID()));
    expect(await asAdmin(async (q) => (await q<{ w: boolean }>("select app.wake_job_worker() as w")).rows[0].w)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.job_kind_seen where last_woken_at is not null")).rows[0].n)).toBe(0);
  });

  it("cancellations are counted per business in app.platform_log, one entry per business and run, no job ids", async () => {
    const flush = () => asAdmin(async (q) => (await q<{ n: number }>("select app.flush_job_cancellations() as n")).rows[0].n);
    await flush();
    const before = await asAdmin(async (q) => (await q<{ n: number }>("select max(id)::int as n from app.platform_log")).rows[0].n ?? 0);
    for (let i = 0; i < 3; i++) await enqueue(org, send(randomUUID()));
    await enqueue(orgB, send(randomUUID()));
    for (const job of await claim(10)) await maySend(job);
    expect(await flush()).toBe(2);
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ organization_id: string; action: string; actor_id: string | null; details: Record<string, unknown> }>(
            "select organization_id, action, actor_id, details from app.platform_log where id > $1 order by organization_id",
            [before],
          )
        ).rows,
    );
    const byOrg = Object.fromEntries(rows.map((r) => [r.organization_id, r]));
    expect(rows).toHaveLength(2);
    expect(byOrg[org]).toMatchObject({ action: "jobs.cancelled", actor_id: null, details: { counts: { record_gone: 3 }, total: 3 } });
    expect(byOrg[orgB]).toMatchObject({ action: "jobs.cancelled", details: { counts: { record_gone: 1 }, total: 1 } });
    expect(JSON.stringify(rows)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}.*lead|example/);
    expect(Object.keys(byOrg[org].details).sort()).toEqual(["counts", "total"]);
    expect(await flush()).toBe(0);
    // a waiting job (pause) is not a cancellation
    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'חירום') on conflict (organization_id) do update set paused = true, reason = 'חירום'", [org]));
    try {
      await enqueue(org, send(randomUUID()));
      for (const job of await claim()) await maySend(job);
      expect(await flush()).toBe(0);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
  });

  it("(55) א: claim answers exactly id, lease, kind, organization_id, payload, attempt; finish only its status; only the send check reads records", async () => {
    await enqueue(org, { ...send(randomUUID()), event_at: "2030-01-01T09:00:00Z" });
    const [job] = await claim();
    expect(Object.keys(job).sort()).toEqual(["attempt", "id", "kind", "lease", "organization_id", "payload"]);
    // CNS-07: plus the message type, a code
    expect(Object.keys(job.payload).sort()).toEqual(["channel", "event_at", "lead_id", "message_type"]);
    const types = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; result: string; src: string }>(
            `select p.proname as name, pg_get_function_result(p.oid) as result, p.prosrc as src from pg_proc p
              where p.oid in ('public.claim_jobs(text[],integer,integer,text[])'::regprocedure,
                              'public.finish_job(uuid,uuid,boolean,text,boolean,boolean,text,text,text)'::regprocedure,
                              'public.job_message_may_send(uuid,uuid)'::regprocedure)
              order by 1`,
          )
        ).rows,
    );
    expect(types.map((t) => [t.name, t.result])).toEqual([
      ["claim_jobs", "jsonb"],
      ["finish_job", "text"],
      ["job_message_may_send", "jsonb"],
    ]);
    const answers = new Set<string>();
    answers.add(await finish({ id: randomUUID(), lease: randomUUID() }, true));
    answers.add(await finish(job, false, null, false, false));
    for (const a of answers) expect(["done", "failed", "dead", "released", "stale"]).toContain(a);
    // claim and finish never touch a customer record: no public table in their bodies
    for (const t of types.filter((x) => x.name !== "job_message_may_send")) expect(t.src, t.name).not.toMatch(/public\./);
    expect(types.find((t) => t.name === "job_message_may_send")?.src).toMatch(/public\.leads/);
  });

  // (55) א: the three functions the worker calls were reviewed against the owner's conditions (only the send check reads
  // customer records and answers may_send/reason/retry; claim and finish answer only what sending needs). A change to any
  // of their bodies fails here until it gets a fresh independent review against those conditions; then update the md5.
  it("MSG-01: a message of a channel without a provider is neither claimed nor counted; it is claimed once the channel is asked for", async () => {
    const sms = await enqueue(org, { channel: "sms", lead_id: randomUUID() });
    const email = await enqueue(org, { channel: "email", lead_id: randomUUID() });
    const asked = (channels: string[] | null) =>
      asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 20, 120, $1) as r", [channels])).rows[0].r);
    expect((await asked(["email"])).map((j) => j.id)).toEqual([email]);
    expect(await jobOf(sms)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await asked(["email"])).toEqual([]);
    expect(await asked([])).toEqual([]);
    expect((await asked(["sms", "whatsapp"])).map((j) => j.id)).toEqual([sms]);
    expect(await jobOf(sms)).toMatchObject({ status: "running", attempts: 1 });
    // a lease that ran out on the last try is ended only for an asked channel
    await asAdmin((q) => q("update app.jobs set attempts = 5, locked_until = now() - interval '1 second' where id = $1", [sms]));
    await asked(["email"]);
    expect((await jobOf(sms)).status).toBe("running");
    await asked(null);
    expect((await jobOf(sms)).status).toBe("dead");
    // the old three-argument function is retired, without grants
    const retired = await asAdmin(
      async (q) =>
        (
          await q<{ n: number; g: boolean }>(
            `select count(*)::int as n, coalesce(bool_or(has_function_privilege('service_role', p.oid, 'execute')), false) as g
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'claim_jobs_021145_retired'`,
          )
        ).rows[0],
    );
    expect(retired).toEqual({ n: 1, g: false });
  });

  it("(55) א: the bodies of claim_jobs, finish_job and job_message_may_send are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('claim_jobs', 'finish_job', 'job_message_may_send') order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });

  // MSG-03: claim_jobs and finish_job name no public table; the ONE approved writer of a public table on the worker's path
  // is the trigger jobs_record_message on app.jobs (owner's approval (75) א, 3 November 2026), which writes public.messages
  // when finish_job sets message_outcome. Every trigger on app.jobs is in this closed list, and the trigger function's
  // body is pinned: a new trigger, or a change of this one, needs a fresh review (and the owner's approval of the path).
  it("MSG-03: the only trigger on app.jobs is jobs_record_message, with the reviewed body", async () => {
    const triggers = await asAdmin(
      async (q) =>
        (await q<{ name: string }>("select tgname as name from pg_trigger where tgrelid = 'app.jobs'::regclass and not tgisinternal order by 1")).rows,
    );
    expect(triggers.map((t) => t.name)).toEqual(["jobs_record_message"]);
    const fn = await asAdmin(
      async (q) =>
        (
          await q<{ md5: string; func: string }>(
            `select md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5,
                    t.tgfoid::regproc::text as func
               from pg_trigger t join pg_proc p on p.oid = t.tgfoid
              where t.tgrelid = 'app.jobs'::regclass and t.tgname = 'jobs_record_message'`,
          )
        ).rows[0],
    );
    expect(fn).toEqual({ md5: REVIEWED_RECORD_MESSAGE_MD5, func: "app.jobs_record_message" });
  });

  // (55) א 3: every job kind needs the owner's own approval and its own "In use" line in CLAUDE.md (hard rule 5).
  // Adding a kind here without that approval is not allowed. IMP-04: import.run and export.run, owner's answer (155) א,
  // 9 November 2026 (test 309 covers them). USR-11 / WAB-03: digest.send, owner's answers (267) א and (375)-(378), 11 and 15
  // November 2026 (test 372; queued only while a worker asked for it; its functions are pinned below).
  // RPT-03: report.send, owner's answer (386) א, 16 November 2026 (test 377; queued only while a worker asked for it; its
  // functions are pinned below).
  // USR-09: invite.send, owner's answer (387) א, 16 November 2026 (test 378; its functions are pinned below).
  // DOC-07: invoice.issue, owner's answer (398) א, 16 November 2026 (test 381-invoice-issue; its functions are pinned there).
  // LNK-02 / LNK-07: payment_link.create and payment_link.refund, owner's answer (394) א, 16 November 2026 (tests 385 and 387;
  // their functions are pinned there).
  // WEB-05: signup.send, owner's answer (418) ב, 18 November 2026 (test 391; queued only while a worker asked for it; its
  // functions are pinned below).
  // BIL-03/04/07: billing.charge, owner's answer (419) א, 18 November 2026 (test 395-subscription-billing; its functions are
  // pinned there).
  // DOC-11 / DOC-12: documents.pull and documents.import, owner's answer (270) (2) א, 11 November 2026 (test
  // 397-invoice-document-pulls; its functions are pinned there).
  // LND-13 sender: waitlist.send, owner's answer (491) א (test 406-landing-waitlist-sender; queued only while a worker asked
  // for it; the only kind without a business, claimed only by public.waitlist_claim_jobs; its functions are pinned below).
  // BIL-09: billing.notice, owner's answer (511) א, 25 November 2026 (test 412-billing-notice-emails; queued only while a
  // worker asked for it; its functions are pinned below).
  // FLD-12: computed.refresh and computed.number, owner's answers (540) ב and (542) ב, 29 November 2026 (test
  // 424-computed-stored-values; done wholly in the database by one service_role function each; its functions are pinned there).
  // API-04: webhook.deliver, owner's answer (636) א, 2 December 2026 (test 456-outgoing-webhooks; queued by the outbox fan-out
  // for a live destination; its two service_role functions are pinned there).
  // SUB-06..08: recurring.charge, owner's answer (780) א, 16 December 2026 (test 488-recurring-auto-charge; ids only)
  // ADS-02 .. ADS-04: ads.event and ads.spend, owner's answer (781) א, 16 December 2026 (test 489-ad-platforms; ids only)
  // WA-05: whatsapp.media, owner's answer (769) א, 15 December 2026 (test 482-whatsapp-media; queued by the WhatsApp webhook, ids only)
  // AUT-14: ai.step, owner's answer (707) א, 11 December 2026 (test 470-ai-automation-step; queued by an automation's AI step, ids only)
  // owner (783) א: email.forward, 16 December 2026 (test 497-email-reply-forward; queued by public.email_inbound for a reply stored
  // through a reply token, ids only; its composer public.email_forward_compose is pinned there)
  // USR-02: notify.email, owner's answer (823) ב, 23 December 2026 (test 532-notification-emails; queued by the AFTER INSERT
  // trigger on notifications for three kinds only, ids only)
  // CHN-03: accountant.invite, owner's answer (829) ב, 23 December 2026 (test 554-accountant-access; queued when the owner
  // invites the business's accountant, ids only; its composer public.accountant_invite_compose is pinned there)
  // GAP-07: calendar.pull, owner's answer (825) א, 23 December 2026 (test 540-external-calendars; queued by
  // app.queue_external_calendar_pulls every 30 minutes, ids only; its claim and record are pinned there)
  it("(55) א: the job kinds are exactly {message.send, import.run, export.run, digest.send, report.send, invite.send, invoice.issue, payment_link.create, payment_link.refund, signup.send, billing.charge, documents.pull, documents.import, waitlist.send, billing.notice, computed.refresh, computed.number, webhook.deliver, ai.step, whatsapp.media, ads.event, ads.spend, recurring.charge, email.forward, accountant.invite, notify.email, calendar.pull}", async () => {
    const kinds = await asAdmin(async (q) => (await q<{ k: string[] }>("select app.job_kinds() as k")).rows[0].k);
    expect(kinds).toEqual(["message.send", "import.run", "export.run", "digest.send", "report.send", "invite.send", "invoice.issue", "payment_link.create", "payment_link.refund", "signup.send", "billing.charge", "documents.pull", "documents.import", "waitlist.send", "billing.notice", "computed.refresh", "computed.number", "webhook.deliver", "ai.step", "whatsapp.media", "ads.event", "ads.spend", "recurring.charge", "email.forward", "accountant.invite", "notify.email", "calendar.pull"]);
  });

  // USR-11 / WAB-03 (owner (267) א, (375) ב): the daily summary's worker path, pinned like the queue's own functions (body,
  // security definer, settings, arguments). A change of any of them needs a fresh independent review against hard rule 5's
  // conditions (ids only in the queue; the counts under the recipient's own read rules; the stop link's one function). Rechecked
  // after the review of 15 November 2026: one stop token per job (plain form cleared once the job ended), the run time kept on
  // the summary's own day, the stop link's real state.
  // Delta review: a used stop link refuses the job (token_gone); plain tokens also cleared when expired or of a past day.
  it("USR-11 / WAB-03: the digest.send functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'digest_job_compose'), ('public', 'digest_stop'), ('app', 'digest_counts'),
                                               ('app', 'digest_read_teams'), ('app', 'digest_stop_token_issue'), ('app', 'queue_daily_digests'),
                                               ('app', 'digest_clear_plain_tokens'), ('app', 'digest_run_at'))
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.digest_clear_plain_tokens": "0a53262a76acd73521c1eb47b9243b7a",
      // DOC-12, owner (472) ג (_invoice_imported_documents_out_of_debt.sql, was ed1b0536…): `d.imported_at is null` in the debt count only;
      // review of (927) (_customer_price_stamp_backfill.sql, was d387ef0d…): the manager summary's quotes count an unanswered quote with
      // alternatives at its base plus its cheapest alternative (app.quote_alternatives_floor_of), rechecked: nothing else changed
      "app.digest_counts": "bca3ba56fd80e7b95970612d00366916",
      "app.digest_read_teams": "bb86c3271563d842794c72d3637d9a0e",
      "app.digest_run_at": "82a56a6aa7b81b868840493820ca17c9",
      "app.digest_stop_token_issue": "0af61d7bf17251d5d560308571b1c4f9",
      "app.queue_daily_digests": "0d3e7e9d5fb7b79d6c470b00d010f82c",
      // ANS-645 (_service_role_statement_timeout.sql): only the settings changed (statement_timeout = 60s beside search_path); body, definer and arguments rechecked unchanged
      "public.digest_job_compose": "f5d602d1a579ccff405b860a158fbe0c",
      "public.digest_stop": "defdc06009a3c53baf03153a3aaf2638",
    });
  });

  // RPT-03 (owner (386) א): the scheduled report's worker path, pinned like the daily summary's. A change of any of them needs
  // a fresh independent review against hard rule 5's conditions (ids only in the queue; no number of any report in the email;
  // the composer re-checks the business, the schedule, the report's availability, the recipient and the day).
  // Rechecked after the independent review (16 November 2026): sends counted without a cascade from the schedule, the evening
  // send times without wrap, the cost reports restricted and judged by app.scheduled_report_user_may; delta review: the
  // composer also answers the business's FLD-10 term keys (org_terms), nothing else.
  it("RPT-03: the report.send functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'scheduled_report_compose'), ('app', 'queue_scheduled_reports'),
                                               ('app', 'scheduled_report_catalog'), ('app', 'scheduled_report_available'),
                                               ('app', 'scheduled_report_period'), ('app', 'scheduled_report_user_may'))
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.queue_scheduled_reports": "2909ca88ef8cf2fd861799382824c25a",
      // TKT review (_tickets_review.sql): also refuses the tickets report while org_modules.tickets_enabled is off
      // Wave 5 merge (021721-728 renumbered to 021688-695): only the migration number in the body's comment changed (was
      // e41969f6…); rechecked: the lane's body with its numbers mapped equals this one
      "app.scheduled_report_available": "675fe9a1a450a7e1d53404376ed5ae2a",
      // TKT-06 (report_tickets): the catalog gained the row 'tickets' (plan key tickets, not restricted); rechecked that
      // scheduled_report_available judges its features generically and the email still holds only the name and a link
      // TKT review: the tickets row names module 'tickets'
      "app.scheduled_report_catalog": "b8489a16b59cfe024d52eec13c3fa4b6",
      "app.scheduled_report_period": "5c090efde9c5b52e9e5d0e41b78d5740",
      "app.scheduled_report_user_may": "32c6084be210c72237a10a56fdc2deaa",
      "public.scheduled_report_compose": "d13ac17d3c59a141dce844d2a96eea58",
    });
  });

  // USR-09 (owner (387) א): the invitation email's path, pinned like the summary's. A change needs a fresh independent
  // review (ids only in the queue, never the token; who may invite today; the token minted on the live lease, hash only).
  // Rechecked after the independent review (16 November 2026): a send log never counted down (no cascade from the invitation;
  // per address, business and requesting person), the latest send's state and whether its link was minted.
  // Delta review: at most 5 emails to one address in 24 hours across businesses (address lock between the requester's and
  // the business's), and a business name with a link, an @ or a :// sent as the neutral word.
  it("USR-09: the invite.send functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'invitation_job_compose'), ('public', 'invitation_email_queue'),
                                               ('public', 'invitation_email_status'), ('app', 'invitation_email_limits'))
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.invitation_email_limits": "531729baab16571182beb22574802c23",
      "public.invitation_email_queue": "88f3b4fdad05598a4e8012ae6da40250",
      "public.invitation_email_status": "1d0945cbbe84bffee900bd8f91214e36",
      "public.invitation_job_compose": "4f0cec5df21692055df1aabd21be16c1",
    });
  });

  // WEB-05 (owner (418) ב): the sign-up service emails' path, pinned like the invitation's. A change needs a fresh independent
  // review (ids and a kind only in the queue; service texts only; once per business and kind; the composer re-checks the
  // trial, the business and its active owner on the live lease and answers only the address, the first name, the business name,
  // the kind and the day).
  it("WEB-05: the signup.send functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'signup_job_compose'), ('app', 'queue_signup_emails'),
                                               ('app', 'signup_email_limits'), ('app', 'signup_trial_end_applies'),
                                               ('app', 'signup_trial_last_day'), ('app', 'signup_welcome_window'),
                                               ('app', 'signup_first_name'), ('app', 'signup_business_name'),
                                               ('app', 'signup_invisible_class'), ('app', 'signup_space_class'))
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      // rechecked 18 November 2026 after the review of 5f123fa5: owner (444) א (trial ending told only while BIL-08's switch is on
      // and no hand assignment after the trial end, judged by the composer), the last day = local date of trial_ends_at minus
      // 1 µs (two new helpers pinned), and caps a test may only lower per transaction; nothing else changed
      // rechecked 18 November 2026 for owner (440) ב and (443) ב: the welcome is queued and composed for every open first business
      // in any plan (no trial condition; trial_ending still trialing-only, its refusal not_trialing unchanged), the trial day only
      // while the business is on its trial and the switch holds, and the composer adds first_name (first word of profiles.full_name,
      // at most 40, null for a link, "@", "://", control, bidi or invisible character); nothing else changed
      // RVW-126, owner (451) ב (_signup_welcome_window.sql): the queue reads its 2-day window from app.signup_welcome_window()
      // (one line), and the composer refuses a welcome 'expired' once the business is older than that window (one block);
      // every other line is 021323's body (rechecked by its writer with a mechanical diff). Reviewed with the weekly review's fixes (an independent review and a delta review, 22 November 2026).
      // WEB-05 review follow-ups (_signup_email_review.sql): the queue runs its trial_ending loop before the welcome loop (the two
      // loops moved, unchanged), and the composer's first-name and business-name rules moved into app.signup_first_name and
      // app.signup_business_name (pinned here with their two character classes; = greetingName() / signupBusinessName(), shared
      // fixture signup-names.json): a bare domain is a link, more invisible characters refused or taken out; every other line of
      // both bodies is 021329's (checked with a mechanical diff by its writer). Reviewed with 021335 (an independent review, 23 November 2026).
      "app.queue_signup_emails": "d7dd34672b2c709fc7a5aa6fec40f0d8",
      // Review of 44442372: app.signup_business_name now cuts to 80 characters BEFORE its second link check (the cut value
      // is judged, so a cut can never end in a link); nothing else in the body changed.
      "app.signup_business_name": "066bbc6592fec50a851139756e2443c0",
      "app.signup_email_limits": "323cabb119e962d662a1d3837b097c5e",
      "app.signup_first_name": "fa5a5b674a2c8c6a0f14258b2074314a",
      "app.signup_invisible_class": "05ab065aca315087c1938f1d9bcf78f0",
      "app.signup_space_class": "eb4d4a824aa66a9af2d51ef46294ff3c",
      "app.signup_trial_end_applies": "dd9a28aa329c92f973276f0bcdc51bd6",
      "app.signup_trial_last_day": "5a8a266ae562b1a9e18187e3aab43187",
      "app.signup_welcome_window": "11031aaa6fe6aa9fba736e3f7037209f",
      "public.signup_job_compose": "e40aa8de6b3e27d3b78a1381f7e14408",
    });
  });

  // LND-13 sender (owner (491) א): the landing waitlist's one email, pinned like the sign-up emails'. A change needs a fresh
  // independent review against hard rule 5's LND-13 conditions (ids only in the queue; one email per address, never twice;
  // only while the plan is available; the composer re-checks the row, the plan, the consent and the address on the live
  // lease; the stop link's one function; the only delete in the pasted remove file). app.job_channel_asked is pinned here
  // because it is what keeps claim_jobs from ever taking a waitlist job (the job names no business).
  it("LND-13 sender: the waitlist.send functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'waitlist_claim_jobs'), ('public', 'waitlist_job_compose'),
                                               ('public', 'waitlist_job_sent'), ('public', 'landing_waitlist_stop'),
                                               ('app', 'queue_landing_waitlist_emails'), ('app', 'run_landing_waitlist_cleanup'),
                                               ('app', 'landing_waitlist_send_limits'), ('app', 'landing_waitlist_remove_done'),
                                               ('app', 'job_channel_asked'), ('public', 'platform_landing_waitlist'),
                                               ('public', 'platform_landing_waitlist_counts'))
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.job_channel_asked": "72b077d87883234406d7c9bc1b7cb800",
      "app.landing_waitlist_remove_done": "afce4f0abc0bc7a2cd8ab7be76643bde",
      "app.landing_waitlist_send_limits": "af87d0c1f20af1e05b211e317d50dd94",
      // review of 9aa8f1e8: the hour's cap counts the kind's jobs made in the last hour (or the rows queued in it, the larger)
      "app.queue_landing_waitlist_emails": "176ff7a3be0b7063c10d720e77e57c80",
      "app.run_landing_waitlist_cleanup": "e82d9d15cb5e7395668484a32502a8e5",
      "public.landing_waitlist_stop": "3bdd592704488d5562da9caabcb86599",
      // review of 9aa8f1e8: 021250's platform reads, leaving out sent, unsubscribed and ended rows (no address of them)
      "public.platform_landing_waitlist": "a64c4fec6a29faa6bfae54367833695a",
      "public.platform_landing_waitlist_counts": "d1ffe99d121035873491983f13782eec",
      "public.waitlist_claim_jobs": "6ec7d987d4d8cb24a09baa29cbacd259",
      "public.waitlist_job_compose": "2bfdbc5a4c6f029672197642bfd8e1f9",
      "public.waitlist_job_sent": "ebfda1d27a0617c8d3e8af41846b8d16",
    });
  });

  // BIL-09 (owner (511) א): the failed-charge email to the business's owners, pinned like the sign-up emails'. A change needs a
  // fresh independent review (ids and a kind only in the queue; a service text only; once per request and owner; only the
  // customer's failed try; the composer re-checks the request, the business and its active owner on the live lease and answers
  // only the address, the first name, the business name, the kind, the amount and the day).
  it("BIL-09: the billing.notice functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'billing_notice_compose'), ('app', 'queue_billing_notices'),
                                               ('app', 'billing_notice_limits'), ('app', 'billing_notice_kind'),
                                               ('app', 'billing_notice_ended_at'))
              order by 1`,
          )
        ).rows,
    );
    // written with 021384; the lead's review (25 November 2026): a later paid charge ends the email ('paid_since'),
    // renewal_final only while billing's closure stands, a released try dated by closed_at through
    // app.billing_notice_ended_at (the sweep's index); needs a delta review
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.billing_notice_ended_at": "46ed6e4f298f6756e20658bb6d4c50b8",
      "app.billing_notice_kind": "b28c224507333c4e4a855391d6a0b254",
      "app.billing_notice_limits": "0662de2a51703bf0a130474d3cc2586d",
      "app.queue_billing_notices": "e362b9f0cf5bd28c20acacb6f17ae55f",
      // delta review: paid_since for a renewal email only by a paid renewal of the same cycle or a purchase
      "public.billing_notice_compose": "7f790ba083293bc788a939136aa20702",
    });
  });

  // USR-02 (owner (823) ב): the notification email's path, pinned like the other staff emails (body, security definer,
  // settings, arguments). A change of any of them needs a fresh independent review against hard rule 5's conditions (ids only
  // in the queue; three kinds only, the person's switch, quiet hours, never a support session or a notice the person caused;
  // the composer answers only the address, the business name, the kind, the record's type and name and the link path).
  it("USR-02: the notify.email functions are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname, p.proname) in (('public', 'notify_email_compose'), ('app', 'notify_email_queue'),
                                               ('app', 'notify_email_limits'), ('app', 'notify_email_quiet_end'),
                                               ('app', 'notify_email_kinds'), ('app', 'notify_email_has_phone'))
              order by 1`,
          )
        ).rows,
    );
    // written with 021622; needs an independent review
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual({
      "app.notify_email_kinds": "f5aa172e5bf90c148a77ca73f68024f2",
      // delta review (owner (849) ב, never a phone): the 7-digit rule of app.signature_scrub, Arabic-Indic digits too;
      // last delta review: after NFKC every character but a letter or a digit is removed (shared fixture notify-email-phones.json);
      // review: one explicit rule by code point ranges (digits 0-9, U+0660-0669, U+06F0-06F9; breakers A-Z, a-z, U+00C0-024F,
      // Hebrew and Arabic letters; everything else, niqqud and harakat too, joins the run), never the database's ctype; U+00D7, U+00F7 and the tatweel U+0640 are not breakers
      "app.notify_email_has_phone": "0c16cbe1c3164f5850ad406c94264732",
      "app.notify_email_limits": "c8d799bf0452aee9a414bee4f70aebce",
      // owner (843) ב: lead_new (app.quiet_hours_exempt_kinds()) is never held by quiet hours, at the queue and the composer;
      // review: owner (844) א, a lead_new only to the lead's own owner, judged before the caps
      "app.notify_email_queue": "d7eca32aef1ddbdab3ba6e3ed067915e",
      "app.notify_email_quiet_end": "4b9a16f128d28d3604c18f802f1717f5",
      // review: not_owner for a lead_new no longer the person's; inside quiet hours a mention/assigned job is handed back
      // uncounted for the window's end ({waiting}); owner (849) ב: record_name by WEB-05's name rule, null while the
      // business's PRV-05 sensitive mode is on (judged at send time); delta review: sensitive mode through
      // app.org_sensitive_mode, and no name holding 7+ digits (app.notify_email_has_phone, on the raw and the cleaned name)
      "public.notify_email_compose": "e7134e2b2240bdbba50f7e151dc129ba",
    });
  });

  it("the worker is woken only with its settings, pg_net and due work; the cron job is registered where pg_cron exists", async () => {
    // locally there is no pg_net: never woken
    await enqueue(org, send(randomUUID()));
    const woke = await asAdmin(async (q) => (await q<{ w: boolean }>("select app.wake_job_worker() as w")).rows[0].w);
    expect(woke).toBe(false);
    const src = await asAdmin(async (q) => (await q<{ s: string }>("select prosrc as s from pg_proc where oid = 'app.wake_job_worker()'::regprocedure")).rows[0].s);
    expect(src).toContain("'jobs_run_url'");
    expect(src).toContain("'/api/jobs/run'");
    expect(src).toContain("'push_dispatch_secret'");
    const job = await asAdmin(async (q) => {
      const has = (await q<{ n: number }>("select count(*)::int as n from pg_extension where extname = 'pg_cron'")).rows[0].n;
      return has ? (await q<{ command: string }>("select command from cron.job where jobname = 'crm-jobs-wake'")).rows[0]?.command : "no pg_cron";
    });
    expect(["select app.wake_job_worker();", "no pg_cron"]).toContain(job);
  });
});
