import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { emailPreview } from "@/features/record-email/logic";
import { emailSignatureText, EMAIL_SIGNATURE_MAX, SIGNATURE_MARK } from "@/features/record-email/signature";

const FIXTURE: { in: string | null; out: string | null }[] = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/email-signatures.json", import.meta.url)), "utf8"),
);

describe("EML-06: the person's signature", () => {
  it("cleans a signature as app.email_signature_text does (shared fixture)", () => {
    for (const row of FIXTURE) expect(emailSignatureText(row.in), JSON.stringify(row.in)).toBe(row.out);
  });

  it("keeps at most 500 characters", () => {
    expect(emailSignatureText("א".repeat(600))).toBe("א".repeat(EMAIL_SIGNATURE_MAX));
  });

  it("is the composer's mark (chr(1) mexuz-signature chr(1))", () => {
    const migration = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261006021550_email_signature.sql", import.meta.url)), "utf8");
    expect(migration).toContain("v_sig_mark constant text := chr(1) || 'mexuz-signature' || chr(1);");
    expect(SIGNATURE_MARK).toBe(`${String.fromCharCode(1)}mexuz-signature${String.fromCharCode(1)}`);
  });

  it("stands after the template's text and before the marketing envelope's lines, never filled", () => {
    const values = { firstName: "דנה", businessName: "העסק", businessPhone: "03-1234567", businessAddress: "רחוב 1, תל אביב" };
    const service = emailPreview({ messageType: "requested_document", subject: "שלום", body: "שלום {שם פרטי}\n" }, values, "he", "{שם פרטי}\nמשה");
    expect(service.body).toBe("שלום דנה\n\n{שם פרטי}\nמשה");
    expect(service.unfilled).toEqual([]);
    const marketing = emailPreview({ messageType: "marketing", subject: "מבצע", body: "שלום {שם פרטי}" }, values, "he", "משה");
    const lines = marketing.body.split("\n");
    expect(lines[0]).toBe("שלום דנה");
    expect(lines.indexOf("משה")).toBeGreaterThan(0);
    expect(lines.indexOf("משה")).toBeLessThan(lines.findIndex((l) => l.includes("להסרה")));
    expect(emailPreview({ messageType: "marketing", subject: "x", body: "y" }, values).body).not.toContain(SIGNATURE_MARK);
  });
});
