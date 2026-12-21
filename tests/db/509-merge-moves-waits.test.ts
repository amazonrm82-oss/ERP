import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-154 (ב): a merge carries the duplicate's waiting automation runs (AUT-11 waits) to the kept record, unless the same
 * rule already waits on the kept record; then the duplicate's run stops with 'record_merged'.
 */
describe("a merge moves the duplicate's waiting runs (RVW-154 ב)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (entity: "lead" | "contact") =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, $3, 'created', '{}', '[]', $4) returning id",
          [org, `מיזוג המתנה ${++n}`, entity, JSON.stringify([{ type: "wait", amount: 10, unit: "minutes" }, { type: "set_field", field: "cf:c", value: "אחרי" }])],
        )
      ).id,
    );
  const off = (id: string) => asAdmin((q) => q("update public.automations set is_active = false where id = $1", [id]));
  const drain = async () => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]));
      if (left === 0) return;
    }
    throw new Error("events were not processed");
  };
  const waits = (auto: string) =>
    asAdmin(async (q) =>
      (
        await q<{ entity_id: string; end_reason: string | null; run_entity: string; run_status: string; last: { error?: string } | null }>(
          `select w.entity_id, w.end_reason, r.entity_id as run_entity, r.status as run_status, r.steps -> -1 as last
             from app.automation_waits w join public.automation_runs r on r.id = w.run_id
            where w.automation_id = $1 order by w.created_at, w.id`,
          [auto],
        )
      ).rows,
    );
  const wake = async (auto: string) => {
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = now() - interval '1 second', next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]),
    );
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const mergeLeads = (keep: string, dup: string) => own((q) => q("select public.merge_records($1, 'lead', $2, $3, '{}')", [org, keep, dup]));
  const leadCf = (lead: string) => asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'c' as v from public.leads where id = $1", [lead])).v);
  const contact = (name: string) =>
    own(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).id);

  beforeAll(async () => {
    owner = await createUser("mmw-owner");
    org = await createOrg(owner.id, "עסק מיזוג המתנות");
    await own(async (q) => {
      await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'c', 'c', 'text')", [org]);
      await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'contact', 'c', 'c', 'text')", [org]);
    });
  });

  it("the duplicate's waiting run moves to the kept lead and goes on there", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "נשאר" });
    await drain();
    const auto = await rule("lead");
    const dup = await insertLead(owner.id, org, { full_name: "כפול" });
    await drain();
    expect((await waits(auto)).map((w) => w.entity_id)).toEqual([dup]);

    await mergeLeads(keep, dup);
    const [moved] = await waits(auto);
    expect(moved).toMatchObject({ entity_id: keep, run_entity: keep, end_reason: null, run_status: "waiting" });

    await wake(auto);
    const [done] = await waits(auto);
    expect(done).toMatchObject({ entity_id: keep, end_reason: "resumed", run_status: "success" });
    expect(await leadCf(keep)).toBe("אחרי");
    await off(auto);
  });

  it("when the same rule already waits on the kept lead, the duplicate's run stops 'record_merged'", async () => {
    const auto = await rule("lead");
    const keep = await insertLead(owner.id, org, { full_name: "נשאר וממתין" });
    const dup = await insertLead(owner.id, org, { full_name: "כפול וממתין" });
    await drain();
    // both runs were queued by one outbox pass (one transaction, one created_at): read them by record
    expect((await waits(auto)).map((w) => w.entity_id).sort()).toEqual([keep, dup].sort());

    await mergeLeads(keep, dup);
    const all = await waits(auto);
    const kept = all.find((w) => w.end_reason === null)!;
    const ended = all.find((w) => w.end_reason !== null)!;
    expect(all).toHaveLength(2);
    expect(kept).toMatchObject({ entity_id: keep, run_entity: keep, run_status: "waiting" });
    expect(ended).toMatchObject({ entity_id: dup, run_entity: dup, end_reason: "record_merged", run_status: "stopped" });
    expect(ended.last).toEqual({ action: "wait", status: "error", error: "the record was merged into a record already waiting in this automation" });

    // the kept lead's own run still goes on, once
    await wake(auto);
    const after = await waits(auto);
    expect(after.map((w) => w.end_reason).sort()).toEqual(["record_merged", "resumed"]);
    expect(await leadCf(keep)).toBe("אחרי");
    await off(auto);
  });

  it("a contact merge moves a contact rule's wait; a lead rule's wait elsewhere is untouched", async () => {
    const leadRule = await rule("lead");
    const other = await insertLead(owner.id, org, { full_name: "ליד אחר" });
    await drain();
    const keep = await contact("נשאר");
    await drain();
    const auto = await rule("contact");
    const dup = await contact("כפול");
    await drain();

    await own((q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
    expect((await waits(auto)).map((w) => [w.entity_id, w.run_entity, w.end_reason])).toEqual([[keep, keep, null]]);
    expect((await waits(leadRule)).map((w) => [w.entity_id, w.end_reason])).toEqual([[other, null]]);
    await off(auto);
    await off(leadRule);
  });

  it("an ended wait of the duplicate stays as it was", async () => {
    const auto = await rule("lead");
    const dup = await insertLead(owner.id, org, { full_name: "כפול שסיים" });
    await drain();
    await wake(auto);
    await off(auto);
    const keep = await insertLead(owner.id, org, { full_name: "נשאר אחרון" });
    await drain();
    await mergeLeads(keep, dup);
    expect((await waits(auto)).map((w) => [w.entity_id, w.end_reason])).toEqual([[dup, "resumed"]]);
  });

  it("a wait of another business that names the same record id is neither moved nor ended", async () => {
    const otherOwner = await createUser("mmw-other");
    const other = await createOrg(otherOwner.id, "עסק אחר של המתנות");
    const otherRule = await asUser(otherOwner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, 'זר', 'lead', 'created', '{}', '[]', $2) returning id",
          [other, JSON.stringify([{ type: "wait", amount: 10, unit: "minutes" }, { type: "create_note", body: "x" }])],
        )
      ).id,
    );
    await insertLead(otherOwner.id, other, { full_name: "ליד זר" });
    for (let i = 0; i < 20; i += 1) await asAdmin((q) => q("select app.process_outbox(5000)"));

    const keep = await insertLead(owner.id, org, { full_name: "נשאר בגבול" });
    const dup = await insertLead(owner.id, org, { full_name: "כפול בגבול" });
    await drain();
    // the other business's wait is made to name this business's duplicate (a uuid can only clash this way by hand)
    await asAdmin((q) => q("update app.automation_waits set entity_id = $2 where automation_id = $1", [otherRule, dup]));

    await mergeLeads(keep, dup);
    expect((await waits(otherRule)).map((w) => [w.entity_id, w.end_reason, w.run_status])).toEqual([[dup, null, "waiting"]]);
    await asAdmin((q) => q("update public.automations set is_active = false where id = $1", [otherRule]));
  });

  it("the end reason check knows 'record_merged' and is validated", async () => {
    const row = await asAdmin((q) =>
      one<{ validated: boolean; def: string }>(
        q,
        "select convalidated as validated, pg_get_constraintdef(oid) as def from pg_constraint where conname = 'automation_waits_end_reason_check'",
      ),
    );
    expect(row.validated).toBe(true);
    expect(row.def).toContain("record_merged");
  });
});
