import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Backlog item 16 (_custom_role_narrowing.sql): the PRM-03 / PRM-04 follow-ups. A custom role only narrows; these paths
 * judged only the built-in role until now: the response-target managers, unique clashes, the consent card, contact
 * relations, consents, notes and files with edit = none, mentions and followers, the stored formula and roll-up readers,
 * and REC-12 shares on a merge and on sample removal. Owners and admins are never narrowed.
 */
describe("custom roles narrow the remaining paths (PRM-03 follow-ups)", () => {
  let owner: U, admin: U, manager: U, m1: U, m2: U;
  let org: string;
  let teamT: string;
  let status: string;

  async function makeRole(name: string, base: string, scopes: unknown, denied: string[] = []): Promise<string> {
    return asUser(owner.id, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, $2, $3, $4, $5) returning id",
        [org, `${name} ${Math.random().toString(36).slice(2, 8)}`, base, JSON.stringify(scopes), denied],
      )).rows[0].id);
  }
  const assign = (user: U, role: string | null) => asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));
  const lead = (ownerId: string, extra: Record<string, unknown> = {}) =>
    insertLead(owner.id, org, { full_name: "ליד", owner_id: ownerId, team_id: teamT, ...extra });
  const notices = (user: U, type: string) =>
    asAdmin(async (q) => Number((await q<{ n: string }>("select count(*) as n from public.notifications where organization_id = $1 and user_id = $2 and type = $3", [org, user.id, type])).rows[0].n));

  beforeAll(async () => {
    owner = await createUser("nr-owner");
    org = await createOrg(owner.id, "עסק צמצום");
    admin = await addMember(org, owner.id, "admin", "nr-admin");
    manager = await addMember(org, owner.id, "manager", "nr-manager");
    m1 = await addMember(org, owner.id, "member", "nr-m1");
    m2 = await addMember(org, owner.id, "member", "nr-m2");
    status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"granular_permissions\": true, \"record_sharing\": true}' where organization_id = $1", [org]);
      teamT = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'T') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false), ($1, $2, $5, false)", [org, teamT, manager.id, m1.id, m2.id]);
    });
  });

  it("notes and files: edit = none on the record's type stops a person's entry and upload; server entries and admins pass", async () => {
    const mine = await lead(m1.id);
    const note = (user: U, id: string) => asUser(user.id, (q) => q("insert into public.activities (organization_id, lead_id, type, body) values ($1, $2, 'note', 'הערה')", [org, id]));
    const call = (user: U, id: string) => asUser(user.id, (q) => q("insert into public.activities (organization_id, lead_id, type, body) values ($1, $2, 'call', 'שיחה')", [org, id]));
    const file = (user: U, id: string) =>
      asUser(user.id, (q) => q("insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 1)", [org, id]));
    await note(m1, mine);
    await file(m1, mine);
    const noEdit = await makeRole("בלי עריכת לידים", "member", { lead: { edit: "none" } });
    await assign(m1, noEdit);
    expect((await pgError(note(m1, mine))).code).toBe("42501");
    expect((await pgError(call(m1, mine))).code).toBe("42501");
    expect((await pgError(file(m1, mine))).code).toBe("42501");
    // a contact is another type: still open
    const contact = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'א', $2) returning id", [org, m1.id])).rows[0].id);
    await asUser(m1.id, (q) => q("insert into public.activities (organization_id, contact_id, type, body) values ($1, $2, 'note', 'הערה')", [org, contact]));
    // edit = own does not stop a note: like the base rule, whoever reads a colleague's lead may note on it; only "none" does
    const own = await makeRole("עריכת שלו", "member", { lead: { edit: "own" } });
    await assign(m1, own);
    await note(m1, mine);
    const theirs = await lead(m2.id);
    await note(m1, theirs);
    await file(m1, theirs);
    // an entry naming two records is refused when ANY named record's type has edit "none" (the read rule asks every one)
    const noContact = await makeRole("בלי עריכת אנשי קשר", "member", { contact: { edit: "none" } });
    await assign(m1, noContact);
    await note(m1, mine);
    expect((await pgError(asUser(m1.id, (q) => q("insert into public.activities (organization_id, lead_id, contact_id, type, body) values ($1, $2, $3, 'note', 'שתיים')", [org, mine, contact])))).code).toBe("42501");
    await assign(m1, null);
    await asUser(m1.id, (q) => q("insert into public.activities (organization_id, lead_id, contact_id, type, body) values ($1, $2, $3, 'note', 'שתיים')", [org, mine, contact]));
    // no named record, or a caller with no custom role: nothing to stop
    expect((await asUser(m1.id, (q) => q<{ n: boolean }>("select app.my_subjects_edit_none($1, $2, $3, null, null) as n", [org, mine, contact]))).rows[0].n).toBe(false);
    // owners and admins are never narrowed: an admin-based role only takes keys away
    const adminRole = await makeRole("מנהל בלי ייצוא", "admin", {}, ["export"]);
    await assign(admin, adminRole);
    await note(admin, theirs);
    await file(admin, theirs);
    await note(owner, theirs);
    await assign(admin, null);
  });

  it("consents and contact relations follow the record's edit scope", async () => {
    const mine = await lead(m1.id, { phone: "052-1234567" });
    const consent = () =>
      asUser(m1.id, (q) => q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'granted', 'manual', 'בשיחה')", [org, mine]));
    const c1 = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'ראשון', $2) returning id", [org, m1.id])).rows[0].id);
    const c2 = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'שני', $2) returning id", [org, m1.id])).rows[0].id);
    const c3 = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'שלישי', $2) returning id", [org, m1.id])).rows[0].id);
    const relate = (a: string, b: string) =>
      asUser(m1.id, (q) => q("insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id) select $1, $2, $3, t.id from public.contact_relation_types t where t.organization_id = $1 and t.key = 'spouse'", [org, a, b]));
    await relate(c1, c2);

    const role = await makeRole("בלי עריכה", "member", { lead: { edit: "none" }, contact: { edit: "none" } });
    await assign(m1, role);
    expect((await pgError(consent())).code).toBe("42501");
    expect((await pgError(relate(c1, c3))).code).toBe("42501");
    // the relation stays readable, but is not removed
    expect((await asUser(m1.id, (q) => q("select 1 from public.contact_relations where organization_id = $1 and contact_id = $2", [org, c1]))).rowCount).toBe(1);
    expect((await asUser(m1.id, (q) => q("delete from public.contact_relations where organization_id = $1 and contact_id = $2", [org, c1]))).rowCount).toBe(0);
    await assign(m1, null);
    await consent();
    await relate(c1, c3);
    expect((await asUser(m1.id, (q) => q("delete from public.contact_relations where organization_id = $1 and contact_id = $2", [org, c1]))).rowCount).toBe(2);
  });

  it("the consent card and unique clashes say nothing about a record the role hides", async () => {
    const theirs = await lead(m2.id, { phone: "052-7654321" });
    const blocks = (user: U, id: string) =>
      asUser(user.id, async (q) => (await q("select * from public.consent_record_blocks($1, 'lead', $2)", [org, id])).rowCount);
    await asAdmin((q) => q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'withdrawn', 'manual', 'ביקש')", [org, theirs]));
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', 'k-546-narrowing-key-0123456789') on conflict (key) do nothing"));
    const seen = await blocks(m1, theirs);

    await asAdmin((q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, is_unique, is_active) values ($1, 'lead', 'ext', 'מזהה', 'text', true, true)", [org]));
    const first = await lead(m2.id, { custom_fields: JSON.stringify({ ext: "A-1" }) });
    // a public form's lead keeps a taken value unrecorded (FLD-07): the clash
    const unrecorded = (ownerId: string, name: string) =>
      asAdmin(async (q) => {
        await q(`do $$ begin perform set_config('app.intake', 'on', true);
                 insert into public.leads (organization_id, status_id, full_name, owner_id, team_id, custom_fields)
                 values ('${org}', '${status}', '${name}', '${ownerId}', '${teamT}', '{"ext": "A-1"}'::jsonb); end $$`);
        return (await q<{ id: string }>("select id from public.leads where organization_id = $1 and full_name = $2", [org, name])).rows[0].id;
      });
    const second = await unrecorded(m1.id, "כפול-שלי");
    const third = await unrecorded(m2.id, "כפול-שלו");
    const clashes = (user: U, ids: string[]) =>
      asUser(user.id, async (q) => (await q<{ record_id: string; other_id: string | null }>("select record_id, other_id from public.custom_unique_clashes($1, 'lead', $2)", [org, ids])).rows);
    expect(await clashes(m1, [second])).toEqual([{ record_id: second, other_id: first }]);
    expect(await clashes(m1, [third])).toEqual([{ record_id: third, other_id: first }]);

    const own = await makeRole("רואה שלו", "member", { lead: { view: "own" } });
    await assign(m1, own);
    expect(await blocks(m1, theirs)).toBe(0);
    // the record is shown, the clashing one is not named
    expect(await clashes(m1, [second])).toEqual([{ record_id: second, other_id: null }]);
    expect(await clashes(m1, [third])).toEqual([]);
    await assign(m1, null);
    expect(await blocks(m1, theirs)).toBe(seen);
    // the owner sees all of it
    expect(await clashes(owner, [third])).toEqual([{ record_id: third, other_id: first }]);
  });

  it("mentions and followers leave out a person whose role hides the record", async () => {
    const mine = await lead(m1.id);
    const mention = `@[נועה](user:${m2.id})`;
    const note = (body: string) => asUser(m1.id, (q) => q("insert into public.activities (organization_id, lead_id, type, body) values ($1, $2, 'note', $3)", [org, mine, body]));
    const candidates = async () => (await asUser(m1.id, (q) => q<{ user_id: string }>("select user_id from public.mention_candidates($1, 'lead', $2)", [org, mine]))).rows.map((r) => r.user_id);
    await asUser(m2.id, (q) => q("insert into public.record_followers (organization_id, lead_id) values ($1, $2)", [org, mine]));
    expect(await candidates()).toContain(m2.id);
    const before = await notices(m2, "mention");
    await note(`שלום ${mention}`);
    expect(await notices(m2, "mention")).toBe(before + 1);
    let follows = await notices(m2, "follow");
    await asUser(m1.id, (q) => q("insert into public.activities (organization_id, lead_id, type, body) values ($1, $2, 'call', 'שיחה')", [org, mine]));
    expect(await notices(m2, "follow")).toBe(follows + 1);

    const own = await makeRole("רואה שלו", "member", { lead: { view: "own" } });
    await assign(m2, own);
    expect(await candidates()).not.toContain(m2.id);
    expect((await pgError(note(`שוב ${mention}`))).hint).toBe("mention:forbidden");
    follows = await notices(m2, "follow");
    await asUser(m1.id, (q) => q("insert into public.activities (organization_id, lead_id, type, body) values ($1, $2, 'call', 'שיחה')", [org, mine]));
    const other = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and id <> $2 and kind = 'open' order by position limit 1", [org, status])).rows[0].id);
    await asUser(m1.id, (q) => q("update public.leads set status_id = $2 where id = $1", [mine, other]));
    expect(await notices(m2, "follow")).toBe(follows);
    // the caller's own role: no candidates for a record it hides
    await assign(m2, null);
    await assign(m1, own);
    const theirs = await lead(m2.id);
    expect((await asUser(m1.id, (q) => q("select user_id from public.mention_candidates($1, 'lead', $2)", [org, theirs]))).rowCount).toBe(0);
    await assign(m1, null);
    // the change tells an unnarrowed follower again
    follows = await notices(m2, "follow");
    await asUser(m1.id, (q) => q("update public.leads set status_id = $2 where id = $1", [mine, status]));
    expect(await notices(m2, "follow")).toBe(follows + 1);
  });

  it("the response-target managers leave out a manager whose role hides the lead", async () => {
    const managers = async (ownerId: string) => (await asAdmin((q) => q<{ user_id: string }>("select user_id from app.response_managers($1, $2, $3)", [org, teamT, ownerId]))).rows.map((r) => r.user_id).sort();
    expect(await managers(m2.id)).toEqual([manager.id]);
    const own = await makeRole("מנהל שלו", "manager", { lead: { view: "own" } });
    await assign(manager, own);
    expect(await managers(m2.id)).toEqual([owner.id, admin.id].sort());
    await assign(manager, null);
  });

  it("the stored formula and roll-up readers follow the role (a roll-up needs every counted type in full)", async () => {
    const theirs = await lead(m2.id);
    const person = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, team_id) values ($1, 'רול', $2, $3) returning id", [org, m2.id, teamT])).rows[0].id);
    const readable = (user: U) => asUser(user.id, async (q) => (await q<{ r: boolean }>("select app.stored_record_readable($1, 'lead', $2) as r", [org, theirs])).rows[0].r);
    await asAdmin(async (q) => {
      for (const [type, col, id, n] of [["lead", "lead_id", theirs, 3], ["contact", "contact_id", person, 5]] as const) {
        await q("insert into public.computed_field_states (organization_id, object_type) values ($1, $2) on conflict (organization_id, object_type) do nothing", [org, type]);
        await q(
          `insert into public.stored_rollup_values (organization_id, object_type, ${col}, fields, generation)
           select $1, $2, $3, $4::jsonb, s.generation from public.computed_field_states s where s.organization_id = $1 and s.object_type = $2`,
          [org, type, id, JSON.stringify({ n })],
        );
      }
    });
    const rollup = (user: U) =>
      asUser(user.id, async (q) => ({
        lead: (await q("select 1 from public.stored_rollup_values where organization_id = $1 and object_type = 'lead'", [org])).rowCount,
        contact: (await q("select 1 from public.stored_rollup_values where organization_id = $1 and object_type = 'contact'", [org])).rowCount,
        leadValue: (await q<{ v: unknown }>("select app.stored_rollup_of($1, 'lead', $2) as v", [org, theirs])).rows[0].v,
        contactValue: (await q<{ v: unknown }>("select app.stored_rollup_of($1, 'contact', $2) as v", [org, person])).rows[0].v,
      }));
    const all = { lead: 1, contact: 1, leadValue: { n: 3 }, contactValue: { n: 5 } };
    expect(await readable(m1)).toBe(true);
    expect(await rollup(m1)).toEqual(all);
    const as = async (scopes: unknown) => {
      await assign(m1, await makeRole("גלגול", "member", scopes));
      return rollup(m1);
    };
    // the holder's own type hidden in part: its roll-ups (and the record, for the formula reader) hidden
    expect(await as({ lead: { view: "own" } })).toEqual({ ...all, lead: 0, leadValue: null });
    expect(await readable(m1)).toBe(false);
    // tasks limited: every holder counts open tasks, so none is shown
    expect(await as({ task: { view: "own" } })).toEqual({ lead: 0, contact: 0, leadValue: null, contactValue: null });
    // deals limited: a contact's roll-ups count deals (hidden), a lead's count only tasks (kept)
    expect(await as({ deal: { view: "own" } })).toEqual({ ...all, contact: 0, contactValue: null });
    // a company limit reaches neither
    expect(await as({ company: { view: "own" } })).toEqual(all);
    await assign(m1, null);
    expect(await rollup(admin)).toEqual(all);

    // no custom role, only a PRM-04 pipeline rule at level none: deals are hidden in part, so the roll-ups that count deals
    // (a contact's, a company's) are hidden and a lead's (tasks only) is kept
    const company = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.companies (organization_id, name, owner_id) values ($1, 'חברת רול', $2) returning id", [org, m2.id])).rows[0].id);
    await asAdmin(async (q) => {
      await q("insert into public.computed_field_states (organization_id, object_type) values ($1, 'company') on conflict (organization_id, object_type) do nothing", [org]);
      await q(
        `insert into public.stored_rollup_values (organization_id, object_type, company_id, fields, generation)
         select $1, 'company', $2, '{"n": 7}'::jsonb, s.generation from public.computed_field_states s where s.organization_id = $1 and s.object_type = 'company'`,
        [org, company],
      );
    });
    const companyValue = (user: U) =>
      asUser(user.id, async (q) => (await q<{ v: unknown }>("select app.stored_rollup_of($1, 'company', $2) as v", [org, company])).rows[0].v);
    expect(await companyValue(m1)).toEqual({ n: 7 });
    const closed = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.pipelines (organization_id, name, position) values ($1, 'סגור לגלגול', 9) returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("insert into public.pipeline_access (organization_id, pipeline_id, level, subject_kind, user_id) values ($1, $2, 'edit', 'user', $3)", [org, closed, m2.id]));
    expect((await asUser(m1.id, (q) => q<{ n: boolean }>("select app.my_role_limited() as n"))).rows[0].n).toBe(false);
    expect(await rollup(m1)).toEqual({ ...all, contact: 0, contactValue: null });
    expect(await companyValue(m1)).toBeNull();
    // the member the rule names sees the pipeline: nothing hidden
    expect(await companyValue(m2)).toEqual({ n: 7 });
    expect(await rollup(admin)).toEqual(all);
    // the source list follows the roll-up catalogue (app.computed_rollups / app.computed_rollup_values)
    const sources = await asAdmin(async (q) =>
      (await q<{ t: string; s: string[] }>("select t, app.my_rollup_source_types(t) as s from unnest(array['lead', 'contact', 'company', 'deal']) t")).rows);
    expect(Object.fromEntries(sources.map((r) => [r.t, [...r.s].sort()]))).toEqual({
      lead: ["task"], contact: ["deal", "task"], company: ["contact", "deal", "task"], deal: ["contact", "task"],
    });
  });

  it("REC-12: shares follow a merge to the kept record when allowed, and keep a sample record", async () => {
    const keep = await lead(manager.id);
    const dup = await lead(manager.id);
    const share = (record: string, user: U, level = "view") =>
      asAdmin((q) => q("insert into public.record_shares (organization_id, lead_id, user_id, level) values ($1, $2, $3, $4)", [org, record, user.id, level]));
    await share(dup, m1);
    await share(dup, m2, "edit");
    const own = await makeRole("רואה שלו", "member", { lead: { view: "own" } });
    await assign(m1, own);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    const shares = await asAdmin(async (q) => (await q<{ user_id: string; level: string }>("select user_id, level from public.record_shares where organization_id = $1 and lead_id = $2", [org, keep])).rows);
    // m2's share moved (same level); m1's role hides the kept lead, so theirs went with the duplicate
    expect(shares).toEqual([{ user_id: m2.id, level: "edit" }]);
    expect((await asAdmin((q) => q("select 1 from public.record_shares where organization_id = $1 and user_id = $2", [org, m1.id]))).rowCount).toBe(0);
    await assign(m1, null);

    // sample data: a shared record is real work
    const sample = await lead(manager.id);
    const untouched = () =>
      asAdmin(async (q) => (await q<{ u: boolean }>("select app.sample_untouched($1, 'lead', $2, app.sample_row($1, 'lead', $2)) as u", [org, sample])).rows[0].u);
    expect(await untouched()).toBe(true);
    await share(sample, m2);
    expect(await untouched()).toBe(false);
  });
});
