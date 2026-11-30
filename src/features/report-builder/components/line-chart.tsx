import { chartMax } from "@/components/ui/chart-logic";

type Point = { key: string; label: string; value: number; valueText: string };

const WIDTH = 600;
const HEIGHT = 160;
const PAD = 8;

/**
 * RPT-04: a line over time, drawn in the chart roles of DSN-13 (`chart-track`, `chart-bar`). The drawing only repeats
 * the numbers: they are listed under it as text, which is what a screen reader reads. Built here because
 * src/components/ui/chart.tsx has bars and meters only (a line for the shared kit is a follow-up for its owner).
 * Time runs from the start of the line, so in Hebrew the earliest point is on the right.
 */
export function LineChart({ label, points }: { label: string; points: Point[] }) {
  const max = chartMax(points.map((p) => p.value));
  const min = Math.min(0, ...points.map((p) => p.value));
  const span = max - min || 1;
  const step = points.length > 1 ? (WIDTH - PAD * 2) / (points.length - 1) : 0;
  // the right-to-left page reads the earliest point first, at the right edge
  const xy = points.map((p, i) => ({
    x: points.length > 1 ? WIDTH - PAD - i * step : WIDTH / 2,
    y: HEIGHT - PAD - ((p.value - min) / span) * (HEIGHT - PAD * 2),
  }));
  const path = xy.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-40 w-full" aria-hidden="true" preserveAspectRatio="none">
        <line x1={PAD} x2={WIDTH - PAD} y1={HEIGHT - PAD} y2={HEIGHT - PAD} className="stroke-chart-track" strokeWidth={2} />
        <polyline points={path} fill="none" className="stroke-chart-bar" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {xy.map((p, i) => (
          <circle key={points[i].key} cx={p.x} cy={p.y} r={4} className="fill-chart-bar" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <ul aria-label={label} className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {points.map((p) => (
          <li key={p.key} className="flex justify-between gap-3">
            <span className="text-ink-soft">{p.label}</span>
            <span className="tabular-nums">{p.valueText}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
