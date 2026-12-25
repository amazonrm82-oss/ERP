import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool } from "./helpers";

afterAll(closePool);

// CAP-13 (owner, 23 December 2026, answer (818) א), test 305's rule for CAP-11: the Google Ads and TikTok webhooks keep their
// service-role functions on conditions. google_lead_key only READS (the connection's ids and the key's envelope);
// google_lead_submit and tiktok_lead_finish make the lead only through public.intake_submit (app.ad_lead_make);
// tiktok_lead_receive writes ids only; tiktok_lead_claim answers only what fetching the lead needs. Their md5 (body,
// security definer, settings and arguments) and their helpers' are pinned as written; the first independent review
// re-pins them with a line saying what was checked. A change fails this test until it gets a fresh review.
// Review of the first commit: M2 added the Google give-up, L1 the sender count, L3 the rest; the owner's answers (834) ב and
// (835) ב changed app.integrations_ad_leads_check (5 per platform) and added the routing and the TikTok test. Delta review:
// M1 google_lead_sender counts wrong keys per connection and sender (unknown hooks never), L1 an expired Google arrival is
// taken again (google_lead_submit), L2 the cap counts live connections (app.ad_lead_connection_live), L3 the routing needs
// the plan key.
// Weekly review of 25 December 2026 (RVW-235, _review_1225.sql; reviewed 25 December 2026): google_lead_submit takes again (counted in the hour and minute buckets) an
// arrival refused for the plan key (feature_off) when Google delivers it again, as an expired one; tiktok_lead_receive's insert
// takes such an arrival again (on conflict, only while the key is back); google_lead_submit, tiktok_lead_claim and
// tiktok_lead_finish call app.ad_lead_feature_off_notice on a feature_off refusal (one system notice a business and day);
// rechecked by a diff of the bodies: nothing else changed.
const REVIEWED_MD5: Record<string, string> = {
  "public.google_lead_key": "f9f868efea707db670577bd361b84c85",
  "public.google_lead_sender": "00beb9d342a94e8c9d9194cf1d4f5b96",
  "public.google_lead_submit": "b610c06e00bfa517ba70b36f4ed1a62f",
  "public.tiktok_lead_claim": "99b37f48913adb40332f0ff8ebdcbea5",
  "public.tiktok_lead_finish": "dbf02d218ec81019c27961943cbfe89c",
  "public.tiktok_lead_receive": "284523dda1dc5fdad52e0e156af6cb4f",
  // owner (835) ב: the TikTok connection test, INT-01's pattern
  "public.tiktok_test_claim": "14dd259dbb0dd57764303e49ca5c6a04",
  "public.tiktok_test_finish": "682e3b1616816b40fca9252a1128d5cd",
};
const REVIEWED_HELPER_MD5: Record<string, string> = {
  "app.ad_lead_connection_live": "3b79faf19357676f46f89b8e82506502",
  "app.ad_lead_connections_max": "0a8978b19b6113bc26d277682bf0cb33",
  // RVW-235 (_review_1225.sql): one system notice a business and day when an inquiry is refused for the plan key
  "app.ad_lead_feature_off_notice": "adfbafbbe1d549e31a8af91fbe50c74f",
  "app.ad_lead_form_token": "ff6bd1e7c1821c447fc75bb8068f6182",
  "app.ad_lead_receive_limit": "498424fd1370d0801db2a2a034f903f2",
  "app.ad_lead_total_limit": "18ee8dcc875ed648018131b5ffe6b8ad",
  "app.give_up_google_lead_arrivals": "67f215f5bc07eb7ef1036b9bfcbd1afc",
  "app.google_lead_sender_limit": "1d6624b96f7ace92bc55afbeba42ecc4",
  "app.integrations_ad_lead_form": "c961fae5d22adfd2b26224a04d2da821",
  "app.ad_lead_make": "4834ef99b511fd9e4f7b024c6bbae0d9",
  "app.ad_lead_rate_add": "170383ccba2e1c011383a8ad4272d397",
  "app.ad_lead_rate_room": "906c7a39621531a66e9481ec86af3515",
  "app.ad_lead_source": "10b1fd35f9dd6fe2f90660ccb90dd973",
  "app.integration_failure_notice": "22a2e51b1d00f0096c8f6b8f552b74bf",
  "app.integrations_ad_leads_check": "c4fb1b84b1d7a8982801f35fac079fe7",
  "app.tiktok_advertiser_taken": "30765452d91f947c8a941284a1ad355a",
  "app.tiktok_lead_end_connection": "6cf8f9e7df2692adec07b2240b531d1a",
  "app.wake_tiktok_lead_sweep": "ab1cf43342063cb920bb271e25a14492",
};
// Review L3: the two functions a person's session may call (the form lock's existence check; the settings screen's counts)
// are pinned too, with their grants.
const REVIEWED_SESSION_MD5: Record<string, { md5: string; authenticated: boolean }> = {
  "app.ad_lead_integration_exists": { md5: "a399981691bfd1893cec1f5dae693873", authenticated: true },
  // owner (834) ב: each connection's routing, owners and admins of a writable business
  "public.ad_lead_routing_set": { md5: "1f532708e003a167d67a591153874750", authenticated: true },
  "public.ad_lead_summary": { md5: "b20e0288da2ceb433f634f730efd87ad", authenticated: true },
};

