import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
const WORDING = "sign-draft-2026-11-10";
const BODY = "**טופס הצטרפות**\n\nשלום {שם פרטי}.";

/** The header the server sends with the values (base64url of the JSON object), as src/features/signatures/signer-header.ts */
const header = (values: Record<string, unknown>) => Buffer.from(JSON.stringify(values), "utf8").toString("base64url");

/**
 * SGN-05: a template declares fields the signer fills in; the document keeps them, the customer's page shows them (never
 * their target), the sign call judges every value in the database, keeps the values with the signature (in what was
 * signed), fills only EMPTY fields of the record (a value already there stays), never fails the signature over the write,
 * and an erasure removes the values.
 */
describe("signer fields (SGN-05)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let template: string;

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  // tried again a few times on 42501: tests 64 and 88 re-run _document_templates.sql / _signature_documents.sql, whose revoke all
  // takes the column grants on signer_fields away for a moment until _signature_signer_fields.sql gives them back
  const retried = async <T,>(fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        if ((error as { code?: string }).code !== "42501" || attempt === 9) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  };
  const setFields = (u: U, tpl: string, fields: unknown) =>
    retried(() => run(u, (q) => q("update public.document_templates set signer_fields = $2 where id = $1 returning id", [tpl, JSON.stringify(fields)])));
  const newContact = (u: U, orgId: string, name: string, extra: Record<string, unknown> = {}) =>
    run(u, async (q) => {
      const cols = Object.keys(extra);
      const sql = `insert into public.contacts (organization_id, first_name, owner_id${cols.map((c) => `, ${c}`).join("")})
                   values ($1, $2, $3${cols.map((_, i) => `, $${i + 4}`).join("")}) returning id`;
      return (await one<{ id: string }>(q, sql, [orgId, name, u.id, ...Object.values(extra)])).id;
    });
  const send = (u: U, orgId: string, tpl: string, contact: string) =>
    run(u, async (q) => {
      const d = (await one<{ d: { segments: { text: string }[] } }>(q, "select public.signature_document_draft($1, $2, 'contact', $3) as d", [orgId, tpl, contact])).d;
      const body = d.segments.map((s) => s.text).join("\n");
      return (await one<{ r: { id: string; token: string } }>(q, "select public.signature_document_send($1, $2, 'contact', $3, '', $4, null) as r", [orgId, tpl, contact, body])).r;
    });
  const page = (token: string) =>
    asService(async (q) => (await one<{ p: { document: { fields: unknown[] }; fingerprint: string } }>(q, "select public.signature_public($1, null) as p", [token])).p);
  const sign = (token: string, fingerprint: string, values: Record<string, unknown> | string | null) =>
    asService(async (q) => {
      if (values !== null) {
        const raw = typeof values === "string" ? values : header(values);
        await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-signer-fields": raw })]);
      }
      return (
        await one<{ r: { status: string } }>(
          q,
          `select public.signature_public_sign(p_token => $1, p_fingerprint => $2, p_signer_name => 'דנה כהן', p_signature_kind => 'typed',
                   p_wording_version => $3, p_agreed => true, p_ip => '203.0.113.9', p_user_agent => 'test') as r`,
          [token, fingerprint, WORDING],
        )
      ).r.status;
    });
  const signature = (docId: string) =>
    asAdmin((q) =>
      one<{ field_values: Record<string, unknown>; field_outcomes: Record<string, string>; fields_sha256: string | null; content_sha256: string; fields_erased_at: string | null }>(
        q,
        "select field_values, field_outcomes, fields_sha256, content_sha256, fields_erased_at from public.signature_signatures where document_id = $1",
        [docId],
      ),
    );

  const FIELDS = [
    { key: "id", kind: "id_number", label: "תעודת זהות", required: true, target: "billing_tax_id" },
    { key: "addr", kind: "address", label: "כתובת", required: false, target: "address_line" },
    { key: "born", kind: "date", label: "תאריך לידה", required: false, target: "birth_date" },
    { key: "agree", kind: "checkbox", label: "אני מאשר/ת את התקנון", required: true },
    { key: "plan", kind: "choice", label: "מסלול", required: false, options: ["בסיסי", "מורחב"], target: "cf:plan" },
    { key: "vip", kind: "checkbox", label: "לקוח VIP", required: false, target: "cf:vip" },
    { key: "note", kind: "text", label: "תפקיד", required: false, target: "job_title" },
  ];

  beforeAll(async () => {
    owner = await createUser("sf-owner");
    org = await createOrg(owner.id, "עסק השדות");
    member = await addMember(org, owner.id, "member", "sf-member");
    outsider = await createUser("sf-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    for (const o of [org, otherOrg]) {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"signatures\": true}' where organization_id = $1", [o]));
    }
    template = await run(owner, async (q) => {
      const id = (await one<{ id: string }>(q, "select id from public.document_templates where organization_id = $1 and key = 'joining_form'", [org])).id;
      await q("update public.document_templates set body = $2 where id = $1", [id, BODY]);
      await q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options)
         values ($1, 'contact', 'plan', 'מסלול', 'select', '["בסיסי", "מורחב", "פרימיום"]'),
                ($1, 'contact', 'vip', 'VIP', 'checkbox', '[]'),
                ($1, 'contact', 'code', 'קוד', 'text', '[]'),
                ($1, 'contact', 'secret', 'אבחנה', 'text', '[]')`,
        [org],
      );
      await q("update public.field_definitions set is_unique = true where organization_id = $1 and key = 'code'", [org]);
      await q("update public.field_definitions set privacy_class = 'sensitive' where organization_id = $1 and key = 'secret'", [org]);
      return id;
    });
    await setFields(owner, template, FIELDS);
  });

  it("the template's fields are checked: shape, kinds, targets of the record type, unique, sensitive and options", async () => {
    const refused = async (fields: unknown, hint: string) => expect((await pgError(setFields(owner, template, fields))).hint).toBe(hint);
    await refused([{ key: "a", kind: "signature", label: "x", required: false }], "document_template:signer_fields");
    await refused([{ key: "A", kind: "text", label: "x", required: false }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "text", label: " x", required: false }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "text", label: "x" }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "text", label: "x", required: false }, { key: "a", kind: "text", label: "y", required: false }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "choice", label: "x", required: false, options: ["רק אחת"] }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "text", label: "x", required: false, options: ["א", "ב"] }], "document_template:signer_fields");
    await refused([{ key: "a", kind: "text", label: "x", required: false, extra: 1 }], "document_template:signer_fields");
    await refused(Array.from({ length: 11 }, (_, i) => ({ key: `f${i}`, kind: "text", label: `x${i}`, required: false })), "document_template:signer_fields");
    // a column outside the allow-list, or of another kind, and a custom field that may not be filled
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "email" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "birth_date" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "cf:code" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "cf:secret" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "cf:nope" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "date", label: "x", required: false, target: "cf:plan" }], "document_template:signer_target");
    await refused([{ key: "a", kind: "choice", label: "x", required: false, options: ["בסיסי", "אחר"], target: "cf:plan" }], "document_template:signer_target");
    await refused(
      [
        { key: "a", kind: "text", label: "x", required: false, target: "city" },
        { key: "b", kind: "text", label: "y", required: false, target: "city" },
      ],
      "document_template:signer_target",
    );
    // changing the record type judges the targets again
    expect((await pgError(run(owner, (q) => q("update public.document_templates set record_type = 'deal', body = 'חוזה' where id = $1", [template])))).hint).toBe(
      "document_template:signer_target",
    );
    // a member cannot write it at all (RLS), nor anyone outside the business
    expect((await run(member, (q) => q("update public.document_templates set signer_fields = '[]' where id = $1 returning id", [template]))).rows).toHaveLength(0);
    expect((await run(outsider, (q) => q("update public.document_templates set signer_fields = '[]' where id = $1 returning id", [template]))).rows).toHaveLength(0);
  });

  it("a health declaration takes no signer fields until PRV-05 (review 6)", async () => {
    const tpl = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.document_templates (organization_id, name, kind, record_type, body) values ($1, 'טופס בריאות', 'other', 'contact', 'שלום') returning id", [org])).id,
    );
    const one_field = [{ key: "a", kind: "text", label: "x", required: false }];
    // the server's own write (a person cannot make a health declaration at all: document_template:health_closed)
    const asServer = (sql: string, params: unknown[]) => pgError(asAdmin((q) => q(sql, params)));
    expect((await asServer("update public.document_templates set kind = 'health_declaration', signer_fields = $2 where id = $1", [tpl, JSON.stringify(one_field)])).hint).toBe(
      "document_template:signer_fields",
    );
    await asAdmin((q) => q("update public.document_templates set signer_fields = $2 where id = $1", [tpl, JSON.stringify(one_field)]));
    expect((await asServer("update public.document_templates set kind = 'health_declaration' where id = $1", [tpl])).hint).toBe("document_template:signer_fields");
    await asAdmin((q) => q("update public.document_templates set signer_fields = '[]', kind = 'health_declaration' where id = $1", [tpl]));
    expect((await asServer("update public.document_templates set signer_fields = $2 where id = $1", [tpl, JSON.stringify(one_field)])).hint).toBe("document_template:signer_fields");
  });

  it("without the plan key, switching a template off may not change its fields", async () => {
    const tpl = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.document_templates (organization_id, name, kind, record_type, body) values ($1, 'טופס בדיקה', 'other', 'contact', 'שלום') returning id", [org])).id,
    );
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"signatures\": false}' where organization_id = $1", [org]));
    try {
      expect(
        (await pgError(run(owner, (q) => q("update public.document_templates set is_active = false, signer_fields = $2 where id = $1", [tpl, JSON.stringify([{ key: "a", kind: "text", label: "x", required: false }])])))).hint,
      ).toBe("feature:signatures");
      expect((await run(owner, (q) => q("update public.document_templates set is_active = false where id = $1 returning id", [tpl]))).rows).toHaveLength(1);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"signatures\": true}' where organization_id = $1", [org]));
    }
  });

  it("the document keeps the fields as sent, the page shows them without targets, and the fingerprint covers them", async () => {
    const contact = await newContact(member, org, "נועה");
    const sent = await send(member, org, template, contact);
    const shown = await page(sent.token);
    expect(shown.document.fields).toHaveLength(FIELDS.length);
    expect(JSON.stringify(shown.document.fields)).not.toContain("target");
    expect(JSON.stringify(shown.document.fields)).not.toContain("billing_tax_id");
    // a later change to the template does not change the document
    await setFields(owner, template, FIELDS.slice(0, 2));
    expect((await page(sent.token)).document.fields).toHaveLength(FIELDS.length);
    await setFields(owner, template, FIELDS);
    // the stored fingerprint is the one the page asks to sign, and it differs from the same text without fields
    const fp = await asAdmin((q) =>
      one<{ stored: string; bare: string }>(
        q,
        `select d.content_sha256 as stored,
                encode(sha256(convert_to(jsonb_build_object('title', d.title, 'body', d.body,
                   'sent_at', to_char(d.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text, 'UTF8')), 'hex') as bare
           from public.signature_documents d where id = $1`,
        [sent.id],
      ),
    );
    expect(fp.stored).toBe(shown.fingerprint);
    expect(fp.stored).not.toBe(fp.bare);
    // a member reads the document's fields (column grant), never writes them
    expect((await retried(() => run(member, (q) => q("select signer_fields from public.signature_documents where id = $1", [sent.id])))).rows).toHaveLength(1);
    expect((await pgError(run(owner, (q) => q("update public.signature_documents set signer_fields = '[]' where id = $1", [sent.id])))).code).toBe("42501");
  });

  it("a document without fields keeps its old fingerprint and signs without any header", async () => {
    const plain = await run(owner, async (q) => (await one<{ id: string }>(q, "select id from public.document_templates where organization_id = $1 and key = 'service_agreement'", [org])).id);
    await run(owner, (q) => q("update public.document_templates set body = 'הסכם עם {שם פרטי}.' where id = $1", [plain]));
    const contact = await newContact(member, org, "אבי");
    const sent = await send(member, org, plain, contact);
    const fp = await asAdmin((q) =>
      one<{ ok: boolean }>(
        q,
        `select d.content_sha256 = encode(sha256(convert_to(jsonb_build_object('title', d.title, 'body', d.body,
                   'sent_at', to_char(d.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text, 'UTF8')), 'hex') as ok
           from public.signature_documents d where id = $1`,
        [sent.id],
      ),
    );
    expect(fp.ok).toBe(true);
    const shown = await page(sent.token);
    expect(shown.document.fields).toEqual([]);
    expect(await sign(sent.token, shown.fingerprint, null)).toBe("signed");
    const sig = await signature(sent.id);
    expect(sig.field_values).toEqual({});
    expect(sig.fields_sha256).toBeNull();
  });

  it("every value is judged in the database; a wrong one answers invalid and counts the try", async () => {
    const contact = await newContact(member, org, "שי");
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    const good = { id: "000000018", agree: true };
    for (const bad of [
      {},
      { ...good, agree: false },
      { ...good, id: "123456789" },
      { ...good, born: "2001-02-30" },
      { ...good, plan: "פרימיום" },
      { ...good, addr: `רחוב${String.fromCharCode(8207)}` },
      { ...good, vip: "yes" },
      { ...good, unknown: "x" },
    ]) {
      expect(await sign(sent.token, fp, bad), JSON.stringify(bad)).toBe("invalid");
    }
    expect(await sign(sent.token, fp, "!!not-base64!!")).toBe("invalid");
    expect(await sign(sent.token, fp, Buffer.from("[1,2]").toString("base64url"))).toBe("invalid");
    // the ten wrong tries above stayed counted: the link's 10 tries in 10 minutes are spent
    expect(await sign(sent.token, fp, good)).toBe("rate_limited");
  });

  it("signing keeps the values in what was signed and fills only the record's empty fields", async () => {
    const contact = await newContact(member, org, "רות", { city: "חיפה", job_title: "מנהלת" });
    // a value already in a custom field stays
    await run(member, (q) => q("update public.contacts set custom_fields = jsonb_build_object('$merge', jsonb_build_object('plan', 'פרימיום')) where id = $1", [contact]));
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    const values = { id: "00000018", addr: "הרצל 1, תל אביב", born: "1990-05-17", agree: true, plan: "מורחב", vip: true, note: "מנהלת" };
    expect(await sign(sent.token, fp, values)).toBe("signed");

    const sig = await signature(sent.id);
    expect(sig.field_values).toEqual({ id: "000000018", addr: "הרצל 1, תל אביב", born: "1990-05-17", agree: true, plan: "מורחב", vip: true, note: "מנהלת" });
    expect(sig.fields_sha256).toMatch(/^[0-9a-f]{64}$/);
    const expectedSha = await asAdmin((q) => one<{ h: string }>(q, "select app.signature_fields_fingerprint($1, $2) as h", [sig.content_sha256, JSON.stringify(sig.field_values)]));
    expect(sig.fields_sha256).toBe(expectedSha.h);
    expect(sig.field_outcomes).toEqual({ id: "written", addr: "written", born: "written", agree: "none", plan: "kept", vip: "written", note: "same" });

    const row = await asAdmin((q) =>
      one<{ billing_tax_id: string; address_line: string; birth_date: string; city: string; job_title: string; custom_fields: Record<string, unknown> }>(
        q,
        "select billing_tax_id, address_line, to_char(birth_date, 'YYYY-MM-DD') as birth_date, city, job_title, custom_fields from public.contacts where id = $1",
        [contact],
      ),
    );
    expect(row).toMatchObject({ billing_tax_id: "000000018", address_line: "הרצל 1, תל אביב", birth_date: "1990-05-17", city: "חיפה", job_title: "מנהלת" });
    expect(row.custom_fields).toMatchObject({ plan: "פרימיום", vip: true });
    // the record's audit entry of the write is the server's (no actor)
    const audit = await asAdmin((q) =>
      q<{ actor_id: string | null }>("select actor_id from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'billing_tax_id'", [contact]),
    );
    expect(audit.rows).toEqual([{ actor_id: null }]);
    // the timeline names labels only, never a value
    const entry = await asAdmin((q) => one<{ body: string }>(q, "select body from public.activities where contact_id = $1 and metadata ->> 'kind' = 'signature_signed'", [contact]));
    expect(entry.body).toContain("עודכנו ברשומה: תעודת זהות, כתובת, תאריך לידה, לקוח VIP");
    expect(entry.body).toContain("לא עודכנו ברשומה: מסלול");
    expect(entry.body).not.toContain("000000018");
    expect(entry.body).not.toContain("הרצל");
    // the PDF's source prints the values as text
    const source = await asAdmin((q) =>
      one<{ s: { signature: { fields: { label: string; value: string | null }[]; fields_fingerprint: string; fields_erased: boolean } } }>(
        q,
        "select app.signature_pdf_source(d) as s from public.signature_documents d where id = $1",
        [sent.id],
      ),
    );
    expect(source.s.signature.fields).toContainEqual({ label: "תאריך לידה", value: "17.05.1990" });
    expect(source.s.signature.fields).toContainEqual({ label: "אני מאשר/ת את התקנון", value: "כן" });
    expect(source.s.signature.fields_fingerprint).toBe(sig.fields_sha256);
    expect(source.s.signature.fields_erased).toBe(false);
    // nobody but owners and admins reads the values (the signature's own rule)
    expect((await run(member, (q) => q("select field_values from public.signature_signatures where document_id = $1", [sent.id]))).rows).toHaveLength(0);
  });

  it("a target that went bad is skipped and a record in the bin is not written; the signature stands", async () => {
    const contact = await newContact(member, org, "גיל");
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    await run(owner, (q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'vip'", [org]));
    try {
      expect(await sign(sent.token, fp, { id: "000000018", agree: true, vip: true, born: "2099-01-01" })).toBe("signed");
    } finally {
      await run(owner, (q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'vip'", [org]));
    }
    const sig = await signature(sent.id);
    expect(sig.field_outcomes.vip).toBe("skipped");
    // a birth date after today is never written
    expect(sig.field_outcomes.born).toBe("skipped");
    expect(sig.field_outcomes.id).toBe("written");

    const binned = await newContact(member, org, "בן");
    const sent2 = await send(member, org, template, binned);
    // binned after sending: the link answers not found, so the in-bin rule is judged by the writer itself
    const outcomes = await asAdmin(async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [binned]);
      const r = await one<{ o: Record<string, string> }>(q, "select app.signature_fields_write(d, $2) as o from public.signature_documents d where id = $1", [
        sent2.id,
        JSON.stringify({ id: "000000018", agree: true }),
      ]);
      return r.o;
    });
    expect(outcomes.id).toBe("skipped");
  });

  it("a record held by someone else is skipped, never waited on: the signature is recorded (review 1)", async () => {
    const contact = await newContact(member, org, "חן");
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    // another transaction holds the record as a person's edit does (FOR NO KEY UPDATE; the timeline's foreign key still reads it)
    const status = await asAdmin(async (q) => {
      await q("select 1 from public.contacts where id = $1 for no key update", [contact]);
      return sign(sent.token, fp, { id: "000000018", agree: true, addr: "הנרקיס 2" });
    });
    expect(status).toBe("signed");
    const sig = await signature(sent.id);
    expect(sig.field_values).toMatchObject({ id: "000000018", addr: "הנרקיס 2" });
    expect(sig.field_outcomes).toMatchObject({ id: "skipped", addr: "skipped", agree: "none", born: "none" });
    const row = await asAdmin((q) => one<{ billing_tax_id: string | null }>(q, "select billing_tax_id from public.contacts where id = $1", [contact]));
    expect(row.billing_tax_id).toBeNull();
  });

  it("in person: the rep's call takes the same header and checks, and writes as the server, naming the rep in the audit (539) ב", async () => {
    const contact = await newContact(member, org, "טל");
    const sent = await send(member, org, template, contact);
    const fp = await asAdmin(async (q) => (await one<{ h: string }>(q, "select content_sha256 as h from public.signature_documents where id = $1", [sent.id])).h);
    const inPerson = (values: Record<string, unknown>) =>
      run(member, async (q) => {
        await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-signer-fields": header(values) })]);
        return (
          await one<{ r: { status: string } }>(
            q,
            `select public.signature_in_person_sign(p_org => $1, p_doc => $2, p_fingerprint => $3, p_signer_name => 'טל לוי', p_signature_kind => 'typed',
                     p_wording_version => $4, p_agreed => true, p_user_agent => 'test') as r`,
            [org, sent.id, fp, WORDING],
          )
        ).r.status;
      });
    expect(await inPerson({ agree: true })).toBe("invalid");
    expect(await inPerson({ id: "000000018", agree: true })).toBe("signed");
    const row = await asAdmin((q) => one<{ billing_tax_id: string }>(q, "select billing_tax_id from public.contacts where id = $1", [contact]));
    expect(row.billing_tax_id).toBe("000000018");
    // (539) ב: the rep who typed the values is the entry's actor, beside the mark that the customer signed
    const audit = await asAdmin((q) =>
      q<{ actor_id: string | null; mark: unknown }>(
        "select actor_id, changes -> 'signer_fields' as mark from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'billing_tax_id'",
        [contact],
      ),
    );
    expect(audit.rows).toEqual([{ actor_id: member.id, mark: { document_id: sent.id, customer_signed: true, in_person: true } }]);
  });

  it("(536) א: a value the record keeps with another value is said on the record's timeline, labels only, never written", async () => {
    const contact = await newContact(member, org, "יעל", { job_title: "מנהלת", city: "חיפה" });
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    expect(await sign(sent.token, fp, { id: "000000018", agree: true, note: "מעצבת" })).toBe("signed");
    expect((await signature(sent.id)).field_outcomes.note).toBe("kept");
    const kept = await asAdmin((q) =>
      q<{ id: string; body: string; created_by: string | null; metadata: Record<string, string> }>(
        "select id, body, created_by, metadata from public.activities where contact_id = $1 and metadata ->> 'kind' = 'signature_fields_kept'",
        [contact],
      ),
    );
    expect(kept.rows).toHaveLength(1);
    expect(kept.rows[0].body).toContain("תפקיד");
    expect(kept.rows[0].body).not.toContain("מעצבת");
    expect(kept.rows[0].body).not.toContain("מנהלת");
    expect(kept.rows[0].created_by).toBeNull();
    expect(kept.rows[0].metadata).toMatchObject({ signature_document_id: sent.id, document_record_type: "contact", document_record_id: contact });
    expect((await asAdmin((q) => one<{ job_title: string }>(q, "select job_title from public.contacts where id = $1", [contact]))).job_title).toBe("מנהלת");
    // the audit entry of the write is the server's, marked as the customer's signature (no actor on the customer's link)
    const audit = await asAdmin((q) =>
      q<{ actor_id: string | null; mark: unknown }>(
        "select actor_id, changes -> 'signer_fields' as mark from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'billing_tax_id'",
        [contact],
      ),
    );
    expect(audit.rows).toEqual([{ actor_id: null, mark: { document_id: sent.id, customer_signed: true, in_person: false } }]);
    // a person never writes, changes or removes such an entry
    expect((await pgError(run(owner, (q) => q("delete from public.activities where id = $1", [kept.rows[0].id])))).hint).toBe("activity:signature_entry");
    expect((await pgError(run(owner, (q) => q("update public.activities set body = 'x' where id = $1", [kept.rows[0].id])))).hint).toBe("activity:signature_entry");
  });

  it("the audit stamp needs a signature made in this transaction: the setting alone proves nothing", async () => {
    const contact = await newContact(member, org, "אלון");
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    expect(await sign(sent.token, fp, { id: "000000018", agree: true })).toBe("signed");
    const mark = await asAdmin(async (q) => {
      await q("select set_config('app.signer_fields_doc', $1, true)", [sent.id]);
      await q("update public.contacts set city = 'עכו' where id = $1", [contact]);
      return (await q<{ mark: unknown }>("select changes -> 'signer_fields' as mark from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'city'", [contact])).rows;
    });
    expect(mark).toEqual([{ mark: null }]);
  });

  it("(538) ב: the sender and owners/admins read the values on the card; another member and an outsider do not", async () => {
    const other = await addMember(org, owner.id, "member", "sf-other");
    const contact = await newContact(member, org, "מאיה");
    const sent = await send(member, org, template, contact);
    const fp = (await page(sent.token)).fingerprint;
    expect(await sign(sent.token, fp, { id: "000000018", agree: true, born: "1990-05-17" })).toBe("signed");
    type Values = Record<string, { key: string; label: string; value: string | null; outcome: string }[]>;
    const values = (u: U, orgId = org) => run(u, async (q) => (await one<{ v: Values }>(q, "select public.signature_signer_values($1, $2) as v", [orgId, [sent.id]])).v);
    const mine = await values(member);
    expect(mine[sent.id]).toContainEqual({ key: "born", label: "תאריך לידה", value: "17.05.1990", outcome: "written" });
    expect(mine[sent.id]).toContainEqual({ key: "id", label: "תעודת זהות", value: "000000018", outcome: "written" });
    expect((await values(owner))[sent.id]).toHaveLength(FIELDS.length);
    // another member who did not send it (and who reads the record or not) gets nothing; nor does an outsider
    expect(await values(other)).toEqual({});
    expect(await values(outsider)).toEqual({});
    expect(await values(outsider, otherOrg)).toEqual({});
    // the values go with an erasure of the signer's details
    await asAdmin((q) => q("update public.signature_signatures set signer_name = null, erased_at = now() where document_id = $1", [sent.id]));
    expect(await values(owner)).toEqual({});
  });

  it("(537) ב: a deal's document also fills empty fields of the deal's contact, judged by the contact's rules", async () => {
    const dealTpl = await run(owner, async (q) =>
      (await one<{ id: string }>(q, "insert into public.document_templates (organization_id, name, kind, record_type, body) values ($1, 'חוזה עסקה', 'contract', 'deal', 'חוזה') returning id", [org])).id,
    );
    const refused = async (fields: unknown) => expect((await pgError(setFields(owner, dealTpl, fields))).hint).toBe("document_template:signer_target");
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "contact:email" }]);
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "contact:cf:code" }]);
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "contact:cf:secret" }]);
    await refused([{ key: "a", kind: "text", label: "x", required: false, target: "contact:contact:city" }]);
    // the prefix is a deal template's only
    expect((await pgError(setFields(owner, template, [{ key: "a", kind: "text", label: "x", required: false, target: "contact:city" }]))).hint).toBe(
      "document_template:signer_target",
    );
    await setFields(owner, dealTpl, [
      { key: "id", kind: "id_number", label: "תעודת זהות", required: true, target: "contact:billing_tax_id" },
      { key: "addr", kind: "address", label: "כתובת", required: false, target: "contact:address_line" },
      { key: "plan", kind: "choice", label: "מסלול", required: false, options: ["בסיסי", "מורחב"], target: "contact:cf:plan" },
      { key: "role", kind: "text", label: "תפקיד", required: false, target: "contact:job_title" },
    ]);
    const pipeline = await defaultPipeline(org);
    const open = pipeline.stages.find((stage) => stage.kind === "open")?.id as string;
    const contact = await newContact(member, org, "ניר", { job_title: "מנהל" });
    const newDeal = (name: string, contactId: string | null) =>
      run(member, async (q) =>
        (
          await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, $2, $3, $4, $5, $6) returning id", [
            org,
            name,
            pipeline.pipelineId,
            open,
            member.id,
            contactId,
          ])
        ).id,
      );
    const sendDeal = (deal: string) =>
      run(member, async (q) => {
        const d = (await one<{ d: { segments: { text: string }[] } }>(q, "select public.signature_document_draft($1, $2, 'deal', $3) as d", [org, dealTpl, deal])).d;
        const body = d.segments.map((x) => x.text).join("\n");
        return (await one<{ r: { id: string; token: string } }>(q, "select public.signature_document_send($1, $2, 'deal', $3, '', $4, null) as r", [org, dealTpl, deal, body])).r;
      });
    const deal = await newDeal("עסקת ניר", contact);
    const sent = await sendDeal(deal);
    // the customer's page never shows a target
    const shown = await page(sent.token);
    expect(JSON.stringify(shown.document.fields)).not.toContain("contact:");
    expect(await sign(sent.token, shown.fingerprint, { id: "000000018", addr: "הדקל 4", plan: "מורחב", role: "יועץ" })).toBe("signed");
    expect((await signature(sent.id)).field_outcomes).toEqual({ id: "written", addr: "written", plan: "written", role: "kept" });
    const row = await asAdmin((q) =>
      one<{ billing_tax_id: string; address_line: string; job_title: string; custom_fields: Record<string, unknown> }>(
        q,
        "select billing_tax_id, address_line, job_title, custom_fields from public.contacts where id = $1",
        [contact],
      ),
    );
    expect(row).toMatchObject({ billing_tax_id: "000000018", address_line: "הדקל 4", job_title: "מנהל" });
    expect(row.custom_fields).toMatchObject({ plan: "מורחב" });
    // the contact's kept entry links to the deal's document
    const kept = await asAdmin((q) => one<{ metadata: Record<string, string> }>(q, "select metadata from public.activities where contact_id = $1 and metadata ->> 'kind' = 'signature_fields_kept'", [contact]));
    expect(kept.metadata).toMatchObject({ signature_document_id: sent.id, document_record_type: "deal", document_record_id: deal });
    // the contact's audit entry is marked as the customer's signature
    const audit = await asAdmin((q) =>
      q<{ mark: unknown }>("select changes -> 'signer_fields' as mark from public.audit_log where entity_id = $1 and action = 'update' and changes ? 'billing_tax_id'", [contact]),
    );
    expect(audit.rows).toEqual([{ mark: { document_id: sent.id, customer_signed: true, in_person: false } }]);

    // a deal without a contact: the contact's fields are skipped, the signature stands
    const lonely = await newDeal("עסקה בלי איש קשר", null);
    const sent2 = await sendDeal(lonely);
    const shown2 = await page(sent2.token);
    expect(await sign(sent2.token, shown2.fingerprint, { id: "000000018" })).toBe("signed");
    expect((await signature(sent2.id)).field_outcomes).toEqual({ id: "skipped", addr: "none", plan: "none", role: "none" });
  });

  it("an erasure removes the values: the signer's details, or any change to the document's text", async () => {
    const make = async (name: string) => {
      const contact = await newContact(member, org, name);
      const sent = await send(member, org, template, contact);
      const fp = (await page(sent.token)).fingerprint;
      expect(await sign(sent.token, fp, { id: "000000018", agree: true, addr: "רחוב הגפן 3" })).toBe("signed");
      return sent.id;
    };
    const a = await make("עדי");
    await asAdmin((q) => q("update public.signature_signatures set signer_name = null, erased_at = now() where document_id = $1", [a]));
    let sig = await signature(a);
    expect(sig.field_values).toEqual({});
    expect(sig.fields_erased_at).not.toBeNull();
    expect(Object.keys(sig.field_outcomes).length).toBeGreaterThan(0);

    const b = await make("עומר");
    await asAdmin((q) => q("update public.signature_documents set text_erased_at = now() where id = $1", [b]));
    sig = await signature(b);
    expect(sig.field_values).toEqual({});
    const source = await asAdmin((q) =>
      one<{ s: { signature: { fields_erased: boolean; fields: { value: string | null }[] } } }>(q, "select app.signature_pdf_source(d) as s from public.signature_documents d where id = $1", [b]),
    );
    expect(source.s.signature.fields_erased).toBe(true);
    expect(source.s.signature.fields.every((f) => f.value === null)).toBe(true);
  });

  it("no new function is callable by a client or the service key", async () => {
    const names = await asAdmin(async (q) =>
      (
        await q<{ name: string }>(
          `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('app', 'public') and (p.proname like 'signer_field%' or p.proname like 'signature_fields_%' or p.proname = 'signer_fields_problem')
              and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute')
                   or has_function_privilege('anon', p.oid, 'execute'))`,
        )
      ).rows,
    );
    expect(names).toEqual([]);
  });
});
