import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Item = { id: string; label: string; local_part: string | null };
type List = { items: Item[] };

/**
 * EML-07, the owner's answers of 28 December 2026 (migrations 021925, 021926):
 * (997) ב  a new lead from a shared inbox gets a lead source of its own inbox, "אימייל: <label>", made once by the server
 *          (app.shared_inboxes.source_id keeps it, so a rename keeps it; made again after a delete), through intake's path
 *          (app.intake_qr_source honours the transaction-local setting public.email_inbound sets around its intake calls);
 *          the leads- address keeps "אימייל".
 * (999) א  plan key `shared_inbox` in basic and up, as `email_inbound`; listed by public.plans_public.
 */
describe("shared inbox source and plans (EML-07, owner (997) ב, (999) א)", () => {
  let owner: U;
  let org: string;
  let otherOwner: U;
  let otherOrg: string;
  let seq = (process.pid % 100000) * 1000 + 300;
  const mid = () => `<sis${(seq += 1)}@mail.example>`;

  const inbound = (local: string, email: Record<string, unknown>, aligned = true) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, $3) as r", [local, JSON.stringify(email), aligned])).rows[0].r);
  const save = (who: U, o: string, id: string | null, label: string) =>
    asUser(who.id, async (q) => (await q<{ r: List }>("select public.shared_inbox_save($1, $2, $3, 'none', null) as r", [o, id, label])).rows[0].r);
  const existing = async (who: U, o: string, label: string) =>
    (await asUser(who.id, async (q) => (await q<{ r: List }>("select public.shared_inboxes_list($1) as r", [o])).rows[0].r)).items.find((i) => i.label === label) as Item;
  const inboxOf = async (who: U, o: string, label: string) => (await save(who, o, null, label)).items.find((i) => i.label === label) as Item;
  const leadOf = (o: string, email: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; source: string | null; last_source: string | null }>(
          `select l.id, s.name as source, ls.name as last_source from public.leads l
             left join public.lead_sources s on s.id = l.source_id left join public.lead_sources ls on ls.id = l.last_source_id
            where l.organization_id = $1 and l.email = $2`,
          [o, email],
        )
      ).rows[0],
    );
  const sources = (o: string, name: string) =>
    asAdmin(async (q) => (await q<{ id: string; kind: string }>("select id, kind from public.lead_sources where organization_id = $1 and name = $2", [o, name])).rows);
  const heldSource = (inbox: string) =>
    asAdmin(async (q) => (await q<{ s: string | null }>("select source_id as s from app.shared_inboxes where id = $1", [inbox])).rows[0].s);

  beforeAll(async () => {
    owner = await createUser("sis-owner");
    org = await createOrg(owner.id, "עסק מקורות התיבה");
    otherOwner = await createUser("sis-other");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
  });

  it("(999) א: the key is in basic, pro and business, not in personal or the free plan; the landing list names it", async () => {
    const plans = await asAdmin(async (q) =>
      (await q<{ key: string; f: boolean | null }>("select key, (features ->> 'shared_inbox')::boolean as f from public.plans order by key")).rows,
    );
    const by = Object.fromEntries(plans.map((p) => [p.key, p.f]));
    expect(by).toMatchObject({ personal: false, basic: true, pro: true, business: true });
    if ("free" in by) expect(by.free).toBe(false);
    const listed = await asAnon(async (q) => (await q<{ r: { key: string; features: string[] }[] }>("select public.plans_public() as r")).rows[0].r);
    for (const plan of listed) {
      expect(plan.features.includes("shared_inbox"), plan.key).toBe(["basic", "pro", "business"].includes(plan.key));
      if (plan.features.includes("shared_inbox")) expect(plan.features.indexOf("shared_inbox")).toBe(plan.features.indexOf("email_inbound") + 1);
    }
    // a business on a trial of the pro plan (createOrg) has it with no override
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.org_has_feature($1, 'shared_inbox') as r", [org])).rows[0].r)).toBe(true);
  });

  it("(997) ב: a new lead from an inbox takes the inbox's own source, made once; the email form keeps 'אימייל'", async () => {
    const info = await inboxOf(owner, org, "info");
    expect(await heldSource(info.id)).toBeNull();
    expect(await inbound(info.local_part as string, { id: mid(), from: { address: "a@cust.example", name: "לקוח" }, text: "שלום" })).toEqual({ status: "stored" });
    expect(await leadOf(org, "a@cust.example")).toMatchObject({ source: "אימייל: info", last_source: "אימייל: info" });
    const made = await sources(org, "אימייל: info");
    expect(made).toEqual([{ id: expect.any(String), kind: "shared_inbox" }]);
    expect(await heldSource(info.id)).toBe(made[0].id);
    // an unproven sender's new lead too (the path that undoes and repeats intake)
    expect(await inbound(info.local_part as string, { id: mid(), from: { address: "b@cust.example" }, text: "היי" }, false)).toEqual({ status: "stored" });
    expect((await leadOf(org, "b@cust.example")).source).toBe("אימייל: info");
    expect(await sources(org, "אימייל: info")).toHaveLength(1);
    // the server's email form (CAP-14's leads- address) still carries "אימייל"
    const form = await asAdmin(async (q) =>
      (await q<{ name: string }>("select s.name from public.forms f join public.lead_sources s on s.id = f.source_id where f.organization_id = $1 and f.kind = 'email'", [org])).rows[0],
    );
    expect(form.name).toBe("אימייל");
  });

  it("renaming the source or the inbox keeps it; deleting the source makes a new one by the inbox's current label", async () => {
    const info = await existing(owner, org, "info");
    const held = (await heldSource(info.id)) as string;
    await asUser(owner.id, (q) => q("update public.lead_sources set name = 'תיבת המידע' where organization_id = $1 and id = $2", [org, held]));
    await save(owner, org, info.id, "מידע");
    expect(await inbound(info.local_part as string, { id: mid(), from: { address: "c@cust.example" } })).toEqual({ status: "stored" });
    expect((await leadOf(org, "c@cust.example")).source).toBe("תיבת המידע");
    expect(await heldSource(info.id)).toBe(held);
    // the business deletes the source: the key is cleared, and the next email makes "אימייל: <label>" again
    await asAdmin((q) => q("update public.leads set source_id = null, last_source_id = null where organization_id = $1 and (source_id = $2 or last_source_id = $2)", [org, held]));
    await asUser(owner.id, (q) => q("delete from public.lead_sources where organization_id = $1 and id = $2", [org, held]));
    expect(await heldSource(info.id)).toBeNull();
    expect(await inbound(info.local_part as string, { id: mid(), from: { address: "d@cust.example" } })).toEqual({ status: "stored" });
    expect((await leadOf(org, "d@cust.example")).source).toBe("אימייל: מידע");
    expect(await heldSource(info.id)).toBe((await sources(org, "אימייל: מידע"))[0].id);
  });

  it("a source the business already named that way is used; a repeat inquiry to another inbox moves only the last source", async () => {
    const made = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.lead_sources (organization_id, name) values ($1, 'אימייל: שירות') returning id", [org])).rows[0].id,
    );
    const service = await inboxOf(owner, org, "שירות");
    const info = await existing(owner, org, "מידע");
    expect(await inbound(info.local_part as string, { id: mid(), from: { address: "r@cust.example" }, text: "ראשון" })).toEqual({ status: "stored" });
    expect(await inbound(service.local_part as string, { id: mid(), from: { address: "r@cust.example" }, text: "עוד" })).toEqual({ status: "stored" });
    expect(await heldSource(service.id)).toBe(made);
    // first touch stays (the first inbox's source), the last source is the service inbox's
    expect(await leadOf(org, "r@cust.example")).toMatchObject({ source: "אימייל: מידע", last_source: "אימייל: שירות" });
  });

  it("with leads off, the contact intake makes takes the inbox's source", async () => {
    const boss = await createUser("sis-leads-off");
    const o = await createOrg(boss.id, "עסק בלי לידים");
    await asAdmin((q) => q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false)", [o]));
    const box = await inboxOf(boss, o, "info");
    expect(await inbound(box.local_part as string, { id: mid(), from: { address: "c1@cust.example" } })).toEqual({ status: "stored" });
    const contact = await asAdmin(async (q) =>
      (
        await q<{ source: string | null }>(
          "select s.name as source from public.contacts c left join public.lead_sources s on s.id = c.source_id where c.organization_id = $1 and c.email = 'c1@cust.example'",
          [o],
        )
      ).rows[0],
    );
    expect(contact.source).toBe("אימייל: info");
  });

  it("the setting lives only around the intake calls, and intake honours only a source an inbox of the same business holds", async () => {
    const box = await inboxOf(otherOwner, otherOrg, "info");
    const left = await asService(async (q) => {
      await q("select public.email_inbound('fake', $1, $2, true)", [box.local_part, JSON.stringify({ id: mid(), from: { address: "s1@cust.example" } })]);
      return (await q<{ v: string | null }>("select current_setting('app.shared_inbox_source', true) as v")).rows[0].v;
    });
    expect(left ?? "").toBe("");
    const theirs = (await heldSource(box.id)) as string;
    expect(theirs).toBeTruthy();
    const token = await asAdmin(async (q) => (await q<{ t: string }>("select app.email_intake_form($1) as t", [org])).rows[0].t);
    const plain = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.lead_sources (organization_id, name) values ($1, 'סתם מקור') returning id", [org])).rows[0].id);
    for (const [forged, email] of [
      [theirs, "f1@cust.example"],
      [plain, "f2@cust.example"],
      ["not-a-uuid", "f3@cust.example"],
    ]) {
      await asService(async (q) => {
        await q("select set_config('app.shared_inbox_source', $1, true)", [forged]);
        await q("select public.intake_submit($1, 'email', $2, null, 'email-inbound', false)", [token, JSON.stringify({ email })]);
      });
      expect((await leadOf(org, email)).source, email).toBe("אימייל");
    }
  });

  it("the helper is not callable from the API, and the inbox's source key has a full index", async () => {
    const grants = await asAdmin(async (q) =>
      (
        await q<{ role: string }>(
          `select r.rolname as role from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join pg_roles r
            where n.nspname = 'app' and p.proname = 'shared_inbox_lead_source'
              and r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.oid, p.oid, 'execute')`,
        )
      ).rows,
    );
    expect(grants).toEqual([]);
    expect((await pgError(asUser(owner.id, (q) => q("select app.shared_inbox_lead_source($1, 'x')", [org])))).code).toBe("42501");
    const fk = await asAdmin(async (q) =>
      (await q<{ valid: boolean }>("select convalidated as valid from pg_constraint where conname = 'shared_inboxes_source_fk'")).rows[0],
    );
    expect(fk.valid).toBe(true);
  });
});
