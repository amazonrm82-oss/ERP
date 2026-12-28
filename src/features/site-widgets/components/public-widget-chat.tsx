"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { FormError } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { collectAttribution } from "@/features/intake/attribution";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/features/intake/fields";
import { FloodCaptcha, type FloodCaptchaKey } from "@/features/intake/components/flood-captcha";
import { TURNSTILE_ACTIONS, TURNSTILE_FIELD, type TurnstileAction } from "@/features/auth/turnstile";

import { widgetSubmitPath } from "../paths";
import { chatReplyChannel } from "../chat";

type Reply = { ok: true } | { ok: false; message: string; captcha?: FloodCaptchaKey };

function Bubble({ from, children }: { from: "business" | "visitor"; children: ReactNode }) {
  return (
    <div className={from === "visitor" ? "flex justify-end" : "flex justify-start"}>
      <p
        className={
          from === "visitor"
            ? "max-w-[85%] rounded-2xl rounded-ee-sm bg-accent px-3 py-2 text-md break-words whitespace-pre-line text-on-accent"
            : "max-w-[85%] rounded-2xl rounded-es-sm border border-line bg-canvas px-3 py-2 text-md break-words whitespace-pre-line"
        }
      >
        {children}
      </p>
    </div>
  );
}

/**
 * ECM-03 (owner (995) א): the site widget's form dressed as a chat. The visitor writes a message and leaves a phone or an
 * email; it goes to /api/forms/widget/<token> and through intake_submit, and the message reaches the business's
 * conversation inbox. Not live chat: nothing is kept in the browser, nothing waits for a reply here; the business answers on
 * the channel the visitor left.
 */
export function PublicWidgetChat({ token, business, captchaSiteKey = null }: { token: string; business: string; captchaSiteKey?: FloodCaptchaKey | null }) {
  const captchaAction: TurnstileAction = TURNSTILE_ACTIONS.siteWidget;
  const [startedAt] = useState(() => Date.now());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [sent, setSent] = useState<{ message: string; channel: string } | null>(null);
  const [captchaKey, setCaptchaKey] = useState<FloodCaptchaKey | null>(captchaSiteKey);
  const [answer, setAnswer] = useState<{ ok: boolean } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sent) doneRef.current?.focus();
  }, [sent]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const wrong: Record<string, string> = {};
    if (!value("message")) wrong.message = "יש לכתוב הודעה.";
    if (!value("phone") && !value("email")) wrong.phone = "יש להשאיר טלפון או אימייל, כדי שנוכל לחזור אליכם.";
    else if (value("phone") && value("phone").replace(/\D/g, "").length < 9) wrong.phone = "יש לכתוב מספר טלפון תקין.";
    setFieldErrors(wrong);
    if (Object.keys(wrong).length > 0) {
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setPending(true);
    try {
      const res = await fetch(widgetSubmitPath(token), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...collectAttribution(window.location.href, document.referrer),
          chat: true,
          full_name: value("full_name"),
          phone: value("phone"),
          email: value("email"),
          message: value("message"),
          [HONEYPOT_FIELD]: value(HONEYPOT_FIELD),
          [STARTED_AT_FIELD]: startedAt,
          ...(captchaKey ? { [TURNSTILE_FIELD]: value(TURNSTILE_FIELD) } : {}),
        }),
      });
      const reply = (await res.json()) as Reply;
      setAnswer({ ok: reply.ok });
      if (reply.ok) setSent({ message: value("message"), channel: chatReplyChannel(value("phone"), value("email")) });
      else {
        setError(reply.message);
        if (reply.captcha) setCaptchaKey(reply.captcha);
      }
    } catch {
      setError("אין חיבור לשרת כרגע. בדקו את החיבור לאינטרנט ונסו שוב.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-3">
      <Bubble from="business">{`שלום! כתבו לנו כאן, ו${business} יחזרו אליכם בטלפון או באימייל שתשאירו.`}</Bubble>
      {sent ? (
        <div ref={doneRef} tabIndex={-1} role="status" className="space-y-3 outline-none">
          <Bubble from="visitor">{sent.message}</Bubble>
          <Bubble from="business">{`ההודעה התקבלה. נחזור אליכם ${sent.channel}.`}</Bubble>
          <p className="text-sm text-ink-soft">התשובה לא תופיע כאן, היא תגיע אליכם בערוץ שהשארתם.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3" noValidate>
          <FormError message={error} />
          <TextareaField label="ההודעה שלכם" name="message" rows={3} maxLength={2000} required error={fieldErrors.message} />
          <TextField label="טלפון" name="phone" type="tel" autoComplete="tel" inputMode="tel" dir="ltr" maxLength={40} error={fieldErrors.phone} hint="טלפון או אימייל, אחד מהם לפחות." />
          <TextField label="אימייל" name="email" type="email" autoComplete="email" dir="ltr" maxLength={254} />
          <TextField label="שם (לא חובה)" name="full_name" autoComplete="name" maxLength={200} />
          {/* honeypot: hidden from people and from screen readers; bots fill it */}
          <div aria-hidden="true" className="absolute -start-[10000px] h-px w-px overflow-hidden">
            <label>
              Website
              <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <FloodCaptcha captcha={captchaKey} action={captchaAction} answer={answer} />
          <SubmitButton pending={pending} pendingText="שולחים…" className="w-full">
            שליחת ההודעה
          </SubmitButton>
        </form>
      )}
    </div>
  );
}
