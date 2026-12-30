import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// next/image needs the build's image loader; a plain <img> is enough to read the markup
vi.mock("next/image", () => ({ default: (props: { alt: string }) => createElement("img", { alt: props.alt }) }));

import AboutPage, { metadata } from "@/app/about/page";
import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { ABOUT_DRAFT, ABOUT_LEAD, ABOUT_SECTIONS, ABOUT_TITLE } from "@/features/landing/about";
import { FAQ, MARQUEE_KINDS } from "@/features/landing/components/sections";
import { paths } from "@/lib/paths";

// WEB-01 (owner (512) א): the public "אודות" page, static, in the landing family.

const read = (path: string) => readFileSync(path, "utf8");

describe("the about page", () => {
  it("keeps its texts as a marked draft", () => {
    expect(ABOUT_DRAFT).toBe(true);
    expect(read("src/features/landing/about.ts")).toContain("DRAFT");
    expect(ABOUT_SECTIONS.length).toBeGreaterThan(0);
  });

  it("renders the title, the lead, every section, the landing frame and the main target", () => {
    const html = renderToStaticMarkup(createElement(AboutPage));
    expect(html).toContain(ABOUT_TITLE);
    expect(html).toContain(ABOUT_LEAD);
    for (const section of ABOUT_SECTIONS) {
      expect(html).toContain(section.title);
      for (const text of section.paragraphs) expect(html).toContain(text.replace(/"/g, "&quot;"));
    }
    expect(html).toContain(`<main id="${MAIN_CONTENT_ID}"`);
    // owner, 30 December 2026: the sign-up buttons count through /go/signup with src=about
    expect(html).toContain(`href="/go/signup?src=about" rel="nofollow"`);
    expect(html).not.toContain(`href="${paths.signup}"`);
    expect(html).toContain(`href="${paths.about}"`);
  });

  it("is static: no database, cookie, header or storage use", () => {
    const code = read("src/app/about/page.tsx") + read("src/features/landing/about.ts");
    expect(code).not.toMatch(/supabase|cookies\(|headers\(|fetch\(|localStorage|sessionStorage/);
  });

  it("restates only facts the landing page already says", () => {
    const text = [ABOUT_LEAD, ...ABOUT_SECTIONS.flatMap((s) => s.paragraphs)].join(" ");
    // no number on the page beyond what the landing says (none), no price
    expect(text).not.toMatch(/\d|₪|ש"ח/);
    // the kinds of business named are from the landing strip; the data location is the FAQ's own sentence
    for (const kind of ["מספרות", "קליניקות", "קבלנים", "סטודיו ואולפנים", "מכוני כושר", "משרדי תיווך"]) expect(MARQUEE_KINDS).toContain(kind);
    expect(FAQ.some((item) => item.a.includes("באיחוד האירופי (אירלנד)"))).toBe(true);
  });

  it("is indexed with its own canonical", () => {
    expect(metadata.alternates?.canonical).toBe("/about");
    expect(metadata.robots).toEqual({ index: true, follow: true });
  });
});
