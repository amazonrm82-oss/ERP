import { afterAll, describe, expect, it } from "vitest";

import fixture from "../unit/fixtures/message-values-english.json";
import { asAdmin, closePool } from "./helpers";

/**
 * HEB-07 (backlog 17): app.message_values_english, which the email and SMS composers call for an English template, equals
 * its TS mirror messageValuesEnglish() (src/features/message-templates/values-english.ts) on the shared fixture
 * tests/unit/fixtures/message-values-english.json; the screens' previews use the mirror.
 */
afterAll(closePool);

describe("app.message_values_english on the shared fixture", () => {
  it("answers every case as the TS mirror does", async () => {
    const got = await asAdmin(async (q) => {
      const out: unknown[] = [];
      for (const c of fixture.cases) {
        out.push((await q<{ r: unknown }>("select app.message_values_english($1::jsonb) as r", [JSON.stringify(c.in)])).rows[0].r);
      }
      return out;
    });
    expect(got).toEqual(fixture.cases.map((c) => c.out));
  });

  it("a null input answers an empty object", async () => {
    const got = await asAdmin(async (q) => (await q<{ r: unknown }>("select app.message_values_english(null) as r")).rows[0].r);
    expect(got).toEqual({});
  });
});
