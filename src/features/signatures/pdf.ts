// SGN-02: the signed document as a PDF: the business on the letterhead, the document's title and its filled text as the
// customer read it, then the signature block (name, the drawn signature or the typed name, the time in the business's zone,
// the wording version and the fingerprint of what was signed). Pure, so it is unit-tested; the server renders it
// (pdf-server.ts) with src/features/pdf/.

import { z } from "zod";

import { parseNote, type Inline } from "@/features/activities/markdown";
import { ltr, type PdfBlock, type PdfDocument, type PdfLine, type PdfLogo } from "@/features/pdf/document";
import { checkSignaturePng, inPersonLine, signedAtText, type SignatureProblem } from "@/features/quotes/signed-pdf";
import { SIGNATURE_IMAGE, SIGNATURE_IMAGE_MAX } from "@/features/quotes/decision";
import { BASE_LOCALE, isCustomerLocale, type CustomerLocale } from "@/features/customer-locale/locale";
import { legalTranslationLines, pdfLocaleFields, pdfWords } from "@/features/customer-locale/pdf";

import { SIGN_WORDING_VERSION } from "./public";


/** What a signed PDF is rendered from (public.signature_pdf_public / signature_pdf_allowed). */
export type SignedDocumentSource = {
  title: string;
  body: string;
  // (234) ב: a person's erasure changed the text after it was signed
  textErased: boolean;
  // delta review: the fingerprint of the text as the render read it, passed back when storing (the database refuses a
  // render of a text that changed since); the PDF prints signature.fingerprint, the evidence of what was signed
  textFingerprint: string;
  business: { name: string; taxId: string | null; phone: string | null; email: string | null };
  logoPath: string | null;
  color: string | null;
  signature: {
    signerName: string;
    idNumber: string | null;
    kind: "drawn" | "typed";
    image: Uint8Array | null;
    signedAt: string;
    timeZone: string;
    wordingVersion: string;
    // review 5: the stored text of that version (app.signature_wording_versions), null when it is not registered
    wording: string | null;
    fingerprint: string;
    // SGN-07: signed face to face on the rep's device, and the rep's name (null when the profile has none)
    inPerson: { repName: string | null } | null;
    // SGN-05: what the signer filled in (label and value as printed; null = left empty), the fingerprint of the document
    // with those values, and whether an erasure removed them
    fields: { label: string; value: string | null }[];
    fieldsFingerprint: string | null;
    fieldsErased: boolean;
  };
};

const optional = (max: number) => z.string().max(max).nullable().optional();

const sourceSchema = z.object({
  document: z.object({
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(30000),
    text_erased: z.boolean().optional(),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }),
  business: z.object({ name: z.string().min(1).max(200), tax_id: optional(40), phone: optional(40), email: optional(254) }),
  brand: z.object({ logo: optional(300), color: optional(20) }),
  signature: z.object({
    signer_name: z.string().min(1).max(200),
    id_number: optional(12),
    kind: z.enum(["drawn", "typed"]),
    image: z.string().max(SIGNATURE_IMAGE_MAX).regex(SIGNATURE_IMAGE).nullable().optional(),
    signed_at: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
    time_zone: z.string().min(1).max(64),
    wording_version: z.string().min(1).max(40),
    wording: z.string().min(1).max(2000).nullable().optional(),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    in_person: z.boolean().optional(),
    in_person_by_name: z.string().min(1).max(200).nullable().optional(),
    fields: z.array(z.object({ label: z.string().min(1).max(80), value: z.string().max(300).nullable() })).max(10).optional(),
    fields_fingerprint: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
    fields_erased: z.boolean().optional(),
  }),
});

/** The database's answer as the PDF's source, or why it cannot be used ("shape", or the drawn image's problem). */
/**
 * HEB-07 (681) ב: the language of the customer's signed PDF, from public.signature_pdf_public's answer (`locale`, 021470: the
 * live person's language, else the link's, else Hebrew). Only a language we have a file for; anything else is Hebrew.
 */
export function signaturePdfLocale(raw: Record<string, unknown> | null | undefined): CustomerLocale {
  const value = raw?.locale;
  return isCustomerLocale(value) ? value : BASE_LOCALE;
}

export function readSignedDocumentSource(raw: unknown): { source: SignedDocumentSource } | { problem: "shape" | SignatureProblem } {
  const parsed = sourceSchema.safeParse(raw);
  if (!parsed.success) return { problem: "shape" };
  const r = parsed.data;
  let image: Uint8Array | null = null;
  if (r.signature.kind === "drawn") {
    if (!r.signature.image) return { problem: "format" };
    const checked = checkSignaturePng(r.signature.image);
    if ("problem" in checked) return checked;
    image = checked.bytes;
  }
  return {
    source: {
      title: r.document.title,
      body: r.document.body,
      textErased: r.document.text_erased === true,
      textFingerprint: r.document.fingerprint ?? r.signature.fingerprint,
      business: { name: r.business.name, taxId: r.business.tax_id ?? null, phone: r.business.phone ?? null, email: r.business.email ?? null },
      logoPath: r.brand.logo ?? null,
      color: r.brand.color ?? null,
      signature: {
        signerName: r.signature.signer_name,
        idNumber: r.signature.id_number ?? null,
        kind: r.signature.kind,
        image,
        signedAt: r.signature.signed_at,
        timeZone: r.signature.time_zone,
        wordingVersion: r.signature.wording_version,
        wording: r.signature.wording ?? null,
        fingerprint: r.signature.fingerprint,
        inPerson: r.signature.in_person === true ? { repName: r.signature.in_person_by_name ?? null } : null,
        fields: r.signature.fields ?? [],
        fieldsFingerprint: r.signature.fields_fingerprint ?? null,
        fieldsErased: r.signature.fields_erased === true,
      },
    },
  };
}

