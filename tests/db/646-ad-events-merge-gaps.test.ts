import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline } from "./helpers";

afterAll(closePool);

type U = { id: string };

/**
 * 022040 (backlog "השלמות אחרי הבדיקה החוזרת" 8, found while reviewing 022010):
 * (a) Google's 60 days count from when the lead's current click id arrived, not from the kept lead's own creation;
 * (b) a converted duplicate merged into a lead with another identifier: the deal's current stage (and won) is queued for
 *     the kept lead once the duplicate's own rows are gone, never twice for one identifier.
 */
describe("ad events after a merge (022040)", () => {
  let owner: U;
  let org: string;
  let first: string, mapped: string;
  let firstOpen: string, wonStage: string;
  const n = process.pid;

  const lead = (fields: { gclid?: string | null; meta?: string | null; status?: string; createdAgo?: string }) =>
    asAdmin(async (q) => {
      const r = await q<{ id: string }>(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, gclid, meta_lead_id, created_at)
         values ($1, $2, 'מיזוג מודעות', $3, $4, $5, now() - coalesce($6::interval, interval '0'))
         returning id`,
        [org, fields.status ?? first, owner.id, fields.gclid ?? null, fields.meta ?? null, fields.createdAgo ?? null],
      );
      return r.rows[0].id;
    });
  const merge = (keep: string, dup: string, picks: Record<string, string>) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, $4)", [org, keep, dup, JSON.stringify(picks)]));
  const refusal = (event: string) =>
    asAdmin(async (q) => (await q<{ r: string | null }>("select app.ad_event_refusal(e) as r from app.ad_events e where e.id = $1", [event])).rows[0].r);
  const arrival = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ age: number }>(
        "select extract(day from now() - app.lead_gclid_arrived_at(l))::int as age from public.leads l where l.id = $1",
        [id],
      )).rows[0].age,
    );
  const googleEvents = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ id: string }>("select id from app.ad_events where lead_id = $1 and platform = 'google' and trigger_kind = 'lead_status'", [id])).rows,
    );
  const dealEvents = (deal: string) =>
    asAdmin(async (q) =>
      (await q<{ id: string; lead_id: string; trigger_kind: string; state: string }>(
        "select id, lead_id, trigger_kind, state from app.ad_events where deal_id = $1 and platform = 'meta' order by trigger_kind, created_at",
        [deal],
      )).rows,
    );
  const convert = async (id: string) =>
    asUser(owner.id, async (q) => (await q<{ r: { deal_id: string } }>("select public.convert_lead($1, true, 'עסקה', 50000) as r", [id])).rows[0].r.deal_id);

  beforeAll(async () => {
    owner = await createUser("adm-owner");
    org = await createOrg(owner.id, "עסק מודעות אחרי מיזוג");
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": true}' where organization_id = $1`, [org]));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('ads_fake', 'on') on conflict (key) do update set value = excluded.value"));
    const statuses = await asAdmin(async (q) =>
      (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'open' order by position", [org])).rows.map((r) => r.id),
    );
    [first, mapped] = statuses;
    const { stages } = await defaultPipeline(org);
    firstOpen = stages.find((s) => s.kind === "open")!.id;
    wonStage = stages.find((s) => s.kind === "won")!.id;
    await asUser(owner.id, async (q) => {
      for (const [provider, external] of [
        ["meta_ads", `8${n}646`],
        ["google_ads", String(n % 1000000000).padStart(10, "6")],
      ]) {
        const conn = (
          await q<{ id: string }>(
            "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, $2, $3, 'חשבון מודעות', '{}') returning id",
            [org, provider, external],
          )
        ).rows[0].id;
        await q("select public.integration_secret_set($1, $2, $3, 1)", [org, conn, "ps1.1.AAAAAAAAAAAAAAAA.QWRzNjQ2.BBBBBBBBBBBBBBBBBBBBBB"]);
      }
      await q("insert into public.ad_platform_settings (organization_id, conversions_on) values ($1, true)", [org]);
      await q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, status_id, event_name) values ($1, 'google', 'lead_status', $2, 'Qualified')", [org, mapped]);
      await q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, stage_id, event_name) values ($1, 'meta', 'deal_stage', $2, 'Opportunity')", [org, firstOpen]);
      await q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, event_name) values ($1, 'meta', 'deal_won', 'Purchase')", [org]);
    });
  });

  afterAll(async () => {
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'ads_fake'"));
  });

  it("(a) a click id picked from a newer duplicate is judged by the duplicate's arrival, not the older kept lead's", async () => {
    const keep = await lead({ createdAgo: "100 days" });
    const dup = await lead({ gclid: `ga-${n}`, status: mapped });
    const [event] = await googleEvents(dup);
    expect(event).toBeDefined();
    await merge(keep, dup, { status_id: "merge", campaign: "merge" });
    expect(await googleEvents(keep)).toEqual([{ id: event.id }]);
    expect(await arrival(keep)).toBe(0);
    // not stale: the claim goes on to the consent checks (no grant here)
    expect(await refusal(event.id)).toBe("no_consent");
  });

  it("(a) a click id picked from an older duplicate is stale even on a new kept lead", async () => {
    const keep = await lead({});
    const dup = await lead({ gclid: `gb-${n}`, status: mapped, createdAgo: "100 days" });
    const [event] = await googleEvents(dup);
    await merge(keep, dup, { status_id: "merge", campaign: "merge" });
    expect(await arrival(keep)).toBe(100);
    expect(await refusal(event.id)).toBe("stale_event");
  });

  it("(a) two leads of the same click keep the earlier arrival; nested merges carry it; no pick keeps the kept lead's own", async () => {
    const click = `gc-${n}`;
    const keep = await lead({ gclid: click, status: mapped });
    const dup = await lead({ gclid: click, createdAgo: "100 days" });
    const [own] = await googleEvents(keep);
    await merge(keep, dup, {});
    expect(await arrival(keep)).toBe(100);
    expect(await refusal(own.id)).toBe("stale_event");

    // the lead that took the old click is itself merged (as the duplicate) into another one that picks its block
    const keep2 = await lead({});
    await merge(keep2, keep, { campaign: "merge" });
    expect(await arrival(keep2)).toBe(100);

    // a kept lead with its own click and no pick: its own creation, whatever the duplicate's age
    const keep3 = await lead({ gclid: `gd-${n}` });
    const dup3 = await lead({ gclid: `ge-${n}`, createdAgo: "100 days" });
    await merge(keep3, dup3, {});
    expect(await arrival(keep3)).toBe(0);
    expect(await asAdmin(async (q) => (await q("select 1 from app.lead_gclid_arrivals where lead_id = $1", [keep3])).rowCount)).toBe(0);
  });

  it("(b) a converted duplicate with another Meta lead id: the deal's current stage is queued for the kept lead's id, once", async () => {
    const keep = await lead({ meta: `mk-${n}` });
    const dup = await lead({ meta: `md-${n}` });
    const deal = await convert(dup);
    const [prior] = await dealEvents(deal);
    expect(prior).toMatchObject({ lead_id: dup, trigger_kind: "deal_stage" });
    await asAdmin((q) => q("update app.ad_events set state = 'sent', done_at = now() where id = $1", [prior.id]));
    await merge(keep, dup, {});
    const after = await dealEvents(deal);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ lead_id: keep, trigger_kind: "deal_stage", state: "queued" });
    expect(after[0].id).not.toBe(prior.id);
    const job = await asAdmin(async (q) => (await q<{ kind: string; payload: unknown }>("select j.kind, j.payload from app.jobs j join app.ad_events e on e.job_id = j.id where e.id = $1", [after[0].id])).rows[0]);
    expect(job).toEqual({ kind: "ads.event", payload: { event_id: after[0].id } });
  });

  it("(b) the same Meta lead id: the duplicate's event moves and nothing more is queued; a won deal also queues won", async () => {
    const keep = await lead({});
    const dup = await lead({ meta: `ms-${n}` });
    const deal = await convert(dup);
    const [prior] = await dealEvents(deal);
    await merge(keep, dup, {});
    expect(await dealEvents(deal)).toEqual([{ id: prior.id, lead_id: keep, trigger_kind: "deal_stage", state: "queued" }]);

    // a won deal of a duplicate with another id: stage and won for the kept lead
    const keepW = await lead({ meta: `mwk-${n}` });
    const dupW = await lead({ meta: `mwd-${n}` });
    const dealW = await convert(dupW);
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [dealW, wonStage]));
    expect((await dealEvents(dealW)).map((e) => [e.trigger_kind, e.lead_id])).toEqual([["deal_stage", dupW], ["deal_won", dupW]]);
    // after the merge only the deal's CURRENT state is queued for the kept lead's id: won (its stage is the won stage, unmapped)
    await merge(keepW, dupW, {});
    const after = await dealEvents(dealW);
    expect(after.map((e) => [e.trigger_kind, e.lead_id])).toEqual([["deal_won", keepW]]);
  });

  it("(b) deleting a converted lead outside a merge queues nothing", async () => {
    const solo = await lead({ meta: `mo-${n}` });
    const deal = await convert(solo);
    expect(await dealEvents(deal)).toHaveLength(1);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [solo]));
    await asAdmin((q) => q("select app.merge_delete_duplicate($1, 'leads', $2)", [org, solo]));
    expect(await dealEvents(deal)).toEqual([]);
  });
});
