// DEAL-04 (owner 1112 א): "פתיחת פרויקט" in the close window. Pure, so unit tests and the window share it.
//
// The box is ticked to start with only when a project template would open a project for this deal by itself
// (app.deals_project_auto's rule: an active template with auto_on_won whose pipeline is empty or the deal's own; one with
// the deal's pipeline first, then the oldest). The automatic opening stays as it is, ticked or not. A ticked box never makes
// a second project: after the deal is won, public.project_create_for_won_deal makes one only while the deal holds none of
// any source (counted in the database under a per-deal lock, whoever can read it), so a template that opened one wins.

export const WON_PROJECT_LABEL = "פתיחת פרויקט";
export const WON_PROJECT_EXISTS = "לעסקה כבר יש פרויקט.";
export const WON_PROJECT_FAILED = "העסקה נסגרה, אבל הפרויקט לא נפתח. אפשר לפתוח אותו מדף העסקה.";
/** Owner (1125) ב: a closer who may not open a project in the deal owner's name gets no project in their own name. */
export const WON_PROJECT_OWNER_ONLY = "העסקה נסגרה, אבל הפרויקט לא נפתח: אין לך הרשאה לפתוח פרויקט על שם האחראי על העסקה. האחראי יכול לפתוח אותו מדף העסקה.";

/**
 * project_create_for_won_deal's refusals by reason: the window's line for each. 'refused' and anything unknown read as
 * WON_PROJECT_FAILED. Every line starts as WON_PROJECT_FAILED does, so the closer knows the deal itself was saved.
 */
const NOT_OPENED = "העסקה נסגרה, אבל הפרויקט לא נפתח";
export const WON_PROJECT_REFUSALS: Readonly<Record<string, string>> = {
  owner_only: WON_PROJECT_OWNER_ONLY,
  not_writable: `${NOT_OPENED}: העסק לא פתוח לשינויים כרגע.`,
  not_permitted: `${NOT_OPENED}: אין לך הרשאה לפתוח פרויקט.`,
  feature_off: `${NOT_OPENED}: פרויקטים לא כלולים בחבילה של העסק.`,
  module_off: `${NOT_OPENED}: מודול הפרויקטים כבוי.`,
  not_found: `${NOT_OPENED}: העסקה לא נמצאה, או שהיא בסל המחזור.`,
  not_won: `${NOT_OPENED}: העסקה לא סומנה כזכייה.`,
  template_off: `${NOT_OPENED}: תבנית הפרויקט כבויה או נמחקה. אפשר לפתוח אותו מדף העסקה.`,
};

export type AutoTemplate = { id: string; name: string; isActive: boolean; autoOnWon: boolean; autoPipelineId: string | null; createdAt: string };

/** The template that opens a project for a deal of this pipeline when it is won, or null (app.deals_project_auto's order). */
export function matchingAutoTemplate<T extends AutoTemplate>(templates: readonly T[], pipelineId: string | null): T | null {
  const fits = templates.filter((t) => t.isActive && t.autoOnWon && (t.autoPipelineId === null || t.autoPipelineId === pipelineId));
  fits.sort((a, b) => {
    const general = Number(a.autoPipelineId === null) - Number(b.autoPipelineId === null);
    if (general !== 0) return general;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return fits[0] ?? null;
}

/** Whether the box starts ticked: only while a template would open the project anyway. */
export function wonProjectDefault(templateName: string | null): boolean {
  return templateName !== null;
}

/** The hint under the box. */
export function wonProjectHint(templateName: string | null): string {
  return templateName !== null
    ? `התבנית "${templateName}" תפתח פרויקט לעסקה הזו גם בלי הסימון.`
    : "פרויקט שמקושר לעסקה, כדי לנהל בו את העבודה מול הלקוח.";
}

/**
 * The window's line for project_create_for_won_deal's answer. A project the template just opened is the one asked for:
 * nothing to say. A refusal gets its reason's line; anything else (or a failed call) the general one.
 */
export function wonProjectAnswer(answer: unknown, templateMatched: boolean): { note: string | null; opened: boolean } {
  if (answer === "created") return { note: null, opened: true };
  if (answer === "exists") return { note: templateMatched ? null : WON_PROJECT_EXISTS, opened: false };
  if (typeof answer === "string" && Object.hasOwn(WON_PROJECT_REFUSALS, answer)) return { note: WON_PROJECT_REFUSALS[answer], opened: false };
  return { note: WON_PROJECT_FAILED, opened: false };
}

