import { BLOG_POSTS } from "./content.generated";
import type { BlogAudience, BlogKind, BlogPost } from "./content";

// WEB-07: the blog and guides, read from the generated module (docs/blog/). Static, no database, no visitor input.

export const BLOG_KIND_LABELS: Record<BlogKind, string> = { guide: "מדריכים", article: "מאמרים" };
export const BLOG_KIND_LABEL_ONE: Record<BlogKind, string> = { guide: "מדריך", article: "מאמר" };
export const BLOG_AUDIENCE_LABELS: Record<BlogAudience, string> = {
  all: "לכל העסקים",
  clinic: "לקליניקות",
  studio: "לסטודיו",
  contractor: "לקבלנים ובעלי מקצוע",
};
/** The posts the public sees (owner's answer (998) ב): only those the owner published. The generated module holds no other,
 * and the filter is kept so a stray entry still never shows. */
export const PUBLISHED_BLOG_POSTS: readonly BlogPost[] = BLOG_POSTS.filter((post) => post.published === true);

/** A published post by its address; anything else is not found. */
export function getBlogPost(slug: string): BlogPost | null {
  return PUBLISHED_BLOG_POSTS.find((post) => post.slug === slug) ?? null;
}

/** "27 בדצמבר 2026" for a YYYY-MM-DD day (a calendar day, no time zone). */
export function blogDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}
