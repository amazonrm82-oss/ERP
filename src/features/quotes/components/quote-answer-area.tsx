"use client";

import { useId, useMemo, useState } from "react";

import { Checkbox } from "@/components/ui/field";
import { customerFormat, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

import { alternativeChoice, alternativeTotals, isExtraOptional, quoteAlternatives } from "../alternatives";
import { choiceKeys, choiceTotals, initialChoice } from "../optional-choice";
import type { QuoteLine } from "../queries";
import { QuoteDecisionPanel, type DecisionReply } from "./quote-decision-panel";
import type { DecisionBody } from "../decision";
import type { ReactNode } from "react";

type Props = {
  token?: string;
  fingerprint: string;
  quote: { vatRateBp: number | null; pricesIncludeVat: boolean; discountBp: number | null; discountAgorot: number | null; alternativeNames?: string[] | null };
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
  // QUO-21: the quote's alternatives (the customer picks exactly one; none is picked at the start, owner (927) ב) and the
  // optional lines outside them, ticked one by one
  const alternatives = useMemo(() => quoteAlternatives(quote.alternativeNames, lines), [quote.alternativeNames, lines]);
  const optional = useMemo(() => lines.filter(isExtraOptional), [lines]);
  const [picked, setPicked] = useState<number | null>(null);
  const [ticked, setTicked] = useState<string[]>(() => initialChoice(lines));
  const choice_ = useMemo(() => alternativeChoice(alternatives, picked, ticked), [alternatives, picked, ticked]);
  const totals = useMemo(() => choiceTotals(quote, lines, choice_), [quote, lines, choice_]);
  const altTotals = useMemo(() => alternativeTotals(quote, lines, alternatives, ticked), [quote, lines, alternatives, ticked]);

  const panel = (choice?: { optionalKeys: number[]; acceptedTotalAgorot: number } | null) =>
    inPerson ? (
      <QuoteDecisionPanel fingerprint={fingerprint} choice={choice} send={inPerson.send} evidence={inPerson.evidence} done={inPerson.done} />
    ) : (
      <QuoteDecisionPanel token={token} fingerprint={fingerprint} choice={choice} locale={locale} />
    );
  if (optional.length === 0 && alternatives.length === 0) return panel();

  // the choice's total: inside the optional lines' box as before (no alternatives), else on its own under the choices
  const total = (inBox: boolean) => (
    <>
      <p
        role="status"
        aria-live="polite"
        className={inBox ? "flex flex-wrap justify-between gap-2 border-t border-line pt-3 text-md font-semibold text-ink" : "flex flex-wrap justify-between gap-2 rounded-lg border border-line bg-surface p-4 text-md font-semibold text-ink sm:px-6"}
      >
        <span>{w.choiceTotal}</span>
        <span className="tabular-nums">{totals.ok ? f.money(totals.totals.totalAgorot) : "—"}</span>
      </p>
      {totals.ok ? null : <p className="text-sm text-danger">{w.choiceDiscount}</p>}
    </>
  );
  const choice = totals.ok && (alternatives.length === 0 || picked !== null) ? { optionalKeys: choiceKeys(lines, choice_), acceptedTotalAgorot: totals.totals.totalAgorot } : null;
  const optionalSection = (withTotal: boolean) => (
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
        {withTotal ? (
          <p role="status" aria-live="polite" className="flex flex-wrap justify-between gap-2 border-t border-line pt-3 text-md font-semibold text-ink">
            <span>{w.choiceTotal}</span>
            <span className="tabular-nums">{totals.ok ? f.money(totals.totals.totalAgorot) : "—"}</span>
          </p>
        ) : null}
        {withTotal && !totals.ok ? <p className="text-sm text-danger">{w.choiceDiscount}</p> : null}
      </section>
  );
  // a quote without alternatives: QUO-08's box, as before
  if (alternatives.length === 0) {
    return (
      <div className="space-y-4 print:hidden">
        {optionalSection(true)}
        {panel(choice)}
      </div>
    );
  }
  return (
    <div className="space-y-4 print:hidden">
      <fieldset className="space-y-3 rounded-lg border border-line bg-surface p-4 sm:p-6">
        <legend className="px-1 text-lg font-semibold text-ink">{w.alternativesTitle}</legend>
        <p className="text-sm text-ink-soft">{w.alternativesHelp}</p>
        <ul className="space-y-2">
          {alternatives.map((alternative) => (
            <li key={alternative.key}>
              <label className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-line p-3">
                <span className="flex items-center gap-2">
                  <input type="radio" name={`${ids}-alternative`} className="size-4" checked={picked === alternative.key} onChange={() => setPicked(alternative.key)} />
                  <bdi className="font-medium text-ink">{alternative.name}</bdi>
                </span>
                <span className="tabular-nums text-sm text-ink">{altTotals.get(alternative.key) == null ? "—" : f.money(altTotals.get(alternative.key) ?? 0)}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {optional.length === 0 ? null : optionalSection(false)}
      {picked === null ? <p className="text-sm text-ink-soft">{w.alternativesPick}</p> : total(false)}
      {panel(choice)}
    </div>
  );
}
