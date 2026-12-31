import "server-only";

import { FILES_BUCKET } from "@/features/files/types";
import { serverLog } from "@/lib/log-server";
import { errorCode } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { currentImageRows, type ProductImage } from "./image";

// a page shows at most a list page of products at once; a larger set is read in chunks
const CHUNK = 200;
// the link is made for this page only (a reload makes new ones); one minute like every other file link (RVW-272): the
// <img> loads it as soon as the page arrives (no lazy loading), and the object's own Cache-Control (Storage's default, an
// hour) keeps a loaded image showing after the link ran out
const LINK_SECONDS = 60;

/**
 * PRD-01 follow-up: the current image of each product, read with the user's session (files_select: the products' readers,
 * every member), with a one-minute signed link. An image is a nicety: a failed read or signing leaves the products without one
 * (one redacted line), never breaks the page.
 */
export async function readProductImages(orgId: string, productIds: readonly string[]): Promise<Map<string, ProductImage>> {
  const images = new Map<string, ProductImage>();
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return images;
  const supabase = await createClient();
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const { data, error } = await supabase
      .from("files")
      .select("id, product_id, storage_path, created_at")
      .eq("organization_id", orgId)
      .in("product_id", chunk)
      .is("unconfirmed_since", null)
      .order("created_at", { ascending: false })
      .limit(1000);
    if (error) {
      await serverLog("error", "products.image_read_failed", { org_id: orgId, code: errorCode(error) });
      return images;
    }
    const current = [...currentImageRows(data).values()];
    if (current.length === 0) continue;
    const { data: signed, error: signError } = await supabase.storage.from(FILES_BUCKET).createSignedUrls(
      current.map((row) => row.storage_path),
      LINK_SECONDS,
    );
    if (signError) {
      await serverLog("error", "products.image_sign_failed", { org_id: orgId });
      return images;
    }
    const urls = new Map(signed.flatMap((s) => (s.path && s.signedUrl ? [[s.path, s.signedUrl] as const] : [])));
    for (const row of current) {
      const url = urls.get(row.storage_path);
      if (url && row.product_id) images.set(row.product_id, { fileId: row.id, url });
    }
  }
  return images;
}
