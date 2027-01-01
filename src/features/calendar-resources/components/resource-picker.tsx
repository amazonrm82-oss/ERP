"use client";

import { useEffect, useRef, useState } from "react";

import { Checkbox } from "@/components/ui/field";

import { meetingResourcePickerAction } from "../actions";
import { pickerShown, RESOURCE_KIND_LABELS, type PickerAnswer } from "../model";

type Props = {
  orgId: string;
  // the edited meeting; none = a new one
  meetingId?: string;
  date: string;
  startTime: string;
  endTime: string;
  bufferBefore: string;
  bufferAfter: string;
  error?: string;
};

const minutes = (value: string) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 240 ? n : 0;
};

/**
 * CAL-17: the rooms and equipment the meeting books. Asks the server which are free for the form's date, time and buffers
 * (a short pause after each change), and shows a taken one as "תפוס" (it cannot be ticked). Shown only while the plan holds
 * the key and the business has resources, or the meeting already holds one. The database judges again on save.
 */
export function ResourcePicker({ orgId, meetingId, date, startTime, endTime, bufferBefore, bufferAfter, error }: Props) {
  const [answer, setAnswer] = useState<PickerAnswer | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);

  useEffect(() => {
    if (!date || !startTime || !endTime) return;
    const ticket = ++asked.current;
    const timer = setTimeout(async () => {
      try {
        const result = await meetingResourcePickerAction(orgId, {
          date,
          start_time: startTime,
          end_time: endTime,
          buffer_before: minutes(bufferBefore),
          buffer_after: minutes(bufferAfter),
          meeting_id: meetingId ?? null,
        });
        if (ticket !== asked.current) return;
        if (!result.ok) {
          setFailed(true);
          return;
        }
        setFailed(false);
        if (result.data) {
          setAnswer(result.data);
          // the first answer brings what the meeting holds now; later answers keep the person's choice
          setPicked((current) => current ?? result.data!.resources.filter((r) => r.held).map((r) => r.id));
        }
      } catch {
        if (ticket === asked.current) setFailed(true);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [orgId, meetingId, date, startTime, endTime, bufferBefore, bufferAfter]);

  if (!pickerShown(answer) || !answer) return null;
  const chosen = picked ?? [];
  const toggle = (id: string, on: boolean) => setPicked(on ? [...chosen.filter((x) => x !== id), id] : chosen.filter((x) => x !== id));
  const clash = answer.resources.filter((r) => r.taken && chosen.includes(r.id));

  return (
    <fieldset className="space-y-2">
      <input type="hidden" name="resources_shown" value="1" />
      <legend className="mb-1.5 text-sm font-medium">חדרים וציוד</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {answer.resources.map((resource) => {
          const on = chosen.includes(resource.id);
          const hint = [RESOURCE_KIND_LABELS[resource.kind], resource.taken ? "תפוס בזמן הזה" : "פנוי", resource.isActive ? null : "כבוי"].filter(Boolean).join(" · ");
          return (
            <Checkbox
              key={resource.id}
              name="resource_ids"
              value={resource.id}
              label={resource.name}
              hint={hint}
              checked={on}
              // a taken resource cannot be added; one already ticked can still be taken off
              disabled={!on && (resource.taken || !resource.isActive || !answer.enabled)}
              onChange={(event) => toggle(resource.id, event.target.checked)}
            />
          );
        })}
      </div>
      {clash.length > 0 ? (
        <p role="alert" className="text-sm text-danger">
          {`תפוס בזמן הזה: ${clash.map((r) => r.name).join(", ")}. בחרו זמן אחר, או הסירו את הסימון.`}
        </p>
      ) : null}
      {failed ? <p className="text-sm text-ink-soft">לא הצלחנו לבדוק מה פנוי. הבדיקה תיעשה שוב בשמירה.</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </fieldset>
  );
}
