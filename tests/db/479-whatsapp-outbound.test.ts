import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fillCloudTemplate } from "../../src/features/whatsapp/cloud/templates";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

// md5 of the worker's composer and the helpers it calls, as reviewed (body, security definer, settings and arguments: test
// 352's shape). A change fails here until it gets a fresh independent review; then update the md5.
const REVIEWED_MD5: Record<string, string> = {
  // PKG-03 on WhatsApp (owner (773) ג, _punch_card_whatsapp.sql): an automatic punch card send judged as PKG-03's sender;
  // reviewed 15 December 2026 (independent review and delta review of 021500)
  // RVW-212 (c) (_review_1217.sql, was 2207debd…): 021500's body; charged_at is stamped now when the charge is taken
  // again after a give-back (refunded_at set), else kept; no other line changed. Reviewed 17 December 2026: an independent
  // review of 021525 (the charged_at line only; applied and md5 checked 17 December 2026).
  // (821) א (_whatsapp_automatic.sql, was 3a80f073…): 021525's body plus the meeting, collection and automation branches of the
  // template path (each judged as its own sender, values filled again) and the sender-check comment; reviewed 25 December 2026 (021637's independent review and two delta reviews)
  // owner (881)-(884) ב (_whatsapp_automatic_answers.sql, was 10e17354…): 021637's body plus the automation branch's type
  // ('requested_document' or 'collection' on a utility template, collection's keys), its values through the step's fields
  // (app.whatsapp_automation_field_values), a button template refused on any send but a meeting message, and the meeting
  // link minted last through public.meeting_reminder_link (button_url_suffix; link_refused gives the count and charge back);
  // reviewed 25 December 2026 (021644's independent review and three delta reviews). Owner (896) ב (was 28a24d9e…): a collection message is refused no_open_debt, with one system line,
  // while app.whatsapp_collection_has_debt is false at send time. Review of (896) (was 2894544c…): no system line at send time,
  // the failed message row is the one timeline entry; reviewed 25 December 2026 (021644's independent review and three delta reviews)
  // review 6 of WA-07 (_campaign_ab_wallet_review.sql, was 03f23c70…): a campaign's or a sequence's send row is charged only while the
  // wallet stays at 0 or above (app.whatsapp_marketing_floor_room), else it waits for the balance; one hunk, rechecked by a
  // diff of the bodies; test 587.
  // WA-07 (1025) א (_whatsapp_auto_reply.sql, was ba2c3a4c…): 021923's body plus one block in the free-text path: an automatic
  // send row must be 'auto_reply' (else unsupported), its tracking row must still name this job (auto_reply_changed) and the
  // business's switch must be on (auto_reply_off); test 609; reviewed 29 December 2026 (batch six's independent review and delta reviews)
  "whatsapp_job_compose(uuid,uuid)": "7d522150c49a116aea78e5a44333664b",
  "app.whatsapp_usage_give_back(uuid)": "230024e48008728d3aae95e014d77574",
  "app.whatsapp_send_connection(uuid)": "31d746cd53722788d992696779992437",
  "app.whatsapp_window_until(uuid,uuid,uuid)": "e5ae0e1e92ff83720cf3fb79c9351a4a",
  // review (6): every new function of the migration
  // (821) א review (1) (_whatsapp_automatic.sql, was 19a4a476…): 021498's body; only the hourly count line reads
  // app.whatsapp_sent_last_hour (the card's sends and the person's button-pressed automation sends, every business);
  // reviewed 25 December 2026 (021637's independent review and two delta reviews)
  // owner (884) ב (_whatsapp_automatic_answers.sql, was 8fcaee1c…): 021637's body plus the refusal of a template with the
  // meeting link button (hint whatsapp_send:template_button); reviewed 25 December 2026 (021644's independent review and three delta reviews)
  "app.whatsapp_send_enqueue(uuid,text,uuid,text,uuid,text[])": "fd39cf38f9bf4bf302bc3a79846c985b",
  "whatsapp_send(uuid,text,uuid,text,uuid,text[])": "0bcd1df18c6a7081e9893ec40b170671",
  "whatsapp_template_submit(uuid,uuid)": "e0d33f78cf91c4d728fe7f471fb575bc",
  "app.whatsapp_template_decide(uuid,uuid,text,text,text)": "b76adf7d03fb11196c66631a348193ce",
  "app.whatsapp_templates_fake()": "9fb6882e5589daab67f2421ffb3e4234",
  "app.whatsapp_sends_sweep(integer)": "a60053826a20f29d7d7f5a1b4f601859",
  "app.messages_whatsapp_outbound_text()": "fadf835ef9c8ae17e9d9089790f9fc82",
  "app.messages_whatsapp_failed_refund()": "688c0a1704bf3c73226d6659177752a7",
  "app.messages_whatsapp_failed_refund_batch()": "e961b67643e255588a9dd0351f0cd8dd",
  // (773) ג: the punch card mark's rule added; reviewed 15 December 2026 (021500's reviews)
  // (821) א (_whatsapp_automatic.sql, was 446d5b5e…): plus the automatic mark's rule (utility, 3 variables, never with the
  // punch card mark); reviewed 25 December 2026 (021637's independent review and two delta reviews)
  // owner (884) ב (_whatsapp_automatic_answers.sql, was 846d3fde…): the button columns are content, button_text trimmed or
  // cleared, and the button's rule (utility, 1..25 characters, never with the punch card or collection mark);
  // reviewed 25 December 2026 (021644's independent review and three delta reviews); the independent review of f9e5d109: the button's text refuses app.signup_invisible_class() (was 7b234af1…)
  "app.whatsapp_cloud_templates_guard()": "239572f831fdaa05b6c8f2d72ed3bbf7",
  "app.whatsapp_marketing_envelope_problem(text)": "f395fe7224a33a957ca66aba14eb32f1",
  // owner (768) ב, (770) ב
  "app.whatsapp_reply_exempt(uuid)": "1385fa234401f6a2f9e768deb733dc1b",
  "app.whatsapp_record_connection(uuid,uuid,uuid)": "01922c320eab8ca5daefd3487e891da5",
  // CNS-11 second delta review (_consent_hold_first_due.sql, was 8a572f83…): rechecked by its writer against 021498's
  // body: the hours, rate and cap moves also skip jobs covered by a finished platform hold of more than 24 hours, and both
  // coverage checks use app.job_waited_through (made by the end, first due time by the end); a pause move keeps
  // app.jobs.pause_due_at; the WhatsApp reply line and every other line unchanged. Reviewed 31 December 2026 (RVW-273: diffed
  // against 021498's body: its skip `j.created_at <= v_resumed and j.next_run_at <= v_resumed` was REPLACED by
  // app.job_waited_through(…, v_resumed); a second skip of the same rule for v_released (a finished platform hold, read
  // from app.platform_sending_holds) and the pause move's pause_due_at = coalesce(old pause_due_at, old next_run_at) were
  // added; nothing else changed).
  // Wave 5 merge (021781-785 renumbered to 021703-707): only the migration numbers in the body's comments changed (was
  // 0ae8f08c…); rechecked: the lane's body with its numbers mapped equals this one
  "app.message_move_waiting(uuid,uuid,timestamp with time zone,text,text,text)": "da054d537e59476674a6968e1a687f2b",
  // owner (773) ג: the automatic punch card send (new; reviewed 15 December 2026, 021500's reviews)
  "app.punch_card_whatsapp_enqueue(uuid,uuid,uuid,text,uuid,text)": "6cfbee36379452633478cbdc04ada064",
  "app.punch_card_whatsapp_values(uuid,uuid,uuid,text,text)": "15d448b5ededd882e9e9510a49df618c",
  "app.punch_card_whatsapp_template(uuid,uuid,text)": "415bab0267eae480e532088fc4def444",
  "app.punch_card_notice_choice(uuid,uuid,text,uuid)": "b60f8a5a928ed0e9d1590e4b061fdaec",
  "app.message_channel_asked(text)": "47f489f4a80f51eb8ec2abb0f5d05433",
};

