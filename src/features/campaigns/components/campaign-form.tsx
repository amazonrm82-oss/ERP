"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createCampaignAction, updateCampaignAction } from "../actions";
import { CAMPAIGN_CHANNEL_LABELS, CAMPAIGN_CHANNELS, CAMPAIGN_WHATSAPP_FIELD_LABELS, CAMPAIGN_WHATSAPP_FIELDS, type CampaignChannel } from "../model";
import { campaignPath } from "../paths";

type Option = { value: string; label: string };
type TemplateOption = Option & { channel: CampaignChannel; variables?: number };

export type CampaignFormValues = {
  name: string;
  channel: CampaignChannel;
  segmentId: string | null;
  templateId: string | null;
  scheduledAt: string; // datetime-local in the business zone, or ""
  attributionDays: number;
  whatsappFields: string[];
  // CMP-05: the subject test
  subjectB: string | null;
  abShare: number;
  abWaitHours: number;
};

type Props = {
  orgId: string;
  campaignId?: string;
  initial?: CampaignFormValues;
  segments: Option[];
  templates: TemplateOption[];
};

/** A campaign draft: name, channel, segment, template, send time (CMP-01). The database judges the template again. */
export function CampaignForm({ orgId, campaignId, initial, segments, templates }: Props) {
  const action = campaignId ? updateCampaignAction.bind(null, orgId, campaignId) : createCampaignAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState<{ id: string }>, FormData>(
    action as (prev: FormState<{ id: string }>, formData: FormData) => Promise<FormState<{ id: string }>>,
    null,
  );
  const failure = state && !state.ok ? state : null;
  const created = state && state.ok && !campaignId ? state.data : undefined;
  const [channel, setChannel] = useState<CampaignChannel>(initial?.channel ?? "email");
  const [templateId, setTemplateId] = useState<string>(initial?.templateId ?? "");
  const shown = templates.filter((t) => t.channel === channel);
  const variables = channel === "whatsapp" ? (shown.find((t) => t.value === templateId)?.variables ?? 0) : 0;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <TextField
        label="שם הקמפיין"
        name="name"
        required
        maxLength={120}
        autoComplete="off"
        defaultValue={failure?.values?.name ?? initial?.name}
        error={failure?.fieldErrors?.name}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="ערוץ"
          name="channel"
          value={channel}
          onChange={(e) => {
            setChannel(e.target.value as CampaignChannel);
            setTemplateId("");
          }}
          error={failure?.fieldErrors?.channel}
        >
          {CAMPAIGN_CHANNELS.map((key) => (
            <option key={key} value={key}>
              {CAMPAIGN_CHANNEL_LABELS[key]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="סגמנט"
          name="segment_id"
          defaultValue={failure?.values?.segment_id ?? initial?.segmentId ?? ""}
          error={failure?.fieldErrors?.segment_id}
          hint="רשימה מסוננת שומרים קודם כסגמנט, מתוך הרשימה."
        >
          <option value="">בחרו סגמנט</option>
          {segments.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </SelectField>
      </div>
      <SelectField
        label="תבנית"
        name="template_id"
        value={templateId}
        onChange={(e) => setTemplateId(e.target.value)}
        error={failure?.fieldErrors?.template_id}
        hint={
          channel === "whatsapp"
            ? "רק תבנית ש-Meta אישרה, שיווקית או עדכון (utility). גם בתבנית עדכון נשלח רק למי שנתן הסכמה לדיוור."
            : "רק תבנית שיווקית של הערוץ. השורה \"פרסומת\" וקישור ההסרה נוספים לבד."
        }
      >
        <option value="">בחרו תבנית</option>
        {shown.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </SelectField>
      {channel === "whatsapp" && variables > 0 ? (
        <fieldset className="space-y-2">
          <legend className="text-md font-medium text-ink">מה נכנס במשתנים של התבנית</legend>
          {Array.from({ length: variables }, (_, i) => (
            <SelectField
              key={i}
              label={`משתנה ${i + 1}`}
              name="whatsapp_fields"
              defaultValue={initial?.whatsappFields[i] ?? CAMPAIGN_WHATSAPP_FIELDS[i]}
            >
              {CAMPAIGN_WHATSAPP_FIELDS.map((key) => (
                <option key={key} value={key}>
                  {CAMPAIGN_WHATSAPP_FIELD_LABELS[key]}
                </option>
              ))}
            </SelectField>
          ))}
        </fieldset>
      ) : null}
      {channel === "email" ? (
        <fieldset className="space-y-3 rounded-md border border-line p-3">
          <legend className="px-1 text-md font-medium text-ink">בדיקת נושא (A/B)</legend>
          <TextField
            label="נושא נוסף לבדיקה"
            name="subject_b"
            maxLength={200}
            autoComplete="off"
            defaultValue={failure?.values?.subject_b ?? initial?.subjectB ?? ""}
            error={failure?.fieldErrors?.subject_b}
            hint="ריק: בלי בדיקה. חלק מהנמענים יקבלו את נושא התבנית וחלק את הנושא הזה, והשאר יקבלו את הנושא שזכה."
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="אחוז הנמענים בבדיקה"
              name="ab_share"
              type="number"
              inputMode="numeric"
              min={10}
              max={50}
              defaultValue={failure?.values?.ab_share ?? String(initial?.abShare ?? 20)}
              error={failure?.fieldErrors?.ab_share}
              hint="בין 10 ל-50. חצי מהם מקבלים כל נושא."
            />
            <TextField
              label="שעות המתנה לפני ההחלטה"
              name="ab_wait_hours"
              type="number"
              inputMode="numeric"
              min={1}
              max={72}
              defaultValue={failure?.values?.ab_wait_hours ?? String(initial?.abWaitHours ?? 4)}
              error={failure?.fieldErrors?.ab_wait_hours}
              hint="השעות נספרות מההודעה הראשונה של הבדיקה שנשלחה בפועל. הזוכה נבחר לפי פתיחות כשספירת פתיחות פועלת בעסק; אחרת בעלים או מנהל מערכת בוחרים אותו."
            />
          </div>
        </fieldset>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="מועד שליחה"
          name="scheduled_at"
          type="datetime-local"
          defaultValue={failure?.values?.scheduled_at ?? initial?.scheduledAt ?? ""}
          error={failure?.fieldErrors?.scheduled_at}
          hint="ריק: מיד אחרי האישור. ההודעות יוצאות רק בשעות השליחה של העסק."
        />
        <TextField
          label="ימים לייחוס הכנסה"
          name="attribution_days"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          defaultValue={failure?.values?.attribution_days ?? String(initial?.attributionDays ?? 30)}
          error={failure?.fieldErrors?.attribution_days}
          hint="עסקה שנסגרה בזכייה בתוך הימים האלה אחרי השליחה נספרת לקמפיין."
        />
      </div>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <FormNotice message={state && state.ok && campaignId ? state.message : null} />
      <SubmitButton pending={pending}>{campaignId ? "שמירת השינויים" : "שמירה כטיוטה"}</SubmitButton>
      {created ? (
        <p role="status" className="text-sm">
          הקמפיין נשמר.{" "}
          <Link href={campaignPath(orgId, created.id)} className="font-medium text-accent-strong underline-offset-2 hover:underline">
            פתיחת הקמפיין
          </Link>
        </p>
      ) : null}
    </form>
  );
}
