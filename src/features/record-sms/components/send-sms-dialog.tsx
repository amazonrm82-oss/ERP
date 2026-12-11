"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { AiCopyDraft } from "@/features/ai/components/ai-copy-draft";
import type { AiTone } from "@/features/ai/tone";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { ChatIcon } from "@/components/ui/icons";
import { hiddenTemplatesText, splitCardTemplates } from "@/features/message-templates/card-fields";
import type { MergeValues } from "@/features/message-templates/fields";
import { languageMismatchText, type TemplateLanguage } from "@/features/message-templates/customer-language";
import { messageTemplatesPath } from "@/features/message-templates/paths";
import { marketingEnvelopeMissing, marketingEnvelopeMissingText } from "@/features/message-sending/marketing-details";
import { MESSAGE_TYPE_LABELS } from "@/features/message-templates/templates";
import type { MessageType } from "@/features/messaging/providers/types";

import { sendRecordSmsAction } from "../actions";
import { queuedSmsStateText, SMS_TOO_LONG, smsPreview, type QueuedSms, type RecordSmsKind } from "../logic";

type Template = { id: string; name: string; messageType: MessageType; body: string; locale?: string | null };

type Props = {
  // AI-04 (704) ב: "ניסוח עם AI" as a draft to copy (AI on, a person who may write); the send stays template-only
  aiDraft?: boolean;
  // AI-04 (709 ב): the business's tone, preselected in the draft window
  aiTone?: AiTone | null;
  orgId: string;
  kind: RecordSmsKind;
  recordId: string;
  phone: string;
  templates: Template[];
  queued: (QueuedSms & { senderName: string | null })[];
  values: MergeValues;
  canManageTemplates: boolean;
  timeZone: string;
  // HEB-07 (679) א: the customer's language (the templates in it are listed first)
  customerLanguage?: TemplateLanguage;
};

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

/**
 * SMS-02: "שליחת SMS" on a record's card. The person picks an SMS template (shown filled with the record's values, a
 * marketing one with the parts the system adds) and the SMS is queued under the business's sender name (SMS-01). Until an SMS
 * provider is connected it waits ("ממתין לשליחה"); the card lists the last SMS sent from it and their state.
 */
export function SendSmsDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <ChatIcon className="size-4" />
        שליחת SMS
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="שליחת SMS ללקוח" variant="sheet">
        {open ? <SendSmsForm {...props} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function SendSmsForm({ orgId, kind, recordId, phone, templates: allTemplates, queued, values, canManageTemplates, timeZone, customerLanguage = "he", aiDraft = false, aiTone = null, onClose }: Props & { onClose: () => void }) {
  // EML-02 (owner, 15 November 2026): a template holding a field the card does not fill is not offered at all; one line
  // says how many were left out (the database refuses such a template too)
  const { offered: templates, hidden } = splitCardTemplates(allTemplates);
  const hiddenText = hiddenTemplatesText(hidden);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const template = templates.find((t) => t.id === templateId) ?? null;
  // a marketing message carries the business's address and phone (the envelope); warned and not sent while either is missing
  const envelopeText = template && template.messageType === "marketing" ? marketingEnvelopeMissingText(marketingEnvelopeMissing(values)) : null;
  const preview = template ? smsPreview(template, values, customerLanguage) : null;
  const languageText = template ? languageMismatchText(template.locale, customerLanguage) : null;

  function send() {
    if (!template || preview?.tooLong || envelopeText) return;
    setFailure(null);
    startTransition(async () => {
      const result = await sendRecordSmsAction(orgId, kind, recordId, template.id);
      if (result.ok) setDone(result.message ?? "ה-SMS נכנס לתור השליחה.");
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
        נשלח אל <span dir="ltr" className="font-medium text-ink">{phone}</span> בשם השולח של העסק.
      </p>
      {templates.length === 0 ? (
        <p className="text-md text-ink-soft">
          אין תבנית SMS שאפשר לשלוח מכאן.{" "}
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
              <p dir={template?.locale === "en" ? "auto" : undefined} className="break-words whitespace-pre-wrap text-md text-ink">
                {preview.body}
              </p>
              <p className="text-sm text-ink-soft">{preview.parts === 1 ? `${preview.characters} תווים, הודעה אחת` : `${preview.characters} תווים, ${preview.parts} הודעות`}</p>
            </div>
          ) : null}
          {preview && preview.unfilled.length > 0 ? (
            <p className="text-sm text-ink-soft">{`שדות שהמערכת תמלא בזמן השליחה: ${preview.unfilled.join(", ")}`}</p>
          ) : null}
          {preview?.marketing ? (
            <p className="text-sm text-ink-soft">
              זו הודעה שיווקית: היא תישלח רק אם הלקוח הסכים לקבל הודעות ב-SMS, והמערכת מוסיפה לה את המילה ״פרסומת״, את פרטי העסק ואת שורת ההסרה.
            </p>
          ) : null}
          <FormError message={preview?.tooLong ? SMS_TOO_LONG : null} />
        </>
      )}

      <FormError message={failure} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={send} loading={pending} disabled={!template || preview?.tooLong === true || envelopeText !== null}>
          שליחה
        </Button>
        <Button variant="secondary" onClick={onClose}>
          ביטול
        </Button>
      </div>

      {aiDraft ? <AiCopyDraft orgId={orgId} kind={kind} recordId={recordId} channel="sms" defaultTone={aiTone} /> : null}

      {queued.length > 0 ? (
        <section aria-labelledby={`sent-sms-${recordId}`} className="space-y-2 border-t border-line pt-3">
          <h3 id={`sent-sms-${recordId}`} className="font-semibold">
            הודעות SMS שנשלחו מכאן
          </h3>
          <ul className="space-y-1 text-sm">
            {queued.map((sms) => (
              <li key={sms.jobId} className="flex flex-wrap gap-x-2">
                <span className="text-ink">{sms.templateName ?? "תבנית שנמחקה"}</span>
                <span className="text-ink-soft">
                  {new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(sms.createdAt))}
                </span>
                {sms.senderName ? <span className="text-ink-soft">{sms.senderName}</span> : null}
                <span className="font-medium text-ink">{queuedSmsStateText(sms)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