const MD5 = "md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid))";

describe("Google Ads and TikTok lead functions are pinned (CAP-13, owner (818) א)", () => {
  it("the service-role functions are the reviewed ones, definer, search_path '' and service_role only", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; definer: boolean; config: string[] | null; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5} as md5, p.prosecdef as definer, p.proconfig as config,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = any($1)
              order by 1`,
            [Object.keys(REVIEWED_MD5).map((k) => k.slice(7))],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      const long = row.name === "public.google_lead_submit" || row.name === "public.tiktok_lead_finish";
      const config = long ? ['search_path=""', "statement_timeout=60s"] : ['search_path=""'];
      expect(row, row.name).toMatchObject({ definer: true, config, anon: false, authenticated: false, service: true });
    }
  });

  it("the app helpers they call are the reviewed ones, and no API role may call them", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5} as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app' and p.proname = any($1)
              order by 1`,
            [Object.keys(REVIEWED_HELPER_MD5).map((k) => k.slice(4))],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_HELPER_MD5);
    for (const row of rows) expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: false });
  });

  it("the functions a session may call are the reviewed ones, with their grants", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5} as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname || '.' || p.proname = any($1)
              order by 1`,
            [Object.keys(REVIEWED_SESSION_MD5)],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, { md5: r.md5, authenticated: r.authenticated }]))).toEqual(REVIEWED_SESSION_MD5);
    for (const row of rows) expect(row.anon, row.name).toBe(false);
  });

  it("the lead is made only through intake_submit; the key read writes nothing; receive writes the arrivals only", async () => {
    const src = await asAdmin(async (q) =>
      Object.fromEntries(
        (
          await q<{ name: string; src: string; volatility: string }>(
            `select p.proname as name, p.prosrc as src, p.provolatile::text as volatility from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'public' and p.proname in ('google_lead_key', 'google_lead_submit', 'tiktok_lead_receive', 'tiktok_lead_finish'))
                 or (n.nspname = 'app' and p.proname = 'ad_lead_make')`,
          )
        ).rows.map((r) => [r.name, r]),
      ),
    );
    expect(src.ad_lead_make.src).toContain("public.intake_submit(v_token, v_kind");
    for (const name of ["ad_lead_make", "google_lead_submit", "tiktok_lead_finish"]) expect(src[name].src).not.toMatch(/insert into public\.leads/);
    expect(src.google_lead_submit.src).toContain("app.ad_lead_make(");
    expect(src.tiktok_lead_finish.src).toContain("app.ad_lead_make(");
    expect(src.google_lead_key.volatility).toBe("s");
    expect(src.google_lead_key.src).not.toMatch(/\b(insert|update|delete)\b/i);
    expect([...src.tiktok_lead_receive.src.matchAll(/insert into ([a-z_.]+)/g)].map((m) => m[1])).toEqual(["app.ad_lead_arrivals"]);
  });
});
