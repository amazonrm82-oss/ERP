import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, defaultLeadStatus, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const submit = (token: string, payload: Record<string, unknown>) =>
  asService(async (q) => {
    const res = await q<{ result: { status: string; lead_id?: string; contact_id?: string } }>(
      "select public.intake_submit($1, 'form', $2, null, null, false) as result",
      [token, JSON.stringify(payload)],
    );
    return res.rows[0].result;
  });

// RET-04: a customer's referral link on a public web form, the leads it brings, and the CON-06 relation.
describe("referral links (RET-04)", () => {
  let owner: U, member: U, viewer: U, stranger: U;
  let org: string, otherOrg: string;
  let form: { id: string; token: string };
  let otherForm: { id: string; token: string };

  const keyOn = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('referral_links', $2::boolean) where organization_id = $1", [o, on]),
    );
  const contact = (name: string, o = org, who: { id: string } = owner) =>
    asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [o, name, who.id])).rows[0].id);
  const makeLink = (who: { id: string }, contactId: string, formId: string, o = org) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string; code: string; created_by: string }>(
          "insert into public.referral_links (organization_id, contact_id, form_id) values ($1, $2, $3) returning id, code, created_by",
          [o, contactId, formId],
        )
      ).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("ref-owner");
    stranger = await createUser("ref-stranger");
    org = await createOrg(owner.id, "עסק הפניות");
    otherOrg = await createOrg(stranger.id, "עסק אחר");
    member = await addMember(org, owner.id, "member", "ref-member");
    viewer = await addMember(org, owner.id, "viewer", "ref-viewer");
    form = (await asUser(owner.id, (q) => q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס חבר') returning id, token", [org]))).rows[0];
    otherForm = (await asUser(stranger.id, (q) => q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס אחר') returning id, token", [otherOrg]))).rows[0];
  });

  it("the key is basic and up (owner (967) ב); a link needs it", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; v: unknown }>("select key, features -> 'referral_links' as v from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: true, pro: true, business: true };
    for (const plan of plans) expect(plan.v, plan.key).toBe(expected[plan.key]);
    await keyOn(org, false);
    const c = await contact("בלי מפתח");
    expect((await pgError(makeLink(owner, c, form.id))).hint).toBe("feature:referral_links");
  });

  it("the server makes the code; one live link per contact; never another business's form; viewers and outsiders cannot", async () => {
    await keyOn(org, true);
    const c = await contact("לקוח", org, member);
    const link = await makeLink(member, c, form.id);
    expect(link.code).toMatch(/^[0-9a-f]{16}$/);
    expect(link.created_by).toBe(member.id);
    expect((await pgError(makeLink(member, c, form.id))).code).toBe("23505");
    const c2 = await contact("לקוח שני");
    expect((await pgError(makeLink(owner, c2, otherForm.id))).hint).toBe("referral_link:form");
    // a writer lists the active web forms; a viewer and an outsider get none (RVW-248, _review_1227_gates.sql)
    expect(await asUser(member.id, async (q) => (await q("select * from public.referral_forms($1)", [org])).rowCount)).toBe(1);
    expect(await asUser(viewer.id, async (q) => (await q("select * from public.referral_forms($1)", [org])).rowCount)).toBe(0);
    expect(await asUser(stranger.id, async (q) => (await q("select * from public.referral_forms($1)", [org])).rowCount)).toBe(0);
    expect((await pgError(makeLink(viewer, c2, form.id))).code).toBe("42501");
    expect((await pgError(makeLink(stranger, c2, form.id))).code).toBe("42501");
    expect(await asUser(stranger.id, (q) => count(q, "select 1 from public.referral_links where organization_id = $1", [org]))).toBe(0);
    // the code is the server's, never a person's
    expect((await pgError(asUser(owner.id, (q) => q("update public.referral_links set code = 'aaaaaaaaaaaaaaaa' where id = $1", [link.id])))).code).toBe("42501");
  });

  it("a lead from the form with the code is marked, a person's lead never; conversion adds the referral relation", async () => {
    await keyOn(org, true);
    const referrer = await contact("ממליץ");
    const link = await makeLink(owner, referrer, form.id);
    const res = await submit(form.token, { full_name: "חבר חדש", phone: "050-1112233", attribution: { utm_source: "referral", utm_id: link.code } });
    const leadId = res.lead_id ?? (await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and full_name = 'חבר חדש'", [org])).rows[0].id));
    expect(await asAdmin(async (q) => (await q<{ r: string | null }>("select referral_link_id as r from public.leads where id = $1", [leadId])).rows[0].r)).toBe(link.id);
    // a wrong code, another source, or a person's own insert never marks
    const wrong = await submit(form.token, { full_name: "קוד שגוי", phone: "050-1112234", attribution: { utm_source: "referral", utm_id: "0000000000000000" } });
    void wrong;
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'קוד שגוי' and referral_link_id is not null", [org]))).toBe(0);
    const status = await defaultLeadStatus(org);
    await asUser(owner.id, (q) =>
      q("insert into public.leads (organization_id, full_name, status_id, utm) values ($1, 'ליד ידני', $2, jsonb_build_object('utm_source', 'referral'))", [org, status]),
    );
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'ליד ידני' and referral_link_id is not null", [org]))).toBe(0);
    // the card counts it
    const summary = await asUser(owner.id, async (q) => (await q<{ s: Record<string, unknown> }>("select public.referral_link_summary($1, $2) as s", [org, referrer])).rows[0].s);
    expect(summary).toMatchObject({ allowed: true, link_id: link.id, code: link.code, leads: 1 });
    // conversion: the relation "referral" from the referrer to the new contact
    await asUser(owner.id, (q) => q("select public.convert_lead($1, false)", [leadId]));
    const newContact = await asAdmin(async (q) => (await q<{ c: string }>("select converted_contact_id as c from public.leads where id = $1", [leadId])).rows[0].c);
    expect(newContact).toBeTruthy();
    expect(
      await asAdmin((q) =>
        count(
          q,
          "select 1 from public.contact_relations r join public.contact_relation_types t on t.id = r.type_id and t.key = 'referral' where r.organization_id = $1 and r.contact_id = $2 and r.related_contact_id = $3",
          [org, referrer, newContact],
        ),
      ),
    ).toBe(1);
  });

  it("a revoked link marks nothing, stays revoked, and only its maker or an owner/admin revokes it", async () => {
    await keyOn(org, true);
    const referrer = await contact("ממליץ שני", org, member);
    const link = await makeLink(member, referrer, form.id);
    const other = await addMember(org, owner.id, "member", "ref-member2");
    expect(await asUser(other.id, async (q) => (await q("update public.referral_links set revoked_at = now() where id = $1", [link.id])).rowCount)).toBe(0);
    await asUser(member.id, (q) => q("update public.referral_links set revoked_at = now() where id = $1", [link.id]));
    const row = await asAdmin(async (q) => (await q<{ by: string }>("select revoked_by as by from public.referral_links where id = $1", [link.id])).rows[0]);
    expect(row.by).toBe(member.id);
    expect((await pgError(asUser(owner.id, (q) => q("update public.referral_links set revoked_at = null where id = $1", [link.id])))).hint).toBe("referral_link:revoked");
    await submit(form.token, { full_name: "אחרי ביטול", phone: "050-1112235", attribution: { utm_source: "referral", utm_id: link.code } });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'אחרי ביטול' and referral_link_id is not null", [org]))).toBe(0);
    // without the key nothing is marked either
    const live = await makeLink(owner, referrer, form.id);
    await keyOn(org, false);
    await submit(form.token, { full_name: "בלי מפתח", phone: "050-1112236", attribution: { utm_source: "referral", utm_id: live.code } });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'בלי מפתח' and referral_link_id is not null", [org]))).toBe(0);
  });

  it("with leads off the new contact is marked through its later utm update and gets the relation (review 1)", async () => {
    await keyOn(org, true);
    const org2 = await createOrg(owner.id, "עסק בלי לידים");
    await keyOn(org2, true);
    await asAdmin((q) => q("insert into public.org_modules (organization_id, leads_enabled) values ($1, false)", [org2]));
    const form2 = (await asUser(owner.id, (q) => q<{ id: string; token: string }>("insert into public.forms (organization_id, name) values ($1, 'טופס') returning id, token", [org2]))).rows[0];
    const referrer = await contact("ממליץ בלי לידים", org2);
    const link = await makeLink(owner, referrer, form2.id, org2);
    const res = await submit(form2.token, { full_name: "חבר בלי לידים", phone: "050-3332211", attribution: { utm_source: "referral", utm_id: link.code } });
    expect(res.contact_id).toBeTruthy();
    expect(await asAdmin(async (q) => (await q<{ r: string | null }>("select referral_link_id as r from public.contacts where id = $1", [res.contact_id])).rows[0].r)).toBe(link.id);
    expect(
      await asAdmin((q) =>
        count(q, "select 1 from public.contact_relations r join public.contact_relation_types t on t.id = r.type_id and t.key = 'referral' where r.contact_id = $1 and r.related_contact_id = $2", [referrer, res.contact_id]),
      ),
    ).toBe(1);
    // a later server update of an older contact's utm never marks it
    const older = await contact("ישן", org2);
    await asAdmin((q) => q("update public.contacts set created_at = now() - interval '1 day' where id = $1", [older]));
    await asService((q) => q("update public.contacts set utm = jsonb_build_object('utm_source', 'referral', 'extra', jsonb_build_object('utm_id', $2::text)) where id = $1", [older, link.code]));
    expect(await asAdmin(async (q) => (await q<{ r: string | null }>("select referral_link_id as r from public.contacts where id = $1", [older])).rows[0].r)).toBeNull();
  });

  it("intake_submit keeps utm in its leads insert (the insert mark reads it)", async () => {
    const src = await asAdmin(async (q) => (await q<{ s: string }>("select prosrc as s from pg_proc where oid = 'public.intake_submit'::regproc")).rows[0].s);
    expect(src).toMatch(/insert into public\.leads \([^)]*\butm\b[^)]*\)/);
  });

  it("the server's referral relation is not held back by CON-06's 50 a contact (review 2); a binned referrer marks nothing", async () => {
    await keyOn(org, true);
    const referrer = await contact("ממליץ עמוס");
    const type = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.contact_relation_types where organization_id = $1 and key = 'family'", [org])).rows[0].id);
    await asAdmin(async (q) => {
      for (let i = 0; i < 50; i++) {
        const other = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, `קרוב ${i}`, owner.id])).rows[0].id;
        await q("insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) values ($1, $2, $3, $4)", [org, referrer, other, type]);
      }
    });
    const link = await makeLink(owner, referrer, form.id);
    const res = await submit(form.token, { full_name: "חבר ה-51", phone: "050-4445566", attribution: { utm_source: "referral", utm_id: link.code } });
    const leadId = res.lead_id ?? (await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where full_name = 'חבר ה-51'")).rows[0].id));
    await asUser(owner.id, (q) => q("select public.convert_lead($1, false)", [leadId]));
    expect(await asAdmin((q) => count(q, "select 1 from public.contact_relations where organization_id = $1 and contact_id = $2", [org, referrer]))).toBe(51);
    // binned referrer: nothing is marked
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [referrer]));
    await submit(form.token, { full_name: "אחרי סל", phone: "050-4445567", attribution: { utm_source: "referral", utm_id: link.code } });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where full_name = 'אחרי סל' and referral_link_id is not null"))).toBe(0);
  });

  it("a merge moves the links to the kept contact", async () => {
    await keyOn(org, true);
    const keep = await contact("נשאר");
    const dup = await contact("כפול");
    const link = await makeLink(owner, dup, form.id);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await q<{ c: string; r: string | null }>("select contact_id as c, revoked_at as r from public.referral_links where id = $1", [link.id])).rows[0])).toMatchObject({ c: keep, r: null });
  });
});
