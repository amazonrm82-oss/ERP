import { z } from "zod";

import { CHECKLIST_LABEL_MAX } from "./move";

export const itemSchema = z.object({
  label: z.string().trim().min(1, "יש לכתוב מה צריך לקרות.").max(CHECKLIST_LABEL_MAX, `עד ${CHECKLIST_LABEL_MAX} תווים.`),
  is_required: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
});
