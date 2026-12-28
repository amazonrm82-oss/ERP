import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AUTO_REPLY_DEFAULT_TEXT, AUTO_REPLY_DEFAULT_TEXT_EN, autoReplyMessage } from "../../src/features/whatsapp/auto-reply";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;
const ALL_DAY = JSON.stringify(
  Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "00:00", end: "23:59" }]])),
);

/**
 * WA-07 (owner (1025) א): the automatic WhatsApp reply outside working hours (free text inside the customer's window, once a
 * conversation a business day, off by default) and its short routing menu (a digit assigns the conversation or the record's
 * team). Settings on org_message_settings, owners and admins only; nothing crosses businesses.
 */
describe("WhatsApp automatic out-of-hours reply (WA-07)", () => {
  let owner: U, admin: U, member: U, outsider: U;
  let org: string, otherOrg: string, team: string;
  let number: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  const phone = () => `9726${String(50000000 + next()).slice(-8)}`;
  let savedPrices: Answer[] = [];

  const inbound = (num: string, messages: unknown[]) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [num, JSON.stringify(messages)])).rows[0].r);
  const text = (from: string, body: string) => ({ id: `wamid.AR${next()}=`, from, type: "text", body });
  const settings = (who: U, o: string, set: string, params: unknown[] = []) =>
    asUser(who.id, async (q) => {
      const done = await q(`update public.org_message_settings set ${set} where organization_id = $1`, [o, ...params]);
      if (done.rowCount === 0) {
        await q("insert into public.org_message_settings (organization_id) values ($1)", [o]);
        await q(`update public.org_message_settings set ${set} where organization_id = $1`, [o, ...params]);
      }
    });
  const hours = (o: string, workingHours: string | null) =>
    asAdmin((q) =>
      q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, working_hours)
         values ($1, '{}', false, false, $2::jsonb)
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false,
                                                     working_hours = excluded.working_hours`,
        [o, workingHours],
      ),
    );
  const autoJobs = (lead: string) =>
    asAdmin(async (q) =>
      (
        await q<{ job_id: string; body: string; kind: string; category: string; automatic: string; sent_by: string | null }>(
          "select job_id, body, kind, category, automatic, sent_by from app.whatsapp_sends where lead_id = $1 and automatic = 'auto_reply' order by created_at",
          [lead],
        )
      ).rows,
    );
  const claim = async (jobId: string): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).rows[0].r);
  const finish = (job: Claimed, providerId: string) =>
    asService((q) => q("select public.finish_job($1, $2, true, null, false, true, 'whatsapp_cloud', $3, null)", [job.id, job.lease, providerId]));

  beforeAll(async () => {
    owner = await createUser("war-owner");
    org = await createOrg(owner.id, "עסק התשובה");
    admin = await addMember(org, owner.id, "admin", "war-admin");
    member = await addMember(org, owner.id, "member", "war-member");
    outsider = await createUser("war-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    number = String(300000000000 + next());
    const id = await asUser(owner.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, number],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, envelope(`VG9rZW4${org.slice(0, 4)}`)]);
      return made;
    });
    team = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).rows[0].id);
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [id]);
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      await q(
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('service', 10, 10)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
      await q("select app.whatsapp_balance_move($1, 'grant', 1000, null, null, null, null)", [org]);
    });
    // a worker with a WhatsApp provider asked for the channel (claim_jobs stamps it)
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    await hours(org, "{}");
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
    });
  });

  it("the message equals autoReplyMessage() (the text, the default, the menu)", async () => {
    const cases: [string | null, { label: string; team_id?: string }[]][] = [
      [null, []],
      ["  שלום, נחזור מחר.  ", []],
      ["שורה\nשנייה", [{ label: " מכירות ", team_id: "x" }, { label: "שירות", team_id: "y" }]],
      ["", [{ label: "א", team_id: "x" }]],
    ];
    for (const [t, menu] of cases) {
      const sql = await asAdmin(async (q) => (await q<{ m: string }>("select app.whatsapp_auto_reply_message($1, $2::jsonb) as m", [t, JSON.stringify(menu)])).rows[0].m);
      expect(sql).toBe(autoReplyMessage(t, menu));
      for (const locale of ["he", "en"] as const) {
        const byLocale = await asAdmin(async (q) =>
          (await q<{ m: string }>("select app.whatsapp_auto_reply_message($1, $2::jsonb, $3) as m", [t, JSON.stringify(menu), locale])).rows[0].m,
        );
        expect(byLocale, locale).toBe(autoReplyMessage(t, menu, locale));
      }
    }
    expect(await asAdmin(async (q) => (await q<{ t: string }>("select app.whatsapp_auto_reply_default() as t")).rows[0].t)).toBe(AUTO_REPLY_DEFAULT_TEXT);
    expect(await asAdmin(async (q) => (await q<{ t: string }>("select app.whatsapp_auto_reply_default('en') as t")).rows[0].t)).toBe(AUTO_REPLY_DEFAULT_TEXT_EN);
    // a business-typed text stays as typed; the menu's framing follows the language
    expect(autoReplyMessage("שלום", [{ label: "מכירות" }], "en")).toBe("שלום\n\nTo choose a topic, reply with a number:\n1. מכירות");
  });

  it("settings: owners and admins only, off by default, the text, the menu and the service rule judged; never across businesses", async () => {
    await settings(owner, org, "skip_rest_days = true");
    expect(await asUser(member.id, async (q) => (await q<Answer>("select whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu from public.org_message_settings where organization_id = $1", [org])).rows[0])).toEqual({
      whatsapp_auto_reply: false,
      whatsapp_auto_reply_text: null,
      whatsapp_auto_reply_menu: [],
    });
    // a member's update changes nothing (RLS); an outsider sees nothing and changes nothing
    expect(await asUser(member.id, async (q) => (await q("update public.org_message_settings set whatsapp_auto_reply = true where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.org_message_settings where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(outsider.id, async (q) => (await q("update public.org_message_settings set whatsapp_auto_reply = true where organization_id = $1", [org])).rowCount)).toBe(0);
    // the text: no merge field, no control character, no outside link
    expect(await pgError(settings(admin, org, "whatsapp_auto_reply_text = $2", ["שלום {שם פרטי}"]))).toMatchObject({ hint: "whatsapp_auto_reply:text" });
    expect(await pgError(settings(admin, org, "whatsapp_auto_reply_text = $2", ["שלום\u0007"]))).toMatchObject({ hint: "whatsapp_auto_reply:text" });
    expect(await pgError(settings(admin, org, "whatsapp_auto_reply_text = $2", ["פרטים ב-https://evil.example.com"]))).toMatchObject({
      hint: "whatsapp_auto_reply:rule",
      detail: "external_link",
    });
    expect(await pgError(settings(admin, org, "whatsapp_auto_reply_text = $2", ["א".repeat(1001)]))).toMatchObject({ hint: "whatsapp_auto_reply:text" });
    // the menu: at most 5, a label, exactly one of a team of the business or an active member who is not a viewer
    const viewer = await addMember(org, owner.id, "viewer", "war-viewer");
    const foreignTeam = await asUser(outsider.id, async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'זר') returning id", [otherOrg])).rows[0].id);
    for (const menu of [
      [{ label: "א", team_id: team, user_id: admin.id }],
      [{ label: "", team_id: team }],
      [{ label: "א".repeat(41), team_id: team }],
      [{ label: "א", team_id: foreignTeam }],
      [{ label: "א", user_id: viewer.id }],
      [{ label: "א", user_id: outsider.id }],
      [{ label: "א", team_id: team, extra: 1 }],
      Array.from({ length: 6 }, () => ({ label: "א", team_id: team })),
    ]) {
      expect(await pgError(settings(admin, org, "whatsapp_auto_reply_menu = $2::jsonb", [JSON.stringify(menu)])), JSON.stringify(menu)).toMatchObject({
        hint: expect.stringMatching(/^whatsapp_auto_reply:menu$/),
      });
    }
    // without the key nothing is switched on or changed; switching off stays
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"whatsapp_inbox": false}' where organization_id = $1`, [org]));
    expect(await pgError(settings(owner, org, "whatsapp_auto_reply = true"))).toMatchObject({ hint: "feature:whatsapp_inbox" });
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    await settings(
      owner,
      org,
      "whatsapp_auto_reply = true, whatsapp_auto_reply_text = $2, whatsapp_auto_reply_menu = $3::jsonb",
      ["  סגור עכשיו, נחזור בבוקר.  ", JSON.stringify([{ label: "מכירות", user_id: admin.id }, { label: "צוות", team_id: team }])],
    );
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"whatsapp_inbox": false}' where organization_id = $1`, [org]));
    await settings(owner, org, "whatsapp_auto_reply = false");
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    await settings(owner, org, "whatsapp_auto_reply = true");
    expect(await asUser(member.id, async (q) => (await q<Answer>("select whatsapp_auto_reply_text from public.org_message_settings where organization_id = $1", [org])).rows[0])).toEqual({
      whatsapp_auto_reply_text: "סגור עכשיו, נחזור בבוקר.",
    });
    // audited
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and entity_type = 'org_message_settings' and changes ? 'whatsapp_auto_reply'", [org]))).toBeGreaterThan(0);
  });

  it("out of hours: one free-text reply a record and business day, sent by the composer at once and charged as service", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    expect(await inbound(number, [text(from, "שלום, אפשר פרטים?")])).toMatchObject({ received: 1 });
    const rows = await autoJobs(lead);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "text", category: "service", automatic: "auto_reply", sent_by: null });
    expect(rows[0].body).toBe(autoReplyMessage("סגור עכשיו, נחזור בבוקר.", [{ label: "מכירות" }, { label: "צוות" }]));
    // the payload is ids only
    const payload = await asAdmin(async (q) => (await q<{ p: Answer }>("select payload as p from app.jobs where id = $1", [rows[0].job_id])).rows[0].p);
    expect(payload).toEqual({ channel: "whatsapp", message_type: "requested_document", lead_id: lead });
    // free text is exempt from the sending hours
    expect(await asAdmin(async (q) => (await q<{ e: boolean }>("select app.whatsapp_reply_exempt($1) as e", [rows[0].job_id])).rows[0].e)).toBe(true);
    // a second message the same day: nothing more
    expect(await inbound(number, [text(from, "עוד שאלה")])).toMatchObject({ received: 1 });
    expect(await autoJobs(lead)).toHaveLength(1);
    // the composer sends it as free text and charges the service price
    const before = await asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b));
    const job = await claim(rows[0].job_id);
    const answer = await compose(job);
    expect(answer).toMatchObject({ kind: "text", text: rows[0].body, to: `+${from}` });
    const after = await asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b));
    expect(before - after).toBe(10);
    await finish(job, `wamid.SENT${next()}`);
  });

  it("the composer refuses a reply whose switch went off or whose tracking row is not its own", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [text(from, "היי")]);
    const [row] = await autoJobs(lead);
    await settings(owner, org, "whatsapp_auto_reply = false");
    expect(await compose(await claim(row.job_id))).toEqual({ refused: "auto_reply_off" });
    await settings(owner, org, "whatsapp_auto_reply = true");
    const from2 = phone();
    const lead2 = await insertLead(member.id, org, { phone: `+${from2}`, owner_id: member.id });
    await inbound(number, [text(from2, "היי")]);
    const [row2] = await autoJobs(lead2);
    await asAdmin((q) => q("update app.whatsapp_auto_replies set job_id = gen_random_uuid() where job_id = $1", [row2.job_id]));
    expect(await compose(await claim(row2.job_id))).toEqual({ refused: "auto_reply_changed" });
  });

  it("nothing in working hours, while paused, switched off, for an opt-out reply, or without a wallet price", async () => {
    // working hours cover now
    await hours(org, ALL_DAY);
    const a = phone();
    const leadA = await insertLead(member.id, org, { phone: `+${a}`, owner_id: member.id });
    await inbound(number, [text(a, "שלום")]);
    expect(await autoJobs(leadA)).toHaveLength(0);
    // no hours set and not a rest day = in hours
    await hours(org, null);
    await inbound(number, [text(a, "שלום שוב")]);
    expect(await autoJobs(leadA)).toHaveLength(0);
    await hours(org, "{}");
    // HEB-09 pause
    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set paused = true, reason = 'בדיקה'", [org]));
    const b = phone();
    const leadB = await insertLead(member.id, org, { phone: `+${b}`, owner_id: member.id });
    await inbound(number, [text(b, "שלום")]);
    expect(await autoJobs(leadB)).toHaveLength(0);
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    // an opt-out reply gets nothing
    const c = phone();
    const leadC = await insertLead(member.id, org, { phone: `+${c}`, owner_id: member.id });
    await inbound(number, [text(c, "הסר")]);
    expect(await autoJobs(leadC)).toHaveLength(0);
    // switched off
    await settings(owner, org, "whatsapp_auto_reply = false");
    const d = phone();
    const leadD = await insertLead(member.id, org, { phone: `+${d}`, owner_id: member.id });
    await inbound(number, [text(d, "שלום")]);
    expect(await autoJobs(leadD)).toHaveLength(0);
    await settings(owner, org, "whatsapp_auto_reply = true");
    // a reaction is not a content message
    await inbound(number, [{ id: `wamid.R${next()}=`, from: d, type: "reaction", body: null }]);
    expect(await autoJobs(leadD)).toHaveLength(0);
    // no service price: nothing queued (the day's reply is not used up)
    await asAdmin((q) => q("update app.whatsapp_prices set price_agorot = null where category = 'service'"));
    await inbound(number, [text(d, "שוב")]);
    expect(await autoJobs(leadD)).toHaveLength(0);
    await asAdmin((q) => q("update app.whatsapp_prices set price_agorot = 10 where category = 'service'"));
    await inbound(number, [text(d, "ועוד")]);
    expect(await autoJobs(leadD)).toHaveLength(1);
  });

  it("the menu: a digit to a sent reply assigns the conversation or the record's team, once; anything else is ignored", async () => {
    const send = async () => {
      const from = phone();
      const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
      await inbound(number, [text(from, "שלום")]);
      const [row] = await autoJobs(lead);
      const job = await claim(row.job_id);
      expect(await compose(job)).toMatchObject({ kind: "text" });
      return { from, lead, job };
    };
    const assignee = (lead: string) =>
      asAdmin(async (q) => (await q<{ a: string | null }>("select assigned_to as a from public.conversation_states where lead_id = $1", [lead])).rows[0]?.a ?? null);
    // a digit before the reply was sent is an ordinary message
    const early = await send();
    await inbound(number, [text(early.from, "1")]);
    expect(await assignee(early.lead)).toBeNull();
    await finish(early.job, `wamid.S${next()}`);
    // invalid input and a number with no option are ignored
    await inbound(number, [text(early.from, "שלום 1")]);
    await inbound(number, [text(early.from, "4")]);
    expect(await assignee(early.lead)).toBeNull();
    // "1." takes the person option: the conversation's assignee, with MSG-07's bell notice
    await inbound(number, [text(early.from, " 1. ")]);
    expect(await assignee(early.lead)).toBe(admin.id);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and type = 'conversation_assigned' and entity_id = $2", [admin.id, early.lead]))).toBe(1);
    // once: a second digit changes nothing
    await inbound(number, [text(early.from, "2")]);
    expect(await asAdmin(async (q) => (await q<{ t: string | null }>("select team_id as t from public.leads where id = $1", [early.lead])).rows[0].t)).toBeNull();
    // the team option puts the team on the lead, as the server
    const second = await send();
    await finish(second.job, `wamid.S${next()}`);
    await inbound(number, [text(second.from, "2")]);
    expect(await asAdmin(async (q) => (await q<{ t: string | null }>("select team_id as t from public.leads where id = $1", [second.lead])).rows[0].t)).toBe(team);
    expect(await assignee(second.lead)).toBeNull();
    // a reply over 24 hours old takes no choice
    const third = await send();
    await finish(third.job, `wamid.S${next()}`);
    await asAdmin((q) => q("update app.whatsapp_auto_replies set created_at = now() - interval '25 hours' where job_id = $1", [third.job.id]));
    await inbound(number, [text(third.from, "1")]);
    expect(await assignee(third.lead)).toBeNull();
  });

  // a reply sent to a new lead (claimed, composed and finished as sent); the lead's fields as given
  const sentReply = async (fields: Record<string, unknown> = {}) => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id, ...fields });
    await inbound(number, [text(from, "שלום")]);
    const [row] = await autoJobs(lead);
    expect(row, "queued").toBeDefined();
    const job = await claim(row.job_id);
    expect(await compose(job)).toMatchObject({ kind: "text" });
    await finish(job, `wamid.S${next()}`);
    return { from, lead, body: row.body };
  };
  const leadTeam = (lead: string) =>
    asAdmin(async (q) => (await q<{ t: string | null }>("select team_id as t from public.leads where id = $1", [lead])).rows[0].t);
  const leadAssignee = (lead: string) =>
    asAdmin(async (q) => (await q<{ a: string | null }>("select assigned_to as a from public.conversation_states where lead_id = $1", [lead])).rows[0]?.a ?? null);
  const chosen = (lead: string) =>
    asAdmin(async (q) => (await q<{ c: number | null }>("select chosen as c from app.whatsapp_auto_replies where lead_id = $1", [lead])).rows[0]?.c ?? null);

  it("review 1: a digit takes nothing while the switch is off, the business is read-only or waiting for deletion", async () => {
    const off = await sentReply();
    await settings(owner, org, "whatsapp_auto_reply = false");
    await inbound(number, [text(off.from, "1")]);
    expect(await leadAssignee(off.lead)).toBeNull();
    expect(await chosen(off.lead)).toBeNull();
    await settings(owner, org, "whatsapp_auto_reply = true");

    const readOnly = await sentReply();
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    await inbound(number, [text(readOnly.from, "1")]);
    expect(await leadAssignee(readOnly.lead)).toBeNull();
    expect(await chosen(readOnly.lead)).toBeNull();
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));

    const waiting = await sentReply();
    await asAdmin((q) =>
      q(
        `insert into app.org_deletions (organization_id, requested_by, requested_at, confirmed_at, scheduled_for)
         values ($1, $2, now(), now(), now() + interval '30 days')`,
        [org, owner.id],
      ),
    );
    await inbound(number, [text(waiting.from, "1")]);
    expect(await leadAssignee(waiting.lead)).toBeNull();
    expect(await chosen(waiting.lead)).toBeNull();
    await asAdmin((q) => q("update app.org_deletions set cancelled_at = now() where organization_id = $1 and cancelled_at is null", [org]));
    // back to normal: the same digit is taken now
    await inbound(number, [text(waiting.from, "1")]);
    expect(await leadAssignee(waiting.lead)).toBe(admin.id);
  });

  it("review 2 and 3: a team only on a record with no team; nothing applied = the choice is not taken", async () => {
    // a record that already has a team keeps it; the choice stays open, so the person option still works
    const otherTeam = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות') returning id", [org])).rows[0].id);
    const teamed = await sentReply({ team_id: otherTeam });
    await inbound(number, [text(teamed.from, "2")]);
    expect(await leadTeam(teamed.lead)).toBe(otherTeam);
    expect(await chosen(teamed.lead)).toBeNull();
    await inbound(number, [text(teamed.from, "1")]);
    expect(await leadAssignee(teamed.lead)).toBe(admin.id);
    expect(await chosen(teamed.lead)).toBe(1);

    // a member who no longer qualifies: nothing applied, not taken; the team option then still works
    const extra = await addMember(org, owner.id, "member", "war-extra");
    const tempTeam = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'זמני') returning id", [org])).rows[0].id);
    await settings(owner, org, "whatsapp_auto_reply_menu = $2::jsonb", [JSON.stringify([{ label: "נציג", user_id: extra.id }, { label: "זמני", team_id: tempTeam }])]);
    const gone = await sentReply();
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, extra.id]));
    await inbound(number, [text(gone.from, "1")]);
    expect(await leadAssignee(gone.lead)).toBeNull();
    expect(await chosen(gone.lead)).toBeNull();
    // a team removed after the reply: nothing applied, not taken
    await asUser(owner.id, (q) => q("delete from public.teams where id = $1", [tempTeam]));
    await inbound(number, [text(gone.from, "2")]);
    expect(await leadTeam(gone.lead)).toBeNull();
    expect(await chosen(gone.lead)).toBeNull();

    // a binned record takes nothing
    await settings(owner, org, "whatsapp_auto_reply_menu = $2::jsonb", [JSON.stringify([{ label: "מכירות", user_id: admin.id }, { label: "צוות", team_id: team }])]);
    // (an inbound message never lands on a binned lead, so the route is asked directly about the lead's own message)
    const binned = await sentReply();
    const routeDigit = (lead: string) =>
      asAdmin(async (q) => {
        const wm = (
          await q<{ id: string }>("select id from public.whatsapp_messages where lead_id = $1 and direction = 'inbound' order by occurred_at limit 1", [lead])
        ).rows[0].id;
        await q("update public.whatsapp_messages set body = '2' where id = $1", [wm]);
        return (await q<{ r: boolean }>("select app.whatsapp_auto_reply_route($1, $2) as r", [org, wm])).rows[0].r;
      });
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [binned.lead]));
    expect(await routeDigit(binned.lead)).toBe(false);
    expect(await leadTeam(binned.lead)).toBeNull();
    expect(await chosen(binned.lead)).toBeNull();
    await asAdmin((q) => q("update public.leads set deleted_at = null where id = $1", [binned.lead]));
    expect(await routeDigit(binned.lead)).toBe(true);
    expect(await leadTeam(binned.lead)).toBe(team);
  });

  it("HEB-07: an English customer gets the English default and menu framing; a typed text is sent as typed", async () => {
    await settings(owner, org, "whatsapp_auto_reply_text = null");
    const en = await sentReply({ preferred_locale: "en" });
    expect(en.body).toBe(autoReplyMessage(null, [{ label: "מכירות" }, { label: "צוות" }], "en"));
    expect(en.body.startsWith(AUTO_REPLY_DEFAULT_TEXT_EN)).toBe(true);
    const he = await sentReply();
    expect(he.body).toBe(autoReplyMessage(null, [{ label: "מכירות" }, { label: "צוות" }], "he"));
    await settings(owner, org, "whatsapp_auto_reply_text = $2", ["סגור עכשיו, נחזור בבוקר."]);
    const typed = await sentReply({ preferred_locale: "en" });
    expect(typed.body).toBe(autoReplyMessage("סגור עכשיו, נחזור בבוקר.", [{ label: "מכירות" }, { label: "צוות" }], "en"));
  });

  it("owner (1039) ב: the automatic reply is not an answer; the inbox keeps the customer's message as the last one", async () => {
    const state = (lead: string) =>
      asAdmin(async (q) =>
        (
          await q<{ last_direction: string; last_message_at: Date; last_inbound_at: Date; status: string }>(
            "select last_direction, last_message_at, last_inbound_at, status from public.conversation_states where lead_id = $1",
            [lead],
          )
        ).rows[0],
      );
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [text(from, "שלום, יש מישהו?")]);
    const inboundState = await state(lead);
    expect(inboundState).toMatchObject({ last_direction: "inbound", status: "open" });
    // a person closed it at night before the reply went out: the reply neither marks it answered nor reopens it
    await asAdmin((q) => q("update public.conversation_states set status = 'closed' where lead_id = $1", [lead]));
    const [row] = await autoJobs(lead);
    const job = await claim(row.job_id);
    expect(await compose(job)).toMatchObject({ kind: "text" });
    await finish(job, `wamid.S${next()}`);
    // the message is kept and shows in the thread
    expect(await asAdmin((q) => count(q, "select 1 from public.messages where job_id = $1 and direction = 'outbound' and lead_id = $2", [row.job_id, lead]))).toBe(1);
    // the reply's text reaches the thread and the send row's copy is emptied (021947's shape check had kept both from happening)
    expect(
      await asAdmin(async (q) =>
        (await q<{ body: string }>("select w.body from public.whatsapp_messages w join public.messages m on m.id = w.message_id where m.job_id = $1", [row.job_id])).rows,
      ),
    ).toEqual([{ body: row.body }]);
    expect(await asAdmin((q) => count(q, "select 1 from app.whatsapp_sends where job_id = $1 and body is null and recorded_at is not null", [row.job_id]))).toBe(1);
    // an unsent automatic reply always keeps its text: emptying it without recorded_at is refused
    const [other] = await autoJobs(await (async () => {
      const f = phone();
      const l = await insertLead(member.id, org, { phone: `+${f}`, owner_id: member.id });
      await inbound(number, [text(f, "שלום")]);
      return l;
    })());
    expect((await pgError(asAdmin((q) => q("update app.whatsapp_sends set body = null where job_id = $1", [other.job_id])))).code).toBe("23514");
    const afterReply = await state(lead);
    expect(afterReply.last_direction).toBe("inbound");
    expect(afterReply.last_message_at.getTime()).toBe(inboundState.last_message_at.getTime());
    expect(afterReply.last_message_at.getTime()).toBe(afterReply.last_inbound_at.getTime());
    expect(afterReply.status).toBe("closed");
    // the next customer message opens it again; the reply still does not count
    await inbound(number, [text(from, "עדיין מחכה")]);
    expect(await state(lead)).toMatchObject({ last_direction: "inbound", status: "open" });
    // a person's reply (any outbound message that is not the automatic reply) still updates it
    await asAdmin((q) => q("update public.conversation_states set status = 'closed' where lead_id = $1", [lead]));
    await asAdmin((q) =>
      q("insert into public.messages (organization_id, lead_id, channel, direction, status, occurred_at) values ($1, $2, 'whatsapp', 'outbound', 'sent', now() + interval '1 second')", [
        org,
        lead,
      ]),
    );
    const afterPerson = await state(lead);
    expect(afterPerson).toMatchObject({ last_direction: "outbound", status: "open" });
    expect(afterPerson.last_message_at.getTime()).toBeGreaterThan(afterPerson.last_inbound_at.getTime());
    // the rule the trigger asks
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.messages_conversation_auto_reply($1) as r", [row.job_id])).rows[0].r)).toBe(true);
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.messages_conversation_auto_reply(gen_random_uuid()) as r")).rows[0].r)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.messages_conversation_auto_reply(null) as r")).rows[0].r)).toBe(false);
  });

  it("the tracking table is the server's", async () => {
    for (const who of [owner, outsider]) {
      expect((await pgError(asUser(who.id, (q) => q("select 1 from app.whatsapp_auto_replies")))).code).toBe("42501");
    }
  });
});
