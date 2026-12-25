"use client";

import { useActionState, useState } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import {
  deleteCloudTemplateAction,
  saveCloudTemplateAction,
  setCloudTemplateAutomaticAction,
  setCloudTemplatePunchCardAction,
  submitCloudTemplateAction,
} from "../template-actions";
import type { CloudTemplate } from "../template-queries";
import {
  AUTOMATIC_KIND_LABELS,
  automaticKindsFor,
  automaticMarkable,
  BUTTON_TEXT_MAX,
  MARKETING_OPTOUT_EXAMPLE,
  CATEGORY_LABELS,
  CLOUD_TEMPLATE_CATEGORIES,
  CLOUD_TEMPLATE_LANGUAGES,
  LANGUAGE_LABELS,
  PUNCH_CARD_KIND_LABELS,
  PUNCH_CARD_KINDS,
  punchCardMarkable,
  STATUS_LABELS,
  TEMPLATE_BODY_MAX,
  type CloudTemplateStatus,
} from "../templates";

const TONE: Record<CloudTemplateStatus, BadgeTone> = {
  draft: "neutral",
  pending: "warning",
  approved: "success",
  rejected: "danger",
  paused: "warning",
};

type Props = { orgId: string; templates: CloudTemplate[]; editable: boolean };

/**
 * WA-04 (owner (762) א): the business's WhatsApp templates. Owners and admins add a draft, change a draft or a rejected one,
 * submit it for WhatsApp's approval and remove it. Only an approved template is sent outside the customer's 24-hour window.
 */
