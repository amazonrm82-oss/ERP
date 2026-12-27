import Link from "next/link";

import { paths } from "@/lib/paths";

import type { BlogPost } from "../content";
import { BLOG_AUDIENCE_LABELS, BLOG_DRAFT_LABEL, BLOG_KIND_LABEL_ONE, blogDate } from "../posts";
import type { HelpBlock } from "../../help/types";
import styles from "./blog.module.css";

// WEB-07: the blog's pieces. Text only (the Markdown subset of the help center); **text** is shown bold.

export function BlogMeta({ post }: { post: BlogPost }) {
  return (
    <div className={styles.meta}>
      <span>{BLOG_KIND_LABEL_ONE[post.kind]}</span>
      <span aria-hidden="true">·</span>
      <span>{BLOG_AUDIENCE_LABELS[post.audience]}</span>
      <span aria-hidden="true">·</span>
      <time dateTime={post.date}>{blogDate(post.date)}</time>
      {post.draft ? <span className={styles.draft}>{BLOG_DRAFT_LABEL}</span> : null}
    </div>
  );
}

export function BlogList({ posts }: { posts: readonly BlogPost[] }) {
  return (
    <ul className={styles.list}>
      {posts.map((post) => (
        <li key={post.slug}>
          <Link href={paths.blogPost(post.slug)} className={styles.card}>
            <h3 className="text-ln-h3">{post.title}</h3>
            <p>{post.summary}</p>
            <BlogMeta post={post} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function BlogBody({ blocks }: { blocks: HelpBlock[] }) {
  return (
    <div className={styles.body}>
      {blocks.map((block, i) => {
        if ("h" in block) return <h2 key={i}>{block.h}</h2>;
        if ("p" in block) return <p key={i}>{rich(block.p)}</p>;
        if ("note" in block)
          return (
            <p key={i} className={styles.note}>
              {rich(block.note)}
            </p>
          );
        if ("steps" in block)
          return (
            <ol key={i}>
              {block.steps.map((s) => (
                <li key={s}>{rich(s)}</li>
              ))}
            </ol>
          );
        return (
          <ul key={i}>
            {block.list.map((s) => (
              <li key={s}>{rich(s)}</li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}

function rich(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}
