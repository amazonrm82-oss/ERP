"use server";

import { branchFromForm } from "@/features/branches/model";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";

import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { isMoveRefusal, type MoveRefusal } from "@/features/custom-fields/required-move";
import { requiredForMove } from "@/features/custom-fields/required-server";
import { saveChecks } from "@/features/stage-checklists/server";
import { stageRequiredFields } from "@/features/deals/stage-required";
import { moveRecord, NO_LONGER_OPEN, STAGE_GONE } from "@/features/record-move/server";
import { customFieldsFromForm, customFieldsPatch } from "@/features/custom-fields/server";
import { actionContext } from "@/lib/action-context";
import { fail, FORM_INVALID, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { setTrashed } from "@/lib/record-trash";
import { pick } from "@/lib/validation";
import { TIME_ZONE } from "@/lib/app";
import { zoneDate } from "@/lib/format";

import { LINES_PRICES_KEPT } from "@/features/deal-lines/schema";
import { linesKeptText, quoteWinResult } from "@/features/quotes/accept-deal";
import { quotePath } from "@/features/quotes/paths";
import { DEAL_LOSS_FIELD_NAMES, dealLossSchema, type DealLoss } from "@/features/deal-loss-reasons/schema";
import { createOrderForWonDeal, dealHasOrder } from "@/features/orders/won-order";
import { wonOrderText } from "@/features/orders/won";
import { getOrgTerms } from "@/features/terminology/queries";
import { ordersPath } from "@/features/orders/paths";

import { closedAtFor, ONBOARDING_EXISTS, parseCloseWon } from "./close-window";
import { insertOnboardingTask, openOnboardingTask } from "./onboarding-server";
import { openWonProject, wonProjectState } from "./won-project-server";
import { projectsPath } from "@/features/projects/paths";
import { RECURRING_FIELD_NAMES, recurringFormSchema, shownRecurringAmount, typedDealValue, type RecurringPatch } from "./recurring";
import { createDealSchema, DEAL_CUSTOMER_APPROVAL_FIELD, DEAL_FIELD_NAMES, moveDealSchema, UPDATE_DEAL_FIELD_NAMES, updateDealSchema } from "./schema";
import { snoozeSchema } from "./snooze";
import { unusableLinkKeys } from "@/features/custom-fields/refs";
import { dealCurrencyFromForm, type DealCurrencyForm } from "@/features/deal-currency/form";
import { dealForeignView } from "@/features/deal-currency/view";
import { orgHasFeature } from "@/features/settings/queries";
import {
  COPY_CURRENCY_PARAM,
  COPY_SKIPPED_PARAM,
  copyCloseDate,
  copyCustomFields,
  copyStage,
  DUPLICATE_FIELD_NAMES,
  duplicateDealSchema,
  firstOpenStage,
  FOLLOW_UP_FIELD_NAMES,
  followUpDealSchema,
  skippedParam,
} from "./copy";

function revalidateDeal(orgId: string, dealId?: string) {
  revalidatePath(paths.deals(orgId));
  revalidatePath(paths.org(orgId));
  if (dealId) {
    revalidatePath(paths.deal(orgId, dealId));
  }
}

/**
 * DEAL-07: the deal fields and the recurring fields of a form, parsed together so every
 * field error shows at once. An empty value field is sent as null: the database then
 * fills the value from the product lines, or the first-year value of a recurring deal
 * (trigger deals_amount_auto, DLI-03).
 */
function parseDealForm<T extends { amount: number }>(
  schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  names: readonly string[],
  formData: FormData,
): { ok: true; data: T; recurring: RecurringPatch; amount: number | null } | { ok: false; state: FormState } {
  const base = schema.safeParse(pick(formData, names));
  const recurring = recurringFormSchema.safeParse(pick(formData, RECURRING_FIELD_NAMES));
  if (!base.success || !recurring.success) {
    const issues = [...(base.success ? [] : base.error.issues), ...(recurring.success ? [] : recurring.error.issues)];
    return { ok: false, state: invalid(new ZodError(issues), formData) };
  }
  return { ok: true, data: base.data, recurring: recurring.data, amount: typedDealValue(formData.get("amount"), base.data.amount) };
}

/**
 * DEAL-12: the form's currency choice, read before the amount is parsed. A foreign amount is normalized for the shekel
 * parser (which then only checks it) and is never sent as amount_agorot: the database works the shekel value out.
 */
function currencyChoice(formData: FormData): { ok: true; currency: DealCurrencyForm } | { ok: false; state: FormState } {
  const currency = dealCurrencyFromForm(formData);
  if (currency.kind === "error") {
    return { ok: false, state: fail(currency.message, { fieldErrors: { [currency.field]: currency.message }, values: formValues(formData) }) };
  }
  if (currency.kind === "foreign") formData.set("amount", String(currency.patch.foreign_amount / 100));
  return { ok: true, currency };
}

/** DEAL-12: the value columns of a deal write: a foreign pair, or the shekel amount (and a cleared pair when the form chose shekels). */
function valuePatch(currency: DealCurrencyForm, amount: number | null): Record<string, unknown> {
  if (currency.kind === "foreign") return { ...currency.patch };
  if (currency.kind === "ils") return { amount_agorot: amount, ...currency.patch };
  return { amount_agorot: amount };
}

// DEAL-12: the won window showed a foreign amount, and the deal changed since
const WON_DEAL_CHANGED = "העסקה השתנתה, פתחו את החלון מחדש.";

const SNOOZE_CLOSED = "אפשר לדחות רק עסקה פתוחה.";

export async function createDealAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  const currency = currencyChoice(formData);
  if (!currency.ok) {
    return currency.state;
  }
  const parsed = parseDealForm(createDealSchema, DEAL_FIELD_NAMES, formData);
  if (!parsed.ok) {
    return parsed.state;
  }

  // The pipeline comes from the stage, read from the database, not from the form.
  const { data: stage, error: stageError } = await context.supabase
    .from("stages")
    .select("id, pipeline_id")
    .eq("organization_id", orgId)
    .eq("id", parsed.data.stage_id)
    .maybeSingle();
  if (stageError) return fail(dbErrorMessage(stageError), { values: formValues(formData) });
  if (!stage) {
    return fail(STAGE_GONE, { values: formValues(formData) });
  }

  // FLD-09: a pipeline condition reads the stage's pipeline (set here, never taken from the browser)
  formData.set("pipeline_id", stage.pipeline_id);
  const custom = await customFieldsFromForm(orgId, "deal", formData, undefined, ["builtin:stage", "builtin:pipeline"]);
  if (!custom.ok) {
    return custom;
  }
  // BRN-01: the branch (only when the form has the field)
  const branch = branchFromForm(formData);
  if (!branch.ok) {
    return fail(branch.message, { fieldErrors: { branch_id: branch.message }, values: formValues(formData) });
  }

  // status / probability / closed_at are set by the database from the stage;
  // owner_id defaults to the creator.
  const { data, error } = await context.supabase.from("deals").insert({
    organization_id: orgId,
    name: parsed.data.name,
    ...valuePatch(currency.currency, parsed.amount),
    ...parsed.recurring,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    contact_id: parsed.data.contact_id,
    company_id: parsed.data.company_id,
    expected_close_date: parsed.data.expected_close_date,
    ...branch.patch,
    ...customFieldsPatch(custom.customFields),
  }).select("id").single();
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו ליצור את העסקה. נסו שוב."), { values: formValues(formData) });
  }

  revalidateDeal(orgId);
  if (parsed.data.contact_id) {
    revalidatePath(paths.contact(orgId, parsed.data.contact_id));
  }
  if (parsed.data.company_id) {
    revalidatePath(paths.company(orgId, parsed.data.company_id));
  }
  redirect(paths.deal(orgId, data.id));
}

