import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Upload = { index: number; id: string; path: string };

/**
 * CAP-14 / EML-03 / EML-04 follow-up, owner (784) א (migration _inbound_email_attachments.sql): the attachments of an inbound
 * email are kept as record files, of ALLOWED_TYPES only and inside the storage quota. public.email_inbound judges each listed
 * attachment and answers a minted path for each accepted one; the webhook uploads there and calls
 * public.email_attachment_record (service_role only), which keeps a confirmed record file only when the object is exactly
 * what was declared. Nothing crosses businesses; the files follow every record-file rule.
 */
describe("inbound email attachments (owner (784) א)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let intake: string;
  let seq = (process.pid % 100000) * 1000 + 500;
  const mid = () => `<att${(seq += 1)}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>, aligned = true) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r);
  const record = (id: unknown, outcome: string, code: string | null = null) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_attachment_record($1, $2, $3) as r", [id, outcome, code])).rows[0].r);
  const upload = (path: unknown, size: number, mime: string) =>
    asAdmin((q) =>
      q("insert into storage.objects (bucket_id, name, metadata) values ('record-files', $1, jsonb_build_object('size', $2::bigint, 'mimetype', $3::text))", [
        path,
        size,
        mime,
      ]),
    );
  const orphanQueued = (path: unknown) => asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1", [path]));
  const rowOf = (id: unknown) =>
    asAdmin(async (q) => (await q<Answer>("select state, code, file_id, file_name, declared_mime, declared_size from app.email_attachments where id = $1", [id])).rows[0]);
  const emailOf = (leadOrContact: "lead_id" | "contact_id", id: string) =>
    asAdmin(
      async (q) =>
        (await q<{ message_id: string; attachment_count: number; attachment_file_ids: string[]; attachments_not_stored: Answer; lead_id: string | null; contact_id: string | null }>(
          `select message_id, attachment_count, attachment_file_ids, attachments_not_stored, lead_id, contact_id from public.email_messages where ${leadOrContact} = $1 order by created_at desc limit 1`,
          [id],
        )).rows[0],
    );
  const leadByEmail = (o: string, email: string) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and email = $2", [o, email])).rows[0]?.id);
  const pdf = (name = "הצעה.pdf", size = 1200) => ({ filename: name, content_type: "application/pdf", size });

  beforeAll(async () => {
    owner = await createUser("eat-owner");
    org = await createOrg(owner.id, "עסק הקבצים");
    outsider = await createUser("eat-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    intake = await asUser(owner.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'on') as r", [org])).rows[0].r.local_part);
  });

  it("only the server role records; no client reads the attachment rows", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_attachment_record(gen_random_uuid(), 'uploaded', null)")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.email_attachments")))).code).toBe("42501");
    expect(await record("00000000-0000-4000-8000-000000000000", "uploaded")).toEqual({ status: "gone" });
    expect(await record(null, "uploaded")).toEqual({ refused: "invalid" });
  });

  it("judges each attachment on arrival; an accepted one is kept as a confirmed record file only when the object matches", async () => {
    const answer = await inbound(intake, {
      id: mid(),
      from: { address: "files1@cust.example", name: "לקוחה" },
      subject: "קבצים",
      attachments: 6,
      attachment_files: [
        pdf("../../etc/" + "חוזה" + String.fromCharCode(0x202e) + "fdp.pdf"),
        { filename: "virus.exe", content_type: "application/x-msdownload", size: 100 },
        { filename: "ריק.pdf", content_type: "application/pdf", size: 0 },
        { filename: "ענק.pdf", content_type: "application/pdf", size: 26214401 },
        { filename: null, content_type: "image/JPEG; charset=binary", size: 2048 },
        "not an object",
      ],
    });
    expect(answer.status).toBe("stored");
    const uploads = answer.uploads as Upload[];
    expect(uploads.map((u) => u.index)).toEqual([0, 4]);
    for (const u of uploads) expect(u.path).toMatch(new RegExp(`^${org}/[0-9a-f-]{36}$`));
    const lead = (await leadByEmail(org, "files1@cust.example"))!;
    expect(await emailOf("lead_id", lead)).toMatchObject({ attachment_count: 6, attachment_file_ids: [], attachments_not_stored: { type: 2, size: 2 } });
    // the sender's name loses its path and bidi characters; a missing name gets a plain one with the type's extension
    expect(await rowOf(uploads[0].id)).toMatchObject({ state: "pending", file_name: "חוזהfdp.pdf", declared_mime: "application/pdf" });
    expect(await rowOf(uploads[1].id)).toMatchObject({ state: "pending", file_name: "קובץ מצורף 5.jpg", declared_mime: "image/jpeg" });

    // the first: exactly as declared -> a confirmed record file of the lead, no uploader
    await upload(uploads[0].path, 1200, "application/pdf");
    expect(await record(uploads[0].id, "uploaded")).toEqual({ status: "stored" });
    const fileId = uploads[0].path.split("/")[1];
    const file = await asAdmin(
      async (q) => (await q<Answer>("select lead_id, contact_id, uploaded_by, unconfirmed_since, name, size_bytes, mime_type, storage_path from public.files where id = $1", [fileId])).rows[0],
    );
    expect(file).toEqual({ lead_id: lead, contact_id: null, uploaded_by: null, unconfirmed_since: null, name: "חוזהfdp.pdf", size_bytes: "1200", mime_type: "application/pdf", storage_path: uploads[0].path });
    expect((await emailOf("lead_id", lead)).attachment_file_ids).toEqual([fileId]);
    expect(await record(uploads[0].id, "uploaded")).toEqual({ status: "finished" });
    // the record's reader reads the file; another business never does
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.files where id = $1", [fileId]))).toBe(1);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.files where id = $1", [fileId]))).toBe(0);

    // the second: another type than declared -> not stored, its path to the orphan cleanup
    await upload(uploads[1].path, 2048, "image/png");
    expect(await record(uploads[1].id, "uploaded")).toEqual({ status: "not_stored", code: "type" });
    expect(await orphanQueued(uploads[1].path)).toBe(1);
    expect((await emailOf("lead_id", lead)).attachments_not_stored).toEqual({ type: 3, size: 2 });
    expect(await orphanQueued(uploads[0].path)).toBe(0);
  });

  it("a size that differs, a missing object, a provider failure and the time window end the row not stored", async () => {
    const answer = await inbound(intake, {
      id: mid(),
      from: { address: "files2@cust.example" },
      attachments: 4,
      attachment_files: [pdf("a.pdf", 500), pdf("b.pdf", 500), pdf("c.pdf", 500), pdf("d.pdf", 500)],
    });
    const [a, b, c, d] = answer.uploads as Upload[];
    await upload(a.path, 499, "application/pdf");
    expect(await record(a.id, "uploaded")).toEqual({ status: "not_stored", code: "size" });
    expect(await record(b.id, "uploaded")).toEqual({ status: "not_stored", code: "provider" });
    expect(await record(c.id, "not_stored", "anything")).toEqual({ status: "not_stored", code: "provider" });
    expect(await record(c.id, "bogus")).toEqual({ status: "finished" });
    expect(await record(d.id, "bogus")).toEqual({ refused: "invalid" });
    await asAdmin((q) => q("update app.email_attachments set created_at = now() - interval '16 minutes' where id = $1", [d.id]));
    await upload(d.path, 500, "application/pdf");
    expect(await record(d.id, "uploaded")).toEqual({ status: "not_stored", code: "expired" });
    expect(await orphanQueued(d.path)).toBe(1);
    const lead = (await leadByEmail(org, "files2@cust.example"))!;
    expect((await emailOf("lead_id", lead)).attachments_not_stored).toEqual({ size: 1, provider: 2, expired: 1 });
  });

  it("the sweep ends rows still pending past the window", async () => {
    const answer = await inbound(intake, { id: mid(), from: { address: "files3@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    const [u] = answer.uploads as Upload[];
    await asAdmin((q) => q("select app.sweep_email_attachments()"));
    expect(await rowOf(u.id)).toMatchObject({ state: "pending" });
    await asAdmin((q) => q("update app.email_attachments set created_at = now() - interval '1 hour' where id = $1", [u.id]));
    await asAdmin((q) => q("select app.sweep_email_attachments()"));
    expect(await rowOf(u.id)).toMatchObject({ state: "not_stored", code: "expired" });
    expect(await orphanQueued(u.path)).toBe(1);
  });

  it("at most 10 an email; a business's daily limit and its storage quota hold", async () => {
    const many = Array.from({ length: 12 }, (_, i) => pdf(`${i}.pdf`, 100));
    const answer = await inbound(intake, { id: mid(), from: { address: "files4@cust.example" }, attachments: 12, attachment_files: many });
    expect((answer.uploads as Upload[]).length).toBe(10);
    const lead = (await leadByEmail(org, "files4@cust.example"))!;
    expect((await emailOf("lead_id", lead)).attachments_not_stored).toEqual({ too_many: 2 });

    // the quota: none left
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"storage_gb": 0}' where organization_id = $1`, [org]));
    const full = await inbound(intake, { id: mid(), from: { address: "files5@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    expect(full).toEqual({ status: "stored" });
    expect((await emailOf("lead_id", (await leadByEmail(org, "files5@cust.example"))!)).attachments_not_stored).toEqual({ quota: 1 });
    // a quota that ran out between the arrival and the upload
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = '{}' where organization_id = $1", [org]));
    const late = await inbound(intake, { id: mid(), from: { address: "files6@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    const [u] = late.uploads as Upload[];
    await upload(u.path, 1200, "application/pdf");
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"storage_gb": 0}' where organization_id = $1`, [org]));
    expect(await record(u.id, "uploaded")).toEqual({ status: "not_stored", code: "quota" });
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = '{}' where organization_id = $1", [org]));

    // the daily limit: 500 kept or pending a business a UTC day (rows of another business never count)
    const msg = (await emailOf("lead_id", lead)).message_id;
    await asAdmin((q) =>
      q(
        `insert into app.email_attachments (organization_id, message_id, position, file_name, state, done_at)
         select $1, $2, 0, 'x', 'stored', now() from generate_series(1, 500 - (select count(*)::int from app.email_attachments
           where organization_id = $1 and state in ('pending', 'stored') and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'))`,
        [org, msg],
      ),
    );
    const capped = await inbound(intake, { id: mid(), from: { address: "files7@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    expect(capped).toEqual({ status: "stored" });
    expect((await emailOf("lead_id", (await leadByEmail(org, "files7@cust.example"))!)).attachments_not_stored).toEqual({ daily_limit: 1 });
    const other = await asUser(outsider.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'on') as r", [otherOrg])).rows[0].r.local_part);
    const elsewhere = await inbound(other, { id: mid(), from: { address: "files8@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    expect((elsewhere.uploads as Upload[]).length).toBe(1);
    await asAdmin((q) => q("delete from app.email_attachments where organization_id = $1 and file_name = 'x'", [org]));
  });

  it("a record in the bin gets nothing; a pending row whose record is purged sends its path to the orphan cleanup", async () => {
    const answer = await inbound(intake, { id: mid(), from: { address: "files9@cust.example" }, attachments: 2, attachment_files: [pdf("1.pdf"), pdf("2.pdf")] });
    const [u1, u2] = answer.uploads as Upload[];
    const lead = (await leadByEmail(org, "files9@cust.example"))!;
    await asUser(owner.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    await upload(u1.path, 1200, "application/pdf");
    expect(await record(u1.id, "uploaded")).toEqual({ status: "not_stored", code: "record_gone" });
    expect(await orphanQueued(u1.path)).toBe(1);
    expect(await orphanQueued(u2.path)).toBe(0);
    await asAdmin((q) => q("delete from public.leads where id = $1", [lead]));
    expect(await orphanQueued(u2.path)).toBe(1);
    expect(await record(u2.id, "uploaded")).toEqual({ status: "gone" });
  });

  it("a stored file follows its email when the lead is converted; purging the lead keeps it", async () => {
    const answer = await inbound(intake, { id: mid(), from: { address: "files10@cust.example" }, attachments: 1, attachment_files: [pdf()] });
    const [u] = answer.uploads as Upload[];
    await upload(u.path, 1200, "application/pdf");
    expect(await record(u.id, "uploaded")).toEqual({ status: "stored" });
    const lead = (await leadByEmail(org, "files10@cust.example"))!;
    const fileId = u.path.split("/")[1];
    const converted = await asUser(
      owner.id,
      async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false, null, null) as r", [lead])).rows[0].r,
    );
    const file = () => asAdmin(async (q) => (await q<Answer>("select lead_id, contact_id from public.files where id = $1", [fileId])).rows[0]);
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
    await asAdmin((q) => q("delete from public.leads where id = $1", [lead]));
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
    expect((await emailOf("contact_id", converted.contact_id)).attachment_file_ids).toEqual([fileId]);
  });

  it("a BCC email keeps its attachments once, as files of its first entry", async () => {
    const bcc = await asUser(owner.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_bcc_address($1) as r", [org])).rows[0].r.local_part);
    const one = await insertLead(owner.id, org, { email: "bcc-one@cust.example" });
    const two = await insertLead(owner.id, org, { email: "bcc-two@cust.example" });
    const answer = await inbound(bcc, {
      id: mid(),
      from: { address: owner.email },
      to: ["bcc-one@cust.example", "bcc-two@cust.example"],
      subject: "מצורף",
      attachments: 1,
      attachment_files: [pdf("bcc.pdf", 700)],
    });
    expect(answer).toMatchObject({ status: "stored", entries: 2 });
    const [u] = answer.uploads as Upload[];
    await upload(u.path, 700, "application/pdf");
    expect(await record(u.id, "uploaded")).toEqual({ status: "stored" });
    const file = await asAdmin(
      async (q) =>
        (await q<{ lead_id: string; activity_id: string; type: string; entry_lead: string }>(
          "select f.lead_id, f.activity_id, a.type, a.lead_id as entry_lead from public.files f join public.activities a on a.id = f.activity_id where f.id = $1",
          [u.path.split("/")[1]],
        )).rows[0],
    );
    expect(file.type).toBe("email");
    expect(file.lead_id).toBe(file.entry_lead);
    expect([one, two]).toContain(file.lead_id);
    expect(await asAdmin((q) => count(q, "select 1 from public.files where lead_id = any($1) and name = 'bcc.pdf'", [[one, two]]))).toBe(1);
    // delta review: BCC mail (aligned, the person's own sign-in address) is proven for the byte caps
    expect(await asAdmin(async (q) => (await q<{ p: boolean }>("select sender_proven as p from app.email_attachments where id = $1", [u.id])).rows[0].p)).toBe(true);
  });

  it("an email whose sender is unproven and matches an existing record keeps no attachment there", async () => {
    const lead = await insertLead(owner.id, org, { email: "known@cust.example" });
    const answer = await inbound(intake, { id: mid(), from: { address: "known@cust.example" }, attachments: 1, attachment_files: [pdf()] }, false);
    expect(answer).toEqual({ status: "stored" });
    expect(await asAdmin((q) => count(q, "select 1 from public.email_messages where lead_id = $1", [lead]))).toBe(0);
  });

  it("independent review: daily byte caps (500 MB, 100 MB from an unproven sender) and 5 MB a file from an unproven sender", async () => {
    // the real numbers, and a transaction may only lower them
    const caps = await asAdmin(async (q) => {
      await q("select set_config('app.email_attachments_daily_bytes', '999999999999', true)");
      return (await q<Answer>("select total::text, unproven::text, unproven_file::text from app.email_attachments_daily_bytes()")).rows[0];
    });
    expect(caps).toEqual({ total: "524288000", unproven: "104857600", unproven_file: "5242880" });
    const boss = await createUser("eat-bytes");
    const o = await createOrg(boss.id, "עסק הבתים");
    const local = await asUser(boss.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'on') as r", [o])).rows[0].r.local_part);
    const send = (email: Record<string, unknown>, aligned: boolean, settings: Record<string, string> = {}) =>
      asService(async (q) => {
        for (const [k, v] of Object.entries(settings)) await q("select set_config($1, $2, true)", [k, v]);
        return (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r;
      });
    const notStored = async (address: string) =>
      (await emailOf("lead_id", (await leadByEmail(o, address))!)).attachments_not_stored;
    // a leads- email is never proven (delta review): a file over 5 MB is not taken (`size`), aligned or not
    const big = { filename: "big.pdf", content_type: "application/pdf", size: 6 * 1024 * 1024 };
    expect(await send({ id: mid(), from: { address: "big1@cust.example" }, attachments: 1, attachment_files: [big] }, false)).toEqual({ status: "stored" });
    expect(await notStored("big1@cust.example")).toEqual({ size: 1 });
    expect(await send({ id: mid(), from: { address: "big2@cust.example" }, attachments: 1, attachment_files: [big] }, true)).toEqual({ status: "stored" });
    expect(await notStored("big2@cust.example")).toEqual({ size: 1 });
    // the unproven day cap (lowered here to 3,000 bytes): the third 1,200-byte file is over it
    const three = [pdf("1.pdf"), pdf("2.pdf"), pdf("3.pdf")];
    const unproven = await send({ id: mid(), from: { address: "cap1@cust.example" }, attachments: 3, attachment_files: three }, false, {
      "app.email_attachments_unproven_bytes": "3000",
    });
    expect((unproven.uploads as Upload[]).length).toBe(2);
    expect(await notStored("cap1@cust.example")).toEqual({ daily_limit: 1 });
    // the whole day's cap counts what is already kept or pending today (2,400 bytes): lowered just above it
    const total = await send({ id: mid(), from: { address: "cap2@cust.example" }, attachments: 2, attachment_files: [pdf("4.pdf"), pdf("5.pdf")] }, true, {
      "app.email_attachments_daily_bytes": String(2400 + 1200),
    });
    expect((total.uploads as Upload[]).length).toBe(1);
    expect(await notStored("cap2@cust.example")).toEqual({ daily_limit: 1 });
  });

  it("delta review: a leads- email is never proven; a reply is proven by its raw DMARC verdict", async () => {
    const proven = async (uploads: unknown) =>
      asAdmin(async (q) => (await q<{ p: boolean }>("select sender_proven as p from app.email_attachments where id = $1", [(uploads as Upload[])[0].id])).rows[0].p);
    // CAP-14: an aligned stranger (every mailbox provider passes DMARC) still counts as unproven
    const lead = await inbound(intake, { id: mid(), from: { address: "aligned-stranger@cust.example" }, attachments: 1, attachment_files: [pdf("a.pdf")] }, true);
    expect(lead.status).toBe("stored");
    expect(await proven(lead.uploads)).toBe(false);
    // EML-04: the reply token limits who can write there, so the provider's raw verdict decides
    const recordLead = await insertLead(owner.id, org, { full_name: "משיבה", email: "replier@cust.example", owner_id: owner.id });
    const token = async () => {
      const job = await asAdmin(async (q) =>
        (
          await q<{ id: string; lease_id: string }>(
            `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
             values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
            [org, JSON.stringify({ channel: "email", lead_id: recordLead, message_type: "requested_document" })],
          )
        ).rows[0],
      );
      const local = await asAdmin(async (q) => (await q<{ l: string }>("select app.email_reply_token_mint($1, $2, $3) as l", [job.id, job.lease_id, owner.id])).rows[0].l);
      await asAdmin((q) =>
        q(
          "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id) values ($1, $2, 'email', 'outbound', 'sent', 'resend', $3, $4)",
          [org, recordLead, `out-att-${seq}`, job.id],
        ),
      );
      return local;
    };
    const unaligned = await inbound(await token(), { id: mid(), from: { address: "replier@cust.example" }, attachments: 1, attachment_files: [pdf("r1.pdf")] }, false);
    expect(unaligned.status).toBe("stored");
    expect(await proven(unaligned.uploads)).toBe(false);
    const aligned = await inbound(await token(), { id: mid(), from: { address: "replier@cust.example" }, attachments: 1, attachment_files: [pdf("r2.pdf")] }, true);
    expect(aligned.status).toBe("stored");
    expect(await proven(aligned.uploads)).toBe(true);
  });

  it("delta review: the unproven and per-file caps may only be lowered; earlier days are left out of the sums", async () => {
    const caps = await asAdmin(async (q) => {
      await q("select set_config('app.email_attachments_unproven_bytes', '999999999999', true)");
      await q("select set_config('app.email_attachments_unproven_file_bytes', '999999999999', true)");
      return (await q<Answer>("select unproven::text, unproven_file::text from app.email_attachments_daily_bytes()")).rows[0];
    });
    expect(caps).toEqual({ unproven: "104857600", unproven_file: "5242880" });
    const lowered = await asAdmin(async (q) => {
      await q("select set_config('app.email_attachments_unproven_bytes', '1000', true)");
      await q("select set_config('app.email_attachments_unproven_file_bytes', '500', true)");
      return (await q<Answer>("select unproven::text, unproven_file::text from app.email_attachments_daily_bytes()")).rows[0];
    });
    expect(lowered).toEqual({ unproven: "1000", unproven_file: "500" });
    // a fresh business: yesterday's kept bytes do not count against today
    const boss = await createUser("eat-days");
    const o = await createOrg(boss.id, "עסק הימים");
    const local = await asUser(boss.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'on') as r", [o])).rows[0].r.local_part);
    const send = (address: string, name: string) =>
      asService(async (q) => {
        await q("select set_config('app.email_attachments_unproven_bytes', '1500', true)");
        return (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [
          local,
          JSON.stringify({ id: mid(), from: { address }, attachments: 1, attachment_files: [pdf(name)] }),
        ])).rows[0].r;
      });
    const first = await send("day1@cust.example", "d1.pdf");
    expect((first.uploads as Upload[]).length).toBe(1);
    // today again: 1,200 + 1,200 is over the lowered 1,500
    const second = await send("day2@cust.example", "d2.pdf");
    expect(second).toEqual({ status: "stored" });
    // the earlier rows moved to yesterday: today's sum is empty again
    await asAdmin((q) => q("update app.email_attachments set created_at = created_at - interval '1 day' where organization_id = $1", [o]));
    const third = await send("day3@cust.example", "d3.pdf");
    expect((third.uploads as Upload[]).length).toBe(1);
  });

  it("only the server role calls the record; the bodies are the reviewed ones", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name,
                    md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid)) as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'public' and p.proname = 'email_attachment_record')
                 or (n.nspname = 'app' and p.proname in ('email_attachments_note', 'email_attachment_end', 'email_attachment_count_skip',
                                                          'email_attachment_name', 'email_attachments_per_email', 'email_attachments_daily_limit',
                                                          'email_attachment_max_bytes', 'email_attachment_window', 'email_attachment_row_gone',
                                                          'email_attachment_files_follow', 'sweep_email_attachments',
                                                          'email_attachments_daily_bytes'))
              order by 1`,
          )
        ).rows,
    );
    // owner (784) א (migration _inbound_email_attachments.sql): a change to any of these needs a fresh independent review
    // against hard rule 5's conditions (service_role only, the record's own file, the quota, ALLOWED_TYPES)
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: row.name.startsWith("public.") });
    }
  });
});

const REVIEWED_MD5: Record<string, string> = {
  "app.email_attachment_count_skip": "eea579d1459cb57cfcd74ddf72359e04",
  "app.email_attachment_end": "edd3017cd9c9b769a6ce23336ae5e42b",
  "app.email_attachment_files_follow": "0b250a6a7b2ffadf5ebbce8c86bfc557",
  "app.email_attachment_max_bytes": "aab3203f3fc33b770038cd355a1bc814",
  "app.email_attachment_name": "4648c3b800c18b46e2f2a7ac2f06d9df",
  "app.email_attachment_row_gone": "0536e8a99fff566b779de09b82f07be8",
  "app.email_attachment_window": "72d99c60321c11a83ef9b1379ba30212",
  "app.email_attachments_daily_limit": "bf1759cad371a5c31b3997911b31b23f",
  // the independent review: the sender's verdict and the daily byte caps (500 MB, 100 MB unproven, 5 MB an unproven file)
  "app.email_attachments_daily_bytes": "4f4d277178907707e148676dbf2a28ef",
  // delta review (was 5bdd1239…): one advisory lock per business before the day's sums
  "app.email_attachments_note": "34435dae2c537ceb86b7ca606ae1eb89",
  "app.email_attachments_per_email": "b6e2da9337cb1b2d6186589467a44403",
  "app.sweep_email_attachments": "ffd250c0d010164523430f8fd16a4f7f",
  // EML-07 review (_shared_inbox_review.sql, 021911; was c7586b17…): 021557's body; an attachment is kept under either inbound
  // key (email_inbound or shared_inbox); nothing else
  // merge into merge/w5-n5 (was 14773748…): only the renumbered comment inside the body (021882 -> 021911)
  "public.email_attachment_record": "665d579fb56701fe629f15f6257774e4",
};
