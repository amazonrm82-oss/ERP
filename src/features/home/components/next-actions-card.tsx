"use client";

import { useState, useTransition } from "react";

import { IntentLink } from "@/components/ui/intent-link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, FormError, FormNotice } from "@/components/ui/feedback";
import { formatNumber } from "@/lib/format";

import type { NextActions } from "../next-actions";
import { orderNextActionsWithAiAction } from "../next-actions-actions";
import { NEXT_ACTIONS_AI_TEXTS, orderByKeys } from "../next-actions-ai";

/**
 * AIX-03 "מה הלאה": the few things to do first, in a fixed order, each with its reason and a link to its record.
 * The cards below it keep the full lists; this one only orders and explains.
 */
export function NextActionsCard({ orgId, next, aiOffered = false }: { orgId: string; next: NextActions; aiOffered?: boolean }) {
  const more = next.total - next.actions.length;
  // AIX-03 (wave 4 part): an optional order by the model; only the order of these same items changes, never what they are
  const [aiKeys, setAiKeys] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const aiOrder = orderByKeys(next.actions, aiKeys);
  const actions = aiOrder ?? next.actions;

  function orderWithAi() {
    setError(null);
    startTransition(async () => {
      const result = await orderNextActionsWithAiAction(orgId);
      if (!result.ok) {
        setError(result.message ?? NEXT_ACTIONS_AI_TEXTS.noOrder);
        return;
      }
      // the server built the list again: when it no longer matches the screen, the rule order stays
      const keys = result.data?.keys ?? null;
      if (!orderByKeys(next.actions, keys)) {
        setError(NEXT_ACTIONS_AI_TEXTS.noOrder);
        return;
      }
      setAiKeys(keys);
    });
  }

  const aiAction =
    aiOffered && next.actions.length > 1 ? (
      aiKeys ? (
        <Button size="sm" variant="ghost" className="print:hidden" onClick={() => setAiKeys(null)}>
          {NEXT_ACTIONS_AI_TEXTS.back}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" className="print:hidden" loading={pending} disabled={pending} onClick={orderWithAi}>
          {pending ? NEXT_ACTIONS_AI_TEXTS.pending : NEXT_ACTIONS_AI_TEXTS.button}
        </Button>
      )
    ) : null;
  return (
    <Card aria-labelledby="next-actions-title" className="mb-5">
      <CardHeader id="next-actions-title" title="מה הלאה" action={aiAction} />
      <CardBody>
        <FormError message={error} className="mb-3" />
        {aiOrder ? <FormNotice message={NEXT_ACTIONS_AI_TEXTS.ordered} className="mb-3" /> : null}
        {next.actions.length === 0 ? (
          <EmptyState compact kind="done" title="אין כרגע משהו דחוף" description="משימות, פגישות ולידים חדשים יופיעו כאן לפי הסדר שבו כדאי לטפל בהם." />
        ) : (
          <>
            <ol className="divide-y divide-line">
              {actions.map((action, index) => (
                <li key={action.key} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-caption font-semibold tabular-nums text-accent-strong"
                  >
                    {index + 1}
                  </span>
                  <span className="min-w-0">
                    <IntentLink href={action.href} className="block break-words font-medium underline-offset-4 hover:underline">
                      <bdi>{action.title}</bdi>
                    </IntentLink>
                    {/* issue #30: no red rows; a task from an earlier day gets the small "באיחור" tag, the reason stays grey */}
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-soft">
                      {action.overdue ? <Badge tone="danger">באיחור</Badge> : null}
                      <span>
                        <span className={action.urgent ? "font-medium text-urgent-reason" : undefined}>{action.reason}</span>
                        {action.context ? (
                          <>
                            {" · "}
                            <bdi className="break-words">{action.context}</bdi>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </span>
                </li>
              ))}
            </ol>
            {more > 0 ? (
              <p className="mt-3 text-sm text-ink-soft">
                {more === 1 ? "ועוד פעולה אחת" : `ועוד ${formatNumber(more)} פעולות`} ברשימות שבהמשך הדף.
              </p>
            ) : null}
          </>
        )}
      </CardBody>
    </Card>
  );
}
