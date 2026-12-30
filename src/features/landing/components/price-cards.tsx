"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

import { SIGNUP_CLICK_PATH, signupHrefWithPlan } from "../measure";
import { annualSavingLabel, annualSavingPercent, planSignupLabel, type PlanCardData, type PlanLine } from "../pricing";
import { WAITLIST_CONSENT_TEXT, WAITLIST_HONEYPOT, WAITLIST_TEXTS } from "../waitlist";
import styles from "./landing.module.css";

type Cycle = "monthly" | "annual";
const shekels = (agorot: number) => formatNumber(Math.round(agorot / 100));

/** Under the price: the billing, and with annual billing the year's payment, in the plan's own unit. */
function priceNote(plan: PlanCardData, cycle: Cycle): string {
  return cycle === "monthly" ? "בתשלום חודשי" : `בתשלום שנתי: ${shekels(plan.annualYearAgorot)} ₪ ${plan.unit.year}`;
}

function Line({ line }: { line: PlanLine }) {
  if (line.intro) return <li className={styles.intro}>{line.label}</li>;
  return (
    <li>
      {line.label}
      {line.soon ? <em className={styles.soon}>בקרוב</em> : null}
    </li>
  );
}

/** LND-13: "תודיעו לי כשנפתח" (email, an unticked consent with its DRAFT wording, a honeypot); POST /api/forms/plan-notify. */
function NotifyForm({ planKey, planName }: { planKey: string; planName: string }) {
  const id = useId();
  const [state, setState] = useState<{ ok: boolean; message: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const consentRef = useRef<HTMLInputElement>(null);
  // WEB-04: the button that opened the form is gone, so the focus starts in the form; after a refusal it goes to the field
  // the refusal names (the email when it names none)
  useEffect(() => {
    if (state?.ok) return;
    (state?.field === "consent" ? consentRef : emailRef).current?.focus();
  }, [state]);
  const wrong = state && !state.ok ? (state.field === "consent" ? "consent" : "email") : null;
  const fieldError = (input: "email" | "consent") => (wrong === input ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {});
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const res = await fetch("/api/forms/plan-notify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: form.get("email"),
          plan: planKey,
          consent: form.get("consent") === "on",
          [WAITLIST_HONEYPOT]: form.get(WAITLIST_HONEYPOT) ?? "",
        }),
      });
      const answer = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; field?: string } | null;
      setState({ ok: Boolean(answer?.ok), message: answer?.message ?? WAITLIST_TEXTS.error, field: answer?.field });
    } catch {
      setState({ ok: false, message: WAITLIST_TEXTS.error });
    } finally {
      setBusy(false);
    }
  };
  if (state?.ok) {
    return (
      <p role="status" className={`${styles.formMsg} ${styles.formOk}`}>
        {state.message}
      </p>
    );
  }
  return (
    <form className={styles.notify} onSubmit={submit} noValidate>
      <label htmlFor={`${id}-email`}>האימייל שלכם, ונודיע כשחבילת {planName} נפתחת</label>
      <input ref={emailRef} id={`${id}-email`} name="email" type="email" dir="ltr" autoComplete="email" required {...fieldError("email")} />
      <label className={styles.consent}>
        <input ref={consentRef} type="checkbox" name="consent" required {...fieldError("consent")} />
        {/* owner (1066) ב: the wording stays an internal DRAFT (its version is saved), the mark is not shown */}
        <span>{WAITLIST_CONSENT_TEXT}</span>
      </label>
      <div className={styles.hp} aria-hidden="true">
        <label>
          אל תמלאו <input name={WAITLIST_HONEYPOT} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <button type="submit" className={`${styles.btn} ${styles.ghost}`} disabled={busy}>
        תודיעו לי כשנפתח
      </button>
      {state ? (
        <p id={`${id}-error`} role="alert" className={`${styles.formMsg} ${styles.formErr}`}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function Card({ plan, cycle, signupHref, fullHref }: { plan: PlanCardData; cycle: Cycle; signupHref: string; fullHref?: string }) {
  const [flipped, setFlipped] = useState(false);
  const [notify, setNotify] = useState(false);
  const backId = useId();
  const openRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const titleId = `plan-${plan.key}`;
  const price = cycle === "monthly" ? plan.monthlyAgorot : plan.annualAgorot;
  const turn = (to: boolean) => {
    setFlipped(to);
    window.setTimeout(() => (to ? backRef : openRef).current?.focus(), 60);
  };
  // owner (397) א: the card turns only by the button, with a mouse too (a hover turn left the front's buttons unreachable)
  return (
    <li aria-labelledby={titleId} className={`${styles.plan} ${plan.highlighted ? styles.rec : ""}`} data-flipped={String(flipped)}>
      {plan.highlighted && !plan.soon ? <span className={styles.badge}>מומלצת</span> : null}
      {plan.soon ? <span className={`${styles.badge} ${styles.badgeSoon}`}>בקרוב</span> : null}
      <div className={`${styles.face} ${styles.front}`} inert={flipped ? true : undefined}>
        <h3 id={titleId} className={styles.planName}>
          {plan.name}
        </h3>
        <div className={styles.price}>
          <b className="text-ln-price">{shekels(price)}</b>
          <span>₪ {plan.unit.month}</span>
        </div>
        <p className={styles.priceNote}>{priceNote(plan, cycle)}</p>
        {plan.sentence ? <p className={styles.oneliner}>{plan.sentence}</p> : null}
        {notify ? (
          <NotifyForm planKey={plan.key} planName={plan.name} />
        ) : (
          <ul className={styles.hl}>
            {plan.highlights.map((line) => (
              <Line key={line.label} line={line} />
            ))}
          </ul>
        )}
        <div className={styles.faceActions}>
          {/* issue 31 (1.3): the home page's short card leads to the price list's page, where the card turns */}
          {fullHref ? (
            <a href={`${fullHref}#${titleId}`} className={styles.flipbtn}>
              מה כלול? ←<span className="sr-only"> לחבילה {plan.name}</span>
            </a>
          ) : (
            <button ref={openRef} type="button" className={styles.flipbtn} aria-expanded={flipped} aria-controls={backId} onClick={() => turn(true)}>
              מה כלול? ←
            </button>
          )}
          <p className={styles.flipHint} aria-hidden="true">
            לחיצה מציגה את כל מה שבחבילה
          </p>
          {plan.soon ? (
            notify ? null : (
              <button type="button" className={`${styles.btn} ${styles.ghost}`} onClick={() => setNotify(true)}>
                תודיעו לי כשנפתח
              </button>
            )
          ) : (
            <a href={signupHrefWithPlan(signupHref, plan.key)} rel={signupHref.startsWith(SIGNUP_CLICK_PATH) ? "nofollow" : undefined} className={`${styles.btn} ${plan.highlighted ? styles.primary : styles.ghost}`}>
              {planSignupLabel(plan)}
              <span className="sr-only"> לחבילה {plan.name}</span>
            </a>
          )}
        </div>
      </div>
      {fullHref ? null : (
        <div id={backId} className={`${styles.face} ${styles.back}`} inert={flipped ? undefined : true}>
          <h3 className={styles.planName}>{plan.name} · הכול</h3>
          <p className={styles.priceNote}>
            {shekels(price)} ₪ {plan.unit.month} · {priceNote(plan, cycle)}
          </p>
          <ul className={styles.full} tabIndex={0} aria-label={`מה כלול בחבילה ${plan.name}`}>
            {plan.full.map((line) => (
              <Line key={line.label} line={line} />
            ))}
          </ul>
          <button ref={backRef} type="button" className={styles.flipbtn} onClick={() => turn(false)}>
            → חזרה
          </button>
        </div>
      )}
    </li>
  );
}

/** LND-20 v2 (6): the monthly/annual switch (both prices from the plans table, owner (338) ב) and the four flip cards.
 * Issue 31 (1.3, owner (1089) א): with `fullHref` (the home page) the short version: no switch (monthly prices), the front of
 * each card only, and "מה כלול?" leads to the price list's page. */
export function PriceCards({ cards, signupHref = paths.signup, fullHref }: { cards: PlanCardData[]; signupHref?: string; fullHref?: string }) {
  const [cycle, setCycle] = useState<Cycle>("monthly");
  const saving = annualSavingLabel(annualSavingPercent(cards));
  return (
    <>
      {fullHref ? null : (
        <div className={styles.toggle} role="group" aria-label="תקופת חיוב">
          <button type="button" aria-pressed={cycle === "monthly"} onClick={() => setCycle("monthly")}>
            חודשי
          </button>
          <button type="button" aria-pressed={cycle === "annual"} onClick={() => setCycle("annual")}>
            שנתי
            {saving ? <span className={styles.saving}>{saving}</span> : null}
          </button>
        </div>
      )}
      <ul className={styles.plans}>
        {cards.map((plan) => (
          <Card key={plan.key} plan={plan} cycle={cycle} signupHref={signupHref} fullHref={fullHref} />
        ))}
      </ul>
    </>
  );
}