/**
 * DEAL-03: the reason and competitor sent with a form, only when the form shows
 * them (a move to a lost stage, the edit form of a lost deal). Absent: undefined.
 */
function lossFromForm(formData: FormData): { ok: true; loss: DealLoss | undefined } | { ok: false; state: FormState } {
  if (!formData.has("lost_reason_id") && !formData.has("competitor")) {
    return { ok: true, loss: undefined };
  }
  const parsed = dealLossSchema.safeParse(pick(formData, DEAL_LOSS_FIELD_NAMES));
  return parsed.success ? { ok: true, loss: parsed.data } : { ok: false, state: invalid(parsed.error, formData) };
}

/**
 * Moves a deal to another stage of its pipeline (the card's stage menu). FLD-09: the same path as the
 * board and the table cell; a stage that leaves conditionally required fields empty is refused with
 * them (missing), and the menu shows them and sends them with the stage. The database logs the move.
 */
export async function moveDealAction(
  orgId: string,
  dealId: string,
  _prev: FormState | MoveRefusal,
  formData: FormData,
): Promise<FormState | MoveRefusal> {
  return moveFromForm(orgId, dealId, formData, false);
}

/** The same move, only while the deal is still open (GOL-04: the forecast's overdue list; 0 rows otherwise). */
export async function moveOpenDealAction(orgId: string, dealId: string, _prev: FormState | MoveRefusal, formData: FormData): Promise<FormState | MoveRefusal> {
  return moveFromForm(orgId, dealId, formData, true);
}

