"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";

import { reportQuestionAction } from "../ai-question-actions";
import { AI_QUESTION_MAX, AI_QUESTION_TEXTS } from "../ai-question";

/**
 * AI-08: "שאלה על הדוחות". The person types a question; the server maps it to one of the reports they may open and its
 * filters, and the report page opens with them, computed with the person's own session. The model never sees a number.
 */
export function ReportQuestion({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ href: string; title: string; dropped: number } | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFound(null);
    const text = question.trim();
    if (text === "") {
      setError(AI_QUESTION_TEXTS.empty);
      return;
    }
    startTransition(async () => {
      const result = await reportQuestionAction(orgId, text);
      if (!result.ok || !result.data) {
        setError(result.ok ? AI_QUESTION_TEXTS.noReport : result.message);
        return;
      }
      setFound(result.data);
      router.push(result.data.href);
    });
  }

  return (
    <section aria-labelledby="report-question-title" className="mb-6 rounded-lg border border-line bg-surface p-4">
      <h2 id="report-question-title" className="mb-2 flex items-center gap-2 text-md font-semibold">
        <BoltIcon aria-hidden="true" className="size-4 text-accent" />
        {AI_QUESTION_TEXTS.title}
      </h2>
      <form onSubmit={submit} className="space-y-3">
        <TextField
          label={AI_QUESTION_TEXTS.label}
          name="question"
          maxLength={AI_QUESTION_MAX}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          hint={AI_QUESTION_TEXTS.hint}
        />
        <FormError message={error} />
        <Button type="submit" variant="secondary" size="sm" loading={pending} disabled={pending}>
          {pending ? AI_QUESTION_TEXTS.pending : AI_QUESTION_TEXTS.submit}
        </Button>
      </form>
      <p role="status" className="mt-2 text-sm text-ink-soft">
        {found ? (
          <>
            {AI_QUESTION_TEXTS.found}{" "}
            <Link href={found.href} className="font-medium text-accent-strong underline underline-offset-4">
              {found.title}
            </Link>
            {found.dropped > 0 ? ` ${AI_QUESTION_TEXTS.dropped}` : ""}
          </>
        ) : null}
      </p>
    </section>
  );
}
