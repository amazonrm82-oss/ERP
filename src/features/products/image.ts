// PRD-01 follow-up (spec 4.2 "תמונה: רשות"): one image per product, a public.files row with files.product_id in the
// private record-files bucket (migration product_images). The database takes PNG, JPEG or WebP only
// (app.product_image_types(), = PRODUCT_IMAGE_TYPES; a unit test reads the migration), on the declared type and on the real
// object. The newest confirmed row is the image; the app removes the older rows once a new one is confirmed.

export const PRODUCT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export const PRODUCT_IMAGE_ACCEPT = PRODUCT_IMAGE_TYPES.join(",");

export const PRODUCT_IMAGE_TYPE_PROBLEM = "תמונת מוצר היא קובץ PNG, JPEG או WebP. שמרו את התמונה באחד מהם ונסו שוב.";

export function isProductImageType(type: string): boolean {
  return (PRODUCT_IMAGE_TYPES as readonly string[]).includes(type.toLowerCase());
}

/** A product's image as a page shows it: the file's id and a short-lived signed link. */
export type ProductImage = { fileId: string; url: string };

type ImageRow = { id: string; product_id: string | null; storage_path: string; created_at: string };

/** The newest confirmed row of each product (the rows come newest first, or in any order). */
export function currentImageRows<R extends ImageRow>(rows: readonly R[]): Map<string, R> {
  const current = new Map<string, R>();
  for (const row of rows) {
    if (!row.product_id) continue;
    const seen = current.get(row.product_id);
    if (!seen || row.created_at > seen.created_at || (row.created_at === seen.created_at && row.id > seen.id)) current.set(row.product_id, row);
  }
  return current;
}