async function moveFromForm(orgId: string, dealId: string, formData: FormData, expectOpen: boolean): Promise<FormState | MoveRefusal> {
  const parsed = moveDealSchema.safeParse(pick(formData, ["stage_id"]));
  if (!parsed.success) {
    return invalid(parsed.error);
  }
  const loss = lossFromForm(formData);
  if (!loss.ok) {
    return loss.state;
  }
  const context = await actionContext(orgId, dealId, parsed.data.stage_id);
  if (!context.ok) {
    return context;
  }
  const result = await moveRecord(context.supabase, orgId, dealId, { object: "deal", stageId: parsed.data.stage_id, loss: loss.loss, expectOpen }, formData);
  if (result.ok) revalidateDeal(orgId, dealId);
  return result;
}

/** DEAL-03: the reason and competitor of a deal that was just dropped on a lost stage. */
export async function setDealLossAction(orgId: string, dealId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const parsed = dealLossSchema.safeParse(pick(formData, DEAL_LOSS_FIELD_NAMES));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const { data, error } = await context.supabase
    .from("deals")
    .update(parsed.data)
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .is("deleted_at", null)
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הסיבה. נסו שוב."), { values: formValues(formData) });
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidateDeal(orgId, dealId);
  return ok();
}

const CLOSE_TASK_FAILED = "העסקה סומנה כזכייה, אבל משימת הקליטה לא נוצרה. אפשר לנסות שוב, או לסגור ולהוסיף משימה מדף העסקה.";

/** DEAL-04: the close window asks, when it opens, whether to offer the onboarding task at all. */
export async function dealOnboardingTaskAction(orgId: string, dealId: string): Promise<ActionResult<{ open: boolean }>> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const found = await openOnboardingTask(context.supabase, orgId, dealId);
  if ("error" in found) {
    return fail(dbErrorMessage(found.error));
  }
  return ok({ open: found.open });
}

/**
 * DEAL-04, the close window: moves a deal into a won stage with the confirmed
 * amount and close date, then, when asked, adds an onboarding task linked to the
 * deal (and to its contact and company when the user can see them), all with the
 * user's session. The deal is not moved until the form is sent; cancelling leaves it.
 */
export async function closeDealWonAction(orgId: string, dealId: string, stageId: string, _prev: FormState | MoveRefusal, formData: FormData): Promise<FormState | MoveRefusal> {
  return closeWon(orgId, dealId, stageId, formData, false);
}

/** The close window for a deal that must still be open (GOL-04: the forecast's overdue list). */
export async function closeOpenDealWonAction(orgId: string, dealId: string, stageId: string, _prev: FormState | MoveRefusal, formData: FormData): Promise<FormState | MoveRefusal> {
  return closeWon(orgId, dealId, stageId, formData, true);
}

/**
 * QUO-13, the close window of an accepted quote's deal: the deal's lines become the quote's and the deal is won in one
 * transaction (public.quote_win_deal, with the user's session), so cancelling the window changes nothing. A deal lines
 * refusal keeps the old lines; the deal is still won and the answer's message carries the refusal's hint.
 */
export async function closeQuoteDealWonAction(
  orgId: string,
  quoteId: string,
  dealId: string,
  stageId: string,
  _prev: FormState | MoveRefusal,
  formData: FormData,
): Promise<FormState | MoveRefusal> {
  const checked = await actionContext(orgId, quoteId);
  if (!checked.ok) return checked;
  return closeWon(orgId, dealId, stageId, formData, true, quoteId);
}

