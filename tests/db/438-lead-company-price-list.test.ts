import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Entry = { changes: Record<string, unknown>; actor_id: string | null };

/**
 * Owner (594) ג, (595) ב (migration lead_company_price_list): a lead's company name that names a company with a price
 * list is set only by owners, admins and catalog editors (the public form and imports pass and are logged); a contact's
 * further company with a price list likewise; conversion links freely (test 437).
 */
describe("a lead's company and a contact's further company with a price list (owner 594 ג, 595 ב)", () => {
  let owner: U, admin: U, manager: U, member: U, editor: U;
  let org: string;
  let list: string, listed: string, plain: string, plain2: string, team: string;
  // an older company of the member, inserted by the server (a person's insert is always dated now; created_at never changes)
  const olderCompany = (name: string) =>
    asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id, team_id, created_at) values ($1, $2, $3, $4, '2000-01-01') returning id", [org, name, member.id, team])).id);
  const LISTED = "חברת מחירון";

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const one = async <T extends object>(q: Query, sql: string, params: unknown[]) => (await q<T>(sql, params)).rows[0];
  const LEAD_HINT = "lead:company_price_list";
  const CONTACT_HINT = "contact:company_price_list";
  const logOf = (lead: string) =>
    asAdmin(async (q) => (await q<Entry>("select changes, actor_id from public.audit_log where entity_type = 'leads' and entity_id = $1 and action = 'company_price_list'", [lead])).rows);
  const setName = (u: U, lead: string, name: string | null) => run(u, (q) => q("update public.leads set company_name = $2 where id = $1", [lead, name]));

  beforeAll(async () => {
    owner = await createUser("lcpl-owner");
    org = await createOrg(owner.id, "עסק מחירוני לידים");
    admin = await addMember(org, owner.id, "admin", "lcpl-admin");
    manager = await addMember(org, owner.id, "manager", "lcpl-manager");
    member = await addMember(org, owner.id, "member", "lcpl-member");
    editor = await addMember(org, owner.id, "member", "lcpl-editor");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ price_lists: true, granular_permissions: true, prefill_links: true })]);
      await q("insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}')", [org, editor.id]);
      team = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, member.id]);
    });
    list = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.price_lists (organization_id, name) values ($1, 'מחירון') returning id", [org])).id);
    listed = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, $2, $3) returning id", [org, LISTED, list])).id);
    plain = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה רגילה') returning id", [org])).id);
    plain2 = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה רגילה שנייה') returning id", [org])).id);
  });

  it("a rep cannot set, change or clear a lead's company that has a list; editors, admins and owners may", async () => {
    expect((await pgError(insertLead(member.id, org, { company_name: LISTED }))).hint).toBe(LEAD_HINT);
    // the same match as convert_lead: case and spaces folded
    expect((await pgError(insertLead(member.id, org, { company_name: `  ${LISTED}  ` }))).hint).toBe(LEAD_HINT);
    const mine = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    expect((await pgError(setName(member, mine, LISTED))).hint).toBe(LEAD_HINT);
    // a lead an admin put on the listed company: the rep can neither move nor clear it, but edits the rest
    const held = await insertLead(admin.id, org, { company_name: LISTED, owner_id: member.id });
    expect((await pgError(setName(member, held, "חברה רגילה"))).hint).toBe(LEAD_HINT);
    expect((await pgError(setName(member, held, null))).hint).toBe(LEAD_HINT);
    await run(member, (q) => q("update public.leads set full_name = 'שם חדש' where id = $1", [held]));
    // a company without a list stays open, and a person's own write is not logged
    await setName(member, mine, "חברה רגילה שנייה");
    for (const u of [owner, admin, editor]) {
      const id = await insertLead(u.id, org, { company_name: LISTED });
      await setName(u, id, null);
      await setName(u, id, LISTED);
      expect(await logOf(id)).toEqual([]);
    }
    // a binned company does not count, as in convert_lead
    await asAdmin((q) => q("update public.companies set deleted_at = now() where id = $1", [listed]));
    await insertLead(member.id, org, { company_name: LISTED });
    await asAdmin((q) => q("update public.companies set deleted_at = null where id = $1", [listed]));
  });

  it("the public form (no session) and an import pass and are logged; a privacy erasure reaches the log", async () => {
    const formLead = await asAdmin(async (q) => {
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 order by position limit 1", [org])).id;
      return (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, company_name) values ($1, $2, 'מהטופס', $3) returning id", [org, status, LISTED])).id;
    });
    expect(await logOf(formLead)).toEqual([{ changes: { source: "form", company_id: listed }, actor_id: null }]);

    const job = await run(manager, async (q) =>
      (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows) values ($1, 'lead', 'leads.csv', 'create', 1) returning id", [org])).id,
    );
    const imported = await insertLead(manager.id, org, { company_name: LISTED, import_job_id: job });
    expect(await logOf(imported)).toEqual([{ changes: { source: "import", company_id: listed }, actor_id: manager.id }]);

    // the log is the lead's own audit entry: the erasure of the purged lead empties it
    await run(owner, async (q) => {
      await q("update public.leads set deleted_at = now() where id = $1", [formLead]);
      await q("delete from public.leads where id = $1", [formLead]);
      await q("select public.audit_erase_record($1, 'leads', $2)", [org, formLead]);
    });
    const left = await asAdmin(async (q) => (await q<{ changes: Record<string, unknown> }>("select changes from public.audit_log where entity_id = $1 and action = 'company_price_list'", [formLead])).rows);
    expect(left).toEqual([{ changes: { erased: true } }]);
  });

  it("a lead merge pick of the company name to or from a listed company needs the right", async () => {
    const keep = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    const dup = await insertLead(admin.id, org, { company_name: LISTED, owner_id: member.id });
    const merge = (u: U) => run(u, (q) => q("select public.merge_records($1, 'lead', $2, $3, $4)", [org, keep, dup, JSON.stringify({ company_name: "merge" })]));
    expect((await pgError(merge(manager))).hint).toBe(LEAD_HINT);
    await merge(admin);
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select company_name as n from public.leads where id = $1", [keep])).n)).toBe(LISTED);
  });

  it("a contact's further company with a list is linked and removed only with the right; the server's upkeep passes", async () => {
    const contact = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id) values ($1, 'איש', $2) returning id", [org, plain])).id);
    const linkTo = (u: U, company: string) =>
      run(u, (q) => q("insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, contact, company]));
    const unlink = (u: U, company: string) =>
      run(u, (q) => q("delete from public.contact_companies where contact_id = $1 and company_id = $2", [contact, company]));
    const linked = (company: string) =>
      asAdmin(async (q) => (await q("select 1 from public.contact_companies where contact_id = $1 and company_id = $2", [contact, company])).rowCount);

    expect((await pgError(linkTo(member, listed))).hint).toBe(CONTACT_HINT);
    await linkTo(member, plain2);
    await unlink(member, plain2);
    await linkTo(admin, listed);
    expect(await linked(listed)).toBe(1);
    expect((await pgError(unlink(member, listed))).hint).toBe(CONTACT_HINT);
    // the rep changes the PRIMARY company between two unlisted ones while the listed further link stays: the server's
    // primary-row upkeep (contacts_company_links) passes
    await run(member, (q) => q("update public.contacts set company_id = $2 where id = $1", [contact, plain2]));
    expect(await linked(plain2)).toBe(1);
    expect(await linked(listed)).toBe(1);
    await unlink(admin, listed);
    expect(await linked(listed)).toBe(0);
    await linkTo(owner, listed);
    // a catalog editor links and unlinks on a contact of their own
    const own = await run(editor, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'של העורך') returning id", [org])).id);
    await run(editor, (q) => q("insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, own, listed]));
    await run(editor, (q) => q("delete from public.contact_companies where contact_id = $1 and company_id = $2", [own, listed]));
    // a server write (the purge of the contact) removes every link
    await run(owner, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [contact]);
      await q("delete from public.contacts where id = $1", [contact]);
    });
    expect(await linked(listed)).toBe(0);
  });
  it("a no-session update and an update-mode import are logged; non-members get a plain refusal (review of 021424)", async () => {
    const lead = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    // a public path without a session changes the name: logged as the form
    await asAdmin((q) => q("update public.leads set company_name = $2 where id = $1", [lead, LISTED]));
    expect(await logOf(lead)).toEqual([{ changes: { source: "form", company_id: listed }, actor_id: null }]);
    // an update-mode import of the manager (no catalog right) writes it and is logged as the import
    const other = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    const job = await run(manager, async (q) =>
      (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows) values ($1, 'lead', 'leads.csv', 'update', 1) returning id", [org])).id,
    );
    await run(manager, async (q) => {
      await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-import": job })]);
      await q("update public.leads set company_name = $2 where id = $1", [other, LISTED]);
    });
    expect(await logOf(other)).toEqual([{ changes: { source: "import", company_id: listed }, actor_id: manager.id }]);
    // without the header the same manager is refused
    expect((await pgError(setName(manager, other, "חברה רגילה"))).hint).toBe(LEAD_HINT);
    // a non-member gets the plain refusal, no hint
    const outsider = await createUser("lcpl-outsider");
    await createOrg(outsider.id, "עסק זר");
    const status = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 order by position limit 1", [org])).id);
    const leadRefusal = await pgError(run(outsider, (q) => q("insert into public.leads (organization_id, status_id, full_name, company_name) values ($1, $2, 'זר', $3)", [org, status, LISTED])));
    expect(leadRefusal.code).toBe("42501");
    expect(leadRefusal.hint).toBeFalsy();
    expect(await run(outsider, async (q) => (await q("update public.leads set company_name = 'אחר' where id = $1", [other])).rowCount)).toBe(0);
    const contact = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש זר') returning id", [org])).id);
    const linkRefusal = await pgError(run(outsider, (q) => q("insert into public.contact_companies (organization_id, contact_id, company_id) values ($1, $2, $3)", [org, contact, listed])));
    expect(linkRefusal.code).toBe("42501");
    expect(linkRefusal.hint).toBeFalsy();
  });

  it("a prefill link writes a listed company name only for a maker who may set it (review of 021424)", async () => {
    const form = await run(admin, async (q) =>
      (await one<{ id: string }>(q, "insert into public.prefill_forms (organization_id, name, record_type, title, fields) values ($1, 'חברה', 'lead', 'שם החברה', '{company_name}') returning id", [org])).id,
    );
    const submit = (token: string, name: string) =>
      asService(async (q) => (await one<{ r: { status?: string; skipped?: string[] } }>(q, "select public.prefill_public_submit($1, null, $2) as r", [token, JSON.stringify({ company_name: name })])).r);
    const nameOf = (lead: string) => asAdmin(async (q) => (await one<{ n: string | null }>(q, "select company_name as n from public.leads where id = $1", [lead])).n);
    // the member's own link: the listed name is skipped like a read-only field
    const lead = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    const token = await run(member, async (q) => (await one<{ t: string }>(q, "select public.prefill_link_create($1, $2, 'lead', $3) as t", [org, form, lead])).t);
    const answer = await submit(token, LISTED);
    expect(answer.status).toBe("saved");
    expect(answer.skipped?.length).toBe(1);
    expect(await nameOf(lead)).toBe("חברה רגילה");
    // an admin's link: written, and logged as the form
    const second = await insertLead(member.id, org, { company_name: "חברה רגילה" });
    const adminToken = await run(admin, async (q) => (await one<{ t: string }>(q, "select public.prefill_link_create($1, $2, 'lead', $3) as t", [org, form, second])).t);
    expect((await submit(adminToken, LISTED)).skipped).toEqual([]);
    expect(await nameOf(second)).toBe(LISTED);
    expect(await logOf(second)).toEqual([{ changes: { source: "form", company_id: listed }, actor_id: null }]);
  });

  it("a rep cannot move which company a name matches; a newer twin stays free (review and delta review of 021424)", async () => {
    const HINT = "company:price_list_name";
    const mine = (name: string) =>
      run(member, async (q) => (await one<{ id: string; created_at: string }>(q, "insert into public.companies (organization_id, name, created_at) values ($1, $2, '2000-01-01') returning id, created_at", [org, name])));
    const older = olderCompany;
    const listedNamed = (name: string) =>
      run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, $2, $3) returning id", [org, name, list])).id);
    const rename = (u: U, id: string, name: string) => run(u, (q) => q("update public.companies set name = $2 where id = $1", [id, name]));
    const bin = (u: U, id: string) => run(u, (q) => q("update public.companies set deleted_at = now() where id = $1", [id]));
    const restore = (u: U, id: string) => run(u, (q) => q("update public.companies set deleted_at = null where id = $1", [id]));

    // a backdated twin of the listed company is not older: the lead's name still matches the listed one
    const twin = await mine(LISTED);
    expect(new Date(twin.created_at).getFullYear()).toBeGreaterThan(2020);
    expect((await pgError(insertLead(member.id, org, { company_name: LISTED }))).hint).toBe(LEAD_HINT);
    // the newer twin is not the match: renaming it away, and a manager's bin of another one, pass
    await rename(member, twin.id, "התאומה");
    const twin2 = await mine(LISTED);
    await bin(manager, twin2.id);
    // renaming a newer unlisted company to the listed one's name does not move the match either
    const own = await mine("חברה שלי");
    await rename(member, own.id, LISTED);
    await rename(member, own.id, "חברה שלי בשם חדש");

    // an older unlisted "אקמה" and a newer listed one: a lead's "אקמה" matches the unlisted one
    const acmeOld = await older("אקמה");
    await listedNamed("אקמה");
    // renaming or binning the older one would hand the name to the listed company: refused
    expect((await pgError(rename(member, acmeOld, "אקמה ישנה"))).hint).toBe(HINT);
    expect((await pgError(bin(manager, acmeOld))).hint).toBe(HINT);
    // an admin bins it; restoring it would move the match back from the listed company: refused for the manager
    await bin(admin, acmeOld);
    expect((await pgError(restore(manager, acmeOld))).hint).toBe(HINT);
    await restore(admin, acmeOld);
    // an older company renamed to a listed company's name would take the match from it: refused
    const elder = await older("זמנית");
    await listedNamed("בטא");
    expect((await pgError(rename(member, elder, "בטא"))).hint).toBe(HINT);
    // renaming a listed company the rep owns: refused (its own list)
    const ownListed = await mine("חברה שלי עם מחירון");
    await run(owner, (q) => q("update public.companies set price_list_id = $2 where id = $1", [ownListed.id, list]));
    expect((await pgError(rename(member, ownListed.id, "שם חדש"))).hint).toBe(HINT);
    // a catalog editor and an admin may
    await rename(editor, ownListed.id, "חברה שלי עם מחירון 2");
    await rename(admin, acmeOld, "אקמה ישנה");
  });

  it("a company merge is judged by the same rule: the delete and a name pick (delta review of 021424)", async () => {
    const HINT = "company:price_list_name";
    const memberCompany = async (name: string, backdate: boolean) =>
      backdate ? olderCompany(name) : run(member, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, $2) returning id", [org, name])).id);
    // the member's company (so the team manager may merge it), given a list by the owner
    const listedNamed = async (name: string) => {
      const id = await memberCompany(name, false);
      await run(owner, (q) => q("update public.companies set price_list_id = $2 where id = $1", [id, list]));
      return id;
    };
    const merge =(u: U, keep: string, dup: string, picks: Record<string, string> = {}) =>
      run(u, (q) => q("select public.merge_records($1, 'company', $2, $3, $4)", [org, keep, dup, JSON.stringify(picks)]));
    const nameOf = (id: string) => asAdmin(async (q) => (await one<{ n: string }>(q, "select name as n from public.companies where id = $1", [id])).n);

    // the delete: merging away an older unlisted "דלתא" would hand a lead's "דלתא" to the newer listed one
    const deltaOld = await memberCompany("דלתא", true);
    const deltaListed = await listedNamed("דלתא");
    await insertLead(member.id, org, { company_name: "דלתא" });
    expect((await pgError(merge(manager, deltaListed, deltaOld))).hint).toBe(HINT);
    // a listed duplicate (no contacts) is not merged away without the right either
    const plainKeep = await memberCompany("אפסילון", false);
    const listedDup = await listedNamed("אפסילון כפולה");
    expect((await pgError(merge(manager, plainKeep, listedDup))).hint).toBe(HINT);
    // an admin may
    await merge(admin, deltaListed, deltaOld);

    // the name pick: an older unlisted company taking a listed company's name would become the match
    await listedNamed("גמא");
    const keep = await memberCompany("קיימת", true);
    const dup = await memberCompany("גמא", false);
    expect((await pgError(merge(manager, keep, dup, { name: "merge" }))).hint).toBe(HINT);
    // without the pick the newer duplicate was never the match: the manager may
    await merge(manager, keep, dup);
    expect(await nameOf(keep)).toBe("קיימת");
  });

  it("undoing an import that made a newer same-named company passes for a manager (delta review of 021424)", async () => {
    const job = await run(manager, async (q) =>
      (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows) values ($1, 'company', 'companies.csv', 'create', 1) returning id", [org])).id,
    );
    const made = await run(manager, async (q) =>
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, import_job_id) values ($1, $2, $3) returning id", [org, LISTED, job])).id,
    );
    await asAdmin((q) => q("update public.import_jobs set status = 'done' where id = $1", [job]));
    await run(manager, (q) => q("select public.undo_import($1, $2)", [org, job]));
    const binned = await asAdmin(async (q) => (await one<{ d: string | null }>(q, "select deleted_at as d from public.companies where id = $1", [made])).d);
    expect(binned).not.toBeNull();
  });

  it("a prefill link from one listed company name to another is skipped for a maker without the right (delta review of 021424)", async () => {
    const SECOND = "מחירון שני";
    await run(owner, (q) => q("insert into public.companies (organization_id, name, price_list_id) values ($1, $2, $3)", [org, SECOND, list]));
    const form = await run(admin, async (q) =>
      (await one<{ id: string }>(q, "insert into public.prefill_forms (organization_id, name, record_type, title, fields) values ($1, 'חברה 2', 'lead', 'שם החברה', '{company_name}') returning id", [org])).id,
    );
    const lead = await insertLead(admin.id, org, { company_name: LISTED, owner_id: member.id });
    const token = await run(member, async (q) => (await one<{ t: string }>(q, "select public.prefill_link_create($1, $2, 'lead', $3) as t", [org, form, lead])).t);
    const answer = await asService(async (q) =>
      (await one<{ r: { status?: string; skipped?: string[] } }>(q, "select public.prefill_public_submit($1, null, $2) as r", [token, JSON.stringify({ company_name: SECOND })])).r,
    );
    expect(answer.status).toBe("saved");
    expect(answer.skipped?.length).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select company_name as n from public.leads where id = $1", [lead])).n)).toBe(LISTED);
  });

  it("a trailing space, listed renames and bins, merges of a listed kept company, non-members (second delta review of 021424)", async () => {
    const HINT = "company:price_list_name";
    const serverCompany = (name: string, created: string) =>
      asAdmin(async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id, team_id, created_at) values ($1, $2, $3, $4, $5) returning id", [org, name, member.id, team, created])).id);
    const memberListed = async (name: string) => {
      const id = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, $2) returning id", [org, name])).id);
      await run(owner, (q) => q("update public.companies set price_list_id = $2 where id = $1", [id, list]));
      return id;
    };
    const rename = (u: U, id: string, name: string) => run(u, (q) => q("update public.companies set name = $2 where id = $1", [id, name]));
    const bin = (u: U, id: string) => run(u, (q) => q("update public.companies set deleted_at = now() where id = $1", [id]));
    const restore = (u: U, id: string) => run(u, (q) => q("update public.companies set deleted_at = null where id = $1", [id]));

    // a trailing space is a change: an older unlisted "אומגה" renamed to "אומגה " hands a lead's "אומגה" to the listed one
    const omegaOld = await serverCompany("אומגה", "2000-01-01");
    await memberListed("אומגה");
    expect((await pgError(rename(member, omegaOld, "אומגה "))).hint).toBe(HINT);
    // and back: an older "סיגמא " (no lead matches it) renamed to "סיגמא" takes the match from the listed one
    const sigmaSpaced = await serverCompany("סיגמא ", "2000-01-01");
    await memberListed("סיגמא");
    expect((await pgError(rename(member, sigmaSpaced, "סיגמא"))).hint).toBe(HINT);
    // a listed company of the rep's renamed by a trailing space: refused (its own list)
    const ownListed = await memberListed("קאפה");
    expect((await pgError(rename(member, ownListed, "קאפה "))).hint).toBe(HINT);
    // a manager bins or restores a listed company: refused; an admin may
    expect((await pgError(bin(manager, ownListed))).hint).toBe(HINT);
    await bin(admin, ownListed);
    expect((await pgError(restore(manager, ownListed))).hint).toBe(HINT);
    await restore(admin, ownListed);

    // a merge name pick that renames a LISTED kept company: refused for the manager
    const keepListed = await memberListed("לאמבדה");
    const dup = await run(member, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'לאמבדה שנייה') returning id", [org])).id);
    expect((await pgError(run(manager, (q) => q("select public.merge_records($1, 'company', $2, $3, $4)", [org, keepListed, dup, JSON.stringify({ name: "merge" })])))).hint).toBe(HINT);

    // a non-member learns nothing from app.company_name_match_moves
    const outsider = await createUser("lcpl-moves-outsider");
    await createOrg(outsider.id, "עסק זר 2");
    const moves = await run(outsider, async (q) =>
      (await one<{ m: boolean }>(q, "select app.company_name_match_moves($1, array[$2], jsonb_build_array(jsonb_build_object('id', $3::uuid, 'live', false))) as m", [org, LISTED, listed])).m,
    );
    expect(moves).toBe(false);
    // the same question from a member is answered
    expect(await run(member, async (q) =>
      (await one<{ m: boolean }>(q, "select app.company_name_match_moves($1, array[$2], jsonb_build_array(jsonb_build_object('id', $3::uuid, 'live', false))) as m", [org, LISTED, listed])).m,
    )).toBe(true);
  });

  it("undoing an import whose company is the oldest of a name later listed is refused without the right (accepted, fails safe)", async () => {
    const job = await run(manager, async (q) =>
      (await one<{ id: string }>(q, "insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode, total_rows) values ($1, 'company', 'companies.csv', 'create', 1) returning id", [org])).id,
    );
    await run(manager, (q) => q("insert into public.companies (organization_id, name, import_job_id) values ($1, 'זטא', $2)", [org, job]));
    await asAdmin((q) => q("update public.import_jobs set status = 'done' where id = $1", [job]));
    // a listed "זטא" made later: binning the imported (oldest) one would hand the name to it
    const later = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, price_list_id) values ($1, 'זטא', $2) returning id", [org, list])).id);
    expect(later).toBeTruthy();
    expect((await pgError(run(manager, (q) => q("select public.undo_import($1, $2)", [org, job])))).hint).toBe("company:price_list_name");
    // with the catalog right the same manager undoes it
    await asAdmin((q) => q("insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{edit_catalog}')", [org, manager.id]));
    try {
      await run(manager, (q) => q("select public.undo_import($1, $2)", [org, job]));
    } finally {
      await asAdmin((q) => q("delete from public.member_permissions where organization_id = $1 and user_id = $2", [org, manager.id]));
    }
  });
});
