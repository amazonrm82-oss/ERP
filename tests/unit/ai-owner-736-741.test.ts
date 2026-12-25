import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AI_ACTION_LABELS, aiActionLabel } from "@/features/ai/actions";
import { callTask, callTaskWorkingDay, parseCallNotes } from "@/features/ai/call-notes-ai";
import {
  agorotText,
  aiAllowedDefinitions,
  checkExtractedValue,
  extractableFields,
  extractionProposals,
  extractSystem,
  parseExtraction,
  proposalHint,
  STAGE_FIELD_KEY,
  type StageTarget,
} from "@/features/ai/extract-ai";
import { DEFAULT_CALENDAR_SETTINGS } from "@/features/calendar-days/holidays";
import { movedToWorkingDayNotice } from "@/features/calendar-days/rest-day-note";

// Owner's answers of 12 December 2026: (736) ב the label, (737) ב deal fields, (738) ב no sensitive field to the AI,
// (739) ב AI task dates off rest days, (741) ב the setup suggestion on the business details page.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const STAGES: StageTarget[] = [
  { id: "00000000-0000-4000-8000-000000000001", name: "פנייה", kind: "open" },
  { id: "00000000-0000-4000-8000-000000000002", name: "הצעת מחיר", kind: "open" },
  { id: "00000000-0000-4000-8000-000000000003", name: "נסגר", kind: "won" },
];

const defs = [
  { key: "budget", label: "תקציב", type: "number" as const, options: [], isActive: true, isReadOnly: false },
  { key: "health", label: "מצב בריאותי", type: "text" as const, options: [], isActive: true, isReadOnly: false, privacyClass: "sensitive" as const },
  { key: "plain", label: "הערה", type: "text" as const, options: [], isActive: true, isReadOnly: false, privacyClass: "personal" as const },
];

describe("(736) ב voice_note is labelled 'סיכום שיחה'", () => {
  it("renames the label only; the kind code stays", () => {
    expect(AI_ACTION_LABELS.voice_note).toBe("סיכום שיחה");
    expect(aiActionLabel("voice_note")).toBe("סיכום שיחה");
    expect(JSON.stringify(AI_ACTION_LABELS)).not.toMatch(/הערה קולית/);
  });
});

describe("(738) ב sensitive fields never go to the AI", () => {
  it("one helper, applied by extractableFields for every record type", () => {
    expect(aiAllowedDefinitions(defs).map((d) => d.key)).toEqual(["budget", "plain"]);
    for (const kind of ["lead", "contact", "deal"] as const) {
      const keys = extractableFields(kind, defs).map((f) => f.key);
      expect(keys).toContain("cf:budget");
      expect(keys).not.toContain("cf:health");
      expect(extractSystem(extractableFields(kind, defs))).not.toMatch(/מצב בריאותי/);
    }
  });

  it("a sensitive key the model sends anyway is dropped by the reader", () => {
    const fields = extractableFields("lead", defs);
    expect(parseExtraction('{"fields": {"cf:health": "x", "cf:budget": "5000"}}', fields)).toEqual({ "cf:budget": "5000" });
  });

  it("AI-05's reader and AIX-07's share one reader", () => {
    expect(read("src/features/ai/call-notes-server.ts")).toMatch(/readExtractState\(orgId, kind, recordId\)/);
    expect(read("src/features/ai/extract-actions.ts")).toMatch(/readExtractState\(orgId, kind, recordId\)/);
  });
});

