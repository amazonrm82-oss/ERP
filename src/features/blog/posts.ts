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
export const BLOG_DRAFT_LABEL = "טיוטה";

export const ALL_BLOG_POSTS: readonly BlogPost[] = BLOG_POSTS;

export function getBlogPost(slug: string): BlogPost | null {
  return BLOG_POSTS.find((post) => post.slug === slug) ?? null;
}

/** The posts search engines may list: never a draft (it is noindex too). */
export const INDEXED_BLOG_POSTS: readonly BlogPost[] = BLOG_POSTS.filter((post) => !post.draft);

/** "27 בדצמבר 2026" for a YYYY-MM-DD day (a calendar day, no time zone). */
export function blogDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}
