import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRD-01 follow-up (spec 4.2 "תמונה: רשות"): a product's image is a public.files row with product_id, through the one upload
 * path (waiting mark, storage quota, confirmation). PNG, JPEG or WebP only, on the declared type and on the real object;
 * the products key; catalog editors add and remove it; every member reads it (as the product); another business never; never
 * on a note, a version or a field; removing the product removes the row and queues its object for the orphan cleanup.
 */
describe("product images (PRD-01 follow-up)", () => {
  let owner: U, admin: U, editor: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const addProduct = (u: U, orgId = org) =>
    asUser(u.id, async (q) => (await one<{ id: string }>(q, "insert into public.products (organization_id, name) values ($1, 'מוצר עם תמונה') returning id", [orgId])).id);
  const attach = (u: U, product: string, mime = "image/png", size = 1000, orgId = org) =>
    asUser(u.id, async (q) =>
      one<{ id: string; storage_path: string; unconfirmed_since: string | null }>(
        q,
        "insert into public.files (organization_id, product_id, name, mime_type, size_bytes) values ($1, $2, 'תמונה.png', $3, $4) returning id, storage_path, unconfirmed_since",
        [orgId, product, mime, size],
      ),
    );
  const putObject = async (u: U, path: string, size: number, mimetype: string) => {
    await asUser(u.id, (q) => q("insert into storage.objects (bucket_id, name) values ('record-files', $1)", [path]));
    await asAdmin((q) =>
      q("update storage.objects set metadata = jsonb_build_object('size', $2::bigint, 'mimetype', $3::text) where bucket_id = 'record-files' and name = $1", [path, size, mimetype]),
    );
  };
  const confirm = (u: U, fileId: string, orgId = org) =>
    asUser(u.id, async (q) => (await one<{ r: { ok: boolean; reason?: string } }>(q, "select public.confirm_file_upload($1, $2) as r", [orgId, fileId])).r);

  beforeAll(async () => {
    owner = await createUser("pimg-owner");
    org = await createOrg(owner.id, "עסק תמונות מוצר");
    admin = await addMember(org, owner.id, "admin", "pimg-admin");
    editor = await addMember(org, owner.id, "member", "pimg-editor");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, editor.id, ["edit_catalog"]]));
    member = await addMember(org, owner.id, "member", "pimg-member");
    viewer = await addMember(org, owner.id, "viewer", "pimg-viewer");
    outsider = await createUser("pimg-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  it("catalog editors add an image; a member, a viewer and an outsider do not", async () => {
    const product = await addProduct(owner);
    for (const u of [owner, admin, editor]) {
      const file = await attach(u, product);
      expect(file.unconfirmed_since, u.email).not.toBeNull();
      expect(file.storage_path).toBe(`${org}/${file.id}`);
    }
    for (const u of [member, viewer, outsider]) expect((await pgError(attach(u, product))).code, u.email).toBe("42501");
    // a product of another business
    const foreign = await addProduct(outsider, otherOrg);
    expect(["42501", "23503"]).toContain((await pgError(attach(owner, foreign))).code);
  });

  it("only PNG, JPEG or WebP: on the declared type, and on the real object", async () => {
    const product = await addProduct(owner);
    for (const mime of ["application/pdf", "image/gif", "image/svg+xml", "image/heic"]) {
      expect((await pgError(attach(owner, product, mime))).hint, mime).toBe("file:product_image_type");
    }
    for (const mime of ["image/png", "image/jpeg", "image/webp"]) await attach(owner, product, mime);
    // the declared type is an image, the object is not
    const file = await attach(editor, product);
    await putObject(editor, file.storage_path, 1000, "application/pdf");
    expect(await confirm(editor, file.id)).toEqual({ ok: false, reason: "type" });
    // the nightly check refuses it too (the row keeps waiting)
    await asAdmin((q) => q("update public.files set unconfirmed_since = now() - interval '20 minutes', upload_checked_at = null where id = $1", [file.id]));
    await asAdmin((q) => q("select app.reconcile_pending_files(5000)"));
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1 and unconfirmed_since is not null", [file.id]))).toBe(1);
    // a real image is confirmed
    const good = await attach(editor, product, "image/jpeg");
    await putObject(editor, good.storage_path, 2000, "image/jpeg");
    expect(await confirm(editor, good.id)).toEqual({ ok: true });
  });

  it("every member reads a confirmed image and its object; an outsider never; editors remove it, members do not", async () => {
    const product = await addProduct(admin);
    const file = await attach(admin, product, "image/webp");
    await putObject(admin, file.storage_path, 1500, "image/webp");
    expect(await confirm(admin, file.id)).toEqual({ ok: true });
    for (const u of [owner, editor, member, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id])), u.email).toBe(1);
      expect(await asUser(u.id, (q) => count(q, "select 1 from storage.objects where name = $1", [file.storage_path])), u.email).toBe(1);
    }
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from storage.objects where name = $1", [file.storage_path]))).toBe(0);
    for (const u of [member, viewer, outsider]) expect(await asUser(u.id, async (q) => (await q("delete from public.files where id = $1", [file.id])).rowCount), u.email).toBe(0);
    // a catalog editor who did not upload it removes it (replacing); its object waits for the orphan cleanup
    expect(await asUser(editor.id, async (q) => (await q("delete from public.files where id = $1", [file.id])).rowCount)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1", [file.storage_path]))).toBe(1);
  });

  it("an uploader who no longer edits the catalog cannot remove the image's object; a catalog editor can", async () => {
    const demoted = await addMember(org, owner.id, "member", "pimg-demoted");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, demoted.id, ["edit_catalog"]]));
    const product = await addProduct(owner);
    const file = await attach(demoted, product);
    await putObject(demoted, file.storage_path, 1000, "image/png");
    expect(await confirm(demoted, file.id)).toEqual({ ok: true });
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, demoted.id, []]));
    const removeObject = (u: U) =>
      asUser(u.id, async (q) => (await q("delete from storage.objects where bucket_id = 'record-files' and name = $1", [file.storage_path])).rowCount);
    expect(await removeObject(demoted)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from storage.objects where name = $1", [file.storage_path]))).toBe(1);
    // the uploader still edits the catalog (granted again): the object goes
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, demoted.id, ["edit_catalog"]]));
    expect(await removeObject(demoted)).toBe(1);
  });

  it("never on a note, a version or a field, never with a second subject", async () => {
    const product = await addProduct(owner);
    const file = await attach(owner, product);
    for (const [column, value] of [
      ["previous_id", file.id],
      ["custom_field_key", "f_x"],
    ] as const) {
      expect(
        (
          await pgError(
            asAdmin((q) =>
              q(`insert into public.files (organization_id, product_id, ${column}, name, mime_type, size_bytes) values ($1, $2, $3, 'x.png', 'image/png', 1)`, [org, product, value]),
            ),
          )
        ).code,
        column,
      ).toBe("23514");
    }
    const lead = await insertLead(owner.id, org);
    expect(
      (await pgError(asAdmin((q) => q("insert into public.files (organization_id, product_id, lead_id, name, mime_type, size_bytes) values ($1, $2, $3, 'x.png', 'image/png', 1)", [org, product, lead]))))
        .code,
    ).toBe("23514");
  });

  it("needs the products key; a read-only business takes no image", async () => {
    const product = await addProduct(owner);
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"products\": false}'::jsonb where organization_id = $1", [org]),
    );
    try {
      expect((await pgError(attach(owner, product))).hint).toBe("feature:products");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'products' where organization_id = $1", [org]));
    }
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect((await pgError(attach(owner, product))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("removing the product removes its image row and queues the object for the cleanup", async () => {
    const product = await addProduct(owner);
    const file = await attach(owner, product);
    await putObject(owner, file.storage_path, 1000, "image/png");
    expect(await confirm(owner, file.id)).toEqual({ ok: true });
    expect(await asUser(owner.id, async (q) => (await q("delete from public.products where id = $1", [product])).rowCount)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1", [file.id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.orphan_files where storage_path = $1", [file.storage_path]))).toBe(1);
  });
});
