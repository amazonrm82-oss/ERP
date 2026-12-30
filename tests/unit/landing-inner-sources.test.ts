import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  INNER_PAGE_SOURCES,
  innerPageSignupHref,
  innerPageSource,
  landingSource,
  pricingPageSource,
  signupClickHref,
  signupHrefWithSource,
  carriedSource,
} from "@/features/landing/measure";
import { paths } from "@/lib/paths";

// Owner's decision, 30 December 2026: the inner marketing pages' sign-up buttons count through /go/signup with the page's
// own name as the source, from a closed list; nothing in the database changes (LND-14's rules).
const read = (file: string) => readFileSync(file, "utf8");

describe("inner page sources", () => {
  it("the closed list is exactly the six names, each already in LND-14's folded shape", () => {
    expect([...INNER_PAGE_SOURCES]).toEqual(["features", "about", "clinic", "studio", "help", "pricing"]);
    for (const source of INNER_PAGE_SOURCES) {
      // the database's fold (same rule, shared fixture) keeps each name as it is
      expect(landingSource(source)).toBe(source);
      expect(carriedSource(source)).toBe(source);
    }
  });

  it("maps every listed page, every /help page and nothing else", () => {
    expect(innerPageSource("/features")).toBe("features");
    expect(innerPageSource("/about")).toBe("about");
    expect(innerPageSource("/industries/clinic")).toBe("clinic");
    expect(innerPageSource("/industries/studio")).toBe("studio");
    expect(innerPageSource("/pricing")).toBe("pricing");
    expect(innerPageSource("/help")).toBe("help");
    expect(innerPageSource("/help/leads")).toBe("help");
    expect(innerPageSource("/help/screens/leads")).toBe("help");
    expect(innerPageSource("/help/roadmap")).toBe("help");
    // query strings, fragments and a trailing slash are ignored
    expect(innerPageSource("/features?utm_source=facebook")).toBe("features");
    expect(innerPageSource("/pricing#compare")).toBe("pricing");
    expect(innerPageSource("/about/")).toBe("about");
    expect(innerPageSource("/help/?q=x")).toBe("help");
    // not in the list
    for (const path of ["/", "/industries/unknown", "/industries", "/legal/terms", "/legal/subprocessors", "/developers", "/status", "/blog", "/blog/x", "/helpful", "/signup", "/featuresx"]) {
      expect(innerPageSource(path)).toBeNull();
    }
  });

  it("an inner page's link goes through /go/signup with its source; a page outside the list keeps /signup", () => {
    expect(innerPageSignupHref(paths.features)).toBe("/go/signup?src=features");
    expect(innerPageSignupHref(paths.industry("clinic"))).toBe("/go/signup?src=clinic");
    expect(innerPageSignupHref(paths.help)).toBe("/go/signup?src=help");
    expect(innerPageSignupHref(paths.about, "0123456789abcdef")).toBe("/go/signup?src=about&ref=0123456789abcdef");
    expect(innerPageSignupHref("/legal/terms")).toBe(paths.signup);
    // /go/signup passes the page's source on to /signup unchanged (the sign-up action and /auth/callback count it)
    expect(signupHrefWithSource(carriedSource("clinic"))).toBe("/signup?src=clinic");
  });

  it("/pricing keeps a carried source and counts 'pricing' only when there is none (owner's condition on (1089) א)", () => {
    expect(pricingPageSource(undefined)).toBe("pricing");
    expect(pricingPageSource("")).toBe("pricing");
    expect(pricingPageSource("  ")).toBe("pricing");
    expect(pricingPageSource("facebook")).toBe("facebook");
    expect(pricingPageSource("Google.Ads")).toBe("google.ads");
    expect(pricingPageSource(["newsletter", "x"])).toBe("newsletter");
    expect(pricingPageSource("שלום")).toBe("other");
    expect(signupClickHref(pricingPageSource(undefined))).toBe("/go/signup?src=pricing");
  });

  it("the pages and the help center's frame pass their counting link; the plain-<a> rule keeps rel=nofollow", () => {
    expect(read("src/app/features/page.tsx")).toContain("innerPageSignupHref(paths.features)");
    expect(read("src/app/about/page.tsx")).toContain("innerPageSignupHref(paths.about)");
    const industry = read("src/features/landing/components/industry-page.tsx");
    expect(industry).toContain("innerPageSignupHref(paths.industry(page.key))");
    expect(industry).toContain("<LandingNav signupHref={signupHref} />");
    expect(industry).not.toContain("paths.signup");
    for (const file of ["src/app/features/page.tsx", "src/app/about/page.tsx"]) {
      const src = read(file);
      expect(src).toContain("<LandingNav signupHref={signupHref} />");
      expect(src).not.toContain("paths.signup");
    }
    expect(read("src/app/help/layout.tsx")).toContain("<PublicShell signupHref={innerPageSignupHref(paths.help)}>");
    expect(read("src/components/public-shell.tsx")).toContain("<LandingNav signupHref={signupHref} />");
    // legal texts and developers keep the bar's default /signup
    expect(read("src/app/legal/layout.tsx")).toContain("<PublicShell>{children}</PublicShell>");
    const sections = read("src/features/landing/components/sections.tsx");
    expect(sections).toMatch(/export function SignupLink[\s\S]*?href\.startsWith\(SIGNUP_CLICK_PATH\)[\s\S]*?<a href=\{href\} rel="nofollow"/);
  });
});
