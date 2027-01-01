import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * FLD-13 (wave 6, reduced form; owner (1147) ב): custom objects - a type the business defines, fields through the
 * custom-field machinery (field_definitions.object_type 'custom:<type id>'), and records linked to a contact and/or a deal.
 * Plan key `custom_objects` (pro and business, the owner's pricing of 13 October 2026) and the quota `max_custom_objects`
 * (0/0/3/20) on the number of types; app.plan_key_defaults keeps the fallback false.
 * Migrations 20261006022120_custom_objects, 20261006022121_custom_objects_validate.
 */
describe("custom objects (FLD-13)", () => {
  let owner: U;
  let admin: U;
  let member: U;
  let other: U;
  let viewer: U;
  let org: string;
  let otherOwner: U;
  let otherOrg: string;

  const on = (o: string) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_objects\": true}' where organization_id = $1", [o]),
    );
  const off = (o: string) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_objects\": false}' where organization_id = $1", [o]),
    );
  const newType = (who: U, o: string, singular: string, plural: string) =>
    asUser(who.id, async (q) =>
      (await q<{ id: string }>("insert into public.custom_object_types (organization_id, name_singular, name_plural, icon) values ($1, $2, $3, 'home') returning id", [o, singular, plural])).rows[0].id,
    );
  const newField = (who: U, o: string, type: string, key: string, fieldType: string, extra: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string; custom_object_type_id: string }>(
          `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, is_unique, default_value)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, custom_object_type_id`,
          [o, `custom:${type}`, key, `שדה ${key}`, fieldType, JSON.stringify(extra.options ?? []), extra.is_unique ?? false, extra.default_value === undefined ? null : JSON.stringify(extra.default_value)],
        )
      ).rows[0],
    );
  const newContact = (who: U, o: string, name: string) =>
    asUser(who.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [o, name])).rows[0].id);
  const newRecord = (who: U, o: string, type: string, title: string, extra: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) =>
      (
        await q<{ id: string; custom_fields: Record<string, unknown>; owner_id: string }>(
          `insert into public.custom_object_records (organization_id, object_type_id, title, custom_fields, contact_id, deal_id)
           values ($1, $2, $3, $4, $5, $6) returning id, custom_fields, owner_id`,
          [o, type, title, JSON.stringify(extra.custom_fields ?? {}), extra.contact_id ?? null, extra.deal_id ?? null],
        )
      ).rows[0],
    );
  const visible = (who: U, o: string) =>
    asUser(who.id, async (q) =>
      (await q<{ title: string }>("select title from public.custom_object_records where organization_id = $1 order by title", [o])).rows.map((r) => r.title),
    );

  let property: string;

  beforeAll(async () => {
    owner = await createUser("co-owner");
    org = await createOrg(owner.id, "עסק האובייקטים");
    admin = await addMember(org, owner.id, "admin", "co-admin");
    member = await addMember(org, owner.id, "member", "co-member");
    other = await addMember(org, owner.id, "member", "co-other");
    viewer = await addMember(org, owner.id, "viewer", "co-viewer");
    otherOwner = await createUser("co-outsider");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
  });

  it("the key is the pricing's (pro and business) with the fallback off; without it a type cannot be added", async () => {
    const plans = await asAdmin(async (q) =>
      (await q<{ key: string; f: unknown; m: unknown }>("select key, features -> 'custom_objects' as f, limits -> 'max_custom_objects' as m from public.plans where key in ('personal', 'basic', 'pro', 'business') order by key")).rows,
    );
    expect(Object.fromEntries(plans.map((p) => [p.key, [p.f, p.m]]))).toEqual({
      basic: [false, 0], business: [true, 20], personal: [false, 0], pro: [true, 3],
    });
    expect(await asAdmin(async (q) => (await q<{ f: unknown }>("select app.plan_key_defaults() -> 'features' -> 'custom_objects' as f")).rows[0].f)).toBe(false);
    await off(org);
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.org_has_feature($1, 'custom_objects') as r", [org])).rows[0].r)).toBe(false);
    expect((await pgError(newType(owner, org, "נכס", "נכסים"))).hint).toBe("feature:custom_objects");
  });

  it("owners and admins define types (up to the plan's quota); members and viewers cannot; switching off needs no key; a used type stays", async () => {
    await on(org);
    property = await newType(owner, org, "נכס", "נכסים");
    const course = await newType(admin, org, "קורס", "קורסים");
    expect((await pgError(newType(member, org, "רכב", "רכבים"))).code).toBe("42501");
    expect((await pgError(newType(viewer, org, "רכב", "רכבים"))).code).toBe("42501");
    // another business sees nothing and writes nothing
    expect(await asUser(otherOwner.id, async (q) => (await q("select id from public.custom_object_types where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await pgError(newType(otherOwner, org, "רכב", "רכבים"))).code).toBe("42501");
    // a closed icon list
    expect((await pgError(asUser(owner.id, (q) => q("update public.custom_object_types set icon = 'rocket' where id = $1", [course])))).code).toBe("23514");
    // the cap: the plan's quota (a new business is a pro trial: 3), then a business override of 5
    await newType(owner, org, "סוג 3", "סוגים 3");
    expect((await pgError(newType(owner, org, "עוד", "עודים"))).hint).toBe("limit:max_custom_objects");
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_custom_objects\": 5}' where organization_id = $1", [org]));
    await newType(owner, org, "סוג 4", "סוגים 4");
    await newType(owner, org, "סוג 5", "סוגים 5");
    expect((await pgError(newType(owner, org, "עוד", "עודים"))).hint).toBe("limit:max_custom_objects");
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides - 'max_custom_objects' where organization_id = $1", [org]));
    // switching one off without the key is allowed; renaming is not
    await off(org);
    await asUser(owner.id, (q) => q("update public.custom_object_types set is_active = false where id = $1", [course]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.custom_object_types set name_plural = 'אחר' where id = $1", [property])))).hint).toBe("feature:custom_objects");
    await on(org);
    // a type with no records is removed (its fields go with it); the extra test types are removed here
    await asUser(owner.id, (q) => q("delete from public.custom_object_types where organization_id = $1 and name_singular like 'סוג %'", [org]));
    expect(await asAdmin(async (q) => (await q("select id from public.custom_object_types where organization_id = $1", [org])).rowCount)).toBe(2);
  });

  it("fields reuse field_definitions: plain types only, never unique or conditional, a key per type", async () => {
    const f = await newField(owner, org, property, "rooms", "number");
    expect(f.custom_object_type_id).toBe(property);
    await newField(owner, org, property, "kind", "select", { options: ["דירה", "בית"], default_value: "דירה" });
    for (const type of ["user", "record_link", "file", "formula"]) {
      expect((await pgError(newField(owner, org, property, `x_${type}`, type))).hint, type).toBe("custom_field:custom_object_type");
    }
    expect((await pgError(newField(owner, org, property, "code", "text", { is_unique: true }))).hint).toBe("custom_field:custom_object_unique");
    expect((await pgError(newField(member, org, property, "m", "text"))).code).toBe("42501");
    // a malformed or foreign type id is refused by the check or the FK
    expect((await pgError(newField(owner, org, "00000000-0000-0000-0000-000000000000", "ghost", "text"))).code).toBe("23503");
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'custom:x', 'k', 'x', 'text')", [org])))).code).toBe("23514");
    // a field never moves to or from a custom object
    expect((await pgError(asUser(owner.id, (q) => q("update public.field_definitions set object_type = 'lead' where id = $1", [f.id])))).hint).toBe("custom_field:type_locked");
    // the same key on another type is its own field
    const course = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.custom_object_types where organization_id = $1 and name_singular = 'קורס'", [org])).rows[0].id);
    await newField(owner, org, course, "rooms", "text");
  });

  it("records: the type's fields are checked, defaults applied, unknown keys refused; a switched-off type takes no new record", async () => {
    const r = await newRecord(member, org, property, "דירה ברחוב הרצל", { custom_fields: { rooms: 4 } });
    expect(r.custom_fields).toEqual({ rooms: 4, kind: "דירה" });
    expect(r.owner_id).toBe(member.id);
    expect((await pgError(newRecord(member, org, property, "x", { custom_fields: { nope: 1 } }))).hint).toBe("custom_field:invalid");
    expect((await pgError(newRecord(member, org, property, "x", { custom_fields: { rooms: "ארבע" } }))).hint).toBe("custom_field:invalid");
    expect((await pgError(newRecord(member, org, property, "x", { custom_fields: { kind: "טירה" } }))).hint).toBe("custom_field:invalid");
    // a merge patch keeps the other values
    await asUser(member.id, (q) => q("update public.custom_object_records set custom_fields = '{\"$merge\": {\"rooms\": 5}}' where id = $1", [r.id]));
    expect(await asAdmin(async (q) => (await q<{ c: unknown }>("select custom_fields as c from public.custom_object_records where id = $1", [r.id])).rows[0].c)).toEqual({ rooms: 5, kind: "דירה" });
    const course = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.custom_object_types where organization_id = $1 and name_singular = 'קורס'", [org])).rows[0].id);
    expect((await pgError(newRecord(member, org, course, "קורס א"))).hint).toBe("custom_object_record:type_inactive");
    // a viewer writes nothing; another business reads nothing
    expect((await pgError(newRecord(viewer, org, property, "x"))).code).toBe("42501");
    expect(await visible(otherOwner, org)).toEqual([]);
    expect(await visible(owner, otherOrg)).toEqual([]);
    // a field in use is not removed; the type with records is not removed
    const rooms = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.field_definitions where organization_id = $1 and object_type = $2 and key = 'rooms'", [org, `custom:${property}`])).rows[0].id);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.field_definitions where id = $1", [rooms])))).hint).toBe("custom_field:in_use");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.custom_object_types where id = $1", [property])))).hint).toBe("custom_object_type:in_use");
    // without the key nothing is written
    await off(org);
    expect((await pgError(newRecord(member, org, property, "x"))).hint).toBe("feature:custom_objects");
    await on(org);
  });

  it("rights: an owned record follows the business's visibility; a linked one follows its contact (or deal)", async () => {
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    await newRecord(other, org, property, "נכס של אחר");
    expect(await visible(member, org)).toEqual(["דירה ברחוב הרצל"]);
    expect(await visible(owner, org)).toEqual(["דירה ברחוב הרצל", "נכס של אחר"]);
    // a member edits only their own
    const res = await asUser(member.id, (q) => q("update public.custom_object_records set title = 'HACKED' where organization_id = $1 and title = 'נכס של אחר'", [org]));
    expect(res.rowCount).toBe(0);
    // linked to another member's contact: the member cannot make it (they cannot read or edit that contact)
    const othersContact = await newContact(other, org, "לקוחה של אחר");
    expect((await pgError(newRecord(member, org, property, "x", { contact_id: othersContact }))).hint).toBe("custom_object_record:link");
    // linked by its owner: whoever reads the contact reads it (the owner, an admin), the member does not
    await newRecord(other, org, property, "נכס של הלקוחה", { contact_id: othersContact });
    expect(await visible(member, org)).not.toContain("נכס של הלקוחה");
    expect(await visible(admin, org)).toContain("נכס של הלקוחה");
    // handing the contact to the member hands its records too
    await asAdmin((q) => q("update public.contacts set owner_id = $2 where id = $1", [othersContact, member.id]));
    expect(await visible(member, org)).toContain("נכס של הלקוחה");
    const upd = await asUser(member.id, (q) => q("update public.custom_object_records set title = 'נכס של הלקוחה 2' where organization_id = $1 and title = 'נכס של הלקוחה'", [org]));
    expect(upd.rowCount).toBe(1);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("a contact merge moves the duplicate's records; a purge takes them and the erasure empties their history", async () => {
    const keep = await newContact(owner, org, "שמורה");
    const dup = await newContact(owner, org, "כפולה");
    const rec = await newRecord(owner, org, property, "נכס סודי של הכפולה", { contact_id: dup });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
    expect(await asAdmin(async (q) => (await q<{ c: string }>("select contact_id as c from public.custom_object_records where id = $1", [rec.id])).rows[0].c)).toBe(keep);
    await asUser(owner.id, (q) => q("update public.custom_object_records set title = 'נכס סודי מאוד' where id = $1", [rec.id]));
    await asUser(owner.id, async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [keep]);
      await q("delete from public.contacts where id = $1", [keep]);
    });
    expect(await asAdmin(async (q) => (await q("select id from public.custom_object_records where id = $1", [rec.id])).rowCount)).toBe(0);
    await asUser(owner.id, (q) => q("select public.audit_erase_record($1, 'contacts', $2)", [org, keep]));
    const left = await asAdmin(async (q) =>
      (await q<{ t: string | null }>("select string_agg(changes::text, ' ') as t from public.audit_log where entity_type = 'custom_object_records' and entity_id = $1", [rec.id])).rows[0].t,
    );
    expect(left ?? "").not.toContain("סודי");
  });

  it("without the key, server and cascade writes still work: a deal purge, a team removal and a contact merge", async () => {
    const team = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צוות נכסים') returning id", [org])).rows[0].id);
    const deal = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) select $1, 'עסקת נכס', p.id, s.id from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and p.is_default order by s.position limit 1 returning id", [org])).rows[0].id,
    );
    const keep = await newContact(owner, org, "שמורה בלי מפתח");
    const dup = await newContact(owner, org, "כפולה בלי מפתח");
    const onDeal = await newRecord(owner, org, property, "נכס על עסקה", { deal_id: deal, contact_id: keep });
    const onDup = await newRecord(owner, org, property, "נכס של כפולה", { contact_id: dup });
    await asAdmin((q) => q("update public.custom_object_records set team_id = $2 where id = $1", [onDup.id, team]));
    await off(org);
    try {
      // a person's own direct write still needs the key
      expect((await pgError(asUser(owner.id, (q) => q("update public.custom_object_records set title = 'x' where id = $1", [onDup.id])))).hint).toBe("feature:custom_objects");
      // the deal is purged: its link is set null by the FK, not refused
      await asUser(owner.id, async (q) => {
        await q("update public.deals set deleted_at = now() where id = $1", [deal]);
        await q("delete from public.deals where id = $1", [deal]);
      });
      expect(await asAdmin(async (q) => (await q<{ d: string | null }>("select deal_id as d from public.custom_object_records where id = $1", [onDeal.id])).rows[0].d)).toBeNull();
      // the team is removed: its link is set null
      await asAdmin((q) => q("delete from public.teams where id = $1", [team]));
      expect(await asAdmin(async (q) => (await q<{ t: string | null }>("select team_id as t from public.custom_object_records where id = $1", [onDup.id])).rows[0].t)).toBeNull();
      // a contact merge moves the duplicate's records
      await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}')", [org, keep, dup]));
      expect(await asAdmin(async (q) => (await q<{ c: string }>("select contact_id as c from public.custom_object_records where id = $1", [onDup.id])).rows[0].c)).toBe(keep);
    } finally {
      await on(org);
    }
  });

  it("a person names only an active member who is not a viewer as a record's owner", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.custom_object_records (organization_id, object_type_id, title, owner_id) values ($1, $2, 'x', $3)", [org, property, viewer.id])))).hint).toBe("custom_object_record:owner");
    const rec = await newRecord(owner, org, property, "נכס עם אחראי");
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, other.id]));
    try {
      expect((await pgError(asUser(owner.id, (q) => q("update public.custom_object_records set owner_id = $2 where id = $1", [rec.id, other.id])))).hint).toBe("custom_object_record:owner");
    } finally {
      await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, other.id]));
    }
    await asUser(owner.id, (q) => q("update public.custom_object_records set owner_id = $2 where id = $1", [rec.id, member.id]));
  });

  it("a linked record keeps a sample or imported contact (sample_untouched / import_record_worked)", async () => {
    const c = await newContact(owner, org, "רשומת עבודה");
    const since = new Date(Date.now() - 60_000).toISOString();
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.import_record_worked($1, 'contact', $2, $3, null) as r", [org, c, since])).rows[0].r)).toBe(false);
    await newRecord(owner, org, property, "נכס עבודה", { contact_id: c });
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.import_record_worked($1, 'contact', $2, $3, null) as r", [org, c, since])).rows[0].r)).toBe(true);
  });
});
