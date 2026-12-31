import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, createOrg, createUser, defaultLeadStatus } from "./helpers";

afterAll(closePool);

/**
 * 021995 (LST-05 completion): the segment judge app.segment_filter_holds filters a custom multiple choice and a custom
 * date with time as the list does (the shared fixture segment-filter.json proves the equal answers, test 590), never
 * leaving such a condition out; a choice no longer among the options cannot be judged (NULL, fail closed); a date with
 * time is compared as an instant, whatever form it was stored in.
 */
describe("segment judge: multiple choice and date with time (021995)", () => {
  let me: { id: string };
  let org: string;
  const lead: Record<string, string> = {};
  const NOW = "2026-12-27T10:00:00Z";

  const holds = (conditions: Array<{ field: string; op: string; value?: string }>, record: string, match: "all" | "any" = "all") =>
    asAdmin(
      async (q) =>
        (
          await q<{ r: boolean | null }>("select app.segment_filter_holds($1, 'lead', $2::jsonb, $3, $4, $5::timestamptz) as r", [
            org,
            JSON.stringify({ match: "all", groups: [{ match, conditions }] }),
            record,
            me.id,
            NOW,
          ])
        ).rows[0].r,
    );

  beforeAll(async () => {
    me = await createUser("sfm-me");
    org = await createOrg(me.id, "עסק בחירה מרובה");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'Asia/Jerusalem' where id = $1", [org]);
      await q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values
           ($1, 'lead', 'interests', 'interests', 'multi_select', '["רכב","דירה"]'::jsonb),
           ($1, 'lead', 'meet', 'meet', 'datetime', '[]'::jsonb)`,
        [org],
      );
      // as stored, the triggers left out: a non-canonical time (00:30 on the 27th in Jerusalem) and a JSON null
      await q("set local session_replication_role = replica");
      for (const [name, cf] of [
        ["A", { interests: ["רכב", "דירה"], meet: "2026-12-27 00:30:00+02" }],
        ["B", { interests: null, meet: "2026-12-26T21:30:00.000Z" }],
        ["C", { interests: [] }],
        ["D", { meet: "not a time" }],
      ] as const) {
        lead[name] = (
          await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, $3, $4::jsonb) returning id", [
            org,
            status,
            `ליד ${name}`,
            JSON.stringify(cf),
          ])
        ).rows[0].id;
      }
    });
  });

  it("contains, not contains, empty and not empty (no key, JSON null and [] are empty)", async () => {
    expect(await holds([{ field: "cf:interests", op: "contains", value: "רכב" }], lead.A)).toBe(true);
    expect(await holds([{ field: "cf:interests", op: "contains", value: "רכב" }], lead.B)).toBe(false);
    expect(await holds([{ field: "cf:interests", op: "not_contains", value: "רכב" }], lead.A)).toBe(false);
    for (const r of [lead.B, lead.C, lead.D]) {
      expect(await holds([{ field: "cf:interests", op: "not_contains", value: "רכב" }], r)).toBe(true);
      expect(await holds([{ field: "cf:interests", op: "empty" }], r)).toBe(true);
      expect(await holds([{ field: "cf:interests", op: "not_empty" }], r)).toBe(false);
    }
    expect(await holds([{ field: "cf:interests", op: "not_empty" }], lead.A)).toBe(true);
  });

  it("never holds for every record any more: a value not among the options cannot be judged (fail closed)", async () => {
    for (const op of ["contains", "not_contains"]) {
      for (const r of [lead.A, lead.B]) expect(await holds([{ field: "cf:interests", op, value: "אופנוע" }], r), op).toBeNull();
    }
    // in an "all" group with a condition that holds: still cannot judge
    expect(await holds([{ field: "name", op: "contains", value: "ליד" }, { field: "cf:interests", op: "contains", value: "אופנוע" }], lead.A)).toBeNull();
    // another kind's operator is left out, as the list leaves it out
    expect(await holds([{ field: "cf:interests", op: "is", value: "רכב" }, { field: "name", op: "contains", value: "B" }], lead.A)).toBe(false);
  });

  it("a date with time by whole days in the business's zone, compared as an instant whatever its stored form", async () => {
    // A: 00:30 on the 27th in Jerusalem, stored with an offset; B: 23:30 on the 26th
    expect(await holds([{ field: "cf:meet", op: "on_or_after", value: "2026-12-27" }], lead.A)).toBe(true);
    expect(await holds([{ field: "cf:meet", op: "on_or_after", value: "2026-12-27" }], lead.B)).toBe(false);
    expect(await holds([{ field: "cf:meet", op: "before", value: "2026-12-27" }], lead.B)).toBe(true);
    expect(await holds([{ field: "cf:meet", op: "last_days", value: "0" }], lead.A)).toBe(true);
    expect(await holds([{ field: "cf:meet", op: "this_week" }], lead.B)).toBe(false);
    expect(await holds([{ field: "cf:meet", op: "empty" }], lead.C)).toBe(true);
    expect(await holds([{ field: "cf:meet", op: "not_empty" }], lead.A)).toBe(true);
    // a missing value does not hold; a stored text that does not read as a time cannot be judged
    expect(await holds([{ field: "cf:meet", op: "before", value: "2027-01-01" }], lead.C)).toBe(false);
    expect(await holds([{ field: "cf:meet", op: "before", value: "2027-01-01" }], lead.D)).toBeNull();
    // a day that does not read is left out, as the list leaves it out
    expect(await holds([{ field: "cf:meet", op: "before", value: "27/12/2026" }], lead.D)).toBe(true);
  });
});
