import type { BadgeTone } from "@/components/ui/badge";
import type { StageKind } from "@/lib/database.types";

// DEAL-01. A stage's colour is one of the badge tones (as tags, FLD-02), so every colour comes
// from the design system and passes the contrast test in both themes. Stored in stages.color;
// null means "by the stage's kind". The database check `stages_color_token` holds the same list.
export const STAGE_COLORS = [
  { value: "accent", label: "כחול" },
  { value: "success", label: "ירוק" },
  { value: "warning", label: "כתום" },
  { value: "danger", label: "אדום" },
  { value: "neutral", label: "אפור" },
] as const;
export type StageColor = (typeof STAGE_COLORS)[number]["value"] & BadgeTone;
export const STAGE_COLOR_VALUES = STAGE_COLORS.map((c) => c.value) as [StageColor, ...StageColor[]];

const KIND_TONE: Record<StageKind, StageColor> = { open: "accent", won: "success", lost: "neutral" };

/** The stored colour when it is a known one, else null (shown by kind). */
export function stageColor(color: string | null | undefined): StageColor | null {
  return STAGE_COLOR_VALUES.includes(color as StageColor) ? (color as StageColor) : null;
}

/** The tone a stage is shown in: its own colour, or the colour of its kind. */
export function stageTone(stage: { kind: StageKind; color?: string | null }): StageColor {
  return stageColor(stage.color) ?? KIND_TONE[stage.kind];
}

// The coloured rule on top of a board column. Full class names, so Tailwind sees them.
export const STAGE_RULE: Record<StageColor, string> = {
  accent: "border-t-accent",
  success: "border-t-success",
  warning: "border-t-warning",
  danger: "border-t-danger",
  neutral: "border-t-line-strong",
};

// issue #30: the board's column header is neutral, with a dot. A stage's own colour stays; without one the dot says the
// kind with a fixed meaning: neutral for an open stage, green for won, red for lost (the kind is written next to it too).
const BOARD_KIND_TONE: Record<StageKind, StageColor> = { open: "neutral", won: "success", lost: "danger" };

/** The tone of a board column's dot: the stage's own colour, else its kind's fixed meaning. */
export function boardStageTone(stage: { kind: StageKind; color?: string | null }): StageColor {
  return stageColor(stage.color) ?? BOARD_KIND_TONE[stage.kind];
}

// The dot by a board column's name. Full class names, so Tailwind sees them; text colours, so each passes on a card.
export const STAGE_DOT: Record<StageColor, string> = {
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-ink-soft",
};

/** Days a deal may stay in a stage before it counts as stuck (time in stage, not idle time), when the stage sets none (spec 22.9). */
export const DEFAULT_ROT_DAYS = 14;
export const MAX_ROT_DAYS = 365;
