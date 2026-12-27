import "server-only";

import { must } from "@/lib/db-read";
import { textSearchFilter } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

// TKT-04: read with the user's session; RLS shows members the published articles and writers the drafts too.

export type KbCategory = { id: string; name: string; isActive: boolean };
export type KbArticleSummary = { id: string; title: string; categoryId: string | null; isPublished: boolean; updatedAt: string };
export type KbArticle = KbArticleSummary & { body: string };

export const KB_LIST_LIMIT = 300;

export async function listKbCategories(orgId: string): Promise<KbCategory[]> {
  const supabase = await createClient();
  const rows = must(await supabase.from("kb_categories").select("id, name, is_active").eq("organization_id", orgId).order("position").order("name"), "kb_categories");
  return rows.map((r) => ({ id: r.id, name: r.name, isActive: r.is_active }));
}

/** The articles, newest change first; the search looks at the folded title and body (an exact substring). */
export async function listKbArticles(orgId: string, query: string, categoryId: string | null): Promise<{ items: KbArticleSummary[]; more: boolean }> {
  const supabase = await createClient();
  let request = supabase.from("kb_articles").select("id, title, category_id, is_published, updated_at").eq("organization_id", orgId);
  // RVW-251: the folded title and body (public.search_text(kb_articles)), as every list searches (FXC-11)
  const filter = textSearchFilter(query);
  if (filter) request = request.or(filter);
  if (categoryId) request = request.eq("category_id", categoryId);
  const rows = must(await request.order("updated_at", { ascending: false }).order("id").limit(KB_LIST_LIMIT + 1), "kb_articles");
  return {
    more: rows.length > KB_LIST_LIMIT,
    items: rows.slice(0, KB_LIST_LIMIT).map((r) => ({ id: r.id, title: r.title, categoryId: r.category_id, isPublished: r.is_published, updatedAt: r.updated_at })),
  };
}

export async function getKbArticle(orgId: string, articleId: string): Promise<KbArticle | null> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("kb_articles").select("id, title, body, category_id, is_published, updated_at").eq("organization_id", orgId).eq("id", articleId).maybeSingle(),
    "kb_article",
  );
  return row ? { id: row.id, title: row.title, body: row.body, categoryId: row.category_id, isPublished: row.is_published, updatedAt: row.updated_at } : null;
}
