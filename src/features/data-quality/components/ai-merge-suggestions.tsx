"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { BoltIcon } from "@/components/ui/icons";
import { paths } from "@/lib/paths";
import { recordPage } from "@/lib/record-types";

import { mergeSuggestAction, type MergeSuggestionView } from "../ai-merge-actions";
import { MERGE_AI_FIELDS, MERGE_AI_TEXTS, type MergeLikely } from "../ai-merge";

const TONE: Record<MergeLikely, BadgeTone> = { high: "warning", medium: "neutral", low: "success" };

/**
 * AI-08: smart merge suggestions on the cleanup page. One press ranks the new duplicates the existing rules found, with a
 * short reason and which values to keep; every pair still opens the existing merge screen, where the person decides.
 */
export function AiMergeSuggestions({ orgId, canMerge }: { orgId: string; canMerge: boolean }) {
  const [items, setItems] = useState<MergeSuggestionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run() {
    setError(null);
    startTransition(async () => {
      const result = await mergeSuggestAction(orgId);
      if (result.ok && result.data) setItems(result.data);
      else setError(result.ok ? MERGE_AI_TEXTS.noAnswer : result.message);
    });
  }

  const nameOf = (name: string | null) => name || "ללא שם";

  return (
    <div className="space-y-3 border-b border-line px-4 py-3 sm:px-5">
      <p className="text-sm text-ink-soft">{MERGE_AI_TEXTS.intro}</p>
      <Button variant="secondary" size="sm" onClick={run} loading={pending} disabled={pending}>
        <BoltIcon aria-hidden="true" className="size-4" />
        {pending ? MERGE_AI_TEXTS.pending : MERGE_AI_TEXTS.button}
      </Button>
      <FormError message={error} />
      {items ? (
        <ul className="space-y-3" aria-live="polite">
          {items.map((item) => {
            const keep = MERGE_AI_FIELDS[item.type]
              .filter((f) => item.keep[f.key])
              .map((f) => `${f.label} ${item.keep[f.key] === "a" ? MERGE_AI_TEXTS.keepOlder : MERGE_AI_TEXTS.keepNewer}`);
            return (
              <li key={`${item.olderId}:${item.newerId}`} className="rounded-md border border-line p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={TONE[item.likely]}>{MERGE_AI_TEXTS.likely[item.likely]}</Badge>
                  <Link href={recordPage(item.type, orgId, item.olderId)} className="font-medium underline-offset-4 hover:underline">
                    {nameOf(item.olderName)}
                  </Link>
                  <span aria-hidden="true">·</span>
                  <Link href={recordPage(item.type, orgId, item.newerId)} className="font-medium underline-offset-4 hover:underline">
                    {nameOf(item.newerName)}
                  </Link>
                </div>
                {item.reason ? <p className="mt-1 text-sm break-words">{item.reason}</p> : null}
                {keep.length > 0 ? (
                  <p className="mt-1 text-sm text-ink-soft">
                    {MERGE_AI_TEXTS.keepTitle}: {keep.join(", ")}
                  </p>
                ) : null}
                {canMerge ? (
                  <Link
                    href={paths.merge(orgId, item.type, item.olderId, item.newerId)}
                    className="mt-1 inline-block text-sm font-medium text-accent underline underline-offset-4 hover:text-accent-strong"
                  >
                    {MERGE_AI_TEXTS.merge}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
