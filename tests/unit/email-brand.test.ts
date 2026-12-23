import { describe, expect, it } from "vitest";
import { brandPalette } from "@/features/branding/color";
import { emailAccent, emailHtml, emailLogoUrl } from "@/features/messaging/providers/resend";

const ORG = "11111111-1111-4111-8111-111111111111";
const OBJ = "22222222-2222-4222-8222-222222222222";
const LOGO = `https://abc.supabase.co/storage/v1/object/public/org-logos/${ORG}/${OBJ}`;

describe("customer email branding (FLD-04 / DSN-17)", () => {
  it("no brand keeps the email exactly as before", () => {
    expect(emailHtml("שלום", [], null, null)).toBe(emailHtml("שלום"));
    expect(emailHtml("שלום", [], null, { name: "העסק", logoUrl: null, color: null })).toBe(emailHtml("שלום"));
  });

  it("shows the logo with the business name as alt text, escaped", () => {
    const html = emailHtml("שלום", [], null, { name: 'דני & "בניו" <ש>', logoUrl: LOGO, color: null });
    expect(html).toContain(`<img src="${LOGO}" alt="דני &amp; &quot;בניו&quot; &lt;ש&gt;"`);
    expect(html).not.toContain("<ש>");
  });

  it("never shows a logo that is not a public org-logos object over https", () => {
    for (const url of [
      `http://abc.supabase.co/storage/v1/object/public/org-logos/${ORG}/${OBJ}`,
      `https://abc.supabase.co/storage/v1/object/public/avatars/${ORG}/${OBJ}`,
      `https://abc.supabase.co/storage/v1/object/public/org-logos/${ORG}/x.png`,
      `https://abc.supabase.co/storage/v1/object/public/org-logos/${ORG}/${OBJ}?x=1`,
      `https://evil" onerror="x/storage/v1/object/public/org-logos/${ORG}/${OBJ}`,
    ]) {
      expect(emailLogoUrl(url)).toBeNull();
      expect(emailHtml("שלום", [], null, { name: "עסק", logoUrl: url, color: null })).not.toContain("<img");
    }
    expect(emailLogoUrl(LOGO)).toBe(LOGO);
  });

  it("uses the colour corrected to pass contrast, on the header line and links only", () => {
    const pale = "#ffee00";
    const accent = brandPalette(pale, "light").accent;
    expect(accent).not.toBe(pale);
    expect(emailAccent(pale)).toBe(accent);
    const html = emailHtml("ראו https://x.test/a", ["https://x.test/a"], null, { name: "עסק", logoUrl: null, color: pale });
    expect(html).toContain(`border-bottom:3px solid ${accent}`);
    expect(html).toContain(`<a href="https://x.test/a" style="color:${accent}">`);
    expect(html).toContain(`color:${accent}">עסק</span>`);
    expect(html).not.toContain(pale);
  });

  it("ignores a colour that is not a colour", () => {
    expect(emailAccent("red;}")).toBeNull();
    expect(emailHtml("שלום", [], null, { name: "עסק", logoUrl: null, color: "red;}" })).toBe(emailHtml("שלום"));
  });
});
