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
  imageBytesMatch,
  isCardScanMediaType,
  parseCardScan,
  scanRequestParts,
  scanTexts,
  type CardScanProposal,
  type ScanMode,
} from "./card-scan-ai";
import { cardScanCreateAllowed } from "./card-scan-server";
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
export async function scanCardAction(orgId: string, kind: string, form: FormData): Promise<ActionResult<{ proposals: CardScanProposal[] }>> {
  return scanImage(orgId, kind, form, "card");
}

/**
 * BIZ-06 completion: one page of a document (an order form, a letter, an inquiry form) read the same way, with the
 * document_scan action (1 credit) and its own instructions: the customer's details, and for a lead the inquiry's text as a
 * proposed message. Images only (a PDF page is photographed or saved as an image first): the same checks, limits and
 * "nothing stored, nothing saved" as the card.
 */
export async function scanDocumentAction(orgId: string, kind: string, form: FormData): Promise<ActionResult<{ proposals: CardScanProposal[] }>> {
  return scanImage(orgId, kind, form, "document");
}

async function scanImage(orgId: string, kind: string, form: FormData, mode: ScanMode): Promise<ActionResult<{ proposals: CardScanProposal[] }>> {
  const texts = scanTexts(mode);
  if (!validArg(kindArg, kind) || !(form instanceof FormData)) return fail(INVALID_ARGS);
  const file = form.get("image");
  if (!(file instanceof File)) return fail(INVALID_ARGS);
  if (!isCardScanMediaType(file.type)) return fail(texts.badType);
  if (file.size === 0 || file.size > CARD_SCAN_MAX_BYTES) return fail(file.size === 0 ? texts.unreadable : texts.tooLarge);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!imageBytesMatch(bytes, file.type)) return fail(texts.badType);

  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const [org, modules] = await Promise.all([getOrgContext(orgId), getOrgModules(orgId)]);
  if (!org.canWrite) return fail(texts.notAllowed);
  if (kind === "lead" && !modules.leads) return fail(texts.leadsOff);
  // review L3: PRM-03's create scope of the person's custom role for this kind (the save is judged again by the database)
  const mayCreate = await cardScanCreateAllowed(orgId, context.user.id, kind);
  if (mayCreate === null) return fail(texts.roleCheckFailed);
  if (!mayCreate) return fail(texts.notAllowed);

  const definitions = await listFieldDefinitions(orgId, kind);
  const fields = cardScanFields(kind, definitions, mode);
  const parts = scanRequestParts(mode, fields);
  const result = await runAiAction(orgId, SCAN_ACTIONS[mode], parts.input, {
    system: parts.system,
    image: { mediaType: file.type, base64: Buffer.from(bytes).toString("base64") },
  });
  if (!result.ok) return fail(result.message);
  const proposals = cardScanProposals(parseCardScan(result.text, fields), fields);
  if (proposals.length === 0) return fail(texts.none);
  return ok({ proposals });
}
