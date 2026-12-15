"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { ChatIcon } from "@/components/ui/icons";
import { FREE_TEXT_MAX, fillCloudTemplate, freeTextProblem, LANGUAGE_LABELS, windowOpen, windowUntil } from "@/features/whatsapp/cloud/templates";

import { sendRecordWhatsAppAction } from "../actions";
import { variableText, windowText, type RecordWhatsAppKind } from "../logic";

type Template = { id: string; name: string; language: "he" | "en"; body: string; variables: number };

type Props = {
  orgId: string;
  kind: RecordWhatsAppKind;
  recordId: string;
  phone: string;
  lastInboundAt: string | null;
  templates: Template[];
  timeZone: string;
};

/**
 * WA-03 outbound: "WhatsApp מהמערכת" on a record's card. Inside the customer's 24-hour window the person writes free text;
 * any time they may pick an approved template and fill its values. The message is queued and goes out from the business's
 * connected number; it shows in the timeline once sent.
 */
export function SendWhatsAppDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <ChatIcon className="size-4" />
        WhatsApp מהמערכת
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="הודעת WhatsApp ללקוח" variant="sheet">
        {open ? <SendWhatsAppForm {...props} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function SendWhatsAppForm({ orgId, kind, recordId, phone, lastInboundAt, templates, timeZone, onClose }: Props & { onClose: () => void }) {
  const isOpen = windowOpen(lastInboundAt);
  const [mode, setMode] = useState<"text" | "template">(isOpen ? "text" : "template");
  const [text, setText] = useState("");
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [values, setValues] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const template = templates.find((t) => t.id === templateId) ?? null;
  const filled = template ? Array.from({ length: template.variables }, (_, i) => values[i] ?? "") : [];
  const valueProblems = filled.map(variableText);
  const textProblem = mode === "text" ? freeTextProblem(text) : null;
  const canSend = mode === "text" ? isOpen && textProblem === null : template !== null && valueProblems.every((p) => p === null);

  function send() {
    if (!canSend) return;
    setFailure(null);
    startTransition(async () => {
      const content = mode === "text" ? { text } : { templateId: template?.id ?? "", variables: filled.map((v) => v.trim()) };
      const result = await sendRecordWhatsAppAction(orgId, kind, recordId, content);
      if (result.ok) setDone(result.message ?? "ההודעה נכנסה לתור השליחה.");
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
        נשלח אל <span dir="ltr" className="font-medium text-ink">{phone}</span> מהמספר העסקי ב-WhatsApp.
      </p>
      <p role="status" className={isOpen ? "text-sm font-medium text-success" : "text-sm font-medium text-warning"}>
        {windowText(windowUntil(lastInboundAt), isOpen, timeZone)}
      </p>
      {isOpen ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="סוג ההודעה">
          <Button variant={mode === "text" ? "primary" : "secondary"} size="sm" aria-pressed={mode === "text"} onClick={() => setMode("text")}>
            טקסט חופשי
          </Button>
          <Button variant={mode === "template" ? "primary" : "secondary"} size="sm" aria-pressed={mode === "template"} onClick={() => setMode("template")}>
            תבנית מאושרת
          </Button>
        </div>
      ) : null}

      {mode === "text" ? (
        <TextareaField
          label="ההודעה"
          rows={4}
          maxLength={FREE_TEXT_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          error={text.length > 0 && textProblem === "too_long" ? `עד ${FREE_TEXT_MAX} תווים.` : undefined}
        />
      ) : templates.length === 0 ? (
        <p className="text-md text-ink-soft">אין עדיין תבנית מאושרת. בעלי העסק ומנהלי המערכת מוסיפים תבניות בהגדרות WhatsApp.</p>
      ) : (
        <>
          <SelectField
            label="תבנית"
            value={templateId}
            onChange={(event) => {
              setTemplateId(event.target.value);
              setValues([]);
            }}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {`${t.name} (${LANGUAGE_LABELS[t.language]})`}
              </option>
            ))}
          </SelectField>
          {filled.map((value, i) => (
            <TextField
              key={`${templateId}-${i}`}
              label={`ערך ${i + 1} ({{${i + 1}}})`}
              maxLength={1000}
              value={value}
              onChange={(event) => {
                const next = [...filled];
                next[i] = event.target.value;
                setValues(next);
              }}
              error={value.length > 0 ? (valueProblems[i] ?? undefined) : undefined}
            />
          ))}
          {template ? (
            <div className="space-y-2 rounded-md border border-line bg-canvas px-3 py-3" aria-label="תצוגה מקדימה">
              <p dir={template.language === "en" ? "ltr" : undefined} className="break-words whitespace-pre-wrap text-md text-ink">
                {fillCloudTemplate(template.body, filled.map((v, i) => v.trim() || `{{${i + 1}}}`))}
              </p>
            </div>
          ) : null}
        </>
      )}
      <p className="text-sm text-ink-soft">כל הודעה נגבית מארנק ה-WhatsApp של העסק. הודעה שלא נמסרה מוחזרת לארנק.</p>

      <FormError message={failure} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={send} loading={pending} disabled={!canSend}>
          שליחה
        </Button>
        <Button variant="secondary" onClick={onClose}>
          ביטול
        </Button>
      </div>
    </div>
  );
}
