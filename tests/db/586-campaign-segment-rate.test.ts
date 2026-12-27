import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Claimed = { id: string; lease: string; payload: Record<string, unknown> };

const KEY = "test-consent-key";

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

const anyHour = (org: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       values ($1, '00:00', '24:00', false)
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [org],
    );
    await q("update app.message_send_rate set sent = 0 where organization_id = $1", [org]);
    await q("update app.campaign_send_rate set sent = 0 where organization_id = $1", [org]);
  });

type Fixture = {
  now: string;
  timeZone: string;
  fields: Array<{ object: string; key: string; type: string; options?: string[] }>;
  records: Record<string, Record<string, unknown> & { object: string }>;
  cases: Array<{ name: string; object: "lead" | "contact"; c?: string[][]; tree?: unknown; expect: string[] | "all"; sql?: "unjudged" }>;
};
const fixture = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/segment-filter.json"), "utf8")) as Fixture;

/**
 * Owner (969) ב: app.segment_filter_holds is the SQL port of the list's filterToPostgrest. The shared fixture's records and
 * filters (tests/unit/fixtures/segment-filter.json; the unit test segment-filter-sql runs them through filterToPostgrest)
 * give the same answers here.
 */
describe("the segment filter in SQL (969) ב", () => {
  let me: U, other: U;
  let org: string;
  const ids: Record<string, string> = {};
  const recordIds: Record<string, string> = {};

  beforeAll(async () => {
    me = await createUser("sf-me");
    org = await createOrg(me.id, "עסק הסינון");
    other = await addMember(org, me.id, "member", "sf-other");
    // the money keys off: "has_credit" is not offered, as the unit test's lookups do not offer it
    await allow(org, { payments: false, documents: false });
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = $2 where id = $1", [org, fixture.timeZone]);
      ids.$me = me.id;
      ids.$other = other.id;
      for (const [sym, name] of [["$status_new", "חדש בדיקה"], ["$status_won", "נסגר בדיקה"]]) {
        ids[sym] = (await q<{ id: string }>("insert into public.lead_statuses (organization_id, name, position) values ($1, $2, 90) returning id", [org, name])).rows[0].id;
      }
      ids.$source_fb = (await q<{ id: string }>("insert into public.lead_sources (organization_id, name) values ($1, 'פייסבוק בדיקה') returning id", [org])).rows[0].id;
      for (const [sym, name] of [["$tag_hot", "חם"], ["$tag_cold", "קר"]]) {
        ids[sym] = (await q<{ id: string }>("insert into public.tags (organization_id, name) values ($1, $2) returning id", [org, name])).rows[0].id;
      }
      ids.$type_a = (await q<{ id: string }>("insert into public.record_type_options (organization_id, object_type, name) values ($1, 'contact', 'לקוח בדיקה') returning id", [org])).rows[0].id;
      for (const f of fixture.fields) {
        await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, $2, $3, $3, $4, $5::jsonb)", [
          org,
          f.object,
          f.key,
          f.type,
          JSON.stringify(f.options ?? []),
        ]);
      }
    });
    const sym = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/"\$[a-z_]+"/g, (m) => JSON.stringify(ids[m.slice(1, -1)]))) as Record<string, unknown>;
    for (const [name, raw] of Object.entries(fixture.records)) {
      const { object, ...rest } = sym(raw) as Record<string, unknown> & { object: string };
      const row: Record<string, unknown> = { organization_id: org, ...rest };
      if (object === "lead") row.status_id ??= ids.$status_new;
      // a contact's full name is made of its first and last names
      if (object === "contact" && typeof row.full_name === "string") {
        const [first, ...last] = row.full_name.split(" ");
        delete row.full_name;
        row.first_name = first;
        row.last_name = last.join(" ");
      }
      const cols = Object.keys(row);
      const values = cols.map((c) => (c === "custom_fields" || c === "tag_ids" ? (c === "tag_ids" ? row[c] : JSON.stringify(row[c])) : row[c]));
      recordIds[name] = await asAdmin(async (q) => {
        // as stored (the score and the contact stamps are the server's: the triggers are left out for this arrangement)
        await q("set local session_replication_role = replica");
        return (
          await q<{ id: string }>(
            `insert into public.${object === "lead" ? "leads" : "contacts"} (${cols.join(", ")}) values (${cols
              .map((c, i) => `$${i + 1}${c === "custom_fields" ? "::jsonb" : c === "tag_ids" ? "::uuid[]" : ""}`)
              .join(", ")}) returning id`,
            values,
          )
        ).rows[0].id;
      });
    }
  });

  for (const c of fixture.cases) {
    it(c.name, async () => {
      const tree = c.tree ?? { match: "all", groups: [{ match: "all", conditions: (c.c ?? []).map(([field, op, value]) => ({ field, op, value })) }] };
      const filter = JSON.parse(JSON.stringify(tree).replace(/"\$[a-z_]+"/g, (m) => JSON.stringify(ids[m.slice(1, -1)])));
      const names = Object.entries(fixture.records).filter(([, r]) => r.object === c.object).map(([name]) => name);
      const answers = await asAdmin(async (q) => {
        const out: Record<string, boolean | null> = {};
        for (const name of names) {
          out[name] = (
            await q<{ r: boolean | null }>("select app.segment_filter_holds($1, $2, $3::jsonb, $4, $5, $6::timestamptz) as r", [
              org,
              c.object,
              JSON.stringify(filter),
              recordIds[name],
              me.id,
              fixture.now,
            ])
          ).rows[0].r;
        }
        return out;
      });
      if (c.sql === "unjudged") {
        // the list leaves the condition out; the database cannot judge it, so every recipient would be refused
        expect(Object.values(answers).every((a) => a === null)).toBe(true);
        return;
      }
      expect(Object.values(answers).every((a) => a !== null)).toBe(true);
      expect(names.filter((n) => answers[n] === true)).toEqual(c.expect === "all" ? names : c.expect);
    });
  }

  it("cannot judge a choice that is no longer a live option, 'me' without a preparer, or a number JavaScript reads otherwise", async () => {
    const one = (field: string, op: string, value: string, who: string | null = me.id, record = recordIds.L1, object = "lead") =>
      asAdmin(
        async (q) =>
          (
            await q<{ r: boolean | null }>("select app.segment_filter_holds($1, $2, $3::jsonb, $4, $5, $6::timestamptz) as r", [
              org,
              object,
              JSON.stringify({ match: "all", groups: [{ match: "all", conditions: [{ field, op, value }] }] }),
              record,
              who,
              fixture.now,
            ])
          ).rows[0].r,
      );
    const gone = "00000000-0000-4000-8000-0000000000aa";
    // a status, source, tag or type that is not the business's, for every operator
    for (const op of ["is", "is_not"]) expect(await one("status", op, gone), `status ${op}`).toBeNull();
    expect(await one("source", "is_not", gone)).toBeNull();
    for (const op of ["has", "has_not"]) expect(await one("tag", op, gone), `tag ${op}`).toBeNull();
    expect(await one("type", "is_not", gone, me.id, recordIds.C1, "contact")).toBeNull();
    expect(await one("status", "is_not", "not-an-id")).toBeNull();
    // an owner who is no longer an active member
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, other.id]));
    try {
      expect(await one("owner", "is_not", other.id)).toBeNull();
    } finally {
      await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, other.id]));
    }
    expect(await one("owner", "is_not", other.id)).toBe(true);
    // "me" without the person who prepared the list
    expect(await one("owner", "is", "me", null)).toBeNull();
    expect(await one("owner", "is", "me")).toBe(true);
    // a number Number() reads otherwise than SQL
    expect(await one("score", "gt", "0x10")).toBeNull();
    expect(await one("score", "gt", "1e400")).toBeNull();
    expect(await one("score", "gt", "1e2")).toBe(false);
    // a preparer who is no longer an owner or admin cannot judge a field the list offered only to them
    expect(await one("customer_status", "is", "active", other.id, recordIds.C1, "contact")).toBeNull();
    // (delta review) the size past a double's range either way
    expect(await one("score", "gt", `${"9".repeat(60)}e299`)).toBeNull();
    expect(await one("score", "gt", `0.${"0".repeat(20)}1e-300`)).toBeNull();
    // (delta review) "me" on a custom user field (its list has no "me"), and a member who is not active
    await asAdmin((q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'rep', 'rep', 'user') on conflict (organization_id, object_type, key) do nothing", [org]),
    );
    expect(await one("cf:rep", "is", "me")).toBeNull();
    expect(await one("cf:rep", "is_not", gone)).toBeNull();
    expect(await one("cf:rep", "is_not", other.id)).toBe(true);
    // (delta review) a custom select option that was removed, and a field switched off or gone
    expect(await one("cf:tier", "is_not", "platinum")).toBeNull();
    expect(await one("cf:tier", "is", "gold")).toBe(true);
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and object_type = 'lead' and key = 'tier'", [org]));
    try {
      expect(await one("cf:tier", "is", "gold")).toBeNull();
    } finally {
      await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and object_type = 'lead' and key = 'tier'", [org]));
    }
    expect(await one("cf:nothere", "is", "x")).toBeNull();
    // a malformed key is left out, as the list leaves it out
    expect(await one("cf:Bad-Key", "is", "x")).toBe(true);
    // an "any" group with a condition that cannot be judged and one that holds: holds; an "all" group: cannot judge
    const group = (match: "any" | "all") =>
      asAdmin(
        async (q) =>
          (
            await q<{ r: boolean | null }>("select app.segment_filter_holds($1, 'lead', $2::jsonb, $3, $4, $5::timestamptz) as r", [
              org,
              JSON.stringify({
                match: "all",
                groups: [{ match, conditions: [{ field: "cf:tier", op: "is", value: "platinum" }, { field: "name", op: "contains", value: "דנה" }] }],
              }),
              recordIds.L1,
              me.id,
              fixture.now,
            ])
          ).rows[0].r,
      );
    expect(await group("any")).toBe(true);
    expect(await group("all")).toBeNull();
  });

  it("cannot judge a filter that does not read as a list filter, or a stored formula; a gone record does not hold", async () => {
    const holds = (filter: unknown, record = recordIds.L1) =>
      asAdmin(async (q) => (await q<{ r: boolean | null }>("select app.segment_filter_holds($1, 'lead', $2::jsonb, $3, $4) as r", [org, JSON.stringify(filter), record, me.id])).rows[0].r);
    expect(await holds({ match: "all" })).toBeNull();
    expect(await holds({ match: "some", groups: [{ match: "all", conditions: [{ field: "name", op: "contains", value: "x" }] }] })).toBeNull();
    expect(await holds({ match: "all", groups: [{ match: "all", conditions: [{ field: "name", op: "contains", value: 5 }] }] })).toBeNull();
    // a formula field: compared by its current stored value; without one it cannot be judged
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        "insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, 'lead', 'calc', 'calc', 'formula', '{\"kind\":\"formula\",\"expression\":\"1\"}'::jsonb) on conflict (organization_id, object_type, key) do nothing",
        [org],
      );
      await q("insert into public.computed_field_states (organization_id, object_type, generation) values ($1, 'lead', 1) on conflict (organization_id, object_type) do nothing", [org]);
      await q(
        `insert into public.stored_formula_values (organization_id, object_type, lead_id, fields, generation)
         select $1, 'lead', $2, '{"calc": 7}'::jsonb, s.generation from public.computed_field_states s where s.organization_id = $1 and s.object_type = 'lead'
         on conflict (organization_id, lead_id) do update set fields = excluded.fields, generation = excluded.generation, stale_since = null`,
        [org, recordIds.L1],
      );
    });
    const calc = { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:calc", op: "gt", value: "5" }] }] };
    expect(await holds(calc)).toBe(true);
    expect(await holds(calc, recordIds.L2)).toBeNull();
    // a currency formula is typed in shekels and stored in agorot
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        "insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, 'lead', 'calc_money', 'calc_money', 'formula', '{\"kind\":\"formula\",\"expression\":\"1\",\"format\":\"currency\"}'::jsonb) on conflict (organization_id, object_type, key) do nothing",
        [org],
      );
      await q("update public.stored_formula_values set fields = fields || '{\"calc_money\": 150000}'::jsonb where organization_id = $1 and lead_id = $2", [org, recordIds.L1]);
    });
    const money = (value: string) => ({ match: "all", groups: [{ match: "all", conditions: [{ field: "cf:calc_money", op: "gt", value }] }] });
    expect(await holds(money("1000"))).toBe(true);
    expect(await holds(money("2000"))).toBe(false);
    await asAdmin((q) => q("update public.stored_formula_values set stale_since = now() where organization_id = $1 and lead_id = $2", [org, recordIds.L1]));
    expect(await holds(calc)).toBeNull();
    expect(await holds({ match: "all", groups: [{ match: "all", conditions: [{ field: "name", op: "contains", value: "דנה" }] }] }, "00000000-0000-4000-8000-000000000000")).toBe(false);
  });
});

