import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { BlogList } from "@/features/blog/components/blog-views";
import { BLOG_KIND_LABELS, INDEXED_BLOG_POSTS } from "@/features/blog/posts";
import { BLOG_KINDS } from "@/features/blog/content";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";

// WEB-07: public and static, like /about; no database call and no cookie. Posts come from docs/blog/. The index lists only
// published posts (a draft is reached by its own address only, noindex); while none is published the index is noindex and
// out of the sitemap.
export const metadata: Metadata = publicPageMetadata({
  title: `בלוג ומדריכים | ${APP_NAME}`,
  absoluteTitle: true,
  description: "מדריכים ומאמרים קצרים לעסקים קטנים: מעקב אחרי לידים, תזכורות לתורים, כרטיסיות והצעות מחיר.",
  path: paths.blog,
  index: INDEXED_BLOG_POSTS.length > 0,
});

/** WEB-07: the blog's index of published posts, guides first and then articles, in the landing page's dark style. */
export default function BlogPage() {
  return (
    <div className={styles.page}>
      <LandingNav />
      <main id={MAIN_CONTENT_ID} className={`flex-1 ${styles.sec}`}>
        <div className={styles.wrap}>
          <span className={styles.eyebrow}>בלוג</span>
          <h1 className="mt-3 text-ln-h2">בלוג ומדריכים</h1>
          <p className={`${styles.lead} mt-4 text-ln-lead`}>רעיונות קצרים ומעשיים לעסקים קטנים, ואיך עושים אותם במערכת.</p>
          {BLOG_KINDS.map((kind) => {
            const posts = INDEXED_BLOG_POSTS.filter((post) => post.kind === kind);
            if (posts.length === 0) return null;
            return (
              <section key={kind} aria-labelledby={`blog-${kind}`} className="mt-12">
                <h2 id={`blog-${kind}`} className="text-ln-h3">
                  {BLOG_KIND_LABELS[kind]}
                </h2>
                <BlogList posts={posts} />
              </section>
            );
          })}
          {INDEXED_BLOG_POSTS.length === 0 ? <p className="mt-10">הכתבות הראשונות בדרך.</p> : null}
          <div className={styles.ctas}>
            <Link href={paths.signup} className={`${styles.btn} ${styles.primary}`}>
              הרשמה לתקופת ניסיון
            </Link>
            <Link href={paths.help} className={`${styles.btn} ${styles.ghost}`}>
              מרכז עזרה
            </Link>
          </div>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}
