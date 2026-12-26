"use client";

import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";

import { elapsedClock } from "../model";
import { startTimerAction, stopTimerAction } from "../time-actions";

type Props = {
  orgId: string;
  // the person's running stopwatch, if any
  running: { id: string; runningSince: string; projectId: string | null; label: string } | null;
  // what a new stopwatch starts on (none = no start button here)
  startOn?: { projectId: string | null; taskId: string | null; label: string };
};

/** PRJ-04: the stopwatch: shows the running time and stops it; starts a new one on a project or task. */
export function Stopwatch({ orgId, running, startOn }: Props) {
  const [now, setNow] = useState(() => new Date());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const run = (action: () => Promise<{ ok: boolean; message?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) setError(result.message ?? "לא הצלחנו. נסו שוב.");
    });
  };

  return (
    <div className="space-y-2">
      {running ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-md text-ink">
            <span className="sr-only">שעון עצר פועל: </span>
            <span className="font-medium tabular-nums" dir="ltr">
              {elapsedClock(running.runningSince, now)}
            </span>{" "}
            <span className="text-ink-soft">{running.label}</span>
          </p>
          <Button variant="primary" size="sm" loading={pending} onClick={() => run(() => stopTimerAction(orgId, running.id, running.projectId))}>
            עצירה ושמירה
          </Button>
        </div>
      ) : null}
      {startOn && !running ? (
        <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => startTimerAction(orgId, { projectId: startOn.projectId, taskId: startOn.taskId }))}>
          {`הפעלת שעון עצר${startOn.label ? `: ${startOn.label}` : ""}`}
        </Button>
      ) : null}
      <FormError message={error} />
    </div>
  );
}
