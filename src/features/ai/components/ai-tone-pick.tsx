"use client";

import { SelectField } from "@/components/ui/field";

import { AI_DRAFT_TEXTS } from "../draft-ai";
import { AI_TEXTS } from "../texts";
import { AI_TONE_LABELS, AI_TONES, type AiTone } from "../tone";

/** AI-04 (709 ב): the tone of this one draft, from the closed list; "" = no tone (the business's setting is preselected). */
export function AiTonePick({ value, onChange, disabled }: { value: AiTone | ""; onChange: (tone: AiTone | "") => void; disabled?: boolean }) {
  return (
    <SelectField
      label={AI_DRAFT_TEXTS.tone}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        const next = event.target.value;
        onChange((AI_TONES as readonly string[]).includes(next) ? (next as AiTone) : "");
      }}
    >
      <option value="">{AI_TEXTS.toneNone}</option>
      {AI_TONES.map((key) => (
        <option key={key} value={key}>
          {AI_TONE_LABELS[key]}
        </option>
      ))}
    </SelectField>
  );
}

/** What the action gets: the picked tone, or "none" for no tone. */
export const toneArg = (tone: AiTone | "") => (tone === "" ? "none" : tone);
