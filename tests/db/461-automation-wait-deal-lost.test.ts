import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * AUT-11, owner's answer (662) א: a deal that moved into a lost stage while a run was waiting stops the run after the wait
 * ('record_closed', as a converted or disqualified lead), unless the rule starts from the loss (deal_lost, or a field
 * change into a lost stage) or its conditions require a lost deal. A won deal goes on.
 */
describe("after a wait: a lost deal stops the run, unless the rule is about the loss (662 א)", () => {
  let owner: U;
  let org: string;
  let pipelineId: string;
  let openStage: string;
  let wonStage: string;
  let lostStage: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (actions: unknown[], conditions: unknown[] = [], trigger = "created", config: Record<string, unknown> = {}) =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, 'deal', $3, $4, $5, $6) returning id",
          [org, `המתנת עסקה ${++n}`, trigger, JSON.stringify(config), JSON.stringify(conditions), JSON.stringify(actions)],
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
  const newDeal = (name: string) =>
    own(async (q) =>
      (
        await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, $2, $3, $4) returning id", [
          org,
          name,
          pipelineId,
          openStage,
        ])
      ).id,
    );
  const move = (deal: string, stage: string) => asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stage]));
  const cf = (deal: string) =>
    asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'c' as v from public.deals where id = $1", [deal])).v);
  const runOf = (auto: string, deal: string) =>
    asAdmin((q) =>
      one<{ status: string; steps: Array<Record<string, unknown>> }>(q, "select status, steps from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, deal]),
    );
  const reasons = (auto: string, deal: string) =>
    asAdmin(async (q) =>
      (await q<{ end_reason: string | null }>("select end_reason from app.automation_waits where automation_id = $1 and entity_id = $2 order by created_at", [auto, deal])).rows.map(
        (r) => r.end_reason,
      ),
    );
  const wake = async (auto: string) => {
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = least(resume_at, now() - interval '1 second'), next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]),
    );
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const timeWait = [{ type: "wait", amount: 10, unit: "minutes" }, { type: "set_field", field: "cf:c", value: "אחרי" }];
  const goesOn = async (auto: string, deal: string) => {
    expect((await runOf(auto, deal)).status).toBe("success");
    expect(await cf(deal)).toBe("אחרי");
    expect(await reasons(auto, deal)).toEqual(["resumed"]);
  };
  const stopped = async (auto: string, deal: string) => {
    const run = await runOf(auto, deal);
    expect(run.status).toBe("stopped");
    expect(run.steps.at(-1)).toEqual({ action: "wait", status: "error", error: "the lead was converted or marked not relevant" });
    expect(await reasons(auto, deal)).toEqual(["record_closed"]);
    expect(await cf(deal)).toBeNull();
  };

  beforeAll(async () => {
    owner = await createUser("deal-lost-owner");
    org = await createOrg(owner.id, "עסק העסקאות האבודות");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ automations: true, automation_flows: true })]),
    );
    await own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'deal', 'c', 'c', 'text')", [org]));
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    lostStage = pipe.stages.find((s) => s.kind === "lost")!.id;
  });

  it("a deal lost during the wait stops the run; a won or still open deal goes on", async () => {
    const auto = await rule(timeWait);
    const lost = await newDeal("עסקה שאבדה");
    const won = await newDeal("עסקה שנסגרה");
    const open = await newDeal("עסקה פתוחה");
    await drain();
    for (const d of [lost, won, open]) expect((await runOf(auto, d)).status).toBe("waiting");
    await move(lost, lostStage);
    await move(won, wonStage);
    await wake(auto);
    await stopped(auto, lost);
    await goesOn(auto, won);
    await goesOn(auto, open);
    await off(auto);
  });

  it("a rule that starts from the loss goes on: deal_lost, and a field change into a lost stage", async () => {
    const byType = await rule(timeWait, [], "deal_lost");
    const byStage = await rule(timeWait, [], "field_changed", { field: "stage_id", to: lostStage });
    const deal = await newDeal("עסקה אבודה עם המשך");
    await move(deal, lostStage);
    await drain();
    expect((await runOf(byType, deal)).status).toBe("waiting");
    expect((await runOf(byStage, deal)).status).toBe("waiting");
    await wake(byType);
    await wake(byStage);
    expect((await runOf(byType, deal)).status).toBe("success");
    expect((await runOf(byStage, deal)).status).toBe("success");
    expect(await reasons(byType, deal)).toEqual(["resumed"]);
    expect(await reasons(byStage, deal)).toEqual(["resumed"]);
    await off(byType);
    await off(byStage);
  });

  it("conditions that require a lost deal keep it going; any other condition does not", async () => {
    const required = await rule(timeWait, [{ field: "stage_id", op: "eq", value: lostStage }], "field_changed", { field: "stage_id" });
    const orGroup = await rule(timeWait, [{ any: [{ field: "status", op: "eq", value: "lost" }, { field: "stage_id", op: "eq", value: lostStage }] }], "field_changed", {
      field: "stage_id",
    });
    const deal = await newDeal("עסקה אבודה בתנאי");
    await move(deal, lostStage);
    await drain();
    await wake(required);
    await wake(orGroup);
    await goesOn(required, deal);
    await goesOn(orGroup, deal);
    await off(required);
    await off(orGroup);
    expect(
      await asAdmin(async (q) => {
        const keeps = (trigger: string, config: unknown, conditions: unknown) =>
          one<{ r: boolean }>(q, "select app.automation_wait_keeps_lost($1, $2, $3::jsonb, $4::jsonb) as r", [org, trigger, JSON.stringify(config), JSON.stringify(conditions)]);
        return [
          (await keeps("created", {}, [{ field: "stage_id", op: "neq", value: lostStage }])).r,
          (await keeps("created", {}, [{ field: "stage_id", op: "eq", value: openStage }])).r,
          (await keeps("created", {}, [{ field: "stage_id", op: "eq", value: lostStage, on: "deal" }])).r,
          (await keeps("created", {}, [{ any: [{ field: "stage_id", op: "eq", value: lostStage }, { field: "stage_id", op: "eq", value: openStage }] }])).r,
          (await keeps("field_changed", { field: "stage_id", to: wonStage }, [])).r,
          (await keeps("deal_won", {}, [])).r,
          (await keeps("field_changed", { field: "status", to: "lost" }, [])).r,
        ];
      }),
    ).toEqual([false, false, false, false, false, false, true]);
  });

  it("a stage of kind lost of another business does not count", async () => {
    const other = await createUser("deal-lost-other");
    const otherOrg = await createOrg(other.id, "עסק אחר");
    const otherLost = (await defaultPipeline(otherOrg)).stages.find((s) => s.kind === "lost")!.id;
    const r = await asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.automation_wait_keeps_lost($1, 'field_changed', $2::jsonb, '[]'::jsonb) as r", [org, JSON.stringify({ field: "stage_id", to: otherLost })])).r);
    expect(r).toBe(false);
  });
});
