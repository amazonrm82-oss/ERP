import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

// the save action is a server action: the apply path is judged here with it mocked
const applyMock = vi.fn();
vi.mock("@/features/ai/extract-actions", () => ({ applyExtractedFieldsAction: (...args: unknown[]) => applyMock(...args) }));
vi.mock("@/features/record-move/actions", () => ({ moveRecordAction: vi.fn() }));

import { AI_CALL_TEXTS, callTask, callTaskWorkingDay } from "@/features/ai/call-notes-ai";
import { applyAiProposals, type StageMove } from "@/features/ai/components/ai-deal-stage-move";
import {
  AI_EXTRACT_TEXTS,
  dealAmountLabel,
  dealAmountShown,
  extractableFields,
  extractionProposals,
  extractSystem,
  parseExtraction,
  proposalHint,
  STAGE_FIELD_KEY,
  stageChoices,
  stageTargetByName,
  type ExtractProposal,
  type StageTarget,
} from "@/features/ai/extract-ai";
import { DEFAULT_CALENDAR_SETTINGS } from "@/features/calendar-days/holidays";
import { DEAL_TERMS } from "@/features/terminology/terms";

// The independent review of the AI deal suggestions (owner answers 736-741): low findings fixed.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("stage names that repeat in a pipeline", () => {
  const stages: StageTarget[] = [
    { id: id(1), name: "פנייה", kind: "open" },
    { id: id(2), name: "סגירה", kind: "won" },
    { id: id(3), name: "סגירה", kind: "lost" },
    { id: id(4), name: "המתנה", kind: "open" },
    { id: id(5), name: "המתנה", kind: "open" },
  ];

  it("marks a repeat with its kind, and leaves out a repeat it cannot tell apart", () => {
    expect(stageChoices(stages).map((c) => c.label)).toEqual(["פנייה", "סגירה (זכייה)", "סגירה (הפסד)"]);
    expect(stageTargetByName(stages, "סגירה (הפסד)")?.id).toBe(id(3));
    expect(stageTargetByName(stages, "סגירה")).toBeNull();
    expect(stageTargetByName(stages, "המתנה")).toBeNull();
  });

  it("a marked label equal to another stage's own name is left out too", () => {
    const tricky: StageTarget[] = [
      { id: id(1), name: "סגירה", kind: "won" },
      { id: id(2), name: "סגירה", kind: "lost" },
      { id: id(3), name: "סגירה (זכייה)", kind: "open" },
    ];
    expect(stageChoices(tricky).map((c) => c.label)).toEqual(["סגירה (הפסד)"]);
  });

  it("the server builds the list from the marked choices", () => {
    const server = read("src/features/ai/extract-server.ts");
    expect(server).toMatch(/const choices = stageChoices\(stages\)/);
    expect(server).toMatch(/choices\.map\(\(c\) => c\.label\)/);
  });
});

describe("stage options go to the model uncut", () => {
  const long = `שלב ${"א".repeat(150)}`;
  const names = [...Array.from({ length: 35 }, (_v, i) => `שלב ${i + 1}`), long];
  const fields = extractableFields("deal", [], {}, names);

  it("every stage, each name whole up to 200", () => {
    const system = extractSystem(fields);
    expect(system).toContain(JSON.stringify(long));
    expect(system).toContain(JSON.stringify("שלב 35"));
    expect(parseExtraction(JSON.stringify({ fields: { [STAGE_FIELD_KEY]: long } }), fields)).toEqual({ [STAGE_FIELD_KEY]: long });
  });

  it("other select fields keep their 30 options of 60", () => {
    const defs = [{ key: "pick", label: "בחירה", type: "select" as const, options: Array.from({ length: 35 }, (_v, i) => `ערך ${i + 1}`), isActive: true, isReadOnly: false }];
    const system = extractSystem(extractableFields("lead", defs));
    expect(system).toContain('"ערך 30"');
    expect(system).not.toContain('"ערך 31"');
  });
});

