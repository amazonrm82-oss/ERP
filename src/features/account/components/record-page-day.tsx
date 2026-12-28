"use client";

import { useEffect } from "react";

import { recordPageDayAction } from "../page-day-actions";
import { jerusalemDay, pageDayDue, pageDayKey } from "../page-day";

/**
 * Owner answer (1043) ב: the first page load of the day in a business frame marks the person as seen (health score's
 * active users). Once a day per device and person; runs after the page is shown and never affects it.
 * Not rendered in a support session (the database refuses it too).
 */
export function RecordPageDay({ orgId, userId }: { orgId: string; userId: string }) {
  useEffect(() => {
    const today = jerusalemDay(new Date());
    const key = pageDayKey(userId);
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      // storage blocked: ask once per page load, the database ignores a repeat
    }
    if (!pageDayDue(stored, today)) return;
    recordPageDayAction(orgId)
      .then((keep) => {
        if (!keep) return;
        try {
          window.localStorage.setItem(key, today);
        } catch {
          // storage blocked: nothing to keep
        }
      })
      .catch(() => undefined);
  }, [orgId, userId]);
  return null;
}
