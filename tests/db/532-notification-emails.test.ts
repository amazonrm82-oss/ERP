import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

// USR-02 (owner (823) ב, 23 December 2026): a notification email only for a new lead, a mention and an assigned task; a
// switch per kind, off by default; quiet hours apply; never in a support session. One OPS-04 job kind, notify.email, with
// ids only in the queue; the composer re-checks everything on the live lease and answers only the listed fields.

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const workerSeen = (seen: boolean) =>
  asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = case when $1 then now() else null end where kind = 'notify.email'", [seen]));

type U = { id: string; email: string };

const notify = (
  org: string,
  user: string,
  type: string,
  entityType: string | null,
  entityId: string | null,
  causedBy?: string,
  claims: Record<string, unknown> = {},
) =>
  asAdmin(async (q) => {
    if (causedBy) await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: causedBy, role: "authenticated", ...claims })]);
    return (
      await one<{ id: string }>(
        q,
        "insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) values ($1, $2, $3, 'כותרת', $4, $5) returning id",
        [org, user, type, entityType, entityId],
      )
    ).id;
  });

const jobFor = (notificationId: string) =>
  asAdmin(async (q) =>
    (
      await q<{ id: string; payload: Record<string, string>; next_run_at: Date; status: string }>(
        "select id, payload, next_run_at, status from app.jobs where kind = 'notify.email' and payload ->> 'notification_id' = $1",
        [notificationId],
      )
    ).rows,
  );

const setKinds = (user: string, org: string, kinds: string[]) =>
  asUser(user, async (q) => {
    const updated = await q("update public.digest_settings set notify_email_kinds = $2 where organization_id = $1 returning id", [org, kinds]);
    if (updated.rows.length === 0) await q("insert into public.digest_settings (organization_id, notify_email_kinds) values ($1, $2)", [org, kinds]);
  });

const claimAndCompose = async (notificationId: string) => {
  const job = (await jobFor(notificationId))[0];
  await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [job.id]));
  const rows = await asService(
    async (q) => (await one<{ r: Array<{ id: string; lease: string; payload: Record<string, string> }> }>(q, "select public.claim_jobs(array['notify.email'], 100) as r")).r,
  );
  const claimed = rows.find((r) => r.id === job.id);
  expect(claimed).toBeTruthy();
  return {
    job: claimed!,
    compose: (lease = claimed!.lease) =>
      asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.notify_email_compose($1, $2) as r", [claimed!.id, lease])).r),
  };
};

describe("the job kind and its payload", () => {
  const n = "11111111-2222-4333-8444-555555555555";
  const u = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  const ok = (payload: unknown) =>
    asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('notify.email', $1) as ok", [JSON.stringify(payload)])).ok);

  it("notify.email holds exactly the notification and the person; never an address or a text", async () => {
    const kinds = await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k);
    expect(kinds).toContain("notify.email");
    expect(await ok({ notification_id: n, user_id: u })).toBe(true);
    expect(await ok({ notification_id: n })).toBe(false);
    expect(await ok({ notification_id: n, user_id: u, email: "a@x.co" })).toBe(false);
    expect(await ok({ notification_id: n, user_id: u, title: "x" })).toBe(false);
    expect(await ok({ notification_id: "x", user_id: u })).toBe(false);
  });
});

describe("the person's switch", () => {
  let owner: U, member: U;
  let org: string;
  beforeAll(async () => {
    owner = await createUser("ne-sw-owner");
    org = await createOrg(owner.id, "עסק המתגים");
    member = await addMember(org, owner.id, "member", "ne-sw-member");
  });

  it("only the three kinds, saved on the person's own row; an unknown kind is refused", async () => {
    await setKinds(member.id, org, ["lead_new", "mention"]);
    const row = await asUser(member.id, async (q) => one<{ k: string[] }>(q, "select notify_email_kinds as k from public.digest_settings where organization_id = $1", [org]));
    expect(row.k).toEqual(["lead_new", "mention"]);
    expect((await pgError(setKinds(member.id, org, ["follow"]))).code).toBe("23514");
    // never someone else's row
    const others = await asUser(owner.id, (q) => count(q, "select 1 from public.digest_settings where user_id = $1", [member.id]));
    expect(others).toBe(0);
  });
});