describe("(737) ב field suggestions on deals", () => {
  const fields = extractableFields(
    "deal",
    defs,
    {},
    STAGES.map((s) => s.name),
  );

  it("offers amount, expected close date, the deal's own stages by name and plain custom fields", () => {
    expect(fields.map((f) => f.key)).toEqual(["amount", "expected_close_date", STAGE_FIELD_KEY, "cf:budget", "cf:plain"]);
    expect(fields.find((f) => f.key === STAGE_FIELD_KEY)?.options).toEqual(["פנייה", "הצעת מחיר", "נסגר"]);
    // no stages known: no stage offered
    expect(extractableFields("deal", []).map((f) => f.key)).toEqual(["amount", "expected_close_date"]);
    // leads and contacts never get a stage
    expect(extractableFields("lead", [], {}, ["x"]).some((f) => f.key === STAGE_FIELD_KEY)).toBe(false);
  });

  it("reads an amount in shekels strictly", () => {
    const amount = fields[0];
    expect(checkExtractedValue(amount, "12,500")).toBe("12500");
    expect(checkExtractedValue(amount, "₪ 9,999.5")).toBe("9999.5");
    expect(checkExtractedValue(amount, 3000)).toBe("3000");
    expect(checkExtractedValue(amount, "0")).toBeNull();
    expect(checkExtractedValue(amount, "-5")).toBeNull();
    expect(checkExtractedValue(amount, "12K")).toBeNull();
    expect(checkExtractedValue(amount, "2000000000")).toBeNull();
    expect(agorotText(1250050)).toBe("12500.5");
    expect(agorotText(1250055)).toBe("12500.55");
  });

  it("a stage is a closed choice; the proposal carries its stage and starts unticked", () => {
    const values = parseExtraction('{"fields": {"amount": "8000", "stage_id": "נסגר", "expected_close_date": "2026-12-31"}}', fields);
    expect(values).toEqual({ amount: "8000", stage_id: "נסגר", expected_close_date: "2026-12-31" });
    expect(parseExtraction('{"fields": {"stage_id": "שלב שלא קיים"}}', fields)).toEqual({});
    const proposals = extractionProposals(values, fields, { amount: "5000", stage_id: "פנייה", expected_close_date: null }, STAGES);
    const stage = proposals.find((p) => p.key === STAGE_FIELD_KEY);
    expect(stage).toMatchObject({ proposed: "נסגר", checked: false, stage: STAGES[2] });
    expect(proposalHint(stage!)).toMatch(/כללי השלב/);
    expect(proposals.find((p) => p.key === "amount")).toMatchObject({ current: "5000", proposed: "8000", checked: false });
    expect(proposals.find((p) => p.key === "expected_close_date")).toMatchObject({ checked: true });
    // the current stage is not proposed again
    expect(extractionProposals({ stage_id: "פנייה" }, fields, { stage_id: "פנייה" }, STAGES)).toEqual([]);
  });

  it("the stage never goes through the ordinary update; it moves through moveRecordAction and the close window", () => {
    const actions = read("src/features/ai/extract-actions.ts");
    expect(actions).toMatch(/if \(key === STAGE_FIELD_KEY\) return fail\(INVALID_ARGS\)/);
    expect(actions).toMatch(/patch\.amount_agorot = agorot/);
    // the database judges who may edit (021641, public.record_edit_allowed), deals included
    expect(actions).toMatch(/recordEditAllowed\(orgId, kind, recordId\)/);
    const move = read("src/features/ai/components/ai-deal-stage-move.tsx");
    expect(move).toMatch(/moveRecordAction\(orgId, "deal", dealId, stage\.id, null, null\)/);
    expect(move).toMatch(/isMoveRefusal\(result\)/);
    expect(move).toMatch(/RequiredFieldsDialog/);
    expect(move).toMatch(/entersWon\(deal\.stageKind, stage\.kind\)/);
    expect(move).toMatch(/DealWonDialog/);
    expect(move).not.toMatch(/from\("deals"\)/);
    const page = read("src/app/o/[orgId]/deals/[dealId]/page.tsx");
    expect(page).toMatch(/kind="deal"[\s\S]*canEdit=\{canEdit\}[\s\S]*closeWindow,\n/);
  });
});

describe("(739) ב AI task dates off rest days", () => {
  const TODAY = "2026-12-10"; // Thursday; Friday and Saturday are rest days by default

  it("moves a rest day to the next working day and says so in HEB-02's wording", () => {
    expect(callTaskWorkingDay("2026-12-12", TODAY, DEFAULT_CALENDAR_SETTINGS)).toEqual({ dueDate: "2026-12-13", moved: true });
    expect(callTaskWorkingDay("2026-12-14", TODAY, DEFAULT_CALENDAR_SETTINGS)).toEqual({ dueDate: "2026-12-14", moved: false });
    expect(callTaskWorkingDay(null, TODAY, DEFAULT_CALENDAR_SETTINGS)).toEqual({ dueDate: null, moved: false });
    // no calendar read: nothing moves
    expect(callTaskWorkingDay("2026-12-12", TODAY, null)).toEqual({ dueDate: "2026-12-12", moved: false });
    const task = callTask({ title: "לחזור", type: "call", due_date: "2026-12-11" }, TODAY, DEFAULT_CALENDAR_SETTINGS);
    expect(task).toEqual({ title: "לחזור", type: "call", dueDate: "2026-12-13", moved: movedToWorkingDayNotice("2026-12-13") });
    expect(task?.moved).toBe("נקבע ליום ראשון, 13 בדצמבר (יום העבודה הבא)");
  });

  it("parseCallNotes moves the proposals, and the saved task uses the moved date", () => {
    const answer = parseCallNotes(JSON.stringify({ summary: "סיכום", tasks: [{ title: "לשלוח הצעה", type: "todo", due_date: "2026-12-12" }], fields: {} }), [], TODAY, DEFAULT_CALENDAR_SETTINGS);
    expect(answer?.tasks[0]).toMatchObject({ dueDate: "2026-12-13" });
    const actions = read("src/features/ai/call-notes-actions.ts");
    expect(actions).toMatch(/const day = callTaskWorkingDay\(plain, today, calendar\)\.dueDate/);
    const panel = read("src/features/ai/components/ai-call-notes-panel.tsx");
    expect(panel).toMatch(/task\.moved/);
  });
});

describe("(741) ב setup suggestion on the business details page", () => {
  it("the business details page shows the same AIX-01 card next to the kit choice", () => {
    const page = read("src/app/o/[orgId]/settings/business/page.tsx");
    expect(page).toMatch(/<IndustryTemplateCard[^\n]*\n[\s\S]{0,400}<AiSetupCard orgId=\{orgId\}/);
    // only in the owners/admins branch of a writable business
    expect(page.indexOf("<AiSetupCard")).toBeLessThan(page.indexOf("support may be needed most"));
  });
});
