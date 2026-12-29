import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRD-01 follow-up (spec 4.2 "שדות מותאמים: כמו בכל אובייקט"): products carry custom fields. Owners and admins define them
 * (field_definitions, object_type 'product'); whoever edits the catalog fills them; a product field is of a plain type only
 * (no member, record link, file or computed field), never unique and never conditional; every write is judged like a
 * record's (unknown key, value, read-only, defaults, $merge), and a field that holds a value is not deleted.
 */
describe("product custom fields (PRD-01 follow-up)", () => {
  let owner: U, admin: U, member: U, editor: U, outsider: U;
  let org: string, otherOrg: string;

  const addField = (u: U, key: string, type: string, extra: Record<string, unknown> = {}, orgId = org) =>
    asUser(u.id, (q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, is_unique, default_value, condition, is_read_only)
         values ($1, 'product', $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          orgId,
          key,
          `שדה ${key}`,
          type,
          JSON.stringify(extra.options ?? []),
          extra.is_unique ?? false,
          extra.default_value === undefined ? null : JSON.stringify(extra.default_value),
          extra.condition === undefined ? null : JSON.stringify(extra.condition),
          extra.is_read_only ?? false,
        ],
      ),
    );
  const addProduct = (u: U, custom: Record<string, unknown> | null, orgId = org) =>
    asUser(u.id, async (q) =>
      (
        await q<{ id: string; custom_fields: Record<string, unknown> }>(
          custom === null
            ? "insert into public.products (organization_id, name) values ($1, 'מוצר') returning id, custom_fields"
            : "insert into public.products (organization_id, name, custom_fields) values ($1, 'מוצר', $2) returning id, custom_fields",
          custom === null ? [orgId] : [orgId, JSON.stringify(custom)],
        )
      ).rows[0],
    );

  beforeAll(async () => {
    owner = await createUser("pcf-owner");
    org = await createOrg(owner.id, "עסק שדות מוצר");
    admin = await addMember(org, owner.id, "admin", "pcf-admin");
    member = await addMember(org, owner.id, "member", "pcf-member");
    editor = await addMember(org, owner.id, "member", "pcf-editor");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, editor.id, ["edit_catalog"]]));
    outsider = await createUser("pcf-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  it("owners and admins define product fields; a catalog editor, a member and an outsider do not", async () => {
    await addField(owner, "color", "select", { options: ["אדום", "כחול"] });
    await addField(admin, "weight", "number");
    for (const u of [editor, member]) expect((await pgError(addField(u, "x_" + u.email.slice(0, 5).replace(/[^a-z]/g, "a"), "text"))).code, u.email).toBe("42501");
    expect((await pgError(addField(outsider, "spy", "text"))).code).toBe("42501");
    const keys = await asUser(member.id, async (q) =>
      (await q<{ key: string }>("select key from public.field_definitions where organization_id = $1 and object_type = 'product' order by key", [org])).rows.map((r) => r.key),
    );
    expect(keys).toEqual(["color", "weight"]);
  });

  it("a product field is never a member, a record link, a file or a computed field, never unique and never conditional", async () => {
    for (const type of ["user", "record_link", "file", "formula", "rollup", "autonumber"]) {
      const extra = type === "record_link" ? { link_target: "contact" } : {};
      expect((await pgError(addField(owner, `bad_${type}`, type, extra))).hint, type).toBe("custom_field:product_type");
    }
    expect((await pgError(addField(owner, "code", "text", { is_unique: true }))).hint).toBe("custom_field:product_unique");
    expect((await pgError(addField(owner, "shown", "text", { condition: { field: "color", op: "eq", value: "אדום", effect: "show" } }))).hint).toBe(
      "custom_field:product_condition",
    );
    // the checks hold on an update too, and a field never moves to or from products
    await addField(owner, "note", "text");
    expect(
      (await pgError(asUser(owner.id, (q) => q("update public.field_definitions set is_unique = true where organization_id = $1 and object_type = 'product' and key = 'note'", [org]))))
        .hint,
    ).toBe("custom_field:product_unique");
    expect(
      (await pgError(asUser(owner.id, (q) => q("update public.field_definitions set object_type = 'lead' where organization_id = $1 and object_type = 'product' and key = 'note'", [org]))))
        .hint,
    ).toBe("custom_field:type_locked");
    await asUser(owner.id, (q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'lead_note', 'הערה', 'text')", [org]));
    expect(
      (await pgError(asUser(owner.id, (q) => q("update public.field_definitions set object_type = 'product' where organization_id = $1 and object_type = 'lead' and key = 'lead_note'", [org]))))
        .hint,
    ).toBe("custom_field:type_locked");
  });

  it("an outsider learns nothing from the product checks (RLS refuses first)", async () => {
    expect((await pgError(addField(outsider, "spy_user", "user"))).code).toBe("42501");
  });

  it("catalog editors fill product fields; values are judged like a record's", async () => {
    const product = await addProduct(editor, { color: "אדום", weight: 12 });
    expect(product.custom_fields).toEqual({ color: "אדום", weight: 12 });
    // unknown key, a value not in the list, a value of the wrong type
    expect((await pgError(addProduct(owner, { nope: "x" }))).hint).toBe("custom_field:invalid");
    expect((await pgError(addProduct(owner, { color: "ירוק" }))).hint).toBe("custom_field:invalid");
    expect((await pgError(addProduct(owner, { weight: "כבד" }))).hint).toBe("custom_field:invalid");
    // a member reads the product and its values, but cannot change them
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.products where id = $1 and custom_fields ->> 'color' = 'אדום'", [product.id]))).toBe(1);
    expect(
      await asUser(member.id, async (q) => (await q("update public.products set custom_fields = '{\"color\":\"כחול\"}' where id = $1", [product.id])).rowCount),
    ).toBe(0);
    // an outsider sees nothing
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.products where id = $1", [product.id]))).toBe(0);
    // a field of another business is unknown here
    await addField(outsider, "theirs", "text", {}, otherOrg);
    expect((await pgError(addProduct(owner, { theirs: "x" }))).hint).toBe("custom_field:invalid");
  });

  it("an update merges ($merge) into the stored values, and null removes a key", async () => {
    const product = await addProduct(owner, { color: "אדום", weight: 3 });
    await asUser(editor.id, (q) => q("update public.products set custom_fields = $2 where id = $1", [product.id, JSON.stringify({ $merge: { color: "כחול", weight: null } })]));
    const stored = await asUser(owner.id, async (q) => (await q<{ c: unknown }>("select custom_fields as c from public.products where id = $1", [product.id])).rows[0].c);
    expect(stored).toEqual({ color: "כחול" });
  });

  it("a new product gets the active fields' defaults; a read-only value is locked once filled", async () => {
    await addField(owner, "origin", "text", { default_value: "ישראל" });
    await addField(owner, "serial", "text", { is_read_only: true });
    const product = await addProduct(editor, null);
    expect(product.custom_fields).toMatchObject({ origin: "ישראל" });
    await asUser(editor.id, (q) => q("update public.products set custom_fields = $2 where id = $1", [product.id, JSON.stringify({ $merge: { serial: "A-1" } })]));
    expect(
      (await pgError(asUser(editor.id, (q) => q("update public.products set custom_fields = $2 where id = $1", [product.id, JSON.stringify({ $merge: { serial: "A-2" } })])))).hint,
    ).toBe("custom_field:read_only");
  });

  it("a product field that holds a value is not deleted; an unused one is", async () => {
    const usage = await asUser(owner.id, async (q) => (await q<{ u: Record<string, Array<{ reason: string }>> }>("select public.custom_field_usage($1, 'product') as u", [org])).rows[0].u);
    const colorId = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.field_definitions where organization_id = $1 and object_type = 'product' and key = 'color'", [org])).rows[0].id);
    expect(usage[colorId]?.map((r) => r.reason)).toContain("values");
    expect(
      (await pgError(asUser(owner.id, (q) => q("delete from public.field_definitions where organization_id = $1 and object_type = 'product' and key = 'color'", [org])))).hint,
    ).toBe("custom_field:in_use");
    await addField(owner, "unused", "text");
    expect(
      await asUser(owner.id, async (q) => (await q("delete from public.field_definitions where organization_id = $1 and object_type = 'product' and key = 'unused'", [org])).rowCount),
    ).toBe(1);
  });

  it("the server's own writes are not judged (a migration or a definer leaves the values as they are)", async () => {
    const product = await addProduct(owner, null);
    await asAdmin((q) => q("update public.products set custom_fields = '{\"anything\":1}' where id = $1", [product.id]));
    expect(await asAdmin(async (q) => (await q<{ c: unknown }>("select custom_fields as c from public.products where id = $1", [product.id])).rows[0].c)).toEqual({ anything: 1 });
    // the column always holds an object
    expect((await pgError(asAdmin((q) => q("update public.products set custom_fields = '[]' where id = $1", [product.id])))).code).toBe("23514");
  });
});