describe("queueing", () => {
  let owner: U, member: U, other: U;
  let org: string;
  let lead: string;
  let task: string;
  beforeAll(async () => {
    owner = await createUser("ne-q-owner");
    org = await createOrg(owner.id, "עסק התור");
    member = await addMember(org, owner.id, "member", "ne-q-member");
    other = await addMember(org, owner.id, "member", "ne-q-other");
    lead = await insertLead(owner.id, org, { full_name: "ליד לבדיקה", owner_id: member.id });
    task = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title) values ($1, 'משימה') returning id", [org])).id);
  });
  afterAll(async () => {
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', last_error = 'test', lease_id = null, locked_until = null, finished_at = now() where kind = 'notify.email' and status in ('queued', 'running')"),
    );
    await workerSeen(false);
  });

  it("queues nothing while no worker sends the kind", async () => {
    await workerSeen(false);
    await setKinds(member.id, org, ["lead_new", "mention", "assigned"]);
    const n = await notify(org, member.id, "lead_new", "lead", lead);
    expect(await jobFor(n)).toEqual([]);
  });

  it("off by default: a person without the switch gets no email", async () => {
    await workerSeen(true);
    const n = await notify(org, other.id, "lead_new", "lead", lead);
    expect(await jobFor(n)).toEqual([]);
  });

  it("queues ids only for the three kinds; assigned only for a task; never another kind", async () => {
    const n1 = await notify(org, member.id, "lead_new", "lead", lead);
    const jobs = await jobFor(n1);
    expect(jobs.length).toBe(1);
    expect(jobs[0].payload).toEqual({ notification_id: n1, user_id: member.id });
    expect((await jobFor(await notify(org, member.id, "mention", "lead", lead))).length).toBe(1);
    expect((await jobFor(await notify(org, member.id, "assigned", "task", task))).length).toBe(1);
    expect(await jobFor(await notify(org, member.id, "assigned", "lead", lead))).toEqual([]);
    expect(await jobFor(await notify(org, member.id, "follow", "lead", lead))).toEqual([]);
    expect(await jobFor(await notify(org, member.id, "lead_new", null, null))).toEqual([]);
  });

  it("only the switched kinds", async () => {
    await setKinds(member.id, org, ["mention"]);
    expect(await jobFor(await notify(org, member.id, "lead_new", "lead", lead))).toEqual([]);
    expect((await jobFor(await notify(org, member.id, "mention", "lead", lead))).length).toBe(1);
    await setKinds(member.id, org, ["lead_new", "mention", "assigned"]);
  });

  it("never a notice the person caused", async () => {
    expect(await jobFor(await notify(org, member.id, "mention", "lead", lead, member.id))).toEqual([]);
    expect((await jobFor(await notify(org, member.id, "mention", "lead", lead, owner.id))).length).toBe(1);
  });

  it("never for a suspended member, a closed business or one waiting for deletion", async () => {
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await jobFor(await notify(org, member.id, "mention", "lead", lead))).toEqual([]);
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect((await jobFor(await notify(org, member.id, "mention", "lead", lead))).length).toBe(1);
  });

  it("quiet hours (owner (843) ב): a mention or an assigned task waits for the window's end; a new lead goes at once", async () => {
    // a window around now in the business's zone
    await asAdmin(async (q) => {
      const from = await one<{ t: string }>(q, "select to_char((now() at time zone o.timezone) - interval '1 hour', 'HH24:MI') as t from public.organizations o where o.id = $1", [org]);
      const until = await one<{ t: string }>(q, "select to_char((now() at time zone o.timezone) + interval '2 hours', 'HH24:MI') as t from public.organizations o where o.id = $1", [org]);
      await q(
        "insert into public.notification_settings (user_id, muted, no_push, quiet_from, quiet_until) values ($1, '{}', '{}', $2::time, $3::time) on conflict (user_id) do update set quiet_from = excluded.quiet_from, quiet_until = excluded.quiet_until",
        [member.id, from.t, until.t],
      );
    });
    // held: a mention and an assigned task
    for (const [type, entityType, id] of [["mention", "lead", lead], ["assigned", "task", task]] as const) {
      const n = await notify(org, member.id, type, entityType, id);
      const jobs = await jobFor(n);
      expect(jobs.length, type).toBe(1);
      expect(jobs[0].next_run_at.getTime(), type).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
      // the composer, called inside the window, hands the job back uncounted for the window's end
      const { compose, job } = await claimAndCompose(n);
      expect(await compose(), type).toEqual({ waiting: "quiet_hours" });
      const back = await asAdmin(async (q) =>
        one<{ status: string; attempts: number; next_run_at: Date; lease_id: string | null }>(q, "select status, attempts, next_run_at, lease_id from app.jobs where id = $1", [job.id]),
      );
      expect(back.status, type).toBe("queued");
      expect(back.attempts, type).toBe(0);
      expect(back.lease_id, type).toBeNull();
      expect(back.next_run_at.getTime(), type).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
    }
    // at once: a new lead (= app.quiet_hours_exempt_kinds(), as the phone push)
    const exempt = await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.quiet_hours_exempt_kinds() as k")).k);
    expect(exempt).toContain("lead_new");
    const n = await notify(org, member.id, "lead_new", "lead", lead);
    const jobs = await jobFor(n);
    expect(jobs.length).toBe(1);
    expect(jobs[0].next_run_at.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    const { compose } = await claimAndCompose(n);
    expect(await compose()).toMatchObject({ kind: "lead_new", record_type: "lead" });
    await asAdmin((q) => q("update public.notification_settings set quiet_from = null, quiet_until = null where user_id = $1", [member.id]));
  });

  it("owner (844) א: a new lead is emailed only to its own owner; an unowned lead offered to take is never queued", async () => {
    const unowned = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, s.id, 'ללא אחראי', null from public.lead_statuses s where s.organization_id = $1 and s.is_default returning id", [org])).id,
    );
    // the notices app.intake_unowned_recipients would send: never an email
    expect(await jobFor(await notify(org, member.id, "lead_new", "lead", unowned))).toEqual([]);
    // a colleague's lead: no email
    const colleagues = await insertLead(owner.id, org, { full_name: "ליד של עמית", owner_id: other.id });
    expect(await jobFor(await notify(org, member.id, "lead_new", "lead", colleagues))).toEqual([]);
    // and such notices never use the caps
    expect(await asAdmin((q) => count(q, "select 1 from app.notify_email_sends x join public.notifications n on n.id = x.notification_id where n.entity_id = any ($1)", [[unowned, colleagues]]))).toBe(0);
  });

  it("a muted kind makes no notification, so no job", async () => {
    await asAdmin((q) =>
      q("insert into public.notification_settings (user_id, muted, no_push) values ($1, '{mention}', '{}') on conflict (user_id) do update set muted = excluded.muted", [member.id]),
    );
    const before = await asAdmin((q) => count(q, "select 1 from app.jobs where kind = 'notify.email' and payload ->> 'user_id' = $1", [member.id]));
    const rows = await asAdmin(async (q) =>
      (await q("insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) values ($1, $2, 'mention', 't', 'lead', $3) returning id", [org, member.id, lead])).rows,
    );
    expect(rows).toEqual([]);
    expect(await asAdmin((q) => count(q, "select 1 from app.jobs where kind = 'notify.email' and payload ->> 'user_id' = $1", [member.id]))).toBe(before);
    await asAdmin((q) => q("update public.notification_settings set muted = '{}' where user_id = $1", [member.id]));
  });

  it("never in a support session of the business", async () => {
    const support = await createUser("ne-q-support");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]));
    await asAdmin((q) => q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [org]));
    await asMfaUser(support.id, (q) => q("select public.platform_open_support($1)", [org]));
    expect(await asAdmin(async (q) => {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: support.id, role: "authenticated", aal: "aal2" })]);
      return (await one<{ s: boolean }>(q, "select app.support_session($1) as s", [org])).s;
    })).toBe(true);
    expect(await jobFor(await notify(org, member.id, "mention", "lead", lead, support.id, { aal: "aal2" }))).toEqual([]);
    await asAdmin((q) => q("update public.support_access_grants set revoked_at = now() where organization_id = $1", [org]));
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [support.id]));
  });

  it("caps: 50 a person in 24 hours (outside the hour)", async () => {
    const person = await addMember(org, owner.id, "member", "ne-q-day");
    const ids = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) select $1, $2, 'mention', 't', 'lead', $3 from generate_series(1, 50) returning id",
          [org, person.id, lead],
        )
      ).rows.map((r) => r.id),
    );
    // 50 sent between one and 24 hours ago (none in the last hour)
    await asAdmin((q) =>
      q("insert into app.notify_email_sends (notification_id, organization_id, user_id, kind, queued_at) select unnest($1::uuid[]), $2, $3, 'mention', now() - interval '2 hours'", [ids, org, person.id]),
    );
    await setKinds(person.id, org, ["mention"]);
    expect(await jobFor(await notify(org, person.id, "mention", "lead", lead))).toEqual([]);
    // one fewer: it passes
    await asAdmin((q) => q("update app.notify_email_sends set queued_at = now() - interval '25 hours' where notification_id = $1", [ids[0]]));
    expect((await jobFor(await notify(org, person.id, "mention", "lead", lead))).length).toBe(1);
  });

  it("caps: 500 a business in 24 hours", async () => {
    const bizOwner = await createUser("ne-q-biz-owner");
    const biz = await createOrg(bizOwner.id, "עסק המכסה");
    const filler = await addMember(biz, bizOwner.id, "member", "ne-q-biz-filler");
    const person = await addMember(biz, bizOwner.id, "member", "ne-q-biz-person");
    const bizLead = await insertLead(bizOwner.id, biz, { full_name: "ליד", owner_id: person.id });
    const ids = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) select $1, $2, 'mention', 't', 'lead', $3 from generate_series(1, 500) returning id",
          [biz, filler.id, bizLead],
        )
      ).rows.map((r) => r.id),
    );
    // 500 of the business sent between one and 24 hours ago, all to someone else
    await asAdmin((q) =>
      q("insert into app.notify_email_sends (notification_id, organization_id, user_id, kind, queued_at) select unnest($1::uuid[]), $2, $3, 'mention', now() - interval '2 hours'", [ids, biz, filler.id]),
    );
    await setKinds(person.id, biz, ["mention"]);
    expect(await jobFor(await notify(biz, person.id, "mention", "lead", bizLead))).toEqual([]);
    await asAdmin((q) => q("update app.notify_email_sends set queued_at = now() - interval '25 hours' where notification_id = $1", [ids[0]]));
    expect((await jobFor(await notify(biz, person.id, "mention", "lead", bizLead))).length).toBe(1);
  });

  it("caps: a person an hour (a transaction may lower it)", async () => {
    await setKinds(other.id, org, ["mention"]);
    const capped = await asAdmin(async (q) => {
      await q("select set_config('app.notify_email_per_person_hour', '1', true)");
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        ids.push(
          (await one<{ id: string }>(q, "insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id) values ($1, $2, 'mention', 't', 'lead', $3) returning id", [org, other.id, lead])).id,
        );
      }
      return count(q, "select 1 from app.jobs where kind = 'notify.email' and payload ->> 'notification_id' = any ($1)", [ids]);
    });
    expect(capped).toBe(1);
    // a transaction can never raise a cap
    const limits = await asAdmin(async (q) => {
      await q("select set_config('app.notify_email_per_person_hour', '1000', true)");
      return one<{ per_person_hour: number; per_person_day: number; per_business_day: number }>(q, "select * from app.notify_email_limits()");
    });
    expect(limits).toEqual({ per_person_hour: 10, per_person_day: 50, per_business_day: 500 });
  });
});

