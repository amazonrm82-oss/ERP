"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { AiCopyDraft } from "@/features/ai/components/ai-copy-draft";
import type { AiTone } from "@/features/ai/tone";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, SelectField } from "@/components/ui/field";
import { MailIcon } from "@/components/ui/icons";
import { formatBytes } from "@/features/files/types";
import { hiddenTemplatesText, splitCardTemplates } from "@/features/message-templates/card-fields";
import type { MergeValues } from "@/features/message-templates/fields";
import { languageMismatchText, type TemplateLanguage } from "@/features/message-templates/customer-language";
import { messageTemplatesPath } from "@/features/message-templates/paths";
import { marketingEnvelopeMissing, marketingEnvelopeMissingText } from "@/features/message-sending/marketing-details";
import { MESSAGE_TYPE_LABELS } from "@/features/message-templates/templates";
import { emailTrackingLine, lastTrackedAt } from "@/features/message-sending/email-tracking";
import type { MessageType } from "@/features/messaging/providers/types";

import { DateField } from "@/components/ui/date-picker";
import { zoneDate } from "@/lib/format";

import { cancelScheduledEmailAction, sendRecordEmailAction } from "../actions";
import { addDays, nextScheduleTime, SCHEDULE_DAYS_AHEAD, scheduledAtText, scheduleSendIso, scheduleSendProblem, scheduleTimes } from "../schedule";
import {
  emailPreview,
  fileSelectionProblem,
  queuedEmailStateText,
  RECORD_EMAIL_MAX_FILES,
  type PickableFile,
  type QueuedEmail,
  type RecordEmailKind,
  replyPathText,
} from "../logic";

type Template = { id: string; name: string; messageType: MessageType; subject: string | null; body: string; locale?: string | null };

type Props = {
  // AI-04 (704) ב: "ניסוח עם AI" as a draft to copy (AI on, a person who may write); the send stays template-only
  aiDraft?: boolean;
  // AI-04 (709 ב): the business's tone, preselected in the draft window
  aiTone?: AiTone | null;
  // owner (783) א: whether a customer's reply comes back to the system (the deployment takes inbound email)
  repliesToSystem?: boolean;
  orgId: string;
  kind: RecordEmailKind;
  recordId: string;
  address: string;
  templates: Template[];
  files: PickableFile[];
  library: PickableFile[];
  queued: (QueuedEmail & { senderName: string | null })[];
  values: MergeValues;
  canManageTemplates: boolean;
  timeZone: string;
  // HEB-07 (679) א: the customer's language (the templates in it are listed first)
  customerLanguage?: TemplateLanguage;
  // EML-06: the person's own signature, added at the end of the email (null = none)
  signature?: string | null;
  // issue #30: the trigger as the screen's main (filled) button
  primary?: boolean;
};

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

/**
 * EML-02: "שליחת אימייל" on a record's card. The person picks an email template (shown filled with the record's values,
 * a marketing one inside the envelope the system adds) and up to 5 files of the record and the content library (with any
 * template, owner (198) ב; the audit log records which went), and the email is queued; it goes
 * from the platform's address with the person's own address as "reply to". Until a provider is set it waits ("ממתין
 * לשליחה"); the card lists the last emails sent from it and their state.
 */
