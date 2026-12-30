"use client";

import { useActionState, useState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-picker";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { TextLink } from "@/components/ui/text-link";
import { DOCUMENT_TYPE_LABELS } from "@/features/documents/schema";
import { automationMissingText } from "@/features/message-templates/card-fields";
import { messageTemplatesPath } from "@/features/message-templates/paths";
import { quoteTemplatesPath } from "@/features/quotes/paths";
import { webhooksPath } from "@/features/webhooks/paths";
import { whatsappSettingsPath } from "@/features/whatsapp/cloud/paths";
import type { FormState } from "@/lib/action-result";
import { paths } from "@/lib/paths";

import { createAutomationAction, updateAutomationAction } from "../actions";
import type { BuilderInitial } from "../convert";
import { DEAL_NAME_MAX, defaultDealName, NOTE_BODY_MAX, openStagesOf, PROJECT_NAME_MAX } from "../create-records";
import { DATE_TRIGGER_HOUR, DATE_TRIGGER_MAX_DAYS, dateTriggerChoices } from "../date-trigger";
import { watchChoices, watchValues } from "../field-trigger";
import { SCHEDULE_MINUTES, WEEKDAYS } from "../schedule-trigger";
import { offeredEmailTemplates } from "../send-email";
import { offeredSmsTemplates } from "../send-sms";
import {
  offeredWhatsappTemplates,
  WHATSAPP_AUTOMATION_FIELD_LABELS,
  WHATSAPP_DEFAULT_FIELDS,
  WHATSAPP_STEP_TYPE_LABELS,
  whatsappFieldsFor,
} from "../send-whatsapp";
import { fitConditions, type ConditionItem } from "../conditions";
import {
  actionOffered,
  actionsFor,
  DOC_TYPE_TRIGGERS,
  PAYMENT_LINK_SERVICE_TYPES,
  PREPARE_DOCUMENT_TYPES,
  serviceOnlyTrigger,
  TASK_TYPES,
  TRIGGERS,
  triggerOffered,
  type ActionType,
  type Entity,
} from "../definitions";
import type { Lookups } from "../queries";
import { CHANNEL_CHOICES, isDateSetField, LOCALE_CHOICES, RELATIVE_DATE_MAX_DAYS, setFieldChoices, type SetFieldChoice } from "../set-field";

import { WAIT_MAX, WAIT_UNIT_LABELS, WAIT_UNITS, isBuilderFlowType } from "../flow";
import { blankAction, draftConditions, draftOf, rulePayload, type Draft } from "../builder-drafts";
import {
  AI_STEP_BUTTON_NOTE,
  AI_STEP_INSTRUCTIONS_MAX,
  AI_STEP_MODE_LABELS,
  AI_STEP_MODES,
  AI_STEP_OPTION_TOO_LONG,
  AI_STEP_SENSITIVE_STORED,
  AI_STEP_SENSITIVE_MARK,
  AI_STEP_TAG_NOTE,
  AI_STEP_TAG_REPLACE_NOTE,
  aiStepButtonNote,
  aiStepOptionTooLong,
  aiStepSensitiveField,
  aiStepTargetFields,
} from "../ai-step";

import { AIX04_TEXTS } from "../ai-draft";

import { AiDraftBanner } from "./ai-draft-card";
import { ConditionsEditor } from "./conditions-editor";
import { FlowEditor } from "./flow-editor";
import { FlowConnector } from "./flow-parts";

const ENTITY_GROUPS = [
  { entity: "lead", label: "לידים" },
  { entity: "contact", label: "אנשי קשר" },
  { entity: "company", label: "חברות" },
  { entity: "deal", label: "עסקאות" },
  { entity: "task", label: "משימות" },
] as const;

type Props = {
  orgId: string;
  lookups: Lookups;
  // editing an existing rule: its id and saved values (its record type cannot change)
  edit?: { id: string; initial: BuilderInitial };
  // AIX-04: a new rule that starts from an AI draft (the notes list what did not go into it); saved switched off
  aiDraft?: { initial: BuilderInitial; notes: string[]; cut?: boolean };
};

/** "When … if … then …" form for a new automation, or to edit one. */
export function RuleBuilder({ orgId, lookups, edit, aiDraft }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(
    edit ? updateAutomationAction.bind(null, orgId, edit.id) : createAutomationAction.bind(null, orgId),
    null,
  );
  const failure = state && !state.ok ? state : null;
  const initial = edit?.initial ?? aiDraft?.initial;

  const [name, setName] = useState(initial?.name ?? "");
  const [triggerKey, setTriggerKey] = useState(initial?.trigger ?? TRIGGERS[0].key);
  const [triggerTo, setTriggerTo] = useState(initial?.triggerTo ?? "");
  const [triggerNumber, setTriggerNumber] = useState(initial?.triggerNumber ?? "");
  // AUT-03: a date trigger
  const [dateField, setDateField] = useState(initial?.triggerField ?? "");
  const [dateDirection, setDateDirection] = useState(initial?.triggerDirection ?? "before");
  const [dateDays, setDateDays] = useState(initial?.triggerDays ?? "1");
  // HEB-04: the date comes round every year by the Hebrew calendar
  const [dateHebrew, setDateHebrew] = useState(initial?.triggerHebrew ?? false);
  // AUT-04 follow-up: days after a debt's due date
  const [overdueDays, setOverdueDays] = useState(initial?.triggerDays ?? "0");
  // PAY-07: the minimum payment in shekels ("" = any amount)
  const [triggerMin, setTriggerMin] = useState(initial?.triggerMin ?? "");
  // DOC-18 (471) ב: the document types a document trigger is narrowed to ([] = every type)
  const [docTypes, setDocTypes] = useState<string[]>(initial?.triggerDocTypes ?? []);
  // AUT-03: "a field changed" (the field shares dateField's state: one of the two triggers at a time), a form, a schedule
  const [watchValue, setWatchValue] = useState(initial?.triggerValue ?? "");
  const [formId, setFormId] = useState(initial?.triggerFormId ?? "");
  const [frequency, setFrequency] = useState(initial?.triggerFrequency ?? "daily");
  const [hour, setHour] = useState(initial?.triggerHour ?? "09");
  const [minute, setMinute] = useState(initial?.triggerMinute ?? "00");
  const [weekdays, setWeekdays] = useState<number[]>(initial?.triggerWeekdays ?? [0, 1, 2, 3, 4]);
  const [conditions, setConditions] = useState<ConditionItem[]>(initial?.conditions ?? []);
  const [actions, setActions] = useState<Draft[]>(
    initial?.actions.length ? initial.actions.map(draftOf) : [blankAction("create_task")],
  );
  // an existing rule keeps its record type
  const fixedEntity = edit ? TRIGGERS.find((t) => t.key === edit.initial.trigger)?.entity : undefined;

  const trigger = TRIGGERS.find((t) => t.key === triggerKey)!;
  const entity = trigger.entity;
  const actionOptions = actionsFor(entity);
  const stages = lookups.pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, name: `${p.name}: ${s.name}` })));

  function changeTrigger(key: string) {
    const next = TRIGGERS.find((t) => t.key === key)!;
    setTriggerKey(key);
    setTriggerTo("");
    setTriggerNumber(next.number ? String(next.number.default) : "");
    setTriggerMin("");
    setWatchValue("");
    // a date field (or a watched field) of another trigger or record type is picked again
    if (next.entity !== entity || next.date !== trigger.date || next.anyField !== trigger.anyField) setDateField("");
    // drop what does not fit the new record type
    // AUT-15: a custom field condition stays only when the new record type has that field
    const cfFields = next.entity !== entity ? lookups.fields : undefined;
    setConditions((list) => fitConditions(list, next.entity, cfFields));
    setActions((list) => {
      const kept = list
        .filter((a) => isBuilderFlowType(a.type) || actionsFor(next.entity).includes(a.type as ActionType))
        // AUT-01: a field of another record type is picked again
        .map((a) => (a.type === "set_field" && next.entity !== entity ? blankAction("set_field") : a))
        // AUT-10: a branch's or a wait's conditions keep what fits the new record type
        .map((a) => (a.conditions !== undefined ? { ...a, conditions: JSON.stringify(fitConditions(draftConditions(a), next.entity, cfFields)) } : a));
      return kept.length > 0 ? kept : [blankAction("create_task")];
    });
  }

  const updateAction = (index: number, patch: Draft) =>
    setActions((list) => list.map((action, i) => (i === index ? { ...action, ...patch } : action)));

  const payload = JSON.stringify(
    rulePayload({
      name,
      triggerKey,
      triggerTo,
      triggerNumber,
      dateField,
      dateDirection,
      dateDays,
      dateHebrew,
      overdueDays,
      triggerMin,
      docTypes,
      watchValue,
      formId,
      frequency,
      hour,
      minute,
      weekdays,
      conditions,
      actions,
    }),
  );

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <input type="hidden" name="rule" value={payload} />
      {aiDraft && !edit ? <input type="hidden" name="ai_draft" value="1" /> : null}
      <FormError message={failure?.message} />
      {aiDraft && !edit ? <AiDraftBanner notes={aiDraft.notes} cut={aiDraft.cut === true} /> : null}

      <TextField label="שם האוטומציה" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="למשל: ליד מפייסבוק לצוות מכירות" />

      <div>
        <Card aria-labelledby="when-title">
          <CardHeader id="when-title" title="כאשר" />
          <CardBody className="space-y-4">
            <SelectField label="מה קורה" value={triggerKey} onChange={(e) => changeTrigger(e.target.value)}>
              {ENTITY_GROUPS.filter((group) => !fixedEntity || group.entity === fixedEntity).map((group) => (
                <optgroup key={group.entity} label={group.label}>
                  {TRIGGERS.filter((t) => t.entity === group.entity && triggerOffered(t, lookups, edit?.initial.trigger)).map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </SelectField>
            {trigger.field ? (
              <SelectField label={trigger.field === "status_id" ? "לסטטוס" : "לשלב"} value={triggerTo} onChange={(e) => setTriggerTo(e.target.value)}>
                <option value="">כל שינוי</option>
                {(trigger.field === "status_id" ? lookups.statuses : stages).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            {trigger.number ? (
              <TextField label={trigger.number.label} value={triggerNumber} onChange={(e) => setTriggerNumber(e.target.value)} dir="ltr" inputMode="numeric" className="max-w-40" />
            ) : null}
            {trigger.overdue ? (
              <div className="space-y-1">
                <TextField
                  label="ימים אחרי מועד התשלום"
                  value={overdueDays}
                  onChange={(e) => setOverdueDays(e.target.value)}
                  dir="ltr"
                  inputMode="numeric"
                  className="max-w-40"
                />
                <p className="text-sm text-ink-soft">
                  רץ פעם אחת לכל חשבונית מס או חשבון עסקה שמועד התשלום שלה עבר ונשארה בה יתרה, החל מ-8:00 בבוקר. 0 = מהיום שאחרי המועד.
                </p>
              </div>
            ) : null}
            {trigger.docTypes ? (
              <fieldset>
                <legend className="mb-1 text-sm font-medium">סוגי מסמכים (לא חובה)</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {(DOC_TYPE_TRIGGERS[trigger.type] ?? []).map((type) => (
                    <Checkbox
                      key={type}
                      label={DOCUMENT_TYPE_LABELS[type as keyof typeof DOCUMENT_TYPE_LABELS]}
                      checked={docTypes.includes(type)}
                      onChange={(e) => setDocTypes((list) => (e.target.checked ? [...list, type] : list.filter((t) => t !== type)))}
                    />
                  ))}
                </div>
                <p className="mt-1 text-sm text-ink-soft">בלי סימון האוטומציה רצה על כל סוגי המסמכים.</p>
              </fieldset>
            ) : null}
            {trigger.minAmount ? (
              <div className="space-y-1">
                <TextField
                  label={trigger.type === "quote_accepted" ? "סכום מינימלי לפני מע״מ (₪, לא חובה)" : "סכום מינימלי (₪, לא חובה)"}
                  value={triggerMin}
                  onChange={(e) => setTriggerMin(e.target.value)}
                  dir="ltr"
                  inputMode="decimal"
                  className="max-w-40"
                />
                <p className="text-sm text-ink-soft">
                  {trigger.type === "quote_accepted"
                    ? "רץ כשהלקוח מאשר הצעת מחיר שסכומה לפני מע״מ, אחרי הנחה, לפחות הסכום הזה."
                    : trigger.entity === "deal"
                    ? "רץ כשנרשם תשלום על העסקה (נרשם או אושר). תשלום שמשתנה אחר כך לא מפעיל שוב."
                    : "רץ כשנרשם תשלום שמשויך לאיש הקשר, גם כשהוא רשום על עסקה (נרשם או אושר). תשלום שמשתנה אחר כך לא מפעיל שוב."}
                </p>
              </div>
            ) : null}
            {trigger.anyField ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <SelectField
                  label="איזה שדה"
                  value={dateField}
                  onChange={(e) => {
                    setDateField(e.target.value);
                    setWatchValue("");
                  }}
                >
                  <option value="">בחירת שדה</option>
                  {watchChoices(entity, lookups).map((choice) => (
                    <option key={choice.key} value={choice.key}>
                      {choice.label}
                    </option>
                  ))}
                </SelectField>
                {dateField && watchValues(entity, dateField, lookups).length > 0 ? (
                  <SelectField label="לערך" value={watchValue} onChange={(e) => setWatchValue(e.target.value)}>
                    <option value="">כל שינוי</option>
                    {watchValues(entity, dateField, lookups).map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </SelectField>
                ) : null}
                <p className="text-sm text-ink-soft sm:col-span-2">
                  רץ פעם אחת לכל שינוי של השדה. רשומה שנוצרה בייבוא לא מפעילה אותו. שינוי שאוטומציה אחרת עשתה מפעיל אותו רק בחבילה עם שרשור
                  אוטומציות, עד 3 אוטומציות בשרשרת.
                </p>
              </div>
            ) : null}
            {trigger.form ? (
              <div className="space-y-1">
                <SelectField label="איזה טופס" value={formId} onChange={(e) => setFormId(e.target.value)}>
                  <option value="">כל טופס</option>
                  {(lookups.forms ?? []).map((form) => (
                    <option key={form.id} value={form.id}>
                      {form.name}
                    </option>
                  ))}
                </SelectField>
                <p className="text-sm text-ink-soft">
                  רץ כשטופס ציבורי יוצר רשומה חדשה, וגם כשפנייה חוזרת מצורפת לרשומה קיימת. &quot;כל טופס&quot; כולל גם כרטיס ביקור ווידג׳ט באתר.
                </p>
              </div>
            ) : null}
            {trigger.schedule ? (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <SelectField label="כל כמה זמן" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                    <option value="daily">כל יום</option>
                    <option value="weekly">בימים מסוימים בשבוע</option>
                  </SelectField>
                  <SelectField label="שעה" value={hour} onChange={(e) => setHour(e.target.value)} dir="ltr">
                    {Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")).map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </SelectField>
                  <SelectField label="דקות" value={minute} onChange={(e) => setMinute(e.target.value)} dir="ltr">
                    {SCHEDULE_MINUTES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </SelectField>
                </div>
                {frequency === "weekly" ? (
                  <fieldset>
                    <legend className="mb-1 text-sm font-medium">באילו ימים</legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {WEEKDAYS.map((day) => (
                        <Checkbox
                          key={day.value}
                          label={day.label}
                          checked={weekdays.includes(day.value)}
                          onChange={(e) =>
                            setWeekdays((list) => (e.target.checked ? [...list, day.value] : list.filter((d) => d !== day.value)))
                          }
                        />
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                <p className="text-sm text-ink-soft">
                  בכל מועד האוטומציה רצה פעם אחת על כל רשומה שעומדת בתנאים (לפי שעון העסק). כדאי להוסיף תנאים, אחרת היא תרוץ על כל הרשומות. כשיש הרבה רשומות ההרצות מתחלקות על פני כמה רבעי שעה, עד 24 שעות אחרי המועד.
                </p>
              </div>
            ) : null}
            {trigger.manual ? (
              <p className="text-sm text-ink-soft">
                כפתור &quot;הפעלת אוטומציה&quot; מופיע בכרטיס הרשומה למי שרשאי לערוך אותה. ההפעלה בודקת את התנאים ונספרת במכסת ההרצות החודשית.
              </p>
            ) : null}
            {trigger.date ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <SelectField label="שדה התאריך" value={dateField} onChange={(e) => setDateField(e.target.value)}>
                  <option value="">בחירת שדה</option>
                  {dateTriggerChoices(entity, lookups, { hebrew: dateHebrew }).map((choice) => (
                    <option key={choice.key} value={choice.key}>
                      {choice.label}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="מתי" value={dateDirection} onChange={(e) => setDateDirection(e.target.value)}>
                  <option value="before">לפני התאריך</option>
                  <option value="on">ביום התאריך</option>
                  <option value="after">אחרי התאריך</option>
                </SelectField>
                {dateDirection !== "on" ? (
                  <TextField
                    label={`כמה ימים (עד ${DATE_TRIGGER_MAX_DAYS})`}
                    value={dateDays}
                    onChange={(e) => setDateDays(e.target.value)}
                    dir="ltr"
                    inputMode="numeric"
                  />
                ) : null}
                {lookups.hebrewDates || dateHebrew ? (
                  <label className="flex items-start gap-2 text-sm sm:col-span-3">
                    <input type="checkbox" className="mt-1" checked={dateHebrew} onChange={(e) => setDateHebrew(e.target.checked)} />
                    <span>לפי התאריך העברי, בכל שנה (יום הולדת עברי, יום זיכרון)</span>
                  </label>
                ) : null}
                {dateHebrew && !lookups.hebrewDates ? (
                  <p className="text-sm text-danger sm:col-span-3">אוטומציה לפי תאריך עברי אינה כלולה בחבילה הנוכחית. אפשר לכבות את הכלל או לבטל את הסימון.</p>
                ) : null}
                <p className="text-sm text-ink-soft sm:col-span-3">
                  {dateHebrew
                    ? "בכל שנה, ביום שבו התאריך חל לפי הלוח העברי (מי שנולד באדר בשנה רגילה נחגג באדר ב׳ בשנה מעוברת; ל׳ בחודש שאין בו ל׳ חל בכ״ט). "
                    : null}
                  האוטומציה רצה ביום הזה החל מ-{String(DATE_TRIGGER_HOUR).padStart(2, "0")}:00 לפי שעון העסק, פעם אחת לכל רשומה ותאריך. אם התאריך משתנה, היא תרוץ שוב לפי התאריך החדש.
                </p>
              </div>
            ) : null}
          </CardBody>
        </Card>

        <FlowConnector />
        <Card aria-labelledby="if-title">
          <CardHeader id="if-title" title="אם (לא חובה)" />
          <CardBody className="space-y-3">
            <ConditionsEditor entity={entity} lookups={lookups} items={conditions} onChange={setConditions} />
          </CardBody>
        </Card>

        <FlowConnector />
        <section aria-labelledby="then-title" className="space-y-1">
          <div className="rounded-lg border border-line bg-surface px-4 py-3 sm:px-5">
            <h2 id="then-title" className="text-base font-semibold">
              אז
            </h2>
            <p className="text-sm text-ink-soft">
              {lookups.automationFlows
                ? "הצעדים רצים מלמעלה למטה. בכפתור + מוסיפים פעולה, המתנה או פיצול לפי תנאים. הרצה שממתינה ממשיכה לפי הגרסה שבה התחילה."
                : "הפעולות רצות מלמעלה למטה. בכפתור + מוסיפים פעולה."}
            </p>
          </div>
          <FlowEditor
            drafts={actions}
            onChange={setActions}
            actionOptions={actionOptions}
            offered={(type, current) => actionOffered(type, lookups, current)}
            flows={!!lookups.automationFlows}
            manual={!!trigger.manual}
            renderFields={(action, index, number) => (
              <ActionFields
                manual={!!trigger.manual}
                serviceOnly={serviceOnlyTrigger(trigger.type)}
                orgId={orgId}
                entity={entity}
                action={action}
                index={number - 1}
                lookups={lookups}
                selfId={edit?.id}
                onChange={(patch) => updateAction(index, patch)}
              />
            )}
          />
          {aiStepButtonNote(!!trigger.manual, actions) ? <p className="text-sm text-warning">{AI_STEP_BUTTON_NOTE}</p> : null}
          <p className="text-sm text-ink-soft">בכותרות, בשם העסקה ובהערה אפשר לכתוב {"{{name}}"} במקום שם הרשומה.</p>
        </section>
      </div>

      <SubmitButton pendingText="שומרים…">{edit ? "שמירת השינויים" : aiDraft ? AIX04_TEXTS.saveOff : "שמירה והפעלה"}</SubmitButton>
    </form>
  );
}

type FieldsProps = {
  // whether the rule is a button rule (AUT-12: only a button rule may run one)
  manual?: boolean;
  // LNK-05, owner (836) ד: a payment link or recurring charge rule sends a service template only (marketing ones are hidden)
  serviceOnly?: boolean;
  orgId: string;
  entity: Entity;
  action: Draft;
  index: number;
  lookups: Lookups;
  // AUT-12: the edited rule's own id (a rule never runs itself)
  selfId?: string;
  onChange: (patch: Draft) => void;
};

function ActionFields({ manual, serviceOnly, orgId, entity, action, index, lookups, selfId, onChange }: FieldsProps) {
  const n = index + 1;
  // a service-only rule offers service templates only (a saved rule keeps its own, so the save names the problem)
  const serviceFilter = <T extends { id: string; messageType: string }>(list: T[]): T[] =>
    serviceOnly ? list.filter((t) => PAYMENT_LINK_SERVICE_TYPES.includes(t.messageType) || t.id === action.template_id) : list;
  const memberSelect = (label: string) => (
    <SelectField label={label} value={action.user_id} onChange={(e) => onChange({ user_id: e.target.value })} controlSize="sm">
      <option value="">בחירת משתמש</option>
      {lookups.members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </SelectField>
  );
  // EML-02 (15 November 2026): an item with missing fields (a message template a rule cannot fill) is shown disabled
  const pick = (label: string, key: string, list: Array<{ id: string; name: string; missing?: readonly string[] }>) => (
    <SelectField label={label} value={action[key]} onChange={(e) => onChange({ [key]: e.target.value })} controlSize="sm">
      <option value="">בחירה</option>
      {list.map((item) => {
        const missing = automationMissingText(item.missing ?? []);
        return (
          <option key={item.id} value={item.id} disabled={missing !== null && item.id !== action[key]}>
            {missing ? `${item.name} · ${missing}` : item.name}
          </option>
        );
      })}
    </SelectField>
  );

  switch (action.type) {
    // AUT-10: waits and branches
    case "wait":
    case "wait_until": {
      const unit = (WAIT_UNITS as readonly string[]).includes(action.unit) ? (action.unit as (typeof WAIT_UNITS)[number]) : "days";
      return (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label={`כמה זמן (צעד ${n})`}
              value={action.amount}
              onChange={(e) => onChange({ amount: e.target.value })}
              dir="ltr"
              inputMode="numeric"
              controlSize="sm"
            />
            <SelectField label="יחידה" value={unit} onChange={(e) => onChange({ unit: e.target.value })} controlSize="sm">
              {WAIT_UNITS.map((u) => (
                <option key={u} value={u}>
                  {WAIT_UNIT_LABELS[u]} (עד {WAIT_MAX[u].toLocaleString("he-IL")})
                </option>
              ))}
            </SelectField>
          </div>
          {action.type === "wait_until" ? (
            <>
              <ConditionsEditor entity={entity} lookups={lookups} items={draftConditions(action)} onChange={(items) => onChange({ conditions: JSON.stringify(items) })} />
              <p className="text-sm text-ink-soft">
                התנאי נבדק מיד וכל 5 דקות, עד סוף זמן ההמתנה. אם הזמן נגמר והתנאי לא התקיים, רצים הצעדים של &quot;אם התנאי לא התקיים
                עד הסוף&quot; (אם יש), וההרצה מסתיימת.
              </p>
            </>
          ) : (
            <p className="text-sm text-ink-soft">ההרצה ממשיכה לבד אחרי הזמן הזה, עד 5 דקות אחריו. כיבוי האוטומציה עוצר הרצות שממתינות.</p>
          )}
        </div>
      );
    }
    case "branch_if":
    case "branch_elif":
      return (
        <div className="space-y-2">
          <ConditionsEditor entity={entity} lookups={lookups} items={draftConditions(action)} onChange={(items) => onChange({ conditions: JSON.stringify(items) })} />
          <p className="text-sm text-ink-soft">
            {action.type === "branch_if"
              ? "התנאים של הענף הזה נבדקים ראשונים."
              : "נבדק רק אם הענפים שלפניו לא התאימו."}
          </p>
        </div>
      );
    case "branch_else":
      return <p className="text-sm text-ink-soft">רץ כשאף ענף עם תנאי לא התאים.</p>;
    case "branch_end":
      return <p className="text-sm text-ink-soft">כאן נגמר הפיצול. הצעדים שאחריו רצים בכל מקרה.</p>;
    case "wait_else":
      return <p className="text-sm text-ink-soft">הצעדים מכאן ועד &quot;סוף ההמתנה&quot; רצים רק אם התנאי לא התקיים עד סוף ההמתנה.</p>;
    case "wait_end":
      return <p className="text-sm text-ink-soft">כאן נגמרת ההמתנה. הצעדים שאחריה רצים כשהתנאי התקיים.</p>;
    case "create_task":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={`כותרת המשימה (פעולה ${n})`} value={action.title} onChange={(e) => onChange({ title: e.target.value })} maxLength={300} className="sm:col-span-2" controlSize="sm" />
          <SelectField label="מועד" value={action.due_unit} onChange={(e) => onChange({ due_unit: e.target.value })} controlSize="sm">
            <option value="none">בלי מועד</option>
            <option value="minutes">בעוד X דקות</option>
            <option value="days">בעוד X ימים</option>
            <option value="business_days">בעוד X ימי עסקים</option>
          </SelectField>
          {action.due_unit !== "none" ? (
            <TextField label={action.due_unit === "minutes" ? "דקות" : action.due_unit === "business_days" ? "ימי עסקים (עד 60)" : "ימים"} value={action.due_amount} onChange={(e) => onChange({ due_amount: e.target.value })} dir="ltr" inputMode="numeric" controlSize="sm" />
          ) : null}
          <SelectField label="סוג" value={action.task_type} onChange={(e) => onChange({ task_type: e.target.value })} controlSize="sm">
            {TASK_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </SelectField>
          <SelectField label="באחריות" value={action.assign} onChange={(e) => onChange({ assign: e.target.value })} controlSize="sm">
            <option value="owner">האחראי על הרשומה</option>
            <option value="user">משתמש מסוים</option>
          </SelectField>
          {action.assign === "user" ? memberSelect("משתמש") : null}
        </div>
      );
    case "notify":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={`נוסח ההתראה (פעולה ${n})`} value={action.title} onChange={(e) => onChange({ title: e.target.value })} maxLength={200} className="sm:col-span-2" controlSize="sm" />
          <SelectField label="למי" value={action.to} onChange={(e) => onChange({ to: e.target.value })} controlSize="sm">
            <option value="owner">האחראי על הרשומה</option>
            <option value="admins">מנהלי המערכת</option>
            <option value="user">משתמש מסוים</option>
          </SelectField>
          {action.to === "user" ? memberSelect("משתמש") : null}
        </div>
      );
    case "assign_owner":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label="איך" value={action.mode} onChange={(e) => onChange({ mode: e.target.value })} controlSize="sm">
            <option value="round_robin">בסבב בין הזמינים</option>
            <option value="user">למשתמש מסוים</option>
          </SelectField>
          {action.mode === "user" ? memberSelect("משתמש") : pick("מי בסבב (ריק: כל העסק)", "team_id", lookups.teams)}
        </div>
      );
    case "add_tag":
      return pick("תגית", "tag_id", lookups.tags);
    case "set_lead_status": {
      // RVW-9: moving a lead to "not relevant" needs a reason from the organization's list;
      // while the list is empty the rule saves without one (owner, 13 October 2026)
      const disqualified = lookups.statuses.find((s) => s.id === action.status_id)?.kind === "disqualified";
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {pick("סטטוס", "status_id", lookups.statuses.filter((s) => s.kind !== "converted"))}
          {disqualified ? (
            lookups.reasons.length > 0 ? (
              <SelectField label="סיבה" value={action.reason_id ?? ""} onChange={(e) => onChange({ reason_id: e.target.value })} controlSize="sm" required>
                <option value="">בחירת סיבה</option>
                {lookups.reasons.map((reason) => (
                  <option key={reason.id} value={reason.id}>
                    {reason.name}
                  </option>
                ))}
              </SelectField>
            ) : (
              <p className="text-sm text-ink-soft sm:self-end">
                אין סיבות מוגדרות בעסק.{" "}
                <TextLink href={paths.settingsDisqualifyReasons(orgId)} target="_blank" className="font-medium">
                  להוספת סיבות
                  <span className="sr-only"> (נפתח בחלון חדש)</span>
                </TextLink>{" "}
                אחרי שמוסיפים, מרעננים את הדף ובוחרים סיבה.
              </p>
            )
          ) : null}
        </div>
      );
    }
    case "move_deal_stage":
      return pick(
        "שלב",
        "stage_id",
        lookups.pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, name: `${p.name}: ${s.name}` }))),
      );
    case "create_deal": {
      // AUT-02: the deal is linked to the record's customer (the engine decides which); open stages only
      const stages = action.pipeline_id ? openStagesOf(lookups.pipelines, action.pipeline_id) : [];
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={`שם העסקה (פעולה ${n})`}
            value={action.name}
            onChange={(e) => onChange({ name: e.target.value })}
            maxLength={DEAL_NAME_MAX}
            placeholder={defaultDealName(lookups.dealWord)}
            hint={`ריק: "${defaultDealName(lookups.dealWord)}"`}
            className="sm:col-span-2"
            controlSize="sm"
          />
          <SelectField label="תהליך מכירה" value={action.pipeline_id} onChange={(e) => onChange({ pipeline_id: e.target.value, stage_id: "" })} controlSize="sm">
            <option value="">בחירה</option>
            {lookups.pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <SelectField label="שלב" value={action.stage_id} onChange={(e) => onChange({ stage_id: e.target.value })} controlSize="sm" disabled={!action.pipeline_id}>
            <option value="">השלב הפתוח הראשון</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          <TextField label="שווי (₪, לא חובה)" value={action.amount} onChange={(e) => onChange({ amount: e.target.value })} dir="ltr" inputMode="decimal" controlSize="sm" placeholder="10,000" />
          <SelectField label="באחריות" value={action.assign} onChange={(e) => onChange({ assign: e.target.value })} controlSize="sm">
            <option value="owner">האחראי על הרשומה</option>
            <option value="user">משתמש מסוים</option>
          </SelectField>
          {action.assign === "user" ? memberSelect("משתמש") : null}
          {entity === "deal" ? (
            <div className="space-y-2 sm:col-span-2">
              {/* DEAL-08 follow-up: a deal that follows the deal that started the rule */}
              <Checkbox
                label="באותו תהליך מכירה של העסקה המקורית"
                hint="בשלב הפתוח הראשון שלו. אם התהליך נמחק, העסקה נוצרת בתהליך ובשלב שנבחרו למעלה."
                checked={action.pipeline_source === "1"}
                onChange={(e) => onChange({ pipeline_source: e.target.checked ? "1" : "" })}
              />
              <Checkbox
                label="להעתיק את ההכנסה החוזרת ואת השורות של העסקה המקורית"
                hint="סוג החיוב, הסכום החוזר וכל שורות המוצרים. התקופה החדשה מתחילה בתאריך החידוש של העסקה המקורית ונמשכת אותו פרק זמן. השווי מחושב מהשורות, אלא אם הוזן שווי."
                checked={action.copy_source === "1"}
                onChange={(e) => onChange({ copy_source: e.target.checked ? "1" : "" })}
              />
            </div>
          ) : null}
          <p className="text-sm text-ink-soft sm:col-span-2">
            העסקה מקושרת ללקוח של הרשומה: איש הקשר והחברה שלו, החברה, או איש הקשר והחברה של העסקה או המשימה.
            {entity === "deal" ? " עסקה שנוצרת מעסקה נרשמת כהמשך שלה." : ""}
          </p>
        </div>
      );
    }
    case "create_note":
      return (
        <TextareaField
          label={`נוסח ההערה (פעולה ${n})`}
          value={action.body}
          onChange={(e) => onChange({ body: e.target.value })}
          maxLength={NOTE_BODY_MAX}
          rows={3}
          hint={entity === "task" ? "ההערה נכתבת על הרשומות שהמשימה מקושרת אליהן, ומסומנת כהערה מאוטומציה." : "ההערה מסומנת כהערה מאוטומציה, ואינה נחשבת פעילות או קשר עם הלקוח."}
        />
      );
    case "send_sms": {
      // SMS-02: one SMS of an SMS template to the record (a deal: its contact); the queue judges consent and the pause
      const templates = serviceFilter(offeredSmsTemplates(lookups.smsTemplates ?? [], action.template_id));
      return (
        <div className="space-y-2">
          {templates.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">{pick(`תבנית SMS (פעולה ${n})`, "template_id", templates)}</div>
          ) : (
            <p className="text-sm text-ink-soft">
              אין עדיין תבניות SMS פעילות בעסק.{" "}
              <TextLink href={messageTemplatesPath(orgId)} target="_blank" className="font-medium">
                לתבניות ההודעה
                <span className="sr-only"> (נפתח בחלון חדש)</span>
              </TextLink>{" "}
              אחרי שמוסיפים, מרעננים את הדף ובוחרים תבנית.
            </p>
          )}
          <p className="text-sm text-ink-soft">
            {entity === "deal" ? "ההודעה נשלחת לאיש הקשר של העסקה, " : "ההודעה נשלחת "}
            למספר הטלפון שברשומה, בשם השולח של העסק. הודעת שיווק יוצאת רק ללקוח שהסכים לקבל SMS, עם המילה ״פרסומת״ ושורת ההסרה. כשהשליחה ללקוחות
            עצורה, ההודעה מחכה. עד שספק ה-SMS יחובר, ההודעות ממתינות בתור.
          </p>
        </div>
      );
    }
    case "send_whatsapp": {
      // (821) א: one WhatsApp of an approved Cloud template to the record (a deal: its contact); a payment rule offers utility only
      const templates = offeredWhatsappTemplates(lookups.whatsappTemplates ?? [], action.template_id, serviceOnly);
      const chosen = (lookups.whatsappTemplates ?? []).find((t) => t.id === action.template_id);
      // owner (881) ב: collection only for a payment recorder with the keys collection needs (or a step that already has it)
      const collectionOffered =
        (!!lookups.canRecordPayments && !!lookups.collection && !!lookups.documents && !!lookups.payments) || action.message_type === "collection";
      const fieldKeys = ["field_1", "field_2", "field_3"] as const;
      return (
        <div className="space-y-2">
          {templates.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {pick(`תבנית WhatsApp (פעולה ${n})`, "template_id", templates)}
              {chosen?.category === "utility" ? (
                <SelectField
                  label={`סוג ההודעה (פעולה ${n})`}
                  value={action.message_type || "requested_document"}
                  onChange={(e) => onChange({ message_type: e.target.value })}
                  controlSize="sm"
                >
                  <option value="requested_document">{WHATSAPP_STEP_TYPE_LABELS.requested_document}</option>
                  {collectionOffered ? <option value="collection">{WHATSAPP_STEP_TYPE_LABELS.collection}</option> : null}
                </SelectField>
              ) : null}
              {/* owner (882) ב: a field of the closed list for each variable of the template */}
              {chosen
                ? fieldKeys.slice(0, Math.min(chosen.variables, fieldKeys.length)).map((key, i) => (
                    <SelectField
                      key={key}
                      label={`משתנה {{${i + 1}}} (פעולה ${n})`}
                      value={action[key] || WHATSAPP_DEFAULT_FIELDS[i]}
                      onChange={(e) => onChange({ [key]: e.target.value })}
                      controlSize="sm"
                    >
                      {whatsappFieldsFor(entity).map((f) => (
                        <option key={f} value={f}>
                          {WHATSAPP_AUTOMATION_FIELD_LABELS[f]}
                        </option>
                      ))}
                    </SelectField>
                  ))
                : null}
            </div>
          ) : (
            <p className="text-sm text-ink-soft">
              אין עדיין תבניות WhatsApp שאושרו ב-Meta.{" "}
              <TextLink href={whatsappSettingsPath(orgId)} target="_blank" className="font-medium">
                להגדרות WhatsApp
                <span className="sr-only"> (נפתח בחלון חדש)</span>
              </TextLink>{" "}
              אחרי שתבנית מאושרת, מרעננים את הדף ובוחרים אותה.
            </p>
          )}
          <p className="text-sm text-ink-soft">
            {entity === "deal" ? "ההודעה נשלחת לאיש הקשר של העסקה, " : "ההודעה נשלחת "}
            למספר הטלפון שברשומה, מהמספר המחובר של העסק, ומחויבת מארנק ה-WhatsApp. כל משתנה בתבנית מתמלא מהשדה שנבחר לו, ברגע השליחה.
            הודעת שיווק יוצאת רק ללקוח שהסכים לקבל WhatsApp. כשהשליחה ללקוחות עצורה או מחוץ לשעות השליחה, ההודעה מחכה.
          </p>
        </div>
      );
    }
    case "prepare_document":
      // DOC-18: a task for the record's owner to issue the document; nothing is issued by the rule
      return (
        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField label={`סוג המסמך (פעולה ${n})`} value={action.document_type} onChange={(e) => onChange({ document_type: e.target.value })} controlSize="sm">
              <option value="">בחירה</option>
              {PREPARE_DOCUMENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {DOCUMENT_TYPE_LABELS[type]}
                </option>
              ))}
            </SelectField>
          </div>
          <p className="text-sm text-ink-soft">
            האוטומציה לא מפיקה מסמך ולא שולחת דבר לספק החשבוניות. היא יוצרת משימה לאחראי על {entity === "deal" ? "העסקה" : "איש הקשר"}, עם קישור
            להפקת המסמך. מי שמורשה להפיק בודק את הפרטים ומאשר. כשכבר יש משימה פתוחה כזו לאותו מסמך, לא נוצרת משימה נוספת.
          </p>
        </div>
      );
    case "ai_step": {
      // AUT-14: summarize or classify the record through AI; the result is saved on the record, never sent to a customer
      const mode = action.mode === "classify" ? "classify" : "summarize";
      // AUT-14 (724) ג: a field with an option over 40 characters is offered for a classification only while it is the
      // step's current field (a stored step keeps it; saving it as a new or changed step is refused)
      const fields = aiStepTargetFields(entity, mode, lookups.fields, action.target);
      const longOption = mode === "classify" && fields.some((field) => `cf:${field.key}` === action.target && aiStepOptionTooLong(field));
      // AUT-14 (796) א: a sensitive field is offered only while it is the stored step's field, marked, with what to do
      const sensitiveTarget = fields.some((field) => `cf:${field.key}` === action.target && aiStepSensitiveField(field));
      const instructions = action.instructions ?? "";
      return (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label={`מה צעד ה-AI עושה (פעולה ${n})`}
              value={mode}
              onChange={(e) => onChange({ mode: e.target.value, target: e.target.value === "classify" ? "" : "note" })}
              controlSize="sm"
            >
              {AI_STEP_MODES.map((m) => (
                <option key={m} value={m}>
                  {AI_STEP_MODE_LABELS[m]}
                </option>
              ))}
            </SelectField>
            <SelectField label="איפה לשמור את התוצאה" value={action.target} onChange={(e) => onChange({ target: e.target.value })} controlSize="sm">
              {mode === "summarize" ? <option value="note">הערה ברשומה</option> : <option value="">בחירת שדה בחירה</option>}
              {fields.map((field) => (
                <option key={field.key} value={`cf:${field.key}`}>
                  {aiStepSensitiveField(field) ? `שדה: ${field.label} ${AI_STEP_SENSITIVE_MARK}` : `שדה: ${field.label}`}
                </option>
              ))}
            </SelectField>
          </div>
          {sensitiveTarget ? <p className="text-sm text-warning">{AI_STEP_SENSITIVE_STORED}</p> : null}
          {longOption ? <p className="text-sm text-ink-soft">{AI_STEP_OPTION_TOO_LONG}</p> : null}
          {mode === "classify" && fields.length === 0 ? (
            <p className="text-sm text-ink-soft">אין שדה בחירה פעיל שאפשר לסווג אליו. מוסיפים שדה בחירה בהגדרות השדות, ואז מרעננים את הדף.</p>
          ) : null}
          <TextareaField
            label="הנחיה ל-AI (לא חובה)"
            value={instructions}
            onChange={(e) => onChange({ instructions: e.target.value })}
            maxLength={AI_STEP_INSTRUCTIONS_MAX}
            rows={2}
            hint={`${[...instructions].length}/${AI_STEP_INSTRUCTIONS_MAX}. ${mode === "classify" ? "למשל: לפי רמת העניין שהלקוח הביע." : "למשל: להדגיש מה הלקוח ביקש ומה התקציב."}`}
          />
          <p className="text-sm text-ink-soft">
            ה-AI קורא רק את הרשומה הזו: השדות שלה (בלי טלפון, אימייל ושדות רגישים) ו-20 הרשומות האחרונות בציר הזמן שלה, בלי הערות פרטיות.
            התוצאה נשמרת ברשומה ומסומנת &quot;נוצר ב-AI&quot;, ולעולם לא נשלחת ללקוח.{" "}
            {mode === "classify" ? `בסיווג נשמרת רק אחת מהאפשרויות של השדה; תשובה אחרת לא נשמרת. ${AI_STEP_TAG_NOTE}, כך שאפשר להמשיך לפיה בתנאי "יש תגית". ${AI_STEP_TAG_REPLACE_NOTE} ` : ""}
            כל צעד עולה קרדיט אחד ממכסת האוטומציות (20% מקרדיטי ה-AI של החודש). הצעד רץ רק כשה-AI מופעל בעסק.
            {" "}הצעדים שאחריו רצים אחרי שהתוצאה נשמרת, בדרך כלל תוך כמה דקות.
          </p>
          {lookups.aiSensitive ? (
            <p className="text-sm text-ink-soft">מצב רגיש פעיל בעסק, ולכן צעד AI לא שולח שום מידע ל-AI כל עוד המצב פעיל. הריצה תירשם עם הסבר.</p>
          ) : null}
        </div>
      );
    }
    case "call_webhook": {
      // AUT-09 (owner (779) א): one of the business's outgoing webhook destinations; API-04 signs, retries and logs it
      const offered = (lookups.webhooks ?? []).filter((w) => w.isActive || w.id === action.webhook_id);
      const unknownHeld = action.webhook_id !== "" && !offered.some((w) => w.id === action.webhook_id);
      return (
        <div className="space-y-2">
          {offered.length > 0 || unknownHeld ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField label={`כתובת webhook (פעולה ${n})`} value={action.webhook_id} onChange={(e) => onChange({ webhook_id: e.target.value })} controlSize="sm">
                <option value="">בחירה</option>
                {offered.map((hook) => (
                  <option key={hook.id} value={hook.id}>
                    {hook.isActive ? hook.name : `${hook.name} (כבויה)`}
                  </option>
                ))}
                {unknownHeld ? <option value={action.webhook_id}>הכתובת השמורה בכלל</option> : null}
              </SelectField>
            </div>
          ) : (
            <p className="text-sm text-ink-soft">
              אין עדיין כתובת webhook פעילה בעסק.{" "}
              <TextLink href={webhooksPath(orgId)} target="_blank" className="font-medium">
                להגדרות ה-Webhooks
                <span className="sr-only"> (נפתח בחלון חדש)</span>
              </TextLink>{" "}
              אחרי שמוסיפים, מרעננים את הדף ובוחרים כתובת.
            </p>
          )}
          <p className="text-sm text-ink-soft">
            נשלחת בקשה חתומה לכתובת שנבחרה, עם מזהים בלבד: הרשומה, האוטומציה וההרצה. אם הכתובת לא עונה, מנסים שוב לפי כללי ה-Webhooks, והמשלוח
            מופיע ביומן המשלוחים. כתובת כבויה או שנמחקה לא מקבלת כלום.
          </p>
        </div>
      );
    }
    case "run_automation": {
      // AUT-12: another rule of the same record type; it runs with its own conditions and counts in the monthly runs
      // a button rule is offered only to a button rule (it runs only when a person presses)
      const rules = (lookups.automations ?? []).filter(
        (a) => a.entity === entity && a.id !== selfId && (manual || a.triggerType !== "manual" || a.id === action.automation_id),
      );
      return (
        <div className="space-y-2">
          {rules.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField label={`איזו אוטומציה (פעולה ${n})`} value={action.automation_id} onChange={(e) => onChange({ automation_id: e.target.value })} controlSize="sm">
                <option value="">בחירה</option>
                {rules.map((rule) => (
                  <option key={rule.id} value={rule.id}>
                    {rule.isActive ? rule.name : `${rule.name} (כבויה)`}
                  </option>
                ))}
              </SelectField>
            </div>
          ) : (
            <p className="text-sm text-ink-soft">אין עדיין אוטומציה אחרת לאותו סוג רשומה.</p>
          )}
          <p className="text-sm text-ink-soft">
            האוטומציה שנבחרה רצה על אותה רשומה רק אם היא פעילה והרשומה עומדת בתנאים שלה. כל הרצה נספרת במכסה החודשית. שרשרת נעצרת אחרי 3
            אוטומציות, או כשאוטומציה הייתה מפעילה את עצמה שוב, ואז בעלי העסק ומנהלי המערכת מקבלים התראה.
          </p>
        </div>
      );
    }
    case "send_email": {
      // AUT-08: one email of an email template to the record (a deal: its contact); the queue judges consent and the pause
      const templates = serviceFilter(offeredEmailTemplates(lookups.emailTemplates ?? [], action.template_id));
      return (
        <div className="space-y-2">
          {templates.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">{pick(`תבנית אימייל (פעולה ${n})`, "template_id", templates)}</div>
          ) : (
            <p className="text-sm text-ink-soft">
              אין עדיין תבניות אימייל פעילות בעסק.{" "}
              <TextLink href={messageTemplatesPath(orgId)} target="_blank" className="font-medium">
                לתבניות ההודעה
                <span className="sr-only"> (נפתח בחלון חדש)</span>
              </TextLink>{" "}
              אחרי שמוסיפים, מרעננים את הדף ובוחרים תבנית.
            </p>
          )}
          <p className="text-sm text-ink-soft">
            {entity === "deal" ? "ההודעה נשלחת לאיש הקשר של העסקה, " : "ההודעה נשלחת "}
            לכתובת האימייל שברשומה, בלי קבצים מצורפים. הודעת שיווק יוצאת רק ללקוח שהסכים לקבל אימייל, עם המילה ״פרסומת״ ושורת ההסרה. כשהשליחה
            ללקוחות עצורה, ההודעה מחכה. עד שספק האימייל יחובר, ההודעות ממתינות בתור.
          </p>
        </div>
      );
    }
    case "create_quote": {
      // AUT-02 (rest): a draft quote on the deal or the contact, from one of the business's quote templates
      const templates = lookups.quoteTemplates ?? [];
      return (
        <div className="space-y-2">
          {templates.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {pick(`תבנית הצעת מחיר (פעולה ${n})`, "template_id", templates)}
              {/* owner's answer (ב), 26 October 2026: the record's owner first; this one only when the record's owner is not usable */}
              <SelectField label="אחראי לגיבוי" value={action.owner_id ?? ""} onChange={(e) => onChange({ owner_id: e.target.value })} controlSize="sm">
                <option value="">בלי גיבוי</option>
                {lookups.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
            </div>
          ) : (
            <p className="text-sm text-ink-soft">
              אין עדיין תבניות הצעת מחיר בעסק.{" "}
              <TextLink href={quoteTemplatesPath(orgId)} target="_blank" className="font-medium">
                לתבניות הצעת מחיר
                <span className="sr-only"> (נפתח בחלון חדש)</span>
              </TextLink>{" "}
              אחרי שמוסיפים, מרעננים את הדף ובוחרים תבנית.
            </p>
          )}
          <p className="text-sm text-ink-soft">
            {entity === "deal" ? "ההצעה נוצרת על העסקה, עם איש הקשר והחברה שלה." : "ההצעה נוצרת על איש הקשר, עם החברה שלו."} היא נשמרת כטיוטה
            ולא נשלחת ללקוח. היא באחריות האחראי על הרשומה; רק אם אין לרשומה אחראי פעיל, היא עוברת לאחראי לגיבוי. אם גם הוא לא פעיל או צופה בלבד,
            ההצעה נוצרת בלי אחראי. מוצר בלי מחיר בתבנית מקבל את המחיר של הלקוח (מחירון
            או מחיר המוצר); שורה שכבר אי אפשר להציע לא נכנסת. גם לקוח שמסומן &quot;לא למכור עד הסדרת חוב&quot; מקבל את ההצעה. יומן ההרצות מציין כל
            אחד מאלה.
          </p>
        </div>
      );
    }
    case "create_project": {
      // AUT-02 (rest): a project on the deal or the contact, plain or from one of the business's active project templates
      const templates = (lookups.projectTemplates ?? []).filter((t) => t.isActive || t.id === action.template_id);
      return (
        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label={`שם הפרויקט (פעולה ${n})`}
              value={action.name ?? ""}
              onChange={(e) => onChange({ name: e.target.value })}
              maxLength={PROJECT_NAME_MAX}
              placeholder="{{name}}"
              hint="ריק: שם הרשומה"
              className="sm:col-span-2"
              controlSize="sm"
            />
            <SelectField label="תבנית פרויקט" value={action.template_id ?? ""} onChange={(e) => onChange({ template_id: e.target.value })} controlSize="sm">
              <option value="">בלי תבנית</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </SelectField>
            {/* lookups.members holds only active members who are not viewers (readLookups): the engine's usable owners */}
            <SelectField label="אחראי לגיבוי" value={action.owner_id ?? ""} onChange={(e) => onChange({ owner_id: e.target.value })} controlSize="sm">
              <option value="">בלי גיבוי</option>
              {lookups.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectField>
          </div>
          <p className="text-sm text-ink-soft">
            {entity === "deal"
              ? "הפרויקט נוצר על העסקה, עם איש הקשר והחברה שלה. בעסקה, הפרויקט נוצר רק כשהעסקה נסגרה בהצלחה ואין לה פרויקט."
              : "הפרויקט נוצר על איש הקשר, עם החברה שלו."}{" "}
            תבנית מוסיפה את
            המשימות והשלבים שלה. האוטומציה יוצרת פרויקט אחד לכל רשומה. הוא באחריות האחראי על הרשומה; רק אם אין לרשומה אחראי פעיל, הוא עובר
            לאחראי לגיבוי. כשמודול הפרויקטים כבוי, הצעד לא רץ.
          </p>
        </div>
      );
    }
    case "set_field": {
      const choices = setFieldChoices(entity, lookups);
      const choice = choices.find((item) => item.key === action.field);
      if (choices.length === 0) {
        return <p className="text-sm text-ink-soft">לסוג הרשומה הזה עוד אין שדות שאפשר לעדכן. אפשר להוסיף שדות מותאמים בהגדרות.</p>;
      }
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label={`שדה (פעולה ${n})`}
            value={action.field}
            onChange={(e) => onChange({ field: e.target.value, value: "", relative_unit: "", relative_days: "" })}
            controlSize="sm"
          >
            <option value="">בחירת שדה</option>
            {choices.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </SelectField>
          {/* AUT-01 part B: a date field takes a fixed date or one counted from the day the rule runs */}
          {choice && isDateSetField(entity, choice.key, lookups) ? (
            <SelectField
              label={`איזה תאריך (פעולה ${n})`}
              value={action.relative_unit ?? ""}
              onChange={(e) => onChange({ relative_unit: e.target.value, relative_days: e.target.value ? action.relative_days || "0" : "", value: "" })}
              controlSize="sm"
            >
              <option value="">תאריך קבוע</option>
              <option value="calendar">בעוד X ימים</option>
              <option value="business">בעוד X ימי עבודה</option>
            </SelectField>
          ) : null}
          {choice && action.relative_unit ? (
            <TextField
              label={action.relative_unit === "business" ? `ימי עבודה (0 עד ${RELATIVE_DATE_MAX_DAYS})` : `ימים (0 עד ${RELATIVE_DATE_MAX_DAYS})`}
              value={action.relative_days ?? ""}
              onChange={(e) => onChange({ relative_days: e.target.value })}
              dir="ltr"
              inputMode="numeric"
              controlSize="sm"
              hint={
                action.relative_unit === "business"
                  ? "נספר מהיום שבו האוטומציה רצה, בלי ימי מנוחה וחגים של העסק. 0: היום, או יום העבודה הבא."
                  : "נספר מהיום שבו האוטומציה רצה. 0: היום."
              }
            />
          ) : choice ? (
            <SetFieldValue key={choice.key} choice={choice} value={action.value ?? ""} n={n} lookups={lookups} onChange={(value) => onChange({ value })} />
          ) : null}
        </div>
      );
    }
    default:
      return null;
  }
}

const CLEAR = "ריקון השדה";

/** AUT-01: the value a set_field step writes, in the field's own kind of input. Empty clears the field. */
function SetFieldValue({
  choice,
  value,
  n,
  lookups,
  onChange,
}: {
  choice: SetFieldChoice;
  value: string;
  n: number;
  lookups: Lookups;
  onChange: (value: string) => void;
}) {
  const label = `הערך החדש (פעולה ${n})`;
  const list = (items: Array<{ value: string; label: string }>, clearable = true) => (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} controlSize="sm">
      {clearable ? <option value="">{CLEAR}</option> : <option value="">בחירה</option>}
      {items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </SelectField>
  );
  if (choice.key === "source_id") return list(lookups.sources.map((s) => ({ value: s.id, label: s.name })));
  if (choice.key === "task_type") return list(TASK_TYPES.map((t) => ({ value: t.value, label: t.label })), false);
  // AUT-01 part B: the CON-10 lists, and the deal's expected close date
  if (choice.key === "preferred_channel") return list(CHANNEL_CHOICES.map((c) => ({ value: c.value, label: c.label })));
  if (choice.key === "preferred_locale") return list(LOCALE_CHOICES.map((c) => ({ value: c.value, label: c.label })));
  if (choice.key === "expected_close_date") return <DateField label={label} value={value} onChange={onChange} hint="בלי תאריך: השדה יתרוקן." />;
  const field = choice.definition;
  if (!field) return null;
  const text = (props: { dir?: "ltr"; inputMode?: "decimal" | "numeric" | "tel" | "email" | "url"; type?: string; hint?: string }) => (
    <TextField
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      controlSize="sm"
      maxLength={2000}
      hint={props.hint ?? "ריק: השדה יתרוקן."}
      dir={props.dir}
      inputMode={props.inputMode}
      type={props.type}
    />
  );
  switch (field.type) {
    case "select":
    case "status":
      return list(field.options.map((option) => ({ value: option, label: option })));
    case "rating":
      return list(["1", "2", "3", "4", "5"].map((v) => ({ value: v, label: `${v} מתוך 5` })));
    case "user":
      return list((field.choices ?? lookups.members.map((m) => ({ value: m.id, label: m.name }))).map((c) => ({ value: c.value, label: c.label })));
    case "checkbox":
      return (
        <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} controlSize="sm">
          <option value="true">כן</option>
          <option value="">לא</option>
        </SelectField>
      );
    case "multi_select": {
      const picked = value.split("\n").filter(Boolean);
      return (
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-sm font-medium">{label}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {field.options.map((option) => (
              <Checkbox
                key={option}
                label={option}
                checked={picked.includes(option)}
                onChange={(e) => onChange(field.options.filter((o) => (o === option ? e.target.checked : picked.includes(o))).join("\n"))}
              />
            ))}
          </div>
          <p className="mt-1 text-sm text-ink-soft">בלי בחירה: השדה יתרוקן.</p>
        </fieldset>
      );
    }
    case "date":
      return <DateField label={label} value={value} onChange={onChange} hint="בלי תאריך: השדה יתרוקן." />;
    case "datetime":
      return text({ type: "datetime-local", dir: "ltr" });
    case "number":
    case "percent":
      return text({ dir: "ltr", inputMode: "decimal" });
    case "currency":
      return text({ dir: "ltr", inputMode: "decimal", hint: "בשקלים. ריק: השדה יתרוקן." });
    case "phone":
      return text({ dir: "ltr", inputMode: "tel" });
    case "email":
      return text({ dir: "ltr", inputMode: "email" });
    case "url":
      return text({ dir: "ltr", inputMode: "url" });
    case "il_id":
    case "il_company_id":
      return text({ dir: "ltr", inputMode: "numeric" });
    // FLD-06: minutes or hours:minutes, as the record form takes it
    case "duration":
      return text({ dir: "ltr", inputMode: "numeric", hint: "בדקות (90) או בשעות ודקות (1:30). ריק: השדה יתרוקן." });
    // FLD-06: Markdown marks typed here work as in a note (bold, lists, links)
    case "rich_text":
    case "long_text":
    case "text":
    // FLD-06 part B: an address is one line of text
    case "address":
      return text({});
    // FLD-06 part B: never offered (setFieldChoices leaves them out; the database refuses them in a run)
    case "record_link":
    case "file":
    // FLD-12: never offered (automationSettable; app.custom_value_ok refuses every value of a computed field)
    case "formula":
    case "rollup":
    case "autonumber":
      return null;
    default: {
      // every type has its own input: a new type fails the build here until it gets one
      const unhandled: never = field.type;
      return unhandled;
    }
  }
}
