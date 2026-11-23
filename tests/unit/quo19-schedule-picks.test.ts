import { describe, expect, it } from "vitest";

import { schedulePicks } from "@/features/payment-links/schedule-picks";

const steps = [
  { id: "a", name: "מקדמה", percentBp: 3000 },
  { id: "b", name: "באמצע", percentBp: 4000 },
  { id: "c", name: "בסיום", percentBp: 3000 },
];

describe("QUO-19 schedule picks", () => {
  it("starts with the deposit when no link asks anything", () => {
    const r = schedulePicks(100_000, steps, 0, 100_000);
    expect(r.defaultAgorot).toBe(30_000);
    expect(r.picks.map((p) => p.amountAgorot)).toEqual([30_000, 40_000, 30_000]);
    expect(r.picks[0].label).toBe("מקדמה (30%)");
  });

  it("moves to the next step once the deposit is asked or paid", () => {
    const r = schedulePicks(100_000, steps, 30_000, 70_000);
    expect(r.defaultAgorot).toBe(40_000);
  });

  it("asks only the uncovered part of a step and never more than the rest", () => {
    expect(schedulePicks(100_000, steps, 10_000, 90_000).defaultAgorot).toBe(20_000);
    const r = schedulePicks(100_000, steps, 75_000, 25_000);
    expect(r.defaultAgorot).toBe(25_000);
    expect(r.picks).toEqual([]);
  });

  it("falls back to the rest without a schedule, and to nothing when all is asked", () => {
    expect(schedulePicks(100_000, [], 20_000, 80_000)).toEqual({ picks: [], defaultAgorot: 80_000 });
    expect(schedulePicks(100_000, steps, 100_000, 0).defaultAgorot).toBeNull();
  });

  it("splits rounding like the document does", () => {
    const thirds = [
      { id: "x", name: "א", percentBp: 3333 },
      { id: "y", name: "ב", percentBp: 3333 },
      { id: "z", name: "ג", percentBp: 3334 },
    ];
    const r = schedulePicks(1_001, thirds, 0, 1_001);
    expect(r.picks.reduce((s, p) => s + p.amountAgorot, 0)).toBe(1_001);
    expect(r.picks[0].label).toBe("א (33.33%)");
  });
});