async function closeWon(orgId: string, dealId: string, stageId: string, formData: FormData, expectOpen: boolean, quoteId?: string): Promise<FormState | MoveRefusal> {
  const context = await actionContext(orgId, dealId, stageId);
  if (!context.ok) {
    return context;
  }
  const { supabase } = context;
  const values = { values: formValues(formData) };

  const [{ data: org, error: orgError }, { data: stage, error: stageError }] = await Promise.all([
    supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle(),
    supabase.from("stages").select("id, kind, required_fields").eq("organization_id", orgId).eq("id", stageId).maybeSingle(),
  ]);
  if (orgError) return fail(dbErrorMessage(orgError), values);
  if (stageError) return fail(dbErrorMessage(stageError), values);
  if (!org) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!stage || stage.kind !== "won") return fail(STAGE_GONE, values);

  const timeZone = org.timezone || TIME_ZONE;
  const now = new Date();
  const today = zoneDate(now, timeZone);
  // DEAL-12: a deal that still holds a foreign amount keeps it; its shekel value is worked out at the won day's rate
  let keepForeign = false;
  if (formData.has("foreign_kept")) {
    const { data: fx, error: fxError } = await supabase.from("deals").select("foreign_currency").eq("organization_id", orgId).eq("id", dealId).maybeSingle();
    if (fxError) return fail(dbErrorMessage(fxError), values);
    keepForeign = fx?.foreign_currency != null;
    // the window showed a foreign amount the deal no longer holds: never write an amount the person did not see
    if (!keepForeign) return fail(WON_DEAL_CHANGED, values);
  }
  const parsed = parseCloseWon(formData, today);
  // FLD-09: the fields the won stage makes required and are empty are asked in the window itself and
  // saved in the same update; still missing: refused with them (missing), and the window shows them
  // DEAL-05: the window asks the amount itself; when the won stage requires it, it may not stay empty
  const required = await requiredForMove(orgId, "deal", dealId, { "builtin:stage": stageId }, formData, ["amount"]);
  const amountRaw = formData.get("amount");
  const amountMissing = !keepForeign && stageRequiredFields(stage.required_fields).includes("amount") && (typeof amountRaw !== "string" || amountRaw.trim() === "");
  if (parsed.success && amountMissing) {
    const amountError = { amount: "יש למלא את השדה." };
    return isMoveRefusal(required)
      ? { ...required, message: FORM_INVALID, fieldErrors: { ...required.fieldErrors, ...amountError } }
      : fail(FORM_INVALID, { fieldErrors: amountError, values: formValues(formData) });
  }
  if (!parsed.success) {
    const bad = invalid(parsed.error, formData);
    // every problem at once: the window's own fields and the asked ones
    return isMoveRefusal(required) ? { ...required, message: bad.message, fieldErrors: { ...required.fieldErrors, ...bad.fieldErrors } } : bad;
  }
  if (!required.ok) {
    return required;
  }
  // PLB-01: the checklist items the window ticked, saved before the move
  const savedChecks = await saveChecks(supabase, orgId, dealId, required.checks);
  if (!savedChecks.ok) return fail(dbErrorMessage(savedChecks.error, "לא הצלחנו לשמור את רשימת התיוג. נסו שוב."), values);
  const close = parsed.data;

  const amount = typedDealValue(formData.get("amount"), close.amount);
  const closedAt = closedAtFor(close.closedDate, today, now, timeZone);
  let moved: { id: string; contact_id: string | null; company_id: string | null }[];
  let linesKept: string | null = null;
  if (quoteId) {
    // QUO-13: the quote's lines and the move in one transaction (public.quote_win_deal)
    const { data: won, error } = await supabase.rpc("quote_win_deal", {
      p_org: orgId,
      p_quote: quoteId,
      p_stage: stageId,
      p_amount_agorot: amount,
      p_closed_at: closedAt,
      p_custom_fields: required.merge === undefined ? null : required.merge,
      // DEAL-05: the won stage's other required built-in fields (close date, contact), asked in the window
      p_columns: required.columns ?? null,
    });
    if (error) {
      if (error.hint === "quote_deal:closed") return fail(NO_LONGER_OPEN);
      return fail(error.code === "23503" ? STAGE_GONE : dbErrorMessage(error, "לא הצלחנו לסגור את העסקה. נסו שוב."), values);
    }
    // the follow-ups use the deal the database moved, which must be the deal the window was opened for
    const result = quoteWinResult(won, dealId);
    if (!result) return fail("ההצעה שייכת לעסקה אחרת מזו שבחלון. רעננו את הדף ובדקו את העסקה.");
    linesKept = result.linesHint ? linesKeptText(result.linesHint) : null;
    const read = await supabase.from("deals").select("id, contact_id, company_id").eq("organization_id", orgId).eq("id", result.deal);
    if (read.error) return fail(dbErrorMessage(read.error), values);
    moved = read.data;
    revalidatePath(quotePath(orgId, quoteId));
  } else {
    let update = supabase
      .from("deals")
      // DEAL-07: an emptied value field is sent as null, so a recurring deal gets its first-year value back
      .update({
        stage_id: stageId,
        ...(keepForeign ? {} : { amount_agorot: amount }),
        closed_at: closedAt,
        // DEAL-05: the won stage's other required built-in fields (close date, contact), asked in the window
        ...(required.columns ?? {}),
        ...(required.merge === undefined ? {} : { custom_fields: required.merge }),
      })
      .eq("organization_id", orgId)
      .eq("id", dealId)
      .is("deleted_at", null);
    if (expectOpen) update = update.eq("status", "open");
    const { data, error } = await update.select("id, contact_id, company_id");
    if (error) {
      return fail(error.code === "23503" ? STAGE_GONE : dbErrorMessage(error, "לא הצלחנו לסגור את העסקה. נסו שוב."), values);
    }
    moved = data;
  }
  if (moved.length === 0) {
    return fail(expectOpen ? NO_LONGER_OPEN : NOT_FOUND_OR_FORBIDDEN);
  }
  revalidateDeal(orgId, dealId);

  const notes: string[] = linesKept ? [linesKept] : [];
  if (close.task) {
    // one open onboarding task per deal: another window may have created one meanwhile
    const existing = await openOnboardingTask(supabase, orgId, dealId);
    if ("error" in existing) {
      return fail(`${CLOSE_TASK_FAILED} (${dbErrorMessage(existing.error)})`, values);
    }
    if (existing.open) {
      notes.push(ONBOARDING_EXISTS);
    } else {
      const deal = moved[0];
      // the window offers the deal's owner first; no choice: the task is the user's (database default)
      const taskError = await insertOnboardingTask(
        supabase,
        orgId,
        { dealId, contactId: deal.contact_id, companyId: deal.company_id, title: close.task.title, dueDate: close.task.dueDate, ownerId: close.task.ownerId },
        timeZone,
      );
      if (taskError) {
        return fail(`${CLOSE_TASK_FAILED} (${dbErrorMessage(taskError)})`, values);
      }
      revalidatePath(paths.tasks(orgId));
    }
  }
  // DEAL-04 wave 2: "what next" may also make the deal's order (ORD-01); the deal is won either way
  if (formData.get("create_order") === "on") {
    const order = await createOrderForWonDeal(supabase, orgId, dealId, quoteId);
    notes.push(wonOrderText(order, await getOrgTerms(orgId)));
    if (order.ok) revalidatePath(ordersPath(orgId));
  }
  // DEAL-04 (owner 1112 א): "פתיחת פרויקט"; never a second project (a template's automatic opening ran in this save)
  const project = await openWonProject(supabase, orgId, dealId, formData.get("open_project") === "on");
  if (project.note) notes.push(project.note);
  if (project.opened) revalidatePath(projectsPath(orgId));
  return notes.length > 0 ? { ok: true, message: notes.join(" ") } : ok();
}

