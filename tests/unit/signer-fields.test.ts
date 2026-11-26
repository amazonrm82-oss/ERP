import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  SIGNER_BUILTIN_TARGETS,
  SIGNER_CF_TYPES,
  signerFieldsFrom,
  signerFieldsProblem,
  signerValuesProblem,
  signerValuesToSend,
  signerValueText,
  type SignerCustomField,
  type SignerField,
} from "@/features/document-templates/signer-fields";
import { readSignedDocumentSource, signedDocumentPdf } from "@/features/signatures/pdf";
import { publicSignatureFrom, signBodySchema } from "@/features/signatures/public";

const migrationsDir = path.join(process.cwd(), "supabase/migrations");
const migration = readFileSync(path.join(migrationsDir, readdirSync(migrationsDir).find((f) => f.endsWith("_signature_signer_fields.sql"))!), "utf8");

/** The array[...] of one `when` line of a SQL case, by its record type and kind. */
function sqlTargets(type: string, kind: string): string[] {
  const line = migration.split("\n").find((l) => l.includes(`p_record_type = '${type}' and p_kind = '${kind}'`));
  if (!line) return [];
  return [...line.slice(line.indexOf("array[")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

const FIELDS: SignerField[] = [
  { key: "id", kind: "id_number", label: "תעודת זהות", required: true, target: "billing_tax_id" },
  { key: "addr", kind: "address", label: "כתובת", required: false, target: "address_line" },
  { key: "born", kind: "date", label: "תאריך לידה", required: false },
  { key: "agree", kind: "checkbox", label: "מאשר/ת", required: true },
  { key: "plan", kind: "choice", label: "מסלול", required: false, options: ["א", "ב"], target: "cf:plan" },
];
const CUSTOM: SignerCustomField[] = [
  { key: "plan", label: "מסלול", type: "select", options: ["א", "ב", "ג"], unique: false, sensitive: false },
  { key: "code", label: "קוד", type: "text", options: [], unique: true, sensitive: false },
];

describe("SGN-05 signer fields", () => {
  it("the built-in targets and custom field types equal the database's lists", () => {
    for (const type of ["lead", "contact", "company", "deal"] as const) {
      for (const kind of ["text", "id_number", "address", "date", "checkbox", "choice"] as const) {
        expect([...(SIGNER_BUILTIN_TARGETS[type][kind] ?? [])], `${type}/${kind}`).toEqual(sqlTargets(type, kind));
      }
    }
    for (const [kind, types] of Object.entries(SIGNER_CF_TYPES)) {
      const line = migration.split("\n").find((l) => l.trim().startsWith(`when '${kind}' then array[`))!;
      expect([...line.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).slice(1)).toEqual([...types]);
    }
  });

  it("judges a template's fields as the database does", () => {
    expect(signerFieldsProblem(FIELDS, "contact", CUSTOM)).toBeNull();
    expect(signerFieldsProblem([{ ...FIELDS[0], key: "A" }], "contact", CUSTOM)).toBe("shape");
    expect(signerFieldsProblem([FIELDS[0], { ...FIELDS[1], key: "id" }], "contact", CUSTOM)).toBe("shape");
    expect(signerFieldsProblem([{ ...FIELDS[4], options: ["א"] }], "contact", CUSTOM)).toBe("shape");
    expect(signerFieldsProblem([{ ...FIELDS[1], options: ["א", "ב"] }], "contact", CUSTOM)).toBe("shape");
    expect(signerFieldsProblem([{ ...FIELDS[0], target: "email" }], "contact", CUSTOM)).toBe("target");
    expect(signerFieldsProblem([FIELDS[0]], "lead", CUSTOM)).toBe("target");
    expect(signerFieldsProblem([{ ...FIELDS[1], kind: "text", target: "cf:code" }], "contact", CUSTOM)).toBe("target");
    expect(signerFieldsProblem([{ ...FIELDS[4], options: ["א", "ד"] }], "contact", CUSTOM)).toBe("target");
    // null leaves custom field targets to the database
    expect(signerFieldsProblem([{ ...FIELDS[1], kind: "text", target: "cf:code" }], "contact", null)).toBeNull();
    expect(signerFieldsFrom([{ key: "x" }])).toEqual([]);
    expect(signerFieldsFrom(FIELDS)).toEqual(FIELDS);
  });

  it("judges the signer's values as the database does, and sends them trimmed", () => {
    const good = { id: "000000018", agree: true };
    expect(signerValuesProblem(FIELDS, good)).toBeNull();
    expect(signerValuesProblem(FIELDS, { id: "00000018", agree: true })).toBeNull();
    expect(signerValuesProblem(FIELDS, { agree: true })).toBe("id");
    expect(signerValuesProblem(FIELDS, { ...good, agree: false })).toBe("agree");
    expect(signerValuesProblem(FIELDS, { ...good, id: "123456789" })).toBe("id");
    expect(signerValuesProblem(FIELDS, { ...good, born: "2001-02-30" })).toBe("born");
    expect(signerValuesProblem(FIELDS, { ...good, born: "1899-12-31" })).toBe("born");
    expect(signerValuesProblem(FIELDS, { ...good, plan: "ג" })).toBe("plan");
    expect(signerValuesProblem(FIELDS, { ...good, addr: "x".repeat(201) })).toBe("addr");
    // review 5: 200 Hebrew letters fit (400 bytes); 4-byte characters stop at 125 (500 bytes)
    expect(signerValuesProblem(FIELDS, { ...good, addr: "א".repeat(200) })).toBeNull();
    expect(signerValuesProblem(FIELDS, { ...good, addr: String.fromCodePoint(0x1f600).repeat(125) })).toBeNull();
    expect(signerValuesProblem(FIELDS, { ...good, addr: String.fromCodePoint(0x1f600).repeat(126) })).toBe("addr");
    expect(signerValuesProblem(FIELDS, { ...good, addr: `רחוב${String.fromCharCode(0x200f)}` })).toBe("addr");
    expect(signerValuesProblem(FIELDS, { ...good, other: "x" })).toBe("other");
    expect(signerValuesToSend(FIELDS, { id: " 000000018 ", addr: "  ", agree: true })).toEqual({ id: "000000018", agree: true });
  });

  it("writes values for the PDF as the database does", () => {
    expect(signerValueText("checkbox", true)).toBe("כן");
    expect(signerValueText("checkbox", false)).toBe("לא");
    expect(signerValueText("date", "1990-05-17")).toBe("17.05.1990");
    expect(signerValueText("text", null)).toBeNull();
  });

  it("the page reads the fields and the sign body carries the values", () => {
    const page = publicSignatureFrom({
      document: { title: "טופס", body: "גוף", status: "sent", sent_at: "2026-11-01T10:00:00Z", signed_at: null, expires_at: null, fields: FIELDS.map((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== "target"))) },
      business: { name: "עסק", phone: null },
      brand: { logo: null, color: null },
      built_with: false,
      fingerprint: "a".repeat(64),
    });
    expect(page?.fields).toHaveLength(FIELDS.length);
    expect(page?.fields.every((f) => f.target === undefined)).toBe(true);
    const body = signBodySchema.safeParse({
      fingerprint: "a".repeat(64),
      signerName: "דנה",
      idNumber: null,
      signatureKind: "typed",
      signatureImage: null,
      agreed: true,
      fields: { id: "000000018", agree: true },
    });
    expect(body.success).toBe(true);
  });

  it("the signed PDF prints the fields, or that an erasure removed them", () => {
    const raw = {
      document: { title: "טופס", body: "גוף", fingerprint: "b".repeat(64) },
      business: { name: "עסק" },
      brand: {},
      signature: {
        signer_name: "דנה",
        kind: "typed",
        signed_at: "2026-11-01T10:00:00Z",
        time_zone: "Asia/Jerusalem",
        wording_version: "v1",
        fingerprint: "b".repeat(64),
        fields: [
          { label: "תאריך לידה", value: "17.05.1990" },
          { label: "כתובת", value: null },
        ],
        fields_fingerprint: "c".repeat(64),
        fields_erased: false,
      },
    };
    const read = readSignedDocumentSource(raw);
    if ("problem" in read) throw new Error(read.problem);
    const text = JSON.stringify(signedDocumentPdf(read.source, null));
    expect(text).toContain("תאריך לידה: 17.05.1990");
    expect(text).toContain("כתובת: —");
    expect(text).toContain("c".repeat(64));
    const erased = readSignedDocumentSource({ ...raw, signature: { ...raw.signature, fields: [{ label: "כתובת", value: null }], fields_erased: true } });
    if ("problem" in erased) throw new Error(erased.problem);
    expect(JSON.stringify(signedDocumentPdf(erased.source, null))).toContain("הוסרו");
  });

  it("ten fields at their largest, JSON-escaped, always fit the 8,000-character header", () => {
    const ten: SignerField[] = Array.from({ length: 10 }, (_, i) => ({ key: `f${i}`.padEnd(30, "x"), kind: "text", label: "x", required: false }));
    for (const value of [String.fromCodePoint(0x1f600).repeat(125), '"'.repeat(200), "\\".repeat(200), "א".repeat(200)]) {
      const values = Object.fromEntries(ten.map((f) => [f.key, value]));
      expect(signerValuesProblem(ten, values)).toBeNull();
      expect(Buffer.from(JSON.stringify(values), "utf8").toString("base64url").length).toBeLessThanOrEqual(8000);
    }
  });
});
