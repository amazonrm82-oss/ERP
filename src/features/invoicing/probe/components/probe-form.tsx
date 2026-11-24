"use client";

// TEMP-DOC06-PROBE: the probe's form and its report. Remove after DOC-06 sandbox checks are verified.

import { useActionState } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";

import { morningProbeAction, type ProbeState } from "../probe-actions";
import { PROBE_STEP_TITLES, type ProbeOutcome } from "../probe-texts";

const OUTCOME: Record<ProbeOutcome, { label: string; tone: BadgeTone }> = {
  ok: { label: "הצליח", tone: "success" },
  refused: { label: "Morning סירב", tone: "danger" },
  failed: { label: "נכשל", tone: "danger" },
  skipped: { label: "דולג", tone: "neutral" },
  aborted: { label: "נעצר (זמן)", tone: "warning" },
};

export function MorningProbeForm() {
  const [state, action] = useActionState<ProbeState, FormData>(morningProbeAction, null);
  return (
    <div className="space-y-5">
      <Card aria-labelledby="probe-run">
        <CardHeader id="probe-run" title="הרצה" />
        <CardBody>
          <form action={action} className="space-y-4">
            <TextField
              label="מזהה העסק"
              name="org"
              dir="ltr"
              required
              hint="העסק שמחובר ל-Morning (sandbox). הבדיקה משתמשת במפתח השמור שלו, ונספרת במגבלה של 5 בדיקות חיבור ב-10 דקות."
            />
            <SubmitButton pendingText="בודקים מול Morning…">הרצת הבדיקה</SubmitButton>
            {state && !state.ok ? <FormError message={state.message} /> : null}
            {state && state.ok ? <FormNotice message={state.check} /> : null}
          </form>
        </CardBody>
      </Card>

      {state && state.ok ? (
        <>
          {state.report.pdfLinks.length > 0 ? (
            <Card aria-labelledby="probe-pdf">
              <CardHeader id="probe-pdf" title="ה-PDF בעברית" />
              <CardBody className="space-y-2">
                <p className="text-md text-ink-soft">
                  {"פתחו ובדקו בעין אם \"Mexuz:\" מודפס בהערות, ואיך מודפס הבנק של הצ'ק (\"12\" או שם הבנק). הקישורים של Morning, למסמכי בדיקה בלבד."}
                </p>
                <ul className="space-y-1">
                  {state.report.pdfLinks.map((link) => (
                    <li key={link.url}>
                      <a href={link.url} target="_blank" rel="noreferrer noopener" className="font-medium text-accent-strong underline">
                        {link.label}
                        <span className="sr-only"> (נפתח בחלון חדש)</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) : null}
          <Card aria-labelledby="probe-steps">
            <CardHeader id="probe-steps" title="השלבים" />
            <ul className="divide-y divide-line">
              {state.report.steps.map((step) => (
                <li key={step.key} className="space-y-2 px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{PROBE_STEP_TITLES[step.key]}</p>
                    <div className="flex items-center gap-2">
                      {step.status !== null ? <span className="text-sm text-ink-soft" dir="ltr">HTTP {step.status}</span> : null}
                      <Badge tone={OUTCOME[step.outcome].tone}>{OUTCOME[step.outcome].label}</Badge>
                    </div>
                  </div>
                  {step.fields.length > 0 ? (
                    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                      {step.fields.map(([name, value], index) => (
                        <div key={`${name}-${index}`} className="contents">
                          <dt className="text-ink-soft break-words">{name}</dt>
                          <dd className="break-words" dir="auto">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
          <p className="text-md text-ink-soft">
            מסמכים ב-Morning אי אפשר למחוק. החשבונית והקבלה של הבדיקה נשארות ב-sandbox; לקוח הבדיקה נמחק או הושבת (שלב ו).
          </p>
        </>
      ) : null}
    </div>
  );
}
