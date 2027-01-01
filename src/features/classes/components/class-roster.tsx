"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import { DialLink } from "@/features/do-not-call/components/dial-link";
import type { FormState } from "@/lib/action-result";
import { recordPage } from "@/lib/record-types";

import { changeEnrollmentAction, enrollContactAction, setClassCapacityAction } from "../actions";
import type { EnrollmentItem } from "../queries";
import { ATTENDANCE_LABELS, CAPACITY_MAX, CAPACITY_MIN, ENROLLMENT_STATUS_LABELS } from "../schema";

type Props = {
  orgId: string;
  meetingId: string;
  capacity: number;
  // the true counts (public.class_counts): the list holds only the people the user reads
  enrolledTotal: number;
  waitingTotal: number;
  enrollments: EnrollmentItem[];
  // whoever may edit the class (the database judges each change again)
  editable: boolean;
  // the class is still ahead (enrolment open), and it has started (attendance open)
  open: boolean;
  started: boolean;
  // CNS-12: the keys `lead:<id>` / `contact:<id>` whose phone is marked "אל תתקשר"
  doNotCall?: string[];
};

/** PKG-05: a class's roster: enrol a contact, cancel, move a waiting one up, and mark who came. */
export function ClassRoster({ orgId, meetingId, capacity, enrolledTotal, waitingTotal, enrollments, editable, open, started, doNotCall = [] }: Props) {
  const [enrollState, enrollAction] = useActionState<FormState, FormData>(enrollContactAction.bind(null, orgId, meetingId), null);
  const [capacityState, capacityAction] = useActionState<FormState, FormData>(setClassCapacityAction.bind(null, orgId, meetingId), null);
  const [pickerKey, setPickerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const enrolled = enrolledTotal;
  const hidden =
    Math.max(0, enrolledTotal - enrollments.filter((e) => e.status === "enrolled").length) +
    Math.max(0, waitingTotal - enrollments.filter((e) => e.status === "waitlisted").length);
  const live = enrollments.filter((e) => e.status !== "cancelled");
  const change = (id: string, patch: Parameters<typeof changeEnrollmentAction>[3]) =>
    startTransition(async () => {
      setError(null);
      const result = await changeEnrollmentAction(orgId, meetingId, id, patch);
      if (!result.ok) setError(result.message);
    });

  return (
    <div className="space-y-5">
      {editable && open ? (
        <Card aria-labelledby="class-enroll-title">
          <CardHeader id="class-enroll-title" title="הוספת משתתף" />
          <CardBody>
            <form
              action={async (formData) => {
                enrollAction(formData);
                setPickerKey((k) => k + 1);
              }}
              noValidate
              className="space-y-3"
            >
              <ContactPicker key={pickerKey} orgId={orgId} name="contact_id" label="איש קשר" initial={null} exclude={live.filter((e) => e.kind === "contact").map((e) => e.recordId)} error={enrollState && !enrollState.ok ? enrollState.fieldErrors?.contact_id : undefined} />
              <FormError message={enrollState && !enrollState.ok ? enrollState.message : null} />
              <FormNotice message={enrollState?.ok ? enrollState.message : null} />
              <SubmitButton>הוספה לשיעור</SubmitButton>
            </form>
          </CardBody>
        </Card>
      ) : null}

      <Card aria-labelledby="class-roster-title">
        <CardHeader id="class-roster-title" title={`משתתפים (${enrolled} מתוך ${capacity})`} />
        <CardBody className="space-y-3">
          {error ? <FormError message={error} /> : null}
          {enrollments.length === 0 && hidden === 0 ? <p className="text-md text-ink-soft">עוד אין משתתפים.</p> : null}
          {hidden > 0 ? (
            <p className="text-sm text-ink-soft">
              {hidden === 1 ? "משתתף אחד בשיעור לא מופיע ברשימה" : `${hidden} משתתפים בשיעור לא מופיעים ברשימה`}, כי אין לך הרשאה לראות את הרשומות שלהם.
              הם נספרים במקומות התפוסים.
            </p>
          ) : null}
          <ul className="divide-y divide-line">
            {enrollments.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {e.name ? (
                      <Link href={recordPage(e.kind, orgId, e.recordId)} className="text-accent underline underline-offset-4">
                        {e.name}
                      </Link>
                    ) : (
                      "רשומה שאין לך הרשאה לראות"
                    )}
                    {e.phone ? (
                      <DialLink
                        tel={`tel:${e.phone.replace(/[^\d+]/g, "")}`}
                        doNotCall={doNotCall.includes(`${e.kind}:${e.recordId}`)}
                        className="ms-2 inline-flex items-center gap-1 text-sm text-ink-soft underline underline-offset-4"
                      >
                        <span dir="ltr">{e.phone}</span>
                      </DialLink>
                    ) : null}
                  </p>
                  <p className="flex flex-wrap gap-1.5">
                    <Badge tone={e.status === "enrolled" ? "success" : e.status === "waitlisted" ? "warning" : "neutral"}>{ENROLLMENT_STATUS_LABELS[e.status]}</Badge>
                    {e.attendance ? <Badge tone={e.attendance === "attended" ? "success" : "danger"}>{ATTENDANCE_LABELS[e.attendance]}</Badge> : null}
                    {e.usedEntry ? <Badge tone="neutral">ירדה כניסה מהכרטיסייה</Badge> : null}
                  </p>
                </div>
                {editable && e.status !== "cancelled" ? (
                  <div className="flex flex-wrap gap-2">
                    {e.status === "enrolled" && started ? (
                      <>
                        <Button size="sm" variant={e.attendance === "attended" ? "primary" : "secondary"} disabled={pending} aria-pressed={e.attendance === "attended"} onClick={() => change(e.id, { kind: "attendance", value: e.attendance === "attended" ? null : "attended" })}>
                          הגיע
                        </Button>
                        <Button size="sm" variant={e.attendance === "absent" ? "primary" : "secondary"} disabled={pending} aria-pressed={e.attendance === "absent"} onClick={() => change(e.id, { kind: "attendance", value: e.attendance === "absent" ? null : "absent" })}>
                          לא הגיע
                        </Button>
                      </>
                    ) : null}
                    {e.status === "waitlisted" && open && enrolled < capacity ? (
                      <Button size="sm" variant="secondary" disabled={pending} onClick={() => change(e.id, { kind: "status", value: "enrolled" })}>
                        רישום לשיעור
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => change(e.id, { kind: "status", value: "cancelled" })}>
                      ביטול השתתפות
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      {editable && open ? (
        <form action={capacityAction} noValidate>
          <Card aria-labelledby="class-capacity-title">
            <CardHeader id="class-capacity-title" title="קיבולת" />
            <CardBody className="space-y-3">
              <TextField
                label="מספר משתתפים מרבי"
                name="capacity"
                type="number"
                inputMode="numeric"
                min={CAPACITY_MIN}
                max={CAPACITY_MAX}
                step={1}
                dir="ltr"
                className="max-w-40"
                hint="אי אפשר להוריד מתחת למספר הרשומים."
                defaultValue={String(capacity)}
                error={capacityState && !capacityState.ok ? capacityState.fieldErrors?.capacity : undefined}
              />
              <FormError message={capacityState && !capacityState.ok ? capacityState.message : null} />
              <FormNotice message={capacityState?.ok ? capacityState.message : null} />
              <SubmitButton>שמירה</SubmitButton>
            </CardBody>
          </Card>
        </form>
      ) : null}
    </div>
  );
}
