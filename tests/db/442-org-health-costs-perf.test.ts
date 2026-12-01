import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool } from "./helpers";

// TRU-05 / ADM-07 speed bound (CLAUDE.md: a perf test analyzes its bulk fixture first). 300 businesses, each with 2 members,
// 6 sessions, recorded sign-ins on 40 of 60 days, 40 leads, 40 contacts (20 made by an inquiry, 10 imported), SMS movements,
// WhatsApp messages and invoices, made with triggers off inside ONE transaction that is
// rolled back at the end, so nothing is left behind. One page of platform_health_watch (100 businesses) and one page of
// platform_org_costs (100 businesses) must each answer well within the bound. auth.sessions gets the user_id index the
// hosted project has (the shim has none) inside the same transaction.

const ROLLBACK = new Error("rollback the perf fixture");

afterAll(async () => {
  await closePool();
});

describe("TRU-05 / ADM-07: one page stays fast with 300 businesses", () => {
  it("scores and costs a page of 100 businesses within the bound", async () => {
    const timings: Record<string, number> = {};
    let answers: { watch: { checked: number; next_offset: number | null }; costs: { rows: unknown[]; next_offset: number | null } } | null = null;
    await asAdmin(async (q) => {
      await q("create index if not exists perf_sessions_user_idx on auth.sessions (user_id)");
      await q("set local session_replication_role = replica");
      await q(`create temporary table perf_orgs on commit drop as
                 select gen_random_uuid() as id, g as n from generate_series(1, 300) g`);
      await q(`insert into public.organizations (id, name, slug, created_at)
                 select id, 'perf ' || n, 'perf-' || n || '-' || substr(md5(id::text), 1, 8), now() - (n || ' days')::interval from perf_orgs`);
      await q(`create temporary table perf_users on commit drop as
                 select gen_random_uuid() as id, o.id as org, k from perf_orgs o, generate_series(1, 2) k`);
      await q(`insert into auth.users (id, email, last_sign_in_at)
                 select id, 'perf-' || id || '@example.test', case when k = 1 then now() - interval '3 days' end from perf_users`);
      await q(`insert into public.memberships (organization_id, user_id, role, status)
                 select org, id, (case when k = 1 then 'owner' else 'member' end)::public.membership_role, 'active' from perf_users`);
      await q(`insert into auth.sessions (user_id, created_at, updated_at)
                 select u.id, now() - (s * 9 || ' days')::interval, now() - (s * 9 || ' days')::interval from perf_users u, generate_series(1, 3) s`);
      await q(`insert into public.leads (organization_id, status_id, full_name, created_at)
                 select o.id, gen_random_uuid(), 'perf lead', now() - ((l % 70) || ' days')::interval from perf_orgs o, generate_series(1, 40) l`);
      // sign-ins as the app records them: every person on 40 of the last 60 days
      await q(`insert into app.sign_in_days (user_id, day, sign_ins)
                 select u.id, (now() at time zone 'Asia/Jerusalem')::date - d, 1 + d % 3 from perf_users u, generate_series(0, 59) d where d % 3 <> 2`);
      // leads off: 20 contacts a business made by an inquiry (with its 'inquiry' entry), 10 imported, 10 typed by hand
      await q(`create temporary table perf_contacts on commit drop as
                 select gen_random_uuid() as id, o.id as org, c, now() - ((c * 2) || ' days')::interval as at from perf_orgs o, generate_series(1, 40) c`);
      await q(`insert into public.contacts (id, organization_id, first_name, created_at, import_job_id)
                 select id, org, 'perf contact', at, case when c between 21 and 30 then gen_random_uuid() end from perf_contacts`);
      await q(`insert into public.activities (organization_id, type, body, contact_id, created_at)
                 select org, 'inquiry', 'perf', id, at from perf_contacts where c <= 20`);
      await q(`insert into app.sms_balance_movements (organization_id, kind, segments, balance_after, job_id, message_segments, created_at)
                 select o.id, 'charge', -2, 100, gen_random_uuid(), 2, now() - ((m % 40) || ' days')::interval from perf_orgs o, generate_series(1, 20) m`);
      await q(`insert into public.messages (organization_id, lead_id, channel, direction, status, provider, sent_at)
                 select l.organization_id, l.id, 'whatsapp', 'outbound', 'sent', 'meta', l.created_at from public.leads l
                  where l.organization_id in (select id from perf_orgs) and l.full_name = 'perf lead'`);
      await q(`insert into app.billing_invoices (organization_id, request_id, number, issued_on, business_name, description, net_agorot,
                                                 vat_rate_bp, vat_agorot, total_agorot, status)
                 select o.id, gen_random_uuid(), 700000000 + o.n, (now() at time zone 'Asia/Jerusalem')::date, 'perf', 'מנוי', 10000, 1800, 1800, 11800, 'issued'
                   from perf_orgs o`);
      await q("set local session_replication_role = origin");
      for (const t of ["public.organizations", "public.memberships", "public.leads", "public.messages", "auth.users", "auth.sessions",
        "app.sms_balance_movements", "app.billing_invoices", "app.sample_records", "app.sign_in_days", "public.contacts",
        "public.activities", "app.storage_month_snapshots"]) {
        await q(`analyze ${t}`);
      }
      // a platform owner at aal2
      const staff = (await q<{ id: string }>("insert into auth.users (email) values ('perf-staff-' || gen_random_uuid() || '@example.test') returning id")).rows[0].id;
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner')", [staff]);
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: staff, role: "authenticated", aal: "aal2" })]);
      await q("set local role authenticated");

      let t = performance.now();
      const watch = (await q<{ w: { checked: number; next_offset: number | null } }>("select public.platform_health_watch(100, 0) as w")).rows[0].w;
      timings.watch = performance.now() - t;
      t = performance.now();
      const costs = (
        await q<{ c: { rows: unknown[]; next_offset: number | null } }>(
          "select public.platform_org_costs((now() at time zone 'Asia/Jerusalem')::date, null, 100, 0) as c",
        )
      ).rows[0].c;
      timings.costs = performance.now() - t;
      answers = { watch, costs };
      throw ROLLBACK;
    }).catch((error) => {
      if (error !== ROLLBACK) throw error;
    });

    console.info(`perf: health page ${Math.round(timings.watch)} ms, costs page ${Math.round(timings.costs)} ms`);
    expect(answers).not.toBeNull();
    expect(answers!.watch.checked).toBe(100);
    expect(answers!.watch.next_offset).toBe(100);
    expect(answers!.costs.rows).toHaveLength(100);
    expect(answers!.costs.next_offset).toBe(100);
    // measured locally at a fraction of these bounds; the bound catches a page that walks every business again
    expect(timings.watch).toBeLessThan(1500);
    expect(timings.costs).toBeLessThan(1500);
    // nothing of the fixture is left
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*)::text as n from public.organizations where name like 'perf %'")).rows[0].n)).toBe("0");
  });
});
