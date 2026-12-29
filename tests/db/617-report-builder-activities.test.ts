import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { awayFromMidnight, MIDNIGHT_WAIT_TIMEOUT_MS } from "./clock";
import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

// RPT-04 completion: the timeline (activities) as a report builder object. It is read through the definer row source
// app.report_builder_activity_rows (one indexed range of created_at, the private rule applied there, ids and codes only) and
// the subject rule of activities_select is asked once per statement against the records' own RLS (the object's base), so
// the builder counts exactly what the caller reads in public.activities, without its per-entry policy.

beforeEach(() => awayFromMidnight(), MIDNIGHT_WAIT_TIMEOUT_MS);
afterAll(closePool);

const FIXTURE_TIMEOUT_MS = 180_000;

type U = { id: string; email: string };
type Row = { k1: string | null; l1: string | null; k2: string | null; l2: string | null; value: number };
type Answer = {
  allowed: boolean;
  rows?: Row[];
  total?: number;
  current?: number;
  previous?: number;
  period?: { from: string; to: string } | null;
  period_cut?: boolean;
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const run = (user: string, org: string, spec: unknown, filters: unknown = {}) =>
  asUser(user, async (q) => (await one<{ r: Answer }>(q, "select public.custom_report_run($1, $2, $3) as r", [org, JSON.stringify(spec), JSON.stringify(filters)])).r);

// what the caller reads in public.activities itself (activities_select), by type, over the last `days` days
const direct = (user: string, org: string, days: number) =>
  asUser(user, async (q) =>
    Object.fromEntries(
      (
        await q<{ type: string; n: string }>(
          "select type, count(*) as n from public.activities where organization_id = $1 and created_at >= now() - make_interval(days => $2) group by type",
          [org, days],
        )
      ).rows.map((r) => [r.type, Number(r.n)]),
    ),
  );

const byKey = (rows: Row[] | undefined) => Object.fromEntries((rows ?? []).map((r) => [r.k1 ?? "", Number(r.value)]));

// calendar days back from today in the business zone
const day = (d: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const t = new Date(`${today}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - d);
  return t.toISOString().slice(0, 10);
};

describe("the timeline object counts what activities_select shows", () => {
  let owner: U, admin: U, member: U, other: U, outsider: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("rba-owner");
    org = await createOrg(owner.id, "עסק ציר זמן");
    admin = await addMember(org, owner.id, "admin", "rba-admin");
    member = await addMember(org, owner.id, "member", "rba-member");
    other = await addMember(org, owner.id, "member", "rba-other");
    outsider = await createUser("rba-outsider");
    await createOrg(outsider.id, "עסק אחר");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    await asAdmin(async (q) => {
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and is_default", [org])).id;
      const lead = async (ownerId: string) =>
        (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'ליד', $3) returning id", [org, status, ownerId])).id;
      const contact = async (ownerId: string) =>
        (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'איש', $2) returning id", [org, ownerId])).id;
      const company = async (ownerId: string) =>
        (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה', $2) returning id", [org, ownerId])).id;
      const pipeline = (await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 and is_default", [org])).id;
      const stage = (await one<{ id: string }>(q, "select id from public.stages where organization_id = $1 and pipeline_id = $2 order by position limit 1", [org, pipeline])).id;
      const deal = async (ownerId: string, contactId: string | null) =>
        (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [org, pipeline, stage, ownerId, contactId])).id;
      const mineLead = await lead(member.id);
      const theirLead = await lead(other.id);
      const mineContact = await contact(member.id);
      const theirContact = await contact(other.id);
      const theirCompany = await company(other.id);
      const mineCompany = await company(member.id);
      const theirDeal = await deal(other.id, null);
      const add = async (type: string, by: string, subject: Record<string, string>, isPrivate = false, daysAgo = 1) =>
        q(
          `insert into public.activities (organization_id, type, body, created_by, is_private, created_at, occurred_at, lead_id, contact_id, company_id, deal_id)
           values ($1, $2, 'גוף פרטי', $3, $4, now() - make_interval(days => $5), now() - make_interval(days => $5), $6, $7, $8, $9)`,
          [org, type, by, isPrivate, daysAgo, subject.lead ?? null, subject.contact ?? null, subject.company ?? null, subject.deal ?? null],
        );
      await add("note", member.id, { lead: mineLead });
      await add("call", other.id, { lead: mineLead });
      await add("call", other.id, { lead: theirLead });
      await add("email", member.id, { contact: mineContact });
      await add("note", other.id, { contact: theirContact });
      await add("meeting", other.id, { company: theirCompany });
      await add("meeting", other.id, { company: mineCompany });
      // a deal the member does not read, beside a contact they do: readable through the contact, kind "deal"
      await add("whatsapp", other.id, { deal: theirDeal, contact: mineContact });
      await add("sms", other.id, { deal: theirDeal });
      // private notes: only the author (and owners/admins) read them
      await add("note", member.id, { lead: mineLead }, true);
      await add("note", other.id, { lead: mineLead }, true);
      // outside the report's 30 days
      await add("call", member.id, { lead: mineLead }, false, 45);
    });
  });

  it("each role gets exactly the entries public.activities shows it, by type", async () => {
    for (const user of [owner, admin, member, other]) {
      const r = await run(user.id, org, { object: "activity", groups: ["type"] });
      expect(r.allowed).toBe(true);
      const expected = await direct(user.id, org, 30);
      expect(byKey(r.rows), user.email).toEqual(expected);
      expect(Number(r.total)).toBe(Object.values(expected).reduce((a, b) => a + b, 0));
      expect(r.period).toEqual({ from: day(29), to: day(0) });
    }
    // the member: their lead (2 + their own private note), their contact (2), their company (1); not the other's private note
    expect(Number((await run(member.id, org, { object: "activity" })).total)).toBe(6);
    // the owner reads every entry of the 30 days, both private notes included
    expect(Number((await run(owner.id, org, { object: "activity" })).total)).toBe(11);
  });

  it("groups by record kind and author, and filters the author by 'me'", async () => {
    const kinds = byKey((await run(member.id, org, { object: "activity", groups: ["record"] })).rows);
    expect(kinds).toEqual({ lead: 3, contact: 1, company: 1, deal: 1 });
    const mine = await run(member.id, org, {
      object: "activity",
      filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "author", op: "is", value: "me" }] }] },
    });
    expect(Number(mine.total)).toBe(3);
    const authors = byKey((await run(owner.id, org, { object: "activity", groups: ["author"] })).rows);
    expect(authors).toEqual({ [member.id]: 3, [other.id]: 8 });
  });

  it("reads its own date field only, and a year asked is cut to 366 days", async () => {
    expect((await pgError(run(owner.id, org, { object: "activity", date_field: "author" }))).hint).toBe("report_builder:spec");
    const year = await run(owner.id, org, { object: "activity" }, { from: day(400), to: day(0) });
    expect(year).toMatchObject({ period: { from: day(365), to: day(0) }, period_cut: true });
    expect(Number(year.total)).toBe(12);
    const number = await run(member.id, org, { object: "activity", view: "number" });
    expect(Number(number.current)).toBe(6);
    expect(Number(number.previous)).toBe(1);
  });

  it("the records answer carries the entry's own fields, never its body", async () => {
    const r = await asUser(member.id, async (q) =>
      (await one<{ r: { allowed: boolean; object: string; items: Array<Record<string, unknown>> } }>(q, "select public.custom_report_records($1, $2, '{}'::jsonb) as r", [
        org,
        JSON.stringify({ object: "activity", groups: ["type"] }),
      ])).r,
    );
    expect(r.allowed).toBe(true);
    expect(r.object).toBe("activity");
    expect(r.items).toHaveLength(6);
    for (const item of r.items) {
      expect(Object.keys(item.activity as object).sort()).toEqual(["at", "author", "record", "type"]);
      expect(JSON.stringify(item)).not.toContain("גוף");
    }
  });

  it("the row source answers only members, ids and codes, a bounded range, and the private rule", async () => {
    const rows = (user: string, days = 30) =>
      asUser(user, async (q) =>
        (await q<Record<string, unknown>>("select * from app.report_builder_activity_rows($1, now() - make_interval(days => $2), now())", [org, days])).rows,
      );
    expect(await rows(outsider.id)).toEqual([]);
    const seen = await rows(member.id);
    // the subject is NOT judged here (the run does it under RLS); the other's private note is left out here
    expect(seen).toHaveLength(10);
    expect(Object.keys(seen[0]).sort()).toEqual(["company_id", "contact_id", "created_at", "created_by", "deal_id", "id", "lead_id", "organization_id", "type"]);
    expect(await rows(admin.id)).toHaveLength(11);
    expect((await pgError(rows(owner.id, 400))).code).toBe("22023");
    // the body is pinned: a change needs a fresh independent review (a definer that reads activities without their policy)
    const fn = await asAdmin(async (q) =>
      one<{ md5: string; definer: boolean; config: string[] }>(
        q,
        "select md5(p.prosrc) as md5, p.prosecdef as definer, p.proconfig as config from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'report_builder_activity_rows'",
      ),
    );
    expect(fn).toEqual({ md5: "e126941528c9b5697cee7c836c7edd9f", definer: true, config: ['search_path=""'] });
    // never in the API: anon has no right to run it
    expect(
      (await pgError(asAdmin(async (q) => {
        await q("set local role anon");
        await q("select * from app.report_builder_activity_rows($1, now() - interval '1 day', now())", [org]);
      }))).code,
    ).toBe("42501");
  });
});

// The speed bound: 50,000 entries over two years on 4,000 leads and contacts, analyzed. Before this object was built a
// count by type over 30 days took about 1 s for the owner and 7.8 s for a member with team visibility (a year: 14.7 s and
// 116 s) through public.activities' per-entry policy. Through the row source it takes about 50-150 ms locally; the bound
// leaves the CI runner (about twice as slow) room and stays far below the hosted 8 s statement limit.
describe("speed of the timeline object", () => {
  const BOUND_MS = 2000;
  let owner: U, member: U;
  let org: string;
  let teamA: string;

  beforeAll(async () => {
    owner = await createUser("rbs-owner");
    org = await createOrg(owner.id, "עסק עמוס בפעילות");
    member = await addMember(org, owner.id, "member", "rbs-member");
    const other = await addMember(org, owner.id, "member", "rbs-other");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'team' where id = $1", [org]));
    await asAdmin(async (q) => {
      teamA = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'א') returning id", [org])).id;
      const teamB = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'ב') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $4, $5)", [org, teamA, member.id, teamB, other.id]);
      await q("set local session_replication_role = replica");
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and is_default", [org])).id;
      await q(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, team_id)
         select $1, $2, 'ליד ' || g, case when g % 3 = 0 then $3::uuid else $4::uuid end, case when g % 3 = 0 then $5::uuid else $6::uuid end
           from generate_series(1, 2000) g`,
        [org, status, member.id, other.id, teamA, teamB],
      );
      await q(
        `insert into public.contacts (organization_id, first_name, owner_id, team_id)
         select $1, 'איש ' || g, case when g % 3 = 0 then $2::uuid else $3::uuid end, case when g % 3 = 0 then $4::uuid else $5::uuid end
           from generate_series(1, 2000) g`,
        [org, member.id, other.id, teamA, teamB],
      );
      const leads = (await q<{ id: string }>("select id from public.leads where organization_id = $1 order by id", [org])).rows.map((r) => r.id);
      const contacts = (await q<{ id: string }>("select id from public.contacts where organization_id = $1 order by id", [org])).rows.map((r) => r.id);
      await q(
        `insert into public.activities (organization_id, type, body, occurred_at, created_at, updated_at, lead_id, contact_id, created_by, is_private)
         select $1, (array['note','call','meeting','email','whatsapp','sms'])[1 + g % 6], 'גוף', now() - (g % 730) * interval '1 day',
                now() - (g % 730) * interval '1 day', now(),
                case when g % 2 = 0 then ($2::uuid[])[1 + g % 2000] end, case when g % 2 = 1 then ($3::uuid[])[1 + g % 2000] end,
                case when g % 4 = 0 then $4::uuid else $5::uuid end, g % 12 = 0
           from generate_series(1, 50000) g`,
        [org, leads, contacts, member.id, other.id],
      );
    });
    await asAdmin((q) => q("analyze public.leads, public.contacts, public.activities, public.team_members, public.teams"));
  }, FIXTURE_TIMEOUT_MS);

  // what the member reads, worked out as the superuser by the visibility rule itself (team A or their own records; a private
  // entry only their own), so the timed run is checked without the slow per-entry policy
  const memberExpected = (fromDay: number) =>
    asAdmin(async (q) =>
      Number(
        (
          await one<{ n: string }>(
            q,
            `select count(*) as n from public.activities a
               left join public.leads l on l.id = a.lead_id left join public.contacts c on c.id = a.contact_id
              where a.organization_id = $1 and a.created_at >= ($2::date::timestamp at time zone 'Asia/Jerusalem')
                and (coalesce(l.team_id, c.team_id) = $3 or coalesce(l.owner_id, c.owner_id) = $4)
                and (not a.is_private or a.created_by = $4)`,
            [org, day(fromDay), teamA, member.id],
          )
        ).n,
      ),
    );

  it.each([
    ["by type", { object: "activity", groups: ["type"] }],
    ["by record kind and author", { object: "activity", groups: ["record", "author"] }],
    ["by week", { object: "activity", groups: ["created:week"] }],
    ["number", { object: "activity", view: "number" }],
  ])("%s: 30 days and a full year, as the owner and as a member with team visibility, within the bound", async (name, spec) => {
    for (const [who, user] of [["owner", owner], ["member", member]] as const) {
      for (const [range, filters, fromDay] of [["30 days", {}, 29], ["a year asked", { from: day(365), to: day(0) }, 365]] as const) {
        const started = Date.now();
        const r = await run(user.id, org, spec, filters);
        const took = Date.now() - started;
        const number = (spec as { view?: string }).view === "number";
        console.info(`RPT-04 activity ${name}, ${who}, ${range}: ${took} ms, ${number ? `current ${r.current}, previous ${r.previous}` : `total ${r.total}`}`);
        expect(r.allowed).toBe(true);
        if (!number) {
          if (who === "member") expect(Number(r.total)).toBe(await memberExpected(fromDay));
          else expect(Number(r.total)).toBeGreaterThan(await memberExpected(fromDay));
        } else {
          expect(Number(r.current)).toBeGreaterThan(0);
          expect(Number(r.previous)).toBeGreaterThan(0);
        }
        expect(took, `${name} ${who} ${range}`).toBeLessThan(BOUND_MS);
      }
    }
  });

  it("the owner's year by type equals public.activities' own count", async () => {
    const r = await run(owner.id, org, { object: "activity", groups: ["type"] }, { from: day(365), to: day(0) });
    const expected = await asAdmin(async (q) =>
      Number((await one<{ n: string }>(q, "select count(*) as n from public.activities where organization_id = $1 and created_at >= ($2::date::timestamp at time zone 'Asia/Jerusalem')", [org, day(365)])).n),
    );
    expect(Number(r.total)).toBe(expected);
  });
});
