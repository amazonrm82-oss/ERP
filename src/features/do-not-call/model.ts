// CNS-12 (owner 1140 א): the internal "אל תתקשר" mark of a lead's or contact's primary phone. It is the CNS-06 blocklist,
// channel 'phone'; the reasons are the blocklist's own closed lists (public.do_not_call_mark / _unmark accept only these).
import { BLOCKLIST_PERSON_REASONS, BLOCKLIST_PERSON_REMOVED_REASONS } from "@/features/consent-blocklist/model";

export const DO_NOT_CALL_KINDS = ["lead", "contact"] as const;
export type DoNotCallKind = (typeof DO_NOT_CALL_KINDS)[number];

export const DO_NOT_CALL_REASONS = BLOCKLIST_PERSON_REASONS;
export const DO_NOT_CALL_REMOVED_REASONS = BLOCKLIST_PERSON_REMOVED_REASONS;

/** Reason labels for calls (the blocklist's labels speak of marketing; these speak of phone calls). DRAFT wording. */
export const DO_NOT_CALL_REASON_LABELS: Record<(typeof DO_NOT_CALL_REASONS)[number], string> = {
  person_request: "האדם ביקש שלא יתקשרו אליו",
  complaint: "תלונה",
  legal: "דרישה משפטית",
  not_the_person: "המספר לא שייך לאדם שחשבנו",
  other: "אחר",
};

export const DO_NOT_CALL_REMOVED_REASON_LABELS: Record<(typeof DO_NOT_CALL_REMOVED_REASONS)[number], string> = {
  added_by_mistake: "סומן בטעות",
  person_consented: "האדם ביקש בעצמו שיתקשרו אליו",
  other: "אחר",
};

export const DO_NOT_CALL_LABEL = "אל תתקשר";
/** The question every call button asks before it dials a marked number. */
export const DO_NOT_CALL_CONFIRM_TITLE = "המספר מסומן 'אל תתקשר'";
export const DO_NOT_CALL_CONFIRM_TEXT = "ביקשו לא להתקשר למספר הזה. להתקשר בכל זאת רק כשיש לכך סיבה מותרת, למשל שהאדם ביקש שנחזור אליו.";

/** public.do_not_call_records reads at most this many ids a call. */
export const DO_NOT_CALL_BATCH = 200;
