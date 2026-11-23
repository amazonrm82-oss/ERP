"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { dbErrorMessage } from "@/lib/errors";

import { invoiceInboxPath, invoicingSettingsPath } from "./paths";
import { IMPORT_MONTHS_MAX, IMPORT_MONTHS_MIN } from "./sync";

// DOC-11 / DOC-12, with the user's own session: the database decides who may (definer functions check the rights again).

const monthsSchema = z.number().int().min(IMPORT_MONTHS_MIN).max(IMPORT_MONTHS_MAX);

/** DOC-12: start the history import of the business's provider (owners and admins). */
export async function startDocumentImportAction(orgId: string, months: number): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  if (!validArg(monthsSchema, months)) return fail(INVALID_ARGS);
  const { error } = await context.supabase.rpc("invoice_documents_import_start", { p_org: orgId, p_months: months });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(invoicingSettingsPath(orgId));
  return { ok: true, message: "הקליטה התחילה. המסמכים נקלטים ברקע, ומסמכים שלא שויכו ללקוח יחכו ברשימת \"לשיוך\"." };
}

/** DOC-11: record a document to assign on a contact the person picked. */
export async function assignInboxDocumentAction(orgId: string, itemId: string, kind: "contact" | "company", customerId: string): Promise<ActionResult> {
  if (kind !== "contact" && kind !== "company") return fail("בחרו איש קשר או חברה.");
  const context = await actionContext(orgId, itemId, customerId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc(
    "invoice_document_assign",
    kind === "contact" ? { p_org: orgId, p_item: itemId, p_contact: customerId } : { p_org: orgId, p_item: itemId, p_company: customerId },
  );
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(invoiceInboxPath(orgId));
  return { ok: true, message: kind === "contact" ? "המסמך שויך ונרשם אצל איש הקשר." : "המסמך שויך ונרשם אצל החברה." };
}

const reasonSchema = z.string().trim().min(1).max(500);

/** DOC-11 (owner (475) א): mark a document to assign as not this business's customer's, with a reason (nothing is recorded). */
export async function dismissInboxDocumentAction(orgId: string, itemId: string, reason: string): Promise<ActionResult> {
  const context = await actionContext(orgId, itemId);
  if (!context.ok) return context;
  if (!validArg(reasonSchema, reason)) return fail("כתבו למה המסמך לא שייך לעסק (עד 500 תווים).");
  const { error } = await context.supabase.rpc("invoice_document_dismiss", { p_org: orgId, p_item: itemId, p_reason: reason.trim() });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(invoiceInboxPath(orgId));
  return { ok: true, message: "המסמך הוסר מהרשימה." };
}

/** DOC-12 (owner (472) ג): an owner or admin brings one imported document into debt (the database checks the role). */
export async function clearImportedMarkAction(orgId: string, documentId: string, path: string): Promise<ActionResult> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("accounting_document_imported_clear", { p_org: orgId, p_document: documentId });
  if (error) return fail(dbErrorMessage(error));
  if (path.startsWith(`/o/${orgId}/`)) revalidatePath(path);
  return { ok: true, message: "המסמך נכלל עכשיו בחובות ובגבייה." };
}

/** DOC-06, owner (480) ג: an owner or admin clears a document's rounding review after checking it (the database checks the role). */
export async function clearRoundingReviewAction(orgId: string, documentId: string, path: string): Promise<ActionResult> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("accounting_document_rounding_clear", { p_org: orgId, p_document: documentId });
  if (error) return fail(dbErrorMessage(error));
  if (path.startsWith(`/o/${orgId}/`)) revalidatePath(path);
  return { ok: true, message: "הסימון הוסר." };
}