describe("the composer", () => {
  let owner: U, member: U, rep: U;
  let org: string, otherOrg: string;
  let lead: string, hiddenLead: string;
  beforeAll(async () => {
    owner = await createUser("ne-c-owner");
    org = await createOrg(owner.id, "עסק המיילים");
    member = await addMember(org, owner.id, "member", "ne-c-member");
    rep = await addMember(org, owner.id, "member", "ne-c-rep");
    lead = await insertLead(owner.id, org, { full_name: "דנה כהן", owner_id: member.id });
    hiddenLead = await insertLead(owner.id, org, { full_name: "ליד של אחר", owner_id: rep.id });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const other = await createUser("ne-c-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
    await setKinds(member.id, org, ["lead_new", "mention", "assigned"]);
    await workerSeen(true);
  });
  afterAll(async () => {
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', last_error = 'test', lease_id = null, locked_until = null, finished_at = now() where kind = 'notify.email' and status in ('queued', 'running')"),
    );
    await workerSeen(false);
  });

  // the caps are tested above: here the person's earlier emails are aged out of every window, so each case stands alone
  beforeEach(() => asAdmin((q) => q("update app.notify_email_sends set queued_at = now() - interval '2 days' where user_id = $1", [member.id])));

  it("answers only the listed fields", async () => {
    const n = await notify(org, member.id, "mention", "lead", lead);
    const { compose } = await claimAndCompose(n);
    const r = await compose();
    expect(Object.keys(r).sort()).toEqual(["business_name", "kind", "link_path", "record_name", "record_type", "to"]);
    // owner (849) ב: the record's name, never a phone, an email or a note
    expect(r).toEqual({
      to: member.email,
      business_name: "עסק המיילים",
      kind: "mention",
      record_type: "lead",
      record_name: "דנה כהן",
      link_path: `/o/${org}/leads/${lead}`,
    });
  });

  const setSensitive = (on: boolean) =>
    asAdmin((q) =>
      q(
        "insert into public.org_privacy_settings (organization_id, sensitive_mode) values ($1, $2) on conflict (organization_id) do update set sensitive_mode = excluded.sensitive_mode",
        [org, on],
      ),
    );

  it("owner (849) ב: no name while sensitive mode is on, judged at send time", async () => {
    await setSensitive(true);
    try {
      const n = await notify(org, member.id, "mention", "lead", lead);
      expect(await (await claimAndCompose(n)).compose()).toMatchObject({ kind: "mention", record_name: null, link_path: `/o/${org}/leads/${lead}` });
    } finally {
      await setSensitive(false);
    }
    // queued while off, switched on before the email's turn: no name
    const later = await notify(org, member.id, "mention", "lead", lead);
    await setSensitive(true);
    try {
      expect(await (await claimAndCompose(later)).compose()).toMatchObject({ record_name: null });
    } finally {
      await setSensitive(false);
    }
  });

  it("never a phone: a task title or a lead's name holding 7 or more digits answers no name", async () => {
    const task = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, owner_id) values ($1, 'להתקשר ל-050-1234567', $2) returning id", [org, member.id])).id,
    );
    expect(await (await claimAndCompose(await notify(org, member.id, "assigned", "task", task))).compose()).toMatchObject({ kind: "assigned", record_name: null });
    const phoneLead = await insertLead(owner.id, org, { full_name: "0501234567", owner_id: member.id });
    expect(await (await claimAndCompose(await notify(org, member.id, "lead_new", "lead", phoneLead))).compose()).toMatchObject({ kind: "lead_new", record_name: null });
    // the shared cases (= holdsPhone() in the app)
    const cases = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/notify-email-phones.json"), "utf8")) as { phone: string[]; not_phone: string[] };
    const judged = await asAdmin(async (q) =>
      (await q<{ t: string; p: boolean }>("select t, app.notify_email_has_phone(t) as p from unnest($1::text[]) t", [[...cases.phone, ...cases.not_phone]])).rows,
    );
    for (const r of judged) expect(r.p, JSON.stringify(r.t)).toBe(cases.phone.includes(r.t));
    expect(await asAdmin(async (q) => (await one<{ c: boolean }>(q, "select app.notify_email_has_phone(null) as c")).c)).toBe(false);
    // the cleaned name is judged too: a phone split by an invisible character the name rule turns into a space
    const split = await insertLead(owner.id, org, { full_name: `דנה 050${String.fromCharCode(0x200b)}1234567`, owner_id: member.id });
    expect(await (await claimAndCompose(await notify(org, member.id, "lead_new", "lead", split))).compose()).toMatchObject({ record_name: null });
  });

  it("an assigned task: its title and the tasks page", async () => {
    const task = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.tasks (organization_id, title, owner_id) values ($1, 'להתקשר לדנה כהן', $2) returning id", [org, member.id])).id,
    );
    const n = await notify(org, member.id, "assigned", "task", task);
    const r = await (await claimAndCompose(n)).compose();
    expect(r).toEqual({ to: member.email, business_name: "עסק המיילים", kind: "assigned", record_type: "task", record_name: "להתקשר לדנה כהן", link_path: `/o/${org}/tasks` });
  });

  it("a new lead taken by someone else before the email's turn is refused not_owner", async () => {
    const mine = await insertLead(owner.id, org, { full_name: "ליד שלי", owner_id: member.id });
    const n = await notify(org, member.id, "lead_new", "lead", mine);
    expect((await jobFor(n)).length).toBe(1);
    await asAdmin((q) => q("update public.leads set owner_id = $2 where id = $1", [mine, rep.id]));
    expect(await (await claimAndCompose(n)).compose()).toEqual({ refused: "not_owner" });
  });

  it("refuses a person no longer a member, and a closed business", async () => {
    const gone = await notify(org, member.id, "mention", "lead", lead);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await (await claimAndCompose(gone)).compose()).toEqual({ refused: "not_member" });
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));

    const closed = await notify(org, member.id, "mention", "lead", lead);
    const was = await asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [org])).s);
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
    try {
      expect(await (await claimAndCompose(closed)).compose()).toEqual({ refused: "business_closed" });
    } finally {
      await asAdmin((q) => q("update public.organizations set status = $2::public.org_status where id = $1", [org, was]));
    }
  });

  it("quiet hours set after the job was queued: the job waits uncounted, then sends after the window", async () => {
    const n = await notify(org, member.id, "mention", "lead", lead);
    const queued = (await jobFor(n))[0];
    expect(queued.next_run_at.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    // a window around now, set after the job was queued
    await asAdmin(async (q) => {
      const from = await one<{ t: string }>(q, "select to_char((now() at time zone o.timezone) - interval '1 hour', 'HH24:MI') as t from public.organizations o where o.id = $1", [org]);
      const until = await one<{ t: string }>(q, "select to_char((now() at time zone o.timezone) + interval '2 hours', 'HH24:MI') as t from public.organizations o where o.id = $1", [org]);
      await q(
        "insert into public.notification_settings (user_id, muted, no_push, quiet_from, quiet_until) values ($1, '{}', '{}', $2::time, $3::time) on conflict (user_id) do update set quiet_from = excluded.quiet_from, quiet_until = excluded.quiet_until",
        [member.id, from.t, until.t],
      );
    });
    const first = await claimAndCompose(n);
    expect(await first.compose()).toEqual({ waiting: "quiet_hours" });
    const back = await asAdmin(async (q) => one<{ status: string; attempts: number; next_run_at: Date }>(q, "select status, attempts, next_run_at from app.jobs where id = $1", [first.job.id]));
    expect(back).toMatchObject({ status: "queued", attempts: 0 });
    expect(back.next_run_at.getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
    // the window is over: the same job sends
    await asAdmin((q) => q("update public.notification_settings set quiet_from = null, quiet_until = null where user_id = $1", [member.id]));
    const second = await claimAndCompose(n);
    expect(second.job.id).toBe(first.job.id);
    expect(await second.compose()).toMatchObject({ kind: "mention", to: member.email });
  });

  it("a wrong lease is stale", async () => {
    const n = await notify(org, member.id, "lead_new", "lead", lead);
    const { compose } = await claimAndCompose(n);
    expect(await compose(randomUUID())).toEqual({ refused: "stale" });
  });

  it("refuses a notification already read, a switch turned off, a record gone or one the person cannot read", async () => {
    const read = await notify(org, member.id, "mention", "lead", lead);
    await asAdmin((q) => q("update public.notifications set read_at = now() where id = $1", [read]));
    expect(await (await claimAndCompose(read)).compose()).toEqual({ refused: "read" });

    const off = await notify(org, member.id, "lead_new", "lead", lead);
    await setKinds(member.id, org, ["mention", "assigned"]);
    expect(await (await claimAndCompose(off)).compose()).toEqual({ refused: "switch_off" });
    await setKinds(member.id, org, ["lead_new", "mention", "assigned"]);

    const hidden = await notify(org, member.id, "mention", "lead", hiddenLead);
    expect(await (await claimAndCompose(hidden)).compose()).toEqual({ refused: "cannot_read" });

    const gone = await notify(org, member.id, "mention", "lead", lead);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    expect(await (await claimAndCompose(gone)).compose()).toEqual({ refused: "record_gone" });
    await asAdmin((q) => q("update public.leads set deleted_at = null where id = $1", [lead]));
  });

  it("no cross-business access: a job whose queued row is of another business is refused", async () => {
    const n = await notify(org, member.id, "mention", "lead", lead);
    const job = (await jobFor(n))[0];
    // move the job to another business: the queued row no longer matches
    await asAdmin((q) => q("update app.jobs set organization_id = $2 where id = $1", [job.id, otherOrg]));
    const { compose } = await claimAndCompose(n);
    expect(await compose()).toEqual({ refused: "invalid" });
  });

  it("never granted to a person", async () => {
    const n = await notify(org, member.id, "mention", "lead", lead);
    const job = (await jobFor(n))[0];
    expect((await pgError(asUser(member.id, (q) => q("select public.notify_email_compose($1, $2)", [job.id, randomUUID()]))))).toMatchObject({ code: "42501" });
    const grants = await asAdmin(async (q) =>
      (await q<{ g: string }>("select grantee as g from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'notify_email_compose' order by 1")).rows.map((r) => r.g),
    );
    expect(grants).not.toContain("authenticated");
    expect(grants).not.toContain("anon");
    expect(grants).toContain("service_role");
  });
});
