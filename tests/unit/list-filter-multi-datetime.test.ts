import { describe, expect, it } from "vitest";

import { filterFields, filterToPostgrest, publicFields } from "@/features/list-filters/server";
import { OPS_BY_KIND, valueKind, type FilterTree } from "@/features/list-filters/model";
import type { FieldDefinition } from "@/features/custom-fields/types";

// LST-05 completion: a custom multiple choice and a date with time filter in the advanced list filter.

const USER = "11111111-1111-4111-8111-111111111111";
// Wednesday 15 July 2026, 10:00 in Jerusalem
const ctx = { userId: USER, now: new Date("2026-07-15T07:00:00Z") };

const customField = (key: string, type: FieldDefinition["type"], options: string[] = []): FieldDefinition => ({
  id: key,
  key,
  label: key,
  type,
  options,
  isRequired: false,
  isActive: true,
  helpText: null,
});

const defs = [customField("interests", "multi_select", ["ספורט", 'בע"מ, (חדש)', "a\\b"]), customField("meeting_at", "datetime")];
const fields = filterFields("lead", { statuses: [], sources: [], members: [], tags: [], fields: defs });

const one = (field: string, op: string, value = "", at = ctx) =>
  filterToPostgrest({ match: "all", groups: [{ match: "all", conditions: [{ field, op, value }] }] } as FilterTree, fields, at);

describe("multiple choice", () => {
  it("is offered with its options and the operators of its kind", () => {
    const field = publicFields(fields).find((f) => f.key === "cf:interests");
    expect(field?.kind).toBe("multi");
    expect(field?.options?.map((o) => o.value)).toEqual(["ספורט", 'בע"מ, (חדש)', "a\\b"]);
    expect(OPS_BY_KIND.multi).toEqual(["contains", "not_contains", "empty", "not_empty"]);
    expect(valueKind("multi", "contains")).toBe("option");
    expect(valueKind("multi", "empty")).toBe("none");
  });

  it("contains / not contains compare the JSON array, quoted as one value", () => {
    expect(one("cf:interests", "contains", "ספורט").logic).toBe('and(and(custom_fields->interests.cs."[\\"ספורט\\"]"))');
    expect(one("cf:interests", "not_contains", "ספורט").logic).toBe(
      'and(and(or(custom_fields->interests.is.null,custom_fields->interests.not.cs."[\\"ספורט\\"]")))',
    );
  });

  it("an option with quotes, commas, parentheses or a backslash stays inside its quotes", () => {
    // JSON: ["בע\"מ, (חדש)"]; every quote and backslash escaped once more for PostgREST
    expect(one("cf:interests", "contains", 'בע"מ, (חדש)').logic).toBe('and(and(custom_fields->interests.cs."[\\"בע\\\\\\"מ, (חדש)\\"]"))');
    expect(one("cf:interests", "contains", "a\\b").logic).toBe('and(and(custom_fields->interests.cs."[\\"a\\\\\\\\b\\"]"))');
  });

  it("empty and not empty cover null and an empty array", () => {
    expect(one("cf:interests", "empty").logic).toBe('and(and(or(custom_fields->interests.is.null,custom_fields->interests.eq."[]")))');
    expect(one("cf:interests", "not_empty").logic).toBe('and(and(and(custom_fields->interests.not.is.null,custom_fields->interests.neq."[]")))');
  });

  it("only the field's own options; anything else, an injection attempt or another kind's operator is skipped", () => {
    for (const bad of ["כדורגל", '"]),id.neq.(0', "ספורט\"),or(id.neq.0", ""]) {
      expect(one("cf:interests", "contains", bad).skipped, bad).toBe(1);
      expect(one("cf:interests", "not_contains", bad).skipped, bad).toBe(1);
    }
    expect(one("cf:interests", "is", "ספורט").skipped).toBe(1);
    expect(one("cf:interests", "gt", "1").skipped).toBe(1);
  });
});

describe("date with time", () => {
  it("filters as a timestamp by whole days in the business's zone, reading the stored text", () => {
    expect(publicFields(fields).find((f) => f.key === "cf:meeting_at")?.kind).toBe("date");
    expect(one("cf:meeting_at", "before", "2026-08-01").logic).toBe('and(and(custom_fields->>meeting_at.lt."2026-07-31T21:00:00.000Z"))');
    expect(one("cf:meeting_at", "on_or_after", "2026-08-01").logic).toBe('and(and(custom_fields->>meeting_at.gte."2026-07-31T21:00:00.000Z"))');
    expect(one("cf:meeting_at", "empty").logic).toBe("and(and(custom_fields->>meeting_at.is.null))");
    expect(one("cf:meeting_at", "not_empty").logic).toBe("and(and(custom_fields->>meeting_at.not.is.null))");
  });

  it("between two days is two conditions; the business's zone decides the bound", () => {
    const tree = {
      match: "all",
      groups: [
        {
          match: "all",
          conditions: [
            { field: "cf:meeting_at", op: "on_or_after", value: "2026-12-01" },
            { field: "cf:meeting_at", op: "before", value: "2026-12-08" },
          ],
        },
      ],
    } as FilterTree;
    expect(filterToPostgrest(tree, fields, ctx).logic).toBe(
      'and(and(custom_fields->>meeting_at.gte."2026-11-30T22:00:00.000Z",custom_fields->>meeting_at.lt."2026-12-07T22:00:00.000Z"))',
    );
    expect(filterToPostgrest(tree, fields, { ...ctx, timeZone: "UTC" }).logic).toBe(
      'and(and(custom_fields->>meeting_at.gte."2026-12-01T00:00:00.000Z",custom_fields->>meeting_at.lt."2026-12-08T00:00:00.000Z"))',
    );
  });

  it("a date that does not read, or a value that tries to break out, is skipped", () => {
    for (const bad of ["1/8/2026", "2026-02-30", '2026-08-01"),id.neq.(0', "now()"]) {
      expect(one("cf:meeting_at", "before", bad).skipped, bad).toBe(1);
    }
  });
});

describe("a dynamic segment", () => {
  it("leaves both out, as app.segment_filter_holds does, so the list and the send-time judge agree", () => {
    const segmentFields = filterFields("lead", { statuses: [], sources: [], members: [], tags: [], fields: defs, segment: true });
    expect(segmentFields.some((f) => f.key === "cf:interests" || f.key === "cf:meeting_at")).toBe(false);
    const tree = { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:interests", op: "contains", value: "ספורט" }] }] } as FilterTree;
    expect(filterToPostgrest(tree, segmentFields, ctx)).toEqual({ logic: null, skipped: 1 });
  });
});