/**
 * Owner (969) ב and (946) ב: every campaign recipient is judged again against its segment when queued and when sent; and a
 * campaign's messages take at most half the channel's minute, so other messages keep the rest.
 */
describe("campaign recipients judged against the segment, at half the rate (969) ב, (946) ב", () => {
  let owner: U;
  let org: string;
  let staticSegment: string, dynamicSegment: string, tpl: string;
  let leads: string[];
  let statusHot: string;

  const consent = (lead: string) =>
    asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, lead]),
    );

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cseg-owner");
    org = await createOrg(owner.id, "עסק הסגמנט");
    await allow(org, { segments: true, campaigns: true });
    statusHot = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.lead_statuses (organization_id, name, position) values ($1, 'חם', 90) returning id", [org])).rows[0].id);
    leads = [];
    for (let i = 0; i < 4; i++) {
      const lead = await insertLead(owner.id, org, { full_name: `נמען ${i}`, email: `s${i}@example.test`, owner_id: owner.id, status_id: statusHot });
      await consent(lead);
      leads.push(lead);
    }
    staticSegment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'ידני') returning id", [org])).rows[0].id,
    );
    for (const lead of leads) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, staticSegment, lead]));
    }
    dynamicSegment = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name, filter) values ($1, 'lead', 'dynamic', 'חמים', $2::jsonb) returning id", [
          org,
          JSON.stringify({ match: "all", groups: [{ match: "all", conditions: [{ field: "status", op: "is", value: statusHot }] }] }),
        ])
      ).rows[0].id,
    );
    tpl = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'מבצע סגמנט', 'email', 'marketing', 'מבצע', 'פרסומת: שלום {שם פרטי}') returning id",
            [org],
          )
        ).rows[0].id,
    );
    await anyHour(org);
  });

  const approved = async (name: string, segment: string) => {
    const id = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>("insert into public.campaigns (organization_id, name, channel, segment_id, message_template_id) values ($1, $2, 'email', $3, $4) returning id", [
          org,
          name,
          segment,
          tpl,
        ])
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, leads]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 4)", [org, id]));
    return id;
  };
  const sweep = () => asAdmin(async (q) => (await q<{ n: number }>("select app.run_campaigns(20000) as n")).rows[0].n);
  const recipient = (campaign: string, lead: string) =>
    asAdmin(async (q) => (await q<{ status: string; skip_reason: string | null; job_id: string | null }>("select status, skip_reason, job_id from public.campaign_recipients where campaign_id = $1 and lead_id = $2 and status <> 'removed'", [campaign, lead])).rows[0]);
  const claim = () => asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
  const maySend = (job: Claimed) =>
    asService(async (q) => (await q<{ r: { may_send: boolean; reason?: string } }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r);
  const clearQueue = () => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
  const restore = async () => {
    await asAdmin(async (q) => {
      await q("update public.leads set status_id = $2 where organization_id = $1", [org, statusHot]);
      for (const lead of leads) {
        await q("insert into public.segment_members (organization_id, segment_id, lead_id) select $1, $2, $3 where not exists (select 1 from public.segment_members where segment_id = $2 and lead_id = $3)", [org, staticSegment, lead]);
      }
    });
    await anyHour(org);
  };

  it("a static segment: a member taken out before the queue is skipped, one taken out after is refused at the send check", async () => {
    await clearQueue();
    await restore();
    const id = await approved("ידני", staticSegment);
    await asAdmin((q) => q("delete from public.segment_members where segment_id = $1 and lead_id = $2", [staticSegment, leads[0]]));
    await sweep();
    expect(await recipient(id, leads[0])).toMatchObject({ status: "skipped", skip_reason: "segment_left" });
    const queued = await recipient(id, leads[1]);
    expect(queued.status).toBe("queued");
    await asAdmin((q) => q("delete from public.segment_members where segment_id = $1 and lead_id = $2", [staticSegment, leads[1]]));
    const job = (await claim()).find((j) => j.id === queued.job_id)!;
    expect(await maySend(job)).toMatchObject({ may_send: false, reason: "campaign_segment_left" });
  });

  it("a dynamic segment: a record whose status changed leaves it; consent is still judged by the queue", async () => {
    await clearQueue();
    await restore();
    const id = await approved("דינמי", dynamicSegment);
    await sweep();
    const r1 = await recipient(id, leads[1]);
    const r2 = await recipient(id, leads[2]);
    expect(r1.status).toBe("queued");
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and id <> $2 limit 1", [org, statusHot])).rows[0].id);
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [leads[1], other]));
    const claimed = await claim();
    expect(await maySend(claimed.find((j) => j.id === r1.job_id)!)).toMatchObject({ may_send: false, reason: "campaign_segment_left" });
    // a consent withdrawn after the queue: the queue's own consent check (unchanged) refuses it
    await asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'withdrawn', 'manual', 'בשיחה')", [org, leads[2]]),
    );
    const second = await maySend(claimed.find((j) => j.id === r2.job_id)!);
    expect(second.may_send).toBe(false);
    expect(second.reason).toMatch(/^consent_/);
  });

  it("a lead converted between the queue and the send (RVW-247's path) is judged against the segment as the lead", async () => {
    await clearQueue();
    await restore();
    const id = await approved("הומר", dynamicSegment);
    await sweep();
    const r = await recipient(id, leads[3]);
    expect(r.status).toBe("queued");
    // the state app.convert_waiting_messages leaves: the lead converted into a contact, the waiting job moved to it
    const contact = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, email) values ($1, 'נמען', 's3@example.test') returning id", [org])).rows[0].id,
    );
    await asAdmin(async (q) => {
      // the conversion's own triggers are left out: only its end state matters here
      await q("set local session_replication_role = replica");
      await q("update public.leads set converted_contact_id = $2, converted_at = now() where id = $1", [leads[3], contact]);
      await q("update app.jobs set payload = (payload - 'lead_id') || jsonb_build_object('contact_id', $2::text) where id = $1", [r.job_id, contact]);
    });
    const refusal = () =>
      asAdmin(async (q) => (await q<{ r: string | null }>("select app.campaign_job_refusal(j) as r from app.jobs j where j.id = $1", [r.job_id])).rows[0].r);
    // still in the segment (judged on the lead): the campaign's own check passes
    expect(await refusal()).toBeNull();
    // the lead no longer matches the segment: refused (fail closed)
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and id <> $2 limit 1", [org, statusHot])).rows[0].id);
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [leads[3], other]));
    expect(await refusal()).toBe("campaign_segment_left");
    // another record entirely stays refused as before
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.leads set converted_contact_id = null, converted_at = null, status_id = $2 where id = $1", [leads[3], statusHot]);
    });
    expect(await refusal()).toBe("campaign_recipient_gone");
  });

  it("a deleted segment, or a filter that cannot be judged, sends nothing", async () => {
    await clearQueue();
    await restore();
    const id = await approved("נמחק", dynamicSegment);
    const refusal = () =>
      asAdmin(async (q) =>
        (
          await q<{ r: string | null }>(
            "select app.campaign_segment_refusal(c, r) as r from public.campaigns c join public.campaign_recipients r on r.campaign_id = c.id where c.id = $1 and r.lead_id = $2 and r.status <> 'removed'",
            [id, leads[3]],
          )
        ).rows[0].r,
      );
    expect(await refusal()).toBeNull();
    await asAdmin((q) => q("update public.segments set filter = '{\"match\":\"all\"}'::jsonb where id = $1", [dynamicSegment]));
    expect(await refusal()).toBe("campaign_segment_unjudged");
    await asAdmin((q) =>
      q("update public.segments set filter = $2::jsonb where id = $1", [
        dynamicSegment,
        JSON.stringify({ match: "all", groups: [{ match: "all", conditions: [{ field: "status", op: "is", value: statusHot }] }] }),
      ]),
    );
    expect(await refusal()).toBeNull();
    await asAdmin((q) => q("update public.campaigns set segment_id = null where id = $1", [id]));
    expect(await refusal()).toBe("campaign_segment_gone");
  });

  it("(946) ב: campaign messages take at most half the channel's minute; the rest waits uncounted, other messages still go", async () => {
    await clearQueue();
    await restore();
    expect(await asAdmin(async (q) => (await q<{ r: number[] }>("select array[app.campaign_rate_per_minute('email'), app.campaign_rate_per_minute('sms'), app.campaign_rate_per_minute('whatsapp')] as r")).rows[0].r)).toEqual([30, 15, 10]);
    const id = await approved("קצב", staticSegment);
    await sweep();
    // the campaign's minute is already full
    await asAdmin((q) =>
      q(
        "insert into app.campaign_send_rate (organization_id, channel, minute_start, sent) values ($1, 'email', date_trunc('minute', now()), 30) on conflict (organization_id, channel) do update set minute_start = excluded.minute_start, sent = 30",
        [org],
      ),
    );
    const claimed = (await claim()).filter((j) => j.payload.campaign_id === id);
    // leads[2] withdrew its consent in the test before, so it was skipped
    expect(claimed.length).toBeGreaterThanOrEqual(3);
    // hand three back, so the first one's wait takes them with it
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null where id = any($1::uuid[])", [claimed.slice(1).map((j) => j.id)]));
    const attemptsBefore = await asAdmin(async (q) => (await q<{ a: number }>("select attempts as a from app.jobs where id = $1", [claimed[0].id])).rows[0].a);
    expect(await maySend(claimed[0])).toMatchObject({ may_send: false, reason: "campaign_rate", retry: true });
    const rows = await asAdmin(async (q) =>
      (await q<{ id: string; status: string; last_error: string; later: boolean; attempts: number }>("select id, status, last_error, next_run_at > now() as later, attempts from app.jobs where id = any($1::uuid[]) order by id", [claimed.map((j) => j.id)])).rows,
    );
    for (const row of rows) expect(row).toMatchObject({ status: "queued", last_error: "waiting:campaign_rate", later: true });
    // the attempt is given back
    expect(rows.find((r) => r.id === claimed[0].id)!.attempts).toBe(Math.max(attemptsBefore - 1, 0));
    // the business's rate row was not counted by the waiting job
    expect(await asAdmin(async (q) => (await q<{ s: number | null }>("select sent as s from app.message_send_rate where organization_id = $1 and channel = 'email'", [org])).rows[0]?.s ?? 0)).toBe(0);
    // a passing campaign message counts in both rows
    await asAdmin((q) => q("update app.campaign_send_rate set sent = 0 where organization_id = $1", [org]));
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [claimed[1].id]));
    const again = (await claim()).find((j) => j.id === claimed[1].id)!;
    expect(await maySend(again)).toMatchObject({ may_send: true });
    expect(await asAdmin(async (q) => (await q<{ s: number }>("select sent as s from app.campaign_send_rate where organization_id = $1 and channel = 'email'", [org])).rows[0].s)).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ s: number }>("select sent as s from app.message_send_rate where organization_id = $1 and channel = 'email'", [org])).rows[0].s)).toBe(1);
    // a message that is not a campaign's is never held by the campaign's rate
    await asAdmin((q) => q("update app.campaign_send_rate set sent = 30 where organization_id = $1", [org]));
    await asAdmin((q) =>
      q("select app.enqueue_job($1, 'message.send', $2::jsonb, null)", [org, JSON.stringify({ channel: "email", message_type: "marketing", template_id: tpl, lead_id: leads[3] })]),
    );
    const plain = (await claim()).find((j) => !j.payload.campaign_id && j.payload.lead_id === leads[3])!;
    expect(await maySend(plain)).toMatchObject({ may_send: true });

    // the batch move never frees a job that waited through a finished pause of more than 24 hours (021707's rule)
    const waited = claimed[2].id;
    await asAdmin(async (q) => {
      // the pause's stamps are the server's: its trigger is left out for this arrangement
      await q("set local session_replication_role = replica");
      await q("update app.jobs set next_run_at = now() - interval '90 minutes', created_at = now() - interval '2 hours', last_error = null where id = $1", [waited]);
      await q(
        `insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, false, null)
         on conflict (organization_id) do nothing`,
        [org],
      );
      await q("update public.org_sending_pauses set paused = false, paused_at = now() - interval '30 hours', resumed_at = now() - interval '1 hour' where organization_id = $1", [org]);
    });
    try {
      await asAdmin((q) => q("select app.campaign_rate_wait($1, gen_random_uuid(), 'email', now() + interval '1 minute')", [org]));
      const after = await asAdmin(async (q) => (await q<{ due: boolean; e: string | null }>("select next_run_at <= now() as due, last_error as e from app.jobs where id = $1", [waited])).rows[0]);
      expect(after).toEqual({ due: true, e: null });
    } finally {
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.org_sending_pauses set paused_at = now() - interval '2 hours', resumed_at = now() - interval '1 hour' where organization_id = $1", [org]);
      });
    }
  });
});
