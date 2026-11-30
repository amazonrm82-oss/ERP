import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";

import { numberingText, type NumberingRun } from "../numbering";

/**
 * FLD-12 (owner (540) ב): the numbering of existing records of a new running number field, for owners and admins. The run
 * goes on in the background; the page shows where it stands when it is opened ("רענון" reads it again).
 */
export function NumberingProgress({ runs, href }: { runs: Array<{ label: string; run: NumberingRun }>; href: string }) {
  if (runs.length === 0) return null;
  return (
    <Card aria-labelledby="numbering-title">
      <CardHeader id="numbering-title" title="מספור רשומות קיימות" />
      <CardBody>
        <ul className="space-y-4">
          {runs.map(({ label, run }) => (
            <li key={run.fieldId} className="space-y-1.5 text-sm">
              <p>
                <span className="font-semibold">{label}</span>: {numberingText(run)}
              </p>
              {run.status === "done" ? null : (
                <Meter
                  kind="progress"
                  value={run.done}
                  max={Math.max(run.total, 1)}
                  label={`מספור ${label}`}
                  valueText={`${run.done} מתוך ${run.total}`}
                />
              )}
            </li>
          ))}
        </ul>
        {runs.some(({ run }) => run.status !== "done") ? (
          <p className="mt-3 text-sm text-ink-soft">
            המספור רץ ברקע.{" "}
            <Link href={href} className="text-accent-strong underline underline-offset-4">
              רענון
            </Link>
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}
