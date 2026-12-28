"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { Button, IconButton } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { PlusIcon, TrashIcon } from "@/components/ui/icons";
import { ReorderButtons } from "@/components/ui/reorder-buttons";
import { SubmitButton } from "@/components/ui/submit-button";
import { CAMPAIGN_WHATSAPP_FIELD_LABELS, CAMPAIGN_WHATSAPP_FIELDS, type CampaignChannel } from "@/features/campaigns/model";
import type { FormState } from "@/lib/action-result";

import { createSequenceAction, updateSequenceAction } from "../actions";
import {
  SEQUENCE_MAX_STEPS,
  SEQUENCE_STEP_KINDS,
  SEQUENCE_STEP_LABELS,
  SEQUENCE_TASK_MAX_DUE_DAYS,
  SEQUENCE_WAIT_MAX_DAYS,
  type SequenceObject,
  type SequenceStep,
  type SequenceStepKind,
} from "../model";
import { sequencePath } from "../paths";

type TemplateOption = { value: string; label: string; channel: CampaignChannel; variables?: number };

export type SequenceFormValues = {
  name: string;
  objectType: SequenceObject;
  stopOnReply: boolean;
  stopOnStatus: boolean;
  steps: SequenceStep[];
};

type Props = {
  orgId: string;
  sequenceId?: string;
  initial?: SequenceFormValues;
  templates: TemplateOption[];
  objectLabels: Record<SequenceObject, string>;
};

function newStep(kind: SequenceStepKind, templates: TemplateOption[]): SequenceStep {
  if (kind === "wait") return { kind, days: 2 };
  if (kind === "task") return { kind, title: "", due_days: 0 };
  const first = templates.find((t) => t.channel === kind)?.value ?? "";
  if (kind === "whatsapp") return { kind, template_id: first, fields: [] };
  return { kind, template_id: first };
}

/** A sequence draft: name, record type, when it stops, and its steps in order (CMP-04). The database judges the steps again. */
export function SequenceForm({ orgId, sequenceId, initial, templates, objectLabels }: Props) {
  const action = sequenceId ? updateSequenceAction.bind(null, orgId, sequenceId) : createSequenceAction.bind(null, orgId);
  const [state, formAction] = useActionState<FormState<{ id: string }>, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const created = state && state.ok && !sequenceId ? state.data : undefined;
  const [steps, setSteps] = useState<SequenceStep[]>(initial?.steps ?? []);
  const [adding, setAdding] = useState<SequenceStepKind>("email");

  const update = (index: number, step: SequenceStep) => setSteps((all) => all.map((s, i) => (i === index ? step : s)));
  const move = (index: number, by: number) =>
    setSteps((all) => {
      const next = [...all];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item);
      return next;
    });
  const remove = (index: number) => setSteps((all) => all.filter((_, i) => i !== index));

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <TextField
        label="שם הרצף"
        name="name"
        required
        maxLength={120}
        autoComplete="off"
        defaultValue={failure?.values?.name ?? initial?.name}
        error={failure?.fieldErrors?.name}
      />
      <SelectField
        label="סוג הרשומות"
        name="object_type"
        defaultValue={initial?.objectType ?? "lead"}
        disabled={Boolean(sequenceId)}
        hint={sequenceId ? "את סוג הרשומות של רצף אי אפשר לשנות." : undefined}
      >
        <option value="lead">{objectLabels.lead}</option>
        <option value="contact">{objectLabels.contact}</option>
      </SelectField>
      {sequenceId ? <input type="hidden" name="object_type" value={initial?.objectType ?? "lead"} /> : null}
      <fieldset className="space-y-2">
        <legend className="text-md font-medium text-ink">מתי הרצף נעצר לרשומה</legend>
        <Checkbox name="stop_on_reply" label="כשהלקוח עונה (הודעה נכנסת ברשומה)" defaultChecked={initial?.stopOnReply ?? true} />
        <Checkbox
          name="stop_on_status"
          label="כשהסטטוס משתנה"
          hint="ליד: הסטטוס שלו השתנה או שהוא הומר. איש קשר: עסקה שלו נסגרה בזכייה או בהפסד."
          defaultChecked={initial?.stopOnStatus ?? true}
        />
        <p className="text-sm text-ink-soft">הרצף נעצר תמיד כשהלקוח מבקש הסרה או כשהכתובת נחסמת.</p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-md font-medium text-ink">שלבים</legend>
        <input type="hidden" name="steps" value={JSON.stringify(steps)} />
        {steps.length === 0 ? <p className="text-sm text-ink-soft">עוד אין שלבים. הוסיפו הודעה, משימה או המתנה.</p> : null}
        <ol className="space-y-3">
          {steps.map((step, index) => (
            <li key={index} className="rounded-md border border-line p-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="flex-1 text-md font-medium text-ink">
                  {index + 1}. {SEQUENCE_STEP_LABELS[step.kind]}
                </span>
                <ReorderButtons name={`שלב ${index + 1}`} onMove={(by) => move(index, by)} first={index === 0} last={index === steps.length - 1} />
                <IconButton label={`הסרת שלב ${index + 1}`} icon={<TrashIcon className="size-4.5" />} onClick={() => remove(index)} />
              </div>
              <StepFields step={step} index={index} templates={templates} onChange={(s) => update(index, s)} />
            </li>
          ))}
        </ol>
        {failure?.fieldErrors?.steps ? <FormError message={failure.fieldErrors.steps} /> : null}
        {steps.length < SEQUENCE_MAX_STEPS ? (
          <div className="flex flex-wrap items-end gap-2">
            <SelectField label="סוג השלב להוספה" value={adding} onChange={(e) => setAdding(e.target.value as SequenceStepKind)} className="min-w-40">
              {SEQUENCE_STEP_KINDS.map((k) => (
                <option key={k} value={k}>
                  {SEQUENCE_STEP_LABELS[k]}
                </option>
              ))}
            </SelectField>
            <Button variant="secondary" onClick={() => setSteps((all) => [...all, newStep(adding, templates)])}>
              <PlusIcon className="size-4" aria-hidden="true" />
              הוספת שלב
            </Button>
          </div>
        ) : null}
        <p className="text-sm text-ink-soft">
          הודעות נשלחות רק למי שנתן הסכמה לדיוור, דרך תור השליחה ובשעות השליחה של העסק, עם השורה &quot;פרסומת&quot; וקישור ההסרה.
        </p>
      </fieldset>

      <FormError message={failure?.message} />
      {state?.ok ? <FormNotice message={state.message} /> : null}
      {created ? (
        <p className="text-md">
          <Link href={sequencePath(orgId, created.id)} className="text-accent underline">
            לפתיחת הרצף
          </Link>
        </p>
      ) : null}
      <SubmitButton>{sequenceId ? "שמירה" : "יצירת רצף"}</SubmitButton>
    </form>
  );
}

