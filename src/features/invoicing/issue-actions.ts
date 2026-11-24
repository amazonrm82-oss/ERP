"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { customerProblemsText, ISSUE_FIELD_NAMES, ISSUE_SOURCE_KINDS, issueFormSchema, issueTakesDueDate, parseIssueLines, type IssueSourceKind } from "./issue";
import { beginIssue } from "./issue-server";
import { MORNING_CHEQUE_ACCOUNT, MORNING_OFF, MORNING_PAYMENT_OTHER } from "./morning-texts";
import { MORNING_PROVIDER } from "./providers/morning";
import { morningChequeAccountMissing, morningSendsPaymentMethod } from "./providers/morning-api";
import { invoiceProviderName } from "./providers/select";
import type { InvoicePayment } from "./providers/types";
import { issueRequestPath, issueSourcePath } from "./paths";

// DOC-07 / DOC-09: issuing through the business's invoice provider, with the user's own session (DOC-17's issuers; the
// database decides).

const sourceSchema = z.object({ kind: z.enum(ISSUE_SOURCE_KINDS), id: z.guid() });

/** DOC-07: queue the document (owner (398) א: the provider is asked in the background); then to the request's page. */
export async function issueDocumentAction(
  orgId: string,
  source: { kind: IssueSourceKind; id: string },
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!validArg(sourceSchema, source)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, source.id);
  if (!context.ok) return context;
  const parsed = issueFormSchema.safeParse(pick(formData, [...ISSUE_FIELD_NAMES]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const lines = parseIssueLines(String(formData.get("lines") ?? ""));
  if (!lines.ok) return fail(lines.message, { values: formValues(formData) });
  // owner (478) ב: the payments a receipt names (ids only; the database judges them)
  const paymentIds = parsePaymentIds(String(formData.get("payment_ids") ?? "[]"));
  if (paymentIds === null) return fail("בחירת התשלומים לא תקינה. רעננו את העמוד ונסו שוב.", { values: formValues(formData) });
  // owner (501): a payment of method "other" is never sent to Morning; refused before the request is queued (the adapter
  // refuses it again). Read with the person's session; a payment they cannot read is judged by the database as before.
  if (paymentIds.length > 0 && invoiceProviderName() === MORNING_PROVIDER) {
    const { data: chosen, error: chosenError } = await context.supabase
      .from("payments")
      .select("method, cheque_account")
      .eq("organization_id", orgId)
      .in("id", paymentIds);
    if (chosenError) return fail(dbErrorMessage(chosenError), { values: formValues(formData) });
    if ((chosen ?? []).some((payment) => !morningSendsPaymentMethod(payment.method))) {
      return fail(MORNING_PAYMENT_OTHER, { values: formValues(formData) });
    }
    // owner (502): Morning refuses a cheque without its account number; refused here, before queueing (the adapter again)
    if ((chosen ?? []).some((payment) => morningChequeAccountMissing({ method: payment.method as InvoicePayment["method"], cheque: { number: null, bank: null, bankName: null, branch: null, account: payment.cheque_account, dueDate: null } }))) {
      return fail(MORNING_CHEQUE_ACCOUNT, { values: formValues(formData) });
    }
  }
  const dueDate = issueTakesDueDate(parsed.data.doc_type) && parsed.data.due_date !== "" ? parsed.data.due_date : null;
  const outcome = await beginIssue(context.supabase, orgId, {
    key: parsed.data.key,
    kind: source.kind,
    id: source.id,
    doc: {
      doc_type: parsed.data.doc_type,
      doc_date: parsed.data.doc_date,
      due_date: dueDate,
      prices_include_vat: formData.get("prices_include_vat") === "true",
      lines: lines.lines,
      ...(paymentIds.length > 0 ? { payment_ids: paymentIds } : {}),
    },
  });
  const values = formValues(formData);
  switch (outcome.status) {
    case "error":
      // owner (479) ב: Morning switched off says so plainly
      if (outcome.error.hint === "invoice:provider" && invoiceProviderName() === MORNING_PROVIDER) return fail(MORNING_OFF, { values });
      return fail(dbErrorMessage(outcome.error), { values });
    case "blocked":
      return fail(["אי אפשר להפיק עדיין:", ...customerProblemsText(outcome.problems)].join(" "), { values });
    case "failed":
      return fail("תשובה לא צפויה. נסו שוב.", { values });
    case "queued":
      break;
  }
  // owner (398) א: the provider is asked in the background; the request's page shows it waiting, then the document. A reload
  // within 15 minutes reached the person's earlier request (rule 5): the page says so.
  revalidatePath(issueSourcePath(orgId, source.kind, source.id));
  redirect(issueRequestPath(orgId, outcome.requestId, outcome.reused));
}

const paymentIdsSchema = z.array(z.guid()).max(20);

function parsePaymentIds(json: string): string[] | null {
  try {
    const parsed = paymentIdsSchema.safeParse(JSON.parse(json));
    return parsed.success ? [...new Set(parsed.data)] : null;
  } catch {
    return null;
  }
}
