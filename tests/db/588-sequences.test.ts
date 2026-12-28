import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Claimed = { id: string; lease: string; payload: Record<string, unknown> };

const KEY = "test-consent-key";

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

const anyHour = (org: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       values ($1, '00:00', '24:00', false)
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [org],
    );
    await q("update app.message_send_rate set sent = 0 where organization_id = $1", [org]);
    await q("update app.campaign_send_rate set sent = 0 where organization_id = $1", [org]);
  });

/**
 * CMP-04: sequences. Drafted by owners, admins and managers, started (and records enrolled) by owners and admins only, run
 * step by step by the runner (message steps as ordinary message.send jobs with ids only, tasks, waits), and stopped by a
 * reply, a status change, a withdrawn consent, by hand or by archiving; a stopped enrollment's waiting message is refused.
 */
describe("sequences (CMP-04)", () => {
  let owner: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let segment: string;
  let a: string, b: string, c: string, noConsent: string, outside: string;
  let tpl: string, tpl2: string;

  const template = (body: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            `insert into public.message_templates (organization_id, name, channel, message_type, subject, body)
             values ($1, $2, 'email', 'marketing', 'עדכון', $3) returning id`,
            [org, `s-${Math.random().toString(36).slice(2, 10)}`, body],
          )
        ).rows[0].id,
    );
  const consent = (lead: string, state: "granted" | "withdrawn") =>
    asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', $3, 'manual', 'בשיחה')", [org, lead, state]),
    );
  const sequence = (who: U, steps: unknown[], extra: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: org, name: "רצף חימום", object_type: "lead", steps: JSON.stringify(steps), ...extra };
      const cols = Object.keys(row);
      return (await q<{ id: string }>(`insert into public.sequences (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).rows[0]
        .id;
    });
  const setStatus = (who: U, id: string, status: string) =>
    asUser(who.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.sequence_set_status($1, $2, $3) as r", [org, id, status])).rows[0].r);
  const enroll = (who: U, id: string, ids: string[], seg: string | null = null) =>
    asUser(who.id, async (q) => (await q<{ r: { added: number; skipped: number } }>("select public.sequence_enroll($1, $2, $3::uuid[], $4) as r", [org, id, ids, seg])).rows[0].r);
  const run = () => asAdmin(async (q) => (await q<{ n: number }>("select app.run_sequences(20000) as n")).rows[0].n);
  const enrollment = (id: string, lead: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string; status: string; stop_reason: string | null; step_index: number; job_ids: string[]; next_run_at: Date }>(
            "select id, status, stop_reason, step_index, job_ids, next_run_at from public.sequence_enrollments where sequence_id = $1 and lead_id = $2 order by created_at desc limit 1",
            [id, lead],
          )
        ).rows[0],
    );
  const due = (id: string) => asAdmin((q) => q("update public.sequence_enrollments set next_run_at = now() - interval '1 second' where sequence_id = $1 and status = 'active'", [id]));
  const jobStatus = (job: string) => asAdmin(async (q) => (await q<{ s: string; e: string | null }>("select status as s, last_error as e from app.jobs where id = $1", [job])).rows[0]);

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("seq-owner");
    org = await createOrg(owner.id, "עסק הרצפים");
    manager = await addMember(org, owner.id, "manager", "seq-manager");
    member = await addMember(org, owner.id, "member", "seq-member");
    outsider = await createUser("seq-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    await allow(org, { segments: true });
    a = await insertLead(owner.id, org, { full_name: "אלה אחת", email: "a@example.test", owner_id: owner.id });
    b = await insertLead(owner.id, org, { full_name: "בני שתיים", email: "b@example.test", owner_id: owner.id });
    c = await insertLead(owner.id, org, { full_name: "גלי שלוש", email: "c@example.test", owner_id: owner.id });
    noConsent = await insertLead(owner.id, org, { full_name: "בלי הסכמה", email: "n@example.test", owner_id: owner.id });
    outside = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "x@example.test" });
    for (const l of [a, b, c]) await consent(l, "granted");
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'לרצף') returning id", [org])).rows[0].id,
    );
    for (const l of [a, b, noConsent]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, l]));
    }
    tpl = await template("שלום {שם פרטי}, ברוכים הבאים.");
    tpl2 = await template("שלום {שם פרטי}, עוד משהו.");
    await anyHour(org);
  });

  it("needs the plan key, drafts by owners, admins and managers, and judges the steps", async () => {
    // the owner's answer (967) puts campaigns in basic and up, so the key is taken away first (as test 575)
    await allow(org, { campaigns: false });
    expect((await pgError(sequence(owner, [{ kind: "email", template_id: tpl }]))).hint).toBe("feature:campaigns");
    await allow(org, { segments: true, campaigns: true });
    expect(await sequence(manager, [{ kind: "email", template_id: tpl }])).toMatch(/^[0-9a-f-]{36}$/);
    expect((await pgError(sequence(member, [{ kind: "email", template_id: tpl }]))).code).toBe("42501");
    for (const bad of [[{ kind: "wait", days: 3 }], [{ kind: "email" }], [{ kind: "task", title: "", due_days: 1 }], [{ kind: "wait", days: 91 }, { kind: "email", template_id: tpl }], [{ kind: "fax" }]]) {
      expect((await pgError(sequence(owner, bad))).hint, JSON.stringify(bad)).toBe("sequence:steps");
    }
    const service = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'שירות', 'email', 'requested_document', 'x', 'שלום') returning id",
            [org],
          )
        ).rows[0].id,
    );
    expect((await pgError(sequence(owner, [{ kind: "email", template_id: service }]))).hint).toBe("sequence:steps");
    // the status is the server's
    const id = await sequence(owner, [{ kind: "email", template_id: tpl }]);
    expect((await pgError(asUser(owner.id, (q) => q("update public.sequences set status = 'active' where id = $1", [id])))).code).toBe("42501");
    // another business's member reads nothing
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.sequences where organization_id = $1", [org]))).toBe(0);
  });

  it("only owners and admins start it and enroll; ids judged again; one active enrollment per record", async () => {
    const id = await sequence(owner, [{ kind: "email", template_id: tpl }], { name: "להרשמה" });
    expect((await pgError(enroll(owner, id, [a]))).hint).toBe("sequence:not_active");
    expect((await pgError(setStatus(manager, id, "active"))).code).toBe("42501");
    await setStatus(owner, id, "active");
    // steps are frozen once it left draft
    await asUser(owner.id, (q) => q("update public.sequences set name = 'שונה' where id = $1", [id]));
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select name as n from public.sequences where id = $1", [id])).rows[0].n)).toBe("להרשמה");
    // owner (991) ב: a member never enrolls (managers do, below)
    expect((await pgError(enroll(member, id, [a]))).code).toBe("42501");
    // the segment names who may be enrolled (c is not a member), another business's lead is dropped
    expect(await enroll(owner, id, [a, c, outside], segment)).toMatchObject({ added: 1, skipped: 2 });
    expect(await enroll(owner, id, [a, c])).toMatchObject({ added: 1, skipped: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from public.sequence_enrollments where sequence_id = $1", [id]))).toBe(2);
    // the manager reads nothing he may not read; a member reads no enrollment
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.sequence_enrollments where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(enroll(owner, id, Array(1001).fill(a))))).toMatchObject({ hint: "sequence:too_many" });
  });

  it("owner (991) ב: a manager enrolls and stops only records the manager reads; starting stays with owners and admins", async () => {
    const id = await sequence(owner, [{ kind: "wait", days: 3 }, { kind: "email", template_id: tpl }], { name: "מנהל" });
    expect((await pgError(setStatus(manager, id, "active"))).code).toBe("42501");
    await setStatus(owner, id, "active");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const mine = await insertLead(manager.id, org, { full_name: "של המנהל", email: "mg@example.test", owner_id: manager.id });
      const owners = await insertLead(owner.id, org, { full_name: "של הבעלים", email: "ow@example.test", owner_id: owner.id });
      expect(await enroll(manager, id, [mine, owners])).toMatchObject({ added: 1, skipped: 1 });
      const theirs = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.sequence_enrollments where sequence_id = $1 and lead_id = $2", [id, mine])).rows[0].id);
      await enroll(owner, id, [owners]);
      const notMine = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.sequence_enrollments where sequence_id = $1 and lead_id = $2", [id, owners])).rows[0].id);
      expect((await pgError(asUser(manager.id, (q) => q("select public.sequence_unenroll($1, $2)", [org, notMine]))))).toMatchObject({ hint: "sequence:not_found" });
      await asUser(manager.id, (q) => q("select public.sequence_unenroll($1, $2)", [org, theirs]));
      expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.sequence_enrollments where id = $1", [theirs])).rows[0].s)).toBe("stopped");
      expect((await pgError(asUser(member.id, (q) => q("select public.sequence_unenroll($1, $2)", [org, notMine]))))).toMatchObject({ code: "42501" });
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("runs the steps: a message as message.send with ids only, a task, a wait, then the rest, then completed", async () => {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    const id = await sequence(owner, [{ kind: "email", template_id: tpl }, { kind: "task", title: "להתקשר", due_days: 1 }, { kind: "wait", days: 3 }, { kind: "email", template_id: tpl2 }], {
      name: "מלא",
    });
    await setStatus(owner, id, "active");
    await enroll(owner, id, [b, noConsent]);
    await run();
    const eb = await enrollment(id, b);
    expect(eb).toMatchObject({ status: "active", step_index: 3 });
    expect(eb.job_ids).toHaveLength(1);
    expect(new Date(eb.next_run_at).getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [eb.job_ids[0]])).rows[0].p);
    expect(Object.keys(payload).sort()).toEqual(["channel", "lead_id", "message_type", "sequence_enrollment_id", "sequence_id", "sequence_step", "template_id"]);
    expect(payload).toMatchObject({ channel: "email", message_type: "marketing", template_id: tpl, sequence_step: 0, lead_id: b });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and lead_id = $2 and title = 'להתקשר' and owner_id = $3", [org, b, owner.id]))).toBe(1);
    // no consent: stopped at the first message, nothing queued
    expect(await enrollment(id, noConsent)).toMatchObject({ status: "stopped", stop_reason: "consent" });
    // after the wait, the next message, then completed
    await due(id);
    await run();
    const done = await enrollment(id, b);
    expect(done).toMatchObject({ status: "completed", step_index: 4 });
    expect(done.job_ids).toHaveLength(2);
    // the send check passes the sequence's own refusal for a live enrollment
    await asAdmin((q) => q("update app.jobs set status = 'done' where id = $1", [done.job_ids[0]]));
    const claimed = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === done.job_ids[1])!;
    expect(held).toBeDefined();
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean; reason?: string } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(["sequence_stopped", "sequence_changed", "sequence_gone"]).not.toContain(check.reason);
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where id = $1", [held.id]));    // the nightly jobs purge never removes a job an enrollment still names (job_ids, read with @>)
    const free = await asAdmin(async (q) => (await q<{ r: string[] }>("select app.jobs_unreferenced($1::uuid[]) as r", [[...done.job_ids, "00000000-0000-4000-8000-000000000001"]])).rows[0].r);
    expect(free).toEqual(["00000000-0000-4000-8000-000000000001"]);
  });

  it("stops on a reply and refuses the waiting message", async () => {
    const id = await sequence(owner, [{ kind: "email", template_id: tpl }, { kind: "wait", days: 2 }, { kind: "email", template_id: tpl2 }], { name: "תשובה" });
    await setStatus(owner, id, "active");
    await enroll(owner, id, [c]);
    await run();
    const first = await enrollment(id, c);
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, lead_id, channel, direction, status) values ($1, $2, 'email', 'inbound', 'received')", [org, c]),
    );
    // the waiting message is refused at its send check
    const claimed = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === first.job_ids[0])!;
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean; reason?: string } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check).toMatchObject({ may_send: false, reason: "sequence_stopped" });
    await due(id);
    await run();
    expect(await enrollment(id, c)).toMatchObject({ status: "stopped", stop_reason: "replied" });
  });

  it("stops on a status change and on a withdrawn consent, and by hand (refusing the waiting message)", async () => {
    const id = await sequence(owner, [{ kind: "wait", days: 1 }, { kind: "email", template_id: tpl }, { kind: "wait", days: 5 }, { kind: "email", template_id: tpl2 }], { name: "עצירות" });
    await setStatus(owner, id, "active");
    const s1 = await insertLead(owner.id, org, { full_name: "סטטוס", email: "s1@example.test", owner_id: owner.id });
    const s2 = await insertLead(owner.id, org, { full_name: "הסרה", email: "s2@example.test", owner_id: owner.id });
    const s3 = await insertLead(owner.id, org, { full_name: "ידני", email: "s3@example.test", owner_id: owner.id });
    for (const l of [s1, s2, s3]) await consent(l, "granted");
    await enroll(owner, id, [s1, s2, s3]);
    await run();
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'open' order by position desc limit 1", [org])).rows[0].id);
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [s1, other]));
    await consent(s2, "withdrawn");
    await due(id);
    await run();
    expect(await enrollment(id, s1)).toMatchObject({ status: "stopped", stop_reason: "status_changed" });
    expect(await enrollment(id, s2)).toMatchObject({ status: "stopped", stop_reason: "consent_withdrawn" });
    const e3 = await enrollment(id, s3);
    expect(e3).toMatchObject({ status: "active", step_index: 3 });
    await asUser(owner.id, (q) => q("select public.sequence_unenroll($1, $2)", [org, e3.id]));
    expect(await enrollment(id, s3)).toMatchObject({ status: "stopped", stop_reason: "manual" });
    expect(await jobStatus(e3.job_ids[0])).toMatchObject({ s: "refused", e: "refused:sequence_stopped" });
    // enrolled again once the enrollment ended
    expect(await enroll(owner, id, [s3])).toMatchObject({ added: 1 });
  });

  it("owner (992) ב: a contact's enrollment stops when one of its deals closes won or lost, not on any stage move", async () => {
    const id = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.sequences (organization_id, name, object_type, steps) values ($1, 'לאנשי קשר', 'contact', $2) returning id", [
          org,
          JSON.stringify([{ kind: "wait", days: 1 }, { kind: "email", template_id: tpl }, { kind: "wait", days: 5 }, { kind: "email", template_id: tpl2 }]),
        ])
      ).rows[0].id,
    );
    await setStatus(owner, id, "active");
    const person = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, last_name, email, owner_id) values ($1, 'דנה', 'עסקה', 'deal@example.test', $2) returning id", [org, owner.id])).rows[0].id,
    );
    await asAdmin((q) => q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, person]));
    const stages = await asAdmin(async (q) =>
      (await q<{ id: string; kind: string; pipeline_id: string }>("select s.id, s.kind::text as kind, s.pipeline_id from public.stages s join public.pipelines p on p.id = s.pipeline_id where s.organization_id = $1 and p.is_default order by s.position", [org])).rows,
    );
    const open = stages.filter((s) => s.kind === "open");
    const won = stages.find((s) => s.kind === "won")!;
    const deal = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [org, open[0].pipeline_id, open[0].id, person, owner.id])).rows[0].id,
    );
    expect(await asUser(owner.id, async (q) => (await q<{ r: { added: number } }>("select public.sequence_enroll($1, $2, $3::uuid[], null) as r", [org, id, [person]])).rows[0].r)).toMatchObject({ added: 1 });
    const state = () =>
      asAdmin(async (q) => (await q<{ status: string; stop_reason: string | null }>("select status, stop_reason from public.sequence_enrollments where sequence_id = $1 and contact_id = $2", [id, person])).rows[0]);
    // a move between open stages does not stop it
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, open[1].id]));
    await due(id);
    await run();
    expect(await state()).toMatchObject({ status: "active" });
    // closing the deal won stops it
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, won.id]));
    await due(id);
    await run();
    expect(await state()).toMatchObject({ status: "stopped", stop_reason: "deal_closed" });
    // review 2: a close day picked in the past still stops a later enrollment once the deal moves after it
    expect(await asUser(owner.id, async (q) => (await q<{ r: { added: number } }>("select public.sequence_enroll($1, $2, $3::uuid[], null) as r", [org, id, [person]])).rows[0].r)).toMatchObject({ added: 1 });
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, open[0].id]));
    await asAdmin((q) => q("update public.deals set stage_id = $2, closed_at = now() - interval '10 days' where id = $1", [deal, won.id]));
    await due(id);
    await run();
    expect(await asAdmin(async (q) => (await q<{ s: string; r: string }>("select status as s, stop_reason as r from public.sequence_enrollments where sequence_id = $1 and contact_id = $2 order by enrolled_at desc limit 1", [id, person])).rows[0])).toEqual({ s: "stopped", r: "deal_closed" });
  });

  it("review 4: a pause refuses the waiting messages and a resume sends each again once, from its own step", async () => {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    const id = await sequence(owner, [{ kind: "email", template_id: tpl }, { kind: "task", title: "משימת השהיה", due_days: 1 }, { kind: "wait", days: 4 }, { kind: "email", template_id: tpl2 }], { name: "השהיה" });
    await setStatus(owner, id, "active");
    const p1 = await insertLead(owner.id, org, { full_name: "מושהה", email: "p1@example.test", owner_id: owner.id });
    await consent(p1, "granted");
    await enroll(owner, id, [p1]);
    await run();
    const first = await enrollment(id, p1);
    expect(first).toMatchObject({ status: "active", step_index: 3 });
    const job0 = first.job_ids[0];
    // review 5: what was counted for the job comes back when it is refused
    await asAdmin((q) => q("update app.jobs set usage_counted = true, email_counted_on = current_date where id = $1", [job0]));
    await setStatus(owner, id, "paused");
    expect(await jobStatus(job0)).toMatchObject({ s: "refused", e: "refused:sequence_paused" });
    expect(await asAdmin(async (q) => (await q<Record<string, unknown>>("select usage_counted as u, email_counted_on as d from app.jobs where id = $1", [job0])).rows[0])).toEqual({ u: false, d: null });
    const paused = await asAdmin(async (q) => (await q<{ r: number[]; j: string[] }>("select resend_steps as r, job_ids as j from public.sequence_enrollments where id = $1", [first.id])).rows[0]);
    expect(paused).toEqual({ r: [0], j: [] });
    const tasks = () => asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and lead_id = $2 and title = 'משימת השהיה'", [org, p1]));
    expect(await tasks()).toBe(1);
    await setStatus(owner, id, "active");
    await run();
    const again = await enrollment(id, p1);
    // the message goes again once, the pointer stays (no task twice, the wait not restarted)
    expect(again).toMatchObject({ status: "active", step_index: 3 });
    expect(again.job_ids).toHaveLength(1);
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [again.job_ids[0]])).rows[0].p);
    expect(payload).toMatchObject({ sequence_step: 0, template_id: tpl });
    expect(await tasks()).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ r: number[] }>("select resend_steps as r from public.sequence_enrollments where id = $1", [first.id])).rows[0].r)).toEqual([]);
    // a job a worker held at the pause is refused at its send check, and the resume takes it too
    const held = (await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r)).find((j) => j.id === again.job_ids[0])!;
    expect(held).toBeDefined();
    await setStatus(owner, id, "paused");
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean; reason?: string } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check).toMatchObject({ may_send: false, reason: "sequence_paused" });
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null, last_error = 'refused:sequence_paused' where id = $1", [held.id]));
    await setStatus(owner, id, "active");
    expect(await asAdmin(async (q) => (await q<{ r: number[] }>("select resend_steps as r from public.sequence_enrollments where id = $1", [first.id])).rows[0].r)).toEqual([0]);
    await run();
    expect((await enrollment(id, p1)).job_ids).toHaveLength(1);
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
  });

  it("delta review 1-3: a completed enrollment's last waiting message survives a pause; a racing refusal after the resume is swept back once", async () => {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    const id = await sequence(owner, [{ kind: "task", title: "משימת סוף", due_days: 1 }, { kind: "email", template_id: tpl }], { name: "מסתיים בהודעה" });
    await setStatus(owner, id, "active");
    const p2 = await insertLead(owner.id, org, { full_name: "מסתיים", email: "p2@example.test", owner_id: owner.id });
    await consent(p2, "granted");
    await enroll(owner, id, [p2]);
    await run();
    const done = await enrollment(id, p2);
    // the last step is a message: the enrollment is completed while its job still waits
    expect(done).toMatchObject({ status: "completed", step_index: 2 });
    const last = done.job_ids[0];
    expect(await jobStatus(last)).toMatchObject({ s: "queued" });
    await setStatus(owner, id, "paused");
    expect(await jobStatus(last)).toMatchObject({ s: "refused", e: "refused:sequence_paused" });
    const kept = () => asAdmin(async (q) => (await q<{ r: number[]; j: string[]; s: string }>("select resend_steps as r, job_ids as j, status as s from public.sequence_enrollments where id = $1", [done.id])).rows[0]);
    expect(await kept()).toEqual({ r: [1], j: [], s: "completed" });
    await setStatus(owner, id, "active");
    await run();
    const back = await kept();
    // sent again once; the enrollment stays completed and no task is made twice
    expect(back).toMatchObject({ r: [], s: "completed" });
    expect(back.j).toHaveLength(1);
    expect(await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [back.j[0]])).rows[0].p)).toMatchObject({ sequence_step: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where organization_id = $1 and lead_id = $2 and title = 'משימת סוף'", [org, p2]))).toBe(1);
    await run();
    expect((await kept()).j).toHaveLength(1);

    // delta review 2: a worker's send check that saw 'paused' refuses after the resume collected; the next run gives the
    // step back, once
    const raced = back.j[0];
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null, finished_at = now(), last_error = 'refused:sequence_paused' where id = $1", [raced]));
    await run();
    const swept = await kept();
    expect(swept.j).toHaveLength(1);
    expect(swept.j[0]).not.toBe(raced);
    expect(swept.r).toEqual([]);
    await run();
    expect((await kept()).j).toEqual(swept.j);

    // delta review 3: a pause keeps the step of a refused:sequence_paused job left from before (not only the ones it refuses)
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null, finished_at = now() - interval '3 days', last_error = 'refused:sequence_paused' where id = $1", [swept.j[0]]));
    await setStatus(owner, id, "paused");
    expect(await kept()).toEqual({ r: [1], j: [], s: "completed" });
    await setStatus(owner, id, "active");
    await run();
    expect((await kept()).j).toHaveLength(1);

    // second delta review 1: a resend of a completed enrollment that raises is dropped, never taken again on every run
    const steps = await asAdmin(async (q) => (await q<{ s: unknown }>("select steps as s from public.sequences where id = $1", [id])).rows[0].s);
    await asAdmin((q) =>
      q(`set session_replication_role = replica;
         update public.sequences set steps = jsonb_set(steps, '{1,template_id}', '"not-a-uuid"') where id = '${id}';
         update public.sequence_enrollments set resend_steps = '{1}' where id = '${done.id}';
         set session_replication_role = origin`),
    );
    const before = (await kept()).j;
    await run();
    expect(await kept()).toEqual({ r: [], j: before, s: "completed" });
    await asAdmin((q) => q("set session_replication_role = replica; update public.sequences set steps = $1::jsonb where id = $2; set session_replication_role = origin".replace("$1::jsonb", `'${JSON.stringify(steps)}'::jsonb`).replace("$2", `'${id}'`)));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
  });

  it("archiving ends every active enrollment; a paused sequence runs nothing", async () => {
    const id = await sequence(owner, [{ kind: "wait", days: 1 }, { kind: "email", template_id: tpl }], { name: "לארכיון" });
    await setStatus(owner, id, "active");
    await enroll(owner, id, [a]);
    await setStatus(owner, id, "paused");
    await due(id);
    await run();
    expect(await enrollment(id, a)).toMatchObject({ status: "active", step_index: 0 });
    expect((await pgError(enroll(owner, id, [b])))).toMatchObject({ hint: "sequence:not_active" });
    expect(await setStatus(owner, id, "archived")).toMatchObject({ stopped: 1 });
    expect(await enrollment(id, a)).toMatchObject({ status: "stopped", stop_reason: "archived" });
    expect((await pgError(setStatus(owner, id, "active"))).hint).toBe("sequence:status");
  });

  it("an enrollment is work: import undo and sample removal keep the enrolled record (lead's choice (א))", async () => {
    const id = await sequence(owner, [{ kind: "wait", days: 2 }, { kind: "email", template_id: tpl }], { name: "עבודה" });
    await setStatus(owner, id, "active");
    const kept = await insertLead(owner.id, org, { full_name: "נרשם", email: "w1@example.test", owner_id: owner.id });
    const other = await insertLead(owner.id, org, { full_name: "לא נרשם", email: "w2@example.test", owner_id: owner.id });
    await enroll(owner, id, [kept]);
    const worked = (lead: string) =>
      asAdmin(async (q) => (await q<{ w: boolean }>("select app.import_record_worked($1, 'lead', $2, now() - interval '1 day', null) as w", [org, lead])).rows[0].w);
    expect(await worked(kept)).toBe(true);
    expect(await worked(other)).toBe(false);
    const untouched = (lead: string) =>
      asAdmin(async (q) => (await q<{ u: boolean }>("select app.sample_untouched($1, 'lead', $2, app.sample_row($1, 'lead', $2)) as u", [org, lead])).rows[0].u);
    expect(await untouched(kept)).toBe(false);
    expect(await untouched(other)).toBe(true);
  });

  it("the queue payload takes the sequence keys all or none, marketing only, never with a campaign's", async () => {
    const ok = (p: Record<string, unknown>) =>
      asAdmin(async (q) => (await q<{ v: boolean }>("select app.job_payload_ok('message.send', $1::jsonb) as v", [JSON.stringify(p)])).rows[0].v);
    const base = { channel: "email", message_type: "marketing", template_id: tpl, lead_id: a };
    const seq = { sequence_id: a, sequence_enrollment_id: b, sequence_step: 1 };
    expect(await ok({ ...base, ...seq })).toBe(true);
    expect(await ok({ ...base, sequence_id: a, sequence_enrollment_id: b })).toBe(false);
    expect(await ok({ ...base, ...seq, message_type: "requested_document" })).toBe(false);
    expect(await ok({ ...base, ...seq, campaign_id: a, campaign_recipient_id: b })).toBe(false);
    expect(await ok({ ...base, ...seq, sequence_step: 25 })).toBe(false);
  });
  it("review 1 and 9: businesses take turns; at most 50 sequences a business", async () => {
    await run();
    const turns = await asAdmin((q) => count(q, "select 1 from app.sequence_business_turns where organization_id = $1", [org]));
    expect(turns).toBeLessThanOrEqual(1);
    const id = await sequence(owner, [{ kind: "wait", days: 1 }, { kind: "email", template_id: tpl }], { name: "תור" });
    await setStatus(owner, id, "active");
    const t1 = await insertLead(owner.id, org, { full_name: "תור", email: "t1@example.test", owner_id: owner.id });
    await consent(t1, "granted");
    await enroll(owner, id, [t1]);
    await run();
    const served = await asAdmin(async (q) => (await q<{ s: Date }>("select served_at as s from app.sequence_business_turns where organization_id = $1", [org])).rows[0]?.s);
    expect(served).toBeInstanceOf(Date);
    // the cap
    const n = await asAdmin((q) => count(q, "select 1 from public.sequences where organization_id = $1", [org]));
    for (let i = n; i < 50; i++) await sequence(owner, [{ kind: "email", template_id: tpl }], { name: `מילוי ${i}` });
    expect((await pgError(sequence(manager, [{ kind: "email", template_id: tpl }], { name: "51" }))).hint).toBe("sequences:max");
    // an outsider gets RLS's refusal, never the count
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.sequences (organization_id, name, object_type, steps) values ($1, 'x', 'lead', '[]')", [org])))).code).toBe("42501");
  });
});
