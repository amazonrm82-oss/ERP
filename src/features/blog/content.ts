// WEB-07: turns the Markdown files of docs/blog/ into the public blog and guides (/blog). Pure: scripts/build-blog-content.mjs
// feeds it the files and writes content.generated.ts; the unit test does the same and compares. Only type imports, so Node
// can run it with type stripping; the Markdown subset and the frontmatter rules are the help center's (UX-05), handed in by
// the caller (src/features/help/content.ts), so one parser judges both.
//
// docs/blog/<slug>.md   frontmatter: title, kind (article | guide), date (YYYY-MM-DD), summary, audience, [published]
//                       body: the help center's Markdown subset (paragraphs, ## headings, lists, steps, notes, **bold**)
//
// published: true is the owner's approval (owner's answer (998) ב, 28 December 2026): only the owner flips it, never an
// agent. A post without it (or with published: false) is checked like any other but never reaches the public: it is left out
// of content.generated.ts, so it is not listed, has no page (404), and is in no sitemap.

import type { Frontmatter, HelpSourceFile } from "../help/content";
import type { HelpBlock } from "../help/types";

export const BLOG_KINDS = ["guide", "article"] as const;
export type BlogKind = (typeof BLOG_KINDS)[number];

export const BLOG_AUDIENCES = ["all", "clinic", "studio", "contractor"] as const;
export type BlogAudience = (typeof BLOG_AUDIENCES)[number];

export type BlogPost = {
  slug: string;
  kind: BlogKind;
  title: string;
  summary: string;
  /** the day it was written, YYYY-MM-DD */
  date: string;
  audience: BlogAudience;
  body: HelpBlock[];
  /** the owner approved it (frontmatter published: true); only published posts are in content.generated.ts */
  published: boolean;
};

/** The help center's parser, handed in (Node runs this file alone with type stripping). */
export type BlogParsers = {
  splitFrontmatter: (source: string, file: string) => { meta: Frontmatter; body: string; bodyLine: number };
  checkKeys: (meta: Frontmatter, file: string, required: string[], optional: string[]) => void;
  parseBlocks: (body: string, file: string, firstLine?: number) => HelpBlock[];
};

export class BlogContentError extends Error {}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function realDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return day.toISOString().slice(0, 10) === value;
}

/** Reads every file of docs/blog/ (paths relative to it) into the posts, newest first, checking them whole. */
export function buildBlogContent(files: HelpSourceFile[], parsers: BlogParsers): BlogPost[] {
  const posts: BlogPost[] = [];
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const match = /^([^/]+)\.md$/.exec(file.path);
    if (!match) throw new BlogContentError(`${file.path}: blog files live directly in docs/blog/ and end in .md`);
    const slug = match[1];
    if (!SLUG.test(slug) || slug.length > 80) throw new BlogContentError(`${file.path}: a file name is lower-case words joined by "-"`);
    const { meta, body, bodyLine } = parsers.splitFrontmatter(file.source, file.path);
    parsers.checkKeys(meta, file.path, ["title", "kind", "date", "summary", "audience"], ["published"]);
    if (!(BLOG_KINDS as readonly string[]).includes(meta.kind)) throw new BlogContentError(`${file.path}: unknown kind "${meta.kind}"`);
    if (!(BLOG_AUDIENCES as readonly string[]).includes(meta.audience)) throw new BlogContentError(`${file.path}: unknown audience "${meta.audience}"`);
    if (!realDate(meta.date)) throw new BlogContentError(`${file.path}: "date" is a real day, YYYY-MM-DD`);
    if (meta.title.length > 90) throw new BlogContentError(`${file.path}: the title is at most 90 characters`);
    if (meta.summary.length > 200) throw new BlogContentError(`${file.path}: the summary is at most 200 characters`);
    if (meta.published !== undefined && meta.published !== "true" && meta.published !== "false") throw new BlogContentError(`${file.path}: "published" is true or false`);
    const blocks = parsers.parseBlocks(body, file.path, bodyLine);
    if (blocks.length === 0) throw new BlogContentError(`${file.path}: the post is empty`);
    const post: BlogPost = {
      slug,
      kind: meta.kind as BlogKind,
      title: meta.title,
      summary: meta.summary,
      date: meta.date,
      audience: meta.audience as BlogAudience,
      body: blocks,
      published: meta.published === "true",
    };
    posts.push(post);
  }
  posts.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.slug < b.slug ? -1 : 1));
  return posts;
}

/** The posts the public may see: only those the owner published (owner's answer (998) ב). */
export function publishedPosts(posts: readonly BlogPost[]): BlogPost[] {
  return posts.filter((post) => post.published === true);
}

/** The text of content.generated.ts: the PUBLISHED posts as data, so the app never parses Markdown at run time and an
 * unpublished post is not even in the bundle. */
export function renderBlogModule(posts: BlogPost[]): string {
  return [
    "// GENERATED by scripts/build-blog-content.mjs from docs/blog/. Do not edit: change the Markdown and run the script.",
    "",
    'import type { BlogPost } from "./content";',
    "",
    `export const BLOG_POSTS: BlogPost[] = ${JSON.stringify(publishedPosts(posts), null, 2)};`,
    "",
  ].join("\n");
}
