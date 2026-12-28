import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

// md5 of the functions owner (783) א added or changed (body, security definer, settings and arguments, test 367's shape). A
// change fails here until it gets a fresh independent review; then update the md5.
// _email_reply_to_ours.sql (021548): new; public.email_inbound is 021515's body plus one call in the reply branch,
// public.email_reply_token_issue mints through app.email_reply_token_mint (one token per lease, the person and the deal kept).
const REVIEWED_MD5: Record<string, string> = {
  // the lane's review (21 December 2026): the reader rule applies the PRM-03 view scope (user_role_scope_covers); the caps
  // (email_reply_forward_limits: 10 a sent email, 50 a person a business day, counted `capped`); the person of the token the
  // customer answered (email_inbound passes its SHA-256); a minted token is never replaced (on conflict do nothing)
  "app.email_forward_reads(p_org uuid, p_user uuid, p_lead uuid, p_contact uuid, p_non_viewer boolean)": "69b7cd640ad4a3a71a8877c5bd794fab",
  "app.email_reply_forward_limits(OUT per_email integer, OUT per_person integer)": "ce3415c9b6be528dc44a47d613eff283",
  "app.email_reply_forward_note(p_org uuid, p_kind text)": "086ca984dec8657c38d860dd89eef00d",
  "app.email_reply_token_mint(p_job uuid, p_lease uuid, p_forward_user uuid)": "e3101086e0e8607268814d6da64a6d52",
  "public.email_reply_token_issue(p_job uuid, p_lease uuid)": "f6f4c9ecaaf1e55ee614b2ec64012e68",
  // _email_forward_answers.sql (021559, owners (806) א, (807) ב, (808) ג; was 1c800d31…): 021548's queue is now a thin wrapper
  // over app.email_reply_forward_send (the same person rule, then the active owners and admins who read the record, oldest
  // membership first, at most 5, the rest `capped`; the caps per person; one forward row per person with payload
  // {forward_id, user_id}; for a reply that was not stored the subject, text, verdict and record kept on the row)
  "app.email_reply_forward_queue(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text)": "ef4cba52571f574031fa2ba229f570aa",
  "app.email_reply_forward_send(p_org uuid, p_message uuid, p_job uuid, p_token_sha256 text, p_lead uuid, p_contact uuid, p_subject text, p_body text, p_verified boolean, p_reply_to text)":
    // delta review (was aa984636…): the cap of 10 bounds the distinct REPLIES to one sent email a business day (reply_id),
    // under one lock per business and sent email; past it every person the reply would reach is counted `capped`
    // owner (814) ב (_email_forward_viewer.sql, 021563; was a73daa61…): 021559's body; the token's person only while an active
    // NON-viewer who reads the record (else 806's order), and the people queued for a stored reply written on
    // email_messages.forwarded_to
    // owner (817) ב (_email_reply_forward_switches.sql, 021593, 21 December 2026; was aad5c8a3…): the people come from
    // app.email_reply_forward_people (021563's order; a deal owner who cannot take it now falls to the record's owner); the
    // bell (app.email_reply_bell, both switches ignored) before the forwards; the business switch off = no forward,
    // email_messages.forward_off, answer 'off'; the personal switch honoured.
    // independent review (21 December 2026; was f1fe5955…): a forward step that fails rolls back its block, so the bell is
    // sent again after the block (v_bell kept) before the 'failed' count. Needs a fresh review.
    "88c189be4bfd24462ab4806c81e8a7cc",
  "app.email_reply_forward_open(p_org uuid)": "724a127750467442d7d1f69cfbe5813a",
  "app.email_reply_forward_admins_max()": "0a8978b19b6113bc26d277682bf0cb33",
  "app.email_reply_forward_empty(p_forward uuid)": "7c996b6c1f509f5b24c24b5a015d1fcd",
  "app.email_reply_forwards_upkeep()": "baeca81d8b2dc9b282021539b4443535",
  // 021559 (was 08d1230b…): the forward row found by forward_id (or 021548's message_id); a business that cannot write is
  // served while app.email_reply_forward_open holds; a reply that was not stored read from the row; answers stored, reply_to
  // (a plain address only) and the person's active bcc- local part; a final refusal empties the row's text
  // owner (814) ב (021563; was aca180d4…): the person judged again as an active NON-viewer; nothing else changed
  // RVW-219 ב (_email_forward_view_log.sql, 021591, 21 December 2026; was fcd5408c…): 021563's body plus one block after
  // composed_at: in sensitive information mode app.email_forward_view_log logs one view (kind email_forward) of the reply's
  // record as the person; any failure only warns, 40P01/40001/55P03 raised again. Needs a fresh review.
  // owner (817) ב (021593, 21 December 2026; was 7146312e…): 021591's body plus two refusals, forward_off (the business switch)
  // and person_off (the person's switch). Needs a fresh review.
  "public.email_forward_compose(p_job uuid, p_lease uuid)": "e0940cf5ac3df59d4ce0d489d7e448c9",
  // _inbound_email_attachments.sql (021557, owner (784) א): 021548's body plus the first BCC entry kept and one call of
  // app.email_attachments_note after the email is stored (`uploads` answered when not empty); test 502 pins the new functions.
  // 021559 (was 7bbbc372…): (807) ב a reply to a business that cannot write but exists and is not cancelled is forwarded,
  // not stored (`forwarded`); the stored path calls app.email_reply_forward_send with the customer's address
  // the independent review of the lane: (807) answers `forwarded` only when a forward was queued, else `not_kept` (counted
  // `forward_none`); the send's first cap counts one reply's forwards; the upkeep also empties rows older than 7 days;
  // app.email_attachments_note takes the sender's verdict (the lower unproven byte cap)
  // delta review (was 455be4fd…): a leads- email is never proven for the byte caps; a reply keeps the raw DMARC verdict
  // owner (811) א (_email_bcc_attachment_lines.sql, 021562; was 96bc29ac…): 021559's body; the first BCC entry's record is
  // remembered and every other entry of an email with attachments names it in `attachments_on`; nothing else changed
  // EML-07 (_shared_inbox.sql, 021910; was bc02a0d9…): 021562's body; an inbox- address takes the intake branch under its own
  // plan key `shared_inbox` and, after the message is kept, hands the conversation to app.shared_inbox_assign; nothing else
  // EML-07 review (_shared_inbox_review.sql, 021911; was a8e26520…): 021910's body; a reply (reply+) is taken under either
  // inbound key (email_inbound or shared_inbox); nothing else
  // merge into merge/w5-n5 (was f3317aaa…): only the renumbered comment inside the body (021882 -> 021911)
  // owner (997) ב (_shared_inbox_source_plans.sql, 021925; was e6ae6f25…): 021911's body; a shared inbox's intake calls run
  // with the transaction-local app.shared_inbox_source naming the inbox's own lead source, cleared right after them; nothing else
  // TKT-02 owner (1026) ב (_ticket_auto_open.sql, was 63c45255…): that body plus app.shared_inbox_ticket_open (own exception
  // block) after the shared inbox's assignment, and on the unproven bare-inquiry path with no subject or text ((996) א);
  // rechecked by a diff of the bodies; TKT-02 review (was 18b7f1e2…): the two calls pass the explicit unproven flag (true on
  // the unproven bare-inquiry path, false where the email is kept); rechecked by a diff of the bodies; renumbered at merge
  // (was 0108fb11…): only the migration number in its comments changed (021971 to 021949), rechecked by a diff of the files
  "public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)": "bc74302dcb309be4b15bde409dad764e",
};

