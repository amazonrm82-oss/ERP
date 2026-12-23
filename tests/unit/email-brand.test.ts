import { describe, expect, it, vi } from "vitest";
import { brandPalette } from "@/features/branding/color";
import { createResendProvider, emailAccent, emailHtml, emailLogoUrl } from "@/features/messaging/providers/resend";
import { parseComposedEmail } from "@/features/messaging/send-handler";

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

describe("the composer's logo and colour reach the HTML part (FLD-04 / DSN-17)", () => {
  const base = { to: "dana@example.com", from_name: "דני שיפוצים", subject: "שלום", text: "גוף", reply_to: null, list_unsubscribe: null, links: [], attachments: [] };
  const SUPA = "https://abc.supabase.co";

  it("parses the logo path into its public address and keeps a #rrggbb colour", () => {
    const parsed = parseComposedEmail({ ...base, logo_path: `${ORG}/${OBJ}`, brand_color: "#1e56d6" }, null, SUPA);
    expect(parsed).toMatchObject({ ok: true, content: { brand: { logoUrl: LOGO, color: "#1e56d6" } } });
  });

  it("leaves out a malformed or missing value, never failing the answer", () => {
    const none = parseComposedEmail({ ...base, logo_path: null, brand_color: null }, null, SUPA);
    expect(none?.ok).toBe(true);
    expect(none && none.ok ? none.content : {}).not.toHaveProperty("brand");
    const odd = parseComposedEmail({ ...base, logo_path: "../x", brand_color: "red" }, null, SUPA);
    expect(odd && odd.ok ? odd.content : {}).not.toHaveProperty("brand");
    const noUrl = parseComposedEmail({ ...base, logo_path: `${ORG}/${OBJ}`, brand_color: "#abcdef" }, null, null);
    expect(noUrl).toMatchObject({ ok: true, content: { brand: { logoUrl: null, color: "#abcdef" } } });
  });

  it("the adapter sends the logo in the HTML part only, the text part unchanged", async () => {
    const parsed = parseComposedEmail({ ...base, logo_path: `${ORG}/${OBJ}`, brand_color: "#1e56d6" }, null, SUPA);
    if (!parsed || !parsed.ok) throw new Error("parse");
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "x" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const provider = createResendProvider({ RESEND_API_KEY: "re_x", RESEND_FROM: "noreply@mexuz.test" }, { fetch })!;
    await provider.send({
      jobId: "33333333-3333-4333-8333-333333333333",
      organizationId: ORG,
      channel: "email",
      to: "dana@example.com",
      emailContent: { ...parsed.content, attachments: [] },
    } as unknown as Parameters<typeof provider.send>[0]);
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.html).toContain(`<img src="${LOGO}" alt="דני שיפוצים"`);
    expect(body.text).toBe("גוף");
  });
});
