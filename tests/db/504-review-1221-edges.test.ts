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

  it("(d) the old public reply-token helper has no caller left: no role executes it, the service key included", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ service: boolean; authenticated: boolean; anon: boolean }>(
          `select has_function_privilege('service_role', p.oid, 'execute') as service,
                  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                  has_function_privilege('anon', p.oid, 'execute') as anon
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'email_reply_token_issue'`,
        )
      ).rows,
    );
    expect(rows).toEqual([{ service: false, authenticated: false, anon: false }]);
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

describe("RVW-218: old rows are removed by the pasted purges, run through one nightly wrapper", () => {
  it("removes only rows past their keep, and never the setup that saved the card in use", async () => {
    const owner = await createUser("rvw218-owner");
    const org = await createOrg(owner.id, "עסק השמירה");
    const ids = await asAdmin(async (q) => {
      const one = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      const contact = await one("insert into public.contacts (organization_id, first_name) values ($1, 'לקוח') returning id", [org]);
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      const billing = await one(
        "insert into public.recurring_billings (organization_id, contact_id, name, cycle, start_date, billing_day, prices_include_vat) values ($1, $2, 'מנוי', 'monthly', current_date, 1, true) returning id",
        [org, contact],
      );
      const rule = await one(
        `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
         values ($1, 'כלל', 'lead', 'created', '{}', '[]', '[{"type": "notify", "to": "owner", "title": "x"}]', false) returning id`,
        [org],
      );
      // owner (851) ב (_payment_webhook_retention_rows.sql): recurring-charge webhook events are kept 7 years, no longer 12 months
      await q(
        "insert into app.recurring_charge_webhook_events (provider, event_id, type, created_at) values ('fake', 'old-' || $1::text, 'charge.paid', now() - interval '7 years 1 day'), ('fake', 'new-' || $1::text, 'charge.paid', now() - interval '13 months')",
        [org],
      );
      await q(
        "insert into app.recurring_billing_notices (billing_id, organization_id, kind, on_date, sent_at) values ($1, $2, 'card_expiry', current_date - 500, now() - interval '14 months'), ($1, $2, 'card_expiry', current_date, now())",
        [billing, org],
      );
      await q(
        "insert into app.automation_webhook_cap_notices (organization_id, automation_id, day) values ($1, $2, current_date - 500), ($1, $2, current_date)",
        [org, rule],
      );
      await q("insert into app.email_reply_forward_days (organization_id, day) values ($1, current_date - 500), ($1, current_date)", [org]);
      await q(
        `insert into app.email_reply_forwards (organization_id, user_id, created_at, emptied_at) values
           ($1, $2, now() - interval '14 months', now() - interval '14 months'),
           ($1, $2, now() - interval '14 months', null),
           ($1, $2, now(), now())`,
        [org, owner.id],
      );
      const oldSetup = await one(
        "insert into app.recurring_charge_setups (organization_id, billing_id, provider, status, created_at, finished_at) values ($1, $2, 'fake', 'failed', now() - interval '100 days', now() - interval '100 days') returning id",
        [org, billing],
      );
      const kept = await one(
        "insert into app.recurring_charge_setups (organization_id, billing_id, provider, status, created_at, finished_at) values ($1, $2, 'fake', 'saved', now() - interval '100 days', now() - interval '100 days') returning id",
        [org, billing],
      );
      await q(
        "insert into app.recurring_charge_tokens (billing_id, organization_id, provider, token_ciphertext, token_ref) values ($1, $2, 'fake', 'ps1.1.x', $3)",
        [billing, org, kept],
      );
      const fresh = await one(
        "insert into app.recurring_charge_setups (organization_id, billing_id, provider, status, created_at, finished_at) values ($1, $2, 'fake', 'failed', now() - interval '10 days', now() - interval '10 days') returning id",
        [org, billing],
      );
      return { billing, rule, oldSetup, kept, fresh };
    });
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    const left = await asAdmin(async (q) => {
      const n = async (sql: string, params: unknown[]) => Number((await q<{ n: string }>(sql, params)).rows[0].n);
      return {
        events: await n("select count(*) as n from app.recurring_charge_webhook_events where event_id in ('old-' || $1::text, 'new-' || $1::text)", [org]),
        notices: await n("select count(*) as n from app.recurring_billing_notices where billing_id = $1", [ids.billing]),
        caps: await n("select count(*) as n from app.automation_webhook_cap_notices where automation_id = $1", [ids.rule]),
        days: await n("select count(*) as n from app.email_reply_forward_days where organization_id = $1", [org]),
        forwards: await n("select count(*) as n from app.email_reply_forwards where organization_id = $1", [org]),
        setups: (await q<{ id: string }>("select id from app.recurring_charge_setups where billing_id = $1 order by created_at, id", [ids.billing])).rows.map((r) => r.id).sort(),
      };
    });
    expect(left).toEqual({ events: 1, notices: 1, caps: 1, days: 1, forwards: 2, setups: [ids.kept, ids.fresh].sort() });
  });
});
