import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/*
 * Weekly review of 23 November 2026, database findings (RVW-133, RVW-134).
 */
describe("weekly review 2026-11-23: database fixes", () => {
  let owner: U, admin: U;
  let org: string;
  const FEATURES = { documents: true, payments: true, payment_links: true, quotes: true, orders: true };
  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const contact = (name = "לקוח") =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, name, owner.id])).id);

  beforeAll(async () => {
    owner = await createUser("r1123-owner");
    org = await createOrg(owner.id, "עסק הסקירה 23");
    admin = await addMember(org, owner.id, "admin", "r1123-admin");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value"));
  });

  it("RVW-133: a checked, released or never-sent closed request is no longer work; one that may exist at the provider still is", async () => {
    const c = await contact("דוגמה");
    const company = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, 'חברת דוגמה', $2) returning id", [org, owner.id])).id);
    const { pipelineId, stageId } = await asAdmin(async (q) => {
      const p = await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 and deleted_at is null order by position limit 1", [org]);
      const st = await one<{ id: string }>(q, "select id from public.stages where pipeline_id = $1 order by position limit 1", [p.id]);
      return { pipelineId: p.id, stageId: st.id };
    });
    const d = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, pipeline_id, stage_id, name, owner_id) values ($1, $2, $3, 'עסקה', $4) returning id", [org, pipelineId, stageId, owner.id])).id,
    );
    const untouched = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ u: boolean }>(q, "select app.sample_untouched($1, $2, $3, app.sample_row($1, $2, $3)) as u", [org, type, id])).u);
    const worked = (type: string, id: string) =>
      asAdmin(async (q) => (await one<{ w: boolean }>(q, "select app.import_record_worked($1, $2, $3, now() - interval '1 hour', null) as w", [org, type, id])).w);
    const set = (r: string, sql: string) => asAdmin((q) => q(`update app.invoice_issue_requests set ${sql} where id = $1`, [r]));
    const cases: [string, string, Record<string, unknown>][] = [
      ["contact", c, { kind: "contact", id: c }],
      ["deal", d, { kind: "deal", id: d }],
      ["company", company, { kind: "quote", id: randomUUID(), company_id: company }],
    ];
    for (const [type, id, source] of cases) {
      const r = await asAdmin(async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload) values ($1, gen_random_uuid(), $2, 'fake', $3::jsonb, '{}'::jsonb) returning id",
            [org, owner.id, JSON.stringify(source)],
          )
        ).id,
      );
      // pending: work
      expect(await untouched(type, id), type).toBe(false);
      expect(await worked(type, id), type).toBe(true);
      // unrecorded, may exist at the provider (listed as "check"): still work
      await set(r, "status = 'unrecorded', error_code = 'timeout'");
      expect(await untouched(type, id), type).toBe(false);
      expect(await worked(type, id), type).toBe(true);
      // checked at the provider: done
      await set(r, "error_code = 'checked'");
      expect(await untouched(type, id), type).toBe(true);
      expect(await worked(type, id), type).toBe(false);
      // closed after a try may have reached the provider: still work
      await set(r, "error_code = 'closed', provider_absent_at = null");
      expect(await untouched(type, id), type).toBe(false);
      expect(await worked(type, id), type).toBe(true);
      // closed before any try was claimed (nothing reached the provider): done
      await set(r, "provider_absent_at = now()");
      expect(await untouched(type, id), type).toBe(true);
      expect(await worked(type, id), type).toBe(false);
      // an unrecorded credit released by an owner or admin: done
      await set(r, "error_code = 'timeout', provider_absent_at = null, credit_released_at = now()");
      expect(await untouched(type, id), type).toBe(true);
      expect(await worked(type, id), type).toBe(false);
      // unrecorded with no code at all is still work (null is not "closed")
      await set(r, "error_code = null, credit_released_at = null");
      expect(await untouched(type, id), type).toBe(false);
      expect(await worked(type, id), type).toBe(true);
      await set(r, "status = 'failed'");
    }
  });

  it("RVW-134: a key whose request lost its requester is refused to another owner or admin, not answered", async () => {
    const leaving = await addMember(org, owner.id, "admin", "r1123-leaving");
    const c = await contact("החזר");
    const l = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, provider) values ($1, $2, 10000, current_date + 3, 'fake') returning id", [org, c])).id,
    );
    await asService((q) =>
      q("select public.payment_link_webhook('fake', $1)", [JSON.stringify({ event_id: `ev_${randomUUID()}`, provider_link_id: `fake_${l}`, status: "paid", paid_agorot: 10000, currency: "ILS", provider_payment_id: `fake_payment_${randomUUID().slice(0, 8)}` })]),
    );
    const payment = (await asAdmin((q) => one<{ p: string }>(q, "select payment_id as p from public.payment_links where id = $1", [l]))).p;
    const key = randomUUID();
    const begin = (u: U) =>
      asUser(u.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.payment_link_refund_begin($1, $2, $3, 1500, 'החזר') as r", [org, key, payment])).r);
    const first = await begin(leaving);
    expect(first.status).toBe("pending");
    // the requester answers their own key again
    expect((await begin(leaving)).request_id).toBe(first.request_id);
    // another admin with the same key is refused while the requester is there
    expect((await pgError(begin(admin))).code).toBe("22023");
    await asAdmin((q) => q("delete from auth.users where id = $1", [leaving.id]));
    expect((await asAdmin((q) => one<{ by: string | null }>(q, "select requested_by as by from app.payment_link_refund_requests where id = $1", [first.request_id]))).by).toBeNull();
    // and refused after the requester's account is gone (was: the request's state)
    const refused = await pgError(begin(admin));
    expect(refused.code).toBe("22023");
    expect(refused.message).toContain("the key belongs to another request");
    expect((await pgError(begin(owner))).code).toBe("22023");
  });
});
