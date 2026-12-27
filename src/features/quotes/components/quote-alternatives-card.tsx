"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";

import { setQuoteAlternativesAction } from "../actions";
import { ALTERNATIVE_NAME_MAX, ALTERNATIVES_MAX } from "../alternatives";
import type { QuoteLine } from "../queries";

type Props = {
  orgId: string;
  quoteId: string;
  names: string[] | null;
  lines: QuoteLine[];
  // the plan holds `quote_alternatives` (adding or renaming needs it; removing does not)
  canAdd: boolean;
  readOnly?: boolean;
};

const STARTER = ["חבילה א", "חבילה ב"];

/**
 * QUO-21: a quote with 2..3 alternatives (package A, B, C). The rep names them here and picks each line's alternative in
 * the line form; the customer accepts exactly one. None is preselected (owner (927) ב): until then the summary leaves them out.
 */
export function QuoteAlternativesCard({ orgId, quoteId, names, lines, canAdd, readOnly = false }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(names ?? STARTER);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const used = (index: number) => lines.some((line) => line.alternative === index + 1);

  function save(next: string[] | null) {
    setError(null);
    start(async () => {
      const result = await setQuoteAlternativesAction(orgId, quoteId, next);
      if (!result.ok) setError(result.message);
      else setEditing(false);
    });
  }

  return (
    <Card aria-labelledby="quote-alternatives-title">
      <CardHeader id="quote-alternatives-title" title="חלופות" />
      <CardBody className="space-y-3">
        {names && !editing ? (
          <>
            <ol className="space-y-1 text-sm">
              {names.map((name, index) => (
                <li key={name} className="flex flex-wrap justify-between gap-2">
                  <bdi className="font-medium">{name}</bdi>
                  <span className="text-ink-soft">{used(index) ? `${lines.filter((line) => line.alternative === index + 1).length} שורות` : "אין עדיין שורות"}</span>
                </li>
              ))}
            </ol>
            <p className="text-sm text-ink-soft">הלקוח יבחר חלופה אחת, ואף חלופה לא מסומנת מראש. עד שיבחר, הסיכום בלי החלופות והסכום של כל חלופה מוצג לחוד. כל חלופה צריכה שורה אחת לפחות לפני השליחה.</p>
            {readOnly ? null : (
              <div className="flex flex-wrap gap-2">
                {canAdd ? (
                  <Button variant="secondary" onClick={() => { setDraft(names); setEditing(true); }}>
                    שינוי השמות
                  </Button>
                ) : null}
                <ConfirmButton
                  title="להסיר את החלופות?"
                  description="אפשר להסיר רק כשאף שורה לא שייכת לחלופה."
                  confirmLabel="הסרת החלופות"
                  action={() => setQuoteAlternativesAction(orgId, quoteId, null)}
                  disabled={pending}
                >
                  הסרת החלופות
                </ConfirmButton>
              </div>
            )}
          </>
        ) : editing || !names ? (
          editing ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                save(draft);
              }}
            >
              {draft.map((value, index) => (
                <TextField
                  key={index}
                  label={`חלופה ${index + 1}`}
                  maxLength={ALTERNATIVE_NAME_MAX * 2}
                  value={value}
                  required={index < 2}
                  onChange={(event) => setDraft((current) => current.map((item, i) => (i === index ? event.target.value : item)))}
                />
              ))}
              <div className="flex flex-wrap gap-2">
                {draft.length < ALTERNATIVES_MAX ? (
                  <Button variant="ghost" onClick={() => setDraft((current) => [...current, ""])}>
                    הוספת חלופה
                  </Button>
                ) : null}
                {draft.length > 2 && !used(draft.length - 1) ? (
                  <Button variant="ghost" onClick={() => setDraft((current) => current.slice(0, -1))}>
                    הסרת החלופה האחרונה
                  </Button>
                ) : null}
                <Button type="submit" disabled={pending}>
                  {pending ? "שומרים…" : "שמירה"}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(false)}>
                  ביטול
                </Button>
              </div>
            </form>
          ) : canAdd ? (
            <>
              <p className="text-sm text-ink-soft">אפשר להציע ללקוח 2 או 3 חלופות (למשל חבילה בסיסית, מורחבת ופרימיום), והוא יבחר אחת מהן.</p>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                הצעה בחלופות
              </Button>
            </>
          ) : null
        ) : null}
        <FormError message={error} />
      </CardBody>
    </Card>
  );
}