describe("a deal's amount as it is now", () => {
  it("0 with no amount source reads as empty", () => {
    expect(dealAmountShown({ amount_agorot: 0, amount_source: null })).toBeNull();
    expect(dealAmountShown({ amount_agorot: 0 })).toBeNull();
    expect(dealAmountShown({ amount_agorot: 0, amount_source: "lines" })).toBe("0");
    expect(dealAmountShown({ amount_agorot: 1250000, amount_source: null })).toBe("12500");
    expect(dealAmountShown({ amount_agorot: null })).toBeNull();
  });

  it("an empty amount starts ticked; a worked-out amount says applying replaces it", () => {
    const fields = extractableFields("deal", []);
    const empty = extractionProposals({ amount: "8000" }, fields, { amount: dealAmountShown({ amount_agorot: 0, amount_source: null }) });
    expect(empty[0]).toMatchObject({ current: "", checked: true });
    expect(empty[0].replacesComputed).toBeUndefined();
    const computed = extractionProposals({ amount: "8000" }, fields, { amount: "6000" }, [], ["amount"]);
    expect(computed[0]).toMatchObject({ checked: false, replacesComputed: true });
    expect(proposalHint(computed[0])).toContain("יחליף את הסכום המחושב");
    expect(read("src/features/ai/extract-server.ts")).toMatch(/row\.amount_auto === true \? \["amount"\] : \[\]/);
    expect(read("src/features/ai/extract-actions.ts")).toMatch(/state\.stages, state\.computedKeys\)/);
    expect(read("src/features/ai/call-notes-actions.ts")).toMatch(/state\.stages, state\.computedKeys\)/);
  });
});

