"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import {
  APPROVAL_KINDS,
  APPROVAL_NOTE_MAX,
  APPROVER_KINDS,
  APPROVER_ROLES,
  REQUESTER_ROLES,
  parsePercent,
  parseShekels,
  type ApprovalKind,
  type ApproverKind,
  type ApproverRole,
  type RequesterRole,
} from "./model";
import { approvalRulesPath, approvalsPath, subjectPath, SUBJECT_TYPES, type ApprovalSubject, type SubjectType } from "./paths";

// APR-01: owners and admins of a writable business whose plan holds `approvals` add rules; switching one off and removing
// one need no plan. RLS and app.approval_rules_guard refuse everyone else (42501 / feature:approvals / approval_rule:*).
// APR-02: the requests go through the definer RPCs, which judge the caller themselves.

const uuid = z.string().uuid();
const decisionArg = z.enum(["approve", "decline"]);

const is = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

function readNote(formData: FormData): { ok: true; note: string | null } | { ok: false; message: string } {
  const raw = formData.get("note");
  const note = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (note.length > APPROVAL_NOTE_MAX) return { ok: false, message: `ההערה ארוכה מדי. אפשר עד ${APPROVAL_NOTE_MAX} תווים.` };
  return { ok: true, note: note === "" ? null : note };
}

export async function addApprovalRuleAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const kind = formData.get("kind");
  const approverKind = formData.get("approver_kind");
  const approverRole = formData.get("approver_role");
  const approverUser = formData.get("approver_user_id");
  const thresholdRaw = formData.get("threshold");
  const roles = formData.getAll("requester_roles").filter((role): role is RequesterRole => is(REQUESTER_ROLES, role));
  if (!is(APPROVAL_KINDS, kind)) fieldErrors.kind = "בחרו מתי נדרש אישור.";
  if (!is(APPROVER_KINDS, approverKind)) fieldErrors.approver_kind = "בחרו מי מאשר.";
  if (roles.length === 0) fieldErrors.requester_roles = "סמנו לפחות תפקיד אחד.";
  // APR-01 credits: a credit rule's threshold is an amount too (before VAT, owner (1060) ב; 0 = every credit)
  const byAmount = kind === "quote_amount" || kind === "credit_amount";
  const threshold = typeof thresholdRaw === "string" ? (byAmount ? parseShekels(thresholdRaw) : parsePercent(thresholdRaw)) : null;
  if (threshold === null) {
    fieldErrors.threshold = byAmount ? "כתבו סכום בשקלים, למשל 5000." : "כתבו אחוז בין 0 ל-99.99, למשל 10.";
  }
  const role = approverKind === "role" ? (is(APPROVER_ROLES, approverRole) ? approverRole : null) : null;
  if (approverKind === "role" && role === null) fieldErrors.approver_role = "בחרו תפקיד.";
  const user = approverKind === "user" && typeof approverUser === "string" && uuid.safeParse(approverUser).success ? approverUser : null;
  if (approverKind === "user" && user === null) fieldErrors.approver_user_id = "בחרו משתמש.";
  // the ticked roles go back joined (formValues keeps one value per name)
  const typed = { ...formValues(formData), requester_roles: roles.join(",") };
  if (Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: typed });

  const ruleKind = kind as ApprovalKind;
  const { error } = await context.supabase.from("approval_rules").insert({
    organization_id: orgId,
    kind: ruleKind,
    threshold_bp: ruleKind === "quote_discount" ? threshold : null,
    threshold_agorot: ruleKind === "quote_amount" || ruleKind === "credit_amount" ? threshold : null,
    requester_roles: roles,
    approver_kind: approverKind as ApproverKind,
    approver_role: role as ApproverRole | null,
    approver_user_id: user,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את הכלל. נסו שוב."), { values: typed });
  revalidatePath(approvalRulesPath(orgId));
  return ok();
}

/** A rule switched off stops asking; requests made under it keep their steps. */
export async function setApprovalRuleActiveAction(orgId: string, ruleId: string, isActive: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, isActive)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("approval_rules")
    .update({ is_active: isActive === true })
    .eq("organization_id", orgId)
    .eq("id", ruleId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(approvalRulesPath(orgId));
  return ok();
}

export async function deleteApprovalRuleAction(orgId: string, ruleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("approval_rules").delete().eq("organization_id", orgId).eq("id", ruleId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(approvalRulesPath(orgId));
  return ok();
}

const subjectArg = z.enum(SUBJECT_TYPES);

function revalidateRequest(orgId: string, subject: ApprovalSubject | null) {
  revalidatePath(approvalsPath(orgId));
  if (subject) revalidatePath(subjectPath(orgId, subject));
}

/** Asks for an approval of the subject as it is now (a draft quote or order, or a deal's lines); the approvers are told. */
export async function requestApprovalAction(
  orgId: string,
  type: SubjectType,
  subjectId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!validArg(subjectArg, type)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, subjectId);
  if (!context.ok) return context;
  const note = readNote(formData);
  if (!note.ok) return fail(note.message, { values: formValues(formData) });
  const { data, error } =
    type === "quote"
      ? await context.supabase.rpc("approval_request_quote", { p_org: orgId, p_quote: subjectId, p_note: note.note })
      : await context.supabase.rpc("approval_request", { p_org: orgId, p_type: type, p_id: subjectId, p_note: note.note });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשלוח את הבקשה. נסו שוב."), { values: formValues(formData) });
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).status : null;
  revalidateRequest(orgId, { type, id: subjectId });
  if (status === "not_needed") return { ok: true, message: "לא נדרש אישור. אפשר להמשיך." };
  if (status === "approved") return { ok: true, message: "כבר יש אישור. אפשר להמשיך." };
  return { ok: true, message: "הבקשה נשלחה. נעדכן אתכם כשתהיה תשובה." };
}