export function CloudTemplatesCard({ orgId, templates, editable }: Props) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  return (
    <Card aria-labelledby="wa-templates-title">
      <CardHeader id="wa-templates-title" title="תבניות הודעה של WhatsApp" />
      <CardBody className="space-y-4">
        <p className="text-md text-ink-soft">
          ללקוח שכתב לעסק ב-24 השעות האחרונות אפשר לענות בטקסט חופשי. אחרי 24 שעות WhatsApp מרשה לשלוח רק תבנית שהיא אישרה מראש. משתנים
          כותבים כ-{"{{1}}"}, {"{{2}}"} וכן הלאה, ואת הערכים ממלאים בזמן השליחה.
        </p>
        <p className="text-md text-ink-soft">
          הודעות הכרטיסייה האוטומטיות נשלחות ב-WhatsApp ללקוח שמעדיף WhatsApp, רק מתבנית שירות מאושרת שסומנה להן, עם שלושה משתנים:{" "}
          {"{{1}}"} שם פרטי, {"{{2}}"} שם הכרטיסייה, {"{{3}}"} הכניסות שנשארו או תאריך התוקף. צריך גם מספר מחובר שעובד ויתרה
          בארנק WhatsApp. עד שהתבנית מאושרת, או כשאחד מהם חסר, ההודעה יוצאת ב-SMS או באימייל.
        </p>
        {templates.length === 0 ? <p className="text-md text-ink-soft">עוד אין תבניות.</p> : null}
        <ul className="space-y-3">
          {templates.map((t) => (
            <li key={t.id} className="space-y-2 rounded-md border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span dir="ltr" className="font-medium text-ink">
                  {t.name}
                </span>
                <Badge tone={TONE[t.status]}>{STATUS_LABELS[t.status]}</Badge>
                <span className="text-sm text-ink-soft">
                  {CATEGORY_LABELS[t.category]} · {LANGUAGE_LABELS[t.language]}
                </span>
              </div>
              <p dir={t.language === "en" ? "ltr" : undefined} className="break-words whitespace-pre-wrap text-md text-ink">
                {t.body}
              </p>
              {t.meetingLinkButton ? (
                <p className="text-sm text-ink-soft">
                  כפתור: &quot;{t.buttonText}&quot;, עם קישור לשינוי או ביטול של הפגישה. התבנית נשלחת רק כהודעה אוטומטית על פגישה.
                </p>
              ) : null}
              {t.punchCardKind ? (
                <p className="text-sm text-ink-soft">
                  משמשת להודעה האוטומטית &quot;{PUNCH_CARD_KIND_LABELS[t.punchCardKind]}&quot;
                  {t.status === "approved" ? "." : ", אחרי שתאושר."}
                </p>
              ) : null}
              {editable && editing !== t.id && (punchCardMarkable(t) || t.punchCardKind) ? <PunchCardMark orgId={orgId} template={t} /> : null}
              {t.automaticKind ? (
                <p className="text-sm text-ink-soft">
                  משמשת להודעה האוטומטית &quot;{AUTOMATIC_KIND_LABELS[t.automaticKind]}&quot; ללקוחות שבחרו WhatsApp
                  {t.status === "approved" ? "." : ", אחרי שתאושר."}
                </p>
              ) : null}
              {editable && editing !== t.id && (automaticMarkable(t) || t.automaticKind) ? <AutomaticMark orgId={orgId} template={t} /> : null}
              {t.status === "rejected" ? <p className="text-sm text-danger">WhatsApp דחתה את התבנית. אפשר לתקן אותה ולשלוח שוב לאישור.</p> : null}
              {editable && editing === t.id ? (
                <TemplateForm orgId={orgId} template={t} onDone={() => setEditing(null)} />
              ) : editable ? (
                <div className="flex flex-wrap gap-2">
                  {t.status === "draft" || t.status === "rejected" ? (
                    <>
                      <Button variant="secondary" size="sm" onClick={() => setEditing(t.id)}>
                        עריכה
                      </Button>
                      <ActionButton action={submitCloudTemplateAction.bind(null, orgId, t.id)} pendingText="שולחים…" srLabel={t.name}>
                        שליחה לאישור
                      </ActionButton>
                    </>
                  ) : null}
                  <ActionButton
                    action={deleteCloudTemplateAction.bind(null, orgId, t.id)}
                    pendingText="מוחקים…"
                    srLabel={t.name}
                    confirm="למחוק את התבנית? הודעות שכבר נשלחו ממנה נשארות בציר הזמן."
                    confirmLabel="מחיקת התבנית"
                  >
                    מחיקה
                  </ActionButton>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          editing === "new" ? (
            <TemplateForm orgId={orgId} template={null} onDone={() => setEditing(null)} />
          ) : (
            <Button variant="secondary" onClick={() => setEditing("new")}>
              תבנית חדשה
            </Button>
          )
        ) : (
          <p className="text-sm text-ink-soft">תבניות מוסיפים ומשנים בעלי העסק ומנהלי המערכת, כשהעסק פעיל ו-WhatsApp כלול בחבילה.</p>
        )}
      </CardBody>
    </Card>
  );
}

function TemplateForm({ orgId, template, onDone }: { orgId: string; template: CloudTemplate | null; onDone: () => void }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveCloudTemplateAction.bind(null, orgId, template?.id ?? null), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField
          label="שם התבנית ב-WhatsApp"
          name="name"
          dir="ltr"
          maxLength={100}
          required
          defaultValue={values?.name ?? template?.name ?? ""}
          error={errors.name}
          hint="אותיות באנגלית קטנות, ספרות וקו תחתון"
        />
        <SelectField label="שפה" name="language" defaultValue={values?.language ?? template?.language ?? "he"} error={errors.language}>
          {CLOUD_TEMPLATE_LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {LANGUAGE_LABELS[l]}
            </option>
          ))}
        </SelectField>
        <SelectField label="סוג" name="category" defaultValue={values?.category ?? template?.category ?? "utility"} error={errors.category}>
          {CLOUD_TEMPLATE_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextareaField
        label="גוף ההודעה"
        name="body"
        rows={4}
        maxLength={TEMPLATE_BODY_MAX}
        required
        defaultValue={values?.body ?? template?.body ?? ""}
        error={errors.body}
        hint={`לדוגמה: שלום {{1}}, התור שלך נקבע ל-{{2}}. תבנית שיווקית מתחילה במילה "פרסומת" ויש בה שורת הסרה, למשל: ${MARKETING_OPTOUT_EXAMPLE}`}
      />
      {/* owner (884) ב: one URL button with the customer's change or cancel link (meeting messages only) */}
      <Checkbox
        label="כפתור עם קישור לשינוי או ביטול הפגישה"
        name="meeting_link_button"
        defaultChecked={values ? values.meeting_link_button === "on" : (template?.meetingLinkButton ?? false)}
        hint="לתבנית שירות של הודעת פגישה בלבד. הקישור האישי של הלקוח נוסף לכפתור ברגע השליחה."
      />
      <TextField
        label="הטקסט של הכפתור"
        name="button_text"
        maxLength={BUTTON_TEXT_MAX}
        defaultValue={values?.button_text ?? template?.buttonText ?? ""}
        error={errors.button_text ?? errors.meeting_link_button}
        hint={`עד ${BUTTON_TEXT_MAX} תווים, למשל: שינוי או ביטול`}
      />
      <div className="flex flex-wrap gap-2">
        <SubmitButton>{template ? "שמירה" : "הוספת טיוטה"}</SubmitButton>
        <Button variant="secondary" onClick={onDone}>
          סגירה
        </Button>
      </div>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

/** PKG-03 (owner (773) ג): mark the template as the business's punch card notice of a kind, or clear the mark. */
function PunchCardMark({ orgId, template }: { orgId: string; template: CloudTemplate }) {
  const [kind, setKind] = useState<string>(template.punchCardKind ?? "");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <SelectField label="הודעת כרטיסייה אוטומטית" name={`punch_card_kind_${template.id}`} value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">לא בשימוש</option>
        {PUNCH_CARD_KINDS.map((k) => (
          <option key={k} value={k}>
            {PUNCH_CARD_KIND_LABELS[k]}
          </option>
        ))}
      </SelectField>
      <ActionButton
        action={setCloudTemplatePunchCardAction.bind(null, orgId, template.id, kind)}
        pendingText="שומרים…"
        srLabel={template.name}
        disabled={kind === (template.punchCardKind ?? "")}
      >
        שמירת הסימון
      </ActionButton>
    </div>
  );
}

/** (821) א: mark the template as the business's automatic WhatsApp of a kind (meetings, collection), or clear the mark. */
function AutomaticMark({ orgId, template }: { orgId: string; template: CloudTemplate }) {
  const [kind, setKind] = useState<string>(template.automaticKind ?? "");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <SelectField label="הודעה אוטומטית ללקוח" name={`automatic_kind_${template.id}`} value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">לא בשימוש</option>
        {automaticKindsFor(template).map((k) => (
          <option key={k} value={k}>
            {AUTOMATIC_KIND_LABELS[k]}
          </option>
        ))}
      </SelectField>
      <ActionButton
        action={setCloudTemplateAutomaticAction.bind(null, orgId, template.id, kind)}
        pendingText="שומרים…"
        srLabel={template.name}
        disabled={kind === (template.automaticKind ?? "")}
      >
        שמירת הסימון
      </ActionButton>
    </div>
  );
}
