import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { BlogBody, BlogMeta } from "@/features/blog/components/blog-views";
import blogStyles from "@/features/blog/components/blog.module.css";
import { getBlogPost, PUBLISHED_BLOG_POSTS } from "@/features/blog/posts";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";

type Props = { params: Promise<{ slug: string }> };

// WEB-07: every published post is built at build time; any other slug (an unpublished post included) is not found
export const dynamicParams = false;

export function generateStaticParams() {
  return PUBLISHED_BLOG_POSTS.map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = getBlogPost((await params).slug);
  if (!post) return {};
  // only a published post reaches here (owner's answer (998) ב)
  return publicPageMetadata({
    title: `${post.title} | ${APP_NAME}`,
    absoluteTitle: true,
    shareTitle: post.title,
    description: post.summary,
    path: paths.blogPost(post.slug),
    index: true,
    type: "article",
  });
}

/** WEB-07: one post or guide, text from docs/blog/ compiled into the code. */
export default async function BlogPostPage({ params }: Props) {
  const post = getBlogPost((await params).slug);
  if (!post) notFound();
  return (
    <div className={styles.page}>
      <LandingNav />
      <main id={MAIN_CONTENT_ID} className={`flex-1 ${styles.sec}`}>
        <article className={`${styles.wrap} ${blogStyles.article}`}>
          <Link href={paths.blog} className={blogStyles.back}>
            לכל הכתבות
          </Link>
          <h1 className="mt-6 text-ln-h2">{post.title}</h1>
          <BlogMeta post={post} />
          <p className={`${styles.lead} mt-4 text-ln-lead`}>{post.summary}</p>
          <BlogBody blocks={post.body} />
          <div className={styles.ctas}>
            <Link href={paths.signup} className={`${styles.btn} ${styles.primary}`}>
              הרשמה לתקופת ניסיון
            </Link>
            <Link href={paths.blog} className={`${styles.btn} ${styles.ghost}`}>
              עוד כתבות
            </Link>
          </div>
        </article>
      </main>
      <LandingFooter />
    </div>
  );
}
