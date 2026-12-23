// USR-02 (owner (823) ב): the person's switches for notification emails. Pure.

import { isNotifyEmailKind, NOTIFY_EMAIL_KINDS, type NotifyEmailKind } from "./email";

/** The kinds ticked on the form (a checkbox per kind, named notify_email_<kind>), in the list's order; unknown names ignored. */
export function notifyEmailKindsFromForm(get: (name: string) => unknown): NotifyEmailKind[] {
  return NOTIFY_EMAIL_KINDS.filter((kind) => get(`notify_email_${kind}`) === "on");
}

/** The stored column as the screen reads it (no row or anything unknown = off). */
export function notifyEmailKindsFromRow(value: unknown): NotifyEmailKind[] {
  if (!Array.isArray(value)) return [];
  return NOTIFY_EMAIL_KINDS.filter((kind) => value.some((v) => isNotifyEmailKind(v) && v === kind));
}
