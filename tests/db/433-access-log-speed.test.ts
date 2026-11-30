import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRK-03 review (M1): the access log over 366 days on 500,000 view rows and 100,000 audit entries stays well under the
 * hosted statement timeout. The views part is bounded by the indexed hour and each part stops after the page it needs.
 * The fixture is analyzed first: unanalyzed estimates hide plans that real statistics pick (021144).
 */
describe("the access log on a large business (PRK-03 review)", () => {
  let owner: U, member: U;
  let org: string;
  const BOUND_MS = 2000;

  beforeAll(async () => {
    owner = await createUser("als-owner");
    org = await createOrg(owner.id, "עסק גדול");
    member = await addMember(org, owner.id, "member", "als-member");
    await asAdmin(async (q) => {
      // spread over the last 365 days, ten people, 50,000 records
      await q(
        `insert into public.record_views (organization_id, user_id, entity_type, entity_id, kind, hour, first_at, last_at, views)
         select $1, (array[$2::uuid, $3::uuid])[1 + g % 2],
                (array['lead', 'contact', 'company', 'deal'])[1 + g % 4],
                ('00000000-0000-4000-8000-' || lpad(to_hex(g % 50000), 12, '0'))::uuid,
                case when g % 7 = 0 then 'file' else 'card' end,
                date_trunc('hour', t, 'UTC'), t, t, 1 + g % 3
           from generate_series(1, 500000) g
           cross join lateral (select now() - (g::float / 500000) * interval '365 days' as t) x
         on conflict do nothing`,
        [org, owner.id, member.id],
      );
      await q(
        `insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes, created_at)
         select $1, $2, (array['export', 'person_export', 'trash', 'delete', 'update', 'insert'])[1 + g % 6], 'leads', gen_random_uuid(),
                '{"rows": 3}'::jsonb, now() - (g::float / 100000) * interval '365 days'
           from generate_series(1, 100000) g`,
        [org, owner.id],
      );
    });
    await asAdmin((q) => q("analyze public.record_views, public.audit_log"));
  }, 300_000);

  const timed = async (args: unknown[]) => {
    const started = Date.now();
    const answer = await asUser(owner.id, async (q) =>
      (await q<{ r: { allowed: boolean; items: unknown[]; more: boolean } }>(
        "select public.personal_data_access_log($1, now() - interval '366 days', now(), $2, $3, $4, $5, 50) as r",
        [org, ...args],
      )).rows[0].r,
    );
    return { ms: Date.now() - started, answer };
  };

  it("the first page, a later page, and each filter answer within the bound", async () => {
    for (const args of [
      [null, null, null, 0],
      [null, null, null, 5000],
      [member.id, null, null, 0],
      [null, "deal", null, 0],
      [null, null, "export", 0],
      [null, null, "delete", 0],
    ]) {
      const { ms, answer } = await timed(args);
      expect(answer.allowed).toBe(true);
      expect(answer.items.length, JSON.stringify(args)).toBe(50);
      expect(answer.more).toBe(true);
      expect(ms, JSON.stringify(args)).toBeLessThan(BOUND_MS);
    }
  });
});
