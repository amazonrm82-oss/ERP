import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = Record<string, unknown>;

const submit = (token: string, payload: Record<string, unknown>, kind = "webhook") =>
  asService(async (q) => {
    const res = await q<{ result: { status: string; lead_id?: string } }>(
      "select public.intake_submit($1, $2, $3, null, null, false) as result",
      [token, kind, JSON.stringify(payload)],
    );
    return res.rows[0].result;
  });

const leadOf = (id: string) =>
  asAdmin(async (q) => (await q<Row>("select custom_fields, message from public.leads where id = $1", [id])).rows[0]);

/**
 * CAP-13 / owner (819) ב: an incoming lead webhook takes custom field values by cf:<key>, cf_<key> or the field's
 * label, judged by a regular form's rules; what no field takes (unknown name, refused value) is listed in the lead's
 * message under "שדות שלא נקלטו" and never fails the lead; a sensitive field or a type a public form never shows is
 * never taken, and its value is kept nowhere; nothing maps to another business's fields.
 */
describe("webhook custom fields (CAP-13, 819)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let webhook: { id: string; token: string };
  let form: { id: string; token: string };

  const field = (o: string, key: string, label: string, type: string, extra: Row = {}) =>
    asAdmin((q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, is_active, privacy_class)
         values ($1, 'lead', $2, $3, $4, $5, $6, $7)`,
        [o, key, label, type, JSON.stringify(extra.options ?? []), extra.active ?? true, extra.privacy ?? null],
      ),
    );

  beforeAll(async () => {
    owner = await createUser("wcf-owner");
    org = await createOrg(owner.id, "עסק ה-webhook");
    outsider = await createUser("wcf-outsider");
    otherOrg = await createOrg(outsider.id, "עסק שכן");
    await field(org, "budget", "תקציב", "number");
    await field(org, "stage_pick", "שלב", "select", { options: ["א", "ב"] });
    await field(org, "tags", "תחומים", "multi_select", { options: ["x", "y", "z"] });
    await field(org, "agree", "הסכמה", "checkbox");
    await field(org, "when_day", "מועד", "date");
    await field(org, "amount", "סכום", "currency");
    await field(org, "visit", "ביקור", "datetime");
    await field(org, "diagnosis", "אבחנה", "text", { privacy: "sensitive" });
    await field(org, "doc", "מסמך", "file");
    await field(org, "gone", "כבוי", "text", { active: false });
    await field(org, "rooms", "חדרים", "number");
    // owner (838) ב: "size" is one field's key and another's label, so a bare "size" matches neither
    await field(org, "size", "גודל", "number");
    await field(org, "size_note", "size", "text");
    // review: a bare key of a sensitive field that another field's label also names
    await field(org, "diag_label", "diagnosis", "text");
    // review: a switched-off sensitive field
    await field(org, "old_secret", "סוד ישן", "text", { active: false, privacy: "sensitive" });
    // review: a label two fields share, one of them sensitive
    await field(org, "source_a", "מקור פנימי", "text");
    await field(org, "source_b", "מקור פנימי", "text", { privacy: "sensitive" });
    // delta review: a sensitive label with a trailing no-break space; a bare key that clashes and is a technical name
    await field(org, "health", "מצב בריאות\u00a0", "text", { privacy: "sensitive" });
    await field(org, "useragent", "דפדפן", "text");
    await field(org, "ua_label", "useragent", "text");
    // second delta review: a switched-off field replaced by an active one of the same label; Greek and fullwidth names
    await field(org, "fee_old", "דמי טיפול", "number", { active: false });
    await field(org, "fee", "דמי טיפול", "number");
    await field(org, "greek_secret", "Διάγνωση", "text", { privacy: "sensitive" });
    // another business's field: never reached through this business's webhook
    await field(otherOrg, "color", "צבע", "text");
    await asUser(owner.id, async (q) => {
      webhook = (await q<{ id: string; token: string }>(
        "insert into public.forms (organization_id, kind, name) values ($1, 'webhook', 'Elementor') returning id, token",
        [org],
      )).rows[0];
      form = (await q<{ id: string; token: string }>(
        "insert into public.forms (organization_id, name) values ($1, 'טופס באתר') returning id, token",
        [org],
      )).rows[0];
    });
  });

  it("values by label, cf: and cf_ land in the field's shape", async () => {
    const result = await submit(webhook.token, {
      full_name: "דנה",
      phone: "050-7000001",
      custom: {
        "תקציב": "15,000",
        "cf:stage_pick": "ב",
        "cf_tags": "z, x",
        " הסכמה ": "כן",
        "מועד": "2026-12-31",
        "סכום": "150.5",
        "ביקור": "2026-12-01T10:00",
      },
    });
    expect(result.status).toBe("accepted");
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({
      budget: 15000,
      stage_pick: "ב",
      tags: ["x", "z"],
      agree: true,
      when_day: "2026-12-31",
      amount: 15050,
      // 021996: a date with time is stored in toISOString()'s form
      visit: "2026-12-01T08:00:00.000Z",
    });
    expect(lead.message).toBeNull();
  });

  it("a bare key matches its field while unique among the active lead fields (838 ב)", async () => {
    const result = await submit(webhook.token, { phone: "050-7000007", custom: { Rooms: "3" } });
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({ rooms: 3 });
    expect(lead.message).toBeNull();
  });

  it("a bare key that is another field's key or label matches nothing and goes to the note (838 ב)", async () => {
    const result = await submit(webhook.token, { phone: "050-7000008", custom: { size: "5" } });
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({});
    expect(lead.message).toContain("size: 5");
    // the prefixed key still reaches it
    const prefixed = await submit(webhook.token, { phone: "050-7000009", custom: { cf_size: "5" } });
    expect((await leadOf(prefixed.lead_id!)).custom_fields).toEqual({ size: 5 });
  });

  it("an unknown name or a refused value never fails the lead: it is listed in the message with its value", async () => {
    const result = await submit(webhook.token, {
      full_name: "יואב",
      phone: "050-7000002",
      message: "שלום",
      custom: { "צבע": "אדום", "שלב": "ג", "תקציב": "הרבה", "כבוי": "משהו", "תקציב חודשי": ["1", "2"] },
    });
    expect(result.status).toBe("accepted");
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({});
    const message = String(lead.message);
    expect(message.startsWith("שלום\n\nשדות שלא נקלטו:\n")).toBe(true);
    for (const line of ["צבע: אדום", "שלב: ג", "תקציב: הרבה", "תקציב חודשי: 1, 2"]) {
      expect(message).toContain(line);
    }
    // a switched-off field: the name only (review)
    expect(message).toContain("כבוי (שדה שלא נקלט מ-webhook)");
    expect(message).not.toContain("משהו");
  });

  it("a sensitive field or a file is never taken, and its value is kept nowhere", async () => {
    const result = await submit(webhook.token, {
      full_name: "רוני",
      phone: "050-7000003",
      custom: { "אבחנה": "סוד גדול", "cf_doc": "00000000-0000-0000-0000-000000000000", "תקציב": "7" },
    });
    expect(result.status).toBe("accepted");
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({ budget: 7 });
    expect(lead.message).toContain("אבחנה (שדה שלא נקלט מ-webhook)");
    expect(lead.message).toContain("cf_doc (שדה שלא נקלט מ-webhook)");
    expect(String(lead.message)).not.toContain("סוד גדול");
    const stored = await asAdmin(async (q) =>
      (await q<{ payload: Row }>("select payload from public.form_submissions where lead_id = $1", [result.lead_id])).rows[0].payload,
    );
    expect(JSON.stringify(stored)).not.toContain("סוד גדול");
    expect(stored.custom).toBeUndefined();
  });

  // review (high): a value that may belong to a sensitive, never-taken or switched-off field is kept nowhere
  const leaks = (value: string) =>
    asAdmin(async (q) =>
      (await q<{ n: number }>(
        `select (select count(*) from public.leads where organization_id = $1 and (message like $2 or custom_fields::text like $2))
              + (select count(*) from public.activities where organization_id = $1 and (body like $2 or metadata::text like $2))
              + (select count(*) from public.audit_log where organization_id = $1 and changes::text like $2)
              + (select count(*) from public.outbox_events where organization_id = $1 and payload::text like $2)
              + (select count(*) from public.form_submissions where organization_id = $1 and payload::text like $2) as n`,
        [org, `%${value}%`],
      )).rows[0].n,
    );

  it("a name that may mean a sensitive, switched-off or shared-label field lists the name only, also on a repeat", async () => {
    const values = {
      diagnosis: "ערך-רגיש-1",
      CF_diagnosis: "ערך-רגיש-2",
      "cf:Diagnosis": "ערך-רגיש-3",
      "סוד ישן": "ערך-רגיש-4",
      old_secret: "ערך-רגיש-5",
      "מקור פנימי": "ערך-רגיש-6",
      // delta review: near-miss spellings
      "cf: diagnosis": "ערך-רגיש-7",
      "cf-diagnosis": "ערך-רגיש-8",
      "cf.diagnosis": "ערך-רגיש-9",
      "אבחנה *": "ערך-רגיש-10",
      "אבחנה:": "ערך-רגיש-11",
      "מצב בריאות": "ערך-רגיש-12",
      "מצב\u00a0 בריאות\u200f": "ערך-רגיש-13",
      "אַבְחָנָה": "ערך-רגיש-14",
      // second delta review
      "Διάγνωση:": "ערך-רגיש-15",
      "ｄｉａｇｎｏｓｉｓ": "ערך-רגיש-16",
      "ΔΙΆΓΝΩΣΗ": "ערך-רגיש-17",
    };
    const first = await submit(webhook.token, { full_name: "חן", phone: "050-7000010", custom: values });
    expect(first.status).toBe("accepted");
    const lead = await leadOf(first.lead_id!);
    expect(lead.custom_fields).toEqual({});
    for (const name of Object.keys(values)) expect(lead.message).toContain(`${name} (שדה שלא נקלט מ-webhook)`);
    const repeat = await submit(webhook.token, { phone: "050-7000010", custom: values });
    expect(repeat.status).toBe("duplicate");
    for (const value of Object.values(values)) expect(Number(await leaks(value)), value).toBe(0);
  });

  // review: a second, independent guard on the field finally chosen. The fold is replaced, inside a transaction that is
  // rolled back, by one that never matches, so only the chosen-field check stands between the value and the lead.
  it("the chosen field is judged again on its own: with the fold disabled a sensitive value is still kept nowhere", async () => {
    const values: Record<string, string> = {
      "אבחנה": "ערך-שני-1",
      "cf:greek_secret": "ערך-שני-2",
      "cf_doc": "ערך-שני-3",
      "מסמך": "ערך-שני-4",
    };
    const rolledBack = new Error("rolled back on purpose");
    let seen: { custom: Row; note: string; lead: Row; leaks: number[] } | undefined;
    await asAdmin(async (q) => {
      await q(`create or replace function app.intake_webhook_fold(p_text text) returns text
                 language sql volatile set search_path = '' as $f$ select md5(coalesce(p_text, '') || random()::text) $f$`);
      // the fold is now useless: the names do not reach the block list
      const hard = (await q<{ n: number }>("select app.intake_webhook_fold('אבחנה') = app.intake_webhook_fold('אבחנה') as n")).rows[0].n;
      expect(hard).toBe(false);
      const direct = (await q<{ custom: Row; note: string }>(
        "select custom, note from app.intake_webhook_custom($1, $2)",
        [org, JSON.stringify(values)],
      )).rows[0];
      const result = (await q<{ r: { status: string; lead_id: string } }>(
        "select public.intake_submit($1, 'webhook', $2, null, null, false) as r",
        [webhook.token, JSON.stringify({ full_name: "גל", phone: "050-7000015", custom: values })],
      )).rows[0].r;
      expect(result.status).toBe("accepted");
      const lead = (await q<Row>("select custom_fields, message from public.leads where id = $1", [result.lead_id])).rows[0];
      const leaks: number[] = [];
      for (const value of Object.values(values)) {
        leaks.push(Number((await q<{ n: number }>(
          `select (select count(*) from public.leads where organization_id = $1 and (message like $2 or custom_fields::text like $2))
                + (select count(*) from public.activities where organization_id = $1 and (body like $2 or metadata::text like $2))
                + (select count(*) from public.audit_log where organization_id = $1 and changes::text like $2)
                + (select count(*) from public.outbox_events where organization_id = $1 and payload::text like $2)
                + (select count(*) from public.form_submissions where organization_id = $1 and payload::text like $2) as n`,
          [org, `%${value}%`],
        )).rows[0].n));
      }
      seen = { custom: direct.custom, note: direct.note, lead, leaks };
      throw rolledBack;
    }).catch((error) => {
      if (error !== rolledBack) throw error;
    });
    expect(seen).toBeDefined();
    const { custom, note, lead, leaks } = seen!;
    expect(custom).toEqual({});
    expect(lead.custom_fields).toEqual({});
    for (const name of ["אבחנה", "cf:greek_secret", "cf_doc", "מסמך"]) {
      expect(note).toContain(`${name} (שדה שלא נקלט מ-webhook)`);
      expect(lead.message).toContain(`${name} (שדה שלא נקלט מ-webhook)`);
    }
    for (const value of Object.values(values)) expect(String(note)).not.toContain(value);
    // (a switched-off sensitive field is never chosen, so it stays the fold's case alone; tested above)
    expect(leaks).toEqual([0, 0, 0, 0]);
  });

  it("app.intake_webhook_takes refuses sensitive fields and every never-taken type, and nothing else", async () => {
    const never = ["user", "rich_text", "duration", "status", "record_link", "file", "formula", "rollup", "autonumber"];
    const rows = await asAdmin(async (q) =>
      (await q<{ t: string; p: string | null; ok: boolean }>(
        `select t, p, app.intake_webhook_takes(t, p) as ok
           from unnest(array['text', 'number', 'select', 'multi_select', 'checkbox', 'date', 'datetime', 'currency', 'email',
                             'phone', 'url', 'address', 'user', 'rich_text', 'duration', 'status', 'record_link', 'file',
                             'formula', 'rollup', 'autonumber']) t
          cross join unnest(array[null, 'personal', 'sensitive']) p`,
      )).rows,
    );
    for (const r of rows) expect(r.ok, `${r.t}/${r.p}`).toBe(r.p !== "sensitive" && !never.includes(r.t));
    expect((await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.intake_webhook_takes(null, null) as ok")).rows[0].ok))).toBe(false);
  });

  it("a switched-off field never stops its active replacement; a switched-off sensitive one still blocks (second delta review)", async () => {
    const result = await submit(webhook.token, { phone: "050-7000013", custom: { "דמי טיפול": "120", fee_old: "5" } });
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({ fee: 120 });
    // the switched-off field by its own key: the name only
    expect(lead.message).toContain("fee_old (שדה שלא נקלט מ-webhook)");
    expect(String(lead.message)).not.toContain("fee_old: 5");
    // "סוד ישן" is switched off and sensitive: blocked although nothing active takes it
    const blocked = await submit(webhook.token, { phone: "050-7000014", custom: { "סוד ישן": "ערך-רגיש-18" } });
    expect((await leadOf(blocked.lead_id!)).message).toContain("סוד ישן (שדה שלא נקלט מ-webhook)");
    expect(Number(await leaks("ערך-רגיש-18"))).toBe(0);
  });

  it("a technical name is dropped quietly also when it clashes between fields (delta review)", async () => {
    const result = await submit(webhook.token, { phone: "050-7000012", custom: { useragent: "Mozilla/5.0 secret-ua" } });
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({});
    expect(lead.message).toBeNull();
    expect(Number(await leaks("secret-ua"))).toBe(0);
  });

  it("the note keeps its room when the sender's message is long", async () => {
    const result = await submit(webhook.token, { phone: "050-7000011", message: "א".repeat(5000), custom: { "צבע": "לבן" } });
    const message = String((await leadOf(result.lead_id!)).message);
    expect(Array.from(message).length).toBeLessThanOrEqual(5000);
    expect(message.endsWith("שדות שלא נקלטו:\nצבע: לבן")).toBe(true);
  });

  it("technical fields senders add are left out quietly", async () => {
    const result = await submit(webhook.token, {
      phone: "050-7000004",
      custom: {
        "Remote IP": "1.2.3.4", "_wpnonce": "abc", "Form ID": "12", "User Agent": "x", useragent: "x", "Remote-Addr": "x",
        "Client IP": "x", HTTP_USER_AGENT: "x", "form name": "x", "Page URL": "https://x.co/?gclid=1", "IP Address": "x",
        "meta[ip]": "x", "fields[name][id]": "x", "form[id]": "x",
      },
    });
    const lead = await leadOf(result.lead_id!);
    expect(lead.message).toBeNull();
    expect(lead.custom_fields).toEqual({});
  });

  it("a repeat inquiry keeps the values and the note on the inquiry entry", async () => {
    const result = await submit(webhook.token, { phone: "050-7000001", custom: { "תקציב": "9", "צבע": "כחול" } });
    expect(result.status).toBe("duplicate");
    const entry = await asAdmin(async (q) =>
      (await q<Row>(
        "select body, metadata from public.activities where lead_id = $1 and type = 'inquiry' order by created_at desc limit 1",
        [result.lead_id],
      )).rows[0],
    );
    expect((entry.metadata as Row).custom_fields).toEqual({ budget: 9 });
    expect(entry.body).toContain("צבע: כחול");
  });

  it("a regular web form is unchanged: custom values come only from its own fields, with no note", async () => {
    const result = await submit(form.token, { full_name: "טל", phone: "050-7000005", custom: { budget: 5, "צבע": "ירוק" } }, "form");
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({});
    expect(lead.message).toBeNull();
  });

  it("another business's webhook never reaches these fields", async () => {
    const other = await asUser(outsider.id, async (q) =>
      (await q<{ token: string }>("insert into public.forms (organization_id, kind, name) values ($1, 'webhook', 'Wix') returning token", [otherOrg])).rows[0],
    );
    const result = await submit(other.token, { phone: "050-7000006", custom: { "תקציב": "3", "צבע": "סגול" } });
    const lead = await leadOf(result.lead_id!);
    expect(lead.custom_fields).toEqual({ color: "סגול" });
    expect(lead.message).toContain("תקציב: 3");
  });

  it("the helpers are callable by no client role", async () => {
    const rows = await asAdmin(async (q) =>
      (await q<{ role: string; fn: string; ok: boolean }>(
        `select r.role, f.fn, has_function_privilege(r.role, f.fn, 'execute') as ok
           from unnest(array['anon', 'authenticated', 'service_role']) r(role)
          cross join unnest(array['app.intake_webhook_custom(uuid, jsonb)', 'app.intake_webhook_value(text, jsonb, jsonb, text)',
                                  'app.intake_webhook_note_text(text, integer)', 'app.intake_webhook_fold(text)',
                                  'app.intake_webhook_takes(text, text)']) f(fn)`,
      )).rows,
    );
    expect(rows.filter((r) => r.ok)).toEqual([]);
    const direct = await pgError(asService((q) => q("select app.intake_webhook_custom($1, '{}'::jsonb)", [org])));
    expect(direct.code).toBe("42501");
  });
});
