import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanSetupProposal, setupAutomationRule } from "@/features/ai/setup-ai";

import { addMember, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

// AIX-01: what an approved setup proposal creates goes through the ordinary inserts with the person's own session. These
// are the exact rows setup-server.ts writes (the rule in the industry templates' shape, switched off; a marketing message
// template switched off), proven accepted for an owner and refused for a member (RLS decides, nothing is elevated).

const proposal = cleanSetupProposal(
  {
    automations: [
      { name: "ליד חדש: להתקשר", entity_type: "lead", trigger: "created", action: { type: "create_task", title: "להתקשר ל{{name}}", task_type: "call", due_minutes: 15 } },
      { name: "עסקה תקועה", entity_type: "deal", trigger: "stuck_in_stage", days: 10, action: { type: "notify", to: "owner", title: "העסקה {{name}} תקועה" } },
      { name: "ליד בלי פעילות", entity_type: "lead", trigger: "no_activity", days: 5, action: { type: "create_task", title: "לחזור", task_type: "follow_up", due_days: 1 } },
    ],
  },
  [],
);

const insertRule = (userId: string, org: string, index: number) => {
  const rule = setupAutomationRule(proposal.automations[index]);
  return asUser(userId, (q) =>
    q(
      `insert into public.automations (organization_id, name, is_active, entity_type, trigger_type, trigger_config, conditions, actions)
       values ($1, $2, false, $3, $4, $5, '[]'::jsonb, $6) returning id`,
      [org, rule.name, rule.entity_type, rule.trigger_type, JSON.stringify(rule.trigger_config), JSON.stringify(rule.actions)],
    ),
  );
};

describe("AIX-01 setup inserts", () => {
  let owner: { id: string }, member: { id: string }, org: string;

  beforeAll(async () => {
    owner = await createUser("aix01-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member");
  });

  it("the three rule shapes are accepted, switched off", async () => {
    expect(proposal.automations).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) expect((await insertRule(owner.id, org, i)).rows).toHaveLength(1);
    const rows = await asUser(owner.id, (q) => q<{ is_active: boolean }>("select is_active from public.automations where organization_id = $1 and name = any($2)", [org, proposal.automations.map((a) => a.name)]));
    expect(rows.rows.map((r) => r.is_active)).toEqual([false, false, false]);
  });

  it("a member cannot create them", async () => {
    const error = await pgError(insertRule(member.id, org, 0));
    expect(error.code).toBe("42501");
  });

  it("a marketing message template switched off is accepted", async () => {
    const result = await asUser(owner.id, (q) =>
      q(
        `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale, is_active)
         values ($1, 'ברוכים הבאים מ-AI', 'whatsapp', 'marketing', null, 'שלום {שם פרטי}, תודה שפניתם ל{שם העסק}.', 'he', false) returning id`,
        [org],
      ),
    );
    expect(result.rows).toHaveLength(1);
  });
});
