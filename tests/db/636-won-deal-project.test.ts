import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

/**
 * DEAL-04 (owner 1112 א; migration won_deal_project): the close window's "פתיחת פרויקט" makes the won deal's project only
 * while the deal holds NO project of any source, also one the closer cannot read (own visibility, a share), and two
 * closes at once make one. Refused without the key, the module or a won deal the caller reads, each refusal by its own
 * code; nothing of another business; the answer never names a project. The automation step create_project takes the same
 * per-deal lock (migration won_deal_project_one_lock), so the step and the window never both make one.
 */
type U = { id: string; email: string };

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("the won deal's project, only while it has none (DEAL-04)", () => {
  let owner: U, rep: U, other: U, viewer: U, stranger: U;
  let org: string, otherOrg: string;
  let pipelineId: string, won: string, open: string;

  const FEATURES = JSON.stringify({ projects: true, record_sharing: true });
  const call = (u: U, deal: string, forOrg = org) =>
    asUser(u.id, async (q) => (await one<{ r: string }>(q, "select public.project_create_for_won_deal($1, $2) as r", [forOrg, deal])).r);
  const projectsOf = (deal: string) =>
    asAdmin(async (q) => (await q<{ id: string; owner_id: string | null }>("select id, owner_id from public.projects where deal_id = $1 order by created_at", [deal])).rows);
  const newDeal = (u: U, stage = won, name = "עסקה") =>
    asUser(u.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, $2, $3, $4, $5) returning id", [org, name, pipelineId, stage, u.id])).id,
    );

  beforeAll(async () => {
    owner = await createUser("wdp-owner");
    org = await createOrg(owner.id, "עסק פרויקטים");
    rep = await addMember(org, owner.id, "member", "wdp-rep");
    other = await addMember(org, owner.id, "member", "wdp-other");
    viewer = await addMember(org, owner.id, "viewer", "wdp-viewer");
    stranger = await createUser("wdp-stranger");
    otherOrg = await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any ($1)", [[org, otherOrg], FEATURES]);
      await q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [org]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
    });
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    won = pipe.stages.find((s) => s.kind === "won")!.id;
    open = pipe.stages.find((s) => s.kind === "open")!.id;
  });

  it("creates the project once, owned by the deal's owner, then answers exists", async () => {
    const deal = await newDeal(rep);
    expect(await call(rep, deal)).toBe("created");
    expect(await call(rep, deal)).toBe("exists");
    const rows = await projectsOf(deal);
    expect(rows).toHaveLength(1);
    expect(rows[0].owner_id).toBe(rep.id);
  });

  it("a project the closer cannot read still counts, and the answer names nothing", async () => {
    const deal = await newDeal(rep);
    // another member's project on the same deal, hidden from the rep under own visibility
    await asAdmin((q) => q("insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'מוסתר', $2, $3)", [org, deal, other.id]));
    const seen = await asUser(rep.id, async (q) => (await q("select id from public.projects where deal_id = $1", [deal])).rowCount);
    expect(seen).toBe(0);
    expect(await call(rep, deal)).toBe("exists");
    expect(await projectsOf(deal)).toHaveLength(1);
  });

  it("a deal shared with the closer: a hidden project counts; with none, nothing is made in the closer's name (owner 1125 ב)", async () => {
    const hidden = await newDeal(other, won, "משותפת עם פרויקט");
    const bare = await newDeal(other, won, "משותפת בלי פרויקט");
    await asUser(owner.id, async (q) => {
      await q("insert into public.record_shares (organization_id, deal_id, user_id, level) values ($1, $2, $3, 'edit')", [org, hidden, rep.id]);
      await q("insert into public.record_shares (organization_id, deal_id, user_id, level) values ($1, $2, $3, 'edit')", [org, bare, rep.id]);
    });
    await asAdmin((q) => q("insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'של אחר', $2, $3)", [org, hidden, other.id]));
    expect(await call(rep, hidden)).toBe("exists");
    expect(await projectsOf(hidden)).toHaveLength(1);
    expect(await call(rep, bare)).toBe("owner_only");
    expect(await projectsOf(bare)).toHaveLength(0);
    // the deal's owner opens it from the deal page
    expect(await call(other, bare)).toBe("created");
    const rows = await projectsOf(bare);
    expect(rows).toHaveLength(1);
    expect(rows[0].owner_id).toBe(other.id);
  });

  it("two closes at once make one project", async () => {
    const deal = await newDeal(rep);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstCalled!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      firstCalled = resolve;
    });
    const first = asUser(rep.id, async (q) => {
      const r = (await one<{ r: string }>(q, "select public.project_create_for_won_deal($1, $2) as r", [org, deal])).r;
      firstCalled();
      await gate; // holds the lock until the second session is waiting
      return r;
    });
    await firstDone;
    const second = asUser(owner.id, async (q) => (await one<{ r: string }>(q, "select public.project_create_for_won_deal($1, $2) as r", [org, deal])).r);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    expect([await first, await second]).toEqual(["created", "exists"]);
    expect(await projectsOf(deal)).toHaveLength(1);
  });

  it("each refusal answers its reason (follow-up of DEAL-04 / AUT-02)", async () => {
    const openDeal = await newDeal(rep, open);
    expect(await call(rep, openDeal)).toBe("not_won");
    const deal = await newDeal(rep);
    // a viewer may not write; another member cannot read the rep's deal under own visibility
    expect(await call(viewer, deal)).toBe("not_permitted");
    expect(await call(other, deal)).toBe("not_found");
    // under org visibility the viewer reads the deal, but may not create a project
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    expect(await asUser(viewer.id, async (q) => (await q("select id from public.deals where id = $1", [deal])).rowCount)).toBe(1);
    expect(await call(viewer, deal)).toBe("not_permitted");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    // a deal in the recycle bin
    const binned = await newDeal(rep);
    await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [binned]));
    expect(await call(rep, binned)).toBe("not_found");
    // a template that is no longer active
    const template = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.project_templates (organization_id, name, is_active) values ($1, 'כבויה', false) returning id", [org])).id,
    );
    expect(await asUser(rep.id, async (q) => (await one<{ r: string }>(q, "select public.project_create_for_won_deal($1, $2, $3) as r", [org, deal, template])).r)).toBe("template_off");
    await asAdmin((q) => q("update public.org_modules set projects_enabled = false where organization_id = $1", [org]));
    expect(await call(rep, deal)).toBe("module_off");
    await asAdmin(async (q) => {
      await q("update public.org_modules set projects_enabled = true where organization_id = $1", [org]);
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: false })]);
    });
    expect(await call(rep, deal)).toBe("feature_off");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
    // a business that cannot write
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect(await call(rep, deal)).toBe("not_writable");
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    expect(await projectsOf(deal)).toHaveLength(0);
    expect(await projectsOf(binned)).toHaveLength(0);
  });

  it("nothing of another business", async () => {
    const deal = await newDeal(rep);
    expect(await call(stranger, deal)).toBe("refused");
    // in the stranger's own business: its own module is off, and with it on the other business's deal is not found there
    expect(await call(stranger, deal, otherOrg)).toBe("module_off");
    await asAdmin((q) => q("insert into public.org_modules (organization_id, projects_enabled) values ($1, true) on conflict (organization_id) do update set projects_enabled = true", [otherOrg]));
    expect(await call(stranger, deal, otherOrg)).toBe("not_found");
    expect(await projectsOf(deal)).toHaveLength(0);
    const facts = await asUser(stranger.id, async (q) => (await one<{ f: unknown }>(q, "select app.won_deal_project_facts($1, $2) as f", [org, deal])).f);
    expect(facts).toBeNull();
  });

  it("the helper tells a member nothing about a deal they cannot read (RVW-275)", async () => {
    const deal = await newDeal(rep);
    await asAdmin((q) => q("insert into public.projects (organization_id, name, deal_id, owner_id) values ($1, 'קיים', $2, $3)", [org, deal, rep.id]));
    const facts = (u: U) =>
      asUser(u.id, async (q) => (await one<{ f: Record<string, unknown> | null }>(q, "select app.won_deal_project_facts($1, $2) as f", [org, deal])).f);
    // own visibility: the other member does not read the rep's deal, so neither its owner nor its project is told
    expect(await asUser(other.id, async (q) => (await q("select id from public.deals where id = $1", [deal])).rowCount)).toBe(0);
    expect(await facts(other)).toBeNull();
    // an unknown deal id answers the same
    expect(await asUser(rep.id, async (q) => (await one<{ f: unknown }>(q, "select app.won_deal_project_facts($1, gen_random_uuid()) as f", [org])).f)).toBeNull();
    // the deal's reader is answered as before
    expect(await facts(rep)).toEqual({ has: true, owner: rep.id });
    // a share makes it readable, and then the helper answers
    await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, deal_id, user_id, level) values ($1, $2, $3, 'view')", [org, deal, other.id]));
    expect(await facts(other)).toEqual({ has: true, owner: rep.id });
  });

  describe("one lock with the automation step create_project", () => {
    let ruleId: string;
    let runN = 0;
    const runStep = (q: Query, deal: string) =>
      q("select app.execute_automation(a, $2, $3) from public.automations a where a.id = $1", [ruleId, deal, `event:wdp-lock-${++runN}`]);
    const lastStep = (deal: string) =>
      asAdmin(async (q) =>
        (await one<{ s: { status: string; warning?: string; project_id?: string } }>(
          q,
          "select steps -> 0 as s from public.automation_runs where automation_id = $1 and entity_id = $2 order by created_at desc, id desc limit 1",
          [ruleId, deal],
        )).s,
      );

    beforeAll(async () => {
      ruleId = await asUser(owner.id, async (q) =>
        (await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
           values ($1, 'פרויקט לעסקה', 'deal', 'created', '{}', '[]', '[{"type":"create_project"}]', false) returning id`,
          [org],
        )).id,
      );
    });

    // holds the first session open until the second one has waited a moment, then lets it go
    async function race<A, B>(first: (q: Query) => Promise<A>, firstAs: "admin" | U, second: () => Promise<B>): Promise<[A, B]> {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const body = async (q: Query) => {
        const r = await first(q);
        started();
        await gate;
        return r;
      };
      const a = firstAs === "admin" ? asAdmin(body) : asUser(firstAs.id, body);
      await ready;
      const b = second();
      // the second session must be waiting on an advisory lock before the first lets go, so the test proves the wait
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waiting = await asAdmin(async (q) =>
          (await one<{ w: boolean }>(
            q,
            `select exists (select 1 from pg_stat_activity
                             where wait_event_type = 'Lock' and wait_event = 'advisory'
                               and (query like '%project_create_for_won_deal%' or query like '%app.execute_automation%')) as w`,
          )).w,
        );
      }
      release();
      expect(waiting).toBe(true);
      return [await a, await b];
    }

    it("the step first: the close window waits and answers exists", async () => {
      const deal = await newDeal(rep);
      const [, answer] = await race((q) => runStep(q, deal), "admin", () => call(rep, deal));
      expect(answer).toBe("exists");
      const rows = await projectsOf(deal);
      expect(rows).toHaveLength(1);
      expect((await lastStep(deal)).project_id).toBe(rows[0].id);
    });

    it("the close window first: the step waits and makes nothing", async () => {
      const deal = await newDeal(rep);
      const [answer] = await race(
        async (q) => (await one<{ r: string }>(q, "select public.project_create_for_won_deal($1, $2) as r", [org, deal])).r,
        rep,
        () => asAdmin((q) => runStep(q, deal)),
      );
      expect(answer).toBe("created");
      expect(await projectsOf(deal)).toHaveLength(1);
      expect(await lastStep(deal)).toMatchObject({ status: "ok", warning: "the deal already has a project" });
    });
  });

  it("is invoker, its helper definer; both granted to authenticated only", async () => {
    const r = await asAdmin(async (q) =>
      one<Record<string, boolean>>(
        q,
        `select (select prosecdef from pg_proc where oid = 'public.project_create_for_won_deal(uuid, uuid, uuid)'::regprocedure) as fn_definer,
                (select prosecdef from pg_proc where oid = 'app.won_deal_project_facts(uuid, uuid)'::regprocedure) as helper_definer,
                has_function_privilege('anon', 'public.project_create_for_won_deal(uuid, uuid, uuid)', 'execute') as fn_anon,
                has_function_privilege('authenticated', 'public.project_create_for_won_deal(uuid, uuid, uuid)', 'execute') as fn_auth,
                has_function_privilege('anon', 'app.won_deal_project_facts(uuid, uuid)', 'execute') as helper_anon,
                has_function_privilege('service_role', 'app.won_deal_project_facts(uuid, uuid)', 'execute') as helper_service`,
      ),
    );
    expect(r).toEqual({ fn_definer: false, helper_definer: true, fn_anon: false, fn_auth: true, helper_anon: false, helper_service: false });
  });
});