export function SendEmailDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={props.primary ? "primary" : "secondary"} size="sm" onClick={() => setOpen(true)}>
        <MailIcon className="size-4" />
        שליחת אימייל
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="שליחת אימייל ללקוח" variant="sheet">
        {open ? <SendEmailForm {...props} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function SendEmailForm({ orgId, kind, recordId, address, templates: allTemplates, files, library, queued, values, canManageTemplates, timeZone, customerLanguage = "he", aiDraft = false, aiTone = null, repliesToSystem = false, signature = null, onClose }: Props & { onClose: () => void }) {
  // EML-02 (owner, 15 November 2026): a template holding a field the card does not fill is not offered at all; one line
  // says how many were left out (the database refuses such a template too)
  const { offered: templates, hidden } = splitCardTemplates(allTemplates);
  const hiddenText = hiddenTemplatesText(hidden);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [pickedLibrary, setPickedLibrary] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // EML-06: a chosen send time, in the business's zone (the database judges it again)
  const [now] = useState(() => new Date());
  const today = zoneDate(now, timeZone);
  const [scheduled, setScheduled] = useState(false);
  const [day, setDay] = useState(() => (nextScheduleTime(now, timeZone) ? today : addDays(today, 1)));
  const [time, setTime] = useState(() => nextScheduleTime(now, timeZone) ?? "09:00");
  const sendAt = scheduled ? scheduleSendIso(day, time, timeZone) : null;
  const scheduleProblem = scheduled ? scheduleSendProblem(sendAt, new Date(), timeZone) : null;
  const [pending, startTransition] = useTransition();

  const template = templates.find((t) => t.id === templateId) ?? null;
  // a marketing message carries the business's address and phone (the envelope); warned and not sent while either is missing
  const envelopeText = template && template.messageType === "marketing" ? marketingEnvelopeMissingText(marketingEnvelopeMissing(values)) : null;
  const preview = template ? emailPreview(template, values, customerLanguage, signature) : null;
  const languageText = template ? languageMismatchText(template.locale, customerLanguage) : null;
  // owner (198) ב: library files go with a marketing template and with a card's service template alike (a manual send
  // from the card only); a service email stays a service email, without the marketing envelope
  const libraryOffered = template !== null && library.length > 0;
  const sentLibrary = libraryOffered ? pickedLibrary : [];
  const fileProblem = fileSelectionProblem(files, picked, library, sentLibrary);

  function toggle(set: typeof setPicked, id: string, on: boolean) {
    set((current) => (on ? [...new Set([...current, id])] : current.filter((x) => x !== id)));
  }

  function send() {
    if (!template || fileProblem || envelopeText || scheduleProblem) return;
    setFailure(null);
    startTransition(async () => {
      const result = await sendRecordEmailAction(orgId, kind, recordId, template.id, picked, sentLibrary, scheduled ? sendAt : null);
      if (result.ok) setDone(result.message ?? "האימייל נכנס לתור השליחה.");
      else setFailure(result.message);
    });
  }

  if (done) {
    return (
      <div className="space-y-4">
        <p className="text-md" role="status">
          {done}
        </p>
        <Button variant="secondary" onClick={onClose} autoFocus>
          סגירה
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-soft">
        נשלח אל <span dir="ltr" className="font-medium text-ink">{address}</span> מהכתובת של המערכת. {replyPathText(repliesToSystem)}
      </p>
      {templates.length === 0 ? (
        <p className="text-md text-ink-soft">
          אין תבנית אימייל שאפשר לשלוח מכאן.{" "}
          {canManageTemplates ? (
            <Link href={messageTemplatesPath(orgId)} className={linkClass}>
              להוספת תבנית
            </Link>
          ) : (
            "בעלים ומנהלי מערכת יכולים להוסיף תבנית."
          )}
        </p>
      ) : null}
      {templates.length === 0 && hiddenText ? <p className="text-sm text-ink-soft">{hiddenText}</p> : null}
      {templates.length === 0 ? null : (
        <>
          <SelectField label="תבנית" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {`${t.name} (${MESSAGE_TYPE_LABELS[t.messageType]})`}
              </option>
            ))}
          </SelectField>
          {hiddenText ? <p className="text-sm text-ink-soft">{hiddenText}</p> : null}
          {languageText ? <p className="text-sm text-ink-soft">{languageText}</p> : null}
          <FormError message={envelopeText} />
          {preview ? (
            <div className="space-y-2 rounded-md border border-line bg-canvas px-3 py-3" aria-label="תצוגה מקדימה">
              {preview.subject !== null ? (
                <p className="text-md text-ink">
                  <span className="font-medium">נושא: </span>
                  <span className="break-words">{preview.subject}</span>
                </p>
              ) : null}
              <p dir={template?.locale === "en" ? "auto" : undefined} className="break-words whitespace-pre-wrap text-md text-ink">
                {preview.body}
              </p>
            </div>
          ) : null}
          <p className="text-sm text-ink-soft">
            {signature ? "החתימה שלכם תתווסף בסוף האימייל. " : "אין לכם חתימה להודעות. "}
            <Link href={`/o/${orgId}/settings/account`} className={linkClass}>
              {signature ? "לעריכת החתימה" : "להוספת חתימה"}
            </Link>
          </p>
          {preview && preview.unfilled.length > 0 ? (
            <p className="text-sm text-ink-soft">{`שדות שהמערכת תמלא בזמן השליחה: ${preview.unfilled.join(", ")}`}</p>
          ) : null}
          {preview?.marketing ? (
            <p className="text-sm text-ink-soft">
              זו הודעה שיווקית: היא תישלח רק אם הלקוח הסכים לקבל הודעות באימייל, והמערכת מוסיפה לה את המילה ״פרסומת״, את פרטי העסק ואת שורת ההסרה.
            </p>
          ) : null}
        </>
      )}

      <fieldset className="space-y-2">
        <legend className="font-medium">{`קבצים לצירוף (עד ${RECORD_EMAIL_MAX_FILES}, עד 10MB יחד)`}</legend>
        <h3 className="text-sm font-medium text-ink-soft">מהרשומה</h3>
        {files.length === 0 ? (
          <p className="text-sm text-ink-soft">אין ברשומה קבצים לצרף.</p>
        ) : (
          <ul className="max-h-48 space-y-2 overflow-y-auto">
            {files.map((file) => (
              <li key={file.id}>
                <Checkbox
                  label={file.name}
                  hint={formatBytes(file.sizeBytes)}
                  checked={picked.includes(file.id)}
                  onChange={(event) => toggle(setPicked, file.id, event.target.checked)}
                />
              </li>
            ))}
          </ul>
        )}
        {libraryOffered ? (
          <>
            <h3 className="text-sm font-medium text-ink-soft">מספריית התוכן</h3>
            {preview && !preview.marketing ? (
              <p className="text-sm text-ink-soft">הקבצים יישלחו כחלק מהודעת השירות, בלי תוספות של הודעה שיווקית.</p>
            ) : null}
            <ul className="max-h-48 space-y-2 overflow-y-auto">
              {library.map((item) => (
                <li key={item.id}>
                  <Checkbox
                    label={item.name}
                    hint={formatBytes(item.sizeBytes)}
                    checked={pickedLibrary.includes(item.id)}
                    onChange={(event) => toggle(setPickedLibrary, item.id, event.target.checked)}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <FormError message={fileProblem} />
      </fieldset>

      {template ? (
        <fieldset className="space-y-2">
          <legend className="sr-only">מועד השליחה</legend>
          <Checkbox label="לתזמן את השליחה" hint={`אפשר לבחור מועד עד ${SCHEDULE_DAYS_AHEAD} יום קדימה.`} checked={scheduled} onChange={(event) => setScheduled(event.target.checked)} />
          {scheduled ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <DateField label="יום" value={day} onChange={setDay} min={today} max={addDays(today, SCHEDULE_DAYS_AHEAD)} timeZone={timeZone} />
              <SelectField label="שעה" value={time} onChange={(event) => setTime(event.target.value)}>
                {scheduleTimes().map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectField>
            </div>
          ) : null}
          <FormError message={scheduleProblem} />
        </fieldset>
      ) : null}

      <FormError message={failure} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={send} loading={pending} disabled={!template || fileProblem !== null || envelopeText !== null || scheduleProblem !== null}>
          {scheduled ? "תזמון השליחה" : "שליחה"}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          ביטול
        </Button>
      </div>

      {aiDraft ? <AiCopyDraft orgId={orgId} kind={kind} recordId={recordId} channel="email" defaultTone={aiTone} /> : null}

      {queued.length > 0 ? (
        <section aria-labelledby={`sent-emails-${recordId}`} className="space-y-2 border-t border-line pt-3">
          <h3 id={`sent-emails-${recordId}`} className="font-semibold">
            אימיילים שנשלחו מכאן
          </h3>
          <ul className="space-y-1 text-sm">
            {queued.map((email) => (
              <li key={email.jobId} className="flex flex-wrap gap-x-2">
                <span className="text-ink">{email.templateName ?? "תבנית שנמחקה"}</span>
                <span className="text-ink-soft">
                  {new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(email.createdAt))}
                </span>
                {email.senderName ? <span className="text-ink-soft">{email.senderName}</span> : null}
                {email.files > 0 ? <span className="text-ink-soft">{`${email.files} קבצים`}</span> : null}
                <span className="font-medium text-ink">{queuedEmailStateText(email)}</span>
                {email.scheduledAt && email.state === "scheduled" ? <span className="text-ink">{scheduledAtText(email.scheduledAt, timeZone)}</span> : null}
                {emailTrackingLine(email.opens, email.clicks) ? (
                  <span className="text-ink-soft">
                    {emailTrackingLine(email.opens, email.clicks)}
                    {lastTrackedAt(email.lastOpenedAt, email.lastClickedAt)
                      ? `, לאחרונה ${new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(lastTrackedAt(email.lastOpenedAt, email.lastClickedAt) as string))}`
                      : ""}
                  </span>
                ) : null}
                {email.cancellable ? <CancelScheduled orgId={orgId} kind={kind} recordId={recordId} jobId={email.jobId} /> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** EML-06: cancels a scheduled email that still waits (its sender, or an owner or admin). */
function CancelScheduled({ orgId, kind, recordId, jobId }: { orgId: string; kind: RecordEmailKind; recordId: string; jobId: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  if (cancelled) return <span className="text-ink-soft">בוטל</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="danger-ghost"
        size="sm"
        loading={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await cancelScheduledEmailAction(orgId, kind, recordId, jobId);
            if (result.ok) setCancelled(true);
            else setMessage(result.message);
          })
        }
      >
        ביטול השליחה
      </Button>
      {message ? <span className="text-danger">{message}</span> : null}
    </span>
  );
}
