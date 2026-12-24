"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addExternalCalendarAction, removeExternalCalendarAction, setExternalCalendarActiveAction } from "../actions";
import { EXTERNAL_CALENDAR_MAX, pullCodeText, type ExternalCalendarView } from "../model";

type Props = {
  orgId: string;
  calendars: (ExternalCalendarView & { lastOkText: string | null; staleText: string | null })[];
  // a provider secrets key is set (the address is kept encrypted, INT-02); without one nothing can be added
  ready: boolean;
  canWrite: boolean;
  // owner (873) ב: a viewer adds no calendar; their calendars are not read and do not count (they may still remove them)
  viewer: boolean;
};

/**
 * GAP-07 (owner (825) א): the person's external calendars (an ICS link of Google, Outlook or Apple), at most 3. They are read
 * every 30 minutes, 365 days ahead; only the busy time counts (booking pages and conflict warnings), the event names are
 * shown only to the person, and nothing is ever written back.
 */
export function ExternalCalendarsCard({ orgId, calendars, ready, canWrite, viewer }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(addExternalCalendarAction.bind(null, orgId), null);
  const formRef = useRef<HTMLFormElement>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  const full = calendars.length >= EXTERNAL_CALENDAR_MAX;

  function toggle(calendar: ExternalCalendarView) {
    setRowError(null);
    startTransition(async () => {
      const result = await setExternalCalendarActiveAction(orgId, calendar.id, !calendar.active);
      if (!result.ok) setRowError(result.message);
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-md">
        הוסיפו קישור ICS של יומן אישי (Google, Outlook או אפל), ומקסוז יראה מתי אתם תפוסים: הזמן לא יוצע בדף קביעת התור ויופיע באזהרת ההתנגשות. שמות האירועים מוצגים רק לכם; לאחרים מוצג &quot;תפוס&quot;.
        היומן נקרא כל 30 דקות, לשנה קדימה, ולא נכתב אליו דבר.
      </p>

      {calendars.length > 0 ? (
        <ul className="divide-y divide-line rounded-md border border-line">
          {calendars.map((calendar) => {
            const problem = pullCodeText(calendar.errorCode);
            return (
              <li key={calendar.id} className="flex flex-wrap items-start justify-between gap-3 p-3">
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="break-words font-medium">{calendar.label}</span>
                    {calendar.active ? null : <Badge>כבוי</Badge>}
                    {calendar.active && calendar.staleText ? <Badge tone="warning">לא נספר</Badge> : null}
                    {calendar.active && !calendar.staleText && problem && calendar.failCount > 0 ? <Badge tone="warning">לא מתעדכן</Badge> : null}
                  </p>
                  <p className="text-sm text-ink-soft" dir="ltr">
                    {calendar.host}
                  </p>
                  <p className="text-sm text-ink-soft">
                    {calendar.lastOkText ? `עודכן לאחרונה ${calendar.lastOkText}, ${calendar.eventCount} אירועים` : "עוד לא נקרא. היומן ייקרא בתוך חצי שעה."}
                    {calendar.truncated ? " (נשמרו 2,000 הראשונים)" : ""}
                  </p>
                  {calendar.unreadEvents > 0 ? (
                    <p className="text-sm text-ink-soft">אירועים שלא נקראו: {calendar.unreadEvents} (לא הצלחנו לקבוע את אזור הזמן שלהם).</p>
                  ) : null}
                  {calendar.active && calendar.staleText ? (
                    <p className="text-sm text-warning">לא נקרא מאז {calendar.staleText}. הזמנים התפוסים של היומן לא נספרים עד הקריאה המוצלחת הבאה.</p>
                  ) : null}
                  {calendar.active && problem && calendar.failCount > 0 ? <p className="text-sm text-warning">הקריאה האחרונה נכשלה: {problem}.</p> : null}
                </div>
                {canWrite || viewer ? (
                  <div className="flex flex-wrap gap-2">
                    {canWrite ? (
                      <Button size="sm" variant="secondary" disabled={pending} onClick={() => toggle(calendar)}>
                        {calendar.active ? "כיבוי" : "הפעלה"}
                      </Button>
                    ) : null}
                    <ConfirmButton
                      title={`להסיר את היומן "${calendar.label}"?`}
                      description="הקישור השמור והזמנים התפוסים שלו יימחקו מהמערכת."
                      confirmLabel="הסרה"
                      action={() => removeExternalCalendarAction(orgId, calendar.id)}
                    >
                      הסרה
                    </ConfirmButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <FormError message={rowError} />

      {viewer ? (
        <p className="text-sm text-ink-soft">בתפקיד צפייה אי אפשר לחבר יומנים חיצוניים, ויומנים שכבר חוברו לא נקראים ולא נספרים.</p>
      ) : !canWrite ? null : !ready ? (
        <p className="text-sm text-ink-soft">חיבור יומנים חיצוניים עוד לא הופעל במערכת.</p>
      ) : full ? (
        <p className="text-sm text-ink-soft">חיברתם {EXTERNAL_CALENDAR_MAX} יומנים, המספר המרבי. כדי להוסיף יומן אחר, הסירו אחד.</p>
      ) : (
        <form ref={formRef} action={formAction} noValidate className="space-y-3 border-t border-line pt-4">
          <h3 className="text-md font-semibold">הוספת יומן</h3>
          <FormError message={state && !state.ok ? state.message : null} />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="שם היומן" name="label" required maxLength={60} placeholder="למשל: היומן הפרטי" />
            <TextField
              label="קישור ICS"
              name="url"
              required
              dir="ltr"
              inputMode="url"
              autoComplete="off"
              hint="קישור סודי שמתחיל ב-https:// או ב-webcal:// (ב-Google: הגדרות היומן > הכתובת הסודית בפורמט iCal)."
            />
          </div>
          <SubmitButton pendingText="מוסיפים…">הוספה</SubmitButton>
        </form>
      )}
    </div>
  );
}