describe("the business's word for a deal (FLD-10)", () => {
  it("labels and notices", () => {
    expect(dealAmountLabel(DEAL_TERMS.deal)).toBe("סכום העסקה (₪)");
    expect(extractableFields("deal", [], {}, [], DEAL_TERMS.case)[0].label).toBe("סכום התיק (₪)");
    expect(AI_EXTRACT_TEXTS.stageMoved("נסגר", DEAL_TERMS.case)).toBe("התיק הועבר לשלב נסגר.");
    expect(AI_EXTRACT_TEXTS.stageMoved("נסגר", DEAL_TERMS.opportunity)).toBe("ההזדמנות הועברה לשלב נסגר.");
    expect(AI_EXTRACT_TEXTS.stageMoving("תיק כהן", "פתוח", DEAL_TERMS.case)).toBe("התיק תיק כהן עובר לשלב פתוח");
    expect(AI_EXTRACT_TEXTS.stageWonNoWindow(DEAL_TERMS.case)).toContain("בעמוד התיק");
  });

  it("no hard-coded word for a deal in the stage move or the page's facts", () => {
    const move = read("src/features/ai/components/ai-deal-stage-move.tsx");
    expect(move).not.toMatch(/העסקה/);
    expect(read("src/features/ai/extract-ai.ts")).not.toMatch(/label: "סכום העסקה/);
    expect(read("src/features/ai/extract-server.ts")).toMatch(/terms\.deal/);
    expect(read("src/app/o/[orgId]/deals/[dealId]/page.tsx")).toMatch(/term: terms\.deal/);
  });
});

describe("the stage move follows a person's move", () => {
  const move = read("src/features/ai/components/ai-deal-stage-move.tsx");

  it("no move at all without the deal page's facts (a won stage never skips the close window)", () => {
    expect(move).toMatch(/return \{ move: deal \? move : null, dialogs, moved, clearMoved \}/);
    expect(move).toMatch(/if \(!deal\) return \{ ok: false/);
  });

  it("a lost stage then asks the loss question (DEAL-03)", () => {
    expect(move).toMatch(/DealLossDialog/);
    expect(move).toMatch(/if \(stage\.kind === "lost"\) setLoss\(/);
    expect(read("src/app/o/[orgId]/deals/[dealId]/page.tsx")).toMatch(/lossReasons: lossOptions,/);
  });

  it("a new proposal or save clears the last move's notice", () => {
    for (const panel of ["ai-extract-panel.tsx", "ai-call-notes-panel.tsx"]) {
      expect(read(`src/features/ai/components/${panel}`)).toMatch(/stageMove\.clearMoved\(\)/);
    }
  });
});

describe("applyAiProposals counts a stage only once it moved", () => {
  const stage: StageTarget = { id: id(9), name: "נסגר", kind: "won" };
  const proposals: ExtractProposal[] = [
    { key: "amount", label: "סכום", type: "money", current: "", proposed: "8000", replacesContact: false, checked: true },
    { key: STAGE_FIELD_KEY, label: "שלב", type: "select", current: "פנייה", proposed: "נסגר", replacesContact: false, checked: false, stage },
  ];
  const picked = new Set(["amount", STAGE_FIELD_KEY]);

  beforeEach(() => {
    applyMock.mockReset();
    applyMock.mockResolvedValue({ ok: true, message: "השדות נשמרו." });
  });

  it("a window that opened leaves the stage waiting; its save reports it later", async () => {
    let later: (() => void) | undefined;
    const waitingMove: StageMove = async (_s, amount, onSaved) => {
      expect(amount).toBe(800000);
      later = onSaved;
      return { ok: true, message: null, waiting: true };
    };
    const laterSaved: string[] = [];
    const result = await applyAiProposals("org", "deal", "deal", proposals, picked, waitingMove, (key) => laterSaved.push(key));
    expect(result).toEqual({ ok: true, message: "השדות נשמרו.", saved: ["amount"], waiting: [STAGE_FIELD_KEY] });
    expect(laterSaved).toEqual([]);
    later?.();
    expect(laterSaved).toEqual([STAGE_FIELD_KEY]);
  });

  it("a cancelled window never reports the stage", async () => {
    const cancelled: StageMove = async () => ({ ok: true, message: null, waiting: true });
    const laterSaved: string[] = [];
    const result = await applyAiProposals("org", "deal", "deal", proposals, picked, cancelled, (key) => laterSaved.push(key));
    expect(result.saved).toEqual(["amount"]);
    expect(laterSaved).toEqual([]);
  });

  it("a move that happened at once counts at once", async () => {
    const atOnce: StageMove = async (_s, _a, onSaved) => {
      onSaved?.();
      return { ok: true, message: "העסקה הועברה לשלב נסגר." };
    };
    const laterSaved: string[] = [];
    const result = await applyAiProposals("org", "deal", "deal", proposals, picked, atOnce, (key) => laterSaved.push(key));
    expect(result.saved).toEqual(["amount", STAGE_FIELD_KEY]);
    expect(result.waiting).toEqual([]);
    expect(laterSaved).toEqual([]);
  });

  it("no move function (no deal facts): the stage is not moved", async () => {
    const result = await applyAiProposals("org", "deal", "deal", proposals, picked, null);
    expect(result.saved).toEqual(["amount"]);
    expect(result.waiting).toEqual([]);
  });
});

describe("a rest-day task date past the year's bound", () => {
  const TODAY = "2026-12-10";

  it("keeps the date with a warning line instead of dropping it", () => {
    // 2027-12-10 is a Friday at the bound; the next working day (Sunday) is past it
    expect(callTaskWorkingDay("2027-12-10", TODAY, DEFAULT_CALENDAR_SETTINGS)).toEqual({ dueDate: "2027-12-10", moved: false, kept: true });
    const task = callTask({ title: "לחזור", type: "call", due_date: "2027-12-10" }, TODAY, DEFAULT_CALENDAR_SETTINGS);
    expect(task).toEqual({ title: "לחזור", type: "call", dueDate: "2027-12-10", moved: AI_CALL_TEXTS.restDayKept });
  });
});