/** The plain text of REC-04 inline marks (a link keeps its address, a mention its name). */
function inlineText(parts: readonly Inline[]): string {
  return parts
    .map((part) => {
      if (part.kind === "text") return part.text;
      if (part.kind === "mention") return `@${part.name}`;
      if (part.kind === "bold") return inlineText(part.children);
      const words = inlineText(part.children);
      const address = part.href.replace(/^(mailto|tel):/, "");
      return words === address ? ltr(address) : `${words} (${ltr(address)})`;
    })
    .join("");
}

const wholeBold = (parts: readonly Inline[]) => parts.length > 0 && parts.every((part) => part.kind === "bold" || (part.kind === "text" && part.text.trim() === ""));

/** The document's text (REC-04's cleaned Markdown) as PDF paragraphs: one per line, a line all in bold printed bold. */
export function bodyBlocks(body: string): PdfBlock[] {
  const blocks: PdfBlock[] = [];
  for (const block of parseNote(body)) {
    if (block.kind === "paragraph") {
      for (const line of block.lines) {
        const text = inlineText(line).trim();
        if (text) blocks.push({ kind: "paragraph", text, bold: wholeBold(line) || undefined });
      }
    } else if (block.kind === "bullets") {
      for (const item of block.items) blocks.push({ kind: "paragraph", text: `• ${inlineText(item).trim()}` });
    } else {
      block.items.forEach((item, index) => blocks.push({ kind: "paragraph", text: `${block.start + index}. ${inlineText(item).trim()}` }));
    }
  }
  return blocks;
}

/** The signed document. HEB-07 (681) ב: in the customer's language (`locale`); the document's own text, title and the
 * signed wording are printed as they are (owner (680) ב: the Hebrew wording with its draft translation under it). */
export function signedDocumentPdf(source: SignedDocumentSource, logo: PdfLogo | null, locale?: CustomerLocale): PdfDocument {
  const { texts } = pdfWords(locale);
  const p = texts.pdf;
  const s = source.signature;
  const from: PdfLine[] = [{ text: source.business.name, bold: true }];
  if (source.business.taxId) from.push({ text: p.docTaxId(ltr(source.business.taxId)), muted: true });
  if (source.business.phone) from.push({ text: ltr(source.business.phone), muted: true });
  if (source.business.email) from.push({ text: ltr(source.business.email), muted: true });
  // the stored text of the version that was signed, never today's constant
  const wording = s.wording ? p.wordingWithText(ltr(s.wordingVersion), s.wording) : p.wordingVersion(ltr(s.wordingVersion));
  // the draft translation only of the wording it translates (today's version)
  const translation = s.wording && s.wordingVersion === SIGN_WORDING_VERSION ? legalTranslationLines(texts.legal, texts.sign.wordingTranslation) : [];
  const facts: PdfLine[] = [{ text: p.signerName(s.signerName), bold: true }];
  if (s.idNumber) facts.push({ text: p.idNumber(ltr(s.idNumber)) });
  // SGN-05: the fields the signer filled in, as signed (their labels are the business's own words)
  if (s.fieldsErased) {
    facts.push({ text: p.fieldsErased });
  } else {
    for (const field of s.fields) facts.push({ text: `${field.label}: ${field.value ?? "—"}` });
  }
  facts.push(
    { text: p.signedAt(signedAtText(s.signedAt, s.timeZone, locale)) },
    ...(s.inPerson ? [{ text: inPersonLine(s.inPerson, locale) }] : []),
    { text: wording, muted: true, size: 8.5 },
    ...translation,
    { text: p.docFingerprint(ltr(s.fingerprint)), muted: true, size: 7.5 },
    ...(s.fieldsFingerprint ? [{ text: p.docFieldsFingerprint(ltr(s.fieldsFingerprint)), muted: true, size: 7.5 }] : []),
  );
  return {
    title: p.signedDocTitle(source.title),
    heading: source.title,
    color: source.color,
    logo,
    from,
    meta: [{ text: p.signedDocMark, bold: true, accent: true }],
    blocks: [
      ...bodyBlocks(source.body),
      ...(source.textErased ? [{ kind: "paragraph" as const, text: texts.sign.textErased }] : []),
      { kind: "rule" },
      {
        kind: "signature",
        title: p.signedDocHeading,
        image: s.image ? { data: s.image, kind: "png" } : null,
        typedName: s.kind === "typed" ? s.signerName : null,
        lines: facts,
      },
    ],
    pageNote: p.signedDocPageNote(source.title),
    ...pdfLocaleFields(locale),
  };
}
