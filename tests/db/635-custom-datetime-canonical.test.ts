import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, pgError } from "./helpers";

afterAll(closePool);

/**
 * 021996 (LST-05 completion): a custom date with time is stored in JavaScript's toISOString() form (UTC, milliseconds),
 * whoever writes it, so the list filter's text comparison is its instant's. An unchanged stored value is never touched;
 * a text that does not read as a time is left for app.check_custom_fields to refuse.
 */
describe("custom date with time stored canonically (021996)", () => {
  let me: { id: string };
  let org: string;
  let status: string;

  const stored = (table: string, id: string, key: string) =>
    asAdmin(async (q) => (await q<{ v: unknown }>(`select custom_fields -> $2 as v from public.${table} where id = $1`, [id, key])).rows[0].v);

  beforeAll(async () => {
    me = await createUser("dtc-me");
    org = await createOrg(me.id, "עסק זמנים");
    status = await defaultLeadStatus(org);
    await asAdmin((q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, is_read_only) values
           ($1, 'lead', 'meet', 'meet', 'datetime', false), ($1, 'lead', 'locked', 'locked', 'datetime', true),
           ($1, 'lead', 'note', 'note', 'text', false), ($1, 'contact', 'meet', 'meet', 'datetime', false)`,
        [org],
      ),
    );
  });

  const newLead = (cf: Record<string, unknown>) =>
    asUser(me.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, 'ליד', $3::jsonb) returning id", [
          org,
          status,
          JSON.stringify(cf),
        ])
      ).rows[0].id,
    );

  it("a person's insert and update ($merge) store UTC with milliseconds; other fields are untouched", async () => {
    const id = await newLead({ meet: "2026-07-01 10:00+03", note: "2026-07-01 10:00+03" });
    expect(await stored("leads", id, "meet")).toBe("2026-07-01T07:00:00.000Z");
    expect(await stored("leads", id, "note")).toBe("2026-07-01 10:00+03");
    await asUser(me.id, (q) => q(`update public.leads set custom_fields = '{"$merge": {"meet": "2026-12-27T00:30:00.123+02:00"}}'::jsonb where id = $1`, [id]));
    expect(await stored("leads", id, "meet")).toBe("2026-12-26T22:30:00.123Z");
  });

  it("a server write is made canonical too, on contacts as on leads", async () => {
    const id = await asAdmin(async (q) =>
      (await q<{ id: string }>(`insert into public.contacts (organization_id, first_name, custom_fields) values ($1, 'א', '{"meet": "2026-03-27 01:59:59.9999+02"}'::jsonb) returning id`, [org])).rows[0].id,
    );
    expect(await stored("contacts", id, "meet")).toBe("2026-03-26T23:59:59.999Z");
  });

  it("an unchanged stored value is left as it is, so an unrelated update never trips a read-only field", async () => {
    const id = await newLead({});
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(`update public.leads set custom_fields = '{"locked": "2026-07-01 10:00+03"}'::jsonb where id = $1`, [id]);
    });
    await asUser(me.id, (q) => q(`update public.leads set custom_fields = '{"$merge": {"note": "x"}}'::jsonb where id = $1`, [id]));
    expect(await stored("leads", id, "locked")).toBe("2026-07-01 10:00+03");
  });

  it("a text that does not read as a time, or is past the check's 40 characters, is left for the check to refuse", async () => {
    expect((await pgError(newLead({ meet: "tomorrow-ish" }))).hint).toBe("custom_field:invalid");
    expect((await pgError(newLead({ meet: `2026-07-01T10:00:00+03:00${" ".repeat(20)}` }))).hint).toBe("custom_field:invalid");
  });
});