function StepFields({ step, index, templates, onChange }: { step: SequenceStep; index: number; templates: TemplateOption[]; onChange: (s: SequenceStep) => void }) {
  if (step.kind === "wait") {
    return (
      <TextField
        label={`ימים להמתנה בשלב ${index + 1}`}
        type="number"
        inputMode="numeric"
        min={1}
        max={SEQUENCE_WAIT_MAX_DAYS}
        value={String(step.days)}
        onChange={(e) => onChange({ kind: "wait", days: Math.max(1, Math.min(SEQUENCE_WAIT_MAX_DAYS, Number(e.target.value) || 1)) })}
      />
    );
  }
  if (step.kind === "task") {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={`כותרת המשימה בשלב ${index + 1}`} maxLength={200} value={step.title} onChange={(e) => onChange({ ...step, title: e.target.value })} />
        <TextField
          label="לביצוע בעוד (ימים)"
          type="number"
          inputMode="numeric"
          min={0}
          max={SEQUENCE_TASK_MAX_DUE_DAYS}
          value={String(step.due_days)}
          onChange={(e) => onChange({ ...step, due_days: Math.max(0, Math.min(SEQUENCE_TASK_MAX_DUE_DAYS, Number(e.target.value) || 0)) })}
        />
      </div>
    );
  }
  const shown = templates.filter((t) => t.channel === step.kind);
  const variables = step.kind === "whatsapp" ? (shown.find((t) => t.value === step.template_id)?.variables ?? 0) : 0;
  return (
    <div className="space-y-3">
      <SelectField
        label={`תבנית בשלב ${index + 1}`}
        value={step.template_id}
        onChange={(e) =>
          onChange(
            step.kind === "whatsapp"
              ? { kind: "whatsapp", template_id: e.target.value, fields: CAMPAIGN_WHATSAPP_FIELDS.slice(0, shown.find((t) => t.value === e.target.value)?.variables ?? 0) }
              : { kind: step.kind, template_id: e.target.value },
          )
        }
        hint={shown.length === 0 ? "אין תבנית שיווקית מתאימה בערוץ הזה." : undefined}
      >
        <option value="">בחרו תבנית</option>
        {shown.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </SelectField>
      {step.kind === "whatsapp" && variables > 0
        ? Array.from({ length: variables }, (_, i) => (
            <SelectField
              key={i}
              label={`משתנה ${i + 1} בשלב ${index + 1}`}
              value={step.fields[i] ?? CAMPAIGN_WHATSAPP_FIELDS[i]}
              onChange={(e) => {
                const fields = Array.from({ length: variables }, (_, j) => (j === i ? e.target.value : (step.fields[j] ?? CAMPAIGN_WHATSAPP_FIELDS[j]))) as (typeof CAMPAIGN_WHATSAPP_FIELDS)[number][];
                onChange({ ...step, fields });
              }}
            >
              {CAMPAIGN_WHATSAPP_FIELDS.map((key) => (
                <option key={key} value={key}>
                  {CAMPAIGN_WHATSAPP_FIELD_LABELS[key]}
                </option>
              ))}
            </SelectField>
          ))
        : null}
    </div>
  );
}
