"use client";

import { useId, useMemo, useState } from "react";

import { Checkbox } from "@/components/ui/field";
import { customerFormat, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

import { choiceKeys, choiceTotals, initialChoice, isOptionalItem } from "../optional-choice";
import type { QuoteLine } from "../queries";
import { QuoteDecisionPanel, type DecisionReply } from "./quote-decision-panel";
import type { DecisionBody } from "../decision";
import type { ReactNode } from "react";

type Props = {
  token?: string;
  fingerprint: string;
  quote: { vatRateBp: number | null; pricesIncludeVat: boolean; discountBp: number | null; discountAgorot: number | null; };
  lines: QuoteLine[];
  // SGN-07: in-person acceptance or (owner (290) ב) decline on the rep's device (see QuoteDecisionPanel)
  inPerson?: { send: (body: DecisionBody) => Promise<DecisionReply>; evidence: string; done: (reply: DecisionReply) => ReactNode };
  // HEB-07: the customer's language (Hebrew = as before)
  locale?: CustomerLocale;
};

/**
 * QUO-08 (owner, 1 November 2026): the customer's answer to an open quote. When the quote has optional lines, the customer
 * ticks the ones they want first (all start unticked, owner's answer) and sees the total of that choice; the acceptance
 * carries the choice and that total, and the server refuses it if the two disagree.
 */
export function QuoteAnswerArea({ token, fingerprint, quote, lines, inPerson, locale = "he" }: Props) {
  const w = customerTexts(locale).decision;
  const f = customerFormat(locale);
  const ids = useId();
  const optional = useMemo(() => lines.filter(isOptionalItem), [lines]);
  const [ticked, setTicked] = useState<string[]>(() => initialChoice(lines));
  const totals = useMemo(() => choiceTotals(quote, lines, ticked), [quote, lines, ticked]);

  const panel = (choice?: { optionalKeys: number[]; acceptedTotalAgorot: number } | null) =>
    inPerson ? (
      <QuoteDecisionPanel fingerprint={fingerprint} choice={choice} send={inPerson.send} evidence={inPerson.evidence} done={inPerson.done} />
    ) : (
      <QuoteDecisionPanel token={token} fingerprint={fingerprint} choice={choice} locale={locale} />
    );
  if (optional.length === 0) return panel();

  const choice = totals.ok ? { optionalKeys: choiceKeys(lines, ticked), acceptedTotalAgorot: totals.totals.totalAgorot } : null;
  return (
    <div className="space-y-4 print:hidden">
      <section aria-labelledby={`${ids}-options`} className="space-y-3 rounded-lg border border-line bg-surface p-4 sm:p-6">
        <h2 id={`${ids}-options`} className="text-lg font-semibold text-ink">
          {w.optionalTitle}
        </h2>
        <p className="text-sm text-ink-soft">{w.optionalHelp}</p>
        {/* the starting total is the quote without its optional lines: told apart from the sent total and the PDF */}
        <p className="text-sm text-ink-soft">{w.optionalOnly}</p>
        <ul className="space-y-2">
          {optional.map((line) => (
            <li key={line.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <Checkbox
                label={line.name}
                checked={ticked.includes(line.id)}
                onChange={(event) => {
                  const on = event.currentTarget.checked;
                  setTicked((current) => (on ? [...current.filter((id) => id !== line.id), line.id] : current.filter((id) => id !== line.id)));
                }}
              />
              <span className="tabular-nums text-sm text-ink">{f.money(line.totalAgorot)}</span>
            </li>
          ))}
        </ul>
        <p role="status" aria-live="polite" className="flex flex-wrap justify-between gap-2 border-t border-line pt-3 text-md font-semibold text-ink">
          <span>{w.choiceTotal}</span>
          <span className="tabular-nums">{totals.ok ? f.money(totals.totals.totalAgorot) : "—"}</span>
        </p>
        {totals.ok ? null : <p className="text-sm text-danger">{w.choiceDiscount}</p>}
      </section>
      {panel(choice)}
    </div>
  );
}
