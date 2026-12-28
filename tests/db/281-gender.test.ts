import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { templateVariantProblem } from "@/features/whatsapp/variants";

import cases from "../unit/fixtures/gender-variants.json";
import { addMember, asAdmin, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

/** HEB-01: the optional gender on leads and contacts, and the gender wordings of WhatsApp templates. */
describe("gender (HEB-01)", () => {
  let owner: { id: string };
  let member: { id: string };
  let org: string;

  beforeAll(async () => {
    owner = await createUser("gender-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "gender-member");
  });

  it("the SQL rule answers every fixture case like the TS rule", async () => {
    for (const c of cases as Array<{ text: string; problem: string | null }>) {
      const sql = await asAdmin(async (q) => (await q<{ p: string | null }>("select app.template_variant_problem($1) as p", [c.text])).rows[0].p);
      expect(sql, c.text).toBe(c.problem);
      expect(templateVariantProblem(c.text), c.text).toBe(c.problem);
    }
  });

  it("a person writes the gender of a lead and a contact; another value is refused", async () => {
    const lead = await insertLead(member.id, org, { gender: "female" });
    expect(await asUser(member.id, async (q) => (await q("select gender from public.leads where id = $1", [lead])).rows[0].gender)).toBe("female");
    await asUser(member.id, (q) => q("update public.leads set gender = 'unknown' where id = $1", [lead]));
    expect((await pgError(asUser(member.id, (q) => q("update public.leads set gender = 'other' where id = $1", [lead])))).code).toBe("23514");
    const contact = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, gender) values ($1, 'דנה', 'male') returning id", [org])).rows[0].id,
    );
    await asUser(member.id, (q) => q("update public.contacts set gender = null where id = $1", [contact]));
    expect(await asAdmin(async (q) => (await q("select gender from public.contacts where id = $1", [contact])).rows[0].gender)).toBeNull();
  });

  it("a merge may take the duplicate's gender (a merge pick)", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "שומר", gender: null });
    const dup = await insertLead(owner.id, org, { full_name: "כפול", gender: "female" });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, $4::jsonb)", [org, keep, dup, JSON.stringify({ gender: "merge" })]));
    expect(await asAdmin(async (q) => (await q("select gender from public.leads where id = $1", [keep])).rows[0].gender)).toBe("female");
    const cols = await asAdmin(async (q) => (await q<{ l: string[]; c: string[] }>("select app.merge_columns('lead') as l, app.merge_columns('contact') as c")).rows[0]);
    expect(cols.l).toContain("gender");
    expect(cols.c).toContain("gender");
  });

  it("conversion carries the gender to a new contact", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "רות לוי", gender: "female" });
    const result = await asUser(owner.id, async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1) as r", [lead])).rows[0].r);
    expect(await asAdmin(async (q) => (await q("select gender from public.contacts where id = $1", [result.contact_id])).rows[0].gender)).toBe("female");
  });

  it("a template with a gender block needs the neutral part, for every writer", async () => {
    const insert = (body: string) =>
      asUser(owner.id, (q) => q("insert into public.whatsapp_templates (organization_id, name, body) values ($1, $2, $3)", [org, `t-${body.length}-${Math.random()}`, body]));
    expect((await pgError(insert("{זכר: אתה | נקבה: את}"))).hint).toBe("whatsapp_template:neutral");
    expect((await pgError(insert("{זכר: אתה | נקבה: את | ניטרלי: אתם"))).hint).toBe("whatsapp_template:variant");
    await insert("שלום {שם פרטי}, {זכר: אתה מוזמן | נקבה: את מוזמנת | ניטרלי: הוזמנת}");
    const id = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.whatsapp_templates where organization_id = $1 and body like '%הוזמנת%'", [org])).rows[0].id);
    expect((await pgError(asUser(owner.id, (q) => q("update public.whatsapp_templates set body = '{נקבה: את}' where id = $1", [id])))).hint).toBe(
      "whatsapp_template:neutral",
    );
    // a server write is judged too
    expect((await pgError(asAdmin((q) => q("update public.whatsapp_templates set body = '{נקבה: את}' where id = $1", [id])))).hint).toBe("whatsapp_template:neutral");
    // a change of another column leaves a stored body alone
    await asUser(owner.id, (q) => q("update public.whatsapp_templates set name = 'מוזמנים' where id = $1", [id]));
  });

  it("the check is linear: a full 1,000-character body is judged fast, a longer one is refused by the length check (review M-1)", async () => {
    const block = "{זכר: א | נקבה: ב | ניטרלי: ג}";
    const full = block.repeat(Math.floor(1000 / block.length));
    expect([...full].length).toBeLessThanOrEqual(1000);
    let started = performance.now();
    await asUser(owner.id, (q) => q("insert into public.whatsapp_templates (organization_id, name, body) values ($1, 'ארוך', $2)", [org, full]));
    expect(performance.now() - started).toBeLessThan(100);
    // the worst shape for a walk: every character opens something
    started = performance.now();
    expect(await asAdmin(async (q) => (await q<{ p: string | null }>("select app.template_variant_problem($1) as p", ["{ ".repeat(500)])).rows[0].p)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
    started = performance.now();
    const refused = await pgError(asUser(owner.id, (q) => q("insert into public.whatsapp_templates (organization_id, name, body) values ($1, 'ארוך מדי', $2)", [org, block.repeat(1000)])));
    expect(refused.code).toBe("23514");
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("the seeded defaults hold no problem", async () => {
    const bodies = await asAdmin(async (q) => (await q<{ p: string | null }>("select app.template_variant_problem(body) as p from public.whatsapp_templates where organization_id = $1", [org])).rows);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.every((b) => b.p === null)).toBe(true);
  });
});
