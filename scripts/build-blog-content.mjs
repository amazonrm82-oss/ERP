// WEB-07: builds src/features/blog/content.generated.ts from the Markdown files of docs/blog/.
//
//   node scripts/build-blog-content.mjs          write the file
//   node scripts/build-blog-content.mjs --check  exit 1 when the file is not current (the unit test checks the same)
//
// Run it after every change under docs/blog/ and commit both. The app never reads docs/ at run time: the blog is compiled
// into the bundle, so /blog stays static and nothing on Vercel needs the docs folder. The Markdown subset is the help
// center's (src/features/help/content.ts); the blog's rules are src/features/blog/content.ts (Node runs both with type stripping).

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const blogDir = join(root, "docs", "blog");
const target = join(root, "src", "features", "blog", "content.generated.ts");

const help = await import(pathToFileURL(join(root, "src", "features", "help", "content.ts")).href);
const { buildBlogContent, renderBlogModule } = await import(pathToFileURL(join(root, "src", "features", "blog", "content.ts")).href);

const files = readdirSync(blogDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
  .map((entry) => ({ path: entry.name, source: readFileSync(join(blogDir, entry.name), "utf8") }));

const parsers = { splitFrontmatter: help.splitFrontmatter, checkKeys: help.checkKeys, parseBlocks: help.parseBlocks };
const text = renderBlogModule(buildBlogContent(files, parsers));

if (process.argv.includes("--check")) {
  const current = readFileSync(target, "utf8");
  if (current !== text) {
    console.error("src/features/blog/content.generated.ts is not current: run node scripts/build-blog-content.mjs");
    process.exit(1);
  }
  console.log("blog content is current");
} else {
  writeFileSync(target, text);
  console.log(`wrote ${relative(root, target)}`);
}