/** DEAL-04 wave 2: whether the deal already has an order that is not cancelled (the close window then offers none). */
export async function dealOrderStateAction(orgId: string, dealId: string): Promise<ActionResult<{ has: boolean }>> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const found = await dealHasOrder(context.supabase, orgId, dealId);
  if ("error" in found) {
    return fail(dbErrorMessage(found.error));
  }
  return ok({ has: found.has });
}

/** DEAL-04 (owner 1112 א): whether the deal has a project, and the template that would open one by itself. */
export async function dealProjectStateAction(orgId: string, dealId: string): Promise<ActionResult<{ has: boolean; templateName: string | null }>> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const found = await wonProjectState(context.supabase, orgId, dealId);
  if ("error" in found) {
    return fail(dbErrorMessage(found.error));
  }
  return ok({ has: found.has, templateName: found.templateName });
}

/**
 * DEAL-12: the deal's foreign amount for the won window ("$1,250"), or null for a shekel deal. The window then shows it
 * read-only and sends `foreign_kept`, so the close keeps the deal foreign (its shekel value at the won day's rate).
 */
export async function dealForeignAmountAction(orgId: string, dealId: string): Promise<ActionResult<{ amountText: string } | null>> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase
    .from("deals")
    .select("foreign_currency, foreign_amount, fx_rate, fx_rate_on")
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .maybeSingle();
  if (error) return fail(dbErrorMessage(error));
  const view = data ? dealForeignView(data.foreign_currency, data.foreign_amount, data.fx_rate, data.fx_rate_on) : null;
  return ok(view ? { amountText: view.amountText } : null);
}