/**
 * ANS-644 (owner (644) ב): asks for an approval of changing a won deal's customer to the one the edit form sent; after the
 * approval the person saves the deal again (the database lets the change through only then).
 */
export async function requestDealCustomerApprovalAction(
  orgId: string,
  dealId: string,
  contactId: string | null,
  companyId: string | null,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await actionContext(orgId, dealId, ...(contactId ? [contactId] : []), ...(companyId ? [companyId] : []));
  if (!context.ok) return context;
  const note = readNote(formData);
  if (!note.ok) return fail(note.message, { values: formValues(formData) });
  const { data, error } = await context.supabase.rpc("approval_request_deal_customer", {
    p_org: orgId,
    p_deal: dealId,
    p_contact: contactId,
    p_company: companyId,
    p_note: note.note,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשלוח את הבקשה. נסו שוב."), { values: formValues(formData) });
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).status : null;
  revalidateRequest(orgId, { type: "deal", id: dealId });
  if (status === "not_needed") return { ok: true, message: "לא נדרש אישור להחלפה הזאת. שמרו שוב." };
  if (status === "approved") return { ok: true, message: "כבר יש אישור להחלפה הזאת. שמרו שוב." };
  return { ok: true, message: "הבקשה נשלחה. אחרי האישור שמרו שוב את הלקוח החדש." };
}

const DECIDED: Record<string, string> = {
  approved: "הבקשה אושרה.",
  pending: "האישור שלכם נרשם. הבקשה מחכה גם לאישור של מאשר נוסף.",
  declined: "הבקשה נדחתה.",
  voided: "המחירים השתנו מאז הבקשה, ולכן הבקשה בוטלה. מי שביקש יכול לבקש שוב.",
};

/** Approves or declines (a decline needs a note); the subject is re-read first, and a changed price voids the request. */
export async function decideApprovalAction(
  orgId: string,
  requestId: string,
  subject: ApprovalSubject | null,
  decision: "approve" | "decline",
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!validArg(decisionArg, decision)) return fail(INVALID_ARGS);
  if (subject !== null && !validArg(subjectArg, subject?.type)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, requestId, ...(subject ? [subject.id] : []));
  if (!context.ok) return context;
  const note = readNote(formData);
  if (!note.ok) return fail(note.message, { values: formValues(formData) });
  if (decision === "decline" && note.note === null) return fail("כדי לדחות בקשה צריך לכתוב סיבה.", { fieldErrors: { note: "כתבו סיבה." }, values: formValues(formData) });
  const { data, error } = await context.supabase.rpc("approval_decide", { p_org: orgId, p_request: requestId, p_decision: decision, p_note: note.note });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את התשובה. נסו שוב."), { values: formValues(formData) });
  const answer = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  revalidateRequest(orgId, subject);
  if (answer.closed === true) return fail("על הבקשה הזאת כבר ענו, או שהיא בוטלה.");
  return { ok: true, message: DECIDED[String(answer.status)] ?? "התשובה נשמרה." };
}

export async function withdrawApprovalAction(orgId: string, requestId: string, type: SubjectType, subjectId: string): Promise<ActionResult> {
  if (!validArg(subjectArg, type)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, requestId, subjectId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("approval_withdraw", { p_org: orgId, p_request: requestId });
  if (error) return fail(dbErrorMessage(error));
  revalidateRequest(orgId, { type, id: subjectId });
  return ok();
}
