import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const KEY = "test-consent-key";
const SITE = "https://mexuz.test";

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
  });

// = emailBlocksText() in src/features/message-templates/email-blocks.ts
const BLOCKS = [
  { type: "heading", text: "שלום {שם פרטי}" },
  { type: "text", text: "יש לנו חדשות.\nשורה שנייה." },
  { type: "button", label: "לפרטים", url: "https://example.com/offer" },
  { type: "divider" },
];
const BLOCKS_TEXT = "שלום {שם פרטי}\n\nיש לנו חדשות.\nשורה שנייה.\n\nלפרטים\nhttps://example.com/offer\n\n———";

/**
 * CMP-05: a marketing email template may keep blocks (heading, text, button, divider) whose text is its body; the composer
 * answers them filled and lists a button's link as clickable. A campaign's subject may be tested: a share of the recipients
 * gets subject a or b, the rest wait for a winner (by opens after the wait, else the owner's pick).
 */
describe("email blocks and the subject test (CMP-05)", () => {
  let owner: U, manager: U;
  let org: string;
  let segment: string;
  let contacts: string[];

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cmp5-owner");
    org = await createOrg(owner.id, "עסק הבלוקים");
    manager = await addMember(org, owner.id, "manager", "cmp5-manager");
    await allow(org, { segments: true, campaigns: true });
    await asAdmin(async (q) => {
      await q("update public.organizations set phone = '03-5550000' where id = $1", [org]);
      await q(
        "insert into public.org_document_settings (organization_id, address_line, city) values ($1, 'הרצל 1', 'תל אביב') on conflict (organization_id) do update set address_line = excluded.address_line, city = excluded.city",
        [org],
      );
    });
    contacts = [];
    for (let i = 0; i < 4; i++) {
      const id = await asAdmin(async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.contacts (organization_id, first_name, last_name, email, owner_id) values ($1, $2, 'כהן', $3, $4) returning id",
            [org, `נמען${i}`, `ab${i}@example.test`, owner.id],
          )
        ).rows[0].id,
      );
      await asAdmin((q) =>
        q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, id]),
      );
      contacts.push(id);
    }
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'contact', 'static', 'לקוחות') returning id", [org])).rows[0].id,
    );
    for (const c of contacts) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, contact_id) values ($1, $2, $3)", [org, segment, c]));
    }
    await anyHour(org);
  });

  const blockTemplate = (blocks: unknown, body: string, channel = "email", type = "marketing") =>
    asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, email_blocks)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [org, `b-${Math.random().toString(36).slice(2, 10)}`, channel, type, channel === "email" ? "מבצע לך" : null, body, JSON.stringify(blocks)],
        )
      ).rows[0].id,
    );

  it("keeps blocks only on a marketing email template whose body is the blocks' text, with https buttons", async () => {
    expect(await blockTemplate(BLOCKS, BLOCKS_TEXT)).toMatch(/^[0-9a-f-]{36}$/);
    expect((await pgError(blockTemplate(BLOCKS, "טקסט אחר"))).hint).toBe("message_template:blocks");
    expect((await pgError(blockTemplate(BLOCKS, BLOCKS_TEXT, "sms"))).hint).toBe("message_template:blocks");
    expect((await pgError(blockTemplate(BLOCKS, BLOCKS_TEXT, "email", "requested_document"))).hint).toBe("message_template:blocks");
    const http = [{ type: "button", label: "x", url: "http://example.com" }];
    expect((await pgError(blockTemplate(http, "x\nhttp://example.com"))).hint).toBe("message_template:blocks");
    const merge = [{ type: "button", label: "x", url: "https://example.com/{שם פרטי}" }];
    expect((await pgError(blockTemplate(merge, "x\nhttps://example.com/{שם פרטי}"))).hint).toBe("message_template:blocks");
    expect((await pgError(blockTemplate([{ type: "image", src: "a" }], ""))).hint).toBe("message_template:blocks");
    expect((await pgError(blockTemplate([], ""))).hint).toBe("message_template:blocks");
    // the database's text equals the app's
    const text = await asAdmin(async (q) => (await q<{ t: string }>("select app.email_blocks_text($1::jsonb) as t", [JSON.stringify(BLOCKS)])).rows[0].t);
    expect(text).toBe(BLOCKS_TEXT);
  });

  it("judges the shared fixture as the app does (email-blocks.json)", async () => {
    const cases = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/email-blocks.json"), "utf8")) as { blocks: unknown; text: string; ok: boolean }[];
    for (const c of cases) {
      const r = await asAdmin(async (q) =>
        (await q<{ t: string; p: string | null }>("select app.email_blocks_text($1::jsonb) as t, app.email_blocks_problem($1::jsonb) as p", [JSON.stringify(c.blocks)])).rows[0],
      );
      expect(r.t, JSON.stringify(c.blocks)).toBe(c.text);
      expect(r.p === null, JSON.stringify(c.blocks)).toBe(c.ok);
    }
  });

  const campaign = async (tpl: string, extra: Record<string, unknown> = {}) => {
    const id = await asUser(owner.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: org, name: `ab-${Math.random().toString(36).slice(2, 8)}`, channel: "email", segment_id: segment, message_template_id: tpl, ...extra };
      const cols = Object.keys(row);
      return (await q<{ id: string }>(`insert into public.campaigns (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).rows[0].id;
    });
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, contacts]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 4)", [org, id]));
    return id;
  };
  const sweep = () => asAdmin((q) => q("select app.run_campaigns(20000)"));
  const rows = (id: string) =>
    asAdmin(async (q) => (await q<{ id: string; status: string; variant: string | null; job_id: string | null }>("select id, status, variant, job_id from public.campaign_recipients where campaign_id = $1 order by id", [id])).rows);
  const compose = async (jobId: string) => {
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 200) as r")).rows[0].r);
    const job = claimed.find((r) => r.id === jobId)!;
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).rows[0].r);
  };
  // review 7: the test's wait counts from its first message actually sent (a sent message row of a test job)
  const markSent = (id: string, ago: string) =>
    asAdmin((q) =>
      q(
        `insert into public.messages (organization_id, contact_id, channel, direction, status, job_id, created_at)
         select r.organization_id, r.contact_id, 'email', 'outbound', 'sent', r.job_id, now() - $2::interval
           from public.campaign_recipients r where r.campaign_id = $1 and r.variant is not null and r.job_id is not null`,
        [id, ago],
      ),
    );
  const clearQueue = () => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));

  it("the composer answers the blocks filled and lists the button's link as clickable", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    await clearQueue();
    const id = await campaign(tpl);
    await sweep();
    const job = (await rows(id))[0].job_id!;
    const answer = await compose(job);
    expect(answer.blocks).toEqual([
      { type: "heading", text: expect.stringMatching(/^שלום נמען\d$/) },
      { type: "text", text: "יש לנו חדשות.\nשורה שנייה." },
      { type: "button", label: "לפרטים", url: "https://example.com/offer" },
      { type: "divider" },
    ]);
    expect(answer.links).toEqual(expect.arrayContaining(["https://example.com/offer"]));
    expect(String(answer.text)).toMatch(/^שלום נמען\d\n\nיש לנו חדשות\./);
  });

  it("refuses a button while the platform's outside-link switch holds the business", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    await clearQueue();
    const id = await campaign(tpl);
    await sweep();
    const job = (await rows(id))[0].job_id!;
    await asAdmin((q) => q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]));
    try {
      const tokens = () => asAdmin(async (q) => Number((await q<{ n: string }>("select count(*)::text as n from app.consent_preference_tokens where organization_id = $1", [org])).rows[0].n));
      const before = await tokens();
      expect((await compose(job)).refused).toBe("link_blocked");
      // review 8: refused before any link is minted (the unsubscribe token included)
      expect(await tokens()).toBe(before);
    } finally {
      await asAdmin((q) => q("delete from app.qr_external_blocks where organization_id = $1", [org]));
    }
  });

  it("delta review 5: blocks out of step with the body are not used, so their button is not judged by the outside-link switch", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    // blocks out of step with the body (the composer's own guard: never written so by a person, the check trigger refuses
    // it, so set here as old data with triggers off): the plain body is sent, the blocks are not used
    await asAdmin((q) =>
      q(`set session_replication_role = replica; update public.message_templates set body = 'גוף אחר בלי הבלוקים' where id = '${tpl}'; set session_replication_role = origin`),
    );
    await clearQueue();
    const id = await campaign(tpl);
    await sweep();
    const job = (await rows(id))[0].job_id!;
    await asAdmin((q) => q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]));
    try {
      const answer = await compose(job);
      expect(answer.refused).toBeUndefined();
      expect(answer.blocks).toBeUndefined();
    } finally {
      await asAdmin((q) => q("delete from app.qr_external_blocks where organization_id = $1", [org]));
    }
  });

  it("checks the second subject and keeps the test settings in range", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    const bad = asUser(owner.id, (q) =>
      q("insert into public.campaigns (organization_id, name, channel, segment_id, message_template_id, subject_b) values ($1, 'רע', 'email', $2, $3, 'שלום {שדה לא קיים}')", [org, segment, tpl]),
    );
    expect((await pgError(bad)).hint).toBe("campaign:subject_b");
    const share = asUser(owner.id, (q) =>
      q("insert into public.campaigns (organization_id, name, channel, segment_id, message_template_id, subject_b, ab_share) values ($1, 'רע2', 'email', $2, $3, 'ב', 60)", [org, segment, tpl]),
    );
    expect((await pgError(share)).code).toBe("23514");
  });

  it("sends a test group a/b, holds the rest, and the owner's pick sends them the winner", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    await clearQueue();
    const id = await campaign(tpl, { subject_b: "הצעה מיוחדת ל{שם פרטי}", ab_share: 50, ab_wait_hours: 4 });
    await sweep();
    let r = await rows(id);
    expect(r.filter((x) => x.status === "queued").map((x) => x.variant).sort()).toEqual(["a", "b"]);
    expect(r.filter((x) => x.status === "pending").every((x) => x.variant === null)).toBe(true);
    // a second run before the wait sends nothing more and the campaign is not done
    await clearQueue();
    await sweep();
    r = await rows(id);
    expect(r.filter((x) => x.status === "pending")).toHaveLength(2);
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.campaigns where id = $1", [id])).rows[0].s)).toBe("sending");
    const status = await asUser(manager.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_ab_status($1, $2) as r", [org, id])).rows[0].r);
    expect(status).toMatchObject({ test: true, share: 50, waiting: true, winner: null });
    // the b message's payload and subject
    const bJob = r.find((x) => x.variant === "b")!.job_id!;
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [bJob])).rows[0].p);
    expect(payload.subject_variant).toBe("b");
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null, next_run_at = now() where id = $1", [bJob]));
    const answer = await compose(bJob);
    expect(String(answer.subject)).toMatch(/^פרסומת: הצעה מיוחדת לנמען\d$/);
    // only owners and admins pick
    expect((await pgError(asUser(manager.id, (q) => q("select public.campaign_ab_pick($1, $2, 'a')", [org, id])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("select public.campaign_ab_pick($1, $2, 'b')", [org, id]));
    expect((await pgError(asUser(owner.id, (q) => q("select public.campaign_ab_pick($1, $2, 'a')", [org, id])))).hint).toBe("campaign:ab_not_waiting");
    await sweep();
    r = await rows(id);
    expect(r.filter((x) => x.status === "queued")).toHaveLength(4);
    expect(r.filter((x) => x.variant === "b")).toHaveLength(3);
  });

  it("owner (990) א: counts a campaign email's opens only while the business's switch is on, and decides by them", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    const setSwitch = (on: boolean) =>
      asAdmin((q) =>
        q(
          "insert into public.org_message_settings (organization_id, email_tracking) values ($1, $2) on conflict (organization_id) do update set email_tracking = excluded.email_tracking",
          [org, on],
        ),
      );
    await allow(org, { segments: true, campaigns: true, email_tracking: true });
    // switch off: no pixel
    await setSwitch(false);
    await clearQueue();
    const off = await campaign(tpl);
    await sweep();
    expect(await compose((await rows(off))[0].job_id!)).not.toHaveProperty("tracking");
    // switch on: a pixel; an open counts, and the subject test decides by it after the wait
    await setSwitch(true);
    await clearQueue();
    const id = await campaign(tpl, { subject_b: "נושא ב", ab_share: 50, ab_wait_hours: 1 });
    await sweep();
    const bRow = (await rows(id)).find((x) => x.variant === "b")!;
    const answer = await compose(bRow.job_id!);
    const tracking = answer.tracking as { open: string; links: Record<string, string> };
    expect(tracking.open).toMatch(/^https:\/\/mexuz\.test\/api\/email\/o\/[0-9a-f]{64}$/);
    expect(tracking.links).toEqual({});
    const token = tracking.open.split("/").pop()!;
    await markSent(id, "2 hours");
    await asService((q) => q("select public.email_track($1, 'open', null)", [token]));
    await sweep();
    const c = await asAdmin(async (q) => (await q<Record<string, unknown>>("select ab_winner, ab_decided_how from public.campaigns where id = $1", [id])).rows[0]);
    expect(c).toEqual({ ab_winner: "b", ab_decided_how: "opens" });
    // a card email's rule is unchanged; a campaign payload with another subject is not counted
    const job = (extra: Record<string, unknown>) =>
      asAdmin(async (q) => (await q<{ r: boolean }>("select app.email_tracking_campaign_job($1::jsonb) as r", [JSON.stringify(extra)])).rows[0].r);
    const base = { channel: "email", message_type: "marketing", template_id: tpl, campaign_id: id, campaign_recipient_id: bRow.id, contact_id: contacts[0] };
    expect(await job(base)).toBe(true);
    expect(await job({ ...base, subject_variant: "b" })).toBe(true);
    expect(await job({ ...base, channel: "sms" })).toBe(false);
    expect(await job({ ...base, deal_id: id })).toBe(false);
    await setSwitch(false);
  });

  it("after the wait picks the winner by opens", async () => {
    const tpl = await blockTemplate(BLOCKS, BLOCKS_TEXT);
    await clearQueue();
    const id = await campaign(tpl, { subject_b: "נושא ב", ab_share: 50, ab_wait_hours: 1 });
    await sweep();
    const r = await rows(id);
    const aRow = r.find((x) => x.variant === "a")!;
    // review 7: marked long ago but nothing sent yet: the wait has not begun
    await asAdmin((q) => q("update public.campaigns set ab_test_started_at = now() - interval '5 hours' where id = $1", [id]));
    await asAdmin((q) =>
      q(
        "insert into app.email_tracking_stats (job_id, organization_id, contact_id, email_at, opens, first_open_at, last_open_at) select $1, $2, contact_id, now(), 2, now(), now() from public.campaign_recipients where id = $3",
        [aRow.job_id, org, aRow.id],
      ),
    );
    await sweep();
    expect((await rows(id)).filter((x) => x.status === "pending")).toHaveLength(2);
    // delta review 4: the wait from the test's start passed and nothing was sent: never decided automatically, said so
    const st = await asUser(owner.id, async (q) => (await q<{ r: { nothing_sent: boolean } }>("select public.campaign_ab_status($1, $2) as r", [org, id])).rows[0].r);
    expect(st.nothing_sent).toBe(true);
    await asAdmin((q) => q("delete from app.email_tracking_stats where job_id = $1", [aRow.job_id]));
    // sent 2 hours ago with no opens yet: still waiting for the owner
    await markSent(id, "2 hours");
    await sweep();
    expect((await rows(id)).filter((x) => x.status === "pending")).toHaveLength(2);
    await asAdmin((q) =>
      q(
        "insert into app.email_tracking_stats (job_id, organization_id, contact_id, email_at, opens, first_open_at, last_open_at) select $1, $2, contact_id, now(), 2, now(), now() from public.campaign_recipients where id = $3",
        [aRow.job_id, org, aRow.id],
      ),
    );
    await sweep();
    const c = await asAdmin(async (q) => (await q<Record<string, unknown>>("select ab_winner, ab_decided_how from public.campaigns where id = $1", [id])).rows[0]);
    expect(c).toEqual({ ab_winner: "a", ab_decided_how: "opens" });
    const after = await rows(id);
    expect(after.filter((x) => x.status === "queued")).toHaveLength(4);
    const counts = await asUser(owner.id, async (q) => (await q<{ r: { counts: Record<string, { opened: number }> } }>("select public.campaign_ab_status($1, $2) as r", [org, id])).rows[0].r);
    expect(counts.counts.a.opened).toBe(1);
  });
});
