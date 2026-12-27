import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };

const FIXTURE = JSON.parse(readFileSync(join(__dirname, "../unit/fixtures/hebrew-anniversary.json"), "utf8")) as Array<{
  day: string;
  year: number;
  expect: string | null;
}>;

// HEB-04: the Hebrew date beside the Gregorian one, and a date rule that comes round every year by the Hebrew date.
describe("Hebrew dates (HEB-04)", () => {
  let owner: U, member: U, stranger: U;
  let org: string, otherOrg: string;

  const keyOn = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('hebrew_dates', $2::boolean) where organization_id = $1", [o, on]),
    );
  const rule = (config: Record<string, unknown>, active = true, who: U = owner, o = org) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active)
           values ($1, 'יום הולדת עברי', 'contact', 'date_reached', $2, '[{"type": "notify", "to": "admins", "title": "יום הולדת עברי: {{name}}"}]', $3)
           returning id`,
          [o, JSON.stringify(config), active],
        )
      ).rows[0].id,
    );
  const runDates = () =>
    asAdmin(async (q) => {
      await q("select set_config('app.date_trigger_hour', '0', true)");
      return (await q<{ n: number }>("select app.run_date_automations() as n")).rows[0].n;
    });
  const runsOf = (ruleId: string) =>
    asAdmin(async (q) =>
      (await q<{ entity_id: string; run_key: string }>("select entity_id, run_key from public.automation_runs where automation_id = $1 order by entity_id", [ruleId])).rows,
    );
  const contact = (name: string, birth: string, o = org) =>
    asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, birth_date) values ($1, $2, $3, $4) returning id", [o, name, o === org ? owner.id : stranger.id, birth])).rows[0].id,
    );
  // a birth date (in an earlier Hebrew year) whose Hebrew anniversary this Hebrew year is the given day
  const bornFor = (target: string) =>
    asAdmin(async (q) => {
      const r = await q<{ d: string }>(
        `select to_char(d, 'YYYY-MM-DD') as d from generate_series($1::date - 20 * 366, $1::date - 2 * 366, interval '1 day') g(d)
          where app.hebrew_anniversary(d::date, (select h_year from app.hebrew_date($1::date))) = $1::date
          limit 1`,
        [target],
      );
      return r.rows[0].d;
    });
  const today = () => asAdmin(async (q) => (await q<{ d: string }>("select to_char((now() at time zone 'Asia/Jerusalem')::date, 'YYYY-MM-DD') as d")).rows[0].d);
  const dayAt = (offset: number) =>
    asAdmin(async (q) => (await q<{ d: string }>("select to_char((now() at time zone 'Asia/Jerusalem')::date + $1::int, 'YYYY-MM-DD') as d", [offset])).rows[0].d);

  beforeAll(async () => {
    owner = await createUser("heb-owner");
    member = await createUser("heb-member");
    stranger = await createUser("heb-stranger");
    org = await createOrg(owner.id, "עסק עברי");
    otherOrg = await createOrg(stranger.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'Asia/Jerusalem' where id in ($1, $2)", [org, otherOrg]);
      await q("insert into public.memberships (organization_id, user_id, role) values ($1, $2, 'member')", [org, member.id]);
    });
  });

  it("app.hebrew_anniversary equals hebrewAnniversary() on the shared fixture", async () => {
    const got = await asAdmin(async (q) =>
      (
        await q<{ d: string | null }>(
          "select to_char(app.hebrew_anniversary(x.day::date, x.year), 'YYYY-MM-DD') as d from jsonb_to_recordset($1::jsonb) as x(day text, year int, n int) order by x.n",
          [JSON.stringify(FIXTURE.map((row, n) => ({ ...row, n })))],
        )
      ).rows.map((r) => r.d),
    );
    expect(got).toEqual(FIXTURE.map((row) => row.expect));
  });

  it("the key is in every plan (owner (967) א), off in the fallback", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'hebrew_dates' as v from public.plans")).rows);
    expect(plans.length).toBeGreaterThan(0);
    const expected: Record<string, boolean> = { free: true, personal: true, basic: true, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
    expect(await asAdmin(async (q) => (await q<{ v: unknown }>("select app.plan_key_defaults() -> 'features' -> 'hebrew_dates' as v")).rows[0].v)).toBe(false);
  });

  it("a Hebrew rule needs the key; a wrong calendar is refused; switching off and deleting stay allowed", async () => {
    await keyOn(org, false);
    expect((await pgError(rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }))).hint).toBe("feature:hebrew_dates");
    expect((await pgError(rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }, false))).hint).toBe("feature:hebrew_dates");
    await keyOn(org, true);
    expect((await pgError(rule({ field: "birth_date", days: 0, direction: "after", calendar: "lunar" }))).hint).toBe("automation:calendar");
    const id = await rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" });
    await keyOn(org, false);
    await asUser(owner.id, (q) => q("update public.automations set is_active = false, name = 'כבוי' where id = $1", [id]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.automations set is_active = true where id = $1", [id])))).hint).toBe("feature:hebrew_dates");
    // a Gregorian rule is untouched by the key; a Gregorian rule on the birth date is refused (the birthday trigger's)
    await rule({ field: "created_at", days: 0, direction: "after" }, false);
    expect((await pgError(rule({ field: "birth_date", days: 0, direction: "after" }, false))).hint).toBe("automation:birth_date_hebrew");
    // an outsider gets RLS's own refusal
    expect((await pgError(rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }, true, stranger))).code).toBe("42501");
    await asUser(owner.id, (q) => q("delete from public.automations where id = $1", [id]));
  });

  it("runs every year on the Hebrew anniversary, once per year, never in the date's own Hebrew year, never without the key", async () => {
    await keyOn(org, true);
    const t = await today();
    const born = await bornFor(t);
    const due = await contact("נולד בתאריך עברי של היום", born);
    const notDue = await contact("נולד באותו תאריך לועזי", `${Number(born.slice(0, 4)) + 1}${t.slice(4)}`);
    const thisYear = await contact("נולד היום", t);
    const elsewhere = await contact("בעסק אחר", born, otherOrg);
    const r = await rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" });
    await runDates();
    const runs = await runsOf(r);
    const hyear = await asAdmin(async (q) => (await q<{ y: number }>("select h_year as y from app.hebrew_date($1::date)", [t])).rows[0].y);
    expect(runs.map((x) => x.entity_id)).toEqual([due]);
    expect(runs[0].run_key).toBe(`hdate:birth_date:after:0:${hyear}:${due}:${born}`);
    expect([notDue, thisYear, elsewhere]).not.toContain(runs[0].entity_id);
    // once per year
    await runDates();
    expect((await runsOf(r)).length).toBe(1);
    // without the key the rule runs nothing
    const r2 = await rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" });
    await keyOn(org, false);
    await runDates();
    expect(await runsOf(r2)).toEqual([]);
    await keyOn(org, true);
    // AUT-06's facts read the field's own day from the run key
    const facts = await asAdmin(async (q) =>
      (await q<{ f: { day: string } }>("select app.automation_run_facts('date_reached', '{}'::jsonb, 'contact', $1, $2, $3) as f", [org, due, runs[0].run_key])).rows[0].f,
    );
    expect(facts).toEqual({ day: born });
  });

  it("a retry of a Hebrew rule's run ends feature_off without the key (review 3)", async () => {
    await keyOn(org, true);
    const id = await rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }, false);
    const c = await contact("ריצה לניסיון חוזר", "1990-01-01");
    const run = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, next_retry_at, retry_count) values ($1, $2, 'contact', $3, 'hdate:x', 'failed', now() - interval '1 minute', 0) returning id",
          [org, id, c],
        )
      ).rows[0].id,
    );
    await keyOn(org, false);
    const result = await asAdmin(async (q) => (await q<{ r: string }>("select app.retry_automation_run($1) as r", [run])).rows[0].r);
    expect(result).toBe("ended");
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select retry_note as n from public.automation_runs where id = $1", [run])).rows[0].n)).toBe("feature_off");
    await keyOn(org, true);
  });

  it("perf bound: a Hebrew scan over 2,000 contacts with birth dates stays within a few seconds", async () => {
    await keyOn(org, true);
    const perfOrg = await createOrg(owner.id, "עסק מדידה");
    await keyOn(perfOrg, true);
    await asAdmin((q) =>
      q(
        "insert into public.contacts (organization_id, first_name, owner_id, birth_date) select $1, 'איש ' || g, $2, date '1950-01-01' + (g * 7) from generate_series(1, 2000) g",
        [perfOrg, owner.id],
      ),
    );
    await rule({ field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }, true, owner, perfOrg);
    const started = Date.now();
    await runDates();
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("days before the Hebrew anniversary, on a custom date field", async () => {
    await keyOn(org, true);
    await asUser(owner.id, (q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'contact', 'memorial', 'יום זיכרון', 'date')", [org]),
    );
    const target = await dayAt(7);
    const born = await bornFor(target);
    const id = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, custom_fields) values ($1, 'אזכרה', $2, jsonb_build_object('memorial', $3::text)) returning id", [org, owner.id, born])).rows[0].id,
    );
    const r = await rule({ field: "cf:memorial", days: 7, direction: "before", calendar: "hebrew" });
    await runDates();
    expect((await runsOf(r)).map((x) => x.entity_id)).toEqual([id]);
    // a member cannot read another business's anniversaries through anything new: the function is not callable
    expect((await pgError(asUser(member.id, (q) => q("select app.hebrew_anniversary(current_date, 6000)")))).code).toBe("42501");
  });
});
