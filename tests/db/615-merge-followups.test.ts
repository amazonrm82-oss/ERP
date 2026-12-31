import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, insertLead, TEST_DB_URL } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * MSG-07 follow-ups (BACKLOG wave 4 round, item 11; migration merge_followups):
 * (1) a merge whose conversation fold fails (a deadlock victim or a lock timeout) keeps a snapshot of the duplicate's state, and
 *     the sweep folds it into the kept record later, by the fold's own rules;
 * (2) a person's message job a worker held during the merge (or running to another address) is noted, and once it ends unsent
 *     the sender is told once with 021598's wording; a job that went out, or may have, tells nobody.
 */
describe("merge follow-ups: the conversation fold retry and the held messages' notice", () => {
  let owner: U, member: U, other: U;
  let org: string;
  let seq = (process.pid % 100000) * 1000 + 300;
  const phone = () => `+9725${String(70000000 + (seq += 1)).slice(-8)}`;

  const merge = (keep: string, dup: string, prep?: (q: (sql: string, p?: unknown[]) => Promise<unknown>) => Promise<void>) =>
    asUser(owner.id, async (q) => {
      if (prep) await prep(q);
      await q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]);
    });
  const stateOf = (lead: string) =>
    asAdmin(async (q) =>
      (await q<{ status: string; assigned_to: string | null; channels: string[] }>("select status, assigned_to, channels from public.conversation_states where lead_id = $1", [lead])).rows[0] ?? null,
    );
  const enqueue = (payload: Record<string, unknown>) =>
    asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb) as id", [org, JSON.stringify(payload)])).rows[0].id);
  const notices = (keep: string) =>
    asAdmin(async (q) =>
      (
        await q<{ user_id: string; title: string; body: string; entity_type: string }>(
          "select user_id, title, body, entity_type from public.notifications where organization_id = $1 and entity_id = $2 and title like '%הרשומה מוזגה%' order by user_id, title",
          [org, keep],
        )
      ).rows,
    );
  // a note names its job until it ends (then job_id is cleared, so the jobs purge may take the job): read it by its own id
  const noteIds = new Map<string, string>();
  const held = (job: string) =>
    asAdmin(async (q) => {
      const row = (
        await q<{ id: string; outcome: string | null; lead_id: string; sender_id: string; job_id: string | null }>(
          "select id, outcome, lead_id, sender_id, job_id from app.merge_held_messages where job_id = $1 or id = $2",
          [job, noteIds.get(job) ?? null],
        )
      ).rows[0];
      if (!row) return null;
      noteIds.set(job, row.id);
      expect(row.job_id === null).toBe(row.outcome !== null);
      return { outcome: row.outcome, lead_id: row.lead_id, sender_id: row.sender_id };
    });
  const sweep = () => asAdmin((q) => q("select app.merge_held_message_notices(500)"));
  // RVW-271 (a): a refused job carries the merge's refusal code unless the test names another (the send check's
  // `refused:<code>`; a dead job's composer code in provider_error_code)
  const end = (job: string, status: "done" | "refused" | "dead", provider: string | null = null, code: string | null = "record_gone") =>
    asAdmin((q) =>
      q(
        `update app.jobs set status = $2, lease_id = null, locked_until = null, finished_at = now(), provider = $3,
                last_error = case when $2 = 'refused' and $4::text is not null then 'refused:' || $4 when $2 = 'dead' and $4::text is not null then 'refused ' || $4 end,
                provider_error_code = case when $2 = 'dead' and $3::text is null then $4 end
          where id = $1`,
        [job, status, provider, code],
      ),
    );
  const running = (job: string) =>
    asAdmin((q) => q("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '2 minutes' where id = $1", [job]));
  /** Holds the job row as a worker does (FOR UPDATE in its own transaction) while `fn` runs. */
  const whileHeld = async <T,>(sql: string, params: unknown[], fn: () => Promise<T>): Promise<T> => {
    const worker = new Client({ connectionString: TEST_DB_URL });
    await worker.connect();
    try {
      await worker.query("begin");
      await worker.query(sql, params);
      return await fn();
    } finally {
      await worker.query("rollback").catch(() => undefined);
      await worker.end();
    }
  };

  beforeAll(async () => {
    owner = await createUser("mfu-owner");
    org = await createOrg(owner.id, "עסק המשכי מיזוג");
    member = await addMember(org, owner.id, "member", "mfu-member");
    other = await addMember(org, owner.id, "member", "mfu-other");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("(1) a fold that loses its lock is kept and folded later: status, assignee and channels reach the kept lead", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל", phone: phone(), owner_id: member.id });
    await asAdmin((q) =>
      q(
        "insert into public.conversation_states (organization_id, lead_id, assigned_to, status, status_changed_at, last_message_at, last_direction, last_inbound_at, channels) values ($1, $2, $3, 'waiting', now(), now(), 'inbound', now(), '{whatsapp}')",
        [org, dup, member.id],
      ),
    );
    // the message path holds the kept lead's conversation lock (an inbound WhatsApp post in flight): the fold times out
    await whileHeld("select pg_advisory_xact_lock(hashtextextended('conversation_state:' || $1::text, 0))", [keep], () =>
      merge(keep, dup, async (q) => {
        await q("set local lock_timeout = '300ms'");
      }),
    );
    expect(await stateOf(keep)).toBeNull();
    const kept = await asAdmin(async (q) =>
      (await q<{ status: string; assigned_to: string; channels: string[]; fold_sqlstate: string; done_at: string | null }>(
        "select status, assigned_to, channels, fold_sqlstate, done_at from app.conversation_fold_retries where to_lead_id = $1", [keep])).rows,
    );
    expect(kept).toEqual([{ status: "waiting", assigned_to: member.id, channels: ["whatsapp"], fold_sqlstate: "55P03", done_at: null }]);

    await asAdmin((q) => q("select app.run_merge_followups()"));
    expect(await stateOf(keep)).toEqual({ status: "waiting", assigned_to: member.id, channels: ["whatsapp"] });
    expect(await asAdmin(async (q) => (await q<{ outcome: string }>("select outcome from app.conversation_fold_retries where to_lead_id = $1", [keep])).rows[0].outcome)).toBe("folded");
    // done once: a second run changes nothing
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.conversation_fold_repairs(200) as n")).rows[0].n)).toBe(0);
  });

  it("(1) a kept lead that already has a conversation keeps its own status and assignee; the channels join", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 2", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 2", phone: phone(), owner_id: member.id });
    await asAdmin(async (q) => {
      await q("insert into public.conversation_states (organization_id, lead_id, assigned_to, status, last_message_at, channels) values ($1, $2, $3, 'open', now() - interval '1 hour', '{sms}')", [org, keep, other.id]);
      await q("insert into public.conversation_states (organization_id, lead_id, assigned_to, status, last_message_at, channels) values ($1, $2, $3, 'closed', now(), '{email}')", [org, dup, member.id]);
    });
    await whileHeld("select pg_advisory_xact_lock(hashtextextended('conversation_state:' || $1::text, 0))", [keep], () =>
      merge(keep, dup, async (q) => {
        await q("set local lock_timeout = '300ms'");
      }),
    );
    expect(await stateOf(keep)).toMatchObject({ status: "open", assigned_to: other.id, channels: ["sms"] });
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await stateOf(keep)).toEqual({ status: "open", assigned_to: other.id, channels: ["email", "sms"] });
  });

  const retry = (fields: { lead?: string; contact?: string; status?: string; tries?: number; assigned?: string | null }, replica = false) =>
    asAdmin(async (q) => {
      if (replica) await q("set local session_replication_role = replica");
      return (
        await q<{ id: string }>(
          `insert into app.conversation_fold_retries (organization_id, to_lead_id, to_contact_id, assigned_to, status, last_message_at, last_direction, channels, tries)
           values ($1, $2, $3, $4, $5, now(), 'inbound', '{sms}', $6) returning id`,
          [org, fields.lead ?? null, fields.contact ?? null, fields.assigned ?? null, fields.status ?? "open", fields.tries ?? 0],
        )
      ).rows[0].id;
    });
  const retryRow = (id: string) =>
    asAdmin(async (q) => (await q<{ tries: number; outcome: string | null; done: boolean }>("select tries, outcome, done_at is not null as done from app.conversation_fold_retries where id = $1", [id])).rows[0]);

  it("(1) a person's change of the kept lead's conversation after the merge stands: a cleared assignee stays empty", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 6", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 6", phone: phone(), owner_id: member.id });
    await asAdmin(async (q) => {
      await q("insert into public.conversation_states (organization_id, lead_id, assigned_to, status, last_message_at, channels) values ($1, $2, $3, 'open', now(), '{sms}')", [org, keep, other.id]);
      await q("insert into public.conversation_states (organization_id, lead_id, assigned_to, status, last_message_at, channels) values ($1, $2, $3, 'open', now(), '{email}')", [org, dup, member.id]);
    });
    await whileHeld("select pg_advisory_xact_lock(hashtextextended('conversation_state:' || $1::text, 0))", [keep], () =>
      merge(keep, dup, async (q) => {
        await q("set local lock_timeout = '300ms'");
      }),
    );
    // the owner takes the assignee off the kept lead's conversation after the merge
    await asUser(owner.id, (q) => q("update public.conversation_states set assigned_to = null where lead_id = $1", [keep]));
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await stateOf(keep)).toEqual({ status: "open", assigned_to: null, channels: ["email", "sms"] });
  });

  it("(1) a lock conflict skips the row for the run and counts no try", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 7", phone: phone(), owner_id: member.id });
    const id = await retry({ lead: keep });
    await whileHeld("select pg_advisory_xact_lock(hashtextextended('conversation_state:' || $1::text, 0))", [keep], () =>
      asAdmin(async (q) => {
        await q("set local lock_timeout = '200ms'");
        await q("select app.conversation_fold_repairs(200)");
      }),
    );
    expect(await retryRow(id)).toEqual({ tries: 0, outcome: null, done: false });
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await retryRow(id)).toEqual({ tries: 1, outcome: "folded", done: true });
  });

  it("(1) a repair that keeps failing is given up after 24 tries; a target that is gone ends the row", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 8", phone: phone(), owner_id: member.id });
    // a status the conversation table refuses: every try fails
    const failing = await retry({ lead: keep, status: "bogus", tries: 22 });
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await retryRow(failing)).toEqual({ tries: 23, outcome: null, done: false });
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await retryRow(failing)).toEqual({ tries: 24, outcome: "gave_up", done: true });
    // a row naming a contact that no longer exists (written past the foreign key, as a race could leave it)
    const gone = await retry({ contact: "00000000-0000-4000-8000-0000000000aa" }, true);
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await retryRow(gone)).toEqual({ tries: 0, outcome: "target_gone", done: true });
  });

  it("(1) a kept lead converted before the repair hands the snapshot to its contact", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 9", phone: phone(), owner_id: member.id });
    const id = await retry({ lead: keep, status: "waiting", assigned: member.id });
    const made = await asUser(owner.id, async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false) as r", [keep])).rows[0].r);
    await asAdmin((q) => q("select app.conversation_fold_repairs(200)"));
    expect(await retryRow(id)).toMatchObject({ outcome: "folded" });
    const onContact = await asAdmin(async (q) =>
      (await q<{ status: string; assigned_to: string }>("select status, assigned_to from public.conversation_states where contact_id = $1", [made.contact_id])).rows[0],
    );
    expect(onContact).toEqual({ status: "waiting", assigned_to: member.id });
  });

  it("(2) the sweep reads only notes whose job ended, so a job queued for long holds back nothing", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 10", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 10", phone: phone(), owner_id: member.id });
    const longJob = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    const endsJob = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    await running(longJob);
    await running(endsJob);
    await merge(keep, dup);
    expect((await held(longJob))?.outcome).toBeNull();
    expect((await held(endsJob))?.outcome).toBeNull();
    await end(endsJob, "refused");
    // a limit of one: the older, still running note is not read, the ended one is
    await asAdmin((q) => q("select app.merge_held_message_notices(1)"));
    expect((await held(endsJob))?.outcome).toBe("notified");
    expect((await held(longJob))?.outcome).toBeNull();
  });

  it("(2) a job a worker held during the merge: the sender is told once it ends refused, with 021598's wording", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 3", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 3", phone: phone(), owner_id: member.id });
    const jobId = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    await whileHeld("select 1 from app.jobs where id = $1 for update", [jobId], () => merge(keep, dup));
    // 021598 could not take the row: left as it was, now noted
    expect(await held(jobId)).toEqual({ outcome: null, lead_id: keep, sender_id: member.id });
    await sweep();
    expect(await notices(keep)).toEqual([]);
    await end(jobId, "refused");
    await sweep();
    expect(await notices(keep)).toEqual([{ user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "lead" }]);
    expect((await held(jobId))?.outcome).toBe("notified");
    await sweep();
    expect(await notices(keep)).toHaveLength(1);
  });

  it("(2) a running job to another number: two refused jobs make one counting notice; a sender who left hands it to the owner", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 4", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 4", phone: phone(), owner_id: member.id });
    const a = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: other.id });
    const b = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: other.id });
    await running(a);
    await running(b);
    await merge(keep, dup);
    expect((await held(a))?.lead_id).toBe(keep);
    expect((await held(b))?.lead_id).toBe(keep);
    await end(a, "refused");
    await end(b, "dead");
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, other.id]));
    await sweep();
    expect(await notices(keep)).toEqual([{ user_id: owner.id, title: "2 הודעות לא נשלחו: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "lead" }]);
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, other.id]));
  });

  it("(2) a job that went out, or may have, an automation's, and a job 021598 handled tell nobody", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשמר 5", phone: phone(), owner_id: member.id });
    const dup = await insertLead(owner.id, org, { full_name: "כפיל 5", phone: phone(), owner_id: member.id });
    const sent = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    const atProvider = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    const auto = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", automation_id: "00000000-0000-4000-8000-000000000001" });
    const queued = await enqueue({ channel: "sms", lead_id: dup, message_type: "requested_document", sent_by_user_id: member.id });
    for (const j of [sent, atProvider, auto]) await running(j);
    await merge(keep, dup);
    // the queued one was cancelled by 021598 itself (its own notice), so it is not noted here
    expect(await held(queued)).toBeNull();
    expect(await held(auto)).toBeNull();
    expect((await held(sent))?.outcome).toBeNull();
    expect((await held(atProvider))?.outcome).toBeNull();
    await end(sent, "done", "fake");
    await end(atProvider, "dead", "fake");
    await sweep();
    expect((await held(sent))?.outcome).toBe("sent");
    expect((await held(atProvider))?.outcome).toBe("unknown");
    // only 021598's notice for the cancelled queued job
    expect(await notices(keep)).toEqual([{ user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "lead" }]);
  });

  it("the new functions and tables have no grants; the cron job is scheduled every 10 minutes", async () => {
    const grants = await asAdmin(async (q) =>
      (
        await q<{ r: string }>(
          `select routine_name || ':' || grantee as r from information_schema.routine_privileges
            where routine_schema = 'app' and grantee <> 'postgres'
              and routine_name in ('conversation_fold_quietly', 'conversation_fold_repair', 'conversation_fold_repairs', 'merge_held_messages_note',
                                   'merge_held_message_notices', 'run_merge_followups')`,
        )
      ).rows,
    );
    expect(grants).toEqual([]);
    const tables = await asAdmin(async (q) =>
      (
        await q<{ t: string; rls: boolean; acl: string | null }>(
          "select relname as t, relrowsecurity as rls, relacl::text as acl from pg_class where oid in ('app.conversation_fold_retries'::regclass, 'app.merge_held_messages'::regclass) order by 1",
        )
      ).rows,
    );
    expect(tables.map((t) => [t.t, t.rls, (t.acl ?? "").includes("authenticated") || (t.acl ?? "").includes("service_role")])).toEqual([
      ["conversation_fold_retries", true, false],
      ["merge_held_messages", true, false],
    ]);
  });
});
