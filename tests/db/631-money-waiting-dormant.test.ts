import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Row = { kind: "contact" | "company"; id: string; name: string | null; owner_id: string | null; last_purchase_on: string; value_agorot: number };
type Dormant = { count: number; amount: number | null; value: number; rows: Row[] } | null;

// MNY-01: the sixth group of "כסף שמחכה", dormant customers (RET-01's kept facts). Owners and admins only (null for anyone
// else); a company, or a contact without a company, counted once; amount = count x the average won deal (null below five);
// value = the customers' cumulative value; the owner filter reads the customer's owner; nothing of another business.
describe("money waiting: dormant customers (MNY-01, RET-01)", () => {
  let owner: U, admin: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let pipeline: string, wonStage: string;
  const ids: Record<string, string> = {};

  const money = (u: U, forOrg: string, ownerFilter: string | null = null) =>
    asUser(u.id, async (q) => (await q<{ r: { dormant: Dormant } | null }>("select public.report_money_waiting($1, $2) as r", [forOrg, ownerFilter])).rows[0].r);

  const contact = (forOrg: string, name: string, ownerId: string, companyId: string | null = null) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, company_id) values ($1, $2, $3, $4) returning id", [
          forOrg,
          name,
          ownerId,
          companyId,
        ])
      ).rows[0].id,
    );

  // a won deal of the contact (or company) closed `daysAgo` days ago
  const wonDeal = (forOrg: string, amount: number, daysAgo: number, link: { contact?: string; company?: string }, pipe = pipeline, stage = wonStage) =>
    asAdmin(async (q) => {
      const id = (
        await q<{ id: string }>(
          "insert into public.deals (organization_id, name, amount_agorot, pipeline_id, stage_id, contact_id, company_id) values ($1, 'זכייה', $2, $3, $4, $5, $6) returning id",
          [forOrg, amount, pipe, stage, link.contact ?? null, link.company ?? null],
        )
      ).rows[0].id;
      await q("update public.deals set closed_at = now() - make_interval(days => $2::int) where id = $1", [id, daysAgo]);
      return id;
    });

  beforeAll(async () => {
    owner = await createUser("owner");
    outsider = await createUser("outsider");
    org = await createOrg(owner.id);
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    admin = await addMember(org, owner.id, "admin", "admin");
    member = await addMember(org, owner.id, "member", "rep");

    await asAdmin(async (q) => {
      pipeline = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [org])).rows[0].id;
      wonStage = (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 and kind = 'won' limit 1", [pipeline])).rows[0].id;
    });

    // dormant: a contact without a company (two deals 8 months ago), a company (a deal 9 months ago) whose contact also bought
    ids.quiet = await contact(org, "רדום", owner.id);
    await wonDeal(org, 40000, 240, { contact: ids.quiet });
    await wonDeal(org, 10000, 245, { contact: ids.quiet });
    ids.company = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה רדומה', $2) returning id", [org, member.id])).rows[0].id,
    );
    ids.employee = await contact(org, "עובד בחברה", member.id, ids.company);
    await wonDeal(org, 30000, 270, { contact: ids.employee });
    // active (a month ago) and former (two years ago): not dormant
    ids.active = await contact(org, "פעיל", owner.id);
    await wonDeal(org, 5000, 30, { contact: ids.active });
    ids.former = await contact(org, "לשעבר", owner.id);
    await wonDeal(org, 5000, 730, { contact: ids.former });

    // the other business has a dormant customer of its own
    const other = await asAdmin(async (q) => {
      const p = (await q<{ id: string }>("select id from public.pipelines where organization_id = $1 and is_default", [otherOrg])).rows[0].id;
      const s = (await q<{ id: string }>("select id from public.stages where pipeline_id = $1 and kind = 'won' limit 1", [p])).rows[0].id;
      return { p, s };
    });
    ids.otherQuiet = await contact(otherOrg, "רדום אחר", outsider.id);
    await wonDeal(otherOrg, 99000, 240, { contact: ids.otherQuiet }, other.p, other.s);
  });

  it("owners and admins get the group: a company and a contact without a company, longest without a purchase first", async () => {
    for (const u of [owner, admin]) {
      const d = (await money(u, org))?.dormant;
      expect(d).not.toBeNull();
      expect(d!.rows.map((r) => [r.kind, r.id])).toEqual([
        ["company", ids.company],
        ["contact", ids.quiet],
      ]);
      expect(d!.count).toBe(2);
      expect(d!.value).toBe(80000);
      expect(d!.rows[1]).toMatchObject({ name: "רדום", owner_id: owner.id, value_agorot: 50000 });
      // fewer than five won deals in 90 days: no average, no amount
      expect(d!.amount).toBeNull();
    }
  });

  it("amount is the count times the average won deal once there are five", async () => {
    for (let i = 0; i < 5; i += 1) await wonDeal(org, 10000, 10, {});
    const r = await asUser(owner.id, async (q) =>
      (await q<{ r: { dormant: Dormant; estimate: { average: number | null } } }>("select public.report_money_waiting($1) as r", [org])).rows[0].r,
    );
    expect(r.estimate.average).not.toBeNull();
    expect(r.dormant!.amount).toBe(r.estimate.average! * 2);
  });

  it("the value is on the estimate's VAT basis (app.money_with_vat at the report's rate)", async () => {
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]));
    const r = await asUser(owner.id, async (q) =>
      (await q<{ r: { dormant: Dormant; vat: { mode: string; rate_bp: number | null } } }>("select public.report_money_waiting($1) as r", [org])).rows[0].r,
    );
    expect(r.vat.mode).toBe("included");
    const rate = r.vat.rate_bp!;
    const withVat = (a: number) => a + Math.round((a * rate) / 10000);
    expect(r.dormant!.rows.map((x) => x.value_agorot)).toEqual([withVat(30000), withVat(50000)]);
    expect(r.dormant!.value).toBe(withVat(30000) + withVat(50000));
    await asAdmin((q) => q("update public.org_document_settings set vat_status = null where organization_id = $1", [org]));
  });

  it("a contact whose company is in the recycle bin counts as company-less", async () => {
    const binned = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברה במחזור', $2) returning id", [org, owner.id])).rows[0].id,
    );
    const orphan = await contact(org, "עובד חברה שנמחקה", owner.id, binned);
    await wonDeal(org, 7000, 250, { contact: orphan });
    await asAdmin((q) => q("update public.companies set deleted_at = now() where id = $1", [binned]));
    const d = (await money(owner, org))?.dormant;
    expect(d!.rows.map((r) => r.id)).toContain(orphan);
    expect(d!.rows.map((r) => r.id)).not.toContain(binned);
    // out again so the later counts hold
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [orphan]));
  });

  it("the owner filter reads the customer's owner", async () => {
    const mine = (await money(owner, org, member.id))?.dormant;
    expect(mine!.rows.map((r) => r.id)).toEqual([ids.company]);
    expect(mine!.count).toBe(1);
  });

  it("a member gets null, and so does the helper", async () => {
    expect((await money(member, org))?.dormant).toBeNull();
    const direct = await asUser(member.id, async (q) => (await q<{ d: Dormant }>("select app.money_waiting_dormant($1, null, 100, null) as d", [org])).rows[0].d);
    expect(direct).toBeNull();
  });

  it("nothing of another business: an outsider gets null, and each owner sees only their own customers", async () => {
    const r = await money(outsider, org);
    expect(r === null || r.dormant === null).toBe(true);
    const direct = await asUser(outsider.id, async (q) => (await q<{ d: Dormant }>("select app.money_waiting_dormant($1, null, 100, null) as d", [org])).rows[0].d);
    expect(direct).toBeNull();
    const theirs = (await money(outsider, otherOrg))?.dormant;
    expect(theirs!.rows.map((x) => x.id)).toEqual([ids.otherQuiet]);
  });

  it("the helper is not callable by anon or service_role, and the report stays invoker with jit off", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ anon: boolean; service: boolean; auth: boolean; definer: boolean }>(
          `select has_function_privilege('anon', 'app.money_waiting_dormant(uuid, uuid, bigint, integer)', 'execute') as anon,
                  has_function_privilege('service_role', 'app.money_waiting_dormant(uuid, uuid, bigint, integer)', 'execute') as service,
                  has_function_privilege('authenticated', 'app.money_waiting_dormant(uuid, uuid, bigint, integer)', 'execute') as auth,
                  (select prosecdef from pg_proc where oid = 'public.report_money_waiting(uuid, uuid)'::regprocedure) as definer`,
        )
      ).rows[0],
    );
    expect(rows).toEqual({ anon: false, service: false, auth: true, definer: false });
    const cfg = await asAdmin(async (q) =>
      (await q<{ c: string[] }>("select proconfig as c from pg_proc where oid = 'public.report_money_waiting(uuid, uuid)'::regprocedure")).rows[0].c,
    );
    expect(cfg).toContain("jit=off");
  });
});
