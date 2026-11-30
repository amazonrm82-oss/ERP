import { BarList } from "@/components/ui/chart";
import { EmptyState } from "@/components/ui/feedback";
import { Table, Td, Th, Tr } from "@/components/ui/table";

import { METRIC_LABELS } from "../catalog";
import type { RbFieldView } from "../queries";
import { bucketLabel, changeText, formatMetricValue, funnelShare, groupLabel, type RunAnswer } from "../result";
import { splitGroupKey } from "../spec";
import { LineChart } from "./line-chart";

type Props = {
  answer: Extract<RunAnswer, { allowed: true }>;
  fields: RbFieldView[];
  title: string;
  // a dashboard widget is smaller: no caption above the table
  compact?: boolean;
  // the dashboard asked for a team or a sales process
  filtersAsked?: { team: boolean; pipeline: boolean };
};

const fieldOf = (fields: RbFieldView[], groupKey: string) => fields.find((f) => f.key === splitGroupKey(groupKey).field);

/**
 * RPT-04: one report's answer in the view it was built for. Every chart says its numbers as text (DSN-13): bars and the
 * funnel through BarList, the line with its values listed under it.
 */
export function ReportView({ answer, fields, title, compact, filtersAsked }: Props) {
  const money = answer.metric.money;
  const metricField = answer.metric.field ? fields.find((f) => f.key === answer.metric.field) : undefined;
  const metricText = answer.metric.fn === "count" ? "מספר רשומות" : `${METRIC_LABELS[answer.metric.fn]} ${metricField?.label ?? ""}`.trim();
  const notes: string[] = [];
  if (filtersAsked?.team && !answer.team_applied) notes.push("סינון לפי צוות לא חל על הדוח הזה.");
  if (filtersAsked?.pipeline && !answer.pipeline_applied) notes.push("סינון לפי תהליך מכירה חל רק על דוחות של עסקאות.");
  // tasks and meetings always read one period (review H1); a longer range is cut to its last year
  if (answer.view !== "number" && answer.period) {
    notes.push(`התקופה בדוח: ${bucketLabel(answer.period.from, "day")} עד ${bucketLabel(answer.period.to, "day")}.`);
  }
  if (answer.period_cut) notes.push("הטווח שנבחר ארוך מדי לדוח הזה, ולכן הדוח מציג רק את החלק האחרון שלו.");
  const notesLine = notes.length > 0 ? <p className="mt-2 text-sm text-ink-soft">{notes.join(" ")}</p> : null;

  if (answer.view === "number") {
    const change = changeText(answer.current, answer.previous);
    return (
      <div>
        <p className="text-sm text-ink-soft">{metricText}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMetricValue(answer.current, money)}</p>
        <p className="mt-1 text-sm text-ink-soft">
          {bucketLabel(answer.period.from, "day")} עד {bucketLabel(answer.period.to, "day")}
        </p>
        <p className="mt-2 text-md">
          בתקופה הקודמת: <span className="tabular-nums">{formatMetricValue(answer.previous, money)}</span>
          {change ? <span className="ms-2 font-medium">({change})</span> : null}
        </p>
        {notesLine}
      </div>
    );
  }

  if (answer.rows.length === 0) {
    return (
      <>
        <EmptyState compact kind="search" title="אין רשומות שמתאימות לדוח" description="נסו סינון אחר או תקופה ארוכה יותר." />
        {notesLine}
      </>
    );
  }

  const [g1, g2] = answer.groups;
  const f1 = g1 ? fieldOf(fields, g1.key) : undefined;
  const f2 = g2 ? fieldOf(fields, g2.key) : undefined;
  const label1 = (row: (typeof answer.rows)[number]) => (g1 ? groupLabel(row.k1, row.l1, g1, f1?.options, g1.kind) : title);
  const label2 = (row: (typeof answer.rows)[number]) => (g2 ? groupLabel(row.k2, row.l2, g2, f2?.options, g2.kind) : "");
  const rowLabel = (row: (typeof answer.rows)[number]) => (g2 ? `${label1(row)} · ${label2(row)}` : label1(row));
  const value = (row: (typeof answer.rows)[number]) => row.value ?? 0;
  const more = answer.more ? <p className="mt-2 text-sm text-ink-soft">מוצגות 200 הקבוצות הראשונות. צמצמו את הדוח בסינון כדי לראות את השאר.</p> : null;

  let body;
  if (answer.view === "bars" || answer.view === "funnel") {
    const first = answer.rows.length > 0 ? value(answer.rows[0]) : 0;
    body = (
      <BarList
        label={title}
        items={answer.rows.map((row, index) => {
          const share = answer.view === "funnel" ? funnelShare(value(row), first, index) : null;
          return {
            key: `${row.k1 ?? ""}|${row.k2 ?? ""}`,
            label: rowLabel(row),
            value: value(row),
            valueText: share ? `${formatMetricValue(row.value, money)} (${share})` : formatMetricValue(row.value, money),
          };
        })}
      />
    );
  } else if (answer.view === "line") {
    body = (
      <LineChart
        label={title}
        points={answer.rows.map((row) => ({ key: `${row.k1 ?? ""}|${row.k2 ?? ""}`, label: rowLabel(row), value: value(row), valueText: formatMetricValue(row.value, money) }))}
      />
    );
  } else {
    body = (
      <Table caption={title} hideCaption={compact}>
        <thead>
          <tr>
            {g1 ? <Th>{f1?.label ?? "קבוצה"}</Th> : null}
            {g2 ? <Th>{f2?.label ?? "קבוצה"}</Th> : null}
            <Th className="text-end">{metricText}</Th>
          </tr>
        </thead>
        <tbody>
          {answer.rows.map((row) => (
            <Tr key={`${row.k1 ?? ""}|${row.k2 ?? ""}`}>
              {g1 ? <Td>{label1(row)}</Td> : null}
              {g2 ? <Td>{label2(row)}</Td> : null}
              <Td className="text-end tabular-nums">{formatMetricValue(row.value, money)}</Td>
            </Tr>
          ))}
        </tbody>
        {answer.groups.length > 0 ? (
          <tfoot>
            <tr>
              <Th scope="row" colSpan={answer.groups.length}>
                סה&quot;כ
              </Th>
              <Td className="text-end font-semibold tabular-nums">{formatMetricValue(answer.total, money)}</Td>
            </tr>
          </tfoot>
        ) : null}
      </Table>
    );
  }

  return (
    <div>
      {answer.view !== "table" ? (
        <p className="mb-2 text-sm text-ink-soft">
          {metricText}. סה&quot;כ: <span className="tabular-nums">{formatMetricValue(answer.total, money)}</span>
        </p>
      ) : null}
      {body}
      {more}
      {notesLine}
    </div>
  );
}
