"use server";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { siteOrigin } from "@/lib/site-origin";

import { DOCUMENT_LINK_TOKEN, publicDocumentPath } from "./public";

// DOC-15: the customer's document link, with the user's session. The database decides who may (whoever records or issues
// documents, for a document they read; a new link only for an active document whose record is live, in a writable business
// with the `documents` key).

const CANNOT = "אין לכם הרשאה לשלוח את המסמך הזה ללקוח.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));

/** `exists`: a link was made and not turned off; `active`: it opens now (it can exist and not open, e.g. a binned record or the
 * documents key off, and must still be turned off so it never comes back). */
export type DocumentLinkStatus = { exists: boolean; active: boolean; reason: DocumentLinkDormantReason | null; createdAt: string | null };

/** Why a link that exists does not open now, when the database can tell. */
export type DocumentLinkDormantReason = "pages_closed" | "feature_off" | "record_gone";
const REASONS: readonly string[] = ["pages_closed", "feature_off", "record_gone"];

/** Whether the document has a working link, and since when. */
export async function documentLinkStatusAction(orgId: string, documentId: string): Promise<ActionResult<DocumentLinkStatus>> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("document_link_status", { p_org: orgId, p_document: documentId });
  if (error) return fail(writeError(error));
  const answer = (data ?? {}) as { exists?: unknown; usable?: unknown; reason?: unknown; created_at?: unknown };
  const exists = answer.exists === true;
  const active = exists && answer.usable === true;
  const reason = exists && !active && typeof answer.reason === "string" && REASONS.includes(answer.reason) ? (answer.reason as DocumentLinkDormantReason) : null;
  return ok({ exists, active, reason, createdAt: typeof answer.created_at === "string" ? answer.created_at : null });
}

/** A new link (public.document_link_create). The address is returned once: only its hash is kept; the previous link stops. */
export async function createDocumentLinkAction(orgId: string, documentId: string): Promise<ActionResult<{ url: string }>> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("document_link_create", { p_org: orgId, p_document: documentId });
  if (error) return fail(writeError(error));
  if (typeof data !== "string" || !DOCUMENT_LINK_TOKEN.test(data)) return fail("לא הצלחנו ליצור קישור. נסו שוב.");
  return ok({ url: `${await siteOrigin()}${publicDocumentPath(data)}` });
}

/** Turns the document's link off; the page answers "not found" from now on. */
export async function revokeDocumentLinkAction(orgId: string, documentId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("document_link_revoke", { p_org: orgId, p_document: documentId });
  if (error) return fail(writeError(error));
  return ok();
}

/** DOC-15 part 3: one email of the document's link through our system (public.document_message_send); queued, sent by the worker. */
export async function sendDocumentEmailAction(orgId: string, documentId: string): Promise<ActionResult<{ paused: boolean }>> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("document_message_send", { p_org: orgId, p_document: documentId });
  if (error) {
    // HEB-07, owner (687) ב: the send rolled back, so the owners and admins are told by a separate call, which judges again
    // that the English template is really missing for this document's customer; a failure there changes nothing here
    if (error.hint === "document_message:no_english_template") {
      await context.supabase.rpc("document_english_template_missing", { p_org: orgId, p_document: documentId });
    }
    return fail(writeError(error));
  }
  const answer = (data ?? {}) as { paused?: unknown };
  return ok({ paused: answer.paused === true });
}

export type DocumentEmailState = "waiting" | "sent" | "not_sent";
export type DocumentEmail = { id: string; createdAt: string; automatic: boolean; channel: "email" | "sms"; state: DocumentEmailState; reason: string | null };
const EMAIL_STATES: readonly string[] = ["waiting", "sent", "not_sent"];

/** The document's messages (email and SMS) of the last 30 days (public.document_message_queue): channel, state and reason only, never an address. */
export async function documentEmailsAction(orgId: string, documentId: string): Promise<ActionResult<DocumentEmail[]>> {
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("document_message_queue", { p_org: orgId, p_document: documentId });
  if (error) return fail(writeError(error));
  const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
  return ok(
    rows.flatMap((row) =>
      typeof row.job_id === "string" && typeof row.created_at === "string" && typeof row.state === "string" && EMAIL_STATES.includes(row.state)
        ? [
            {
              id: row.job_id,
              createdAt: row.created_at,
              automatic: row.automatic === true,
              channel: row.channel === "sms" ? ("sms" as const) : ("email" as const),
              state: row.state as DocumentEmailState,
              reason: typeof row.reason === "string" ? row.reason : null,
            },
          ]
        : [],
    ),
  );
}
