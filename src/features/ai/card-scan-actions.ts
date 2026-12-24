"use server";

import { z } from "zod";

import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { getOrgModules } from "@/features/modules/queries";
import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";

import {
  CARD_SCAN_KINDS,
  CARD_SCAN_MAX_BYTES,
  SCAN_ACTIONS,
  cardScanFields,
  cardScanProposals,
  dropBusinessContacts,
  imageBytesMatch,
  isCardScanMediaType,
  parseCardScanResult,
  scanRequestParts,
  DOCUMENT_SCAN_TEXTS,
  scanTexts,
  type CardScanProposal,
  type ScanMode,
} from "./card-scan-ai";
import { serverFirstPagePdf, takePdfCutTurn } from "./pdf-first-page-server";
import { DOCUMENT_SCAN_PAGE_MAX_BYTES, isPdfBytes } from "./pdf-limits";
import { cardScanBusinessContacts, cardScanCreateAllowed, cardScanOffered } from "./card-scan-server";
import { AI_TEXTS } from "./texts";
import { runAiAction } from "./run-server";

const kindArg = z.enum(CARD_SCAN_KINDS);

/**
 * BIZ-06: a photo of a business card read into proposed fields of a new lead or contact. The image arrives as a file in
 * FormData ("image"), only JPEG, PNG or WebP whose bytes match the claimed type, at most CARD_SCAN_MAX_BYTES (the browser
 * scales it first). Checked before any credit is taken: a signed-in member who may write in a writable business, for a
 * lead the leads module on (LEAD-08), and the create scope of the person's PRM-03 custom role for the kind. Then one AI action (card_scan, 1 credit) through runAiAction with the person's own
 * session, the image in memory only: never stored, logged or written to the usage log (owner question 744 (א)). The answer
 * is read defensively (cardScanFields' closed list: the create form's fields and AI-05's allowed custom fields, never a
 * sensitive or medical one). Nothing is saved: the person fills the form and saves it.
 */
/** What a scan answers: the proposals, and whether part of the message was not offered. */
export type ScanAnswer = { proposals: CardScanProposal[]; partial: boolean };

export async function scanCardAction(orgId: string, kind: string, form: FormData): Promise<ActionResult<ScanAnswer>> {
  return scanImage(orgId, kind, form, "card");
}

/**
 * BIZ-06 completion: one page of a document (an order form, a letter, an inquiry form) read the same way, with the
 * document_scan action (2 credits, owner (866) ב) and its own instructions: the customer's details, and the inquiry's text
 * (a lead's message; a note proposed for a contact, (868) ב). An image, or (867) ב a PDF: the browser sends only its first
 * page as a one-page PDF (the original up to 10 MB stays in the browser), and our server cuts the first page again from what
 * arrived, so the provider gets one page only. The same checks and "nothing stored, nothing saved" as the card.
 */
export async function scanDocumentAction(orgId: string, kind: string, form: FormData): Promise<ActionResult<ScanAnswer>> {
  return scanImage(orgId, kind, form, "document");
}

async function scanImage(orgId: string, kind: string, form: FormData, mode: ScanMode): Promise<ActionResult<ScanAnswer>> {
  const texts = scanTexts(mode);
  if (!validArg(kindArg, kind) || !(form instanceof FormData)) return fail(INVALID_ARGS);
  const file = form.get("image");
  if (!(file instanceof File)) return fail(INVALID_ARGS);
  const pdf = mode === "document" && file.type === "application/pdf";
  if (!pdf && !isCardScanMediaType(file.type)) return fail(texts.badType);
  const max = pdf ? DOCUMENT_SCAN_PAGE_MAX_BYTES : CARD_SCAN_MAX_BYTES;
  if (file.size === 0 || file.size > max) return fail(file.size === 0 ? texts.unreadable : texts.tooLarge);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!pdf && !imageBytesMatch(bytes, file.type as Parameters<typeof imageBytesMatch>[1])) return fail(texts.badType);
  if (pdf && !isPdfBytes(bytes)) return fail(texts.unreadable);

  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const [org, modules] = await Promise.all([getOrgContext(orgId), getOrgModules(orgId)]);
  if (!org.canWrite) return fail(texts.notAllowed);
  if (kind === "lead" && !modules.leads) return fail(texts.leadsOff);
  // review L3: PRM-03's create scope of the person's custom role for this kind (the save is judged again by the database)
  const mayCreate = await cardScanCreateAllowed(orgId, context.user.id, kind);
  if (mayCreate === null) return fail(texts.roleCheckFailed);
  if (!mayCreate) return fail(texts.notAllowed);
  // AI on and open in the business, judged before any file is parsed (the credit take judges it again)
  if (!(await cardScanOffered(orgId))) return fail(AI_TEXTS.off);

  // (867) ב: the first page only, cut here again whatever the browser sent, and only after every check above (delta
  // review)
  let page: { bytes: Uint8Array; pages: number } | null = null;
  if (pdf) {
    // review of d85f1292: parsed only in the isolated worker (memory cap, hard time limit), after the cheap pre-scan
    // review of 7ece6b2e: a per-person allowance, so one member cannot hold the one-worker queue
    if (!takePdfCutTurn(orgId, context.user.id)) return fail(DOCUMENT_SCAN_TEXTS.tooMany);
    const cut = await serverFirstPagePdf(bytes);
    if (!cut.ok) {
      if (cut.reason === "busy") return fail(DOCUMENT_SCAN_TEXTS.busy);
      return fail(cut.reason === "unreadable" ? texts.unreadable : DOCUMENT_SCAN_TEXTS.pdfUnsupported);
    }
    page = { bytes: cut.bytes, pages: cut.pages };
    if (page.bytes.length > DOCUMENT_SCAN_PAGE_MAX_BYTES) return fail(texts.tooLarge);
  }

  const [definitions, business] = await Promise.all([listFieldDefinitions(orgId, kind), cardScanBusinessContacts(orgId)]);
  const fields = cardScanFields(kind, definitions, mode);
  const parts = scanRequestParts(mode, fields);
  const base64 = Buffer.from(page ? page.bytes : bytes).toString("base64");
  const result = await runAiAction(orgId, SCAN_ACTIONS[mode], parts.input, {
    system: parts.system,
    ...(page
      ? { document: { mediaType: "application/pdf" as const, base64 } }
      : { image: { mediaType: file.type as Parameters<typeof imageBytesMatch>[1], base64 } }),
  });
  if (!result.ok) return fail(result.message);
  const parsed = parseCardScanResult(result.text, fields);
  // review fix 1: never the business's own phone or email (a letterhead, a form's header), in any field or the message
  const dropped = business ? dropBusinessContacts(parsed.values, business, fields) : { values: parsed.values, removed: false };
  const proposals = cardScanProposals(dropped.values, fields);
  if (proposals.length === 0) return fail(texts.none);
  return ok({ proposals, partial: parsed.partial || dropped.removed });
}