export async function updateDealAction(
  orgId: string,
  dealId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const currency = currencyChoice(formData);
  if (!currency.ok) {
    return currency.state;
  }
  // the recurring fields travel only with a form that shows them (DEAL-07)
  const withRecurring = formData.has("billing_kind");
  const parsed = withRecurring
    ? parseDealForm(updateDealSchema, UPDATE_DEAL_FIELD_NAMES, formData)
    : (() => {
        const plain = updateDealSchema.safeParse(pick(formData, UPDATE_DEAL_FIELD_NAMES));
        return plain.success
          ? { ok: true as const, data: plain.data, recurring: null, amount: typedDealValue(formData.get("amount"), plain.data.amount) }
          : { ok: false as const, state: invalid(plain.error, formData) };
      })();
  if (!parsed.ok) {
    return parsed.state;
  }
  const custom = await customFieldsFromForm(orgId, "deal", formData, dealId);
  if (!custom.ok) {
    return custom;
  }
  const loss = lossFromForm(formData);
  if (!loss.ok) {
    return loss.state;
  }
  // BRN-01: the branch (only when the form has the field)
  const branch = branchFromForm(formData);
  if (!branch.ok) {
    return fail(branch.message, { fieldErrors: { branch_id: branch.message }, values: formValues(formData) });
  }
  const { name, contact_id, company_id, expected_close_date } = parsed.data;
  // PL-03: a new contact or company prices only new lines; a deal with lines says so after the save
  const { data: before, error: beforeError } = await context.supabase
    .from("deals")
    .select("contact_id, company_id")
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .maybeSingle();
  if (beforeError) {
    return fail(dbErrorMessage(beforeError), { values: formValues(formData) });
  }
  const customerChanged = before !== null && (before.contact_id !== contact_id || before.company_id !== company_id);
  const { data, error } = await context.supabase
    .from("deals")
    .update({ name, contact_id, company_id, expected_close_date, ...valuePatch(currency.currency, parsed.amount), ...(parsed.recurring ?? {}), ...(loss.loss ?? {}), ...branch.patch, ...customFieldsPatch(custom.customFields) })
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .is("deleted_at", null)
    .select("id");
  if (error) {
    // ANS-644 (owner (644) ב): the won deal's new customer needs an approval; the form offers the request
    if (error.hint === "approval:deal_customer_required") {
      // the marker carries the status of the deal's latest request (none | pending | declined | ...), review L3
      const status = (error.details ?? "").trim() || "none";
      return fail(dbErrorMessage(error), { fieldErrors: { [DEAL_CUSTOMER_APPROVAL_FIELD]: status }, values: formValues(formData) });
    }
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את השינויים. נסו שוב."), { values: formValues(formData) });
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  }
  revalidateDeal(orgId, dealId);
  if (customerChanged) {
    const { count, error: linesError } = await context.supabase
      .from("deal_lines")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("deal_id", dealId);
    if (!linesError && (count ?? 0) > 0) {
      return { ok: true, message: LINES_PRICES_KEPT };
    }
  }
  return { ok: true };
}

/**
 * Postpones a deal to a day (it is not stuck before then), or clears the postponement
 * (field clear = 1). Written with the user's session: whoever may edit the deal.
 */
export async function snoozeDealAction(orgId: string, dealId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const { data: org, error: orgError } = await context.supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  if (orgError) return fail(dbErrorMessage(orgError));
  if (!org) return fail(NOT_FOUND_OR_FORBIDDEN);
  // only an open deal is postponed; a closed one is never stuck
  const { data: deal, error: dealError } = await context.supabase
    .from("deals")
    .select("status")
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .is("deleted_at", null)
    .maybeSingle();
  if (dealError) return fail(dbErrorMessage(dealError));
  if (!deal) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (deal.status !== "open") return fail(SNOOZE_CLOSED);
  let until: string | null = null;
  if (formData.get("clear") !== "1") {
    const parsed = snoozeSchema(zoneDate(new Date(), org.timezone || TIME_ZONE)).safeParse(pick(formData, ["snoozed_until"]));
    if (!parsed.success) {
      return invalid(parsed.error, formData);
    }
    until = parsed.data.snoozed_until;
  }
  const { data, error } = await context.supabase
    .from("deals")
    .update({ snoozed_until: until })
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .eq("status", "open")
    .is("deleted_at", null)
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  }
  if (data.length === 0) {
    // closed in the meantime, deleted, or not permitted
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidateDeal(orgId, dealId);
  return ok();
}

