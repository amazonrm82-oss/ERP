import type { MetadataRoute } from "next";

import { PUBLISHED_BLOG_POSTS } from "@/features/blog/posts";
import { PUBLIC_HELP_ARTICLES } from "@/features/help/articles";
import { INDUSTRY_PAGE_KEYS } from "@/features/landing/industries";
import { LEGAL_DOCUMENTS } from "@/features/legal/documents";
import { paths } from "@/lib/paths";
import { configuredSiteUrl } from "@/lib/site-origin";

// The public pages search engines may list (LND-11). Without a known address there is nothing to list.
export default function sitemap(): MetadataRoute.Sitemap {
  const site = configuredSiteUrl();
  if (!site) return [];
  const url = (path: string) => new URL(path, site).toString();
  return [
    { url: url(paths.landing), changeFrequency: "weekly", priority: 1 },
    { url: url(paths.features), changeFrequency: "monthly" },
    // issue 31 (1.3): the price list's own page
    { url: url(paths.pricing), changeFrequency: "weekly" },
    // WEB-01: the about page
    { url: url(paths.about), changeFrequency: "monthly" },
    // VRT-02: the industry pages
    ...INDUSTRY_PAGE_KEYS.map((key) => ({ url: url(paths.industry(key)), changeFrequency: "monthly" as const })),
    // WEB-06: the status page
    { url: url(paths.status), changeFrequency: "always" },
    { url: url(paths.help), changeFrequency: "monthly" },
    // API-06: the developer documentation
    { url: url(paths.developers), changeFrequency: "monthly" },
    { url: url(paths.roadmap), changeFrequency: "monthly" },
    // WEB-07: the blog (once a post is published) and its published posts (owner's answer (998) ב)
    ...(PUBLISHED_BLOG_POSTS.length > 0 ? [{ url: url(paths.blog), changeFrequency: "weekly" as const }] : []),
    ...PUBLISHED_BLOG_POSTS.map((post) => ({ url: url(paths.blogPost(post.slug)), changeFrequency: "monthly" as const })),
    ...PUBLIC_HELP_ARTICLES.map((article) => ({ url: url(paths.helpArticle(article.slug)), changeFrequency: "monthly" as const })),
    ...LEGAL_DOCUMENTS.filter((doc) => !doc.interim).map((doc) => ({ url: url(paths.legal(doc.slug)), changeFrequency: "yearly" as const })),
  ];
}
