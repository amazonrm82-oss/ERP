import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DICTATION_HINT } from "@/features/activities/components/dictation-hint";

// AI-06, owner's answer (706) ג: no dictation button of ours, no speech API, only a hint on touch screens.
describe("dictation hint (AI-06, 706 ג)", () => {
  const dir = join(__dirname, "..", "..", "src", "features", "activities", "components");

  it("is a line shown only on a coarse pointer, next to both note boxes", () => {
    const hint = readFileSync(join(dir, "dictation-hint.tsx"), "utf8");
    expect(hint).toContain("hidden text-sm text-ink-soft pointer-coarse:block");
    expect(DICTATION_HINT).toContain("המיקרופון במקלדת");
    for (const file of ["quick-note.tsx", "note-form.tsx"]) expect(readFileSync(join(dir, file), "utf8")).toContain("<DictationHint");
  });

  it("no code of ours records or converts speech", () => {
    for (const file of ["dictation-hint.tsx", "quick-note.tsx", "note-form.tsx", "note-editor.tsx"]) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text).not.toMatch(/SpeechRecognition|webkitSpeech|getUserMedia|MediaRecorder/);
    }
  });
});
