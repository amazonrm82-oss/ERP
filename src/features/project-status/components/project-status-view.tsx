import { Meter } from "@/components/ui/chart";
import { formatDate } from "@/lib/format";

import { statusPercent, type PublicProjectStatus } from "../public";

/** PRJ-07: the project's status as the customer sees it: stage, progress, dates and the business's update. */
export function ProjectStatusView({ status }: { status: PublicProjectStatus }) {
  const percent = statusPercent(status);
  const rows: Array<[string, string]> = [];
  if (status.startDate) rows.push(["התחלה", formatDate(status.startDate)]);
  if (status.completedOn) rows.push(["הושלם", formatDate(status.completedOn)]);
  else if (status.dueDate) rows.push(["יעד לסיום", formatDate(status.dueDate)]);
  return (
    <div className="space-y-5">
      <section aria-labelledby="project-status-stage" className="space-y-3 rounded-lg border border-line bg-surface px-4 py-4">
        <h2 id="project-status-stage" className="text-sm text-ink-soft">
          השלב הנוכחי
        </h2>
        <p className="text-lg font-semibold text-ink">
          <bdi>{status.stage ?? "—"}</bdi>
          {status.stageDone ? <span className="ms-2 text-md font-normal text-success">(הושלם)</span> : null}
        </p>
        {percent !== null ? (
          <div className="space-y-1">
            <p className="text-md">{`התקדמות: ${percent}%`}</p>
            <Meter value={percent} max={100} kind="progress" decorative tone={percent === 100 ? "done" : "bar"} />
          </div>
        ) : null}
      </section>
      {status.note ? (
        <section aria-labelledby="project-status-note" className="space-y-2 rounded-lg border border-line bg-surface px-4 py-4">
          <h2 id="project-status-note" className="text-sm text-ink-soft">
            {status.noteOn ? `עדכון מ-${formatDate(status.noteOn)}` : "עדכון"}
          </h2>
          <p className="whitespace-pre-line break-words text-md text-ink">
            <bdi>{status.note}</bdi>
          </p>
        </section>
      ) : null}
      {rows.length > 0 ? (
        <dl className="grid gap-3 rounded-lg border border-line bg-surface px-4 py-4 text-md sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-ink-soft">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
