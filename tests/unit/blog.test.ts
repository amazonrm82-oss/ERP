import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildBlogContent, BlogContentError, renderBlogModule } from "@/features/blog/content";
import { BLOG_POSTS } from "@/features/blog/content.generated";
import { ALL_BLOG_POSTS, blogDate, getBlogPost, INDEXED_BLOG_POSTS } from "@/features/blog/posts";
import { checkKeys, parseBlocks, splitFrontmatter, type HelpSourceFile } from "@/features/help/content";
import { articleText } from "@/features/help/types";
import { isPublicPath } from "@/lib/supabase/proxy";
import { paths } from "@/lib/paths";

// WEB-07: the blog and guides, Markdown in docs/blog/ compiled into src/features/blog/content.generated.ts (static, no database).

const BLOG_DIR = "docs/blog";
const parsers = { splitFrontmatter, checkKeys, parseBlocks };
const blogFiles = (): HelpSourceFile[] =>
  readdirSync(BLOG_DIR)
    .filter((name) => name.endsWith(".md"))
    .map((name) => ({ path: name, source: readFileSync(join(BLOG_DIR, name), "utf8") }));
const fm = (meta: Record<string, string>, body = "פסקה.") => `---\n${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n${body}\n`;
const META = { title: "כותרת", kind: "guide", date: "2026-12-27", summary: "תקציר", audience: "all" };

// the closed list of tests/unit/industry-pages (tests/unit/industry-kits, tests/unit/sample-kits, tests/db/356-industry-kits)
const MEDICAL_WORDS = [
  "אבחנה", "אבחון", "תרופה", "תרופות", "מחלה", "מחלות", "רגישות", "אלרגיה", "כאב", "תסמין", "סימפטום", "רפואי", "רפואית",
  "בריאותי", "הצהרת בריאות", "מצב בריאות", "ניתוח", "הריון", "לחץ דם", "סוכרת", "קופת חולים", "מרשם", "רופא", "היסטוריה",
  "diagnos", "medic", "allerg", "health",
];

describe("blog and guides (WEB-07)", () => {
  it("content.generated.ts is current (run node scripts/build-blog-content.mjs after a change under docs/blog/)", () => {
    const posts = buildBlogContent(blogFiles(), parsers);
    expect(renderBlogModule(posts)).toBe(readFileSync("src/features/blog/content.generated.ts", "utf8"));
    expect(BLOG_POSTS).toEqual(posts);
  });

  it("has two or three starter posts for the product's audience, newest first, every one a draft until the owner rewrites it", () => {
    expect(ALL_BLOG_POSTS.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ALL_BLOG_POSTS.map((p) => p.audience))).toEqual(new Set(["clinic", "studio", "contractor"]));
    expect(ALL_BLOG_POSTS.every((p) => p.draft === true)).toBe(true);
    const dates = ALL_BLOG_POSTS.map((p) => p.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(INDEXED_BLOG_POSTS).toEqual([]);
    expect(getBlogPost(ALL_BLOG_POSTS[0].slug)).toBe(ALL_BLOG_POSTS[0]);
    expect(getBlogPost("nothing-here")).toBeNull();
    expect(blogDate("2026-12-27")).toBe("27 בדצמבר 2026");
  });

  it("no medical word and no price on a public page", () => {
    for (const post of ALL_BLOG_POSTS) {
      const text = articleText({ slug: post.slug, category: "start", title: post.title, summary: post.summary, body: post.body }).toLowerCase();
      for (const word of MEDICAL_WORDS) expect(text, `${post.slug}: ${word}`).not.toContain(word);
      expect(text, post.slug).not.toMatch(/₪|ש"ח|\d+\s*שקל/);
    }
    for (const page of ["src/app/blog/page.tsx", "src/app/blog/[slug]/page.tsx", "src/features/blog/posts.ts", "src/features/blog/components/blog-views.tsx"]) {
      const source = readFileSync(page, "utf8").toLowerCase();
      for (const word of MEDICAL_WORDS) expect(source, `${page}: ${word}`).not.toContain(word);
    }
  });

  it("the pages are public at exact paths, drafts stay noindex and out of the sitemap, and no page reads the database", () => {
    expect(isPublicPath(paths.blog)).toBe(true);
    for (const post of ALL_BLOG_POSTS) expect(isPublicPath(paths.blogPost(post.slug))).toBe(true);
    expect(isPublicPath("/blog/")).toBe(false);
    expect(isPublicPath("/blog/a/b")).toBe(false);
    expect(isPublicPath("/blog/Bad_Slug")).toBe(false);
    expect(isPublicPath("/blogs")).toBe(false);
    const post = readFileSync("src/app/blog/[slug]/page.tsx", "utf8");
    expect(post).toContain("index: !post.draft");
    expect(post).toContain("dynamicParams = false");
    expect(readFileSync("src/app/sitemap.ts", "utf8")).toContain("INDEXED_BLOG_POSTS");
    // review 7: the index lists published posts only, and is noindex while there is none
    const index = readFileSync("src/app/blog/page.tsx", "utf8");
    expect(index).not.toContain("ALL_BLOG_POSTS");
    expect(index).toContain("index: INDEXED_BLOG_POSTS.length > 0");
    for (const file of ["src/app/blog/page.tsx", "src/app/blog/[slug]/page.tsx", "src/features/blog/posts.ts", "src/features/blog/components/blog-views.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/supabase|createClient|\.rpc\(|from\("/);
    }
  });

  it("refuses a file that breaks the rules", () => {
    const bad = (source: string, path = "x.md") => () => buildBlogContent([{ path, source }], parsers);
    expect(bad(fm(META), "Bad_Name.md")).toThrow(BlogContentError);
    expect(bad(fm(META), "sub/x.md")).toThrow(BlogContentError);
    expect(bad(fm({ ...META, kind: "news" }))).toThrow(BlogContentError);
    expect(bad(fm({ ...META, audience: "lawyers" }))).toThrow(BlogContentError);
    expect(bad(fm({ ...META, date: "2026-02-30" }))).toThrow(BlogContentError);
    expect(bad(fm({ ...META, draft: "maybe" }))).toThrow(BlogContentError);
    expect(bad(fm(META, ""))).toThrow(BlogContentError);
    expect(bad(fm({ ...META, extra: "x" }))).toThrow();
    expect(bad(fm(META, "<script>x</script>"))).toThrow();
    expect(bad(fm(META, "[קישור](https://example.com)"))).toThrow();
    expect(buildBlogContent([{ path: "ok.md", source: fm(META) }], parsers)).toEqual([
      { slug: "ok", kind: "guide", title: "כותרת", summary: "תקציר", date: "2026-12-27", audience: "all", body: [{ p: "פסקה." }] },
    ]);
  });
});
