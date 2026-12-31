import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LEAD_CAMPAIGN_BLOCK, MERGE_COMPANIONS, mergePicks } from "../../src/features/merge/fields";
import fixture from "../unit/fixtures/merge-campaign-block.json";
import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };
type Block = Record<string, unknown>;

/**
 * CAP-02 / ADS-01 (021997, owner 1116 א): a lead's campaign attribution (campaign, utm, referrer, landing page, click
 * ids) is ONE merge pick; any of its columns brings all of them; with a locked first source (SEG-02 / DQL-04) a
 * non-admin may not pick a block that differs; the kept record takes the duplicate's last source when it is newer.
 */
describe("merge: a lead's campaign block is one pick (CAP-02 / ADS-01)", () => {
  let owner: U, admin: U, manager: U;
  let org: string, other: string, otherOwner: U;

  const visitA: Block = {
    campaign: "חורף",
    utm: { utm_source: "google", utm_medium: "cpc", utm_campaign: "winter", extra: { msclkid: "m-1" } },
    referrer_url: "https://www.google.com/",
    landing_url: "https://example.com/winter?utm_source=google",
    gclid: "g-111",
    fbclid: null,
    ctwa_clid: null,
  };
  const visitB: Block = {
    campaign: "אביב",
    utm: { utm_source: "facebook", utm_medium: "paid", utm_content: "ad-7" },
    referrer_url: "https://m.facebook.com/",
    landing_url: "https://example.com/spring",
    gclid: null,
    fbclid: "f-222",
    ctwa_clid: "c-333",
  };
  const empty: Block = { campaign: null, utm: {}, referrer_url: null, landing_url: null, gclid: null, fbclid: null, ctwa_clid: null };

  // server-only columns: written as the server, as the intake does
  const lead = (organization: string, ownerId: string, block: Block, extra: Record<string, unknown> = {}) =>
    asAdmin(async (q) => {
      const status = (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 order by position limit 1", [organization])).rows[0].id;
      const r = await q<{ id: string }>(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, campaign, utm, referrer_url, landing_url,
                                   gclid, fbclid, ctwa_clid, last_campaign, last_source_at, source_id)
         values ($1, $2, 'מיזוג', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [organization, status, ownerId, block.campaign, JSON.stringify(block.utm), block.referrer_url, block.landing_url,
         block.gclid, block.fbclid, block.ctwa_clid, extra.last_campaign ?? null, extra.last_source_at ?? null,
         extra.source_id ?? null],
      );
      return r.rows[0].id;
    });
  const blockOf = (id: string) =>
    asAdmin(async (q) =>
      (await q<Block>(
        "select campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid from public.leads where id = $1",
        [id],
      )).rows[0],
    );
  const merge = (user: U, keep: string, dup: string, picks: Record<string, string>, organization = org) =>
    asUser(user.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, $4)", [organization, keep, dup, JSON.stringify(picks)]));

  beforeAll(async () => {
    owner = await createUser("mcp-owner");
    org = await createOrg(owner.id, "עסק מיזוג קמפיין");
    admin = await addMember(org, owner.id, "admin", "mcp-admin");
    manager = await addMember(org, owner.id, "manager", "mcp-manager");
    otherOwner = await createUser("mcp-other");
    other = await createOrg(otherOwner.id, "עסק אחר");
  });

  it("app.merge_columns names the whole block for leads, and the screen sends it with the campaign row", async () => {
    const cols = await asAdmin(async (q) => (await q<{ c: string[] }>("select app.merge_columns('lead') as c")).rows[0].c);
    for (const key of LEAD_CAMPAIGN_BLOCK) expect(cols).toContain(key);
    expect(cols).not.toContain("meta_lead_id");
    expect(cols).not.toContain("last_utm");
    expect([...MERGE_COMPANIONS.lead.campaign, "campaign"].sort()).toEqual([...LEAD_CAMPAIGN_BLOCK].sort());
    expect(Object.keys(mergePicks("lead", (k) => k === "campaign")).sort()).toEqual([...LEAD_CAMPAIGN_BLOCK].sort());
  });

  it("picking the block takes the duplicate's whole visit; not picking keeps the kept lead's whole visit", async () => {
    const keep = await lead(org, manager.id, visitA);
    const dup = await lead(org, manager.id, visitB);
    await merge(owner, keep, dup, mergePicks("lead", (k) => k === "campaign"));
    expect(await blockOf(keep)).toEqual(visitB);

    const keep2 = await lead(org, manager.id, visitA);
    const dup2 = await lead(org, manager.id, visitB);
    await merge(owner, keep2, dup2, {});
    expect(await blockOf(keep2)).toEqual(visitA);
  });

  it("a pick of any one column of the block moves all of it (never a mix of two visits)", async () => {
    for (const only of ["campaign", "utm", "gclid", "referrer_url"]) {
      const keep = await lead(org, manager.id, visitA);
      const dup = await lead(org, manager.id, visitB);
      await merge(owner, keep, dup, { [only]: "merge" });
      expect(await blockOf(keep)).toEqual(visitB);
    }
    // an empty duplicate block picked clears the kept one, as a whole
    const keep = await lead(org, manager.id, visitA);
    const dup = await lead(org, manager.id, empty);
    await merge(owner, keep, dup, { campaign: "merge" });
    expect(await blockOf(keep)).toEqual(empty);
  });

  it("a locked first source: a manager may not pick a different block, an admin may", async () => {
    const keep = await lead(org, manager.id, visitA);
    const dup = await lead(org, manager.id, visitB);
    expect((await pgError(merge(manager, keep, dup, { campaign: "merge" }))).hint).toBe("lead:first_source_locked");
    expect((await pgError(merge(manager, keep, dup, { utm: "merge" }))).hint).toBe("lead:first_source_locked");
    expect(await blockOf(keep)).toEqual(visitA);
    // a block equal to the kept one except a click id is still a different visit
    const dupGclid = await lead(org, manager.id, { ...visitA, gclid: "g-999" });
    expect((await pgError(merge(manager, keep, dupGclid, { gclid: "merge" }))).hint).toBe("lead:first_source_locked");
    // an identical block changes nothing and passes
    const same = await lead(org, manager.id, visitA);
    await merge(manager, keep, same, { campaign: "merge" });
    expect(await blockOf(keep)).toEqual(visitA);
    // an admin may
    await merge(admin, keep, dup, { campaign: "merge" });
    expect(await blockOf(keep)).toEqual(visitB);
  });

  it("an empty first source on the kept lead: a manager takes the duplicate's block", async () => {
    // a referrer alone is not a first source (app.first_source_empty reads source, campaign and utm)
    const keep = await lead(org, manager.id, { ...empty, referrer_url: "https://other.example/" });
    const dup = await lead(org, manager.id, visitB);
    await merge(manager, keep, dup, { campaign: "merge" });
    expect(await blockOf(keep)).toEqual(visitB);
  });

  it("the last source follows the newer of the two, and is not a pick", async () => {
    const older = "2026-11-01T10:00:00Z";
    const newer = "2026-12-01T10:00:00Z";
    const last = (id: string) =>
      asAdmin(async (q) =>
        (await q<{ last_campaign: string | null; at: string | null }>(
          "select last_campaign, to_char(last_source_at at time zone 'UTC', 'YYYY-MM-DD') as at from public.leads where id = $1",
          [id],
        )).rows[0],
      );
    const keep = await lead(org, manager.id, visitA, { last_campaign: "ישן", last_source_at: older });
    const dup = await lead(org, manager.id, visitB, { last_campaign: "חדש", last_source_at: newer });
    await merge(owner, keep, dup, {});
    expect(await last(keep)).toEqual({ last_campaign: "חדש", at: "2026-12-01" });
    expect(await blockOf(keep)).toEqual(visitA);

    const keep2 = await lead(org, manager.id, visitA, { last_campaign: "חדש", last_source_at: newer });
    const dup2 = await lead(org, manager.id, visitB, { last_campaign: "ישן", last_source_at: older });
    await merge(owner, keep2, dup2, {});
    expect(await last(keep2)).toEqual({ last_campaign: "חדש", at: "2026-12-01" });

    const keep3 = await lead(org, manager.id, visitA);
    const dup3 = await lead(org, manager.id, visitB, { last_campaign: "חדש", last_source_at: newer });
    await merge(owner, keep3, dup3, {});
    expect(await last(keep3)).toEqual({ last_campaign: "חדש", at: "2026-12-01" });

    expect((await pgError(merge(owner, keep3, await lead(org, manager.id, visitB), { last_utm: "merge" }))).code).toBe("22023");
  });

  it("a kept lead whose source is set and block empty: a manager keeps the block, may not pick the duplicate's", async () => {
    const source = await asAdmin(async (q) =>
      (await q<{ id: string }>("select id from public.lead_sources where organization_id = $1 order by id limit 1", [org])).rows[0].id,
    );
    const keep = await lead(org, manager.id, empty, { source_id: source });
    const dup = await lead(org, manager.id, visitB);
    expect((await pgError(merge(manager, keep, dup, { campaign: "merge" }))).hint).toBe("lead:first_source_locked");
    // the screen keeps the row (nothing sent for it): the merge passes and the kept lead keeps its empty block
    await merge(manager, keep, dup, {});
    expect(await blockOf(keep)).toEqual(empty);
  });

  it("a manager may not wipe the kept lead's block with an empty one, even with an empty first source", async () => {
    // referrer and click id only: not a first source, but server-written
    const kept: Block = { ...empty, referrer_url: "https://ref.example/", gclid: "g-5" };
    const keep = await lead(org, manager.id, kept);
    const dup = await lead(org, manager.id, empty);
    expect((await pgError(merge(manager, keep, dup, { campaign: "merge" }))).hint).toBe("lead:first_source_locked");
    expect(await blockOf(keep)).toEqual(kept);
    // an owner may
    await merge(owner, keep, dup, { campaign: "merge" });
    expect(await blockOf(keep)).toEqual(empty);
  });

  it("blocks that differ only by spaces or an empty utm.extra count as the same", async () => {
    const keep = await lead(org, manager.id, { ...visitA, utm: { utm_source: "google", extra: {} } });
    const dup = await lead(org, manager.id, { ...visitA, campaign: " חורף ", gclid: "g-111 ", utm: { utm_source: "google" } });
    await merge(manager, keep, dup, { campaign: "merge" });
    expect((await blockOf(keep)).campaign).toBe(" חורף ");
  });

  // the shared fixture: the same cases campaignBlockKey() judges in tests/unit/merge-campaign-block.test.ts. A manager's
  // pick over a kept lead whose first source is set passes only when the two blocks count as the same.
  describe("the block's normalization equals the screen's (shared cases)", () => {
    const { base, cases } = fixture as { base: Block; cases: { name: string; keep: Block; dup: Block; same: boolean }[] };
    for (const c of cases) {
      it(c.name, async () => {
        const keep = await lead(org, manager.id, { ...base, ...c.keep });
        const dup = await lead(org, manager.id, { ...base, ...c.dup });
        const done = merge(manager, keep, dup, { campaign: "merge" });
        if (c.same) await done;
        else expect((await pgError(done)).hint).toBe("lead:first_source_locked");
      });
    }
  });

  it("contacts: the last source follows the newer of the two", async () => {
    const contact = (at: string | null, campaign: string | null) =>
      asAdmin(async (q) =>
        (await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, owner_id, last_campaign, last_source_at) values ($1, 'מיזוג', $2, $3, $4) returning id",
          [org, manager.id, campaign, at],
        )).rows[0].id,
      );
    const lastOf = (id: string) =>
      asAdmin(async (q) => (await q<{ c: string | null }>("select last_campaign as c from public.contacts where id = $1", [id])).rows[0].c);
    const keep = await contact("2026-11-01T10:00:00Z", "ישן");
    const dup = await contact("2026-12-01T10:00:00Z", "חדש");
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await lastOf(keep)).toBe("חדש");
    const keep2 = await contact("2026-12-01T10:00:00Z", "חדש");
    const dup2 = await contact(null, null);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep2, dup2]));
    expect(await lastOf(keep2)).toBe("חדש");
  });

  describe("contacts: the campaign block is one pick (owner 1126 ב)", () => {
    const contact = (block: { campaign: string | null; utm: unknown }, source: string | null = null, organization = org, ownerId = manager.id) =>
      asAdmin(async (q) =>
        (await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, owner_id, campaign, utm, source_id) values ($1, 'מיזוג', $2, $3, $4, $5) returning id",
          [organization, ownerId, block.campaign, block.utm === null ? null : JSON.stringify(block.utm), source],
        )).rows[0].id,
      );
    const cblock = (id: string) =>
      asAdmin(async (q) => (await q<{ campaign: string | null; utm: unknown }>("select campaign, utm from public.contacts where id = $1", [id])).rows[0]);
    const cmerge = (user: U, keep: string, dup: string, picks: Record<string, string>, organization = org) =>
      asUser(user.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, $4)", [organization, keep, dup, JSON.stringify(picks)]));
    const winter = { campaign: "חורף", utm: { utm_source: "google" } };
    const spring = { campaign: "אביב", utm: { utm_source: "facebook", extra: { msclkid: "m" } } };

    it("app.merge_columns names campaign and utm for contacts", async () => {
      const cols = await asAdmin(async (q) => (await q<{ c: string[] }>("select app.merge_columns('contact') as c")).rows[0].c);
      expect(cols).toEqual(expect.arrayContaining(["campaign", "utm"]));
      expect(cols).not.toContain("last_utm");
    });

    it("a pick of either column moves both; no pick keeps both", async () => {
      for (const only of ["campaign", "utm"]) {
        const keep = await contact({ campaign: null, utm: null });
        const dup = await contact(spring);
        await cmerge(owner, keep, dup, { [only]: "merge" });
        expect(await cblock(keep)).toEqual(spring);
      }
      const keep = await contact(winter);
      const dup = await contact(spring);
      await cmerge(owner, keep, dup, {});
      expect(await cblock(keep)).toEqual(winter);
    });

    it("a locked first source: a manager is refused, an admin may; an empty first source lets a manager pick", async () => {
      const keep = await contact(winter);
      const dup = await contact(spring);
      expect((await pgError(cmerge(manager, keep, dup, { utm: "merge" }))).hint).toBe("contact:first_source_locked");
      expect(await cblock(keep)).toEqual(winter);
      await cmerge(admin, keep, dup, { campaign: "merge" });
      expect(await cblock(keep)).toEqual(spring);
      // a set source with an empty block locks it too
      const source = await asAdmin(async (q) =>
        (await q<{ id: string }>("select id from public.lead_sources where organization_id = $1 order by id limit 1", [org])).rows[0].id,
      );
      const keep2 = await contact({ campaign: null, utm: null }, source);
      const dup2 = await contact(spring);
      expect((await pgError(cmerge(manager, keep2, dup2, { campaign: "merge" }))).hint).toBe("contact:first_source_locked");
      await cmerge(manager, keep2, dup2, {});
      // empty first source
      const keep3 = await contact({ campaign: null, utm: {} });
      const dup3 = await contact(winter);
      await cmerge(manager, keep3, dup3, { campaign: "merge" });
      expect(await cblock(keep3)).toEqual(winter);
    });

    it("no cross-business contact merge", async () => {
      const keep = await contact(winter);
      const foreign = await contact(spring, null, other, otherOwner.id);
      expect((await pgError(cmerge(owner, keep, foreign, { campaign: "merge" }))).code).toBe("42501");
      expect(await cblock(keep)).toEqual(winter);
    });
  });

  describe("ad-platform lead ids follow the merge (owner 1127 ב)", () => {
    const setIds = (id: string, ids: Record<string, string | null>) =>
      asAdmin((q) =>
        q("update public.leads set meta_lead_id = $2, google_lead_id = $3, tiktok_lead_id = $4 where id = $1", [
          id, ids.meta ?? null, ids.google ?? null, ids.tiktok ?? null,
        ]),
      );
    const idsOf = (id: string) =>
      asAdmin(async (q) =>
        (await q<{ meta: string | null; google: string | null; tiktok: string | null }>(
          "select meta_lead_id as meta, google_lead_id as google, tiktok_lead_id as tiktok from public.leads where id = $1",
          [id],
        )).rows[0],
      );

    it("the kept lead takes each id it lacks, never overwrites one, and the unique index never clashes", async () => {
      const keep = await lead(org, manager.id, empty);
      const dup = await lead(org, manager.id, empty);
      await setIds(keep, { google: "keep-g" });
      await setIds(dup, { meta: "dup-m", google: "dup-g", tiktok: "dup-t" });
      await merge(owner, keep, dup, {});
      expect(await idsOf(keep)).toEqual({ meta: "dup-m", google: "keep-g", tiktok: "dup-t" });
      expect(await asAdmin(async (q) => (await q("select 1 from public.leads where id = $1", [dup])).rowCount)).toBe(0);
      // the moved id is unique again for the business: a new lead cannot take it
      const another = await lead(org, manager.id, empty);
      expect((await pgError(setIds(another, { meta: "dup-m" }))).code).toBe("23505");
    });

    // review of 021997, fixed by 022010: the ids move before the picks' update, so a picked status that a Meta conversion is
    // mapped to (ADS-02, leads_ad_events_update) sees the kept lead's new Meta lead id, and the outcome does not depend
    // on what else is picked
    it("a picked mapped status queues the Meta conversion for the kept lead with the moved id", async () => {
      const adsOwner = await createUser("mcp-ads-owner");
      const adsOrg = await createOrg(adsOwner.id, "עסק מיזוג מודעות");
      await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": true}' where organization_id = $1`, [adsOrg]));
      await asUser(adsOwner.id, async (q) => {
        const conn = (
          await q<{ id: string }>(
            "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'meta_ads', $2, 'חשבון מודעות', '{}') returning id",
            [adsOrg, `9${process.pid}637`],
          )
        ).rows[0].id;
        await q("select public.integration_secret_set($1, $2, $3, 1)", [adsOrg, conn, `ps1.1.AAAAAAAAAAAAAAAA.QWRzMzc2.BBBBBBBBBBBBBBBBBBBBBB`]);
        await q("insert into public.ad_platform_settings (organization_id, conversions_on) values ($1, true)", [adsOrg]);
      });
      const statuses = await asAdmin(async (q) =>
        (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'open' order by position", [adsOrg])).rows.map((r) => r.id),
      );
      expect(statuses.length).toBeGreaterThan(1);
      const [first, mapped] = statuses;
      await asUser(adsOwner.id, (q) =>
        q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, status_id, event_name) values ($1, 'meta', 'lead_status', $2, 'Qualified')", [adsOrg, mapped]),
      );
      const adLead = async (status: string, meta: string | null) => {
        const id = await lead(adsOrg, adsOwner.id, empty);
        await asAdmin((q) => q("update public.leads set status_id = $2, meta_lead_id = $3 where id = $1", [id, status, meta]));
        return id;
      };
      const metaEvents = (id: string) =>
        asAdmin(async (q) =>
          (
            await q<{ id: string; state: string }>(
              "select id, state from app.ad_events where lead_id = $1 and platform = 'meta' and trigger_kind = 'lead_status' order by created_at, id",
              [id],
            )
          ).rows,
        );
      // a duplicate that never reported the mapped status: its status is set first, its Meta lead id after
      const unreported = async (meta: string) => {
        const id = await adLead(mapped, null);
        await asAdmin((q) => q("update public.leads set meta_lead_id = $2 where id = $1", [id, meta]));
        expect(await metaEvents(id)).toEqual([]);
        return id;
      };
      const pickSets: Record<string, string>[] = [{ status_id: "merge" }, { status_id: "merge", campaign: "merge", full_name: "merge" }];
      for (const [i, picks] of pickSets.entries()) {
        const keep = await adLead(first, null);
        const dup = await unreported(`m-${i}-${process.pid}`);
        await merge(adsOwner, keep, dup, picks, adsOrg);
        expect(await idsOf(keep)).toMatchObject({ meta: `m-${i}-${process.pid}` });
        expect((await metaEvents(keep)).length).toBe(1);
      }
      // no status pick: the kept lead's status stays, and nothing new is queued
      const keep = await adLead(first, null);
      const dup = await unreported(`m-9-${process.pid}`);
      await merge(adsOwner, keep, dup, {}, adsOrg);
      expect(await metaEvents(keep)).toEqual([]);

      // review of 022010: a duplicate that already reported the mapped status (here sent) keeps that one event, which
      // follows its Meta lead id to the kept lead; picking the status queues no second event for the same Meta lead id
      for (const state of ["sent", "queued"]) {
        const keep2 = await adLead(first, null);
        const meta = `m-sent-${state}-${process.pid}`;
        const dup2 = await adLead(mapped, meta);
        const [prior] = await metaEvents(dup2);
        expect(prior).toBeDefined();
        if (state === "sent") await asAdmin((q) => q("update app.ad_events set state = 'sent', done_at = now() where id = $1", [prior.id]));
        await merge(adsOwner, keep2, dup2, { status_id: "merge" }, adsOrg);
        expect(await metaEvents(keep2)).toEqual([{ id: prior.id, state }]);
        expect(
          await asAdmin(async (q) =>
            (
              await q<{ n: number }>(
                "select count(*)::int as n from app.ad_events e join public.leads l on l.organization_id = e.organization_id and l.id = e.lead_id where e.organization_id = $1 and e.platform = 'meta' and l.meta_lead_id = $2",
                [adsOrg, meta],
              )
            ).rows[0].n,
          ),
        ).toBe(1);
      }

      // a kept lead with its own Meta lead id: the duplicate's events (another person at Meta) are not moved onto it
      const keep3 = await adLead(first, `m-own-${process.pid}`);
      const dup3 = await adLead(mapped, `m-other-${process.pid}`);
      expect((await metaEvents(dup3)).length).toBe(1);
      await merge(adsOwner, keep3, dup3, {}, adsOrg);
      expect(await metaEvents(keep3)).toEqual([]);
      expect(await idsOf(keep3)).toMatchObject({ meta: `m-own-${process.pid}` });

      // Google: the duplicate's event follows its click id only when the campaign block (with gclid) is picked
      await asUser(adsOwner.id, async (q) => {
        const conn = (
          await q<{ id: string }>(
            "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'google_ads', $2, 'חשבון מודעות', '{}') returning id",
            [adsOrg, String(process.pid % 1000000000).padStart(10, "7")],
          )
        ).rows[0].id;
        await q("select public.integration_secret_set($1, $2, $3, 1)", [adsOrg, conn, `ps1.1.AAAAAAAAAAAAAAAA.R29vZzM3.BBBBBBBBBBBBBBBBBBBBBB`]);
        await q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, status_id, event_name) values ($1, 'google', 'lead_status', $2, 'Qualified')", [adsOrg, mapped]);
      });
      const googleEvents = (id: string) =>
        asAdmin(async (q) =>
          (await q<{ id: string }>("select id from app.ad_events where lead_id = $1 and platform = 'google' and trigger_kind = 'lead_status'", [id])).rows,
        );
      const clicked = async (gclid: string) => {
        const id = await lead(adsOrg, adsOwner.id, { ...empty, gclid });
        await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [id, mapped]));
        return id;
      };
      const gKeep = await adLead(first, null);
      const gDup = await clicked(`gc-${process.pid}`);
      const [gPrior] = await googleEvents(gDup);
      expect(gPrior).toBeDefined();
      await merge(adsOwner, gKeep, gDup, { status_id: "merge", campaign: "merge" }, adsOrg);
      expect(await googleEvents(gKeep)).toEqual([{ id: gPrior.id }]);
      // the block not picked: the kept lead has no click id, so the duplicate's Google event does not follow
      const gKeep2 = await adLead(first, null);
      const gDup2 = await clicked(`gc2-${process.pid}`);
      expect((await googleEvents(gDup2)).length).toBe(1);
      await merge(adsOwner, gKeep2, gDup2, { status_id: "merge" }, adsOrg);
      expect(await googleEvents(gKeep2)).toEqual([]);

      // delta review (a): a kept lead with the same click id (block not picked) and its own Google event for the same
      // target: the duplicate's row stays and goes with it, and the merge succeeds (no unique clash)
      const sameClick = `gc3-${process.pid}`;
      const gKeep3 = await clicked(sameClick);
      const gDup3 = await clicked(sameClick);
      const [ownEvent] = await googleEvents(gKeep3);
      const [dupEvent] = await googleEvents(gDup3);
      expect(ownEvent && dupEvent).toBeTruthy();
      await merge(adsOwner, gKeep3, gDup3, { status_id: "merge" }, adsOrg);
      expect(await googleEvents(gKeep3)).toEqual([{ id: ownEvent.id }]);
      expect(await asAdmin(async (q) => (await q("select 1 from app.ad_events where id = $1", [dupEvent.id])).rowCount)).toBe(0);

      // (d) a duplicate's refused event does not move: it goes with the duplicate, and the picked status queues a new one
      const keepR = await adLead(first, null);
      const dupR = await adLead(mapped, `m-refused-${process.pid}`);
      const [refused] = await metaEvents(dupR);
      await asAdmin((q) => q("update app.ad_events set state = 'refused', code = 'no_consent', done_at = now() where id = $1", [refused.id]));
      await merge(adsOwner, keepR, dupR, {}, adsOrg);
      expect(await metaEvents(keepR)).toEqual([]);
      const keepR2 = await adLead(first, null);
      const dupR2 = await adLead(mapped, `m-refused2-${process.pid}`);
      const [refused2] = await metaEvents(dupR2);
      await asAdmin((q) => q("update app.ad_events set state = 'refused', code = 'no_consent', done_at = now() where id = $1", [refused2.id]));
      await merge(adsOwner, keepR2, dupR2, { status_id: "merge" }, adsOrg);
      const afterR2 = await metaEvents(keepR2);
      expect(afterR2).toHaveLength(1);
      expect(afterR2[0]).toMatchObject({ state: "queued" });
      expect(afterR2[0].id).not.toBe(refused2.id);

      // (b) a converted duplicate's deal-stage event moves with it (keyed by its deal)
      const { stages } = await defaultPipeline(adsOrg);
      const firstOpen = stages.find((st) => st.kind === "open")!.id;
      await asUser(adsOwner.id, (q) =>
        q("insert into public.ad_event_mappings (organization_id, platform, trigger_kind, stage_id, event_name) values ($1, 'meta', 'deal_stage', $2, 'Opportunity')", [adsOrg, firstOpen]),
      );
      const keepC = await adLead(first, null);
      const dupC = await unreported(`m-conv-${process.pid}`);
      const conv = await asUser(adsOwner.id, async (q) =>
        (await q<{ r: { deal_id: string } }>("select public.convert_lead($1, true, 'עסקה', 50000) as r", [dupC])).rows[0].r,
      );
      const dealEvents = () =>
        asAdmin(async (q) =>
          (await q<{ id: string; lead_id: string }>("select id, lead_id from app.ad_events where deal_id = $1 and trigger_kind = 'deal_stage'", [conv.deal_id])).rows,
        );
      const [dealEvent] = await dealEvents();
      expect(dealEvent).toMatchObject({ lead_id: dupC });
      await merge(adsOwner, keepC, dupC, {}, adsOrg);
      expect(await dealEvents()).toEqual([{ id: dealEvent.id, lead_id: keepC }]);

      // (c) a moved queued event is judged by the worker's claim against the kept lead: the duplicate's marketing grant
      // (on its own email, which the merge does not pick) does not carry, so it is refused no_consent
      const prevFake = await asAdmin(async (q) =>
        (await q<{ value: string }>("select value from app.settings where key = 'ads_fake'")).rows[0]?.value ?? null,
      );
      await asAdmin((q) => q("insert into app.settings (key, value) values ('ads_fake', 'on') on conflict (key) do update set value = excluded.value"));
      try {
        const keepG = await adLead(first, null);
        const dupG = await unreported(`m-grant-${process.pid}`);
        const email = `grant-${process.pid}@example.com`;
        await asAdmin((q) => q("update public.leads set email = $2 where id = $1", [dupG, email]));
        await asUser(adsOwner.id, (q) =>
          q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [adsOrg, dupG]),
        );
        // the duplicate reports the mapped status now (its status moves away and back while it holds the Meta id)
        await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [dupG, first]));
        await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [dupG, mapped]));
        const [queued] = await asAdmin(async (q) =>
          (await q<{ id: string; job_id: string }>("select id, job_id from app.ad_events where lead_id = $1 and platform = 'meta' and state = 'queued'", [dupG])).rows,
        );
        expect(queued?.job_id).toBeTruthy();
        await merge(adsOwner, keepG, dupG, {}, adsOrg);
        expect(await metaEvents(keepG)).toEqual([{ id: queued.id, state: "queued" }]);
        const lease = await asAdmin(async (q) =>
          (
            await q<{ lease: string }>(
              `update app.jobs set status = 'running', attempts = attempts + 1, lease_id = gen_random_uuid(),
                      locked_until = now() + interval '5 minutes', started_at = now()
                where id = $1 returning lease_id as lease`,
              [queued.job_id],
            )
          ).rows[0].lease,
        );
        const answer = await asService(async (q) =>
          (await q<{ r: Record<string, unknown> }>("select public.ad_event_claim($1, $2) as r", [queued.job_id, lease])).rows[0].r,
        );
        expect(answer).toEqual({ refused: "no_consent" });
      } finally {
        await asAdmin((q) =>
          prevFake === null
            ? q("update app.settings set value = 'off' where key = 'ads_fake'")
            : q("update app.settings set value = $1 where key = 'ads_fake'", [prevFake]),
        );
      }
    });

    it("a member's merge carries them too (not a pick), and a pick of an id column is refused", async () => {
      const keep = await lead(org, manager.id, empty);
      const dup = await lead(org, manager.id, empty);
      await setIds(dup, { tiktok: "dup-t2" });
      expect((await pgError(merge(manager, keep, dup, { tiktok_lead_id: "merge" }))).code).toBe("22023");
      await merge(manager, keep, dup, {});
      expect(await idsOf(keep)).toEqual({ meta: null, google: null, tiktok: "dup-t2" });
    });
  });

  it("no cross-business merge: a lead of another business is not found", async () => {
    const keep = await lead(org, manager.id, visitA);
    const foreign = await lead(other, otherOwner.id, visitB);
    expect((await pgError(merge(owner, keep, foreign, { campaign: "merge" }))).code).toBe("42501");
    expect((await pgError(merge(owner, keep, foreign, { campaign: "merge" }, other))).code).toBe("42501");
    expect(await blockOf(keep)).toEqual(visitA);
    expect(await blockOf(foreign)).toEqual(visitB);
  });
});
