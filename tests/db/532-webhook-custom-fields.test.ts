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
      visit: "2026-12-01T08:00:00Z",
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
    for (const line of ["צבע: אדום", "שלב: ג", "תקציב: הרבה", "כבוי: משהו", "תקציב חודשי: 1, 2"]) {
      expect(message).toContain(line);
    }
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
    expect(lead.message).toContain("מסמך (שדה שלא נקלט מ-webhook)");
    expect(String(lead.message)).not.toContain("סוד גדול");
    const stored = await asAdmin(async (q) =>
      (await q<{ payload: Row }>("select payload from public.form_submissions where lead_id = $1", [result.lead_id])).rows[0].payload,
    );
    expect(JSON.stringify(stored)).not.toContain("סוד גדול");
    expect(stored.custom).toBeUndefined();
  });

  it("technical fields senders add are left out quietly", async () => {
    const result = await submit(webhook.token, {
      phone: "050-7000004",
      custom: { "Remote IP": "1.2.3.4", "_wpnonce": "abc", "Form ID": "12", "User Agent": "x" },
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
                                  'app.intake_webhook_note_text(text, integer)']) f(fn)`,
      )).rows,
    );
    expect(rows.filter((r) => r.ok)).toEqual([]);
    const direct = await pgError(asService((q) => q("select app.intake_webhook_custom($1, '{}'::jsonb)", [org])));
    expect(direct.code).toBe("42501");
  });
});