/**
 * WA-04 and WA-03 outbound (WhatsApp part two, owner (760)-(763) א): the business's Cloud templates (owners and admins;
 * the status is the server's), a person's send (free text inside the customer's 24-hour window, an approved template
 * anytime), the worker's one composer public.whatsapp_job_compose on the live lease, the wallet charge and its give-backs,
 * and the text kept beside the recorded message. Nothing crosses businesses and the composer is pinned.
 */
describe("WhatsApp outbound (WA-03, WA-04)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string;
  let seq = (process.pid % 100000) * 1000 + 500;
  const next = () => (seq += 1);
  const phone = () => `9725${String(50000000 + next()).slice(-8)}`;
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;

  const inbound = (num: string, messages: unknown[], statuses: unknown[] = []) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, $3) as r", [num, JSON.stringify(messages), JSON.stringify(statuses)])).rows[0].r);
  const connect = async (who: U, o: string, num: string) => {
    const id = await asUser(who.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [o, num],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, made, envelope(`VG9rZW4${o.slice(0, 4)}`)]);
      return made;
    });
    // question 752: the proof is server-only; the test sets it as the future proof would
    await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [id]));
    return id;
  };
  const load = (o: string, amount: number) => asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', $2, null, null, null, null)", [o, amount]));
  const balance = (o: string) =>
    asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [o])).rows[0]?.b ?? 0));
  const send = (who: U, o: string, kind: string, record: string, text: string | null, template: string | null = null, vars: string[] | null = null) =>
    asUser(who.id, async (q) => (await q<{ r: Answer }>("select public.whatsapp_send($1, $2, $3, $4, $5, $6) as r", [o, kind, record, text, template, vars])).rows[0].r);
  const template = (who: U, o: string, fields: { name: string; category?: string; body: string; language?: string }) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, $3, $4, $5) returning id",
          [o, fields.name, fields.language ?? "he", fields.category ?? "utility", fields.body],
        )
      ).rows[0].id,
    );
  const submit = (who: U, o: string, id: string) =>
    asUser(who.id, async (q) => (await q<{ r: Answer }>("select public.whatsapp_template_submit($1, $2) as r", [o, id])).rows[0].r);
  /** The job as the worker holds it after the send check passed and counted it (test 352's `prepared`). */
  const claim = async (jobId: string): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).rows[0].r);
  const finish = (job: Claimed, ok: boolean, providerId: string | null, code: string | null = null) =>
    asService((q) =>
      q("select public.finish_job($1, $2, $3, $4, $5, true, 'whatsapp_cloud', $6, $7)", [job.id, job.lease, ok, ok ? null : "failed", !ok, providerId, code]),
    );
  const textOf = (jobId: string) =>
    asAdmin(async (q) =>
      (
        await q<Answer>(
          `select m.status, m.provider, w.direction, w.body from public.messages m
             left join public.whatsapp_messages w on w.organization_id = m.organization_id and w.message_id = m.id where m.job_id = $1`,
          [jobId],
        )
      ).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("wa2-owner");
    org = await createOrg(owner.id, "עסק השליחה");
    admin = await addMember(org, owner.id, "admin", "wa2-admin");
    member = await addMember(org, owner.id, "member", "wa2-member");
    viewer = await addMember(org, owner.id, "viewer", "wa2-viewer");
    outsider = await createUser("wa2-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    number = String(200000000000 + next());
    await connect(owner, org, number);
    await asAdmin(async (q) => {
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'whatsapp_templates_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('whatsapp_templates_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      for (const [c, p] of [["service", 10], ["utility", 20], ["marketing", 50], ["authentication", 30]] as const) {
        await q(
          `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $2)
           on conflict (category) do update set price_agorot = excluded.price_agorot`,
          [c, p],
        );
      }
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
      if (hadFake === null) await q("delete from app.settings where key = 'whatsapp_templates_fake'");
      else await q("update app.settings set value = $1 where key = 'whatsapp_templates_fake'", [hadFake]);
    });
  });

  it("the variables rule equals templateVariables() (shared fixture)", async () => {
    const fixture = JSON.parse(readFileSync(path.join(__dirname, "..", "unit", "fixtures", "whatsapp-template-variables.json"), "utf8")) as { body: string; variables: number }[];
    for (const { body, variables } of fixture) {
      expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.whatsapp_template_variables($1) as n", [body])).rows[0].n), body).toBe(variables);
    }
  });

  it("templates: owners and admins, numbered variables, the status is the server's, a submitted template is locked", async () => {
    const id = await template(owner, org, { name: "order_ready", body: "שלום {{1}}, ההזמנה {{2}} מוכנה." });
    const row = await asUser(member.id, async (q) => (await q<Answer>("select status, variables, rejection_code from public.whatsapp_cloud_templates where id = $1", [id])).rows[0]);
    expect(row).toEqual({ status: "draft", variables: 2, rejection_code: null });
    // Meta's id is the server's: not even readable
    expect((await pgError(asUser(owner.id, (q) => q("select meta_template_id from public.whatsapp_cloud_templates where id = $1", [id])))).code).toBe("42501");
    // a member, a viewer and an outsider never write one
    for (const who of [member, viewer]) {
      expect((await pgError(template(who, org, { name: "x_member", body: "שלום" }))).code).toBe("42501");
    }
    expect((await pgError(template(outsider, org, { name: "x_outsider", body: "שלום" }))).code).toBe("42501");
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.whatsapp_cloud_templates where organization_id = $1", [org]))).toBe(0);
    // variables 1..n each once or more, none skipped
    for (const body of ["{{2}} בלבד", "שלום {{0}}", "שלום {{x}}", "{{21}}" + Array.from({ length: 20 }, (_, i) => ` {{${i + 1}}}`).join("")]) {
      expect(await pgError(template(admin, org, { name: `bad_${next()}`, body }))).toMatchObject({ hint: "whatsapp_template:variables" });
    }
    // a person never sets the status
    expect((await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set status = 'approved' where id = $1", [id])))).code).toBe("42501");
    // submit: the fake approves at once (only while app.settings whatsapp_templates_fake is on)
    expect(await submit(admin, org, id)).toEqual({ status: "approved" });
    expect(await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set body = 'אחר' where id = $1", [id])))).toMatchObject({
      hint: "whatsapp_template:locked",
    });
    expect(await pgError(submit(owner, org, id))).toMatchObject({ hint: "whatsapp_template:locked" });
    expect((await pgError(submit(member, org, id))).code).toBe("42501");
    // a rejected template comes back to draft when changed
    const bad = await template(owner, org, { name: "promo_reject", category: "marketing", body: 'פרסומת: מבצע. להסרה השיבו "הסר"' });
    expect(await submit(owner, org, bad)).toEqual({ status: "rejected" });
    expect(await asAdmin(async (q) => (await q<Answer>("select rejection_code from public.whatsapp_cloud_templates where id = $1", [bad])).rows[0])).toEqual({
      rejection_code: "fake_rejected",
    });
    await asUser(owner.id, (q) => q(`update public.whatsapp_cloud_templates set body = 'פרסומת: מבצע חדש. להסרה השיבו "הסר"' where id = $1`, [bad]));
    expect(await asAdmin(async (q) => (await q<Answer>("select status, rejection_code from public.whatsapp_cloud_templates where id = $1", [bad])).rows[0])).toEqual({
      status: "draft",
      rejection_code: null,
    });
    // without the fake switch a submission waits for Meta (nothing approves it on its own)
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'whatsapp_templates_fake'"));
    const waiting = await template(owner, org, { name: "wait_for_meta", body: "שלום" });
    expect(await submit(owner, org, waiting)).toEqual({ status: "pending" });
    await asAdmin((q) => q("update app.settings set value = 'on' where key = 'whatsapp_templates_fake'"));
    // without the key nothing is added or changed; removal stays
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"whatsapp_inbox": false}' where organization_id = $1`, [org]));
    expect(await pgError(template(owner, org, { name: "no_key", body: "שלום" }))).toMatchObject({ hint: "feature:whatsapp_inbox" });
    expect(await pgError(submit(owner, org, bad))).toMatchObject({ hint: "feature:whatsapp_inbox" });
    await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where id = $1", [waiting]));
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
  });

  it("free text only inside the customer's 24-hour window; the card rule; the composer; the text kept; the charge", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    // no window yet
    expect(await pgError(send(member, org, "lead", lead, "שלום"))).toMatchObject({ hint: "whatsapp_send:window_closed" });
    expect(await inbound(number, [{ id: `wamid.OUT${next()}=`, from, type: "text", body: "היי" }])).toMatchObject({ received: 1 });
    // the wallet: never loaded = refused (after every other check)
    expect(await pgError(send(member, org, "lead", lead, "שלום"))).toMatchObject({ hint: "whatsapp_balance:none" });
    await load(org, 1000);
    // a viewer and an outsider never send; empty text is refused
    expect((await pgError(send(viewer, org, "lead", lead, "שלום"))).code).toBe("42501");
    expect(await pgError(send(outsider, org, "lead", lead, "שלום"))).toMatchObject({ hint: "whatsapp_send:not_found" });
    expect(await pgError(send(member, org, "lead", lead, "   "))).toMatchObject({ hint: "whatsapp_send:text" });
    expect(await pgError(send(member, org, "lead", lead, null))).toMatchObject({ hint: "whatsapp_send:content" });

    const answer = await send(member, org, "lead", lead, "  שלום, איך אפשר לעזור?  ");
    const jobId = answer.job_id as string;
    const payload = await asAdmin(async (q) => (await q<{ p: Answer }>("select payload as p from app.jobs where id = $1", [jobId])).rows[0].p);
    // ids and codes only; no text in the queue
    expect(payload).toEqual({ channel: "whatsapp", lead_id: lead, message_type: "requested_document", sent_by_user_id: member.id });

    const job = await claim(jobId);
    const composed = await compose(job);
    expect(composed).toMatchObject({ to: `+${from}`, phone_number_id: number, kind: "text", text: "שלום, איך אפשר לעזור?" });
    expect(typeof composed.secret).toBe("string");
    expect(Object.keys(composed).sort()).toEqual(["integration_id", "kind", "phone_number_id", "secret", "text", "to"]);
    // charged once (service price), never again on a second compose of the same lease
    expect(await balance(org)).toBe(990);
    expect(await compose(job)).toEqual({ refused: "stale" });
    await finish(job, true, `wamid.SENT${next()}=`);
    expect(await textOf(jobId)).toEqual({ status: "sent", provider: "whatsapp_cloud", direction: "outbound", body: "שלום, איך אפשר לעזור?" });
    // the queue's copy of the text is emptied once recorded
    expect(await asAdmin(async (q) => (await q<Answer>("select body, recorded_at is not null as rec from app.whatsapp_sends where job_id = $1", [jobId])).rows[0])).toEqual({
      body: null,
      rec: true,
    });
    // the member reads the text with the record; an outsider never
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.whatsapp_messages where lead_id = $1 and direction = 'outbound'", [lead]))).toBe(1);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.whatsapp_messages where lead_id = $1", [lead]))).toBe(0);
  });

  it("an approved template anytime, with exactly its values; a failed message and a failed delivery give the charge back", async () => {
    const tpl = await template(owner, org, { name: `reminder_${next()}`, body: "שלום {{1}}, התור שלך ב-{{2}}." });
    await submit(owner, org, tpl);
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'דנה', $2) returning id", [org, `+${phone()}`])).rows[0].id,
    );
    expect(await pgError(send(member, org, "contact", contact, null, tpl, ["דנה"]))).toMatchObject({ hint: "whatsapp_send:variables" });
    expect(await pgError(send(member, org, "contact", contact, null, tpl, ["דנה", "שורה\nשנייה"]))).toMatchObject({ hint: "whatsapp_send:variables" });
    expect(await pgError(send(member, org, "contact", contact, null, tpl, ["דנה", "יום    ראשון"]))).toMatchObject({ hint: "whatsapp_send:variables" });
    const before = await balance(org);
    const first = await send(member, org, "contact", contact, null, tpl, ["דנה", "יום ראשון"]);
    const job = await claim(first.job_id as string);
    const composed = await compose(job);
    expect(composed).toMatchObject({ kind: "template", template_name: expect.stringMatching(/^reminder_/), language: "he", variables: ["דנה", "יום ראשון"] });
    expect(await balance(org)).toBe(before - 20);
    // the provider refused it for good: failed, the charge given back; review (5): no text kept for a message never accepted
    await finish(job, false, null, "131026");
    expect(await textOf(job.id)).toMatchObject({ status: "failed", direction: null, body: null });
    expect(await asAdmin(async (q) => (await q<Answer>("select body, variables, recorded_at is not null as rec from app.whatsapp_sends where job_id = $1", [job.id])).rows[0])).toEqual({
      body: null,
      variables: null,
      rec: true,
    });
    expect(await balance(org)).toBe(before);

    // sent, then a failed delivery status from the webhook gives it back once
    const second = await send(member, org, "contact", contact, null, tpl, ["דנה", "מחר"]);
    const job2 = await claim(second.job_id as string);
    await compose(job2);
    const wamid = `wamid.DLV${next()}=`;
    await finish(job2, true, wamid);
    expect(await balance(org)).toBe(before - 20);
    expect(await inbound(number, [], [{ id: wamid, status: "failed", code: "131047" }])).toMatchObject({ statuses: 1 });
    expect(await balance(org)).toBe(before);
    expect(await inbound(number, [], [{ id: wamid, status: "failed" }])).toMatchObject({ statuses: 0 });
    expect(await balance(org)).toBe(before);

    // a template that is not approved (still pending) is refused at the send
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'whatsapp_templates_fake'"));
    const pending = await template(owner, org, { name: `pending_${next()}`, body: "שלום" });
    await submit(owner, org, pending);
    await asAdmin((q) => q("update app.settings set value = 'on' where key = 'whatsapp_templates_fake'"));
    expect(await pgError(send(member, org, "contact", contact, null, pending, []))).toMatchObject({ hint: "whatsapp_send:template" });
  });

  it("the composer judges again: the window, consent, the business, and the wallet's room (a wait, then refused)", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.W${next()}=`, from, type: "text", body: "שאלה" }]);
    // the window closed between the send and the compose
    const a = await send(member, org, "lead", lead, "תשובה");
    await asAdmin((q) => q("update public.messages set occurred_at = now() - interval '25 hours' where lead_id = $1 and direction = 'inbound'", [lead]));
    const ja = await claim(a.job_id as string);
    const before = await balance(org);
    expect(await compose(ja)).toEqual({ refused: "window_closed" });
    expect(await balance(org)).toBe(before);
    await asAdmin((q) => q("update public.messages set occurred_at = now() where lead_id = $1 and direction = 'inbound'", [lead]));

    // a marketing template needs a recorded grant on the number
    const promo = await template(owner, org, { name: `promo_${next()}`, category: "marketing", body: 'פרסומת: מבצע לחברים. להסרה השיבו "הסר"' });
    await submit(owner, org, promo);
    const b = await send(member, org, "lead", lead, null, promo, []);
    expect(await asAdmin(async (q) => (await q<{ t: string }>("select payload ->> 'message_type' as t from app.jobs where id = $1", [b.job_id])).rows[0].t)).toBe("marketing");
    expect(await compose(await claim(b.job_id as string))).toEqual({ refused: "consent_missing" });

    // no room in the wallet (a utility message may go 500 agorot below 0): the job waits (attempt and count given back), then 24 hours of waiting = refused
    await asAdmin(async (q) => {
      const b0 = Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b);
      await q("select app.whatsapp_balance_move($1, 'charge', $2, 'utility', gen_random_uuid(), null, null, date_trunc('month', now())::date)", [org, -(b0 + 490)]);
    });
    const tpl = await template(owner, org, { name: `room_${next()}`, category: "utility", body: "עדכון" });
    await submit(owner, org, tpl);
    const c = await send(member, org, "lead", lead, null, tpl, []);
    const jc = await claim(c.job_id as string);
    expect(await compose(jc)).toEqual({ refused: "whatsapp_balance" });
    const queued = await asAdmin(async (q) => (await q<Answer>("select status, lease_id, last_error, usage_counted from app.jobs where id = $1", [jc.id])).rows[0]);
    expect(queued).toEqual({ status: "queued", lease_id: null, last_error: "waiting:whatsapp_balance", usage_counted: false });
    // review (8): a cap waiter, so the owners' "cancel the waiting" reaches it (shown on a second waiting job)
    expect(await asAdmin(async (q) => (await q<{ w: string }>("select cap_wait as w from app.jobs where id = $1", [jc.id])).rows[0].w)).toBe("whatsapp_balance");
    const c2 = await send(member, org, "lead", lead, null, tpl, []);
    expect(await compose(await claim(c2.job_id as string))).toEqual({ refused: "whatsapp_balance" });
    expect(await asUser(owner.id, async (q) => (await q<{ n: number }>("select public.message_cancel_waiting($1, 'whatsapp') as n", [org])).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from app.jobs where id = $1", [c2.job_id])).rows[0].s)).toBe("refused");
    await asAdmin((q) => q("update app.jobs set status = 'queued', cap_wait = 'whatsapp_balance', finished_at = null, last_error = 'waiting:whatsapp_balance' where id = $1", [jc.id]));
    await asAdmin((q) => q("update app.whatsapp_sends set balance_wait_since = now() - interval '25 hours' where job_id = $1", [jc.id]));
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [jc.id]));
    expect(await compose(await claim(jc.id))).toEqual({ refused: "whatsapp_balance_expired" });
    await load(org, 1000);

    // HEB-09: paused waits
    await asUser(owner.id, (q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set paused = true, reason = 'בדיקה'", [org]));
    const d = await send(member, org, "lead", lead, "שוב");
    expect(await compose(await claim(d.job_id as string))).toEqual({ refused: "paused" });
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
  });

  it("review (1): a marketing template carries the spam law's envelope (= marketingEnvelopeProblem(), shared fixture)", async () => {
    const fixture = JSON.parse(readFileSync(path.join(__dirname, "..", "unit", "fixtures", "whatsapp-marketing-envelope.json"), "utf8")) as {
      body: string;
      problem: string | null;
    }[];
    for (const { body, problem } of fixture) {
      expect(await asAdmin(async (q) => (await q<{ p: string | null }>("select app.whatsapp_marketing_envelope_problem($1) as p", [body])).rows[0].p), body).toBe(problem);
    }
    // the guard: a new or changed marketing template without the envelope is refused; a utility one needs none
    for (const body of ['מבצע לחג. "הסר"', "פרסומת: מבצע לחג", "פרסומת: הסר דאגות"]) {
      expect(await pgError(template(owner, org, { name: `env_${next()}`, category: "marketing", body }))).toMatchObject({ hint: "whatsapp_template:marketing_envelope" });
    }
    const plain = await template(owner, org, { name: `env_${next()}`, category: "utility", body: "התור שלך מחר" });
    expect(await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set category = 'marketing' where id = $1", [plain])))).toMatchObject({
      hint: "whatsapp_template:marketing_envelope",
    });
    // a stored one without it (written past the guard) is never submitted, and the composer refuses it if ever approved
    await asAdmin(async (q) => {
      await q("set session_replication_role = replica");
      await q("update public.whatsapp_cloud_templates set category = 'marketing' where id = $1", [plain]);
      await q("set session_replication_role = origin");
    });
    expect(await pgError(submit(owner, org, plain))).toMatchObject({ hint: "whatsapp_template:marketing_envelope" });
    await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where id = $1", [plain]));
  });

  it("review (2): a WhatsApp job with no send row (an automatic chooser's) is refused, its count given back, the owners told once", async () => {
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'רון', $2) returning id", [org, `+${phone()}`])).rows[0].id,
    );
    const mt = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.message_templates where organization_id = $1 limit 1", [org])).rows[0].id);
    const enqueue = () =>
      asAdmin(
        async (q) =>
          (
            await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [
              org,
              JSON.stringify({ channel: "whatsapp", contact_id: contact, message_type: "marketing", template_id: mt }),
            ])
          ).rows[0].id,
      );
    const told = () =>
      asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'system' and body like '%הודעות אוטומטיות ב-WhatsApp%'", [org]));
    const before = await told();
    const job = await claim(await enqueue());
    expect(await compose(job)).toEqual({ refused: "whatsapp_unsupported" });
    expect(await asAdmin(async (q) => (await q<{ u: boolean }>("select usage_counted as u from app.jobs where id = $1", [job.id])).rows[0].u)).toBe(false);
    expect(await told()).toBeGreaterThan(before);
    // once a business day per template: a second job tells no one again
    const told1 = await told();
    expect(await compose(await claim(await enqueue()))).toEqual({ refused: "whatsapp_unsupported" });
    expect(await told()).toBe(told1);
    // a job of another channel handed to this composer gives its count back too
    const sms = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [
            org,
            JSON.stringify({ channel: "sms", contact_id: contact, message_type: "marketing", template_id: mt }),
          ])
        ).rows[0].id,
    );
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['sms']) as r")).rows[0].r);
    const smsJob = rows.find((r) => r.id === sms) as Claimed;
    expect(smsJob).toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [sms]));
    expect(await compose(smsJob)).toEqual({ refused: "not_whatsapp" });
    expect(await asAdmin(async (q) => (await q<{ u: boolean }>("select usage_counted as u from app.jobs where id = $1", [sms])).rows[0].u)).toBe(false);
  });

  it("review (8): the composer refuses a sender who left, a window opened by another number, and a deleted template", async () => {
    const from = phone();
    const sender = await addMember(org, owner.id, "member", `wa2-sender-${next()}`);
    const lead = await insertLead(sender.id, org, { phone: `+${from}`, owner_id: sender.id });
    await inbound(number, [{ id: `wamid.G${next()}=`, from, type: "text", body: "היי" }]);
    const a = await send(sender, org, "lead", lead, "תשובה");
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, sender.id]));
    expect(await compose(await claim(a.job_id as string))).toEqual({ refused: "whatsapp_sender_gone" });
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, sender.id]));
    // the record's phone changed after the customer's message: the window is not this number's
    const b = await send(member, org, "lead", lead, "תשובה");
    expect((await asUser(owner.id, (q) => q("update public.leads set phone = $2 where id = $1", [lead, `+${phone()}`]))).rowCount).toBe(1);
    expect(await compose(await claim(b.job_id as string))).toEqual({ refused: "window_other_number" });
    // a template deleted after the send empties the column and the composer refuses it
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'טל', $2) returning id", [org, `+${phone()}`])).rows[0].id,
    );
    const tpl = await template(owner, org, { name: `gone_${next()}`, body: "שלום" });
    await submit(owner, org, tpl);
    const c = await send(member, org, "contact", contact, null, tpl, []);
    await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where id = $1", [tpl]));
    expect(await asAdmin(async (q) => (await q<{ t: string | null }>("select template_id as t from app.whatsapp_sends where job_id = $1", [c.job_id])).rows[0].t)).toBeNull();
    expect(await compose(await claim(c.job_id as string))).toEqual({ refused: "template_not_approved" });
  });

  it("owner (771) א: a template's category change is in the audit log", async () => {
    const id = await template(owner, org, { name: `audit_${next()}`, category: "utility", body: "שלום" });
    await asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set category = 'authentication' where id = $1", [id]));
    const entry = await asAdmin(
      async (q) =>
        (
          await q<{ c: Answer }>(
            "select changes as c from public.audit_log where entity_type = 'whatsapp_cloud_templates' and entity_id = $1 and action = 'update' order by created_at desc limit 1",
            [id],
          )
        ).rows[0]?.c,
    );
    expect(entry).toMatchObject({ category: { old: "utility", new: "authentication" } });
  });

  it("owner (768) ב: free text inside the window goes outside the sending hours; a template still waits for them", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.H${next()}=`, from, type: "text", body: "שאלה" }]);
    const tpl = await template(owner, org, { name: `hours_${next()}`, body: "עדכון" });
    await submit(owner, org, tpl);
    // a window that is closed now, whatever the hour (business zone)
    const hour = await asAdmin(async (q) => (await q<{ h: number }>("select extract(hour from now() at time zone 'Asia/Jerusalem')::int as h")).rows[0].h);
    const [fromH, untilH] = hour <= 20 ? [hour + 2, hour + 3] : [1, 2];
    const at = (h: number) => `${String(h).padStart(2, "0")}:00`;
    await asUser(owner.id, (q) =>
      q(
        `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days) values ($1, $2, $3, false)
         on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
        [org, at(fromH), at(untilH)],
      ),
    );
    try {
      const mayFor = async (jobId: string) => {
        const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
        const job = rows.find((r) => r.id === jobId) as Claimed;
        expect(job, "claimed").toBeDefined();
        return asService(async (q) => (await q<{ r: Answer }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r);
      };
      const text = await send(member, org, "lead", lead, "תשובה בלילה");
      expect(await mayFor(text.job_id as string)).toMatchObject({ may_send: true });
      const templated = await send(member, org, "lead", lead, null, tpl, []);
      expect(await mayFor(templated.job_id as string)).toMatchObject({ may_send: false });
      expect(await asAdmin(async (q) => (await q<{ e: string }>("select last_error as e from app.jobs where id = $1", [templated.job_id])).rows[0].e)).toBe(
        "waiting:sending_hours",
      );
      expect(await asAdmin(async (q) => (await q<{ x: boolean }>("select app.whatsapp_reply_exempt($1) as x", [text.job_id])).rows[0].x)).toBe(true);
      expect(await asAdmin(async (q) => (await q<{ x: boolean }>("select app.whatsapp_reply_exempt($1) as x", [templated.job_id])).rows[0].x)).toBe(false);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_message_settings set window_from = '00:00', window_until = '23:59', skip_rest_days = false where organization_id = $1", [org]));
    }
  });

  it("owner (770) ב: a reply goes from the number the customer last wrote to; without inbound history, from the first number", async () => {
    const second = String(200000000000 + next());
    const secondId = await connect(owner, org, second);
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(second, [{ id: `wamid.N${next()}=`, from, type: "text", body: "היי מהמספר השני" }]);
    expect(await asAdmin(async (q) => (await q<{ i: string }>("select integration_id as i from public.whatsapp_messages where lead_id = $1 and direction = 'inbound'", [lead])).rows[0].i)).toBe(secondId);
    const a = await send(member, org, "lead", lead, "תשובה");
    expect(await compose(await claim(a.job_id as string))).toMatchObject({ phone_number_id: second, integration_id: secondId });
    // no inbound history: the first number
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'נועה', $2) returning id", [org, `+${phone()}`])).rows[0].id,
    );
    const tpl = await template(owner, org, { name: `first_${next()}`, body: "שלום" });
    await submit(owner, org, tpl);
    const b = await send(member, org, "contact", contact, null, tpl, []);
    expect(await compose(await claim(b.job_id as string))).toMatchObject({ phone_number_id: number });
    // the number the customer wrote to is disconnected: free text never goes from another number
    const c = await send(member, org, "lead", lead, "עוד תשובה");
    await asAdmin((q) => q("update public.integrations set status = 'disconnected' where id = $1", [secondId]));
    try {
      expect(await compose(await claim(c.job_id as string))).toEqual({ refused: "window_other_connection" });
    } finally {
      await asAdmin((q) => q("update public.integrations set status = 'connected' where id = $1", [secondId]));
    }
  });

  it("delta review: free text goes to the number the customer wrote from (a further phone too), from the connection it came in on", async () => {
    // a contact whose FURTHER phone writes in: the reply goes to that number, not the primary one
    const primary = phone();
    const further = phone();
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'אור', $2) returning id", [org, `+${primary}`])).rows[0].id,
    );
    await asUser(member.id, (q) => q("insert into public.contact_channels (organization_id, contact_id, kind, value) values ($1, $2, 'phone', $3)", [org, contact, `+${further}`]));
    await inbound(number, [{ id: `wamid.F${next()}=`, from: further, type: "text", body: "מהמספר השני שלי" }]);
    expect(
      await asAdmin(async (q) => (await q<{ f: string }>("select from_e164 as f from public.whatsapp_messages where contact_id = $1 and direction = 'inbound'", [contact])).rows[0].f),
    ).toBe(`+${further}`);
    const a = await send(member, org, "contact", contact, "תשובה");
    expect(await compose(await claim(a.job_id as string))).toMatchObject({ to: `+${further}` });
    // the further phone removed from the contact: the number that wrote is not the record's any more
    const b = await send(member, org, "contact", contact, "עוד תשובה");
    await asUser(member.id, (q) => q("delete from public.contact_channels where organization_id = $1 and contact_id = $2", [org, contact]));
    expect(await compose(await claim(b.job_id as string))).toEqual({ refused: "window_other_number" });

    // the newest inbound message has no recorded connection (before 770, or its connection deleted): fail closed
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.X${next()}=`, from, type: "text", body: "היי" }]);
    const c = await send(member, org, "lead", lead, "תשובה");
    await asAdmin((q) => q("update public.whatsapp_messages set integration_id = null where lead_id = $1 and direction = 'inbound'", [lead]));
    expect(await compose(await claim(c.job_id as string))).toEqual({ refused: "window_other_connection" });
  });

  it("the nightly sweep gives back the charge of a job the queue refused after a charged try, and empties texts", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.S${next()}=`, from, type: "text", body: "היי" }]);
    const a = await send(member, org, "lead", lead, "תשובה");
    const job = await claim(a.job_id as string);
    const before = await balance(org);
    await compose(job);
    expect(await balance(org)).toBe(before - 10);
    // the try failed (not final), then the queue refused the job (say, consent) on its next send check
    await asService((q) => q("select public.finish_job($1, $2, false, 'timeout', false, true, 'whatsapp_cloud', null, null)", [job.id, job.lease]));
    await asAdmin((q) => q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null where id = $1", [job.id]));
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.whatsapp_sends_sweep(2000) as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(await balance(org)).toBe(before);
    expect(await asAdmin(async (q) => (await q<Answer>("select body, refunded_at is not null as r from app.whatsapp_sends where job_id = $1", [job.id])).rows[0])).toEqual({
      body: null,
      r: true,
    });
  });

  it("RVW-212: a charge taken again after a give-back is stamped anew; a later try still charged keeps its time; one-pass fill", async () => {
    const from = phone();
    const lead = await insertLead(member.id, org, { phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.C${next()}=`, from, type: "text", body: "שוב" }]);
    const a = await send(member, org, "lead", lead, "תשובה");
    const jobId = a.job_id as string;
    const sendRow = () =>
      asAdmin(async (q) =>
        (await q<Answer>("select charged_at < now() - interval '1 hour' as old, refunded_at is not null as refunded from app.whatsapp_sends where job_id = $1", [jobId])).rows[0],
      );
    const retry = async (job: Claimed) => {
      await asService((q) => q("select public.finish_job($1, $2, false, 'timeout', false, true, 'whatsapp_cloud', null, null)", [job.id, job.lease]));
      await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [job.id]));
    };
    const before = await balance(org);
    const first = await claim(jobId);
    expect(await compose(first)).toMatchObject({ kind: "text" });
    expect(await balance(org)).toBe(before - 10);
    await asAdmin((q) => q("update app.whatsapp_sends set charged_at = now() - interval '1 day' where job_id = $1", [jobId]));
    // a later try of a job still charged: nothing charged again, the time of the charge kept
    await retry(first);
    const second = await claim(jobId);
    expect(await compose(second)).toMatchObject({ kind: "text" });
    expect(await balance(org)).toBe(before - 10);
    expect(await sendRow()).toEqual({ old: true, refunded: false });
    // given back, then charged again on the next try: stamped now
    await retry(second);
    await asAdmin((q) => q("select app.whatsapp_usage_give_back($1)", [jobId]));
    expect(await balance(org)).toBe(before);
    expect(await sendRow()).toEqual({ old: true, refunded: true });
    const third = await claim(jobId);
    expect(await compose(third)).toMatchObject({ kind: "text" });
    expect(await balance(org)).toBe(before - 10);
    expect(await sendRow()).toEqual({ old: false, refunded: false });

    // (b) the copy kept beside the message fills in one pass (= fillCloudTemplate())
    for (const [body, values] of [
      ["{{1}} {{2}}", ["{{2}}", "x"]],
      ["{{2}} {{1}}", ["a{{1}}", "{{1}}b"]],
      ["{{3}} {{01}} {{1}}", ["a"]],
      ["שלום {{1}}, {{2}} ו-{{1}}", ["דנה", "מחר"]],
      ["{{1}} {{11}}", Array.from({ length: 11 }, (_, i) => `v${i + 1}`)],
    ] as [string, string[]][]) {
      const filled = await asAdmin(async (q) => (await q<{ f: string }>("select app.whatsapp_template_fill($1, $2) as f", [body, values])).rows[0].f);
      expect(filled, body).toBe(fillCloudTemplate(body, values));
    }
    expect(await asAdmin(async (q) => (await q<{ f: string }>("select app.whatsapp_template_fill('{{1}} {{2}}', array['{{2}}', 'x']) as f")).rows[0].f)).toBe("{{2}} x");
  });

  it("nothing crosses businesses; no client reaches the queue's table; the composer is pinned and service_role only", async () => {
    expect(await pgError(send(outsider, otherOrg, "lead", await insertLead(member.id, org, { phone: `+${phone()}` }), "x"))).toMatchObject({
      hint: "whatsapp_send:not_found",
    });
    const grants = await asAdmin((q) =>
      count(q, "select 1 from information_schema.role_table_grants where table_schema = 'app' and table_name = 'whatsapp_sends' and grantee in ('anon', 'authenticated', 'service_role')"),
    );
    expect(grants).toBe(0);
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; acl: string | null }>(
            `select p.oid::regprocedure::text as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5,
                    array_to_string(p.proacl, ',') as acl
               from pg_proc p
              where p.oid in ('public.whatsapp_job_compose(uuid, uuid)'::regprocedure, 'app.whatsapp_usage_give_back(uuid)'::regprocedure,
                              'app.whatsapp_send_connection(uuid)'::regprocedure, 'app.whatsapp_window_until(uuid, uuid, uuid)'::regprocedure,
                              'app.whatsapp_send_enqueue(uuid, text, uuid, text, uuid, text[])'::regprocedure,
                              'public.whatsapp_send(uuid, text, uuid, text, uuid, text[])'::regprocedure,
                              'public.whatsapp_template_submit(uuid, uuid)'::regprocedure,
                              'app.whatsapp_template_decide(uuid, uuid, text, text, text)'::regprocedure,
                              'app.whatsapp_templates_fake()'::regprocedure, 'app.whatsapp_sends_sweep(integer)'::regprocedure,
                              'app.messages_whatsapp_outbound_text()'::regprocedure,
                              'app.messages_whatsapp_failed_refund()'::regprocedure,
                              'app.messages_whatsapp_failed_refund_batch()'::regprocedure,
                              'app.whatsapp_cloud_templates_guard()'::regprocedure,
                              'app.whatsapp_marketing_envelope_problem(text)'::regprocedure,
                              'app.whatsapp_reply_exempt(uuid)'::regprocedure,
                              'app.whatsapp_record_connection(uuid, uuid, uuid)'::regprocedure,
                              'app.message_move_waiting(uuid, uuid, timestamptz, text, text, text)'::regprocedure,
                              'app.punch_card_whatsapp_enqueue(uuid, uuid, uuid, text, uuid, text)'::regprocedure,
                              'app.punch_card_whatsapp_values(uuid, uuid, uuid, text, text)'::regprocedure,
                              'app.punch_card_whatsapp_template(uuid, uuid, text)'::regprocedure,
                              'app.punch_card_notice_choice(uuid, uuid, text, uuid)'::regprocedure,
                              'app.message_channel_asked(text)'::regprocedure)`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    // a person's three calls are for authenticated only; everything else no client role
    const personal = ["app.whatsapp_send_enqueue(uuid,text,uuid,text,uuid,text[])", "whatsapp_send(uuid,text,uuid,text,uuid,text[])", "whatsapp_template_submit(uuid,uuid)"];
    for (const r of rows) {
      expect(r.acl ?? "", r.name).not.toMatch(/(^|,)anon=/);
      if (personal.includes(r.name)) expect(r.acl ?? "", r.name).toMatch(/(^|,)authenticated=X/);
      else expect(r.acl ?? "", r.name).not.toMatch(/(^|,)authenticated=/);
    }
    expect(rows.find((r) => r.name === "whatsapp_job_compose(uuid,uuid)")?.acl).toMatch(/service_role=X/);
    for (const r of rows.filter((x) => x.name.startsWith("app."))) expect(r.acl ?? "", r.name).not.toMatch(/service_role=/);
  });
});
