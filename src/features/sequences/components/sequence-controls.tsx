"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SearchPicker, type SearchPickerChoice } from "@/components/ui/search-picker";

import { deleteSequenceAction, enrollRecordAction, enrollSegmentAction, searchSequenceRecordsAction, setSequenceStatusAction, unenrollAction } from "../actions";
import type { SequenceObject, SequenceStatus } from "../model";
import { sequencesPath } from "../paths";

type Props = {
  orgId: string;
  sequenceId: string;
  status: SequenceStatus;
  objectType: SequenceObject;
  canWrite: boolean;
  canManage: boolean;
  // owner (991) ב: owners, admins and managers enroll (managers only records they read; the database judges every id)
  canEnroll: boolean;
  segments: { value: string; label: string }[];
};

/** Start, pause, resume, archive and delete a draft; enroll from a segment or one record by hand (CMP-04). */
export function SequenceControls({ orgId, sequenceId, status, objectType, canWrite, canManage, canEnroll, segments }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [segment, setSegment] = useState("");
  const [picked, setPicked] = useState<SearchPickerChoice>(null);
  const search = useCallback((query: string) => searchSequenceRecordsAction(orgId, objectType, query), [orgId, objectType]);

  function run(task: () => Promise<{ ok: boolean; message?: string }>, done?: string) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await task();
      if (!result.ok) setError(result.message ?? "הפעולה נכשלה. נסו שוב.");
      else {
        setNotice(result.message ?? done ?? null);
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-4">
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          {status === "draft" || status === "paused" ? (
            <Button loading={pending} onClick={() => run(() => setSequenceStatusAction(orgId, sequenceId, "active"), status === "draft" ? "הרצף הופעל." : "הרצף חודש.")}>
              {status === "draft" ? "הפעלת הרצף" : "חידוש"}
            </Button>
          ) : null}
          {status === "active" ? (
            <Button variant="secondary" loading={pending} onClick={() => run(() => setSequenceStatusAction(orgId, sequenceId, "paused"), "הרצף הושהה.")}>
              השהיה
            </Button>
          ) : null}
          {status === "active" || status === "paused" ? (
            <p className="w-full text-sm text-ink-soft">השהיה עוצרת גם הודעות שכבר ממתינות לשליחה. כשמחדשים, כל הודעה כזו נשלחת פעם אחת, והרצף ממשיך מאותו שלב.</p>
          ) : null}
          {status === "active" || status === "paused" ? (
            <ConfirmButton
              variant="danger"
              size="md"
              title="להעביר את הרצף לארכיון?"
              description="כל הרשומות ברצף ייעצרו, וההודעות שעוד ממתינות לא יישלחו. אי אפשר להחזיר רצף מהארכיון."
              confirmLabel="העברה לארכיון"
              action={() => setSequenceStatusAction(orgId, sequenceId, "archived")}
              onDone={() => router.refresh()}
            >
              העברה לארכיון
            </ConfirmButton>
          ) : null}
        </div>
      ) : null}
      {status === "draft" && canWrite ? (
        <ConfirmButton
          title="למחוק את הטיוטה?"
          confirmLabel="מחיקה"
          action={() => deleteSequenceAction(orgId, sequenceId)}
          onDone={() => router.push(sequencesPath(orgId))}
        >
          מחיקת הטיוטה
        </ConfirmButton>
      ) : null}
      {canEnroll && status === "active" ? (
        <div className="space-y-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-end gap-2">
            <SelectField label="רישום מסגמנט" value={segment} onChange={(e) => setSegment(e.target.value)} className="min-w-56">
              <option value="">בחרו סגמנט</option>
              {segments.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </SelectField>
            <Button variant="secondary" disabled={!segment} loading={pending} onClick={() => run(() => enrollSegmentAction(orgId, sequenceId, segment))}>
              רישום
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <SearchPicker label="רישום רשומה אחת" name="enroll_record" initial={null} search={search} onChange={setPicked} className="min-w-56 flex-1" />
            <Button variant="secondary" disabled={!picked} loading={pending} onClick={() => picked && run(() => enrollRecordAction(orgId, sequenceId, picked.id))}>
              רישום
            </Button>
          </div>
          <p className="text-sm text-ink-soft">רשומה שכבר פעילה ברצף לא נרשמת שוב. ליד שהומר לא נרשם.</p>
        </div>
      ) : null}
      <FormError message={error} />
      <FormNotice message={notice} />
    </div>
  );
}

/** "Stop" for one active enrollment (owners and admins; a manager for a record the manager reads). */
export function UnenrollButton({ orgId, sequenceId, enrollmentId, name }: { orgId: string; sequenceId: string; enrollmentId: string; name: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={pending}
      aria-label={`עצירת הרצף ל${name}`}
      onClick={() =>
        startTransition(async () => {
          const result = await unenrollAction(orgId, sequenceId, enrollmentId);
          if (result.ok) router.refresh();
        })
      }
    >
      עצירה
    </Button>
  );
}
