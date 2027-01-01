import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const grantKeys = (org: string, keys: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [org, JSON.stringify(keys)]),
  );

/**
 * FSM-02 (migrations service_calls, service_calls_work): the seeded types and their guard, the plan key, the links a
 * person may make (customer, source, asset, ticket, type, technician), completed_at, the technician's status-only path,
 * the privacy erasure, the merge and the sample / import work rules.
 */
describe("service calls (FSM-02)", () => {
  let owner: U, member: U, viewer: U, tech: U, outsider: U;
  let org: string;
  let contact: string, deal: string, ticket: string, asset: string, typeId: string;

  const insertCall = (who: U, values: Record<string, unknown>) =>
    asUser(who.id, async (q) => {
      const keys = Object.keys(values);
      const sql = `insert into public.service_calls (organization_id${keys.map((k) => `, ${k}`).join("")}) values ($1${keys.map((_, i) => `, $${i + 2}`).join("")}) returning id`;
      return (await q<{ id: string }>(sql, [org, ...Object.values(values)])).rows[0].id;
    });

  beforeAll(async () => {
    owner = await createUser("fsc-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "fsc-member");
    viewer = await addMember(org, owner.id, "viewer", "fsc-viewer");
    tech = await addMember(org, owner.id, "member", "fsc-tech");
    outsider = await createUser("fsc-outsider");
    await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"tickets\": true, \"field_service\": true}' where organization_id = $1", [org]);
      contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'משה', $2) returning id", [org, member.id])).rows[0].id;
      const stage = (await q<{ id: string; pipeline_id: string }>("select s.id, s.pipeline_id from public.stages s join public.pipelines p on p.id = s.pipeline_id where p.organization_id = $1 and s.kind = 'open' order by s.position limit 1", [org])).rows[0];
      deal = (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'התקנה', $2, $3, $4, $5) returning id", [org, stage.pipeline_id, stage.id, member.id, contact])).rows[0].id;
      ticket = (await q<{ id: string }>("insert into public.tickets (organization_id, subject, owner_id, contact_id) values ($1, 'מזגן מטפטף', $2, $3) returning id", [org, member.id, contact])).rows[0].id;
      asset = (await q<{ id: string }>("insert into public.assets (organization_id, name, contact_id) values ($1, 'מזגן', $2) returning id", [org, contact])).rows[0].id;
      typeId = (await q<{ id: string }>("select id from public.service_call_types where organization_id = $1 order by position limit 1", [org])).rows[0].id;
    });
  });

  it("four types are seeded; a type in use is never removed, only switched off; a switched-off type cannot be picked", async () => {
    const names = await asUser(member.id, async (q) => (await q<{ name: string }>("select name from public.service_call_types where organization_id = $1 order by position", [org])).rows.map((r) => r.name));
    expect(names).toEqual(["התקנה", "תיקון", "טיפול תקופתי", "בדיקה"]);
    const spare = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.service_call_types (organization_id, name) values ($1, 'חירום') returning id", [org])).rows[0].id);
    await insertCall(member, { contact_id: contact, type_id: typeId });
    expect(await pgError(asUser(owner.id, (q) => q("delete from public.service_call_types where id = $1", [typeId])))).toMatchObject({ hint: "service_call_type:in_use" });
    await asUser(owner.id, (q) => q("update public.service_call_types set is_active = false where id = $1", [spare]));
    expect(await pgError(insertCall(member, { contact_id: contact, type_id: spare }))).toMatchObject({ hint: "service_call:type" });
    expect((await asUser(owner.id, (q) => q("delete from public.service_call_types where id = $1", [spare]))).rowCount).toBe(1);
  });

  it("a write needs the key; reading and removing do not", async () => {
    const id = await insertCall(member, { contact_id: contact });
    await grantKeys(org, { field_service: false });
    expect(await pgError(insertCall(member, { contact_id: contact }))).toMatchObject({ hint: "feature:field_service" });
    expect(await pgError(asUser(member.id, (q) => q("update public.service_calls set status = 'scheduled' where id = $1", [id])))).toMatchObject({ hint: "feature:field_service" });
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.service_calls where id = $1", [id]))).toBe(1);
    expect((await asUser(member.id, (q) => q("delete from public.service_calls where id = $1", [id]))).rowCount).toBe(1);
    await grantKeys(org, { field_service: true });
  });

  it("opened from a ticket, a deal or by hand; the links a person makes are checked", async () => {
    const fromTicket = await insertCall(member, { contact_id: contact, ticket_id: ticket, source: "ticket", asset_id: asset });
    const fromDeal = await insertCall(member, { contact_id: contact, deal_id: deal, source: "deal" });
    const sources = await asAdmin(async (q) => (await q<{ id: string; source: string }>("select id, source from public.service_calls where id = any($1)", [[fromTicket, fromDeal]])).rows);
    expect(Object.fromEntries(sources.map((r) => [r.id, r.source]))).toEqual({ [fromTicket]: "ticket", [fromDeal]: "deal" });
    expect(await pgError(insertCall(member, { contact_id: contact, source: "ticket" }))).toMatchObject({ hint: "service_call:source" });
    expect(await pgError(insertCall(member, { deal_id: deal }))).toMatchObject({ hint: "service_call:customer" });
    expect(await pgError(insertCall(member, { contact_id: contact, technician_id: viewer.id }))).toMatchObject({ hint: "service_call:technician" });
    expect(await pgError(insertCall(member, { contact_id: contact, window_start: "2027-01-02T10:00:00Z", window_end: "2027-01-02T09:00:00Z" }))).toMatchObject({ code: "23514" });
    // the source never changes after the call is opened
    await asUser(member.id, (q) => q("update public.service_calls set status = 'scheduled' where id = $1", [fromTicket]));
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select source as s from public.service_calls where id = $1", [fromTicket])).rows[0].s)).toBe("ticket");
    // a binned ticket cannot be linked
    await asAdmin((q) => q("update public.tickets set deleted_at = now() where id = $1", [ticket]));
    expect(await pgError(insertCall(member, { contact_id: contact, ticket_id: ticket }))).toMatchObject({ hint: "service_call:link" });
    await asAdmin((q) => q("update public.tickets set deleted_at = null where id = $1", [ticket]));
    // another business cannot write into this one
    expect((await pgError(asUser(outsider.id, (q) => q("insert into public.service_calls (organization_id, contact_id) values ($1, $2)", [org, contact]))))).toMatchObject({ code: "42501" });
  });

  it("completed_at follows the status; the technician reads the call and moves its status only", async () => {
    const id = await insertCall(member, { contact_id: contact, technician_id: tech.id });
    await asUser(member.id, (q) => q("update public.service_calls set status = 'done' where id = $1", [id]));
    const done = await asAdmin(async (q) => (await q<{ c: string | null }>("select completed_at as c from public.service_calls where id = $1", [id])).rows[0].c);
    expect(done).not.toBeNull();
    await asUser(member.id, (q) => q("update public.service_calls set status = 'in_progress' where id = $1", [id]));
    expect(await asAdmin(async (q) => (await q<{ c: string | null }>("select completed_at as c from public.service_calls where id = $1", [id])).rows[0].c)).toBeNull();
    // with 'own' visibility the technician does not read the contact, yet reads the call
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    expect(await asUser(tech.id, (q) => count(q, "select 1 from public.contacts where id = $1", [contact]))).toBe(0);
    expect(await asUser(tech.id, (q) => count(q, "select 1 from public.service_calls where id = $1", [id]))).toBe(1);
    expect((await asUser(tech.id, (q) => q("update public.service_calls set status = 'done' where id = $1", [id]))).rowCount).toBe(1);
    expect(await pgError(asUser(tech.id, (q) => q("update public.service_calls set technician_id = null where id = $1", [id])))).toMatchObject({ hint: "service_call:technician_status" });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("a purge keeps the former contact; its erasure empties the description and erases the history", async () => {
    const victim = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'יוסי', $2) returning id", [org, member.id])).rows[0].id);
    const id = await insertCall(member, { contact_id: victim, description: "יוסי, רחוב הרצל 1" });
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [victim]);
      await q("delete from public.contacts where id = $1", [victim]);
    });
    expect(await asAdmin(async (q) => (await q<{ f: string }>("select former_contact_id as f from public.service_calls where id = $1", [id])).rows[0].f)).toBe(victim);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, victim]));
    expect(await asAdmin(async (q) => (await q<{ d: string | null }>("select description as d from public.service_calls where id = $1", [id])).rows[0].d)).toBeNull();
    const history = await asAdmin((q) => q<{ changes: unknown }>("select changes from public.audit_log where entity_type = 'service_calls' and entity_id = $1", [id]));
    expect(history.rows.length).toBeGreaterThan(0);
    for (const h of history.rows) expect(h.changes).toEqual({ erased: true });
  });

  it("a merge moves the duplicate's calls; a call is work for sample data and for undoing an import", async () => {
    const [keep, dup] = await asAdmin(async (q) => [
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [org, member.id])).rows[0].id,
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה כפול', $2) returning id", [org, member.id])).rows[0].id,
    ]);
    const id = await insertCall(member, { contact_id: dup });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await q<{ c: string }>("select contact_id as c from public.service_calls where id = $1", [id])).rows[0].c)).toBe(keep);
    const c = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לדוגמה', $2) returning id", [org, member.id])).rows[0].id);
    await insertCall(member, { contact_id: c });
    expect(await asAdmin(async (q) => (await q<{ u: boolean }>("select app.sample_untouched($1, 'contact', $2, app.sample_row($1, 'contact', $2)) as u", [org, c])).rows[0].u)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ w: boolean }>("select app.import_record_worked($1, 'contact', $2, now(), null) as w", [org, c])).rows[0].w)).toBe(true);
  });
});