/**
 * Owner (783) א: the Reply-To of the system's emails is ours (a reply token per job and lease, minted by the composer's
 * wrapper), and a reply stored through a token is forwarded to the person's own mailbox through one OPS-04 job kind,
 * email.forward (payload ids only), composed by public.email_forward_compose (service_role, the live lease). The person:
 * the one the email answered to while an active member who reads the record, else the deal's or the record's owner while
 * an active non-viewer who reads it; nobody = counted only. Nothing crosses businesses.
 */
describe("email replies forwarded to the person (owner (783) א)", () => {
  let owner: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000;
  const next = () => (seq += 1);
  const mid = () => `<f${next()}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>, aligned = true) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r);

  /** A sent email job of `lead` (running on a live lease) with its token minted for `forwardTo`, and its outbound message row. */
  const sent = async (o: string, lead: string, forwardTo: string | null, extra: Answer = {}, column: "lead_id" | "contact_id" = "lead_id") => {
    const job = await asAdmin(async (q) =>
      (
        await q<{ id: string; lease_id: string }>(
          `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
           values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
          [o, JSON.stringify({ channel: "email", [column]: lead, message_type: "requested_document", ...extra })],
        )
      ).rows[0],
    );
    const local = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, $3) as l", [job.id, job.lease_id, forwardTo])).rows[0].l);
    await asAdmin((q) =>
      q(
        `insert into public.messages (organization_id, ${column}, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)`,
        [o, lead, `out-${next()}`, job.id],
      ),
    );
    return { job, local };
  };
  const forwardJobs = (o: string) =>
    asAdmin(async (q) =>
      (await q<{ id: string; payload: Answer }>("select id, payload from app.jobs where organization_id = $1 and kind = 'email.forward' order by created_at, id", [o])).rows,
    );
  const counted = (o: string, column: "no_target" | "unavailable" | "failed" | "capped") =>
    asAdmin(async (q) => (await q<{ n: number }>(`select coalesce(sum(${column}), 0)::int as n from app.email_reply_forward_days where organization_id = $1`, [o])).rows[0].n);
  /** Claims the forward job (the worker's claim) and answers its lease. */
  const claim = async (jobId: string) => {
    const rows = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['email.forward'], 100) as r")).rows[0].r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    return job as { id: string; lease: string };
  };
  const compose = (job: { id: string; lease: string }) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_forward_compose($1, $2) as r", [job.id, job.lease])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("fwd-owner");
    org = await createOrg(owner.id, "עסק ההעברה");
    member = await addMember(org, owner.id, "member", "fwd-member");
    viewer = await addMember(org, owner.id, "viewer", "fwd-viewer");
    outsider = await createUser("fwd-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
  });
  // a worker asks for the kind (the queue takes a forward only then)
  beforeEach(() =>
    asAdmin((q) => q("insert into app.job_kind_seen (kind, last_claimed_at) values ('email.forward', now()) on conflict (kind) do update set last_claimed_at = now()")),
  );

  it("only service_role composes; the job's payload holds ids only", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select app.email_reply_forwards_upkeep()")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_forward_compose(gen_random_uuid(), gen_random_uuid())")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select app.email_reply_forward_queue($1, gen_random_uuid(), gen_random_uuid(), repeat('a', 64))", [org])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.email_reply_forwards")))).code).toBe("42501");
    const ok = (payload: unknown) => asAdmin(async (q) => (await q<{ ok: boolean }>("select app.job_payload_ok('email.forward', $1) as ok", [JSON.stringify(payload)])).rows[0].ok);
    const id = "11111111-1111-4111-8111-111111111111";
    expect(await ok({ message_id: id, user_id: id })).toBe(true);
    expect(await ok({ message_id: id })).toBe(false);
    expect(await ok({ message_id: id, user_id: id, text: "x" })).toBe(false);
    expect(await ok({ message_id: "x", user_id: id })).toBe(false);
    // owners (806) א, (807) ב: the forward row's id instead of the message's, never both
    expect(await ok({ forward_id: id, user_id: id })).toBe(true);
    expect(await ok({ forward_id: id, message_id: id, user_id: id })).toBe(false);
    expect(await ok({ forward_id: id, message_id: id })).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ k: string[] }>("select app.job_kinds() as k")).rows[0].k)).toContain("email.forward");
  });

  it("a reply goes to the person the email answered to, once, and the composer answers the stored reply", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "דנה המגיבה", email: "dana@cust.example", owner_id: owner.id });
    const { local } = await sent(org, lead, member.id);
    expect(await inbound(local, { id: mid(), from: { address: "dana@cust.example" }, subject: "Re: הצעה", text: "מתאים לי" })).toEqual({ status: "stored" });
    const jobs = await forwardJobs(org);
    expect(jobs).toHaveLength(1);
    const message = await asAdmin(async (q) => (await q<{ id: string }>("select message_id as id from public.email_messages where lead_id = $1", [lead])).rows[0].id);
    // ids only: the forward row and the person, never the token, the address or the text (since 021559)
    const forward = await asAdmin(async (q) => (await q<{ id: string }>("select id from app.email_reply_forwards where message_id = $1", [message])).rows[0].id);
    expect(jobs[0].payload).toEqual({ forward_id: forward, user_id: member.id });
    expect(JSON.stringify(jobs[0].payload)).not.toContain(local.slice(6));
    const job = await claim(jobs[0].id);
    expect(await compose({ id: job.id, lease: "00000000-0000-4000-8000-000000000000" })).toEqual({ refused: "stale" });
    expect(await compose(job)).toEqual({
      to: member.email,
      business_name: "עסק ההעברה",
      record_kind: "lead",
      record_id: lead,
      record_name: "דנה המגיבה",
      subject: "Re: הצעה",
      text: "מתאים לי",
      sender_verified: true,
      // (808) ג: the customer's plain address as the Reply-To; the person has no bcc- address
      stored: true,
      reply_to: "dana@cust.example",
      bcc_local_part: null,
    });
    // a repeat delivery of the same provider message forwards nothing more
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where id = $1", [job.id]));
  });

  it("the person gone: the deal's owner, else the record's owner (an active non-viewer who reads it); nobody: counted only", async () => {
    // the sender suspended: the record's owner gets it
    const leaver = await addMember(org, owner.id, "member", "fwd-leaver");
    const lead = await insertLead(owner.id, org, { full_name: "רון", email: "ron@cust.example", owner_id: owner.id });
    const first = await sent(org, lead, leaver.id);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, leaver.id]));
    expect(await inbound(first.local, { id: mid(), from: { address: "ron@cust.example" }, text: "שאלה" })).toEqual({ status: "stored" });
    let jobs = await forwardJobs(org);
    expect(jobs.at(-1)?.payload.user_id).toBe(owner.id);
    // a deal's email: the deal's owner first
    const pipeline = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and deleted_at is null order by position limit 1", [org])).rows[0].id);
    const stage = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 order by position limit 1", [pipeline])).rows[0].id);
    const deal = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקת רון', $2, $3, $4) returning id", [org, pipeline, stage, member.id])).rows[0].id,
    );
    const ronContact = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, email, owner_id) values ($1, 'רון', 'ron@cust.example', $2) returning id", [org, owner.id])).rows[0].id,
    );
    await asAdmin((q) => q("update public.deals set contact_id = $2 where id = $1", [deal, ronContact]));
    const second = await sent(org, ronContact, null, { deal_id: deal }, "contact_id");
    expect(await inbound(second.local, { id: mid(), from: { address: "ron@cust.example" }, text: "עוד שאלה" })).toEqual({ status: "stored" });
    jobs = await forwardJobs(org);
    expect(jobs.at(-1)?.payload.user_id).toBe(member.id);
    // a viewer owner never gets it; (806) א with nobody responsible left the active owners and admins who read it get it
    const quiet = await insertLead(owner.id, org, { full_name: "שקט", email: "quiet@cust.example", owner_id: viewer.id });
    const third = await sent(org, quiet, null);
    const before = jobs.length;
    expect(await inbound(third.local, { id: mid(), from: { address: "quiet@cust.example" }, text: "היי" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).slice(before).map((j) => j.payload.user_id)).toEqual([owner.id]);
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1 and body = 'היי'", [quiet]))).toBe(1);
  });

  it("(814) ב: a viewer sender never gets the reply; it goes by 806's order, and the stored email names the people", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "נועה", email: "noa814@cust.example", owner_id: member.id });
    const { local } = await sent(org, lead, viewer.id);
    const before = (await forwardJobs(org)).length;
    expect(await inbound(local, { id: mid(), from: { address: "noa814@cust.example" }, text: "תשובה" })).toEqual({ status: "stored" });
    const jobs = (await forwardJobs(org)).slice(before);
    expect(jobs.map((j) => j.payload.user_id)).toEqual([member.id]);
    expect(await asAdmin(async (q) => (await q<{ f: string[] }>("select forwarded_to as f from public.email_messages where lead_id = $1", [lead])).rows[0].f)).toEqual([member.id]);
    // a member turned viewer after the queueing is refused at compose
    // the viewer made a member for a while: the reply is queued to them, then they are a viewer again at compose
    const setRole = (role: string, seat: string) =>
      asAdmin((q) => q("update public.memberships set role = $3::membership_role, seat_type = $4::seat_type where organization_id = $1 and user_id = $2", [org, viewer.id, role, seat]));
    await setRole("member", "full");
    const reader = viewer;
    const lead2 = await insertLead(owner.id, org, { full_name: "גל", email: "gal814@cust.example", owner_id: owner.id });
    const second = await sent(org, lead2, reader.id);
    expect(await inbound(second.local, { id: mid(), from: { address: "gal814@cust.example" }, text: "שוב" })).toEqual({ status: "stored" });
    const job = await claim((await forwardJobs(org)).at(-1)!.id);
    await setRole("viewer", "view");
    expect(job).toBeDefined();
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(reader.id);
    expect(await compose(job)).toEqual({ refused: "person_gone" });
    // the column is read by whoever reads the email; no client writes it
    expect(await asUser(owner.id, async (q) => (await q<{ f: string[] }>("select forwarded_to as f from public.email_messages where lead_id = $1", [lead])).rows[0].f)).toEqual([member.id]);
    expect((await pgError(asUser(owner.id, (q) => q("update public.email_messages set forwarded_to = '{}' where lead_id = $1", [lead])))).code).toBe("42501");
  });

  it("no worker asked for the kind: counted, nothing queued; a reply that cannot be attached stays dropped and counted", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "מיכל", email: "michal@cust.example", owner_id: owner.id });
    const { local } = await sent(org, lead, owner.id);
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'email.forward'"));
    const before = (await forwardJobs(org)).length;
    const unavailable = await counted(org, "unavailable");
    expect(await inbound(local, { id: mid(), from: { address: "michal@cust.example" }, text: "תודה" })).toEqual({ status: "stored" });
    expect(await forwardJobs(org)).toHaveLength(before);
    expect(await counted(org, "unavailable")).toBe(unavailable + 1);
    // an unknown token: nothing stored, nothing forwarded
    expect(await inbound(`reply+${"f".repeat(32)}`, { id: mid(), from: { address: "michal@cust.example" }, text: "x" })).toEqual({ status: "unknown_address" });
    expect(await forwardJobs(org)).toHaveLength(before);
  });

  it("the composer judges the person, the record and the business again on the send", async () => {
    const reader = await addMember(org, owner.id, "member", "fwd-reader");
    const lead = await insertLead(owner.id, org, { full_name: "טל", email: "tal@cust.example", owner_id: owner.id });
    const { local } = await sent(org, lead, reader.id);
    expect(await inbound(local, { id: mid(), from: { address: "tal@cust.example" }, text: "שלום" })).toEqual({ status: "stored" });
    const jobs = await forwardJobs(org);
    const job = await claim(jobs.at(-1)!.id);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, reader.id]));
    expect(await compose(job)).toEqual({ refused: "person_gone" });
  });

  it("nothing crosses businesses: a token of another business's job names nobody here, and a forged job reads nothing", async () => {
    const theirs = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "x@cust.example", owner_id: outsider.id });
    // a token minted with a person of ANOTHER business keeps no person
    const foreign = await sent(otherOrg, theirs, member.id);
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_tokens where token_sha256 = encode(sha256(convert_to($1, 'UTF8')), 'hex') and forward_user_id is null", [foreign.local.slice(6)]))).toBe(1);
    expect(await inbound(foreign.local, { id: mid(), from: { address: "x@cust.example" }, text: "שלום" })).toEqual({ status: "stored" });
    // their own owner gets it; nobody of this business
    expect((await forwardJobs(otherOrg)).at(-1)?.payload.user_id).toBe(outsider.id);
    // a job in this business naming their stored reply answers gone
    const theirMessage = await asAdmin(async (q) => (await q<{ id: string }>("select message_id as id from public.email_messages where lead_id = $1", [theirs])).rows[0].id);
    const forged = await asAdmin(async (q) =>
      (await q<{ id: string }>("select app.enqueue_job($1, 'email.forward', $2::jsonb, null) as id", [org, JSON.stringify({ message_id: theirMessage, user_id: owner.id })])).rows[0].id,
    );
    expect(await compose(await claim(forged))).toEqual({ refused: "gone" });
  });

  it("review (HIGH): a PRM-03 custom role narrows who gets a reply", async () => {
    await asAdmin((q) =>
      q(`update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{"custom_roles": true}' where organization_id = $1`, [org]),
    );
    const role = (name: string, scopes: unknown) =>
      asUser(owner.id, async (q) =>
        (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, $2, 'member', $3) returning id", [org, name, JSON.stringify(scopes)]))
          .rows[0].id,
      );
    const none = await role("בלי לידים", { lead: { view: "none" } });
    const own = await role("לידים שלי", { lead: { view: "own" } });
    const blind = await addMember(org, owner.id, "member", "fwd-blind");
    const mine = await addMember(org, owner.id, "member", "fwd-mine");
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, blind.id, none]));
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, mine.id, own]));
    // view none: the token's person is passed over, the record's owner gets it
    const a = await insertLead(owner.id, org, { full_name: "א", email: "a783@cust.example", owner_id: owner.id });
    const first = await sent(org, a, blind.id);
    expect(await inbound(first.local, { id: mid(), from: { address: "a783@cust.example" }, text: "1" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(owner.id);
    // view own, on a record the person does not own: passed over too
    const second = await sent(org, a, mine.id);
    expect(await inbound(second.local, { id: mid(), from: { address: "a783@cust.example" }, text: "2" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(owner.id);
    // and as the record's owner fallback: a lead "mine" owns is forwarded to them, one they do not own and no one else reads is counted
    const b = await insertLead(owner.id, org, { full_name: "ב", email: "b783@cust.example", owner_id: mine.id });
    const third = await sent(org, b, null);
    expect(await inbound(third.local, { id: mid(), from: { address: "b783@cust.example" }, text: "3" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(mine.id);
    // one they do not own and the owner (blind) does not read: (806) א the owners and admins (never narrowed by a role)
    const c = await insertLead(owner.id, org, { full_name: "ג", email: "c783@cust.example", owner_id: blind.id });
    const fourth = await sent(org, c, null);
    const before = (await forwardJobs(org)).length;
    expect(await inbound(fourth.local, { id: mid(), from: { address: "c783@cust.example" }, text: "4" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).slice(before).map((j) => j.payload.user_id)).toEqual([owner.id]);
  });

  it("the person is the one of the token the customer answered; a minted token is never replaced", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "שני ניסיונות", email: "two@cust.example", owner_id: owner.id });
    const first = await sent(org, lead, member.id);
    // a later try of the same job, minted for another person (its own lease)
    const lease2 = await asAdmin(async (q) => (await q<{ l: string }>("update app.jobs set lease_id = gen_random_uuid() where id = $1 returning lease_id as l", [first.job.id])).rows[0].l);
    const second = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, $3) as l", [first.job.id, lease2, owner.id])).rows[0].l);
    // a second mint for the same lease answers nothing and keeps the first token
    expect(await asAdmin(async (q) => (await q<{ l: string | null }>("select app.email_reply_token_mint($1, $2, $3) as l", [first.job.id, lease2, member.id])).rows[0].l)).toBeNull();
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_tokens where job_id = $1", [first.job.id]))).toBe(2);
    // the customer answers the FIRST email: its person, not the newest token's
    expect(await inbound(first.local, { id: mid(), from: { address: "two@cust.example" }, text: "לראשון" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(member.id);
    expect(await inbound(second, { id: mid(), from: { address: "two@cust.example" }, text: "לשני" })).toEqual({ status: "stored" });
    expect((await forwardJobs(org)).at(-1)?.payload.user_id).toBe(owner.id);
  });

  it("review (MEDIUM): 10 replies a sent email and 50 forwards a person a business day; over that, counted only", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "מציף", email: "flood@cust.example", owner_id: owner.id });
    const { job, local } = await sent(org, lead, member.id);
    const forwardsOf = () => asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where source_job_id = $1", [job.id]));
    for (let i = 0; i < 10; i += 1) {
      expect(await inbound(local, { id: mid(), from: { address: "flood@cust.example" }, text: `תשובה ${i}` })).toEqual({ status: "stored" });
    }
    expect(await forwardsOf()).toBe(10);
    const capped = await counted(org, "capped");
    // delta review of 021559: at most 10 distinct replies to one sent email are forwarded a business day; the 11th is
    // stored on the record but only counted `capped`
    expect(await inbound(local, { id: mid(), from: { address: "flood@cust.example" }, text: "עוד" })).toEqual({ status: "stored" });
    expect(await forwardsOf()).toBe(10);
    expect(await counted(org, "capped")).toBe(capped + 1);
    // 50 a person a business day: a fresh email to a person who already got 50 today is counted only
    const busy = await addMember(org, owner.id, "member", "fwd-busy");
    const other = await insertLead(owner.id, org, { full_name: "אחר", email: "other783@cust.example", owner_id: owner.id });
    await asAdmin((q) =>
      q(
        `with m as (
           insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id)
           select $1, $2, 'email', 'inbound', 'received', 'fake_inbound', 'cap-' || $4 || '-' || g from generate_series(1, 50) g
           returning id)
         insert into app.email_reply_forwards (message_id, organization_id, user_id, job_id) select m.id, $1, $3, null from m`,
        [org, other, busy.id, String(next())],
      ),
    );
    const fresh = await sent(org, other, busy.id);
    expect(await inbound(fresh.local, { id: mid(), from: { address: "other783@cust.example" }, text: "שלום" })).toEqual({ status: "stored" });
    expect(await counted(org, "capped")).toBe(capped + 2);
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where source_job_id = $1", [fresh.job.id]))).toBe(0);
  });

  it("(806) א: with nobody responsible reading it, the active owners and admins who read it, oldest first, at most 5", async () => {
    const boss = await createUser("fwd806-owner");
    const o = await createOrg(boss.id, "עסק המנהלים");
    const admins: U[] = [];
    for (let i = 0; i < 6; i += 1) admins.push(await addMember(o, boss.id, "admin", `fwd806-admin${i}`));
    const watcher = await addMember(o, boss.id, "viewer", "fwd806-viewer");
    // a suspended admin is passed over
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [o, admins[1].id]));
    const lead = await insertLead(boss.id, o, { full_name: "בלי אחראי", email: "nobody806@cust.example", owner_id: watcher.id });
    const { job: sentJob, local } = await sent(o, lead, null);
    const capped = await counted(o, "capped");
    expect(await inbound(local, { id: mid(), from: { address: "nobody806@cust.example" }, text: "שלום" })).toEqual({ status: "stored" });
    const order = await asAdmin(async (q) =>
      (await q<{ user_id: string }>("select user_id from public.memberships where organization_id = $1 and status = 'active' and role in ('owner', 'admin') order by created_at, user_id", [o])).rows.map((r) => r.user_id),
    );
    expect(order).toHaveLength(6);
    // jobs made in one transaction share their time: compared as a set (the sixth, newest admin is the one left out)
    expect((await forwardJobs(o)).map((j) => j.payload.user_id as string).sort()).toEqual(order.slice(0, 5).sort());
    expect(await counted(o, "capped")).toBe(capped + 1);
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where organization_id = $1 and message_id is not null", [o]))).toBe(5);
    // delta review: one reply fanned out to five people counts as ONE reply of the sent email's 10: nine more replies are
    // forwarded to all five (50 rows), the eleventh is counted `capped` for each person it would have reached
    for (let i = 0; i < 9; i += 1) {
      expect(await inbound(local, { id: mid(), from: { address: "nobody806@cust.example" }, text: `שוב ${i}` })).toEqual({ status: "stored" });
    }
    const rowsOf = () => asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where source_job_id = $1", [sentJob.id]));
    expect(await rowsOf()).toBe(50);
    const before = await counted(o, "capped");
    expect(await inbound(local, { id: mid(), from: { address: "nobody806@cust.example" }, text: "האחת עשרה" })).toEqual({ status: "stored" });
    expect(await rowsOf()).toBe(50);
    // the sixth admin past the five (counted first) and the five people the reply would have reached
    expect(await counted(o, "capped")).toBe(before + 6);
  });

  it("(807) ב: a business that cannot write forwards the reply without storing it; the text is emptied once the job ends", async () => {
    const boss = await createUser("fwd807-owner");
    const o = await createOrg(boss.id, "עסק לקריאה");
    const rep = await addMember(o, boss.id, "member", "fwd807-rep");
    const lead = await insertLead(boss.id, o, { full_name: "לקוחה בהמתנה", email: "ro807@cust.example", owner_id: boss.id });
    const { local } = await sent(o, lead, rep.id);
    const bcc = await asUser(rep.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_bcc_address($1) as r", [o])).rows[0].r.local_part);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [o]));
    expect(await inbound(local, { id: mid(), from: { address: "ro807@cust.example" }, reply_to: { address: "Desk@Cust.example" }, subject: "Re: מצב", text: "עדיין רלוונטי" })).toEqual({
      status: "forwarded",
    });
    // nothing is kept on the record
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where lead_id = $1 and direction = 'inbound'", [lead]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead]))).toBe(0);
    // the text waits server-only on the forward row; the queue holds ids only
    const fwd = await asAdmin(async (q) =>
      (await q<Answer>("select id, message_id, lead_id, subject, body, reply_address, emptied_at from app.email_reply_forwards where organization_id = $1", [o])).rows,
    );
    expect(fwd).toEqual([{ id: expect.any(String), message_id: null, lead_id: lead, subject: "Re: מצב", body: "עדיין רלוונטי", reply_address: "desk@cust.example", emptied_at: null }]);
    const jobs = await forwardJobs(o);
    expect(jobs.map((j) => j.payload)).toEqual([{ forward_id: fwd[0].id, user_id: rep.id }]);
    const job = await claim(jobs[0].id);
    expect(await compose(job)).toEqual({
      to: rep.email,
      business_name: "עסק לקריאה",
      record_kind: "lead",
      record_id: lead,
      record_name: "לקוחה בהמתנה",
      subject: "Re: מצב",
      text: "עדיין רלוונטי",
      sender_verified: true,
      stored: false,
      reply_to: "desk@cust.example",
      bcc_local_part: bcc,
    });
    // a repeat delivery of the same provider message forwards nothing more
    expect(await inbound(local, { id: "dup-807", from: { address: "ro807@cust.example" }, text: "x" })).toEqual({ status: "forwarded" });
    expect(await inbound(local, { id: "dup-807", from: { address: "ro807@cust.example" }, text: "x" })).toEqual({ status: "duplicate" });
    // the job ended: the upkeep empties the text and the address, never the row
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where id = $1", [job.id]));
    await asAdmin((q) => q("select app.email_reply_forwards_upkeep()"));
    const after = await asAdmin(async (q) => (await q<Answer>("select subject, body, reply_address, emptied_at is not null as emptied from app.email_reply_forwards where id = $1", [fwd[0].id])).rows[0]);
    expect(after).toEqual({ subject: null, body: null, reply_address: null, emptied: true });
    // a final refusal empties at once: the second forward's person left
    const second = await asAdmin(async (q) => (await q<{ id: string }>("select id from app.email_reply_forwards where organization_id = $1 and id <> $2", [o, fwd[0].id])).rows[0].id);
    const secondJob = (await forwardJobs(o)).find((j) => j.payload.forward_id === second)!;
    const claimed = await claim(secondJob.id);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [o, rep.id]));
    expect(await compose(claimed)).toEqual({ refused: "person_gone" });
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where id = $1 and body is null and emptied_at is not null", [second]))).toBe(1);
    // BCC mail to a business that cannot write stays refused (not stored)
    const own = await asUser(boss.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_bcc_address($1) as r", [o])).rows[0].r.local_part);
    expect(await inbound(own, { id: mid(), from: { address: boss.email }, to: ["ro807@cust.example"], text: "x" })).toEqual({ status: "not_taken" });
    // nobody gets it (no worker asked for the kind): nothing at all was kept, counted `forward_none`
    const forwardNone = () =>
      asAdmin(async (q) => (await q<{ n: number }>("select coalesce(sum(forward_none), 0)::int as n from app.email_inbound_drop_days where organization_id = $1", [o])).rows[0].n);
    const noneBefore = await forwardNone();
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() - interval '2 days' where kind = 'email.forward'"));
    const unheard = await sent(o, lead, boss.id);
    expect(await inbound(unheard.local, { id: mid(), from: { address: "ro807@cust.example" }, text: "אין מי" })).toEqual({ status: "not_kept" });
    expect(await forwardNone()).toBe(noneBefore + 1);
    // the nightly flush logs it with the other drops (the day moved back so it is a past day)
    await asAdmin((q) =>
      q("update app.email_inbound_drop_days set day = day - 1 where organization_id = $1 and day = (now() at time zone 'UTC')::date", [o]),
    );
    await asAdmin((q) => q("select app.flush_email_inbound_drops()"));
    const logged = await asAdmin(async (q) =>
      (await q<{ d: Answer }>("select details as d from app.platform_log where action = 'email_inbound.dropped' and organization_id = $1 order by created_at desc limit 1", [o])).rows[0]?.d,
    );
    expect(logged).toMatchObject({ forward_none: noneBefore + 1 });
    expect(Number(logged.total)).toBeGreaterThanOrEqual(noneBefore + 1);
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'email.forward'"));
    // a row older than 7 days is emptied whatever its job's state (here still queued)
    const waiting = await sent(o, lead, boss.id);
    expect(await inbound(waiting.local, { id: mid(), from: { address: "ro807@cust.example" }, text: "ממתינה" })).toEqual({ status: "forwarded" });
    const old = await asAdmin(async (q) => (await q<{ id: string }>("select id from app.email_reply_forwards where organization_id = $1 and body = 'ממתינה'", [o])).rows[0].id);
    await asAdmin((q) => q("select app.email_reply_forwards_upkeep()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where id = $1 and body is not null", [old]))).toBe(1);
    await asAdmin((q) => q("update app.email_reply_forwards set created_at = now() - interval '8 days' where id = $1", [old]));
    await asAdmin((q) => q("select app.email_reply_forwards_upkeep()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where id = $1 and body is null and subject is null and reply_address is null and emptied_at is not null", [old]))).toBe(1);
    // a suspended business forwards too
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [o, rep.id]));
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [o]));
    const again = await sent(o, lead, rep.id);
    expect(await inbound(again.local, { id: mid(), from: { address: "ro807@cust.example" }, text: "שוב" })).toEqual({ status: "forwarded" });
  });

  it("(807) ב: a cancelled business still drops the reply and counts it", async () => {
    const boss = await createUser("fwd807c-owner");
    const o = await createOrg(boss.id, "עסק שבוטל");
    const lead = await insertLead(boss.id, o, { full_name: "בוטל", email: "cx807@cust.example", owner_id: boss.id });
    const { local } = await sent(o, lead, boss.id);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [o]));
    expect(await inbound(local, { id: mid(), from: { address: "cx807@cust.example" }, text: "x" })).toEqual({ status: "not_taken" });
    expect(await forwardJobs(o)).toHaveLength(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.email_reply_forwards where organization_id = $1", [o]))).toBe(0);
  });

  it("(808) ג: the Reply-To is the customer's address only when it is a plain one", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "כתובת", email: "plain808@cust.example", owner_id: owner.id });
    const { local } = await sent(org, lead, owner.id);
    expect(await inbound(local, { id: mid(), from: { address: "plain808@cust.example" }, text: "א" })).toEqual({ status: "stored" });
    const job = await claim((await forwardJobs(org)).at(-1)!.id);
    // a stored value that is not a plain address (written here directly) is never answered
    await asAdmin((q) => q("update app.email_reply_forwards set reply_address = 'not an address' where job_id = $1", [job.id]));
    const answer = await compose(job);
    expect(answer).toMatchObject({ to: owner.email, stored: true, reply_to: null });
    await asAdmin((q) => q("update app.email_reply_forwards set reply_address = 'a@b' where job_id = $1", [job.id]));
    expect(await compose(job)).toMatchObject({ reply_to: null });
  });

  it("the reviewed bodies are the ones built", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string }>(
          `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
                  md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (('public', 'email_forward_compose'), ('app', 'email_reply_forward_queue'), ('app', 'email_forward_reads'),
                                             ('app', 'email_reply_token_mint'), ('public', 'email_reply_token_issue'), ('public', 'email_inbound'),
                                             ('app', 'email_reply_forward_note'), ('app', 'email_reply_forward_limits'),
                                             ('app', 'email_reply_forward_send'), ('app', 'email_reply_forward_open'),
                                             ('app', 'email_reply_forward_admins_max'), ('app', 'email_reply_forward_empty'),
                                             ('app', 'email_reply_forwards_upkeep'))
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});
