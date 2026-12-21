// RVW-217 (weekly review 2026-12-21): small schema edges of the week's tables.
import { afterAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

describe("RVW-217: schema edges", () => {
  it("(a) an ad event mapping is removed only in a writable business, like its insert and update", async () => {
    const policy = await asAdmin(async (q) =>
      (await q<{ qual: string }>("select qual from pg_policies where schemaname = 'public' and tablename = 'ad_event_mappings' and policyname = 'ad_event_mappings_delete'")).rows[0],
    );
    expect(policy.qual).toContain("org_writable(organization_id)");
    expect(policy.qual).toContain("is_admin(organization_id)");
  });

  it("(b) the people of a report link are foreign keys to auth.users, validated, set null when the person is deleted", async () => {
    const fks = await asAdmin(async (q) =>
      (
        await q<{ conname: string; convalidated: boolean; confdeltype: string; target: string }>(
          `select conname, convalidated, confdeltype, confrelid::regclass::text as target from pg_constraint
            where conrelid = 'app.ad_report_links'::regclass and contype = 'f' and conname like 'ad_report_links_%_by_fkey' order by conname`,
        )
      ).rows,
    );
    expect(fks).toEqual([
      { conname: "ad_report_links_created_by_fkey", convalidated: true, confdeltype: "n", target: "auth.users" },
      { conname: "ad_report_links_revoked_by_fkey", convalidated: true, confdeltype: "n", target: "auth.users" },
    ]);
  });

  it("(d) the old public reply-token helper is retired: no role executes it, nothing named so is left in public", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ schema: string; service: boolean; authenticated: boolean }>(
          `select n.nspname as schema, has_function_privilege('service_role', p.oid, 'execute') as service,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like 'email_reply_token_issue%'`,
        )
      ).rows,
    );
    expect(rows).toEqual([{ schema: "app", service: false, authenticated: false }]);
  });

  it("(a) behaviour: an admin of a read-only business removes no mapping", async () => {
    const owner = await createUser("rvw217-owner");
    const org = await createOrg(owner.id, "עסק לקריאה בלבד");
    await addMember(org, owner.id, "admin", "rvw217-admin");
    const mapping = await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"ad_platforms\": true}' where organization_id = $1", [org]);
      const status = (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 order by position limit 1", [org])).rows[0].id;
      return (
        await q<{ id: string }>(
          "insert into public.ad_event_mappings (organization_id, platform, trigger_kind, status_id, event_name) values ($1, 'meta', 'lead_status', $2, 'Lead') returning id",
          [org, status],
        )
      ).rows[0].id;
    });
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    const removed = await asUser(owner.id, async (q) => (await q("delete from public.ad_event_mappings where id = $1", [mapping])).rowCount);
    expect(removed).toBe(0);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    expect(await asUser(owner.id, async (q) => (await q("delete from public.ad_event_mappings where id = $1", [mapping])).rowCount)).toBe(1);
  });
});
