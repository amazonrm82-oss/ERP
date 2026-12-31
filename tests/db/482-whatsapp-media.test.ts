import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * WA-05 (owner (769) א): inbound WhatsApp media. public.whatsapp_inbound notes a media item and queues one job
 * `whatsapp.media` (ids only); the worker's two service_role calls, public.whatsapp_media_claim and
 * public.whatsapp_media_record, keep the file ONLY on the record the message belongs to, inside the storage quota, of an
 * allowed type; a location keeps its point. Nothing beyond what is needed is answered, no business reaches another's rows.
 */
describe("WhatsApp inbound media (WA-05)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string, otherNumber: string;
  let conn: string;
  let seq = (process.pid % 100000) * 1000 + 500;
  const next = () => (seq += 1);
  const msgId = () => `wamid.MEDIA${next()}AAA=`;
  const phone = () => `9725${String(50000000 + next()).slice(-8)}`;

  const inbound = (num: string, messages: unknown[]) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [num, JSON.stringify(messages)])).rows[0].r);
  const connect = async (who: U, o: string, num: string) => {
    const made = await asUser(who.id, async (q) => {
      const id = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [o, num],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, id, envelope(`VG9rZW4${o.slice(0, 4)}`)]);
      return id;
    });
    await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [made]));
    return made;
  };
  const served = (on: boolean) =>
    asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = $1 where kind = 'whatsapp.media'", [on ? new Date() : null]));
  const textRow = (providerId: string) =>
    asAdmin(
      async (q) =>
        (
          await q<Answer>(
            `select w.id, w.organization_id, w.lead_id, w.contact_id, w.message_type, w.body, w.media_state, w.media_code, w.media_file_id,
                    w.latitude, w.longitude
               from public.messages m join public.whatsapp_messages w on w.organization_id = m.organization_id and w.message_id = m.id
              where m.provider = 'whatsapp_cloud' and m.provider_message_id = $1`,
            [providerId],
          )
        ).rows[0],
    );
  const mediaRow = (wm: unknown) =>
    asAdmin(async (q) => (await q<Answer>("select * from app.whatsapp_media where whatsapp_message_id = $1", [wm])).rows[0]);
  const job = (id: unknown) => asAdmin(async (q) => (await q<Answer>("select kind, payload, status, organization_id from app.jobs where id = $1", [id])).rows[0]);
  // the worker's claim, as claim_jobs would hand it (attempt counted, a live lease)
  const lease = (jobId: unknown, attempts?: number) =>
    asAdmin(
      async (q) =>
        (
          await q<{ lease: string }>(
            `update app.jobs set status = 'running', attempts = coalesce($2, attempts + 1), lease_id = gen_random_uuid(),
                    locked_until = now() + interval '5 minutes', started_at = now()
              where id = $1 returning lease_id as lease`,
            [jobId, attempts ?? null],
          )
        ).rows[0].lease,
    );
  const claim = (jobId: unknown, l: string) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_media_claim($1, $2) as r", [jobId, l])).rows[0].r);
  const record = (jobId: unknown, l: string, outcome: string, size: number | null = null, mime: string | null = null, code: string | null = null) =>
    asService(
      async (q) =>
        (await q<{ r: Answer }>("select public.whatsapp_media_record($1, $2, $3, $4, $5, $6) as r", [jobId, l, outcome, size, mime, code])).rows[0].r,
    );
  const upload = (path: unknown, size: number, mime: string) =>
    asAdmin((q) =>
      q("insert into storage.objects (bucket_id, name, metadata) values ('record-files', $1, jsonb_build_object('size', $2::bigint, 'mimetype', $3::text))", [
        path,
        size,
        mime,
      ]),
    );
  const image = (from: string, id = msgId(), mime = "image/jpeg") => ({
    id,
    from,
    type: "image",
    body: "הנה התמונה",
    media: { id: `media-${next()}`, mime_type: mime },
  });
  const orphanQueued = (path: unknown) => asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1", [path]));

  beforeAll(async () => {
    owner = await createUser("wam-owner");
    org = await createOrg(owner.id, "עסק המדיה");
    member = await addMember(org, owner.id, "member", "wam-member");
    outsider = await createUser("wam-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    number = String(200000000000 + next());
    otherNumber = String(200000000000 + next());
    conn = await connect(owner, org, number);
    await connect(outsider, otherOrg, otherNumber);
    await served(true);
  });

  it("an image is noted and queued with ids only; the worker's claim answers only what the download needs", async () => {
    const id = msgId();
    expect(await inbound(number, [image(phone(), id, "image/jpeg; charset=binary")])).toMatchObject({ status: "ok", received: 1 });
    const row = await textRow(id);
    expect(row).toMatchObject({ message_type: "image", body: "הנה התמונה", media_state: "pending", media_code: null, media_file_id: null });
    const media = await mediaRow(row.id);
    expect(media).toMatchObject({ state: "pending", declared_mime: "image/jpeg", message_type: "image", integration_id: conn });
    const j = await job(media.job_id);
    expect(j).toEqual({ kind: "whatsapp.media", payload: { media_row_id: media.id }, status: "queued", organization_id: org });

    const l = await lease(media.job_id);
    // a lease that is not live, or another job's, is refused; only the server role calls
    expect(await claim(media.job_id, "00000000-0000-4000-8000-000000000000")).toEqual({ refused: "stale" });
    expect((await pgError(asUser(owner.id, (q) => q("select public.whatsapp_media_claim($1, $2)", [media.job_id, l])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.whatsapp_media_record($1, $2, 'retry')", [media.job_id, l])))).code).toBe("42501");
    const answer = await claim(media.job_id, l);
    expect(Object.keys(answer).sort()).toEqual(["integration_id", "max_bytes", "media_id", "mime", "path", "phone_number_id", "secret"]);
    expect(answer).toMatchObject({ media_id: media.media_id, mime: "image/jpeg", phone_number_id: number, integration_id: conn, max_bytes: 26214400 });
    expect(String(answer.path)).toMatch(new RegExp(`^${org}/[0-9a-f-]{36}$`));
    expect(String(answer.secret)).toMatch(/^ps1\./);

    // the object is not there yet: try again (not the last try)
    expect(await record(media.job_id, l, "uploaded", 1200, "image/jpeg")).toEqual({ status: "retry" });
    await upload(answer.path, 1200, "image/jpeg");
    // a size that is not the object's is never kept
    expect(await record(media.job_id, l, "uploaded", 1300, "image/jpeg")).toEqual({ status: "not_stored", code: "size" });
    expect(await textRow(id)).toMatchObject({ media_state: "not_stored", media_code: "size", media_file_id: null });
    expect(await orphanQueued(answer.path)).toBe(1);
    // a finished row answers finished
    expect(await record(media.job_id, l, "uploaded", 1200, "image/jpeg")).toEqual({ status: "finished" });
  });

  it("a stored file is a record file of the message's record, read only by who reads the record", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id, "image/png")]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    const l = await lease(media.job_id);
    const answer = await claim(media.job_id, l);
    await upload(answer.path, 2048, "image/png");
    expect(await record(media.job_id, l, "uploaded", 2048, "image/png")).toEqual({ status: "stored" });
    const after = await textRow(id);
    expect(after).toMatchObject({ media_state: "stored", media_code: null });
    const file = await asAdmin(async (q) => (await q<Answer>("select * from public.files where id = $1", [after.media_file_id])).rows[0]);
    expect(file).toMatchObject({
      organization_id: org,
      lead_id: row.lead_id,
      contact_id: null,
      storage_path: answer.path,
      mime_type: "image/png",
      size_bytes: "2048",
      uploaded_by: null,
      unconfirmed_since: null,
    });
    expect(String(file.name)).toMatch(/^WhatsApp תמונה \d{4}-\d{2}-\d{2} \d{2}-\d{2}\.png$/);
    // the owner reads it, the outsider never
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(1);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.whatsapp_messages where id = $1", [row.id]))).toBe(0);
    // a person removes it like any record file; the text row keeps its state with no file
    await asUser(owner.id, (q) => q("delete from public.files where id = $1", [file.id]));
    expect(await textRow(id)).toMatchObject({ media_state: "stored", media_file_id: null });
  });

  it("a document keeps its own name; the quota and an object of another type end it not stored", async () => {
    const id = msgId();
    await inbound(number, [{ id, from: phone(), type: "document", media: { id: "doc-1", mime_type: "application/pdf", filename: "חוזה/סופי.pdf" } }]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    expect(media.declared_name).toBe("חוזה/סופי.pdf");
    let l = await lease(media.job_id);
    let answer = await claim(media.job_id, l);
    await upload(answer.path, 500, "image/png");
    expect(await record(media.job_id, l, "uploaded", 500, "application/pdf")).toEqual({ status: "not_stored", code: "type" });

    const id2 = msgId();
    await inbound(number, [{ id: id2, from: phone(), type: "document", media: { id: "doc-2", mime_type: "application/pdf", filename: "חוזה/סופי.pdf" } }]);
    const row2 = await textRow(id2);
    const media2 = await mediaRow(row2.id);
    l = await lease(media2.job_id);
    answer = await claim(media2.job_id, l);
    await upload(answer.path, 700, "application/pdf");
    expect(await record(media2.job_id, l, "uploaded", 700, "application/pdf")).toEqual({ status: "stored" });
    const name = await asAdmin(async (q) => (await q<{ n: string }>("select f.name as n from public.files f join public.whatsapp_messages w on w.media_file_id = f.id where w.id = $1", [row2.id])).rows[0].n);
    expect(name).toBe("חוזה_סופי.pdf");

    // the quota: no room at the claim
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"storage_gb": 0}' where organization_id = $1`, [org]));
    try {
      const id3 = msgId();
      await inbound(number, [image(phone(), id3)]);
      const media3 = await mediaRow((await textRow(id3)).id);
      const l3 = await lease(media3.job_id);
      expect(await claim(media3.job_id, l3)).toEqual({ refused: "quota" });
      expect(await textRow(id3)).toMatchObject({ media_state: "not_stored", media_code: "quota" });
    } finally {
      await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{}' where organization_id = $1`, [org]));
    }
  });

  it("(769) א only ALLOWED_TYPES (since (777) א voice notes and videos too); no worker = not queued; a location keeps its point", async () => {
    const voice = msgId();
    await inbound(number, [{ id: voice, from: phone(), type: "audio", media: { id: "voice-1", mime_type: "audio/ogg; codecs=opus" } }]);
    const vrow = await textRow(voice);
    expect(vrow).toMatchObject({ media_state: "pending", media_code: null });
    expect(await mediaRow(vrow.id)).toMatchObject({ declared_mime: "audio/ogg" });
    const video = msgId();
    await inbound(number, [{ id: video, from: phone(), type: "video", media: { id: "video-1", mime_type: "video/mp4" } }]);
    expect(await textRow(video)).toMatchObject({ media_state: "pending" });
    // a type outside the list is still never downloaded
    const svg = msgId();
    await inbound(number, [{ id: svg, from: phone(), type: "document", media: { id: "svg-1", mime_type: "image/svg+xml", filename: "x.svg" } }]);
    const srow = await textRow(svg);
    expect(srow).toMatchObject({ media_state: "not_stored", media_code: "type" });
    expect(await mediaRow(srow.id)).toBeUndefined();

    await served(false);
    try {
      const id = msgId();
      await inbound(number, [image(phone(), id)]);
      const row = await textRow(id);
      expect(row).toMatchObject({ media_state: "not_stored", media_code: "unavailable" });
      expect(await mediaRow(row.id)).toBeUndefined();
    } finally {
      await served(true);
    }

    const place = msgId();
    await inbound(number, [{ id: place, from: phone(), type: "location", body: "המשרד\nהרצל 1, תל אביב", location: { latitude: 32.08, longitude: 34.78 } }]);
    expect(await textRow(place)).toMatchObject({ body: "המשרד\nהרצל 1, תל אביב", latitude: "32.080000", longitude: "34.780000", media_state: null });
    // out of range: no point, the message is kept
    const bad = msgId();
    expect(await inbound(number, [{ id: bad, from: phone(), type: "location", location: { latitude: 120, longitude: 0 } }])).toMatchObject({ received: 1 });
    expect(await textRow(bad)).toMatchObject({ latitude: null, longitude: null });
    // a malformed media item stores the message without media
    const junk = msgId();
    expect(await inbound(number, [{ id: junk, from: phone(), type: "image", media: { id: "has space" } }])).toMatchObject({ received: 1 });
    expect(await textRow(junk)).toMatchObject({ media_state: null });
  });

  it("a record in the bin, a closed business, the last try and a dead job end the row not stored", async () => {
    // the record in the bin
    const id = msgId();
    await inbound(number, [image(phone(), id)]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    await asUser(owner.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [row.lead_id]));
    const l = await lease(media.job_id);
    expect(await claim(media.job_id, l)).toEqual({ refused: "record_gone" });

    // without the plan key
    const id2 = msgId();
    await inbound(number, [image(phone(), id2)]);
    const media2 = await mediaRow((await textRow(id2)).id);
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"whatsapp_inbox": false}' where organization_id = $1`, [org]));
    try {
      const l2 = await lease(media2.job_id);
      expect(await claim(media2.job_id, l2)).toEqual({ refused: "feature_off" });
    } finally {
      await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{}' where organization_id = $1`, [org]));
    }

    // the last try that fails ends it; a path minted for it goes to the orphan cleanup
    const id3 = msgId();
    await inbound(number, [image(phone(), id3)]);
    const media3 = await mediaRow((await textRow(id3)).id);
    const firstLease = await lease(media3.job_id);
    const first = await claim(media3.job_id, firstLease);
    expect(await record(media3.job_id, firstLease, "retry")).toEqual({ status: "retry" });
    const l3 = await lease(media3.job_id, 5);
    const second = await claim(media3.job_id, l3);
    expect(second.path).not.toBe(first.path);
    expect(await orphanQueued(first.path)).toBe(1);
    // the earlier lease can no longer record
    expect(await record(media3.job_id, firstLease, "retry")).toEqual({ refused: "stale" });
    expect(await record(media3.job_id, l3, "retry")).toEqual({ status: "not_stored", code: "provider" });
    expect(await orphanQueued(second.path)).toBe(1);

    // a worker's own refusal code outside the closed list is stored as provider
    const id4 = msgId();
    await inbound(number, [image(phone(), id4)]);
    const media4 = await mediaRow((await textRow(id4)).id);
    const l4 = await lease(media4.job_id);
    await claim(media4.job_id, l4);
    expect(await record(media4.job_id, l4, "not_stored", null, null, "gone")).toEqual({ status: "not_stored", code: "gone" });

    // the sweep: a pending row whose job died
    const id5 = msgId();
    await inbound(number, [image(phone(), id5)]);
    const row5 = await textRow(id5);
    const media5 = await mediaRow(row5.id);
    await asAdmin((q) => q("update app.jobs set status = 'dead', finished_at = now() where id = $1", [media5.job_id]));
    await asAdmin((q) => q("select app.sweep_whatsapp_media()"));
    expect(await textRow(id5)).toMatchObject({ media_state: "not_stored", media_code: "expired" });
  });

  it("the payload is ids only; no business reaches another's rows", async () => {
    const ok = (payload: unknown) =>
      asAdmin(async (q) => (await q<{ ok: boolean }>("select app.job_payload_ok('whatsapp.media', $1) as ok", [JSON.stringify(payload)])).rows[0].ok);
    expect(await ok({ media_row_id: "00000000-0000-4000-8000-000000000001" })).toBe(true);
    expect(await ok({ media_row_id: "00000000-0000-4000-8000-000000000001", media_id: "x" })).toBe(false);
    expect(await ok({ media_row_id: "x" })).toBe(false);

    // another business's job never names this business's row: the claim reads the row within the job's business
    const id = msgId();
    await inbound(number, [image(phone(), id)]);
    const media = await mediaRow((await textRow(id)).id);
    const foreign = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>("insert into app.jobs (organization_id, kind, payload) values ($1, 'whatsapp.media', $2) returning id", [
            otherOrg,
            JSON.stringify({ media_row_id: media.id }),
          ])
        ).rows[0].id,
    );
    const l = await lease(foreign);
    expect(await claim(foreign, l)).toEqual({ refused: "gone" });
    expect(await mediaRow((await textRow(id)).id)).toMatchObject({ state: "pending" });
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null where id = $1", [foreign]));
    // members read no app table
    expect((await pgError(asUser(member.id, (q) => q("select * from app.whatsapp_media")))).code).toBe("42501");
  });

  it("review (1): a pending row whose record is purged sends its minted path to the orphan cleanup", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id)]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    const l = await lease(media.job_id);
    const answer = await claim(media.job_id, l);
    await upload(answer.path, 900, "image/jpeg");
    expect(await orphanQueued(answer.path)).toBe(0);
    // the lead purged (as the recycle bin's purge does): the text row and its media row go by cascade
    await asAdmin((q) => q("delete from public.leads where id = $1", [row.lead_id]));
    expect(await mediaRow(row.id)).toBeUndefined();
    expect(await orphanQueued(answer.path)).toBe(1);
    // the worker's late calls find nothing to keep
    expect(await record(media.job_id, l, "uploaded", 900, "image/jpeg")).toEqual({ status: "finished" });
    // a row never claimed has no path: nothing is queued for it
    const id2 = msgId();
    await inbound(number, [image(phone(), id2)]);
    const row2 = await textRow(id2);
    const before = await asAdmin((q) => count(q, "select 1 from app.orphan_files"));
    await asAdmin((q) => q("delete from public.leads where id = $1", [row2.lead_id]));
    expect(await asAdmin((q) => count(q, "select 1 from app.orphan_files"))).toBe(before);
  });

  it("review (4): a stored file follows its message when the lead is converted; purging the lead keeps it", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id, "image/png")]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    const l = await lease(media.job_id);
    const answer = await claim(media.job_id, l);
    await upload(answer.path, 333, "image/png");
    expect(await record(media.job_id, l, "uploaded", 333, "image/png")).toEqual({ status: "stored" });
    const fileId = (await textRow(id)).media_file_id;
    const converted = await asUser(
      owner.id,
      async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false, null, null) as r", [row.lead_id])).rows[0].r,
    );
    expect(await textRow(id)).toMatchObject({ lead_id: null, contact_id: converted.contact_id, media_file_id: fileId });
    const file = () => asAdmin(async (q) => (await q<Answer>("select lead_id, contact_id from public.files where id = $1", [fileId])).rows[0]);
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
    await asAdmin((q) => q("delete from public.leads where id = $1", [row.lead_id]));
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
    expect(await textRow(id)).toMatchObject({ media_file_id: fileId });
    expect(await orphanQueued(answer.path)).toBe(0);
    // the contact's reader reads it
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.files where id = $1", [fileId]))).toBe(1);
  });

  it("delta review (1): a merge into a converted lead takes the duplicate's file to the contact with its message", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id, "image/png")]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    const l = await lease(media.job_id);
    const answer = await claim(media.job_id, l);
    await upload(answer.path, 444, "image/png");
    expect(await record(media.job_id, l, "uploaded", 444, "image/png")).toEqual({ status: "stored" });
    const fileId = (await textRow(id)).media_file_id;
    // the kept lead, converted into a contact
    const keep = await insertLead(owner.id, org, {});
    const converted = await asUser(
      owner.id,
      async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false, null, null) as r", [keep])).rows[0].r,
    );
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, row.lead_id]));
    expect(await textRow(id)).toMatchObject({ lead_id: null, contact_id: converted.contact_id, media_file_id: fileId });
    const file = () => asAdmin(async (q) => (await q<Answer>("select lead_id, contact_id from public.files where id = $1", [fileId])).rows[0]);
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
    // purging the kept lead never takes it
    await asAdmin((q) => q("delete from public.leads where id = $1", [keep]));
    expect(await file()).toEqual({ lead_id: null, contact_id: converted.contact_id });
  });

  it("review (9): a document's own name loses bidi and invisible characters", async () => {
    const names = await asAdmin(
      async (q) =>
        (
          await q<{ a: string; b: string }>(
            `select app.whatsapp_media_file_name('document', 'חוזה' || chr(8238) || 'fdp.exe' || chr(8203) || '.pdf', 'application/pdf', now(), 'Asia/Jerusalem') as a,
                    app.whatsapp_media_file_name('document', chr(8206) || chr(65279), 'application/pdf', '2026-12-15 10:00Z', 'Asia/Jerusalem') as b`,
          )
        ).rows[0],
    );
    expect(names.a).toBe("חוזהfdp.exe.pdf");
    expect(names.b).toBe("WhatsApp מסמך 2026-12-15 12-00.pdf");
  });

  it("item 10 (c): an upload that lands after the cleanup handled its path goes to the cleanup again; a stored file never", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id, "image/jpeg")]);
    const row = await textRow(id);
    const media = await mediaRow(row.id);
    // the first lease mints a path; a second lease mints another and sends the first to the cleanup
    const l1 = await lease(media.job_id);
    const first = String((await claim(media.job_id, l1)).path);
    const l2 = await lease(media.job_id);
    const second = String((await claim(media.job_id, l2)).path);
    expect(second).not.toBe(first);
    expect(await orphanQueued(first)).toBe(1);
    const kept = await asAdmin(async (q) =>
      (await q<{ path: string }>("select path from app.whatsapp_media_paths where media_row_id = $1 order by path", [media.id])).rows.map((r) => r.path),
    );
    expect(kept).toEqual([first, second].sort());
    // the nightly cleanup handled the first path before its cut upload landed
    await asService((q) => q("select public.finish_orphan_files($1)", [[first]]));
    await upload(first, 900, "image/jpeg");
    // the second lease stores its file
    await upload(second, 1000, "image/jpeg");
    expect(await record(media.job_id, l2, "uploaded", 1000, "image/jpeg")).toEqual({ status: "stored" });
    // not looked at within 26 hours of minting
    await asAdmin((q) => q("select app.sweep_whatsapp_media()"));
    expect(await orphanQueued(first)).toBe(0);
    await asAdmin((q) => q("update app.whatsapp_media_paths set minted_at = now() - interval '27 hours' where media_row_id = $1", [media.id]));
    await asAdmin((q) => q("select app.sweep_whatsapp_media()"));
    expect(await orphanQueued(first)).toBe(1);
    // the stored file's path is never queued; each path is looked at once
    expect(await orphanQueued(second)).toBe(0);
    const marks = await asAdmin(async (q) =>
      (await q<Answer>("select path, requeued, rechecked_at is not null as looked from app.whatsapp_media_paths where media_row_id = $1", [media.id])).rows,
    );
    expect(marks).toEqual(
      expect.arrayContaining([
        { path: first, requeued: true, looked: true },
        { path: second, requeued: false, looked: true },
      ]),
    );
    await asService((q) => q("select public.finish_orphan_files($1)", [[first]]));
    await asAdmin((q) => q("select app.sweep_whatsapp_media()"));
    expect(await orphanQueued(first)).toBe(0);
  });

  it("item 10 (c): a pending row's current path is never looked at, however old", async () => {
    const id = msgId();
    await inbound(number, [image(phone(), id, "image/jpeg")]);
    const media = await mediaRow((await textRow(id)).id);
    const l = await lease(media.job_id);
    const path = String((await claim(media.job_id, l)).path);
    await upload(path, 700, "image/jpeg");
    await asAdmin((q) => q("update app.whatsapp_media_paths set minted_at = now() - interval '27 hours' where path = $1", [path]));
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.whatsapp_media_recheck_paths(500) as n")).rows[0].n)).toBe(0);
    expect(await orphanQueued(path)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.whatsapp_media_paths where path = $1 and rechecked_at is null", [path]))).toBe(1);
    // its recording ends the row: the path goes to the cleanup at once (021502), and later the recheck finds no file for it
    expect(await record(media.job_id, l, "not_stored", null, null, "provider")).toMatchObject({ status: "not_stored" });
    expect(await orphanQueued(path)).toBe(1);
  });

  it("only the server role calls the worker's functions; their bodies are the reviewed ones", async () => {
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
              where (n.nspname = 'public' and p.proname in ('whatsapp_media_claim', 'whatsapp_media_record'))
                 or (n.nspname = 'app' and p.proname in ('whatsapp_inbound_extras', 'whatsapp_media_end', 'whatsapp_media_job', 'whatsapp_media_refusal',
                                                          'whatsapp_media_mime', 'whatsapp_media_file_name', 'whatsapp_media_types', 'whatsapp_media_daily_limit',
                                                          'whatsapp_media_max_bytes', 'sweep_whatsapp_media',
                                                          'whatsapp_media_paths_keep', 'whatsapp_media_recheck_paths',
                                                          'whatsapp_media_row_gone', 'whatsapp_media_file_follow'))
              order by 1`,
          )
        ).rows,
    );
    // WA-05 (migration _whatsapp_media.sql, owner (769) א): a change to any of these needs a fresh independent review against
    // hard rule 5's conditions (service_role only, the live lease, the record's own file, the quota, ALLOWED_TYPES)
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: row.name.startsWith("public.") });
    }
  });
});

const REVIEWED_MD5: Record<string, string> = {
  // wave 4 completion item 10 (c) (_whatsapp_media_late_uploads.sql, was 0eca4d4b…): 021502's body, then
  // app.whatsapp_media_recheck_paths in its own block (a released path whose cut upload landed after the cleanup goes to the
  // cleanup again); reviewed 31 December 2026 (RVW-273: 021969's sweep is 021502's body plus only the recheck call in its own
  // block; the keep trigger only inserts the minted path and never fails the claim; the recheck queues only a record-files
  // object at a path no pending row and no file uses, through app.quote_pdf_abandon's `<org>/<uuid>` rule)
  "app.sweep_whatsapp_media": "5bef7b4c1166ee97b99f731d42c44f82",
  "app.whatsapp_media_paths_keep": "6506cdf94e67b451ab3c0719471303a4",
  "app.whatsapp_media_recheck_paths": "2972f17b806ae9eea070e5b666b7b6f4",
  // owner (772) ב (_whatsapp_optout.sql, was b6b45d54…), then the lead's review (_whatsapp_media_review.sql, was fd83412e…):
  // 021502's body with the opt-out of a text, button or list reply judged BEFORE the media step's catch-all; a rate-limited
  // answer raises hint rate_limited and any other failure a warning and hint whatsapp:optout_failed (both retried; the
  // second logged by public.whatsapp_inbound), 'invalid' writes one platform_log line, and Meta's "Stop promotions" button
  // counts; the media and location steps are unchanged
  // WA-07 (1025) א (_whatsapp_auto_reply.sql, was bf35b727…): 021506's steps inside a block whose early returns leave it, then
  // the menu choice and the automatic reply in their own exception block (never an opt-out reply); test 609; reviewed 29 December 2026 (batch six's independent review and delta reviews)
  "app.whatsapp_inbound_extras": "4760e325224ac68f0910655ef6f3932e",
  "app.whatsapp_media_daily_limit": "bf1759cad371a5c31b3997911b31b23f",
  // review (4) (_whatsapp_media_review.sql): a stored file follows its message to another lead or contact, also from the
  // kept lead of a merge into a converted lead (delta review)
  "app.whatsapp_media_file_follow": "b690b0529112b0350a819682eb5e47ff",
  "app.whatsapp_media_end": "ffa723445e6faba1ca443867e3271be8",
  // review (9) (_whatsapp_media_review.sql, was 1421fb78…): bidi and invisible characters removed from a declared name
  "app.whatsapp_media_file_name": "03706e886c45214d28e38f43aa0be219",
  "app.whatsapp_media_job": "7e5049a0aeb1ba94edd8fc66cec01648",
  "app.whatsapp_media_max_bytes": "aab3203f3fc33b770038cd355a1bc814",
  "app.whatsapp_media_mime": "09584da061d3c900452f1aaf79ee3d6f",
  "app.whatsapp_media_refusal": "fc743d444a310cea5f7fb2dab6eb8a9c",
  // review (1) (_whatsapp_media_review.sql): a pending row's minted path goes to the orphan cleanup when the row goes
  "app.whatsapp_media_row_gone": "0536e8a99fff566b779de09b82f07be8",
  "app.whatsapp_media_types": "3060faadeb511de2d011a72018a9194c",
  "public.whatsapp_media_claim": "92211ebbffc040ef77b3fe586dbd636b",
  "public.whatsapp_media_record": "bc588a8a1656fd800858044cdab2b276",
};