export async function trashDealAction(orgId: string, dealId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const result = await setTrashed(context.supabase, "deals", orgId, dealId, true);
  if (!result.ok) {
    return result;
  }
  revalidateDeal(orgId, dealId);
  redirect(paths.deals(orgId));
}

const COPY_FAILED = "לא הצלחנו ליצור את העסקה. נסו שוב.";
const NO_OPEN_STAGE = "בתהליך המכירה הזה אין שלב פתוח. אפשר להוסיף שלב בהגדרות.";

/**
 * DEAL-11: a copy of a deal, written with the user's session through the ordinary insert,
 * so every deal trigger applies (stage, owner = the user, team, record limit, audit,
 * automations). It carries the name ("עותק של …" by default), pipeline, amount, contact,
 * company, source, a close date that has not passed, tags and custom fields; it starts in
 * the first open stage unless the user keeps the deal's open stage. Never copied: the
 * closed state and its date, loss reason and competitor, time in stage, postponement,
 * timeline, tasks, files, followers and the deal's other contacts.
 */
export async function duplicateDealAction(orgId: string, dealId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const { supabase } = context;
  const values = { values: formValues(formData) };
  const parsed = duplicateDealSchema.safeParse(pick(formData, DUPLICATE_FIELD_NAMES));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }

  const { data: deal, error: dealError } = await supabase
    .from("deals")
    .select("id, pipeline_id, stage_id, amount_agorot, contact_id, company_id, source_id, expected_close_date, tag_ids, custom_fields, billing_kind, recurring_amount_agorot, recurring_start_date, renewal_date, amount_auto, amount_source, recurring_amount_auto, foreign_currency, foreign_amount")
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .is("deleted_at", null)
    .maybeSingle();
  if (dealError) return fail(dbErrorMessage(dealError), values);
  if (!deal) return fail(NOT_FOUND_OR_FORBIDDEN);

  const [{ data: stages, error: stagesError }, { data: org, error: orgError }, fields, currencyHeld] = await Promise.all([
    supabase.from("stages").select("id, kind").eq("organization_id", orgId).eq("pipeline_id", deal.pipeline_id).order("position", { ascending: true }),
    supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle(),
    // a failed read is an answer here, not a thrown error
    listFieldDefinitions(orgId, "deal").then(
      (definitions) => ({ definitions, error: null }),
      (error: unknown) => ({ definitions: [], error }),
    ),
    // DEAL-12: a foreign amount is copied only while the plan holds the key (a failed read copies in shekels)
    deal.foreign_currency ? orgHasFeature(orgId, "deal_currency").catch(() => false) : Promise.resolve(false),
  ]);
  if (fields.error) return fail(dbErrorMessage(fields.error), values);
  if (stagesError) return fail(dbErrorMessage(stagesError), values);
  if (orgError) return fail(dbErrorMessage(orgError), values);
  const stage = copyStage(stages, deal.stage_id, parsed.data.keep_stage);
  if (!stage) return fail(NO_OPEN_STAGE, values);
  const today = zoneDate(new Date(), org?.timezone || TIME_ZONE);

  const row = {
    organization_id: orgId,
    name: parsed.data.name,
    pipeline_id: deal.pipeline_id,
    stage_id: stage.id,
    // DEAL-07: a computed value is sent empty, so the copy is computed and stays automatic.
    // DLI-03: a copy has no product lines, so a value computed from lines is kept as a value.
    amount_agorot: deal.amount_auto === true && deal.amount_source !== "lines" ? null : deal.amount_agorot,
    // DEAL-07: a copy keeps the deal's recurring terms as they are
    billing_kind: deal.billing_kind,
    // DLI-03: an amount still empty and waiting for lines stays empty (null) in the copy
    recurring_amount_agorot: shownRecurringAmount(deal.recurring_amount_agorot, deal.recurring_amount_auto),
    recurring_start_date: deal.recurring_start_date,
    renewal_date: deal.renewal_date,
    contact_id: deal.contact_id,
    company_id: deal.company_id,
    source_id: deal.source_id,
    expected_close_date: copyCloseDate(deal.expected_close_date, today),
    tag_ids: deal.tag_ids,
    // DEAL-12: the foreign pair (the database works out the copy's shekel value at today's rate)
    ...(currencyHeld && deal.foreign_currency ? { foreign_currency: deal.foreign_currency, foreign_amount: deal.foreign_amount } : {}),
  };
  // DEAL-12: a foreign deal copied without the key goes in shekels, and the new deal's page says so
  const currencyNotice = deal.foreign_currency && !currencyHeld ? `${COPY_CURRENCY_PARAM}=ils` : null;
  // values a field no longer accepts are left out, and the new deal's page names those fields
  const custom = copyCustomFields(deal.custom_fields, fields.definitions);
  // FLD-06 part B: a record link the user cannot use (gone, in the bin, not readable) is left out and named too
  const unusable = await unusableLinkKeys(orgId, fields.definitions, custom.values);
  for (const key of unusable) delete custom.values[key];
  let skipped: string[] | "all" = [...custom.skipped, ...unusable];
  let { data, error } = await supabase.from("deals").insert({ ...row, custom_fields: custom.values }).select("id").single();
  if (error?.hint === "custom_field:invalid" || error?.hint === "custom_field:record_link") {
    // the database still refused one (its rule and the form's differ somewhere): the copy goes without custom fields
    skipped = "all";
    ({ data, error } = await supabase.from("deals").insert(row).select("id").single());
  }
  if (error || !data) {
    return fail(error ? dbErrorMessage(error, COPY_FAILED) : COPY_FAILED, values);
  }
  revalidateDeal(orgId);
  const notice = skippedParam(skipped);
  const query = [notice ? `${COPY_SKIPPED_PARAM}=${encodeURIComponent(notice)}` : null, currencyNotice].filter(Boolean).join("&");
  redirect(query ? `${paths.deal(orgId, data.id)}?${query}` : paths.deal(orgId, data.id));
}

