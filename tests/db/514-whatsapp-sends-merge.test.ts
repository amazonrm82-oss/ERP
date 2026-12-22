import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * RVW-209 (ד) remainder: a merge carries the duplicate's WhatsApp sends (app.whatsapp_sends and its job's payload) to the
 * kept record, or the kept lead's contact when it is converted; the composer then judges the kept record as for any send.
 * Another business's sends are never touched.
 */
describe("a merge moves the duplicate's WhatsApp sends (RVW-209 ד)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string, otherNumber: string;
  let tpl: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  const phone = () => `9725${String(60000000 + next()).slice(-8)}`;
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;

  const inbound = (num: string, messages: unknown[]) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [num, JSON.stringify(messages)])).rows[0].r);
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
    await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [id]));
  };
  const load = (o: string, amount: number) => asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', $2, null, null, null, null)", [o, amount]));
  const send = (who: U, o: string, kind: string, record: string, text: string | null, template: string | null = null, vars: string[] | null = null) =>
    asUser(who.id, async (q) => (await q<{ r: Answer }>("select public.whatsapp_send($1, $2, $3, $4, $5, $6) as r", [o, kind, record, text, template, vars])).rows[0].r);
  const approvedTemplate = async (who: U, o: string) => {
    const id = await asUser(who.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, 'he', 'utility', 'התור שלך נקבע.') returning id",
          [o, `merge_${next()}`],
        )
      ).rows[0].id,
    );
    await asUser(who.id, (q) => q("select public.whatsapp_template_submit($1, $2)", [o, id]));
    return id;
  };
  const claim = async (jobId: string): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).rows[0].r);
  const state = (jobId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ payload: Answer; lead_id: string | null; contact_id: string | null }>(
          "select j.payload, s.lead_id, s.contact_id from app.jobs j left join app.whatsapp_sends s on s.job_id = j.id where j.id = $1",
          [jobId],
        )
      ).rows[0],
    );
  const merge = (type: "lead" | "contact", keep: string, dup: string) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}')", [org, type, keep, dup]));
  const newContact = (o: string, who: U, name: string, tel: string) =>
    asUser(who.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, $2, $3) returning id", [o, name, `+${tel}`])).rows[0].id);

  beforeAll(async () => {
    owner = await createUser("wsm-owner");
    org = await createOrg(owner.id, "עסק מיזוג שליחות");
    member = await addMember(org, owner.id, "member", "wsm-member");
    outsider = await createUser("wsm-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    number = String(300000000000 + next());
    otherNumber = String(300000000000 + next());
    await connect(owner, org, number);
    await connect(outsider, otherOrg, otherNumber);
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
    await load(org, 10000);
    await load(otherOrg, 10000);
    tpl = await approvedTemplate(owner, org);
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

  it("a waiting template send to the duplicate lead moves to the kept lead and is composed for it; another business untouched", async () => {
    const keepPhone = phone();
    const keep = await insertLead(member.id, org, { full_name: "נשמר", phone: `+${keepPhone}`, owner_id: member.id });
    const dup = await insertLead(member.id, org, { full_name: "כפיל", phone: `+${phone()}`, owner_id: member.id });
    const sent = await send(member, org, "lead", dup, null, tpl, []);
    const jobId = sent.job_id as string;

    // another business's waiting send on its own lead
    const otherTpl = await approvedTemplate(outsider, otherOrg);
    const otherLead = await insertLead(outsider.id, otherOrg, { full_name: "זר", phone: `+${phone()}`, owner_id: outsider.id });
    const otherJob = (await send(outsider, otherOrg, "lead", otherLead, null, otherTpl, [])).job_id as string;
    const otherBefore = await state(otherJob);

    await merge("lead", keep, dup);
    const moved = await state(jobId);
    expect(moved).toMatchObject({ lead_id: keep, contact_id: null });
    expect(moved.payload).toEqual({ channel: "whatsapp", lead_id: keep, message_type: "requested_document", sent_by_user_id: member.id });
    expect(await state(otherJob)).toEqual(otherBefore);

    const job = await claim(jobId);
    expect(await compose(job)).toMatchObject({ to: `+${keepPhone}`, kind: "template", phone_number_id: number });
  });

  it("free text inside the window moves with the duplicate's inbound texts and goes to the number the customer wrote from", async () => {
    const from = phone();
    const dup = await insertLead(member.id, org, { full_name: "כפיל טקסט", phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.MS${next()}=`, from, type: "text", body: "היי" }]);
    const keep = await insertLead(member.id, org, { full_name: "נשמר טקסט", phone: `+${from}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, "תשובה")).job_id as string;

    await merge("lead", keep, dup);
    expect(await state(jobId)).toMatchObject({ lead_id: keep, payload: { lead_id: keep } });
    const job = await claim(jobId);
    expect(await compose(job)).toMatchObject({ to: `+${from}`, kind: "text", text: "תשובה" });
  });

  it("a kept lead that is converted takes the duplicate's sends onto its contact (RVW-196's branch)", async () => {
    const contactPhone = phone();
    const contact = await newContact(org, owner, "איש הקשר", contactPhone);
    const keep = await insertLead(owner.id, org, { full_name: "נשמר מומר" });
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [keep, contact]));
    const dup = await insertLead(member.id, org, { full_name: "כפיל מומר", phone: `+${phone()}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;

    await merge("lead", keep, dup);
    const moved = await state(jobId);
    expect(moved).toMatchObject({ lead_id: null, contact_id: contact });
    expect(moved.payload).toEqual({ channel: "whatsapp", contact_id: contact, message_type: "requested_document", sent_by_user_id: member.id });
    const job = await claim(jobId);
    expect(await compose(job)).toMatchObject({ to: `+${contactPhone}`, kind: "template" });
  });

  it("a contact merge moves the duplicate contact's waiting send; an ended job's row moves without its payload", async () => {
    const keepPhone = phone();
    const keep = await newContact(org, owner, "נשמר", keepPhone);
    const dup = await newContact(org, owner, "כפיל", phone());
    const waiting = (await send(member, org, "contact", dup, null, tpl, [])).job_id as string;
    const ended = (await send(member, org, "contact", dup, null, tpl, [])).job_id as string;
    await asAdmin((q) => q("update app.jobs set status = 'refused', finished_at = now(), last_error = 'refused:test' where id = $1", [ended]));

    await merge("contact", keep, dup);
    expect(await state(waiting)).toMatchObject({ contact_id: keep, payload: { contact_id: keep } });
    expect(await state(ended)).toMatchObject({ contact_id: keep, payload: { contact_id: dup } });
    const job = await claim(waiting);
    expect(await compose(job)).toMatchObject({ to: `+${keepPhone}`, kind: "template" });
  });

  it("the trigger function has no grants, skips locked rows and reads only the entry's business", async () => {
    // the trigger reads only the merge's own business and its duplicate; it never names a record of another business
    const fn = await asAdmin(async (q) => (await q<{ d: string }>("select pg_get_functiondef('app.merge_whatsapp_sends()'::regprocedure) as d")).rows[0].d);
    expect(fn).toContain("skip locked");
    expect(fn).toContain("new.organization_id");
    const grants = await asAdmin(async (q) =>
      (await q<{ r: string }>("select grantee as r from information_schema.routine_privileges where routine_schema = 'app' and routine_name = 'merge_whatsapp_sends' and grantee <> 'postgres'")).rows,
    );
    expect(grants).toEqual([]);
  });
});