/**
 * DEAL-11: a new open deal for the same customer (contact and company), in a pipeline the
 * user picks, with no amount and the name the user typed. When asked it points back at this
 * deal (deals.previous_deal_id; the database lets a person set it only here, once).
 */
export async function followUpDealAction(orgId: string, dealId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) {
    return context;
  }
  const { supabase } = context;
  const values = { values: formValues(formData) };
  const parsed = followUpDealSchema.safeParse(pick(formData, FOLLOW_UP_FIELD_NAMES));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }

  const [{ data: deal, error: dealError }, { data: pipeline, error: pipelineError }, { data: stages, error: stagesError }] = await Promise.all([
    supabase.from("deals").select("id, contact_id, company_id").eq("organization_id", orgId).eq("id", dealId).is("deleted_at", null).maybeSingle(),
    supabase.from("pipelines").select("id").eq("organization_id", orgId).eq("id", parsed.data.pipeline_id).is("deleted_at", null).maybeSingle(),
    supabase.from("stages").select("id, kind").eq("organization_id", orgId).eq("pipeline_id", parsed.data.pipeline_id).order("position", { ascending: true }),
  ]);
  if (dealError) return fail(dbErrorMessage(dealError), values);
  if (pipelineError) return fail(dbErrorMessage(pipelineError), values);
  if (stagesError) return fail(dbErrorMessage(stagesError), values);
  if (!deal) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!pipeline) return fail("תהליך המכירה שנבחר כבר לא קיים. רעננו את הדף ונסו שוב.", values);
  const stage = firstOpenStage(stages);
  if (!stage) return fail(NO_OPEN_STAGE, values);

  const { data, error } = await supabase
    .from("deals")
    .insert({
      organization_id: orgId,
      name: parsed.data.name,
      pipeline_id: pipeline.id,
      stage_id: stage.id,
      amount_agorot: 0,
      contact_id: deal.contact_id,
      company_id: deal.company_id,
      previous_deal_id: parsed.data.link ? deal.id : null,
    })
    .select("id")
    .single();
  if (error) {
    return fail(dbErrorMessage(error, COPY_FAILED), values);
  }
  revalidateDeal(orgId, dealId);
  if (deal.contact_id) revalidatePath(paths.contact(orgId, deal.contact_id));
  if (deal.company_id) revalidatePath(paths.company(orgId, deal.company_id));
  redirect(paths.deal(orgId, data.id));
}
